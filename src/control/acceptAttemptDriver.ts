import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { recordActivity } from "./activity.js";
import { observeHistorySource, recordHistoryBinding } from "./historySource.js";
import { landingCommit, landingMessageOf, revertLandingCommand } from "./landingMessage.js";
import { readArtifact, within, writeArtifact } from "./archive.js";
import { operatorAcceptanceOf, type OperatorAcceptance, type StagedAcceptance } from "./acceptAttempt.js";
import { checkPassed, prepareForChecks, runCheckRecorded, setupFailureOf, taskChangeJudge, type CheckFailure, type TaskChange } from "./checkCommand.js";
import { completeAcceptedAttempt } from "./checkpoints.js";
import { classifyCriteriaChange, flagged } from "./criteriaProtection.js";
import { groupRepoId } from "./dirGroup.js";
import { ControlError } from "./errors.js";
import { readConfirmedTaskExecution } from "./executionSnapshot.js";
import {
  archiveAdmission, describeError, DriverCrash, groupStopped, readDriverRun, savedReport, saveDriverRun, write,
  type DriverContext, type DriverRun, type ExecutionDriverDeps,
} from "./driverCore.js";
import { anotherLandingChecked } from "./landingTurn.js";
import { insertPendingDecisions } from "./pendingDecisions.js";
import { landedUndoOf } from "./landedUndo.js";
import { groupHasReconcilingRun, readWork, saveWork } from "./queries.js";
import { reportedDecisionsOf } from "./reportedDecisions.js";
import { ccloopEvidenceString, runEvidence, writeRunLedger, type PendingEntry } from "./runLedger.js";
import { snapshotSchema } from "./snapshot.js";
import { snapshotV2Schema, snapshotVersionOf } from "./snapshotV2.js";
import { NO_GC, pinAttempt, revParseOptional, runRefOf } from "./attemptPin.js";
import { privateDirectory } from "./paths.js";
import { QUIET_GIT, compareAndSwap, incomingRefOf, landingPathOf, removeOwnPath, revParse, workBranchRef, type WorkspaceRoots } from "./workspace.js";
import type { ArtifactRef } from "./types.js";
import type { DecisionEvent } from "../ledger/schema.js";
import { ORCA_IDENTITY, git } from "../scheduler/gitExec.js";
import { boundedHarvest, primaryHarvestBound } from "./harvestBound.js";
import { landingOffPlanWrite, recordOffPlanWrite, type OffPlanWriteBody } from "./offPlanWrites.js";
import type { CcloopOutcome } from "../scheduler/ccloopRunner.js";
import type { AcceptCheck } from "./driverCore.js";
// #644 R8-2: declared in driverCore.ts (outside the driver's import cycle); re-exported for existing importers.
export type { AcceptCheck } from "./driverCore.js";

/**
 * Reviewed acceptance (spec 2026-11-11 §7), the driver half. A settled-failed run whose owner recorded an acceptance
 * (acceptAttempt.ts) is visited after its cleanup. Each visit, in the spirit of D's post-merge check (driverLanding.ts):
 *  1. the attempt is rebuilt from the run's archive snapshot into a fresh repository the driver names -- HEAD from the
 *     bundle, the index as captured, every path the attempt deleted removed, the captured tree written -- and committed as
 *     ccloop's attempt would have been (`git add -A`), with a fixed date so a restart rebuilds the same commit;
 *  2. the write-set harvest refuses out-of-bounds paths, and a modified or weakened check-defining file is refused (the
 *     person accepts on the checks' word, so checks the attempt changed cannot give it);
 *  3. the attempt is merged onto the group branch tip in a landing worktree with the run's ledger (the code-authored
 *     acceptance decision, and the agent's own reported decisions unchanged) committed as one landing commit (#720); nothing moves;
 *  4. off the round, the task's setup and required checks run on that merged tree; kept in memory only, so a restart
 *     merges and checks again (nothing was written);
 *  5. a later visit lands it by compare-and-swap when the tip is the one checked (a moved tip merges and checks again), or
 *     refuses it naming the failing command and its exit. The acceptance proof and the ledger's refused entries are staged
 *     on the run before the swap, so a death after it finishes the landing instead of making a second one.
 * Accounting is never touched.
 */

const NUL = String.fromCharCode(0);

/** For a step called outside a driver (a criterion calling it itself); a driver owns its own map. */
const unownedAcceptChecks = new Map<string, AcceptCheck>();
const checksOf = (context: DriverContext | undefined): Map<string, AcceptCheck> => context?.acceptChecks ?? unownedAcceptChecks;

