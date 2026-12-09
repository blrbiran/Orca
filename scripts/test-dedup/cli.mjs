#!/usr/bin/env node
// Test dedup tool (spec docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md). The tool never deletes: it
// writes a report whose `redundant` verdicts carry ledger entries; a separate commit deletes (§1).
//
//   npm run test:dedup -- coverage --scope <dir|file>... --out <dir> [--commit <sha>] [--link-node-modules] [--env NAME]...
//                                  [--call-count 1] [--per-case] [--probe-only (a blindness census; not rankable)]
//                                  [--candidate-scope <dir|file>... (candidates only there; survivors from the whole scope)]
//   npm run test:dedup -- rank     --out <dir> [--candidate-scope <dir|file>...]
//   npm run test:dedup -- evidence --out <dir> [--candidates <file>...] [--only <file>... (evaluate only these)] [--id <id>]
//                                  [--budget-minutes N] [--survivor-batch N (30)] [--cache <dir> (default <out>/cache)] [--no-cache]
//                                  [--witness (search survivors even when the file cannot be redundant)]
//   npm run test:dedup -- replay   --report <report.json>
//   npm run test:dedup -- validate --report <report.json> [--repo <path>]
//   npm run test:dedup -- export   --report <report.json> --to <repo>
//
// Everything runs in a `git clone --local --no-hardlinks` under --out (Rule 15: the invoking worktree is never
// written); every vitest call holds the machine-wide gate lock and waits for the load first (§5.1).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { TraceMap, generatedPositionFor, originalPositionFor } from "@jridgewell/trace-mapping";
import { acquireGateLock, gateLockPath, nestedLockEnv, releaseGateLock, uptimeText } from "../gateShared.mjs";
import {
  K_MIN, M_MAX, applyMutant, assertionSites, assertionTargets, atomAt, buildUniverse, cacheable, candidateOutcome, generatedRanges,
  judgeBatch, killerOf, removalSet, resultKey, searchSurvivors, subtractRanges, survivorBatches,
  rule9Shape, sitesAt, survivorStep, controlStep, verdictOf,
} from "./core.mjs";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const PREFIX = "test-dedup";
// Crash/auth/transport/corruption criteria are never candidates (retirement spec Batch 2); matched on the path.
const DENYLIST = /crash|auth|transport|corrupt/i;

function fail(message) {
  console.error(`${PREFIX}: ${message}`);
  process.exit(1);
}

// --- arguments ------------------------------------------------------------------------------------------------------------
const [command, ...rest] = process.argv.slice(2);
const opts = { scope: [], candidates: [], only: [], env: [], "candidate-scope": [] };
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i];
  if (!arg.startsWith("--")) fail(`unexpected argument ${arg}`);
  const name = arg.slice(2);
  if (["link-node-modules", "probe-only", "per-case", "witness", "no-cache"].includes(name)) { opts[name] = true; continue; }
  const value = rest[++i];
  if (value === undefined) fail(`${arg} needs a value`);
  if (Array.isArray(opts[name])) {
    opts[name].push(value);
    while (rest[i + 1] !== undefined && !rest[i + 1].startsWith("--")) opts[name].push(rest[++i]);
  } else opts[name] = value;
}
const num = (name, fallback) => (opts[name] === undefined ? fallback : Number(opts[name]));

function git(cwd, args, allowFail = false) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0 && !allowFail) fail(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr.trim()}`);
  return r.status === 0 ? r.stdout.trim() : null;
}
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 1) + "\n", { mode: 0o600 });
const inside = (child, parent) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

// --- clone ----------------------------------------------------------------------------------------------------------------
/** A clone of `commit` at <dir>/clone with node_modules and the tool's .test-dedup/ files. */
function makeClone({ sourceRepo, commit, dir, linkNodeModules }) {
  const clone = join(dir, "clone");
  // Spec §9.2 (i): the clone is never the source repository, nor inside it.
  if (inside(realpathSync(dir), realpathSync(sourceRepo))) fail(`--out ${dir} is inside the source repository ${sourceRepo}`);
  git(dir, ["clone", "--quiet", "--local", "--no-hardlinks", "--no-checkout", sourceRepo, clone]);
  git(clone, ["checkout", "--quiet", "--detach", commit]);
  const modules = join(sourceRepo, "node_modules");
  if (!existsSync(modules)) fail(`no node_modules in ${sourceRepo}`);
  if (linkNodeModules) symlinkSync(realpathSync(modules), join(clone, "node_modules"));
  else {
    const r = spawnSync("/bin/cp", ["-cR", modules, join(clone, "node_modules")], { encoding: "utf8" });
    if (r.status !== 0) fail(`copying node_modules failed: ${r.stderr.trim()}`);
  }
  const tool = join(clone, ".test-dedup");
  mkdirSync(tool, { mode: 0o700 });
  for (const f of ["probe.mts", "childProbe.mjs", "ranges.mjs", "reporter.mjs"]) cpSync(join(here, f), join(tool, f));
  const baseConfig = ["vitest.config.ts", "vitest.config.mts", "vitest.config.mjs", "vitest.config.js"].find((f) => existsSync(join(clone, f)));
  if (!baseConfig) fail(`no vitest config at ${commit}`);
  writeFileSync(join(tool, "vitest.config.mjs"), `// Written by scripts/test-dedup (spec 2026-12-09 §3.1): the repository's config with the probe first.
