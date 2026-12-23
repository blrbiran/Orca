import { ZodError } from "zod";
import { asPerson } from "./asPerson.js";
import { memoized, withReadScope } from "./readScope.js";
import { budgetAmountSchema } from "./schema.js";
import { remainingBudget, type BudgetAmount } from "./tokenPolicy.js";
import { isDirGroup } from "./dirGroup.js";
import { isMultiGroup } from "./multiGroup.js";
import { isFlowChildGroup } from "../flow/groups.js";
import { recordActivity } from "./activity.js";
import { syncWebBudget } from "./budget.js";
import type { ExecutionReport } from "./executionPort.js";
import { groupHeadroom, pauseLineOf, pauseStateOf, syncCeilingReserve } from "./liveCeiling.js";
import { readGroup, readWork, saveGroup, saveWork } from "./queries.js";
import type { ControlStore } from "./store.js";
import type { AdmissionGate } from "./admissionGate.js";
import { applyWebCommand } from "./commandLedger.js";
import { commandPrincipalFor } from "./commandClient.js";
import { ControlError } from "./errors.js";
import { PAUSE_LINE_MULTIPLE, pauseLineFor, taskExpectation } from "./expectationModel.js";
import { refuseClarifying } from "./requirementRecords.js";
import { commandSuccess, readStopIntent } from "./stopIntent.js";
import { continueRestartsFresh, USAGE_PAUSE_FRESH_START } from "./driveRecord.js";
import { CONTINUATION_MIN_TOKENS, exhaustedDimensions, groupCeilingPredecessor, groupForecast, hasOptionalTaskPolicy, hasTokenPolicy, inheritedWorkUsage, jointFunding, workLineage } from "./fundedAllowance.js";
import { expectationModelApplies } from "./expectationModel.js";
import { allWork } from "./queries.js";
import { reconcileWaitTokens } from "./liveCeiling.js";
import { retryFundingOf } from "./retryFunding.js";
import { costReferenceOf } from "./estimateHistory.js";
import { topUpSum, withTopUp } from "./workTopUp.js";
import type { CommandErrorBodyV1, CommandSuccessV1, ContinuationFundingWaitV1, RawAuthorityCommandV1 } from "./webProtocol.js";
import { archivedMarkOf } from "./archivedMark.js";

/**
 * Tester follow-up G spec §2.1 / §2.5 (plan Part B, O4, D3): what a run ccloop stopped at its live ceiling becomes. The run
 * is settled recoverable with its work (the caller committed its partial candidate), and its task continues from that
 * checkpoint on its next claim -- the allowance path's mechanism (`allowancePredecessorRunId`), so a continuation keeps
 * the stopped run's work:
 * - cause `group`: the task is parked (`groupCapStop`) and the funding calculation decides at once, and again on every
 *   driver pass and set-limit, whether it continues (reconcileParkedWork, spec 2026-12-18 D3) -- a continuation is never
 *   claimed with less than CONTINUATION_MIN_TOKENS (AUTO_CONTINUE_MIN_TOKENS), and a person is asked only when nothing
 *   in the group can return budget (groupCapWait);
 * - cause `pause-line`: the task waits as `usagePause` for a person or an orchestrating agent to continue or stop it.
 * A `task-cap` stop (a person's hard cap) is not routed here: it ends exhausted as today, with no pause line (§10.3).
 */
export const AUTO_CONTINUE_MIN_TOKENS = CONTINUATION_MIN_TOKENS;
export type CeilingStop = NonNullable<ExecutionReport["liveCeilingStop"]>;
export type CeilingStopOutcome = "auto-continued" | "group-cap-reached" | "usage-paused";

/** Every work token the task's runs have used (all of them are settled when this is read). */
export function taskWorkTokens(store: ControlStore, groupId: string, workItemId: string): number {
  let tokens = 0;
  for (const row of store.db.prepare("SELECT body FROM runs WHERE group_id=? AND work_item_id=?").all(groupId, workItemId)) {
    tokens += (JSON.parse(String(row.body)) as { cumulative?: { work?: { tokens?: number } } }).cumulative?.work?.tokens ?? 0;
  }
  return tokens;
}

/** One decimal: 3.24 -> 3.2. */
export const ratioOf = (used: number, expected: number): number => Math.round((used / expected) * 10) / 10;