export const acceptRebuildPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `accept-${runId}`);
export const acceptCheckPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `accept-check-${runId}`);

/** A run the driver still has an owner's acceptance to carry out for. */
export function acceptPending(run: object): boolean {
  return operatorAcceptanceOf(run)?.state === "pending";
}

/** A refusal the person can read: the step's reason, and for a check the command, its exit and its output's end. */
class Refusal extends Error { constructor(readonly reason: string, readonly failure: CheckFailure | null = null) { super(reason); } }

export async function stepAcceptAttempt(deps: ExecutionDriverDeps, runId: string, context?: DriverContext): Promise<boolean> {
  const { store } = deps;
  const run = readDriverRun(store, runId);
  const intent = operatorAcceptanceOf(run);
  if (intent === null || intent.state !== "pending" || run.state !== "settled-failed" || run.taskId === null || run.drive === undefined) return false;
  try {
    return await visit(deps, run, intent, context);
  } catch (error) {
    if (error instanceof DriverCrash) throw error;
    if (error instanceof ControlError && error.code === "panel-draining") throw error;
    checksOf(context).get(runId)?.controller.abort();
    checksOf(context).delete(runId);
    refuse(deps, runId, error instanceof Refusal ? error.reason : `error:${describeError(error)}`.slice(0, 2048), error instanceof Refusal ? error.failure : null);
    return true;
  }
}

