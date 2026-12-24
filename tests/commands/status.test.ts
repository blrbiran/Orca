import { currentWorkFacts } from "../../src/control/workHealth.js";
// CLI v2 spec §8 (plan Task 12): `orca status` prints one line per check, `ok|warn|fail <subject>: <fact>`, exit 1 on any
// fail and 0 otherwise (warnings included); `orca doctor` runs the same checks plus slower ones and prints one line
// saying what to do per failure; `orca version` prints the CLI's version. Both are read-only: they never start, fix or
// write anything -- the tree under a temp HOME is the same before and after (Rule 17: never the person's ~/.orca).
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ccloopBinCheck, DOCTOR_CHECKS, orcaModesCheck, runDoctor, staleSocketsCheck } from "../../src/commands/doctor.js";
import { runRegistered } from "../../src/commands/run.js";
import { projectsCheck, runStatus, agentsTableCheck, ccmemCheck, panelSocketCheck, schemaCheck, skillCheck, STATUS_CHECKS, workHealthCheck, type Check, type CheckContext } from "../../src/commands/status.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";
import { fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const CHECKOUT = resolve(import.meta.dirname, "..", "..");
const VERSION = (JSON.parse(readFileSync(join(CHECKOUT, "package.json"), "utf8")) as { version: string }).version;

// Rule 17 guard: nothing in this file touches the person's real ~/.orca.
const REAL = join(homedir(), ".orca");
const stamp = (): string => (existsSync(REAL) ? String(statSync(REAL).mtimeMs) : "absent");
let before = "";
beforeAll(() => { before = stamp(); });
afterAll(() => { expect(stamp()).toBe(before); });

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
/** A temp HOME with every Orca path relocated into it, so the default checks read only what this test made. */
function sandbox(): { home: string; env: NodeJS.ProcessEnv } {
  // Short: a unix socket path must fit in 104 bytes on macOS.
  const home = realpathSync(mkdtempSync(join(tmpdir(), "st-")));
  roots.push(home);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: home,
    ORCA_PANEL_DIR: join(home, ".orca", "panel"), ORCA_CONTROL_DIR: join(home, ".orca", "control"),
    ORCA_AGENTS_TABLE: join(home, ".orca", "agents.json"), ORCA_PERSON_DIR: join(home, ".orca", "person"),
    ORCA_PROJECTS_FILE: join(home, ".orca", "projects.json"),
    ORCA_LAUNCH_AGENTS_DIR: join(home, "LaunchAgents"), XDG_CONFIG_HOME: join(home, ".config"),
    ORCA_SERVICE_LABEL: "dev.orca.status-test", ORCA_SERVICE_UNIT: "orca-status-test",
  };
  return { home, env };
}

function capture(env: NodeJS.ProcessEnv = {}): { io: CommandIo; out: () => string } {
  const out: string[] = [];
  return { io: { stdout: (t) => out.push(t), stderr: (t) => out.push(t), env, cwd: CHECKOUT, stdinIsTTY: false }, out: () => out.join("") };
}

const args = (json = false): ParsedArgs => ({ positionals: {}, flags: {}, global: { json, quiet: false, verbose: false, help: false, asPerson: false } });
const fixed = (level: "ok" | "warn" | "fail", subject: string, fact: string, fix?: string): Check =>
  async () => ({ level, subject, fact, ...(fix === undefined ? {} : { fix }) });

/** A work-health-v3 answer (src/control/workHealth.ts), all zero unless named. */
const health = (over: Record<string, unknown>) => ({ status: 200, body: { schema: "orca-control-work-health-v3", openGroups: 0, blocked: 0, stopped: 0,
  refused: 0, blockers: 0, needsYou: [], dispatchBlocked: false, unreadableGroups: 0, blockersIncomplete: false, ...over } });

