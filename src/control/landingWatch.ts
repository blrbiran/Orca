import { unmarkedFilter } from "./groupMembershipProjection.js";
import { recordActivity } from "./activity.js";
import { isGroupArchived } from "./archivedMark.js";
import { runEveryCheck, type EveryCheckOutcome } from "./checkCommand.js";
import { groupRepoId, isDirGroup } from "./dirGroup.js";
import { acceptanceCommands, acceptanceCommandViews, clearGroupFailure, logGroupFailureOnce, recordWorkBranchMissing, runOnScratchTip, workBranchKnownMissing, type GroupAcceptanceDeps } from "./groupAcceptance.js";
import { landedRuns, landingWatchOf, nextLandingWatch, watchHasNothingLeft } from "./landingWatchRecord.js";
import { isMultiGroup } from "./multiGroup.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { isLandingWatchPathOf, landingWatchPathOf, workBranchTip } from "./workspace.js";
import { isDirFlowGroup } from "../flow/groups.js";
import type { ControlStore } from "./store.js";

/**
 * Tester follow-up G §6.2 (#269): a regression a landing introduces mid-group is seen. A pass by code (Rule 5), every driver
 * round right after group acceptance: when a task run landed on `orca/<g>` since the last watch, the union of every task's
 * setup and required checks (acceptance's union, all tasks: plan A3) runs in a scratch worktree at the branch tip, off the
 * round, every check (not first-red), local commands only. A check that was green and is now red is recorded on the group
 * body (`landingWatch`) with the tasks that landed since, and shows in Problems; it never blocks a claim, a landing or
 * acceptance. Single-repo groups only (as acceptance's not-run); once every task is done group acceptance owns the tip.
 * A watch is not aborted when the tip moves under it: it is recorded for the tip it ran on, and the next one names only
 * the later landings.
 *
 * Tester #278 rest (follow-up I): a work branch that does not exist is recorded as acceptance records it
 * (`not-run: work-branch-missing`, keyed by the runs landed so far) and the group is skipped without a git child until a
 * new landing; any other failure is retried every round and logged once per distinct message per group.
 */
export interface LandingWatchCheck {
  controller: AbortController; tip: string; coveredRunIds: string[]; landedTaskIds: string[]; notRun: string[];
  settled: { outcome: EveryCheckOutcome } | { error: unknown } | null; done: Promise<void>;
}

let watchSeq = 0;
/** Every watch still running in this process, whichever driver started it (a criterion awaits them before removing state). */
const running = new Set<Promise<void>>();
export async function landingWatchesSettled(): Promise<void> { await Promise.all([...running]); }

/** One round of the pass; answers whether anything was recorded. */
export async function watchLandings(deps: GroupAcceptanceDeps, checks: Map<string, LandingWatchCheck>): Promise<boolean> {
  const { store } = deps;
  let moved = false;
  // #644 (2026-12-08 third round): an archived group is skipped below unless a check is in flight for it, so the
  // membership projection (when read) narrows the rows to the unmarked ones plus those -- a superset.
  const unmarked = unmarkedFilter(store, "groups", [...checks.keys()]);
  for (const row of store.db.prepare(`SELECT id, body FROM groups WHERE 1${unmarked.sql} ORDER BY rowid`).all(...unmarked.params)) {
    if (deps.stopped()) break;
    const groupId = String(row.id);
    let body: Record<string, unknown>;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; } catch { continue; }
    try {
      if (await watchGroup(deps, checks, groupId, body)) moved = true;
      clearGroupFailure(checks, "landing watch", groupId);
    } catch (error) {
      logGroupFailureOnce(checks, "landing watch", groupId, error);
    }
  }
  return moved;
}

