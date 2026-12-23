import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import { idSchema } from "./schema.js";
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
 * Restore requires byte evidence before replacing an existing store without force. The live image must match either
 * the verified snapshot or the source image captured under a SQLite read lock. The store's identity is checked, and
 * projection markers and the SQLite header counter provide diagnostics. The caller must hold the service lock
 * (`heldUntil`), which is asserted immediately before the rename.
 */

const SNAPSHOT_SUFFIX = ".snapshot";
const MANIFEST_SUFFIX = ".manifest.json";
const AUTOMATIC_BASE = /^control-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;
export const SNAPSHOT_MANIFEST_SCHEMA = "orca-store-snapshot-v1";
/** One copy chunk. Large enough that syscall overhead is negligible, small enough that peak memory does not follow store size. */
const COPY_CHUNK = 1 << 20;

export interface SnapshotManifest {
  schema: typeof SNAPSHOT_MANIFEST_SCHEMA;
  source: string;
  takenAt: string;
  sha256: string;
  bytes: number;
  schemaVersion: number;
  changeSeq: number;
  journalSeq: number;
  /** The SQLite header change counter: one more per committed write transaction, group body or not. */
  sourceChangeCounter: number;
  /**
   * The exact sha256 of the rollback-journal source bytes the snapshot was taken from, present only when the source was
   * a clean 1/1 SQLite image with no sidecar and the bytes were captured under a real SQLite read guard. The snapshot
   * itself is a `VACUUM INTO` copy, so its bytes (and change counter) do not prove anything about the live source.
   */
  sourceFileSha256?: string;
  /** The store's `meta.identity`: host and canonical path it belongs to. A restore refuses another store's image. */
  identity: string | null;
  /** Store-copies spec 2026-12-20 R2: why Orca took it. Absent in older manifests. */
  reason?: SnapshotReason;
  /** Orca rotates unnamed copies beside the live store. Named or external copies belong to the user. */
  retention?: "automatic" | "named";
}

export type SnapshotReason = "migration" | "carry-over" | "release-switch" | "manual";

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
    const identity = db.prepare("SELECT value FROM meta WHERE key='identity'").get()?.value ?? null;
    // Older stores may lack the projection table. If it exists but cannot be read, the markers are uncertain.
    const hasProjection = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='projection_state'").get();
    const state = hasProjection ? db.prepare("SELECT change_seq FROM projection_state WHERE singleton=1").get() : undefined;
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
 * The live store is opened read-only for the VACUUM. No service lock is needed.
 * Returns the verified snapshot path and manifest. Capturing source evidence can delay a writer's commit.
 *
 * Store-copies spec 2026-12-20 R3: the snapshot path is reserved with an exclusive create at 0600 and the VACUUM writes
 * into that empty file, so two snapshots can never share a path and the copy never exists at a wider mode. An automatic
 * name (no `name`) whose stamp is taken -- by a snapshot or a lone manifest -- moves forward one millisecond: a copy is
 * never skipped because a name is taken. A named snapshot whose name is taken is refused.
 *
 * R4 (calling invariant): the source capture closes a raw descriptor of `control.sqlite`, which under POSIX advisory
 * locking drops every SQLite lock this process holds on the file. Call this only while this process's connections hold
 * no transaction on the store.
 */
