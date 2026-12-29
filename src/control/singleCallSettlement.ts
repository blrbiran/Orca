import { readRun, saveRun, syncWebBudget, type RunRecord } from "./budget.js";
import { recordActivity } from "./activity.js";
import { commandClientFor, settlingPrincipalFor } from "./commandClient.js";
import { zero } from "./commands.js";
import { queueRequirementCall } from "./requirementRecords.js";
import { singleCallCommitTerminal } from "./driverHandoff.js";
import { resumeBlockedDriverRun, type DriveRecord } from "./driveRecord.js";
import { ControlError } from "./errors.js";
import { readGroup, saveGroup } from "./queries.js";
import { interruptRequirementCall, requirementCallTargetMoved } from "./requirementCalls.js";
import type { Amount } from "./types.js";
import { chargeRunRemainder } from "./settleUnknownUsage.js";
import { bookCallFloor } from "./approximateUsage.js";
import { singleCallQuoteWitness, singleCallSettlementQuote } from "./singleCall.js";
import { singleCallHandler, type SingleCallRunRow } from "./singleCallPurposes.js";
import { readStopIntent, type SettleSingleCallUsage } from "./stopIntent.js";
import { isFlowCallRun } from "../flow/calls.js";
import { singleCallSettlementSchema, type SingleCallSettlement } from "./usageSettlementSchema.js";
import type { ControlStore } from "./store.js";

/**
 * Spec 2026-10-27 single-call unknown usage (tester #62), §9 R1-R4: a single call the driver blocked at C because its
 * usage is unknown (stepCSingleCall, `<usageUnknownReason>[:<failure>]`) is settled by the person through the run-scoped
 * recovery-retry with `acknowledge: "charge-remaining-grant"`: the call's remaining grant is charged (D2, never a silent
 * zero, D1), the group's usage-unknown flag is recomputed (R3), and the call is completed as failed by its purpose's own
 * core -- so its purpose's retry rule applies -- or interrupted when its round or draft moved on (R2).
 * Every purpose, by one predicate (settleableSingleCallBlock; spec 2026-12-23 group dead ends D3). (The estimate's
 * settlement left with the estimate, spec 2026-12-21 D1.)
 * ERRATUM (session 43913afc, flow call settlement spec 2026-11-01 §3, human ruling 「同意顺序」): flow calls are now in scope.
 * Their target is the execution (or plan, or feedback intake) that asked: the flow handler's own core drops a result the
 * target no longer waits on, so a flow call is never "moved" here; one a stop closed is charged only, with no wake.
 */

type SingleCallRun = RunRecord & SingleCallRunRow & { providerAttemptOrdinal: number; purpose?: string; drive?: DriveRecord; singleCallUsageLowerBound?: { tokens: number }; singleCallSettlement?: SingleCallSettlement };

/**
 * C-1 (human ruling 2026-11-21): a socket agent may settle a small unknown remainder, but charging a whole requirement
 * call's grant is a person's act. One failed clarify/split call otherwise consumes 1M tokens of the group's budget with no
 * output (the A3 dogfood run lost its whole 2M limit to two such charges). The person can still charge it, or charge the
 * observed floor when ccloop reported one.
 */

/**
 * The settlement, inside recovery-retry's transaction (stopIntent.ts retryRun). `evaluation` is what the purpose's
 * `evaluate` answered before the transaction for a failed call (rawOutput null), as the driver computes it (R2, review
 * S2); a purpose without `evaluate` gets null. A refusal throws, and the command's transaction rolls everything back.
 */
