import { ControlError } from "./errors.js";
import type { ControlStore } from "./store.js";

export const projectionJournalRetention = 64;

type TransactionState = { initialChangeSeq: number | null };
const transactions = new WeakMap<ControlStore, TransactionState>();

export function beginProjectionTransaction(store: ControlStore): void {
  if (transactions.has(store)) throw new ControlError("control-nested-transaction");
  transactions.set(store, { initialChangeSeq: null });
}

export function finishProjectionTransaction(store: ControlStore): void {
  transactions.delete(store);
}

function safeNext(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value === Number.MAX_SAFE_INTEGER) throw new ControlError("control-sequence-overflow");
  return value + 1;
}

function currentState(store: ControlStore): { changeSeq: number; oldestRetainedSeq: number } {
  const row = store.db.prepare("SELECT change_seq,oldest_retained_seq FROM projection_state WHERE singleton=1").get();
  if (!row) throw new ControlError("control-projection-state-missing");
  return { changeSeq: Number(row.change_seq), oldestRetainedSeq: Number(row.oldest_retained_seq) };
}

function recordInTransaction(store: ControlStore, groupIds: readonly string[]): number {
  const transaction = transactions.get(store);
  if (!transaction) throw new ControlError("control-projection-transaction-missing");
  const state = currentState(store);
  if (groupIds.length === 0) return state.changeSeq;
  // SQLite rolls these writes back with the caller's savepoint. Keep only the sequence from before
  // this transaction's first mark in memory, so a rolled-back mark has no in-memory receipt.
  transaction.initialChangeSeq ??= state.changeSeq;
  const first = state.changeSeq === transaction.initialChangeSeq;
  const changeSeq = first ? safeNext(state.changeSeq) : state.changeSeq;
  const groupVersion = store.db.prepare(`SELECT g.projection_seq,
    EXISTS (SELECT 1 FROM projection_journal j WHERE j.change_seq=? AND j.group_id=g.id) AS recorded
    FROM groups g WHERE g.id=?`);
  const versions = new Map<string, number>();
  for (const groupId of [...new Set(groupIds)].sort()) {
    const row = groupVersion.get(changeSeq, groupId);
    if (!row) throw new ControlError("group-not-found");
    if (row.recorded === 0) versions.set(groupId, safeNext(Number(row.projection_seq)));
  }

  if (first) {
    store.db.prepare("UPDATE projection_state SET change_seq=?,oldest_retained_seq=CASE WHEN oldest_retained_seq=0 THEN ? ELSE oldest_retained_seq END WHERE singleton=1")
      .run(changeSeq, changeSeq);
  }
  for (const [groupId, projectionSeq] of versions) {
    store.db.prepare("UPDATE groups SET projection_seq=? WHERE id=?").run(projectionSeq, groupId);
    store.db.prepare("INSERT INTO projection_journal(change_seq,group_id,projection_seq) VALUES (?,?,?)").run(changeSeq, groupId, projectionSeq);
  }

  if (first) {
    const cutoff = Math.max(1, changeSeq - projectionJournalRetention + 1);
    store.db.prepare("DELETE FROM projection_journal WHERE change_seq < ?").run(cutoff);
    const oldest = store.db.prepare("SELECT MIN(change_seq) AS value FROM projection_journal").get()?.value;
    store.db.prepare("UPDATE projection_state SET oldest_retained_seq=? WHERE singleton=1").run(oldest === null || oldest === undefined ? 0 : Number(oldest));
  }
  return changeSeq;
}

/**
 * #670 orphan GC spec R2.13 / R3.7: a deleted group cannot hold a journal row (its rows FK to `groups`), so the deletion
 * advances `change_seq` alone, with the same cutoff as an ordinary first mark, and the ids are kept in this process's
 * removed list (noteRemovedGroups, after the commit). `readProjectionChanges` answers them as `deletedGroupIds`. A cursor
 * older than the list's window, or a restart (a new epoch), resets as before.
 */
type RemovedList = { entries: Array<{ changeSeq: number; groupIds: string[] }>; prunedThrough: number };
const removedLists = new WeakMap<ControlStore, RemovedList>();

