import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createExecutionProfileRouter, resolveProfile } from "../../src/control/profiles.js";
import { importControlPlan, importControlPlanAsync, normalizeControlPlan, writeImportedPlan, type ImportCommand } from "../../src/control/planImport.js";
import { readArchivedContract, readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { readSchedulerControlPlanSource } from "../../src/scheduler/planFile.js";
import { complex1mDefaults } from "../../src/control/estimator.js";
import { createTrustedControlConfig } from "../../src/panel/controlConfig.js";
import type { ExecutionPort } from "../../src/control/executionPort.js";
import type { ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { openTestStore } from "./fixtures/store.js";
import { openControlStore } from "../../src/control/store.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { lookupCommandResult } from "../../src/control/commandLedger.js";
import { ControlError } from "../../src/control/errors.js";
import { FIXTURE_AGENT_ID, writePreferencesRow } from "./fixtures/agents.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Ruling (2026-12-21, this round: 「这一轮批准改写所有必要的判据」): spec 2026-12-21-retire-estimate-history-forecast-design.md
 * D1 -- no import prepares, records or queues an estimate, limited or not, and none probes an estimator slot. The criteria
 * that pinned the import-time estimate, its probe and the probe's in-flight races left with it; the import's own rules stay.
 */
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
  // The importing operator ("operator") prefers the fixture agent (written as a row, not a command: several criteria below
  // count every row of the command ledger); the port above refuses, so a router probe of it would fail -- no import asks.
  writePreferencesRow(h.store, "operator", { defaultAgent: FIXTURE_AGENT_ID, perAgent: {} });
  // What a probe would answer, for the criteria that pin that no import probes.
  const observation = { profile: frozen, observed: frozen.snapshot.profile.capabilities, probeFailureCode: null, observedAt: new Date(0).toISOString(),
    resolution: { selection: { agent: FIXTURE_AGENT_ID, model: "fixture-model", contextWindow: "agent-default" as const }, configHash: hash("7"), timeoutMs: 60_000, killGraceMs: 1_000, capabilities: profile().profile.capabilities, singleCallExecution: "v1" as const } };
  return { ...h, repo, planPath, plan, router, trustedConfig, frozen, observation, deps: { store: h.store, trustedConfig, profileRouter: router, defaults: () => defaults }, setDefaults: (next: typeof defaults) => { defaults = next; } };
}

describe("immutable plan import", () => {
  it("imports a draft with deterministic defaults when no estimator profile is configured", async () => {
    const h = await setup();
    try {
      const result = await importControlPlanAsync({ ...h.deps, defaults: () => null }, command());
      expect(result).toMatchObject({ result: { kind: "imported", groupId: "g" } });
      expect(h.store.db.prepare("SELECT count(*) AS n FROM groups").get()?.n).toBe(1);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM scheduler_wakes WHERE kind='budget-estimate'").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });
  it("normalizes sets, archives contracts, and keeps imported authority unchanged after source edits", async () => {
    const h = await setup();
    try {
      const imported = importControlPlan(h.deps, command());
      if ("error" in imported) throw new Error(`unexpected import failure: ${imported.error.code}`);
      const archived = readArchivedPlan(h.store, "g");
      expect(imported.result).toMatchObject({ kind: "imported", groupId: "g" });
      // Spec 2026-12-21 D1: the result names no estimate (an expectation-model group's carries its forecast instead).
      expect(Object.keys(imported.result).filter((key) => key.startsWith("estimate"))).toEqual([]);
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
      expect(h.store.db.prepare("SELECT count(*) AS n FROM groups").get()?.n).toBe(1);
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
      const probe = vi.fn(async () => h.observation);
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
      for (const table of ["groups", "work_items", "budget_proposals", "execution_snapshots", "scheduler_wakes", "commands"]) {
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
      for (const table of ["groups", "work_items", "budget_proposals", "execution_snapshots", "scheduler_wakes", "commands"]) {
        expect(h.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
      }
    } finally { await h.dispose(); }
  });

  // What is killed and what must be absent or replayable is unchanged (spec 2026-12-21 D1: the child is handed no
  // estimator slot or observation any more; no import reads one).
  it.each(["before-commit", "after-commit"] as const)("is absent or fully replayable after real SIGKILL %s", async point => {
    const h = await setup();
    const config = {
      point, stateDir: h.store.stateDir, repositoryPath: h.repo, planPath: h.planPath,
      profile: h.frozen.snapshot, profileHash: h.frozen.profileHash,
      command: command(), cwd: process.cwd(),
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
      const store = await openControlStore({ stateDir: c.stateDir });
      const frozen = { snapshot: c.profile, profileHash: c.profileHash, port: {} };
      const router = { resolve(kind,id,hash) { if (kind !== "budget-estimate" || id !== "estimator" || hash !== c.profileHash) throw new Error("profile"); return frozen; }, list() { return [frozen]; }, async probe() { throw new Error("unused"); } };
      const stop = label => { writeSync(1, label + "\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
      const deps = { store, profileRouter: router, trustedConfig: { resolveTarget() { return { repositoryPath: c.repositoryPath, planPath: c.planPath, validatePlanDescriptor() {} }; } }, defaults: () => ({ estimatorProfileId: "estimator", estimatorProfileHash: c.profileHash, estimateMode: "strict" }), ...(c.point === "before-commit" ? { beforeCommit: () => stop("BEFORE_COMMIT") } : {}) };
      importControlPlan(deps, c.command);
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
          for (const table of ["groups", "work_items", "budget_proposals", "execution_snapshots", "scheduler_wakes", "commands"]) {
            expect(recovered.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
          }
        } else {
          const archived = readArchivedPlan(recovered, "g");
          await writeFile(h.planPath, "damaged after committed response loss");
          expect(importControlPlan({ ...h.deps, store: recovered }, command())).toMatchObject({ result: { kind: "imported", groupId: "g" } });
          expect(readArchivedPlan(recovered, "g")).toEqual(archived);
          expect(recovered.db.prepare("SELECT count(*) AS n FROM work_items WHERE group_id='g'").get()?.n).toBe(2);
        }
      } finally { recovered.close(); }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await h.dispose();
    }
  }, loadScaledMs(30_000));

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

  it("fails closed on structurally valid but malformed proposal authority", async () => {
    const h = await setup();
    try {
      const result = importControlPlan(h.deps, command());
      if ("error" in result || result.result.kind !== "imported") throw new Error("expected import");
      const proposalRow = h.store.db.prepare("SELECT body FROM budget_proposals WHERE group_id='g'").get()!;
      const proposal = JSON.parse(String(proposalRow.body));
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'")
        .run(canonicalBytes({ ...proposal, unexpected: true }).toString("utf8"));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'")
        .run(canonicalBytes({ ...proposal, planHash: hash("8") }).toString("utf8"));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");
    } finally { await h.dispose(); }
  });

  it("fails closed on noncanonical proposal bytes", async () => {
    const h = await setup();
    try {
      const result = importControlPlan(h.deps, command());
      if ("error" in result || result.result.kind !== "imported") throw new Error("expected import");
      const proposal = readBudgetProposal(h.store, "g");
      const reversed = Object.fromEntries(Object.entries(proposal).reverse());
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'").run(JSON.stringify(reversed));
      expect(() => readBudgetProposal(h.store, "g")).toThrow("recovery-blocked");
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
  // Ruling (2026-12-21, this round: 「这一轮批准改写所有必要的判据」), spec 2026-12-21-retire-estimate-history-forecast-design.md
  // D1: re-recorded -- no import writes an estimate, its artifacts or a wake, or freezes a group estimator slot, and the
  // default limit holds no estimate grant. Two scenarios are left (the three estimate outcomes were one import's). Against
  // the old "blocked-capability" and "no-estimator-profile" scenarios the only differences are: the group body has no
  // `estimatorSlot`; the estimates row is gone (and, since migration 29, the table: its empty dump left the golden); and the limit and the unallocated reserve (proposal, ledger and group)
  // each lose ESTIMATE_GRANT plus the 20% reserve on it -- 2,160,000 ms, 1 attempt and 1 session (tokens are null here).
  // Spec 2026-12-24-review-spends-its-reserve N5: re-recorded -- the review reserve is 200,000 tokens instead of 1,000,000.
  it("an import's stored bytes are byte-equal to their goldens", async () => {
    const goldenPath = join(import.meta.dirname, "fixtures", "importPlanStoredBytes.golden.json");
    const tables = ["groups", "work_items", "budget_proposals", "scheduler_wakes", "execution_snapshots", "outbox"] as const;
    const scenarios: Record<string, (h: Awaited<ReturnType<typeof setup>>) => unknown> = {
      "with-estimator-profile": h => importControlPlan(h.deps, command()),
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

  // Spec 2026-12-21-retire-estimate-history-forecast-design.md F1: a limited import used to write an estimate row, its
  // contract and a budget-estimate wake, probe the estimator slot, freeze it on the group, and hold ESTIMATE_GRANT in its
  // default limit (and, unqueued, in its reserve). Now none of it, through the route's import and the shared write alike.
  // (A token limit comes only with a library entry's import; the limited path is pinned in noAutoEstimate.test.ts.)
  it("an import writes no estimate, probes nothing, and its default limit holds no estimate grant (F1)", async () => {
    const h = await setup();
    try {
      const probe = vi.fn(async () => h.observation);
      const deps = { ...h.deps, profileRouter: { ...h.router, probe } };
      const answered = await importControlPlanAsync(deps, command("limited", "import-limited"));
      // mutation: the result names an estimate again -> an estimateId/estimateState key, red
      expect(answered).toMatchObject({ result: { kind: "imported", groupId: "limited" } });
      expect(Object.keys((answered as { result: object }).result).filter((key) => key.startsWith("estimate"))).toEqual([]);
      const plan = normalizeControlPlan({ ...readSchedulerControlPlanSource(h.trustedConfig.resolveTarget({ repoId: "repo", planId: "plan" })), repoId: "repo", planId: "plan" });
      h.store.transaction(() => writeImportedPlan(deps, { groupId: "shared", repoId: "repo", planId: "plan", plan, actorId: "operator", commandId: "import-shared",
        estimatorProfileId: "estimator", estimatorProfileHash: h.frozen.profileHash, estimateMode: "strict" }, null));
      const count = (sql: string) => Number(h.store.db.prepare(sql).get()!.n);
      // Migration 29 (spec 2026-12-21 D3): the table itself is gone, so no estimate row can be written.
      expect(count("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='estimates'")).toBe(0);
      expect(count("SELECT COUNT(*) AS n FROM scheduler_wakes")).toBe(0);
      expect(count("SELECT COUNT(*) AS n FROM outbox WHERE kind LIKE 'estimate-%'")).toBe(0);
      expect(probe).not.toHaveBeenCalled();
      // Two tasks: the base is the goal review and each task's work and handoff, the reserve its 20% (+1 attempt and
      // session per task, #311) -- complex1mDefaults(2), which no longer counts an estimate grant either.
      const defaults = complex1mDefaults(2);
      for (const id of ["limited", "shared"]) {
        const body = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, any>;
        expect(body).not.toHaveProperty("estimatorSlot");
        // mutation: ESTIMATE_GRANT back in the base -> limit +30 min/+1/+1 (and +1.2M tokens where derived), red
        for (const d of ["activeMs", "attempts", "sessions"] as const) {
          expect(body.limit[d]).toBe(defaults.limit[d]);
          expect(body.ledger.committedRemaining[d]).toBe(defaults.base[d]);
          // mutation: ESTIMATE_GRANT back in the unqueued reserve -> reserve +30 min/+1/+1, red
          expect(body.ledger.explicitUnallocatedReserve[d]).toBe(defaults.reserve[d]);
        }
        expect(body.importDefaults).toEqual({ estimatorProfileId: "estimator", estimatorProfileHash: h.frozen.profileHash, estimateMode: "strict" });
      }
    } finally { await h.dispose(); }
  });

});
