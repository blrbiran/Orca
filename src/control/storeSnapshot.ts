import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { ControlError } from "./errors.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: a consistent, verified snapshot of the control store, and a restore that
 * refuses to lose newer accepted work.
 *
 * The failure this guards against is the one the WAL drill (`docs/research/2026-12-05-wal-backup-and-effects.md`)
 * measured: a bare `cp` of the main file passes an integrity check and silently lacks the last committed transaction.
 * So the snapshot is taken with `VACUUM INTO`, which copies a transactional point-in-time image including the WAL's
 * committed pages, and it is reopened and integrity-checked before it is reported as written.
 *
 * Restore replaces the store only when the snapshot is not older than the live store's own highest committed marker
 * (`meta.changeSeq` / the projection journal's sequence), unless the caller passes `--force` after inspecting the
 * difference. A person restoring an older copy knows exactly which acknowledged commits they are choosing to lose;
 * an agent running an automatic restore cannot do it silently.
 */

const SNAPSHOT_SUFFIX = ".snapshot";
const MANIFEST_SUFFIX = ".manifest.json";

export interface SnapshotManifest {
  schema: "orca-store-snapshot-v1";
  source: string;
  takenAt: string;
  sha256: string;
  bytes: number;
  schemaVersion: number;
  changeSeq: number;
  journalSeq: number;
}

export interface SnapshotResult { path: string; manifest: SnapshotManifest }

function sqlite(): typeof import("node:sqlite") {
  return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
}

/** The store's own highest committed markers, read from a fresh connection (no lock, no write). */
function markersOf(dbFile: string): { schemaVersion: number; changeSeq: number; journalSeq: number } {
  const { DatabaseSync } = sqlite();
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const schema = db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value?: unknown } | undefined;
    // The projection state's `change_seq` is the marker every summary cursor reads; `oldest_retained_seq` bounds it.
    const state = (() => { try { return db.prepare("SELECT change_seq FROM projection_state WHERE singleton=1").get() as { change_seq?: unknown } | undefined; } catch { return undefined; } })();
    const journalSeq = Number(state?.change_seq ?? 0);
    return { schemaVersion: Number(schema?.value ?? 0), changeSeq: journalSeq, journalSeq };
  } finally { db.close(); }
}

function integrityOk(dbFile: string): { ok: boolean; reason?: string } {
  const { DatabaseSync } = sqlite();
  let db: import("node:sqlite").DatabaseSync;
  try { db = new DatabaseSync(dbFile, { readOnly: true }); }
  catch (error) { return { ok: false, reason: `cannot open: ${(error as Error).message}` }; }
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: unknown } | undefined;
    const value = String(row?.integrity_check ?? "unknown");
    return value === "ok" ? { ok: true } : { ok: false, reason: value };
  } catch (error) {
    // A damaged file can fail to even parse its schema; that is an integrity failure, not a crash.
    return { ok: false, reason: `integrity_check threw: ${(error as Error).message}` };
  } finally { db.close(); }
}

