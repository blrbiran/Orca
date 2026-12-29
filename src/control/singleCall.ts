import { recoveryRetryCommand } from "./driveRecord.js";
import { sha256Canonical } from "./canonicalJson.js";
import type { SingleCallRecoveryHintV1, SingleCallRecoveryV1 } from "./webProtocol.js";
import { ControlError } from "./errors.js";
import { amountSchema, budgetAmountSchema } from "./schema.js";
import { remainingBudget } from "./tokenPolicy.js";
import { dimensions } from "./budgetBalance.js";
import { decodeSingleCallUsageLowerBound } from "./usageSettlementSchema.js";
import type { Amount } from "./types.js";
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
 * Flow call settlement spec 2026-11-01 (human ruling, session 43913afc): a flow call's block reason, whatever its purpose
 * (FLOW_CALL_HANDLER.usageUnknownReason; a flow `clarify` call names it too, its run carrying `flowCall`).
 */
export const FLOW_CALL_USAGE_UNKNOWN = "flow-call-usage-unknown";
/**
 * The block reason each purpose's driver step writes for unknown usage. Total over the purposes (spec 2026-12-23 group dead
 * ends D3), so a new purpose cannot be left without a settlement; the handlers name their reason from here. Kept free of
 * the purposes' modules, so the read model and recovery-retry can ask.
 */
export const USAGE_UNKNOWN_REASONS: Readonly<Record<SingleCallPurpose, string>> = Object.freeze({
  clarify: "requirement-usage-unknown", split: "requirement-usage-unknown",
  "flow-draft": FLOW_CALL_USAGE_UNKNOWN, "flow-review": FLOW_CALL_USAGE_UNKNOWN, "flow-ask": FLOW_CALL_USAGE_UNKNOWN,
  "rerun-proposal": FLOW_CALL_USAGE_UNKNOWN, "feedback-triage": FLOW_CALL_USAGE_UNKNOWN,
  "quota-probe": "quota-probe-usage-unknown", "no-change-judge": "no-change-judge-usage-unknown", "requirement-review": "requirement-review-usage-unknown",
});
export const SINGLE_CALL_SETTLE_ACKNOWLEDGE = "charge-remaining-grant";

type SettleableRun = { phase?: unknown; purpose?: unknown; state?: unknown; flowCall?: unknown; unknown?: { work?: boolean; handoff?: boolean }; drive?: { blockedAt?: string | null; blockedReason?: string | null };
  grant?: { work?: unknown }; remaining?: { work?: unknown; handoff?: unknown }; cumulative?: { work?: unknown }; singleCallUsageLowerBound?: unknown };

// C-1 (2026-11-21): do not charge a large unknown remainder to a non-flow call without its owner's consent.
export const LARGE_SETTLEMENT_TOKENS = 250_000;
export const incrementalFloorCharge = (total: number, booked: number): number => Math.max(total - booked, 0);

/**
 * The one rule for which unknown usage a settlement may charge (spec 2026-12-23 group dead ends D3), from the run's facts:
 * a single call whose usage is unknown, and which is either
 * - blocked at C with its own purpose's usage-unknown reason, alone or followed by `:` and ccloop's failure code
 *   (`failure`; without one -- the call completed -- `usage-unknown`, or the flow reason itself for a flow call, the name
 *   its kind is told); or
 * - `closed` (code review S1, 2026-10-28): a stop settled it (`settled-*`), wherever it was. Its record is ended and its
 *   grant released, but its usage still holds the group's flag; it is charged only, never completed.
 * `reason` is the block reason it carries, or its purpose's own when a stop closed it before any block.
 */