describe("orca status (spec §8)", () => {
  it("all ok: one `ok <subject>: <fact>` line per check, exit 0", async () => {
    const { io, out } = capture();
    expect(await printed(runStatus, args(), io, [fixed("ok", "panel", "answering"), fixed("ok", "ccloop", "pinned")])).toBe(0);
    expect(out()).toBe("ok panel: answering\nok ccloop: pinned\n");
  });

  it("a warning is printed and still exits 0", async () => {
    const { io, out } = capture();
    expect(await printed(runStatus, args(), io, [fixed("ok", "panel", "answering"), fixed("warn", "ccmem", "ORCA_CCMEM_BIN is not set")])).toBe(0);
    expect(out()).toContain("warn ccmem: ORCA_CCMEM_BIN is not set\n");
  });

  it("one fail exits 1; a check that throws is a fail by name, not a crash", async () => {
    const { io, out } = capture();
    expect(await printed(runStatus, args(), io, [fixed("ok", "panel", "answering"), fixed("fail", "schema", "store 17, CLI 16")])).toBe(1);
    expect(out()).toContain("fail schema: store 17, CLI 16\n");
    const thrown = capture();
    expect(await printed(runStatus, args(), thrown.io, [async () => { throw new Error("boom"); }])).toBe(1);
    expect(thrown.out()).toMatch(/^fail check: .*boom/m);
  });

  it("--json prints one orca-cli-response-v1 line carrying every check", async () => {
    const { io, out } = capture();
    expect(await printed(runStatus, args(true), io, [fixed("warn", "ccmem", "unset")])).toBe(0);
    expect(out().split("\n").filter(Boolean)).toHaveLength(1);
    expect(JSON.parse(out())).toEqual({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-status-v1", checks: [{ level: "warn", subject: "ccmem", fact: "unset" }] } });
  });

  it("skill: an installed copy whose version: differs from the CLI's is `fail skill: …`; a matching one is ok; none found is a warning", async () => {
    const { home, env } = sandbox();
    const ctx: CheckContext = { env, checkout: CHECKOUT };
    expect((await skillCheck(ctx)).level).toBe("warn");
    const dir = join(home, ".claude", "skills", "orca-control");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: orca-control\nversion: ${VERSION}\n---\n# x\n`);
    expect(await skillCheck(ctx)).toMatchObject({ level: "ok", subject: "skill" });
    writeFileSync(join(dir, "SKILL.md"), "---\nname: orca-control\nversion: 0.0.0-old\n---\n# x\n");
    const failed = await skillCheck(ctx);
    expect(failed).toMatchObject({ level: "fail", subject: "skill" });
    expect(failed.fact).toContain("0.0.0-old");
    expect(failed.fact).toContain(VERSION);
    const { io, out } = capture(env);
    expect(await printed(runStatus, args(), io, [skillCheck])).toBe(1);
    expect(out()).toMatch(/^fail skill: /m);
  });

  /** Run the real build-stamp writer, so the criterion exercises the producer and the reader, not a hand-written digest. */
  const writeBuildStamp = (home: string): Promise<string> => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(home, "web", "build-stamp.mjs"), join(home, "web")], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("close", (code) => (code === 0 ? resolve(home) : reject(new Error(`build-stamp exited ${code}: ${stderr}`))));
  });

  /**
   * Rewritten for #523's content digest (human-authorized 2026-11-29: "这次批准改写所有必要的判据"). The criterion used to
   * prove staleness with `utimesSync`; mtime is exactly what #523 says cannot carry the answer (`git checkout` resets it
   * to the checkout time, so a bundle built afterwards looked stale and a bundle copied between trees looked fine).
   * What it still pins: a missing bundle warns, a bundle that does not match its sources warns, a matching one is ok, and
   * an edit to a source after the build warns again. The setters changed from clocks to bytes.
   */
  it("reports a missing or stale Web build and clears the warning after a rebuild (#523)", async () => {
    const { home, env } = sandbox();
    const source = join(home, "web", "src", "page.tsx");
    const index = join(home, "web", "dist", "index.html");
    mkdirSync(join(home, "web", "src"), { recursive: true });
    mkdirSync(join(home, "web", "dist"));
    copyFileSync(join(CHECKOUT, "web", "build-stamp.mjs"), join(home, "web", "build-stamp.mjs"));
    writeFileSync(source, "source");
    const check = STATUS_CHECKS.find((candidate) => candidate.name === "webBuildCheck");
    expect(check, "status and doctor must include a Web build check").toBeDefined();
    const ctx = { env, checkout: home };
    expect(await check!(ctx)).toMatchObject({ subject: "web", level: "warn", fact: expect.stringContaining("missing") });
    // A bundle with no stamp predates the stamp: named, never a silent ok.
    writeFileSync(index, "build");
    expect(await check!(ctx)).toMatchObject({ subject: "web", level: "warn", fact: expect.stringContaining("build stamp") });
    // A stamp over the current content is ok.
    await writeBuildStamp(home);
    expect(await check!(ctx)).toMatchObject({ subject: "web", level: "ok" });
    // A source edit after the build is stale -- by content, whatever the clock says.
    const before = statSync(source).mtimeMs;
    writeFileSync(source, "changed");
    utimesSync(source, before / 1000, before / 1000);
    expect(await check!(ctx)).toMatchObject({ level: "warn", fact: expect.stringContaining("no longer matches") });
    expect(await check!(ctx)).toMatchObject({ fact: expect.stringContaining("npm run build") });
    // Rebuilding clears it.
    await writeBuildStamp(home);
    expect(await check!(ctx)).toMatchObject({ level: "ok" });
  });

  /**
   * #644 R8-5 (review finding 10): the bundle carries src/shared modules web/src value-imports, and what those import in
   * turn. A stamp over web/** alone called a bundle fresh after such a module changed. A type-only import is erased from
   * the bundle, so editing its target must not call the bundle stale.
   */
  it("an edit to a src module the bundle value-imports, directly or transitively, is stale; a type-only import is not (#644 R8-5)", async () => {
    const { home, env } = sandbox();
    mkdirSync(join(home, "web", "src"), { recursive: true });
    mkdirSync(join(home, "web", "dist"));
    mkdirSync(join(home, "src", "shared"), { recursive: true });
    mkdirSync(join(home, "src", "control"), { recursive: true });
    copyFileSync(join(CHECKOUT, "web", "build-stamp.mjs"), join(home, "web", "build-stamp.mjs"));
    writeFileSync(join(home, "web", "src", "page.tsx"), [
      'import { paths } from "../../src/shared/paths.js";',
      'import type { View } from "../../src/control/view.js";',
      "export const page = (view: View) => paths(view);",
    ].join("\n"));
    writeFileSync(join(home, "src", "shared", "paths.ts"), 'import { LEAF } from "./leaf.js";\nexport const paths = (v: unknown) => [LEAF, v];\n');
    writeFileSync(join(home, "src", "shared", "leaf.ts"), 'export const LEAF = "a";\n');
    writeFileSync(join(home, "src", "control", "view.ts"), "export type View = { id: string };\n");
    writeFileSync(join(home, "web", "dist", "index.html"), "build");
    const check = STATUS_CHECKS.find((candidate) => candidate.name === "webBuildCheck")!;
    const ctx = { env, checkout: home };
    await writeBuildStamp(home);
    expect(await check(ctx)).toMatchObject({ level: "ok" });
    writeFileSync(join(home, "src", "control", "view.ts"), "export type View = { id: string; other: number };\n");
    expect(await check(ctx), "a type-only import's target is not a bundle input").toMatchObject({ level: "ok" });
    writeFileSync(join(home, "src", "shared", "leaf.ts"), 'export const LEAF = "b";\n');
    expect(await check(ctx)).toMatchObject({ level: "warn", fact: expect.stringContaining("no longer matches") });
    await writeBuildStamp(home);
    expect(await check(ctx)).toMatchObject({ level: "ok" });
    writeFileSync(join(home, "src", "shared", "paths.ts"), 'import { LEAF } from "./leaf.js";\nexport const paths = (v: unknown) => [v, LEAF];\n');
    expect(await check(ctx)).toMatchObject({ level: "warn", fact: expect.stringContaining("no longer matches") });
  });

  it("a running panel serving an older bundle than the one on disk is named, with the restart (#523)", async () => {
    // The tester's residual: `npm run build` without `orca panel restart` -- status read the disk (fresh) and said ok,
    // while the panel kept the bundle it loaded at start. The panel serves its build-stamp.json; status compares the two.
    const { home, env } = sandbox();
    mkdirSync(join(home, "web", "src"), { recursive: true });
    mkdirSync(join(home, "web", "dist"));
    copyFileSync(join(CHECKOUT, "web", "build-stamp.mjs"), join(home, "web", "build-stamp.mjs"));
    writeFileSync(join(home, "web", "src", "page.tsx"), "source");
    writeFileSync(join(home, "web", "dist", "index.html"), "build");
    await writeBuildStamp(home);
    const onDisk = (JSON.parse(readFileSync(join(home, "web", "dist", "build-stamp.json"), "utf8")) as { digest: string }).digest;
    let served = "sha256:older";
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      if (req.url === "/build-stamp.json") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ v: 1, digest: served }));
      else res.writeHead(200).end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const port = (server.address() as { port: number }).port;
      mkdirSync(env.ORCA_PANEL_DIR!, { recursive: true });
      writeFileSync(join(env.ORCA_PANEL_DIR!, "panel.json"), JSON.stringify({ pid: 1, startTime: "x", url: `http://127.0.0.1:${port}`, socketPath: null, version: "0" }));
      const check = STATUS_CHECKS.find((candidate) => candidate.name === "webBuildCheck")!;
      // mutation: compare only the disk -> ok, red
      expect(await check({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("the running panel serves another bundle"), fix: "orca panel restart" });
      served = onDisk;
      expect(await check({ env, checkout: home })).toMatchObject({ level: "ok" });
    } finally { await new Promise<void>((done) => server.close(() => done())); }
  });

  it("a source edit that leaves the mtime untouched is still stale, because the comparison is content (#523)", async () => {
    // The tester's exact failure: `git checkout` rewrites a file's mtime, so a clock comparison answers the wrong way in
    // both directions. This pins the direction the old criterion could not: same size, same mtime, different bytes.
    const { home, env } = sandbox();
    const source = join(home, "web", "src", "page.tsx");
    mkdirSync(join(home, "web", "src"), { recursive: true });
    mkdirSync(join(home, "web", "dist"));
    copyFileSync(join(CHECKOUT, "web", "build-stamp.mjs"), join(home, "web", "build-stamp.mjs"));
    writeFileSync(source, "aaaa");
    writeFileSync(join(home, "web", "dist", "index.html"), "build");
    await writeBuildStamp(home);
    const check = STATUS_CHECKS.find((candidate) => candidate.name === "webBuildCheck")!;
    expect(await check({ env, checkout: home })).toMatchObject({ level: "ok" });
    const stampOf = statSync(source);
    writeFileSync(source, "bbbb");
    // Restore both timestamps exactly (the filesystem's granularity is finer than utimesSync's seconds argument, so the
    // comparison allows a millisecond). What the criterion needs is that mtime is unchanged, which this asserts below.
    utimesSync(source, stampOf.atimeMs / 1000, stampOf.mtimeMs / 1000);
    expect(statSync(source).size).toBe(4);
    expect(Math.abs(statSync(source).mtimeMs - stampOf.mtimeMs)).toBeLessThan(1);
    expect(await check({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("no longer matches") });
  });

  // Tester #611: after `npm run build` without `orca panel restart` the panel kept running the backend it loaded at
  // start while every status line said ok. The panel now records a fingerprint of the dist it loaded in panel.json;
  // status compares it with the dist on disk, and separately names sources newer than the dist. The two states have
  // different fixes (restart vs build), so each has its own assertion.
  describe("the running panel's backend code (#611)", () => {
    const serviceCode = (): Check => STATUS_CHECKS.find((candidate) => candidate.name === "serviceCodeCheck")!;
    function checkoutWithDist(home: string): void {
      mkdirSync(join(home, "src", "service"), { recursive: true });
      mkdirSync(join(home, "dist", "service"), { recursive: true });
      writeFileSync(join(home, "src", "cli.ts"), "source");
      writeFileSync(join(home, "src", "service", "panel.ts"), "source");
      // The build is later than every source.
      const past = Date.now() / 1000 - 60;
      utimesSync(join(home, "src", "cli.ts"), past, past);
      utimesSync(join(home, "src", "service", "panel.ts"), past, past);
      writeFileSync(join(home, "dist", "cli.js"), "built");
      writeFileSync(join(home, "dist", "service", "panel.js"), "built");
    }
    function writePanel(env: NodeJS.ProcessEnv, fields: Record<string, unknown>): void {
      mkdirSync(env.ORCA_PANEL_DIR!, { recursive: true });
      writeFileSync(join(env.ORCA_PANEL_DIR!, "panel.json"), JSON.stringify({ pid: 1, startTime: "x", url: "http://127.0.0.1:9", socketPath: null, version: "0", ...fields }));
    }

    it("is one of status's checks", () => {
      expect(STATUS_CHECKS.map((check) => check.name)).toContain("serviceCodeCheck");
    });

    it("a dist rebuilt after the panel started is panel-stale, with the restart; matching it again is ok", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      const { distFingerprint } = await import("../../src/service/distStamp.js");
      const loaded = distFingerprint(home);
      expect(loaded).not.toBeNull();
      writePanel(env, { checkout: home, dist: loaded });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ subject: "service-code", level: "ok" });
      // The tester's injected repro: only the build moves (here: rebuilt with new bytes, a later mtime).
      writeFileSync(join(home, "dist", "service", "panel.js"), "rebuilt");
      const later = Date.now() / 1000 + 5;
      utimesSync(join(home, "dist", "service", "panel.js"), later, later);
      // mutation: drop the fingerprint comparison -> ok, red
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("panel-stale"), fix: "orca panel restart" });
      // A restarted panel records the new fingerprint.
      writePanel(env, { checkout: home, dist: distFingerprint(home) });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "ok" });
    });

    it("sources newer than the dist are dist-stale, with the build (checked before the restart)", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      const { distFingerprint } = await import("../../src/service/distStamp.js");
      writePanel(env, { checkout: home, dist: distFingerprint(home) });
      const future = Date.now() / 1000 + 60;
      utimesSync(join(home, "src", "service", "panel.ts"), future, future);
      // mutation: skip the source scan -> ok, red
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("dist-stale"), fix: expect.stringContaining("npm run build") });
    });

    it("a panel.json from before the fingerprint is named, never a silent ok", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      writePanel(env, {});
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("records no dist fingerprint"), fix: "orca panel restart" });
    });

    it("a selected release is compared with the running entry, not the CLI checkout", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      const releases = join(env.ORCA_PANEL_DIR!, "releases");
      const artifact = join(releases, "selected");
      mkdirSync(join(artifact, "dist"), { recursive: true });
      writeFileSync(join(artifact, "dist", "cli.js"), "built");
      writeFileSync(join(releases, "current"), `${artifact}\n`);
      const { distFingerprint } = await import("../../src/service/distStamp.js");
      writePanel(env, { checkout: home, dist: distFingerprint(home) });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("panel-stale") });
      writePanel(env, { checkout: artifact, dist: "sha256:other" });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("panel-stale") });
      writePanel(env, { checkout: artifact, dist: distFingerprint(artifact) });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "ok", fact: expect.stringContaining("selected release") });
    });

    // One-build spec 2026-12-20 D1' / A7'. Mutations: compare builtAt (a rebuild of the same tree warns) -> red; drop
    // the comparison -> an undeployed tree is ok, red.
    it("with a release selected, a checkout build the release does not hold is named with the deploy", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      const releases = join(env.ORCA_PANEL_DIR!, "releases");
      const artifact = join(releases, "selected");
      mkdirSync(join(artifact, "dist"), { recursive: true });
      writeFileSync(join(artifact, "dist", "cli.js"), "built");
      writeFileSync(join(releases, "current"), `${artifact}\n`);
      const info = (dir: string, treeSha256: string, builtAt: string) => writeFileSync(join(dir, "dist", "build-info.json"),
        JSON.stringify({ schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256, files: 1, builtAt, node: "v22" }));
      info(artifact, "sha256:one", "2026-12-20T00:00:00.000Z");
      info(home, "sha256:one", "2026-12-20T01:00:00.000Z");
      const { distFingerprint } = await import("../../src/service/distStamp.js");
      writePanel(env, { checkout: artifact, dist: distFingerprint(artifact) });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "ok", fact: expect.stringContaining("selected release") });
      info(home, "sha256:two", "2026-12-20T02:00:00.000Z");
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "warn", fact: expect.stringContaining("is not deployed"),
        fix: "orca release build && orca release use --artifact newest" });
    });

    it("a panel started from another checkout is not compared with this one", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      writePanel(env, { checkout: join(home, "elsewhere"), dist: "sha256:other" });
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "ok", fact: expect.stringContaining("elsewhere") });
    });

    it("no service panel: the dist alone is checked, and a fresh one is ok", async () => {
      const { home, env } = sandbox();
      checkoutWithDist(home);
      expect(await serviceCode()({ env, checkout: home })).toMatchObject({ level: "ok" });
    });
  });

  // Rewritten under session 3cfc2e73's ruling (issue 148): status also checks the projects file the panel applied.
  // Ruling (#523, 2026-11-27): 「这次批准改写所有必要的判据。」 Status and doctor also check the Web build.
  // Ruling (#611, 2026-12-01 session eea3b4cf, 人「按你的建议走」on the ordered list): and the panel's backend code.
  it("status runs the spec's checks, including the Web build", () => {
    expect(STATUS_CHECKS.map((check) => check.name)).toEqual([
      "serviceCheck", "panelSocketCheck", "workHealthCheck", "panelHttpCheck", "webBuildCheck", "serviceCodeCheck", "schemaCheck", "agentsTableCheck", "ccloopPinCheck", "ccmemCheck", "skillCheck", "projectsCheck",
    ]);
    // Doctor: the same, then the slower ones.
    expect(DOCTOR_CHECKS.slice(0, STATUS_CHECKS.length)).toEqual(STATUS_CHECKS);
    // Issue 92: plus the ccloop bin the panel would start with (rewritten under 0e13a9b7's ruling to add it).
    // Ruling (tester #469, session 5d3d0c09): the doctor gains the artifact integrity line (spec 2026-11-24 revision), last.
    expect(DOCTOR_CHECKS.slice(STATUS_CHECKS.length).map((check) => check.name)).toEqual(["agentPathCheck", "orcaModesCheck", "staleSocketsCheck", "ccloopBinCheck", "agentWarningsCheck", "artifactIntegrityCheck"]);
  });

  // Issue #182: the service was all ok while five blocked runs waited. Work that needs a person warns, and status still
  // exits 0 -- the check is never a fail. One-build spec 2026-12-20 D4': the facts are the panel's work-health-v3 (the
  // derivation is the panel's own, tests/panel/controlWorkHealth.test.ts); this file pins how the CLI says them.
  it("work health names blocked, stopped, refused and blocked dispatch as one warning", async () => {
    const { env } = sandbox();
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 2, blocked: 2, stopped: 1, refused: 1, blockers: 1, dispatchBlocked: true }) });
    const check = await workHealthCheck({ env, stateDirFlag: p.dir, checkout: CHECKOUT });
    expect(check).toMatchObject({ level: "warn", subject: "work" });
    expect(check.fact).toMatch(/2 blocked tasks/);
    expect(check.fact).toMatch(/1 stopped/);
    expect(check.fact).toMatch(/1 refused persistently/);
    expect(check.fact).toMatch(/1 recovery blocker/);
    expect(check.fact).toMatch(/dispatch blocked/);
  });

  // Tester #552 (human ruling 2026-12-02): a draft waiting for `orca group confirm` whose automatic confirm a person must
  // take over (the panel's `awaitingConfirm`) needs them, and the line says why and what to run.
  it("counts a draft whose automatic confirm waits for a person, with the reason and the command (#552)", async () => {
    const { env } = sandbox();
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 2, needsYou: [{ kind: "confirm", groupId: "g-limited", reason: "limited" }] }) });
    const check = await workHealthCheck({ env, stateDirFlag: p.dir, checkout: CHECKOUT });
    expect(check).toMatchObject({ level: "warn", subject: "work" });
    // mutation: drop the reason list -> no "(g-limited ...)", red.
    expect(check.fact).toContain("2 groups, 0 blocked tasks, 0 stopped, 0 refused persistently, 0 recovery blockers, 1 needing you (g-limited has a token limit, so Orca does not confirm it: confirm to start: orca group confirm g-limited)");
  });

  // #763: "1 needing you" alone sent the person to the panel to find out which group, why, and what to run.
  it("names each waiting group with its reason and the command that answers it, and counts the ones past five", async () => {
    const { env } = sandbox();
    const problem = (n: number) => ({ kind: "problem", groupId: `g${n}`, reason: `reason-${n}`, next: `orca do ${n}` });
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 7, needsYou: [1, 2, 3, 4, 5, 6, 7].map(problem) }) });
    const check = await workHealthCheck({ env, stateDirFlag: p.dir, checkout: CHECKOUT });
    // mutation: print the count alone, or every group -> red
    expect(check.fact).toContain("7 needing you (g1 reason-1: orca do 1; g2 reason-2: orca do 2; g3 reason-3: orca do 3; g4 reason-4: orca do 4; g5 reason-5: orca do 5; 2 more: orca group list --fields needsYou,needsYouStep)");
  });

  it("takes each group's reason from the overview's row and its command from where that row's answer is derived", () => {
    const row = { needsYou: true, groupProblems: [{ code: "other", next: ["orca other"] }, { code: "failed", next: ["orca answer", "orca second"] }], card: { firstFailure: { next: "orca task retry" } } };
    const facts = currentWorkFacts({ groups: [
      { ...row, groupId: "problem", needsYouStep: { kind: "task-attention", reason: "failed" } },
      { ...row, groupId: "task", needsYouStep: { kind: "task-attention", reason: "task-blocked" } },
      { ...row, groupId: "landing", needsYouStep: { kind: "integration-review", reason: "conflict" } },
      { ...row, groupId: "quiet", needsYou: false },
      { groupId: "unread", needsYou: true },
      { ...row, groupId: "draft", awaitingConfirm: "limited", needsYouStep: { kind: "confirm-review", reason: "limited" } },
      { ...row, groupId: "old", archived: true },
    ] }, 0);
    // mutations: match any problem instead of the row's own -> "orca other"; offer the task's command for a landing -> red
    expect(facts.needsYou).toEqual([
      { kind: "confirm", groupId: "draft", reason: "limited" },
      { kind: "problem", groupId: "landing", reason: "conflict", next: "orca group brief landing" },
      { kind: "problem", groupId: "problem", reason: "failed", next: "orca answer" },
      { kind: "problem", groupId: "task", reason: "task-blocked", next: "orca task retry" },
      { kind: "problem", groupId: "unread", reason: "unreadable", next: "orca group brief unread" },
    ]);
  });

  it("does not count a finished group's blocked task", () => {
    const facts = currentWorkFacts({ groups: [{ groupId: "a", state: "done", counts: { blocked: 1 } }, { groupId: "b", state: "running", counts: { blocked: 2 } }] }, 0);
    expect(facts.blocked).toBe(2);
  });

  // Tester #551: a draft whose requirement names a full suite no task runs, in a project with none set, says so and names
  // the confirm that goes on without it (a plain confirm is refused requirement-full-suite-unset).
  it("names the suite's way on for a draft held by full-suite-unset (#551)", async () => {
    const { env } = sandbox();
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 1, needsYou: [{ kind: "confirm", groupId: "g-suite", reason: "full-suite-unset" }] }) });
    const check = await workHealthCheck({ env, stateDirFlag: p.dir, checkout: CHECKOUT });
    // mutation: drop the full-suite-unset text or the --without-full-suite suffix -> red
    expect(check.fact).toContain("1 needing you (g-suite names a full suite no task runs, and this project sets no full-suite command (orca check set integration-check --command '<the suite>' --as-person): or confirm without it: orca group confirm g-suite --without-full-suite)");
  });

  it("does not report archived groups as live work needing attention (#222)", () => {
    const facts = currentWorkFacts({ groups: [
      { groupId: "old", archived: true, counts: { blocked: 29 }, stopState: "paused", orchestration: { refusal: { persistent: true } } },
      { groupId: "current", archived: false, counts: { blocked: 2 }, stopState: null },
    ] }, 1);
    expect(facts).toMatchObject({ openGroups: 1, blocked: 2, stopped: 0, refused: 0, blockers: 1 });
  });

  it("work health is ok with nothing waiting, and unknown rather than a failure without a panel", async () => {
    const { home, env } = sandbox();
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 1 }) });
    expect(await workHealthCheck({ env, stateDirFlag: p.dir, checkout: CHECKOUT })).toMatchObject({ level: "ok" });
    const unknown = await workHealthCheck({ env, stateDirFlag: join(home, "no-panel"), checkout: CHECKOUT });
    expect(unknown).toMatchObject({ level: "warn", subject: "work" });
    expect(unknown.fact).toMatch(/unknown/);
  });
});

