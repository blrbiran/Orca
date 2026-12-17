import { channel } from "node:diagnostics_channel";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { acquireChainLock, lockState } from "../../src/chain/lock.js";
import { stopRequestPath } from "../../src/chain/paths.js";
import { findExecutable } from "../../src/chain/preflight.js";
import { commitChainRecord } from "../../src/chain/record.js";
import { readChainRecord } from "../../src/chain/recordSchema.js";
import { buildApi } from "../../src/panel/api.js";
import { CHAIN_VIEW_FIELDS } from "../../src/panel/chains.js";
import type { ChainRepoView as ServerChainRepoView, ChainView as ServerChainView } from "../../src/panel/chains.js";
import type { ChainRepoView as WebChainRepoView, ChainView as WebChainView } from "../../web/src/types.js";
import { ReviewsWriter } from "../../src/panel/reviewsStore.js";
import { git } from "../../src/scheduler/gitExec.js";
import { type PanelOptions, createPanelServer } from "../../src/panel/server.js";
import { controlDisabled } from "../../src/panel/controlOptions.js";
import { loadStaticFiles } from "../../src/panel/staticFiles.js";
import { WEB_CHAIN_VIEW_FIELDS } from "../../web/src/types.js";
import { PANEL_COMMIT_RULE, offending, scanTree } from "../../scripts/forbidden-literals.js";
import { isolateChainEnv } from "../helpers/chainEnv.js";
import { recordFixture } from "../helpers/chainRecord.js";
import { ORCA_ROOT, makeChainRepo } from "../helpers/chainRepo.js";
import { TSX_CLI } from "../helpers/tsxCli.js";
import { type FakeClaude, fakeClaude } from "../helpers/fakeClaude.js";
import { commitFile, tempRepo } from "../helpers/tempRepo.js";
import { foreignKeyCookie, login, quietPanelAuth, seedUser, sessionFor, type Session } from "./fixtures/auth.js";

const cleanups: Array<() => Promise<void> | void> = [];
async function runCleanups(): Promise<void> {
  // Detach before awaiting so a failed teardown cannot leave callbacks for the next test.
  const pending = cleanups.splice(0);
  for (const cleanup of pending.reverse()) await cleanup();
}
afterEach(runCleanups);

it("keeps a failed teardown from leaking into the next cleanup scope", async () => {
  const calls: string[] = [];
  const failure = new Error("injected panel close failure");
  cleanups.push(
    () => { calls.push("remove repository"); },
    async () => { calls.push("close panel"); throw failure; },
  );

  try {
    const firstDrain = runCleanups();
    // A registration made while the first await is pending belongs to the next drain.
    cleanups.push(() => { calls.push("next scope: first registered"); });
    await expect(firstDrain).rejects.toBe(failure);
    expect(calls).toEqual(["close panel"]);

    cleanups.push(() => { calls.push("next scope: last registered"); });
    const nextError = await runCleanups().catch((error: unknown) => error);
    expect({ calls, nextError }).toEqual({
      calls: ["close panel", "next scope: last registered", "next scope: first registered"],
      nextError: undefined,
    });
  } finally {
    // Leave the real afterEach an empty queue even when this regression fails.
    cleanups.length = 0;
  }
});

