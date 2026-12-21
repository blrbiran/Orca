import { recordActivity } from "./activity.js";
import { expectationModelApplies, groupCostReference, groupTaskExpectations, hardCapOf } from "./expectationModel.js";
import { groupCostRuns } from "./runUsageView.js";
import { taskCosts } from "../shared/taskCost.js";
import { readWork, saveWork, type GroupRecord } from "./queries.js";
import type { ControlStore } from "./store.js";

/**
 * Tester follow-up G spec §2.4, as spec 2026-12-21-task-cost-reference-design.md D3 restates it (#718): the first time a
 * task costs more than expected, one `usage-over-expectation` row and a mark on the work item (`overExpectation`, the
 * Board's amber hint). Nothing stops. "More than expected" is past the task's expectation (the number its views show),
 * and, unless a person set that amount, also a token outlier under taskCost.ts's one rule (3x the finished peers' median,
 * else 3x the group's frozen history reference) -- the rule the Problems rows and `group brief` read, over the same runs
 * (groupCostRuns). A group with no reference (and the legacy 1M default) marks only a person's amount.
 * Only known usage counts: a task whose usage is unknown is not known to be over. A hard-capped task has no hint.
 * Call inside recordUsage's transaction, with the run being booked already saved.
 */
export function noteOverExpectation(store: ControlStore, group: GroupRecord, current: { runId: string; workItemId: string; taskId: string | null; phase?: string }, at: number): boolean {
  if (current.taskId === null || !expectationModelApplies(group)) return false;
  if (current.phase !== undefined && current.phase !== "work") return false;
  const work = readWork(store, group.groupId, current.workItemId) as unknown as Record<string, unknown> & { kind: string; taskId: string | null };
  if (work.kind !== "task" || work.overExpectation !== undefined || hardCapOf(work) !== null) return false;
  const reference = groupCostReference(store, group.groupId);
  const cost = taskCosts(groupCostRuns(store, group.groupId), at, reference).find((entry) => entry.taskId === current.taskId);
  if (cost === undefined || cost.tokens === null) return false;
  const expectation = groupTaskExpectations(store, group.groupId, [work], { reference, legacyDefault: false }).get(work) ?? null;
  // Past the expectation the task's views show (review S3: never "over" while its expected line reads under), and, unless
  // a person set that amount, also a token outlier -- so an ordinary spread past a small median is not marked.
  if (expectation === null || cost.tokens <= expectation.tokens) return false;
  if (expectation.source !== "intent" && !cost.reasons.includes("tokens-multiple")) return false;
  const over = expectation.tokens;
  work.overExpectation = { at, usedTokens: cost.tokens, expectationTokens: over };
  saveWork(store, group.groupId, work as never);
  recordActivity(store, { groupId: group.groupId, taskId: current.taskId, runId: current.runId, kind: "usage-over-expectation",
    body: { usedTokens: cost.tokens, expectationTokens: over, ratio: Math.round((cost.tokens / over) * 10) / 10 } });
  return true;
}