import base from "../${baseConfig}";
const b = typeof base === "function" ? await base({ command: "serve", mode: "test" }) : base;
const probe = process.env.ORCA_TEST_DEDUP_PROBE === "1" ? [".test-dedup/probe.mts"] : [];
// isolate pinned (vitest's default): the probe's per-file state needs one module evaluation per test file (spec §14 M7).
export default { ...b, test: { ...b.test, isolate: true, setupFiles: [...probe, ...[b.test?.setupFiles ?? []].flat()] } };
`);
  // The clone's tree must equal the commit's: .test-dedup/ is the only addition, and it is not tracked.
  return clone;
}

function treeBytes(clone) {
  const a = spawnSync("git", ["diff"], { cwd: clone }).stdout.length;
  const b = spawnSync("git", ["diff", "--cached"], { cwd: clone }).stdout.length;
  return a + b;
}

// --- running vitest -------------------------------------------------------------------------------------------------------
const lockPath = gateLockPath();
let runCount = 0;
const state = { underLoad: 0 };

// The wait budget is one per command, not per vitest call: on a machine that stays above the threshold (load 60-180 on
// 10 cpus all of 2026-12-09), a per-call wait multiplied every run by minutes. Once it is spent, runs go ahead and each
// one is counted under_load in the report.
let loadWaitLeftMs = null;
async function waitForLoad() {
  const maxPerCpu = num("max-load-per-cpu", 4);
  if (loadWaitLeftMs === null) loadWaitLeftMs = num("load-wait-seconds", 300) * 1000;
  for (;;) {
    const m = /load averages?:\s*([\d.]+)/.exec(uptimeText());
    const perCpu = m ? Number(m[1]) / cpus().length : 0;
    if (perCpu <= maxPerCpu) return;
    if (loadWaitLeftMs <= 0) { state.underLoad++; return; }
    const step = Math.min(15_000, loadWaitLeftMs);
    await sleep(step);
    loadWaitLeftMs -= step;
  }
}

/**
 * One vitest invocation in the clone under the gate lock. Returns { timedOut, report, log, json }.
 * The whole process group is killed at the wall cap: a mutant can loop forever inside a worker.
 */
async function runVitest(ctx, files, { probe = false, timeoutMs, label }) {
  await waitForLoad();
  await acquireGateLock({ lockPath, root: ctx.clone, prefix: PREFIX, fail });
  const n = ++runCount;
  const log = join(ctx.runs, `${String(n).padStart(4, "0")}-${label}.log`);
  const json = log.replace(/\.log$/, ".json");
  const args = ["run", ...files, "--root", ctx.clone, "--config", ".test-dedup/vitest.config.mjs",
    "--reporter", "./.test-dedup/reporter.mjs", "--reporter", "dot"];
  const env = { ...nestedLockEnv(lockPath, ctx.env), ORCA_TEST_DEDUP_REPORT: json, ORCA_TEST_DEDUP_ROOT: ctx.clone,
    ORCA_TEST_DEDUP_PROBE: probe ? "1" : "0", ORCA_TEST_DEDUP_COVERAGE_OUT: ctx.coverageOut, ORCA_TEST_DEDUP_CALLCOUNT: ctx.callCount ?? "0", ORCA_TEST_DEDUP_CASES: ctx.perCase ? "1" : "0" };
  let timedOut = false;
  const chunks = [];
  const started = Date.now(); // after the lock and the load wait: wallMs is the run, not the queue
  try {
    await new Promise((done) => {
      const child = spawn(join(ctx.clone, "node_modules", ".bin", "vitest"), args, { cwd: ctx.clone, env, detached: true });
      child.stdout.on("data", (c) => chunks.push(c));
      child.stderr.on("data", (c) => chunks.push(c));
      const timer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, timeoutMs);
      child.on("close", () => { clearTimeout(timer); done(); });
    });
  } finally {
    releaseGateLock(lockPath);
  }
  const wallMs = Date.now() - started;
  writeFileSync(log, `$ vitest ${args.join(" ")}\n${Buffer.concat(chunks).toString("utf8")}${timedOut ? `\n[test-dedup] killed at the wall cap ${timeoutMs} ms\n` : ""}`, { mode: 0o600 });
  const report = !timedOut && existsSync(json) ? readJson(json) : null;
  return { timedOut, report, wallMs, log: relative(ctx.dir, log), json: relative(ctx.dir, json) };
}

const moduleOf = (run, file) => run.report?.modules.find((m) => m.file === file);
function failedCases(run, file) {
  const mod = moduleOf(run, file);
  return mod ? mod.cases.filter((c) => c.state === "failed").map((c) => c.id) : [];
}
function collectError(run, file) {
  const mod = moduleOf(run, file);
  return !run.timedOut && (!mod || (mod.errors.length > 0 && mod.cases.every((c) => c.state !== "passed" && c.state !== "failed")));
}
const isGreen = (run, file) => { const mod = moduleOf(run, file); return !!mod && (mod.state === "passed" || mod.state === "skipped") && mod.errors.length === 0 && mod.cases.every((c) => c.state !== "failed"); };

function knownFlakes(clone) {
  const p = join(clone, "docs", "handoff", "known-load-flakes.md");
  return new Set(existsSync(p) ? [...readFileSync(p, "utf8").matchAll(/tests\/[\w./-]+\.test\.ts/g)].map((m) => m[0]) : []);
}

function listTests(clone, scope) {
  const out = [];
  for (const entry of scope) {
    const abs = join(clone, entry);
    if (!existsSync(abs)) fail(`scope ${entry} does not exist at this commit`);
    if (statSync(abs).isFile()) { out.push(entry); continue; }
    for (const f of readdirSync(abs, { recursive: true })) if (/\.test\.tsx?$/.test(f)) out.push(join(entry, f).split(sep).join("/"));
  }
  return [...new Set(out)].sort();
}

function contextFor(dir, meta) {
  // The run env is rebuilt from the live process every time and never read back from disk: what is on disk is only the
  // recordable subset (recordableEnv), which must not be enough to leak a credential.
  return { dir, clone: join(dir, "clone"), runs: join(dir, "runs"), coverageOut: join(dir, "coverage"), env: runEnvFor(meta.sourceRepo), callCount: meta.callCount, perCase: meta.perCase };
}

// What a report may say about the environment (2026-12-09, round eight: P1's report.json carried API keys and tokens
// because the whole run env was recorded). An allowlist of names, and no name that looks like a credential even there.
const RECORDABLE = /^(PATH|NODE_OPTIONS|NODE_ENV|TMPDIR|TZ|LANG|LC_[A-Z_]+|CI|ORCA_[A-Z0-9_]+)$/;
const CREDENTIAL = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i;
function recordableEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => RECORDABLE.test(k) && !CREDENTIAL.test(k)).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function runEnvFor(sourceRepo) {
  // Review I12: no ORCA_* variable passes through unless named; ORCA_CCLOOP_BIN is resolved the way the tests do.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ORCA_") && !k.startsWith("VITEST")));
  // The tests' own default is ../ccloop beside the checkout; a linked worktree's main checkout is where that sibling is.
  const mainCheckout = dirname(resolve(sourceRepo, git(sourceRepo, ["rev-parse", "--git-common-dir"])));
  const ccloop = [process.env.ORCA_CCLOOP_BIN, resolve(sourceRepo, "..", "ccloop", "dist", "cli.js"), resolve(mainCheckout, "..", "ccloop", "dist", "cli.js")].find((p) => p && existsSync(p));
  if (ccloop) env.ORCA_CCLOOP_BIN = ccloop;
  for (const name of opts.env) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

// --- coverage (§3.1) ------------------------------------------------------------------------------------------------------
async function coverage() {
  if (opts.scope.length === 0 || !opts.out) fail("coverage needs --scope and --out");
  const sourceRepo = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  if (!opts.commit && git(sourceRepo, ["status", "--porcelain"]) !== "") fail("the tree is dirty; commit first or name --commit");
  const commit = git(sourceRepo, ["rev-parse", "--verify", `${opts.commit ?? "HEAD"}^{commit}`]);
  let dir = resolve(opts.out);
  if (existsSync(dir) && readdirSync(dir).length > 0) fail(`--out ${dir} is not empty`);
  mkdirSync(resolve(opts.out), { recursive: true, mode: 0o700 });
  // Real path: V8 reports script URLs by real path (/tmp is /private/tmp on macOS), and the probe matches on it.
  dir = realpathSync(dir);
  const startUptime = uptimeText();
  const clone = makeClone({ sourceRepo, commit, dir, linkNodeModules: opts["link-node-modules"] === true });
  const meta = { schema: 1, sourceRepo, commit, tree: git(clone, ["rev-parse", "HEAD^{tree}"]), scope: opts.scope,
    candidateScope: opts["candidate-scope"], env: recordableEnv(runEnvFor(sourceRepo)), callCount: opts["call-count"] === "1" ? "1" : "0", perCase: opts["per-case"] === true, node: process.version,
    vitest: readJson(join(clone, "node_modules", "vitest", "package.json")).version, uptime: { start: startUptime } };
  const ctx = contextFor(dir, meta);
  mkdirSync(ctx.runs, { mode: 0o700 });
  mkdirSync(ctx.coverageOut, { mode: 0o700 });
  const files = listTests(clone, opts.scope);
  if (files.length === 0) fail("the scope has no test files");
  const cap = num("run-timeout-ms", 60 * 60 * 1000);
  const probed = await runVitest(ctx, files, { probe: true, timeoutMs: cap, label: "coverage" });
  const probedMs = probed.wallMs;
  // --probe-only: a census of blindness (spec §10), not a baseline; rank refuses its output.
  if (probed.timedOut || !probed.report) fail(`the probe run did not finish (${probed.log})`);
  // --probe-only re-runs without the probe only the files red under it, so a file red only because of the probe is
  // told apart from one red either way (spec §14.2).
  const probeRed = files.filter((f) => !isGreen(probed, f));
  const plain = !opts["probe-only"] ? await runVitest(ctx, files, { probe: false, timeoutMs: cap, label: "baseline" })
    : probeRed.length > 0 ? await runVitest(ctx, probeRed, { probe: false, timeoutMs: cap, label: "baseline-probe-red" }) : probed;
  const plainMs = opts["probe-only"] ? 0 : plain.wallMs;
  if (plain.timedOut || !plain.report) fail(`the baseline run did not finish (${plain.log})`);
  const records = new Map();
  for (const f of readdirSync(ctx.coverageOut)) if (f.endsWith(".json")) { const r = readJson(join(ctx.coverageOut, f)); records.set(r.file, r); }
  const flakes = knownFlakes(clone);
  const out = {};
  for (const file of files) {
    const mod = moduleOf(probed, file);
    const greenA = isGreen(probed, file), greenB = isGreen(plain, file);
    const rec = records.get(file);
    const spawns = rec ? [...rec.load.spawns, ...Object.values(rec.cases).flatMap((c) => c.spawns)].map((s) => judgeCall(ctx, s)) : [];
    const ran = mod ? mod.cases.filter((c) => c.state === "passed" || c.state === "failed").map((c) => c.id) : [];
    out[file] = {
      status: greenA && (greenB || opts["probe-only"]) ? "green" : greenA || greenB ? "flaky" : "red",
      partiallyBlind: spawns.some((s) => s.blinding),
      blindingSpawns: [...new Map(spawns.filter((s) => s.blinding).map((s) => [`${s.api} ${s.command}`, s])).values()].slice(0, 5),
      calls: Object.entries(spawns.reduce((a, s) => { const k = `${s.api} ${s.command.split(" ")[0]}${s.blinding ? " [node]" : ""}`; a[k] = (a[k] ?? 0) + 1; return a; }, {})).map(([call, n]) => ({ call, n })),
      skipped: ran.length === 0,
      knownFlake: flakes.has(file),
      denylisted: DENYLIST.test(file),
      cases: ran,
      caseNames: Object.fromEntries((mod?.cases ?? []).map((c) => [c.id, c.name])),
      wallMs: mod?.durationMs ?? 0,
      scripts: rec?.scripts ?? {},
    };
  }
  meta.uptime.end = uptimeText();
  meta.runs = { coverage: { log: probed.log, wallMs: probedMs }, baseline: { log: plain.log, wallMs: plainMs } };
  meta.underLoad = state.underLoad;
  meta.probeOnly = opts["probe-only"] === true;
  meta.childProbe = true;
  meta.environment = environmentFacts();
  meta.commands = [`npm run test:dedup -- ${process.argv.slice(2).join(" ")}`];
  writeJson(join(dir, "meta.json"), meta);
  writeJson(join(dir, "coverage.json"), out);
  const counts = Object.values(out).reduce((a, f) => { a[f.status]++; if (f.partiallyBlind) a.partiallyBlind++; if (f.skipped) a.skipped++; return a; }, { green: 0, flaky: 0, red: 0, partiallyBlind: 0, skipped: 0 });
  console.log(`${PREFIX}: coverage of ${files.length} files at ${commit.slice(0, 8)}: ${JSON.stringify(counts)}; probe run ${probedMs} ms, plain run ${plainMs} ms; under load ${state.underLoad}`);
}

/**
 * A call blinds iff it is fork/Worker or a node process started in its tree, i.e. the child probe left a record in its
 * call dir (spec §13.2 item 3, §14). The first record is kept so a reader sees which node process it was.
 */
function judgeCall(ctx, s) {
  if (s.api === "fork" || s.api === "Worker" || !s.callDir) return { ...s, blinding: true, node: null };
  const dir = join(ctx.coverageOut, s.callDir);
  const recs = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
  const node = recs.length > 0 ? readJson(join(dir, recs[0])) : null;
  return { ...s, blinding: recs.length > 0, nodeProcesses: recs.length, node: node && { argv: node.argv, execArgv: node.execArgv } };
}

/** Facts §14 M6 names as assumptions: which node a login shell finds, and a global git hooks path. */
function environmentFacts() {
  const sh = spawnSync("/bin/sh", ["-lc", "command -v node; node --version"], { encoding: "utf8" });
  const hooks = spawnSync("git", ["config", "--global", "--get", "core.hooksPath"], { encoding: "utf8" });
  return { loginShellNode: `${sh.stdout}${sh.stderr}`.trim(), gitGlobalHooksPath: hooks.stdout.trim() || null };
}

// --- rank (§3.3) ----------------------------------------------------------------------------------------------------------
function universeOf(dir) {
  const cov = readJson(join(dir, "coverage.json"));
  const holes = new Map();
  const holesOf = (key) => {
    if (!holes.has(key)) {
      const sha = key.slice(key.lastIndexOf("@") + 1);
      const file = readdirSync(join(dir, "coverage", "sources")).find((f) => f.startsWith(sha));
      holes.set(key, file ? generatedRanges(readFileSync(join(dir, "coverage", "sources", file), "utf8")) : []);
    }
    return holes.get(key);
  };
  const files = new Map(Object.entries(cov).map(([f, v]) => [f, new Map(Object.entries(v.scripts).map(([k, segs]) => [k, subtractRanges(segs, holesOf(k))]).filter(([, segs]) => segs.length > 0))]));
  const universe = buildUniverse(files);
  const capable = new Set(Object.entries(cov).filter(([, v]) => v.status === "green" && !v.partiallyBlind && !v.skipped && !v.knownFlake).map(([f]) => f));
  // Candidates may be narrower than the scope (spec §15: P2 widens survivors to the whole root suite); survivors are not.
  const meta = readJson(join(dir, "meta.json"));
  const within = opts["candidate-scope"].length > 0 ? opts["candidate-scope"] : meta.candidateScope ?? [];
  const inCandidateScope = (f) => within.length === 0 || within.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, "")}/`));
  const eligible = new Set([...capable].filter((f) => !cov[f].denylisted && inCandidateScope(f)));
  const wallMs = new Map(Object.entries(cov).map(([f, v]) => [f, v.wallMs]));
  const set = removalSet({ cov: universe.cov, eligible, capable, wallMs, atomCount: universe.atoms.length });
  return { cov, universe, capable, eligible, set };
}

