import type { BudgetAmount } from "./tokenPolicy.js";
import { z } from "zod";
import { setupCommandsSchema } from "./loopPlans.js";
import { historyExpectationSchema } from "./historyExpectation.js";
import { amountSchema, canonicalTimestampSchema, idSchema, safeInteger } from "./schema.js";
import type { Amount } from "./types.js";

/** N1 spec §4.2, §5.2, §7, §8 and H4/H7: the requirement's records, as zod. No store, no webProtocol import; `setup`'s bounds come from loopPlans.ts (task setup spec §4.2). */
export const ROUND_STATES = ["drafting", "awaiting-answers", "answered", "interrupted", "failed"] as const;
export const DRAFT_STATES = ["drafting", "awaiting-review", "accepted", "rejected", "invalid", "interrupted", "failed"] as const;
export const MAX_AUTO_RETRIES = 2;
export const MAX_QUESTIONS = 5;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+){0,7}$/;
export const IDEA_MAX_BYTES = 32 * 1024;
export const REQUIREMENT_LIMIT_DEFAULT: BudgetAmount = Object.freeze({ tokens: null, activeMs: 14_400_000, attempts: 40, sessions: 40 });
export const REQUIREMENT_CALL_GRANT: Amount = Object.freeze({ tokens: 1_000_000, activeMs: 1_200_000, attempts: 1, sessions: 1 });
/** Why a drafting round or draft has no call claimed (spec §5.2; final review finding 3: unknown usage claims nothing). */
export const REQUIREMENT_WAITING = ["requirement-budget-exhausted", "requirement-usage-unknown"] as const;
export type RequirementWaiting = (typeof REQUIREMENT_WAITING)[number];

const nonempty = z.string().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const positive = safeInteger.positive();
const retries = z.number().int().min(0).max(MAX_AUTO_RETRIES);

export const questionIdSchema = z.string().regex(/^R[1-9]\d*\.Q[1-9]\d*$/);
export const questionSchema = z.object({ id: questionIdSchema, key: nonempty, question: nonempty, recommendedAnswer: nonempty, why: nonempty, dependsOn: z.array(nonempty) }).strict();
export const criterionSchema = z.object({ id: nonempty, text: nonempty }).strict();
export const glossaryEntrySchema = z.object({ id: z.string().regex(/^R[1-9]\d*\.G[1-9]\d*$/), term: nonempty, definition: nonempty }).strict();
export const adrSchema = z.object({ id: z.string().regex(/^R[1-9]\d*\.ADR[1-9]\d*$/), title: nonempty, context: nonempty, decision: nonempty, consequences: nonempty }).strict();
/** Clarify caps spec 2026-10-21 §3.1: the model's judgement of a requirement, written in round 1. */
export const SCOPES = ["small", "medium", "large"] as const;
export const CLARITIES = ["clear", "fair", "vague"] as const;
export const classPairSchema = z.object({ scope: z.enum(SCOPES), clarity: z.enum(CLARITIES) }).strict();
export const classificationSchema = z.object({ scope: z.enum(SCOPES), scopeReason: nonempty, clarity: z.enum(CLARITIES), clarityReason: nonempty }).strict();
export type ClassPair = z.infer<typeof classPairSchema>;
export type Classification = z.infer<typeof classificationSchema>;
export type ClarifyTier = "small" | "medium" | "large";
export interface ClarifyCaps { rounds: number; questions: number; glossary: number; adrs: number }
/**
 * Spec §3.2: code, not the model, maps a class to caps; the one table. The clarify instruction states it (requirementClarify.ts
 * builds that text from here), so changing a number here changes the instruction and needs a new instruction version.
 */
export const CLARIFY_CAPS: Readonly<Record<ClarifyTier, Readonly<ClarifyCaps>>> = Object.freeze({
  small: Object.freeze({ rounds: 1, questions: 3, glossary: 2, adrs: 1 }),
  medium: Object.freeze({ rounds: 2, questions: 5, glossary: 4, adrs: 2 }),
  large: Object.freeze({ rounds: 3, questions: 5, glossary: 5, adrs: 3 }),
});
/** Spec §3.2, §3.4: small and clear is small; large or vague is large; anything else medium. Unclassified (null) is large. */
export function clarifyTier(c: ClassPair | null): ClarifyTier {
  if (c === null || c.scope === "large" || c.clarity === "vague") return "large";
  return c.scope === "small" && c.clarity === "clear" ? "small" : "medium";
}
/**
 * Tester #548 (design 2026-12-01-delivery-order-at-consensus-design.md §3): the requirement's stated delivery order, as
 * code numbered it -- the i-th unit the round's answer named is `U<i>`, and `after` and `independent` name ids. At most
 * DELIVERY_ORDER_MAX_UNITS units (a bound, not a measured one: open question 2).
 */
