#!/usr/bin/env node
// Spec 2026-10-20 §4.1 (human ruling, session f3a75a90): `npm test` runs the tests a change touches, chosen by code
// (AGENTS.md Rule 5), and says what it chose and why. Everything is `npm run test:full`; the release gate is
// `npm run verify` (spec §4.2).
//
//   node scripts/test-affected.mjs [--base <ref>] [--dry-run] [--full [--force]] [--rerun-failed] [-- <vitest args>]
//
// Changed files = `git diff <base>...HEAD` + staged + unstaged + untracked; <base> defaults to origin/main, else main.
// Every selected file carries its reason; zero selected files is printed as zero, never run as green. A test that
// reaches changed code only through a spawned process outside the mirror directory, or reads a changed file outside
// tests/ and web/tests/ as text not in TEXT_READERS, is not selected (accepted, spec §4.1) -- the release gate still
// runs it. A data file under tests/ or web/tests/ selects the tests and helpers that name it, else the whole suite.
//
// Tiers (spec 2026-10-20 §11; human ruling 2026-11-24, spec 2026-11-24-test-time-analysis.md §2-§3, 「同意你的建议」;
// AGENTS.md Rule 18):
//   (default) `npm test`, per patch set AND per merge into main: changed test files, the mirror directory (above
//             MIRROR_MAX test files, only its tests named after the changed module; spec §12), tests that import a changed
//             file directly (distance 1, type-only imports dropped), and the catalogue tables when errors.ts or a locale
//             changes. Files whose recorded duration (vitest's results cache) is >= 30 s, and tests that run the real
//             ccloop, are deferred to test:full -- printed with their reason -- unless the file itself changed or the
//             ccloop-pin rule selected it. Without a results cache only the by-duration deferral is lost, said out loud.
//   --full    `npm run test:full`: every root and web test file, nothing deferred; at release or when the human asks.
//             Green on a clean tree stamps `git rev-parse HEAD^{tree}` under <git-common-dir>/orca-gate/green/; a full
//             run on a stamped tree prints that and exits 0 without running, unless --force.
//   --rerun-failed  re-runs only the failed files of the last run's JSON report (<git-dir>/orca-gate/last-run.json),
//             labelled as a re-run, not a gate.
// The old --wide tier (transitive importers through vitest's `related`) is gone: hub modules sit under almost every test,
// so it selected 918 of ~938 files for an 8-path batch (2026-11-24 measurement).
// Every run (not --dry-run) holds a machine-wide lock (/tmp/orca-gate-<uid>.lock, or ORCA_GATE_LOCK), prints `uptime`
// at start and end, and builds web/dist first when a selected test serves the panel and web/dist is missing or stale.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireGateLock, gateLockPath, nestedLockEnv, recordedDurations as recordedDurationsOf, releaseGateLock, uptimeText } from "./gateShared.mjs";
import { guardTestsFor, regularGuardAt, treeScansFor } from "./guardTests.mjs";
import { checkTestPrerequisites } from "./testPrerequisites.mjs";
import { failureLines, loadFromUptime, neverRanFiles, neverRanLines, summarizeFailures } from "./failureBuckets.mjs";
// R10-A (spec 2026-12-10-content-addressed-test-results-design.md): the key, the static "cannot be cached" verdict and
// the per-worktree store. The gate owns when to reuse and when to record; the module owns the facts.
import {
  closureOf, environmentFacts, isComputedRead, loadRecord, makeHasher, namedDataFiles,
  notCacheableReason, resultKey, storeRecord, treeHash,
} from "./testResultsCache.mjs";

const ROOT_TEST = /^tests\/.+\.test\.ts$/;
const WEB_TEST = /^web\/tests\/.+\.test\.tsx?$/;
// Never fed to `related` (vitest would turn them into a full run silently); they select the whole suite explicitly.
// Most manifest changes keep this global scope. A script can narrow it only when the changed command is recognized and
// its test is named by the manifest rule below. Unknown scripts, lifecycle hooks, and manifest fields stay global.
const isRootConfig = (p) =>
  ["package.json", "package-lock.json", "vitest.config.ts"].includes(p) || /^tsconfig[^/]*\.json$/.test(p) || p.startsWith("tests/setup/");
// web/tests/setup.ts is web/vite.config.ts's setupFiles entry: it runs before every web test.
const WEB_CONFIG = new Set(["web/package.json", "web/vite.config.ts", "web/tsconfig.json", "web/tests/setup.ts"]);
// Text read by tests, which no module graph can see. A short explicit table; anything else read as text is a known gap.
const TEXT_READERS = [["skills/", "tests/entry/"], [".decisions/", "tests/ledger/validateFile.test.ts"], ["flows/", "tests/flow/"], ["bin/", "tests/entry/binOrca.test.ts"]];
const CODE = /\.[cm]?[jt]sx?$/;
// A file's relative imports (static and dynamic), each as the repo paths it may name (`.js` written for a `.ts` source).
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`](\.{1,2}\/[^"'`]+)["'`]/g;
function directImports(file, text) {
  const out = [];
  for (const [, spec] of text.matchAll(RELATIVE_IMPORT)) {
    const target = relative(root, join(root, file, "..", spec));
    out.push(target, ...[".ts", ".tsx"].map((ext) => target.replace(/\.[cm]?js$/, ext)));
  }
  return out;
}

function fail(message) {
  console.error(`test-affected: ${message}`);
  process.exit(1);
}

const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
if (top.status !== 0) fail(`not inside a git repository: ${top.stderr.trim()}`);
const root = top.stdout.trim();
const vitestBin = join(root, "node_modules", ".bin", "vitest");
const vitestNode = () => import(pathToFileURL(createRequire(join(root, "package.json")).resolve("vitest/node")).href);

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) fail(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

// --- arguments --------------------------------------------------------------------------------------------------
let base;
let dryRun = false;
let full = false;
let force = false;
let rerunFailed = false;
const vitestArgs = [];
{
  const argv = process.argv.slice(2);
  let forwarded = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (forwarded) vitestArgs.push(a);
    else if (a === "--") forwarded = true;
    else if (a === "--base" || a.startsWith("--base=")) {
      base = a === "--base" ? argv[++i] : a.slice("--base=".length);
      if (!base) fail("--base needs a ref");
    } else if (a === "--dry-run") dryRun = true;
    else if (a === "--wide") fail("--wide is gone (human ruling 2026-11-24): npm test is the merge gate; npm run test:full runs everything");
    else if (a === "--full") full = true;
    else if (a === "--force") force = true;
    else if (a === "--rerun-failed") rerunFailed = true;
    else vitestArgs.push(a);
  }
  if (rerunFailed && (full || dryRun || base !== undefined)) fail("--rerun-failed takes no --full, --dry-run or --base: it re-runs the last report's failed files");
}

// vitest's own parser decides which arguments are filters, so every option's value (`--maxConcurrency 3`,
// `--silent passed-only`, `--coverage.reportsDirectory out`) is read exactly as `vitest run` itself would read it.
async function namesPathOrFilter(args) {
  if (args.length === 0) return false;
  return (await vitestNode()).parseCLI(["vitest", "run", ...args]).filter.length > 0;
}

// The lock, its nested path for the tests a gate runs, and the uptime line live in gateShared.mjs (shared with
// scripts/test-dedup/, spec 2026-12-09 §5.1).
const lockPath = gateLockPath();
const childEnv = nestedLockEnv(lockPath);