function rank() {
  if (!opts.out) fail("rank needs --out");
  const dir = resolve(opts.out);
  if (readJson(join(dir, "meta.json")).probeOnly) fail("this coverage was a --probe-only census: no baseline, nothing to rank");
  const { cov, universe, capable, eligible, set } = universeOf(dir);
  const result = {
    atoms: universe.atoms.length, files: Object.keys(cov).length, capable: capable.size, eligible: eligible.size,
    excluded: Object.entries(cov).filter(([f]) => !eligible.has(f)).map(([f, v]) => ({ file: f, why: [v.status !== "green" && v.status, v.partiallyBlind && "partially-blind", v.skipped && "skipped", v.knownFlake && "known-flake", v.denylisted && "denylisted"].filter(Boolean) })),
    coverageRedundant: set.coverageRedundant, accepted: set.accepted, R: set.R,
  };
  writeJson(join(dir, "rank.json"), result);
  console.log(`${PREFIX}: ${result.files} files, ${result.atoms} atoms, ${result.eligible} eligible, ${set.coverageRedundant.length} coverage-redundant, ${set.accepted.length} in the removal set`);
}

// --- source maps (§3.2) ---------------------------------------------------------------------------------------------------
const startsCache = new Map();
const lineStarts = (text) => { if (startsCache.has(text)) return startsCache.get(text); const s = [0]; for (let i = 0; i < text.length; i++) if (text[i] === "\n") s.push(i + 1); startsCache.set(text, s); return s; };
function toLineCol(starts, offset) { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; } return { line: lo + 1, column: offset - starts[lo] }; }
const toOffset = (starts, line, column) => (line >= 1 && line <= starts.length ? starts[line - 1] + column : -1);
const maps = new Map();
function mapOf(dir, scriptKey) {
  if (maps.has(scriptKey)) return maps.get(scriptKey);
  const sha = scriptKey.slice(scriptKey.lastIndexOf("@") + 1);
  const file = readdirSync(join(dir, "coverage", "sources")).find((f) => f.startsWith(sha));
  let value = null;
  if (file) {
    const text = readFileSync(join(dir, "coverage", "sources", file), "utf8");
    const m = /\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)\s*$/m.exec(text);
    if (m) { const map = new TraceMap(JSON.parse(Buffer.from(m[1], "base64").toString("utf8"))); value = { map, starts: lineStarts(text), source: map.sources[0] }; }
  }
  maps.set(scriptKey, value);
  return value;
}
/** transformed offset → original offset in `srcStarts`, or -1. */
function toOriginal(dir, scriptKey, offset, srcStarts) {
  const m = mapOf(dir, scriptKey);
  if (!m) return -1;
  const p = originalPositionFor(m.map, toLineCol(m.starts, offset));
  return p.line === null ? -1 : toOffset(srcStarts, p.line, p.column);
}
/** original offset → transformed offset, or -1. */
function toGenerated(dir, scriptKey, offset, srcStarts) {
  const m = mapOf(dir, scriptKey);
  if (!m) return -1;
  const { line, column } = toLineCol(srcStarts, offset);
  const g = generatedPositionFor(m.map, { source: m.source, line, column });
  return g.line === null ? -1 : toOffset(m.starts, g.line, g.column);
}

