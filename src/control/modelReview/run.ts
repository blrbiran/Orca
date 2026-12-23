import { resolveSelection, type PartialSelection } from "../agentSelection.js";
import { readAgentPreferences } from "../agentPreferences.js";
import { selectionOperatorOf } from "../autoConfirm.js";
import { ControlError } from "../errors.js";
import { readConfirmedReconcileSlot, readConfirmedTaskExecution } from "../executionSnapshot.js";
import { ORCHESTRATION_ACTOR } from "../orchestration.js";
import type { ModelReviewAdmission } from "../systemDebugMark.js";
import { isGroupArchived } from "../archivedMark.js";
import type { RangeGroup } from "../checks/range.js";
import { listFlaggedDecisions } from "../flaggedDecisions.js";
import { readArchivedPlan, readBudgetProposal } from "../queries.js";
import type { ControlStore } from "../store.js";
import { taskContractSchema } from "../../scheduler/planFile.js";
import { intersect } from "../../scheduler/pathTrie.js";
import { normalizeClaim } from "../../scheduler/writeSet.js";
import type { ReviewInputs } from "./inputs.js";
import { REVIEW_WRITE_SET } from "./plan.js";

/**
 * Checks spec 2026-10-22 §6.1-§6.5: what code decides around a model review's run (Rule 5) -- whose profiles confirm it,
 * whether the repository's own denylist allows its findings file, what it is given to read, and which one end its group
 * reached. The model only finds; every rule here is code.
 */

const groupBody = (store: ControlStore, groupId: string): Record<string, unknown> | null => {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) return null;
  try { return JSON.parse(String(row.body)) as Record<string, unknown>; } catch { return null; }
};

/**
 * §6.1: the newest confirmed group of the repository by confirm time (its orchestration row), not archived; system
 * groups only when no other exists. Among `among` only, when given (a finding's involved groups).
 */
export function newestConfirmedGroup(store: ControlStore, repoId: string, among?: readonly string[]): string | null {
  const rows = store.db.prepare("SELECT g.id AS id, g.body AS body, o.body AS orchestration FROM groups g JOIN group_orchestration o ON o.group_id=g.id ORDER BY g.rowid").all();
  const confirmed: Array<{ id: string; at: number; system: boolean }> = [];
  for (const row of rows) {
    const id = String(row.id);
    if (among !== undefined && !among.includes(id)) continue;
    let body: Record<string, unknown>, at: number;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; at = Number((JSON.parse(String(row.orchestration)) as { confirmedAt?: unknown }).confirmedAt); } catch { continue; }
    if ((body.plan as { repoId?: unknown } | undefined)?.repoId !== repoId || isGroupArchived(store, id) || !Number.isFinite(at)) continue;
    try { if (readBudgetProposal(store, id).state !== "confirmed") continue; } catch { continue; }
    confirmed.push({ id, at, system: Object.hasOwn(body, "systemDebug") || Object.hasOwn(body, "debug") });
  }
  const pick = (list: typeof confirmed) => list.reduce<(typeof confirmed)[number] | null>((best, entry) => best === null || entry.at >= best.at ? entry : best, null)?.id ?? null;
  return pick(confirmed.filter((entry) => !entry.system)) ?? pick(confirmed);
}

/** The actor on the newest successful confirmation. Failed commands do not own preferences. */
function confirmingOperator(store: ControlStore, profileGroupId: string): string | null {
  for (const row of store.db.prepare("SELECT result FROM commands WHERE group_id=? AND verb='confirm' ORDER BY rowid DESC").iterate(profileGroupId)) {
    let result: { actorId?: unknown; error?: unknown };
    try { result = JSON.parse(String(row.result)) as typeof result; } catch { continue; }
    if (result.error === undefined && typeof result.actorId === "string") return result.actorId;
  }
  return null;
}

