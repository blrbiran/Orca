import type { DatabaseSync } from "node:sqlite";
import { flowRoleSql } from "../flow/groups.js";
import type { TerminalKind } from "./archivedMark.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { openMembershipKind, openMembershipMarkSql, type MembershipRead } from "./groupMembershipProjection.js";
import { hasRequirementBlock } from "./requirementRecords.js";
import { inspectTerminalCounts, terminalCountObjects, TerminalCountsRefusal } from "./terminalCountsSchema.js";
import { readProjectionChanges, readProjectionState } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";

/**
 * #644 #646e (spec 2026-12-08-terminal-counts-and-web-open-read-design.md §7.1): what a terminal group contributes to the
 * Web's terminal chips -- its repository, whether it is a requirement, and (beside it) its terminal kind. A pure function
 * of the stored body, never of the summary: the summary also reads canonical records and runs, which can change
 * without a write to `groups.body`, so no trigger could keep a summary-derived count fresh. For a readable group it
 * equals the summary's `repoId` and `requirement !== undefined` (criterion in tests/control/terminalCounts.test.ts).
 * `projectKey` is deliberately not a fallback: the summary never uses it.
 */
export function terminalCountKey(body: Record<string, unknown>): { repoId: string | null; requirement: boolean } {
  const pick = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  const repoId = body.status === "clarifying"
    ? pick((body.requirement as { repoId?: unknown } | undefined)?.repoId)
    : pick((body.plan as { repoId?: unknown } | undefined)?.repoId);
  return { repoId, requirement: hasRequirementBlock(body as { requirement?: unknown }) };
}

export interface TerminalCount { repoId: string | null; kind: TerminalKind; requirement: boolean; n: number }

const keysPerTurn = 128;

/** Inside the membership turn's transaction: is the set usable for writes? Installs it when absent. */
export function terminalWriter(db: DatabaseSync): ((key: string, kind: string | null, readBody: () => unknown) => void) | null {
  try {
    if (inspectTerminalCounts(db).length === 0) {
      for (const object of terminalCountObjects) db.exec(object.sql);
      inspectTerminalCounts(db);
      db.exec("INSERT INTO derived_group_terminal_state VALUES (1,1,NULL,0,NULL)");
    }
  } catch (error) {
    if (error instanceof TerminalCountsRefusal) return null;
    throw error;
  }
  const write = db.prepare(`INSERT INTO derived_group_terminal(id,repo_id,kind,requirement) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET repo_id=excluded.repo_id, kind=excluded.kind, requirement=excluded.requirement`);
  const forget = db.prepare("DELETE FROM derived_group_terminal WHERE id=?");
  return (key, kind, readBody) => {
    if (kind !== "archived" && kind !== "closed") { forget.run(key); return; }
    let body: unknown;
    try { body = readBody(); } catch { forget.run(key); return; }
    const { repoId, requirement } = terminalCountKey(body as Record<string, unknown>);
    write.run(key, repoId, kind, Number(requirement));
  };
}

/**
 * One bounded step of the set's own two lanes, in the membership turn's transaction: the backfill of terminal facts
 * that predate the set (a store already ready when this build arrived), and an incremental sweep of rows whose group
 * is gone (DELETE, UPDATE of id: the v1 triggers forget the fact but not this row).
 */
export function advanceTerminalLanes(db: DatabaseSync, row: (key: string, kind: string | null, readBody: () => unknown) => void): void {
  const state = db.prepare("SELECT after_id, complete, sweep_after FROM derived_group_terminal_state WHERE singleton=1").get();
  if (state === undefined) return;
  const readBody = db.prepare("SELECT body FROM main.groups WHERE id=?");
  if (state.complete !== 1) {
    const after = state.after_id === null ? null : String(state.after_id);
    const facts = db.prepare(`SELECT id, membership FROM main.derived_group_membership WHERE membership IN ('archived','closed')
      AND (? IS NULL OR id COLLATE BINARY > ?) ORDER BY id COLLATE BINARY LIMIT ?`).all(after, after, keysPerTurn);
    for (const fact of facts) {
      const key = String(fact.id);
      row(key, String(fact.membership), () => JSON.parse(String(readBody.get(key)?.body)));
    }
    db.prepare("UPDATE derived_group_terminal_state SET after_id=?, complete=? WHERE singleton=1")
      .run(facts.length === 0 ? after : String(facts.at(-1)!.id), Number(facts.length < keysPerTurn));
  }
  const sweepAfter = state.sweep_after === null ? null : String(state.sweep_after);
  const swept = db.prepare(`SELECT t.id AS id, EXISTS (SELECT 1 FROM main.groups g WHERE g.id=t.id) AS live FROM main.derived_group_terminal t
    WHERE (? IS NULL OR t.id COLLATE BINARY > ?) ORDER BY t.id COLLATE BINARY LIMIT ?`).all(sweepAfter, sweepAfter, keysPerTurn);
  const drop = db.prepare("DELETE FROM derived_group_terminal WHERE id=?");
  for (const entry of swept) if (entry.live !== 1) drop.run(String(entry.id));
  db.prepare("UPDATE derived_group_terminal_state SET sweep_after=? WHERE singleton=1")
    .run(swept.length < keysPerTurn ? null : String(swept.at(-1)!.id));
}

