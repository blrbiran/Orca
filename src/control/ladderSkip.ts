import type { DriveRecord } from "./driveRecord.js";
import { endedOnVerificationRejection, finalRejectionOf, readStoredRejection } from "./priorFailures.js";
import type { ControlStore } from "./store.js";
import { readTaskResultState, type TaskResultState } from "./taskResultStore.js";

/**
 * Task setup and check retry spec 2026-11-04 §4.7: the ladder (systemDebugPass, both levels) leaves out a run another try
 * cannot fix, and records why once. Decided by code (Rule 5), never by a model.
 */
/** The funding reasons are autoRetryFundingRefusal's (retryTask.ts), the attempt-cost one with its two figures (#234). */
export type LadderSkip = "setup-failed" | "could-not-run" | "authored-budget-exhausted" | "retry-funding-missing" | `retry-funding-below-attempt-cost:${number}/${number}`;

/**
 * A ladder candidate's run, as ladderCandidates hands it on: `exempt` says its cause is in LADDER_EXEMPT_CAUSES (only
 * `setup-failed` among those reaches the pass, so the pass can record why).
 */
export type LadderRun = { run: { runId: string; drive?: DriveRecord }; exempt: boolean };

const SEPARATOR = " | ";
/** ccloop's evidence entry for a setup command that failed before the check that was red (setupCommands.ts SETUP_EVIDENCE_PREFIX). */
const SETUP_FAILED_ENTRY = "setup command failed: ";
const NOT_RUNNABLE_EXIT = new Set(["exit=127", "exit=126"]);
const NOT_RUNNABLE_STDERR = ["command not found", "Missing script:"];
/**
 * Tester #807: `python -m pytest` without pytest exits 1 with the interpreter's own line "<python>: No module named pytest".
 * Only check programs count: `python -m app.cli` names the task's own module, whose absence another try can repair.
 */
const PYTHON_TOOLS = "pytest|coverage|tox|nox|mypy|pyright|ruff|flake8|pylint|black|isort";
const PYTHON_TOOL_RUN = new RegExp(`(?:^|[\\s;&|(/])python[\\d.]*\\s+(?:-[A-Za-ln-z]\\S*\\s+)*-m\\s+(${PYTHON_TOOLS})(?![\\w.-])`, "g");
const pythonToolMissing = (command: string, stderr: string): boolean =>
  [...command.matchAll(PYTHON_TOOL_RUN)].some(([, tool]) => new RegExp(`python[\\d.]*: No module named ${tool}(?![\\w.])`).test(stderr));

/**
 * Whether the failing required check could not run at all, read from the raw stored rejection's evidence. Only the one
 * entry ccloop wrote for that command counts (buildRequiredCheckEvidence: "command output", "required check failed:
 * <cmd>", optional "stdout=…", optional "stderr=…", then "exit=<n>" | "signal=<s>" | "error=<msg>", joined by " | "):
 * its last segment is exit 127 or 126, or its stderr says the command, the npm script or the Python tool is missing. Output text may
 * itself hold " | ", so the command is matched as a prefix, the exit token is the last segment, and stderr runs from the
 * last segment that starts "stderr=" up to the exit token.
 */
export function couldNotRun(failingCommand: string | null, evidence: readonly string[]): boolean {
  if (failingCommand === null) return false;
  const head = `required check failed: ${failingCommand}`;
  for (const entry of evidence) {
    const start = entry.indexOf(SEPARATOR);
    if (start < 0) continue;
    const rest = entry.slice(start + SEPARATOR.length);
    if (rest === head) return false; // no exit token: not a failed check's entry as ccloop writes it
    if (!rest.startsWith(head + SEPARATOR)) continue;
    const segments = rest.slice(head.length + SEPARATOR.length).split(SEPARATOR);
    const last = segments[segments.length - 1]!.trim();
    if (NOT_RUNNABLE_EXIT.has(last)) return true;
    let from = -1;
    for (let index = segments.length - 2; index >= 0; index--) if (segments[index]!.startsWith("stderr=")) { from = index; break; }
    if (from < 0) return false;
    const stderr = segments.slice(from, segments.length - 1).join(SEPARATOR);
    return NOT_RUNNABLE_STDERR.some((text) => stderr.includes(text)) || pythonToolMissing(failingCommand, stderr);
  }
  return false;
}

