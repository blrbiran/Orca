import { ControlError } from "./errors.js";
import { inProjectionTransaction, recordProjectionChange } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";

/** Persist a group body and its invalidation under the caller's write transaction. */
export function writeGroupBodyInTransaction(store: ControlStore, groupId: string, body: string): void {
  if (!inProjectionTransaction(store)) throw new ControlError("control-projection-transaction-missing");
  store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(body, groupId);
  recordProjectionChange(store, [groupId]);
}
