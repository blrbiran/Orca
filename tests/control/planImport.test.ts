import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createExecutionProfileRouter, resolveProfile } from "../../src/control/profiles.js";
import { estimatorSlotFor, importControlPlan as importAnyPlan, importControlPlanAsync as importAnyPlanAsync, normalizeControlPlan, writeImportedPlan, type ImportCommand } from "../../src/control/planImport.js";
import { readArchivedContract, readArchivedPlan, readBudgetProposal, readEstimateRecord } from "../../src/control/queries.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { readSchedulerControlPlanSource } from "../../src/scheduler/planFile.js";
import { ESTIMATE_GRANT } from "../../src/control/estimator.js";
import { createTrustedControlConfig } from "../../src/panel/controlConfig.js";
import type { ExecutionPort } from "../../src/control/executionPort.js";
import type { ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { openTestStore } from "./fixtures/store.js";
import { openControlStore } from "../../src/control/store.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { lookupCommandResult } from "../../src/control/commandLedger.js";
import { ControlError } from "../../src/control/errors.js";
import { FIXTURE_AGENT_ID, fixtureResolutionFor, writePreferencesRow } from "./fixtures/agents.js";

/**
 * Ruling (session 3cfc2e73 R3): 「这次批准改写所有必要的判据。」 Spec 2026-11-05 §3.3: an import with no token limit -- every
 * planId import -- now queues no estimate (pinned in noAutoEstimate.test.ts). This file pins the import-time estimate a
 * limited group still gets, so each import here asks for it with the in-process `estimate: "preflight"` (planImport.ts
 * importControlPlan's opts; importControlPlanAsync passes its opts through unchanged, though its type names only `origin`).
 */
const PREFLIGHT = { estimate: "preflight" as const };
const importControlPlan = (deps: Parameters<typeof importAnyPlan>[0], command: ImportCommand) => importAnyPlan(deps, command, PREFLIGHT);
const importControlPlanAsync = (deps: Parameters<typeof importAnyPlanAsync>[0], command: ImportCommand) => importAnyPlanAsync(deps, command, PREFLIGHT as never);
const hash = (letter: string) => letter.repeat(64);
const contract = (taskId: string, tokenBudget = 100) => ({
  objective: { taskId, goal: `ship ${taskId}`, successCondition: `${taskId} passes`, nonGoals: [] },
  context: { repoPath: "/trusted/repo", targetPaths: [`${taskId}.txt`], relevantDocs: [], buildTestCommands: ["true"], constraints: [] },
  executionPolicy: { autonomyLevel: "L2", maxAttempts: 2, perAttemptTimeoutMs: 60_000, totalRuntimeBudgetMs: 120_000, tokenBudget, worktreeRequired: true, partialOutcomeRecoveryWindowMs: 30_000 },
  safetyPolicy: { allowlistPaths: [], denylistPaths: [], maxFilesTouched: 1, humanGateConditions: [] },
  verification: { verifierType: "command", requiredChecks: ["true"], rejectOn: ["failure"], evidenceRequired: [] },
  escalationAndExit: { escalationTargets: [], pauseOn: [], stopOn: [], terminalStates: ["succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"] },
});

function profile(): ExecutionProfileSnapshotV1 {
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): profile v2 (spec §6.5): no adapter identity
  // fields; the declared capabilities and the remaining resolved hashes these criteria depend on are the same.
  return {
    schema: "orca-execution-profile-snapshot-v2",
    profile: {
      profileId: "estimator", allowedWorkKinds: ["budget-estimate"], contextTokenizer: null, workMaxOutputTokens: null,
      capabilities: {
        usageObservation: "realtime", budgetEnforcement: "bounded", contextObservation: "unavailable",
        handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: 1_000_000,
        requestBoundProof: { scheme: "adapter-request-bound-v1", version: "1", workDimensions: ["activeMs", "attempts", "sessions", "tokens"], handoffDimensions: ["activeMs"], evidenceKind: "proof" },
      },
      estimatorPreflight: { instructionVersion: "1", schemaVersion: "budget-estimate-v1", maxOutputTokens: 1_000, framingTokenOverhead: 10, tokenizer: { kind: "utf8-upper-bound", numerator: 1, denominator: 1, proofRef: "proof" } },
    },
    resolved: { proofDocumentContentHashes: [hash("c")], tokenizerArtifactHashes: [], secretValueHashes: [] },
  };
}

function command(groupId = "g", commandId = "import-1"): ImportCommand {
  return { schema: "orca-raw-command-v1", commandId, expectedRevision: 0, actorId: "operator", verb: "import-plan", target: { kind: "group", groupId }, payload: { groupId, repoId: "repo", planId: "plan" } };
}

