import { ORCA_IDENTITY, git } from "../scheduler/gitExec.js";
import { readConfirmedTaskExecution } from "./executionSnapshot.js";
import { QUIET_GIT } from "./workspace.js";
import type { ControlStore } from "./store.js";

/** A landing commit's subject limit (git's conventional 72 columns, counted in code points, as ccloop's attempt commits). */
export const LANDING_SUBJECT_MAX = 72;

/**
 * Tester issue #277: a landing (`land`) or an accepted attempt's merge (`accept`) ends up in the target's history, where
 * `orca: land <runId>` tells a reader nothing. The subject is the task's goal (its confirmed contract's objective.goal) on
 * one line, at most 72 characters (cut with "..."), with `suffix` (a reconciliation's ` (reconciled with <task ids>)`)
 * kept inside the limit; the run id moves to the `Orca-Run` trailer (landingTrailers). A run whose goal cannot be read
 * keeps the old subject. Nothing reads these subjects back: a landing is found by its `Orca-Run` trailer (findLanding, #720).
 */
export function landingSubject(goal: string | null, kind: "land" | "accept", runId: string, suffix = ""): string {
  const line = (goal ?? "").replace(/\s+/g, " ").trim();
  const subject = line === "" ? `orca: ${kind} ${runId}` : line;
  const room = LANDING_SUBJECT_MAX - Array.from(suffix).length;
  const chars = Array.from(subject);
  if (chars.length <= room) return `${subject}${suffix}`;
  if (room <= 3) return `${Array.from(`${subject}${suffix}`).slice(0, LANDING_SUBJECT_MAX - 3).join("").trimEnd()}...`;
  return `${chars.slice(0, room - 3).join("").trimEnd()}...${suffix}`;
}

/**
 * A landing's title: `<taskId>: <goal>`, the goal as the task's confirmed contract states it; null for a run with no task
 * or a contract that cannot be read. Tester #720: ccloop titles each attempt commit with the bare goal, so a landing merge
 * titled the same read as one more attempt (T5's title four times in a 6-task group); the task id marks the landing.
 */
export function taskGoalOf(store: ControlStore, run: { groupId: string; taskId: string | null }): string | null {
  if (run.taskId === null) return null;
  try { return `${run.taskId}: ${readConfirmedTaskExecution(store, run.groupId, run.taskId).contract.objective.goal}`; } catch { return null; }
}

/** The trailer line that names a landing's run; findLanding recognises Orca's landing by it (trailers.ts, exact line). */
export const runTrailer = (runId: string): string => `Orca-Run: ${runId}`;

/**
 * Tester D10, #277: a landing's body names the group, task and run it lands, so `git log` alone says whose work it is.
 * #720: and the attempt it squashes (`Orca-Attempt`), which the merge's second parent used to name; the attempt itself stays
 * under `refs/orca/runs/<runId>`.
 */
export function landingTrailers(run: { groupId: string; taskId: string | null; runId: string }, attemptSha: string): string {
  return `Orca-Group: ${run.groupId}${run.taskId === null ? "" : `\nOrca-Task: ${run.taskId}`}\n${runTrailer(run.runId)}\nOrca-Attempt: ${attemptSha}`;
}

/** A landing's whole message: the subject (landingSubject, with the task's goal), a blank line, the trailers. */
export function landingMessageOf(store: ControlStore, run: { groupId: string; taskId: string | null; runId: string }, kind: "land" | "accept", attemptSha: string, suffix = ""): string {
  return `${landingSubject(taskGoalOf(store, run), kind, run.runId, suffix)}\n\n${landingTrailers(run, attemptSha)}`;
}

/**
 * #720 (squash landing spec §4, N1): the one way a task lands -- an ordinary commit of `tree` whose only parent is the tip
 * it was produced on. D, D-multi and an operator acceptance pass the index of their merge (`write-tree`); R passes the
 * reconciled tree. `commit-tree` never refuses a tree equal to the parent's (a person merged the attempt already).
 */
export async function landingCommit(repo: string, tree: string, old: string, message: string): Promise<string> {
  return (await git(repo, [...QUIET_GIT, ...ORCA_IDENTITY, "commit-tree", tree, "-p", old, "-m", message])).trim();
}

/**
 * #720 (spec rev 2, N4): undoing one task is a plain revert of its landing, found by its run trailer. Runnable as written:
 * a ledger row is written inside the commit it describes, so it cannot name that commit's sha.
 */
export function revertLandingCommand(groupId: string, runId: string): string {
  return `git revert --no-edit $(git log -1 --format=%H --grep='^${runTrailer(runId)}$' orca/${groupId})`;
}
