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
import { join } from "node:path";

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