describe("orca status asks for the work health once (tester #399)", () => {
  useFakePanels();
  it("the panel and work checks share one work-health-v3 read in one run, keeping both answers, and never read the summary", async () => {
    const { env } = sandbox();
    const p = await fakePanel({ "GET work-health-v3": health({ openGroups: 1 }) });
    const flagged = { ...args(), global: { ...args().global, controlStateDir: p.dir } };
    const { io, out } = capture(env);
    expect(await printed(runStatus, flagged, io, [panelSocketCheck, workHealthCheck])).toBe(0);
    // mutation: drop the memo, each check requests its own -> red (2)
    expect(p.requests.filter((request) => request.method === "GET").map((request) => request.path)).toEqual(["work-health-v3"]);
    expect(out()).toMatch(/^ok panel: .*\(1 current group; history not checked\)$/m);
    expect(out()).toMatch(/^ok work: 1 group, 0 blocked tasks, 0 stopped, 0 refused persistently, 0 recovery blockers, 0 needing you$/m);
  });
});

describe("orca status reads the installed service's environment (D4)", () => {
  const install = (env: NodeJS.ProcessEnv, serviceEnv: NodeJS.ProcessEnv): void => {
    const dir = env.ORCA_PANEL_DIR!;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "service.json"), JSON.stringify({
      schema: "orca-panel-service-v1", node: process.execPath, entry: join(CHECKOUT, "dist", "cli.js"), args: [], env: serviceEnv,
    }));
  };

  it("names the service's ccmem bin and agents table when service.json exists, this shell's without it", async () => {
    const { home, env } = sandbox();
    const executable = (name: string): string => { const path = join(home, name); writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 }); return path; };
    const table = (name: string): string => { const path = join(home, name); writeFileSync(path, JSON.stringify({ schema: "ccloop-agents-table-v1", installations: [] }), { mode: 0o600 }); return path; };
    const callerBin = executable("caller-ccmem"), serviceBin = executable("service-ccmem");
    const callerTable = table("caller-agents.json"), serviceTable = table("service-agents.json");
    const caller = { ...env, ORCA_CCMEM_BIN: callerBin, ORCA_AGENTS_TABLE: callerTable };
    const plain = capture(caller);
    expect(await printed(runStatus, args(), plain.io, [ccmemCheck, agentsTableCheck])).toBe(0);
    expect(plain.out()).toContain(callerBin);
    expect(plain.out()).toContain(callerTable);
    expect(plain.out()).not.toContain(serviceBin);
    expect(plain.out()).not.toContain(serviceTable);
    install(caller, { ORCA_CCMEM_BIN: serviceBin, ORCA_AGENTS_TABLE: serviceTable });
    const service = capture(caller);
    expect(await printed(runStatus, args(), service.io, [ccmemCheck, agentsTableCheck])).toBe(0);
    expect(service.out()).toContain(serviceBin);
    expect(service.out()).toContain(serviceTable);
    expect(service.out()).not.toContain(callerBin);
    expect(service.out()).not.toContain(callerTable);
  });

  // Tester #417 follow-up (#418): runs now carry an Orca-produced ccmem bundle, so an executable ccmem reads ok and