// Pass-through: `npm test -- tests/x.test.ts` keeps meaning "run only this".
if (await namesPathOrFilter(vitestArgs)) {
  console.log(`test-affected: the arguments name a path or filter; running exactly: vitest run ${vitestArgs.join(" ")}`);
  const r = spawnSync(vitestBin, ["run", ...vitestArgs], { cwd: root, stdio: "inherit", env: childEnv });
  if (r.error) console.error(r.error);
  process.exit(r.status ?? 1);
}

// --- gate machinery: report, stamp, lock, load, web/dist ------------------------------------------------------------
// The report is per worktree (two worktrees must not read each other's failures); the green stamp is per repository (a
// tree gated in a branch worktree is the same tree on main after `merge --ff-only`).
const gitDir = resolve(root, git(["rev-parse", "--git-dir"]).trim());
const reportDir = join(gitDir, "orca-gate");
const lastRunPath = join(reportDir, "last-run.json");
const stampDir = join(resolve(root, git(["rev-parse", "--git-common-dir"]).trim()), "orca-gate", "green");
const treeClean = () => git(["status", "--porcelain", "--untracked-files=all"]).length === 0;
const headTree = () => git(["rev-parse", "HEAD^{tree}"]).trim();

function uptime(when) {
  const text = uptimeText();
  console.log(`test-affected: load at ${when}: ${text}`);
  return loadFromUptime(text);
}

const releaseLock = () => releaseGateLock(lockPath);
async function acquireLock() {
  await acquireGateLock({ lockPath, root, prefix: "test-affected", fail });
  process.on("exit", releaseLock);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.on(signal, () => process.exit(code));
}

// A selected test that serves the panel reads web/dist (src/panel/staticFiles.ts refuses with panel-dist-missing when it
// is absent): 138 false reds in one re-run from a new worktree (survey 2026-11-17 §6). Such a test is under tests/panel/
// or web/tests/, or names the panel server entry points, or directly imports a helper that does.
const SERVES_PANEL = /\b(?:createPanelServer|startPanelFromArgs|loadStaticFiles)\b|panel\/server\.js/;
function servesPanel(files) {
  const texts = new Map(listTests("tests", CODE).map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const helpers = new Set([...texts].filter(([f, text]) => !ROOT_TEST.test(f) && SERVES_PANEL.test(text)).map(([f]) => f));
  return files.find((f) => /^(tests\/panel|web\/tests)\//.test(f) ||
    (texts.has(f) && (SERVES_PANEL.test(texts.get(f)) || directImports(f, texts.get(f)).some((t) => helpers.has(t)))));
}
function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) newest = Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs);
  }
  return newest;
}
function ensureWebDist(files) {
  const needing = servesPanel(files);
  if (!needing) return 0;
  const index = join(root, "web", "dist", "index.html");
  const src = join(root, "web", "src");
  const why = !existsSync(index) ? "web/dist is missing" : existsSync(src) && statSync(index).mtimeMs < newestMtime(src) ? "web/dist is older than web/src" : null;
  if (why === null) return 0;
  let webPkg = {};
  try { webPkg = JSON.parse(readFileSync(join(root, "web", "package.json"), "utf8")); } catch { /* no web workspace */ }
  if (!webPkg.scripts?.build) {
    console.log(`test-affected: ${why} and ${needing} serves the panel, but web/package.json has no build script; not building`);
    return 0;
  }
  console.log(`test-affected: ${why} and ${needing} serves the panel: running npm run build --workspace web first`);
  const r = spawnSync("npm", ["run", "build", "--workspace", "web"], { cwd: root, stdio: "inherit" });
  if (r.error) console.error(r.error);
  return r.status ?? 1;
}

const skipped = [];
const skipCountKind = "skipped-or-todo-v1";
const countSkips = (assertions) => assertions.filter((t) => t.status === "skipped" || t.status === "todo").length;
/** Per-suite vitest JSON, kept so the summary can bucket this run's failures (#595). */
const reports = new Map();
const userReporter = vitestArgs.some((a) => a === "--reporter" || a.startsWith("--reporter="));
// vitest's JSON result goes to a known path under the git dir, kept after the run: it is what --rerun-failed reads.
function runVitest(suite, cwd, files) {
  const result = join(reportDir, `last-run.${suite}.json`);
  rmSync(result, { force: true });
  const reporters = [...(userReporter ? [] : ["--reporter=default"]), "--reporter=json", `--outputFile.json=${result}`];
  const r = spawnSync(vitestBin, ["run", ...files, ...vitestArgs, ...reporters], { cwd, stdio: "inherit", env: childEnv });
  if (r.error) console.error(r.error);
  const status = r.status ?? 1;
  if (!existsSync(result)) {
    // Without the result the skips cannot be reported, so the run cannot count as green (Rule 12).
    console.error(`test-affected: vitest wrote no JSON result in ${relative(root, cwd) || "."}; skips unknown`);
    return status || 1;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(result, "utf8"));
    if (!Array.isArray(report?.testResults) || report.testResults.some((file) => typeof file?.name !== "string"
      || !Array.isArray(file.assertionResults))) throw new Error("invalid testResults");
  } catch {
    console.error(`test-affected: vitest wrote an unreadable JSON result in ${relative(root, cwd) || "."}; skips unknown`);
    return status || 1;
  }
  for (const file of report.testResults) {
    const n = countSkips(file.assertionResults);
    if (n) skipped.push([relative(root, file.name), n]);
  }
  reports.set(suite, report);
  return status;
}

// --- R10-A: reuse a file's green when nothing it reads has changed (spec 2026-12-10) -------------------------------
// keyVersion and the walk live in testResultsCache.mjs. `identity` and `env` are per gate; `hash`/`text` are per file.
const knownFlakeSet = (() => {
  const p = join(root, "docs", "handoff", "known-load-flakes.md");
  return new Set(existsSync(p) ? [...readFileSync(p, "utf8").matchAll(/tests\/[\w./-]+\.test\.tsx?/g)].map((m) => m[0]) : []);
})();
// The git dir (per worktree), not the common dir: node_modules, web/dist and .vitest-cache are worktree-local
// (independent review finding 11), so a result green in one tree must not green another.
const resultsGitDir = join(root, git(["rev-parse", "--git-dir"]).trim());
const gateHasher = makeHasher(root);
function cliIdentity() {
  const read = (rel) => { try { return JSON.parse(readFileSync(join(root, rel), "utf8")); } catch { return null; } };
  const bin = process.env.ORCA_CCLOOP_BIN;
  const entry = bin && existsSync(bin) ? bin : join(root, "node_modules", "ccloop", "dist", "cli.js");
  let binaryHash = "absent";
  try { binaryHash = createHash("sha256").update(readFileSync(entry)).digest("hex"); } catch { /* no ccloop built */ }
  return { node: process.version, git: (() => { try { return git(["--version"]).trim(); } catch { return "unknown"; } })(), ccloopBinary: binaryHash, ccloopBuild: read(join(root, "node_modules", "ccloop", "dist", "build-info.json"))?.commit ?? "absent" };
}
const gateIdentity = Object.entries(cliIdentity());
const gateEnv = environmentFacts(process.env);
const setupFilesDir = "tests/setup";
const setupHash = treeHash(root, setupFilesDir, (p) => gateHasher.hash(p));
const configFiles = ["package.json", "package-lock.json", "vitest.config.ts", "web/package.json", "web/vite.config.ts", "web/tsconfig.json", "web/tests/setup.ts"]
  .concat(readdirSync(root).filter((n) => /^tsconfig[^/]*\.json$/.test(n)));