// --- evidence (§4) --------------------------------------------------------------------------------------------------------
async function evidence() {
  if (!opts.out) fail("evidence needs --out");
  const dir = realpathSync(resolve(opts.out));
  const meta = readJson(join(dir, "meta.json"));
  const ctx = contextFor(dir, meta);
  // One evidence run per clone: two runs mutating the same clone corrupt each other (P1, spec §10.3 item 12).
  const own = join(dir, "evidence.pid");
  try { writeFileSync(own, String(process.pid), { flag: "wx", mode: 0o600 }); }
  catch {
    const pid = Number(readFileSync(own, "utf8"));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
    if (alive) fail(`another evidence run (pid ${pid}) is using ${dir}`);
    writeFileSync(own, String(process.pid), { mode: 0o600 });
  }
  process.on("exit", () => { try { if (readFileSync(own, "utf8") === String(process.pid)) rmSync(own); } catch { /* gone */ } });
  if (treeBytes(ctx.clone) !== 0) fail(`the clone ${ctx.clone} has uncommitted changes; restore it first (Rule 15)`);
  const { cov, universe, set } = universeOf(dir);
  const id = opts.id ?? `${meta.commit.slice(0, 8)}-${meta.scope.join("+").replace(/[^\w]+/g, "-")}`;
  ctx.runs = join(dir, "runs", id); // one evidence run's logs never overwrite another's
  mkdirSync(ctx.runs, { recursive: true, mode: 0o700 });
  const forced = opts.candidates.filter((f) => !set.accepted.some((a) => a.file === f));
  for (const f of forced) if (!cov[f]) fail(`--candidates ${f} is not in the coverage scope`);
  let candidates = [...set.accepted.map((a) => ({ ...a, forced: false })), ...forced.map((f) => ({ file: f, score: 0, r: 0, wallMs: cov[f].wallMs, forced: true }))];
  // --only: a fixed workload (spec §16 measurement); the removal set and R stay those of the whole coverage.
  if (opts.only.length > 0) {
    for (const f of opts.only) if (!candidates.some((c) => c.file === f)) fail(`--only ${f} is neither in the removal set nor in --candidates`);
    candidates = candidates.filter((c) => opts.only.includes(c.file));
  }
  const kMin = num("k-min", K_MIN), M = num("m", M_MAX);
  const flakes = knownFlakes(ctx.clone);
  const deadline = opts["budget-minutes"] ? Date.now() + num("budget-minutes", 0) * 60_000 : Infinity;
  const startUptime = uptimeText();
  const cacheDir = resolve(opts.cache ?? join(dir, "cache"));
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const hashFiles = (paths) => { const h = createHash("sha256"); for (const p of paths) h.update(`${p}\0`).update(existsSync(p) ? readFileSync(p) : "(absent)").update("\0"); return h.digest("hex"); };
  const toolHash = hashFiles(readdirSync(here).filter((f) => /\.(mjs|mts)$/.test(f)).sort().map((f) => join(here, f)));
  const coverageHash = hashFiles([join(dir, "coverage.json"), join(dir, "meta.json")]);
  const ccloop = ctx.env.ORCA_CCLOOP_BIN;
  const outsideHash = hashFiles([join(ctx.clone, "node_modules", ".package-lock.json"), ...(ccloop ? [ccloop, join(dirname(ccloop), "..", "package.json")] : [])]);
  let reused = 0;
  const results = [];
  for (const cand of candidates) {
    const R = set.R.filter((f) => f !== cand.file);
    const entry = { file: cand.file, forced: cand.forced, score: cand.score, wallMs: cand.wallMs, cases: cov[cand.file].cases, mutants: [] };
    results.push(entry);
    if (Date.now() > deadline) { entry.verdict = "not-reached"; continue; }
    if (cand.forced && (cov[cand.file].partiallyBlind || cov[cand.file].status !== "green")) { entry.verdict = "inconclusive"; entry.reason = "forced, but not green or partially blind"; continue; }
    const testText = readFileSync(join(ctx.clone, cand.file), "utf8");
    const mutants = mutantsFor(dir, ctx, universe, set, cov, cand.file, testText, M);
    // Spec §16.2 item 4: a finished entry with an equal key is reused without running vitest.
    const key = resultKey({ tree: meta.tree, file: cand.file, cases: entry.cases, mutants, R, kMin, M, batchSize: num("survivor-batch", 30),
      runTimeoutMs: opts["run-timeout-ms"], witness: opts.witness === true, node: meta.node, vitest: meta.vitest, toolHash, coverageHash, outsideHash });
    const cached = join(cacheDir, `${key}.json`);
    if (!opts["no-cache"] && existsSync(cached)) {
      Object.assign(entry, readJson(cached), { reused: key });
      reused++;
      console.log(`${PREFIX}: ${cand.file}: ${entry.verdict} (${entry.reason}) [reused ${key.slice(0, 12)}]`);
      continue;
    }
    const cap = opts["run-timeout-ms"] !== undefined ? num("run-timeout-ms", 0) : Math.max(60_000, 3 * cand.wallMs);
    // Phase 1 (spec §16.2 item 5): every mutant on the candidate alone. Survivor runs (75% of P2's time) are only
    // spent when the candidate can still be `redundant` (>= k_min kills, every case killing), or with --witness.
    const sessions = [];
    for (const [n, m] of mutants.entries()) {
      const record = { id: `m${n + 1}`, file: m.file, start: m.start, end: m.end, replacement: m.replacement, operator: m.operator, site: m.site, original: m.original, line: m.line, logs: [] };
      entry.mutants.push(record);
      const srcPath = join(ctx.clone, m.file);
      const original = readFileSync(srcPath, "utf8");
      const mutate = () => writeFileSync(srcPath, applyMutant(original, m));
      const restore = () => { git(ctx.clone, ["checkout", "--quiet", "--", m.file]); if (treeBytes(ctx.clone) !== 0) fail(`the clone did not restore after ${record.id} (Rule 15)`); };
      sessions.push({ m, record, mutate, restore });
      mutate();
      const first = await runVitest(ctx, [cand.file], { timeoutMs: cap, label: `${record.id}-candidate` });
      record.logs.push(first.log);
      const runA = { timedOut: first.timedOut, collectError: collectError(first, cand.file), failedCases: failedCases(first, cand.file) };
      let runB = null;
      if (!runA.timedOut && !runA.collectError && runA.failedCases.length > 0) {
        const second = await runVitest(ctx, [cand.file], { timeoutMs: cap, label: `${record.id}-candidate-confirm` });
        record.logs.push(second.log);
        runB = { timedOut: second.timedOut, collectError: collectError(second, cand.file), failedCases: failedCases(second, cand.file) };
      }
      restore();
      const { outcome, cases } = candidateOutcome(runA, runB);
      Object.assign(record, { outcome, cases, killedBy: null, tried: [] });
      if (["timeout", "flaky"].includes(outcome)) break; // already inconclusive
    }
    // Phase 2: survivors, per killed mutant, in order; the first witness ends the search (unique).
    const search = searchSurvivors({ caseIds: entry.cases, mutants: entry.mutants, kMin, witness: opts.witness === true });
    for (const { m, record, mutate, restore } of sessions) {
      if (record.outcome !== "killed") continue;
      if (!search) { record.survivorSearch = "skipped"; continue; }
      mutate();
      // Spec §16.2 item 2': files that killed earlier mutants of this candidate first, alone; then fastest first. No
      // --bail (P1: a bailed run reported every survivor "pending"); every red file of a batch is judged once and none
      // is re-run under this mutant; one control run for all of a batch's qualifying files, none when no file
      // qualifies. A mutant is unique only after every survivor ran (§4.1, §15.4 item 2).
      const priorKillers = [...new Set(entry.mutants.map((x) => x.killedBy).filter(Boolean))];
      const batches = survivorBatches({ survivors: (m.survivors ?? R).filter((f) => R.includes(f)), priorKillers, wallMs: (f) => cov[f].wallMs, size: num("survivor-batch", 30) });
      for (const [b, batch] of batches.entries()) {
        const sv = await runVitest(ctx, batch, { timeoutMs: Math.max(cap, 3 * batch.reduce((t, f) => t + cov[f].wallMs, 0)), label: `${record.id}-survivors` });
        record.logs.push(sv.log);
        const judged = judgeBatch({ batch, modules: new Map(batch.map((f) => [f, sv.timedOut ? undefined : moduleOf(sv, f)])), flakes });
        record.tried.push(...judged.tried);
        const remainingAfterBatch = batches.length - b - 1;
        const step = survivorStep({ red: judged.qualifying.length > 0, unfinished: judged.unfinished, remainingAfterBatch });
        if (step === "unfinished") { record.outcome = "survivors-unfinished"; break; }
        if (step === "none-killed") break;
        if (step === "next-batch") continue;
        restore();
        // The control's cap is the survivors' own (P2: the candidate's 60 s cap killed a slower survivor's control).
        const controlCap = opts["run-timeout-ms"] !== undefined ? num("run-timeout-ms", 0) : Math.max(60_000, 3 * judged.qualifying.reduce((t, f) => t + cov[f].wallMs, 0));
        const control = await runVitest(ctx, judged.qualifying, { timeoutMs: controlCap, label: `${record.id}-control` });
        record.logs.push(control.log);
        const killer = control.timedOut ? null : killerOf({ qualifying: judged.qualifying, controlGreen: new Set(judged.qualifying.filter((f) => isGreen(control, f))) });
        const next = controlStep({ controlTimedOut: control.timedOut, qualifies: killer !== null });
        if (next === "unfinished") { record.outcome = "survivors-unfinished"; break; }
        if (next === "killed") { record.killedBy = killer; record.killLog = sv.log; record.controlLog = control.log; break; }
        // No qualifying file survived its control: as a quiet batch.
        const after = survivorStep({ red: false, unfinished: judged.unfinished, remainingAfterBatch });
        if (after === "unfinished") { record.outcome = "survivors-unfinished"; break; }
        if (after === "none-killed") break;
        mutate();
      }
      restore();
      if (record.outcome === "killed" && !record.killedBy) break; // unique: the witness ends the search
      if (record.outcome === "survivors-unfinished") break; // already inconclusive
    }
    const considered = entry.mutants.filter((x) => x.outcome !== "discarded");
    const v = verdictOf({ caseIds: entry.cases, mutants: considered, kMin });
    Object.assign(entry, v, v.witness === undefined ? {} : { witness: considered[v.witness].id });
    if (v.verdict === "no-kill") entry.rule9Shape = rule9Shape(testText);
    entry.mutantsTried = entry.mutants.length;
    if (cacheable(entry)) { writeJson(`${cached}.${process.pid}.tmp`, entry); renameSync(`${cached}.${process.pid}.tmp`, cached); } // atomic: a --cache may be shared
    console.log(`${PREFIX}: ${cand.file}: ${entry.verdict} (${entry.reason})`);
  }
  const report = {
    schema: 1, id, commit: meta.commit, tree: meta.tree, toolCommit: git(here, ["rev-parse", "HEAD"]), toolDirty: git(here, ["status", "--porcelain", "--", "."]) !== "", scope: meta.scope, env: meta.env ?? recordableEnv(meta.runEnv ?? {}), node: meta.node, vitest: meta.vitest,
    kMin, M, R: set.R, uptime: { coverage: meta.uptime, evidence: { start: startUptime, end: uptimeText() } },
    underLoad: (meta.underLoad ?? 0) + state.underLoad, vitestRuns: runCount, reused, childProbe: true, environment: meta.environment,
    commands: [...meta.commands, `npm run test:dedup -- ${process.argv.slice(2).join(" ")}`],
    universe: universeSummary(cov, universe), candidates: results,
  };
  report.ledger_entries = results.filter((r) => r.verdict === "redundant").map((r) => ledgerEntry(report, r));
  writeJson(join(dir, "report.json"), report);
  writeFileSync(join(dir, "summary.md"), summary(report), { mode: 0o600 });
  console.log(`${PREFIX}: report ${join(dir, "report.json")}; ${runCount} vitest run(s), ${reused} candidate(s) reused from ${cacheDir}`);
}

