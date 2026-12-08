// Coverage probe of the test dedup tool (spec 2026-12-09 §3.1). Copied by the tool into a clone as .test-dedup/probe.mts
// and put FIRST in setupFiles of a derived config there, so it binds the clone's own vitest and starts before any test
// module is collected (review C2/I3). Never loaded by this repository's own config.
//
// Per test file it writes <ORCA_TEST_DEDUP_COVERAGE_OUT>/<sha of the path>.json: covered segments of every src/ script,
// for the file's load bucket (collection, module top level, hooks outside a case) and for each case keyed by vitest's
// task id (review I4), plus every child process / worker started and whether it blinds coverage (review C3).
// Transformed sources go to <out>/sources/<sha>.js once per content hash (review I6).
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeEach, expect } from "vitest";
import { NON_ORCA_TOOLS_LIST } from "./nonOrcaTools.mjs";
import { flattenRanges, unionSegments } from "./ranges.mjs";

const out = process.env.ORCA_TEST_DEDUP_COVERAGE_OUT!;
const root = realpathSync(process.env.ORCA_TEST_DEDUP_ROOT!);
const srcPrefix = `file://${root}/src/`;

// --- spawn wrapper (review C3) ----------------------------------------------------------------------------------------
// Tools that cannot run this repository's code. Anything else, any shell metacharacter, fork, and Worker blind the file.
type Spawn = { api: string; command: string; blinding: boolean; at: string };
let current: string | null = null;
const loadSpawns: Spawn[] = [];
const caseSpawns = new Map<string, Spawn[]>();
const base = (cmd: string) => cmd.split("/").pop() ?? cmd;
function blinding(api: string, file: string, shell: boolean): boolean {
  if (api === "fork" || api === "Worker") return true;
  if (shell) {
    if (/[;|&$`<>()]/.test(file)) return true;
    return !NON_ORCA_TOOLS_LIST.includes(base(file.trim().split(/\s+/)[0] ?? ""));
  }
  return !NON_ORCA_TOOLS_LIST.includes(base(file));
}
function record(api: string, file: unknown, shell: boolean) {
  const command = String(file);
  const entry = { api, command: command.slice(0, 200), blinding: blinding(api, command, shell), at: current ?? "load" };
  if (current) {
    const list = caseSpawns.get(current) ?? [];
    list.push(entry);
    caseSpawns.set(current, list);
  } else loadSpawns.push(entry);
}
const require = createRequire(import.meta.url);
const cp = require("node:child_process");
// A wrapper keeps the real function's own properties, util.promisify.custom included: promisify(execFile) resolves
// { stdout, stderr } only through that symbol (without it every `(await execFileAsync(...)).stdout` was undefined).
const keep = (wrapper: object, real: object) => Object.defineProperties(wrapper, Object.getOwnPropertyDescriptors(real));
const shellOpt = (args: unknown[]) => args.some((a) => a !== null && typeof a === "object" && !Array.isArray(a) && (a as { shell?: unknown }).shell);
for (const api of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  const real = cp[api];
  cp[api] = keep(function (this: unknown, file: unknown, ...rest: unknown[]) { record(api, file, shellOpt(rest)); return real.call(this, file, ...rest); }, real);
}
for (const api of ["exec", "execSync"]) {
  const real = cp[api];
  cp[api] = keep(function (this: unknown, command: unknown, ...rest: unknown[]) { record(api, command, true); return real.call(this, command, ...rest); }, real);
}
{
  const real = cp.fork;
  cp.fork = keep(function (this: unknown, file: unknown, ...rest: unknown[]) { record("fork", file, false); return real.call(this, file, ...rest); }, real);
}
const wt = require("node:worker_threads");
{
  const RealWorker = wt.Worker;
  wt.Worker = class extends RealWorker { constructor(file: unknown, ...rest: unknown[]) { record("Worker", file, false); super(file, ...rest); } };
}
syncBuiltinESMExports();

// --- coverage -----------------------------------------------------------------------------------------------------------
const session = new Session();
session.connect();
await session.post("Profiler.enable");
await session.post("Profiler.startPreciseCoverage", { callCount: process.env.ORCA_TEST_DEDUP_CALLCOUNT === "1", detailed: true });
await session.post("Debugger.enable");
await session.post("Profiler.takePreciseCoverage"); // drop what ran before this file's own collection

const keys = new Map<string, string>(); // scriptId -> "src/x.ts@<sha16>"
mkdirSync(join(out, "sources"), { recursive: true, mode: 0o700 });
async function keyOf(scriptId: string, url: string): Promise<string> {
  const known = keys.get(scriptId);
  if (known) return known;
  const { scriptSource } = await session.post("Debugger.getScriptSource", { scriptId });
  const sha = createHash("sha256").update(scriptSource).digest("hex");
  try { writeFileSync(join(out, "sources", `${sha}.js`), scriptSource, { flag: "wx", mode: 0o600 }); } catch { /* already written */ }
  const key = `${relative(root, new URL(url).pathname)}@${sha.slice(0, 16)}`;
  keys.set(scriptId, key);
  return key;
}
type Bucket = Map<string, Array<Array<[number, number]>>>;
async function take(into: Bucket) {
  const { result } = await session.post("Profiler.takePreciseCoverage");
  for (const script of result) {
    if (!script.url.startsWith(srcPrefix)) continue;
    const segs = flattenRanges(script.functions);
    if (segs.length === 0) continue;
    const key = await keyOf(script.scriptId, script.url);
    const list = into.get(key) ?? [];
    list.push(segs);
    into.set(key, list);
  }
}
const finish = (bucket: Bucket) => Object.fromEntries([...bucket].map(([k, lists]) => [k, unionSegments(lists)]));

const load: Bucket = new Map();
const cases = new Map<string, { name: string; bucket: Bucket }>();
// Per-case coverage is opt-in (ORCA_TEST_DEDUP_CASES=1): each take serializes every script V8 knows, and two takes
// per case made tests/control/requirementSplit.test.ts's probe run 930 s against 15 s plain (P0, spec §10). A file's
// verdict needs only its file-level coverage; per-case evidence comes from the reporter's case states.
const perCase = process.env.ORCA_TEST_DEDUP_CASES === "1";
beforeEach(async (ctx) => {
  if (perCase) await take(load);
  current = ctx.task.id;
  cases.set(ctx.task.id, { name: ctx.task.name, bucket: new Map() });
});
afterEach(async (ctx) => {
  if (perCase) await take(cases.get(ctx.task.id)!.bucket);
  current = null;
});
afterAll(async () => {
  await take(load);
  const file = relative(root, expect.getState().testPath ?? "unknown");
  const all: Bucket = new Map();
  for (const bucket of [load, ...[...cases.values()].map((c) => c.bucket)]) {
    for (const [k, lists] of bucket) all.set(k, [...(all.get(k) ?? []), ...lists]);
  }
  const record = {
    file,
    scripts: finish(all),
    load: { scripts: finish(load), spawns: loadSpawns },
    cases: Object.fromEntries([...cases].map(([id, c]) => [id, { name: c.name, scripts: finish(c.bucket), spawns: caseSpawns.get(id) ?? [] }])),
  };
  writeFileSync(join(out, `${createHash("sha256").update(file).digest("hex").slice(0, 24)}.json`), JSON.stringify(record), { mode: 0o600 });
});
