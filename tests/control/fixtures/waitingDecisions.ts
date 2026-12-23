import { insertPendingDecisions } from "../../../src/control/pendingDecisions.js";
import { pendingIdOf, type PendingEntry } from "../../../src/control/runLedger.js";
import type { ControlStore } from "../../../src/control/store.js";

/** A store holds rows that wait for a person only from landings before 2026-12-23 (landed-undo spec R5, R6): these are such rows. */
export function makeWaiting(store: ControlStore, pendingIds: readonly string[] | "all" = "all"): void {
  const ids = pendingIds === "all" ? store.db.prepare("SELECT id FROM pending_decisions").all().map((row) => String(row.id)) : pendingIds;
  for (const id of ids) store.db.prepare("UPDATE pending_decisions SET state='pending',body=json_remove(body,'$.allowed') WHERE id=?").run(id);
}

/** Called inside the caller's transaction, as the landing's insert is; a row already there is left as it is. */
export function insertWaitingDecisions(store: ControlStore, groupId: string, runId: string, pending: readonly PendingEntry[]): void {
  const added = pending.filter((entry) => store.db.prepare("SELECT 1 FROM pending_decisions WHERE id=?").get(entry.pendingId) === undefined);
  insertPendingDecisions(store, groupId, runId, added, 0);
  makeWaiting(store, added.map((entry) => entry.pendingId));
}

/** What a landing before that change left for a person: entries refused only because their undo.how was not a command. */
export function leaveForPerson(store: ControlStore, runId: string, entries: readonly unknown[], groupId = "g"): void {
  store.transaction(() => insertWaitingDecisions(store, groupId, runId, entries.map((entry, entryIndex) => ({
    pendingId: pendingIdOf(runId, entryIndex), ledgerRun: runId, entryIndex, entry, reason: 'tier-0: undo.how is not executable: "revert it"',
    at: "2026-12-01T00:00:00.000Z", evidence: [`run ${runId}`],
  }))));
}
