/**
 * Owned storage: the copies of the control store Orca keeps beside it, and how many.
 *
 * Store-copies spec docs/superpowers/specs/2026-12-20-store-copies-one-kind-design.md (rev2, #725) supersedes the
 * per-kind rules of the 2026-12-18 owned-storage spec: every copy Orca takes is a snapshot (storeSnapshot.ts) with a
 * `reason`; one classifier (`storeCopies`) is what `status --disk`, `store list`, `store remove` and every prune read;
 * one retention rule (`pruneStoreCopies`) keeps the newest SNAPSHOTS_KEPT automatic copies, the last
 * RELEASE_SWITCH_KEPT release-switch snapshots and whatever the caller protects. Release artifacts are the service
 * layer's kind (src/service/releaseRetention.ts); orphan exports keep by age (orphanGc.ts exportKeepMs).
 *
 * Legacy bare copies Orca wrote before that change -- the pre-migration `control.sqlite.pre-v<N>-<ms>[-n]` and the
 * profile carry-over `control.sqlite.bak.<ms>[-n]` (a 13+ digit millisecond epoch; tester #560) -- are automatic copies
 * too, so the same rule retires them once newer snapshots exist. A copy a person made under another name (a seconds
 * epoch, a date, any other suffix) is never Orca's, nor is anything that is not a regular file.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, unlinkSync, type BigIntStats } from "node:fs";
import { basename, join } from "node:path";
import { automaticSnapshotTime, manifestPathFor, SNAPSHOT_MANIFEST_SCHEMA, type SnapshotManifest, type SnapshotReason } from "./storeSnapshot.js";

/** Automatic copies kept by count (R6): the last switch, the migration it led to, and one more. */
export const SNAPSHOTS_KEPT = 3;
/** Release-switch snapshots kept by rule: the one now live and the one a one-step rollback's hint names (B1). */
export const RELEASE_SWITCH_KEPT = 2;

const LEGACY = [/^control\.sqlite\.pre-v\d+-(\d{13,})(?:-(\d+))?$/, /^control\.sqlite\.bak\.(\d{13,})(?:-(\d+))?$/];
const DATABASE_FILES = new Set(["control.sqlite", "control.sqlite-wal", "control.sqlite-shm", "control.sqlite-journal"]);

export interface StoreCopy {
  /** The file name `store list` shows and `store remove` takes. */
  name: string;
  /** The files that make it: a snapshot then its manifest (when present), a legacy copy alone, or a copy and its sidecars. */
  files: string[];
  bytes: number;
  kind: "automatic" | "named" | "other";
  reason: SnapshotReason | null;
  /** A bare copy Orca wrote before snapshots carried a manifest: `store restore` cannot verify it. */
  legacy: boolean;
  /** The time key (R5): ms from the name for an automatic copy, else the manifest's takenAt, else mtime. */
  at: number;
  /** Tie-break within one ms: a legacy name's `-<n>` suffix. */
  n: number;
}

function regularInfo(path: string): BigIntStats | undefined {
  try {
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return info?.isFile() ? info : undefined;
  } catch { return undefined; }
}

function sameFile(observed: BigIntStats | undefined, current: BigIntStats | undefined): boolean {
  return observed !== undefined && current !== undefined && observed.dev === current.dev && observed.ino === current.ino
    && observed.size === current.size && observed.mtimeNs === current.mtimeNs && observed.ctimeNs === current.ctimeNs;
}

interface FileObservation { info: BigIntStats; text?: string }

function readRegularText(path: string): { info: BigIntStats; text: string } | undefined {
  try {
    // Inspect and read the same descriptor. Do not follow a sidecar symlink or wait for a FIFO writer.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd, { bigint: true });
      return info.isFile() ? { info, text: readFileSync(fd, "utf8") } : undefined;
    } finally { closeSync(fd); }
  } catch { return undefined; }
}

type ManifestFields = Partial<Record<keyof SnapshotManifest, unknown>>;

function manifestFields(text: string | undefined): ManifestFields {
  if (text === undefined) return {};
  try { return (JSON.parse(text) as ManifestFields | null) ?? {}; }
  catch { return {}; }
}

function snapshotReason(reason: unknown): SnapshotReason | null {
  switch (reason) {
    case "migration": case "carry-over": case "release-switch": case "manual": return reason;
    default: return null;
  }
}

function mayRotate(fields: ManifestFields, bytes: number, at: number, reason: SnapshotReason | null): boolean {
  if (fields.schema !== SNAPSHOT_MANIFEST_SCHEMA || !Number.isFinite(at) || new Date(at).toISOString() !== fields.takenAt
    || typeof fields.schemaVersion !== "number" || !Number.isSafeInteger(fields.schemaVersion) || fields.schemaVersion < 0
    || typeof fields.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(fields.sha256)
    || !Number.isSafeInteger(fields.bytes) || fields.bytes !== bytes || bytes <= 0) return false;
  if (fields.retention === "automatic") return fields.reason === undefined || reason !== null;
  // Only legacy system reasons establish that the caller passed no name. Both forms of the old manual CLI used `manual`.
  return fields.retention === undefined && reason !== null && reason !== "manual";
}

/** Every copy of the store in `stateDir`, newest first by the R5 time key. An unreadable directory has none. */
export function storeCopies(stateDir: string): StoreCopy[] {
  return scanStoreCopies(stateDir);
}