function universeSummary(cov, universe) {
  const v = Object.values(cov);
  return { files: v.length, atoms: universe.atoms.length, red: v.filter((f) => f.status === "red").length, flaky: v.filter((f) => f.status === "flaky").length,
    partiallyBlind: Object.entries(cov).filter(([, f]) => f.partiallyBlind).map(([file, f]) => ({ file, spawns: f.blindingSpawns })),
    skipped: Object.entries(cov).filter(([, f]) => f.skipped).map(([file]) => file) };
}

/** Mandatory assertion-guided sites first, then coverage-guided by rarest atom, up to M (§4.2). */
function mutantsFor(dir, ctx, universe, set, cov, file, testText, M) {
  const targets = assertionTargets(testText);
  const atoms = universe.cov.get(file) ?? new Uint32Array();
  const scriptsByPath = new Map();
  for (const key of Object.keys(cov[file].scripts)) {
    const path = key.slice(0, key.lastIndexOf("@"));
    if (!scriptsByPath.has(path)) scriptsByPath.set(path, key);
  }
  const texts = new Map([...scriptsByPath.keys()].map((p) => [p, readFileSync(join(ctx.clone, p), "utf8")]));
  const out = [];
  const seen = new Set();
  const add = (path, m) => {
    const k = `${path}:${m.start}:${m.end}:${m.replacement}`;
    if (seen.has(k) || out.length >= M) return;
    seen.add(k);
    const text = texts.get(path);
    const key = scriptsByPath.get(path);
    const starts = lineStarts(text);
    const gen = toGenerated(dir, key, m.start, starts);
    const atom = gen >= 0 ? atomAt(universe, key, gen) : -1;
    // Survivors: the files covering the mutated atom; if it cannot be mapped, every file covering any atom of the script.
    const survivors = atom >= 0 ? set.postings.get(atom) ?? [] : [...new Set(universe.atoms.flatMap((a, i) => (a.script === key ? set.postings.get(i) ?? [] : [])))];
    out.push({ ...m, file: path, survivors, original: text.slice(m.start, m.end).slice(0, 160), line: toLineCol(starts, m.start).line });
  };
  // Assertion-guided sites first (review C2), at most half the budget: names the test imports, then literals in the
  // modules it imports, then long literals anywhere it ran.
  const direct = new Set(targets.modules.map((spec) => relative(ctx.clone, resolve(ctx.clone, dirname(file), spec)).replace(/\.[cm]?js$/, ".ts")).map((p) => (p.endsWith(".ts") ? p : `${p}.ts`)));
  const assertion = [...texts].flatMap(([path, text]) => assertionSites(text, targets, { direct: direct.has(path) }).map((m) => ({ path, m })));
  assertion.sort((a, b) => a.m.rank - b.m.rank || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.m.start - b.m.start));
  for (const { path, m } of assertion.slice(0, Math.ceil(M / 2))) add(path, m);
  const byRarity = [...atoms].sort((a, b) => set.c[a] - set.c[b] || a - b);
  // Per atom (rarest first) its covered sites; then round robin, one site per atom per round, so the budget M spreads
  // over the file's code instead of being spent on one statement.
  const queues = [];
  for (const u of byRarity) {
    const atom = universe.atoms[u];
    const path = atom.script.slice(0, atom.script.lastIndexOf("@"));
    if (!texts.has(path)) continue;
    const orig = toOriginal(dir, atom.script, atom.start, lineStarts(texts.get(path)));
    if (orig < 0) continue;
    // Only mutants that start inside code this file ran: an atom's statement can reach past the atom.
    const covered = (m) => { const g = toGenerated(dir, atom.script, m.start, lineStarts(texts.get(path))); const a = g >= 0 ? atomAt(universe, atom.script, g) : -1; return a >= 0 && hasAtom(atoms, a); };
    const sites = sitesAt(texts.get(path), orig).filter(covered);
    if (sites.length > 0) queues.push({ path, sites });
  }
  for (let round = 0; out.length < M && queues.some((q) => q.sites.length > round); round++) {
    for (const q of queues) if (q.sites[round]) add(q.path, q.sites[round]);
  }
  return out;
}