async function distFixture(): Promise<string> {
  const dist = await mkdtemp(join(tmpdir(), "orca-panel-dist-"));
  cleanups.push(() => rm(dist, { recursive: true, force: true }));
  await writeFile(join(dist, "index.html"), "<!doctype html><html><body></body></html>", { mode: 0o600 });
  return dist;
}
async function setupPanel(repos: PanelOptions["repos"], over: Partial<PanelOptions> = {}) {
  const store = await mkdtemp(join(tmpdir(), "orca-panel-chain-store-"));
  cleanups.push(() => rm(store, { recursive: true, force: true }));
  const options: PanelOptions = {
    by: "tester",
    bind: "127.0.0.1",
    port: 0,
    confirmedExternal: false,
    correctionsDir: store,
    repos,
    // Use the same control options as a `--no-control` boot.
    control: controlDisabled(),
    distDir: await distFixture(),
    ...over,
  };
  const panel = await createPanelServer(options);
  cleanups.push(() => panel.close());
  return { panel, options };
}
async function setup(opts: { over?: Partial<PanelOptions> } = {}) {
  const target = await makeChainRepo({ gate: true });
  cleanups.push(target.cleanup);
  const fake = await fakeClaude();
  cleanups.push(fake.teardown);
  const { panel, options } = await setupPanel([{ projectKey: "chains", path: target.path }], { chainEnv: fake.env(), ...opts.over });
  return { repo: target.path, fake, panel, options };
}
async function setupSmallPanel(launcher: "missing" | "real" = "missing") {
  const repo = await tempRepo();
  cleanups.push(() => rm(repo, { recursive: true, force: true }));
  const chainTsxBin = launcher === "missing" ? join(repo, "no-chain-launcher") : undefined;
  let chainEnv: NodeJS.ProcessEnv | undefined;
  if (launcher === "real") {
    // Keep the actual Git executable but no real agent on the child's PATH, even if the CLI resolves the wrong repo.
    // The fixture lives under .git so neither the wrapper nor its receipt can be the reason the worktree is dirty.
    const gitBin = await findExecutable("git", process.env);
    if (gitBin === null) throw new Error("C3 requires Git");
    const bin = join(repo, ".git", "cli-bin");
    await mkdir(bin, { mode: 0o700 });
    await writeFile(join(bin, "git"), `#!/bin/sh
umask 077
printf '%s\\n' "$PATH" > "$ORCA_TEST_CLI_PATH_RECEIPT"
exec "$ORCA_TEST_CLI_GIT" "$@"
`, { mode: 0o700 });
    chainEnv = { ...process.env, PATH: bin, ORCA_TEST_CLI_GIT: gitBin, ORCA_TEST_CLI_PATH_RECEIPT: join(repo, ".git", "cli-path") };
  }
  const { panel } = await setupPanel([{ projectKey: "chains", path: repo }], { chainTsxBin, chainEnv });
  return { repo, panel };
}

type Target = { url: string; session?: Session };
/** As the logged-in browser; `wrong`: the same cookie re-signed under another key (and its CSRF header), as C7 needs. */
async function call(p: Target, path: string, init: RequestInit, wrong: boolean): Promise<Response> {
  const session = p.session ?? (await sessionFor(p));
  if (!wrong) return session.fetch(path, init);
  const headers = new Headers(init.headers);
  headers.set("cookie", foreignKeyCookie(session));
  headers.set("x-orca-csrf", session.csrf);
  return fetch(`${p.url}${path}`, { ...init, headers });
}
const post = (p: Target, path: string, body: unknown, wrong = false) =>
  call(p, path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, wrong);
const get = (p: Target, path: string, wrong = false) => call(p, path, {}, wrong);

async function newFakeClaudeRoots(before: ReadonlySet<string>): Promise<string[]> {
  return (await readdir(tmpdir())).filter((entry) => !before.has(entry) && entry.startsWith("orca-fake-claude-"));
}

