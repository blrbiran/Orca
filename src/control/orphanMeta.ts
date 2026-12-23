import type { DatabaseSync } from "node:sqlite";

/**
 * #670 orphan GC spec R2.4 / R3.8: the prefix of every `meta` key orphan GC writes (its compact record and its log). Both
 * reference scans -- the orphan planner's and the artifact holder scan -- skip these rows, or the pass's own bookkeeping
 * would hold every group it names. One constant, shared, tested once (tests/control/orphanReclaim.test.ts).
 */
export const ORPHAN_RECLAIM_META_PREFIX = "orphanReclaim";


/**
 * #670 spec §5 / R2.11 / R5: the automatic pass's state, one `meta` row (skipped by both scans, like every key here).
 *  - `seen`: per orphan group, when a completed daily pass first saw it orphaned and how many completed passes did --
 *    the one clock (R5 retired the registry digest guard; a stored `registry` field is dropped on read);
 *  - `lastCompletedAt` / `open`: the daily cadence and the pass in progress (its batches and running totals);
 *  - `failure`: the last failure, by code (never thrown into the driver round).
 */
export const ORPHAN_AUTO_META_KEY = `${ORPHAN_RECLAIM_META_PREFIX}Auto`;
export interface OrphanAutoState {
  seen: Record<string, { firstSeenAt: number; passes: number }>;
  lastCompletedAt: number | null;
  open: { startedAt: number; batches: number; deleted: number; tried: string[] } | null;
  lastPass: { startedAt: number; completedAt: number; deleted: number; note: string | null } | null;
  failure: { at: number; code: string } | null;
}
export const emptyAutoState = (): OrphanAutoState => ({ seen: {}, lastCompletedAt: null, open: null, lastPass: null, failure: null });

export function readAutoState(db: Pick<DatabaseSync, "prepare">): OrphanAutoState {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(ORPHAN_AUTO_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return emptyAutoState();
  try {
    // R5 review: the known fields only, so a field this code no longer has (R3.3's `registry`) is gone at the next write.
    const stored = JSON.parse(String(row.value)) as Partial<OrphanAutoState>;
    const state = emptyAutoState();
    return { seen: stored.seen ?? state.seen, lastCompletedAt: stored.lastCompletedAt ?? state.lastCompletedAt, open: stored.open ?? state.open,
      lastPass: stored.lastPass ?? state.lastPass, failure: stored.failure ?? state.failure };
  } catch { return emptyAutoState(); }
}

/** When the automatic pass may first delete each orphan it has seen (first seen + TTL), soonest first; empty when it is off. */
export function reclaimDue(state: OrphanAutoState, ttlDays: number | "off"): Array<{ groupId: string; at: number }> {
  if (ttlDays === "off") return [];
  return Object.entries(state.seen).map(([groupId, seen]) => ({ groupId, at: seen.firstSeenAt + ttlDays * 86_400_000 })).sort((a, b) => a.at - b.at);
}

/** Inside the caller's transaction. */
export function writeAutoState(db: Pick<DatabaseSync, "prepare">, state: OrphanAutoState): void {
  db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(ORPHAN_AUTO_META_KEY, JSON.stringify(state));
}

/**
 * Spec R2.4: the hold list inside `orchestration_settings` names groups by id to KEEP them; to a reference scan it would
 * read as a live row naming them (a self-hold under a misleading reason, and a global holder of their artifacts). Both
 * scans read the settings row without it; the hold itself is applied by name (orphanGc.ts seedHolds, orphanAuto.ts).
 */
export function scanTextOf(table: string, column: string, value: unknown): unknown {
  if (table !== "orchestration_settings" || column !== "body" || typeof value !== "string") return value;
  try {
    const body = JSON.parse(value) as { orphanReclaim?: { hold?: unknown } };
    if (body.orphanReclaim?.hold === undefined) return value;
    delete body.orphanReclaim.hold;
    return JSON.stringify(body);
  } catch { return value; }
}
