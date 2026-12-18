import { ControlError } from "./errors.js";
import { inProjectionTransaction, recordProjectionChange, recordProjectionRemoval } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";

type GroupAuthority = { revision: number; graphVersion: number };
type GroupBodyWrite = Partial<GroupAuthority> & { dependentGroups?: readonly string[] };

function requireTransaction(store: ControlStore): void {
  if (!inProjectionTransaction(store)) throw new ControlError("control-projection-transaction-missing");
}

/** Persist an encoded group body and invalidate the projections that read it. The caller owns any CAS. */
export function writeGroupBodyInTransaction(store: ControlStore, groupId: string, body: string, options: GroupBodyWrite = {}): void {
  requireTransaction(store);
  const columns = ["body=?"], values: Array<string | number> = [body];
  if (options.revision !== undefined) { columns.push("revision=?"); values.push(options.revision); }
  if (options.graphVersion !== undefined) { columns.push("graph_version=?"); values.push(options.graphVersion); }
  store.db.prepare(`UPDATE groups SET ${columns.join(",")} WHERE id=?`).run(...values, groupId);
  recordProjectionChange(store, [groupId, ...(options.dependentGroups ?? [])]);
}

/** Join the owning transaction or open a short one for an already encoded body. */
export function writeGroupBody(store: ControlStore, groupId: string, body: string, options?: GroupBodyWrite): void {
  const write = () => writeGroupBodyInTransaction(store, groupId, body, options);
  if (inProjectionTransaction(store)) write();
  else store.transaction(write);
}

/** The creating transaction owns the row, its child records and its first projection. */
export function insertGroupInTransaction(store: ControlStore, groupId: string, body: string, authority: GroupAuthority): void {
  requireTransaction(store);
  store.db.prepare("INSERT INTO groups(id,revision,graph_version,projection_seq,body) VALUES (?,?,?,0,?)")
    .run(groupId, authority.revision, authority.graphVersion, body);
  recordProjectionChange(store, [groupId]);
}

/**
 * #670 orphan GC spec §6: the only deletion of `groups` rows. The caller (orphanRows.ts) has deleted every child row in
 * the same transaction; the deletion advances `change_seq` without a journal row (a deleted group cannot hold one), and
 * the caller names the ids to delta readers after the commit (noteRemovedGroups).
 */
export function deleteGroupsInTransaction(store: ControlStore, groupIds: readonly string[]): { count: number; changeSeq: number } {
  requireTransaction(store);
  const count = Number(store.db.prepare("DELETE FROM groups WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(groupIds)).changes);
  return { count, changeSeq: recordProjectionRemoval(store, groupIds) };
}