const packageLockHash = gateHasher.hash("node_modules/.package-lock.json");
// Which root tests serve the panel (they read web/dist): computed once, not once per file (servesPanel walks every test).
let panelSet = null;
const servesPanelOnce = (file) => {
  if (panelSet === null) {
    panelSet = new Set();
    const texts = new Map(listTests("tests", CODE).map((f) => [f, readFileSync(join(root, f), "utf8")]));
    const helpers = new Set([...texts].filter(([f, text]) => !ROOT_TEST.test(f) && SERVES_PANEL.test(text)).map(([f]) => f));
    for (const [f, text] of texts) {
      if (/^(tests\/panel)/.test(f) || SERVES_PANEL.test(text) || directImports(f, text).some((t) => helpers.has(t))) panelSet.add(f);
    }
  }
  return panelSet.has(file);
};

/** The key for one test file, or `{ notCacheable: reason }`. `suite` is "root" or "web"; `file` is repo-relative.
 *  Every expensive input (web/dist, the setup tree, a file's data set) is computed once per gate. */
const webDistHashOnce = () => (webDistHash ??= treeHash(root, "web/dist", (p) => gateHasher.hash(p)));
let webDistHash = null;
// The web row's kind is its own generation marker. Before 2026-12-12 the key was taken before ensureWebDist, so a
// panel green could name the pre-build bytes; that green outlives a build-budget change or a source-only revert.
// Bumping this row retires only panel keys -- KEY_VERSION and every non-panel key stay usable.
const WEB_ROW = "web-after-build-v2";
function fileKey(suite, file) {
  const { files: closure, texts } = closureOf(root, file, { readText: (p) => gateHasher.text(p) });
  const fileText = gateHasher.text(file) ?? "";
  // The closure's texts too: a shared helper that names a fixture makes that fixture an input of every test using it.
  const data = namedDataFiles(root, texts);
  const reason = notCacheableReason(fileText, texts, { computedRead: isComputedRead(fileText), knownFlake: knownFlakeSet.has(file) });
  if (reason) return { notCacheable: reason };
  const rows = [["file", file, gateHasher.hash(file)]];
  for (const f of closure) if (f !== file) rows.push(["dep", f, gateHasher.hash(f)]);
  for (const f of data.files) rows.push(["data", f, gateHasher.hash(f)]);
  for (const f of configFiles) rows.push(["config", f, gateHasher.hash(f)]);
  rows.push(["setup", setupFilesDir, setupHash]);
  rows.push(["identity", "node_modules/.package-lock.json", packageLockHash]);
  if (servesPanelOnce(file)) rows.push([WEB_ROW, "web/dist", webDistHashOnce()]);
  const key = resultKey({ suite, files: rows, identity: gateIdentity, env: gateEnv });
  return { key, durationMs: durations[suite]?.get(file) ?? 0 };
}

/** Split a suite's files into those with a reusable green and those that must run. Reports not-cacheable counts. */
function partition(suite, files) {
  const reuse = [];
  const run = [];
  const blind = [];
  for (const file of files) {
    const k = fileKey(suite, file);
    if (k.notCacheable) { run.push(file); blind.push([file, k.notCacheable]); continue; }
    if (loadRecord(resultsGitDir, suite, file, k.key)) { reuse.push([file, k.key, loadRecord(resultsGitDir, suite, file, k.key)]); continue; }
    run.push(file);
    pendingKeys.set(`${suite}\0${file}`, k.key);
  }
  return { reuse, run, blind };
}
// Keys computed during the partition, used to record greens after the run.
const pendingKeys = new Map();

