/**
 * Issue fixes spec §4.2(5): the facts the runs table and the task detail decide a run's reason and button by. Pure (type
 * imports only, no React or i18n), so the server's criteria compute the same run number the panel shows
 * (tests/control/retryTask.test.ts).
 */
import type { GroupViewV1, RunViewV1, WorkItemViewV1 } from "./controlTypes.js";

/** Failure is historical evidence: accounting and handoff state changes do not erase its cause. */
export function hasFailureOutcome(run: RunViewV1): boolean {
  return run.outcome != null && run.outcome !== "succeeded";
}

/** Existing active failed-run classification, retained for callers of the original predicate. */
export function isTerminalFailure(run: RunViewV1): boolean {
  return run.state === "blocked" && hasFailureOutcome(run);
}

/**
 * ccloop's phase failures reach Orca as `String(error)` (ccloop runLoop.ts PhaseExecutionError), so the reason code follows
 * an `Error: ` prefix; the explanation tables are keyed by the code.
 */
const ERROR_PREFIX = "Error: ";
export function reasonCode(reason: string): string {
  return reason.startsWith(ERROR_PREFIX) ? reason.slice(ERROR_PREFIX.length) : reason;
}

/** The reason a run shows: ccloop's own for a failed or settled-failed run when it gave one, else the driver's blocked reason. */
export function runReasonText(run: RunViewV1): string | null {
  if (hasFailureOutcome(run) || run.state === "settled-failed") return run.stopReason ?? run.blockedReason ?? null;
  return run.state === "blocked" ? run.blockedReason ?? null : null;
}

/**
 * Spec §4.2(2): retry-task is refused on a clarifying group (group-state-invalid) and under any stop intent
 * (stop-mode-conflict), so the panel offers it only outside both (no button the server always refuses).
 */
export function retryTaskOpen(view: GroupViewV1): boolean {
  return view.stop === null && view.summary.state !== "clarifying" && view.summary.archived !== true;
}

/**
 * Tester #117: the status a person reads for a work item. A stored `running` whose current run is blocked is shown blocked,
 * as its colour already says (the server's category); the row's reason says why.
 */
export const shownWorkStatus = (item: Pick<WorkItemViewV1, "status" | "category">): WorkItemViewV1["status"] =>
  item.category === "blocked" && item.status !== "held" ? "blocked" : item.status;

/**
 * Group dead ends spec 2026-12-23 D4: a handoff stop settled this run with nothing to continue from, so its task is retried
 * whatever the run's outcome (the server's rule, handoffRequest.ts unrecoverableStopReason).
 */
export function stoppedUnrecoverable(view: Pick<GroupViewV1, "handoffRequests">, run: RunViewV1): boolean {
  return run.state === "settled-unrecoverable"
    && view.handoffRequests.some(request => request.runId === run.runId && request.state === "settled-unrecoverable" && request.failureCode !== "run-abandoned");
}

/** UI qualification uses only exposed server facts; immutable proof and pending event validation remain server-side. */
export function retryRunOpen(view: GroupViewV1, run: RunViewV1): boolean {
  const stopped = stoppedUnrecoverable(view, run);
  if (!retryTaskOpen(view) || (!hasFailureOutcome(run)&&!stopped&&!run.savedResultOrdinaryRetry) || run.taskId === null) return false;
  const work = view.workItems.find(item => item.taskId === run.taskId);
  if (work && (work.currentRunId !== run.runId || work.pendingRunId != null)) return false;
  if (run.unknownUsageSettlement && !run.unknownUsageSettlement.settlement) return false;
  if (view.handoffRequests.some(request => request.runId === run.runId && ["request-pending", "latched", "collecting", "outcome-unknown"].includes(request.state))) return false;
  if(run.savedResultOrdinaryRetry&&run.state==="settled-restartable")return work?.status==="ready"&&!view.ledger.usageUnknown;
  if (run.state === "blocked") return true;
  const allocations = view.allocations.filter(item => item.ownerKind === "task" && item.ownerId === run.taskId);
  const allocated = (state: "held" | "terminal"): boolean => ["work", "handoff"].every(bucket => allocations.some(item => item.bucket === bucket && item.state === state));
  // Its own usage is known (above); another run's unknown usage only makes the new run wait, so it does not hide the retry.
  if (stopped) return work?.status === "blocked" && allocated("terminal");
  if (!work || work.pendingRunId !== null || view.ledger.usageUnknown) return false;
  if (run.state === "settled-recoverable") return work.status === "held" && allocated("held")
    && view.handoffRequests.some(request => request.runId === run.runId && request.state === "settled-recoverable")
    && view.checkpoints.some(checkpoint => checkpoint.runId === run.runId && checkpoint.state === "complete" && checkpoint.snapshotHash !== null);
  if (run.state === "settled-failed" && run.terminalClosed === true) return work?.status === "blocked" && allocated("terminal");
  return run.state === "settled-failed" && work.status === "blocked" && allocated("terminal")
    && run.unknownUsageSettlement?.settlement?.reservationDisposition === "released"
    && view.handoffRequests.some(request => request.runId === run.runId && request.state === "settled-failed");
}

