import { z } from "zod";
export const safeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const idSchema = z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);

export const taskHistoryKindSchema = z.enum(["archived", "closed"]);
export const storedGroupStateSchema = z.enum(["clarifying", "draft", "ready", "running", "review", "done", "blocked"]);
const stopMode = z.enum(["pause", "shutdown", "handoff"]).nullable();
const stopState = z.enum(["paused", "handoff-pending", "handoff-partial", "handoff-unresolved", "handoff-complete"]).nullable();

export const TASK_HISTORY_EXACT_LIMIT = 32;
export const TASK_HISTORY_PAGE_LIMIT = 100;
const scope = { kind: taskHistoryKindSchema, repoId: idSchema.nullable() };

export const taskHistoryCardSchema = z.object({
  ...scope, groupId: idSchema, repoId: idSchema, storedState: storedGroupStateSchema,
  title: z.string().min(1).optional(), goal: z.string().min(1),
  completion: z.object({ done: safeInteger, total: safeInteger }).strict().optional(),
  branch: z.string().min(1), updatedAt: safeInteger.nullable(),
  stopMode, stopState, recoveryBlockerCount: safeInteger, needsYou: z.literal(false),
}).strict();

const taskHistoryDiagnosticSchema = z.object({
  ...scope, groupId: idSchema, reason: z.string(), requirement: z.boolean().nullable(),
}).strict();

export const taskHistorySchema = z.object({
  ...scope, schema: z.literal("orca-control-task-history-v1"), epoch: z.string().min(1).max(200),
  generation: safeInteger, changeSeq: safeInteger, resetRequired: z.boolean(),
  cards: z.array(taskHistoryCardSchema).max(TASK_HISTORY_PAGE_LIMIT),
  unreadable: z.array(taskHistoryDiagnosticSchema).max(TASK_HISTORY_PAGE_LIMIT),
  nextCursor: z.string().min(1).nullable(),
}).strict();

export type TaskHistoryCard = z.infer<typeof taskHistoryCardSchema>;
export type TaskHistoryDiagnostic = z.infer<typeof taskHistoryDiagnosticSchema>;
export type TaskHistoryV1 = z.infer<typeof taskHistorySchema>;
export type TaskHistoryScope = Pick<TaskHistoryV1, "repoId" | "kind">;
export type TaskHistoryRead = TaskHistoryScope & ({ cursor: string | null } | { ids: readonly string[] });

/** Absence in an exact read means something only after the whole response answers the requested scope and mode. */
export function readTaskHistoryResponse(value: unknown, ask: TaskHistoryRead): TaskHistoryV1 | null {
  const parsed = taskHistorySchema.safeParse(value);
  if (!parsed.success) return null;
  const answer = parsed.data;
  if (answer.kind !== ask.kind || answer.repoId !== ask.repoId) return null;
  const exact = "ids" in ask ? new Set(ask.ids) : null;
  if (exact !== null && (answer.resetRequired || answer.nextCursor !== null)) return null;
  const size = answer.cards.length + answer.unreadable.length;
  if (answer.resetRequired && (size !== 0 || answer.nextCursor !== null)) return null;
  if (size > TASK_HISTORY_PAGE_LIMIT || ("cursor" in ask && !answer.resetRequired && answer.nextCursor !== null
      && ask.cursor === answer.nextCursor)) return null;
  const seen = new Set<string>();
  for (const rows of [answer.cards, answer.unreadable]) for (const row of rows) {
    if (row.kind !== ask.kind || (ask.repoId !== null && row.repoId !== ask.repoId)
        || (exact !== null && !exact.has(row.groupId)) || seen.has(row.groupId)) return null;
    seen.add(row.groupId);
  }
  return answer;
}