function hasAtom(sorted, a) { let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < a) lo = mid + 1; else hi = mid; } return sorted[lo] === a; }

const EVIDENCE_DIR = (id) => `docs/research/evidence/test-dedup/${id}`;
function ledgerEntry(report, r) {
  const base = EVIDENCE_DIR(report.id);
  const killed = r.mutants.filter((m) => m.outcome === "killed");
  const logs = killed.flatMap((m) => m.logs).map((l) => `${base}/${l}`);
  return {
    id: `644-dedup-${report.id}-${basename(r.file, ".test.ts")}`, slice: "644", rule: "still-supported",
    removed: [r.file], survivor: [...new Set(killed.map((m) => m.killedBy))].sort(),
    mutation: {
      file: killed[0].file,
      change: `${killed.length} sampled mutants (scripts/test-dedup, report ${base}/report.json); each red in the removed file (confirmed twice) and red by assertion in a survivor whose control run on the unmutated tree is green.`,
      removed_test_red: true, survivor_red: true,
      mutants: killed.map((m) => ({ id: m.id, file: m.file, change: `${m.operator} at line ${m.line}: ${JSON.stringify(m.original)} -> ${JSON.stringify(m.replacement)}`, killed_by: [m.killedBy], log: `${base}/${m.killLog}` })),
    },
    evidence: { command: report.commands.join(" && "), commit: report.commit.slice(0, 12), log: `${base}/report.json`, logs, k_min: report.kMin },
  };
}

