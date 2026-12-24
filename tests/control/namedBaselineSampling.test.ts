import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withDefaultCcloopBin } from "../../src/control/ccloopBin.js";
import type { BudgetAmount } from "../../src/control/tokenPolicy.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Only the S14 controller surface exercised by this harness. The package
// export map keeps the controller internal, so load the verified build by URL.
type Adapter = {
  plan(): Promise<{ summary: string; primaryTargetPaths: string[] }>;
  execute(context: { attempt: number; worktreePath: string }): Promise<{
    changedFiles: string[]; diffPatch: string; commandOutputs: []; stdoutStderrLog: string;
  }>;
  verify(): Promise<never>;
};
type RunLoop = (contract: Record<string, unknown>, runDir: string, adapter: Adapter, hooks: { workGrant: BudgetAmount }) =>
  Promise<{ status: string; stopReason?: string | null; attemptsUsed: number }>;
const exec = promisify(execFile);
// Share the test's basename so the affected gate's control mirror selects it
// when either copied module changes. The measured worktree names remain below.
const fixture = fileURLToPath(new URL("./fixtures/named-baseline-sampling/namedBaselineSampling.test.mjs", import.meta.url));
const reference = fileURLToPath(new URL("./fixtures/named-baseline-sampling/namedBaselineSampling.mjs", import.meta.url));
const historicalPin = "8f520378e0f294c2e4adaec389b2ad2537c09051";
const samplerVersion = "v22.23.4";
const strict = process.env.ORCA_NAMED_BASELINE_STRICT === "1";
const hostNode = realpathSync(process.execPath);
let samplerNode = "";
const suite = "test/base-suite.test.mjs";
const outer = "test/named-baseline-sampling.mjs";
const legacyOuter = "test/legacy-baseline.test.mjs";
const runner = ["--test", "--test-concurrency=1", "--test-reporter=tap", suite];
const roots: string[] = [];
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const lines = (bytes: string) => bytes.split("\n").filter(Boolean);
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd })).stdout.trim();
const json = async (file: string) => JSON.parse(await readFile(file, "utf8"));

function findSamplerNode(): string | undefined {
  const override = process.env.ORCA_NAMED_BASELINE_NODE;
  const matchesVersion = (path: string) => {
    const probe = spawnSync(path, ["--version"], { encoding: "utf8", env: {}, timeout: 3000 });
    return probe.status === 0 && probe.stdout.trim() === samplerVersion;
  };
  if (override !== undefined) {
    if (!isAbsolute(override) || !matchesVersion(override)) {
      throw new Error(`ORCA_NAMED_BASELINE_NODE must be an absolute path to Node ${samplerVersion}`);
    }
    return realpathSync(override);
  }
  if (process.version === samplerVersion) return hostNode;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, "node");
    if (existsSync(path) && matchesVersion(path)) return realpathSync(path);
  }
}