// A finding's fix may still use this as its plan's agent when none of its involved groups has a worker.
export function reviewAgentOf(store: ControlStore, profileGroupId: string): PartialSelection | undefined {
  const actor = confirmingOperator(store, profileGroupId);
  if (actor === null) return undefined;
  try {
    const prefs = readAgentPreferences(store, actor).preferences;
    return prefs.review ?? (prefs.defaultAgent === undefined ? undefined : { agent: prefs.defaultAgent });
  } catch { return undefined; }
}

/** Freeze the profile source and the layers that selected the model before any review input I/O. */
export function modelReviewAdmission(store: ControlStore, profileGroupId: string): ModelReviewAdmission {
  const { state, profiles, budgetMode, contextPolicy } = readBudgetProposal(store, profileGroupId);
  if (state !== "confirmed" || profiles === null || budgetMode === null) throw new ControlError("group-state-invalid", "review-source-not-confirmed");
  const source = groupBody(store, profileGroupId)!;
  const confirmer = confirmingOperator(store, profileGroupId);
  const operatorId = confirmer !== null && confirmer !== ORCHESTRATION_ACTOR ? confirmer : selectionOperatorOf(store, source);
  const base = { profileGroupId, operatorId, profiles, budgetMode, contextPolicy };
  const prefs = operatorId === null ? undefined : readAgentPreferences(store, operatorId).preferences;
  const review = prefs?.review;
  const explicitReview = review !== undefined && Object.values(review).some((value) => value !== undefined);
  if (prefs !== undefined && (explicitReview || prefs.defaultAgent !== undefined)) {
    const defaultLayer = prefs.defaultAgent === undefined ? {} : { agent: prefs.defaultAgent };
    // A review slot that names only a model inherits the operator's installation. With no named
    // installation it is an explicit unselected slot, and must not open permission to choose another model.
    const partial = review?.agent === undefined && prefs.defaultAgent === undefined ? review! : resolveSelection([
      { name: "operator", partial: defaultLayer }, { name: "group-plan", partial: review ?? {} },
    ], prefs.perAgent).partial;
    return { ...base, choice: { kind: explicitReview ? "review" : "default", partial } };
  }

  let reconcile: PartialSelection | undefined;
  try { reconcile = readConfirmedReconcileSlot(store, profileGroupId).selection; } catch (error) {
    if (!(error instanceof ControlError)) throw error;
  }
  const taskId = readArchivedPlan(store, profileGroupId).plan.tasks.map((task) => task.taskId).sort()[0];
  let worker: ModelReviewAdmission["workerFallback"];
  if (taskId !== undefined) {
    try { worker = { kind: "worker", taskId, partial: readConfirmedTaskExecution(store, profileGroupId, taskId).agent.agent }; } catch (error) {
      if (!(error instanceof ControlError)) throw error;
    }
  }
  if (reconcile === undefined) return { ...base, choice: worker ?? null };
  return { ...base, choice: { kind: "reconcile", partial: reconcile }, ...(worker === undefined ? {} : { workerFallback: worker }) };
}

/** §6.5: a finding's fix runs where its newest involved group's work ran (a frozen task agent), as other system debug groups. */
export function groupWorkerAgent(store: ControlStore, groupId: string): PartialSelection | undefined {
  for (const row of store.db.prepare("SELECT body FROM work_items WHERE group_id=? ORDER BY rowid").all(groupId)) {
    const agent = (JSON.parse(String(row.body)) as { agent?: { agent?: unknown; model?: unknown } }).agent;
    if (typeof agent?.agent === "string" && typeof agent.model === "string") return { agent: agent.agent, model: agent.model };
  }
  return undefined;
}

type Contract = ReturnType<typeof taskContractSchema.parse>;
const contractsOf = (store: ControlStore, groupId: string): Contract[] => {
  try { return readArchivedPlan(store, groupId).plan.tasks.map((task) => taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson))); } catch { return []; }
};

