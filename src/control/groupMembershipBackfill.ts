import { flowRoleSql } from "../flow/groups.js";
import { openMembershipKind, openMembershipMarkSql } from "./groupMembershipProjection.js";
import { groupMembershipObjects, GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { idSchema } from "./schema.js";
import { advanceTerminalLanes, terminalWriter } from "./terminalCounts.js";
import type { ControlStore } from "./store.js";

const keysPerTurn = 128;

export type GroupMembershipAdvance =
  | { kind: "pending" | "ready"; visited: number }
  | { kind: "refused"; reason: string };

// Read at most 201 bytes. Canonical IDs are ASCII and at most 200 bytes. Reject rather than
// advancing over a truncated or lossy decoding, even when SQLite can store and sort the raw key.
function membershipKey(bytes: unknown): string | null {
  if (!(bytes instanceof Uint8Array)) return null;
  const id = Buffer.from(bytes).toString("latin1");
  return idSchema.safeParse(id).success ? id : null;
}

/** One maintenance turn for an owner which has qualified this runtime and the existing projection. */
export function advanceGroupMembership(store: ControlStore): GroupMembershipAdvance {
  store.assertOwner();
  const { db } = store;
  try {
    return store.transaction(() => {
      if (inspectGroupMembership(db).length === 0) {
        for (const object of groupMembershipObjects) db.exec(object.sql);
        // A prior view may reference a name that did not exist before this install.
        // A refusal must roll back all DDL, not just the progress row.
        inspectGroupMembership(db);
        db.exec("INSERT INTO derived_group_membership_state VALUES (1,1,NULL,0)");
        return { kind: "pending", visited: 0 };
      }

      // #646e: the terminal-count rows ride on this turn (installed here once v1 is; a refused set writes nothing and
      // never refuses v1 -- counts then come from the live path).
      const terminal = terminalWriter(db);
      const state = db.prepare(`SELECT complete, substr(CAST(after_id AS BLOB),1,201) AS after_key
        FROM main.derived_group_membership_state WHERE singleton=1`).get();
      if (state === undefined) return { kind: "refused", reason: "membership-state-missing" };
      const after = state.after_key === null ? null : membershipKey(state.after_key);
      if (state.after_key !== null && after === null) return { kind: "refused", reason: "membership-key-invalid" };
      const complete = state.complete === 1;
      const dirtyRows = db.prepare(`SELECT substr(CAST(id AS BLOB),1,201) AS key FROM main.derived_group_membership_dirty
        ORDER BY id COLLATE BINARY LIMIT ?`).all(complete ? keysPerTurn : keysPerTurn / 2);
      const frontierLimit = keysPerTurn - dirtyRows.length;
      const frontierRows = complete ? [] : after === null
        ? db.prepare(`SELECT substr(CAST(id AS BLOB),1,201) AS key FROM main.groups
            ORDER BY id COLLATE BINARY LIMIT ?`).all(frontierLimit)
        : db.prepare(`SELECT substr(CAST(id AS BLOB),1,201) AS key FROM main.groups
            WHERE id COLLATE BINARY > ? ORDER BY id COLLATE BINARY LIMIT ?`).all(after, frontierLimit);
      const frontier = frontierRows.map(row => membershipKey(row.key));
      const keys = new Set([...dirtyRows.map(row => membershipKey(row.key)), ...frontier]);
      if (keys.has(null)) return { kind: "refused", reason: "membership-key-invalid" };

      if (keys.size > 0) {
        const read = db.prepare(`SELECT ${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark
          FROM main.groups g WHERE g.id=?`);
        const readBody = db.prepare("SELECT body FROM main.groups WHERE id=?");
        const write = db.prepare(`INSERT INTO derived_group_membership(id,membership) VALUES (?,?)
          ON CONFLICT(id) DO UPDATE SET membership=excluded.membership`);
        const forget = db.prepare("DELETE FROM derived_group_membership WHERE id=?");
        const clearDirty = db.prepare("DELETE FROM derived_group_membership_dirty WHERE id=?");
        for (const key of keys) {
          if (key === null) continue;
          const row = read.get(key);
          const body = () => JSON.parse(String(readBody.get(key)?.body));
          if (row === undefined) { forget.run(key); terminal?.(key, null, body); }
          else {
            const kind = row.flow === 1 ? "not-a-card" : openMembershipKind(row.mark, body);
            write.run(key, kind);
            terminal?.(key, kind, body);
          }
          clearDirty.run(key);
        }
      }

      const scanned = complete || frontier.length < frontierLimit;
      if (!complete) db.prepare("UPDATE derived_group_membership_state SET after_id=?, complete=? WHERE singleton=1")
        .run(frontier.at(-1) ?? after, Number(scanned));
      if (terminal !== null) advanceTerminalLanes(db, terminal);
      const clean = scanned && db.prepare("SELECT 1 FROM main.derived_group_membership_dirty LIMIT 1").get() === undefined;
      return { kind: clean ? "ready" : "pending", visited: keys.size };
    });
  } catch (error) {
    if (error instanceof GroupMembershipExitRefusal) return { kind: "refused", reason: error.code };
    throw error;
  }
}