// Runs typechecks and the two suites under the lock, writes last-run.json, returns the exit status.
async function runSelection(kind, rootFiles, webFiles, typechecks, { reuse = true, record = true, inputs = null, deferred = [] } = {}) {
  const startHead = inputs?.startHead ?? git(["rev-parse", "HEAD"]).trim();
  mkdirSync(reportDir, { recursive: true, mode: 0o700 });
  await acquireLock();
  const headNow = () => git(["rev-parse", "HEAD"]).trim();
  const waitedHead = headNow();
  if (waitedHead !== startHead || (inputs?.startClean && !treeClean())) {
    console.error("test-affected: gate inputs changed after selection; run the gate again");
    writeFileSync(lastRunPath, JSON.stringify({ kind, at: new Date().toISOString(), head: waitedHead, base: base ?? null,
      startHead, baseCommit: inputs?.baseCommit ?? null, startClean: inputs?.startClean ?? null,
      revisionEvidence: "changed-before-run", status: 1, selection: { root: rootFiles, web: webFiles }, suites: {} }, null, 2) + "\n");
    return 1;
  }
  uptime("start");
  // web/dist is an input of a panel test's key (fileKey): build a missing or stale dist before any key is taken, so a
  // green is recorded against the bytes the test served, never the pre-build bytes the build just replaced.
  const built = ensureWebDist([...rootFiles, ...webFiles]);
  // R10-A: `toRun` is what the suites receive and what `entry.files` holds, so the "selected but never reported" rule
  // does not fail a reused file (review finding 4).
  pendingKeys.clear();
  const parts = {};
  if (reuse) {
    for (const [suite, files] of [["root", rootFiles], ["web", webFiles]]) parts[suite] = partition(suite, files);
  } else {
    for (const [suite, files] of [["root", rootFiles], ["web", webFiles]]) parts[suite] = { reuse: [], run: files, blind: [] };
    // --force records this run; --rerun-failed neither reads nor writes the cache (spec 2026-12-10 §7).
    if (record) for (const suite of ["root", "web"]) for (const file of parts[suite].run) { const k = fileKey(suite, file); if (!k.notCacheable) pendingKeys.set(`${suite}\0${file}`, k.key); }
  }
  const reusedTime = Object.values(parts).flatMap((p) => p.reuse).reduce((s, [, , rec]) => s + (rec.durationMs ?? 0), 0);
  const reusedSkips = { known: 0, unknownFiles: [] };
  for (const [file, , rec] of Object.values(parts).flatMap((p) => p.reuse)) {
    if (rec.skipCountKind === skipCountKind && Number.isSafeInteger(rec.skippedTests) && rec.skippedTests >= 0) reusedSkips.known += rec.skippedTests;
    else reusedSkips.unknownFiles.push(file);
  }
  const blindAll = Object.values(parts).flatMap((p) => p.blind);
  const rootToRun = parts.root.run;
  const webToRun = parts.web.run;
  const nReused = Object.values(parts).reduce((s, p) => s + p.reuse.length, 0);
  console.log(`test-affected: reused ${nReused} test files whose inputs are unchanged (${Math.round(reusedTime / 1000)} s of summed file time recorded)`);
  if (reuse) {
    if (nReused) {
      for (const [suite, files] of [["root", parts.root], ["web", parts.web]]) for (const [file] of files.reuse) console.log(`  reused ${suite} ${file}`);
      if (reusedSkips.known) console.log(`test-affected: ${reusedSkips.known} known skipped tests in reused files`);
      if (reusedSkips.unknownFiles.length) console.log(`test-affected: skipped count unknown for ${reusedSkips.unknownFiles.length} reused files with legacy observations`);
    }
    if (blindAll.length) {
      console.log(`test-affected: ${blindAll.length} files not cacheable (they run every gate)`);
      for (const [file, why] of blindAll.slice(0, 20)) console.log(`  not-cacheable ${file}: ${why}`);
      if (blindAll.length > 20) console.log(`  not-cacheable … ${blindAll.length - 20} more`);
    }
  }
  const statuses = [];
  if (built !== 0) {
    console.error("test-affected: npm run build --workspace web failed; not running the tests (they would fail on panel-dist-missing)");
    statuses.push(built);
  } else {
    // Type-only imports are invisible to the module graph; the typecheck always runs, even when nothing is selected.
    for (const [cmd, args] of typechecks) {
      const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit" });
      if (r.error) console.error(r.error);
      statuses.push(r.status ?? 1);
    }
  }
  const typecheckStatus = statuses.find((s) => s !== 0) ?? 0;
  const suites = {};
  if (built === 0) {
    if (rootToRun.length) suites.root = { files: rootToRun, status: runVitest("root", root, rootToRun) };
    if (webToRun.length) suites.web = { files: webToRun, status: runVitest("web", join(root, "web"), webToRun.map((f) => relative("web", f))) };
  }
  // Tester #612: a selected file vitest never reported did not run; it fails the run even when vitest exited 0.
  const neverRan = {};
  for (const [suite, entry] of Object.entries(suites)) {
    const report = reports.get(suite);
    if (report === undefined) continue; // no JSON at all: runVitest already failed the suite
    neverRan[suite] = neverRanFiles(entry.files, report, root);
    if (neverRan[suite].length > 0 && entry.status === 0) entry.status = 1;
  }
  const head = headNow();
  const inputsMoved = head !== startHead || (inputs?.startClean && !treeClean());
  const revisionEvidence = inputsMoved ? "changed-during-run" : inputs?.startClean ? "clean-endpoints" : "worktree-unbound";
  if (inputsMoved) {
    console.error("test-affected: gate inputs changed during execution; run the gate again");
    statuses.push(1);
  }
  // R10-A: record greens per file from this run. A red file in the suite does not suppress the greens of the others
  // (review finding 9). Per-file: passed, no failed assertion, not never-ran. A re-run (record: false) writes nothing.
  if (built === 0 && record && !inputsMoved) {
    for (const suite of Object.keys(suites)) {
      const report = reports.get(suite);
      if (report === undefined) continue;
      const neverRanSet = new Set(neverRan[suite] ?? []);
      for (const t of report.testResults ?? []) {
        const file = relative(root, t.name).split(sep).join("/");
        const key = pendingKeys.get(`${suite}\0${file}`);
        if (!key || neverRanSet.has(file)) continue;
        const assertions = t.assertionResults ?? [];
        const failed = assertions.filter((a) => a.status === "failed").length;
        if (failed > 0 || t.status !== "passed" || assertions.some((a) => a.status !== "passed" && !["pending", "todo", "skipped"].includes(a.status))) continue;
        try {
          storeRecord(resultsGitDir, { suite, file, key, durationMs: durations[suite]?.get(file) ?? 0,
            skippedTests: countSkips(assertions), skipCountKind, head });
        } catch (error) { console.log(`test-affected: could not record a result for ${file}: ${error.message}`); }
      }
    }
  }
  for (const s of Object.values(suites)) statuses.push(s.status);
  const status = statuses.find((s) => s !== 0) ?? 0;
  const observed = Object.fromEntries(Object.entries(parts).map(([suite, part]) => {
    const report = reports.get(suite);
    const unreported = neverRan[suite] ?? part.run;
    const missing = new Set(unreported);
    return [suite, {
      report: report ? "current" : suites[suite] ? "missing" : "not-run",
      reported: part.run.filter((file) => !missing.has(file)),
      unreported,
      skipped: unreported.length ? null : (report?.testResults ?? []).reduce((n, file) => n + countSkips(file.assertionResults), 0),
    }];
  }));
  writeFileSync(lastRunPath, JSON.stringify({ kind, at: new Date().toISOString(), head,
    base: base ?? null, startHead, baseCommit: inputs?.baseCommit ?? null, startClean: inputs?.startClean ?? null, revisionEvidence,
    status, buildStatus: built, typecheckStatus, typechecks, selection: { root: rootFiles, web: webFiles },
    deferred: deferred.map(([suite, file, reason, selectedBecause]) => ({ suite, file, reason, selectedBecause })),
    reused: Object.fromEntries(Object.entries(parts).map(([s, p]) => [s, p.reuse.map(([f]) => f)])), reusedSkips, observed, suites }, null, 2) + "\n");
  if (rootFiles.length + webFiles.length) {
    // A skip is reported, not hidden: this is how a missing ORCA_CCLOOP_BIN / ORCA_AGENTS_TABLE shows up.
    const totalSkips = skipped.reduce((sum, [, n]) => sum + n, 0) + reusedSkips.known;
    const incomplete = reusedSkips.unknownFiles.length > 0 || Object.values(observed).some((o) => o.skipped === null);
    console.log(`test-affected: ${incomplete ? "at least " : ""}${totalSkips} skipped tests${reusedSkips.known ? ` (${reusedSkips.known} of them in reused files)` : ""}`);
    for (const [file, n] of skipped) console.log(`  ${file}: ${n} skipped`);
  }
  console.log(`test-affected: JSON report: ${lastRunPath} (vitest results beside it: last-run.root.json, last-run.web.json)`);
  const load = uptime("end");
  // #595: a red run says what kind of red it was, and whether the machine was too loaded for a timeout to mean anything.
  // Reporting only: the exit status above is unchanged.
  for (const report of reports.values()) {
    for (const line of failureLines(summarizeFailures(report, { load }))) console.log(line);
  }
  for (const [suite, files] of Object.entries(neverRan)) for (const line of neverRanLines(suite, files)) console.log(line);
  return status;
}

// --- --rerun-failed ----------------------------------------------------------------------------------------------
if (rerunFailed) {
  if (!existsSync(lastRunPath)) fail(`--rerun-failed: no report of a last run at ${lastRunPath}; run npm test or npm run test:full first`);
  const last = JSON.parse(readFileSync(lastRunPath, "utf8"));
  if (["changed-before-run", "changed-during-run"].includes(last.revisionEvidence)) fail("--rerun-failed: last gate inputs changed; run the gate again");
  const failed = { root: [], web: [] };
  for (const [suite, entry] of Object.entries(last.suites ?? {})) {
    if (entry.status === 0) continue;
    const result = join(reportDir, `last-run.${suite}.json`);
    if (!existsSync(result)) fail(`--rerun-failed: the last run's ${suite} suite failed but left no vitest JSON at ${result}; cannot tell which files failed`);
    if (last.observed?.[suite]?.report === "missing") fail(`--rerun-failed: no usable current vitest report for ${suite}; run the gate again`);
    const report = JSON.parse(readFileSync(result, "utf8"));
    failed[suite].push(...(report.testResults ?? []).filter((t) => t.status === "failed").map((t) => relative(root, t.name)));
    // A file the run selected but vitest never reported (a worker crash) failed as far as anyone can tell (#612).
    failed[suite].push(...neverRanFiles(entry.files, report, root));
  }
  console.log(`test-affected: --rerun-failed: a re-run of failed files, not a gate (last run: ${last.kind}, ${last.at}, HEAD ${last.head})`);
  if ((last.buildStatus ?? 0) !== 0) fail("--rerun-failed: the last run's web build failed, so its tests never ran; run the gate again");
  // A red typecheck (the import check is one) is a failure like any other: without repeating it, a re-run of the tests alone
  // exits 0, and main stayed red for two sessions that way (2026-12-25). Older reports do not name the commands.
  const failedTypechecks = last.typecheckStatus === 0 ? [] : last.typechecks ?? fail("--rerun-failed: the last run's typecheck failed and its report does not name the commands; run the gate again");
  if (failedTypechecks.length > 0) console.log("test-affected: the last run's typecheck failed; it runs again");
  const files = { root: [...new Set(failed.root)].sort(), web: [...new Set(failed.web)].sort() };
  for (const suite of ["root", "web"]) for (const f of files[suite]) console.log(`  rerun ${suite} ${f}`);
  console.log(`test-affected: ${files.root.length + files.web.length} failed files to re-run (${files.root.length} root, ${files.web.length} web)`);
  if (files.root.length + files.web.length + failedTypechecks.length === 0) process.exit(0);
  const status = await runSelection("rerun-failed", files.root, files.web, failedTypechecks, { reuse: false, record: false });
  console.log(`test-affected: that was a re-run of failed files, not a gate (exit ${status})`);
  process.exit(status);
}