async function setup() {
  const h = await openTestStore();
  const repo = join(h.root, "repo");
  const plans = join(repo, "plans");
  const contracts = join(h.root, "contracts");
  await mkdir(plans, { recursive: true });
  await mkdir(contracts);
  const planPath = join(plans, "plan.json");
  const binary = join(h.root, "ccloop");
  const adapter = join(h.root, "adapter.json");
  await writeFile(binary, "#!/bin/sh\n", { mode: 0o700 });
  await writeFile(adapter, "{}");
  const a = join(contracts, "a.json"), b = join(contracts, "b.json");
  await writeFile(a, JSON.stringify(contract("a")));
  await writeFile(b, JSON.stringify(contract("b")));
  const plan = {
    targetRepo: repo, ccloopBin: binary, runsDir: h.root, workBranch: "orca/work", policy: "local-merge", ledgerMode: "out-of-repo",
    goal: "Ship", successConditions: ["tests pass"],
    tasks: [
      // Seam B (human ruling 2026-09-24, named under ruling 88): targetVersion is one positive safe integer from plan to wire.
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): plan tasks carry no configHash (spec §6.2); confirmation freezes ccloop's.
      { taskId: "b", contract: b, dependsOn: ["a"], targetVersion: 2 },
      { taskId: "a", contract: a, dependsOn: [], targetVersion: 1 },
    ],
  };
  await writeFile(planPath, JSON.stringify(plan));
  // Human authorization 2026-09-24, G1 seam A Task 6 (capability vocabulary sync): the mock now
  // answers the v2 vocabulary, spread from the same declared capabilities the profile snapshot
  // carries, so the peer's raw answer stays schema-valid and strict-mode-safe.
  const port: ExecutionPort = {
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): this port never had a
    // profile probe (only the retired `capabilities()`), so every router probe of it failed; the probe now asks
    // listAgents and resolveAgent, and both refuse, which keeps "a real probe failure" what the import is judged against.
    resolveAgent: async () => { throw new ControlError("control-capability-probe-failed"); },
    listAgents: async () => { throw new ControlError("control-capability-probe-failed"); },
    readEvidence: async () => Buffer.alloc(0),
    accept: async () => ({ kind: "unknown" }), inspect: async () => ({ kind: "unknown" }),
    requestHandoff: async (_input, request) => ({ kind: "unknown", requestId: request.requestId }),
    collect: async () => ({ events: [], candidate: null, terminal: null }),
  };
  const frozen = resolveProfile(profile(), port);
  const router = createExecutionProfileRouter([frozen]);
  const trustedConfig = createTrustedControlConfig({
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
    epoch: "epoch", stateDir: h.store.stateDir, executablePath: binary, agentsTablePath: adapter,
    executionPort: "configured" as const,  // Task 4b: a real agents table (agent selection spec §6.6) is configured here.
    archiveRoot: h.root, exportRoot: h.root, evidenceRoot: h.root, shutdownGraceMs: 1_000,
    repositories: [{ repoId: "repo", displayName: "Repo", path: repo }],
    plans: [{ planId: "plan", repoId: "repo", displayName: "Plan", path: planPath }],
    defaultEstimatorProfileId: "estimator", defaultEstimateMode: "strict",
  }, router);
  let defaults = { estimatorProfileId: "estimator", estimatorProfileHash: frozen.profileHash, estimateMode: "strict" as const };
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the importing operator
  // ("operator") prefers the fixture agent, and the injected observation carries ccloop's answer for that selection
  // (controller ruling R7), so the synchronous imports freeze an estimator slot and the baseline estimate stays queued;
  // the port above still refuses, so a real router probe of it still fails.
  // (Written as a row, not a command: several criteria below count every row of the command ledger.)
  writePreferencesRow(h.store, "operator", { defaultAgent: FIXTURE_AGENT_ID, perAgent: {} });
  // Human ruling S6 (2026-09-27, session f341f05f): a resolution now answers singleCallExecution beside the view (single-call estimate spec §4.4).
  const resolution = { selection: { agent: FIXTURE_AGENT_ID, model: "fixture-model", contextWindow: "agent-default" as const }, configHash: hash("7"), timeoutMs: 60_000, killGraceMs: 1_000, capabilities: profile().profile.capabilities, singleCallExecution: "v1" as const };
  const estimatorObservation = (selected: typeof frozen) => ({ profile: selected, observed: selected.snapshot.profile.capabilities, probeFailureCode: null, resolution });
  const prepared = await estimatorSlotFor({ store: h.store, profileRouter: { ...router, probe: async (selected) => ({ ...estimatorObservation(selected), observedAt: new Date(0).toISOString() }) } }, "operator", {}, frozen);
  return { ...h, repo, planPath, plan, router, trustedConfig, frozen, deps: { store: h.store, trustedConfig, profileRouter: router, defaults: () => defaults, estimatorObservation, estimatorSlot: prepared.outcome }, setDefaults: (next: typeof defaults) => { defaults = next; } };
}

