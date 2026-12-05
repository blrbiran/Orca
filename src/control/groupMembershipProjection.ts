import { terminalKindOf, type TerminalKind } from "./archivedMark.js";
import { ControlError } from "./errors.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import type { ControlStore } from "./store.js";

/**
 * Shared with the snapshot backfill. An invalid SQLite body remains a legacy open candidate.
 * The fragment names the `groups` alias `g`; every caller must bind the groups row as `g`.
 */
export const openMembershipMarkSql = `CASE WHEN json_valid(g.body) THEN (SELECT CASE count(*) WHEN 0 THEN NULL
  WHEN 1 THEN max(CASE WHEN type='object' THEN value ELSE 'null' END) ELSE '' END
  FROM json_each(g.body) WHERE key='archived') ELSE '!' END`;

export function openMembershipKind(mark: unknown, readBody: () => unknown): TerminalKind | "open" | "diagnostic" {
  if (mark === "!") return "diagnostic";
  if (mark === null) return "open";
  try {
    // SQLite JSON paths can pick the first duplicate while JSON.parse uses the last.
    const body = mark === "" ? readBody() : { archived: JSON.parse(String(mark)) };
    return terminalKindOf(body) ?? "open";
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof ControlError && error.code === "recovery-blocked") return "diagnostic";
    throw error;
  }
}

/** Call only in a read snapshot and after the owner qualifies the installed projection's producer. */
export function indexedOpenMembershipIds(store: ControlStore): string[] | null {
  try { if (inspectGroupMembership(store.db).length === 0) return null; }
  catch (error) {
    if (error instanceof GroupMembershipExitRefusal) return null;
    throw error;
  }
  if (store.db.prepare(`SELECT 1 FROM main.derived_group_membership_state WHERE singleton=1 AND complete=1
    AND NOT EXISTS (SELECT 1 FROM main.derived_group_membership_dirty)`).get() === undefined) return null;
  return store.db.prepare(`SELECT g.id FROM main.derived_group_membership AS m JOIN main.groups AS g ON g.id=m.id
    WHERE m.membership IN ('open','diagnostic') ORDER BY m.id COLLATE BINARY`).all().map(row => String(row.id));
}