/**
 * The run whose saved result a task offers to verify (its current run, or the source that run recovers from), or null
 * where the task offers no verification: the task detail's gate, shared by every place that offers the button
 * (feedback #56/#57), so none of them re-derives it.
 */
export function savedResultSourceRunId(view: GroupViewV1, item: WorkItemViewV1): string | null {
  const runs = view.runs.filter((run) => run.taskId === item.taskId);
  if (!(item.status!=="completed"&&item.currentRunId!==null&&runs.some(run=>run.runId===item.currentRunId&&run.outcome!=="succeeded"&&(run.outcome==="failed"||run.recoveryOf!==undefined)))) return null;
  return runs.find(run=>run.runId===item.currentRunId)?.recoveryOf?.sourceRunId??item.currentRunId;
}

/**
 * The run states the group view shows only for an inactive run: controlViews.ts runViews refuses a view in which a run's
 * `active` flag disagrees with this set, so every other state is an active run.
 */
const INACTIVE_RUN_STATES: ReadonlySet<RunViewV1["state"]> = new Set([
  "failed-before-provider", "settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed", "settled-succeeded",
]);

/**
 * Final review M1: the server's archive guards (src/control/archiveGroup.ts refuseArchive), in its order, so Archive is
 * offered only where archive-group is accepted. Its requirement-call guard has no counterpart here: a clarifying group
 * has no group view. An archived group is refused by the ledger gate instead; its view renders no Archive at all.
 */
export function archiveOpen(view: GroupViewV1): boolean {
  if (view.stop !== null && view.stop.mode !== "pause" && view.stop.state !== "handoff-complete" && view.stop.state !== "handoff-partial") return false;
  if (view.integration?.state === "resolving") return false;
  return view.runs.every((run) => INACTIVE_RUN_STATES.has(run.state));
}

/** Spec §4.2(2): a task's run number is the count of its lineage runs that reached the provider. */
export function taskRunNumber(view: Pick<GroupViewV1, "workItems" | "runs">, taskId: string): number {
  return lineageRunNumber(view.workItems.find((item) => item.taskId === taskId)?.lineageRunIds ?? [], view.runs);
}

/** The count behind `taskRunNumber`, for a caller that holds the task's lineage and the runs but not a whole group view. */
export function lineageRunNumber(lineageRunIds: readonly string[], runs: readonly RunViewV1[]): number {
  const lineage = new Set(lineageRunIds);
  return runs.filter((run) => lineage.has(run.runId) && run.state !== "failed-before-provider"&&run.outcome!=="not-started"&&!run.savedResultOrdinaryRetry).length;
}

/** Feedback #61: this run's number among its task's runs -- lineageRunNumber over the runs created up to and including it; 0 when it is not counted. */
export function runNumberOf(view: GroupViewV1, run: RunViewV1, createdUpTo: readonly RunViewV1[]): number {
  if (run.taskId === null) return 0;
  const lineage = view.workItems.find((item) => item.taskId === run.taskId)?.lineageRunIds ?? [];
  return lineageRunNumber(lineage, [run]) === 1 ? lineageRunNumber(lineage, createdUpTo) : 0;
}

/** Tester #285: a run not yet ended (issue-fixes spec §5.2) and not settled; its usage may still grow. */
const SETTLED = new Set(["settled", "failed-before-provider", "settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed"]);
// Tester #285 (follow-up J): a blocked run waits on a person; it is not under way.
export const runUnderWay = (run: RunViewV1): boolean => run.endedAt == null && !SETTLED.has(run.state) && run.state !== "blocked";
/** Tester #285: a run under way whose agent reports usage only when a phase ends, so its `used` lags. */
export const usesPhaseEndUsage = (run: RunViewV1): boolean => runUnderWay(run) && run.usageObservation === "phase-end";
/** The group's runs under way that report at phase end, and the newest time any of them booked usage. */
export function phaseEndRuns(view: GroupViewV1): { count: number; asOf: number | null } {
  const runs = view.runs.filter(usesPhaseEndUsage);
  const times = runs.flatMap((run) => (run.usageAt === undefined ? [] : [run.usageAt]));
  return { count: runs.length, asOf: times.length === 0 ? null : Math.max(...times) };
}
