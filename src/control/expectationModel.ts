import { z } from "zod";
import { flowBlockOf } from "../flow/groups.js";
import { ControlError } from "./errors.js";
import { isFollowupG } from "./modelVersion.js";
import { effectivePlanCanonicalJson, estimateIsStale, readArchivedPlan, readEstimateRecord } from "./queries.js";
import { idSchema, safeInteger } from "./schema.js";
import type { ControlStore } from "./store.js";

/**
 * Tester follow-up G spec §2 (budget) and §10.3: in a group created under the follow-up G model, a task's token amount
 * is an expectation, the group's token limit is the one hard line, and a person may make one task's amount a hard cap
 * with a separate switch. A flow run's hidden child keeps the rules it had (plan D5: its run pool is a separate design).
 */
export const EXPECTATION_FLOOR_TOKENS = 1_000_000;
/** Spec §2.5: the pause line is this many times the expectation (bounded by half the group limit in a finite group). */
export const PAUSE_LINE_MULTIPLE = 10;

export function expectationModelApplies(group: unknown): boolean {
  return isFollowupG(group) && flowBlockOf(group)?.role !== "child";
}

/**
 * #224/#266: the floor an estimate-derived expectation uses. Confirmation stores the repository's historical median task
 * spend on the group when it is higher than the 1M floor (repoTaskHistory, computed once there), so an estimate that is an
 * order of magnitude below what this repository's tasks actually cost does not become the pause line's only basis. A
 * person's token intent is not floored by history: that is their number.
 */
export function expectationFloorOf(store: ControlStore, groupId: string): number {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) return EXPECTATION_FLOOR_TOKENS;
  let value: unknown;
  try { value = (JSON.parse(String(row.body)) as { expectationFloorTokens?: unknown }).expectationFloorTokens; } catch { return EXPECTATION_FLOOR_TOKENS; }
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? Math.max(EXPECTATION_FLOOR_TOKENS, value) : EXPECTATION_FLOOR_TOKENS;
}

export const tokenIntentSchema = z.object({
  tokens: safeInteger.positive(),
  hard: z.boolean(),
  provenance: z.enum(["complex-1m-default", "model", "human", "system"]),
  estimateId: idSchema.nullable(),
}).strict();
export type TokenIntent = z.infer<typeof tokenIntentSchema>;

/**
 * Spec §2.2 / §10.3: what a task-work token amount becomes in an expectation-model group. Null clears it. Without the hard
 * switch it is an expectation, floored at 1M (#266); with it, a cap of exactly the value (no floor, no pause line).
 */
export function writeTokenIntent(value: number | null, hard: boolean, source: { provenance: TokenIntent["provenance"]; estimateId: string | null }): TokenIntent | null {
  if (value === null) {
    if (hard) throw new ControlError("hard-cap-needs-tokens");
    return null;
  }
  if (hard && value <= 0) throw new ControlError("hard-cap-needs-tokens");
  return { tokens: hard ? value : Math.max(EXPECTATION_FLOOR_TOKENS, value), hard, provenance: source.provenance, estimateId: source.estimateId };
}

/** The intent stored on a task's work item body, or null. A body that does not parse is refused by name. */
export function tokenIntentOf(work: unknown): TokenIntent | null {
  const raw = (work as { tokenIntent?: unknown } | null)?.tokenIntent;
  if (raw === undefined || raw === null) return null;
  const parsed = tokenIntentSchema.safeParse(raw);
  if (!parsed.success) throw new ControlError("recovery-blocked", "token-intent-invalid");
  return parsed.data;
}

/** A person's hard cap for the task (§10.3), or null. */
export function hardCapOf(work: unknown): number | null {
  const intent = tokenIntentOf(work);
  return intent !== null && intent.hard ? intent.tokens : null;
}

export interface TaskExpectation { tokens: number; estimateId: string | null; source: "intent" | "estimate" }

/**
 * Spec §2.2: a task's expectation -- the amount a person set (unless it is a hard cap, which has none), else the task's
 * work tokens in the newest ready estimate for the group's plan, floored at the group's floor (at least 1M). A stale
 * estimate is no expectation (§2.5: "a task with no (or a stale) expectation has no pause line").
 */
export function taskExpectation(store: ControlStore, groupId: string, work: { taskId: string | null }): TaskExpectation | null {
  return groupTaskExpectations(store, groupId, [work]).get(work) ?? null;
}