function summary(report) {
  const by = {};
  for (const c of report.candidates) (by[c.verdict] ??= []).push(c);
  const lines = [`# Test dedup report ${report.id}`, "", `commit \`${report.commit}\`, scope ${report.scope.join(", ")}, k_min ${report.kMin}, M ${report.M}, runs under load: ${report.underLoad}`, "",
    `Universe: ${report.universe.files} files, ${report.universe.atoms} atoms; red ${report.universe.red}, flaky ${report.universe.flaky}, partially blind ${report.universe.partiallyBlind.length}, skipped ${report.universe.skipped.length}.`, ""];
  for (const [verdict, list] of Object.entries(by)) {
    lines.push(`## ${verdict} (${list.length})`, "");
    for (const c of list) lines.push(`- \`${c.file}\` — ${c.reason ?? ""}${c.witness ? ` (witness ${c.witness})` : ""}${c.survivors ? ` survivors: ${c.survivors.join(", ")}` : ""}${c.rule9Shape ? ` Rule 9 shape in "${c.rule9Shape}"` : ""}`);
    lines.push("");
  }
  lines.push("## Commands", "", ...report.commands.map((c) => `- \`${c}\``), "");
  return lines.join("\n");
}

// --- replay, validate, export (§5.2) --------------------------------------------------------------------------------------
async function replay() {
  if (!opts.report) fail("replay needs --report");
  const report = readJson(resolve(opts.report));
  const sourceRepo = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const dir = resolve(opts.out ?? join(dirname(resolve(opts.report)), `replay-${Date.now()}`));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  makeClone({ sourceRepo, commit: report.commit, dir, linkNodeModules: opts["link-node-modules"] === true });
  const ctx = contextFor(dir, { sourceRepo });
  mkdirSync(ctx.runs, { mode: 0o700 });
  const problems = [];
  for (const c of report.candidates.filter((x) => x.verdict === "redundant" || x.verdict === "unique")) {
    for (const m of c.mutants.filter((x) => x.outcome === "killed")) {
      const srcPath = join(ctx.clone, m.file);
      const original = readFileSync(srcPath, "utf8");
      writeFileSync(srcPath, applyMutant(original, m));
      const cand = await runVitest(ctx, [c.file], { timeoutMs: 10 * 60_000, label: `${m.id}-replay-candidate` });
      const red = failedCases(cand, c.file);
      if (red.length === 0 || m.cases.some((id) => !red.includes(id))) problems.push(`${c.file} ${m.id}: the candidate is not red on the recorded cases`);
      if (m.killedBy) {
        const sv = await runVitest(ctx, [m.killedBy], { timeoutMs: 10 * 60_000, label: `${m.id}-replay-survivor` });
        const mod = moduleOf(sv, m.killedBy);
        if (!mod?.cases.some((x) => x.state === "failed" && x.errors.some((e) => e.name === "AssertionError"))) problems.push(`${c.file} ${m.id}: ${m.killedBy} is not red by assertion`);
      } else if (m.tried.length > 0) {
        const sv = await runVitest(ctx, m.tried, { timeoutMs: 10 * 60_000, label: `${m.id}-replay-witness` });
        const killers = m.tried.filter((f) => moduleOf(sv, f)?.cases.some((x) => x.state === "failed" && x.errors.some((e) => e.name === "AssertionError")));
        if (killers.length > 0) problems.push(`${c.file} ${m.id}: the witness is now killed by ${killers.join(", ")}`);
      }
      git(ctx.clone, ["checkout", "--quiet", "--", m.file]);
      if (treeBytes(ctx.clone) !== 0) fail("the replay clone did not restore (Rule 15)");
      if (m.killedBy) {
        const control = await runVitest(ctx, [m.killedBy], { timeoutMs: 10 * 60_000, label: `${m.id}-replay-control` });
        if (!isGreen(control, m.killedBy)) problems.push(`${c.file} ${m.id}: control run of ${m.killedBy} is not green`);
      }
    }
  }
  for (const p of problems) console.log(`  ${p}`);
  console.log(problems.length === 0 ? `${PREFIX}: replay reproduced every verdict (${dir})` : `${PREFIX}: ${problems.length} verdict(s) did not reproduce (${dir})`);
  if (problems.length > 0) process.exitCode = 1;
}