export function settleableSingleCallBlock(run: SettleableRun): { purpose: SingleCallPurpose; failure: string; closed: boolean; reason: string } | null {
  const purpose = singleCallPurposeOf(run);
  if (purpose === null || (run.unknown?.work !== true && run.unknown?.handoff !== true)) return null;
  const prefix = run.flowCall !== undefined ? FLOW_CALL_USAGE_UNKNOWN : USAGE_UNKNOWN_REASONS[purpose];
  const bare = run.flowCall !== undefined ? FLOW_CALL_USAGE_UNKNOWN : "usage-unknown";
  const reason = run.drive?.blockedReason ?? null;
  if (typeof run.state === "string" && run.state.startsWith("settled-")) return { purpose, failure: bare, closed: true, reason: reason ?? prefix };
  if (run.state !== "blocked" || run.drive?.blockedAt !== "C" || reason === null || (reason !== prefix && !reason.startsWith(`${prefix}:`))) return null;
  return { purpose, failure: reason === prefix ? bare : reason.slice(prefix.length + 1), closed: false, reason };
}

type Option<T> = { charge: T; refusal: null } | { charge: null; refusal: string };
const available = <T>(charge: T) => ({ charge, refusal: null });
const unavailable = (refusal: string) => ({ charge: null, refusal });

type GrantCharge = { work: Amount; handoff: Amount; requiresOwner: boolean };
type FloorCharge = { total: number; additional: number };

/** Quote from the loaded run only. The command transaction still checks stop, ownership, and usage watermarks. */
export function singleCallSettlementQuote(run: SettleableRun) {
  const block = settleableSingleCallBlock(run);
  if (block === null) return null;
  const { evidence, invalid } = decodeSingleCallUsageLowerBound(run.singleCallUsageLowerBound);
  const work = budgetAmountSchema.safeParse(run.remaining?.work);
  const handoff = amountSchema.safeParse(run.remaining?.handoff);
  const original = budgetAmountSchema.safeParse(run.grant?.work);
  const booked = amountSchema.safeParse(run.cumulative?.work);
  const remaining = work.success && work.data.tokens !== null ? { ...work.data, tokens: work.data.tokens } : null;
  const expected = original.success && booked.success ? remainingBudget(original.data, booked.data) : null;
  const validRemainder = remaining !== null && expected !== null && dimensions.every(dimension => expected[dimension] === remaining[dimension]);
  const workOnly = handoff.success && dimensions.every(dimension => handoff.data[dimension] === 0);
  const remainderRefusal = work.success && work.data.tokens === null && original.success && original.data.tokens === null && workOnly
    ? "unlimited-remainder" : "remaining-grant-invalid";
  const flow = run.flowCall !== undefined;
  const grant: Option<GrantCharge> = validRemainder && workOnly
    ? available({ work: remaining, handoff: handoff.data, requiresOwner: !flow && remaining.tokens > LARGE_SETTLEMENT_TOKENS })
    : unavailable(remainderRefusal);
  const floor: Option<FloorCharge> = invalid ? unavailable("observed-floor-invalid")
    : flow ? unavailable("flow-call")
    : !validRemainder || !workOnly ? unavailable(remainderRefusal)
    : evidence === null || !booked.success ? unavailable("observed-floor-unknown")
    : available({ total: evidence.tokens, additional: incrementalFloorCharge(evidence.tokens, booked.data.tokens) });
  return { block, evidence, grant, floor };
}

type SettlementQuote = NonNullable<ReturnType<typeof singleCallSettlementQuote>>;
export type SingleCallQuoteRun = SettleableRun & { runId: string; groupId: string; workItemId: string; generation: number; providerAttemptOrdinal: number; highWater: number; endedAt?: number };

export function matchesSingleCallRecoveryRow(run: Pick<SingleCallQuoteRun, "runId" | "groupId" | "workItemId" | "generation" | "state">,
  row: { work_item_id: unknown; active: unknown; generation: unknown }, groupId: string, runId: string): boolean {
  return run.runId === runId && run.groupId === groupId && run.workItemId === row.work_item_id && run.generation === row.generation
    && (run.state === "blocked") === (row.active === 1);
}

/** Equality witness only. The command still checks authority, blockers and the selected amount in its transaction. */
export function singleCallQuoteWitness(run: SingleCallQuoteRun, quote: SettlementQuote, method: "observed-floor" | "remaining-grant", charge: FloorCharge | GrantCharge): string {
  return sha256Canonical({ schema: "orca-single-call-quote-v1", runId: run.runId, groupId: run.groupId, workItemId: run.workItemId,
    generation: run.generation, attempt: run.providerAttemptOrdinal, highWater: run.highWater, unknown: run.unknown ?? null,
    state: run.state, blockedAt: run.drive?.blockedAt ?? null, block: quote.block, endedAt: run.endedAt ?? null,
    evidence: quote.evidence, floorRefusal: quote.floor.refusal, method, charge });
}

