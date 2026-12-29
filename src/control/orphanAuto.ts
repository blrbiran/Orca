import { applyOrphanReclaim, automaticHolds, exportKeepMs, orphanSettingsOf, planAutomaticBatch, pruneExports, summarizeOrphanSkips, type OrphanGcResult, type OrphanRegistry } from "./orphanGc.js";
import { emptyAutoState, readAutoState, writeAutoState, type OrphanAutoState } from "./orphanMeta.js";
import { DAY_MS, orphanGroupIds } from "./orphanReclaim.js";
import type { ControlStore } from "./store.js";
import { ORPHAN_AUTO_PASS_LIMIT } from "./orphanBatch.js";
import { GcRefusal } from "./gc.js";

export { ORPHAN_AUTO_BATCH } from "./orphanBatch.js";

/**
 * #670 orphan GC, Slice B (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §5, R2.9, R2.11, R3.3, R3.5): the
 * automatic reclaim of terminal orphan groups, one narrow step of the existing driver round -- never a loop of its own.
 *
 *  - Cadence: a pass opens at most once a day (24 h after the last one completed). Opening reads the registry; a registry
 *    that cannot be read records the failure and changes nothing (no `seen` entry is added or advanced).
 *  - Grace (R2.11, R5): a group is eligible only once it was seen orphaned by at least three completed passes AND for the
 *    TTL in wall-clock time, on top of the archive/last-activity age (spec §3 predicate 4). `seen` is rebuilt on every
 *    pass from the groups orphaned on that pass, so a project that comes back takes its groups out of it: this one clock
 *    is the protection against a registry that is briefly wrong (R5 retired the separate registry digest guard).
 *  - Pacing (R2.9, R3.5): one batch of at most ORPHAN_AUTO_BATCH groups per driver round, run detached (the round never
 *    waits) inside the gc serial chain, which is released between batches. Every error is caught into the pass state. A
 *    stop between steps leaves the group for the next batch (I2: rows go last).
 *  - The deletion itself is Slice A's apply (`trigger: "auto"`): files, artifacts, an export of the rows, then the rows.
 */
export const ORPHAN_AUTO_EVERY_MS = DAY_MS;

export interface OrphanAutoDeps {
  store: ControlStore;
  /** Throws when the registry cannot be read (GcRefusal orphan-registry-unreadable). */
  registry: () => OrphanRegistry;
  /** The admission gate's synchronous section. */
  gate: <T>(fn: () => T) => T;
  /** The gc serial chain shared with `orca gc --orphans --apply` and artifact reclaim. */
  serialize: <T>(fn: () => Promise<T>) => Promise<T>;
  pinned: () => ReadonlySet<string>;
  repoResolver?: (repoId: string) => string | null;
  now: () => number;
  /** True once the driver is stopping: checked before each step. */
  stopped: () => boolean;
  log?: (line: string) => void;
}

const inFlight = new WeakMap<ControlStore, Promise<void>>();

/** Inside a transaction, under the gate. */
function saveState(deps: OrphanAutoDeps, update: (state: OrphanAutoState) => void): OrphanAutoState {
  return deps.gate(() => deps.store.transaction(() => {
    const state = readAutoState(deps.store.db);
    update(state);
    writeAutoState(deps.store.db, state);
    return state;
  }));
}

/** Whether a batch is due now: the cheap check the driver round makes before it starts anything. */
export function orphanAutoDue(store: ControlStore, now: number): boolean {
  let ttl;
  try { ttl = orphanSettingsOf(store.db).ttlDays; } catch { return false; }
  if (ttl === "off") return false;
  const state = readAutoState(store.db);
  return state.open !== null || state.lastCompletedAt === null || now - state.lastCompletedAt >= ORPHAN_AUTO_EVERY_MS;
}

/**
 * The driver round's call: starts one batch when one is due and none is running, and returns at once (R3.5). The batch's
 * promise never rejects (every error is recorded in the pass state).
 */
export function orphanAutoTick(deps: OrphanAutoDeps): boolean {
  if (inFlight.has(deps.store) || deps.stopped() || !orphanAutoDue(deps.store, deps.now())) return false;
  const run = deps.serialize(() => orphanAutoBatch(deps))
    .then(() => undefined, (error: unknown) => recordFailure(deps, error))
    .finally(() => { inFlight.delete(deps.store); });
  inFlight.set(deps.store, run);
  return true;
}

/** Tests and shutdown: the batch in flight, if any. */
export function orphanAutoInFlight(store: ControlStore): Promise<void> | null { return inFlight.get(store) ?? null; }

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200);
}

function recordFailure(deps: OrphanAutoDeps, error: unknown): void {
  const code = codeOf(error);
  // R3.5: a stop between steps (or a panel draining or closing under it) is not a failure; the open pass resumes later.
  if (code === "orphan-reclaim-stopped" || code === "panel-draining" || code === "control-store-closed") return;
  try {
    // A failed batch closes the pass: the next one waits the normal day (as the record prune does).
    saveState(deps, (state) => {
      const now = deps.now();
      state.failure = { at: now, code };
      if (state.open !== null) {
        state.lastPass = { startedAt: state.open.startedAt, completedAt: now, deleted: state.open.deleted, note: `failed: ${code}` };
        state.open = null;
      }
      state.lastCompletedAt = now;
    });
  } catch { /* the store itself refused; the line below is all that is left */ }
  (deps.log ?? ((line) => process.stderr.write(`${line}\n`)))(`orca-driver: orphan reclaim failed: ${code}`);
}

