/** Board spec 2026-10-03: the group view the graph and Git section criteria render, after taskLabels.test.tsx's. */
import type {
  Amount, ControlConfigV1, GroupDecisionsViewV1, GroupSummaryV1, GroupViewV1, LoopPlanViewV1, RepositoryIntegrationV1, RunViewV1,
  WorkItemViewV1,
} from "../../src/controlTypes.js";

/*
 * #644 R8-4 (spec 2026-12-09-spine-remainder-design.md §3 S3b): the Web's view types are the server's own, so a literal
 * fixture carries every field the server always sends. These are those fields at their absent-meaning values -- the same
 * defaults tests/panel/webParity.test.ts's `??` lines encoded while the Web copies made them optional. The builders below
 * use them; a literal fixture spreads the one it needs first, so a value the fixture names still wins.
 */
export const RUN_DEFAULTS: Pick<RunViewV1, "blockedReason" | "continuable"> = { blockedReason: null, continuable: false };
export const WORK_ITEM_DEFAULTS: Pick<WorkItemViewV1, "agent" | "agentProvenance"> = { agent: null, agentProvenance: null };
export const GROUP_VIEW_DEFAULTS: Pick<GroupViewV1, "agents"> = { agents: { reconcile: null } };
export const LOOP_PLAN_DEFAULTS: Pick<LoopPlanViewV1, "documentChecks"> = { documentChecks: false };
type CardBudget = NonNullable<GroupSummaryV1["card"]>["budget"];
export const CARD_BUDGET_DEFAULTS: Pick<CardBudget, "usedActiveMs" | "limitActiveMs" | "usedAttempts" | "limitAttempts" | "usedSessions" | "limitSessions"> = {
  usedActiveMs: 0, limitActiveMs: 0, usedAttempts: 0, limitAttempts: 0, usedSessions: 0, limitSessions: 0,
};
type DecisionsRun = GroupDecisionsViewV1["tasks"][number]["runs"][number];
export const DECISION_DEFAULTS: Pick<DecisionsRun["decisions"][number], "importance" | "flag"> = { importance: "major", flag: null };
export const IMPORTANCE_DEFAULT: Pick<DecisionsRun["pending"][number], "importance"> = { importance: "major" };
export const DECISIONS_VIEW_DEFAULTS: Pick<GroupDecisionsViewV1, "flaggedCount" | "groupFlags"> = { flaggedCount: 0, groupFlags: [] };
export const REPOSITORY_INTEGRATION_DEFAULTS: Pick<RepositoryIntegrationV1, "chosen"> = { chosen: true };

export const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
export const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-29T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
export const PLAN: LoopPlanViewV1 = {
  planId: "bugfix", planVersion: 1, chosenBy: "labels", chosenByLabel: "bug", amended: false, loopVersion: 0,
  inputs: { goal: "fix login", successCondition: "the login test passes", targetPaths: ["src/auth/**"], checks: ["npm test -- --run auth"], nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null },
  maxFiles: 25, hasDiscipline: true, ...LOOP_PLAN_DEFAULTS,
};
export const workItem = (over: Partial<WorkItemViewV1>): WorkItemViewV1 => ({
  ...WORK_ITEM_DEFAULTS, taskId: "a", status: "active", dependencyTaskIds: [], targetVersion: 1, configHash: "d".repeat(64), originalContractHash: "e".repeat(64),
  derivedContractHash: "f".repeat(64), currentRunId: null, pendingRunId: null, lineageRunIds: [], ...over,
});
export const run = (over: Partial<RunViewV1>): RunViewV1 => ({
  ...RUN_DEFAULTS, runId: "run-a", taskId: "a", estimateId: null, generation: 1, state: "running", phase: "work", claimOrdinal: 1, providerAttemptOrdinal: 1,
  profile: { profileId: "all", profileHash: "b".repeat(64) }, used: amount(10), remaining: amount(90), failureCode: null, evidenceIds: [], ...over,
});
export const view = (workItems: WorkItemViewV1[], runs: RunViewV1[] = []): GroupViewV1 => ({
  ...GROUP_VIEW_DEFAULTS, schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4,
  summary: { groupId: "g", repoId: "orca", state: "running", commandRevision: 6, projectionSeq: 4, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1, plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["done"] },
  proposal: { state: "confirmed", proposalVersion: 2, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: {
    estimator: { profileId: "all", profileHash: "b".repeat(64) }, worker: { profileId: "all", profileHash: "b".repeat(64) },
    handoff: { profileId: "all", profileHash: "b".repeat(64) }, goalReview: { profileId: "all", profileHash: "b".repeat(64) } }, executionSnapshotHash: "c".repeat(64) },
  ledger: { groupLimit: amount(9_000_000), used: amount(10), committedRemaining: amount(3_000_000), explicitUnallocatedReserve: amount(5_999_990), budgetDeficit: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, usageUnknown: false, unmeteredRuns: 0 },
  allocations: [], workItems, estimates: [], runs, checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
});
