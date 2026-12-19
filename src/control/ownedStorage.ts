/**
 * Owned storage (spec docs/superpowers/specs/2026-12-18-owned-storage-retention-design.md, #725): the copies Orca writes
 * beside the control store and how many of each it keeps -- each kind declared once here and pruned right after Orca
 * writes a new one. Release artifacts are the service layer's kind (src/service/releaseRetention.ts); orphan exports keep
 * by age (orphanGc.ts exportKeepMs). `status --disk` reports every kind.
 */
/**
 * Tester #560, backup half (human ruling 2026-12-01, session eea3b4cf: 「这轮允许清理」; registered in the 2026-11-29
 * control-store retention spec's "Correction — backup files"). Orca writes a whole consistent copy of the control
 * database before a profile carry-over (`control.sqlite.bak.<epoch ms>`, profileCarryOver.ts) and before each schema
 * migration (`control.sqlite.pre-v<N>-<epoch ms>`, store.ts), and never removed one: the tester's machine had 11 + 9.
 *
 * After a new copy of a kind is written AND the step it protects has committed, the older copies of that kind beyond the
 * newest `BACKUPS_KEPT` are removed. Only names Orca itself writes are candidates -- a millisecond epoch (13+ digits) with
 * an optional `-<n>` collision suffix. A copy a person made by hand under another name (a seconds epoch, a date, any
 * other suffix) is never touched, nor is anything that is not a regular file. A removal that fails is reported back and
 * leaves the file; it never fails the step it follows.
 */
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";

export const BACKUPS_KEPT = 3;

const PATTERNS = {
  "carry-over": /^control\.sqlite\.bak\.(\d{13,})(?:-(\d+))?$/,
  migration: /^control\.sqlite\.pre-v\d+-(\d{13,})(?:-(\d+))?$/,
} as const;
export type BackupKind = keyof typeof PATTERNS;

export interface BackupPrune { removed: string[]; failed: Array<{ path: string; error: string }> }

export function pruneOwnBackups(stateDir: string, kind: BackupKind, keep: number = BACKUPS_KEPT): BackupPrune {
  const pattern = PATTERNS[kind];
  const own: Array<{ name: string; at: bigint; n: number }> = [];
  let names: string[];
  try { names = readdirSync(stateDir); }
  catch (error) { return { removed: [], failed: [{ path: stateDir, error: error instanceof Error ? error.message : String(error) }] }; }
  for (const name of names) {
    const match = pattern.exec(name);
    if (match === null) continue;
    try { if (!lstatSync(join(stateDir, name)).isFile()) continue; } catch { continue; }
    own.push({ name, at: BigInt(match[1]!), n: match[2] === undefined ? 0 : Number(match[2]) });
  }
  // Newest first: by the epoch in the name, then by the collision suffix written after it.
  own.sort((a, b) => (a.at === b.at ? b.n - a.n : a.at < b.at ? 1 : -1));
  const result: BackupPrune = { removed: [], failed: [] };
  for (const { name } of own.slice(Math.max(keep, 0))) {
    const path = join(stateDir, name);
    try { unlinkSync(path); result.removed.push(path); }
    catch (error) { result.failed.push({ path, error: error instanceof Error ? error.message : String(error) }); }
  }
  return result;
}

/**
 * Owned-storage spec 2026-12-18 (rev3, #725): auto-named store snapshots in the state directory --
 * `control-<YYYY-MM-DDTHH-MM-SS-mmmZ>.snapshot` with its `control-<same>.manifest.json` -- keep the newest
 * `SNAPSHOTS_KEPT` pairs. Pruned by `orca store backup` (no --name, writing into the state directory) after the new pair
 * verified. A named snapshot, a pair in another directory, a lone manifest and anything not a regular file are never
 * touched. Within a pair the snapshot goes first and its manifest last, so a failed second unlink leaves a lone manifest
 * (reported, not removed) rather than a snapshot without its lineage.
 */
export const SNAPSHOTS_KEPT = 5;
const AUTO_SNAPSHOT = /^control-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.snapshot$/;

/** `protect`: snapshot paths a release switch recorded (release-snapshot spec 2026-12-19 R1/R8); never removed here. */
export function pruneOwnSnapshots(stateDir: string, keep: number = SNAPSHOTS_KEPT, protect: ReadonlyArray<string | null | undefined> = []): BackupPrune {
  const kept = new Set(protect.filter((path): path is string => typeof path === "string").map((path) => basename(path)));
  const result: BackupPrune = { removed: [], failed: [] };
  let names: string[];
  try { names = readdirSync(stateDir); }
  catch (error) { return { removed: [], failed: [{ path: stateDir, error: error instanceof Error ? error.message : String(error) }] }; }
  const own = names.flatMap((name) => {
    const match = AUTO_SNAPSHOT.exec(name);
    if (match === null) return [];
    try { if (!lstatSync(join(stateDir, name)).isFile()) return []; } catch { return []; }
    return kept.has(name) ? [] : [{ name, stamp: match[1]! }];
  });
  // The stamp is ISO 8601 with fixed widths: lexical order is time order. Newest first.
  own.sort((a, b) => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
  for (const { stamp } of own.slice(Math.max(keep, 0))) {
    for (const name of [`control-${stamp}.snapshot`, `control-${stamp}.manifest.json`]) {
      const path = join(stateDir, name);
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
