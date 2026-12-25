import { claimCapBlocking } from "./spendCaps.js";
import { expectationModelApplies } from "./expectationModel.js";
import { freshCeilingReserve, workingCeilingOutstanding } from "./liveCeiling.js";
import { applyDecisionAllowances } from "./groupAllowances.js";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { add, budgetBalance, readRun, syncWebBudget } from "./budget.js";
import { canonicalBytes } from "./canonicalJson.js";
import { ControlError } from "./errors.js";
import { readConfirmedReconcileSlot, readConfirmedTaskExecution } from "./executionSnapshot.js";
import { privateDirectory } from "./paths.js";
import { groupHasReconcilingRun, readGroup, saveGroup } from "./queries.js";
import { bookReconcileUsage } from "./usageLedger.js";
import { insertPendingDecisions } from "./pendingDecisions.js";
import { landedUndoOf, unchangedUndoOf } from "./landedUndo.js";
import { flagDecision } from "./flaggedDecisions.js";
import { ORCHESTRATION_ACTOR } from "./orchestration.js";
import { reportedDecisionsOf, type ReportedDecisions } from "./reportedDecisions.js";
import { ccloopEvidenceString, runEvidence, runLedgerEvents, writeRunLedger, type PendingEntry } from "./runLedger.js";
import { flowGroupOf, isDirFlowGroup, isFlowChildGroup } from "../flow/groups.js";
import { groupRepoId, recordLandedTip } from "./dirGroup.js";
import { isMultiGroup, multiDirOf, multiPrimaryRepoId } from "./multiGroup.js";
import { reopenMultiLanding } from "./multiLandingRecord.js";
import { appendFlowDecision } from "../flow/store.js";
import { commitLedgerOnGroupBranch, exportLedgerDir, treeWithLedgerFiles } from "./ledgerTree.js";
import { readDebugMark, type ClosingRecord } from "./debugChecks.js";
import { writeDebugClosing } from "./debugClosing.js";
import { reconcileDecision } from "../scheduler/ledgerWiring.js";
import type { DecisionEvent } from "../ledger/schema.js";
import { classifyCriteriaChange, criteriaDecision, flagged, type CriteriaChange, type CriteriaChangeKind } from "./criteriaProtection.js";
import { ORCA_IDENTITY, git } from "../scheduler/gitExec.js";
import { AgentsRunRefused, TERMINAL_OUTCOMES, cloneDirOf, latestAttemptSha, loopDirOf, runTask } from "../scheduler/ccloopRunner.js";
import { netChangeSet } from "../scheduler/harvest.js";
import { markersRemaining, materialiseConflict, pinConflictCommit, synthesizeReconcileContractOf } from "../scheduler/reconcile.js";
import { blockRun, describeError, readDriverRun, savedReport, saveDriverRun, write, type DriverContext, type DriverRun, type ExecutionDriverDeps } from "./driverCore.js";
import { QUIET_GIT, compareAndSwap, conflictPathOf, extraLandingPathOf, incomingRefOf, landingPathOf, postMergeCheckPathOf, reconcileRunsDirOf, removeOwnPath, revParse, workBranchRef } from "./workspace.js";
import { judgmentLine, runCheckSequence, taskChangeJudge, type CheckFailure, type PostMergeOutcome, type TaskChange } from "./checkCommand.js";
import { recordActivity } from "./activity.js";
import { landingOffPlanWrite, recordOffPlanWrite, type OffPlanWriteBody } from "./offPlanWrites.js";
import { observeHistorySource, recordHistoryBinding } from "./historySource.js";
import { landingCommit, landingMessageOf, runTrailer } from "./landingMessage.js";
import { hasTrailerLine } from "./trailers.js";
import { pinAttempt } from "./attemptPin.js";
import { alternateGitDirOf } from "./worktreeGitGuard.js";
import type { PostMergeCheckRecord, ReconcileRecord } from "./driveRecord.js";
import type { ControlStore } from "./store.js";
import type { PlanFile, PlanTask } from "../scheduler/planFile.js";
import type { AgentSelection, FrozenSlot } from "./agentSelection.js";
import { readFrozenSnapshot } from "./webDispatch.js";
import type { PostMergeCheck } from "./driverCore.js";
// #644 R8-2: declared in driverCore.ts (outside the driver's import cycle); re-exported for existing importers.
export type { PostMergeCheck } from "./driverCore.js";

/**
 * Execution driver spec §5. Nothing here runs in the person's checkout: every merge happens in a
 * detached worktree the driver names under its own root, and the work branch moves only by
 * compare-and-swap from the tip it was read at.
 */

/**
 * spec §2.2 D's idempotence: a landing the driver already made (it died after the swap, before it recorded it) is found,
 * not repeated. #720 (squash landing spec §5, rev 2 B1): a landing is the commit whose message carries `Orca-Run: <runId>`
 * (trailers.ts, the exact line), searched over every commit in base..tip, not only the first-parent chain -- a person's merge
 * can move Orca's commit onto a side branch and it is still this run's landing. A landing made before #277 has no trailer
 * and is found as the merge whose second parent is the attempt. The oldest hit is Orca's (a copy can only come later).
 *
 * No hit while the run's own ledger file is in the tip: the run landed but its commit no longer names it (a person
 * rewrote the message, or folded it into another commit); landing again would duplicate the work, so that one case
 * blocks. No hit and no ledger file: nothing of this run landed (a dir flow group writes no ledger file and re-lands).
 */
export async function findLanding(targetRepo: string, base: string, tip: string, runId: string, attemptSha: string): Promise<string | null> {
  const trailer = runTrailer(runId);
  const log = await git(targetRepo, [...QUIET_GIT, "log", "--reverse", "--topo-order", "--format=%H%x00%P%x00%B%x1e", `${base}..${tip}`]);
  for (const record of log.split("\x1e")) {
    const [sha, parents, body] = record.replace(/^\n/, "").split("\0");
    if (sha === undefined || sha === "" || body === undefined) continue;
    if (hasTrailerLine(body, trailer)) return sha;
    const parentList = parents!.split(" ");
    if (parentList.length === 2 && parentList[1] === attemptSha) return sha;
  }
  if (await hasPath(targetRepo, tip, `.decisions/${runId}.jsonl`)) throw new ControlError("recovery-blocked", "landing-outcome-unknown");
  return null;
}

/**
 * #720 (spec rev 2, S3): the attempt a landing squashes stays fetchable under `refs/orca/runs/<runId>` in the repository it
 * lands in. Create-only and idempotent (a v2 run was pinned at C to the same sha, so this is a rev-parse); called
 * immediately before each compare-and-swap that publishes a landing. A ref at another sha is refused by name.
 */
async function pinLanding(repo: string, runId: string, attemptSha: string): Promise<void> {
  const pinned = await pinAttempt(repo, repo, runId, attemptSha);
  if ("refused" in pinned) throw new ControlError("recovery-blocked", pinned.refused);
}

export function markLanded(deps: ExecutionDriverDeps, runId: string, landedCommit: string | null, landedDirs: Record<string, string> | null = null, postMergeCheck: PostMergeCheckRecord | null = null, offPlan: OffPlanWriteBody | null = null): void {
  write(deps, () => {
    const run = readDriverRun(deps.store, runId);
    if (run.state !== "collected" && run.state !== "reconciling") return;
    // Tester follow-up E §4 (#245): a passed check writes its activity row with the landing; not-needed writes the field only.
    if (postMergeCheck?.result === "passed") recordActivity(deps.store, { groupId: run.groupId, taskId: run.taskId, runId, kind: "post-merge-check", body: postMergeCheck });
    // Off-plan writes spec W3 (#346): with the landing, so a row exists exactly when the landing was recorded.
    if (offPlan !== null) recordOffPlanWrite(deps.store, run.groupId, offPlan);
    run.state = "landed";
    landedWithPending(deps.store, run);
    // Dir-requirements spec §6.5: a dir group's landed tip, in the write that records the move. A multi run's primary is
    // the only directory whose tip this records; the rest stay in `landedDirs`.
    if (landedCommit !== null) recordLandedTip(deps.store, run.groupId, landedCommit);
    // Multi-dir spec §9.9: the moved tips are not yet `lastLanded`; the group is not done until the next pass carries them.
    if (landedDirs !== null) reopenMultiLanding(deps.store, run.groupId);
    run.drive = {
      ...run.drive!, landedCommit,
      ...(run.drive!.landingPlan === null ? {} : { landingPlan: null }),
      ...(landedDirs === null ? {} : { landedDirs }),
      ...(postMergeCheck === null ? {} : { postMergeCheck }),
    };
    recordHistoryBinding(deps.store, run.groupId, run.taskId, runId, landedCommit, run.drive.historySource);
    saveDriverRun(deps.store, run);
  });
}

/**
 * Control run decisions: the refused decisions staged before the swap become pending only when the landing is
 * recorded, inside that same write transaction, so a run whose landing never completed leaves none behind. D
 * (markLanded) and R (finishReconcile) both land through here so the two cannot diverge; whatever else a landing
 * must move out of the drive record in that transaction belongs here too. The caller saves the run.
 *
 * Cross-plan resolution 3 (debug task plan Task 9): a debug run's staged closing record goes into its group's
 * `debug.closing` in the same write, so a moved-tip retry or a findLanding recovery neither repeats nor loses it.
 */
function landedWithPending(store: ControlStore, run: DriverRun): void {
  insertPendingDecisions(store, run.groupId, run.runId, (run.drive!.stagedPending ?? []) as PendingEntry[], store.now());
  // Protect-acceptance-criteria spec §4.3: the flag lands with the decision it is on, in the same write.
  const criteria = run.drive!.stagedCriteriaFlag ?? null;
  if (criteria !== null) flagDecision(store, { ...criteria, groupId: run.groupId, runId: run.runId, source: "test-change", by: ORCHESTRATION_ACTOR, at: new Date(store.now()).toISOString(), kind: "criteria", scope: "task" });
  // Tester follow-up G §6.3 (#189): what this landing just raised and an active allowance of the group covers is let through here.
  applyDecisionAllowances(store, run.groupId);
  const closing = run.drive!.stagedDebugClosing ?? null;
  if (closing !== null) {
    const group = readGroup(store, run.groupId) as GroupWithMark;
    // A staged record with no mark is unreachable: only debugClosingOf stages one, and only for a marked group (the mark
    // is written once at open and never removed). The guard keeps a group body from gaining a bare `debug` field.
    if (readDebugMark(group) !== null) saveGroup(store, { ...group, debug: { ...group.debug, closing } } as typeof group);
  }
  // Flow engine spec §6.2: a `dir` flow group's decisions go to `flow_decisions` in this same write, not to `.decisions/`.
  const flowDecisions = run.drive!.stagedFlowDecisions;
  if (flowDecisions !== undefined && flowDecisions.length > 0) writeFlowDecisions(store, run.groupId, flowDecisions as DecisionEvent[]);
  run.drive = { ...run.drive!, stagedPending: [], stagedDebugClosing: null, stagedCriteriaFlag: null, ...(flowDecisions === undefined ? {} : { stagedFlowDecisions: [] }) };
}