// --- the green stamp ---------------------------------------------------------------------------------------------
// Checked before any selection work: an identical tree is never gated twice (session 2026-11-17 evening ruling).
const startClean = !dryRun && full && treeClean();
const startTree = startClean ? headTree() : null;
if (startTree && existsSync(join(stampDir, startTree))) {
  const stamp = readFileSync(join(stampDir, startTree), "utf8").trim();
  if (!force) {
    console.log(`test-affected: tree ${startTree} was already run green in full (${stamp}); not running it again. --force runs it anyway`);
    process.exit(0);
  }
  console.log(`test-affected: tree ${startTree} was already run green in full (${stamp}); --force: running it again`);
}

// --- changed paths ----------------------------------------------------------------------------------------------
const hasRef = (ref) => spawnSync("git", ["rev-parse", "--verify", "--quiet", ref], { cwd: root }).status === 0;
// On a branch other than main the work is what the branch adds to local main, so an unpushed main commit (a repin's
// lockfile) does not select the whole suite on every branch cut from it; on main itself the base is origin/main, so
// push and installing the panel service still see the commits they are about to ship.
const branch = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
if (base === undefined) {
  if (branch !== "main" && hasRef("refs/heads/main")) base = "main";
  else if (hasRef("refs/remotes/origin/main")) base = "origin/main";
  else if (hasRef("refs/heads/main")) base = "main";
  else fail("neither origin/main nor main exists; pass --base <ref>");
}

// `--name-status -z`: a status token, then one path, or two for a rename/copy (both kept: the old path is gone).
function nameStatusPaths(out) {
  const tokens = out.split("\0");
  const paths = [];
  for (let i = 0; i < tokens.length - 1; ) {
    const status = tokens[i++];
    paths.push(tokens[i++]);
    if (status.startsWith("R") || status.startsWith("C")) paths.push(tokens[i++]);
  }
  return paths;
}

const startHead = git(["rev-parse", "HEAD"]).trim();
const baseCommit = git(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]).trim();
const stagedPaths = nameStatusPaths(git(["diff", "--name-status", "-z", "-M", "--cached", startHead]));
const unstagedPaths = nameStatusPaths(git(["diff", "--name-status", "-z", "-M"]));
const localChanges = [
  ...stagedPaths,
  ...unstagedPaths,
  ...git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean),
];
const changed = [...new Set([
  ...nameStatusPaths(git(["diff", "--name-status", "-z", "-M", `${baseCommit}...${startHead}`])),
  ...localChanges,
])].sort();

