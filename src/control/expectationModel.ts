import { z } from "zod";
import { flowBlockOf } from "../flow/groups.js";
import { ControlError } from "./errors.js";
import { isFollowupG } from "./modelVersion.js";
import { costReferenceFromHistory, costReferenceOf, repoTaskHistory, type CostReference, type RepoTaskHistory } from "./estimateHistory.js";
import { idSchema, safeInteger } from "./schema.js";
import type { ControlStore } from "./store.js";
import { isCriteriaReviewGroup } from "./systemDebugMark.js";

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

/** Criteria judges use the ceiling accounting model without the ordinary expectation and pause. */
export function taskExpectationsApply(group: unknown): boolean {
  return expectationModelApplies(group) && !isCriteriaReviewGroup(group);
}

/** The group's frozen cost reference (estimateHistory.ts costReferenceOf), read from its stored body. */
export function groupCostReference(store: ControlStore, groupId: string): CostReference | null {
  return expectationBaseOf(store, groupId).reference;
}

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S4): the reference a group is priced with by its
 * reads. While its proposal is editable nothing is frozen yet, so the reads preview what confirm would freeze now -- the
 * same bounded walk (`history`, when the caller already walked it) -- for an expectation-model group only, as confirm
 * freezes one only there. Otherwise `undefined`: the frozen reference, read with groupTaskExpectations' legacy rule -- also
 * for an editable group that already holds one (a reopened proposal), so the view, the card and a task's own expectation
 * (taskExpectation, which reads the body) give one figure (#740).
 */
export function previewCostReference(store: ControlStore, groupId: string, body: unknown, proposalState: unknown, history?: RepoTaskHistory): CostReference | null | undefined {
  if (proposalState !== "editable") return undefined;
  const stored = body as Record<string, unknown> | null;
  if (stored !== null && typeof stored === "object" && (Object.hasOwn(stored, "costReference") || Object.hasOwn(stored, "expectationFloorTokens"))) return undefined;
  return taskExpectationsApply(body) ? costReferenceFromHistory(history ?? repoTaskHistory(store, groupId)) : null;
}

/**
 * What a group's expectations rest on: its frozen reference, and whether it is a group confirmed before any reference was
 * kept (neither `costReference` nor `expectationFloorTokens`, but a confirmed proposal). Such a group had
 * max(1M, estimate) as each task's expectation; it keeps the 1M default for it, so a running task does not lose its pause
 * line (review S2). A group not yet confirmed is not one: its reference is frozen at confirm.
 */
type ExpectationBase = { reference: CostReference | null; legacyDefault: boolean };

export function storedExpectationBase(body: unknown, proposalState: () => unknown): ExpectationBase {
  const reference = costReferenceOf(body);
  const missing = body !== null && typeof body === "object" && !Object.hasOwn(body, "costReference") && !Object.hasOwn(body, "expectationFloorTokens");
  return { reference, legacyDefault: missing && proposalState() === "confirmed" };
}

function expectationBaseOf(store: ControlStore, groupId: string): ExpectationBase {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  let body: unknown;
  try { body = row === undefined ? null : JSON.parse(String(row.body)); } catch { body = null; }
  return storedExpectationBase(body, () => store.db.prepare("SELECT json_extract(body,'$.state') AS state FROM budget_proposals WHERE group_id=?").get(groupId)?.state);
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

export interface TaskExpectation { tokens: number; source: "intent" | "history" | "default" }

/**
 * Spec 2026-12-21-task-cost-reference-design.md D2 (#718; supersedes follow-up G §2.2's estimate-derived expectation): a
 * task's expectation is the amount a person set (unless it is a hard cap, which has none), else, when the group froze a
 * cost reference at confirm, that reference floored at 1M (#266), else none (no pause line, §2.5). The model estimate's
 * work tokens never reach it -- on the testers' and the dev machine's 17 tasks they carried no per-task signal -- and a
 * `model` or `complex-1m-default` intent is not a person's number. Frozen after confirm, so a pause line and a claim's
 * ceiling never move between decisions as peers finish.
 */
export function taskExpectation(store: ControlStore, groupId: string, work: { taskId: string | null }): TaskExpectation | null {
  return groupTaskExpectations(store, groupId, [work]).get(work) ?? null;
}

/** Tester #740: every listed task's expectation under taskExpectation's one rule, reading the group's reference once. */
export function groupTaskExpectations<W extends { taskId: string | null }>(store: ControlStore, groupId: string, works: readonly W[], known?: ExpectationBase): Map<W, TaskExpectation | null> {
  const out = new Map<W, TaskExpectation | null>();
  // A caller holding the proposal and group passes the full base, including the distinction between a legacy default
  // and an explicit null. Otherwise the base is read once, and only on first use.
  let base = known;
  for (const work of works) {
    const intent = tokenIntentOf(work);
    if (intent !== null && intent.hard) { out.set(work, null); continue; }
    if (intent !== null && (intent.provenance === "human" || intent.provenance === "system")) { out.set(work, { tokens: intent.tokens, source: "intent" }); continue; }
    if (work.taskId === null) { out.set(work, null); continue; }
    base ??= expectationBaseOf(store, groupId);
    out.set(work, base.reference !== null ? { tokens: Math.max(EXPECTATION_FLOOR_TOKENS, base.reference.tokens), source: "history" }
      : base.legacyDefault ? { tokens: EXPECTATION_FLOOR_TOKENS, source: "default" } : null);
  }
  return out;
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
