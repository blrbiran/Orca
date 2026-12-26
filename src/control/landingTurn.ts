import { operatorAcceptanceOf } from "./acceptAttempt.js";
import { groupStopped, readDriverRun, type DriverContext, type DriverRun } from "./driverCore.js";
import type { ControlStore } from "./store.js";

/** A run the next rounds visit to land it: finished, or failed with a person's acceptance to carry out, which waits while the group is stopped. */
const stillToLand = (store: ControlStore, run: DriverRun): boolean =>
  run.state === "collected" || (run.state === "settled-failed" && operatorAcceptanceOf(run)?.state === "pending" && !groupStopped(store, run.groupId));

/**
 * Spec 2026-12-25-one-landing-check-at-a-time: whether `run` waits for another run of its group whose merge is being
 * checked. That one lands first and moves the tip, and a merge made now would only be made and checked again. One rule for
 * a run's own landing and for an attempt a person accepted, since both move the same branch.
 *
 * Nobody waits for ever: a check counts only while its run is still to land, whose visit ends the wait; and a run with a
 * check of its own takes that answer first, so two checks never wait for each other.
 */
export function waitsForLandingCheck(store: ControlStore, context: DriverContext | undefined, run: DriverRun): boolean {
  const running = [...(context?.postMergeChecks ?? []), ...(context?.acceptChecks ?? [])];
  if (running.some(([runId]) => runId === run.runId)) return false;
  return running.some(([runId, check]) => check.groupId === run.groupId && stillToLand(store, readDriverRun(store, runId)));
}