/** §6.1 step 1 (Rule 16): the union of the range groups' contract denylists. */
export function rangeDenylist(store: ControlStore, groups: readonly RangeGroup[]): string[] {
  return [...new Set(groups.flatMap((group) => contractsOf(store, group.groupId).flatMap((contract) => contract.safetyPolicy.denylistPaths)))].sort();
}

/** Whether the review's write set meets the denylist (any overlap denies). */
export function reviewPathDenied(denylist: readonly string[]): boolean {
  if (denylist.length === 0) return false;
  return intersect(REVIEW_WRITE_SET.map(normalizeClaim), denylist.map(normalizeClaim)).length > 0;
}

/** §6.2 items 2-4, by code from the store (bounded later by the head rule in writeReviewInputs). */
export function reviewInputsOf(store: ControlStore, range: { target: string; from: string; to: string }, groups: readonly RangeGroup[], diffStat: (group: RangeGroup) => string, instruction: string): ReviewInputs {
  const requirements: Record<string, string> = {}, decisions: Record<string, unknown[]> = {};
  const conflicts: unknown[] = [];
  for (const group of groups) {
    const body = groupBody(store, group.groupId);
    const requirement = (body?.requirement as { document?: unknown } | undefined)?.document;
    requirements[group.groupId] = typeof requirement === "string" ? requirement
      : [`goal: ${String(body?.goal ?? "")}`, ...contractsOf(store, group.groupId).map((contract) => `task ${contract.objective.taskId}: ${contract.objective.goal}`)].join("\n");
    const flags = listFlaggedDecisions(store, group.groupId);
    // The decision ledger lines themselves landed with the group (`.decisions/**` at the head); the flags are Orca's.
    decisions[group.groupId] = flags.filter((flag) => flag.source !== "integration-conflict" && flag.source !== "reconcile").map((flag) => ({ id: flag.decisionId, source: flag.source, state: flag.state, reason: flag.reason, evidence: flag.evidence }));
    for (const flag of flags) if (flag.source === "integration-conflict" || flag.source === "reconcile") conflicts.push({ groupId: group.groupId, id: flag.decisionId, source: flag.source, reason: flag.reason, evidence: flag.evidence });
  }
  return {
    range: { ...range, groups: groups.map((group) => ({ groupId: group.groupId, goal: String(groupBody(store, group.groupId)?.goal ?? ""), integratedCommit: group.integratedCommit, paths: group.paths, diffStat: diffStat(group) })) },
    requirements, decisions, conflicts, instruction,
  };
}

/** A run's drive facts the end mapping reads (driveRecord.ts). */
export interface ReviewRunFacts {
  state: string; outcome: string | null; blockedReason: string | null; landedCommit: string | null; base: string | null;
  failureCause: string | null; budgetSnapshot: { attemptsRemaining: number; timeRemainingMs: number; tokenBudgetRemaining: number | null } | null;
}

/**
 * §6.1: a run that ended without success, to exactly one errored detail. A terminal whose snapshot shows nothing left of
 * a dimension is `budget: <dimension>` (the outcome `exhausted` alone is not enough); `blocked_waiting_human` is its own;
 * an attempt Orca refused for writing outside its write set is `not-read-only`; any other is `run-failed:<cause|outcome>`.
 */
export function failedRunDetail(run: ReviewRunFacts): string {
  if (run.blockedReason?.startsWith("out-of-bounds:") === true) return "not-read-only";
  const snapshot = run.budgetSnapshot;
  if (snapshot !== null) {
    if (snapshot.tokenBudgetRemaining === 0) return "budget: tokens";
    if (snapshot.attemptsRemaining === 0) return "budget: attempts";
    if (snapshot.timeRemainingMs === 0) return "budget: time";
  }
  if (run.outcome === "blocked_waiting_human") return "blocked-waiting-human";
  return `run-failed:${run.failureCause ?? run.outcome ?? run.blockedReason ?? "unknown"}`;
}