/**
 * Tester #740: every listed task's expectation under taskExpectation's one rule, reading the plan, the ready estimates
 * and the floor at most once for the group -- the card, group show and the alerts used to compute three different values
 * (raw sum, a constant floor, the group's floor). Keyed by the work object passed in. `stale: "mark"` is for a view: a
 * stale estimate still yields its (floored) value, marked `stale`, where the alerts (`"skip"`) see no expectation.
 * `"unchecked"` (with `planHash`) is for the polled summary card: staleness and the archived plan need a record read per
 * task, so the card takes the newest ready estimate for the plan hash it holds; the floor and the intent rule are the same.
 */
export function groupTaskExpectations<W extends { taskId: string | null }>(store: ControlStore, groupId: string, works: readonly W[], options: { stale: "skip" | "mark" | "unchecked"; planHash?: string } = { stale: "skip" }): Map<W, (TaskExpectation & { stale?: true }) | null> {
  const out = new Map<W, (TaskExpectation & { stale?: true }) | null>();
  let ready: Array<{ estimateId: string; stale: boolean; tokens: ReadonlyMap<string, number> }> | null = null;
  let floor: number | null = null;
  for (const work of works) {
    const intent = tokenIntentOf(work);
    if (intent !== null) { out.set(work, intent.hard ? null : { tokens: intent.tokens, estimateId: intent.estimateId, source: "intent" }); continue; }
    if (work.taskId === null) { out.set(work, null); continue; }
    ready ??= readyEstimatesNewestFirst(store, groupId, options.stale !== "unchecked", options.planHash);
    const hit = ready.find((estimate) => (options.stale === "mark" || !estimate.stale) && estimate.tokens.has(work.taskId!));
    if (hit === undefined) { out.set(work, null); continue; }
    floor ??= expectationFloorOf(store, groupId);
    out.set(work, { tokens: Math.max(floor, hit.tokens.get(work.taskId)!), estimateId: hit.estimateId, source: "estimate", ...(hit.stale ? { stale: true as const } : {}) });
  }
  return out;
}

/** The group's ready estimates for its current plan, newest version first, each with its staleness and task work tokens. */
function readyEstimatesNewestFirst(store: ControlStore, groupId: string, checkStale: boolean, knownPlanHash?: string): Array<{ estimateId: string; stale: boolean; tokens: ReadonlyMap<string, number> }> {
  // The polled card passes the plan hash it already holds: reading the archived plan verifies every task contract (one
  // record read per task), which the poll path must not do.
  const planHash = knownPlanHash ?? readArchivedPlan(store, groupId).planHash;
  let current: string | null = null;
  const ready: Array<{ estimateId: string; version: number; stale: boolean; tokens: ReadonlyMap<string, number> }> = [];
  for (const row of store.db.prepare("SELECT id FROM estimates WHERE group_id=? AND state='ready'").all(groupId)) {
    const estimate = readEstimateRecord(store, groupId, String(row.id));
    if (estimate.output === null || estimate.output.planHash !== planHash) continue;
    if (checkStale) current ??= effectivePlanCanonicalJson(store, groupId);
    ready.push({ estimateId: estimate.estimateId, version: estimate.estimateVersion, stale: checkStale && estimateIsStale(estimate, current!), tokens: new Map(estimate.output.tasks.map((task) => [task.taskId, task.work.tokens] as const)) });
  }
  return ready.sort((a, b) => b.version - a.version);
}

/**
 * Spec §2.5, the formula the spec left to the builder (plan O5). `multiple` is 1 until the first "continue"; the k-th line
 * (k > 1) is decided when the task had used `taskUsedAtDecision` and the group `groupUsedAtDecision`:
 * - k = 1: L === null ? 10E : min(10E, floor(L / 2));
 * - k > 1: L === null ? 10kE : min(10kE, u + floor(max(0, L - G) / 2)).
 * In words: each continue moves the line to the next multiple of 10x the expectation, but never lets the task take more
 * than half of what the group had left when the person decided.
 * Tester #300 (follow-up J, human: 「无限制组不要暂停线」): a group with no token limit has no pause line at all (null);
 * the L === null branches above are no longer reached through here.
 */
export function pauseLineFor(input: { expectationTokens: number; multiple: number; groupLimitTokens: number | null; taskUsedAtDecision: number; groupUsedAtDecision: number }): number | null {
  const { expectationTokens: e, multiple: k, groupLimitTokens: l } = input;
  if (l === null) return null;
  const line = PAUSE_LINE_MULTIPLE * k * e;
  if (k <= 1) return Math.min(line, Math.floor(l / 2));
  return Math.min(line, input.taskUsedAtDecision + Math.floor(Math.max(0, l - input.groupUsedAtDecision) / 2));
}
