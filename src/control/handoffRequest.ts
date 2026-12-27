import { z } from "zod";
import { blocked } from "./budget.js";
import { canonicalBytes } from "./canonicalJson.js";
import { ControlError } from "./errors.js";
import { idSchema, safeInteger, canonicalTimestampSchema } from "./schema.js";
import { hasValidUsageSettlement } from "./usageSettlement.js";
import { type UsageSettlement } from "./usageSettlementSchema.js";
import type { Amount } from "./types.js";
import type { ControlStore } from "./store.js";
import type { AgentSelection } from "./agentSelection.js";

export const SETTLED_STATES = ["settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed"];

const handoffRequestBodySchema = z
  .object({
    requestId: idSchema,
    runId: idSchema,
    state: z.enum(["request-pending", "latched", "collecting", ...SETTLED_STATES, "outcome-unknown"]),
    deadlineAt: canonicalTimestampSchema,
    phaseAttemptOrdinal: safeInteger.positive(),
    failureCode: z.string().min(1).nullable(),
    evidenceIds: z.array(idSchema),
  })
  .strict();

export type HandoffRequestBody = z.infer<typeof handoffRequestBodySchema>;
export interface RunBody {
  runId: string;
  groupId: string;
  workItemId: string;
  taskId: string | null;
  estimateId: string | null;
  generation: number;
  graphVersion: number;
  phase: "estimate" | "work" | "handoff" | "single-call";
  state: string;
  claimOrdinal: number | null;
  providerAttemptOrdinal: number;
  ownerToken: string;
  grant: { work: Amount; handoff: Amount };
  remaining: { work: Amount; handoff: Amount };
  cumulative: { work: Amount; handoff: Amount };
  unknown: { work: boolean; handoff: boolean };
  failureCode: string | null;
  executionProfile: { profileId: string; profileHash: string };
  handoffProfile: { profileId: string; profileHash: string } | null;
  /** Absent on an estimate run, which has no agent selection (plan T10 gives it the estimator's). */
  agent?: AgentSelection;
  [key: string]: unknown;
}

export function parseStored<T>(schema: z.ZodType<T>, value: string, detail: string): T {
  const parsed = schema.safeParse(JSON.parse(value));
  if (!parsed.success) return blocked(`${detail}:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

export function readRunBody(store: ControlStore, runId: string): RunBody {
  const row = store.db.prepare("SELECT active,body FROM runs WHERE id=?").get(runId);
  if (!row) throw new ControlError("run-not-found");
  return JSON.parse(String(row.body)) as RunBody;
}

/** The durable row's identity, distinct from proofs a recovery command additionally needs. */
export function decodeHandoffRequest(row: { id?: unknown; run_id?: unknown; state?: unknown; body?: unknown }): { request: HandoffRequestBody; bodyJson: string } {
  const bodyJson = String(row.body);
  const request = parseStored(handoffRequestBodySchema, bodyJson, "handoff-request-invalid");
  if (request.requestId !== row.id || request.runId !== row.run_id || request.state !== row.state || canonicalBytes(request).toString("utf8") !== bodyJson) {
    return blocked("handoff-request-identity");
  }
  return { request, bodyJson };
}

export function readHandoffRequest(store: ControlStore, groupId: string, requestId: string): { request: HandoffRequestBody; bodyJson: string } {
  const row = store.db.prepare("SELECT id,run_id,state,body FROM handoff_requests WHERE group_id=? AND id=?").get(groupId, requestId);
  if (!row) throw new ControlError("handoff-request-conflict");
  const { request, bodyJson } = decodeHandoffRequest(row);
  if (request.state === "settled-failed") {
    const run = readRunBody(store, request.runId), marker = run.usageSettlement as UsageSettlement | undefined;
    if (marker?.reservationDisposition !== "released" || marker.handoffResolution?.requestId !== requestId || !hasValidUsageSettlement(store, run as never)) return blocked("handoff-manual-settlement-invalid");
  }
  return { request, bodyJson };
}

/** The newest request a run owns is the only one a stop may act on. */
export function latestRequestForRun(store: ControlStore, groupId: string, runId: string): HandoffRequestBody | null {
  const row = store.db.prepare("SELECT id FROM handoff_requests WHERE group_id=? AND run_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, runId);
  return row ? readHandoffRequest(store, groupId, String(row.id)).request : null;
}

/** The failure code of a handoff request closed because a person abandoned its run (stopIntent.ts settleAbandonedRunInTransaction). */
export const RUN_ABANDONED_CODE = "run-abandoned";

/**
 * Group dead ends spec 2026-12-23 D4: why a handoff stop left this run nothing to continue from (`missing:submodule:<path>`,
 * `unresolved-requests`, ...), or null when its newest request does not say so. It proves the stop of a run a retry starts
 * again (retryTask.ts, retryGrant.ts); a run a person abandoned has its own proof (abandonRun.ts abandonedRun).
 */
export function unrecoverableStopReason(store: ControlStore, groupId: string, runId: string): string | null {
  const request = latestRequestForRun(store, groupId, runId);
  return request?.state === "settled-unrecoverable" && request.failureCode !== RUN_ABANDONED_CODE ? request.failureCode : null;
}
