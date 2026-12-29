import type { SingleCallRecoveryQuoteV1 } from "./controlTypes.js";

const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
const uint = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const nonempty = (value: unknown) => typeof value === "string" && value.length > 0;
const strings = (value: unknown) => Array.isArray(value) && value.every(nonempty);

/** Validate the action-specific fields before they can become executable browser state. */
export function readRecoveryQuote(value: unknown, groupId: string, runId: string, accountId?: string): SingleCallRecoveryQuoteV1 | null {
  const quote = record(value);
  const decision = record(quote?.decision);
  if (accountId !== undefined && quote?.accountId !== accountId) return null;
  if (quote?.groupId !== groupId || quote.runId !== runId || !uint(quote.commandRevision) || decision?.runId !== runId) return null;
  if (decision.kind === "unavailable" ? !nonempty(decision.refusal) : decision.kind !== "retry" && decision.kind !== "accounting") return null;
  if (decision.kind === "accounting") {
    const grant = record(decision.grant), floor = record(decision.floor);
    if (typeof decision.closed !== "boolean" || (decision.observedTotal !== null && !uint(decision.observedTotal))
      || (decision.refusal !== null && !nonempty(decision.refusal)) || (decision.floorInvalid !== undefined && decision.floorInvalid !== true)
      || (decision.grant !== null && (!uint(grant?.tokens) || !hash(grant?.witness)))
      || (decision.floor !== null && (!uint(floor?.total) || !uint(floor?.additional) || floor.additional > floor.total
        || floor.total !== decision.observedTotal || !hash(floor.witness)))) return null;
  }
  return value as SingleCallRecoveryQuoteV1;
}

/** Only a complete response for the requested booking can release its browser lock. */
export function isRecoveryReceipt(status: number, value: unknown, commandId: string, runId: string, groupId?: string): boolean {
  const body = record(value);
  if (status >= 400 && status < 500) {
    const error = record(body?.error);
    return nonempty(error?.code) && nonempty(error?.message) && (error?.commandRevision === null || uint(error?.commandRevision))
      && strings(error?.evidenceIds) && typeof error?.retryable === "boolean";
  }
  const target = record(body?.target), result = record(body?.result);
  return status >= 200 && status < 300 && body?.schema === "orca-command-success-v1" && body.commandId === commandId
    && body.verb === "recovery-retry" && nonempty(body.actorId) && hash(body.effectivePayloadHash) && hash(body.authorityCommandHash)
    && uint(body.commandRevision) && uint(body.projectionSeq) && target?.kind === "run" && target.runId === runId
    && nonempty(target.groupId) && (groupId === undefined || target.groupId === groupId) && result?.kind === "recovery-observed"
    && result.resolved === true && strings(result.blockerCodes) && strings(result.evidenceIds) && strings(result.wakeIds);
}