async function pinnedController(): Promise<RunLoop> {
  const { env, notInstalled } = withDefaultCcloopBin(process.env);
  if (strict && !Object.hasOwn(process.env, "ORCA_CCLOOP_BIN")) {
    throw new Error("Strict qualification needs ORCA_CCLOOP_BIN pointing to the exact S14 built CLI");
  }
  if (notInstalled) throw notInstalled;
  const binary = env.ORCA_CCLOOP_BIN;
  if (!binary) throw new Error("ORCA_CCLOOP_BIN must point to a built ccloop CLI");
  const dist = dirname(realpathSync(binary));
  const manifest = await json(fileURLToPath(new URL("../../package.json", import.meta.url)));
  const declaredPin = /#([0-9a-f]{40})$/.exec(manifest.dependencies?.ccloop ?? "")?.[1];
  const expected = strict ? historicalPin : declaredPin;
  if (!expected) throw new Error("package.json does not declare a full ccloop commit pin");
  expect(await json(join(dist, "build-info.json")), `expected ccloop ${expected} under ${dist}`).toMatchObject({ commit: expected });
  const url = pathToFileURL(join(dist, "src/controller/runLoop.js")).href;
  // Native import keeps this outside Vitest's transform pipeline.
  return (await import(/* @vite-ignore */ url)).runLoop;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function world(schedule: string[], legacyAtBase = false) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "nbs-")));
  roots.push(root);
  const repo = join(root, "source");
  const run = join(root, "run");
  const stimulus = join(root, "stimulus.json");
  const innerStarts = `${stimulus}.starts`;
  await mkdir(join(repo, "test"), { recursive: true, mode: 0o700 });
  await writeFile(stimulus, JSON.stringify(schedule), { mode: 0o600 });
  await writeFile(innerStarts, "", { mode: 0o600 });
  await writeFile(join(repo, "product.txt"), "base\n");
  await writeFile(join(repo, suite), await readFile(fixture));
  const legacy = `
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(root, "outer.starts"))}, process.cwd() + '\\n');
test('baseline snapshot equality', () => {
  const result = spawnSync(${JSON.stringify(hostNode)}, ${JSON.stringify(runner)}, {
    encoding: 'utf8', env: { ORCA_BASELINE_STIMULUS: ${JSON.stringify(stimulus)} }
  });
  const pass = Number(result.stdout.match(/^# pass (\\d+)$/m)?.[1]);
  assert.equal(pass, 2);
});
`;
  if (legacyAtBase) await writeFile(join(repo, legacyOuter), legacy);
  await git(repo, "init");
  await git(repo, "config", "user.name", "Fixture Author");
  await git(repo, "config", "user.email", "fixture@example.invalid");
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "Synthetic measured base");
  const base = await git(repo, "rev-parse", "HEAD");
  const tree = await git(repo, "rev-parse", "HEAD^{tree}");
  const sourceWorktrees = await git(repo, "worktree", "list", "--porcelain");
  return { root, repo, run, stimulus, innerStarts, outerStarts: join(root, "outer.starts"), base, tree, legacy, sourceWorktrees };
}

type World = Awaited<ReturnType<typeof world>>;
async function controller(w: World, command: string, files: Record<string, string | Buffer>) {
  const runLoop = await pinnedController();
  const contract = {
    objective: { taskId: "named-baseline", goal: "Write criterion", successCondition: "required check passes", nonGoals: [] },
    context: { repoPath: w.repo, targetPaths: ["product.txt", "test"], relevantDocs: [], buildTestCommands: [], constraints: [] },
    executionPolicy: { autonomyLevel: "L2", maxAttempts: 2, perAttemptTimeoutMs: 25_000, totalRuntimeBudgetMs: 55_000, tokenBudget: 10_000, worktreeRequired: true, partialOutcomeRecoveryWindowMs: 1000 },
    safetyPolicy: { allowlistPaths: ["product.txt", "test/**"], denylistPaths: [".env"], maxFilesTouched: 3, humanGateConditions: [] },
    verification: { verifierType: "command", requiredChecks: [command], rejectOn: ["tests fail"], evidenceRequired: [], intermittentChecks: "rerun-v1" },
    escalationAndExit: { escalationTargets: ["human"], pauseOn: [], stopOn: [], terminalStates: ["succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"] },
  };
  const attempts: number[] = [];
  const worktrees: string[] = [];
  const adapter: Adapter = {
    async plan() { return { summary: "write criterion", primaryTargetPaths: ["product.txt"] }; },
    async execute(context) {
      attempts.push(context.attempt);
      worktrees.push(context.worktreePath);
      for (const [path, contents] of Object.entries(files)) await writeFile(join(context.worktreePath, path), contents);
      return { changedFiles: Object.keys(files), diffPatch: "", commandOutputs: [], stdoutStderrLog: "" };
    },
    async verify() { throw new Error("expected the ordinary command verifier"); },
  };
  const state = await runLoop(contract, w.run, adapter, { workGrant: { attempts: 2, activeMs: 55_000, tokens: 10_000, sessions: 2 } });
  return { state, attempts, worktrees };
}

const verify = (w: World) => json(join(w.run, "attempts/1/verify.json"));