/** An accounting block is never rendered as an ordinary retry, including inconsistent stored evidence. */
export function singleCallRecoveryHint(run: SettleableRun & { runId: string }): SingleCallRecoveryHintV1 | null {
  if (run.phase !== "single-call" || run.flowCall !== undefined) return null;
  const { runId } = run;
  if (!isSingleCallPurpose(run.purpose)) return { kind: "unavailable", runId, refusal: "run-detail-unavailable" };
  if (settleableSingleCallBlock(run) !== null) return { kind: "accounting", runId };
  if (run.state !== "blocked") return null;
  const reason = run.drive?.blockedReason;
  // A run whose usage has since been proved can keep the old block reason until the ordinary retry clears it.
  return typeof reason === "string" && reason.length > 0 && run.unknown?.work === false && run.unknown.handoff === false
    ? { kind: "retry", runId } : { kind: "unavailable", runId, refusal: "run-detail-unavailable" };
}

export function singleCallRecoveryDecision(run: SingleCallQuoteRun, stopped: boolean, usagePending: boolean): SingleCallRecoveryV1 | null {
  const hint = singleCallRecoveryHint(run);
  if (hint?.kind !== "accounting") return hint;
  const { runId } = run;
  const quote = singleCallSettlementQuote(run);
  if (quote === null) return { kind: "unavailable", runId, refusal: "run-detail-unavailable" };
  if (usagePending) return { kind: "unavailable", runId, refusal: "run-usage-pending" };
  const held = !quote.block.closed && stopped;
  const { grant, floor } = quote;
  return { kind: "accounting", runId, closed: quote.block.closed, observedTotal: quote.evidence?.tokens ?? null,
    grant: held || grant.charge === null ? null : { tokens: grant.charge.work.tokens, witness: singleCallQuoteWitness(run, quote, "remaining-grant", grant.charge) },
    floor: held || floor.charge === null ? null : { ...floor.charge, witness: singleCallQuoteWitness(run, quote, "observed-floor", floor.charge) },
    ...(floor.refusal === "observed-floor-invalid" ? { floorInvalid: true } : {}),
    refusal: held ? "stop-mode-conflict" : floor.charge === null ? grant.refusal : null };
}

export function settlementRetryCommand(runId: string, acknowledge: typeof SINGLE_CALL_SETTLE_ACKNOWLEDGE | "charge-observed-floor", owner = false): string {
  return `${recoveryRetryCommand(runId)} --acknowledge ${acknowledge}${owner ? " --as-person" : ""}`;
}

/** The command that moves a blocked or closed run on: never present a plain retry for a known accounting block. */
export function singleCallRetryAdvice(run: SettleableRun, runId: string): { next: string; note?: string } {
  const quote = singleCallSettlementQuote(run);
  if (quote === null) return { next: recoveryRetryCommand(runId) };
  const floor = quote.floor.charge;
  if (floor !== null) return {
    next: settlementRetryCommand(runId, "charge-observed-floor"),
    note: `book ${floor.additional} additional tokens at the observed floor (${floor.total} tokens total; approximate)`,
  };
  const invalid = quote.floor.refusal === "observed-floor-invalid" ? "; the persisted observed-floor evidence is invalid" : "";
  const grant = quote.grant.charge;
  if (grant !== null) return {
    next: settlementRetryCommand(runId, SINGLE_CALL_SETTLE_ACKNOWLEDGE, grant.requiresOwner),
    note: `book ${grant.work.tokens} tokens from the remaining grant${grant.requiresOwner ? "; an owner must confirm" : ""}${invalid}`,
  };
  return { next: `orca run show ${runId}`, note: `no finite charge could be quoted from this run${invalid}` };
}

export function runRetryCommand(run: SettleableRun, runId: string): string {
  return singleCallRetryAdvice(run, runId).next;
}