export const DELIVERY_ORDER_MAX_UNITS = 20;
export const deliveryUnitIdSchema = z.string().regex(/^U[1-9]\d*$/);
export const deliveryOrderSchema = z.object({
  units: z.array(z.object({ id: deliveryUnitIdSchema, name: nonempty, after: z.array(deliveryUnitIdSchema) }).strict()).min(1).max(DELIVERY_ORDER_MAX_UNITS),
  independent: z.array(z.array(deliveryUnitIdSchema).min(2)),
}).strict();
export type DeliveryOrder = z.infer<typeof deliveryOrderSchema>;
/** A round's classified output (spec §7.3): ids assigned by code, the slug decided by code. `classification`: round 1 only (clarify caps spec §3.1); absent on rounds written before it. */
export const clarifyResultSchema = z.object({
  slug: z.string().regex(SLUG_PATTERN).nullable(),
  /** Task 10a (session 0e13a9b7): the short title the round's answer gave, when code kept one (titleOf); absent otherwise. */
  title: nonempty.optional(),
  statement: nonempty, acceptanceCriteria: z.array(criterionSchema),
  questions: z.array(questionSchema).max(MAX_QUESTIONS), frontierEmpty: z.boolean(), openBranches: z.array(nonempty),
  glossary: z.array(glossaryEntrySchema), adrs: z.array(adrSchema), classification: classificationSchema.optional(),
  // Tester #548 §3: null is "no stated order"; absent is a round written before clarify v5, or a multi-directory round's.
  deliveryOrder: z.union([z.null(), deliveryOrderSchema]).optional(),
}).strict();
/** Issue #125 (session f958ec3f): the most a failed call's `detail` keeps of ccloop's failureCause.detail. */
/** Dogfood finding (1): ccloop's typed failure cause for a provider's exhausted usage quota (as task runs read it). */
export const QUOTA_CAUSE = "quota";
/**
 * Dogfood finding (1): a round or draft whose call ended on an exhausted quota -- not retried, since every retry fails the
 * same way until the quota resets; the person switches the agent or waits, then retries.
 */
export const AGENT_QUOTA_REASON = "requirement-agent-quota";
export const CALL_DETAIL_MAX_BYTES = 512;
/**
 * One call of a round or draft (spec §4.2 "the run ids and usage of the round's calls, the overview hash and commit").
 * Issue #125: a failed call may keep `detail`, the head of the provider's words ccloop's record gives (absent if none).
 */
export const callRecordSchema = z.object({
  runId: idSchema, overviewHash: hash.nullable(), commit: commit.nullable(), usage: amountSchema.nullable(),
  outcome: z.enum(["valid", "invalid", "failed", "interrupted"]), reason: z.string().nullable(),
  detail: nonempty.refine((text) => Buffer.byteLength(text, "utf8") <= CALL_DETAIL_MAX_BYTES, { message: `over-${CALL_DETAIL_MAX_BYTES}-utf8-bytes` }).optional(),
  // Dogfood finding (1) (session 3ba26002): a failed call ccloop typed `quota` keeps that cause (no other cause is kept:
  // only quota changes what Orca does), and the reset its CLI text names, as epoch ms (quotaRest.ts parseResetAt), when it
  // names one. Both absent on every other call, so those keep their bytes.
  cause: z.literal(QUOTA_CAUSE).optional(), resetAt: safeInteger.optional(),
}).strict();
export const answerSchema = z.object({ id: questionIdSchema, kind: z.enum(["recommended", "text"]), text: nonempty }).strict();
export const decisionSchema = z.object({ id: nonempty, accept: z.boolean() }).strict();
export const roundBodySchema = z.object({
  roundNo: positive, state: z.enum(ROUND_STATES), retries, lastInvalidReason: z.string().nullable(),
  waiting: z.enum(REQUIREMENT_WAITING).nullable(), result: clarifyResultSchema.nullable(),
  answers: z.array(answerSchema).nullable(), glossaryDecisions: z.array(decisionSchema).nullable(), adrDecisions: z.array(decisionSchema).nullable(),
  answeredAt: canonicalTimestampSchema.nullable(), closedByConsensus: z.boolean(),
  reasonCode: z.enum(["clarify-output-invalid", "clarify-call-failed", AGENT_QUOTA_REASON]).nullable(), calls: z.array(callRecordSchema),
  /**
   * Flow engine spec §10.3 (W-76): a revision of round `revises`, appended, never overwriting it (clarifyChain.ts): its
   * result is round `revises`'s copied; the person's reason, who and through which channel; the superseded rounds
   * whose answers the next round must not carry. Absent on every round that is not a revision.
   */
  revises: positive.optional(), reason: nonempty.optional(), by: nonempty.optional(), via: nonempty.optional(),
  exclude: z.array(positive).optional(),
  /**
   * Tester #542 (design 2026-12-01 Revision 2): a closing round -- written when the round that ends clarification carries
   * a `text` answer -- whose one call folds the person's last answers into the statement and criteria and asks nothing.
   * Absent on every other round, so those keep their bytes.
   */
  closing: z.literal(true).optional(),
}).strict();

