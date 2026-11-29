import { existsSync, readdirSync } from "node:fs";

/** Entry names of a ccmem data root, sorted; null when there is no such directory. Reads names only, never opens a file. */
export function ccmemRootNames(root: string): string[] | null {
  if (!existsSync(root)) return null;
  return readdirSync(root).sort();
}

const BACKUP = /^global\.db(-wal)?\.bak\./;

/**
 * Spec §10 D2: only the changes Orca could cause and ccmem's live writers would not. `global.db` vanishing means
 * something deleted the database; a root from nothing means a ccmem was started against it. Everything else
 * (daemon.wake, -wal, -shm, logs) is ccmem's own business and is not compared.
 *
 * A new migration backup is reported as a `note`, not a violation (2026-11-29, tester #588 measured this): the event is
 * ccmem's own `admin migrate` — an operator action the suite neither takes nor can prevent — and `reset` here is a test
 * file's own teardown. Counting it as a violation turned every suite that overlapped an operator's migration into 19
 * red files with zero failed assertions (the 2026-11-29 full gate: the backups global.db.bak.1795919197139 and
 * .1795919616318 appeared mid-run). The note still names the file, so a migration during a gate is visible and never
 * silent; only `global.db` disappearing remains `reset`.
 */
export function ccmemRootDiff(before: string[] | null, after: string[] | null): string[] {
  if (before === null) return after === null ? [] : ["data root created where there was none"];
  if (after === null) return before.includes("global.db") ? ["global.db disappeared"] : [];
  const had = new Set(before);
  const out = had.has("global.db") && !after.includes("global.db") ? ["global.db disappeared"] : [];
  return out;
}

/**
 * The backups `ccmemRootDiff` reported as a note rather than a violation: present after the run, absent before, of the
 * shape `admin migrate` writes. Kept apart from the violation list so a criterion can print them without asserting on
 * them, and so the two lists cannot be confused.
 */
export function ccmemRootNotes(before: string[] | null, after: string[] | null): string[] {
  if (before === null || after === null) return [];
  const had = new Set(before);
  return after.filter((name) => BACKUP.test(name) && !had.has(name)).map((name) => `migration backup appeared: ${name}`);
}
