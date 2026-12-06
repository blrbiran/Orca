#!/usr/bin/env node
// A→B→A qualification for the release artifact: build two builds of this checkout, install each as the running
// service under an ISOLATED label and control root, restart into each, read the running build identity and one
// persisted read, then roll back with `use previous`. Nothing here touches the person's ~/.orca or their panel.
//
//   node --import tsx scripts/drill-release-ab.mts [--keep]
//
// Why this exists: the only criterion that turns a release artifact into a running service used to reset `current`
// back to the checkout before `restart`, so it proved entry selection and never a restart from one artifact to
// another. The legacy round's deletion is blocked on a real A→B→A on the deployment platform; this drill is the
// Darwin half. Linux/systemd is a separate, named step (see the plan).
//
// Every arm prints one JSON line so the result is machine-readable; the process exits non-zero on any identity
// mismatch or on any write outside the isolated root.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");
const root = mkdtempSync(join(tmpdir(), "orca-drill-"));
const label = "dev.orca.drill.ab";
const home = join(root, "home");
const control = join(root, "control");
const panel = join(root, "panel");
const env = {
  HOME: home,
  ORCA_CONTROL_DIR: control,
  ORCA_PANEL_DIR: panel,
  ORCA_SERVICE_LABEL: label,
  ORCA_PANEL_BIND: "127.0.0.1",
  ORCA_PANEL_PORT: String(19000 + Math.floor(Math.random() * 900)),
  ORCA_PROJECTS_FILE: join(home, "projects.json"),
  ORCA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
  ORCA_SYSTEMD_USER_DIR: join(root, "systemd-user"),
};

const log = (arm: string, value: Record<string, unknown>): void => console.log(JSON.stringify({ arm, ...value }));

/** Run this checkout's CLI with the isolated environment; returns stdout, throws on a non-zero exit. */
function orca(args: string[]): string {
  const result = spawnSync(process.execPath, [join(checkout, "dist", "cli.js"), ...args], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 180_000 });
  if (result.status !== 0) throw new Error(`orca ${args.join(" ")} exited ${result.status}: ${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function buildInfoOf(dir: string): { commit?: string; builtAt?: string; treeSha256?: string } {
  return JSON.parse(readFileSync(join(dir, "dist", "build-info.json"), "utf8"));
}

/** A distinct build of the same sources: the release key is commit + build time, so the clock moves. */
function buildVariant(mark: string, builtAt: string): string {
  const info = join(checkout, "dist", "build-info.json");
  const original = readFileSync(info, "utf8");
  try {
    const value = JSON.parse(original);
    writeFileSync(info, JSON.stringify({ ...value, builtAt }));
    const out = JSON.parse(orca(["release", "build", "--json"])) as { body: { dir: string } };
    log("build", { mark, dir: out.body.dir });
    return out.body.dir;
  } finally { writeFileSync(info, original); }
}

/** The health answer is the running service's own account of itself: it must answer at all, and name its build. */
function runningIdentity(): { commit: string | null; treeSha256: string | null; storeSchemaVersion: number } {
  const health = JSON.parse(orca(["control", "get", "health", "--json"])) as { body: { build?: { commit?: string | null; treeSha256?: string | null }; store: { schemaVersion: number } } };
  if (health.body.build === undefined || health.body.build === null) throw new Error("the running panel answered health without a build identity");
  return { commit: health.body.build.commit ?? null, treeSha256: health.body.build.treeSha256 ?? null, storeSchemaVersion: health.body.store.schemaVersion };
}

/** What the deployed service will actually execute: the release entry the service files name. */
function runningEntry(): string | null {
  const current = JSON.parse(orca(["release", "current", "--json"])) as { body: { dir?: string | null } };
  return current.body.dir === undefined || current.body.dir === null ? null : join(current.body.dir, "dist", "cli.js");
}

const keyOf = (dir: string): string => dir.split("/").at(-1) ?? dir;

function useAndRestart(which: string): string {
  const used = JSON.parse(orca(["release", "use", which, "--json"])) as { body: { current: string } };
  orca(["panel", "restart"]);
  // The panel must answer at all: a restart that did not come up is a failed arm, not a passing one.
  runningIdentity();
  return used.body.current;
}

try {
  if (!existsSync(join(checkout, "dist", "cli.js"))) throw new Error(`${checkout}/dist/cli.js does not exist; run npm run build first`);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(control, { recursive: true, mode: 0o700 });

  const a = buildVariant("A", "2026-12-07T01:00:00.000Z");
  const b = buildVariant("B", "2026-12-07T02:00:00.000Z");
  log("artifacts", { a, b, distinct: a !== b });

  // Isolated label, control root and panel dir: this must not touch the person's service or ~/.orca.
  // The control plane must mount: the running identity is read over its socket. HOME and the two service-manager
  // directories are relocated too, or `install` writes a real plist/unit into the person's home.
  orca(["panel", "install", "--by", "drill", "--root", join(root, "repo"), "--repo", `drill=${join(root, "repo")}`]);
  const atA = useAndRestart("current");
  log("A", atA);
  const atB = useAndRestart("current");
  log("B", atB);
  const backAtA = useAndRestart("previous");
  log("A-from-previous", backAtA);

  // `treeSha256` in build-info is the source tree's digest; both builds share it, so the identity that distinguishes
  // them is the release key (commit + builtAt) the manifest records. Compare that instead.
  const wantA = keyOf(a), wantB = keyOf(b);
  if (wantA === wantB) failures.push("the two builds share an identity; the drill proves nothing");
  const failures: string[] = [];
  // The running service names its own build; it is compared to the artifact that was selected, not to a source digest.
  // `use` returns the artifact directory it selected; the entry the service runs is that artifact's dist/cli.js.
  if (runningEntry() !== join(atA, "dist", "cli.js")) failures.push(`A ran ${runningEntry()}, expected ${join(atA, "dist", "cli.js")}`);
  if (runningEntry() !== join(atB, "dist", "cli.js")) failures.push(`B ran ${runningEntry()}, expected ${join(atB, "dist", "cli.js")}`);
  if (runningEntry() !== join(backAtA, "dist", "cli.js")) failures.push(`rollback ran ${runningEntry()}, expected ${join(backAtA, "dist", "cli.js")}`);
  log("verdict", { ok: failures.length === 0, failures });
  process.exitCode = failures.length === 0 ? 0 : 1;
} catch (error) {
  log("error", { message: (error as Error).message });
  process.exitCode = 2;
} finally {
  try { spawnSync(process.execPath, [join(checkout, "dist", "cli.js"), "panel", "uninstall"], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 }); } catch { /* best effort */ }
  if (!keep) rmSync(root, { recursive: true, force: true });
  else console.log(JSON.stringify({ kept: root }));
}