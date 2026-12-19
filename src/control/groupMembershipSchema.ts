import type { DatabaseSync } from "node:sqlite";
import type { ControlStore } from "./store.js";
import { dropTerminalCounts } from "./terminalCountsSchema.js";

const fact = "derived_group_membership";
const state = `${fact}_state`;
const dirty = `${fact}_dirty`;
const enqueue = `INSERT INTO ${dirty}(id) VALUES (NEW.id) ON CONFLICT(id) DO NOTHING;`;
const forget = `DELETE FROM ${fact} WHERE id=OLD.id; DELETE FROM ${dirty} WHERE id=OLD.id;`;
function object<T extends "TABLE" | "INDEX" | "TRIGGER">(kind: T, name: string, definition: string) {
  return { kind, name, sql: `CREATE ${kind} ${name}${definition}` } as const;
}

/** Exact v1 rollback inventory (#646). This slice does not install it outside qualification fixtures. */
export const groupMembershipObjects = [
  object("TABLE", fact, "(id TEXT PRIMARY KEY, membership TEXT NOT NULL CHECK(membership IN ('open','archived','closed','not-a-card','diagnostic'))) STRICT, WITHOUT ROWID"),
  object("TABLE", state, "(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL CHECK(version=1), after_id TEXT, complete INTEGER NOT NULL CHECK(complete IN (0,1))) STRICT"),
  object("TABLE", dirty, "(id TEXT PRIMARY KEY) STRICT, WITHOUT ROWID"),
  object("INDEX", `${fact}_by_kind`, ` ON ${fact}(membership,id)`),
  object("TRIGGER", `${fact}_insert`, ` AFTER INSERT ON groups BEGIN ${enqueue} END`),
  object("TRIGGER", `${fact}_update`, ` AFTER UPDATE OF id,body ON groups BEGIN ${forget} ${enqueue} END`),
  object("TRIGGER", `${fact}_delete`, ` AFTER DELETE ON groups BEGIN ${forget} END`),
] as const;

export class GroupMembershipExitRefusal extends Error {
  constructor(readonly code: "membership-exit-schema" | "membership-exit-dependency", detail: string) { super(`${code}: ${detail}`); }
}

export function inspectGroupMembership(db: DatabaseSync): string[] {
  const rows = db.prepare("SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name").all();
  const expected = new Map(groupMembershipObjects.map(o => [o.name.toLowerCase(), o]));
  const installed = new Set<string>();
  for (const row of rows) {
    const o = expected.get(String(row.name).toLowerCase());
    if (o === undefined) continue;
    if (row.name !== o.name || row.type !== o.kind.toLowerCase() || row.sql !== o.sql) {
      throw new GroupMembershipExitRefusal("membership-exit-schema", String(row.name));
    }
    installed.add(o.name);
  }
  if (installed.size === 0) return [];
  for (const o of groupMembershipObjects) {
    if (!installed.has(o.name)) throw new GroupMembershipExitRefusal("membership-exit-schema", `missing ${o.name}`);
  }
  const identifierChar = "[A-Za-z0-9_$\\u0080-\\uFFFF]";
  const reference = new RegExp(`(?<!${identifierChar})(?:${[...installed].join("|")})(?!${identifierChar})`);
  for (const row of rows) {
    if (installed.has(String(row.name))) continue;
    // Deliberately conservative about string literals and comments, but not about a different identifier sharing the
    // prefix. Owned names use only ASCII letters and underscores, even when quoted by a dependent. Check SQLite's
    // explicit table association too: dropping a table can implicitly remove attached triggers or indexes.
    if (installed.has(String(row.tbl_name).toLowerCase()) || reference.test(String(row.sql).toLowerCase())) {
      throw new GroupMembershipExitRefusal("membership-exit-dependency", String(row.name));
    }
  }
  return groupMembershipObjects.map(o => o.name);
}

/**
 * Removes the derived membership index in one transaction: the terminal-count rows that ride on its turns first (#646e:
 * nothing else maintains them, and a deployed release's GC that does not know the table would hold every terminal group's
 * artifacts while it exists), then the v1 objects. Returns the removed names, [] when nothing was installed; a drifted
 * set refuses and drops nothing. The two callers: `orca control membership-exit` and the panel's pump while the setting is
 * off (tester #671). No GC-visible audit row; the callers report the names instead.
 */
export function removeGroupMembership(store: ControlStore): string[] {
  store.assertOwner();
  return store.transaction(() => {
    const terminal = dropTerminalCounts(store.db);
    const removed = inspectGroupMembership(store.db);
    if (removed.length > 0) {
      for (const o of [...groupMembershipObjects].reverse()) store.db.exec(`DROP ${o.kind} main.${o.name}`);
    }
    return [...terminal, ...removed];
  });
}
