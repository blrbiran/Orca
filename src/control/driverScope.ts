/**
 * What the driver still has to do for a run, from its body alone (spec 2026-12-26-gc-driver-scope-design.md R1). The driver
 * (`isDriverRun`) and gc (`basicSkip`) read this one function: a run the driver can still move is never reclaimed, and a run
 * it is finished with is never held for it.
 *
 *  - `state`: a state the driver advances;
 *  - `cleanup`: settled or settled-failed, and its evidence or workspace not dealt with yet (issue fixes spec §4.2(2)).
 *    Every other settled state leaves the driver's scope, and nothing ever writes `cleanedUp` for it;
 *  - `publish`: settled and cleaned, its last publish not known to have succeeded (an absent field counts);
 *  - `acceptance`: settled-failed, an owner's acceptance still to be carried out (spec 2026-11-11 §7).
 */
export type DriverWork = "state" | "cleanup" | "publish" | "acceptance";

const DRIVEN: ReadonlySet<unknown> = new Set(["starting", "start-pending", "accepted", "unknown", "collected", "landed", "reconciling"]);
export const DRIVEN_STATES = [...DRIVEN] as string[];

export function driverWork(run: object): DriverWork | null {
  const { state, drive, operatorAcceptance } = run as { state?: unknown; drive?: unknown; operatorAcceptance?: { state?: unknown } | null };
  if (DRIVEN.has(state)) return "state";
  if ((state !== "settled" && state !== "settled-failed") || typeof drive !== "object" || drive === null) return null;
  const { cleanedUp, publishError } = drive as { cleanedUp?: unknown; publishError?: unknown };
  if (cleanedUp !== true) return "cleanup";
  if (state === "settled") return publishError !== null ? "publish" : null;
  return operatorAcceptance?.state === "pending" ? "acceptance" : null;
}

/**
 * §5.6 / §5.7 (P2): `repos/<key>` is the only copy of an extra's result until that result is pinned in its own target, so a
 * settle that did not land may drop it only when the run is v2 and every extra is pinned. A v1 run keeps it, as P0 left it.
 */
export function extrasPinned(drive: { snapshotVersion?: unknown; dirs?: ReadonlyArray<{ runRef?: unknown }> } | undefined): boolean {
  const extras = drive?.dirs?.slice(1) ?? [];
  return drive?.snapshotVersion === 2 && extras.length > 0 && extras.every((dir) => dir.runRef != null);
}
