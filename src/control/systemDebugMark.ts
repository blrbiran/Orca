import { z } from "zod";
import { ControlError } from "./errors.js";
import { idSchema, partialSelectionSchema, safeInteger } from "./schema.js";
import type { DatabaseSync } from "node:sqlite";

// System debug task spec 2026-10-21 §2: a debug group Orca opens itself (ladder level 2, a red integration check, a
// flagged test change), never over HTTP. The facts are code-built lines; the checks are what the debug task is held to.
// Checks spec 2026-10-22 §6.1: a model review has no single source group, so the source is a union on `kind`; the three
// group-sourced kinds keep their exact shape (and so their ids).
export const SYSTEM_DEBUG_SOURCE_KINDS = ["ladder", "integration-check", "criteria-review", "model-review", "model-review-finding"] as const;
const groupSourceSchema = <K extends "ladder" | "integration-check" | "criteria-review">(kind: K) =>
  z.object({ kind: z.literal(kind), groupId: idSchema, taskId: idSchema.nullable(), runId: idSchema.nullable() }).strict();
const commitSchema = z.string().regex(/^[a-f0-9]{40}([a-f0-9]{24})?$/);
export const systemDebugSourceSchema = z.discriminatedUnion("kind", [
  groupSourceSchema("ladder"), groupSourceSchema("integration-check"), groupSourceSchema("criteria-review"),
  // The review of the range from..to on target; runSeq makes each attempt at a range its own group (§5.4).
  z.object({ kind: z.literal("model-review"), repoId: idSchema, target: z.string().min(1), from: commitSchema, to: commitSchema, runSeq: safeInteger.positive() }).strict(),
  // A major finding's fix (§6.5).
  z.object({ kind: z.literal("model-review-finding"), repoId: idSchema, reviewGroupId: idSchema, findingId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }).strict(),
]);
export type SystemDebugSource = z.infer<typeof systemDebugSourceSchema>;

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const profile = z.object({ profileId: idSchema, profileHash: hash }).strict();
const workerChoice = z.object({ kind: z.literal("worker"), taskId: idSchema, partial: partialSelectionSchema }).strict();
export const modelReviewAdmissionSchema = z.object({
  profileGroupId: idSchema,
  operatorId: z.string().min(1).nullable(),
  profiles: z.object({ estimator: profile.nullable(), worker: profile, handoff: profile, goalReview: profile }).strict(),
  budgetMode: z.enum(["strict", "soft"]),
  contextPolicy: z.object({ handoffAtContextTokens: safeInteger.positive().nullable() }).strict(),
  choice: z.union([
    z.object({ kind: z.enum(["review", "default", "reconcile"]), partial: partialSelectionSchema }).strict(),
    workerChoice,
  ]).nullable(),
  workerFallback: workerChoice.optional(),
  reconcileRefusal: z.string().min(1).max(500).optional(),
}).strict();
export type ModelReviewAdmission = z.infer<typeof modelReviewAdmissionSchema>;

const settledSchema = z.object({ state: z.string().min(1), at: z.number().int(), detail: z.string().nullable() }).strict();
const systemDebugMarkSchema = z.object({
  source: systemDebugSourceSchema, stackOn: z.string().min(1).nullable(), inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  settled: settledSchema.nullable(),
  // Checks spec 2026-10-22 §6.1: when Orca opened it (a review's 24 h admission rule), and a review's inputs.
  openedAt: z.number().int().optional(),
  review: z.object({
    inputDir: z.string().min(1), inputSha256: hash, groups: z.array(z.string().min(1)).min(1), budgetTokens: z.number().int().positive(),
    admission: modelReviewAdmissionSchema.optional(),
  }).strict().optional(),
}).strict();
export type SystemDebugMark = z.infer<typeof systemDebugMarkSchema>;

export const MODEL_REVIEW_ADMIT_MS = 24 * 60 * 60 * 1000;

export function modelReviewAdmissionExpired(mark: SystemDebugMark | null, at: number): boolean {
  return mark?.source.kind === "model-review" && mark.openedAt !== undefined && at - mark.openedAt >= MODEL_REVIEW_ADMIT_MS;
}

/** Model reviews produce an Orca findings record and keep their own branch. */
export function refuseModelReviewDelivery(mark: SystemDebugMark | null, delivery: string): void {
  if (mark?.source.kind === "model-review" && delivery !== "keep") throw new ControlError("integration-invalid", "model-review-read-only");
}