/** Call inside the settle transaction, after the stopped run is settled recoverable and inactive. */
export function classifyCeilingStop(store: ControlStore, run: { runId: string; groupId: string; workItemId: string; taskId: string | null }, stop: CeilingStop, at: number): CeilingStopOutcome {
  const group = readGroup(store, run.groupId);
  // The stopped run's outstanding ceiling goes back to the group first, so the headroom read below is the real one.
  syncCeilingReserve(store, group);
  syncWebBudget(store, group, null);
  saveGroup(store, group);
  const work = readWork(store, run.groupId, run.workItemId) as unknown as Record<string, unknown> & { status: string };
  work.allowancePredecessorRunId = run.runId;
  work.fundingReleased = true;
  const stopped = group.stopped || store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(run.groupId) !== undefined;
  let outcome: CeilingStopOutcome;
  if (stop.cause === "pause-line") {
    const line = pauseLineOf(store, group, work as never);
    const usedTokens = taskWorkTokens(store, run.groupId, run.workItemId);
    const expectationTokens = line?.expectationTokens ?? null;
    work.status = "blocked";
    work.usagePause = { line: line?.line ?? stop.tokens, multiple: line?.multiple ?? 1, usedTokens, expectationTokens, runId: run.runId, at };
    recordActivity(store, { groupId: run.groupId, taskId: run.taskId, runId: run.runId, kind: "usage-paused",
      body: { usedTokens, expectationTokens, ratio: expectationTokens === null ? null : ratioOf(usedTokens, expectationTokens), line: line?.line ?? stop.tokens, phase: stop.phase, at: stop.at } });
    outcome = "usage-paused";
  } else {
    // Spec 2026-12-18 D3: parked first, always; whether it continues is the funding calculation's call (reconcileParkedWork,
    // the same rule every driver pass and set-limit apply) -- no separate headroom shortcut here.
    work.status = "blocked"; work.groupCapStop = { runId: run.runId, at, observedTokens: stop.observedTokens };
    saveWork(store, run.groupId, work as never);
    const autoContinued = !stopped && reconcileParkedWork(store, at, run.groupId).revived.includes(run.workItemId);
    recordActivity(store, { groupId: run.groupId, taskId: run.taskId, runId: run.runId, kind: "group-cap-reached",
      body: { observedTokens: stop.observedTokens, ceilingTokens: stop.tokens, headroomTokens: groupHeadroom(group), autoContinued, phase: stop.phase, at: stop.at } });
    outcome = autoContinued ? "auto-continued" : "group-cap-reached";
    const after = readGroup(store, run.groupId);
    if (!after.stopped && (after as { status?: string }).status !== "blocked") { (after as { status?: string }).status = "running"; saveGroup(store, after); }
    return outcome;
  }
  saveWork(store, run.groupId, work as never);
  const after = readGroup(store, run.groupId);
  if (!after.stopped && (after as { status?: string }).status !== "blocked") { (after as { status?: string }).status = "running"; saveGroup(store, after); }
  return outcome;
}

/**
 * Tester #478 (short term): a run settled by a live-ceiling stop whose task still waits on it -- at the group cap
 * (`groupCapStop`) or at its pause line (`usagePause`) -- is neither retried nor resumed; the wait has its own way on.
 * `task retry` used to refuse it as `run-state:settled-recoverable` and `recovery retry` did nothing; both now refuse with
 * this detail, which names the stop and that way on: a top-up (set-limit by the tokens the run used, which continues every
 * task at the group cap, webService setLimit) or a decision. The ceiling semantics are untouched. Null otherwise.
 */
type CeilingStopRun = { runId: string; workItemId: string; state: string; liveCeilingStop?: unknown };
function ceilingGrantDeficit(store: ControlStore, groupId: string, run: CeilingStopRun) {
  if (run.state !== "settled-recoverable" || run.liveCeilingStop === undefined) return [];
  const work = readWork(store, groupId, run.workItemId);
  const { currentRunId, allowancePredecessorRunId } = work as unknown as { currentRunId?: unknown; allowancePredecessorRunId?: unknown };
  if (work.status !== "ready" || currentRunId !== run.runId || allowancePredecessorRunId !== run.runId
    || !hasOptionalTaskPolicy(store, groupId, run.workItemId)) return [];
  return taskGrantDeficit(store, groupId, work);
}

function taskGrantDeficit(store: ControlStore, groupId: string, work: ReturnType<typeof readWork>, predecessor?: string) {
  const observed = inheritedWorkUsage(store, groupId, work.workItemId, predecessor);
  const authored = withTopUp(work.grant.work, topUpSum(store, groupId, work.workItemId, null));
  return observed === null ? [] : exhaustedDimensions(remainingBudget(authored, observed));
}

/** A person can top up the ready task's exhausted grant without discarding its stopped work. */
export function ceilingGrantExhausted(store: ControlStore, groupId: string, run: CeilingStopRun): boolean {
  return ceilingGrantDeficit(store, groupId, run).length > 0;
}

function ceilingRetryNext(store: ControlStore, groupId: string, taskId: string, runId: string, dimensions: ReadonlyArray<keyof BudgetAmount>): string {
  const funding = retryFundingOf(store, groupId, taskId, runId);
  if (funding === null) return `orca control get 'groups/${groupId}/funding-preview?retry=${encodeURIComponent(taskId)}&tokens=0'`;
  const topUp = Object.fromEntries(dimensions.map(d => [d, Math.max(1, funding.inherited[d] - (funding.authored[d] ?? 0)
    + (d === "tokens" ? funding.perAttemptTokens ?? 1 : 1))]));
  return `${personTaskRetry(groupId, taskId)} --work '${JSON.stringify(topUp)}'`;
}

