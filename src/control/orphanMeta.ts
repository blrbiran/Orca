import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/**
 * #670 orphan GC spec R2.4 / R3.8: the prefix of every `meta` key orphan GC writes (its compact record and its log). Both
 * reference scans -- the orphan planner's and the artifact holder scan -- skip these rows, or the pass's own bookkeeping
 * would hold every group it names. One constant, shared, tested once (tests/control/orphanReclaim.test.ts).
 */
export const ORPHAN_RECLAIM_META_PREFIX = "orphanReclaim";


/**
 * #670 spec §5 / R2.11 / R3.3: the automatic pass's state, one `meta` row (skipped by both scans, like every key here).
 *  - `seen`: per orphan group, when a completed daily pass first saw it orphaned and how many completed passes did;
 *  - `registry`: the accepted registry digest, and a changed one waiting for three consecutive passes before it is accepted;
 *  - `lastCompletedAt` / `open`: the daily cadence and the pass in progress (its batches and running totals);
 *  - `failure`: the last failure, by code (never thrown into the driver round).
 */
export const ORPHAN_AUTO_META_KEY = `${ORPHAN_RECLAIM_META_PREFIX}Auto`;
export interface OrphanAutoState {
  seen: Record<string, { firstSeenAt: number; passes: number }>;
  registry: { accepted: string | null; pending: string | null; pendingPasses: number };
  lastCompletedAt: number | null;
  open: { startedAt: number; batches: number; deleted: number; tried: string[] } | null;
  lastPass: { startedAt: number; completedAt: number; deleted: number; note: string | null } | null;
  failure: { at: number; code: string } | null;
}
export const emptyAutoState = (): OrphanAutoState => ({ seen: {}, registry: { accepted: null, pending: null, pendingPasses: 0 }, lastCompletedAt: null, open: null, lastPass: null, failure: null });

export function readAutoState(db: Pick<DatabaseSync, "prepare">): OrphanAutoState {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(ORPHAN_AUTO_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return emptyAutoState();
  try { return { ...emptyAutoState(), ...(JSON.parse(String(row.value)) as Partial<OrphanAutoState>) }; } catch { return emptyAutoState(); }
}

/** Inside the caller's transaction. */
export function writeAutoState(db: Pick<DatabaseSync, "prepare">, state: OrphanAutoState): void {
  db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(ORPHAN_AUTO_META_KEY, JSON.stringify(state));
}

/** R3.3: the registry's identity -- the sorted registered keys. */
export function registryDigest(keys: Iterable<string>): string {
  return createHash("sha256").update(JSON.stringify([...keys].sort())).digest("hex");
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
