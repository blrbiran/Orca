import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../../src/cli.js";
import { runServiceCommand, selectManager, startNeedsDetach, type ServiceSeams } from "../../src/service/command.js";
import { servicePaths, type ServicePaths } from "../../src/service/paths.js";
import { runTool } from "../../src/service/tools.js";
import { captureStreams } from "../scheduler/sandbox.js";
import { fakeTools } from "./fixtures/fakeTools.js";

const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

async function setup() {
  const r = await mkdtemp(join(tmpdir(), "cm-"));
  roots.push(r);
  const checkout = join(r, "orca");
  await mkdir(join(checkout, "src"), { recursive: true });
  await mkdir(join(checkout, "dist"));
  await writeFile(join(checkout, "src", "a.ts"), "\n");
  await utimes(join(checkout, "src", "a.ts"), new Date("2026-01-01"), new Date("2026-01-01"));
  await writeFile(join(checkout, "dist", "cli.js"), "\n");
  await freshWebBundle(checkout);
  const fake = await fakeTools(r);
  await fake.output("launchctl", "managername", "Aqua\n");
  const env = {
    ...fake.env, ORCA_SERVICE_MANAGER: "launchd", ORCA_SERVICE_CHECKOUT: checkout,
    ORCA_PANEL_DIR: join(r, "p"), ORCA_LAUNCH_AGENTS_DIR: join(r, "la"), ORCA_SYSTEMD_USER_DIR: join(r, "su"),
    ORCA_SERVICE_LABEL: "dev.orca.panel.cmd", ORCA_CCMEM_BIN: "/usr/local/bin/ccmem", ORCA_UNRELATED: "x",
  };
  // The login shell: a fake zsh whose profile sets the PATH the file names.
  const shell = join(r, "zsh"), loginPath = join(r, "login-path");
  await writeFile(loginPath, "/usr/bin:/bin");
  await writeFile(shell, `#!/bin/sh\nPATH=$(/bin/cat '${loginPath}') exec /bin/sh -c "$4"\n`, { mode: 0o755 });
  vi.stubEnv("SHELL", shell);
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return { r, fake, checkout, loginPath, paths: servicePaths(process.env) }; // the env the CLI reads (the setup file sets ORCA_SERVICE_UNIT)
}
const install = ["panel", "install", "--by", "ann", "--port", "7777", "--repo", "orca=/src/orca-web"];

/** A Web bundle built from the sources beside it, stamped as web/build-stamp.mjs stamps it (so restart has nothing to say). */
async function freshWebBundle(checkout: string): Promise<void> {
  const web = join(checkout, "web");
  await mkdir(join(web, "src"), { recursive: true });
  await mkdir(join(web, "dist"), { recursive: true });
  await writeFile(join(web, "build-stamp.mjs"), readFileSync(join(import.meta.dirname, "..", "..", "web", "build-stamp.mjs")));
  await writeFile(join(web, "index.html"), "<!doctype html>\n");
  await writeFile(join(web, "src", "main.tsx"), "export {};\n");
  await writeFile(join(web, "dist", "index.html"), "<!doctype html>\n");
  const { buildDigest } = await import(join(web, "build-stamp.mjs")) as { buildDigest: (root: string) => string };
  await writeFile(join(web, "dist", "build-stamp.json"), JSON.stringify({ digest: buildDigest(web) }));
}

/** A panel that answers GET / with 200, as the url-only branch of identifyPanel asks. */
async function answeringPanel(): Promise<string> {
  const server = createServer((_req, res) => { res.writeHead(200); res.end("ok"); });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}
const plantPanel = (paths: ServicePaths, url: string, pid: number) =>
  writeFileSync(paths.panelJson, JSON.stringify({ pid, startTime: `start-${pid}`, url, socketPath: null, version: "fake" }));

/**
 * The CLI's context with a clock that only moves on sleep, so the spec §9 wait runs out without waiting. `onSleep`
 * stands in for the manager's job coming up a little after launchctl/systemctl returned.
 */