export function settleSingleCallUsageInTransaction(
  store: ControlStore, input: Parameters<SettleSingleCallUsage>[1],
): void {
  // Tester follow-up F §2 (#116, ledger C3): `charge-observed-floor` charges the call's observed floor instead of its grant.
  const observed = input.acknowledge === "charge-observed-floor";
  const run = readRun(store, input.runId) as SingleCallRun;
  const quote = singleCallSettlementQuote(run);
  if (quote === null || run.groupId !== input.groupId || run.runId !== input.runId) throw new ControlError("run-usage-not-settleable", "not-single-call-usage-unknown");
  const { block } = quote;
  // As settle-unknown-usage: an authenticated owner on the Web (the route refuses anyone else first, humanOnly.ts), or --
  // tester #103, the recovery CLI -- an owner's person token on the socket. Tester follow-up E §8: charging the grant is
  // also a socket agent's without a token (`recovery-retry.acknowledge` is open-tier), booked to the agent; never a run
  // Orca dispatched.
  const principal = settlingPrincipalFor(input.commandId, observed ? "charge-observed-floor" : "charge-remaining-grant");
  if (principal === null) throw new ControlError("run-usage-not-settleable", "owner-required");
  const group = readGroup(store, run.groupId);
  // A stop owns the group's calls in flight: it closes them (terminaliseRun) and the call is settled after (code review
  // S1). One it already closed is no longer the stop's.
  if (!block.closed && (group.stopped || readStopIntent(store, run.groupId) !== null)) throw new ControlError("stop-mode-conflict");
  if (store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(run.runId, run.highWater)) throw new ControlError("run-usage-pending");
  if (!run.unknown.work && !run.unknown.handoff) throw new ControlError("run-usage-not-unknown");
  const { failure } = block, handler = singleCallHandler(block.purpose);
  // A requirement's own call: its round or draft may have moved on.
  const flow = isFlowCallRun(run), requirement = !flow && (block.purpose === "clarify" || block.purpose === "split");
  if (flow && commandClientFor(input.commandId) === "web") {
    const identity = (run as { flowCall?: { flowRunId?: unknown; stepKey?: unknown; seq?: unknown } | null }).flowCall;
    const owner = typeof identity?.flowRunId === "string" && typeof identity.stepKey === "string" && Number.isSafeInteger(identity.seq)
      ? store.db.prepare("SELECT group_id FROM flow_runs WHERE id=?").get(identity.flowRunId) : undefined;
    if (owner?.group_id !== run.groupId) throw new ControlError("run-usage-not-settleable", "flow-call-identity-invalid");
  }
  const option = observed ? { method: "observed-floor" as const, ...quote.floor } : { method: "remaining-grant" as const, ...quote.grant };
  const { quoteWitness } = input;
  if (option.charge === null) throw new ControlError("run-usage-not-settleable", quoteWitness === undefined ? option.refusal : "quote-stale");
  if (option.method === "remaining-grant" && option.charge.requiresOwner && principal.startsWith("agent:")) {
    throw new ControlError("run-usage-not-settleable", `large-charge-needs-person:${option.charge.work.tokens}`);
  }
  if (quoteWitness === undefined) {
    if (!flow && commandClientFor(input.commandId) === "web") throw new ControlError("run-usage-not-settleable", "quote-required");
  } else if (quoteWitness !== singleCallQuoteWitness(run, quote, option.method, option.charge)) {
    throw new ControlError("run-usage-not-settleable", "quote-stale");
  }
  if (!block.closed && handler.evaluate !== undefined && input.evaluation === undefined) throw new ControlError("run-usage-not-settleable", "evaluation-missing");
  const moved = !block.closed && requirement && requirementCallTargetMoved(store, run);
  let charged: Amount;
  // A stop already gave the grant back (interruptRequirementCall / releaseCommitment): the charge books `used` only.
  if (option.method === "observed-floor") {
    const tokens = bookCallFloor(store, run, group, { floorTokens: option.charge.total, reason: block.reason, at: input.at, releaseReserved: !block.closed });
    charged = { ...zero(), tokens };
  } else {
    // C-1: a large non-flow charge is a person's decision and the refusal names the amount.
    const { work, handoff } = option.charge;
    chargeRunRemainder(store, run, group, { work, handoff }, { unmetered: false, releaseReserved: !block.closed, at: input.at, basis: "remaining-grant" });
    charged = work;
  }
  const disposition = block.closed ? "stopped" : moved ? "interrupted" : "completed";
  const marker = singleCallSettlementSchema.parse({
    method: option.method, commandId: input.commandId, principal, at: input.at, groupId: run.groupId, runId: run.runId, highWater: run.highWater,
    charged, usageLowerBound: quote.evidence, blockedReason: run.drive?.blockedReason ?? null, disposition,
  });
  run.singleCallSettlement = marker;
  saveRun(store, run);
  // R3: the flag is recomputed (syncRequirementLedger for a clarifying group), so the next claim is not parked on it.
  syncWebBudget(store, group, run);
  if (group.budgetVersion === Number.MAX_SAFE_INTEGER) throw new ControlError("numeric-overflow");
  group.budgetVersion += 1;
  saveGroup(store, group);
  if (block.closed) {
    // Its round or draft was interrupted by the stop; a round or draft re-queued since and parked on the flag is woken
    // (a stopped group keeps the wake pending until the stop is lifted, claimOrWait "held").
    // A flow call a stop closed has told its execution already (interruptFlowCall); a stopped flow run takes no wake.
    // Only a clarifying group has one; which call held its flag does not matter.
    if ((group as { status?: string }).status === "clarifying") queueRequirementCall(store, run.groupId, `usage-settled-${run.runId}`);
  } else {
    // Back to `accepted`, the state stepCSingleCall left the run in before it blocked it; then its Ce, as the driver runs it.
    resumeBlockedDriverRun(store, run.runId);
    const commitTerminal = singleCallCommitTerminal(store, run);
    if (moved) {
      commitTerminal();
      const settled = readRun(store, run.runId) as SingleCallRun;
      interruptRequirementCall(store, run.groupId, settled as never);
      store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(run.runId);
    } else {
      // Review I1 (session 3ba26002): the record's facts as the blocked run kept them (a requirement call's blockedRunFields),
      // so the purpose judges the settled call as the driver would have -- a quota failure is not retried, its detail kept.
      const cause = run.drive?.failureCause;
      const facts = { outcome: "failed" as const, failureCause: cause === undefined ? null : { cause: cause.cause, detail: cause.detail }, errorCode: failure };
      handler.completeInTransaction!(store, readRun(store, run.runId) as SingleCallRun, handler.evaluate === undefined ? null : input.evaluation, commitTerminal, failure, facts);
    }
  }
  // Flow call settlement spec §4, review (session 43913afc) I1: a flow call a stop closed had its draw returned to the pool
  // by interruptFlowCall before the charge; the pool does not count the charge (no take-back path, by design). Named here.
  const poolNotCharged = flow && block.closed ? { poolNotCharged: { tokens: charged.tokens } } : {};
  recordActivity(store, { groupId: run.groupId, taskId: null, runId: run.runId, kind: "usage-settled", body: { method: marker.method, charged: { work: charged, handoff: zero() }, principal, at: input.at, disposition, ...poolNotCharged, ...(option.method === "observed-floor" ? { floorTokens: option.charge.total } : {}) } });
}
