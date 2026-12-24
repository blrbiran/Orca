/**
 * Pre-existing failures spec 2026-11-18 L3 (#341): the base run. A row step C asked for (baseCheckRecord.ts, `pending`) is
 * answered by running that one command at the group's base commit, once, with the same runner and scratch worktrees the
 * group acceptance uses (runOnScratchTip + runCheckSequence), the asking task's setup first and its per-attempt bound on
 * each command. It runs off the driver round, as the acceptance and the landing watch do: the pass starts it and a later
 * round records its answer; stop() aborts it and waits until its worktree is gone, recording nothing (the row stays
 * pending, so the next driver runs it again). At most one base run per repository is in flight (Task 3 review M-5).
 *
 * The answer is red only when the check itself ran and exited non-zero other than 126/127. A setup that fails, a timeout,
 * a command the shell could not run (126/127), a base that cannot be checked out or any other error is `unknown` ("could
 * not tell", review focus 4) -- never red. No retry rule reads it. A red answer whose asking task has a running run is also
 * queued for that run as a live note (Task 3 review I-3); later attempts carry it in their prior failures.
 */
import { isGroupArchived } from "./archivedMark.js";
import { baseCheckLine, pendingBaseChecks, readBaseCheck, recordBaseCheck, type BaseCheckKey, type BaseCheckResult, type BaseCheckRow } from "./baseCheckRecord.js";
import { runCheckSequence } from "./checkCommand.js";
import { readConfirmedTaskExecution } from "./executionSnapshot.js";
import { acceptanceCommands, nextAcceptancePath, runOnScratchTip, type GroupAcceptanceDeps } from "./groupAcceptance.js";
import { clearGroupFailure, logGroupFailureOnce } from "./passFailures.js";
import { LIVE_NOTE_MAX_BYTES, queueOrcaLiveNote, writeRunLiveNotes } from "./liveNotes.js";
import { acceptanceSetupDigest, recordAcceptanceFailureIdentities } from "./acceptanceFailureIdentity.js";
import type { AcceptanceFailureIdentity } from "./acceptanceFailureIdentity.js";
import { isGroupAcceptancePathOf } from "./workspace.js";
import type { ControlStore } from "./store.js";

export interface BaseCheckAnswer {
  result: BaseCheckResult;
  tail: string | null;
  why: string | null;
  failureIdentities?: AcceptanceFailureIdentity[];
  failureIdentityStatus?: "complete" | "unsupported" | "ambiguous";
}
/** One base run in flight, by its key; `done` settles once its scratch worktree is removed. */
export interface BaseCheckRun { key: BaseCheckKey; setupDigest: string; controller: AbortController; settled: { answer: BaseCheckAnswer } | { error: unknown } | null; done: Promise<void> }

const WHY_MAX = 512;
/** `sh` could not run the command (126: not executable, 127: not found): the base says nothing about the check. */
const NOT_RUNNABLE_EXITS = new Set(["126", "127"]);
const keyOf = (key: BaseCheckKey): string => JSON.stringify([key.repoId, key.base, key.command]);
/** The live note's id for the run it is queued for (one per run). */
export const baseCheckNoteId = (runId: string): string => `orca-base-check-${runId}`;

/**
 * Runs `command` once at `base` in a scratch worktree of `repo`: setup first, then the check. An abort is thrown (the caller
 * records nothing); every other way it cannot run is an `unknown` answer.
 */
export async function runBaseCheck(deps: GroupAcceptanceDeps, repo: string, row: Pick<BaseCheckRow, "base" | "command" | "groupId">, setup: readonly string[], timeoutMs: number, signal: AbortSignal): Promise<BaseCheckAnswer> {
  const as = { runId: `base-check-${row.groupId}`, ...(deps.dispatchedPersonDir === undefined ? {} : { personDir: deps.dispatchedPersonDir }) };
  try {
    const outcome = await runOnScratchTip(deps, repo, nextAcceptancePath(deps.roots, row.groupId), (name) => isGroupAcceptancePathOf(name, row.groupId), row.base,
      (tree) => runCheckSequence(tree, setup, [row.command], timeoutMs, as, signal));
    const failure = outcome.failure;
    if (failure === null) return { result: "green", tail: null, why: null };
    if (failure.command.startsWith("setup: ")) return { result: "unknown", tail: failure.tail === "" ? null : failure.tail, why: "setup-failed" };
    if (failure.exit.startsWith("timeout")) return { result: "unknown", tail: null, why: "timeout" };
    if (NOT_RUNNABLE_EXITS.has(failure.exit)) return { result: "unknown", tail: failure.tail === "" ? null : failure.tail, why: "not-runnable" };
    return {
      result: "red", tail: failure.tail, why: null,
      ...(failure.failureIdentities === undefined ? {} : { failureIdentities: failure.failureIdentities }),
      ...(failure.failureIdentityStatus === undefined ? {} : { failureIdentityStatus: failure.failureIdentityStatus }),
    };
  } catch (error) {
    if (signal.aborted) throw error;
    return { result: "unknown", tail: null, why: `error: ${error instanceof Error ? error.message : String(error)}`.slice(0, WHY_MAX) };
  }
}

