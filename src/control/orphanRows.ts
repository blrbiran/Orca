import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deleteGroupsInTransaction } from "./groupWrites.js";
import { noteRemovedGroups } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";

/**
 * #670 orphan GC spec §6, R2.7, R2.8, R2.10, R3.6: the rows a reclaimed group takes with it, exported then deleted in one
 * transaction. Every statement names its table literally (`tests/control/artifactReclaim.test.ts` reads `DELETE FROM`).
 *
 * Key sets (JSON arrays bound by name): `groups` (S), `runs` (their runs), `flows` (their flow runs), `handoffs` (their
 * handoff requests). A row goes when ANY owner column is in its key set; the planner has already held every group that
 * a row also ties to something outside S (orphanReclaim.ts), so "any" and "all" agree on what is deleted here.
 */
export type OwnerKind = "group" | "run" | "flow" | "handoff";
export interface DeleteTable { table: string; owners: ReadonlyArray<{ kind: OwnerKind; column: string }>; sql: string }

const own = (kind: OwnerKind, column: string) => ({ kind, column });
const set = { group: "groups", run: "runs", flow: "flows", handoff: "handoffs" } as const;

/** Child first: every table is deleted before any table it references. `groups` itself is groupWrites.ts's. */
export const ORPHAN_DELETE_TABLES: readonly DeleteTable[] = [
  { table: "flow_feedback", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM flow_feedback WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "flow_decisions", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM flow_decisions WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "effect_records", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM effect_records WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "rerun_plans", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM rerun_plans WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "step_heads", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM step_heads WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "step_executions", owners: [own("flow", "flow_run_id"), own("group", "child_group_id")], sql: "DELETE FROM step_executions WHERE flow_run_id IN (SELECT value FROM json_each(:flows)) OR child_group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "flow_messages", owners: [own("flow", "flow_run_id")], sql: "DELETE FROM flow_messages WHERE flow_run_id IN (SELECT value FROM json_each(:flows))" },
  { table: "flow_runs", owners: [own("group", "group_id")], sql: "DELETE FROM flow_runs WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "handoff_request_joins", owners: [own("handoff", "request_id"), own("handoff", "joined_request_id")], sql: "DELETE FROM handoff_request_joins WHERE request_id IN (SELECT value FROM json_each(:handoffs)) OR joined_request_id IN (SELECT value FROM json_each(:handoffs))" },
  { table: "handoff_requests", owners: [own("group", "group_id"), own("run", "run_id")], sql: "DELETE FROM handoff_requests WHERE group_id IN (SELECT value FROM json_each(:groups)) OR run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "attempt_evidence", owners: [own("run", "run_id")], sql: "DELETE FROM attempt_evidence WHERE run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "checkpoints", owners: [own("run", "run_id")], sql: "DELETE FROM checkpoints WHERE run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "context_latches", owners: [own("run", "run_id")], sql: "DELETE FROM context_latches WHERE run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "context_observations", owners: [own("run", "run_id")], sql: "DELETE FROM context_observations WHERE run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "usage_events", owners: [own("run", "run_id")], sql: "DELETE FROM usage_events WHERE run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "funded_allowances", owners: [own("run", "run_id"), own("group", "group_id")], sql: "DELETE FROM funded_allowances WHERE run_id IN (SELECT value FROM json_each(:runs)) OR group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "pending_decisions", owners: [own("run", "run_id"), own("group", "group_id")], sql: "DELETE FROM pending_decisions WHERE run_id IN (SELECT value FROM json_each(:runs)) OR group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "work_grant_top_ups", owners: [own("group", "group_id"), own("run", "from_run_id")], sql: "DELETE FROM work_grant_top_ups WHERE group_id IN (SELECT value FROM json_each(:groups)) OR from_run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "flagged_decisions", owners: [own("group", "group_id"), own("run", "run_id")], sql: "DELETE FROM flagged_decisions WHERE group_id IN (SELECT value FROM json_each(:groups)) OR run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "activity", owners: [own("group", "group_id"), own("run", "run_id")], sql: "DELETE FROM activity WHERE group_id IN (SELECT value FROM json_each(:groups)) OR run_id IN (SELECT value FROM json_each(:runs))" },
  { table: "budget_proposals", owners: [own("group", "group_id")], sql: "DELETE FROM budget_proposals WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "estimates", owners: [own("group", "group_id")], sql: "DELETE FROM estimates WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "execution_snapshots", owners: [own("group", "group_id")], sql: "DELETE FROM execution_snapshots WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "group_edges", owners: [own("group", "from_group"), own("group", "to_group")], sql: "DELETE FROM group_edges WHERE from_group IN (SELECT value FROM json_each(:groups)) OR to_group IN (SELECT value FROM json_each(:groups))" },
  { table: "group_orchestration", owners: [own("group", "group_id")], sql: "DELETE FROM group_orchestration WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "projection_journal", owners: [own("group", "group_id")], sql: "DELETE FROM projection_journal WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "requirement_drafts", owners: [own("group", "group_id")], sql: "DELETE FROM requirement_drafts WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "requirement_rounds", owners: [own("group", "group_id")], sql: "DELETE FROM requirement_rounds WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "token_policies", owners: [own("group", "group_id")], sql: "DELETE FROM token_policies WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "work_items", owners: [own("group", "group_id")], sql: "DELETE FROM work_items WHERE group_id IN (SELECT value FROM json_each(:groups))" },
  { table: "runs", owners: [own("group", "group_id"), own("run", "id")], sql: "DELETE FROM runs WHERE group_id IN (SELECT value FROM json_each(:groups))" },
];

/** FK children of a group that are live state: present means the group is held, never deleted (spec §6, predicate 6). */
export const ORPHAN_HOLD_IF_PRESENT_TABLES = ["stop_intents", "spend_cap_blocks"] as const;

/** Parent first, for the export (R3.6). The export DDL has no constraints, so the order is for a reader, not for SQLite. */
const EXPORT_ORDER = ["groups", "runs", "flow_runs", "flow_messages", "handoff_requests"];

export interface OrphanKeys { groups: string[]; runs: string[]; flows: string[]; handoffs: string[] }

/** The named parameters every statement may use (unused ones are ignored by binding them all). */
export function params(keys: OrphanKeys): Record<string, string> {
  return { groups: JSON.stringify(keys.groups), runs: JSON.stringify(keys.runs), flows: JSON.stringify(keys.flows), handoffs: JSON.stringify(keys.handoffs) };
}

/** Only the names a statement uses (node:sqlite refuses an unknown named parameter). */
export function bindFor(sql: string, all: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(all).filter(([name]) => sql.includes(`:${name}`)));
}

function whereOf(entry: DeleteTable): string { return entry.sql.slice(entry.sql.indexOf(" WHERE ") + 1); }

/** The export directory under the state directory (0700), and a fresh 0600 file in it, created under a staging name. */
export const ORPHAN_EXPORT_DIR = "orphan-reclaim";
function createExportFile(stateDir: string, at: number): string {
  const dir = join(stateDir, ORPHAN_EXPORT_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const base = join(dir, `${at}`);
  let path = `${base}.sqlite`;
  for (let n = 1; existsSync(path); n++) path = `${base}-${n}.sqlite`;
  const staging = mkdtempSync(join(dir, ".staging-"));
  try {
    chmodSync(staging, 0o700);
    const staged = join(staging, "export.sqlite");
    writeFileSync(staged, "", { mode: 0o600 });
    chmodSync(staged, 0o600);
    renameSync(staged, path);
  } finally { rmSync(staging, { recursive: true, force: true }); }
  return path;
}

export interface RowDeletion { exportPath: string; changeSeq: number; rows: Record<string, number> }

/**
 * One synchronous section (R3.6): ATTACH → BEGIN → export INSERTs → DELETEs (child first) → `extra` (the pass's meta
 * rows) → COMMIT → DETACH. A failure rolls everything back and removes the export file; nothing is deleted.
 */
export function exportAndDeleteOrphanRows(store: ControlStore, keys: OrphanKeys, at: number, extra: (exportPath: string) => void): RowDeletion {
  const exportPath = createExportFile(store.stateDir, at);
  const db = store.db;
  let committed = false;
  try {
    // Review N3: inside the try, so a refused attach leaves no empty export behind.
    db.prepare("ATTACH DATABASE ? AS orphan_export").run(exportPath);
    const tables = [...EXPORT_ORDER, ...ORPHAN_DELETE_TABLES.map((entry) => entry.table).filter((table) => !EXPORT_ORDER.includes(table))];
    for (const table of tables) {
      const columns = (db.prepare(`PRAGMA main.table_info("${table}")`).all() as Array<{ name: unknown }>).map((row) => `"${String(row.name).replaceAll('"', '""')}"`);
      db.exec(`CREATE TABLE orphan_export."${table}" (${columns.join(", ")})`);
    }
    const bound = params(keys);
    const result = store.transaction(() => {
      const rows: Record<string, number> = {};
      const groupsWhere = "WHERE id IN (SELECT value FROM json_each(:groups))";
      for (const table of tables) {
        const where = table === "groups" ? groupsWhere : whereOf(ORPHAN_DELETE_TABLES.find((entry) => entry.table === table)!);
        db.prepare(`INSERT INTO orphan_export."${table}" SELECT * FROM main."${table}" ${where}`).run(bindFor(where, bound));
      }
      for (const entry of ORPHAN_DELETE_TABLES) rows[entry.table] = Number(db.prepare(entry.sql).run(bindFor(entry.sql, bound)).changes);
      const deleted = deleteGroupsInTransaction(store, keys.groups);
      rows.groups = deleted.count;
      extra(exportPath);
      return { rows, changeSeq: deleted.changeSeq };
    });
    committed = true;
    if (keys.groups.length > 0) noteRemovedGroups(store, result.changeSeq, keys.groups);
    return { exportPath, changeSeq: result.changeSeq, rows: result.rows };
  } finally {
    try { db.exec("DETACH DATABASE orphan_export"); } catch { /* not attached: the attach itself failed */ }
    if (!committed) rmSync(exportPath, { force: true });
  }
}
