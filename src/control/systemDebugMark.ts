import { z } from "zod";
import { ControlError } from "./errors.js";
import { idSchema, safeInteger } from "./schema.js";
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

const settledSchema = z.object({ state: z.string().min(1), at: z.number().int(), detail: z.string().nullable() }).strict();
const systemDebugMarkSchema = z.object({
  source: systemDebugSourceSchema, stackOn: z.string().min(1).nullable(), inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  settled: settledSchema.nullable(),
  // Checks spec 2026-10-22 §6.1: when Orca opened it (a review's 24 h admission rule), and a review's inputs.
  openedAt: z.number().int().optional(),
  review: z.object({ inputDir: z.string().min(1), inputSha256: z.string().regex(/^[a-f0-9]{64}$/), groups: z.array(z.string().min(1)).min(1), budgetTokens: z.number().int().positive() }).strict().optional(),
}).strict();
export type SystemDebugMark = z.infer<typeof systemDebugMarkSchema>;

/** A group body's system debug mark; null on any other group. A mark that does not parse blocks by name. */
export function readSystemDebugMark(group: unknown): SystemDebugMark | null {
  if (typeof group !== "object" || group === null || !Object.hasOwn(group, "systemDebug")) return null;
  const parsed = systemDebugMarkSchema.safeParse((group as { systemDebug: unknown }).systemDebug);
  if (!parsed.success) throw new ControlError("recovery-blocked", "system-debug-mark-invalid");
  return parsed.data;
}

/** An unsettled judge's terminal state determines its source group's criteria-review summary. */
export function criteriaReviewTerminalDependents(db: DatabaseSync, groupId: string, body: unknown): string[] {
  if (!groupId.startsWith("sysdebug-criteria-review-")) return [];
  let mark: ReturnType<typeof readSystemDebugMark>;
  try { mark = readSystemDebugMark(body); } catch { return []; } // The summary skips invalid marks too.
  if (mark === null || mark.settled !== null || mark.source.kind !== "criteria-review" || mark.source.taskId === null) return [];
  return db.prepare("SELECT 1 FROM groups WHERE id=?").get(mark.source.groupId) === undefined ? [] : [mark.source.groupId];
}