/**
 * The asking task's per-attempt bound, from its confirmed contract, and the group's union of setup commands. Tester #508:
 * the group acceptance keys its base records by the digest of that union (acceptanceCommands), so a base run under one
 * task's setup alone recorded under a key the acceptance never looked up.
 */
function taskRunShape(store: ControlStore, row: BaseCheckRow): { setup: string[]; timeoutMs: number } {
  const contract = readConfirmedTaskExecution(store, row.groupId, row.taskId).contract;
  return { setup: acceptanceCommands(store, row.groupId, "all").setup, timeoutMs: contract.executionPolicy.perAttemptTimeoutMs };
}

/**
 * The answer, in one write: the row, and for red the live note for the asking task's running run, if it has one. The
 * note's file is mirrored after the write (settleLiveNotes rewrites it next round if that fails).
 */
function recordAnswer(deps: GroupAcceptanceDeps, key: BaseCheckKey, setupDigest: string, answer: BaseCheckAnswer): boolean {
  const { store } = deps;
  let noted: { groupId: string; taskId: string } | null = null;
  const recorded = deps.write(() => {
    if (!recordBaseCheck(store, key, answer)) return false;
    if (answer.result === "red" && answer.failureIdentityStatus === "complete" && (answer.failureIdentities?.length ?? 0) > 0) {
      const row = readBaseCheck(store, key);
      if (row !== null) recordAcceptanceFailureIdentities(store, {
        repoId: key.repoId, base: key.base, command: key.command, setupDigest, reporter: "node-test-tap-v1",
        identities: answer.failureIdentities!, source: "task-base-check", groupId: row.groupId, runId: row.runId, at: store.now(),
      });
    }
    const row = readBaseCheck(store, key);
    if (answer.result === "red" && row !== null && queueOrcaLiveNote(store, row.groupId, row.taskId, baseCheckNoteId, baseCheckLine(answer.tail ?? "", LIVE_NOTE_MAX_BYTES)) !== null) {
      noted = { groupId: row.groupId, taskId: row.taskId };
    }
    return true;
  });
  const note = noted as { groupId: string; taskId: string } | null;
  if (note !== null) {
    try { writeRunLiveNotes(store, note.groupId, note.taskId); }
    catch (error) { process.stderr.write(`orca-driver: group ${note.groupId}: base-check: live note not written yet: ${error instanceof Error ? error.message : String(error)}\n`); }
  }
  return recorded;
}

/**
 * One round: records the answers of base runs that finished, then starts one for each pending row not in flight, at most
 * one per repository (an archived group's or a stopped group's row waits for a live asker). Answers whether anything was
 * recorded.
 */
export async function checkBases(deps: GroupAcceptanceDeps, runs: Map<string, BaseCheckRun>): Promise<boolean> {
  const { store } = deps;
  let moved = false;
  for (const [key, inFlight] of [...runs]) {
    if (inFlight.settled === null) continue;
    runs.delete(key);
    // An abort records nothing: the row stays pending for the next driver.
    if ("error" in inFlight.settled) continue;
    if (recordAnswer(deps, inFlight.key, inFlight.setupDigest, inFlight.settled.answer)) moved = true;
  }
  const busy = new Set([...runs.values()].map((run) => run.key.repoId));
  // Read after the answers above: a row answered just now is not pending any more, so it is never started a second time.
  for (const row of pendingBaseChecks(store)) {
    if (deps.stopped()) break;
    const key = keyOf(row);
    if (runs.has(key) || busy.has(row.repoId)) continue;
    try {
      if (isGroupArchived(store, row.groupId) || store.db.prepare("SELECT 1 FROM stop_intents WHERE group_id=?").get(row.groupId) !== undefined) continue;
      const { setup, timeoutMs } = taskRunShape(store, row);
      const repo = deps.resolveRepository(row.repoId);
      const controller = new AbortController();
      const setupDigest = acceptanceSetupDigest(setup);
      const entry: BaseCheckRun = { key: { repoId: row.repoId, base: row.base, command: row.command }, setupDigest, controller, settled: null, done: Promise.resolve() };
      entry.done = runBaseCheck(deps, repo, row, setup, timeoutMs, controller.signal)
        .then((answer) => { entry.settled = { answer }; }, (error: unknown) => { entry.settled = { error }; });
      runs.set(key, entry);
      busy.add(row.repoId);
      clearGroupFailure(runs, "base-check", row.groupId);
    } catch (error) {
      // A contract or repository that does not resolve now: tried again next round, logged once while it repeats.
      logGroupFailureOnce(runs, "base-check", row.groupId, error);
    }
  }
  return moved;
}