async function watchGroup(deps: GroupAcceptanceDeps, checks: Map<string, LandingWatchCheck>, groupId: string, body: Record<string, unknown>): Promise<boolean> {
  const { store } = deps;
  const inFlight = checks.get(groupId);
  if (inFlight !== undefined) {
    if (inFlight.settled === null) return false;
    checks.delete(groupId);
    if ("error" in inFlight.settled) throw inFlight.settled.error;
    const { outcome } = inFlight.settled;
    deps.write(() => {
      const current = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
      if (current === undefined) return;
      const fresh = JSON.parse(String(current.body)) as Record<string, unknown>;
      const { record, turnedRed, turnedGreen } = nextLandingWatch(landingWatchOf(fresh), { tip: inFlight.tip, at: store.now(), coveredRunIds: inFlight.coveredRunIds, landedTaskIds: inFlight.landedTaskIds, notRun: inFlight.notRun, outcome });
      fresh.landingWatch = record;
      writeGroupBodyInTransaction(store, groupId, JSON.stringify(fresh));
      const taskId = inFlight.landedTaskIds[0] ?? null;
      for (const regression of turnedRed) recordActivity(store, { groupId, taskId, kind: "landing-watch", body: { transition: "turned-red", ...regression } });
      for (const command of turnedGreen) recordActivity(store, { groupId, taskId, kind: "landing-watch", body: { transition: "turned-green", command, tip: inFlight.tip, landedTaskIds: inFlight.landedTaskIds } });
    });
    return true;
  }
  if (body.planHash === undefined || isGroupArchived(store, groupId)) return false;
  if (store.db.prepare("SELECT 1 FROM stop_intents WHERE group_id=?").get(groupId) !== undefined) return false;
  if (isMultiGroup(store, groupId) || isDirGroup(store, groupId) || isDirFlowGroup(store, groupId)) return false;
  // Every task done, or every task landed (nothing is left to land after this tip): group acceptance checks the final tip.
  if (watchHasNothingLeft(store, groupId)) return false;
  const landed = landedRuns(store, groupId);
  const covered = new Set(landingWatchOf(body)?.coveredRunIds ?? []);
  const later = landed.filter((run) => !covered.has(run.runId));
  if (later.length === 0) return false;
  // A round still running when stop() was called starts nothing stop() could no longer abort.
  if (deps.stopped()) return false;
  if (workBranchKnownMissing(store, groupId, body)) return false;
  const repo = deps.resolveRepository(groupRepoId(store, groupId));
  const tip = await workBranchTip(repo, groupId);
  if (tip === null) { recordWorkBranchMissing(deps, groupId, "landing watch"); return true; }
  // Tester #603: only the checks (and setup) of tasks that have landed run; a later task's check names a file this tip
  // does not have yet. Those are counted as not run, never read from their output.
  // #644: one validation of the group serves both the landed subset and the `all` view (one read scope, two unions).
  const views = acceptanceCommandViews(store, groupId, [...new Set(landed.map((run) => run.taskId))]);
  const { setup, checks: commands, timeoutMs } = views.landed;
  const notRun = views.all.checks.filter((command) => !commands.includes(command));
  const controller = new AbortController();
  const landedTaskIds = [...new Set(later.map((run) => run.taskId))];
  const entry: LandingWatchCheck = { controller, tip, coveredRunIds: landed.map((run) => run.runId), landedTaskIds, notRun, settled: null, done: Promise.resolve() };
  // The commands are the group's tasks'; they run as the group's landing watch, with the panel's empty person directory.
  const as = { runId: `landing-watch-${groupId}`, ...(deps.dispatchedPersonDir === undefined ? {} : { personDir: deps.dispatchedPersonDir }) };
  entry.done = runOnScratchTip(deps, repo, landingWatchPathOf(deps.roots, groupId, ++watchSeq), (name) => isLandingWatchPathOf(name, groupId), tip,
    (tree) => runEveryCheck(tree, setup, commands, timeoutMs, as, controller.signal))
    .then((outcome) => { entry.settled = { outcome }; }, (error: unknown) => { entry.settled = { error }; });
  running.add(entry.done);
  void entry.done.finally(() => running.delete(entry.done));
  checks.set(groupId, entry);
  return false;
}
