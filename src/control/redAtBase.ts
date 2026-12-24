import { baseCheckScopeOf, readBaseCheck } from "./baseCheckRecord.js";
import type { DriveRecord } from "./driveRecord.js";
import { rejectionOf } from "./priorFailures.js";
import type { ControlStore } from "./store.js";
import { cutUtf8 } from "./noChange.js";

/**
 * Orca spec 2026-12-24-retire-preexisting-failure-question K2: what the requirement review is told about checks that were
 * red before the group's work -- one line per required check a task of the group failed and Orca then found red at the
 * group's base (baseCheckRecord.ts), from those base runs alone. A run's failed check is the one it is remembered by
 * (rejectionOf), the same one the base run was asked for, so a run that failed on its only attempt counts too.
 */
export async function redAtBaseFactLines(store: ControlStore, groupId: string): Promise<string[]> {
  const scope = baseCheckScopeOf(store, groupId);
  if (scope === null) return [];
  const failedBy = new Map<string, Set<string>>();
  for (const row of store.db.prepare("SELECT id, body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId)) {
    let run: { taskId?: unknown; drive?: DriveRecord } | null;
    // A run body that does not decode is named in the group's unreadableRuns; it says nothing here.
    try { run = JSON.parse(String(row.body)); } catch { continue; }
    if (typeof run?.taskId !== "string") continue;
    const rejection = await rejectionOf(store, String(row.id), run.drive);
    if (rejection?.rejectCategory !== "required-check-failed" || typeof rejection.failingCommand !== "string") continue;
    failedBy.set(rejection.failingCommand, (failedBy.get(rejection.failingCommand) ?? new Set()).add(run.taskId));
  }
  return [...failedBy].filter(([command]) => readBaseCheck(store, { ...scope, command })?.result === "red")
    .map(([command, tasks]) => `\`${cutUtf8(command, 300)}\` was already red at the group's base, before any change: Orca ran it there after ${[...tasks].join(", ")} failed it.`);
}