describe("named baseline legacy ownership", { timeout: loadScaledMs(65_000) }, () => {
  it.each([false, true])("keeps legacy snapshot ownership (at base: %s)", async (atBase) => {
    const w = await world(["red", "clean", "clean"], atBase);
    const command = [hostNode, "--test", "--test-reporter=tap", legacyOuter].map(quote).join(" ");
    const result = await controller(w, command, atBase
      ? { "product.txt": "changed\n" }
      : { "product.txt": "changed\n", [legacyOuter]: w.legacy });
    const record = await verify(w);
    expect(record.approved).toBe(atBase);
    expect(record.checkOutcomes).toMatchObject([{
      command, exits: ["1", "0"], classification: atBase ? "intermittent" : "intermittent-introduced",
      tests: [{ file: legacyOuter, testPath: ["baseline snapshot equality"] }],
      owned: atBase ? [] : [{ file: legacyOuter }],
    }]);
    expect(await json(join(w.run, "intermittent-check-base.json"))).toEqual({ base: w.base });
    expect(result.state.status, result.state.stopReason ?? "").toBe("succeeded");
    expect(result.attempts).toEqual(atBase ? [1] : [1, 2]);
    if (!atBase) expect(await json(join(w.run, "attempts/2/verify.json"))).toMatchObject({ approved: true });
    expect(lines(await readFile(w.outerStarts, "utf8"))).toHaveLength(atBase ? 2 : 3);
    expect(lines(await readFile(w.innerStarts, "utf8"))).toHaveLength(atBase ? 2 : 3);
  });
});