type TerminalKey = Omit<TerminalCount, "n">;

/** One group's key, or null when it counts nowhere: open, diagnostic, a flow group, gone, or a body that does not parse. */
function liveKey(row: Record<string, unknown> | undefined, readBody: () => unknown): TerminalKey | null {
  if (row === undefined || row.live === 0 || row.flow === 1) return null;
  const kind = openMembershipKind(row.mark, readBody);
  if (kind !== "archived" && kind !== "closed") return null;
  let body: Record<string, unknown>;
  try { body = readBody() as Record<string, unknown>; } catch { return null; }
  return { ...terminalCountKey(body), kind };
}

const bucketOf = (key: TerminalKey) => JSON.stringify([key.repoId, key.kind, key.requirement]);

function add(tally: Map<string, TerminalCount>, key: TerminalKey, n: number): void {
  const id = bucketOf(key);
  const prior = tally.get(id);
  if (prior === undefined) { if (n > 0) tally.set(id, { ...key, n }); return; }
  prior.n += n;
  if (prior.n === 0) tally.delete(id);
}

function tallyOf(keys: ReadonlyMap<string, TerminalKey>): Map<string, TerminalCount> {
  const tally = new Map<string, TerminalCount>();
  for (const key of keys.values()) add(tally, key, 1);
  return tally;
}

function sorted(tally: Map<string, TerminalCount>): TerminalCount[] {
  const order = (c: TerminalCount) => [c.repoId ?? "", c.repoId === null ? 0 : 1, c.kind, Number(c.requirement)] as const;
  return [...tally.values()].map(c => ({ ...c })).sort((a, b) => {
    const x = order(a), y = order(b);
    return x[1] - y[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0) || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0) || x[3] - y[3];
  });
}

const liveRowSql = `${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark`;

/** Every group classified live, per id: the oracle, and the answer whenever the projection cannot be read. O(groups). */
function liveKeys(store: ControlStore): Map<string, TerminalKey> {
  const keys = new Map<string, TerminalKey>();
  const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
  for (const row of store.db.prepare(`SELECT g.id AS id, ${liveRowSql} FROM main.groups g`).iterate()) {
    const id = String(row.id);
    const key = liveKey(row, () => JSON.parse(String(readBody.get(id)?.body)));
    if (key !== null) keys.set(id, key);
  }
  return keys;
}

/**
 * #646e, per id. With the membership projection complete and the terminal set installed, verified and backfilled, the
 * rows are read through the covering index -- each joined to a fact of the same kind (a build that clears dirty keys
 * without knowing this table cannot surface a stale row) and to a live group (review #1 of the open-deltas spec: an
 * INSERT OR REPLACE onto another rowid fires no delete trigger, so the replaced group's fact and row survive, not dirty)
 * -- and every dirty key is classified live from its body. Otherwise the live path.
 */
function terminalKeys(store: ControlStore, mode?: MembershipRead): Map<string, TerminalKey> {
  if (mode !== "verified-membership-snapshot" || !indexedReady(store)) return liveKeys(store);
  const keys = new Map<string, TerminalKey>();
  for (const row of store.db.prepare(`SELECT t.id AS id, t.repo_id AS repoId, t.kind AS kind, t.requirement AS requirement
      FROM main.derived_group_terminal AS t
      JOIN main.derived_group_membership AS m ON m.id=t.id AND m.membership=t.kind
      WHERE EXISTS (SELECT 1 FROM main.groups AS g WHERE g.id=t.id)
        AND NOT EXISTS (SELECT 1 FROM main.derived_group_membership_dirty AS d WHERE d.id=t.id)`).iterate()) {
    keys.set(String(row.id), { repoId: row.repoId === null ? null : String(row.repoId), kind: row.kind as TerminalKind, requirement: row.requirement === 1 });
  }
  const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
  // Live: every dirty key, and every terminal fact without a row of its kind (a row an unaware build left behind is
  // excluded above, but its group still counts -- by its body).
  for (const row of store.db.prepare(`SELECT g.id AS id, ${liveRowSql}
      FROM main.derived_group_membership_dirty AS d CROSS JOIN main.groups AS g ON g.id=d.id
      UNION ALL
      SELECT g.id AS id, ${liveRowSql}
      FROM main.derived_group_membership AS m CROSS JOIN main.groups AS g ON g.id=m.id
      WHERE m.membership IN ('archived','closed')
        AND NOT EXISTS (SELECT 1 FROM main.derived_group_terminal AS t WHERE t.id=m.id AND t.kind=m.membership)
        AND NOT EXISTS (SELECT 1 FROM main.derived_group_membership_dirty AS d WHERE d.id=m.id)`).all()) {
    const id = String(row.id);
    const key = liveKey(row, () => JSON.parse(String(readBody.get(id)?.body)));
    if (key !== null) keys.set(id, key);
  }
  return keys;
}