export function ceilingStopWait(store: ControlStore, groupId: string, run: { runId: string; workItemId: string; taskId: string | null; state: string; liveCeilingStop?: unknown; cumulative?: { work?: { tokens?: unknown } } }): string | null {
  if (run.state !== "settled-recoverable" || run.liveCeilingStop === undefined) return null;
  const work = readWork(store, groupId, run.workItemId) as unknown as Record<string, unknown> & { status: string };
  // Tester #513: the auto-continue branch left the task `ready`, but the overshoot emptied its own grant, so the claim
  // gate skips it and every surface said nothing. The way on is a task top-up (optional policy) that continues its work.
  const deficit = ceilingGrantDeficit(store, groupId, run);
  if (deficit.length > 0) {
    const next = ceilingRetryNext(store, groupId, run.taskId ?? run.workItemId, run.runId, deficit);
    return `live-ceiling-stop:grant-exhausted:The task's own grant is exhausted (${deficit.join(", ")}).:${next}`;
  }
  if (work.status !== "blocked") return null;
  const cap = work.groupCapStop as { runId?: string; observedTokens?: number } | undefined;
  if (cap?.runId === run.runId) {
    const wait = groupCapWait(store, groupId);
    if (wait?.state === "limit") {
      const limit = readGroup(store, groupId).limit.tokens;
      const scope = wait.raiseScope === "group-forecast" ? " and is sized to the group's forecast" : "";
      return `live-ceiling-stop:group-cap:the group's token limit (${limit}) stopped this run at ${cap.observedTokens ?? 0} tokens; one raise funds every parked task's continuation${scope}:${wait.next}`;
    }
    const cause = wait?.state === "releasable" || wait?.state === "continues" ? "group-cap-waiting"
      : wait?.state === "spend-cap" ? "spend-cap-reached" : "group-cap-unverified";
    const next = groupCapAction(wait);
    return `live-ceiling-stop:${cause}:${wait?.detail ?? "Orca could not verify funding for this continuation."}${next === null ? "" : `:${next}`}`;
  }
  const pause = work.usagePause as { runId?: string } | undefined;
  if (pause?.runId === run.runId) return `live-ceiling-stop:pause-line:the task's pause line stopped this run; decide:orca task decide-usage ${groupId} ${run.taskId ?? run.workItemId} --decision continue`;
  if (work.usageStopped !== undefined && work.allowancePredecessorRunId === run.runId && work.currentRunId === run.runId) {
    return `live-ceiling-stop:usage-stopped:the task was stopped at its pause line:${personTaskRetry(groupId, run.taskId ?? run.workItemId)}`;
  }
  return null;
}

export function personTaskRetry(groupId: string, taskId: string): string {
  return asPerson(`orca task retry ${groupId} ${taskId}`);
}

/** An authorized raise once verified, or the read-only view of a binding spend cap. */
export function groupCapAction(wait: GroupCapWait | null): string | null {
  return wait?.state === "spend-cap" ? "orca usage show" : wait?.next ?? null;
}

/**
 * #478 (spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.4): every way on for a task waiting after a live-ceiling stop
 * -- the wait's own (a top-up for the group cap, as ceilingStopWait names it; continue for the pause line) and taking what
 * the stopped run already made (`task accept-attempt`, which requires the newest run: acceptAttempt.ts `ceiling`).
 * A group-cap wait can still name the stopped run after a proved no-start. Shared by group show (budgetState), group
 * brief (firstFailure.next) and recovery list (ceilingStops).
 */
interface ReadyFundingWait {
  cause: "group-cap-reached" | "group-cap-waiting" | "group-cap-unverified" | "spend-cap-reached";
  fundingWait?: ContinuationFundingWaitV1;
  detail: string;
  next?: string;
}
export interface CeilingStopExits {
  runId: string;
  cause: "group" | "pause-line";
  next: string[];
  /** What a person may do instead while the wait ends by itself (`next` is then empty); absent otherwise. */
  alternatives?: string[];
  accept: string | null;
  detail?: string;
  readyFunding?: ReadyFundingWait;
}
export function ceilingStopExits(store: ControlStore, groupId: string, work: Record<string, unknown>): CeilingStopExits | null {
  if (typeof work.taskId !== "string" || (work.status !== "ready" && work.status !== "blocked")) return null;
  const taskId = work.taskId;
  return memoized(store, "funding", `ceiling-exits:${groupId}:${taskId}`, () => readCeilingStopExits(store, groupId, taskId, work));
}

