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
import { hasOptionalTaskPolicy, inheritedWorkUsage } from "./fundedAllowance.js";
import { retryFundingOf } from "./retryFunding.js";
import { topUpSum, withTopUp } from "./workTopUp.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

/**
 * Tester follow-up G spec §2.1 / §2.5 (plan Part B, O4, D3): what a run ccloop stopped at its live ceiling becomes. The run
 * is settled recoverable with its work (the caller committed its partial candidate), and its task continues from that
 * checkpoint on its next claim -- the allowance path's mechanism (`allowancePredecessorRunId`), so a continuation keeps
 * the stopped run's work:
 * - cause `group`: with at least AUTO_CONTINUE_MIN_TOKENS of free headroom the task is ready again at once; below that it
 *   waits as `groupCapStop` until a person tops the group up (webService setLimit), so a claim never starts with a ceiling
 *   too small to do anything;
 * - cause `pause-line`: the task waits as `usagePause` for a person or an orchestrating agent to continue or stop it.
 * A `task-cap` stop (a person's hard cap) is not routed here: it ends exhausted as today, with no pause line (§10.3).
 */
export const AUTO_CONTINUE_MIN_TOKENS = 1_000_000;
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
    const headroom = groupHeadroom(group);
    const autoContinued = !stopped && (headroom === null || headroom >= AUTO_CONTINUE_MIN_TOKENS);
    if (autoContinued) { work.status = "ready"; delete work.groupCapStop; }
    else { work.status = "blocked"; work.groupCapStop = { runId: run.runId, at, observedTokens: stop.observedTokens }; }
    recordActivity(store, { groupId: run.groupId, taskId: run.taskId, runId: run.runId, kind: "group-cap-reached",
      body: { observedTokens: stop.observedTokens, ceilingTokens: stop.tokens, headroomTokens: headroom, autoContinued, phase: stop.phase, at: stop.at } });
    outcome = autoContinued ? "auto-continued" : "group-cap-reached";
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
    return `live-ceiling-stop:group-cap:the group's token limit (${limit}) stopped this run at ${cap.observedTokens ?? 0} tokens; raise it and the task continues with its work:orca group set-limit ${groupId} --limit ${limit + Math.max(1, cap.observedTokens ?? 0)} --as-person`;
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
    return { runId, cause: "group", next: [groupCapRaise(groupId, limit, cap.observedTokens), accept] };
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
 * Spec §2.1 "after the person tops up the group, tasks continue": inside set-limit's transaction, every task of the group
 * waiting at the group cap is ready again (it continues from its stopped run on its next claim). Answers their ids.
 */
export function continueGroupCapStops(store: ControlStore, groupId: string): string[] {
  const continued: string[] = [];
  for (const row of store.db.prepare("SELECT id,body FROM work_items WHERE group_id=? ORDER BY id").all(groupId)) {
    const work = JSON.parse(String(row.body)) as Record<string, unknown> & { status: string };
    if (work.groupCapStop === undefined || work.status !== "blocked") continue;
    delete work.groupCapStop;
    work.status = "ready";
    saveWork(store, groupId, work as never);
    continued.push(String(row.id));
  }
  return continued;
}