function scanStoreCopies(stateDir: string, observed?: Map<string, FileObservation>): StoreCopy[] {
  let names: string[];
  try { names = readdirSync(stateDir); } catch { return []; }
  const copies: StoreCopy[] = [];
  const others = new Map<string, StoreCopy>();
  for (const name of names) {
    const path = join(stateDir, name);
    if (name.endsWith(".snapshot")) {
      const snapshot = regularInfo(path);
      if (snapshot === undefined) continue;
      const bytes = Number(snapshot.size);
      const manifest = manifestPathFor(path);
      const sidecar = readRegularText(manifest);
      const fields = manifestFields(sidecar?.text);
      const files = sidecar === undefined ? [path] : [path, manifest];
      const reason = snapshotReason(fields.reason);
      const takenAt = typeof fields.takenAt === "string" ? Date.parse(fields.takenAt) : NaN;
      const generatedAt = automaticSnapshotTime(name);
      if (generatedAt !== null && sidecar !== undefined && mayRotate(fields, bytes, takenAt, reason)) {
        observed?.set(path, { info: snapshot });
        observed?.set(manifest, sidecar);
        copies.push({ name, files, bytes, kind: "automatic", reason, legacy: false, at: generatedAt, n: 0 });
      } else {
        const at = Number.isFinite(takenAt) ? takenAt : Number(snapshot.mtimeNs) / 1e6;
        copies.push({ name, files, bytes, kind: "named", reason, legacy: false, at, n: 0 });
      }
      continue;
    }
    const legacy = LEGACY.map((pattern) => pattern.exec(name)).find((match) => match !== null) ?? null;
    if (legacy !== null) {
      const info = regularInfo(path);
      if (info === undefined) continue;
      observed?.set(path, { info });
      const reason: SnapshotReason = name.startsWith("control.sqlite.pre-v") ? "migration" : "carry-over";
      copies.push({ name, files: [path], bytes: Number(info.size), kind: "automatic", reason, legacy: true, at: Number(legacy[1]), n: legacy[2] === undefined ? 0 : Number(legacy[2]) });
      continue;
    }
    // Every other `control.sqlite.<x>` copy (a restore's `.replaced-<ms>`, a leftover `.restore-<ms>`, a person's own
    // name), once per main file with its sidecars in its bytes (release-snapshot spec 2026-12-19 R7).
    if (DATABASE_FILES.has(name) || !name.startsWith("control.sqlite.")) continue;
    const info = regularInfo(path);
    if (info === undefined) continue;
    const main = name.replace(/-(?:wal|shm|journal)$/, "");
    const entry = others.get(main) ?? { name: main, files: [], bytes: 0, kind: "other" as const, reason: null, legacy: false, at: 0, n: 0 };
    entry.files.push(path);
    entry.bytes += Number(info.size);
    entry.at = Math.max(entry.at, Number(info.mtimeNs) / 1e6);
    others.set(main, entry);
  }
  copies.push(...others.values());
  return copies.sort((a, b) => b.at - a.at || b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** What a control-layer pruner (migration at open, profile carry-over) may remove: never a switch's or a person's (R6). */
export const controlMay = (copy: StoreCopy): boolean => copy.legacy || copy.reason === "migration" || copy.reason === "carry-over";

export interface BackupPrune { removed: string[]; failed: Array<{ path: string; error: string }> }

/**
 * R6: keep the newest SNAPSHOTS_KEPT automatic copies, the newest RELEASE_SWITCH_KEPT `release-switch` ones and every
 * path in `protect`; remove every other automatic copy `may` allows -- a snapshot first and its manifest last (a failed
 * first unlink keeps the manifest), a legacy copy alone. A failure is reported, never thrown: it must not fail the step
 * the prune follows.
 */
export function pruneStoreCopies(stateDir: string, options: { may?: (copy: StoreCopy) => boolean; protect?: ReadonlyArray<string | null | undefined> } = {}): BackupPrune {
  const may = options.may ?? (() => true);
  const protect = new Set((options.protect ?? []).filter((path): path is string => typeof path === "string").map((path) => basename(path)));
  const observed = new Map<string, FileObservation>();
  const stillObserved = (path: string): boolean => {
    const previous = observed.get(path);
    if (previous === undefined) return false;
    if (previous.text === undefined) return sameFile(previous.info, regularInfo(path));
    // A same-size edit can stay within one filesystem timestamp tick. Re-read only the sidecar, not the database.
    const current = readRegularText(path);
    return current?.text === previous.text && sameFile(previous.info, current.info);
  };
  const automatic = scanStoreCopies(stateDir, observed).filter((copy) => copy.kind === "automatic");
  const kept = new Set<StoreCopy>(automatic.slice(0, SNAPSHOTS_KEPT));
  for (const copy of automatic.filter((candidate) => candidate.reason === "release-switch").slice(0, RELEASE_SWITCH_KEPT)) kept.add(copy);
  const result: BackupPrune = { removed: [], failed: [] };
  for (const copy of automatic) {
    if (kept.has(copy) || protect.has(copy.name) || !may(copy)) continue;
    // Discard stale observations of either member before removing the snapshot. Check the sidecar again before its unlink.
    if (!copy.files.every(stillObserved)) continue;
    for (const [index, path] of copy.files.entries()) {
      if (index > 0 && !stillObserved(path)) break;
      try { unlinkSync(path); result.removed.push(path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          result.failed.push({ path, error: error instanceof Error ? error.message : String(error) });
        }
        break; // keep the sidecar if this pass did not unlink the snapshot
      }
    }
  }
  return result;
}
