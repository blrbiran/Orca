/**
 * #278: per owner (a driver's checks map, or the store for a pass without one), pass and subject, the failure last logged; a
 * round without one clears it, so the same failure coming back later is logged again. A leaf module: the driver's passes
 * are loaded on first use (the import-cycle rule), and the driver itself logs through this too.
 */
const logged = new WeakMap<object, Map<string, string>>();

function logOnce(owner: object, key: string, prefix: string, error: unknown): void {
  const last = logged.get(owner) ?? new Map<string, string>();
  logged.set(owner, last);
  const message = error instanceof Error ? error.message : String(error);
  if (last.get(key) === message) return;
  last.set(key, message);
  process.stderr.write(`orca-driver: ${prefix}: ${message}\n`);
}

export function logGroupFailureOnce(owner: object, pass: string, groupId: string, error: unknown): void {
  logOnce(owner, `${pass}\0${groupId}`, `group ${groupId}: ${pass}`, error);
}
export function clearGroupFailure(owner: object, pass: string, groupId: string): void {
  logged.get(owner)?.delete(`${pass}\0${groupId}`);
}
/** A pass that failed as a whole, not for one group. */
export function logPassFailureOnce(owner: object, pass: string, error: unknown): void { logOnce(owner, pass, `${pass} pass`, error); }
export function clearPassFailure(owner: object, pass: string): void { logged.get(owner)?.delete(pass); }
/** A run row that does not read: named once, and left where it is. */
export function logRunUnreadableOnce(owner: object, runId: string, error: unknown): void { logOnce(owner, `run\0${runId}`, `run ${runId} is unreadable and is skipped`, error); }
