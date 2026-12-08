import type { DatabaseSync } from "node:sqlite";
import type { ControlStore } from "./store.js";

/**
 * #644 #646e (spec 2026-12-08-terminal-counts-and-web-open-read-design.md §3, §7.3): the terminal-count rows, a derived
 * object set of its own beside the membership v1 manifest. It never names a v1 object (the v1 inspection's dependency
 * check would then refuse v1), and its refusal never refuses v1: a drifted set only sends counts to the live path.
 */
const rows = "derived_group_terminal";
const state = `${rows}_state`;
function object<T extends "TABLE" | "INDEX">(kind: T, name: string, definition: string) {
  return { kind, name, sql: `CREATE ${kind} ${name}${definition}` } as const;
}

export const terminalCountObjects = [
  object("TABLE", rows, "(id TEXT PRIMARY KEY, repo_id TEXT, kind TEXT NOT NULL CHECK(kind IN ('archived','closed')), requirement INTEGER NOT NULL CHECK(requirement IN (0,1))) STRICT, WITHOUT ROWID"),
  object("TABLE", state, "(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL CHECK(version=1), after_id TEXT, complete INTEGER NOT NULL CHECK(complete IN (0,1)), sweep_after TEXT) STRICT"),
  object("INDEX", `${rows}_counts`, ` ON ${rows}(repo_id,kind,requirement)`),
] as const;

export class TerminalCountsRefusal extends Error {
  constructor(readonly code: "terminal-counts-schema" | "terminal-counts-dependency", detail: string) { super(`${code}: ${detail}`); }
}

/** The installed names, [] when absent; throws TerminalCountsRefusal for anything but the exact set. */
export function inspectTerminalCounts(db: DatabaseSync): string[] {
  const all = db.prepare("SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name").all();
  const expected = new Map(terminalCountObjects.map(o => [o.name.toLowerCase(), o]));
  const installed = new Set<string>();
  for (const row of all) {
    const o = expected.get(String(row.name).toLowerCase());
    if (o === undefined) continue;
    if (row.name !== o.name || row.type !== o.kind.toLowerCase() || row.sql !== o.sql) throw new TerminalCountsRefusal("terminal-counts-schema", String(row.name));
    installed.add(o.name);
  }
  if (installed.size === 0) return [];
  for (const o of terminalCountObjects) if (!installed.has(o.name)) throw new TerminalCountsRefusal("terminal-counts-schema", `missing ${o.name}`);
  const reference = new RegExp(`(?<![A-Za-z0-9_$\\u0080-\\uFFFF])(?:${[...installed].join("|")})(?![A-Za-z0-9_$\\u0080-\\uFFFF])`);
  for (const row of all) {
    if (installed.has(String(row.name))) continue;
    if (installed.has(String(row.tbl_name).toLowerCase()) || reference.test(String(row.sql).toLowerCase())) {
      throw new TerminalCountsRefusal("terminal-counts-dependency", String(row.name));
    }
  }
  return terminalCountObjects.map(o => o.name);
}

/** The installed names, [] when absent or refused (a caller that only needs to know what is derived). */
export function terminalCountNames(db: DatabaseSync): string[] {
  try { return inspectTerminalCounts(db); }
  catch (error) { if (error instanceof TerminalCountsRefusal) return []; throw error; }
}

/** Removes the set inside the caller's transaction (membership exit); returns the removed names. */
export function dropTerminalCounts(db: DatabaseSync): string[] {
  const removed = inspectTerminalCounts(db);
  if (removed.length > 0) for (const o of [...terminalCountObjects].reverse()) db.exec(`DROP ${o.kind} main.${o.name}`);
  return removed;
}

export function removeTerminalCounts(store: ControlStore): string[] {
  store.assertOwner();
  return store.transaction(() => dropTerminalCounts(store.db));
}
