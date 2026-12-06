import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { ControlError } from "./errors.js";
import { assertServiceLock } from "../service/serviceLock.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: a consistent, verified snapshot of the control store, and a restore that holds
 * the store's ownership and refuses to lose newer accepted work.
 *
 * The failure this guards against is the one the WAL drill (`docs/research/2026-12-05-wal-backup-and-effects.md`)
 * measured: a bare `cp` of the main file passes an integrity check and silently lacks the last committed transaction.
 * So the snapshot is taken with `VACUUM INTO`, which copies a transactional point-in-time image including the WAL's
 * committed pages, and it is reopened and integrity-checked before it is reported as written.
 *
 * Lineage is not the projection sequence. A projection marker moves only for group-body changes, so a store that
 * acknowledged a decision without touching a group body has the same marker as one that did not. The snapshot therefore
 * also records the SQLite change counter (bumped once per committed write transaction) and the store's own identity,
 * and a restore refuses to replace a different database on equal projection markers.
 *
 * Restore replaces the store only when the snapshot is not older than the live store's own highest durable marker,
 * unless the caller passes `force` after inspecting the difference. The caller must hold the service lock
 * (`heldUntil`); the lock is asserted again immediately before the rename, so a takeover between preflight and publish
 * refuses instead of interleaving two stores' pages.
 */

const SNAPSHOT_SUFFIX = ".snapshot";
const MANIFEST_SUFFIX = ".manifest.json";
/** One copy chunk. Large enough that syscall overhead is negligible, small enough that peak memory does not follow store size. */
const COPY_CHUNK = 1 << 20;

export interface SnapshotManifest {
  schema: "orca-store-snapshot-v1";
  source: string;
  takenAt: string;
  sha256: string;
  bytes: number;
  schemaVersion: number;
  changeSeq: number;
  journalSeq: number;
  /** The SQLite header change counter: one more per committed write transaction, group body or not. */
  sourceChangeCounter: number;
  /** The store's `meta.identity`: host and canonical path it belongs to. A restore refuses another store's image. */
  identity: string | null;
}

export interface SnapshotResult { path: string; manifest: SnapshotManifest }

function sqlite(): typeof import("node:sqlite") {
  return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
}

/** The SQLite file header's change counter (offset 24, 4 bytes big-endian). */
export function readChangeCounter(file: string): number {
  const fd = openSync(file, "r");
  try {
    const header = Buffer.alloc(4);
    if (readSync(fd, header, 0, 4, 24) !== 4) return 0;
    return header.readUInt32BE(0);
  } finally { closeSync(fd); }
}

/** The store's own highest committed markers, read from a fresh connection (no lock, no write). */
function markersOf(dbFile: string): { schemaVersion: number; changeSeq: number; journalSeq: number; identity: string | null } {
  const { DatabaseSync } = sqlite();
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const schema = db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value?: unknown } | undefined;
    const identity = (() => { try { return (db.prepare("SELECT value FROM meta WHERE key='identity'").get() as { value?: unknown } | undefined)?.value ?? null; } catch { return null; } })();
    // The projection state's `change_seq` is the marker every summary cursor reads; `oldest_retained_seq` bounds it.
    const state = (() => { try { return db.prepare("SELECT change_seq FROM projection_state WHERE singleton=1").get() as { change_seq?: unknown } | undefined; } catch { return undefined; } })();
    const journalSeq = Number(state?.change_seq ?? 0);
    return { schemaVersion: Number(schema?.value ?? 0), changeSeq: journalSeq, journalSeq, identity: identity === null ? null : String(identity) };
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

/**
 * Copy `source` to `target` in bounded chunks (one `COPY_CHUNK` at a time) and return the bytes written and their
 * sha256. A whole-file read would hold the store in memory; a restore of a large store must not.
 */
export function copyFileStreaming(source: string, target: string): { bytes: number; sha256: string } {
  const input = openSync(source, "r");
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    const output = openSync(target, "wx", 0o600);
    try {
      const buffer = Buffer.alloc(COPY_CHUNK);
      for (;;) {
        const n = readSync(input, buffer, 0, buffer.length, null);
        if (n <= 0) break;
        writeSync(output, buffer, 0, n);
        hash.update(buffer.subarray(0, n));
        bytes += n;
      }
      // The staged bytes must be durable before the rename publishes them.
      fsyncSync(output);
    } finally { closeSync(output); }
  } finally { closeSync(input); }
  return { bytes, sha256: hash.digest("hex") };
}

