import { pendingEntrySchema, type PendingEntry } from "./runLedger.js";
import type { ControlStore } from "./store.js";

export interface PendingDecisionRow {
  pendingId: string;
  groupId: string;
  runId: string;
  /**
   * `allowed`: kept, no ledger line; stored `approved` with body `allowed`. Orca settles every entry this way now; `approved`,
   * `rejected` and a person's `allowed` are answers given before 2026-12-24, when a person still answered these.
   */
  state: "approved" | "rejected" | "allowed";
  entry: PendingEntry;
  approvedId: string | null;
  correctionId: string | null;
  allowed: PendingAllowed | null;
}

export interface PendingAllowed { by: string; via: string; at: number; commandId: string | null; allowanceId: string | null }

type Stored = { id: string; group_id: string; run_id: string; state: "approved" | "rejected"; body: string };
const COLUMNS = "id,group_id,run_id,state,body";

function toRow(row: Stored): PendingDecisionRow {
  const body = JSON.parse(row.body) as Record<string, unknown>;
  const { approvedId, correctionId, allowed, ...entry } = body;
  const allowedBy = allowed !== undefined && allowed !== null && typeof allowed === "object" ? allowed as PendingAllowed : null;
  return {
    pendingId: row.id, groupId: row.group_id, runId: row.run_id, state: row.state === "approved" && allowedBy !== null ? "allowed" : row.state,
    entry: pendingEntrySchema.parse(entry) as PendingEntry,
    approvedId: typeof approvedId === "string" ? approvedId : null,
    correctionId: typeof correctionId === "string" ? correctionId : null,
    allowed: allowedBy,
  };
}

/**
 * The decisions a landing could not write to the ledger. Landed-undo spec 2026-12-23 R5: the work has landed and only the form
 * of the note about it is wrong, so no person is asked: each row is settled as it is inserted, with its text and reason
 * kept. Rows from before that were settled by schema 31. Called inside the caller's transaction; a re-run of the same
 * landing keeps the first body per id.
 */
export function insertPendingDecisions(store: ControlStore, groupId: string, runId: string, pending: readonly PendingEntry[], at: number): void {
  const allowed: PendingAllowed = { by: "orca", via: "landing", at, commandId: null, allowanceId: null };
  const insert = store.db.prepare(
    "INSERT INTO pending_decisions(id,group_id,run_id,ledger_run,entry_index,state,body) VALUES (?,?,?,?,?,'approved',?) ON CONFLICT(id) DO NOTHING");
  for (const p of pending) insert.run(p.pendingId, groupId, runId, p.ledgerRun, p.entryIndex, JSON.stringify({ ...pendingEntrySchema.parse(p), allowed }));
}

export function listPendingDecisions(store: ControlStore, groupId: string): PendingDecisionRow[] {
  const rows = store.db.prepare(`SELECT ${COLUMNS} FROM pending_decisions WHERE group_id=? ORDER BY run_id,ledger_run,entry_index`).all(groupId) as Stored[];
  return rows.map(toRow);
}

export function readPendingDecision(store: ControlStore, pendingId: string): PendingDecisionRow | null {
  const row = store.db.prepare(`SELECT ${COLUMNS} FROM pending_decisions WHERE id=?`).get(pendingId) as Stored | undefined;
  return row ? toRow(row) : null;
}
