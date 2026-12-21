import { asPerson } from "./asPerson.js";
import { groupCapRaise } from "./groupProblemAnswers.js";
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
import { CONTINUATION_MIN_TOKENS, continuesCeilingStop, groupForecast, hasOptionalTaskPolicy, hasTokenPolicy, inheritedWorkUsage, jointFunding } from "./fundedAllowance.js";
import { expectationModelApplies } from "./expectationModel.js";
import { allWork } from "./queries.js";
import { reconcileWaitTokens } from "./liveCeiling.js";
import { retryFundingOf } from "./retryFunding.js";
import { costReferenceOf } from "./estimateHistory.js";
import { topUpSum, withTopUp } from "./workTopUp.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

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
/** A run a live ceiling stopped whose task is auto-continued (`ready`) and cannot fund another attempt from its own
 * authored grant -- the shape of #513: the ceiling and the task grant were the same number, so overshoot left 0. */
export function ceilingGrantExhausted(store: ControlStore, groupId: string, run: { runId: string; workItemId: string; state: string; liveCeilingStop?: unknown }): boolean {
  if (run.state !== "settled-recoverable" || run.liveCeilingStop === undefined) return false;
  const work = readWork(store, groupId, run.workItemId);
  const { currentRunId, allowancePredecessorRunId } = work as unknown as { currentRunId?: unknown; allowancePredecessorRunId?: unknown };
  if (work.status !== "ready" || currentRunId !== run.runId || allowancePredecessorRunId !== run.runId
    || !hasOptionalTaskPolicy(store, groupId, run.workItemId)) return false;
  const observed = inheritedWorkUsage(store, groupId, run.workItemId);
  const authored = withTopUp(work.grant.work, topUpSum(store, groupId, run.workItemId, null));
  return observed !== null && authored.tokens !== null && observed.tokens >= authored.tokens;
}

/** Cover the deficit before leaving work for an attempt at the lineage's observed cost (#528). */
function ceilingRetryNext(store: ControlStore, groupId: string, taskId: string, runId: string): string {
  const funding = retryFundingOf(store, groupId, taskId, runId);
  if (funding === null || funding.authored.tokens === null || funding.perAttemptTokens === null) {
    return `orca control get 'groups/${groupId}/funding-preview?retry=${encodeURIComponent(taskId)}&tokens=0'`;
  }
  const tokens = Math.max(1, funding.inherited.tokens + funding.perAttemptTokens - funding.authored.tokens);
  return `orca task retry ${groupId} ${taskId} --as-person --work '{"tokens":${tokens}}'`;
}

export function ceilingStopWait(store: ControlStore, groupId: string, run: { runId: string; workItemId: string; taskId: string | null; state: string; liveCeilingStop?: unknown; cumulative?: { work?: { tokens?: unknown } } }): string | null {
  if (run.state !== "settled-recoverable" || run.liveCeilingStop === undefined) return null;
  const work = readWork(store, groupId, run.workItemId) as unknown as Record<string, unknown> & { status: string };
  // Tester #513: the auto-continue branch left the task `ready`, but the overshoot emptied its own grant, so the claim
  // gate skips it and every surface said nothing. The way on is a task top-up (optional policy) that continues its work.
  if (ceilingGrantExhausted(store, groupId, run)) {
    const stop = run.liveCeilingStop as { observedTokens?: number }, grant = (work as unknown as { grant: { work: { tokens: number | null } } }).grant.work.tokens;
    return `live-ceiling-stop:grant-exhausted:the ceiling stopped this run at ${stop.observedTokens ?? 0} tokens and the task's grant (${grant ?? "unlimited"}) no longer funds a retry:${ceilingRetryNext(store, groupId, run.taskId ?? run.workItemId, run.runId)}`;
  }
  if (work.status !== "blocked") return null;
  const cap = work.groupCapStop as { runId?: string; observedTokens?: number } | undefined;
  const limit = (readGroup(store, groupId).limit as { tokens: number | null }).tokens;
  if (cap?.runId === run.runId && limit !== null) {
    // #717/#718 spec D4: one group-level answer -- nobody is asked while budget can still come back.
    const wait = groupCapWait(store, groupId);
    if (wait?.state === "releasable") return `live-ceiling-stop:group-cap-waiting:this run stopped at its share of the group's budget (${cap.observedTokens ?? 0} tokens) while other work still holds budget; it continues with its work when that budget returns -- nothing to do`;
    if (wait?.state === "continues") return `live-ceiling-stop:group-cap-waiting:the group's budget funds this task again; it continues with its work on the next driver pass -- nothing to do`;
    const parked = wait === null ? "" : ` (${wait.taskIds.length} parked: ${wait.taskIds.join(", ")})`;
    const scope = wait?.raiseScope === "group-forecast" ? " and is expected to finish the group" : "";
    return `live-ceiling-stop:group-cap:the group's token limit (${limit}) stopped this run at ${cap.observedTokens ?? 0} tokens; one raise continues every parked task${parked} with its work${scope}:${wait?.next ?? groupCapRaise(groupId, limit, cap.observedTokens)}`;
  }
  const pause = work.usagePause as { runId?: string } | undefined;
  if (pause?.runId === run.runId) return `live-ceiling-stop:pause-line:the task's pause line stopped this run; decide:orca task decide-usage ${groupId} ${run.taskId ?? run.workItemId} --decision continue`;
  return null;
}