function seams(onSleep: () => void = () => {}): ServiceSeams & { slept: () => number } {
  let clock = 0;
  return {
    ctx: { startWaitMs: 1_000, now: () => clock, sleep: async (ms) => { clock += ms; onSleep(); await new Promise((r) => setImmediate(r)); } },
    slept: () => clock,
  };
}
async function run(sub: string, args: string[], s: ServiceSeams = {}) {
  let stdout = "", stderr = "";
  const result = await runServiceCommand(sub, args, process.env, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) }, s);
  return { result, stdout, stderr };
}

async function artifactFixture(dir: string): Promise<void> {
  const build = { schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "x", files: 1, builtAt: "t", node: "v" };
  const entries = {
    "dist/cli.js": "release\n", "dist/build-info.json": JSON.stringify(build), "web/dist/index.html": "release\n",
  };
  const files: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(entries)) {
    const path = join(dir, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    files[name] = createHash("sha256").update(bytes).digest("hex");
  }
  await writeFile(join(dir, "manifest.json"), JSON.stringify({ schema: "orca-release-artifact-v1", commit: build.commit, builtAt: build.builtAt, version: build.version, backendTreeSha256: build.treeSha256, files }));
}

describe("orca panel <subcommand> (spec §4)", () => {
  it("install --dry-run prints every file it would write and runs nothing (plan D17)", async () => {
    const s = await setup();
    const { result, stdout } = await captureStreams(() => main([...install.slice(0, 2), "--dry-run", ...install.slice(2)]));
    expect(result).toBe(0);
    for (const path of [s.paths.configFile, s.paths.envFile, s.paths.runScript, s.paths.plistFile]) expect(stdout).toContain(`--- ${path}`);
    expect(stdout).toContain("<key>Label</key>");
    expect(stdout).toContain('ORCA_CCMEM_BIN="/usr/local/bin/ccmem"');
    expect(stdout).not.toContain("ORCA_UNRELATED");
    expect([existsSync(s.paths.panelDir), await s.fake.calls()]).toEqual([false, []]);
  });

  it("install records an absolute entry even when ORCA_SERVICE_CHECKOUT is relative (config does not check it)", async () => {
    const s = await setup();
    vi.stubEnv("ORCA_SERVICE_CHECKOUT", relative(process.cwd(), s.checkout));
    const { result, stdout } = await captureStreams(() => main([...install.slice(0, 2), "--dry-run", ...install.slice(2)]));
    expect(result).toBe(0);
    expect(stdout).toContain(`"entry": "${join(s.checkout, "dist", "cli.js")}"`);
  });

  it("install writes the files 0600, loads the LaunchAgent and waits for the panel to answer (spec §9)", async () => {
    const s = await setup();
    const url = await answeringPanel();
    // launchctl returned 0 before the panel was up: the first poll misses, the panel appears during the wait.
    const wait = seams(() => plantPanel(s.paths, url, 4242));
    const { result, stdout } = await run("install", install.slice(2), wait);
    expect(result).toBe(0);
    expect(wait.slept()).toBeGreaterThan(0);
    expect(stdout).toContain(`orca panel: answering at ${url} (pid 4242)`);
    expect((JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { args: string[] }).args).toEqual(install.slice(2));
    expect([statSync(s.paths.panelDir).mode & 0o777, statSync(s.paths.configFile).mode & 0o777]).toEqual([0o700, 0o600]);
    expect(await s.fake.calls()).toEqual(["launchctl managername", "launchctl bootout gui/" + process.getuid!() + "/dev.orca.panel.cmd",
      "launchctl enable gui/" + process.getuid!() + "/dev.orca.panel.cmd", `launchctl bootstrap gui/${process.getuid!()} ${s.paths.plistFile}`]);
  });

  it("install, start and restart do not trust launchctl's 0: no answer within the wait is exit 1, naming what was checked", async () => {
    const s = await setup();
    const installed = await run("install", install.slice(2), seams());
    expect(installed.result).toBe(1);
    expect(installed.stderr).toContain(`orca panel: launchd accepted install, but no panel answered through ${s.paths.panelJson} within 1000 ms (no panel.json at ${s.paths.panelJson})`);
    const started = await run("start", [], seams());
    expect(started.result).toBe(1);
    expect(started.stderr).toContain("launchd accepted start, but no panel answered");
    const restarted = await run("restart", [], seams());
    expect(restarted.result).toBe(1);
    expect(restarted.stderr).toContain("launchd accepted restart, but no panel answered");
  });

  it("install selects a verified current artifact instead of the checkout's dist", async () => {
    const s = await setup();
    const artifact = join(s.paths.panelDir, "releases", "abc-2026");
    await artifactFixture(artifact);
    await writeFile(join(s.paths.panelDir, "releases", "current"), `${artifact}\n`);
    const url = await answeringPanel();
    const wait = seams(() => plantPanel(s.paths, url, 4242));
    expect((await run("install", install.slice(2), wait)).result).toBe(0);
    expect((JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { entry: string }).entry).toBe(join(artifact, "dist", "cli.js"));
  });

  // Ruling: the approved Task 2 rewrite retains the installed-entry and restart assertions but stages actual
  // artifacts in both tests. A raw pointer to a checkout was never a target `release use` could select.
  it("restart from one artifact to another does not run checkout freshness checks", async () => {
    const s = await setup();
    const a = join(s.paths.panelDir, "releases", "a-1");
    const b = join(s.paths.panelDir, "releases", "b-2");
    await artifactFixture(a);
    await artifactFixture(b);
    await writeFile(join(s.paths.panelDir, "releases", "current"), `${a}\n`);
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    await writeFile(join(s.paths.panelDir, "releases", "current"), `${b}\n`);
    const restarted = await run("restart", [], seams(() => plantPanel(s.paths, url, 4243)));
    expect(restarted.result).toBe(0);
    expect((JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { entry: string }).entry).toBe(join(b, "dist", "cli.js"));
  });

  it.each([
    ["changed bytes", "dist/cli.js", "release-file-changed"],
    ["missing entry", "dist/cli.js", "release-file-missing"],
    ["missing manifest", "manifest.json", "release-manifest-missing"],
  ])("restart refuses a selected artifact with %s before writing service files", async (kind, path, code) => {
    const s = await setup();
    const a = join(s.paths.panelDir, "releases", "a-1");
    const b = join(s.paths.panelDir, "releases", "b-2");
    await artifactFixture(a);
    await artifactFixture(b);
    await writeFile(join(s.paths.panelDir, "releases", "current"), `${a}\n`);
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    const before = readFileSync(s.paths.configFile, "utf8");
    await writeFile(join(s.paths.panelDir, "releases", "current"), `${b}\n`);
    if (kind === "changed bytes") await writeFile(join(b, path), "changed\n");
    else await rm(join(b, path));
    const restarted = await run("restart", [], seams(() => plantPanel(s.paths, url, 4243)));
    expect(restarted.result).toBe(1);
    expect(restarted.stderr).toContain(code);
    expect(readFileSync(s.paths.configFile, "utf8")).toBe(before);
  });

  it("restart does not count the panel from before it; a new pid answering is success", async () => {
    const s = await setup();
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    const stale = await run("restart", [], seams());
    expect(stale.result).toBe(1);
    expect(stale.stderr).toContain("only the panel from before the restart (pid 4242) answered");
    const fresh = await run("restart", [], seams(() => plantPanel(s.paths, url, 4343)));
    expect(fresh.result).toBe(0);
    expect(fresh.stdout).toContain("(pid 4343)");
  });

  /**
   * Issue #72 follow-up: restart rewrites the files from service.json and keeps its PATH. A service.json written before
   * the #72 fix has no agent directories on it, so omp (`#!/usr/bin/env bun`) died under the service with
   * control-peer-exit while restart said nothing. Restart is not install: it does not recompute PATH, but it says when
   * the stored PATH lacks a directory the agents table it names needs, and still restarts.
   */
  it("restart warns when the stored PATH lacks a directory the agents table needs, and restarts all the same", async () => {
    const s = await setup();
    const dir = async (name: string) => { const d = join(s.r, name); await mkdir(d); return d; };
    const ompBin = await dir("omp-bin"), bunBin = await dir("bun-bin");
    await writeFile(join(ompBin, "omp"), "#!/usr/bin/env bun\n", { mode: 0o755 });
    await writeFile(join(bunBin, "bun"), "\0binary", { mode: 0o755 });
    const table = join(s.r, "agents.json");
    const writeTable = (installations: Record<string, unknown>) =>
      writeFileSync(table, JSON.stringify({ schema: "ccloop-agents-table-v1", installations }));
    writeTable({ omp: { kind: "omp", command: [join(ompBin, "omp")] } });
    vi.stubEnv("ORCA_AGENTS_TABLE", table);
    vi.stubEnv("PATH", `${bunBin}:${process.env.PATH}`);
    vi.stubEnv("SHELL", ""); // the login shell cannot be asked, so the stored PATH stands (P3)
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);

    // Freshly installed: PATH already carries both directories, so restart has nothing to say.
    const current = await run("restart", [], seams(() => plantPanel(s.paths, url, 4343)));
    expect(current.result).toBe(0);
    expect(current.stderr).not.toContain("lacks");

    // A command directory that does not exist is one install leaves out too: re-running install would not add it,
    // so restart must not ask for it.
    writeTable({ omp: { kind: "omp", command: [join(ompBin, "omp")] }, gone: { kind: "claude", command: [join(s.r, "no-such-dir", "claude")] } });
    const absent = await run("restart", [], seams(() => plantPanel(s.paths, url, 4444)));
    expect(absent.stderr).not.toContain("lacks");

    // The service.json a pre-#72 install wrote: node's dir and the system dirs only.
    const config = JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { env: Record<string, string> };
    config.env.PATH = config.env.PATH!.split(":").filter((d) => d !== ompBin && d !== bunBin).join(":");
    writeFileSync(s.paths.configFile, JSON.stringify(config));
    const stale = await run("restart", [], seams(() => plantPanel(s.paths, url, 4545)));
    expect(stale.result).toBe(0); // a warning, not a failure
    expect(stale.stderr).toContain(`orca panel: warning: the service PATH in ${s.paths.configFile} lacks ${ompBin}, ${bunBin}`);
    expect(stale.stderr).toContain(table);
    expect(stale.stderr).toContain("re-run orca panel install");
    expect(stale.stderr).toContain("your login shell's PATH could not be read (SHELL is not set); restart keeps the stored one");
    expect(readFileSync(s.paths.envFile, "utf8")).not.toContain(bunBin);
  });

  // Tester #807, spec 2026-12-24 checks decide P1-P2: the service's PATH is the person's, as their login shell sets it.
  it("install and restart put the login shell's directories first and add what it lacks", async () => {
    const s = await setup();
    const mine = join(s.r, "mine"), later = join(s.r, "later");
    await mkdir(mine); await mkdir(later);
    writeFileSync(s.loginPath, `${mine}:/usr/bin:relative:${join(s.r, "gone")}:/bin`);
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    const pathOf = () => (JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { env: Record<string, string> }).env.PATH!.split(":");
    expect(pathOf().slice(0, 3)).toEqual([mine, "/usr/bin", "/bin"]);
    expect(pathOf()).toContain(dirname(process.execPath));
    writeFileSync(s.loginPath, `${later}:${mine}:/usr/bin:/bin`);
    const again = await run("restart", [], seams(() => plantPanel(s.paths, url, 4343)));
    expect(pathOf().slice(0, 4)).toEqual([later, mine, "/usr/bin", "/bin"]);
    expect(again.stdout).toContain("the service PATH now follows your login shell");
    expect(readFileSync(s.paths.envFile, "utf8")).toContain(later);
    expect((await run("restart", [], seams(() => plantPanel(s.paths, url, 4444)))).stdout).not.toContain("now follows");
  });

  /**
   * Tester #523: pulling new sources and restarting without `npm run build` left the panel on the old dist and the Web UI
   * on the old bundle, and restart said nothing. It now names each stale build with the build command -- and restarts
   * all the same (a warning, never a refusal).
   */
  it("restart warns, by name, when the dist or the Web bundle is older than the sources, and restarts all the same", async () => {
    const s = await setup();
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    // Both built from the current sources: nothing to say (setup's own freshWebBundle; a criterion seen green first).
    const fresh = await run("restart", [], seams(() => plantPanel(s.paths, url, 4343)));
    expect(fresh.result).toBe(0);
    expect(fresh.stderr).not.toContain("warning");
    // A source edited after the build: dist and bundle are both stale.
    await writeFile(join(s.checkout, "src", "a.ts"), "export const changed = 1;\n");
    await utimes(join(s.checkout, "src", "a.ts"), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
    await writeFile(join(s.checkout, "web", "src", "main.tsx"), "export const changed = 1;\n");
    const stale = await run("restart", [], seams(() => plantPanel(s.paths, url, 4444)));
    // mutation: refuse the restart on a stale build -> result 1, red
    expect(stale.result).toBe(0);
    // mutation: drop the checkDist call from restart -> no service-dist-stale line, red
    expect(stale.stderr).toContain(`orca panel: warning: service-dist-stale: ${join(s.checkout, "src", "a.ts")} is newer than ${join(s.checkout, "dist", "cli.js")}`);
    // mutation: drop the Web bundle check from restart -> no web bundle line, red
    expect(stale.stderr).toContain("orca panel: warning: web bundle: stale: the sources' content no longer matches");
    expect(stale.stderr).toContain("run npm run build, then orca panel restart again");
    expect(stale.stdout).toContain("(pid 4444)");
  });

  it("restart says nothing about agent directories when service.json names no agents table (the service runs no agents)", async () => {
    const s = await setup();
    const url = await answeringPanel();
    expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
    const restarted = await run("restart", [], seams(() => plantPanel(s.paths, url, 4343)));
    expect(restarted.result).toBe(0);
    expect(restarted.stderr).not.toContain("warning");
  });

  /**
   * Incident (session 308b874c, 2026-10-20): a re-install from a shell that lacked variables the installed service had
   * captured rebuilt service.json from that shell only and silently dropped CCMEM_DATA_ROOT, ORCA_CCMEM_BIN and others,
   * turning off the Memory page and skills. A re-install keeps what the shell does not set; what it sets, even to empty,
   * wins (empty is how one is dropped), and the kept names are said once on stderr, never their values.
   */
  describe("a re-install keeps the captured variables this shell does not set", () => {
    const readConfig = (paths: ServicePaths) => JSON.parse(readFileSync(paths.configFile, "utf8")) as { env: Record<string, string> };
    const dryRun = () => captureStreams(() => main([...install.slice(0, 2), "--dry-run", ...install.slice(2)]));
    async function installed() {
      const s = await setup();
      vi.stubEnv("ORCA_SYNCSKILL_BIN", "/opt/syncskill/bin/syncskill");
      vi.stubEnv("ORCA_CCLOOP_BIN", "/opt/ccloop/bin/ccloop");
      expect((await run("install", install.slice(2), seams())).result).toBe(1); // no panel answers; the files are written
      return s;
    }

    it("keeps an unset one, drops an empty one, lets a set one win, and names only the kept ones", async () => {
      const s = await installed();
      const controlDir = process.env.ORCA_CONTROL_DIR!;
      vi.stubEnv("ORCA_CCMEM_BIN", undefined); // unset: kept
      vi.stubEnv("CCMEM_DATA_ROOT", undefined); // unset: kept
      vi.stubEnv("ORCA_SYNCSKILL_BIN", ""); // explicitly empty: dropped, as before
      vi.stubEnv("ORCA_CCLOOP_BIN", "/opt/ccloop-next/bin/ccloop"); // explicitly set: wins
      const { result, stderr } = await run("install", install.slice(2), seams());
      expect(result).toBe(1);
      const env = readConfig(s.paths).env;
      expect(env.ORCA_CCMEM_BIN).toBe("/usr/local/bin/ccmem");
      expect(env.CCMEM_DATA_ROOT).toBeDefined();
      expect(env.ORCA_SYNCSKILL_BIN).toBeUndefined();
      expect(env.ORCA_CCLOOP_BIN).toBe("/opt/ccloop-next/bin/ccloop");
      expect(env.ORCA_CONTROL_DIR).toBe(controlDir);
      expect(readFileSync(s.paths.envFile, "utf8")).toContain('ORCA_CCMEM_BIN="/usr/local/bin/ccmem"');
      const lines = stderr.split("\n").filter((line) => line.startsWith("orca panel: kept"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toBe(`orca panel: kept ORCA_CCMEM_BIN, CCMEM_DATA_ROOT from ${s.paths.configFile} (this shell does not set them); set one to empty (e.g. ORCA_CCMEM_BIN=) to drop it`);
      expect(lines[0]).not.toContain("/usr/local/bin/ccmem");
    });

    it("--dry-run prints the merged result and writes nothing", async () => {
      const s = await installed();
      const before = readFileSync(s.paths.configFile, "utf8");
      vi.stubEnv("ORCA_CCMEM_BIN", undefined);
      const { result, stdout, stderr } = await dryRun();
      expect(result).toBe(0);
      expect(stdout).toContain('"ORCA_CCMEM_BIN": "/usr/local/bin/ccmem"');
      expect(stdout).toContain('ORCA_CCMEM_BIN="/usr/local/bin/ccmem"');
      expect(stderr).toContain("orca panel: kept ORCA_CCMEM_BIN from");
      expect(readFileSync(s.paths.configFile, "utf8")).toBe(before);
    });

    it("a kept value is checked as a shell value is: a relative one is refused", async () => {
      const s = await installed();
      const config = readConfig(s.paths);
      config.env.ORCA_CCMEM_BIN = "bin/ccmem";
      writeFileSync(s.paths.configFile, JSON.stringify({ ...config }));
      vi.stubEnv("ORCA_CCMEM_BIN", undefined);
      const { result, stderr } = await run("install", install.slice(2), seams());
      expect(result).toBe(1);
      expect(stderr).toContain("rejected: service-path-not-absolute: ORCA_CCMEM_BIN=bin/ccmem");
    });

    it("an invalid stored service.json is warned about and the shell alone decides, as before", async () => {
      const s = await installed();
      writeFileSync(s.paths.configFile, "{not json");
      vi.stubEnv("ORCA_CCMEM_BIN", undefined);
      const { stdout, stderr } = await dryRun();
      expect(stderr).toContain(`orca panel: warning: could not read the installed ${s.paths.configFile}, so nothing is kept from it (service-config-invalid`);
      expect(stderr).not.toContain("orca panel: kept");
      expect(stdout).not.toContain("ORCA_CCMEM_BIN");
    });

    it("a first install (no service.json) keeps nothing and says nothing about it", async () => {
      await setup();
      const { result, stderr } = await dryRun();
      expect(result).toBe(0);
      expect(stderr).not.toContain("orca panel: kept");
      expect(stderr).not.toContain("could not read");
    });
  });

  it("the detached manager's install starts nothing, so it does not wait for a panel", async () => {
    await setup();
    vi.stubEnv("ORCA_SERVICE_MANAGER", "detached");
    const wait = seams();
    const { result, stdout } = await run("install", install.slice(2), wait);
    expect([result, wait.slept()]).toEqual([0, 0]);
    expect(stdout).toContain("start it with orca panel start --detach");
  });

  it("the agent skill says the service commands are the human's (spec §7)", () => {
    // Ruling: human approved rewriting all necessary criteria, Orca session 7753e97d, 2026-10-27. `status` and `logs`
    // only read the service; the old wording said all seven change it (review finding 9).
    expect(readFileSync("skills/orca-control/SKILL.md", "utf8")).toContain("`orca panel install|uninstall|start|stop|restart|status|logs` are the human's (`status` and `logs` only read it; the others change the running service). Never run them; ask the human.");
  });

  it("a re-install does not count the panel that answered before it (a still-running old panel has the old args)", async () => {
    const s = await setup();
    const url = await answeringPanel();
    await mkdir(s.paths.panelDir, { mode: 0o700 });
    plantPanel(s.paths, url, 4242);
    const stale = await run("install", install.slice(2), seams());
    expect(stale.result).toBe(1);
    expect(stale.stderr).toContain("only the panel from before the install (pid 4242) answered");
    const fresh = await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4343)));
    expect([fresh.result, fresh.stdout.includes("(pid 4343)")]).toEqual([0, true]);
  });

  it("on Linux, status and logs leave linger as it is and say it is off (the skill calls status safe)", async () => {
    const s = await setup();
    vi.stubEnv("ORCA_SERVICE_MANAGER", "systemd");
    await s.fake.output("loginctl", "show-user", "Linger=no\n");
    await mkdir(dirname(s.paths.unitFile), { recursive: true });
    await writeFile(s.paths.unitFile, "[Unit]\n");
    const status = await captureStreams(() => main(["panel", "status"]));
    const logs = await captureStreams(() => main(["panel", "logs"]));
    expect([status.result, logs.result]).toEqual([1, 0]);
    for (const { stderr } of [status, logs]) expect(stderr).toContain("orca panel: linger is off for");
    expect((await s.fake.calls()).filter((c) => c.startsWith("loginctl"))).toEqual(Array(2).fill(expect.stringMatching(/^loginctl show-user .* -p Linger$/)));
  });

  it("a failed enable names the next step: re-run orca panel install", async () => {
    const s = await setup();
    await s.fake.codes("launchctl", "enable", [1]);
    const { result, stderr } = await run("install", install.slice(2), seams());
    expect(result).toBe(1);
    expect(stderr).toContain("launchctl enable exited 1");
    expect(stderr).toContain("re-run orca panel install");
  });

  it("status reports a running job whose panel does not answer as not answering, exit 1", async () => {
    const s = await setup();
    // Installed means the plist exists (status never infers it from the manager's answer).
    await mkdir(join(s.r, "la"));
    await writeFile(s.paths.plistFile, "plist\n");
    await s.fake.output("launchctl", "print", "\tstate = running\n\tpid = 4242\n");
    const { result, stdout } = await captureStreams(() => main(["panel", "status"]));
    expect(result).toBe(1);
    expect(stdout).toContain("manager: launchd running pid=4242");
    expect(stdout).toContain("panel: not answering");
  });

  it("status without the manager's file is service-not-installed, even when the manager answers (systemctl show exits 0 for a missing unit)", async () => {
    const s = await setup();
    await s.fake.output("launchctl", "print", "\tstate = running\n\tpid = 4242\n");
    const launchdStatus = await captureStreams(() => main(["panel", "status"]));
    expect([launchdStatus.result, launchdStatus.stdout]).toEqual([1, ""]);
    expect(launchdStatus.stderr).toContain(`rejected: service-not-installed: ${s.paths.plistFile} does not exist`);
    vi.stubEnv("ORCA_SERVICE_MANAGER", "systemd");
    await s.fake.output("systemctl", "show", "ActiveState=inactive\nSubState=dead\nMainPID=0\nNRestarts=0\n");
    const systemdStatus = await captureStreams(() => main(["panel", "status"]));
    expect([systemdStatus.result, systemdStatus.stdout]).toEqual([1, ""]);
    expect(systemdStatus.stderr).toContain(`rejected: service-not-installed: ${s.paths.unitFile} does not exist`);
  });

  it("the detached manager is installed when run.sh exists", async () => {
    const s = await setup();
    vi.stubEnv("ORCA_SERVICE_MANAGER", "detached");
    const missing = await captureStreams(() => main(["panel", "status"]));
    expect([missing.result, missing.stdout]).toEqual([1, ""]);
    expect(missing.stderr).toContain(`rejected: service-not-installed: ${s.paths.runScript} does not exist`);
    await mkdir(s.paths.panelDir, { mode: 0o700 });
    await writeFile(s.paths.runScript, "exit 0\n");
    const present = await captureStreams(() => main(["panel", "status"]));
    expect(present.stdout).toContain("manager: detached not loaded pid=-");
  });

  it("logs answers 0 or 1: the tool's own non-zero code (130 on Ctrl-C) is 1 (global exit codes)", async () => {
    const s = await setup();
    await s.fake.codes("tail", "-n", [130, 0]);
    expect((await run("logs", ["-n", "5"])).result).toBe(1);
    expect((await run("logs", ["-n", "5"])).result).toBe(0);
    expect(await s.fake.calls()).toEqual([`tail -n 5 ${s.paths.outLog} ${s.paths.errLog}`, `tail -n 5 ${s.paths.outLog} ${s.paths.errLog}`]);
  });

  it("refuses bad arguments and an unknown manager by name", async () => {
    await setup();
    expect((await captureStreams(() => main(["panel", "logs", "-n", "x"]))).stderr).toContain("service-argument-invalid");
    expect((await captureStreams(() => main(["panel", "stop", "--now"]))).stderr).toContain("service-argument-invalid");
    vi.stubEnv("ORCA_SERVICE_MANAGER", "upstart");
    expect((await captureStreams(() => main(["panel", "status"]))).stderr).toContain("service-manager-invalid");
  });

  it("panel run is the foreground panel, and the old form is its alias", async () => {
    for (const argv of [["panel", "run", "--port", "0"], ["panel", "--port", "0"]]) {
      const { result, stderr } = await captureStreams(() => main(argv));
      expect([result, stderr.includes("no-viewer-identity")]).toEqual([1, true]);
    }
  });
});

