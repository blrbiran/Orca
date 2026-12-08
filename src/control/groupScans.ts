import { unmarkedFilter } from "./groupMembershipProjection.js";
import type { ControlStore } from "./store.js";

/**
 * Tester #541, groups side: three panel passes read EVERY group body on each tick and decoded it in JavaScript
 * (`SELECT id, body FROM groups`, no WHERE), so idle CPU grew with the number of groups ever made. Each pass now asks
 * SQLite for the rows its own first JavaScript test could accept -- a SUPERSET of that test, never a subset, so the same
 * groups are acted on. A body that is not valid JSON is still returned where the pass names it as a failure (so the
 * failure stays visible); where the pass skipped it silently, it is not returned.
 */
type Row = { id: string; body: string };
const rows = (store: ControlStore, sql: string, ...params: string[]): Row[] =>
  store.db.prepare(sql).all(...params).map((row) => ({ id: String(row.id), body: String(row.body) }));

/** replenishStartWakes: `planHash` present, not stopped, status dispatchable; unparseable bodies too (named per group). */
export function replenishGroupCandidates(store: ControlStore, dispatchable: ReadonlySet<string>): Row[] {
  const states = [...dispatchable];
  return rows(store, `SELECT id, body FROM groups WHERE CASE WHEN json_valid(body) THEN
      json_type(body,'$.planHash') IS NOT NULL AND json_extract(body,'$.stopped') IS NOT 1
      AND json_extract(body,'$.status') IN (${states.map(() => "?").join(",")})
    ELSE 1 END ORDER BY id`, ...states);
}

/** autoConfirmUnlimitedPass, condition 1 (autoConfirm.ts): a draft with a plan; unparseable bodies too (named per pass). */
export function autoConfirmCandidates(store: ControlStore): Row[] {
  // #644: a terminal mark is always the `archived` field, which autoConfirmBlocker refuses (condition 3), so the
  // projection (when read) narrows the scan first -- a superset.
  const unmarked = unmarkedFilter(store, "groups");
  return rows(store, `SELECT id, body FROM groups WHERE CASE WHEN json_valid(body) THEN
      json_extract(body,'$.status') = 'draft' AND json_type(body,'$.planHash') IS NOT NULL
    ELSE 1 END${unmarked.sql} ORDER BY rowid`, ...unmarked.params);
}

/** autoResolveIntegrationConflicts: an integration in conflict (an unparseable body was skipped silently there). */
export function integrationConflictCandidates(store: ControlStore): Array<Row & { revision: number }> {
  // #644: the pass skips an archived group in code, so the projection (when read) narrows the scan first.
  const unmarked = unmarkedFilter(store, "groups");
  return store.db.prepare(`SELECT id, revision, body FROM groups WHERE CASE WHEN json_valid(body) THEN
      json_extract(body,'$.integration.state') = 'conflict' ELSE 0 END${unmarked.sql} ORDER BY rowid`).all(...unmarked.params)
    .map((row) => ({ id: String(row.id), revision: Number(row.revision), body: String(row.body) }));
}
