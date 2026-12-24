import { insertPendingDecisions } from "../../../src/control/pendingDecisions.js";
import type { PendingEntry } from "../../../src/control/runLedger.js";
import type { ControlStore } from "../../../src/control/store.js";

/** What a person's reject left before 2026-12-24: the row a correction still names by its `pendingId`. Nothing writes one now. */
export function insertRejectedDecisions(store: ControlStore, groupId: string, runId: string, entries: readonly PendingEntry[]): void {
  insertPendingDecisions(store, groupId, runId, entries, 0);
  for (const { pendingId } of entries) store.db.prepare(
    "UPDATE pending_decisions SET state='rejected',body=json_set(json_remove(body,'$.allowed'),'$.correctionId','c_0123456789abcdef') WHERE id=?").run(pendingId);
}