/** Fix round 1 (controller ruling, session af2ceee1): how long the pass waits for the collector before it fails open. */
export const COLLECTOR_HOLD_MS = 10 * 60_000;

/**
 * What the pass does with a ladder candidate: leave it out and say why, hold it for a later pass, or keep the ladder (null).
 * `command` is the check that could not run, for the task page; a failed setup is named by the run's own reason line.
 */
export type LadderDecision = { reason: LadderSkip; command: string | null } | "held" | null;

/**
 * Why the ladder leaves this run out, "held" to look again next pass, or null to keep today's ladder. `setup-failed`: its
 * cause is exempt (§4.7, first bullet), or the rejection it ended on carries ccloop's entry for a failed setup command -- another
 * try would meet the same setup (spec 2026-12-24 checks decide, S7). `could-not-run`: that rejection is `required-check-failed` and the stored
 * copy shows the failing command never ran. ccloop's repeated-failure stop is not a reason (§4.7: it would skip ordinary
 * failures).
 *
 * Which rejection (live run 2026-12-25): a run that ended on a verification rejection is judged by its final attempt's
 * stored one, as rejectionOf judges it (priorFailures.ts, #321). `lastFailure` holds only a rejection ccloop retried after,
 * so a one-attempt run has none, and it was paid for again under the same failed setup. Any other run is judged by
 * `lastFailure`, matched by its fingerprint.
 *
 * Final-review fix wave (session af2ceee1, I1): the collector runs on every live round, so a settled-looking state
 * (`missing` 0/0, or an earlier attempt's page) is usually there before the final verification is stored. A
 * `required-check-failed` run with a failing command whose stored rejection is not there yet is therefore held -- no level,
 * no row -- unless the collector gave up (`stale`, `unavailable`, `unsupported`), and for at most COLLECTOR_HOLD_MS after
 * its `run-blocked` row; past that, or with no such row, or when a read throws, it keeps the ladder (fail open). The pass
 * re-schedules the collector for a held run, since nothing else collects a blocked run again.
 */
export async function ladderDecisionOf(store: ControlStore, candidate: LadderRun, now: number): Promise<LadderDecision> {
  if (candidate.exempt) return { reason: "setup-failed", command: null };
  const drive = candidate.run.drive, runId = candidate.run.runId, last = drive?.lastFailure;
  const ended = endedOnVerificationRejection(drive?.failureCause);
  if (ended ? drive!.failureCause!.cause !== "required-check-failed" : last === undefined || last.rejectCategory !== "required-check-failed" || last.failingCommand === null) return null;
  let stored: { failingCommand: string | null; evidence: string[] } | null;
  try { stored = ended ? await finalRejectionOf(store, runId, drive!.finalAttempt) : await readStoredRejection(store, runId, last!); } catch { return null; }
  if (stored !== null) {
    if (stored.evidence.some((entry) => entry.startsWith(SETUP_FAILED_ENTRY))) return { reason: "setup-failed", command: null };
    return couldNotRun(stored.failingCommand, stored.evidence) ? { reason: "could-not-run", command: stored.failingCommand } : null;
  }
  // A rejection whose paths were dropped (boundLastFailure: over its bound) has no fingerprint to find, so no stored copy
  // ever matches: waiting for one would only delay the ladder. Decided now, as before the hold.
  if (!ended && last!.primaryTargetPaths === undefined) return null;
  let state: TaskResultState | null;
  try { state = readTaskResultState(store, runId); } catch { return null; } // unreadable: fail open
  if (state !== null && (state.status === "stale" || state.status === "unavailable" || state.status === "unsupported")) return null;
  const blocked = store.db.prepare("SELECT MAX(at) AS at FROM activity WHERE run_id=? AND kind='run-blocked'").get(runId)?.at;
  return typeof blocked === "number" && now - blocked < COLLECTOR_HOLD_MS ? "held" : null;
}