// Only these two inventories are looked up by parent. Keep the pump's complete inventory independent.
export const DEBUG_PARENT_INDEX = "groups_debug_parent";
export const DEBUG_PARENT_ROWS = "(id GLOB 'sysdebug-ladder-*' OR id GLOB 'sysdebug-criteria-review-*')";

const once = (object: string, key: string) => {
  const needle = `'"${key}"'`;
  const first = `instr(${object}, ${needle})`;
  return `(${first}>0 AND instr(substr(${object}, ${first}+${key.length + 2}), ${needle})=0)`;
};

// SQLite and JSON.parse disagree about duplicate keys and maximum depth. Index a parent only when each key on the
// path occurs once in its containing object and the body has no Unicode escape that could spell it another way.
// Text coincidences may move a row to NULL, never lose it. CASE, not AND ordering, protects extraction on bad rows.
const mark = "json_extract(body,'$.systemDebug')";
const source = "json_extract(body,'$.systemDebug.source')";
const parent = "'$.systemDebug.source.groupId'";
export const DEBUG_PARENT_KEY = `CASE WHEN json_valid(body) AND instr(body,char(0))=0 AND instr(body,char(92)||'u')=0 THEN CASE
 WHEN json_type(body,${parent})='text' AND ${once("body", "systemDebug")}
 AND ${once(mark, "source")} AND ${once(source, "groupId")} THEN json_extract(body,${parent}) END END`;
const indexed = `ON groups(${DEBUG_PARENT_KEY}) WHERE ${DEBUG_PARENT_ROWS}`;
export const DEBUG_PARENT_INDEX_SQL = `CREATE INDEX ${DEBUG_PARENT_INDEX} ${indexed}`;
export const INSTALL_DEBUG_PARENT_INDEX_SQL = `CREATE INDEX IF NOT EXISTS ${DEBUG_PARENT_INDEX} ${indexed}`;

/** A group body's system debug mark; null on any other group. A mark that does not parse blocks by name. */
export function readSystemDebugMark(group: unknown): SystemDebugMark | null {
  if (typeof group !== "object" || group === null || !Object.hasOwn(group, "systemDebug")) return null;
  const parsed = systemDebugMarkSchema.safeParse((group as { systemDebug: unknown }).systemDebug);
  if (!parsed.success) throw new ControlError("recovery-blocked", "system-debug-mark-invalid");
  return parsed.data;
}

export const CRITERIA_REVIEW_BUDGET_EXHAUSTED = "budget-exhausted";

type CriteriaJudgeMark = Pick<SystemDebugMark, "source" | "settled">;

/** A completed execution may leave the parent flag without a verdict. */
export function criteriaJudgeSettlement(mark: CriteriaJudgeMark | null | undefined): "verdict" | "no-verdict" | null {
  if (mark?.source.kind !== "criteria-review") return null;
  switch (mark.settled?.state) {
    case "justified": case "restored": return "verdict";
    case "unfinished": case "debug-failed": case "confirm-refused": case "superseded": case "fold-refused": case "verdict-unknown": return "no-verdict";
    default: return null;
  }
}

export function closedJudgeWithoutVerdict(status: unknown, mark: CriteriaJudgeMark | null | undefined, hasActiveRun: () => boolean): boolean {
  return status === "done" && criteriaJudgeSettlement(mark) === "no-verdict" && !hasActiveRun();
}

export function isCriteriaReviewGroup(group: unknown): boolean {
  return (group as { systemDebug?: { source?: { kind?: unknown } } } | null)?.systemDebug?.source?.kind === "criteria-review";
}

/** An unsettled judge's terminal state determines its source group's criteria-review summary. */
export function criteriaReviewTerminalDependents(db: DatabaseSync, groupId: string, body: unknown): string[] {
  if (!groupId.startsWith("sysdebug-criteria-review-")) return [];
  let mark: ReturnType<typeof readSystemDebugMark>;
  try { mark = readSystemDebugMark(body); } catch { return []; } // The summary skips invalid marks too.
  if (mark === null || mark.settled !== null || mark.source.kind !== "criteria-review" || mark.source.taskId === null) return [];
  return db.prepare("SELECT 1 FROM groups WHERE id=?").get(mark.source.groupId) === undefined ? [] : [mark.source.groupId];
}