/** Inventory reads live repository ids, not possibly stale same-kind facts from older writers. */
export function liveTerminalGroupRows(store: ControlStore) {
  return [...liveKeys(store)].map(([groupId, { repoId, kind }]) => ({groupId,repoId,state:kind}));
}

/** Every group classified live: the oracle. O(groups). */
export function liveTerminalCounts(store: ControlStore): TerminalCount[] {
  return sorted(tallyOf(liveKeys(store)));
}

/** #646e: the terminal chips' exact counts, read whole (projection when ready, live otherwise). Call in a read snapshot. */
export function terminalCounts(store: ControlStore, mode?: MembershipRead): TerminalCount[] {
  return sorted(tallyOf(terminalKeys(store, mode)));
}

/**
 * Open-deltas spec §4: the counts a reader answers, kept per process and advanced by the journal, O(changed) a read.
 * Counts are a pure function of the bodies at (generation, changeSeq) -- every in-process body write is journaled, every
 * other one moves the generation (openCursor.ts) -- so a state rebuilt at one sequence and advanced over the journal's
 * changed ids equals a rebuild at the next. Rebuilt when there is none, when the generation moved, or when the journal no
 * longer covers it. Call in a read snapshot, with the generation that snapshot observed.
 */
interface CountState { generation: number; changeSeq: number; keys: Map<string, TerminalKey>; tally: Map<string, TerminalCount> }
const counted = new WeakMap<ControlStore, CountState>();

export function currentTerminalCounts(store: ControlStore, mode: MembershipRead | undefined, generation: number): TerminalCount[] {
  const { changeSeq, oldestRetainedSeq } = readProjectionState(store);
  const state = counted.get(store);
  // #670 spec R3.7: the journal's answer also covers the removed list's window (orphan GC deletions).
  const changes = state !== undefined && state.changeSeq <= changeSeq ? readProjectionChanges(store, state.changeSeq) : null;
  const covered = state !== undefined && state.generation === generation && state.changeSeq <= changeSeq
    && !(oldestRetainedSeq > 0 && state.changeSeq < oldestRetainedSeq - 1) && changes !== null && !changes.resetRequired;
  if (!covered) {
    const keys = terminalKeys(store, mode);
    counted.set(store, { generation, changeSeq, keys, tally: tallyOf(keys) });
    return sorted(counted.get(store)!.tally);
  }
  if (state.changeSeq < changeSeq) {
    // A deleted group joins as `live=0` and leaves its bucket.
    const changed = [...changes!.groups.map(group => group.groupId), ...changes!.deletedGroupIds];
    const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
    for (const row of store.db.prepare(`SELECT ids.value AS id, g.id IS NOT NULL AS live, ${liveRowSql}
        FROM json_each(?) AS ids LEFT JOIN main.groups AS g ON g.id=ids.value`).all(JSON.stringify(changed))) {
      const id = String(row.id);
      const next = liveKey(row, () => JSON.parse(String(readBody.get(id)?.body)));
      const prior = state.keys.get(id);
      if (prior !== undefined) add(state.tally, prior, -1);
      if (next === null) state.keys.delete(id);
      else { state.keys.set(id, next); add(state.tally, next, 1); }
    }
    state.changeSeq = changeSeq;
  }
  return sorted(state.tally);
}

function indexedReady(store: ControlStore): boolean {
  try {
    if (inspectGroupMembership(store.db).length === 0 || inspectTerminalCounts(store.db).length === 0) return false;
  } catch (error) {
    if (error instanceof GroupMembershipExitRefusal || error instanceof TerminalCountsRefusal) return false;
    throw error;
  }
  return store.db.prepare(`SELECT 1 FROM main.derived_group_membership_state m, main.derived_group_terminal_state t
    WHERE m.singleton=1 AND m.complete=1 AND t.singleton=1 AND t.complete=1`).get() !== undefined;
}