function readCeilingStopExits(store: ControlStore, groupId: string, taskId: string, work: Record<string, unknown>): CeilingStopExits | null {
  const cap = work.groupCapStop as { runId?: unknown } | undefined, pause = work.usagePause as { runId?: unknown } | undefined;
  const predecessor = work.allowancePredecessorRunId;
  const runId = typeof cap?.runId === "string" ? cap.runId : typeof pause?.runId === "string" ? pause.runId : typeof predecessor === "string" ? predecessor : null;
  if (runId === null) return null;
  const current = work.currentRunId === runId;
  if (!current && work.status === "blocked" && (cap?.runId !== runId || groupCeilingPredecessor(store, groupId, work) !== runId)) return null;
  const workItemId = String(work.workItemId ?? taskId);
  const row = store.db.prepare("SELECT r.body, EXISTS (SELECT 1 FROM runs newer WHERE newer.group_id=r.group_id"
    + " AND newer.work_item_id=r.work_item_id AND newer.rowid>r.rowid) AS superseded FROM runs r WHERE r.id=? AND r.group_id=? AND r.work_item_id=? AND r.active=0")
    .get(runId, groupId, workItemId);
  if (row === undefined) return null;
  const run = JSON.parse(String(row.body)) as { runId?: unknown; groupId?: unknown; workItemId?: unknown; state?: unknown; liveCeilingStop?: { cause?: unknown }; drive?: { outcome?: unknown } };
  const cause = run.liveCeilingStop?.cause;
  if (run.runId !== runId || run.groupId !== groupId || run.workItemId !== workItemId || run.state !== "settled-recoverable"
    || run.drive?.outcome !== "exhausted" || (cause !== "group" && cause !== "pause-line")) return null;
  const accept = !current || row.superseded !== 0 || isMultiGroup(store, groupId) || isDirGroup(store, groupId) || isFlowChildGroup(store, groupId)
    ? null : asPerson(`orca task accept-attempt ${groupId} ${taskId} --run ${runId} --note '<why the attempt is enough>'`);
  const acceptance = accept === null ? [] : [accept];
  // A wait that returned budget ends by itself asks nobody: accepting the attempt is then an alternative, not the next step.
  const waysOn = (cause: ReadyFundingWait["cause"] | null, action: string | null): Pick<CeilingStopExits, "next" | "alternatives"> => cause !== "group-cap-waiting"
    ? { next: action === null ? acceptance : [action, ...acceptance] } : { next: [], ...(accept === null ? {} : { alternatives: acceptance }) };
  if (work.status === "ready") {
    if (predecessor !== runId) return null;
    if (!current || row.superseded !== 0) {
      // A no-start may advance currentRunId without replacing the verified stopped attempt.
      const lineage = workLineage(store, groupId, workItemId, runId);
      if (lineage?.resumesAttemptOf !== runId || lineage.last?.runId !== work.currentRunId) return null;
    }
    const group = readGroup(store, groupId);
    if (archivedMarkOf(group) !== null || !hasOptionalTaskPolicy(store, groupId, workItemId)) return null;
    const funding = readJointFunding(store, "ready");
    if (funding?.of(groupId).skipped.get(workItemId) === "grant-exhausted") {
      const deficit = taskGrantDeficit(store, groupId, readWork(store, groupId, workItemId), runId);
      if (deficit.length === 0) return null;
      // The top-up command still requires this stop to be the current run.
      const next = current ? ceilingRetryNext(store, groupId, taskId, runId, deficit) : `orca proposal show ${groupId}`;
      return { runId, cause, accept, next: [next, ...acceptance], detail: `The task's own grant is exhausted (${deficit.join(", ")}).` };
    }
    const readyFunding = readyContinuationFunding(store, groupId, workItemId, group, funding);
    return readyFunding === null ? null : { runId, cause, accept, readyFunding, detail: readyFunding.detail,
      ...waysOn(readyFunding.cause, readyFunding.next ?? null) };
  }
  if (cap?.runId === runId) {
    const wait = groupCapWait(store, groupId);
    return { runId, cause, accept, ...waysOn(wait?.state === "releasable" || wait?.state === "continues" ? "group-cap-waiting" : null, groupCapAction(wait)), ...(wait?.detail === undefined ? {} : { detail: wait.detail }) };
  }
  if (pause?.runId !== runId) return null;
  return { runId, cause, accept, next: [`orca task decide-usage ${groupId} ${taskId} --decision continue`, ...acceptance] };
}

/**
 * The pause line a task continues under (spec §2.5): the next multiple, and at least the first one above what the task
 * used, capped by half the group's remainder (pauseLineFor). Refused usage-pause-no-headroom when the task has no
 * expectation and usage-pause-group-headroom (naming set-limit) when the group has too little left. Shared by continue
 * and by a person's retry of a stopped task (#432, retryTask.ts), which must not claim under the line it already passed.
 */
