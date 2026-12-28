import { z } from "zod";
import { amountSchema, artifactSchema, idSchema, safeInteger } from "./schema.js";

/**
 * The persisted shapes of a run's usage settlement, kept apart from the settlement logic in usageSettlement.ts so that the
 * wire protocol (webProtocol.ts) can name them without depending on archive, checkpoint and store code.
 */
const pair = z.object({ work: amountSchema, handoff: amountSchema }).strict();
/** Spec 2026-10-13-unmetered-usage-settlement-design.md §A.3: only the unlimited work token dimension is unmetered. */
export const unmeteredChargeSchema = z.object({ work: amountSchema.extend({ tokens: z.null() }).strict(), handoff: amountSchema }).strict();
const personFields = { commandId: idSchema, principal: z.string().regex(/^user:.+/) };
// Tester follow-up E §8: charging the remaining grant and a proved known-zero may be a socket agent's (`agent:<client>`,
// commandClient.ts settlingPrincipalFor); an unmetered release stays a person's (personFields).
const settlerFields = { commandId: idSchema, principal: z.string().regex(/^(user|agent):.+/) };
const markerFields = {
  at: safeInteger,
  groupId: idSchema, taskId: idSchema, workItemId: idSchema, runId: idSchema, generation: safeInteger.positive(), highWater: safeInteger,
  // "recovered": spec 2026-10-14-handoff-stop-unknown-usage-design.md §3.2, a handoff-stopped run settled back to recoverable.
  // "unrecoverable": spec 2026-12-25-settle-usage-of-an-incomplete-stop-design.md, a stop that left nothing to continue from.
  reservationDisposition: z.enum(["committed", "released", "recovered", "unrecoverable"]), report: artifactSchema,
  stopProof: z.object({ executionId: z.string().min(1), generation: safeInteger.positive(), isolated: z.literal(true), source: artifactSchema }).strict(),
  handoffResolution: z.object({ requestId: idSchema, previousState: z.literal("settled-unrecoverable"), previousFailureCode: z.string().min(1), checkpointId: idSchema, checkpointHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
};
export const usageSettlementSchema = z.union([
  z.object({ method: z.literal("remaining-grant"), charged: pair, ...settlerFields, ...markerFields }).strict(),
  z.object({ method: z.literal("owner-acknowledged-unmetered"), charged: unmeteredChargeSchema, ...personFields, ...markerFields }).strict(),
  // Spec 2026-11-06 soft-mode loop run settlement §3.2 (option (d), human's answer Q3): Orca's booking of a loop run's
  // observed floor in a group with no token limit, backed by its own `settle-approximate-usage` row under orca-auto.
  z.object({ method: z.literal("approximate-floor"), commandId: idSchema, principal: z.literal("orca-auto"), charged: pair,
    floorTokens: safeInteger.nullable(), reason: z.string().min(1), ...markerFields }).strict(),
  // Issue #215 (human ruling 2026-11-09: option A): a failed run whose terminal carries ccloop's positive proof that
  // nothing was spent. It books zero and releases the reservation; only that proof admits this method.
  z.object({ method: z.literal("known-zero"), charged: pair, ...settlerFields, ...markerFields }).strict(),
  // Tester follow-up F §2 (#116, ledger C3): a person's or socket agent's explicit booking of a finite remainder at ccloop's
  // observed floor -- the approximate-floor shape (floorTokens, reason; the run's `usageApproximate` matches it), backed by
  // the settler's own `settle-unknown-usage` row. Only a known floor admits it, so floorTokens is never null.
  // Tester follow-up I (seat K): 0 for a worker-lost run whose dead worker left no floor (workerLostFloor; checked in
  // hasValidUsageSettlement): its booked usage is what was observed.
  z.object({ method: z.literal("observed-floor"), charged: pair, floorTokens: safeInteger, reason: z.string().min(1), ...settlerFields, ...markerFields }).strict(),
]).superRefine((v, ctx) => {
  if ((v.reservationDisposition !== "committed") !== (v.handoffResolution !== undefined)) ctx.addIssue({ code: "custom", message: "settlement-disposition-resolution" });
  // Only an unrecoverable stop had another reason beside its usage.
  if (v.handoffResolution !== undefined && (v.reservationDisposition === "unrecoverable") !== (v.handoffResolution.previousFailureCode !== "usage-unsettled")) ctx.addIssue({ code: "custom", message: "settlement-disposition-reason" });
});
export type UsageSettlement = z.infer<typeof usageSettlementSchema>;
export type SettlementDisposition = UsageSettlement["reservationDisposition"];
/**
 * Spec 2026-10-27 single-call unknown usage §5 O1, §9 R4: ccloop's lower bound on a failed single call's usage (record key
 * `usageLowerBound`), kept on the blocked run as `singleCallUsageLowerBound`. Shown to the person, never charged (D3).
 * (In a group with no token limit a floor is booked: spec 2026-11-03 soft mode, and for loop runs spec 2026-11-06.)
 */
export const singleCallUsageLowerBoundSchema = z.object({ tokens: safeInteger.positive() }).strict();

export function decodeSingleCallUsageLowerBound(raw: unknown) {
  if (raw == null) return { evidence: null, invalid: false } as const;
  const parsed = singleCallUsageLowerBoundSchema.safeParse(raw);
  return parsed.success ? { evidence: parsed.data, invalid: false } as const : { evidence: null, invalid: true } as const;
}
/**
 * Same spec §9 R1, R4: the marker a single call's settlement leaves on its run (`singleCallSettlement`), the remaining-grant
 * method of spec 2026-10-13 §A without the task-shaped fields. `disposition`: the call was completed as failed by its
 * purpose, interrupted because its round, draft or estimate had moved (R2), or `stopped`: a stop had already closed it
 * (code review S1). `blockedReason` null: the stop closed it in flight, before any block (spec 2026-12-23 D3).
 */
// Tester follow-up F §2 (#116, ledger C3): `observed-floor` -- the call's observed floor (usageLowerBound, never null then)
// was charged instead of its remaining grant, as the soft path books it (approximateUsage.ts bookCallFloor).
export const singleCallSettlementSchema = z.object({
  method: z.enum(["remaining-grant", "observed-floor"]), ...settlerFields, at: safeInteger,
  groupId: idSchema, runId: idSchema, highWater: safeInteger, charged: amountSchema,
  usageLowerBound: singleCallUsageLowerBoundSchema.nullable(), blockedReason: z.string().min(1).nullable(), disposition: z.enum(["completed", "interrupted", "stopped"]),
}).strict().refine(v => v.method !== "observed-floor" || v.usageLowerBound !== null, "observed-floor-unknown");
export type SingleCallSettlement = z.infer<typeof singleCallSettlementSchema>;

// #644 R8-3 (spend): the unmetered charge as runViewSchema's unknownUsageSettlement.settlement carries it, named for the Web.
export type UnmeteredChargeV1 = z.infer<typeof unmeteredChargeSchema>;