function validate() {
  if (!opts.report) fail("validate needs --report");
  const reportPath = resolve(opts.report);
  const report = readJson(reportPath);
  const repo = opts.repo ? resolve(opts.repo) : git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const problems = [];
  if (report.schema !== 1) problems.push("schema is not 1");
  const tree = git(repo, ["rev-parse", "--verify", `${report.commit}^{tree}`], true);
  if (tree !== report.tree) problems.push(`tree ${report.tree} is not the tree of ${report.commit} (${tree ?? "unknown commit"})`);
  const R = new Set(report.R ?? []);
  const logExists = (l) => existsSync(resolve(dirname(reportPath), l));
  for (const c of report.candidates ?? []) {
    if (c.verdict === "redundant") {
      const killed = c.mutants.filter((m) => m.outcome === "killed");
      if (killed.length < report.kMin) problems.push(`${c.file}: redundant with ${killed.length} kills < k_min ${report.kMin}`);
      const hit = new Set(killed.flatMap((m) => m.cases));
      for (const id of c.cases) if (!hit.has(id)) problems.push(`${c.file}: case ${id} has no kill`);
      for (const m of killed) {
        if (!m.killedBy || !R.has(m.killedBy) || m.killedBy === c.file) problems.push(`${c.file} ${m.id}: killer ${m.killedBy} is not a survivor`);
        for (const l of m.logs) if (!logExists(l)) problems.push(`${c.file} ${m.id}: missing log ${l}`);
      }
    }
    if (c.verdict === "unique" && !c.mutants.some((m) => m.id === c.witness && m.outcome === "killed" && !m.killedBy)) problems.push(`${c.file}: unique without a witness`);
  }
  for (const p of problems) console.log(`  ${p}`);
  console.log(problems.length === 0 ? `${PREFIX}: ok: ${report.candidates.length} candidate(s) consistent` : `${PREFIX}: ${problems.length} problem(s)`);
  if (problems.length > 0) process.exitCode = 1;
}

function exportReport() {
  if (!opts.report || !opts.to) fail("export needs --report and --to");
  const reportPath = resolve(opts.report);
  const report = readJson(reportPath);
  const target = join(resolve(opts.to), EVIDENCE_DIR(report.id));
  mkdirSync(join(target, "runs"), { recursive: true });
  cpSync(reportPath, join(target, "report.json"));
  cpSync(join(dirname(reportPath), "summary.md"), join(target, "summary.md"));
  const logs = new Set(report.candidates.flatMap((c) => c.mutants.filter((m) => m.outcome === "killed").flatMap((m) => m.logs)));
  for (const l of logs) cpSync(resolve(dirname(reportPath), l), join(target, l));
  console.log(`${PREFIX}: exported ${logs.size} log(s) to ${relative(resolve(opts.to), target)}`);
}

const commands = { coverage, rank, evidence, replay, validate, export: exportReport };
if (!commands[command]) fail(`unknown command ${command ?? "(none)"}; one of ${Object.keys(commands).join(", ")}`);
await commands[command]();
