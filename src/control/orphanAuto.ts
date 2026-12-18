import { applyOrphanReclaim, exportKeepMs, orphanSettingsOf, pruneExports, type OrphanGcResult, type OrphanRegistry } from "./orphanGc.js";
import { emptyAutoState, readAutoState, registryDigest, writeAutoState, type OrphanAutoState } from "./orphanMeta.js";
import { DAY_MS, orphanGroupIds, planOrphanReclaim } from "./orphanReclaim.js";
import type { ControlStore } from "./store.js";

/**
 * #670 orphan GC, Slice B (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §5, R2.9, R2.11, R3.3, R3.5): the
 * automatic reclaim of terminal orphan groups, one narrow step of the existing driver round -- never a loop of its own.
 *
 *  - Cadence: a pass opens at most once a day (24 h after the last one completed). Opening reads the registry; a registry
 *    that cannot be read records the failure and changes nothing (no `seen` entry is added or advanced).
 *  - Registry guard (R3.3): the registry's digest must equal the accepted one. A changed digest is accepted only after the
 *    same new digest was seen on three consecutive passes (or a person's `gc --orphans --apply` accepted it); until then
 *    the pass deletes nothing.
 *  - Grace (R2.11): a group is eligible only once it was seen orphaned by at least three completed passes AND for the TTL
 *    in wall-clock time, on top of the archive/last-activity age (spec §3 predicate 4).
 *  - Pacing (R2.9, R3.5): one batch of at most ORPHAN_AUTO_BATCH groups per driver round, run detached (the round never
 *    waits) inside the gc serial chain, which is released between batches. Every error is caught into the pass state. A
 *    stop between steps leaves the group for the next batch (I2: rows go last).
 *  - The deletion itself is Slice A's apply (`trigger: "auto"`): files, artifacts, an export of the rows, then the rows.
 */
export const ORPHAN_AUTO_EVERY_MS = DAY_MS;
export const ORPHAN_AUTO_BATCH = 10;
export const ORPHAN_AUTO_PASS_LIMIT = 200;
export const ORPHAN_SEEN_MIN_PASSES = 3;
export const ORPHAN_REGISTRY_ACCEPT_PASSES = 3;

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

/** Opens a pass: registry guard and grace bookkeeping. Returns false when the pass closed at once. */
function openPass(deps: OrphanAutoDeps, now: number): boolean {
  const registry = deps.registry(); // throws when unreadable: recorded, nothing else changes
  const digest = registryDigest(registry.keys);
  const orphans = new Set(orphanGroupIds(deps.store.db, registry.keys));
  let open = false;
  saveState(deps, (state) => {
    state.failure = null;
    if (state.registry.accepted !== digest) {
      state.registry.pendingPasses = state.registry.pending === digest ? state.registry.pendingPasses + 1 : 1;
      state.registry.pending = digest;
      if (state.registry.pendingPasses >= ORPHAN_REGISTRY_ACCEPT_PASSES) state.registry = { accepted: digest, pending: null, pendingPasses: 0 };
    } else {
      // R3.3 "consecutive": the accepted registry coming back ends any pending change, so a later change starts at 1.
      state.registry.pending = null;
      state.registry.pendingPasses = 0;
    }
    if (state.registry.accepted !== digest) {
      // R3.3: a registry that changed is not trusted yet; nothing is seen, advanced, or deleted on this pass.
      state.lastPass = { startedAt: now, completedAt: now, deleted: 0, note: `registry-changed (${state.registry.pendingPasses}/${ORPHAN_REGISTRY_ACCEPT_PASSES})` };
      state.lastCompletedAt = now;
      return;
    }
    const seen: OrphanAutoState["seen"] = {};
    for (const id of orphans) {
      const prior = state.seen[id];
      seen[id] = { firstSeenAt: prior?.firstSeenAt ?? now, passes: (prior?.passes ?? 0) + 1 };
    }
    state.seen = seen;
    state.open = { startedAt: now, batches: 0, deleted: 0, tried: [] };
    open = true;
  });
  return open;
}

/** One batch (or the opening of a pass and its first batch). */
export async function orphanAutoBatch(deps: OrphanAutoDeps): Promise<OrphanGcResult | null> {
  const now = deps.now();
  const settings = orphanSettingsOf(deps.store.db);
  if (settings.ttlDays === "off") return null;
  const ttl = settings.ttlDays;
  // Owned-storage spec 2026-12-18 R2.5: exports age out on every automatic pass, whether or not this one deletes anything.
  pruneExports(deps.store.stateDir, now, exportKeepMs(ttl));
  if (readAutoState(deps.store.db).open === null && !openPass(deps, now)) return null;
  if (deps.stopped()) return null;
  const state = readAutoState(deps.store.db);
  const open = state.open!;
  // Eligible: the plan at this TTL, minus the grace (§5.2) and the groups this pass already tried.
  const held = new Map<string, { reason: string; detail?: string }>();
  for (const id of settings.hold) held.set(id, { reason: "held" });
  for (const id of open.tried ?? []) held.set(id, { reason: "tried-this-pass" });
  const registry = deps.registry();
  for (const row of deps.store.db.prepare("SELECT id FROM groups").all() as Array<{ id: unknown }>) {
    const id = String(row.id), seen = state.seen[id];
    if (held.has(id)) continue;
    if (seen === undefined || seen.passes < ORPHAN_SEEN_MIN_PASSES || now - seen.firstSeenAt < ttl * DAY_MS) held.set(id, { reason: "orphan-grace" });
  }
  const plan = planOrphanReclaim(deps.store.db, { registry: registry.keys, now, olderThanDays: ttl, held });
  const room = Math.max(0, ORPHAN_AUTO_PASS_LIMIT - open.deleted);
  const batch = plan.planned.slice(0, Math.min(ORPHAN_AUTO_BATCH, room));
  // R3.5: stopping now leaves the pass open, untouched; the next panel resumes it.
  if (deps.stopped()) return null;
  let result: OrphanGcResult | null = null;
  if (batch.length > 0) {
    result = await applyOrphanReclaim({ store: deps.store, registry: deps.registry, gate: deps.gate, pinned: deps.pinned(), stopped: deps.stopped,
      ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }) },
      { olderThanDays: ttl, trigger: "auto", now }, batch.map((group) => ({ groupId: group.groupId, revision: group.revision })), []);
  }
  const deleted = result?.groups.length ?? 0;
  const more = plan.planned.length > batch.length && open.deleted + deleted < ORPHAN_AUTO_PASS_LIMIT;
  saveState(deps, (current) => {
    if (current.open === null) return;
    current.open.batches += 1;
    current.open.deleted += deleted;
    current.open.tried = [...(current.open.tried ?? []), ...batch.map((group) => group.groupId)];
    for (const group of result?.groups ?? []) delete current.seen[group.groupId];
    if (!more) {
      current.lastPass = { startedAt: current.open.startedAt, completedAt: deps.now(), deleted: current.open.deleted, note: null };
      current.lastCompletedAt = deps.now();
      current.open = null;
    }
  });
  if (deleted > 0) (deps.log ?? ((line) => process.stderr.write(`${line}\n`)))(`orca-driver: orphan reclaim deleted ${deleted} group${deleted === 1 ? "" : "s"}${result?.exportPath ? ` (export ${result.exportPath})` : ""}`);
  return result;
}

export { emptyAutoState };
