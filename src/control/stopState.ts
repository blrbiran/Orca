import { z } from "zod";
import { blocked } from "./budget.js";
import { canonicalBytes } from "./canonicalJson.js";
import { parseStored, RUN_ABANDONED_CODE, type HandoffRequestBody } from "./handoffRequest.js";
import { canonicalTimestampSchema, idSchema, safeInteger } from "./schema.js";

export type StopMode = "pause" | "shutdown" | "handoff";
export type StopState = "paused" | "handoff-pending" | "handoff-partial" | "handoff-unresolved" | "handoff-complete";
export type GroupStopState = "none" | StopState;

/** Live transcript spec §10.5.1-§10.5.2: the flow pause or note that placed this stop. */
export interface FlowStopMarker {
  flowRunId: string;
  stepKey: string;
  seq: number;
  reason: "pause" | "note";
}
export interface StopIntentV1 {
  mode: StopMode;
  state: StopState;
  frozenRunIds: string[];
  acceptedAt: string | null;
  deadlineAt: string | null;
  flowStop?: FlowStopMarker;
}

const flowStopMarkerSchema = z.object({
  flowRunId: idSchema,
  stepKey: z.string().min(1),
  seq: safeInteger,
  reason: z.enum(["pause", "note"]),
}).strict();

export const stopIntentBodySchema = z.object({
  mode: z.enum(["pause", "shutdown", "handoff"]),
  state: z.enum(["paused", "handoff-pending", "handoff-partial", "handoff-unresolved", "handoff-complete"]),
  frozenRunIds: z.array(idSchema),
  acceptedAt: canonicalTimestampSchema.nullable(),
  deadlineAt: canonicalTimestampSchema.nullable(),
  // Optional and never defaulted: an intent saved before this field keeps its exact canonical bytes.
  flowStop: flowStopMarkerSchema.optional(),
}).strict();

export function decodeStopIntent(row: { mode?: unknown; revision?: unknown; body?: unknown }, groupRevision: number): StopIntentV1 {
  const bodyJson = String(row.body);
  const intent = parseStored(stopIntentBodySchema, bodyJson, "stop-intent-invalid");
  const revision = Number(row.revision);
  const sorted = [...new Set(intent.frozenRunIds)].sort((left, right) => left.localeCompare(right));
  if (canonicalBytes(intent).toString("utf8") !== bodyJson || String(row.mode) !== intent.mode
    || !Number.isSafeInteger(revision) || revision <= 0 || revision > groupRevision
    || sorted.join("\0") !== intent.frozenRunIds.join("\0")) return blocked("stop-intent-identity");
  return intent;
}

export const STOP_OPEN_REQUEST_STATES = ["request-pending", "latched", "collecting"];
type RequestFacts = Pick<HandoffRequestBody, "state" | "failureCode"> & { active: boolean; blockedAndLanded: boolean };

/** The frozen set decides; `stop_intents.body.state` can lag its requests. */
export function reduceStopRequests(frozenRunIds: readonly string[], factsOf: (runId: string) => RequestFacts | null): StopState {
  let unresolved = false, pending = false, partial = false;
  for (const runId of frozenRunIds) {
    const facts = factsOf(runId);
    if (facts === null || facts.state === "outcome-unknown") unresolved = true;
    // Tester #289 path A: a blocked run whose change already landed waits on a person's recovery-retry, not the stop.
    else if (STOP_OPEN_REQUEST_STATES.includes(facts.state)) {
      if (facts.blockedAndLanded) unresolved = true;
      else pending = true;
    }
    // An active run under a settled request is a contradiction (Web spec §6.2), not a finished stop.
    else if (facts.active) unresolved = true;
    // An explicitly abandoned run has nothing the stop owes.
    else if (facts.state === "settled-unrecoverable" && facts.failureCode !== RUN_ABANDONED_CODE) partial = true;
  }
  return unresolved ? "handoff-unresolved" : pending ? "handoff-pending" : partial ? "handoff-partial" : "handoff-complete";
}

/** Archive and reclaim use the same definition of a stop with nothing in flight. */
export function stopIsDormant(state: StopState): boolean {
  return state === "paused" || state === "handoff-complete" || state === "handoff-partial";
}