// says what it serves; the agents' own hooks still do not load into a phase.
// Tester #493: the codex isolation is the private CODEX_HOME (no hooks.json), not a `features.hooks=false` flag, which
// codex-cli 0.172.0 ignores. The fact argues from the home and never cites the flag as a boundary.
  it("an executable ccmem reads ok and names the per-run memory bundle", async () => {
    const { home, env } = sandbox();
    const bin = join(home, "ccmem");
    writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
    const io = capture({ ...env, ORCA_CCMEM_BIN: bin });
    expect(await printed(runStatus, args(), io.io, [ccmemCheck])).toBe(0);
    expect(io.out()).toMatch(/^ok ccmem: .* is executable; it serves the panel's memory page, correction export, and each run's bounded memory bundle \(work\.memory\)/m);
    // mutation: the isolation must be argued from the private CODEX_HOME's missing hooks.json, never from the no-op flag.
    expect(io.out()).toContain("no hooks.json");
    expect(io.out()).not.toContain("features.hooks=false");
    // mutation: drop the per-run bundle from the fact -> the line no longer says work.memory, red.
    expect(io.out()).not.toContain("warn ccmem");
  });

  // Review 7753e97d finding 8: an installed service whose config cannot be read used to fall back to this shell in
  // silence, so every line below described an environment the panel may not have.
  it("says so when service.json exists but cannot be read, and only then", async () => {
    const { env } = sandbox();
    const absent = capture(env);
    expect(await printed(runStatus, args(), absent.io, [ccmemCheck])).toBe(0);
    expect(absent.out()).not.toContain("service-config");
    mkdirSync(env.ORCA_PANEL_DIR!, { recursive: true });
    writeFileSync(join(env.ORCA_PANEL_DIR!, "service.json"), "{ not json");
    const broken = capture(env);
    expect(await printed(runStatus, args(), broken.io, [ccmemCheck])).toBe(0);
    expect(broken.out()).toMatch(/^warn service-config: the service config is unreadable \(.*service\.json.*\); the checks below use this shell's environment$/m);
  });

  it("--control-state-dir still decides the control directory", async () => {
    const { home, env } = sandbox();
    const serviceControl = join(home, "service-control");
    mkdirSync(serviceControl);
    install(env, { ORCA_CONTROL_DIR: serviceControl });
    const flag = join(home, "flag-control");
    mkdirSync(flag);
    const flagged = { ...args(), global: { ...args().global, controlStateDir: flag } };
    const { io, out } = capture(env);
    expect(await printed(runStatus, flagged, io, [schemaCheck])).toBe(0);
    expect(out()).toContain(join(flag, "control.sqlite"));
    expect(out()).not.toContain(join(serviceControl, "control.sqlite"));
  });
});