/** §6.2: one `flow_decisions` row per decision, graded as the ledger reads it (absent importance is major), by orca-auto. */
function writeFlowDecisions(store: ControlStore, groupId: string, events: readonly DecisionEvent[]): void {
  const flow = flowGroupOf(store, groupId);
  if (flow === null) throw new ControlError("recovery-blocked", `flow-group-missing:${groupId}`);
  for (const event of events) appendFlowDecision(store, { flowRunId: flow.flowRunId, grade: event.importance ?? "major", stepKey: flow.stepKey ?? "", body: event, by: ORCHESTRATION_ACTOR });
}

/** §6.2 recovery probe: the rows a landing of `runId` already wrote (only that write writes them, with the landing). */
function flowDecisionsWritten(store: ControlStore, groupId: string, runId: string): boolean {
  const flow = flowGroupOf(store, groupId);
  return flow !== null && store.db.prepare("SELECT 1 FROM flow_decisions WHERE flow_run_id=? AND json_extract(body,'$.run')=? LIMIT 1").get(flow.flowRunId, runId) !== undefined;
}

type GroupWithMark = ReturnType<typeof readGroup> & { debug: Record<string, unknown> };

/**
 * Control run decisions plan Task 7: E's first act for an empty result (deviation D14: no landing merge). The run's
 * ledger goes onto `orca/<groupId>` in a ledger-only commit `orca: decisions <runId>`; its refused entries are staged
 * before the swap and become pending in the same write that records `ledgerCommit`, through landedWithPending like D
 * and R. Nothing to write is no commit, and the pending entries are still inserted. A moved tip answers `moved`: the
 * next round writes again on the new tip.
 *
 * Crash recovery: a tip that already holds `.decisions/<runId>.jsonl` was moved by this run (only it writes that
 * file) before it could record so -- its newest first-parent `orca: decisions <runId>` commit is adopted, never a second.
 */
export async function recordEmptyResultDecisions(deps: ExecutionDriverDeps, runId: string): Promise<"settle" | "moved" | "blocked"> {
  const { store } = deps;
  const run = readDriverRun(store, runId);
  let targetRepo: string;
  // Multi-directory projects spec §10: a multi group's ledger lives in the primary (registered first) member.
  try { targetRepo = deps.resolveRepository(isMultiGroup(store, run.groupId) ? multiPrimaryRepoId(store, run.groupId) : groupRepoId(store, run.groupId)); }
  catch { blockRun(deps, runId, "E", "repository-path"); return "blocked"; }
  // Flow engine spec §6.2: a `dir` flow group makes no ledger-only commit; its decisions are written to `flow_decisions` in
  // the write that records the result, and a replay that finds them there writes none again.
  if (isDirFlowGroup(store, run.groupId)) {
    const { reported, evidence, at } = await runLedgerInputs(deps, runId);
    const undo = unchangedUndoOf(run);
    const { events, pending } = runLedgerEvents({ ledgerRun: runId, reported, codeAuthored: [], at, evidence, undo });
    write(deps, () => {
      const current = readDriverRun(store, runId);
      if (current.state !== "landed") return;
      if (!flowDecisionsWritten(store, current.groupId, runId)) current.drive = { ...current.drive!, stagedPending: pending, stagedFlowDecisions: events };
      landedWithPending(store, current);
      current.drive = { ...current.drive!, ledgerCommit: null };
      saveDriverRun(store, current);
    });
    return "settle";
  }
  const name = `${runId}.jsonl`;
  const subject = `orca: decisions ${runId}`;
  const tip = await revParse(targetRepo, workBranchRef(run.groupId));
  let ledgerCommit: string | null;
  if (await hasPath(targetRepo, tip, `.decisions/${name}`)) {
    ledgerCommit = await findLedgerCommit(targetRepo, tip, subject);
  } else {
    // Final review I1: as D, no commit on the group branch while a sibling reconciles; the next round writes again.
    if (groupHasReconcilingRun(store, run.groupId)) return "moved";
    const result = await commitLedgerOnGroupBranch({
      repo: targetRepo, roots: deps.roots, groupId: run.groupId, worktreeName: `ledger-${runId}`, message: subject, beforeCas: deps.beforeCas,
      write: async (decisionsDir) => {
        const { reported, evidence, at } = await runLedgerInputs(deps, runId);
        const undo = unchangedUndoOf(run);
        const { writtenIds, pending } = await writeRunLedger(decisionsDir, { ledgerRun: runId, reported, codeAuthored: [], at, evidence, undo });
        // Before the swap: a death after it adopts the commit and still has these to insert.
        stagePending(deps, runId, pending);
        return writtenIds.length > 0 ? [name] : [];
      },
    });
    if (result.kind === "moved") return "moved";
    ledgerCommit = result.kind === "swapped" ? result.commit : null;
    if (ledgerCommit !== null) deps.crash?.("E-after-ledger-cas");
  }
  write(deps, () => {
    const current = readDriverRun(store, runId);
    if (current.state !== "landed") return;
    landedWithPending(store, current);
    // Dir-requirements spec §6.5: the ledger commit moved a dir group's work branch (no commit: nothing moved).
    if (ledgerCommit !== null) recordLandedTip(store, current.groupId, ledgerCommit);
    if (ledgerCommit !== null) reopenMultiLanding(store, current.groupId);
    current.drive = { ...current.drive!, ledgerCommit };
    saveDriverRun(store, current);
  });
  return "settle";
}

/** Final review T7: no entry is absent; a git failure (a missing tip, a broken repository) throws, never reads as absent. */
export async function hasPath(repo: string, commit: string, path: string): Promise<boolean> {
  return (await git(repo, [...QUIET_GIT, "ls-tree", commit, "--", path])).trim() !== "";
}

async function findLedgerCommit(repo: string, tip: string, subject: string): Promise<string> {
  const lines = (await git(repo, [...QUIET_GIT, "log", "--first-parent", "--format=%H %s", tip])).split("\n");
  const hit = lines.find((line) => line.slice(41) === subject);
  if (hit === undefined) throw new ControlError("recovery-blocked", "ledger-commit-unknown");
  return hit.slice(0, 40);
}

/** Control run decisions: what a run's ledger is written from -- the decisions it reported, its evidence and the time. */
export async function runLedgerInputs(deps: ExecutionDriverDeps, runId: string): Promise<{ reported: ReportedDecisions; evidence: string[]; at: string }> {
  const run = readDriverRun(deps.store, runId);
  const reported = reportedDecisionsOf(await savedReport(deps.store, runId));
  // Ledger spec ERRATUM 8 (human ruling 2026-10-18): the attempt sha, never the landing commit.
  const evidence = runEvidence(runId, run.drive!.attemptSha!, await ccloopEvidenceString(deps.ccloopBin));
  return { reported, evidence, at: (deps.now?.() ?? new Date()).toISOString() };
}

/**
 * Off-plan writes spec W3 (#346; final fix wave, Minor 1): the record is information only and never fails or blocks a
 * landing. Where a round may resume after the swap already happened (D's findLanding, a multi-directory landing's later
 * round, a reconciliation), an unreadable record is logged and no row is written -- the tip already holds the landing,
 * as acceptAttemptDriver's acceptedOffPlan does.
 */