/** Polls GET /api/chains until the repository's latest chain has stopped; then waits for the supervisor to be gone. */
async function untilStopped(p: Target, repo: string, chainId: string): Promise<any> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const view = ((await (await get(p, "/api/chains")).json()) as { repos: Array<{ chain: any }> }).repos[0];
    if (view.chain?.chainId === chainId && view.chain.state === "stopped") {
      const pid = (await readChainRecord(repo, chainId)).supervisorPid;
      while (Date.now() < deadline) {
        try {
          process.kill(pid, 0);
        } catch {
          return view;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`supervisor ${pid} still alive`);
    }
    if (Date.now() > deadline) throw new Error(`chain ${chainId} did not stop: ${JSON.stringify(view)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
const DONE_SCENARIO = { steps: [{ do: "commit" as const, file: "panel.txt" }, { do: "exitCheckpoint" as const, status: "done" as const, next: [] }], result: { subtype: "success", cost: 0.25 } };

describe("chains in the panel (D-launch spec §6.2, §6.3, §8.2-8)", () => {
  isolateChainEnv();

  it("C1 POST /api/chains starts a chain ONLY by spawning `orca dev chain start`: the supervisor is another process; the status view follows it to done", async () => {
    // CLI v2 plan Task 7: the spawned argv is pinned through a wrapper that records it, then runs the real tsx.
    const wrapperDir = await mkdtemp(join(tmpdir(), "orca-panel-tsx-wrapper-"));
    cleanups.push(() => rm(wrapperDir, { recursive: true, force: true }));
    const argvLog = join(wrapperDir, "argv.txt");
    const wrapper = join(wrapperDir, "tsx");
    // #590 root B: `node_modules/.bin/tsx` is a `#!/usr/bin/env node` script, so exec'ing it needs node on PATH; the
    // supervisor's env is the fake's PATH, which holds no node. Name this process's interpreter and tsx's own entry.
    await writeFile(wrapper, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvLog}'\nexec '${process.execPath}' '${TSX_CLI}' "$@"\n`, { mode: 0o700 });
    const s = await setup({ over: { chainTsxBin: wrapper } });
    await s.fake.scenario(1, DONE_SCENARIO);
    const res = await post(s.panel, "/api/chains", { repoKey: "chains", goal: "panel goal", maxSessions: 2, maxCostUsd: 1 });
    expect(res.status).toBe(200);
    const { chainId } = (await res.json()) as { chainId: string };
    expect(chainId).toMatch(/^chain-[0-9a-f]{8}$/);
    const view = await untilStopped(s.panel, s.repo, chainId);
    expect(view).toEqual({
      repoKey: "chains",
      defaultSessionTimeoutMin: 360,
      problem: null,
      chain: {
        chainId, goal: "panel goal", by: "tester", via: "panel", startedAt: view.chain.startedAt, state: "stopped", holderGone: false,
        sessionsDone: 1, costUsd: 0.25, stop: { reason: "done", category: "done", at: view.chain.stop.at, awaitingHuman: [], detail: "fake done" },
      },
    });
    const record = await readChainRecord(s.repo, chainId);
    expect(record.supervisorPid).not.toBe(process.pid);
    expect(await s.fake.call(1)).not.toBeNull();
    expect(await readFile(join(s.repo, ".orca", "chain-logs", chainId, "supervisor.log"), "utf8")).toContain(`orca chain: started ${chainId}\n`);
    expect([...Object.keys(view.chain)].sort()).toEqual([...CHAIN_VIEW_FIELDS].sort());
    expect((await readFile(argvLog, "utf8")).split("\n").slice(0, 4)).toEqual([join(ORCA_ROOT, "src", "cli.ts"), "dev", "chain", "start"]);
  }, 120_000);

  it("C2 an unknown repository is 404 and bad arguments are 400, both before anything is spawned or written", async () => {
    const before = new Set(await readdir(tmpdir()));
    const { panel, repo } = await setupSmallPanel();
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    const p = { url: panel.url, session: await sessionFor(panel) };
    // These refusals do not need Git or any other child. Count attempts even if the launcher is missing.
    const children = channel("child_process");
    let attempts = 0;
    const observe = () => { attempts += 1; };
    children.subscribe(observe);
    try {
      const unknown = await post(p, "/api/chains", { repoKey: "nope", goal: "g", maxSessions: 1, maxCostUsd: 1 });
      expect.soft([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([404, "repo-not-found"]);
      const bad = await post(p, "/api/chains", { repoKey: "chains", goal: " ", maxSessions: 1, maxCostUsd: 1 });
      expect.soft([bad.status, ((await bad.json()) as { code: string }).code]).toEqual([400, "chain-args-invalid"]);
      expect(attempts).toBe(0);
    } finally {
      children.unsubscribe(observe);
    }
    expect(existsSync(join(repo, ".orca"))).toBe(false);
  });

  it("C3 a refusal by the CLI comes back as soon as the CLI exits, with its code (spec §2)", async () => {
    const before = new Set(await readdir(tmpdir()));
    const s = await setupSmallPanel("real");
    await commitFile(s.repo, ".gitignore", ".orca/chain-logs/\n", "allow panel supervisor log");
    await writeFile(join(s.repo, "stray.txt"), "x\n", { mode: 0o600 });
    const started = Date.now();
    const res = await post(s.panel, "/api/chains", { repoKey: "chains", goal: "g", maxSessions: 1, maxCostUsd: 1 });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([409, "worktree-dirty"]);
    // Nominal: one tsx start-up. The bound is loose for the full suite's load (review M6) but stays strictly below the
    // panel's 10 s wait, which is what a panel that ignores the child's exit (mutation MP-2) would take.
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(readFile(join(s.repo, ".git", "cli-path"), "utf8")).resolves.toBe(`${join(s.repo, ".git", "cli-bin")}\n`);
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    expect.soft(existsSync(join(s.repo, "scripts", "gate-prefilter.mjs"))).toBe(false);
    expect(existsSync(join(s.repo, "node_modules"))).toBe(false);
  }, 30_000);

  it("C4 no `started` line within the wait is 500 by name, naming the log and the pid", async () => {
    const s = await setup({ over: { chainStartWaitMs: 1_000 } });
    // A prefilter that takes 3 s per call: the CLI's own gate check keeps it busy past the panel's 1 s wait, then fails.
    await writeFile(join(s.repo, "scripts", "gate-prefilter.mjs"), "setTimeout(() => process.exit(0), 3000);\n");
    await git(s.repo, ["-c", "user.name=t", "-c", "user.email=t@invalid", "commit", "-q", "-am", "slow prefilter"]);
    const res = await post(s.panel, "/api/chains", { repoKey: "chains", goal: "g", maxSessions: 1, maxCostUsd: 1 });
    const body = (await res.json()) as { code: string; message: string; pid: number };
    expect([res.status, body.code]).toEqual([500, "chain-start-timeout"]);
    expect(body.message).toContain("supervisor.log");
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        process.kill(body.pid, 0);
      } catch {
        break;
      }
      if (Date.now() > deadline) {
        process.kill(-body.pid, "SIGKILL");
        throw new Error("the refused CLI did not exit by itself");
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 60_000);

  it("C5 stop: shape, repository, existence and state are each refused by name; a running chain gets the request", async () => {
    const before = new Set(await readdir(tmpdir()));
    const { panel, repo } = await setupSmallPanel();
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    const invalid = await post(panel, "/api/chains/chain-XYZ/stop", { repoKey: "chains" });
    expect([invalid.status, ((await invalid.json()) as { code: string }).code]).toEqual([400, "chain-id-invalid"]);
    const unknown = await post(panel, "/api/chains/chain-0000000a/stop", { repoKey: "nope" });
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([404, "repo-not-found"]);
    const missing = await post(panel, "/api/chains/chain-0000000a/stop", { repoKey: "chains" });
    expect([missing.status, ((await missing.json()) as { code: string }).code]).toEqual([404, "chain-not-found"]);
    await commitChainRecord(repo, recordFixture({ chainId: "chain-0000000b", state: "stopped", stop: { reason: "done", category: "done", at: "2026-09-18T01:00:00.000Z", awaitingHuman: [], detail: null } }), "m");
    const stopped = await post(panel, "/api/chains/chain-0000000b/stop", { repoKey: "chains" });
    expect([stopped.status, ((await stopped.json()) as { code: string }).code]).toEqual([409, "chain-not-running"]);
    await commitChainRecord(repo, recordFixture({ chainId: "chain-0000000a" }), "m");
    const ok = await post(panel, "/api/chains/chain-0000000a/stop", { repoKey: "chains" });
    expect([ok.status, await ok.json()]).toEqual([200, { chainId: "chain-0000000a", stopRequested: true }]);
    expect(await readFile(await stopRequestPath(repo, "chain-0000000a"), "utf8")).toMatch(/^requested [^\n]+\n$/);
  });

  it("C6 status: a running record without a live holder is shown as holder gone; with one, not; a missing cost is null", async () => {
    const before = new Set(await readdir(tmpdir()));
    const repo = await tempRepo();
    cleanups.push(() => rm(repo, { recursive: true, force: true }));
    const { panel } = await setupPanel([{ projectKey: "chains", path: repo }]);
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    const chainId = "chain-0000000a";
    await commitChainRecord(
      repo,
      recordFixture({
        chainId,
        sessions: [
          { n: 1, sessionRef: "s", startedAt: "2026-09-18T00:00:00.000Z", endedAt: "2026-09-18T00:01:00.000Z", outcome: "exited", exitCode: 0, subtype: "success", costUsd: null, exitCheckpoint: null, chain: null, commits: 1, leftoverProcesses: 0 },
        ],
      }),
      "m",
    );
    const gone = await get(panel, "/api/chains");
    const goneView = (await gone.json()) as { repos: ServerChainRepoView[] };
    expect(gone.status).toBe(200);
    expect(goneView.repos[0]?.chain).toMatchObject({ chainId, state: "running", holderGone: true, costUsd: null, sessionsDone: 1 });
    const lock = await acquireChainLock(repo, chainId);
    cleanups.push(() => lock.release());
    const live = await get(panel, "/api/chains");
    const liveView = (await live.json()) as { repos: ServerChainRepoView[] };
    expect(live.status).toBe(200);
    expect(liveView.repos[0]?.chain).toMatchObject({ chainId, state: "running", holderGone: false });
  });

  it("C7 every chain route needs a session (a cookie signed by another key is none)", async () => {
    const before = new Set(await readdir(tmpdir()));
    const { panel } = await setupPanel([]);
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    const p = { url: panel.url, session: await sessionFor(panel) };
    expect((await get(p, "/api/chains", true)).status).toBe(401);
    expect((await post(p, "/api/chains", {}, true)).status).toBe(401);
    expect((await post(p, "/api/chains/chain-0000000a/stop", {}, true)).status).toBe(401);

    const started = await post(p, "/api/chains", { repoKey: "missing", goal: "g", maxSessions: 1, maxCostUsd: 1 });
    expect([started.status, ((await started.json()) as { code: string }).code]).toEqual([404, "repo-not-found"]);
    const stopped = await post(p, "/api/chains/chain-0000000a/stop", { repoKey: "missing" });
    expect([stopped.status, ((await stopped.json()) as { code: string }).code]).toEqual([404, "repo-not-found"]);
    const inventory = await get(p, "/api/chains");
    expect([inventory.status, await inventory.json()]).toEqual([200, { repos: [] }]);
  });

  it("C8 external mode opens the same routes (rulings R11, R13): an app built for a confirmed external bind starts a chain", async () => {
    // Never 0.0.0.0 (tests/panel/security.test.ts:99-108): the options SAY external, the socket stays on loopback.
    const s = await setup();
    await s.fake.scenario(1, DONE_SCENARIO);
    const opts: PanelOptions = { ...s.options, bind: "192.0.2.1", confirmedExternal: true };
    const app = express();
    app.use(express.json({ limit: "64kb" }));
    const accounts = join(s.options.correctionsDir, "accounts");
    const auth = quietPanelAuth(accounts);
    cleanups.push(() => auth.close());
    seedUser(accounts, "tester");
    buildApi(app, { opts, reviews: new ReviewsWriter(opts.correctionsDir), statics: await loadStaticFiles(opts.distDir), auth });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const address = server.address() as { port: number };
    const url = `http://127.0.0.1:${address.port}`;
    const p = { url, session: await login(url) };
    const res = await post(p, "/api/chains", { repoKey: "chains", goal: "external goal", maxSessions: 1, maxCostUsd: 1 });
    expect(res.status).toBe(200);
    const { chainId } = (await res.json()) as { chainId: string };
    expect((await untilStopped(p, s.repo, chainId)).chain.stop.reason).toBe("done");
    expect(await lockState(s.repo)).toEqual({ kind: "free" });
  }, 120_000);

  it('C9 the panel process never commits (panel spec §2.1, D-launch §6.3): no "commit" literal in src/panel/**, no import of the chain\'s committing modules', async () => {
    expect(offending('await git(repo, [...ORCA_IDENTITY, "commit", "-q", "-m", m]);', PANEL_COMMIT_RULE)).toEqual(["commit"]);
    expect(offending('"the correction was recorded, but the reviewed mark could not be written"', PANEL_COMMIT_RULE)).toEqual([]);
    expect(await scanTree(ORCA_ROOT, "src/panel", PANEL_COMMIT_RULE)).toEqual([]);
    // src/panel has subdirectories (accounts/): walk it whole, and match the chain modules from any depth.
    const importsCommitting = /from\s+["'](?:\.\.\/)+chain\/(record|run|command|launch\/claudeCode)\.js["']/;
    expect(importsCommitting.test('import { startChain } from "../chain/run.js";')).toBe(true);
    expect(importsCommitting.test('import { startChain } from "../../chain/run.js";')).toBe(true);
    const offenders: string[] = [];
    for (const name of await readdir(join(ORCA_ROOT, "src", "panel"), { recursive: true })) {
      if (!name.endsWith(".ts")) continue;
      if (importsCommitting.test(await readFile(join(ORCA_ROOT, "src", "panel", name), "utf8"))) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });

  it("C10 web/src/types.ts keeps the chain view's field set (task 8 ruling K2)", () => {
    expect([...WEB_CHAIN_VIEW_FIELDS].sort()).toEqual([...CHAIN_VIEW_FIELDS].sort());
  });

  it("C11 a spawn failure (bad executable path) answers 500 chain-start-failed instead of crashing the panel (review fix round 1)", async () => {
    const before = new Set(await readdir(tmpdir()));
    const s = await setupSmallPanel();
    const res = await post(s.panel, "/api/chains", { repoKey: "chains", goal: "g", maxSessions: 1, maxCostUsd: 1 });
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([500, "chain-start-failed"]);
    // The bug this guards against was an unhandled 'error' event that crashed the WHOLE panel process on a spawn
    // failure -- so the real assertion is that the process is still alive and serving ordinary requests afterwards.
    expect((await get(s.panel, "/api/chains")).status).toBe(200);
    expect.soft(await newFakeClaudeRoots(before)).toEqual([]);
    expect(existsSync(join(s.repo, "node_modules"))).toBe(false);
  });
});

// The compile-time half, the same depth as tests/panel/webParity.test.ts (review M8): `npm run typecheck` checks that
// each side is assignable to the other, nested `stop` included. Never called; the criterion is that they compile.
function chainViewServerToWeb(v: ServerChainView): WebChainView {
  return v;
}
function chainViewWebToServer(v: WebChainView): ServerChainView {
  return v;
}
function chainRepoServerToWeb(v: ServerChainRepoView): WebChainRepoView {
  return v;
}
function chainRepoWebToServer(v: WebChainRepoView): ServerChainRepoView {
  return v;
}
void [chainViewServerToWeb, chainViewWebToServer, chainRepoServerToWeb, chainRepoWebToServer];