describe("orca doctor (spec §8)", () => {
  it("prints one fix line under each failure, none under an ok line; exit 1", async () => {
    const { io, out } = capture();
    const code = await printed(runDoctor, args(), io, [
      fixed("ok", "panel", "answering"),
      fixed("fail", "ccloop", "pin 76b098b, installed 638c3d8", "npm install"),
      fixed("fail", "skill", "installed 0.0.1, CLI 0.1.0"),
    ]);
    expect(code).toBe(1);
    const lines = out().split("\n").filter(Boolean);
    expect(lines).toEqual([
      "ok panel: answering",
      "fail ccloop: pin 76b098b, installed 638c3d8",
      "  fix: npm install",
      "fail skill: installed 0.0.1, CLI 0.1.0",
      "  fix: no known fix; the fact above names what is wrong",
    ]);
  });

  // Tester #728: a warning's fix was only in --json. Mutation: print fix only under fail -> the warn line loses it, red.
  it("prints a warning's fix when it has one, and nothing under a warning without one", async () => {
    const { io, out } = capture();
    expect(await printed(runDoctor, args(), io, [
      fixed("warn", "panel", "stale", "orca panel restart"),
      fixed("warn", "agents", "2 launch warnings"),
    ])).toBe(0);
    expect(out().split("\n").filter(Boolean)).toEqual(["warn panel: stale", "  fix: orca panel restart", "warn agents: 2 launch warnings"]);
  });

  // Issue 92: a panel whose ccloop bin is missing boots with no execution port, and doctor said nothing about it. The
  // check reads the environment the panel would start with -- the installed service's, when there is one, since that
  // is what launchd hands it -- and the package that resolves from that panel's own entry.
  it("ccloop bin: names a missing file, an empty variable and a missing package; ok when the bin is there", async () => {
    const { home, env } = sandbox();
    const bin = join(home, "ccloop", "dist", "cli.js");
    mkdirSync(join(home, "ccloop", "dist"), { recursive: true });
    const nowhere = join(home, "no-checkout"); // no node_modules above it inside the sandbox
    mkdirSync(nowhere);
    const ctx = (over: NodeJS.ProcessEnv, checkout = nowhere): CheckContext => ({ env: { ...env, ...over }, checkout });
    const gone = await ccloopBinCheck(ctx({ ORCA_CCLOOP_BIN: bin }));
    expect(gone).toMatchObject({ level: "fail", subject: "ccloop-bin" });
    expect(gone.fact).toContain(bin);
    writeFileSync(bin, "#!/usr/bin/env node\n", { mode: 0o755 });
    expect(await ccloopBinCheck(ctx({ ORCA_CCLOOP_BIN: bin }))).toMatchObject({ level: "ok", subject: "ccloop-bin" });
    expect(await ccloopBinCheck(ctx({ ORCA_CCLOOP_BIN: "" }))).toMatchObject({ level: "fail", subject: "ccloop-bin" });
    const unset = await ccloopBinCheck(ctx({}));
    expect(unset).toMatchObject({ level: "fail", subject: "ccloop-bin" });
    expect(unset.fact).toMatch(/^ccloop-not-installed: /);
    expect(unset.fix).toContain("npm install");
    // This checkout has ccloop installed: unset resolves to that package's bin.
    expect(await ccloopBinCheck(ctx({}, CHECKOUT))).toMatchObject({ level: "ok", subject: "ccloop-bin" });
    // The installed service's environment decides, not this shell's: its stored value points at the missing file.
    const serviceDir = env.ORCA_PANEL_DIR!;
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(join(serviceDir, "service.json"), JSON.stringify({
      schema: "orca-panel-service-v1", node: process.execPath, entry: join(CHECKOUT, "dist", "cli.js"), args: [],
      env: { ORCA_CCLOOP_BIN: join(home, "gone", "cli.js") },
    }));
    const service = await ccloopBinCheck(ctx({ ORCA_CCLOOP_BIN: bin }));
    expect(service).toMatchObject({ level: "fail", subject: "ccloop-bin" });
    expect(service.fact).toContain(join(home, "gone", "cli.js"));
    expect(service.fact).toContain("service.json");
  });

  it("~/.orca modes: a directory open to group or others is named with a chmod fix, and left as it is", async () => {
    const { home, env } = sandbox();
    mkdirSync(join(home, ".orca", "control"), { recursive: true, mode: 0o700 });
    chmodSync(join(home, ".orca"), 0o700);
    expect((await orcaModesCheck({ env, checkout: CHECKOUT })).level).toBe("ok");
    chmodSync(join(home, ".orca", "control"), 0o755);
    const found = await orcaModesCheck({ env, checkout: CHECKOUT });
    expect(found).toMatchObject({ level: "warn", subject: "orca-modes" });
    expect(found.fact).toContain(join(home, ".orca", "control"));
    expect(found.fix).toContain("chmod 700");
    expect(statSync(join(home, ".orca", "control")).mode & 0o777).toBe(0o755);
  });

  it("a socket no panel listens on is a stale socket, named with a fix, and not removed", async () => {
    const { env } = sandbox();
    // The temp HOME is too long for a unix socket path (104 bytes on macOS): the control root moves to a short one.
    const short = realpathSync(mkdtempSync("/tmp/ss-"));
    roots.push(short);
    env.ORCA_CONTROL_DIR = short;
    const dir = join(short, "panel");
    mkdirSync(dir, { recursive: true });
    const socket = join(dir, "control.sock");
    // A listener killed without closing leaves its socket file behind: the stale file a crashed panel leaves.
    await new Promise<void>((done, fail) => {
      const child = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(socket)}, () => process.kill(process.pid, "SIGKILL"))`]);
      child.on("exit", () => done());
      child.on("error", fail);
    });
    expect(existsSync(socket)).toBe(true);
    const found = await staleSocketsCheck({ env, checkout: CHECKOUT });
    expect(found).toMatchObject({ level: "fail", subject: "stale-sockets" });
    expect(found.fact).toContain(socket);
    expect(found.fix).toContain(socket);
    expect(existsSync(socket)).toBe(true);
  });
});

/** Every path under `root` with its type, mode, size and mtime: what a write of any kind would change. */
function snapshot(root: string): string[] {
  const rows: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const s = statSync(path, { throwIfNoEntry: false });
      if (s === undefined) { rows.push(`${path} dangling`); continue; }
      rows.push(`${path} ${s.isDirectory() ? "d" : "f"} ${(s.mode & 0o7777).toString(8)} ${s.isDirectory() ? "" : s.size} ${s.mtimeMs}`);
      if (s.isDirectory()) walk(path);
    }
  };
  walk(root);
  return rows;
}

describe("status, doctor and version write nothing (spec §8: read-only)", { timeout: loadScaledMs(60_000) }, () => {
  it("the real checks, through the registry, leave a temp HOME exactly as it was", async () => {
    const { home, env } = sandbox();
    mkdirSync(join(home, ".orca", "control"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, ".orca", "agents.json"), "{}\n", { mode: 0o600 });
    mkdirSync(join(home, ".claude", "skills", "orca-control"), { recursive: true });
    writeFileSync(join(home, ".claude", "skills", "orca-control", "SKILL.md"), "---\nversion: 0.0.0\n---\n");
    const was = snapshot(home);
    for (const argv of [["status"], ["doctor"], ["version"], ["status", "--json"]]) {
      const { io, out } = capture(env);
      const code = await runRegistered(argv, io);
      expect([argv.join(" "), typeof code]).toEqual([argv.join(" "), "number"]);
      expect(out().length).toBeGreaterThan(0);
    }
    expect(snapshot(home)).toEqual(was);
  });
});

describe("orca version", () => {
  // Ruling (2026-12-06, refactor plan P0.1): a built dist names its commit; a dist with no build-info keeps the old
  // bytes. The criterion asserts both faces instead of pinning the no-identity form as the only one.
  it("prints the package version, with the build identity when the dist records one; --json carries both", async () => {
    const { readBuildInfo } = await import("../../src/service/distStamp.js");
    const build = readBuildInfo(CHECKOUT);
    const named = build !== null && build.commit !== null;
    const text = capture();
    expect(await runRegistered(["version"], text.io)).toBe(0);
    expect(text.out()).toBe(named ? `orca ${VERSION} (${build!.commit!.slice(0, 12)}${build!.dirty ? "+dirty" : ""})\n` : `orca ${VERSION}\n`);
    const json = capture();
    expect(await runRegistered(["version", "--json"], json.io)).toBe(0);
    const expectedBody = named ? { schema: "orca-version-v1", version: VERSION, build } : { schema: "orca-version-v1", version: VERSION };
    expect(JSON.parse(json.out())).toEqual({ schema: "orca-cli-response-v1", status: 200, body: expectedBody });
  });
});

// Issue 148 (session 3cfc2e73): a projects file the panel could not apply was invisible to status and doctor.
describe("projects check (issue 148)", () => {
  useFakePanels();
  const answering = async (body: unknown) => {
    const p = await fakePanel({ "GET projects": { status: 200, body } });
    const { env } = sandbox();
    return projectsCheck({ env, checkout: CHECKOUT, stateDirFlag: p.dir });
  };
  const ROWS = [{ projectKey: "proj", path: "/repos/proj", controlRepoId: "repo-1" }];

  it("a file that did not parse is a fail naming the reason", async () => {
    expect(await answering({ projects: ROWS, fileError: "Unexpected token", pendingRestart: [] })).toMatchObject({ level: "fail", subject: "projects", fact: expect.stringContaining("Unexpected token") });
  });

  it("edits waiting for a restart are a warning whose fix is orca panel restart", async () => {
    expect(await answering({ projects: ROWS, fileError: null, pendingRestart: ["alpha"] })).toMatchObject({ level: "warn", subject: "projects", fact: expect.stringContaining("alpha"), fix: "orca panel restart" });
  });

  // Tester #470: one registered folder that is gone (a temp dir) made `orca status` exit 1 and broke every script that
  // runs it; the file itself is fine. It is a warning that names the project and its path.
  it("a project whose folder is gone is a warning, not a fail", async () => {
    // mutation: treat missingPaths as a fail (or ignore it) -> fail/ok, red
    expect(await answering({ projects: ROWS, fileError: null, pendingRestart: [], missingPaths: ["gone: /tmp/x"] })).toMatchObject({ level: "warn", subject: "projects", fact: expect.stringContaining("gone: /tmp/x") });
  });

  // Tester #470 (spec 2026-11-25 §6.2 d): the fix said "there is no remove command yet"; it names the command now.
  it("the missing-folder warning's fix names orca project remove", async () => {
    // mutation: restore the old fix text -> red
    expect((await answering({ projects: ROWS, fileError: null, pendingRestart: [], missingPaths: ["gone: /tmp/x"] })).fix)
      .toBe("restore the folder, or orca project remove <id> --as-person (--archive-groups if it still has groups)");
  });

  it("a healthy file is ok", async () => {
    expect(await answering({ projects: ROWS, fileError: null, pendingRestart: [] })).toMatchObject({ level: "ok", subject: "projects" });
  });

  it("a panel that does not answer is a warning, not a fail (the panel check fails already)", async () => {
    const { home, env } = sandbox();
    expect(await projectsCheck({ env, checkout: CHECKOUT, stateDirFlag: join(home, "no-panel") })).toMatchObject({ level: "warn", subject: "projects" });
  });

  it("doctor inherits it", () => {
    expect(DOCTOR_CHECKS).toContain(projectsCheck);
  });
});

// P0.1 of the 2026-12-06 refactor plan: a build records its identity, and `orca version` names it -- but only when it is
// there. A dist built before build-info existed (or outside this checkout) must print exactly what it printed before.
describe("build identity (P0.1)", () => {
  it("names the commit and dirty flag the dist recorded, and stays byte-identical without one", async () => {
    const { readBuildInfo } = await import("../../src/service/distStamp.js");
    const onDisk = readBuildInfo(CHECKOUT);
    const text = capture();
    expect(await runRegistered(["version"], text.io)).toBe(0);
    const json = capture();
    expect(await runRegistered(["version", "--json"], json.io)).toBe(0);
    const body = JSON.parse(json.out()).body;
    expect(body.schema).toBe("orca-version-v1");
    expect(body.version).toBe(VERSION);
    if (onDisk === null || onDisk.commit === null) {
      // No identity to name: the bytes are the ones the shape shipped with.
      expect(text.out()).toBe(`orca ${VERSION}\n`);
      expect(body).toEqual({ schema: "orca-version-v1", version: VERSION });
    } else {
      expect(text.out()).toBe(`orca ${VERSION} (${onDisk.commit.slice(0, 12)}${onDisk.dirty ? "+dirty" : ""})\n`);
      expect(body.build.commit).toBe(onDisk.commit);
      expect(body.build.treeSha256).toBe(onDisk.treeSha256);
    }
  });

  it("reads a build-info of the wrong schema, or none, as absent rather than guessing", async () => {
    const { readBuildInfo } = await import("../../src/service/distStamp.js");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bi-")));
    roots.push(dir);
    mkdirSync(join(dir, "dist"), { recursive: true });
    expect(readBuildInfo(dir)).toBeNull();
    writeFileSync(join(dir, "dist", "build-info.json"), JSON.stringify({ schema: "something-else", commit: "x" }));
    expect(readBuildInfo(dir)).toBeNull();
    writeFileSync(join(dir, "dist", "build-info.json"), JSON.stringify({ schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "9.9.9", treeSha256: "sha256:x", files: 3, builtAt: "t", node: "v" }));
    expect(readBuildInfo(dir)).toMatchObject({ commit: "a".repeat(40), dirty: false, version: "9.9.9", files: 3 });
  });
});
