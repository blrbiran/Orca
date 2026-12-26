import { operatorAcceptanceOf } from "./acceptAttempt.js";
import { readDriverRun, type DriverContext, type DriverRun } from "./driverCore.js";
import type { ControlStore } from "./store.js";

/** A run that still lands by itself: finished and not landed, or failed with a person's acceptance to carry out. Every round visits it. */
const stillToLand = (run: DriverRun): boolean =>
  run.state === "collected" || (run.state === "settled-failed" && operatorAcceptanceOf(run)?.state === "pending");

/**
 * Spec 2026-12-25-one-landing-check-at-a-time: whether another run of this group has its merge being checked. Nothing else
 * starts to land then: that one lands first and moves the tip, and a merge made now would only be made and checked again.
 * One rule for a run's own landing and for an attempt a person accepted, since both move the same branch. A check counts
 * only while its run is still to land: then every round visits that run, and its visit ends the wait.
 */
export function anotherLandingChecked(store: ControlStore, context: DriverContext | undefined, run: DriverRun): boolean {
  for (const checks of [context?.postMergeChecks, context?.acceptChecks]) {
    for (const [runId, check] of checks ?? []) {
      if (runId !== run.runId && check.groupId === run.groupId && stillToLand(readDriverRun(store, runId))) return true;
    }
  }
  return false;
}
