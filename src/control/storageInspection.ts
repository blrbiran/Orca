import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

type RefusalCode = "control-state-dir-missing" | "control-store-missing" | "control-store-unreadable";

export class StorageInspectionRefusal extends Error {
  constructor(readonly code: RefusalCode, readonly file: string, readonly reason: string) {
    super(reason);
  }
}

function sqliteReadFailure(error: unknown): string {
  const result = (error as { errcode?: number } | null)?.errcode;
  // SQLite extended result codes carry the primary code in the low byte.
  switch (typeof result === "number" ? result & 0xff : undefined) {
    case 5: return "database is busy";
    case 6: return "database is locked";
    case 11: return "database is corrupt";
    case 14: return "SQLite cannot open the database";
    case 26: return "file is not a database";
    default: return "SQLite read failed";
  }
}

function inspectionStat(path: string, file: string, missing: "state-dir" | "store") {
  try { return statSync(path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw missing === "state-dir"
        ? new StorageInspectionRefusal("control-state-dir-missing", file, "no control state directory")
        : new StorageInspectionRefusal("control-store-missing", file, "no control store");
    }
    throw new StorageInspectionRefusal("control-store-unreadable", file, code === "EACCES" || code === "EPERM" ? "permission denied" : "cannot inspect the database path");
  }
}

/** Keep the orphan report's state-directory refusal ahead of its registry check. */
export function requireInspectionStateDir(stateDir: string): void {
  inspectionStat(stateDir, resolve(stateDir, "control.sqlite"), "state-dir");
}

/** Inspect only the database below the explicit directory. Refusals never copy raw SQLite text or schema. */
export function inspectControlStore<T>(stateDir: string, inspect: (db: DatabaseSync) => T): T {
  const file = resolve(stateDir, "control.sqlite");
  if (!inspectionStat(file, file, "store").isFile()) {
    throw new StorageInspectionRefusal("control-store-unreadable", file, "database path is not a regular file");
  }
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let db: DatabaseSync;
  try { db = new DatabaseSync(file, { readOnly: true }); }
  catch { throw new StorageInspectionRefusal("control-store-unreadable", file, "SQLite cannot open the database"); }
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='groups'").get() === undefined) {
      throw new StorageInspectionRefusal("control-store-unreadable", file, "no such table: groups");
    }
    return inspect(db);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "ERR_SQLITE_ERROR") throw error;
    throw new StorageInspectionRefusal("control-store-unreadable", file, sqliteReadFailure(error));
  } finally { db.close(); }
}