describe("immutable plan import", () => {
  it("records the chosen estimator's exact local compatibility reason on a blocked estimate", async () => {
    const h = await setup();
    try {
      const imported = importControlPlan({ ...h.deps, estimatorObservation: (profile) => {
        const observation = h.deps.estimatorObservation(profile);
        return { ...observation, resolution: { ...observation.resolution, singleCallExecution: null } };
      } }, command());
      expect(imported).toMatchObject({ result: { kind: "imported", estimateState: "blocked-capability" } });
      if (!("result" in imported) || imported.result.kind !== "imported") throw new Error("import refused");
      expect(readEstimateRecord(h.store, "g", imported.result.estimateId!).compatibilityReasonCodes).toEqual(["single-call-unavailable"]);
      expect(readControlGroup(h.store, "epoch", "g").estimates[0]?.compatibilityReasonCodes).toEqual(["single-call-unavailable"]);
    } finally { await h.dispose(); }
  });

  it("reads a legacy queued estimate without adding a compatibility field or changing its stored bytes", async () => {
    const h = await setup();
    try {
      const imported = importControlPlan(h.deps, command());
      if (!("result" in imported) || imported.result.kind !== "imported") throw new Error("import refused");
      const row = h.store.db.prepare("SELECT body FROM estimates WHERE group_id='g' AND id=?").get(imported.result.estimateId)!;
      const before = String(row.body);
      expect(Object.hasOwn(readEstimateRecord(h.store, "g", imported.result.estimateId!), "compatibilityReasonCodes")).toBe(false);
      expect(String(h.store.db.prepare("SELECT body FROM estimates WHERE group_id='g' AND id=?").get(imported.result.estimateId)!.body)).toBe(before);
    } finally { await h.dispose(); }
  });
  it("imports a draft with deterministic defaults when no estimator profile is configured", async () => {
    const h = await setup();
    try {
      const result = await importControlPlanAsync({ ...h.deps, defaults: () => null }, command());
      expect(result).toMatchObject({ result: { kind: "imported", estimateState: "blocked-capability" } });
      expect(h.store.db.prepare("SELECT count(*) AS n FROM groups").get()?.n).toBe(1);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM scheduler_wakes WHERE kind='budget-estimate'").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });
  it("writes no estimator slot when a synchronous caller has no configured estimator profile", async () => {
    const h = await setup();
    try {
      const result = importControlPlan({ ...h.deps, defaults: () => null }, command());
      expect(result).toMatchObject({ result: { kind: "imported", estimateState: "blocked-capability" } });
      if (!("result" in result) || result.result.kind !== "imported") throw new Error("import refused");
      expect(readEstimateRecord(h.store, "g", result.result.estimateId!)).toMatchObject({ profile: null, estimatorSlot: null });
    } finally { await h.dispose(); }
  });
  it("probes the plan worker primary for a new import and freezes that estimator selection", async () => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, agent: { agent: "claude", model: "B-m" } }));
      const probed: unknown[] = [];
      const result = await importControlPlanAsync({ ...h.deps, profileRouter: {
        ...h.router,
        probe: async (selected, partial) => {
          probed.push(partial);
          return { ...h.deps.estimatorObservation(selected), observedAt: new Date(0).toISOString(), resolution: {
            ...fixtureResolutionFor(selected.snapshot.profile.capabilities), selection: { agent: "claude", model: "B-m", contextWindow: "agent-default" as const },
          } };
        },
      } }, command());
      expect(result).toMatchObject({ result: { kind: "imported", estimateState: "queued" } });
      expect(probed).toEqual([{ agent: "claude", model: "B-m" }]);
      if (!("result" in result) || result.result.kind !== "imported") throw new Error("import refused");
      expect(readEstimateRecord(h.store, "g", result.result.estimateId!).estimatorSlot?.selection).toEqual({ agent: "claude", model: "B-m", contextWindow: "agent-default" });
    } finally { await h.dispose(); }
  });

  it("refuses an import when the plan primary changes while its estimator probe is in flight", async () => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, agent: { agent: "claude", model: "B-m" } }));
      let release!: (value: ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }) => void;
      const probe = vi.fn((..._args: Parameters<typeof h.router.probe>) => new Promise<ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }>(resolve => { release = resolve; }));
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(probe.mock.calls[0]?.[1]).toEqual({ agent: "claude", model: "B-m" });
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, agent: { agent: "codex", model: "A-m" } }));
      release({ ...h.deps.estimatorObservation(h.frozen), observedAt: new Date(0).toISOString() });
      expect(await pending).toMatchObject({ error: { code: "plan-version-conflict" } });
      expect(h.store.db.prepare("SELECT count(*) AS n FROM groups").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });
  it("refuses an import when the plan layer source changes during its probe but resolves to the same fields", async () => {
    const h = await setup();
    try {
      h.store.db.prepare("UPDATE agent_preferences SET doc_json=? WHERE operator_id='operator'")
        .run(canonicalBytes({ defaultAgent: "claude", perAgent: {} }).toString("utf8"));
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, agent: { model: "B-m" } }));
      let release!: (value: ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }) => void;
      const probe = vi.fn((..._args: Parameters<typeof h.router.probe>) => new Promise<ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }>((resolve) => { release = resolve; }));
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(probe.mock.calls[0]?.[1]).toEqual({ agent: "claude", model: "B-m" });
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, agent: { agent: "claude", model: "B-m" } }));
      release({ ...h.deps.estimatorObservation(h.frozen), observedAt: new Date(0).toISOString(), resolution: {
        ...fixtureResolutionFor(h.frozen.snapshot.profile.capabilities), selection: { agent: "claude", model: "B-m", contextWindow: "agent-default" },
      } as never });
      expect(await pending).toMatchObject({ error: { code: "plan-version-conflict" } });
      expect(h.store.db.prepare("SELECT COUNT(*) AS n FROM groups").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });
  it("normalizes sets, archives contracts, and keeps imported authority unchanged after source edits", async () => {
    const h = await setup();
    try {
      const imported = importControlPlan(h.deps, command());
      if ("error" in imported) throw new Error(`unexpected import failure: ${imported.error.code}`);
      const archived = readArchivedPlan(h.store, "g");
      expect(imported.result).toMatchObject({ kind: "imported", groupId: "g", estimateState: "queued" });
      expect(archived.plan.tasks.map(task => task.taskId)).toEqual(["a", "b"]);
      expect(archived.plan.tasks[1].dependencyTaskIds).toEqual(["a"]);
      for (const task of archived.plan.tasks) {
        const retained = readArchivedContract(h.store, "g", task.taskId);
        expect(retained.contractHash).toBe(task.originalContractHash);
        expect(retained.canonicalJson).toBe(task.originalContractCanonicalJson);
      }
      const original = archived.canonicalJson;
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, goal: "changed", tasks: [] }));
      expect(readArchivedPlan(h.store, "g")).toEqual({ ...archived, canonicalJson: original });
      expect(readBudgetProposal(h.store, "g")).toMatchObject({ proposalVersion: 1, state: "editable" });
      expect(readEstimateRecord(h.store, "g", imported.result.kind === "imported" ? imported.result.estimateId! : "missing")).toMatchObject({ estimateVersion: 1, state: "queued" });
      const group = h.store.db.prepare("SELECT revision,projection_seq FROM groups WHERE id='g'").get();
      expect(group).toEqual({ revision: 1, projection_seq: 1 });
    } finally { await h.dispose(); }
  });

  it("replays the original result without rereading a changed source or changed server defaults", async () => {
    const h = await setup();
    try {
      const first = importControlPlan(h.deps, command());
      await writeFile(h.planPath, "not json");
      h.setDefaults({ estimatorProfileId: "removed", estimatorProfileHash: hash("9"), estimateMode: "strict" });
      expect(importControlPlan(h.deps, command())).toEqual(first);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM estimates WHERE group_id='g'").get()?.n).toBe(1);
    } finally { await h.dispose(); }
  });

  it("replays asynchronously before capability I/O and cannot hang on a lost-response retry", async () => {
    const h = await setup();
    try {
      const first = importControlPlan(h.deps, command());
      const probe = vi.fn(() => new Promise<never>(() => {}));
      const result = await importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(result).toEqual(first);
      expect(probe).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it("returns a same-id raw conflict before capability I/O", async () => {
    const h = await setup();
    try {
      importControlPlan(h.deps, command());
      const probe = vi.fn(() => new Promise<never>(() => {}));
      await expect(importControlPlanAsync(
        { ...h.deps, profileRouter: { ...h.router, probe } },
        { ...command(), actorId: "different" },
      )).rejects.toThrow("command-id-conflict");
      expect(probe).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it("durably rejects an initially stale import before any defaults, profile, probe, or source callbacks", async () => {
    const h = await setup();
    try {
      importControlPlan(h.deps, command("g", "import-winner"));
      const defaults = vi.fn(h.deps.defaults);
      const resolve = vi.fn(h.router.resolve);
      const probe = vi.fn(async () => ({ ...h.deps.estimatorObservation(h.frozen), observedAt: new Date(0).toISOString() }));
      const resolveTarget = vi.fn(h.trustedConfig.resolveTarget);
      const deps = { ...h.deps, defaults, profileRouter: { ...h.router, resolve, probe }, trustedConfig: { resolveTarget } };

      const first = await importControlPlanAsync(deps, command());
      expect(first).toMatchObject({ error: { code: "revision-conflict", commandRevision: 1, retryable: false } });
      for (const callback of [defaults, resolve, probe, resolveTarget]) expect(callback).not.toHaveBeenCalled();
      // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the lookup also
      // answering the booked request's argumentsHash (issue #149; its value is pinned in commandLedger.test.ts).
      expect(lookupCommandResult(h.store, "g", "import-1")).toEqual({ schema: "orca-command-lookup-v1", originalStatus: 409, body: first, argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(h.store.db.prepare(`SELECT effective_payload_json,effective_payload_hash,authority_command_json,authority_command_hash
        FROM commands WHERE group_id='g' AND id='import-1'`).get()).toEqual({
        effective_payload_json: null, effective_payload_hash: null, authority_command_json: null, authority_command_hash: null,
      });

      h.store.transaction(() => h.store.db.prepare("UPDATE groups SET revision=2 WHERE id='g'").run());
      defaults.mockImplementation(() => { throw new Error("replay read defaults"); });
      await expect(importControlPlanAsync(deps, command())).resolves.toEqual(first);
      await expect(importControlPlanAsync(deps, { ...command(), actorId: "different" })).rejects.toThrow("command-id-conflict");
      for (const callback of [defaults, resolve, probe, resolveTarget]) expect(callback).not.toHaveBeenCalled();
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands WHERE group_id='g'").get()?.n).toBe(2);
    } finally { await h.dispose(); }
  });

  it("rechecks revision after a successful in-flight probe before importing", async () => {
    const h = await setup();
    try {
      let release!: (value: ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }) => void;
      const probe = vi.fn(() => new Promise<ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }>(resolve => { release = resolve; }));
      const resolveTarget = vi.fn(h.trustedConfig.resolveTarget);
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe }, trustedConfig: { resolveTarget } }, command());
      expect(probe).toHaveBeenCalledTimes(1);
      expect(lookupCommandResult(h.store, "g", "import-1")).toBeNull();
      importControlPlan(h.deps, command("g", "import-winner"));
      release({ ...h.deps.estimatorObservation(h.frozen), observedAt: new Date(0).toISOString() });
      const result = await pending;
      expect(result).toMatchObject({ error: { code: "revision-conflict", commandRevision: 1 } });
      expect(resolveTarget).toHaveBeenCalledTimes(1);
      expect(lookupCommandResult(h.store, "g", "import-1")).toMatchObject({ originalStatus: 409, body: result });
    } finally { await h.dispose(); }
  });

  it("rechecks command identity after an in-flight probe and creates no duplicate effects", async () => {
    const h = await setup();
    try {
      let release!: (value: ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }) => void;
      const probe = vi.fn(() => new Promise<ReturnType<typeof h.deps.estimatorObservation> & { observedAt: string }>(resolve => { release = resolve; }));
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(probe).toHaveBeenCalledTimes(1);
      const committed = importControlPlan(h.deps, command());
      release({ ...h.deps.estimatorObservation(h.frozen), observedAt: new Date(0).toISOString() });
      await expect(pending).resolves.toEqual(committed);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM estimates WHERE group_id='g'").get()?.n).toBe(1);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands WHERE group_id='g'").get()?.n).toBe(1);
    } finally { await h.dispose(); }
  });

  it.each([
    ["missing", { estimatorProfileId: "missing" }],
    ["changed", { estimatorProfileHash: hash("9") }],
  ] as const)("persists and replays a durable %s profile rejection across a later config change", async (_label, patch) => {
    const h = await setup();
    try {
      h.setDefaults({
        estimatorProfileId: "estimatorProfileId" in patch ? patch.estimatorProfileId : "estimator",
        estimatorProfileHash: "estimatorProfileHash" in patch ? patch.estimatorProfileHash : h.frozen.profileHash,
        estimateMode: "strict",
      });
      const first = await importControlPlanAsync(h.deps, command());
      expect(first).toMatchObject({ error: { code: "profile-changed", commandRevision: 0, retryable: false } });
      expect(lookupCommandResult(h.store, "g", "import-1")).toMatchObject({
        originalStatus: 409,
        body: { error: { code: "profile-changed" } },
      });

      h.setDefaults({ estimatorProfileId: "estimator", estimatorProfileHash: h.frozen.profileHash, estimateMode: "strict" });
      const resolve = vi.fn(h.router.resolve);
      const probe = vi.fn(h.router.probe);
      await expect(importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, resolve, probe } }, command())).resolves.toEqual(first);
      expect(resolve).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      expect(h.store.db.prepare("SELECT id FROM groups WHERE id='g'").get()).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("lets a concurrent same-id commit win when an in-flight probe rejects durably", async () => {
    const h = await setup();
    try {
      let reject!: (error: Error) => void;
      const probe = vi.fn(() => new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; }));
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(probe).toHaveBeenCalledTimes(1);
      const committed = importControlPlan(h.deps, command());
      reject(new ControlError("profile-changed"));
      await expect(pending).resolves.toEqual(committed);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands WHERE group_id='g'").get()?.n).toBe(1);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM estimates WHERE group_id='g'").get()?.n).toBe(1);
    } finally { await h.dispose(); }
  });

  it("persists revision conflict before a failing in-flight probe and replays it before changed defaults", async () => {
    const h = await setup();
    try {
      let reject!: (error: Error) => void;
      const probe = vi.fn(() => new Promise<never>((_resolve, rejectPromise) => { reject = rejectPromise; }));
      const pending = importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command());
      expect(probe).toHaveBeenCalledTimes(1);

      const committed = importControlPlan(h.deps, command("g", "import-other"));
      expect(committed).toMatchObject({ result: { kind: "imported", groupId: "g" } });
      reject(new ControlError("profile-changed"));
      const stale = await pending;
      expect(stale).toMatchObject({ error: { code: "revision-conflict", commandRevision: 1, retryable: false } });
      expect(lookupCommandResult(h.store, "g", "import-1")).toMatchObject({ originalStatus: 409, body: stale });

      h.setDefaults({ estimatorProfileId: "missing", estimatorProfileHash: hash("9"), estimateMode: "strict" });
      const replayProbe = vi.fn(() => new Promise<never>(() => {}));
      await expect(importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe: replayProbe } }, command())).resolves.toEqual(stale);
      expect(replayProbe).not.toHaveBeenCalled();
      expect(h.store.db.prepare(`SELECT effective_payload_json,effective_payload_hash,authority_command_json,authority_command_hash
        FROM commands WHERE group_id='g' AND id='import-1'`).get()).toEqual({
        effective_payload_json: null,
        effective_payload_hash: null,
        authority_command_json: null,
        authority_command_hash: null,
      });
    } finally { await h.dispose(); }
  });

  it.each([
    ["unexpected", () => new Error("probe-crash")],
    ["transient", () => new ControlError("control-capability-probe-failed")],
  ] as const)("does not persist an %s asynchronous preparation failure", async (_label, failure) => {
    const h = await setup();
    try {
      const probe = vi.fn(async () => { throw failure(); });
      await expect(importControlPlanAsync({ ...h.deps, profileRouter: { ...h.router, probe } }, command())).rejects.toThrow();
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands").get()?.n).toBe(0);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM groups").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });

  it("turns a real probe failure into a terminal import without optimistic capability", async () => {
    const h = await setup();
    try {
      const result = await importControlPlanAsync(h.deps, command());
      expect(result).toMatchObject({ result: { kind: "imported", estimateState: "blocked-capability" } });
      expect(h.store.db.prepare("SELECT id FROM scheduler_wakes WHERE group_id='g'").get()).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it.each([
    ["blocked-capability", { contextWindowTokens: null }],
    ["input-too-large", { contextWindowTokens: 100 }],
  ] as const)("persists a terminal %s preflight without a scheduler wake", async (state, observedPatch) => {
    const h = await setup();
    try {
      const observed = { ...h.frozen.snapshot.profile.capabilities, ...observedPatch };
      // Single-call estimate spec §4.4: the injected observation carries ccloop's resolution, which answers singleCallExecution "v1", so this estimate queues exactly as before the single-call gate.
      const result = importControlPlan({
        ...h.deps,
        estimatorObservation: selected => ({ profile: selected, observed, probeFailureCode: null, resolution: fixtureResolutionFor(observed) }),
      }, command());
      expect(result).toMatchObject({ result: { kind: "imported", estimateState: state } });
      expect(h.store.db.prepare("SELECT id FROM scheduler_wakes WHERE group_id='g'").get()).toBeUndefined();
      const proposal = readBudgetProposal(h.store, "g");
      expect(proposal.explicitUnallocatedReserve.tokens).toBeNull();
    } finally { await h.dispose(); }
  });

  it.each([
    ["duplicate task", (plan: any) => ({ ...plan, tasks: [plan.tasks[0], plan.tasks[0]] })],
    ["duplicate dependency", (plan: any) => ({ ...plan, tasks: [{ ...plan.tasks[0], dependsOn: ["a", "a"] }, plan.tasks[1]] })],
    ["dangling dependency", (plan: any) => ({ ...plan, tasks: [{ ...plan.tasks[0], dependsOn: ["missing"] }, plan.tasks[1]] })],
  ])("rejects %s and leaves the group completely absent", async (_label, mutate) => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify(mutate(h.plan)));
      const result = importControlPlan(h.deps, command());
      expect("error" in result).toBe(true);
      expect(h.store.db.prepare("SELECT id FROM groups WHERE id='g'").get()).toBeUndefined();
      expect(h.store.db.prepare("SELECT id FROM work_items WHERE group_id='g'").get()).toBeUndefined();
      expect(h.store.db.prepare("SELECT id FROM estimates WHERE group_id='g'").get()).toBeUndefined();
      expect(h.store.db.prepare("SELECT id FROM commands WHERE group_id='g' AND id='import-1'").get()).toBeDefined();
    } finally { await h.dispose(); }
  });

  it("rejects a contract outside the closed ccloop V1 schema", async () => {
    const h = await setup();
    try {
      const path = h.plan.tasks[0].contract;
      await writeFile(path, JSON.stringify({ ...contract("b"), unexpectedBudget: 1 }));
      expect(importControlPlan(h.deps, command())).toMatchObject({ error: { code: "control-plan-rejected" } });
      expect(h.store.db.prepare("SELECT id FROM groups WHERE id='g'").get()).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("rolls back every import row when interrupted before commit", async () => {
    const h = await setup();
    try {
      expect(() => importControlPlan({ ...h.deps, beforeCommit: () => { throw new Error("crash-before-commit"); } }, command())).toThrow("crash-before-commit");
      for (const table of ["groups", "work_items", "budget_proposals", "estimates", "execution_snapshots", "scheduler_wakes", "commands"]) {
        expect(h.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
      }
    } finally { await h.dispose(); }
  });

  it("rejects a plan inode swap between trusted resolution and descriptor validation", async () => {
    const h = await setup();
    try {
      const resolved = h.trustedConfig.resolveTarget({ repoId: "repo", planId: "plan" });
      await rename(h.planPath, `${h.planPath}.old`);
      await writeFile(h.planPath, JSON.stringify(h.plan));
      const deps = { ...h.deps, trustedConfig: { resolveTarget: () => resolved } };
      expect(() => importControlPlan(deps, command())).toThrow("control-path-changed");
      for (const table of ["groups", "work_items", "budget_proposals", "estimates", "execution_snapshots", "scheduler_wakes", "commands"]) {
        expect(h.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
      }
    } finally { await h.dispose(); }
  });

  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the crashing child imports with
  // the estimator slot the parent resolved (spec §6.4: a synchronous import is handed its slot); what is killed and
  // what must be absent or replayable is unchanged.
  it.each(["before-commit", "after-commit"] as const)("is absent or fully replayable after real SIGKILL %s", async point => {
    const h = await setup();
    const config = {
      point, stateDir: h.store.stateDir, repositoryPath: h.repo, planPath: h.planPath,
      profile: h.frozen.snapshot, profileHash: h.frozen.profileHash,
      command: command(), cwd: process.cwd(), estimatorSlot: h.deps.estimatorSlot,
    };
    h.store.close();
    const script = `
      const { writeSync } = await import("node:fs");
      const { join } = await import("node:path");
      const { pathToFileURL } = await import("node:url");
      const c = JSON.parse(process.env.ORCA_IMPORT_CRASH_CONFIG);
      const fromRoot = p => pathToFileURL(join(c.cwd, p)).href;
      const { openControlStore } = await import(fromRoot("src/control/store.ts"));
      const { importControlPlan } = await import(fromRoot("src/control/planImport.ts"));
      const { sha256Canonical } = await import(fromRoot("src/control/canonicalJson.ts"));
      const store = await openControlStore({ stateDir: c.stateDir });
      const frozen = { snapshot: c.profile, profileHash: c.profileHash, port: {} };
      const router = { resolve(kind,id,hash) { if (kind !== "budget-estimate" || id !== "estimator" || hash !== c.profileHash) throw new Error("profile"); return frozen; }, list() { return [frozen]; }, async probe() { throw new Error("unused"); } };
      const stop = label => { writeSync(1, label + "\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
      // Single-call estimate spec §4.4: the injected observation carries ccloop's resolution, which answers singleCallExecution "v1", so this estimate queues exactly as before the single-call gate.
      // Inlined (not fixtures/agents.ts's fixtureResolutionFor): that module imports "vitest" at load time, which this
      // spawned child process (not a vitest worker) cannot initialize.
      const resolutionFor = capabilities => ({ selection: { agent: "codex", model: "fixture-model", contextWindow: "agent-default" }, configHash: sha256Canonical({}), timeoutMs: 120_000, killGraceMs: 5_000, capabilities, singleCallExecution: "v1" });
      const deps = { store, profileRouter: router, trustedConfig: { resolveTarget() { return { repositoryPath: c.repositoryPath, planPath: c.planPath, validatePlanDescriptor() {} }; } }, defaults: () => ({ estimatorProfileId: "estimator", estimatorProfileHash: c.profileHash, estimateMode: "strict" }), estimatorObservation: selected => ({ profile: selected, observed: selected.snapshot.profile.capabilities, probeFailureCode: null, resolution: resolutionFor(selected.snapshot.profile.capabilities) }), estimatorSlot: c.estimatorSlot, ...(c.point === "before-commit" ? { beforeCommit: () => stop("BEFORE_COMMIT") } : {}) };
      importControlPlan(deps, c.command, { estimate: "preflight" });
      stop("AFTER_COMMIT");
    `;
    const child = spawn(process.execPath, ["--import", "tsx", "--eval", script], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ORCA_IMPORT_CRASH_CONFIG: JSON.stringify(config) },
    });
    let stderr = ""; child.stderr.on("data", bytes => { stderr += String(bytes); });
    try {
      await new Promise<void>((resolve, reject) => {
        const expected = point === "before-commit" ? "BEFORE_COMMIT" : "AFTER_COMMIT";
        const timer = setTimeout(() => reject(new Error(`marker-timeout:${stderr}`)), 10_000);
        child.stdout.on("data", bytes => { if (String(bytes).includes(expected)) { clearTimeout(timer); resolve(); } });
        child.once("exit", code => { clearTimeout(timer); reject(new Error(`early-exit:${code}:${stderr}`)); });
      });
      const exited = once(child, "exit"); child.kill("SIGKILL"); await exited;
      const recovered = await openControlStore({ stateDir: h.store.stateDir, recovery: true });
      try {
        if (point === "before-commit") {
          for (const table of ["groups", "work_items", "budget_proposals", "estimates", "execution_snapshots", "scheduler_wakes", "commands"]) {
            expect(recovered.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
          }
        } else {
          const archived = readArchivedPlan(recovered, "g");
          await writeFile(h.planPath, "damaged after committed response loss");
          expect(importControlPlan({ ...h.deps, store: recovered }, command())).toMatchObject({ result: { kind: "imported", groupId: "g" } });
          expect(readArchivedPlan(recovered, "g")).toEqual(archived);
          expect(recovered.db.prepare("SELECT count(*) AS n FROM estimates WHERE group_id='g'").get()?.n).toBe(1);
        }
      } finally { recovered.close(); }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await h.dispose();
    }
  }, 30_000);

  it("fails closed when an archived content-addressed plan is missing or damaged", async () => {
    const h = await setup();
    try {
      importControlPlan(h.deps, command());
      const archived = readArchivedPlan(h.store, "g");
      const contractHash = archived.plan.tasks[0].originalContractHash;
      h.store.db.prepare("UPDATE execution_snapshots SET body='{}' WHERE hash=?").run(contractHash);
      expect(() => readArchivedContract(h.store, "g", archived.plan.tasks[0].taskId)).toThrow("recovery-blocked");
      h.store.db.prepare("DELETE FROM execution_snapshots WHERE hash=?").run(contractHash);
      expect(() => readArchivedContract(h.store, "g", archived.plan.tasks[0].taskId)).toThrow("recovery-blocked");
      h.store.db.prepare("UPDATE execution_snapshots SET body='{}' WHERE hash=?").run(archived.planHash);
      expect(() => readArchivedPlan(h.store, "g")).toThrow("recovery-blocked");
      h.store.db.prepare("DELETE FROM execution_snapshots WHERE hash=?").run(archived.planHash);
      expect(() => readArchivedPlan(h.store, "g")).toThrow("recovery-blocked");
    } finally { await h.dispose(); }
  });

  it("fails closed on structurally valid but malformed proposal and estimate authority", async () => {
    const h = await setup();
    try {
      const result = importControlPlan(h.deps, command());
      if ("error" in result || result.result.kind !== "imported") throw new Error("expected import");
      const estimateId = result.result.estimateId!;
      const proposalRow = h.store.db.prepare("SELECT body FROM budget_proposals WHERE group_id='g'").get()!;
      const proposal = JSON.parse(String(proposalRow.body));
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'")
        .run(canonicalBytes({ ...proposal, unexpected: true }).toString("utf8"));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'")
        .run(canonicalBytes({ ...proposal, planHash: hash("8") }).toString("utf8"));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");

      const estimateRow = h.store.db.prepare("SELECT body FROM estimates WHERE group_id='g' AND id=?").get(estimateId)!;
      const estimate = JSON.parse(String(estimateRow.body));
      h.store.db.prepare("UPDATE estimates SET body=? WHERE group_id='g' AND id=?")
        .run(canonicalBytes({ ...estimate, estimateId: "wrong" }).toString("utf8"), estimateId);
      expect(() => readEstimateRecord(h.store, "g", estimateId)).toThrow("recovery-blocked");
    } finally { await h.dispose(); }
  });

  it("fails closed on noncanonical proposal bytes and an estimate request hash mismatch", async () => {
    const h = await setup();
    try {
      const result = importControlPlan(h.deps, command());
      if ("error" in result || result.result.kind !== "imported") throw new Error("expected import");
      const estimateId = result.result.estimateId!;
      const proposal = readBudgetProposal(h.store, "g");
      const reversed = Object.fromEntries(Object.entries(proposal).reverse());
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'").run(JSON.stringify(reversed));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");

      const estimateRow = h.store.db.prepare("SELECT body FROM estimates WHERE group_id='g' AND id=?").get(estimateId)!;
      const estimate = JSON.parse(String(estimateRow.body));
      estimate.requestHash = hash("9");
      h.store.db.prepare("UPDATE estimates SET body=? WHERE group_id='g' AND id=?")
        .run(JSON.stringify(estimate), estimateId);
      expect(() => readEstimateRecord(h.store, "g", estimateId)).toThrow("recovery-blocked");
    } finally { await h.dispose(); }
  });

  it("persists non-allowlisted source rejection without creating a group", async () => {
    const h = await setup();
    try {
      const bad = command();
      bad.payload = { ...bad.payload, planId: "missing" };
      const result = importControlPlan(h.deps, bad);
      expect(result).toMatchObject({ error: { code: "control-target-not-allowed" } });
      expect(h.store.db.prepare("SELECT id FROM groups WHERE id='g'").get()).toBeUndefined();
    } finally { await h.dispose(); }
  });
});

describe("plan task labels through the import (labels and progress spec §2.3, criteria L1, L2, L3; §8 R12)", () => {
  // Measured before labels existed (plan drafter finding F12, Orca 084f15f; plan Task 0 re-measures it): the archived
  // plan of this file's label-free fixture. A label-free plan must archive to exactly these bytes for as long as it exists.
  const LABEL_FREE_PLAN_HASH = "e38685e8b39330ab91ccbbc73c6bc60cb432e627e4811e1854b73bc13de27c5f";
  const LABEL_FREE_PLAN_BYTES = 2251;

  it("L1: archives a label-free plan to the bytes and planHash it had before labels existed", async () => {
    const h = await setup();
    try {
      const imported = importControlPlan(h.deps, command());
      if ("error" in imported) throw new Error(imported.error.code);
      const archived = readArchivedPlan(h.store, "g");
      expect(archived.planHash).toBe(LABEL_FREE_PLAN_HASH);
      expect(Buffer.byteLength(archived.canonicalJson, "utf8")).toBe(LABEL_FREE_PLAN_BYTES);
      expect(archived.plan.tasks.every(task => !("labels" in task))).toBe(true);
    } finally { await h.dispose(); }
  });

  it("L1: an empty labels list archives exactly like no labels at all", async () => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, tasks: h.plan.tasks.map(task => ({ ...task, labels: [] })) }));
      const imported = importControlPlan(h.deps, command());
      if ("error" in imported) throw new Error(imported.error.code);
      expect(readArchivedPlan(h.store, "g").planHash).toBe(LABEL_FREE_PLAN_HASH);
    } finally { await h.dispose(); }
  });

  it("L1/L2: archives a task's labels sorted and deduplicated, and reads the archive back", async () => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, tasks: [{ ...h.plan.tasks[0], labels: ["test", "custom:前端", "bug", "bug"] }, h.plan.tasks[1]] }));
      const imported = importControlPlan(h.deps, command());
      if ("error" in imported) throw new Error(imported.error.code);
      const archived = readArchivedPlan(h.store, "g");
      expect(archived.plan.tasks.find(task => task.taskId === "b")!.labels).toEqual(["bug", "custom:前端", "test"]);
      expect(archived.plan.tasks.find(task => task.taskId === "a")).not.toHaveProperty("labels");
      expect(archived.planHash).not.toBe(LABEL_FREE_PLAN_HASH);
    } finally { await h.dispose(); }
  });

  it("L3/R12: refuses a bare word outside the vocabulary on the Web import too, naming it in the detail", async () => {
    const h = await setup();
    try {
      await writeFile(h.planPath, JSON.stringify({ ...h.plan, tasks: [{ ...h.plan.tasks[0], labels: ["Feature"] }, h.plan.tasks[1]] }));
      expect(importControlPlan(h.deps, command())).toMatchObject({
        error: { code: "control-plan-rejected", message: "control-plan-rejected:malformed:tasks.0.labels: labels-invalid:Feature" },
      });
    } finally { await h.dispose(); }
  });

  // Task 5 (C28): the preflight default is unchanged. The golden was captured from the code BEFORE the `estimate` option
  // existed (rows every import writes, three preflight outcomes); it is compared byte for byte, never regenerated by a test run
  // unless ORCA_WRITE_IMPORT_GOLDEN=1 is set by hand.
  // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — spec §11 stamps `modelVersion: "followup-g"`
  // on every group body at creation; the golden's three groups rows gained exactly that trailing field, nothing else.
  // Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据。」 -- a group created under that marker is an
  // expectation-model group (spec G §2.2, §12.1): its task work allocations and work-item grants carry tokens null. The
  // regenerated golden differs from the previous one in exactly those 12 fields (4 per scenario), 100 -> null, nothing else.
  // Ruling (human, 2026-11-15, current session: 「这次批准改写所有必要的判据」): regenerated for #311 -- the default reserve's
  // attempts and sessions each gain one per task, so the queued scenario's reserve and group limit gain 2 and 2.
  // Ruling (session 3ba26002, human #381): regenerated -- profileHash is now the binding hash (profiles.ts
  // profileBindingHash) and the request/contract record instruction "4" (Orca's newest; the fixture profile names "1").
  // The regenerated golden differs in exactly: every profileHash / estimatorProfileHash (ebc61386... -> 9ecc00af...),
  // request.instructionVersion and the contract's instructionVersion 1 -> 4, and the request and contract hashes that
  // follow from them (rows, outbox body). Nothing else.
  it("the preflight default is unchanged: stored bytes byte-equal to their pre-change goldens", async () => {
    const goldenPath = join(import.meta.dirname, "fixtures", "importPlanStoredBytes.golden.json");
    const tables = ["groups", "work_items", "budget_proposals", "estimates", "scheduler_wakes", "execution_snapshots", "outbox"] as const;
    const scenarios: Record<string, (h: Awaited<ReturnType<typeof setup>>) => unknown> = {
      queued: h => importControlPlan(h.deps, command()),
      "blocked-capability": h => importControlPlan({ ...h.deps, estimatorObservation: (selected) => {
        const observation = h.deps.estimatorObservation(selected);
        return { ...observation, resolution: { ...observation.resolution, singleCallExecution: null } };
      } }, command()),
      "no-estimator-profile": h => importControlPlan({ ...h.deps, defaults: () => null }, command()),
    };
    const actual: Record<string, Record<string, unknown[]>> = {};
    for (const [name, run] of Object.entries(scenarios)) {
      const h = await setup();
      try {
        const imported = run(h);
        if (!("result" in (imported as object))) throw new Error(`${name}: import refused`);
        const dump: Record<string, unknown[]> = {};
        for (const table of tables) {
          const rows = h.store.db.prepare(`SELECT * FROM ${table}`).all().map(row => JSON.parse(JSON.stringify(row, (_k, v) => typeof v === "string" ? v.split(h.root).join("<root>") : v)) as unknown);
          dump[table] = rows.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
        }
        actual[name] = dump;
      } finally { await h.dispose(); }
    }
    if (process.env.ORCA_WRITE_IMPORT_GOLDEN === "1") await writeFile(goldenPath, `${JSON.stringify(actual, null, 2)}\n`);
    expect(actual).toEqual(JSON.parse(await readFile(goldenPath, "utf8")));
  });

  it("a deferred import writes no estimate and reserves nothing anywhere else", async () => {
    const h = await setup();
    try {
      const body = (id: string) => JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as { ledger: { committedRemaining: { tokens: number; activeMs: number }; explicitUnallocatedReserve: { tokens: number | null; activeMs: number } }; estimatorSlot: unknown };
      const count = (sql: string, ...args: string[]) => Number(h.store.db.prepare(sql).get(...args)!.n);
      // The comparison imports: one blocked (never queued, so its reserve holds ESTIMATE_GRANT back as unallocated) and one queued.
      importControlPlan({ ...h.deps, estimatorObservation: (selected) => {
        const observation = h.deps.estimatorObservation(selected);
        return { ...observation, resolution: { ...observation.resolution, singleCallExecution: null } };
      } }, command("blocked", "import-blocked"));
      importControlPlan(h.deps, command("queued", "import-queued"));
      const wakesBefore = count("SELECT COUNT(*) AS n FROM scheduler_wakes");
      const outboxBefore = count("SELECT COUNT(*) AS n FROM outbox");
      const plan = normalizeControlPlan({ ...readSchedulerControlPlanSource(h.trustedConfig.resolveTarget({ repoId: "repo", planId: "plan" })), repoId: "repo", planId: "plan" });
      const written = h.store.transaction(() => writeImportedPlan(h.deps, { groupId: "deferred", repoId: "repo", planId: "plan", plan, actorId: "operator", commandId: "import-deferred",
        estimatorProfileId: "estimator", estimatorProfileHash: h.frozen.profileHash, estimateMode: "strict" }, null, { estimate: "deferred" }));
      expect(written).toEqual({ estimateId: null, preflight: null });
      expect(count("SELECT COUNT(*) AS n FROM estimates WHERE group_id=?", "deferred")).toBe(0);
      expect(count("SELECT COUNT(*) AS n FROM scheduler_wakes")).toBe(wakesBefore);
      expect(count("SELECT COUNT(*) AS n FROM outbox")).toBe(outboxBefore);
      const deferred = body("deferred"), blocked = body("blocked"), queued = body("queued");
      expect(deferred.estimatorSlot).toBeNull();
      expect(deferred.ledger.explicitUnallocatedReserve).toEqual(blocked.ledger.explicitUnallocatedReserve);
      expect(deferred.ledger.committedRemaining).toEqual(blocked.ledger.committedRemaining);
      // committedRemaining excludes ESTIMATE_GRANT: the queued import holds exactly one more grant of tokens there.
      expect(queued.ledger.committedRemaining.tokens - deferred.ledger.committedRemaining.tokens).toBe(ESTIMATE_GRANT.tokens);
      // The token ceiling is optional in this store (null), so the reserve is compared on a dimension that is finite.
      expect(deferred.ledger.explicitUnallocatedReserve.activeMs - queued.ledger.explicitUnallocatedReserve.activeMs).toBe(ESTIMATE_GRANT.activeMs);
    } finally { await h.dispose(); }
  });
});