export function movePauseLine(store: ControlStore, groupId: string, taskId: string, group: ReturnType<typeof readGroup>, work: Record<string, unknown> & { usagePause?: { expectationTokens: number | null } }): { nextLine: number | null; pauseLine: { multiple: number; taskUsedAtDecision: number; groupUsedAtDecision: number } } {
  const expectation = work.usagePause?.expectationTokens ?? taskExpectation(store, groupId, work as never)?.tokens ?? null;
  if (expectation === null) throw new ControlError("usage-pause-no-headroom", "no-expectation");
  const state = pauseStateOf(work);
  const used = taskWorkTokens(store, groupId, taskId);
  const groupUsed = group.used.tokens;
  // Tester #305 (follow-up J): a run that overshot its line (ccloop stops at a phase boundary or between turns)
  // may have used more than the next multiple too, and that line was then refused for good. The next line is the
  // next multiple and at least the first one above what the task used: k = max(k + 1, floor(used / 10E) + 1).
  // Correction (follow-up L): "between turns" holds only for claude and omp, which ccloop stops inside a call; codex
  // runs one turn per phase, so it stops only after the whole phase (follow-up K) and can overshoot by far more.
  const multiple = Math.max(state.multiple + 1, Math.floor(used / (PAUSE_LINE_MULTIPLE * expectation)) + 1);
  const nextLine = pauseLineFor({ expectationTokens: expectation, multiple, groupLimitTokens: (group.limit as { tokens: number | null }).tokens, taskUsedAtDecision: used, groupUsedAtDecision: groupUsed });
  // Only half the group's remainder can still hold the line at or below what the task used: the group needs more.
  // Tester #300: an unlimited group has no pause line (null); a task paused before that ruling continues with none.
  if (nextLine !== null && nextLine <= used) {
    // The raise to copy, as groupCapRaise gives one: the smallest group limit at which pauseLineFor's cap lets the line
    // reach this whole multiple (k <= 1: half the limit; else what the task used plus half the group's remainder).
    const full = PAUSE_LINE_MULTIPLE * multiple * expectation;
    const raise = multiple <= 1 ? 2 * full : groupUsed + 2 * (full - used);
    throw new ControlError("usage-pause-group-headroom", `${nextLine}<=${used}:${asPerson(`orca group set-limit ${groupId} --limit ${raise}`)}`);
  }
  return { nextLine, pauseLine: { multiple, taskUsedAtDecision: used, groupUsedAtDecision: groupUsed } };
}

export type UsagePauseDecideCommand = Extract<RawAuthorityCommandV1, { verb: "usage-pause-decide" }>;

/**
 * Spec §2.5 (plan O5): a person or an orchestrating agent decides on a task waiting at its pause line.
 * - continue: the next line is pauseLineFor's next multiple (expectationModel.ts states the formula) -- tester #305: at
 *   least the first multiple above what the task used -- refused usage-pause-group-headroom (naming group set-limit) when
 *   half the group's remainder would not let the task use one more token, usage-pause-no-headroom when the task has no
 *   expectation; the task is ready again and continues
 *   from its stopped run, the optional note delivered to that run as its operator note. Tester follow-up I (seat L): it
 *   resumes that run's checkpoint only when the checkpoint is complete; a run stopped mid-phase starts afresh (stepA2).
 * - stop: the task ends stopped (`usageStopped`, still blocked); the group and its other tasks go on.
 */
export function applyUsagePauseDecide(deps: { store: ControlStore; admissionGate?: AdmissionGate }, command: UsagePauseDecideCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  const { store } = deps;
  const release = deps.admissionGate?.enter();
  try {
    return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: context => {
        if (command.target.kind !== "task") throw new ControlError("control-target-not-allowed");
        const { groupId, taskId } = command.target;
        refuseClarifying(store, groupId);
        const group = readGroup(store, groupId);
        if (group.stopped || readStopIntent(store, groupId) !== null) throw new ControlError("group-stopped");
        const work = readWork(store, groupId, taskId) as unknown as Record<string, unknown> & { status: string; usagePause?: { expectationTokens: number | null } };
        if (work.usagePause === undefined || work.status !== "blocked") throw new ControlError("usage-pause-not-waiting", taskId);
        const principal = commandPrincipalFor(command.commandId) ?? command.actorId;
        const at = store.now();
        const { decision, note } = command.payload;
        let nextLine: number | null = null;
        // Tester #295 residue (follow-up K): continuing from a run with no complete checkpoint starts the task afresh.
        const fresh = decision === "continue" && continueRestartsFresh(store, work as never);
        if (decision === "continue") {
          ({ nextLine, pauseLine: work.pauseLine } = movePauseLine(store, groupId, taskId, group, work));
          delete work.usagePause;
          work.status = "ready";
          if (note !== undefined) work.pendingOperatorNote = note; else delete work.pendingOperatorNote;
        } else {
          delete work.usagePause;
          work.usageStopped = { at, principal, ...(note === undefined ? {} : { note: note.text }) };
        }
        saveWork(store, groupId, work as never);
        recordActivity(store, { groupId, taskId, kind: "usage-pause-decided", body: { decision, nextLine, principal } });
        return commandSuccess(context, { kind: "usage-pause-decided", taskId, decision, nextLine, ...(fresh ? { note: USAGE_PAUSE_FRESH_START } : {}) });
      },
    }).body;
  } finally { release?.(); }
}

