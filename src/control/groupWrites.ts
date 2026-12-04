import { ControlError } from "./errors.js";
import { inProjectionTransaction, recordProjectionChange } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";

/** Persist an encoded group body and invalidate the projections that read it. */
export function writeGroupBodyInTransaction(store: ControlStore, groupId: string, body: string, dependentGroups: readonly string[] = []): void {
  if (!inProjectionTransaction(store)) throw new ControlError("control-projection-transaction-missing");
  store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(body, groupId);
  recordProjectionChange(store, [groupId, ...dependentGroups]);
}

/** Join the owning transaction or open a short one for an already encoded body. */
export function writeGroupBody(store: ControlStore, groupId: string, body: string): void {
  const write = () => writeGroupBodyInTransaction(store, groupId, body);
  if (inProjectionTransaction(store)) write();
  else store.transaction(write);
}
