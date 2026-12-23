import { ControlError } from "./errors.js";
import type { OutboxKind } from "./outboxKinds.js";

/**
 * N1 spec §5.1 (human ruling H6, B′): one ccloop single call, told apart by what it is for. Pure: no store, no I/O, so
 * the driver, dispatch, stop and recovery code can all ask it without import cycles.
 *
 * Drafter ruling DR1: a purpose is stored as `phase: "single-call"` with `purpose`. An estimate run kept its own encoding,
 * `phase: "estimate"` (run row, dispatch envelope, attempt evidence, proof artifacts); spec 2026-12-21-retire-estimate-
 * history-forecast-design.md retired that purpose, and migration 29 refuses while one is active, so such a run is history
 * only -- read by the run view and pruning, never driven, stopped or settled. No stored row is ever rewritten.
 */
// Flow engine spec §6.2: a flow run's calls on its parent group (a flow `clarify` step's call is `clarify`, told apart by its run row).
export const SINGLE_CALL_PURPOSES = ["clarify", "split", "flow-draft", "flow-review", "flow-ask", "rerun-proposal", "feedback-triage",
  // Quota rest probe spec 2026-11-06 §4 step 4: one small call on an installation whose rest ended (quotaProbeCall.ts).
  "quota-probe",
  // Tester follow-up G spec §10.1: the goal judge of a command-verified run that changed nothing (noChangeJudge.ts).
  "no-change-judge",
  // Tester follow-up G spec §3: the requirement review of a requirement group after its acceptance (requirementReview.ts).
  "requirement-review"] as const;
export type SingleCallPurpose = (typeof SINGLE_CALL_PURPOSES)[number];

export function isSingleCallPurpose(value: unknown): value is SingleCallPurpose {
  return typeof value === "string" && (SINGLE_CALL_PURPOSES as readonly string[]).includes(value);
}

/** The retired estimate has no authoritative estimate table; its retained run must identify itself. */
export function retiredEstimateIdentity(run: {
  phase?: unknown; taskId?: unknown; estimateId?: unknown; workItemId?: unknown; claimOrdinal?: unknown;
  handoffProfile?: unknown; executionProfile?: { workKind?: unknown } | null; grant?: { handoff?: unknown } | null;
}): boolean {
  if (run.phase !== "estimate" || run.taskId !== null || typeof run.estimateId !== "string" || run.estimateId.length === 0
    || run.estimateId !== run.workItemId || run.claimOrdinal !== null || run.handoffProfile !== null
    || run.executionProfile?.workKind !== "budget-estimate") return false;
  const handoff = run.grant?.handoff;
  return typeof handoff === "object" && handoff !== null && Object.keys(handoff).length === 4
    && ["tokens", "activeMs", "attempts", "sessions"].every(key => (handoff as Record<string, unknown>)[key] === 0);
}

/**
 * The purpose a run's single call serves; null for a run that is not a single call (work, handoff). A retired estimate's
 * run (phase `estimate`) has no purpose any more and is refused by name rather than read as a work run.
 */
export function singleCallPurposeOf(run: { phase?: unknown; purpose?: unknown }): SingleCallPurpose | null {
  if (run.phase === "estimate") throw new ControlError("recovery-blocked", "single-call-purpose-retired:estimate");
  if (run.phase !== "single-call") return null;
  if (!isSingleCallPurpose(run.purpose)) {
    throw new ControlError("recovery-blocked", `single-call-purpose-unknown:${String(run.purpose)}`);
  }
  return run.purpose;
}

/**
 * The outbox row a single call's claim writes and the driver reads back (DR4), keyed by its run (as a Web work run's
 * `work:<group>:<run>` is): a round or draft is attempted more than once under one work item (H7 retries, DR15
 * recovery-retry), and a row per work item let the next attempt overwrite it, so the earlier attempt's run stopped
 * reading as a single call and a restart's recovery blocked dispatch for every group (final review finding 1). (A retired
 * estimate's row, `estimate-claim`, was keyed by its work item; it stays in the outbox, read by nothing.)
 */
export function singleCallClaimRowOf(groupId: string, workItemId: string, runId: string): { id: string; kind: OutboxKind } {
  return { id: `single-call:${groupId}:${workItemId}:${runId}`, kind: "single-call-claim" };
}

/**
 * Spec 2026-10-27 single-call unknown usage (tester #62) §9 R1: the purposes a person can settle and the block reason each
 * one's driver step writes (its handler's usageUnknownReason, singleCallPurposes.ts -- a criterion keeps the two equal).
 * Flow calls are out of scope. Kept here, free of the purposes' modules, so the read model and recovery-retry can ask.
 */
export const SETTLEABLE_USAGE_UNKNOWN_REASONS: Readonly<Partial<Record<SingleCallPurpose, string>>> = Object.freeze({
  clarify: "requirement-usage-unknown", split: "requirement-usage-unknown",
});
/**
 * Flow call settlement spec 2026-11-01 (human ruling, session 43913afc): a flow call's block reason, whatever its purpose
 * (FLOW_CALL_HANDLER.usageUnknownReason; a flow `clarify` call names it too, its run carrying `flowCall`).
 */
export const FLOW_CALL_USAGE_UNKNOWN = "flow-call-usage-unknown";
export const SINGLE_CALL_SETTLE_ACKNOWLEDGE = "charge-remaining-grant";

/**
 * The block a person can settle: a requirement single call (never a flow call, whose run names `flowCall`)
 * blocked at C with a reason that is its purpose's usage-unknown reason, alone or followed by `:` and ccloop's failure
 * code. `failure` is that code; a reason without one (the call completed but its usage is unknown) is recorded as
 * `usage-unknown` (review S2).
 * Code review S1 (2026-10-28): `closed` -- a stop reached the blocked call first. terminaliseRun closed it (a `settled-*`
 * state, its block reason left on the drive record), interrupted its round or draft and released its grant, but
 * its usage stays unknown, so the group's flag stays set; it is settled by the same acknowledged retry, without `complete`.
 * ERRATUM (session 43913afc, flow call settlement spec 2026-11-01, human ruling 「同意顺序」): "never a flow call" above no
 * longer holds. A flow call (its run names `flowCall`, whatever its purpose) is settleable when its reason is
 * `flow-call-usage-unknown[:<failure>]`; a bare reason's failure is `flow-call-usage-unknown`, the name its kind is told.
 */
export function settleableSingleCallBlock(run: { phase?: unknown; purpose?: unknown; state?: unknown; flowCall?: unknown; unknown?: { work?: boolean; handoff?: boolean }; drive?: { blockedAt?: string | null; blockedReason?: string | null } }): { purpose: SingleCallPurpose; failure: string; closed: boolean } | null {
  const purpose = singleCallPurposeOf(run);
  if (purpose === null || run.drive?.blockedAt !== "C") return null;
  const closed = run.state !== "blocked";
  if (closed && !(typeof run.state === "string" && run.state.startsWith("settled-") && (run.unknown?.work === true || run.unknown?.handoff === true))) return null;
  const prefix = run.flowCall !== undefined ? FLOW_CALL_USAGE_UNKNOWN : SETTLEABLE_USAGE_UNKNOWN_REASONS[purpose];
  if (prefix === undefined) return null;
  const reason = run.drive.blockedReason ?? "";
  if (reason !== prefix && !reason.startsWith(`${prefix}:`)) return null;
  const bare = run.flowCall !== undefined ? FLOW_CALL_USAGE_UNKNOWN : "usage-unknown";
  return { purpose, failure: reason === prefix ? bare : reason.slice(prefix.length + 1), closed };
}