async function guardedOffPlan(store: ExecutionDriverDeps["store"], run: { groupId: string; taskId: string | null; runId: string }, repo: string,
  base: string | null | undefined, attempt: string | null | undefined): Promise<OffPlanWriteBody | null> {
  try {
    return await landingOffPlanWrite(store, run, repo, base, attempt);
  } catch (error) {
    process.stderr.write(`orca-driver: off-plan record skipped for landed ${run.runId}: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}

/**
 * Control run decisions: the run's refused decisions, replacing whatever an earlier landing attempt staged. Debug task
 * plan Task 9: a debug run's closing record is staged (and replaced) with them; every other landing stages none.
 */
export function stagePending(deps: ExecutionDriverDeps, runId: string, pending: PendingEntry[], closing: ClosingRecord | null = null, criteria: CriteriaFlag | null = null, flowDecisions?: DecisionEvent[]): void {
  write(deps, () => {
    const run = readDriverRun(deps.store, runId);
    run.drive = { ...run.drive!, stagedPending: pending, stagedDebugClosing: closing, stagedCriteriaFlag: criteria, ...(flowDecisions === undefined ? {} : { stagedFlowDecisions: flowDecisions }) };
    saveDriverRun(deps.store, run);
  });
}

export type CriteriaFlag = { decisionId: string; reason: string; evidence: string[] };

/**
 * Protect-acceptance-criteria spec §4 (as-built §8): a flagged change to the task's check-defining files gives the run's
 * `criteria` decision and the flag the landing writes; null when the attempt only added tests or left them alone.
 */
export async function criteriaFlagOf(deps: ExecutionDriverDeps, run: DriverRun, repo: string, at: string, range?: { base: string; attempt: string; checks?: readonly string[] }): Promise<{ decision: DecisionEvent; flag: CriteriaFlag } | null> {
  const base = range?.base ?? run.drive?.base, attempt = range?.attempt ?? run.drive?.attemptSha;
  if (run.taskId === null || base == null || attempt == null) return null;
  // Checks spec 2026-10-22 §6.1 step 4: a model review writes only its findings file; its check names that file.
  if (run.groupId.startsWith("sysreview-")) return null;
  // A flow step's checks are its template's, never files of the folder: a hidden child is not judged (T18).
  if (isFlowChildGroup(deps.store, run.groupId)) return null;
  // Multi-directory projects spec §7.2: each written directory is judged against its own result repository and its own
  // checks, and the one flag names every directory that changed them.
  if (range === undefined && isMultiGroup(deps.store, run.groupId)) return multiCriteriaFlag(deps, run, at);
  const contract = range?.checks === undefined ? readConfirmedTaskExecution(deps.store, run.groupId, run.taskId).contract : null;
  const checks = range?.checks ?? contract!.verification.requiredChecks;
  // Task setup spec 2026-11-04 §4.6: the files the task's setup names define its checks too (as at C, executionDriver).
  const change = await classifyCriteriaChange(repo, base, attempt, checks, contract?.context.setupCommands);
  if (!flagged(change)) return null;
  // Spec §4.2: a modification whose code also passes the base versions of the checks gives no notice; a failed (or
  // unrunnable, §7a.4) base run is named in the flag. A weakening is flagged either way and never re-run.
  const baseRun = run.drive?.criteriaBase ?? null;
  if (change.kind === "modified" && baseRun?.result === "passed") return null;
  const baseNote = change.kind === "modified" && baseRun?.result === "failed" ? [`base-run-failed: ${baseRun.command}`] : [];
  // Multi-directory projects spec §7.2: a multi run's base re-run is never started, and the flag says so.
  const skipped = change.kind === "modified" && isMultiGroup(deps.store, run.groupId) ? ["base-run-skipped: multi-dir"] : [];
  const decision = criteriaDecision(run.runId, run.groupId, base, { ...change, signals: [...change.signals, ...skipped, ...baseNote] }, at);
  const reason = `${change.kind === "weakening" ? "Checks weakened" : baseNote.length > 0 ? "Only the changed checks pass" : "Checks changed"} so they pass: ${[...change.signals, ...skipped, ...baseNote, ...change.files].join(", ")}`.slice(0, 2048);
  return { decision, flag: { decisionId: decision.id, reason, evidence: decision.evidence ?? [] } };
}

/**
 * Multi-directory projects spec §7.2: every written directory is classified in its own result repository with its own
 * checks -- the primary's `requiredChecks`, an extra's contract entry's. One decision covers the run; a weakening in any
 * directory wins over a modification, and a modification is flagged with the marker for the base re-run never started.
 */
async function multiCriteriaFlag(deps: ExecutionDriverDeps, run: DriverRun, at: string): Promise<{ decision: DecisionEvent; flag: CriteriaFlag } | null> {
  const drive = run.drive, dirs = drive?.dirs;
  if (drive === undefined || dirs === undefined || run.taskId === null || drive.base === null) return null;
  const { contract } = readConfirmedTaskExecution(deps.store, run.groupId, run.taskId);
  const extras = (contract as unknown as { context?: { additionalRepos?: Array<{ key?: unknown; requiredChecks?: unknown }> } }).context?.additionalRepos;
  // The task's own contract belongs to the first WRITTEN directory (`requirementSplit.ts` builds it from
  // `orderWrites[0]`, and a one-directory write set keeps an ordinary contract rooted there) -- not to the group's
  // registered primary, which need not be written at all. Extras are looked up by key.
  const checksAt = (index: number, key: string): readonly string[] => {
    if (index === 0) return contract.verification.requiredChecks;
    const entry = Array.isArray(extras) ? extras.find((candidate) => candidate.key === key) : undefined;
    return Array.isArray(entry?.requiredChecks) ? entry.requiredChecks.filter((check): check is string => typeof check === "string") : [];
  };
  const changes: CriteriaChange[] = [];
  for (const [index, dir] of dirs.entries()) {
    if (dir.attemptSha == null) continue;
    // C names each attempt's result repository by written position, for the same reason. Change-sized runs §5.7 (P2): a v2
    // run's attempts are pinned in each directory's own target, which is where they are read.
    const resultRepo = drive.snapshotVersion === 2 ? dir.targetRepo : index === 0 ? join(drive.sourceDir, "repo") : join(drive.sourceDir, "repos", dir.key);
    const change = await classifyCriteriaChange(resultRepo, dir.base, dir.attemptSha, checksAt(index, dir.key));
    if (flagged(change)) changes.push(change);
  }
  if (changes.length === 0) return null;
  const kind: CriteriaChangeKind = changes.some((change) => change.kind === "weakening") ? "weakening" : "modified";
  const files = [...new Set(changes.flatMap((change) => change.files))];
  const signals = [...new Set(changes.flatMap((change) => change.signals))];
  const skipped = kind === "modified" ? ["base-run-skipped: multi-dir"] : [];
  const decision = criteriaDecision(run.runId, run.groupId, drive.base, { kind, files, signals: [...signals, ...skipped] }, at);
  const reason = `${kind === "weakening" ? "Checks weakened" : "Checks changed"} so they pass: ${[...signals, ...skipped, ...files].join(", ")}`.slice(0, 2048);
  return { decision, flag: { decisionId: decision.id, reason, evidence: decision.evidence ?? [] } };
}

/** Debug task plan Task 9: the closing rows of a debug group's run, written beside its ledger; null for any other group. */
async function debugClosingOf(
  deps: ExecutionDriverDeps, run: DriverRun, repo: string, decisionsDir: string, base: string,
): Promise<{ written: string | null; record: ClosingRecord } | null> {
  if (readDebugMark(readGroup(deps.store, run.groupId)) === null) return null;
  return writeDebugClosing({
    store: deps.store, run, repo, decisionsDir, base, now: () => deps.now?.() ?? new Date(),
  });
}

/**
 * Controller ruling P3 (2026-09-25): the one landing path D and R share. A detached worktree of the
 * driver's own at `old`; `produce` makes the commit to land in it (null: nothing to land, a conflict);
 * the work branch moves only by compare-and-swap from `old`; the worktree is removed whatever happens.
 */
type Landing = { kind: "not-produced" } | { kind: "deferred" } | { kind: "moved" } | { kind: "swapped"; commit: string };


async function landOnTip(
  deps: ExecutionDriverDeps, targetRepo: string, runId: string, groupId: string, old: string,
  produce: (landing: string) => Promise<string | null | "deferred">,
): Promise<Landing> {
  const landing = landingPathOf(deps.roots, runId);
  await removeOwnPath(targetRepo, deps.roots, landing);
  await git(targetRepo, [...QUIET_GIT, "worktree", "add", "--detach", landing, old]);
  try {
    const next = await produce(landing);
    if (next === null) return { kind: "not-produced" };
    // Ruling R2: the merge waits for its post-merge check; nothing moves this round.
    if (next === "deferred") return { kind: "deferred" };
    await deps.beforeCas?.();
    return await compareAndSwap(targetRepo, workBranchRef(groupId), next, old) ? { kind: "swapped", commit: next } : { kind: "moved" };
  } finally {
    await removeOwnPath(targetRepo, deps.roots, landing);
  }
}

/**
 * D (spec §5.1-§5.2). The out-of-bounds check already ran in C. Here: merge the attempt into the
 * current tip in a fresh detached worktree, then swap the branch from that tip. A moved tip is not an
 * error -- the next round lands on the new one. A conflict goes to a reconciliation (spec §5.3).
 */
export async function stepD(deps: ExecutionDriverDeps, runId: string, context?: DriverContext): Promise<boolean> {
  const { store } = deps;
  const run = readDriverRun(store, runId);
  if (run.state !== "collected" || run.drive?.attemptSha == null || run.drive.base === null) return false;
  // Spec 2026-12-25-one-landing-check-at-a-time: nothing starts to land while a sibling's merge is being checked. That one
  // lands first and moves the tip, and a merge made now would only be made and checked again.
  if (context?.postMergeChecks !== undefined && siblingLandingChecked(store, context.postMergeChecks, run)) return false;
  // Handoff delivery spec §5.2 N2 (controller decision): at most one landing of a group is reconciling. A
  // sibling landing now would move the tip under it and make it land, and maybe pay, again.
  if (groupHasReconcilingRun(store, run.groupId)) return false;
  // Multi-directory projects spec §8.1: every written directory lands, produced first and swapped in registered order.
  if (isMultiGroup(store, run.groupId)) return stepDMulti(deps, runId, run);
  const drive = run.drive;
  let targetRepo: string;
  try { targetRepo = deps.resolveRepository(groupRepoId(store, run.groupId)); }
  catch { blockRun(deps, runId, "D", "repository-path"); return true; }
  // #328: an attempt that invented its own git directory (the worktree's shared one is read-only) must not land
  // as if it merged; refuse it by name before the landing worktree is opened.
  const alternate = await alternateGitDirOf(targetRepo, drive);
  if (alternate !== null) { blockRun(deps, runId, "D", `workspace-git-readonly:${alternate.slice(0, 400)}`); return true; }
  const old = await revParse(targetRepo, workBranchRef(run.groupId));
  if (run.taskId !== null) {
    const source = await observeHistorySource(store, targetRepo, run.groupId, run.taskId, runId, drive.historySource);
    if (source.missing !== null) { blockRun(deps, runId, "D", `history-source-missing:${source.missing}`); return true; }
    if (source.observation !== null && drive.historySource === undefined) write(deps, () => {
      const current = readDriverRun(store, runId);
      if (current.state !== "collected" || current.drive?.attemptSha !== drive.attemptSha) throw new ControlError("recovery-blocked", "history-source-run-moved");
      current.drive = { ...current.drive, historySource: source.observation! };
      saveDriverRun(store, current);
    });
  }
  const already = await findLanding(targetRepo, drive.base!, old, runId, drive.attemptSha!);
  // #720 (spec rev 2, S3): the run is still `collected`, so cleanup has not dropped its incoming ref, and a v2 run's
  // refs/orca/runs/<runId> holds the attempt too: guardedOffPlan's `git diff <base> <attempt>` reads it in targetRepo, and,
  // being information only, records nothing if it cannot.
  if (already !== null) { markLanded(deps, runId, already, null, null, await guardedOffPlan(store, run, targetRepo, drive.base, drive.attemptSha)); return true; }
  // Ruling R2 (#241): a merge whose check was started in an earlier round lands, or blocks, on that check's answer.
  const checks = postMergeChecksOf(context);
  const checked = checks.get(runId);
  if (checked !== undefined) {
    if (checked.settled === null) return false;
    checks.delete(runId);
    if ("error" in checked.settled) throw checked.settled.error;
    if (checked.old === old) {
      const { failure, commands, intermittent } = checked.settled.outcome;
      const record: PostMergeCheckRecord = { result: failure === null ? "passed" : "failed", attemptSha: drive.attemptSha!, mergedSha: checked.next, oldTip: old, commands,
        ...(failure === null || failure.tail === "" ? {} : { tail: failure.tail }), ...(intermittent === undefined ? {} : { intermittent }) };
      if (failure !== null) { blockOnPostMergeCheck(deps, runId, postMergeBlockReason(runId, run.groupId, old, failure), record); return true; }
      // Read before the swap: the earlier round's fetch keeps the attempt reachable in targetRepo (its incoming ref).
      const offPlan = await landingOffPlanWrite(store, run, targetRepo, drive.base, drive.attemptSha);
      await pinLanding(targetRepo, runId, drive.attemptSha!);
      await deps.beforeCas?.();
      // A moved tip only (as below): the next round merges onto the new tip and checks that tree.
      if (!(await compareAndSwap(targetRepo, workBranchRef(run.groupId), checked.next, old))) return false;
      deps.crash?.("D-after-cas");
      markLanded(deps, runId, checked.next, null, record, offPlan);
      return true;
    }
    // The tip moved while the check ran: the tree it checked will never land. Merge onto the new tip, and check that.
  }
  // Tester follow-up E §4 (#245): why this landing's merge needed no post-merge check, recorded with the landing.
  let notNeeded: PostMergeCheckRecord["why"] | null = null;
  let offPlan: OffPlanWriteBody | null = null;
  const landed = await landOnTip(deps, targetRepo, runId, run.groupId, old, async (landing) => {
    // Into the target's shared refs: the incoming ref is how the attempt stays reachable until settle.
    // Change-sized runs spec 2026-11-19 §5.3 (P2): a pinned attempt is already in the target, so the incoming ref is set there
    // directly; a v1 run fetches it from its result copy as before.
    if (drive.runRef != null && drive.runRef.sha === drive.attemptSha) await git(landing, [...QUIET_GIT, "update-ref", incomingRefOf(runId), drive.attemptSha]);
    else await git(landing, [...QUIET_GIT, "fetch", "--no-tags", join(drive.sourceDir, "repo"), `+${drive.attemptSha}:${incomingRefOf(runId)}`]);
    // Off-plan writes spec W3: the run's own range, the attempt against its base (`git diff <base> <attemptSha>`).
    offPlan = await landingOffPlanWrite(store, run, landing, drive.base, drive.attemptSha);
    try {
      await git(landing, [...QUIET_GIT, ...ORCA_IDENTITY, "merge", "--no-ff", "--no-commit", incomingRefOf(runId)]);
    } catch {
      await git(landing, [...QUIET_GIT, "merge", "--abort"]).catch(() => undefined);
      return null;
    }
    // Control run decisions: the run's ledger lands inside its own landing commit (#720: the merge's index, committed with
    // one parent; findLanding names it by its Orca-Run trailer). `-f`: a target that ignores .decisions/ still gets it.
    const { reported, evidence, at } = await runLedgerInputs(deps, runId);
    // Protect-acceptance-criteria spec §4: what the attempt did to the files that define its checks, read from git.
    const criteria = await criteriaFlagOf(deps, run, landing, at);
    const codeAuthored = criteria === null ? [] : [criteria.decision];
    // Flow engine spec §6.2: a `dir` flow group's decisions are staged for `flow_decisions`; its landing commits no ledger file.
    let flowDecisions: DecisionEvent[] | undefined, pending: PendingEntry[];
    if (isDirFlowGroup(store, run.groupId)) ({ events: flowDecisions, pending } = runLedgerEvents({ ledgerRun: runId, reported, codeAuthored, at, evidence, undo: landedUndoOf(store, run) }));
    else {
      const ledger = await writeRunLedger(join(landing, ".decisions"), { ledgerRun: runId, reported, codeAuthored, at, evidence, undo: landedUndoOf(store, run) });
      pending = ledger.pending;
      if (ledger.writtenIds.length > 0) await git(landing, [...QUIET_GIT, "add", "-f", join(".decisions", `${runId}.jsonl`)]);
    }
    // Debug task plan Task 9: a debug run's closing rows ride the same commit (same -f).
    const closing = await debugClosingOf(deps, run, targetRepo, join(landing, ".decisions"), old);
    if (closing?.written != null) await git(landing, [...QUIET_GIT, "add", "-f", join(".decisions", closing.written)]);
    const tree = (await git(landing, [...QUIET_GIT, "write-tree"])).trim();
    const next = await landingCommit(landing, tree, old, landingMessageOf(deps.store, run, "land", drive.attemptSha!));
    // Before the swap: a death after it finds the landing, skips this produce and still has these for markLanded.
    stagePending(deps, runId, pending, closing?.record ?? null, criteria?.flag ?? null, flowDecisions);
    // Ruling R2 (#241): a merged tree the attempt's checks never ran on is checked before the ref moves.
    if (await untestedMerge(landing, drive.attemptSha!, next)) {
      const contract = run.taskId === null ? null : readConfirmedTaskExecution(store, run.groupId, run.taskId).contract;
      if (contract !== null && contract.verification.requiredChecks.length > 0) {
        startPostMergeCheck(deps, context, targetRepo, run, old, next, contract, drive.base === null ? null : { base: drive.base, attemptSha: drive.attemptSha! });
        return "deferred";
      }
      notNeeded = run.taskId === null ? "no-task" : "no-required-checks";
    } else {
      // The tip is still the attempt's base (the merge only adds the ledger), or it moved by trees equal to the attempt's.
      notNeeded = old === drive.base ? "fast-forward" : "tree-equal";
    }
    // #720 (spec rev 2, S3): returned for the swap that follows at once (landOnTip), so the pin goes here.
    await pinLanding(targetRepo, runId, drive.attemptSha!);
    return next;
  });
  if (landed.kind === "deferred") return true;
  if (landed.kind === "not-produced") return beginReconcile(deps, runId, targetRepo, old);
  // A moved tip only (final review I2): any other failed swap threw from compareAndSwap and blocks the run.
  if (landed.kind === "moved") return false;
  deps.crash?.("D-after-cas");
  markLanded(deps, runId, landed.commit, null, notNeeded === null ? null
    : { result: "not-needed", why: notNeeded, attemptSha: drive.attemptSha!, mergedSha: landed.commit, oldTip: old, commands: [] }, offPlan);
  return true;
}

/**
 * Ruling R2 (#241, plan 2026-11-10 tester follow-up B, T6; default on). ccloop passed the task's required checks on its
 * attempt's tree. A landing whose merged tree differs from that tree outside `.decisions/` -- the group tip moved since the
 * attempt's base because a sibling landed -- is a tree no check ran on (the tester's case: two parallel tasks each green
 * alone, two tests red together, the group done). Its checks run again on it before the ref moves. A merged tree equal to
 * the attempt's (a fast-forward-equivalent merge, or a tip that moved only by ledger commits) runs nothing more.
 *
 * Shape of the multi-directory pre-check (multiLanding.ts §9.4) and the reproduce-first check: off the round, in a scratch
 * worktree of the driver's own, each command as ccloop runs a required check (checkCommand.ts), the task's setup first,
 * each command bounded by the contract's `perAttemptTimeoutMs` (the bound ccloop's own attempt ran under). The first red
 * stops it. Kept in memory only: a restarted driver finds no entry, merges again and checks again -- nothing was written.
 * A red blocks at D; `orca recovery retry --run <id>` (resumeBlockedDriverRun: back to `collected`) merges onto the
 * then-current tip and checks again, after a person fixed the group branch.
 */
/** For a step called outside a driver (a criterion calling stepD itself); a driver owns its own map. */
const unownedPostMergeChecks = new Map<string, PostMergeCheck>();
function postMergeChecksOf(context: DriverContext | undefined): Map<string, PostMergeCheck> {
  return context?.postMergeChecks ?? unownedPostMergeChecks;
}

/** Whether another run of this group waits for its check. Only while it is `collected`: then every round visits it, and ends the wait. */
function siblingLandingChecked(store: ControlStore, checks: ReadonlyMap<string, PostMergeCheck>, run: DriverRun): boolean {
  for (const [runId, check] of checks) if (runId !== run.runId && check.groupId === run.groupId && readDriverRun(store, runId).state === "collected") return true;
  return false;
}

/** Whether the merged tree differs from the attempt's tree anywhere but the ledger the landing itself writes. */
async function untestedMerge(landing: string, attemptSha: string, merged: string): Promise<boolean> {
  return (await git(landing, [...QUIET_GIT, "diff", "--name-only", "-z", attemptSha, merged, "--", ".", ":(exclude).decisions"])).length > 0;
}

type TaskContract = ReturnType<typeof readConfirmedTaskExecution>["contract"];

function startPostMergeCheck(deps: ExecutionDriverDeps, context: DriverContext | undefined, targetRepo: string, { runId, groupId }: DriverRun, old: string, next: string, contract: TaskContract, change: TaskChange | null): void {
  // A round still running when stop() was called starts nothing stop() could no longer abort; the next driver merges again.
  if (context?.stopped) return;
  const entry: PostMergeCheck = { controller: new AbortController(), groupId, old, next, settled: null };
  postMergeChecksOf(context).set(runId, entry);
  void runPostMergeCheck(deps, targetRepo, runId, next, contract, entry.controller.signal, change)
    .then((outcome) => { entry.settled = { outcome }; }, (error: unknown) => { entry.settled = { error }; })
    .then(() => context?.wake?.());
}

/**
 * Tester follow-up E §4 (#245): a stopping driver aborts every post-merge check it started. One still running is recorded
 * as `skipped` (why `stopped`), on the run and in its activity, in the stop's own turn -- before the drain, so the write is
 * admitted. Nothing moved: the run stays `collected`, the next driver merges and checks again, and that landing's record
 * replaces this one. A check that already answered is the round's to record; an unadmitted write records nothing, as before.
 */
export function abortPostMergeChecks(deps: ExecutionDriverDeps, context: DriverContext): void {
  for (const [runId, check] of context.postMergeChecks ?? []) {
    if (check.controller.signal.aborted) continue;
    check.controller.abort();
    if (check.settled !== null) continue;
    try {
      write(deps, () => {
        const run = readDriverRun(deps.store, runId);
        if (run.state !== "collected" || run.drive?.attemptSha == null) return;
        const record: PostMergeCheckRecord = { result: "skipped", why: "stopped", attemptSha: run.drive.attemptSha, mergedSha: check.next, oldTip: check.old, commands: [] };
        run.drive = { ...run.drive, postMergeCheck: record };
        saveDriverRun(deps.store, run);
        recordActivity(deps.store, { groupId: run.groupId, taskId: run.taskId, runId, kind: "post-merge-check", body: record });
      });
    } catch { /* not admitted (draining) or unreadable: nothing recorded, the next driver checks again */ }
  }
}

async function runPostMergeCheck(deps: ExecutionDriverDeps, targetRepo: string, runId: string, next: string, contract: TaskContract, signal: AbortSignal, change: TaskChange | null): Promise<PostMergeOutcome> {
  const path = postMergeCheckPathOf(deps.roots, runId);
  await removeOwnPath(targetRepo, deps.roots, path);
  await git(targetRepo, [...QUIET_GIT, "worktree", "add", "--detach", path, next]);
  // The commands are the task's; they run as this run, with the panel's empty person directory (as the debug checks).
  const as = { runId, ...(deps.dispatchedPersonDir === undefined ? {} : { personDir: deps.dispatchedPersonDir }) };
  try {
    // Task setup spec 2026-11-04 §4.6: a fresh worktree has no dependencies; a red check after a failed
    // setup is named as `setup: <cmd>`.
    return await runCheckSequence(path, contract.context.setupCommands ?? [], contract.verification.requiredChecks, contract.executionPolicy.perAttemptTimeoutMs, as, signal, taskChangeJudge(path, change));
  } finally {
    await removeOwnPath(targetRepo, deps.roots, path).catch(() => undefined);
  }
}

/** blockRun, with the post-merge record on the drive and its activity row in the same transaction (§4). */
function blockOnPostMergeCheck(deps: ExecutionDriverDeps, runId: string, reason: string, record: PostMergeCheckRecord): void {
  write(deps, () => {
    const run = readDriverRun(deps.store, runId);
    if (run.drive === undefined) throw new ControlError("recovery-blocked", `drive-missing:${runId}`);
    run.state = "blocked";
    run.drive = { ...run.drive, postMergeCheck: record, blockedAt: "D", blockedReason: reason };
    saveDriverRun(deps.store, run);
    recordActivity(deps.store, { groupId: run.groupId, taskId: run.taskId, runId, kind: "post-merge-check", body: record });
  });
}

/** First line `post-merge-check-failed:<command>`; then the exit, the way out, and the end of its output, bounded. */
function postMergeBlockReason(runId: string, groupId: string, old: string, failure: CheckFailure): string {
  const head = `post-merge-check-failed:${failure.command}`;
  const judged = judgmentLine(failure);
  const how = `exited ${failure.exit} on the merge onto orca/${groupId} at ${old.slice(0, 12)}${judged}; orca/${groupId} did not move. `
    + `Fix the branch, then \`orca recovery retry --run ${runId}\` merges and checks again.`;
  const room = 2048 - head.length - how.length - 2;
  const tail = failure.tail === "" || room <= 0 ? "" : `\n${failure.tail.slice(-room)}`;
  return `${head}\n${how}${tail}`.slice(0, 2048);
}

/**
 * Multi-directory projects spec §8.1: produce every written directory's merge without swapping, journal the plan in one
 * transaction, then compare-and-swap each in registered order. The run's ledger lives only in the group primary's commit;
 * when the primary was not written, it is a ledger-only commit (E's algorithm) on the primary's tip. A conflict swaps
 * nothing and blocks by directory name (spec §8.2 names the directories an earlier round already landed).
 */
async function stepDMulti(deps: ExecutionDriverDeps, runId: string, run: DriverRun): Promise<boolean> {
  const { store } = deps, drive = run.drive!, groupId = run.groupId, dirs = drive.dirs;
  if (dirs === undefined || dirs.length === 0) { blockRun(deps, runId, "D", "multi-dir-writes-missing"); return true; }
  const multi = multiDirOf(readGroup(store, groupId));
  if (multi === null) throw new ControlError("multi-dir-invalid", `not-multi:${groupId}`);
  const primaryKey = multi.dirs[0]!.key;
  const primary = dirs.find((dir) => dir.key === primaryKey);
  let primaryRepo: string;
  try { primaryRepo = primary?.targetRepo ?? deps.resolveRepository(multiPrimaryRepoId(store, groupId)); }
  catch { blockRun(deps, runId, "D", "repository-path"); return true; }
  const ref = workBranchRef(groupId);
  const landedDirs: Record<string, string> = {};
  const produced: Array<{ key: string; repo: string; old: string; next: string; attempt: string | null }> = [];
  // The primary's ledger when it was not written: a ledger-only commit on its tip, produced before anything is swapped.
  // Replay recognises it by `.decisions/<runId>.jsonl` at the tip (only this run writes that file).
  if (primary === undefined) {
    const old = await revParse(primaryRepo, ref);
    const ledger = await produceMultiLedger(deps, run, primaryKey, primaryRepo, old);
    if (ledger?.kind === "already") landedDirs[primaryKey] = ledger.commit;
    else if (ledger?.kind === "produced") produced.push({ key: primaryKey, repo: primaryRepo, old, next: ledger.commit, attempt: null });
  }
  for (const [index, dir] of dirs.entries()) {
    const attempt = dir.attemptSha ?? null;
    if (attempt === null) continue;
    const old = await revParse(dir.targetRepo, ref);
    const found = await findLanding(dir.targetRepo, dir.base, old, runId, attempt);
    if (found !== null) { landedDirs[dir.key] = found; continue; }
    const merged = await produceMultiMerge(deps, run, index, { key: dir.key, targetRepo: dir.targetRepo, attemptSha: attempt, runRef: dir.runRef }, old, dir.key === primaryKey);
    if ("conflict" in merged) {
      const landed = Object.keys(landedDirs);
      const reason = `multi-dir-landing-conflict:${dir.key}:${merged.conflict.slice(0, 20).join(", ")}${landed.length === 0 ? "" : `; landed in: ${landed.join(", ")}`}`;
      blockRun(deps, runId, "D", reason.slice(0, 2048), { landingPlan: null, ...(landed.length === 0 ? {} : { landedDirs }) });
      return true;
    }
    produced.push({ key: dir.key, repo: dir.targetRepo, old, next: merged.next, attempt });
  }
  if (produced.length > 0 && !write(deps, () => {
    const current = readDriverRun(store, runId);
    if (current.state !== "collected" || current.drive === undefined) return false;
    current.drive = { ...current.drive, landingPlan: produced.map(({ key, old, next }) => ({ key, old, next })) };
    saveDriverRun(store, current);
    return true;
  })) return false;
  // Off-plan writes spec W3: the task's own contract is its first written directory's, so only that directory's range is
  // compared (landingOffPlanWrite); its attempt is in that repository (fetched by produceMultiMerge, or already landed).
  const first = dirs[0]!;
  const offPlan = await guardedOffPlan(store, run, first.targetRepo, first.base, first.attemptSha);
  // #720 (spec rev 2, S3): each directory's attempt pinned in its own repository before any swap (a ledger-only commit has none).
  for (const entry of produced) if (entry.attempt !== null) await pinLanding(entry.repo, runId, entry.attempt);
  for (const [index, entry] of produced.entries()) {
    await deps.beforeCas?.();
    // A moved tip ends the round; the next round finds the dirs already swapped and produces only the rest.
    if (!(await compareAndSwap(entry.repo, ref, entry.next, entry.old))) return false;
    landedDirs[entry.key] = entry.next;
    // The single-repository path's crash hook, after this run's first swap.
    if (index === 0) deps.crash?.("D-after-cas");
  }
  markLanded(deps, runId, landedDirs[primaryKey] ?? null, landedDirs, null, offPlan);
  return true;
}

type MultiDirEntry = { key: string; targetRepo: string; attemptSha: string; runRef?: { ref: string; sha: string } | null };

/** §8.1 step 2: the primary's ledger when it was not written, as a ledger-only commit on its work branch tip. */
async function produceMultiLedger(
  deps: ExecutionDriverDeps, run: DriverRun, key: string, repo: string, old: string,
): Promise<{ kind: "already"; commit: string } | { kind: "produced"; commit: string } | null> {
  const name = `${run.runId}.jsonl`, subject = `orca: decisions ${run.runId}`;
  if (await hasPath(repo, old, `.decisions/${name}`)) return { kind: "already", commit: await findLedgerCommit(repo, old, subject) };
  const landing = extraLandingPathOf(deps.roots, run.runId, key);
  await removeOwnPath(repo, deps.roots, landing);
  await git(repo, [...QUIET_GIT, "worktree", "add", "--detach", landing, old]);
  try {
    const { reported, evidence, at } = await runLedgerInputs(deps, run.runId);
    const criteria = await criteriaFlagOf(deps, run, repo, at);
    const { writtenIds, pending } = await writeRunLedger(join(landing, ".decisions"), {
      ledgerRun: run.runId, reported, codeAuthored: criteria === null ? [] : [criteria.decision], at, evidence, undo: landedUndoOf(deps.store, run),
    });
    // Before the swap: a death after it still has these for the landing's write (markLanded).
    stagePending(deps, run.runId, pending, null, criteria?.flag ?? null);
    if (writtenIds.length === 0) return null;
    await git(landing, [...QUIET_GIT, "add", "-f", join(".decisions", name)]);
    await git(landing, [...QUIET_GIT, ...ORCA_IDENTITY, "commit", "-m", subject]);
    return { kind: "produced", commit: await revParse(landing, "HEAD") };
  } finally {
    await removeOwnPath(repo, deps.roots, landing);
  }
}

/**
 * §8.1 step 2: one written directory's merge into the current tip of its work branch, in that directory's landing
 * worktree. Nothing is swapped here; a conflict answers its paths and leaves the worktree clean. The ledger is written
 * only into the primary's commit (spec §10).
 */
async function produceMultiMerge(
  deps: ExecutionDriverDeps, run: DriverRun, index: number, dir: MultiDirEntry, old: string, primaryDir: boolean,
): Promise<{ next: string } | { conflict: string[] }> {
  const runId = run.runId, drive = run.drive!;
  const attempt = dir.attemptSha;
  const landing = index === 0 ? landingPathOf(deps.roots, runId) : extraLandingPathOf(deps.roots, runId, dir.key);
  // C names each attempt's result repository by written position (`repo` for the first, `repos/<key>` for the rest) --
  // not by the group's registered primary, which need not be written at all.
  const source = index === 0 ? join(drive.sourceDir, "repo") : join(drive.sourceDir, "repos", dir.key);
  await removeOwnPath(dir.targetRepo, deps.roots, landing);
  await git(dir.targetRepo, [...QUIET_GIT, "worktree", "add", "--detach", landing, old]);
  try {
    // Change-sized runs §5.7 (P2): a pinned attempt is already in this directory's target, so the incoming ref is set there
    // directly; a v1 run fetches it from its result copy as before. The primary's pin is drive.runRef, an extra's its own.
    const pin = index === 0 ? drive.runRef : dir.runRef;
    if (pin != null && pin.sha === attempt) await git(landing, [...QUIET_GIT, "update-ref", incomingRefOf(runId), attempt]);
    else await git(landing, [...QUIET_GIT, "fetch", "--no-tags", source, `+${attempt}:${incomingRefOf(runId)}`]);
    try {
      await git(landing, [...QUIET_GIT, ...ORCA_IDENTITY, "merge", "--no-ff", "--no-commit", incomingRefOf(runId)]);
    } catch {
      const conflicted = (await git(landing, [...QUIET_GIT, "diff", "--name-only", "--diff-filter=U"])).trim().split("\n").filter((path) => path.length > 0);
      await git(landing, [...QUIET_GIT, "merge", "--abort"]).catch(() => undefined);
      return { conflict: conflicted };
    }
    let pending: PendingEntry[] = [];
    let criteria: { decision: DecisionEvent; flag: CriteriaFlag } | null = null;
    if (primaryDir) {
      const { reported, evidence, at } = await runLedgerInputs(deps, runId);
      criteria = await criteriaFlagOf(deps, run, landing, at);
      const ledger = await writeRunLedger(join(landing, ".decisions"), {
        ledgerRun: runId, reported, codeAuthored: criteria === null ? [] : [criteria.decision], at, evidence, undo: landedUndoOf(deps.store, run),
      });
      pending = ledger.pending;
      if (ledger.writtenIds.length > 0) await git(landing, [...QUIET_GIT, "add", "-f", join(".decisions", `${runId}.jsonl`)]);
    }
    const tree = (await git(landing, [...QUIET_GIT, "write-tree"])).trim();
    const next = await landingCommit(landing, tree, old, landingMessageOf(deps.store, run, "land", attempt));
    // Before the swap: a death after it still has these for the landing's write.
    if (primaryDir) stagePending(deps, runId, pending, null, criteria?.flag ?? null);
    return { next };
  } finally {
    await removeOwnPath(dir.targetRepo, deps.roots, landing);
  }
}

/**
 * spec §5.3(2), deviation D11: the other side is a run of this group that landed after this run's
 * base and whose own change (what its landing changed: landed^1..landed, #720) touches a conflicted
 * path. Exactly one, or the reconciliation would carry a side this driver picked.
 *
 * Handoff delivery spec §5.2 N1 (controller decision, 2026-09-25): every such task, sorted by task id, so
 * the reconciliation carries all of them and none is picked. None is still an escalation: the conflict
 * then comes from a commit no run of this group landed.
 */
export async function otherSideOfWeb(store: ControlStore, targetRepo: string, run: DriverRun, conflictedPaths: readonly string[]): Promise<{ taskIds: string[] } | { escalate: string }> {
  const conflicted = new Set(conflictedPaths);
  const touched = new Set<string>();
  for (const row of store.db.prepare("SELECT body FROM runs WHERE group_id=? ORDER BY id").all(run.groupId)) {
    const other = JSON.parse(String(row.body)) as DriverRun;
    const landed = other.drive?.landedCommit;
    if (other.runId === run.runId || other.taskId === null || landed == null || other.drive?.base == null) continue;
    try {
      await git(targetRepo, [...QUIET_GIT, "merge-base", "--is-ancestor", landed, run.drive!.base!]);
      continue;
    } catch (error) {
      // Exit 1 is git's "not an ancestor": landed after this run's base, a candidate. Anything else
      // (128: a missing object, a broken repository) is an error, not an answer (fix round 1, m7).
      if ((error as { code?: unknown }).code !== 1) throw error;
    }
    // #720 (spec rev 2, S2): what that landing changed on the branch -- its first parent to it, the same for a merge and for
    // a squashed commit -- so a reconciliation needs only the branch's own objects, never a retained attempt.
    const changed = await netChangeSet(targetRepo, `${landed}^1`, landed);
    if (changed.some((path) => conflicted.has(path))) touched.add(other.taskId);
  }
  return touched.size === 0 ? { escalate: "0" } : { taskIds: [...touched].sort() };
}

/** spec §5.3(5), deviation D12: a read-only check, not a reservation (registered as a known gap). */
export function reconcileAffordable(store: ControlStore, groupId: string, tokenBudget: number): boolean {
  const group = readGroup(store, groupId);
  const available=budgetBalance(group.limit, group.used, group.reserved).reserve.tokens;
  return (available===null||available>=tokenBudget)&&claimCapBlocking(store,groupId,tokenBudget,store.now())===null;
}

/**
 * Tester follow-up H (Part B gap): whether a reconciliation can be funded now (`funded`), once the group's running task
 * runs end and give back their unused ceilings (`wait`), or not at all (`short`: blocked `reconcile-budget`, as before).
 * In an expectation-model group the running ceilings may hold the whole remainder; waiting -- with no raise and no new
 * claim taking what they give back -- funds the reconciliation without lending it tokens the cap does not have. A group
 * created before the release answers as reconcileAffordable did. The reserve it reads is the one the driver's pass
 * re-derived (refreshCeilingReserves) or a booking synced.
 */
export function reconcileFunding(store: ControlStore, groupId: string, tokenBudget: number): "funded" | "wait" | "short" {
  if (!expectationModelApplies(readGroup(store, groupId))) return reconcileAffordable(store, groupId, tokenBudget) ? "funded" : "short";
  if (reconcileAffordable(store, groupId, tokenBudget)) return "funded";
  if (claimCapBlocking(store, groupId, tokenBudget, store.now()) !== null) return "short";
  const group = readGroup(store, groupId);
  const available = budgetBalance(group.limit, group.used, group.reserved).reserve.tokens ?? 0;
  return available + workingCeilingOutstanding(store, groupId) >= tokenBudget ? "wait" : "short";
}

/**
 * spec §5.3(1)-(5): re-create the conflict in a clone of the target (its `origin` is the target, which
 * `materialiseConflict` fetches from), name the other side, synthesize a contract carrying both sides,
 * and check the group can afford it -- all before anything is spent.
 */
async function beginReconcile(deps: ExecutionDriverDeps, runId: string, targetRepo: string, old: string): Promise<boolean> {
  const { store, roots } = deps;
  const run = readDriverRun(store, runId);
  const copy = conflictPathOf(roots, runId);
  await removeOwnPath(targetRepo, roots, copy);
  await git(roots.workspacesRoot, [...QUIET_GIT, "clone", "--local", "--no-checkout", targetRepo, copy]);
  const conflict = await materialiseConflict(copy, old, incomingRefOf(runId));
  await pinConflictCommit(copy, runId, conflict.conflictCommit);
  const other = await otherSideOfWeb(store, targetRepo, run, conflict.conflictedPaths);
  if ("escalate" in other) { blockRun(deps, runId, "D", `reconcile-other-side:${other.escalate}`); return true; }
  const others = other.taskIds;
  const contracts = new Map<string, unknown>(
    [run.taskId!, ...others].map((taskId) => [taskId, readConfirmedTaskExecution(store, run.groupId, taskId).contract]),
  );
  const runsDir = privateDirectory(reconcileRunsDirOf(roots, runId));
  // A reconciliation reset by a moved tip left its terminal loop state here; a new one must not collect
  // it. Measured (handoff delivery Task 6): it did, and landed a tree built on the old tip.
  await rm(join(runsDir, `reconcile-${runId}`), { recursive: true, force: true });
  const side = (taskId: string): PlanTask => ({ taskId, contract: "", dependsOn: [] });
  const synthesized = await synthesizeReconcileContractOf(side(run.taskId!), others.map(side), contracts, runsDir, conflict);
  if ("escalate" in synthesized) { blockRun(deps, runId, "D", `reconcile-contract:${synthesized.escalate}`); return true; }
  const tokenBudget = (JSON.parse(await readFile(synthesized.path, "utf8")) as { executionPolicy: { tokenBudget: number } }).executionPolicy.tokenBudget;
  // Follow-up H: a reconciliation that can be funded once running ceilings come back is begun, and waits in R to spawn.
  if (write(deps, () => reconcileFunding(store, run.groupId, tokenBudget)) === "short") { blockRun(deps, runId, "D", "reconcile-budget"); return true; }
  const record: ReconcileRecord = {
    copyPath: copy, old, conflictCommit: conflict.conflictCommit, conflictedPaths: conflict.conflictedPaths, otherTaskId: others[0]!, otherTaskIds: others,
    reconcileRunId: `reconcile-${runId}`, runsDir, contractPath: synthesized.path, tokenBudget, spawning: false, pid: null, outcome: null, attemptSha: null,
    // Handoff delivery spec §11 I7, §13.2 I-6: the spawn key is monotonic per run. A moved-tip reset clears
    // this record, so it resumes from the spawns already booked instead of from 0 (a booked key collides).
    // Controller ruling D-SPAWNKEY (2026-09-25): MAX of the booked spawn numbers, not a row count -- a spawn
    // whose process died unbooked would make a count collide with a booked key.
    spawnSeq: Number(store.db.prepare("SELECT COALESCE(MAX(CAST(substr(id, ?) AS INTEGER)), 0) AS n FROM outbox WHERE id LIKE ?")
      .get(`reconcile-usage:${runId}:spawn-`.length + 1, `reconcile-usage:${runId}:spawn-%`)!.n),
    // Control run decisions plan Task 6: the reconcile decision names the blocks; only where they are is kept.
    conflictBlocks: conflict.blocks.map(({ path, startLine, endLine }) => ({ path, startLine, endLine })),
  };
  return write(deps, () => {
    const current = readDriverRun(store, runId);
    if (current.state !== "collected") return false;
    current.state = "reconciling";
    current.drive = { ...current.drive!, reconcile: record };
    saveDriverRun(store, current);
    return true;
  });
}

export type ReconcileAction = "collect" | "wait" | "orphan" | "spawn";

/**
 * spec §5.3(6), deviation D17. A terminal loop state is collected; a recorded live process is waited
 * on; a spawn that was begun but whose process id never got recorded may still be running somewhere,
 * so it is blocked rather than run twice; anything else is (re)spawned.
 *
 * Final review I4: `collected` says the terminal loop state on disk was already collected and refused
 * (its outcome is recorded) -- a person's retry then means run it again, so it is discarded and respawned.
 */
export function reconcileNextAction(input: { loopStatus: string | null; spawning: boolean; pid: number | null; alive: boolean; collected?: boolean }): ReconcileAction {
  if (input.loopStatus !== null && TERMINAL_OUTCOMES.includes(input.loopStatus)) {
    if (input.collected !== true) return "collect";
    return input.pid !== null && input.alive ? "wait" : "spawn";
  }
  if (input.pid !== null && input.alive) return "wait";
  if (input.spawning && input.pid === null) return "orphan";
  return "spawn";
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export function readLoopState(loopDir: string): { status: string | null; tokenBudgetRemaining: number | null } {
  const path = join(loopDir, "loop-state.json");
  if (!existsSync(path)) return { status: null, tokenBudgetRemaining: null };
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as { status?: unknown; budgetSnapshot?: { tokenBudgetRemaining?: unknown } };
    const remaining = state.budgetSnapshot?.tokenBudgetRemaining;
    return { status: typeof state.status === "string" ? state.status : null, tokenBudgetRemaining: typeof remaining === "number" ? remaining : null };
  } catch { return { status: null, tokenBudgetRemaining: null }; }
}

/** Control run decisions plan Task 6: the whole loop state, for what the reconciling agent reported; null if unreadable. */
export function readLoopStateRaw(loopDir: string): unknown {
  try { return JSON.parse(readFileSync(join(loopDir, "loop-state.json"), "utf8")) as unknown; }
  catch { return null; }
}

/**
 * spec §5.3(5), deviation D18: `ccloop run` reports no usage events, so the reconciliation's token
 * spend is read off its loop state and booked on the group once per spawn, whatever the spawn ended
 * as (spec §5.3(5); fix round 1, I1), keeping the Web ledger mirror in step. `spawnKey` names the
 * spawn by its persisted sequence number (final review I4), so a retry never books one twice and a new
 * spawn is always booked.
 */
export function recordReconcileUsage(deps: ExecutionDriverDeps, groupId: string, runId: string, spawnKey: string, tokens: number): void {
  write(deps, () => {
    const id = `reconcile-usage:${runId}:${spawnKey}`;
    if (deps.store.db.prepare("SELECT id FROM outbox WHERE id=?").get(id)) return;
    const group = readGroup(deps.store, groupId);
    group.used = add(group.used, { tokens, activeMs: 0, attempts: 1, sessions: 1 });
    bookReconcileUsage(deps.store, { runId, groupId, groupBody: group as unknown as Record<string, unknown>, tokens, appliedAt: deps.now?.().getTime() ?? Date.now(), basis: "reconcile" });
    syncWebBudget(deps.store, group, readRun(deps.store, runId));
    group.budgetVersion += 1;
    saveGroup(deps.store, group);
    deps.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'reconcile-usage',?,1)")
      .run(id, canonicalBytes({ groupId, runId, spawnKey, tokens }).toString("utf8"));
  });
}

/**
 * Group dead ends spec 2026-12-23 D5: `ccloop run --agents` is not a control call, so it never reaches the port's answer to
 * `agent-version-drift` (ccloopPort.ts: re-probe, record the installed version, ask once more), and an agent CLI that
 * updated itself refused every resolution until a person refreshed the table. So the port is asked about the frozen
 * selection first. Its failure decides nothing: `ccloop run` gives the authoritative refusal. Callers ask BEFORE the write
 * that marks the spawn -- a process that dies during the probe would otherwise leave a spawn nobody can account for.
 */
export async function resolveFrozenAgent(deps: Pick<ExecutionDriverDeps, "store" | "router">, groupId: string, selection: AgentSelection): Promise<void> {
  try {
    const worker = readFrozenSnapshot(deps.store, groupId).profiles.worker;
    await deps.router.resolve("task", worker.profileId, worker.profileHash).port.resolveAgent(selection);
  } catch { /* ccloop run answers */ }
}

/**
 * R (spec §5.3(6)-(7)). The reconciliation `ccloop run` is never awaited inside a round: it runs in
 * the background and every round looks at its loop state. Its process id is recorded as soon as it
 * exists, so a restarted driver waits on it instead of starting a second one.
 */
export async function stepR(deps: ExecutionDriverDeps, runId: string, context: DriverContext): Promise<boolean> {
  const { store } = deps;
  if (context.reconciling.has(runId)) return false;
  const run = readDriverRun(store, runId);
  const record = run.drive?.reconcile;
  if (run.state !== "reconciling" || record == null) return false;
  const workdir = join(record.runsDir, record.reconcileRunId);
  const loop = readLoopState(loopDirOf(workdir, record.reconcileRunId));
  const action = reconcileNextAction({
    loopStatus: loop.status, spawning: record.spawning, pid: record.pid, alive: record.pid !== null && processAlive(record.pid), collected: record.outcome !== null,
  });
  if (action === "wait") return false;
  if (action === "orphan") { blockRun(deps, runId, "R", "reconcile-orphan-unknown"); return true; }
  if (action === "collect") return finishReconcile(deps, runId, record, loop, await latestAttemptSha(cloneDirOf(workdir), record.reconcileRunId));
  if (context.stopped || deps.admissionGate?.draining) return false;
  // Agent selection spec §6.1, §4.9 (plan T12, P9): a reconciliation runs with the GROUP's reconcile slot, frozen at
  // confirm (plan T11) -- never the conflicted run's own worker selection. Spec §6.4 step 4 (P14, wave 3 ruling I-2):
  // it is read through the confirmed snapshot's authority, which also proves the group record still agrees; a group
  // with no such slot, or one whose record has moved away from the snapshot, is refused here rather than run with
  // some other selection.
  let reconcileSlot: FrozenSlot;
  try { reconcileSlot = readConfirmedReconcileSlot(store, run.groupId); }
  catch (error) {
    if (!(error instanceof ControlError)) throw error;
    blockRun(deps, runId, "R", "reconcile-agent-unfrozen");
    return true;
  }
  let targetRepo: string;
  try { targetRepo = deps.resolveRepository(groupRepoId(store, run.groupId)); }
  catch { blockRun(deps, runId, "R", "repository-path"); return true; }
  // Asked only when the spawn can be funded now: one that waits for funds comes back here every round.
  if (reconcileFunding(store, run.groupId, record.tokenBudget) === "funded") {
    await resolveFrozenAgent(deps, run.groupId, reconcileSlot.selection);
    if (context.stopped || deps.admissionGate?.draining) return false;
  }
  await rm(workdir, { recursive: true, force: true });
  const tip = await revParse(targetRepo, workBranchRef(run.groupId));
  // Follow-up H: funded in the write that marks the spawn, so nothing claimed or raised in between is counted twice; in an
  // expectation-model group the marked spawn is held in the group's reserve until its spend is booked. A reconciliation
  // the running ceilings hold the funds for waits, marked so claims leave its budget aside (reconcileWaitTokens).
  const funding = write(deps, () => {
    const current = readDriverRun(store, runId);
    // Group dead ends spec 2026-12-23 D7: a person's retry puts a run blocked at R straight back here, past step D's
    // one-at-a-time gate (N2), and its conflict may have been built on a tip that has moved since. Either way it goes
    // back to D, which queues it and builds the conflict again, instead of paying for a resolution that cannot land.
    if (tip !== record.old || groupHasReconcilingRun(store, run.groupId, runId)) {
      current.state = "collected";
      current.drive = { ...current.drive!, reconcile: null };
      saveDriverRun(store, current);
      return { answer: "requeued" as const, moved: true };
    }
    const answer = reconcileFunding(store, run.groupId, record.tokenBudget);
    const { fundingWait, ...rest } = current.drive!.reconcile!;
    if (answer === "wait") {
      if (fundingWait !== undefined) return { answer, moved: false };
      current.drive = { ...current.drive!, reconcile: { ...rest, fundingWait: record.tokenBudget } };
      saveDriverRun(store, current);
      return { answer, moved: true };
    }
    if (answer === "short") return { answer, moved: false };
    current.drive = { ...current.drive!, reconcile: { ...rest, spawning: true, pid: null, outcome: null, attemptSha: null, spawnSeq: (record.spawnSeq ?? 0) + 1 } };
    saveDriverRun(store, current);
    freshCeilingReserve(store, run.groupId);
    return { answer, moved: true };
  });
  if (funding.answer === "short") { blockRun(deps, runId, "R", "reconcile-budget"); return true; }
  if (funding.answer !== "funded") return funding.moved;
  const setRecord = (patch: Partial<ReconcileRecord>): void => write(deps, () => {
    const current = readDriverRun(store, runId);
    current.drive = { ...current.drive!, reconcile: { ...current.drive!.reconcile!, ...patch } };
    saveDriverRun(store, current);
  });
  const plan: PlanFile = { targetRepo: record.copyPath, ccloopBin: deps.ccloopBin, runsDir: record.runsDir, workBranch: `orca/${run.groupId}`, policy: "local-merge", ledgerMode: "out-of-repo", tasks: [] };
  const task: PlanTask = { taskId: record.reconcileRunId, contract: record.contractPath, dependsOn: [] };
  const running = runTask(plan, task, record.conflictCommit, record.reconcileRunId, {
    // Agent selection spec §4.9: ccloop materializes this selection against the table and refuses to run when the
    // hash or the installed version no longer matches.
    agentsTable: deps.agentsTablePath, agentSelection: { selection: reconcileSlot.selection, configHash: reconcileSlot.configHash },
    // Final review I3: its own process group, output in files inside its runs dir, unref'd -- the panel
    // closing (or a Ctrl-C to its process group) does not end it, and a restarted driver waits on its pid.
    detachedLogDir: workdir, dispatchedPersonDir: deps.dispatchedPersonDir,
    // Recorded even after stop(): the child is ours, and a restart can only wait on a pid it can read
    // (fix round 1, m2). A refused write (a draining panel) is logged; the restart then sees an orphan.
    onSpawn: (pid) => {
      try { setRecord({ pid }); }
      catch (error) { process.stderr.write(`orca-driver: ${runId}: reconciliation pid ${pid} not recorded: ${describeError(error)}\n`); }
    },
  }).then(
    () => undefined,
    (error: unknown) => {
      // Controller ruling P7: only a run still reconciling is blocked from here, never one moved on since.
      // Plan T6 ruling: a refusal (`ccloop run --agents` exit 1 naming a code) is blocked under ccloop's own code. An
      // exit 1 that names none is not known to be a refusal and stays a spawn failure with the stderr head (fix round 1).
      const reason = error instanceof AgentsRunRefused && error.refusal !== null ? `reconcile-refused:${error.refusal}` : `reconcile-spawn:${describeError(error)}`;
      if (!context.stopped && readDriverRun(store, runId).state === "reconciling") blockRun(deps, runId, "R", reason);
    },
  ).catch(() => undefined).finally(() => { context.reconciling.delete(runId); });
  context.reconciling.set(runId, running);
  return true;
}

/** spec §5.3(7): markers are refused by code; the reconciled tree becomes an ordinary merge, landed by CAS. */
async function finishReconcile(
  deps: ExecutionDriverDeps, runId: string, record: ReconcileRecord,
  loop: { status: string | null; tokenBudgetRemaining: number | null }, attemptSha: string | null,
): Promise<boolean> {
  const { store } = deps;
  const run = readDriverRun(store, runId);
  const outcomePatch = { reconcile: { ...record, outcome: loop.status } };
  // Booked before any refusal: a failed or marker-leaving reconciliation spent its tokens too (fix
  // round 1, I1). No `tokenBudgetRemaining` means the spend is unknown, so the whole budget is booked (m4).
  const spent = loop.tokenBudgetRemaining === null ? record.tokenBudget : Math.max(0, record.tokenBudget - loop.tokenBudgetRemaining);
  recordReconcileUsage(deps, run.groupId, runId, `spawn-${record.spawnSeq ?? 0}`, spent);
  if (loop.status !== "succeeded" || attemptSha === null) { blockRun(deps, runId, "R", `reconcile-terminal:${loop.status}`, outcomePatch); return true; }
  const workdir = join(record.runsDir, record.reconcileRunId);
  await git(record.copyPath, [...QUIET_GIT, "fetch", "--no-tags", cloneDirOf(workdir), `+${attemptSha}:refs/orca/reconciled/${runId}`]);
  const remaining = await markersRemaining(record.copyPath, attemptSha, record.conflictedPaths);
  if (remaining.length > 0) { blockRun(deps, runId, "R", `markers-remaining:${remaining.join(",")}`, outcomePatch); return true; }
  let targetRepo: string;
  try { targetRepo = deps.resolveRepository(groupRepoId(store, run.groupId)); }
  catch { blockRun(deps, runId, "R", "repository-path"); return true; }
  let tree = (await git(record.copyPath, [...QUIET_GIT, "rev-parse", `${attemptSha}^{tree}`])).trim();
  // Kanban spec 2026-10-20 §3.5: the reconciliation's own decision (what each side changed, how they were merged) is
  // flagged for the person when the landing is recorded -- the conflict was resolved without them, they learn of it.
  let reconcileFlag: { decisionId: string; reason: string; evidence: string[] } | null = null;
  let criteria: Awaited<ReturnType<typeof criteriaFlagOf>> = null;
  let ledgerDir: string | null = null;
  try {
    const { reported, evidence, at } = await runLedgerInputs(deps, runId);
    // Protect-acceptance-criteria spec §7: what lands here is the tip..reconciled change (the run's own work and how the
    // conflict was resolved), so it goes through the same detection as a plain landing.
    criteria = await criteriaFlagOf(deps, run, record.copyPath, at, { base: record.old, attempt: attemptSha });
    const reconcileEvidence = runEvidence(record.reconcileRunId, attemptSha, await ccloopEvidenceString(deps.ccloopBin));
    const otherTaskIds = record.otherTaskIds ?? [record.otherTaskId];
    const blocks = record.conflictBlocks;
    // A record written before conflictBlocks existed: no template rather than a false "0 block(s)" line.
    if (blocks === undefined) process.stderr.write(`orca-driver: ${runId}: reconcile decision skipped: record predates conflictBlocks\n`);
    const codeAuthored = blocks === undefined ? [] : [{
      ...reconcileDecision(record.reconcileRunId, 1, run.taskId!, otherTaskIds, {
        conflictedPaths: record.conflictedPaths, conflictCommit: record.conflictCommit, copyPath: record.copyPath, wTip: record.old, blocks,
      }, `orca/${run.groupId}`, at),
      evidence: reconcileEvidence,
    }];
    if (codeAuthored.length > 0) {
      reconcileFlag = {
        decisionId: codeAuthored[0]!.id,
        reason: `landed by merging a conflict with ${otherTaskIds.join(", ")} in ${record.conflictedPaths.join(", ")}`.slice(0, 2048),
        evidence: [`reconcile ${record.reconcileRunId}`, `attempt ${attemptSha}`, ...record.conflictedPaths.slice(0, 30)],
      };
    }
    const reconcilerReported = reportedDecisionsOf(readLoopStateRaw(loopDirOf(workdir, record.reconcileRunId)));
    // The reconciliation lands inside this run's commit, so its decisions are undone with it.
    const undo = landedUndoOf(store, run);
    let pending: PendingEntry[];
    let flowDecisions: DecisionEvent[] | undefined;
    let closing: Awaited<ReturnType<typeof debugClosingOf>> = null;
    if (isDirFlowGroup(store, run.groupId)) {
      // Dir-requirements spec §10.1: a dir flow group commits no `.decisions/` -- the reconciled tree is what copy-back
      // puts into the folder. Its rows go to `flow_decisions` in the landing's write, like D and E.
      const own = runLedgerEvents({ ledgerRun: runId, reported, codeAuthored: criteria === null ? [] : [criteria.decision], at, evidence, undo });
      const reconciler = runLedgerEvents({ ledgerRun: record.reconcileRunId, reported: reconcilerReported, codeAuthored, at, evidence: reconcileEvidence, undo });
      pending = [...own.pending, ...reconciler.pending];
      flowDecisions = flowDecisionsWritten(store, run.groupId, runId) ? [] : [...own.events, ...reconciler.events];
    } else {
      // Control run decisions plan Task 6: the merge holds the run's own ledger and the reconciliation's, written onto
      // the reconciled tree's `.decisions/` through a temporary index (ledgerTree.ts); the refused entries of both are staged.
      ledgerDir = await mkdtemp(join(record.runsDir, "ledger-"));
      await exportLedgerDir(record.copyPath, tree, ledgerDir);
      const own = await writeRunLedger(ledgerDir, { ledgerRun: runId, reported, codeAuthored: criteria === null ? [] : [criteria.decision], at, evidence, undo });
      const reconciler = await writeRunLedger(ledgerDir, { ledgerRun: record.reconcileRunId, reported: reconcilerReported, codeAuthored, at, evidence: reconcileEvidence, undo });
      // Debug task plan Task 9: a debug run's closing rows join the same tree (its integration target is read in targetRepo).
      closing = await debugClosingOf(deps, run, targetRepo, ledgerDir, record.old);
      const names = [
        ...(own.writtenIds.length > 0 ? [`${runId}.jsonl`] : []),
        ...(reconciler.writtenIds.length > 0 ? [`${record.reconcileRunId}.jsonl`] : []),
        ...(closing?.written != null ? [closing.written] : []),
      ];
      if (names.length > 0) tree = await treeWithLedgerFiles(record.copyPath, tree, ledgerDir, names);
      pending = [...own.pending, ...reconciler.pending];
    }
    // By replacement, before the swap: a D attempt that staged items and then conflicted left them stale on the run.
    stagePending(deps, runId, pending, closing?.record ?? null, criteria?.flag ?? null, flowDecisions);
  } finally {
    if (ledgerDir !== null) await rm(ledgerDir, { recursive: true, force: true });
  }
  // #720: the reconciled tree lands as one commit on the tip the conflict was taken at; it names the run's own attempt.
  const merged = await landingCommit(record.copyPath, tree, record.old,
    landingMessageOf(deps.store, run, "land", run.drive!.attemptSha!, ` (reconciled with ${(record.otherTaskIds ?? [record.otherTaskId]).join(", ")})`));
  await git(record.copyPath, [...QUIET_GIT, "update-ref", `refs/orca/merged/${runId}`, merged]);
  // Off-plan writes spec W3: the run's own attempt against its base (not the reconciliation's), reachable in targetRepo
  // through the incoming ref D fetched before the conflict.
  const offPlan = await guardedOffPlan(store, run, targetRepo, run.drive!.base, run.drive!.attemptSha);
  // #720 (spec rev 2, S3): the attempt's objects are in targetRepo (D fetched the incoming ref before the conflict).
  await pinLanding(targetRepo, runId, run.drive!.attemptSha!);
  const landed = await landOnTip(deps, targetRepo, runId, run.groupId, record.old, async (landing) => {
    // A bare sha is fetchable because refs/orca/merged/<runId> advertises it in the copy.
    await git(landing, [...QUIET_GIT, "fetch", "--no-tags", record.copyPath, merged]);
    return merged;
  });
  const swapped = landed.kind === "swapped";
  return write(deps, () => {
    const current = readDriverRun(store, runId);
    if (current.state !== "reconciling") return false;
    if (!swapped) {
      // The tip moved while the reconciliation ran, so its merge has a stale first parent: land again. Only a
      // moved tip gets here; a swap that failed otherwise threw and blocks the run at R (final review I2).
      current.state = "collected";
      current.drive = { ...current.drive!, reconcile: null };
    } else {
      current.state = "landed";
      landedWithPending(store, current);
      if (offPlan !== null) recordOffPlanWrite(store, current.groupId, offPlan);
      // Dir-requirements spec §6.5: a dir group's landed tip, in the write that records the move.
      recordLandedTip(store, current.groupId, merged);
      if (reconcileFlag !== null) {
        flagDecision(store, { ...reconcileFlag, groupId: current.groupId, runId, source: "reconcile", by: ORCHESTRATION_ACTOR, at: new Date(store.now()).toISOString() });
      }
      current.drive = { ...current.drive!, landedCommit: merged, reconcile: { ...current.drive!.reconcile!, outcome: loop.status, attemptSha } };
      recordHistoryBinding(store, current.groupId, current.taskId, runId, merged, current.drive.historySource);
    }
    saveDriverRun(store, current);
    return true;
  });
}