async function visit(deps: ExecutionDriverDeps, run: DriverRun, intent: OperatorAcceptance, context: DriverContext | undefined): Promise<boolean> {
  const { store } = deps, runId = run.runId, groupId = run.groupId, taskId = run.taskId!, drive = run.drive!;
  const work = readWork(store, groupId, taskId) as unknown as { status: string; currentRunId?: string | null };
  // The task moved on since the command (a retry, another landing): this run's attempt is no longer the task's to land.
  if (intent.staged === null && (work.status !== "blocked" || work.currentRunId !== runId)) throw new Refusal(`task-moved:${work.status}`);
  // As D: no landing while a sibling reconciles or the group is stopped; the next round looks again.
  if (groupHasReconcilingRun(store, groupId) || groupStopped(store, groupId)) return false;
  // One whose own check ran takes its answer first, so that two checks never wait for each other.
  if (intent.staged === null && !checksOf(context).has(runId) && anotherLandingChecked(store, context, run)) return false;
  if (drive.base === null) throw new Refusal("base-missing");
  let targetRepo: string;
  try { targetRepo = deps.resolveRepository(groupRepoId(store, groupId)); } catch { throw new Refusal("repository-path"); }
  const source = await observeHistorySource(store, targetRepo, groupId, taskId, runId, drive.historySource);
  if (source.missing !== null) throw new Refusal(`history-source-missing:${source.missing}`);
  if (source.observation !== null && drive.historySource === undefined) write(deps, () => {
    const current = readDriverRun(store, runId);
    if (operatorAcceptanceOf(current)?.state !== "pending") throw new ControlError("recovery-blocked", "history-source-accept-moved");
    current.drive = { ...current.drive!, historySource: source.observation! };
    saveDriverRun(store, current);
  });
  const ref = workBranchRef(groupId);
  const tip = await revParse(targetRepo, ref);
  // A landing staged before its swap: the swap happened if the tip holds it (a death after the swap); finish it once.
  if (intent.staged !== null) {
    if (await isAncestor(targetRepo, intent.staged.next, tip)) { finish(deps, runId, await acceptedOffPlan(deps, run, targetRepo, intent.staged)); return true; }
    write(deps, () => {
      const current = readDriverRun(store, runId), live = operatorAcceptanceOf(current);
      if (live?.state === "pending") { current.operatorAcceptance = { ...live, staged: null }; saveDriverRun(store, current); }
    });
    return true;
  }
  const checks = checksOf(context);
  const checked = checks.get(runId);
  if (checked !== undefined) {
    if (checked.settled === null) return false;
    checks.delete(runId);
    if ("error" in checked.settled) throw checked.settled.error;
    if (checked.old === tip) {
      if (checked.settled.failure !== null) throw new Refusal(`check-failed:${checked.settled.failure.command}`, checked.settled.failure);
      return land(deps, run, intent, targetRepo, checked, checked.settled.outcomes);
    }
    // The tip moved while the checks ran: the tree they checked will never land. Merge onto the new tip and check that.
  }
  const contract = readConfirmedTaskExecution(store, groupId, taskId).contract;
  if (contract.verification.requiredChecks.length === 0) throw new Refusal("no-required-checks");
  // #539 Revision 4 (review A4): the contract is read again here, so the named checks are checked against it again.
  const acceptRed = new Set(intent.acceptRed ?? []);
  for (const name of acceptRed) if (!contract.verification.requiredChecks.includes(name)) throw new Refusal(`accept-red-not-required:${name}`.slice(0, 2048));
  const rebuilt = acceptRebuildPathOf(deps.roots, runId);
  await removeOwnPath(targetRepo, deps.roots, rebuilt);
  try {
    // Change-sized runs spec 2026-11-19 §5.5.1 (P2): a v2 snapshot names a commit the target keeps under the run's pin (made
    // again from the bundle when a person deleted it): no rebuild, and every reader reads the target. v1 is rebuilt as before.
    const pinnedAttempt = await ensureSnapshotV2Pinned(deps, targetRepo, runId, intent.snapshot);
    const rebuiltSha = pinnedAttempt === null ? await restoreSnapshotAttempt(store, intent.snapshot, rebuilt, intent.at) : null;
    const heldAttempt = pinnedAttempt ?? await pinnedRebuild(targetRepo, runId, rebuilt, rebuiltSha!);
    const attemptRepo = heldAttempt === null ? rebuilt : targetRepo, attemptSha = heldAttempt ?? rebuiltSha!;
    // Off-plan writes #346 (Task 4b ruling): the same bound as C -- a v4 contract's denylist, a v≤3 one's write set.
    const measured = await boundedHarvest({ runId, workdir: drive.sourceDir, outcome: drive.outcome as CcloopOutcome, attemptSha }, drive.base, primaryHarvestBound(contract), attemptRepo);
    if (measured.empty) throw new Refusal("empty-attempt");
    if (measured.outOfBounds.length > 0) throw new Refusal(`out-of-bounds:${measured.outOfBounds.join(",")}`.slice(0, 2048));
    const change = await classifyCriteriaChange(attemptRepo, drive.base, attemptSha, contract.verification.requiredChecks, contract.context.setupCommands);
    if (flagged(change)) throw new Refusal(`criteria-${change.kind}:${[...change.signals, ...change.files].join(", ")}`.slice(0, 2048));
    const start = (landing: Pick<AcceptCheck, "next" | "attemptSha" | "pending">): boolean => {
      // A round still running when stop() was called starts nothing stop() could no longer abort; the next driver merges again.
      if (context?.stopped) return false;
      const entry: AcceptCheck = { controller: new AbortController(), groupId, old: tip, ...landing, settled: null };
      checks.set(runId, entry);
      void runAcceptChecks(deps, targetRepo, runId, landing.next, contract, entry.controller.signal, acceptRed, { base: drive.base!, attemptSha })
        .then((settled) => { entry.settled = settled; }, (error: unknown) => { entry.settled = { error }; })
        .then(() => context?.wake?.());
      return true;
    };
    // Spec 2026-11-16: an E-block's work already landed (the archive step failed after the landing).
    // Its attempt is on the tip; do not merge it twice -- check the tip and record the acceptance there.
    if (typeof drive.landedCommit === "string" && await isAncestor(targetRepo, drive.landedCommit, tip)) {
      return start({ next: tip, attemptSha: drive.landedCommit, pending: [] });
    }
    const merged = await mergeOnTip(deps, run, intent, targetRepo, attemptRepo, tip, attemptSha);
    return start({ next: merged.next, attemptSha, pending: merged.pending });
  } finally {
    await removeOwnPath(targetRepo, deps.roots, rebuilt).catch(() => undefined);
  }
}

async function isAncestor(repo: string, commit: string, of: string): Promise<boolean> {
  try { await git(repo, [...QUIET_GIT, "merge-base", "--is-ancestor", commit, of]); return true; } catch { return false; }
}