/** Spec §8.1: one task of a split, as the model writes it (validated in code, requirementSplit.ts). */
export const splitTaskSchema = z.object({
  taskId: nonempty, title: nonempty, labels: z.array(z.string()), loopPlan: nonempty.optional(), goal: nonempty, successCondition: nonempty,
  targetPaths: z.array(nonempty).min(1), checks: z.array(nonempty).min(1), dependsOn: z.array(nonempty), traces: z.array(nonempty),
  // Task setup spec §4.2: the commands that make the task's checks runnable in a fresh clone; absent, not `[]`. The
  // multi-directory task below does not have it (spec §5.4).
  setup: setupCommandsSchema.optional(),
}).strict();
/**
 * #351 addendum (spec 2026-11-18-split-feedback-conflicts-design.md D1/D5): where the split's draft does not meet a
 * criterion or structure the requirement states explicitly, as the split reports it (a judgment, never checked in code).
 * At most 8 entries (as SETUP_BOUNDS.commands), each string 1-1024 UTF-8 bytes.
 */
export const REQUIREMENT_CONFLICT_BOUNDS = { entries: 8, bytes: 1024 } as const;
const conflictText = z.string().refine((s) => s.length > 0 && Buffer.byteLength(s, "utf8") <= REQUIREMENT_CONFLICT_BOUNDS.bytes,
  { message: `1-${REQUIREMENT_CONFLICT_BOUNDS.bytes} utf8 bytes` });
export const requirementConflictSchema = z.object({ criterion: conflictText, feedback: conflictText.optional(), why: conflictText }).strict();
/**
 * Split instruction v9 (spec 2026-11-23-split-instruction-v9-design.md): the delivery graph the requirement stated, as
 * the split claims it carried it. Optional and never defaulted, so a draft without one stores and hashes as v8 did.
 * Orca session f2558b8e (2026-12-03 paid acceptance): inside a graph, what SPLIT_JSON_SCHEMA_V9 leaves optional -- a
 * unit's `dependsOn`, `independent`, `finalVerification` -- defaults to its empty value, which every reader already
 * takes as "no constraint". v10 tells the model not to copy the order's parallel groups into `independent`, so a model
 * that omitted it was refused `schema:deliveryGraph.independent:Required`. Absent only: a null where a list is meant
 * is still refused. A parsed graph always has all three, so stored drafts and hashes do not change shape.
 */
const deliveryUnitSchema = z.object({ unit: nonempty, taskIds: z.array(nonempty), dependsOn: z.array(nonempty).default([]) }).strict();
export const deliveryGraphSchema = z.object({
  units: z.array(deliveryUnitSchema),
  independent: z.array(z.array(nonempty)).default([]),
  finalVerification: nonempty.nullable().default(null),
}).strict();
// D4: optional and never defaulted, so a draft without conflicts stores, shows and hashes as before.
export const splitOutputSchema = z.object({ tasks: z.array(splitTaskSchema).min(1), notes: z.string(), historyExpectation: historyExpectationSchema.optional(),
  requirementConflicts: z.array(requirementConflictSchema).min(1).max(REQUIREMENT_CONFLICT_BOUNDS.entries).optional(),
  deliveryGraph: deliveryGraphSchema.optional() }).strict();
/**
 * Multi-directory projects spec §6.1: one task's writes as the model names them, per directory (`dir`, `targetPaths`,
 * `checks`). A non-primary entry may have no checks; the primary's checks are checked by validation (O5).
 */
