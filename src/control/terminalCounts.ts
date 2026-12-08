import type { DatabaseSync } from "node:sqlite";
import { flowRoleSql } from "../flow/groups.js";
import type { TerminalKind } from "./archivedMark.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { openMembershipKind, openMembershipMarkSql, type MembershipRead } from "./groupMembershipProjection.js";
import { hasRequirementBlock } from "./requirementRecords.js";
import { inspectTerminalCounts, terminalCountObjects, TerminalCountsRefusal } from "./terminalCountsSchema.js";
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

/** Adds one live-classified group (flow groups are not cards and count nowhere). */
function tallyLive(tally: Map<string, TerminalCount>, row: Record<string, unknown>, readBody: () => unknown): void {
  if (row.flow === 1) return;
  const kind = openMembershipKind(row.mark, readBody);
  if (kind !== "archived" && kind !== "closed") return;
  let body: Record<string, unknown>;
  try { body = readBody() as Record<string, unknown>; } catch { return; }
  add(tally, { ...terminalCountKey(body), kind, n: 1 });
}

function add(tally: Map<string, TerminalCount>, count: TerminalCount): void {
  const id = JSON.stringify([count.repoId, count.kind, count.requirement]);
  const prior = tally.get(id);
  if (prior === undefined) tally.set(id, { ...count }); else prior.n += count.n;
}

function sorted(tally: Map<string, TerminalCount>): TerminalCount[] {
  const order = (c: TerminalCount) => [c.repoId ?? "", c.repoId === null ? 0 : 1, c.kind, Number(c.requirement)] as const;
  return [...tally.values()].sort((a, b) => {
    const x = order(a), y = order(b);
    return x[1] - y[1] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0) || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0) || x[3] - y[3];
  });
}

/** Every group classified live: the oracle, and the answer whenever the projection cannot be read. O(groups). */
export function liveTerminalCounts(store: ControlStore): TerminalCount[] {
  const tally = new Map<string, TerminalCount>();
  const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
  for (const row of store.db.prepare(`SELECT g.id AS id, ${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark FROM main.groups g`).iterate()) {
    const id = String(row.id);
    tallyLive(tally, row, () => JSON.parse(String(readBody.get(id)?.body)));
  }
  return sorted(tally);
}

/**
 * #646e: the terminal chips' exact counts. Call in a read snapshot. With the membership projection complete and the
 * terminal set installed, verified and backfilled, the rows are counted through their covering index -- each joined to
 * a fact of the same kind: the v1 triggers delete a deleted or renamed group's fact, so this also drops an orphan before
 * the sweep reaches it, and a build that clears dirty keys without knowing this table cannot surface a stale row -- and
 * every dirty key is classified live from its body. Otherwise the live path.
 */
export function terminalCounts(store: ControlStore, mode?: MembershipRead): TerminalCount[] {
  if (mode !== "verified-membership-snapshot" || !indexedReady(store)) return liveTerminalCounts(store);
  const tally = new Map<string, TerminalCount>();
  for (const row of store.db.prepare(`SELECT t.repo_id AS repoId, t.kind AS kind, t.requirement AS requirement, count(*) AS n
      FROM main.derived_group_terminal AS t
      JOIN main.derived_group_membership AS m ON m.id=t.id AND m.membership=t.kind
      WHERE NOT EXISTS (SELECT 1 FROM main.derived_group_membership_dirty AS d WHERE d.id=t.id)
      GROUP BY t.repo_id, t.kind, t.requirement`).all()) {
    add(tally, { repoId: row.repoId === null ? null : String(row.repoId), kind: row.kind as TerminalKind, requirement: row.requirement === 1, n: Number(row.n) });
  }
  const readBody = store.db.prepare("SELECT body FROM main.groups WHERE id=?");
  for (const row of store.db.prepare(`SELECT g.id AS id, ${flowRoleSql("g")} IS NOT NULL AS flow, ${openMembershipMarkSql} AS mark
      FROM main.derived_group_membership_dirty AS d CROSS JOIN main.groups AS g ON g.id=d.id`).all()) {
    const id = String(row.id);
    tallyLive(tally, row, () => JSON.parse(String(readBody.get(id)?.body)));
  }
  return sorted(tally);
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