// --- rules ------------------------------------------------------------------------------------------------------
function listTests(rel, pattern) {
  const abs = join(root, rel);
  if (!existsSync(abs)) return [];
  if (!statSync(abs).isDirectory()) return pattern.test(rel) ? [rel] : [];
  const out = [];
  for (const entry of readdirSync(abs, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = relative(root, join(entry.parentPath, entry.name));
    if (pattern.test(file)) out.push(file);
  }
  return out;
}

// src/<dir>/... and tests/<dir>/... => tests/<dir>/; top-level src/*.ts => tests/entry/; scripts/... => tests/scripts/.
function mirror(p) {
  const parts = p.split("/");
  if (parts[0] === "scripts") return "tests/scripts/";
  if (parts[0] === "src") return parts.length === 2 ? "tests/entry/" : `tests/${parts[1]}/`;
  return parts.length > 2 ? `tests/${parts[1]}/` : null;
}

const selection = { root: new Map(), web: new Map() };
const selecting = new Set();
function select(suite, files, reason, path) {
  for (const file of files) {
    if (!selection[suite].has(file)) selection[suite].set(file, []);
    selection[suite].get(file).push(reason);
    selecting.add(path);
  }
}

// Data read as text from tests/ or web/tests/: the suite's test files and helpers that name it, by its basename as a
// whole quoted name or path segment ("golden.json", ".../golden.json", not "hook-golden.json"). Paths are mostly built
// from segments (join(here, "..", "fixtures", "golden.json")), so the basename is what a source reliably contains.
const sources = new Map();
function namedBy(suite, p) {
  const dir = suite === "web" ? "web/tests" : "tests";
  if (!sources.has(dir)) {
    sources.set(dir, listTests(dir, CODE).map((f) => [f, readFileSync(join(root, f), "utf8")]));
  }
  const name = p.slice(p.lastIndexOf("/") + 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const token = new RegExp(`["'\`/]${name}["'\`]`);
  return sources.get(dir).filter(([f, text]) => f !== p && token.test(text)).map(([f]) => f);
}

// A ccloop repin (plan 2026-11-10-tester-followup-b T9, ruling R6): when package.json differs from the merge base only in
// dependencies.ccloop and package-lock.json only in its root entry's ccloop line and ccloop's own entries (the shape
// scripts/pin-ccloop.mjs checks), the two files select only the tests that run the real ccloop instead of the whole suite.
// Any other difference keeps them whole-suite config.
// Tester follow-up I (2026-11-13, human: 「点头改」): "run the real ccloop" is decided by code, not by naming ccloop. The
// real binary enters a test only as the value of process.env.ORCA_CCLOOP_BIN, so a file reads it (an assignment or a
// delete is not a read), or imports, directly, a helper under tests/ or web/tests/ that reads it (ccloopWorld's
// realBinary, the scheduler sandbox). Naming ccloop selected ~500 files: shared fixtures carry a fake `ccloopBin` field and
// the module graph is transitive, so every importer of web.ts or driverHarness.ts ran on a repin.
const READS_REAL_CCLOOP = /(?<!delete\s+)\bprocess\.env\.ORCA_CCLOOP_BIN\b(?!\s*=(?!=))/;
const realCcloop = new Map();
function realCcloopTests(suite) {
  if (!realCcloop.has(suite)) {
    const [dir, pattern] = suite === "web" ? ["web/tests", WEB_TEST] : ["tests", ROOT_TEST];
    const texts = listTests(dir, CODE).map((f) => [f, readFileSync(join(root, f), "utf8")]);
    const readers = new Set(texts.filter(([, text]) => READS_REAL_CCLOOP.test(text)).map(([f]) => f));
    const rows = [];
    for (const [f, text] of texts) {
      if (!pattern.test(f)) continue;
      const via = readers.has(f) ? null : directImports(f, text).find((target) => readers.has(target));
      if (readers.has(f)) rows.push([f, "reads ORCA_CCLOOP_BIN"]);
      else if (via) rows.push([f, `imports ${via}, which reads ORCA_CCLOOP_BIN`]);
    }
    realCcloop.set(suite, rows);
  }
  return realCcloop.get(suite);
}
const ccloopOwn = (key) => key === "node_modules/ccloop" || key.startsWith("node_modules/ccloop/");
function withoutCcloop(manifest) {
  const copy = structuredClone(manifest ?? {});
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) delete copy[field]?.ccloop;
  return copy;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const jsonObject = (text) => {
  const value = JSON.parse(text);
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
};
let manifestBase;
function manifestAtBase(path) {
  if (manifestBase === undefined) {
    const r = spawnSync("git", ["merge-base", baseCommit, startHead], { cwd: root, encoding: "utf8" });
    manifestBase = r.status === 0 ? r.stdout.trim() : null;
  }
  if (manifestBase === null) return null;
  const r = spawnSync("git", ["show", `${manifestBase}:${path}`], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  return r.status === 0 ? jsonObject(r.stdout) : null;
}
function manifestHere(path) { return jsonObject(readFileSync(join(root, path), "utf8")); }
let packagePair;
function rootPackages() {
  return packagePair ??= [manifestAtBase("package.json"), manifestHere("package.json")];
}
function ccloopPinOnly() {
  try {
    const [pkgBefore, pkgNow] = rootPackages();
    const lockBefore = manifestAtBase("package-lock.json"), lockNow = manifestHere("package-lock.json");
    if (!pkgBefore || !pkgNow || !lockBefore || !lockNow || !same(withoutCcloop(pkgBefore), withoutCcloop(pkgNow))) return false;
    const { packages: before = {}, ...lockRestBefore } = lockBefore;
    const { packages: after = {}, ...lockRestNow } = lockNow;
    if (!same(lockRestBefore, lockRestNow)) return false;
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].every((key) =>
      ccloopOwn(key) || (key === "" ? same(withoutCcloop(before[key]), withoutCcloop(after[key])) : same(before[key], after[key])));
  } catch {
    return false;
  }
}
const PIN_FILES = new Set(["package.json", "package-lock.json"]);
// Files the pin rule selected run in npm test even when they would be deferred (ruling 2026-11-24, question 1): a repin
// is exactly when the real-ccloop E2E must run.
const pinSelected = new Set();
const ambiguousManifest = [...PIN_FILES].some((p) => stagedPaths.includes(p) && unstagedPaths.includes(p));
const pinOnly = !ambiguousManifest && changed.some((p) => PIN_FILES.has(p)) && ccloopPinOnly();

// The read-budget alias runs exactly the test it names. Do not guess the effects of a different shell command, a
// lifecycle hook, a script with a different target, or any non-script manifest delta. Extend with evidence of consumers.
const READ_BUDGET_TEST = "tests/panel/readBudgets.test.ts";
const readBudgetAlias = (command) => typeof command === "string" &&
  /^vitest run tests\/panel\/readBudgets\.test\.ts(?: --reporter=(?:dot|default|verbose))?$/.test(command);
function readBudgetAliasOnly() {
  try {
    const [before, after] = rootPackages();
    if (!before || !after) return false;
    const { scripts: beforeScripts, ...beforeFields } = before;
    const { scripts: afterScripts, ...afterFields } = after;
    if (!same(beforeFields, afterFields) || !beforeScripts || !afterScripts) return false;
    const { "gate:perf": beforeAlias, ...beforeOther } = beforeScripts;
    const { "gate:perf": afterAlias, ...afterOther } = afterScripts;
    return beforeAlias !== afterAlias && readBudgetAlias(beforeAlias) && readBudgetAlias(afterAlias) && same(beforeOther, afterOther);
  } catch { return false; }
}
const narrowManifest = !ambiguousManifest && changed.includes("package.json") && !changed.includes("package-lock.json") && readBudgetAliasOnly();
const requiredGuards = new Set();

// What each file cost on record; a suite without a results cache cannot defer by duration (said out loud below).
const durations = { root: recordedDurations("root"), web: recordedDurations("web") };

// [file whose importers to find, the changed path it stands for]
const relatedRoot = [];
const relatedWeb = [];
const dataFiles = [];
let webTypecheck = false;

/**
 * #644 round eight (spine-remainder spec §2, review finding 2): web/src/controlTypes.ts re-exports server declarations,
 * so a change to ANY src file the Web program reaches can break the Web typecheck -- not only webProtocol.ts. The set
 * is what TypeScript resolves from web/src under web/tsconfig.json (parsed, not checked: a few seconds), computed only
 * when a changed src file could be in it. scripts/check-imports.mjs caps its size.
 */
let webProgramSrc = null;
function inWebProgram(path) {
  if (webProgramSrc === null) {
    const ts = createRequire(join(root, "package.json"))("typescript");
    const configPath = join(root, "web", "tsconfig.json");
    const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, join(root, "web"), undefined, configPath);
    const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
    webProgramSrc = new Set(program.getSourceFiles().map((source) => relative(root, source.fileName).split("\\").join("/")).filter((file) => file.startsWith("src/")));
  }
  return webProgramSrc.has(path);
}

// A large mirror directory (spec 2026-10-20 §12; human ruling 2026-11-18, 「同意」, session 4389b15f):
// one src/control change selected tests/control whole, 374-494 files and 408-508 s per run, while the whole wide tier
// is 799 files. Above MIRROR_MAX test files the mirror selects only the tests named after the changed module (its
// basename as a file-name prefix, anywhere in the directory); the direct importers, changed tests, data and catalogue
// rows still apply. A gone module also selects the tests that still import it. Since 2026-11-24 this holds with or
// without a results cache.
const MIRROR_MAX = 60;
const narrowed = new Map(); // changed path -> the large mirror directory it did not select whole
function selectMirror(p, dir, label) {
  const tests = listTests(dir, ROOT_TEST);
  if (tests.length <= MIRROR_MAX) return select("root", tests, `${p} (${label}${dir})`, p);
  narrowed.set(p, dir);
  const stem = p.slice(p.lastIndexOf("/") + 1).replace(/(\.test)?\.[^.]+$/, "");
  const named = stem ? tests.filter((f) => f.slice(f.lastIndexOf("/") + 1).startsWith(stem)) : [];
  select("root", named, `${p} (name match in ${dir}: ${tests.length} tests > ${MIRROR_MAX}, not the whole mirror)`, p);
}
for (const p of changed) {
  if (p.startsWith("web/") || p === "src/control/webProtocol.ts" || (!webTypecheck && p.startsWith("src/") && inWebProgram(p))) webTypecheck = true;
  const present = existsSync(join(root, p));
  if (pinOnly && PIN_FILES.has(p)) {
    for (const suite of ["root", "web"]) {
      for (const [f, why] of realCcloopTests(suite)) { select(suite, [f], `${p} (ccloop pin only: ${why})`, p); pinSelected.add(f); }
    }
  } else if (p === "package.json" && narrowManifest) {
    if (!regularGuardAt(root, READ_BUDGET_TEST)) fail(`guard-unavailable: ${READ_BUDGET_TEST} (required by ${p}#scripts.gate:perf)`);
    requiredGuards.add(READ_BUDGET_TEST);
    select("root", [READ_BUDGET_TEST], `${p} (read-budget alias)`, p);
  } else if (isRootConfig(p)) select("root", listTests("tests", ROOT_TEST), `${p} (config: whole suite)`, p);
  else if (WEB_CONFIG.has(p)) select("web", listTests("web/tests", WEB_TEST), `${p} (config: whole web suite)`, p);
  else if (/^(src|tests|scripts)\//.test(p)) {
    const dir = mirror(p);
    if (p.startsWith("tests/") && !CODE.test(p)) dataFiles.push(["root", p]);
    // A deleted or renamed-away module has no importers left in the graph: its mirror directory only (narrowed: above).
    if (!present) {
      if (dir) selectMirror(p, dir, "gone: mirror ");
      if (narrowed.has(p)) relatedRoot.push([p, p]); // the text scan still finds its importers
    } else if (ROOT_TEST.test(p)) select("root", [p], `${p} (changed test)`, p);
    else {
      relatedRoot.push([p, p]);
      if (dir) selectMirror(p, dir, "mirror ");
    }
  } else if (/^web\/(src|tests)\//.test(p)) {
    // Data read as text: a web/tests fixture, or a web/src non-code file such as styles.css (tests read it by name).
    if (!CODE.test(p)) dataFiles.push(["web", p]);
    // A gone web module selects nothing by graph; the web typecheck (always run for web/**) covers its importers.
    if (present && WEB_TEST.test(p)) select("web", [p], `${p} (changed test)`, p);
    else if (present) {
      relatedWeb.push([p, p]);
      relatedRoot.push([p, p]); // root tests import web/src by value (tests/panel/webParity.test.ts)
    }
  } else {
    const reader = TEXT_READERS.find(([prefix]) => p.startsWith(prefix));
    if (reader) select("root", listTests(reader[1], ROOT_TEST), `${p} (read as text by ${reader[1]})`, p);
  }
}
for (const [suite, p] of dataFiles) {
  const pattern = suite === "web" ? WEB_TEST : ROOT_TEST;
  for (const f of namedBy(suite, p)) {
    if (pattern.test(f)) select(suite, [f], `${p} (named by ${f})`, p);
    else (suite === "web" ? relatedWeb : relatedRoot).push([f, p]); // a helper names it: the tests that import the helper
  }
}

// --- direct importers, catalogue tables, deferral ---------------------------------------------------------------
// vitest's results cache is the only record of what a file costs (gateShared.mjs). A suite without one cannot tell
// heavy files from light ones: none is deferred by duration (the real-ccloop deferral does not need it).
const SLOW_MS = 30_000;
function recordedDurations(suite) { return recordedDurationsOf(root, suite); }
// Type-only imports cannot break at run time (the typecheck covers them), so they do not make a direct importer.
const TYPE_ONLY = /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)\s*from\s*["'`][^"'`]+["'`]/g;
function directImporters(suite, pairs) {
  if (pairs.length === 0) return;
  const [dir, pattern] = suite === "web" ? ["web/tests", WEB_TEST] : ["tests", ROOT_TEST];
  const imports = listTests(dir, pattern).map((f) => {
    const out = new Set(directImports(f, readFileSync(join(root, f), "utf8").replace(TYPE_ONLY, "")));
    for (const t of [...out]) for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx"]) out.add(t + ext);
    return [f, out];
  });
  for (const [file, p] of pairs) {
    const files = imports.filter(([, out]) => out.has(file)).map(([f]) => f);
    select(suite, files, file === p ? `${p} (imported directly)` : `${p} (named by ${file}, imported directly)`, p);
  }
}

// The catalogue tables a code or a translation joins: an added error code or locale key is checked here, and #328 ②
// (refusalCoverage, distance 2 from errors.ts) is what a direct-importer selection alone misses.
const CATALOGUE_SOURCES = /^(src\/control\/errors\.ts|web\/src\/locales\/[^/]+\.ts)$/;
const CATALOGUE_TESTS = [
  ["root", "tests/panel/refusalCoverage.test.ts"], ["root", "tests/control/errorClassification.test.ts"],
  ["root", "tests/metrics/noteCodes.test.ts"], ["root", "tests/entry/skill.test.ts"], ["web", "web/tests/i18nKeys.test.ts"],
];

// #591: two guards read a file's *output* and never import it, so no module graph reaches them. The table lives in
// guardTests.mjs so this selector and the pre-commit hook (check-guards.mjs) cannot drift.
directImporters("root", relatedRoot);
directImporters("web", relatedWeb);
for (const p of changed.filter((p) => CATALOGUE_SOURCES.test(p))) {
  for (const [suite, f] of CATALOGUE_TESTS) if (existsSync(join(root, f))) select(suite, [f], `${p} (catalogue table)`, p);
}
// Tester #608: a pin-only `package.json` is not a version change, so it does not stale the generated references. #601's
// guard row for `package.json` exists to catch a version bump; letting it see the pin's own package.json contradicted the
// pin rows above. `guarded` stays the human-readable reason for the paths that do activate a guard.
const guardPaths = changed.filter((p) => !(pinOnly && PIN_FILES.has(p)) && !(narrowManifest && p === "package.json"));
for (const { path: guarded, test: guard } of guardTestsFor(guardPaths)) {
  if (!requiredGuards.has(guard) && !regularGuardAt(root, guard)) fail(`guard-unavailable: ${guard} (required by ${guarded})`);
  requiredGuards.add(guard);
  select("root", [guard], `${guarded} (guard: reads its output)`, guarded);
}
for (const { path, test } of treeScansFor(guardPaths)) {
  if (regularGuardAt(root, test)) select(test.startsWith("web/") ? "web" : "root", [test], `${path} (scan: reads the whole source directory)`, path);
}
// A data file nothing names or imports may still be read by a test (a directory listing, a computed name): the whole
// suite, said out loud, rather than nothing (Rule 12).
const fallback = [];
for (const [suite, p] of dataFiles) {
  if (selecting.has(p)) continue;
  if (narrowed.has(p)) { // what the whole mirror selected before the narrowing, not the whole suite
    fallback.push(`test-affected: no test names ${p}; selecting its mirror directory ${narrowed.get(p)}`);
    select(suite, listTests(narrowed.get(p), ROOT_TEST), `${p} (data no test names: mirror ${narrowed.get(p)})`, p);
    continue;
  }
  fallback.push(`test-affected: no test names ${p}; selecting the whole ${suite} suite`);
  select(suite, suite === "web" ? listTests("web/tests", WEB_TEST) : listTests("tests", ROOT_TEST), `${p} (data no test names: whole ${suite} suite)`, p);
}

// The real-ccloop E2E files: tests that import a ccloop world (tests/control/fixtures/ccloopWorld.ts, or a world built on
// it such as tests/flow/fixtures/flowCcloopWorld.ts) directly. Not the pin rule's "reads ORCA_CCLOOP_BIN": that also
// takes in tests/scheduler/ through sandbox.ts, a light suite (verify:scheduler measured 23.8 s, spec §1).
const CCLOOP_WORLD = /(^|\/)(ccloopWorld|flowCcloopWorld)\.ts$/;
function ccloopWorldTests(suite) {
  const [dir, pattern] = suite === "web" ? ["web/tests", WEB_TEST] : ["tests", ROOT_TEST];
  const rows = [];
  for (const f of listTests(dir, pattern)) {
    const world = directImports(f, readFileSync(join(root, f), "utf8")).find((t) => CCLOOP_WORLD.test(t) && existsSync(join(root, t))); // a quoted fixture is not an import
    if (world) rows.push([f, `imports ${world}`]);
  }
  return rows;
}

// --full: every test file (the changed-part rules above still ran, so their reasons still print beside it).
if (full) {
  select("root", listTests("tests", ROOT_TEST), "test:full (every test file)", "--full");
  select("web", listTests("web/tests", WEB_TEST), "test:full (every test file)", "--full");
}

// Deferred: a selected file that is slow on record or runs the real ccloop, unless it changed itself or the pin rule
// selected it. Never in --full.
const deferred = [];
const unknownCost = { root: 0, web: 0 };
for (const suite of full ? [] : ["root", "web"]) {
  const real = new Map(ccloopWorldTests(suite));
  for (const file of [...selection[suite].keys()]) {
    if (changed.includes(file) || pinSelected.has(file) || (suite === "root" && requiredGuards.has(file))) continue;
    const ms = durations[suite]?.get(file);
    if (ms === undefined) unknownCost[suite] += 1;
    const why = real.has(file) ? `runs the real ccloop (${real.get(file)})` : ms !== undefined && ms >= SLOW_MS ? `recorded ${(ms / 1000).toFixed(1)} s >= ${SLOW_MS / 1000} s` : null;
    if (why === null) continue;
    deferred.push([suite, file, why, selection[suite].get(file)]);
    selection[suite].delete(file);
  }
}

// --- report the selection ---------------------------------------------------------------------------------------
const rootFiles = [...selection.root.keys()].sort();
const webFiles = [...selection.web.keys()].sort();
const tier = full ? "full" : "changed";
if (full) console.log("test-affected: npm run test:full: every test file (at release or when the human asks), nothing deferred");
else {
  console.log("test-affected: npm test: the changed part (per patch set and per merge into main); npm run test:full runs everything, at release or when the human asks");
  for (const suite of ["root", "web"]) {
    if (durations[suite] === null) console.log(`test-affected: no vitest results cache for the ${suite} suite (${suite === "web" ? "web/" : ""}node_modules/.vite/vitest/*/results.json): files slow on record cannot be deferred; the selection is unchanged`);
  }
}
console.log(`test-affected: ${changed.length} changed paths against ${base} (committed since the merge base, staged, unstaged, untracked)`);
if (pinOnly) {
  console.log("test-affected: package.json and package-lock.json differ only in the ccloop pin: they select only the tests " +
    "that run the real ccloop (read ORCA_CCLOOP_BIN, or import a helper that does); other changed paths select as usual");
}
for (const [suite, files] of [["root", rootFiles], ["web", webFiles]]) {
  for (const file of files) console.log(`  ${suite} ${file} <- ${selection[suite].get(file).join("; ")}`);
}
for (const line of fallback) console.log(line);
for (const [suite, file, why, reasons] of deferred.sort((a, b) => a[1].localeCompare(b[1]))) {
  console.log(`  deferred ${suite} ${file}: ${why} <- ${reasons.join("; ")}`);
}
const idle = changed.filter((p) => !selecting.has(p));
if (idle.length) console.log(`test-affected: changed paths that select no test: ${idle.join(", ")}`);
const empty = rootFiles.length + webFiles.length === 0;
if (empty) console.log(`test-affected: 0 test files selected (no changes against ${base} select any)`);
else console.log(`test-affected: ${rootFiles.length + webFiles.length} test files selected (${rootFiles.length} root, ${webFiles.length} web)`);
if (!full) {
  console.log(`test-affected: ${deferred.length} test files deferred to npm run test:full (listed above as "deferred")`);
  const unknown = unknownCost.root + unknownCost.web;
  if (unknown) console.log(`test-affected: ${unknown} selected files have no recorded duration in the results cache: run, cost unknown`);
}
// A full selection in a repository without the real-ccloop tests needs no ccloop; only the selected files decide.
const selectedRealCcloop = rootFiles.some((f) => realCcloopTests("root").some(([x]) => x === f));
{
  const prerequisites = checkTestPrerequisites({ root, tmpdir: process.env.TMPDIR, env: process.env, requireCcloop: selectedRealCcloop });
  if (!prerequisites.ok) {
    for (const problem of prerequisites.problems) {
      if (problem.blocking === false) {
        console.log(`test-affected: note ${problem.code}: ${problem.detail}`);
        continue;
      }
      console.log(`test-affected: premise ${problem.code}: ${problem.detail}`);
      console.log(`test-affected: fix: ${problem.fix}`);
    }
    if (dryRun) console.log("test-affected: a real run would refuse until the premises above are met");
    else {
      console.log("test-affected: refusing to run: the premises above are not met (this is not a product failure)");
      process.exit(1);
    }
  } else {
    // A non-blocking note still reaches the reader: silence would hide the fallback that makes the run work.
    for (const problem of prerequisites.problems) console.log(`test-affected: note ${problem.code}: ${problem.detail}`);
  }
}
const typechecks = [["npm", ["run", "typecheck"]]];
if (webTypecheck || (full && existsSync(join(root, "web", "tsconfig.json")))) typechecks.push([join(root, "node_modules", ".bin", "tsc"), ["--noEmit", "-p", "web/tsconfig.json"]]);
// The dependency gate (scripts/check-imports.mjs, about 2 s) runs with the typechecks on every gate: run only from
// `gate`/`verify`, it went red on main unnoticed (2026-12-19). Absent in a repository that does not have it.
if (existsSync(join(root, "scripts", "check-imports.mjs"))) typechecks.push([process.execPath, [join(root, "scripts", "check-imports.mjs")]]);
console.log(`test-affected: typecheck: ${typechecks.map(([cmd, args]) => [cmd === "npm" ? cmd : cmd === process.execPath ? "node" : relative(root, cmd), ...args.map((a) => a.startsWith(root) ? relative(root, a) : a)].join(" ")).join(" ; ")}`);
if (dryRun) {
  // R10-A: show the partition without writing anything (review finding 24).
  if (!force) {
    for (const [suite, files] of [["root", rootFiles], ["web", webFiles]]) {
      if (!files.length) continue;
      const p = partition(suite, files);
      console.log(`test-affected: dry-run ${suite}: ${p.reuse.length} would reuse, ${p.run.length} would run, ${p.blind.length} not cacheable`);
    }
  }
  process.exit(0);
}

// --- run --------------------------------------------------------------------------------------------------------
const status = await runSelection(tier, rootFiles, webFiles, typechecks, { reuse: !force, deferred,
  inputs: { startHead, baseCommit, startClean: localChanges.length === 0 } });
if (!full) console.log(`test-affected: that was npm test (exit ${status}); ${deferred.length} files were deferred to npm run test:full`);
// The stamp is the tree the run started on, and only if the worktree was clean then and is still that tree and clean now.
if (full && status === 0 && startTree && treeClean() && headTree() === startTree) {
  mkdirSync(stampDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(stampDir, startTree), `${new Date().toISOString()} head ${git(["rev-parse", "HEAD"]).trim()} base ${base}\n`);
  console.log(`test-affected: full run green on a clean tree: stamped ${startTree}; a full run on this tree will not run again`);
} else if (full && status === 0) console.log("test-affected: full run green, but the worktree was not clean (or changed during the run): no stamp");
process.exit(status);