export const multiSplitWriteSchema = z.object({ dir: nonempty, targetPaths: z.array(nonempty).min(1), checks: z.array(nonempty) }).strict();
/** Multi-directory projects spec §6.1: one entry per directory, each directory at most once. */
export const multiSplitTaskSchema = z.object({
  taskId: nonempty, title: nonempty, labels: z.array(z.string()), loopPlan: nonempty.optional(), goal: nonempty, successCondition: nonempty,
  writes: z.array(multiSplitWriteSchema).min(1), dependsOn: z.array(nonempty), traces: z.array(nonempty),
  // Spec 2026-12-02-multi-dir-delivery-order-design.md §2.2 with Revision 1 S5/S6 (multi instruction v7): the one Delivery
  // order unit the task does, by id. Optional and never defaulted, so a stored multi draft parses and hashes as before; any
  // non-empty label is accepted -- one the order lacks is an extra unit, free, as the single path's is.
  unit: nonempty.optional(),
}).strict().superRefine((task, context) => {
  const seen = new Set<string>();
  task.writes.forEach((write, index) => {
    if (seen.has(write.dir)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["writes", index, "dir"], message: `duplicate-dir:${write.dir}` });
    seen.add(write.dir);
  });
});
// Multi instruction version 6: the same optional, never defaulted requirementConflicts as the single split's (D4/D5).
export const multiSplitOutputSchema = z.object({ tasks: z.array(multiSplitTaskSchema).min(1), notes: z.string(),
  requirementConflicts: z.array(requirementConflictSchema).min(1).max(REQUIREMENT_CONFLICT_BOUNDS.entries).optional() }).strict();
/** Spec §8.4: an implicit edge, with the write-set conflict behind it (graph.ts buildGraph). */
export const implicitEdgeSchema = z.object({ from: nonempty, to: nonempty, conflicts: z.array(z.object({ a: nonempty, b: nonempty }).strict()).min(1) }).strict();
export const draftBodySchema = z.object({
  draftNo: positive, state: z.enum(DRAFT_STATES), autoRetry: retries, waiting: z.enum(REQUIREMENT_WAITING).nullable(),
  feedback: z.string().nullable(), output: z.union([splitOutputSchema, multiSplitOutputSchema]).nullable(), plan: z.record(z.unknown()).nullable(), draftHash: hash.nullable(),
  reasons: z.array(nonempty), layers: z.array(z.array(nonempty)).nullable(), implicitEdges: z.array(implicitEdgeSchema).nullable(),
  // Spec 2026-11-16 (#265): paths the split added to a task's targetPaths because its success condition named them.
  // Tester #345: or because its goal names a file the base commit lacks (`source: "goal"`, no other writer).
  impliedPathsAdded: z.array(z.union([
    z.object({ taskId: nonempty, path: nonempty, writers: z.array(nonempty).min(1) }).strict(),
    z.object({ taskId: nonempty, path: nonempty, writers: z.array(nonempty).max(0), source: z.literal("goal") }).strict(),
  ])).nullable().default(null),
  // `requirement-revised` (spec §10.3): an earlier clarify round was revised, so the draft no longer follows the requirement.
  reasonCode: z.enum(["split-output-invalid", "split-call-failed", "split-validation-exhausted", "requirement-revised", AGENT_QUOTA_REASON]).nullable(), calls: z.array(callRecordSchema),
}).strict();
export const requirementExportSchema = z.object({
  state: z.enum(["not-due", "pending", "done", "conflict"]), path: z.string().nullable(), commit: commit.nullable(), parent: commit.nullable(), detail: z.string().nullable(),
}).strict();

export type RoundBody = z.infer<typeof roundBodySchema>;
export type DraftBody = z.infer<typeof draftBodySchema>;
export type ClarifyResult = z.infer<typeof clarifyResultSchema>;
export type SplitOutput = z.infer<typeof splitOutputSchema>;
export type MultiSplitOutput = z.infer<typeof multiSplitOutputSchema>;
export type CallRecord = z.infer<typeof callRecordSchema>;
// #644 R8-3 (requirement): the split's parts as the requirement view's drafts carry them, named for the Web.
export type SplitTaskV1 = z.infer<typeof splitTaskSchema>;
export type MultiSplitWriteV1 = z.infer<typeof multiSplitWriteSchema>;
export type MultiSplitTaskV1 = z.infer<typeof multiSplitTaskSchema>;
export type RequirementConflictV1 = z.infer<typeof requirementConflictSchema>;