/** §7 item 4: Orca's own record of the person's acceptance, written in the run's ledger inside the landing commit. */
function acceptanceDecision(runId: string, groupId: string, intent: OperatorAcceptance, attemptSha: string, at: string): DecisionEvent {
  // #539 Revision 4 (review A2): the ledger is written before the checks run on this commit, so it names the checks the
  // person accepted red; the failures the re-run observed are in the proof and the attempt-accepted activity.
  const named = intent.acceptRed ?? [];
  if (named.length > 0) {
    return {
      ev: "decision", id: `${runId}/orca-operator-accept`, at, run: runId,
      question: `run ${runId} failed a required check, but published an attempt (${attemptSha}) no recovery path accepts. May it land with that check red?`,
      chose: `land it: ${intent.principal} accepted it after reviewing it ("${intent.note.slice(0, 400)}"), accepting red for ${named.length} named required check(s); Orca re-ran the setup and every required check on the merged tree, and any other red refuses`,
      alternatives: [
        { option: "leave the task blocked and retry it", why_not: "the person judged the named check's red not caused by this attempt (a known flaky check); a retry pays again and can fail the same way" },
      ],
      because: `operator-reviewed acceptance with named red checks, command ${intent.commandId}: a person is accountable for the named checks, the checks they did not name still had to pass`,
      undo: { how: revertLandingCommand(groupId, runId), cost: "one task's landed work", blast_radius: "the attempt's paths" },
      scope: "task", kind: "criteria", importance: "major",
      evidence: [`principal ${intent.principal}`, `command ${intent.commandId}`, `attempt ${attemptSha}`, `snapshot ${intent.snapshot.artifactId}`, ...named.map((name) => `accepted red: ${name}`)],
    };
  }
  return {
    ev: "decision", id: `${runId}/orca-operator-accept`, at, run: runId,
    question: `run ${runId} ended without success, but published an attempt (${attemptSha}) no recovery path accepts. May it land?`,
    chose: `land it: ${intent.principal} accepted it after reviewing it ("${intent.note.slice(0, 400)}"), and Orca re-ran the task's setup and required checks on the merged tree before the branch moved`,
    alternatives: [
      { option: "leave the task blocked and retry it", why_not: "the person reviewed the attempt and chose to accept it; a retry pays again for work the checks pass" },
    ],
    because: `operator-reviewed acceptance, command ${intent.commandId}: the checks ran on the merged tree, and a person is accountable for the rest`,
    undo: { how: revertLandingCommand(groupId, runId), cost: "one task's landed work", blast_radius: "the attempt's paths" },
    scope: "task", kind: "criteria", importance: "major",
    evidence: [`principal ${intent.principal}`, `command ${intent.commandId}`, `attempt ${attemptSha}`, `snapshot ${intent.snapshot.artifactId}`],
  };
}

async function mergeOnTip(
  deps: ExecutionDriverDeps, run: DriverRun, intent: OperatorAcceptance, targetRepo: string, rebuilt: string, tip: string, attemptSha: string,
): Promise<{ next: string; pending: PendingEntry[] }> {
  const runId = run.runId, landing = landingPathOf(deps.roots, runId);
  await removeOwnPath(targetRepo, deps.roots, landing);
  await git(targetRepo, [...QUIET_GIT, "worktree", "add", "--detach", landing, tip]);
  try {
    // Into the target's shared refs: the incoming ref keeps the attempt reachable until it lands or is refused. A v2
    // attempt is already in the target (§5.5.1), so the ref is set there; a rebuilt v1 attempt is fetched from its rebuild.
    if (rebuilt === targetRepo) await git(landing, [...QUIET_GIT, "update-ref", incomingRefOf(runId), attemptSha]);
    else await git(landing, [...QUIET_GIT, "fetch", "--no-tags", rebuilt, `+${attemptSha}:${incomingRefOf(runId)}`]);
    // #720 (squash landing spec rev 2, S3): the landing names the attempt by trailer only, so the accepted commit is pinned
    // under refs/orca/runs/<runId> before anything can publish it. A v2 snapshot's attempt was pinned to the same ref by
    // ensureSnapshotV2Pinned (a no-op here); a v1 rebuild is pinned now. Another sha there is refused by name, never moved.
    const pinned = await pinAttempt(targetRepo, targetRepo, runId, attemptSha);
    if ("refused" in pinned) throw new Refusal(pinned.refused);
    try {
      await git(landing, [...QUIET_GIT, ...ORCA_IDENTITY, "merge", "--no-ff", "--no-commit", incomingRefOf(runId)]);
    } catch {
      const conflicted = (await git(landing, [...QUIET_GIT, "diff", "--name-only", "--diff-filter=U"])).trim().split("\n").filter((path) => path.length > 0);
      await git(landing, [...QUIET_GIT, "merge", "--abort"]).catch(() => undefined);
      throw new Refusal(`merge-conflict:${conflicted.slice(0, 20).join(", ")}`);
    }
    const at = (deps.now?.() ?? new Date()).toISOString();
    // The agent's reported decisions ride along as D writes them (refused ones become pending at the landing); none invented.
    const reported = reportedDecisionsOf(await savedReport(deps.store, runId));
    const evidence = runEvidence(runId, attemptSha, await ccloopEvidenceString(deps.ccloopBin));
    const ledger = await writeRunLedger(join(landing, ".decisions"), { ledgerRun: runId, reported, codeAuthored: [acceptanceDecision(runId, run.groupId, intent, attemptSha, at)], at, evidence, undo: landedUndoOf(deps.store, run) });
    await git(landing, [...QUIET_GIT, "add", "-f", join(".decisions", `${runId}.jsonl`)]);
    const tree = (await git(landing, [...QUIET_GIT, "write-tree"])).trim();
    return { next: await landingCommit(landing, tree, tip, landingMessageOf(deps.store, run, "accept", attemptSha)), pending: ledger.pending };
  } finally {
    await removeOwnPath(targetRepo, deps.roots, landing);
  }
}