/** The manifest path that belongs beside a snapshot file (`<name>.snapshot` → `<name>.manifest.json`). */
export function manifestPathFor(snapshotFile: string): string {
  return snapshotFile.endsWith(SNAPSHOT_SUFFIX)
    ? `${snapshotFile.slice(0, -SNAPSHOT_SUFFIX.length)}${MANIFEST_SUFFIX}`
    : `${snapshotFile}${MANIFEST_SUFFIX}`;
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
  const sourceChangeCounter = readChangeCounter(source);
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
    sha256: copyDigestOf(snapshot), bytes: statSync(snapshot).size, ...markers,
    sourceChangeCounter,
  };
  writeFileSync(manifestPathFor(snapshot), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { path: snapshot, manifest };
}

/** The sha256 of a file read in bounded chunks (the same routine a restore verifies with). */
function copyDigestOf(file: string): string {
  const fd = openSync(file, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(COPY_CHUNK);
    for (;;) { const n = readSync(fd, buffer, 0, buffer.length, null); if (n <= 0) break; hash.update(buffer.subarray(0, n)); }
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

function readSnapshotManifest(snapshotFile: string): SnapshotManifest {
  const path = manifestPathFor(snapshotFile);
  if (!existsSync(path)) throw new ControlError("store-restore-manifest-missing", `${path} does not exist; a snapshot without its manifest has no lineage`);
  let manifest: SnapshotManifest;
  try { manifest = JSON.parse(readFileSync(path, "utf8")) as SnapshotManifest; }
  catch (error) { throw new ControlError("store-restore-manifest-mismatch", `${path}: ${(error as Error).message}`); }
  if (manifest.schema !== "orca-store-snapshot-v1" || typeof manifest.sha256 !== "string" || !Number.isSafeInteger(manifest.bytes)) {
    throw new ControlError("store-restore-manifest-mismatch", `${path}: not an orca-store-snapshot-v1 manifest`);
  }
  return manifest;
}

export interface RestorePlan {
  snapshot: string;
  live: string;
  snapshotMarkers: ReturnType<typeof markersOf>;
  liveMarkers: ReturnType<typeof markersOf>;
  losesWork: boolean;
  /** Why a restore would lose work, when it would; empty otherwise. */
  reasons: string[];
}

/**
 * Inspect what a restore would do without doing it: the snapshot's and the live store's change markers, and whether
 * the snapshot is older (it would lose acknowledged commits the live store holds). A snapshot for a different store
 * (its recorded identity names another path) or an unchanged projection marker does not prove the live store holds
 * nothing newer; the SQLite change counter catches the writes no projection marker moves.
 */
export function planRestore(stateDir: string, snapshotFile: string): RestorePlan {
  if (!existsSync(snapshotFile)) throw new ControlError("store-restore-snapshot-missing", `${snapshotFile} does not exist`);
  const manifest = readSnapshotManifest(snapshotFile);
  // Verify the manifest against the bytes before anything else: a manifest that does not describe this file proves
  // nothing about what the restore would publish.
  const actual = copyDigestOf(snapshotFile);
  if (actual !== manifest.sha256 || statSync(snapshotFile).size !== manifest.bytes) {
    throw new ControlError("store-restore-manifest-mismatch", `${snapshotFile}: manifest names ${manifest.bytes} B/sha256 ${manifest.sha256.slice(0, 16)}…, bytes are ${statSync(snapshotFile).size} B/sha256 ${actual.slice(0, 16)}…`);
  }
  const integrity = integrityOk(snapshotFile);
  if (!integrity.ok) throw new ControlError("store-restore-integrity", integrity.reason ?? "integrity_check failed");
  const live = join(stateDir, "control.sqlite");
  const snapshotMarkers = markersOf(snapshotFile);
  // Never open the live store through SQLite while a `-wal` sidecar exists: a read-only open of a WAL database still
  // rewrites `-shm`, which is the sidecar this restore must keep bound to the image it preserves. With a WAL present the
  // main file alone is not the committed state, so the restore is conservatively treated as losing work.
  const liveWal = existsSync(`${live}-wal`);
  const liveMarkers = existsSync(live) && !liveWal ? markersOf(live) : { schemaVersion: 0, changeSeq: 0, journalSeq: 0, identity: null };
  const reasons: string[] = [];
  if (existsSync(live) && liveWal) reasons.push(`the live store has a WAL sidecar; its committed state is not in the main file alone`);
  if (snapshotMarkers.identity !== null && liveMarkers.identity !== null && snapshotMarkers.identity !== liveMarkers.identity) {
    reasons.push(`the snapshot belongs to ${snapshotMarkers.identity}, the live store is ${liveMarkers.identity}`);
  }
  if (snapshotMarkers.journalSeq < liveMarkers.journalSeq || snapshotMarkers.changeSeq < liveMarkers.changeSeq) {
    reasons.push(`the snapshot has changeSeq ${snapshotMarkers.changeSeq}/journal ${snapshotMarkers.journalSeq}, the live store ${liveMarkers.changeSeq}/${liveMarkers.journalSeq}`);
  }
  const liveCounter = existsSync(live) ? readChangeCounter(live) : 0;
  if (liveCounter > manifest.sourceChangeCounter) {
    reasons.push(`the live store committed ${liveCounter - manifest.sourceChangeCounter} transaction(s) since the snapshot (counter ${manifest.sourceChangeCounter} → ${liveCounter})`);
  }
  return { snapshot: snapshotFile, live, snapshotMarkers, liveMarkers, losesWork: reasons.length > 0, reasons };
}

export interface RestoreOptions {
  /** The acquisition the caller holds (`HeldLock.nonce`). Asserted immediately before the publish rename. */
  heldUntil?: string;
  force?: boolean;
  now?: () => number;
}

/**
 * Replace the live store with the snapshot. Refuses to lose newer committed work unless `force` is set, and refuses
 * unless the caller still holds the service lock (`heldUntil`). The staged copy is verified (manifest hash, integrity)
 * before the live store is touched; the live store and its sidecars move aside together to `<live>.replaced-<ms>` (a
 * mistaken restore is itself reversible), and the staged file is renamed into place. A crash before the rename leaves
 * the live store and its sidecars intact; a crash after it leaves the replaced image intact.
 */
export function restoreStore(stateDir: string, snapshotFile: string, options: RestoreOptions = {}): { replaced: string; restoredTo: string } {
  const plan = planRestore(stateDir, snapshotFile);
  if (plan.losesWork && options.force !== true) {
    throw new ControlError("store-restore-would-lose-work", `${plan.reasons.join("; ")}; pass --force to restore an older snapshot`);
  }
  if (options.heldUntil === undefined) throw new ControlError("control-writer-active", "restore needs the service lock; pass the acquisition it holds");
  const now = (options.now ?? Date.now)();
  const temp = `${plan.live}.restore-${now}`;
  // Stage and verify before touching the live store.
  try {
    const copied = copyFileStreaming(snapshotFile, temp);
    if (copied.sha256 !== readSnapshotManifest(snapshotFile).sha256) throw new ControlError("store-restore-manifest-mismatch", `${temp}: the staged bytes do not match the snapshot manifest`);
    const integrity = integrityOk(temp);
    if (!integrity.ok) throw new ControlError("store-restore-integrity", integrity.reason ?? "integrity_check failed");
  } catch (error) {
    try { if (existsSync(temp)) unlinkSync(temp); } catch { /* best effort */ }
    throw error;
  }
  assertServiceLock(stateDir, options.heldUntil);
  const replaced = `${plan.live}.replaced-${now}`;
  // The database and its sidecars move together: a WAL's committed pages belong to the image being kept, so deleting
  // them (as a sidecar cleanup would) detaches acknowledged work from the store it is recovering. A `-journal` is the
  // rollback journal's own record: a store that crashed mid-transaction (DELETE mode) has one, and leaving it beside a
  // replacement database would let SQLite roll the *new* file back with the *old* journal's pages.
  const moved: Array<[string, string]> = [];
  try {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      if (!existsSync(`${plan.live}${suffix}`)) continue;
      renameSync(`${plan.live}${suffix}`, `${replaced}${suffix}`);
      moved.push([`${plan.live}${suffix}`, `${replaced}${suffix}`]);
    }
    renameSync(temp, plan.live);
  } catch (error) {
    // Put the live store back exactly as it was found.
    try { if (existsSync(temp)) unlinkSync(temp); } catch { /* best effort */ }
    for (const [from, to] of moved.reverse()) { try { renameSync(to, from); } catch { /* best effort */ } }
    throw error;
  }
  return { replaced, restoredTo: plan.live };
}

/** A human-readable name for a snapshot file, without the directory. */
export const snapshotName = (path: string): string => basename(path);