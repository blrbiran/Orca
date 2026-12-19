import { flowRoleSql } from "../flow/groups.js";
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

export type MembershipRead = "verified-membership-snapshot";

/**
 * #644 (2026-12-08 third round): how a store's readers decide whether to read the membership projection, kept per store so
 * the pump's candidate scans and the routes use the same gate without threading it through every service method.
 * Tester #671 (2026-12-19): the decision is a function asked at each read, not a value fixed at boot, so
 * `orca orchestration set --membership-index on|off` takes effect for reads at once, as it already did for the writer.
 */
const boundReads = new WeakMap<ControlStore, () => MembershipRead | undefined>();
export function bindMembershipRead(store: ControlStore, mode: (() => MembershipRead | undefined) | undefined): void {
  if (mode === undefined) boundReads.delete(store); else boundReads.set(store, mode);
}
/** The read mode in force for this store now (undefined: the legacy live scan). */
export function membershipReadOf(store: ControlStore): MembershipRead | undefined {
  return boundReads.get(store)?.();
}

/**
 * A SQL fragment restricting `alias.id` to groups that may carry no terminal mark (flow groups included), with its one
 * parameter -- or nothing, when the projection is not read for this store or not ready (the caller's own scan stands).
 * Only for scans whose every row is then skipped by an archive check in code: the fragment is a superset of what passes.
 */
export function unmarkedFilter(store: ControlStore, alias: string, also: readonly string[] = []): { sql: string; params: string[] } {
  const ids = membershipReadOf(store) !== undefined ? indexedMembershipIds(store, "unmarked") : null;
  if (ids === null) return { sql: "", params: [] };
  // `also`: ids the caller must see whatever their mark (a pass that settles an in-flight check on an archived group).
  return also.length === 0 ? { sql: ` AND ${alias}.id IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(ids)] }
    : { sql: ` AND (${alias}.id IN (SELECT value FROM json_each(?)) OR ${alias}.id IN (SELECT value FROM json_each(?)))`, params: [JSON.stringify(ids), JSON.stringify(also)] };
}
/** `cards`: open and diagnostic plan groups (flow groups excluded) -- the card readers' set. `unmarked`: every group that may
 *  carry no terminal mark, flow groups included -- a superset the caller still filters by body, for readers (recovery)
 *  that never excluded flow groups. */
export type MembershipScope = "cards" | "unmarked";

/**
 * #644 §9.5 A0: the ids a reader needs, without reading retained history. Call only in a read snapshot.
 *
 * With the projection installed, verified and complete, the answer is the fact rows of the wanted kinds joined to the
 * current `groups` rows, plus every dirty key classified live. That is exact without a clean projection: the update
 * trigger deletes a key's fact in the statement that marks it dirty, so once the backfill has completed every current
 * group has a current fact or a dirty row, never neither; a stale extra fact (a replaced rowid) is dropped by the
 * primary-key join. Cost is O(wanted + dirty), not O(history). Otherwise the same classification runs over every row
 * in SQL (`openMembershipMarkSql`), with no JSON.parse of a terminal body in JS.
 */
export function membershipIds(store: ControlStore, scope: MembershipScope, mode?: MembershipRead): string[] {
  const indexed = mode === "verified-membership-snapshot" ? indexedMembershipIds(store, scope) : null;
  if (indexed !== null) return indexed;
  return classified(store, store.db.prepare(`SELECT g.id AS id, ${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark
    FROM main.groups g ORDER BY g.id COLLATE BINARY`).all(), scope);
}

function wanted(scope: MembershipScope, flow: boolean, kind: () => ReturnType<typeof openMembershipKind>): boolean {
  if (flow) return scope === "unmarked";
  const membership = kind();
  return membership === "open" || membership === "diagnostic";
}

function classified(store: ControlStore, rows: ReadonlyArray<Record<string, unknown>>, scope: MembershipScope): string[] {
  const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
  return rows.filter(row => wanted(scope, row.flow === 1, () => openMembershipKind(row.mark, () => JSON.parse(String(readBody.get(String(row.id))?.body)))))
    .map(row => String(row.id));
}

/**
 * Whether a reader in the indexed mode reads the projection now: installed, exactly the registered objects, and backfilled
 * to complete. Otherwise it takes the live scan -- after a first install, and after the setting was off (the pump then
 * removes the objects, tester #671) and turned on again, until the backfill completes. Health's `readMode` asks the same.
 */
export function membershipIndexReadable(store: ControlStore): boolean {
  try { if (inspectGroupMembership(store.db).length === 0) return false; }
  catch (error) {
    if (error instanceof GroupMembershipExitRefusal) return false;
    throw error;
  }
  return store.db.prepare("SELECT 1 FROM main.derived_group_membership_state WHERE singleton=1 AND complete=1").get() !== undefined;
}

function indexedMembershipIds(store: ControlStore, scope: MembershipScope): string[] | null {
  if (!membershipIndexReadable(store)) return null;
  const kinds = scope === "cards" ? "'open','diagnostic'" : "'open','diagnostic','not-a-card'";
  // A dirty key's live verdict replaces its fact: a same-id INSERT OR REPLACE (recursive triggers off) leaves both.
  const facts = store.db.prepare(`SELECT g.id AS id FROM main.derived_group_membership AS m JOIN main.groups AS g ON g.id=m.id
    WHERE m.membership IN (${kinds}) AND NOT EXISTS (SELECT 1 FROM main.derived_group_membership_dirty AS d WHERE d.id=m.id)
    ORDER BY m.id COLLATE BINARY`).all().map(row => String(row.id));
  // CROSS JOIN keeps the dirty table as the outer loop: O(dirty), never a scan of groups.
  const dirty = classified(store, store.db.prepare(`SELECT g.id AS id, ${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark
    FROM main.derived_group_membership_dirty AS d CROSS JOIN main.groups AS g ON g.id=d.id`).all(), scope);
  if (dirty.length === 0) return facts;
  return [...new Set([...facts, ...dirty])].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

/** The card set through the projection only; null when it is not installed, verified and complete. */
export function indexedOpenMembershipIds(store: ControlStore): string[] | null {
  return indexedMembershipIds(store, "cards");
}