type TaskContract = ReturnType<typeof readConfirmedTaskExecution>["contract"];

/** As the post-merge check (driverLanding.ts), recording every command's exit and output: setup first, the first red check stops
 * (after a failed setup that red is the setup's, and `--accept-red` does not cover it: spec 2026-12-24 S3). */
async function runAcceptChecks(deps: ExecutionDriverDeps, targetRepo: string, runId: string, next: string, contract: TaskContract, signal: AbortSignal,
  acceptRed: ReadonlySet<string> = new Set(), change: TaskChange | null = null): Promise<{ outcomes: CheckFailure[]; failure: CheckFailure | null }> {
  const path = acceptCheckPathOf(deps.roots, runId);
  await removeOwnPath(targetRepo, deps.roots, path);
  await git(targetRepo, [...QUIET_GIT, "worktree", "add", "--detach", path, next]);
  const as = { runId, ...(deps.dispatchedPersonDir === undefined ? {} : { personDir: deps.dispatchedPersonDir }) };
  const timeoutMs = contract.executionPolicy.perAttemptTimeoutMs;
  const outcomes: CheckFailure[] = [];
  try {
    const prepared = await prepareForChecks(path, contract.context.setupCommands ?? [], timeoutMs, as, signal);
    const setupFailure = setupFailureOf(prepared);
    outcomes.push(...prepared.steps.map(({ answer }) => ({ ...answer, command: `setup: ${answer.command}` })));
    if (!prepared.ready) return { outcomes, failure: setupFailure };
    for (const command of contract.verification.requiredChecks) {
      // Spec 2026-12-02 V1-b: judged against the task's own diff, so another task's flaky test does not block this one.
      const outcome = await runCheckRecorded(path, command, timeoutMs, as, signal, taskChangeJudge(path, change));
      outcomes.push(outcome);
      if (!checkPassed(outcome) && setupFailure !== null) return { outcomes, failure: setupFailure };
      // #539 Revision 4: a red the person named is recorded and the sequence goes on -- but only an ordinary non-zero
      // exit; a timeout, a signal or a command that could not run is never accepted.
      if (!checkPassed(outcome) && !(acceptRed.has(command) && /^[1-9]\d*$/.test(outcome.exit))) return { outcomes, failure: outcome };
    }
    return { outcomes, failure: null };
  } finally {
    await removeOwnPath(targetRepo, deps.roots, path).catch(() => undefined);
  }
}

/** The checked merge lands: proof first, staged on the run, then the swap, then the one write that records it. */
async function land(deps: ExecutionDriverDeps, run: DriverRun, intent: OperatorAcceptance, targetRepo: string, checked: AcceptCheck, outcomes: CheckFailure[]): Promise<boolean> {
  const { store } = deps, runId = run.runId;
  const setup = outcomes.filter((o) => o.command.startsWith("setup: ")).map((o) => ({ ...o, command: o.command.slice("setup: ".length) }));
  const checks = outcomes.filter((o) => !o.command.startsWith("setup: "));
  // #539 Revision 4: derived, not asserted -- false when a named red was accepted; what was accepted is in acceptedRed.
  const acceptedRed = checks.filter((o) => !checkPassed(o)).map((o) => ({ command: o.command, exit: o.exit, ...(o.failures === undefined ? {} : { failures: o.failures }),
    ...(o.failureIdentities === undefined ? {} : { failureIdentities: o.failureIdentities }) }));
  const proofBody = {
    runId, checksPassed: acceptedRed.length === 0, ...(acceptedRed.length === 0 ? {} : { acceptedRed }), landing: checked.old === checked.next ? "already-landed" : "landed", commit: checked.next, review: "operator-reviewed",
    principal: intent.principal, note: intent.note, commandId: intent.commandId, attemptSha: checked.attemptSha, merged: checked.next, base: checked.old,
    snapshot: intent.snapshot, setup, checks, intent: `accept:${intent.commandId}`,
  };
  const bytes = Buffer.from(JSON.stringify(proofBody));
  const proof = await writeArtifact(store, `acceptance-${runId}-reviewed-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`, bytes, archiveAdmission(deps));
  const staged: StagedAcceptance = { attemptSha: checked.attemptSha, old: checked.old, next: checked.next, proof, pending: checked.pending,
    ...(acceptedRed.length === 0 ? {} : { acceptedRed: acceptedRed.map((o) => ({ command: o.command, exit: o.exit })) }) };
  const ok = write(deps, () => {
    const current = readDriverRun(store, runId), live = operatorAcceptanceOf(current);
    if (live?.state !== "pending" || live.commandId !== intent.commandId) return false;
    current.operatorAcceptance = { ...live, staged };
    saveDriverRun(store, current);
    return true;
  });
  if (!ok) return false;
  // Read before the swap, while the incoming ref keeps the attempt reachable in targetRepo.
  const offPlan = await acceptedOffPlan(deps, run, targetRepo, staged);
  await deps.beforeCas?.();
  // An already-landed attempt names the tip itself: nothing to swap, only the ledger write to finish.
  if (checked.old === checked.next) { finish(deps, runId, offPlan); return true; }
  // A moved tip only: the next visit finds the tip without the staged commit, forgets it and merges again.
  if (!(await compareAndSwap(targetRepo, workBranchRef(run.groupId), checked.next, checked.old))) return true;
  deps.crash?.("accept-after-cas");
  finish(deps, runId, offPlan);
  return true;
}

