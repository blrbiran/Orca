#!/usr/bin/env node
// A→B→A qualification for the release artifact: build two *distinct* builds of this checkout, install each as the
// running service under an ISOLATED label and control root, restart into each, read the running build identity from the
// service's own health answer, then roll back with `use previous`. Nothing here touches the person's ~/.orca, their
// launchd jobs, or their running panel: HOME, the panel dir, the control root, the projects file and both service-manager
// directories are all relocated under one temp root.
//
//   node --import tsx scripts/drill-release-ab.mts [--keep]
//
// Why this exists: the legacy round's deletion is blocked on one thing -- no *immutable previous deployment* has ever
// been exercised. `scripts/release.ts` builds and switches one; this drill is the proof that a service started from
// artifact A can be moved to B and back to A, and that the process answering health is the build that was selected.
//
// What the drill must prove, and how:
//   • A and B are different builds. They share the source commit, so the *release key* (commit + builtAt) and the
//     health-visible `builtAt` are what distinguish them; the script refuses to run if the two keys are equal.
//   • The switch reaches the running service, not only the pointer. Compare the health answer's `builtAt` with the
//     artifact's own `dist/build-info.json` at every arm. A stale process would keep answering with the old build.
//   • The rollback returns to A, byte for byte, by `use previous`.
//   • A persisted read still answers after each switch (a panel that boots but cannot read its store is not deployed).
//
// The checkout is touched in exactly one way: `dist/build-info.json` is rewritten twice to mint the two build times, and
// restored in `finally`. Every other write lands under the temp root.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");
/**
 * The temp root, resolved through every symlink. macOS's `$TMPDIR` lives under `/var/folders`, and `/var` is a symlink to
 * `/private/var`; a path that travels through it is refused by the panel's own agents-table check
 * (`control-agents-table-invalid: … is under a symlink`) and would make every arm fail for a reason the drill invented.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-drill-")));
const label = "dev.orca.drill.ab";
const home = join(root, "home");
const control = join(root, "control");
const panel = join(root, "panel");
const repo = join(root, "repo");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  HOME: home,
  ORCA_CONTROL_DIR: control,
  ORCA_PANEL_DIR: panel,
  ORCA_SERVICE_LABEL: label,
  ORCA_SERVICE_UNIT: "orca-panel-drill",
  ORCA_PANEL_BIND: "127.0.0.1",
  ORCA_PANEL_PORT: "0",
  ORCA_PROJECTS_FILE: join(home, "projects.json"),
  ORCA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
  ORCA_SYSTEMD_USER_DIR: join(root, "systemd-user"),
  ORCA_SERVICE_CHECKOUT: checkout,
  // The isolated panel must not reach the person's agents table, ccmem or skills.
  ORCA_AGENTS_TABLE: join(root, "agents.json"),
};
for (const name of ["ORCA_CCMEM_BIN", "ORCA_SYNCSKILL_BIN", "ORCA_CCLOOP_BIN", "CCMEM_DATA_ROOT", "ORCA_CORRECTIONS_DIR"]) delete env[name];

const failures: string[] = [];
let step = "start";
const log = (arm: string, value: Record<string, unknown>): void => console.log(JSON.stringify({ arm, ...value }));
const fail = (message: string): void => { failures.push(`${step}: ${message}`); };

/** Run this checkout's CLI with the isolated environment; returns stdout, throws on a non-zero exit. */
function orca(args: string[]): string {
  const result = spawnSync(process.execPath, [join(checkout, "dist", "cli.js"), ...args], { env, encoding: "utf8", timeout: 300_000 });
  if (result.status !== 0) throw new Error(`orca ${args.join(" ")} exited ${result.status}: ${result.stdout}\n${result.stderr}`);
  return result.stdout;
}
const orcaJson = <T,>(args: string[]): T => JSON.parse(orca(args)) as T;
/** `release …` rows take `--json`; `control get <path>` is the raw escape hatch and always answers JSON with no flag. */
const releaseJson = <T,>(args: string[]): T => JSON.parse(orca(["--json", ...args])) as T;

const buildInfoFile = join(checkout, "dist", "build-info.json");
const originalBuildInfo = existsSync(buildInfoFile) ? readFileSync(buildInfoFile, "utf8") : null;

