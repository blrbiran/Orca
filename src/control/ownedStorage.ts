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
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { manifestPathFor, type SnapshotReason } from "./storeSnapshot.js";

/** Automatic copies kept by count (R6): the last switch, the migration it led to, and one more. */
export const SNAPSHOTS_KEPT = 3;
/** Release-switch snapshots kept by rule: the one now live and the one a one-step rollback's hint names (B1). */
export const RELEASE_SWITCH_KEPT = 2;

const AUTO_SNAPSHOT = /^control-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.snapshot$/;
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

function regularSize(path: string): number | null {
  try { const info = lstatSync(path); return info.isFile() ? info.size : null; } catch { return null; }
}

function manifestOf(snapshot: string): { reason: SnapshotReason | null; takenAt: number | null; present: boolean } {
  let text: string;
  try { text = readFileSync(manifestPathFor(snapshot), "utf8"); } catch { return { reason: null, takenAt: null, present: false }; }
  try {
    const manifest = JSON.parse(text) as { reason?: unknown; takenAt?: unknown };
    const reason = typeof manifest.reason === "string" ? manifest.reason as SnapshotReason : null;
    const takenAt = typeof manifest.takenAt === "string" ? Date.parse(manifest.takenAt) : NaN;
    return { reason, takenAt: Number.isFinite(takenAt) ? takenAt : null, present: true };
  } catch { return { reason: null, takenAt: null, present: true }; }
}

/** Every copy of the store in `stateDir`, newest first by the R5 time key. An unreadable directory has none. */
export function storeCopies(stateDir: string): StoreCopy[] {
  let names: string[];
  try { names = readdirSync(stateDir); } catch { return []; }
  const copies: StoreCopy[] = [];
  const others = new Map<string, StoreCopy>();
  for (const name of names) {
    const path = join(stateDir, name);
    if (name.endsWith(".snapshot")) {
      const bytes = regularSize(path);
      if (bytes === null) continue;
      const auto = AUTO_SNAPSHOT.exec(name);
      const manifest = manifestOf(path);
      const files = manifest.present ? [path, manifestPathFor(path)] : [path];
      const at = auto !== null
        ? Date.UTC(+auto[1]!, +auto[2]! - 1, +auto[3]!, +auto[4]!, +auto[5]!, +auto[6]!, +auto[7]!)
        : manifest.takenAt ?? lstatSync(path).mtimeMs;
      copies.push({ name, files, bytes, kind: auto !== null ? "automatic" : "named", reason: manifest.reason, legacy: false, at, n: 0 });
      continue;
    }
    const legacy = LEGACY.map((pattern) => pattern.exec(name)).find((match) => match !== null) ?? null;
    if (legacy !== null) {
      const bytes = regularSize(path);
      if (bytes === null) continue;
      const reason: SnapshotReason = name.startsWith("control.sqlite.pre-v") ? "migration" : "carry-over";
      copies.push({ name, files: [path], bytes, kind: "automatic", reason, legacy: true, at: Number(legacy[1]), n: legacy[2] === undefined ? 0 : Number(legacy[2]) });
      continue;
    }
    // Every other `control.sqlite.<x>` copy (a restore's `.replaced-<ms>`, a leftover `.restore-<ms>`, a person's own
    // name), once per main file with its sidecars in its bytes (release-snapshot spec 2026-12-19 R7).
    if (DATABASE_FILES.has(name) || !name.startsWith("control.sqlite.")) continue;
    const bytes = regularSize(path);
    if (bytes === null) continue;
    const main = name.replace(/-(?:wal|shm|journal)$/, "");
    const entry = others.get(main) ?? { name: main, files: [], bytes: 0, kind: "other" as const, reason: null, legacy: false, at: 0, n: 0 };
    entry.files.push(path);
    entry.bytes += bytes;
    entry.at = Math.max(entry.at, lstatSync(path).mtimeMs);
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
  const automatic = storeCopies(stateDir).filter((copy) => copy.kind === "automatic");
  const kept = new Set<StoreCopy>(automatic.slice(0, SNAPSHOTS_KEPT));
  for (const copy of automatic.filter((candidate) => candidate.reason === "release-switch").slice(0, RELEASE_SWITCH_KEPT)) kept.add(copy);
  const result: BackupPrune = { removed: [], failed: [] };
  for (const copy of automatic) {
    if (kept.has(copy) || protect.has(copy.name) || !may(copy)) continue;
    for (const path of copy.files) {
      try { unlinkSync(path); result.removed.push(path); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; // already gone (a concurrent prune)
        result.failed.push({ path, error: error instanceof Error ? error.message : String(error) });
        break; // keep the manifest of a snapshot that could not be removed
      }
    }
  }
  return result;
}