describe("manager selection (spec §2, plan D14)", () => {
  it("launchd on macOS, systemd when the user manager answers, detached otherwise; --detach forces detached", async () => {
    const r = await mkdtemp(join(tmpdir(), "ms-"));
    roots.push(r);
    const fake = await fakeTools(r);
    const env = { ...process.env, ...fake.env, ORCA_SERVICE_MANAGER: "" };
    const pick = (platform: NodeJS.Platform, detach = false) => selectManager({ env, platform, detach, run: runTool, uid: process.getuid!() }).manager.kind;
    expect(pick("darwin")).toBe("launchd");
    expect(pick("darwin", true)).toBe("detached");
    expect(pick("linux")).toBe("systemd");
    await fake.codes("systemctl", "show-environment", [1]);
    expect(pick("linux")).toBe("detached");
    expect(() => pick("win32")).toThrow(expect.objectContaining({ code: "service-platform-unsupported" }));
  });

  it("start without a manager found needs --detach typed (plan D14); a chosen detached manager does not", async () => {
    expect([startNeedsDetach("detached", true, false), startNeedsDetach("detached", true, true), startNeedsDetach("detached", false, false),
      startNeedsDetach("launchd", true, false), startNeedsDetach("systemd", true, false)]).toEqual([true, false, false, false, false]);
    // Through the command on a Linux host whose user manager does not answer (unreachable on this macOS host otherwise).
    const s = await setup();
    vi.stubEnv("ORCA_SERVICE_MANAGER", "");
    await s.fake.codes("systemctl", "show-environment", [1, 1]);
    const refused = await run("start", [], { platform: "linux" });
    expect(refused.result).toBe(1);
    expect(refused.stderr).toContain("rejected: service-detach-required: no service manager here; orca panel start --detach");
    const typed = await run("start", ["--detach"], { platform: "linux" });
    expect([typed.result, typed.stderr]).toEqual([1, "orca panel: not installed (no run.sh); run orca panel install first\n"]);
  });
});