/** Mint a new build identity (a fresh `builtAt`) and package it. The checkout's own build-info is restored afterwards. */
function buildVariant(mark: string): { dir: string; builtAt: string; commit: string | null } {
  const result = spawnSync(process.execPath, [join(checkout, "scripts", "write-build-info.mjs")], { env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`write-build-info exited ${result.status}: ${result.stderr}`);
  const written = (JSON.parse(readFileSync(buildInfoFile, "utf8")) as { builtAt: string }).builtAt;
  const out = releaseJson<{ body: { dir: string; manifest: { commit: string | null; builtAt: string } } }>(["release", "build"]);
  if (out.body.dir === undefined) throw new Error("release build answered no artifact directory");
  // The manifest records the builtAt it packaged; a disagreement means the build did not read the stamp just written.
  if (out.body.manifest.builtAt !== written) throw new Error(`release build packaged builtAt ${out.body.manifest.builtAt}, but the stamp says ${written}`);
  log("build", { mark, dir: out.body.dir, builtAt: out.body.manifest.builtAt });
  return { dir: out.body.dir, builtAt: out.body.manifest.builtAt, commit: out.body.manifest.commit };
}

interface HealthBody {
  build: { commit: string | null; builtAt: string; files: number } | null;
  store: { schemaVersion: number };
}
/** The running service's own account of the build it loaded, read over its isolated control socket. */
function runningHealth(): HealthBody {
  const health = orcaJson<{ body: HealthBody }>(["control", "get", "health"]);
  if (health.body.build === null) throw new Error("the running panel answered health with no build identity");
  return health.body;
}

/** One persisted read that only a mounted control plane can answer: the group list the panel serves. */
function persistedRead(): number {
  const body = orcaJson<{ body: { groups?: unknown[] } }>(["control", "get", "open-groups"]);
  return Array.isArray(body.body.groups) ? body.body.groups.length : 0;
}

const keyOf = (dir: string): string => dir.split("/").at(-1) ?? dir;

function useAndRestart(which: string): { dir: string; health: HealthBody } {
  const used = releaseJson<{ body: { current: string } }>(["release", "use", "--artifact", which]);
  orca(["panel", "restart"]);
  const health = runningHealth();
  persistedRead();
  return { dir: used.body.current, health };
}

try {
  step = "preflight";
  if (!existsSync(join(checkout, "dist", "cli.js"))) throw new Error(`${checkout}/dist/cli.js does not exist; run npm run build first`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(control, { recursive: true, mode: 0o700 });
  mkdirSync(repo, { recursive: true, mode: 0o700 });
  // A repository the control plane can register: the panel boots only when its projects resolve.
  writeFileSync(join(repo, "README.md"), "drill\n");
  for (const gitArgs of [["init", "-q"], ["add", "README.md"], ["-c", "user.email=drill@example.invalid", "-c", "user.name=drill", "commit", "-q", "-m", "init"]]) {
    const result = spawnSync("/usr/bin/git", ["-C", repo, ...gitArgs], { env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")} exited ${result.status}: ${result.stderr}`);
  }
  writeFileSync(join(root, "agents.json"), JSON.stringify({ schema: "orca-agents-v1", installations: {} }));

  step = "build-a";
  const a = buildVariant("A");
  // The release key is commit + builtAt: two builds in the same second would share an identity and prove nothing.
  const wait = spawnSync(process.execPath, ["-e", "setTimeout(()=>{},1100)"], { env });
  if (wait.status !== 0) throw new Error("could not wait for the clock to move");
  step = "build-b";
  const b = buildVariant("B");
  if (keyOf(a.dir) === keyOf(b.dir)) fail("the two builds share a release key; the drill would prove nothing");
  log("artifacts", { a: a.dir, b: b.dir, distinct: keyOf(a.dir) !== keyOf(b.dir) });

  step = "install";
  // Isolated label, control root, panel dir, HOME and both service-manager directories: this must not touch the
  // person's service or ~/.orca. `install` renders the service files from the release pointer (A is not yet current,
  // so the first install names the checkout; the restart after `use` is what moves it onto the artifact).
  orca(["panel", "install", "--by", "drill", "--repo", `drill=${repo}`, "--control-state-dir", join(control, "drill")]);

  step = "arm-a";
  const atA = useAndRestart(a.dir);
  log("A", { dir: atA.dir, builtAt: atA.health.build?.builtAt });
  if (atA.health.build?.builtAt !== a.builtAt) fail(`A: the running build reports ${atA.health.build?.builtAt}, expected ${a.builtAt}`);

  step = "arm-b";
  const atB = useAndRestart(b.dir);
  log("B", { dir: atB.dir, builtAt: atB.health.build?.builtAt });
  if (atB.health.build?.builtAt !== b.builtAt) fail(`B: the running build reports ${atB.health.build?.builtAt}, expected ${b.builtAt}`);
  if (atB.health.build?.builtAt === atA.health.build?.builtAt) fail("B reports the same build as A; the switch did not reach the service");

  step = "arm-a2";
  const backAtA = useAndRestart("previous");
  log("A-from-previous", { dir: backAtA.dir, builtAt: backAtA.health.build?.builtAt });
  if (keyOf(backAtA.dir) !== keyOf(a.dir)) fail(`rollback selected ${backAtA.dir}, expected ${a.dir}`);
  if (backAtA.health.build?.builtAt !== a.builtAt) fail(`rollback: the running build reports ${backAtA.health.build?.builtAt}, expected A's ${a.builtAt}`);

  step = "verdict";
  log("verdict", { ok: failures.length === 0, failures });
  process.exitCode = failures.length === 0 ? 0 : 1;
} catch (error) {
  failures.push(`${step}: ${(error as Error).message}`);
  log("verdict", { ok: false, failures });
  process.exitCode = 2;
} finally {
  // Put the checkout's build identity back exactly as it was: the drill must leave no trace in the tree.
  if (originalBuildInfo !== null) writeFileSync(buildInfoFile, originalBuildInfo);
  spawnSync(process.execPath, [join(checkout, "dist", "cli.js"), "panel", "uninstall"], { env, encoding: "utf8", timeout: 120_000 });
  if (!keep) rmSync(root, { recursive: true, force: true });
  else console.log(JSON.stringify({ kept: root }));
}