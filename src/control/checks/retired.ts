import { z } from "zod";
import { idSchema } from "../schema.js";
import { commandSuccessObjectSchema, commandSuccessSchema } from "../webProtocol.js";

/**
 * Checks spec 2026-10-22 §4.4 (P1: no aliases): verbs removed from the command surface. A new command naming one is
 * refused by the raw schema like any unknown verb; a stored success body naming one (a ledger row written before the
 * removal) stays readable, so `GET …/commands/:id` and a replay keep answering it (plan Review Focus 1).
 */
export const RETIRED_VERBS = ["set-integration-check"] as const;

// Every retired verb was a repository-scoped settings verb: its own revision, no group projection.
const retiredSuccessSchema = commandSuccessObjectSchema.extend({
  verb: z.enum(RETIRED_VERBS),
  commandRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  projectionSeq: z.null(),
}).strict();

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D1: the group-scoped verbs removed with the estimate step --
 * `estimate` (`orca group estimate`). Its stored answer named the estimate it created; nothing writes either any more.
 */
export const RETIRED_GROUP_VERBS = ["estimate"] as const;
const safeCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const retiredGroupSuccessSchema = commandSuccessObjectSchema.extend({
  verb: z.enum(RETIRED_GROUP_VERBS),
  commandRevision: safeCount,
  projectionSeq: safeCount,
  result: z.object({
    kind: z.literal("estimate-created"), estimateId: idSchema, estimateVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    estimateState: z.enum(["queued", "blocked-capability", "input-too-large"]), reasonCode: z.string().min(1).nullable(), wakeId: z.string().min(1).nullable(),
  }).strict(),
}).strict();

/**
 * Landed-undo spec 2026-12-23, Correction 1: the person's answers to a refused decision (`orca decision approve|reject`).
 * Nothing waits for one any more.
 */
export const RETIRED_DECISION_VERBS = ["approve-pending-decision", "reject-pending-decision"] as const;
const retiredDecisionSuccessSchema = commandSuccessObjectSchema.extend({
  verb: z.enum(RETIRED_DECISION_VERBS),
  commandRevision: safeCount,
  projectionSeq: safeCount,
  result: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("pending-decision-approved"), pendingId: idSchema, decisionId: z.string().min(1) }).strict(),
    z.object({ kind: z.literal("pending-decision-rejected"), pendingId: idSchema, correctionId: z.string().min(1) }).strict(),
  ]),
}).strict();

/**
 * Spec 2026-12-24-retire-preexisting-failure-question G3 (#802): the person's answer to an agent's report of a check that was
 * red before its change (`orca group preexisting-failure`). Nothing is asked any more.
 */
export const RETIRED_PREEXISTING_FAILURE_VERB = "answer-preexisting-failure";
const retiredPreexistingFailureSuccessSchema = commandSuccessObjectSchema.extend({
  verb: z.literal(RETIRED_PREEXISTING_FAILURE_VERB),
  commandRevision: safeCount,
  projectionSeq: safeCount,
  result: z.object({
    kind: z.literal("preexisting-failure-answered"), groupId: idSchema, command: z.string().min(1), answer: z.enum(["allow-fix", "relative", "edit-requirement"]),
  }).strict(),
}).strict();

/** The read side of a stored success body: today's schema, else a retired verb's. */
export const storedCommandSuccessSchema = z.union([commandSuccessSchema, retiredSuccessSchema, retiredGroupSuccessSchema, retiredDecisionSuccessSchema, retiredPreexistingFailureSuccessSchema]);
