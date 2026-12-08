import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { ARTIFACT_HOLDER_TABLES, type TableRetention } from "./artifactReclaim.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { terminalCountNames } from "./terminalCountsSchema.js";

/**
 * Tester #560 / #591 criterion 3 (spec 2026-12-02-control-db-retention-remainder-design.md §3.1, Revision 1 R1.11): what the
 * control database holds, table by table, and its page facts -- read on a connection the caller opened read-only. A table's
 * class is its `retention` in ARTIFACT_HOLDER_TABLES. When `dbstat` cannot be read the bytes are `null` ("unavailable"),
 * never 0: a zero would read as "this table is empty".
 */
type Db = Pick<DatabaseSync, "prepare">;
export type AutoVacuumMode = "none" | "full" | "incremental";
export interface DatabasePages { pageSize: number; pageCount: number; freePages: number; freeBytes: number; autoVacuum: AutoVacuumMode }
export interface DatabaseTable { table: string; rows: number; bytes: number | null; retention: TableRetention | "derived" | "unclassified" }
export interface DatabaseReadout extends DatabasePages { tables: DatabaseTable[] }

const AUTO_VACUUM: Record<number, AutoVacuumMode> = { 0: "none", 1: "full", 2: "incremental" };
const pragma = (db: Db, name: string): number => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0]);

export function databasePages(db: Db): DatabasePages {
  const pageSize = pragma(db, "page_size"), freePages = pragma(db, "freelist_count");
  return { pageSize, pageCount: pragma(db, "page_count"), freePages, freeBytes: freePages * pageSize, autoVacuum: AUTO_VACUUM[pragma(db, "auto_vacuum")] ?? "none" };
}

export function databaseReadout(db: Db): DatabaseReadout {
  let bytes: Map<string, number> | null;
  try {
    // A table's pages and its indexes' pages, overflow included.
    bytes = new Map((db.prepare("SELECT m.tbl_name AS t, sum(s.pgsize) AS b FROM dbstat s JOIN sqlite_master m ON m.name=s.name GROUP BY m.tbl_name").all() as Array<{ t: unknown; b: unknown }>)
      .map((row) => [String(row.t), Number(row.b)] as const));
  } catch { bytes = null; }
  // #646e review §7.2: the derived projections (membership v1, terminal counts) are rebuilt from `groups`, not kept data.
  let derived: string[] = [];
  try { derived = inspectGroupMembership(db as DatabaseSync); } catch (error) { if (!(error instanceof GroupMembershipExitRefusal)) throw error; }
  derived = [...derived, ...terminalCountNames(db as DatabaseSync)];
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: unknown }>).map((row) => {
    const table = String(row.name);
    const rows = Number((db.prepare(`SELECT count(*) AS n FROM "${table.replaceAll('"', '""')}"`).get() as { n: unknown }).n);
    return { table, rows, bytes: bytes === null ? null : bytes.get(table) ?? 0, retention: derived.includes(table) ? "derived" as const : ARTIFACT_HOLDER_TABLES[table]?.retention ?? "unclassified" as const };
  });
  tables.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || a.table.localeCompare(b.table));
  return { ...databasePages(db), tables };
}

/** `status --disk`: the page facts and the suite-baseline count (#591 criterion 3), from a read-only open. */
export function databaseFactsAt(dbPath: string): DatabasePages & { suiteBaselines: { rows: number; retention: TableRetention } } {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const rows = Number((db.prepare("SELECT count(*) AS n FROM acceptance_suite_baselines").get() as { n: unknown }).n);
    return { ...databasePages(db), suiteBaselines: { rows, retention: ARTIFACT_HOLDER_TABLES.acceptance_suite_baselines!.retention } };
  } finally { db.close(); }
}
