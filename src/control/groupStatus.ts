/**
 * A `done` group with no run going on (`hasActiveRun`: a blocked run is not one -- only a settled system group is done with
 * its run blocked, groupDone.ts) has nothing left for a person: reopening delivered work (an appended task, a
 * reopened no-change task) moves the group out of `done` first. What a task of it still says -- a system debug
 * task that ended blocked, having nothing to land -- is history, not a problem row, a failure or a blocked state.
 */
export function finishedGroup(status: unknown, hasActiveRun: () => boolean): boolean {
  return status === "done" && !hasActiveRun();
}
