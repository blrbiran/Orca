import { hasTokenPolicy } from "./fundedAllowance.js";
import { readGroup, readWork, saveGroup, saveWork } from "./queries.js";
import type { ControlStore } from "./store.js";

/**
 * #644 round eight (spec 2026-12-09 §4 finding 9, controller): how many context hand-offs in a row a task is continued
 * from automatically. Each continuation starts a fresh context, so a task that crosses its threshold this many times in a
 * row is not converging and a person should look.
 */
export const CONTEXT_CONTINUATION_LIMIT = 3;
export const CONTEXT_CONTINUATIONS_EXHAUSTED = "context-continuations-exhausted";

/** The work item's record of its automatic context continuations (absent until the first one). */
export interface ContextContinuationMark {
  /** Consecutive automatic continuations, the newest included. */
  count: number;
  /** The run the newest one continues from. */
  predecessorRunId: string;
  /** Set when a hand-off found the limit reached: the task stays `held` for a person. */
  held?: typeof CONTEXT_CONTINUATIONS_EXHAUSTED;
  /** The run it found that on: the mark outlives it, and a later hold of the task has its own reason. */
  heldRunId?: string;
}

/** What a held task says when that limit is why it waits; null for any other held task. */
export function contextLimitNote(work: { contextContinuation?: unknown; currentRunId?: unknown } | undefined): string | null {
  const mark = work?.contextContinuation as ContextContinuationMark | undefined;
  return mark?.held === CONTEXT_CONTINUATIONS_EXHAUSTED && mark.heldRunId === work?.currentRunId
    ? `This task reached its context limit ${mark.count + 1} times in a row and is not converging. Continue it, or split it into smaller tasks.` : null;
}

/** Whether a handoff request was raised by the context watermark (contextControl.ts writes its outbox row with origin "context"). */
export function isContextRequest(store: ControlStore, requestId: string): boolean {
  return store.db.prepare(`SELECT 1 FROM outbox WHERE kind='handoff-request' AND json_valid(body)
    AND json_extract(body,'$.requestId')=? AND json_extract(body,'$.origin')='context'`).get(requestId) !== undefined;
}

/**
 * #644 round eight (spec 2026-12-09 §4 finding 9): a run a context hand-off settled recoverable is continued from its
 * checkpoint at once, through the allowance continuation a live-ceiling stop uses (usagePause.ts classifyCeilingStop):
 * the task is `ready` with `allowancePredecessorRunId`, and stepA2 continues the stopped run's work on the next claim.
 * Call inside the settle transaction, after terminaliseRun left the task `held`.
 *
 * At most CONTEXT_CONTINUATION_LIMIT in a row: the chain continues only when the settling run is the one claimed right
 * after the previous automatic continuation's predecessor and no person registered it; anything else (a retry, a person's
 * continue, a run that ended another way in between) starts the count again. Past the limit the task stays `held` and its
 * mark says why. Only for a group under the optional token policy, whose `held` task has released its funding as the
 * allowance path expects; a legacy fixed-allocation group keeps today's `held` (its continuation needs a person's command).
 * A stopped group, or a task not left `held` on this run, is not touched.
 */
export function continueAfterContextHandoff(store: ControlStore, groupId: string, requestId: string, runId: string): "continued" | "exhausted" | null {
  if (!isContextRequest(store, requestId)) return null;
  const runRow = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  if (runRow === undefined) return null;
  const run = JSON.parse(String(runRow.body)) as { workItemId: string; state: string; recoverable?: unknown; checkpointId?: unknown; continuationIntentId?: unknown };
  if (run.state !== "settled-recoverable" || run.recoverable !== true || typeof run.checkpointId !== "string") return null;
  if (!hasTokenPolicy(store, groupId)) return null;
  const group = readGroup(store, groupId);
  if (group.stopped || store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(groupId) !== undefined) return null;
  const work = readWork(store, groupId, run.workItemId) as unknown as Record<string, unknown> & { status: string; currentRunId?: unknown; contextContinuation?: ContextContinuationMark };
  if (work.status !== "held" || work.currentRunId !== runId) return null;
  const prior = work.contextContinuation;
  const previousRun = store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? AND rowid<(SELECT rowid FROM runs WHERE id=?) ORDER BY rowid DESC LIMIT 1")
    .get(groupId, run.workItemId, runId);
  const chained = prior !== undefined && previousRun !== undefined && String(previousRun.id) === prior.predecessorRunId
    && (run.continuationIntentId === undefined || run.continuationIntentId === null);
  const count = (chained ? prior.count : 0) + 1;
  if (count > CONTEXT_CONTINUATION_LIMIT) {
    work.contextContinuation = { count: count - 1, predecessorRunId: prior!.predecessorRunId, held: CONTEXT_CONTINUATIONS_EXHAUSTED, heldRunId: runId };
    saveWork(store, groupId, work as never);
    return "exhausted";
  }
  work.status = "ready";
  work.allowancePredecessorRunId = runId;
  work.contextContinuation = { count, predecessorRunId: runId };
  saveWork(store, groupId, work as never);
  const after = readGroup(store, groupId) as ReturnType<typeof readGroup> & { status?: string };
  if (after.status !== "blocked") { after.status = "running"; saveGroup(store, after); }
  return "continued";
}