export function snapshotStore(stateDir: string, outputDir: string, options: { name?: string; reason?: SnapshotReason; now?: () => Date } = {}): SnapshotResult {
  const source = join(stateDir, "control.sqlite");
  if (!existsSync(source)) throw new ControlError("store-snapshot-source-missing", `${source} does not exist`);
  const clock = options.now ?? (() => new Date());
  const name = options.name;
  if (name !== undefined) {
    // Tester #737: a name is one path segment (the id grammar), so both files stay in outputDir.
    if (!idSchema.safeParse(name).success) throw new ControlError("store-snapshot-name-invalid", `${JSON.stringify(name)} is not one name: letters, digits, '.', '_' and '-', starting with a letter or digit`);
    // Older CLIs rotate by name alone. Keep new explicit names out of their automatic namespace as well.
    if (AUTOMATIC_BASE.test(name)) throw new ControlError("store-snapshot-name-invalid", `${JSON.stringify(name)} is reserved for automatic backups; choose a name such as ${JSON.stringify(`backup-${name}`)}`);
  }
  const retention = name === undefined && sameOutputDirectory(stateDir, outputDir) ? "automatic" : "named";
  const snapshot = reserveSnapshotPath(outputDir, name, clock());
  let manifest: SnapshotManifest;
  try {
    const capture = captureStableSource(source, snapshot);
    const integrity = integrityOk(snapshot);
    if (!integrity.ok) throw new ControlError("store-snapshot-integrity", `${integrity.reason ?? "integrity_check failed"} -- the copy of ${source} fails SQLite's integrity check, so nothing that needed it ran; earlier copies: orca store list, and orca store restore --from <file> puts one back`);
    const markers = markersOf(snapshot);
    manifest = {
      schema: SNAPSHOT_MANIFEST_SCHEMA, source, takenAt: clock().toISOString(), retention,
      sha256: copyDigestOf(snapshot), bytes: statSync(snapshot).size, ...markers,
      ...(capture.sourceFileSha256 === null ? {} : { sourceFileSha256: capture.sourceFileSha256 }),
      sourceChangeCounter: capture.sourceChangeCounter,
      ...(options.reason === undefined ? {} : { reason: options.reason }),
    };
  } catch (error) {
    try { unlinkSync(snapshot); } catch { /* best effort */ }
    throw error;
  }
  writeFileSync(manifestPathFor(snapshot), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  return { path: snapshot, manifest };
}

/** Follow directory aliases, including case variants on volumes where realpath may return the caller's spelling. */
function sameOutputDirectory(stateDir: string, outputDir: string): boolean {
  if (stateDir === outputDir) return true;
  const state = statSync(stateDir, { bigint: true });
  const output = statSync(outputDir, { bigint: true });
  return state.dev === output.dev && state.ino === output.ino;
}

/** The automatic name for a moment: `control-<ISO with '-' for ':' and '.'>`. */
const automaticBase = (at: Date): string => `control-${at.toISOString().replace(/[:.]/g, "-")}`;

/** Recover the time key from a generated filename, including any collision offset. */
export function automaticSnapshotTime(fileName: string): number | null {
  if (!fileName.endsWith(SNAPSHOT_SUFFIX)) return null;
  const base = fileName.slice(0, -SNAPSHOT_SUFFIX.length);
  const match = AUTOMATIC_BASE.exec(base);
  if (match === null) return null;
  const at = Date.parse(`${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`);
  return Number.isFinite(at) && automaticBase(new Date(at)) === base ? at : null;
}

/** R3: create the snapshot file exclusively (0600, empty) under a free name; see snapshotStore. */
function reserveSnapshotPath(outputDir: string, name: string | undefined, at: Date): string {
  for (let ms = at.getTime(); ; ms += 1) {
    const base = name ?? automaticBase(new Date(ms));
    const snapshot = join(outputDir, `${base}${SNAPSHOT_SUFFIX}`);
    const taken = existsSync(manifestPathFor(snapshot));
    if (!taken) {
      try { closeSync(openSync(snapshot, "wx", 0o600)); return snapshot; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (name !== undefined) throw new ControlError("store-snapshot-exists", `${snapshot} already exists`);
  }
}

const SQLITE_MAGIC = Buffer.from("SQLite format 3\u0000", "latin1");

interface SqliteHeader { magic: boolean; writeVersion: number; readVersion: number; counter: number }

/** The SQLite file header (first 100 bytes) of an open descriptor, read from position 0 without moving its offset. */
function headerOfDescriptor(fd: number): SqliteHeader | null {
  const header = Buffer.alloc(100);
  if (readSync(fd, header, 0, 100, 0) !== 100) return null;
  return {
    magic: header.subarray(0, 16).equals(SQLITE_MAGIC),
    writeVersion: header[18]!,
    readVersion: header[19]!,
    counter: header.readUInt32BE(24),
  };
}

const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"];

function sidecarsOf(file: string): string[] {
  return SIDECAR_SUFFIXES.filter((suffix) => lstatSync(`${file}${suffix}`, { throwIfNoEntry: false }) !== undefined);
}

function rollbackHeader(header: SqliteHeader | null): header is SqliteHeader {
  return header !== null && header.magic && header.writeVersion === 1 && header.readVersion === 1;
}

function descriptorMatchesPath(fd: number, file: string): boolean {
  const opened = fstatSync(fd, { bigint: true });
  const path = statSync(file, { bigint: true });
  return opened.dev === path.dev && opened.ino === path.ino;
}

/** The sha256 of the descriptor's bytes, read from position 0. The descriptor stays open; the caller owns its lifetime. */
function digestOfDescriptor(fd: number): string {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(COPY_CHUNK);
  let position = 0;
  for (;;) {
    const n = readSync(fd, buffer, 0, buffer.length, position);
    if (n <= 0) break;
    hash.update(buffer.subarray(0, n));
    position += n;
  }
  return hash.digest("hex");
}

interface SourceCapture { sourceFileSha256: string | null; sourceChangeCounter: number }

/**
 * Freeze a clean rollback-journal source's raw bytes under a real SQLite read guard, and take the snapshot copy with a
 * separate read-only opener.
 *
 * The raw descriptor is opened BEFORE the guard and stays open until both SQLite connections are closed: under POSIX
 * advisory locking, closing any descriptor for the file drops this process's locks, and a writer could then commit
 * between the digest and the VACUUM. The counter and digest come from that same descriptor under the guard, and the
 * digest is taken before the VACUUM. Proof is omitted (the backup still runs) when the source is not a clean 1/1 image
 * with no sidecars, when the guard cannot be acquired, or when the path's inode/counter or sidecars change during
 * capture. A VACUUM that failed is never retried into a partial file.
 */
function captureStableSource(source: string, target: string): SourceCapture {
  const { DatabaseSync } = sqlite();
  const fd = openSync(source, "r");
  let guard: import("node:sqlite").DatabaseSync | undefined;
  let digest: string | null = null;
  try {
    const before = headerOfDescriptor(fd);
    let counter = before?.counter ?? 0;
    try {
      if (rollbackHeader(before) && sidecarsOf(source).length === 0 && descriptorMatchesPath(fd, source)) {
        guard = new DatabaseSync(source, { readOnly: true });
        guard.exec("BEGIN");
        guard.prepare("SELECT count(*) FROM main.sqlite_schema").get();
        const header = headerOfDescriptor(fd);
        if (rollbackHeader(header) && sidecarsOf(source).length === 0 && descriptorMatchesPath(fd, source)) {
          counter = header.counter;
          digest = digestOfDescriptor(fd);
        }
      }
    } catch {
      // The optional proof could not be captured. Let SQLite attempt the usual backup once.
      digest = null;
    }
    const vacuum = new DatabaseSync(source, { readOnly: true });
    try {
      vacuum.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
      if (digest !== null) {
        try {
          const after = headerOfDescriptor(fd);
          if (!rollbackHeader(after) || after.counter !== counter
            || sidecarsOf(source).length > 0 || !descriptorMatchesPath(fd, source)) digest = null;
        } catch { digest = null; }
      }
    } finally { vacuum.close(); }
    return { sourceFileSha256: digest, sourceChangeCounter: counter };
  } finally {
    try { guard?.close(); } finally { closeSync(fd); }
  }
}

/** The sha256 of a file read in bounded chunks (the same routine a restore verifies with). */
function copyDigestOf(file: string): string {
  const fd = openSync(file, "r");
  try { return digestOfDescriptor(fd); } finally { closeSync(fd); }
}

function readSnapshotManifest(snapshotFile: string): SnapshotManifest {
  const path = manifestPathFor(snapshotFile);
  if (!existsSync(path)) throw new ControlError("store-restore-manifest-missing", `${path} does not exist; a snapshot without its manifest has no lineage`);
  let manifest: SnapshotManifest;
  try { manifest = JSON.parse(readFileSync(path, "utf8")) as SnapshotManifest; }
  catch (error) { throw new ControlError("store-restore-manifest-mismatch", `${path}: ${(error as Error).message}`); }
  if (manifest.schema !== SNAPSHOT_MANIFEST_SCHEMA || typeof manifest.sha256 !== "string" || !Number.isSafeInteger(manifest.bytes)) {
    throw new ControlError("store-restore-manifest-mismatch", `${path}: not an orca-store-snapshot-v1 manifest`);
  }
  // The optional key is either absent (legacy) or a canonical lowercase sha256. A present but different value is a
  // malformed manifest, not a proof to ignore.
  if (manifest.sourceFileSha256 !== undefined && (typeof manifest.sourceFileSha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.sourceFileSha256))) {
    throw new ControlError("store-restore-manifest-mismatch", `${path}: sourceFileSha256 is not a canonical sha256`);
  }
  return manifest;
}

interface VerifiedSnapshot {
  file: string;
  manifest: SnapshotManifest;
  markers: ReturnType<typeof markersOf>;
}

function verifySnapshot(snapshotFile: string): VerifiedSnapshot {
  if (!existsSync(snapshotFile)) throw new ControlError("store-restore-snapshot-missing", `${snapshotFile} does not exist`);
  const manifest = readSnapshotManifest(snapshotFile);
  const actual = copyDigestOf(snapshotFile);
  const bytes = statSync(snapshotFile).size;
  if (actual !== manifest.sha256 || bytes !== manifest.bytes) {
    throw new ControlError("store-restore-manifest-mismatch", `${snapshotFile}: manifest names ${manifest.bytes} B/sha256 ${manifest.sha256.slice(0, 16)}…, bytes are ${bytes} B/sha256 ${actual.slice(0, 16)}…`);
  }
  const integrity = integrityOk(snapshotFile);
  if (!integrity.ok) throw new ControlError("store-restore-integrity", integrity.reason ?? "integrity_check failed");
  return { file: snapshotFile, manifest, markers: markersOf(snapshotFile) };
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
 * Inspect what a restore would do without doing it: verify the snapshot, then decide whether replacing the live store
 * would discard work it cannot prove is absent.
 *
 * A marker or counter comparison cannot answer that: `VACUUM INTO` resets the header counter, so a restored-and-written
 * live store can sit BELOW the snapshot's source counter with an unchanged projection. The decision therefore needs a
 * positive byte proof for the existing target: the exact verified snapshot bytes, or the exact frozen source bytes the
 * manifest recorded at capture. Counter and marker mismatches only explain a refusal.
 *
 * The live store is opened through SQLite only when its header is a verified 1/1 rollback image and no `-wal`, `-shm`
 * or `-journal` exists. A WAL/SHM sidecar means the main file alone is not the committed state; a read-only SQLite open
 * of a 2/2 image can itself create sidecars. Both are treated as uncertainty and refuse without opening.
 */
export function planRestore(stateDir: string, snapshotFile: string): RestorePlan {
  return planVerifiedRestore(stateDir, verifySnapshot(snapshotFile));
}

function planVerifiedRestore(stateDir: string, snapshot: VerifiedSnapshot): RestorePlan {
  const live = join(stateDir, "control.sqlite");
  const { liveMarkers, reasons } = inspectLive(live, snapshot.manifest, snapshot.markers);
  return { snapshot: snapshot.file, live, snapshotMarkers: snapshot.markers, liveMarkers, losesWork: reasons.length > 0, reasons };
}

function inspectLive(live: string, manifest: SnapshotManifest, snapshotMarkers: ReturnType<typeof markersOf>) {
  let liveMarkers: ReturnType<typeof markersOf> = { schemaVersion: 0, changeSeq: 0, journalSeq: 0, identity: null };
  const reasons: string[] = [];
  try {
    const sidecars = sidecarsOf(live);
    const path = lstatSync(live, { throwIfNoEntry: false });
    if (sidecars.length > 0) {
      reasons.push(`the live store has ${sidecars.join("/")} sidecar(s); its committed state cannot be determined from the main file`);
    } else if (path !== undefined) {
      if (!path.isFile()) throw new Error("expected a regular file");
      const fd = openSync(live, "r");
      try {
        const header = headerOfDescriptor(fd);
        if (!rollbackHeader(header)) {
          reasons.push("the live store does not have a readable 1/1 SQLite rollback-journal header");
        } else if (sidecarsOf(live).length > 0 || !descriptorMatchesPath(fd, live)) {
          reasons.push("the live store changed during inspection");
        } else {
          liveMarkers = markersOf(live);
          if (snapshotMarkers.identity !== null && liveMarkers.identity !== null && snapshotMarkers.identity !== liveMarkers.identity) {
            reasons.push(`the snapshot belongs to ${snapshotMarkers.identity}, the live store is ${liveMarkers.identity}`);
          }
          const liveDigest = digestOfDescriptor(fd);
          if (liveDigest !== manifest.sha256 && liveDigest !== manifest.sourceFileSha256) {
            reasons.push(manifest.sourceFileSha256 === undefined
              ? "the live bytes differ from the verified snapshot, which has no unchanged-source evidence"
              : "the live bytes match neither the verified snapshot nor its frozen source image");
            if (snapshotMarkers.journalSeq < liveMarkers.journalSeq || snapshotMarkers.changeSeq < liveMarkers.changeSeq) {
              reasons.push(`the snapshot has changeSeq ${snapshotMarkers.changeSeq}/journal ${snapshotMarkers.journalSeq}, the live store ${liveMarkers.changeSeq}/${liveMarkers.journalSeq}`);
            }
            if (header.counter !== manifest.sourceChangeCounter) {
              reasons.push(`the live store's header counter ${header.counter} differs from the snapshot's source counter ${manifest.sourceChangeCounter}`);
            }
          }
          const after = headerOfDescriptor(fd);
          if (!rollbackHeader(after) || after.counter !== header.counter || sidecarsOf(live).length > 0 || !descriptorMatchesPath(fd, live)) {
            reasons.push("the live store changed during inspection");
          }
        }
      } finally { closeSync(fd); }
    }
  } catch (error) {
    reasons.push(`the live store could not be inspected (${(error as Error).message})`);
  }
  return { liveMarkers, reasons };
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
  return prepareStoreRestore(stateDir, snapshotFile)(options);
}

/** Verify the input before the caller takes ownership. The returned operation inspects and replaces the live store. */
export function prepareStoreRestore(stateDir: string, snapshotFile: string) {
  const snapshot = verifySnapshot(snapshotFile);
  return (options: RestoreOptions) => restoreVerifiedSnapshot(stateDir, snapshot, options);
}

function restoreVerifiedSnapshot(stateDir: string, snapshot: VerifiedSnapshot, options: RestoreOptions): { replaced: string; restoredTo: string } {
  const plan = planVerifiedRestore(stateDir, snapshot);
  if (plan.losesWork && options.force !== true) {
    throw new ControlError("store-restore-would-lose-work", `${plan.reasons.join("; ")}; pass --force to replace the live store`);
  }
  if (options.heldUntil === undefined) throw new ControlError("control-writer-active", "restore needs the service lock; pass the acquisition it holds");
  const now = (options.now ?? Date.now)();
  const temp = `${plan.live}.restore-${now}`;
  // Stage and verify before touching the live store.
  try {
    const copied = copyFileStreaming(snapshot.file, temp);
    if (copied.sha256 !== snapshot.manifest.sha256) throw new ControlError("store-restore-manifest-mismatch", `${temp}: the staged bytes do not match the verified snapshot`);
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