/** Opens a pass: grace bookkeeping. */
function openPass(deps: OrphanAutoDeps, now: number): void {
  const registry = deps.registry(); // throws when unreadable: recorded, nothing else changes
  const orphans = new Set(orphanGroupIds(deps.store.db, registry.keys));
  saveState(deps, (state) => {
    state.failure = null;
    // Rebuilt from this pass's orphans: a group no longer orphaned leaves, and its clock starts over if it returns (R5).
    const seen: OrphanAutoState["seen"] = {};
    for (const id of orphans) {
      const prior = state.seen[id];
      seen[id] = { firstSeenAt: prior?.firstSeenAt ?? now, passes: (prior?.passes ?? 0) + 1 };
    }
    state.seen = seen;
    state.open = { startedAt: now, batches: 0, deleted: 0, tried: [] };
  });
}

/** One batch (or the opening of a pass and its first batch). */
export async function orphanAutoBatch(deps: OrphanAutoDeps): Promise<OrphanGcResult | null> {
  const now = deps.now();
  const settings = orphanSettingsOf(deps.store.db);
  if (settings.ttlDays === "off") return null;
  const ttl = settings.ttlDays;
  // Owned-storage spec 2026-12-18 R2.5: exports age out on every automatic pass, whether or not this one deletes anything.
  pruneExports(deps.store.stateDir, now, exportKeepMs(ttl));
  if (readAutoState(deps.store.db).open === null) openPass(deps, now);
  if (deps.stopped()) return null;
  const state = readAutoState(deps.store.db);
  const open = state.open!;
  // Eligible: the plan at this TTL, minus the grace (§5.2) and the groups this pass already tried.
  const held = automaticHolds(deps.store.db, state.seen, ttl, now, settings.hold, open.tried);
  const registry = deps.registry();
  const options = { olderThanDays: ttl, trigger: "auto" as const, now };
  const room = Math.max(0, ORPHAN_AUTO_PASS_LIMIT - open.deleted);
  const { batch, oversized, available } = room === 0 ? { batch: [], oversized: [], available: 0 }
    : await planAutomaticBatch({ db: deps.store.db, stateDir: deps.store.stateDir, registry, options, now, held,
      pinned: deps.pinned(), repoResolver: deps.repoResolver }, room);
  // The async inventory grants no authority after the policy changes or the runner starts draining.
  if (deps.stopped() || orphanSettingsOf(deps.store.db).ttlDays !== ttl) return null;
  let result: OrphanGcResult | null = null;
  if (batch.length > 0) {
    result = await applyOrphanReclaim({ store: deps.store, registry: deps.registry, gate: deps.gate, pinned: deps.pinned(), stopped: deps.stopped,
      ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }),
      recordDeleted: groups => {
        const current = readAutoState(deps.store.db);
        if (current.open?.startedAt !== open.startedAt || current.open.deleted + groups.length > ORPHAN_AUTO_PASS_LIMIT) {
          throw new GcRefusal("orphan-pass-capacity-changed", "automatic orphan pass capacity changed before row commit");
        }
        current.open.deleted += groups.length;
        for (const group of groups) delete current.seen[group.groupId];
        writeAutoState(deps.store.db, current);
      } }, options, batch.map((group) => ({ groupId: group.groupId, revision: group.revision })));
  }
  const deleted = result?.groups.length ?? 0;
  const selected = new Set(batch.map(group => group.groupId));
  const selectedSkips = (result?.skipped ?? []).filter(skip => selected.has(skip.groupId));
  const failed = selectedSkips.filter(skip => skip.reason.startsWith("file-held:") || skip.reason.startsWith("artifact-kept:") || skip.reason === "auto-unit-too-large");
  const tried = failed.length > 0 && deleted === 0 ? failed.map(skip => skip.groupId) : [...selected];
  const more = batch.length > 0 && available > tried.length && open.deleted + deleted < ORPHAN_AUTO_PASS_LIMIT;
  if (result !== null) {
    const reported = new Set(oversized.flatMap(unit => unit.groups.map(group => group.groupId)));
    result.skipped = result.skipped.filter(skip => !reported.has(skip.groupId));
    for (const { groups, detail } of oversized) for (const { groupId, repoId } of groups) result.skipped.push({ groupId, repoId, reason: "auto-unit-too-large", detail });
    if (reported.size > 0) result.skippedByReason = summarizeOrphanSkips(result.skipped);
  }
  saveState(deps, (current) => {
    if (current.open === null) return;
    current.open.batches += 1;
    current.open.tried = [...new Set([...(current.open.tried ?? []), ...tried])];
    const refusal = failed[0] ?? selectedSkips.find(skip => skip.reason === "artifact-stage-partial" || skip.reason === "file-stage-partial"
      || skip.reason === "artifact-scan-incomplete");
    if (refusal !== undefined) current.failure = { at: now, code: refusal.reason };
    if (!more) {
      const limit = oversized[0];
      current.lastPass = { startedAt: current.open.startedAt, completedAt: deps.now(), deleted: current.open.deleted,
        note: limit === undefined ? current.failure?.code ?? null : `auto-unit-too-large: ${limit.groups[0]?.groupId} (${limit.detail})` };
      current.lastCompletedAt = deps.now();
      current.open = null;
    }
  });
  if (deleted > 0) (deps.log ?? ((line) => process.stderr.write(`${line}\n`)))(`orca-driver: orphan reclaim deleted ${deleted} group${deleted === 1 ? "" : "s"}${result?.exportPath ? ` (export ${result.exportPath})` : ""}`);
  return result;
}

export { emptyAutoState };