describe("named baseline sampling", { timeout: loadScaledMs(65_000) }, () => {
  const unavailable = `Node ${samplerVersion} unavailable: set ORCA_NAMED_BASELINE_NODE or add it to PATH`;
  beforeAll(async () => {
    samplerNode = findSamplerNode() ?? "";
    if (strict) {
      if (!samplerNode) throw new Error(unavailable);
      await pinnedController();
    }
  });
  beforeEach((ctx) => { if (!samplerNode) ctx.skip(unavailable); });

  it.each([["red", "clean"], ["clean", "red"]])("accepts the owned sampling check on attempt one (%s/%s)", async (first, second) => {
    const w = await world([first, second, "clean", "clean"]);
    const approval = await approve(w);
    vi.stubEnv("ORCA_BASELINE_STIMULUS", w.stimulus);
    const preload = await writePreload(w, `
const { appendFileSync } = require('node:fs');
if (process.argv[1]?.endsWith(${JSON.stringify(`/${outer}`)})) {
  appendFileSync(${JSON.stringify(w.outerStarts)}, process.cwd() + '\\n');
}
`);
    vi.stubEnv("NODE_OPTIONS", `--require "${preload}"`);
    const command = [samplerNode, outer, ...approval.args].map(quote).join(" ");
    const result = await controller(w, command, { [outer]: await readFile(reference) });
    const record = await verifyAfterCleanup(w, result.worktrees);
    expect(record.approved, JSON.stringify(record)).toBe(true);
    expect(result.state.status, result.state.stopReason ?? "").toBe("succeeded");
    expect(result.state.attemptsUsed).toBe(1);
    expect(result.attempts).toEqual([1]);
    expect(existsSync(join(w.run, "attempts/2"))).toBe(false);
    expect(lines(await readFile(w.outerStarts, "utf8"))).toEqual(result.worktrees);
    expect(await starts(w)).toHaveLength(2);
    expect(record).not.toHaveProperty("checkOutcomes");
    const passed = `command output | required check passed: ${command}`;
    const evidence = (record.evidence as string[]).filter((entry) => entry === passed || entry.startsWith(`${passed} | `));
    expect(evidence).toHaveLength(1);
    const persisted = evidence[0].match(/ORCA_NAMED_BASELINE_V1 (\{[^\n]*\})/g) ?? [];
    expect(persisted, evidence[0]).toHaveLength(1);
    expect(parseReceipt(persisted[0] ?? "")).toEqual({
      ...receiptScope(approval.declaration),
      samples: [first, second].map((mode) => mode === "red" ? { exit: 1, counts: red } : { exit: 0, counts: clean }),
      passDelta: first === "red" ? 1 : -1,
      baselinePassDeltas: first === "red" ? [-1, 0] : [0, -1],
      failure: namedFailure, reason: "named-variation",
    });
    await unchanged(w, approval);
  });

  it("records two clean samples", async () => {
    const w = await world(["clean", "clean", "clean"]);
    const approval = await approve(w);
    const result = runSampler(w, approval.args);
    expect(result.status, result.stderr).toBe(0);
    expect(parseReceipt(result.stdout)).toEqual({
      ...receiptScope(approval.declaration), samples: [{ exit: 0, counts: clean }, { exit: 0, counts: clean }],
      passDelta: 0, baselinePassDeltas: [0, 0], failure: null, reason: "two-clean",
    });
    expect(await starts(w)).toHaveLength(2);
    await unchanged(w, approval);
  });

  it("gives each sample a fresh checkout, HOME and TMPDIR", async () => {
    const w = await world(["isolation", "isolation"]);
    const approval = await approve(w);
    const result = runSampler(w, approval.args);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(parseReceipt(result.stdout)).toMatchObject({ reason: "two-clean" });
    const checkouts = await starts(w);
    expect(new Set(checkouts).size).toBe(2);
    for (const path of checkouts) expect(existsSync(dirname(path)), path).toBe(false);
    await unchanged(w, approval);
  });

  it.each([
    ["missing digest", "approval-required"], ["missing provenance", "invalid-provenance"], ["raw bytes", "digest-mismatch"],
    ["base", "base-mismatch"], ["tree", "tree-mismatch"], ["executable", "command-mismatch"], ["argv", "command-mismatch"],
    ["cwd", "command-mismatch"], ["setup", "setup-mismatch"], ["Node", "setup-mismatch"],
  ])("rejects unapproved declarations and drift before sampling (%s)", async (arm, reason) => {
    const w = await world(["clean", "clean"]);
    // Keep the approved tree and commit available when the target base drifts.
    if (arm === "base") await git(w.repo, "commit", "--allow-empty", "-m", "Different base, same tree");
    const approval = await approve(w, (d) => {
      switch (arm) {
        case "missing provenance": delete (d as Partial<Declaration>).provenanceId; break;
        case "tree": d.tree = "a".repeat(40); break;
        case "executable": d.command.executable += "-wrong"; break;
        case "argv": d.command.args = d.command.args.filter((arg) => arg !== "--test-concurrency=1"); break;
        case "cwd": d.command.cwd = "test"; break;
        case "setup": d.setup.setupDigest = "b".repeat(64); break;
        case "Node": d.setup.nodeVersion = "v22.0.0"; break;
      }
    }, arm === "raw bytes");
    const result = runSampler(w, arm === "missing digest" ? approval.args.slice(0, 2) : approval.args);
    rejected(result, reason);
    expect(await starts(w)).toEqual([]);
  });

  it.each([
    ["unrelated", "failure-identity"], ["wrong-assertion", "failure-fingerprint"],
    ["two-leaves", "independent-leaf"], ["suite", "independent-parent"],
  ])("rejects wrong cause and independent failures (%s)", async (mode, reason) => {
    const w = await world([mode, "clean"]);
    const approval = await approve(w);
    rejected(runSampler(w, approval.args), reason);
    expect(await starts(w)).toHaveLength(1);
  });

  it.each(["persistent red", "pass=400", "different vector"])("rejects persistent red and out-of-range vectors (%s)", async (arm) => {
    const w = await world(arm === "persistent red" ? ["red", "red", "clean"] : ["clean", "clean"]);
    const approval = await approve(w);
    const edit = arm === "pass=400" ? (tap: string) => tap.replace("# pass 2\n", "# pass 400\n")
      : (tap: string) => tap.replace("# pass 2\n", "# pass 1\n");
    const preload = arm === "persistent red" ? undefined : await editTap(w, edit);
    const record = rejected(runSampler(w, approval.args, preload), arm === "persistent red" ? "persistent-red" : "count-vector");
    expect(await starts(w)).toHaveLength(arm === "persistent red" ? 2 : 1);
    if (arm === "persistent red") expect(record.samples).toEqual([{ exit: 1, counts: red }, { exit: 1, counts: red }]);
  });

  it.each([
    { arm: "contradictory rendered assertion", mode: "red", reason: "tap-diagnostic",
      edit: (tap: string) => tap.replace("+ 'right,left'", "+ 'left,left'") },
    { arm: "unknown leaf stack frame", mode: "red", reason: "tap-diagnostic",
      edit: (tap: string) => tap.replace("Suite.processPendingSubtests (node:", "Suite.runHook (node:") },
    { arm: "hook stack with cascade scalars", mode: "suite", reason: "independent-parent",
      edit: (tap: string) => tap.replace("failureType: 'hookFailed'", "failureType: 'subtestsFailed'")
        .replace("error: 'independent suite error'", "error: '1 subtest failed'") },
  ])("rejects conflicting TAP diagnostics ($arm)", async ({ mode, reason, edit }) => {
    const w = await world([mode, "clean"]);
    const approval = await approve(w);
    const preload = await editTap(w, edit);
    const result = runSampler(w, approval.args, preload);
    const original = await readFile(join(w.root, "original.tap"), "utf8");
    expect(edit(original), original).not.toBe(original);
    expect(await readFile(join(w.root, "altered.tap"), "utf8").catch(() => ""), await readFile(preload, "utf8")).toBe(edit(original));
    rejected(result, reason);
    expect(await starts(w)).toHaveLength(1);
  });

  it.each([
    ["missing summary", "tap-summary"], ["truncated red", "tap-structure"], ["inconsistent accounting", "tap-accounting"],
    ["inconsistent indentation", "tap-structure"], ["unknown diagnostic", "tap-diagnostic"],
    ["unaccounted diagnostic", "tap-structure"], ["spawn error", "spawn-error"],
    ["deadline", "sample-deadline"], ["signal", "sample-signal"], ["output cap", "sample-output-cap"],
    ["oversized receipt", "receipt-too-large"],
  ])("rejects incomplete evidence and publication errors (%s)", async (arm, reason) => {
    const w = await world([arm === "truncated red" ? "red" : arm === "deadline" ? "deadline" : "clean", "clean"]);
    const approval = await approve(w, (d) => { if (arm === "oversized receipt") d.id = "a".repeat(4096); });
    const alters: Record<string, (tap: string) => string> = {
      "missing summary": (tap) => tap.slice(0, tap.indexOf("# tests")),
      "truncated red": (tap) => tap.slice(0, tap.lastIndexOf("...")),
      "inconsistent accounting": (tap) => tap.replace("ok 2 - named order", "ok 3 - named order"),
      "inconsistent indentation": (tap) => tap.replace("        ok 2 - named order", "xxxxxxxxok 2 - named order"),
      "unknown diagnostic": (tap) => tap.replace("type: 'test'", "type: 'test'\n          unknown: true"),
      "unaccounted diagnostic": (tap) => tap.replace("TAP version 13\n", "TAP version 13\n# Error: independent error\n"),
      "output cap": (tap) => tap + "x".repeat(128 * 1024),
    };
    let preload: string | undefined;
    if (alters[arm]) preload = await editTap(w, alters[arm]);
    if (arm === "spawn error" || arm === "signal") {
      preload = await overrideSpawn(w, arm === "spawn error" ? "spawn('/no-such-nbs-runner', args, options)"
        : "spawn(file, ['-e', `process.kill(process.pid, 'SIGTERM')`], options)");
    }
    rejected(runSampler(w, approval.args, preload), reason);
    expect(await starts(w)).toHaveLength(arm === "oversized receipt" ? 2 : ["spawn error", "signal"].includes(arm) ? 0 : 1);
  });

  it("rejects incomplete evidence and publication errors (broken receipt pipe)", async () => {
    const w = await world(["clean", "clean"]);
    const approval = await approve(w);
    const child = spawn(samplerNode, [reference, ...approval.args], { cwd: w.repo, env: samplerEnv(w), stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    const exit = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    expect(exit).toBe(1);
    expect(stderr).toContain("receipt-write-failed");
    expect(await starts(w)).toHaveLength(2);
  });
});

const clean = { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
const red = { ...clean, pass: 1, fail: 1 };
const namedFailure = {
  file: suite, testPath: ["baseline", "order checks", "named order"],
  fingerprint: {
    kind: "testCodeFailure", code: "ERR_ASSERTION", name: "AssertionError",
    operator: "strictEqual", expected: "left,right", actual: "right,left",
  },
};

type Declaration = {
  id: string; provenanceId: string; baseCommit: string; tree: string;
  command: { executable: string; args: string[]; cwd: string };
  setup: { nodeVersion: string; setupDigest: string };
  baseline: { provenanceId: string; counts: typeof clean };
  cleanCounts: typeof clean; redCounts: typeof red; failure: typeof namedFailure;
};

async function approve(w: World, edit?: (d: Declaration) => void, reserialize = false) {
  const command = { executable: samplerNode, args: [...runner], cwd: "." };
  const env = { HOME: "$SCRATCH/home", TMPDIR: "$SCRATCH/tmp", LANG: "C", LC_ALL: "C", TZ: "UTC", ORCA_BASELINE_STIMULUS: w.stimulus };
  const setupDigest = sha(JSON.stringify({ command, nodeVersion: samplerVersion, dependencies: [], env }));
  const declaration: Declaration = {
    id: "synthetic-approval-539", provenanceId: "fixture-author-record", baseCommit: w.base, tree: w.tree,
    command, setup: { nodeVersion: samplerVersion, setupDigest },
    baseline: { provenanceId: "fixture-author-record", counts: clean },
    cleanCounts: clean, redCounts: red, failure: namedFailure,
  };
  edit?.(declaration);
  const bytes = JSON.stringify(declaration, null, 2) + "\n";
  const path = join(w.root, "approved.json");
  const input = reserialize ? JSON.stringify(declaration) : bytes;
  await writeFile(path, input, { mode: 0o400 });
  if (reserialize) {
    expect(sha(input)).not.toBe(sha(bytes));
    expect(await json(path)).toEqual(declaration);
  }
  return { declaration, path, bytes, args: ["--declaration", path, "--sha256", sha(bytes)] };
}

function receiptScope(d: Declaration) {
  return { declarationId: d.id, provenanceId: d.provenanceId, baseCommit: d.baseCommit, tree: d.tree, command: d.command, setup: d.setup };
}

const starts = async (w: World) => lines(await readFile(w.innerStarts, "utf8"));
async function verifyAfterCleanup(w: World, worktrees: string[]) {
  for (const path of worktrees) expect(existsSync(path), path).toBe(false);
  for (const path of new Set(await starts(w))) expect(existsSync(dirname(path)), path).toBe(false);
  return verify(w);
}

async function unchanged(w: World, approval: Awaited<ReturnType<typeof approve>>) {
  expect(await readFile(approval.path, "utf8")).toBe(approval.bytes);
  expect(await git(w.repo, "rev-parse", "HEAD", "HEAD^{tree}")).toBe(`${w.base}\n${w.tree}`);
  expect(await git(w.repo, "status", "--porcelain", "--untracked-files=all")).toBe("");
  expect(await git(w.repo, "worktree", "list", "--porcelain")).toBe(w.sourceWorktrees);
  expect(await readFile(join(w.repo, suite))).toEqual(await readFile(fixture));
}

function samplerEnv(w: World, preload?: string) {
  return { ...process.env, ORCA_BASELINE_STIMULUS: w.stimulus, NODE_OPTIONS: preload ? `--require "${preload}"` : "" };
}

function runSampler(w: World, args: string[], preload?: string) {
  return spawnSync(samplerNode, [reference, ...args], { cwd: w.repo, env: samplerEnv(w, preload), encoding: "utf8", timeout: 12_000 });
}

function parseReceipt(stdout: string) {
  expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(4096);
  expect(lines(stdout)).toHaveLength(1);
  expect(stdout).toMatch(/^ORCA_NAMED_BASELINE_V1 /);
  return JSON.parse(stdout.slice("ORCA_NAMED_BASELINE_V1 ".length));
}

function rejected(result: ReturnType<typeof runSampler>, reason: string) {
  expect(result.status, result.stderr).toBe(1);
  const record = parseReceipt(result.stdout);
  expect(record.reason).toBe(reason);
  return record;
}

async function writePreload(w: World, code: string) {
  const preload = join(w.root, "outer-probe.cjs");
  await writeFile(preload, code, { mode: 0o600 });
  return preload;
}

function overrideSpawn(w: World, replacement: string) {
  return writePreload(w, `
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const spawn = cp.spawn;
cp.spawn = (file, args, options) => args[0] === '--test'
  ? ${replacement} : spawn(file, args, options);
syncBuiltinESMExports();
`);
}

// Record actual reporter bytes in the measured cwd. Faults change only the
// evidence forwarded to the sampler, after the fixture's child has run.
function editTap(w: World, edit: (tap: string) => string) {
  const replay = `
const { spawnSync } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const result = spawnSync(process.execPath, process.argv.slice(1), { encoding: 'utf8' });
const edit = (${edit});
const original = ${JSON.stringify(join(w.root, "original.tap"))};
let tap = result.stdout;
if (!existsSync(original)) {
  writeFileSync(original, tap, { mode: 0o600 });
  const changed = edit(tap);
  if (changed === tap) throw Error('fault did not change the reporter bytes');
  tap = changed;
  writeFileSync(${JSON.stringify(join(w.root, "altered.tap"))}, tap, { mode: 0o600 });
}
process.stdout.write(tap);
process.stderr.write(result.stderr);
process.exitCode = result.status;
`;
  return overrideSpawn(w, `spawn(file, ['-e', ${JSON.stringify(replay)}, '--', ...args], options)`);
}