/**
 * #478 (spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.4): every way on for a task waiting after a live-ceiling stop
 * -- the wait's own (a top-up for the group cap, as ceilingStopWait names it; continue for the pause line) and taking what
 * the stopped run already made (`task accept-attempt`, which admits that run: acceptAttempt.ts `ceiling`). The task must
 * wait on its current run, settled-recoverable and exhausted at a live ceiling. Null otherwise. Shared by group show
 * (budgetState), group brief (firstFailure.next) and recovery list (ceilingStops).
 */
export function ceilingStopExits(store: ControlStore, groupId: string, work: Record<string, unknown>): { runId: string; cause: "group" | "pause-line"; next: string[] } | null {
  if (typeof work.taskId !== "string") return null;
  const cap = work.groupCapStop as { runId?: unknown; observedTokens?: number } | undefined, pause = work.usagePause as { runId?: unknown } | undefined;
  const predecessor = work.allowancePredecessorRunId;
  const runId = typeof cap?.runId === "string" ? cap.runId : typeof pause?.runId === "string" ? pause.runId : typeof predecessor === "string" ? predecessor : null;
  if (runId === null || work.currentRunId !== runId) return null;
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  if (row === undefined) return null;
  const run = JSON.parse(String(row.body)) as { state?: unknown; liveCeilingStop?: unknown; drive?: { outcome?: unknown }; cumulative?: { work?: { tokens?: unknown } } };
  if (run.state !== "settled-recoverable" || run.drive?.outcome !== "exhausted" || run.liveCeilingStop === undefined) return null;
  const taskId = work.taskId, limit = (readGroup(store, groupId).limit as { tokens: number | null }).tokens;
  const accept = asPerson(`orca task accept-attempt ${groupId} ${taskId} --run ${runId} --note '<why the attempt is enough>'`);
  // Tester #513: an auto-continued stop whose own grant the overshoot emptied has no wait to name and no set-limit to
  // suggest (the group is where the headroom came from). Its one paid exit is a task top-up that continues the work.
  if (ceilingGrantExhausted(store, groupId, { runId, workItemId: String(work.workItemId ?? taskId), state: String(run.state), liveCeilingStop: run.liveCeilingStop })) {
    return { runId, cause: "group", next: [ceilingRetryNext(store, groupId, taskId, runId), accept] };
  }
  if (work.status !== "blocked") return null;
  if (cap !== undefined) {
    // #717/#718 spec D4: the group-level raise, and none while budget can come back without a person.
    const wait = groupCapWait(store, groupId);
    const raise = wait === null || wait.state === "unknown" ? groupCapRaise(groupId, limit, cap.observedTokens) : wait.next;
    return { runId, cause: "group", next: raise === null ? [accept] : [raise, accept] };
  }
  return { runId, cause: "pause-line", next: [`orca task decide-usage ${groupId} ${taskId} --decision continue`, accept] };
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
export function reconcileParkedWork(store: ControlStore, at: number, onlyGroupId?: string): { revived: string[]; parked: string[] } {
  const revived: string[] = [], parked: string[] = [];
  const groupIds = store.db.prepare("SELECT DISTINCT group_id FROM work_items WHERE (json_extract(body,'$.status')='blocked' AND json_extract(body,'$.groupCapStop') IS NOT NULL)"
    + " OR (json_extract(body,'$.status')='ready' AND json_extract(body,'$.allowancePredecessorRunId') IS NOT NULL) ORDER BY group_id").all()
    .map((row) => String(row.group_id)).filter((groupId) => {
      if (onlyGroupId !== undefined && groupId !== onlyGroupId) return false;
      try { return expectationModelApplies(readGroup(store, groupId)) && hasTokenPolicy(store, groupId); } catch { return false; }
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
      } else if (work.status === "ready" && refused.get(work.workItemId)?.reason === "group-budget-unavailable" && continuesCeilingStop(store, groupId, work)) {
        const runId = String(work.allowancePredecessorRunId);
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

/** Spec D4: the group-level answer to tasks parked at the group cap. */
export interface GroupCapWait {
  /** Every parked task, in task order. */
  taskIds: string[];
  /**
   * releasable: a working run or a reconciliation can still return budget, nobody is asked yet; limit: one set-limit
   * continues all of them; spend-cap: a spend cap, not the group limit, refuses them; continues: the current limit already
   * funds them (the next driver pass continues them); unknown: the group is not evaluated now (stopped, recovery, unknown usage).
   */
  state: "releasable" | "limit" | "spend-cap" | "continues" | "unknown";
  /** The smallest group limit (per limited dimension) at which every parked task is funded; null when not computable. */
  requiredLimit: { tokens: number | null; activeMs: number | null; attempts: number | null; sessions: number | null } | null;
  /**
   * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: the group's forecast need (costForecast.ts, from its
   * frozen reference and persons' amounts), null when unknown or not computed (every state but `limit`: only a raise uses it).
   */
  forecastLimit: number | null;
  /**
   * What `next`'s token value pays for: `group-forecast`, the forecast, above what the parked tasks need -- expected to
   * finish the group, so the next tasks do not park again; `parked-tasks`, the smallest limit that continues the parked
   * tasks (no forecast above that figure, or tokens are not limited). Null without `next`.
   */
  raiseScope: "parked-tasks" | "group-forecast" | null;
  /** The one command that continues all of them (state `limit`), else null. */
  next: string | null;
}
export function groupCapWait(store: ControlStore, groupId: string, at: number = store.now()): GroupCapWait | null {
  const taskIds: string[] = [];
  for (const item of allWork(store, groupId)) {
    const work = item as unknown as { kind: string; status: string; groupCapStop?: unknown; taskId?: string | null; workItemId: string };
    if (work.kind === "task" && work.status === "blocked" && work.groupCapStop !== undefined) taskIds.push(work.taskId ?? work.workItemId);
  }
  if (taskIds.length === 0) return null;
  let releasable = reconcileWaitTokens(store, groupId) > 0;
  for (const row of store.db.prepare("SELECT body FROM runs WHERE group_id=? AND active=1").all(groupId)) {
    const body = JSON.parse(String(row.body)) as { drive?: { blockedAt?: string | null }; abandon?: unknown };
    if ((body.drive?.blockedAt ?? null) === null && body.abandon === undefined) releasable = true;
  }
  if (releasable) return { taskIds, state: "releasable", requiredLimit: null, forecastLimit: null, raiseScope: null, next: null };
  const funding = jointFunding(store, at, { includeParked: true });
  if (!funding.evaluated.has(groupId)) return { taskIds, state: "unknown", requiredLimit: null, forecastLimit: null, raiseScope: null, next: null };
  const mine = funding.of(groupId), required = mine.requiredLimit;
  if (mine.otherBinder) return { taskIds, state: "spend-cap", requiredLimit: required, forecastLimit: null, raiseScope: null, next: null };
  const group = readGroup(store, groupId);
  const limit = group.limit as LimitDims;
  const short = (["tokens", "activeMs", "attempts", "sessions"] as const).filter((k) => limit[k] !== null && required[k] !== null && required[k]! > limit[k]!);
  if (short.length === 0) return { taskIds, state: "continues", requiredLimit: required, forecastLimit: null, raiseScope: null, next: null };
  // Review M4: the forecast sizes the raise only, so it is computed only where there is one to size.
  const forecastLimit = groupForecast(store, groupId, costReferenceOf(group), { group: group as never })?.tokens ?? null;
  const { raised, raiseScope } = capRaise(limit, required, forecastLimit);
  return { taskIds, state: "limit", requiredLimit: required, forecastLimit, raiseScope, next: asPerson(`orca group set-limit ${groupId} --limit ${raised}`) };
}

type LimitDims = Record<"tokens" | "activeMs" | "attempts" | "sessions", number | null>;
/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: the `--limit` value of the one raise when the limit is
 * short in some dimension. Its token value is the larger of what continues the parked tasks and what the group is expected
 * to need (`forecastLimit`), so one raise is sized for the work still to run, not only for the tasks parked now (the
 * tester's 4.5M -> 16M -> 26M -> 55M). Only tokens short: that number. Another dimension short: the JSON form as before,
 * whose token value takes the same max when tokens are limited. Without a forecast, the parked tasks' figure as before.
 */
export function capRaise(limit: LimitDims, required: LimitDims, forecastLimit: number | null): { raised: string; raiseScope: "parked-tasks" | "group-forecast" } {
  const dims = ["tokens", "activeMs", "attempts", "sessions"] as const;
  const short = dims.filter((k) => limit[k] !== null && required[k] !== null && required[k]! > limit[k]!);
  const parkedTokens = Math.max(limit.tokens ?? 0, required.tokens ?? 0);
  const tokens = limit.tokens === null ? null : Math.max(parkedTokens, forecastLimit ?? 0);
  // Review M1: the forecast is the raise's scope only when it set the token value -- above what the parked tasks need. A
  // forecast at or below that figure is no evidence the group finishes there (it already undercounts the parked tasks).
  const raiseScope = tokens !== null && forecastLimit !== null && forecastLimit > parkedTokens ? "group-forecast" as const : "parked-tasks" as const;
  const raised = short.length === 1 && short[0] === "tokens" ? String(tokens)
    : `'${JSON.stringify(Object.fromEntries(dims.map((k) => [k, k === "tokens" ? tokens : limit[k] === null ? null : Math.max(limit[k]!, required[k] ?? 0)])))}'`;
  return { raised, raiseScope };
}
