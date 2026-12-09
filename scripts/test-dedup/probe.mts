// Coverage probe of the test dedup tool (spec 2026-12-09 §3.1). Copied by the tool into a clone as .test-dedup/probe.mts
// and put FIRST in setupFiles of a derived config there, so it binds the clone's own vitest and starts before any test
// module is collected (review C2/I3). Never loaded by this repository's own config.
//
// Per test file it writes <ORCA_TEST_DEDUP_COVERAGE_OUT>/<sha of the path>.json: covered segments of every src/ script,
// for the file's load bucket (collection, module top level, hooks outside a case) and for each case keyed by vitest's
// task id (review I4), plus every child process / worker started and its call dir (review C3, spec §13-§14).
// Transformed sources go to <out>/sources/<sha>.js once per content hash (review I6).
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeEach, expect } from "vitest";
import { flattenRanges, unionSegments } from "./ranges.mjs";

const out = process.env.ORCA_TEST_DEDUP_COVERAGE_OUT!;
const root = realpathSync(process.env.ORCA_TEST_DEDUP_ROOT!);
const srcPrefix = `file://${root}/src/`;

// --- spawn wrapper (review C3; spec §13-§14) -------------------------------------------------------------------------
// Every child_process call gets its own call dir and NODE_OPTIONS=--import of the child probe, which records each node
// process that starts in the call's tree. The CLI decides after the run: a call blinds iff it is fork/Worker or its call
// dir holds a record. Nothing here parses a command line.
type Spawn = { api: string; command: string; callDir: string | null; at: string };
let current: string | null = null;
const loadSpawns: Spawn[] = [];
const caseSpawns = new Map<string, Spawn[]>();
// One id per test file's probe evaluation (vitest isolate: one per file), so call dirs of different files never meet.
const childRoot = join(out, "children", randomUUID());
const childProbeHref = pathToFileURL(join(root, ".test-dedup", "childProbe.mjs")).href;
let callCount = 0;
function record(api: string, command: string, callDir: string | null) {
  const entry = { api, command: command.slice(0, 200), callDir: callDir === null ? null : relative(out, callDir), at: current ?? "load" };
  if (current) {
    const list = caseSpawns.get(current) ?? [];
    list.push(entry);
    caseSpawns.set(current, list);
  } else loadSpawns.push(entry);
}
const isOptions = (a: unknown) => a !== null && typeof a === "object" && !Array.isArray(a);
/** Records the call, creates its call dir, and returns the arguments with a COPY of the options carrying the env. */
function prepare(api: string, file: unknown, rest: unknown[], argsFirst: boolean): unknown[] {
  const callDir = join(childRoot, String(++callCount));
  mkdirSync(callDir, { recursive: true, mode: 0o700 }); // the child probe only writes here (review I3)
  const args = Array.isArray(rest[0]) ? (rest[0] as unknown[]) : [];
  record(api, [String(file), ...args.map(String)].join(" "), callDir);
  const at = rest.findIndex(isOptions);
  const options = (at >= 0 ? rest[at] : {}) as { env?: NodeJS.ProcessEnv };
  const base = options.env ?? process.env;
  const nodeOptions = [base.NODE_OPTIONS, `--import=${childProbeHref}?d=${encodeURIComponent(callDir)}`].filter(Boolean).join(" ");
  const copy = { ...options, env: { ...base, NODE_OPTIONS: nodeOptions } };
  const out2 = [...rest];
  if (at >= 0) out2[at] = copy;
  else out2.splice(argsFirst && (Array.isArray(rest[0]) || rest[0] == null) && rest.length > 0 ? 1 : 0, 0, copy);
  return out2;
}
const require = createRequire(import.meta.url);
const cp = require("node:child_process");
// A wrapper keeps the real function's own properties, then replaces util.promisify.custom with its own: promisify(execFile)
// resolves { stdout, stderr } only through that symbol, and the real one closes over the unwrapped function (review C1).
function wrap(api: string, argsFirst: boolean) {
  const real = cp[api];
  const wrapper = function (this: unknown, file: unknown, ...rest: unknown[]) { return real.call(this, file, ...prepare(api, file, rest, argsFirst)); };
  const own = Object.getOwnPropertyDescriptors(real) as Record<PropertyKey, PropertyDescriptor>;
  delete own[promisify.custom as unknown as string]; // the real one is not configurable, and it would bypass the wrapper
  Object.defineProperties(wrapper, own);
  const custom = real[promisify.custom];
  if (custom) {
    Object.defineProperty(wrapper, promisify.custom, { value: function (this: unknown, file: unknown, ...rest: unknown[]) { return custom.call(this, file, ...prepare(api, file, rest, argsFirst)); }, configurable: true });
  }
  cp[api] = wrapper;
}
for (const api of ["spawn", "spawnSync", "execFile", "execFileSync", "fork"]) wrap(api, true);
for (const api of ["exec", "execSync"]) wrap(api, false);
const wt = require("node:worker_threads");
{
  const RealWorker = wt.Worker;
  // In-process, outside this inspector session: always blinding, never injected.
  wt.Worker = class extends RealWorker { constructor(file: unknown, ...rest: unknown[]) { record("Worker", String(file), null); super(file, ...rest); } };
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