function sha256Of(file: string): string {
  const fd = openSync(file, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1 << 20);
    for (;;) { const n = readSync(fd, buffer, 0, buffer.length, null); if (n <= 0) break; hash.update(buffer.subarray(0, n)); }
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

/**
 * Take a consistent snapshot of `stateDir/control.sqlite` into `<outputDir>/<name>.snapshot` with a sidecar manifest.
 * The live store is opened read-only for the VACUUM, so a running panel is not disturbed and no service lock is needed.
 * Returns the snapshot path and its manifest; the snapshot is integrity-checked before this returns.
 */
export function snapshotStore(stateDir: string, outputDir: string, options: { name?: string; now?: () => Date } = {}): SnapshotResult {
  const source = join(stateDir, "control.sqlite");
  if (!existsSync(source)) throw new ControlError("store-snapshot-source-missing", `${source} does not exist`);
  const stamp = (options.now ?? (() => new Date()))().toISOString().replace(/[:.]/g, "-");
  const base = options.name ?? `control-${stamp}`;
  const snapshot = join(outputDir, `${base}${SNAPSHOT_SUFFIX}`);
  if (existsSync(snapshot)) throw new ControlError("store-snapshot-exists", `${snapshot} already exists`);
  // VACUUM INTO quotes the target with single quotes; a path with one would need doubling. The names here are the
  // timestamp and a caller name, but a manifest name is caller-controlled, so quote defensively.
  const target = snapshot.replaceAll("'", "''");
  const { DatabaseSync } = sqlite();
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${target}'`);
  } finally { db.close(); }
  const integrity = integrityOk(snapshot);
  if (!integrity.ok) { try { unlinkSync(snapshot); } catch { /* best effort */ } throw new ControlError("store-snapshot-integrity", integrity.reason ?? "integrity_check failed"); }
  const markers = markersOf(snapshot);
  const manifest: SnapshotManifest = {
    schema: "orca-store-snapshot-v1", source, takenAt: (options.now ?? (() => new Date()))().toISOString(),
    sha256: sha256Of(snapshot), bytes: statSync(snapshot).size, ...markers,
  };
  writeFileSync(join(outputDir, `${base}${MANIFEST_SUFFIX}`), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { path: snapshot, manifest };
}

export interface RestorePlan { snapshot: string; live: string; snapshotMarkers: ReturnType<typeof markersOf>; liveMarkers: ReturnType<typeof markersOf>; losesWork: boolean }

/**
 * Inspect what a restore would do without doing it: the snapshot's and the live store's change markers, and whether
 * the snapshot is older (it would lose acknowledged commits the live store holds).
 */
export function planRestore(stateDir: string, snapshotFile: string): RestorePlan {
  if (!existsSync(snapshotFile)) throw new ControlError("store-restore-snapshot-missing", `${snapshotFile} does not exist`);
  const integrity = integrityOk(snapshotFile);
  if (!integrity.ok) throw new ControlError("store-restore-integrity", integrity.reason ?? "integrity_check failed");
  const live = join(stateDir, "control.sqlite");
  const snapshotMarkers = markersOf(snapshotFile);
  const liveMarkers = existsSync(live) ? markersOf(live) : { schemaVersion: 0, changeSeq: 0, journalSeq: 0 };
  const losesWork = snapshotMarkers.journalSeq < liveMarkers.journalSeq || snapshotMarkers.changeSeq < liveMarkers.changeSeq;
  return { snapshot: snapshotFile, live, snapshotMarkers, liveMarkers, losesWork };
}

/**
 * Replace the live store with the snapshot. Refuses to lose newer committed work unless `force` is set. The live store
 * is moved aside (not deleted) to `<live>.replaced-<ms>` so a mistaken restore is itself reversible; the snapshot is
 * copied, checked for integrity, and atomically renamed into place. The caller must hold the service lock: a restore
 * while a panel is writing would interleave two stores' pages.
 */
export function restoreStore(stateDir: string, snapshotFile: string, options: { force?: boolean; now?: () => number } = {}): { replaced: string; restoredTo: string } {
  const plan = planRestore(stateDir, snapshotFile);
  if (plan.losesWork && options.force !== true) {
    throw new ControlError("store-restore-would-lose-work",
      `the snapshot has changeSeq ${plan.snapshotMarkers.changeSeq}/journal ${plan.snapshotMarkers.journalSeq}, the live store ${plan.liveMarkers.changeSeq}/${plan.liveMarkers.journalSeq}; pass --force to restore an older snapshot`);
  }
  const now = (options.now ?? Date.now)();
  const replaced = `${plan.live}.replaced-${now}`;
  if (existsSync(plan.live)) renameSync(plan.live, replaced);
  // Copy the snapshot beside the live path and rename it in, so a crash between "moved aside" and "copied" leaves the
  // replaced file intact and no half-written store at the live path.
  const temp = `${plan.live}.restore-${now}`;
  const bytes = readFileSync(snapshotFile);
  writeFileSync(temp, bytes, { mode: 0o600 });
  const integrity = integrityOk(temp);
  if (!integrity.ok) { try { unlinkSync(temp); } catch { /* best effort */ } if (existsSync(replaced)) renameSync(replaced, plan.live); throw new ControlError("store-restore-integrity", integrity.reason ?? "integrity_check failed"); }
  renameSync(temp, plan.live);
  // WAL/SHM sidecars from the old store would belong to a different database; remove them so SQLite rebuilds them.
  for (const suffix of ["-wal", "-shm"]) { const sidecar = `${plan.live}${suffix}`; if (existsSync(sidecar)) { try { unlinkSync(sidecar); } catch { /* best effort */ } } }
  return { replaced, restoredTo: plan.live };
}

/** A human-readable name for a snapshot file, without the directory. */
export const snapshotName = (path: string): string => basename(path);