/**
 * #717/#718 (spec 2026-12-18-funding-derived-cap-wait-design.md D3): a task parked at the group cap is not a frozen verdict.
 * Every driver pass (after returned reservations are counted) and every set-limit re-decides it with the claim's own funding
 * calculation, in one write: a parked task the decision funds at its continuation minimum is ready again (its claim resumes
 * the stopped attempt); a ready group-slice continuation the group's budget refuses is parked again, so no unfunded
 * continuation holds a start wake or suppresses live raises. A parked task whose own grant is exhausted is the #513 shape
 * (ready, its exit is a task top-up), never a group-cap wait. Only expectation-model groups with an optional token policy; a
 * group the calculation does not evaluate (stopped, stop intent, recovery-blocked, usage unknown, archived) is left as it is.
 * Call inside a transaction. No candidate rows: no funding work at all.
 */
function usesParkedFunding(store: ControlStore, groupId: string, group: ReturnType<typeof readGroup>): boolean {
  return expectationModelApplies(group) && hasTokenPolicy(store, groupId);
}

export function reconcileParkedWork(store: ControlStore, at: number, onlyGroupId?: string): { revived: string[]; parked: string[] } {
  const revived: string[] = [], parked: string[] = [];
  const groupIds = store.db.prepare("SELECT DISTINCT group_id FROM work_items WHERE (json_extract(body,'$.status')='blocked' AND json_extract(body,'$.groupCapStop') IS NOT NULL)"
    + " OR (json_extract(body,'$.status')='ready' AND json_extract(body,'$.allowancePredecessorRunId') IS NOT NULL) ORDER BY group_id").all()
    .map((row) => String(row.group_id)).filter((groupId) => {
      if (onlyGroupId !== undefined && groupId !== onlyGroupId) return false;
      try { return usesParkedFunding(store, groupId, readGroup(store, groupId)); } catch { return false; }
    });
  if (groupIds.length === 0) return { revived, parked };
  const funding = jointFunding(store, at, { includeParked: true });
  for (const groupId of groupIds) {
    if (!funding.evaluated.has(groupId)) continue;
    const { funded, refused, skipped } = funding.of(groupId);
    for (const item of allWork(store, groupId)) {
      if (item.kind !== "task" || store.db.prepare("SELECT 1 FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(groupId, item.workItemId)) continue;
      const work = item as unknown as Record<string, unknown> & { status: string; workItemId: string; taskId?: string | null };
      if (work.status === "blocked" && work.groupCapStop !== undefined && (funded.has(work.workItemId) || skipped.get(work.workItemId) === "grant-exhausted")) {
        delete work.groupCapStop;
        work.status = "ready";
        saveWork(store, groupId, work as never);
        revived.push(work.workItemId);
      } else if (work.status === "ready" && refused.has(work.workItemId)) {
        const runId = groupCeilingPredecessor(store, groupId, work);
        if (runId === null) continue;
        const run = JSON.parse(String(store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!.body)) as { liveCeilingStop?: { observedTokens?: number } };
        work.status = "blocked";
        work.groupCapStop = { runId, at, observedTokens: run.liveCeilingStop?.observedTokens ?? 0 };
        saveWork(store, groupId, work as never);
        parked.push(work.workItemId);
      }
    }
  }
  return { revived, parked };
}

function readJointFunding(store: ControlStore, mode: "ready" | "parked", at = memoized(store, "funding", "clock", () => store.now())) {
  return memoized(store, "funding", `baseline:${mode}:${at}`, () => {
    try { return jointFunding(store, at, { includeParked: mode === "parked", forRead: true }); }
    catch (error) {
      // Another group's unreadable record can affect shared cap order. Keep this view readable and withhold advice.
      if (error instanceof SyntaxError || error instanceof ZodError || error instanceof ControlError && error.code === "recovery-blocked") return null;
      throw error;
    }
  });
}

/** A ready task competes only with the candidates of a normal claim. */
function readyContinuationFunding(store: ControlStore, groupId: string, workItemId: string, group: ReturnType<typeof readGroup>, funding: ReturnType<typeof readJointFunding>): ReadyFundingWait | null {
  if (funding === null) return { cause: "group-cap-unverified", detail: "Orca could not verify funding for this continuation." };
  const allocation = funding.of(groupId), refusal = allocation.refused.get(workItemId);
  const dimensions = refusal?.dimensions ?? [];
  const cap = refusal?.cap;
  if (dimensions.length === 0 && cap === undefined) return null;
  const groupDetail = dimensions.length === 0 ? "" : `The group limit cannot fund this continuation (${dimensions.join(", ")}).`;
  if (cap !== undefined) {
    const availableTokens = Math.max(0, refusal!.availableTokens!), minimumTokens = refusal!.minimumTokens!;
    const reset = cap.to === null ? "" : ` The window resets at ${new Date(cap.to).toISOString()}.`;
    return { cause: "spend-cap-reached", next: "orca usage show",
      fundingWait: { dimensions, cap: { scope: cap.scope, period: cap.period, availableTokens, minimumTokens, resetsAt: cap.to } },
      detail: [`The ${cap.scope} ${cap.period} spend cap leaves ${availableTokens} tokens after earlier commitments. This continuation needs at least ${minimumTokens}.${reset}`, groupDetail].filter(Boolean).join(" ") };
  }

  const fundingWait = { dimensions };
  const limit = budgetAmountSchema.parse(group.limit);
  const required = allocation.requiredLimit;
  if (dimensions.every(d => group.reserved[d] > 0 && required[d]! - limit[d]! <= group.reserved[d]) && hasLiveBudgetHolders(store, groupId)) {
    return { cause: "group-cap-waiting", fundingWait, detail: `${groupDetail} Other work still holds budget. There is nothing to do: Orca will recheck when it settles.` };
  }
  // Keep any dimension that did not refuse this task at its existing limit. A change can admit earlier work too.
  const needed = { ...limit, ...Object.fromEntries(dimensions.map(d => [d, required[d]])) };
  const proposal = capRaise(limit, needed, null);
  // The next driver tick can revive parked work after any raise, changing the population the normal trial checked.
  const verified = !funding.hasParked && ["ready", "running", "review"].includes(group.status) && budgetAmountSchema.safeParse(proposal.limit).success
    && funding.dryGroupLimit({ groupId, limit: proposal.limit }).funded.has(workItemId);
  return verified
    ? { cause: "group-cap-reached", fundingWait, detail: groupDetail, next: asPerson(`orca group set-limit ${groupId} --limit ${proposal.raised}`) }
    : { cause: "group-cap-reached", fundingWait, detail: `${groupDetail} Orca could not verify a limit change for this continuation.`, next: `orca proposal show ${groupId}` };
}

function hasLiveBudgetHolders(store: ControlStore, groupId: string): boolean {
  return store.db.prepare("SELECT body FROM runs WHERE group_id=? AND active=1").all(groupId).some(row => {
    const run = JSON.parse(String(row.body)) as { drive?: { blockedAt?: string | null }; abandon?: unknown };
    return (run.drive?.blockedAt ?? null) === null && run.abandon === undefined;
  });
}

/** The group-level answer for every parked task in one funding snapshot. */
export interface GroupCapWait {
  taskIds: string[];
  state: "releasable" | "limit" | "spend-cap" | "continues" | "unknown";
  /** The group-side requirement, before other authorities are considered. */
  requiredLimit: BudgetAmount | null;
  forecastLimit: number | null;
  raiseScope: "parked-tasks" | "group-forecast" | null;
  /** A verified group-limit command, available only in state `limit`. */
  next: string | null;
  detail?: string;
}

export function groupCapWait(store: ControlStore, groupId: string, at?: number): GroupCapWait | null {
  return withReadScope(store, () => {
    const checkedAt = at ?? memoized(store, "funding", "clock", () => store.now());
    return memoized(store, "funding", `wait:${checkedAt}:${groupId}`, () => readGroupCapWait(store, groupId, checkedAt));
  });
}

function readGroupCapWait(store: ControlStore, groupId: string, at: number): GroupCapWait | null {
  const parked = store.db.prepare("SELECT id,json_extract(body,'$.taskId') AS task_id FROM work_items WHERE group_id=?"
    + " AND json_extract(body,'$.kind')='task' AND json_extract(body,'$.status')='blocked' AND json_extract(body,'$.groupCapStop') IS NOT NULL ORDER BY id").all(groupId);
  if (parked.length === 0) return null;
  const taskIds = parked.map(row => String(row.task_id ?? row.id));
  const ids = parked.map(row => String(row.id));
  const noRaise = (state: Exclude<GroupCapWait["state"], "limit">, detail: string, requiredLimit: BudgetAmount | null = null): GroupCapWait =>
    ({ taskIds, state, detail, requiredLimit, forecastLimit: null, raiseScope: null, next: null });
  const group = readGroup(store, groupId);
  if (reconcileWaitTokens(store, groupId) > 0 || hasLiveBudgetHolders(store, groupId)) return noRaise("releasable",
    // A stopped group's parked work is not re-decided (reconcileParkedWork), so it does not go on by itself.
    group.stopped || readStopIntent(store, groupId) !== null ? "Other work still holds budget, and the group is stopped. Orca will recheck funding once it is resumed."
      : "Other work still holds budget. There is nothing to do: Orca will recheck funding when that work settles.");
  if (!usesParkedFunding(store, groupId, group)) return noRaise("unknown", "This older group has a recorded ceiling stop, but Orca could not verify a limit that resumes it.");
  const funding = readJointFunding(store, "parked", at);
  if (funding === null || !funding.evaluated.has(groupId)) return noRaise("unknown", "Funding could not be verified. Check the group’s stop, recovery, or usage state.");
  const mine = funding.of(groupId), required = mine.requiredLimit;
  const allFunded = (funded: { has(id: string): boolean }): boolean => ids.every(id => funded.has(id));
  if (allFunded(mine.funded)) return noRaise("continues", "Current funding covers the parked tasks. There is nothing to do: Orca will continue them on the next driver pass.", required);
  const skipped = ids.map(id => mine.skipped.get(id)).find(reason => reason !== undefined);
  if (skipped !== undefined) {
    const explanation = { "dependencies-pending": "a dependency is still pending", "usage-unknown": "usage is not fully known", "grant-exhausted": "a task’s own grant is exhausted", "continuation-unverified": "there is no verified ceiling-stop predecessor", "multi-dir-continuation-unsupported": "multi-directory continuations are not supported" }[skipped];
    return noRaise("unknown", `A group-limit raise cannot be verified because ${explanation}.`, required);
  }
  const limit = budgetAmountSchema.parse(group.limit);
  const short = limitShortfall(limit, required);
  let refusals: Pick<typeof mine.refused, "get"> = mine.refused;
  if (short.length > 0) {
    const forecastLimit = groupForecast(store, groupId, costReferenceOf(group), { group: group as never })?.tokens ?? null;
    const proposal = capRaise(limit, required, forecastLimit);
    if (!budgetAmountSchema.safeParse(proposal.limit).success) return noRaise("unknown", "The proposed group limit is outside the supported range.", required);
    const final = funding.dryGroupLimit({ groupId, limit: proposal.limit });
    refusals = final.refused;
    if (allFunded(final.funded) && ["ready", "running", "review"].includes(group.status)) {
      return { taskIds, state: "limit", requiredLimit: required, forecastLimit, raiseScope: proposal.raiseScope,
        next: asPerson(`orca group set-limit ${groupId} --limit ${proposal.raised}`) };
    }
  }
  for (const id of ids) {
    const refusal = refusals.get(id);
    if (refusal?.cap === undefined) continue;
    const cap = refusal.cap;
    const reset = cap.to === null ? "" : ` The window resets at ${new Date(cap.to).toISOString()}.`;
    const groupShort = ids.some(workId => (mine.refused.get(workId)?.dimensions?.length ?? 0) > 0)
      ? " The group limit also restricts the parked work." : "";
    return noRaise("spend-cap", `The ${cap.scope} ${cap.period} spend cap leaves ${Math.max(0, refusal.availableTokens!)} tokens for ${id} after earlier commitments. Its continuation needs at least ${refusal.minimumTokens}.${groupShort}${reset}`, required);
  }
  return noRaise("unknown", "Orca could not verify a group-limit change that resumes every parked task.", required);
}

const limitDimensions = ["tokens", "activeMs", "attempts", "sessions"] as const;
function limitShortfall(limit: BudgetAmount, required: BudgetAmount): Array<keyof BudgetAmount> {
  return limitDimensions.filter(dim => limit[dim] !== null && required[dim] !== null && required[dim]! > limit[dim]!);
}

/** Format the same proposal the joint allocator has to validate. */
export function capRaise(limit: BudgetAmount, required: BudgetAmount, forecastLimit: number | null): { limit: BudgetAmount; raised: string; raiseScope: "parked-tasks" | "group-forecast" } {
  const short = limitShortfall(limit, required);
  const parkedTokens = Math.max(limit.tokens ?? 0, required.tokens ?? 0);
  const proposed = {
    tokens: limit.tokens === null ? null : Math.max(parkedTokens, forecastLimit ?? 0),
    activeMs: Math.max(limit.activeMs, required.activeMs),
    attempts: Math.max(limit.attempts, required.attempts),
    sessions: Math.max(limit.sessions, required.sessions),
  };
  const raiseScope = proposed.tokens !== null && forecastLimit !== null && forecastLimit > parkedTokens ? "group-forecast" : "parked-tasks";
  const raised = short.length === 1 && short[0] === "tokens" ? String(proposed.tokens) : `'${JSON.stringify(proposed)}'`;
  return { limit: proposed, raised, raiseScope };
}