/**
 * Off-plan writes spec W3 (#346, fix round 1): an accepted attempt that lands is recorded as D's landing is -- its own
 * range, base to attempt. An E-block acceptance (the staged commit is the tip itself) moved nothing: D recorded that
 * landing already, so none is recorded again.
 */
async function acceptedOffPlan(deps: ExecutionDriverDeps, run: DriverRun, targetRepo: string, staged: { old: string; next: string; attemptSha: string }): Promise<OffPlanWriteBody | null> {
  if (staged.old === staged.next) return null;
  // Information only (fix round 2): an unreadable record must not refuse an acceptance -- in the staged recovery the swap
  // has already happened. Logged, and no row.
  try {
    return await landingOffPlanWrite(deps.store, run, targetRepo, run.drive!.base, staged.attemptSha);
  } catch (error) {
    process.stderr.write(`orca-driver: off-plan record skipped for accepted ${run.runId}: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}

/** After the swap: the acceptance, the refused entries, the task done (completeAcceptedAttempt) and the activity row, in one write. */
function finish(deps: ExecutionDriverDeps, runId: string, offPlan: OffPlanWriteBody | null): void {
  const { store } = deps;
  const landed = write(deps, () => {
    const current = readDriverRun(store, runId), live = operatorAcceptanceOf(current);
    if (live?.state !== "pending" || live.staged === null) return null;
    const staged = live.staged;
    store.db.prepare("INSERT INTO outbox VALUES (?, 'acceptance', ?, 1) ON CONFLICT(id) DO NOTHING").run(`acceptance:${runId}`, JSON.stringify({ runId, accepted: true, source: staged.proof }));
    insertPendingDecisions(store, current.groupId, runId, staged.pending, store.now());
    current.operatorAcceptance = { ...live, state: "landed", staged: null, attemptSha: staged.attemptSha, landedCommit: staged.next, proof: staged.proof };
    // E-block: D already bound the original landed commit. A later sibling may have moved the group tip.
    recordHistoryBinding(store, current.groupId, current.taskId, runId,
      current.drive?.landedCommit ?? staged.next, current.drive?.historySource);
    saveDriverRun(store, current);
    completeAcceptedAttempt(store, runId);
    const acceptedRed = live.acceptRed === undefined ? null : (staged.acceptedRed ?? []);
    recordActivity(store, { groupId: current.groupId, taskId: current.taskId, runId, kind: "attempt-accepted", body: { commandId: live.commandId, principal: live.principal, attemptSha: staged.attemptSha, commit: staged.next,
      ...(acceptedRed === null ? {} : { acceptedRed }) } });
    // With the acceptance, past its guard: a replayed finish records none again.
    if (offPlan !== null) recordOffPlanWrite(store, current.groupId, offPlan);
    return current;
  });
  if (landed !== null) void dropIncomingRef(deps, landed);
}

function refuse(deps: ExecutionDriverDeps, runId: string, reason: string, failure: CheckFailure | null): void {
  const { store } = deps;
  const refused = write(deps, () => {
    const current = readDriverRun(store, runId), live = operatorAcceptanceOf(current);
    if (live?.state !== "pending") return null;
    current.operatorAcceptance = { ...live, state: "refused", reason, failure, staged: null };
    // #478 §5.3: a refused acceptance of a live-ceiling stop gives the run back as it was -- settled-recoverable, its
    // continuation intact -- and its task the status (ready, or blocked on its wait) it had before the command.
    const restore = live.ceilingRestore;
    if (restore !== undefined && current.state === "settled-failed" && (current as { operatorSettlement?: { kind?: string } }).operatorSettlement?.kind === "completed-attempt") {
      current.state = "settled-recoverable";
      delete (current as { operatorSettlement?: unknown }).operatorSettlement;
      const work = readWork(store, current.groupId, current.workItemId) as unknown as { status: string; currentRunId?: string | null };
      if (work.currentRunId === runId && work.status === "blocked") { work.status = restore.workStatus; saveWork(store, current.groupId, work as never); }
    }
    saveDriverRun(store, current);
    recordActivity(store, { groupId: current.groupId, taskId: current.taskId, runId, kind: "attempt-accept-refused", body: { commandId: live.commandId, reason, ...(failure === null ? {} : { exit: failure.exit }) } });
    return current;
  });
  if (refused !== null) void dropIncomingRef(deps, refused);
}

async function dropIncomingRef(deps: ExecutionDriverDeps, run: DriverRun): Promise<void> {
  try { await git(deps.resolveRepository(groupRepoId(deps.store, run.groupId)), [...QUIET_GIT, "update-ref", "-d", incomingRefOf(run.runId)]); } catch { /* best effort, as cleanup's */ }
}

/**
 * Change-sized runs spec 2026-11-19 §5.5.1 (P2), `ensurePinned`: null for a v1 snapshot. For v2, the attempt is answered
 * once `refs/orca/runs/<runId>` holds it in the target -- already there; else pinned (create-only) from the target's own
 * object; else the bundle artifact is fetched, through a staging file, into FETCH_HEAD only, and then pinned. A ref at
 * another sha is refused (run-ref-conflict), never moved. prepareAcceptAttempt verified the snapshot in the target first.
 */
async function ensureSnapshotV2Pinned(deps: ExecutionDriverDeps, targetRepo: string, runId: string, ref: ArtifactRef): Promise<string | null> {
  const bytes = await readArtifact(deps.store, ref);
  if (snapshotVersionOf(bytes) !== 2) return null;
  const snapshot = snapshotV2Schema.parse(JSON.parse(bytes.toString()));
  if (snapshot.missing.length > 0) throw new Refusal(`snapshot-partial:${snapshot.missing.slice(0, 20).join(",")}`);
  if (snapshot.ref !== `refs/orca/runs/${runId}`) throw new Refusal("snapshot-invalid:ref");
  if (snapshot.bundle === null) return snapshot.attempt;
  const present = await git(targetRepo, [...QUIET_GIT, "cat-file", "-e", `${snapshot.attempt}^{commit}`]).then(() => true, () => false);
  if (!present) {
    const file = join(privateDirectory(join(deps.store.stateDir, "staging")), `${randomUUID()}.bundle`);
    try {
      await writeFile(file, await readArtifact(deps.store, snapshot.bundle), { mode: 0o600 });
      await git(targetRepo, [...QUIET_GIT, ...NO_GC, "fetch", "-q", "--no-tags", file, snapshot.ref]);
    } catch { throw new Refusal("snapshot-base-unavailable"); }
    finally { await rm(file, { force: true }); }
  }
  const pinned = await pinAttempt(targetRepo, targetRepo, runId, snapshot.attempt);
  if ("refused" in pinned) throw new Refusal(pinned.refused);
  return snapshot.attempt;
}

/**
 * The commit an earlier acceptance of the same run pinned, when it is this rebuild under another date (same parent, same
 * tree): a refused acceptance leaves its pin, and the next one is a rebuild at its own time. Null when there is none.
 */
async function pinnedRebuild(targetRepo: string, runId: string, rebuilt: string, sha: string): Promise<string | null> {
  const held = await revParseOptional(targetRepo, runRefOf(runId));
  if (held === null) return null;
  const same = async (suffix: string): Promise<boolean> => await revParseOptional(targetRepo, held + suffix) === await revParseOptional(rebuilt, sha + suffix);
  return await same("^") && await same("^{tree}") ? held : null;
}

/**
 * §7 item 1: the attempt a run left in its result repository, rebuilt from its archive snapshot into `dir` (which must not
 * exist): HEAD from the bundle, the index as captured, every path the attempt deleted removed, every captured file and
 * symlink written with its mode; then committed as ccloop's attempt is (`git add -A`, workspace.ts commitAttempt), at the
 * acceptance's time so a rebuild after a restart is the same commit. Answers the attempt sha.
 */
export async function restoreSnapshotAttempt(store: ExecutionDriverDeps["store"], ref: ArtifactRef, dir: string, at: number): Promise<string> {
  const snapshot = snapshotSchema.parse(JSON.parse((await readArtifact(store, ref)).toString()));
  if (snapshot.missing.length > 0) throw new Refusal(`snapshot-partial:${snapshot.missing.slice(0, 20).join(",")}`);
  await mkdir(dir, { mode: 0o700 });
  const root = await realpath(dir);
  await git(root, [...QUIET_GIT, "init", "-q"]);
  const bundle = join(root, ".git", "orca-snapshot.bundle");
  await writeFile(bundle, await readArtifact(store, snapshot.bundle), { mode: 0o600, flag: "wx" });
  await git(root, [...QUIET_GIT, "fetch", "-q", "--no-tags", bundle, "HEAD"]);
  if ((await revParse(root, "FETCH_HEAD")) !== snapshot.head) throw new Refusal("snapshot-head-mismatch");
  await git(root, [...QUIET_GIT, "checkout", "-q", "--detach", snapshot.head]);
  // The index as captured: a blob the bundle lacks is written from its archived bytes first.
  for (const entry of snapshot.index) {
    if (entry.ref === null) throw new Refusal(`snapshot-partial:index:${entry.path}`);
    const present = await git(root, [...QUIET_GIT, "cat-file", "-e", entry.oid]).then(() => true, () => false);
    if (present) continue;
    const oid = (await git(root, [...QUIET_GIT, "hash-object", "-w", "--stdin"], { input: await readArtifact(store, entry.ref) })).trim();
    if (oid !== entry.oid) throw new Refusal(`snapshot-index-hash-mismatch:${entry.path}`);
  }
  await git(root, [...QUIET_GIT, "read-tree", "--empty"]);
  if (snapshot.index.length > 0) {
    await git(root, [...QUIET_GIT, "update-index", "--index-info"], { input: snapshot.index.map((e) => `${e.mode} ${e.oid} ${e.stage}\t${e.path}`).join("\n") + "\n" });
  }
  // Every path HEAD or the index had that the captured tree does not is a path the attempt deleted.
  const kept = new Set(snapshot.tree.filter((entry) => entry.kind !== "directory").map((entry) => entry.path));
  const headPaths = (await git(root, [...QUIET_GIT, "ls-tree", "-r", "-z", "--name-only", snapshot.head])).split(NUL).filter((path) => path.length > 0);
  // A path is removed or written only below the rebuilt repository: a symlinked parent is never followed out of it.
  const inside = async (path: string): Promise<void> => {
    // The nearest ancestor that exists decides where a write or a `mkdir -p` below it ends up.
    for (let dir = dirname(join(root, path)); ; dir = dirname(dir)) {
      const real = await realpath(dir).catch(() => null);
      if (real === null) continue;
      if (!within(root, real) || real.slice(root.length).split("/").includes(".git")) throw new Refusal(`snapshot-path-escapes:${path}`);
      return;
    }
  };
  for (const path of new Set([...headPaths, ...snapshot.index.map((entry) => entry.path)])) {
    if (kept.has(path)) continue;
    await inside(path);
    await rm(join(root, path), { force: true });
  }
  for (const entry of snapshot.tree) {
    const target = join(root, entry.path);
    if (entry.kind === "directory") { await inside(entry.path); await mkdir(target, { recursive: true }); continue; }
    await inside(entry.path);
    await mkdir(dirname(target), { recursive: true });
    const existing = await lstat(target).catch(() => null);
    if (existing !== null) await rm(target, { recursive: existing.isDirectory(), force: true });
    if (entry.kind === "symlink") { await symlink(entry.target!, target); continue; }
    await writeFile(target, await readArtifact(store, entry.ref!), { flag: "wx", mode: 0o600 });
    await chmod(target, entry.mode);
  }
  const date = `@${Math.floor(at / 1000)} +0000`;
  const status = await git(root, [...QUIET_GIT, "status", "--porcelain", "--untracked-files=all"]);
  if (status.trim().length > 0) {
    await git(root, [...QUIET_GIT, "add", "-A"]);
    await git(root, [...QUIET_GIT, ...ORCA_IDENTITY, "commit", "-q", "--allow-empty", "-m", "orca: attempt result"], { env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  }
  return revParse(root, "HEAD");
}