export function recordProjectionRemoval(store: ControlStore, groupIds: readonly string[]): number {
  const transaction = transactions.get(store);
  if (!transaction) throw new ControlError("control-projection-transaction-missing");
  const state = currentState(store);
  if (groupIds.length === 0) return state.changeSeq;
  transaction.initialChangeSeq ??= state.changeSeq;
  const first = state.changeSeq === transaction.initialChangeSeq;
  if (!first) return state.changeSeq;
  const changeSeq = safeNext(state.changeSeq);
  const cutoff = Math.max(1, changeSeq - projectionJournalRetention + 1);
  store.db.prepare("UPDATE projection_state SET change_seq=? WHERE singleton=1").run(changeSeq);
  store.db.prepare("DELETE FROM projection_journal WHERE change_seq < ?").run(cutoff);
  const oldest = store.db.prepare("SELECT MIN(change_seq) AS value FROM projection_journal").get()?.value;
  store.db.prepare("UPDATE projection_state SET oldest_retained_seq=? WHERE singleton=1").run(oldest === null || oldest === undefined ? 0 : Number(oldest));
  return changeSeq;
}

/** After the deleting transaction committed: remember the ids; entries older than the journal's window are dropped. */
export function noteRemovedGroups(store: ControlStore, changeSeq: number, groupIds: readonly string[]): void {
  const list = removedLists.get(store) ?? { entries: [], prunedThrough: 0 };
  list.entries.push({ changeSeq, groupIds: [...groupIds] });
  const cutoff = Math.max(1, changeSeq - projectionJournalRetention + 1);
  for (const entry of list.entries) if (entry.changeSeq < cutoff) list.prunedThrough = Math.max(list.prunedThrough, entry.changeSeq);
  list.entries = list.entries.filter((entry) => entry.changeSeq >= cutoff);
  removedLists.set(store, list);
}

export function recordProjectionChange(store: ControlStore, groupIds: readonly string[]): number {
  if (transactions.has(store)) return recordInTransaction(store, groupIds);
  return store.transaction(() => recordInTransaction(store, groupIds));
}

/** Issue-fixes spec §5.2: whether `store` has a transaction open -- an activity row is written only inside one. */
export function inProjectionTransaction(store: ControlStore): boolean {
  return transactions.has(store);
}

export function readProjectionState(store: ControlStore): { changeSeq: number; oldestRetainedSeq: number } {
  return currentState(store);
}

export function readProjectionChanges(
  store: ControlStore,
  sinceChangeSeq: number,
): { changeSeq: number; resetRequired: boolean; groups: Array<{ groupId: string; projectionSeq: number }>; deletedGroupIds: string[] } {
  if (!Number.isSafeInteger(sinceChangeSeq) || sinceChangeSeq < 0) throw new ControlError("query-invalid");
  const state = currentState(store);
  const removed = removedLists.get(store);
  const resetRequired = sinceChangeSeq > state.changeSeq || (state.oldestRetainedSeq > 0 && sinceChangeSeq < state.oldestRetainedSeq - 1)
    || (removed !== undefined && sinceChangeSeq < removed.prunedThrough);
  // A reset lists every group there is, so a deleted one is simply absent; a delta names it.
  const deletedGroupIds = resetRequired || removed === undefined ? []
    : [...new Set(removed.entries.filter((entry) => entry.changeSeq > sinceChangeSeq).flatMap((entry) => entry.groupIds))].sort();
  const rows = resetRequired
    ? store.db.prepare("SELECT id AS group_id,projection_seq FROM groups ORDER BY id").all()
    : store.db.prepare("SELECT group_id,MAX(projection_seq) AS projection_seq FROM projection_journal WHERE change_seq>? GROUP BY group_id ORDER BY group_id").all(sinceChangeSeq);
  return {
    changeSeq: state.changeSeq,
    resetRequired,
    groups: rows.map((row) => ({ groupId: String(row.group_id), projectionSeq: Number(row.projection_seq) })),
    deletedGroupIds,
  };
}
