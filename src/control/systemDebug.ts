import { unmarkedFilter } from "./groupMembershipProjection.js";
import { taskContractSchema, type SchedulerControlPlanSource } from "../scheduler/planFile.js";
import type { PartialSelection } from "./agentSelection.js";
import { flowRoleSql } from "../flow/groups.js";
import { isGroupArchived, terminalKindOf } from "./archivedMark.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { applyWebCommand } from "./commandLedger.js";
import { DEBUG_DEFAULT_EXECUTION_POLICY, DEBUG_DEFAULT_MAX_FILES_TOUCHED, DEBUG_REJECT_ON, DEBUG_TASK_ID, DEBUG_VERIFIER_TYPE, debugPlanId } from "./debugPlan.js";
import { isTerminallyFailedRun, MODEL_UNAVAILABLE_CAUSE, resumableBlockedRun, WORKER_LOST_CAUSE, type DriveRecord } from "./driveRecord.js";
import { validTerminalClosure } from "./terminalRunClosure.js";
import { groupStopped } from "./driverCore.js";
import { ControlError } from "./errors.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { buildModelReviewPlanSource } from "./modelReview/plan.js";
import { readOrchestrationSettings } from "./orchestration.js";
import { normalizeControlPlan, writeImportedPlan } from "./planImport.js";
import { readArchivedPlan, readBudgetProposal, readGroup, readWork, saveWork } from "./queries.js";
import { hardCapOf } from "./expectationModel.js";
import { minTokenCeiling } from "./tokenPolicy.js";
import type { Grant } from "./types.js";
import type { ExecutionReport } from "./executionPort.js";
import { taskWorkTokens } from "./usagePause.js";
import { readSnapshotOf } from "./readScope.js";
import { writeCanonicalRecord } from "./snapshot.js";
import type { ControlStore } from "./store.js";
import type { WebCommandResult, WebServiceDeps } from "./webServiceTypes.js";
import { CRITERIA_REVIEW_BUDGET_EXHAUSTED, DEBUG_PARENT_INDEX, DEBUG_PARENT_INDEX_SQL, DEBUG_PARENT_KEY, DEBUG_PARENT_ROWS, readSystemDebugMark, type SystemDebugMark, type SystemDebugSource } from "./systemDebugMark.js";
import type { CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";
export { readSystemDebugMark, type SystemDebugMark, type SystemDebugSource } from "./systemDebugMark.js";
import { SYSTEM_DEBUG_INPUT_SCHEMA, systemDebugGoalText, type SystemDebugInputV1, type TaskContract } from "./systemDebugInput.js";
export { SYSTEM_DEBUG_INPUT_SCHEMA, type SystemDebugInputV1 } from "./systemDebugInput.js";

/**
 * System debug task spec 2026-10-21 §2: a debug group Orca opens itself -- the escalation ladder's level 2 (kanban spec
 * §6, §9a.4), a red integration check (§7), a flagged test change judged unjustified (protect spec §7a.3). Never a
 * correction row. Its mark is `body.systemDebug`, apart from a correction's `body.debug`, so none of the correction's
 * landing paths (closing row, reproduce-first check, correction-closed) apply to it. Every trigger, id and transition
 * here is code (Rule 5); the model only works inside the debug run.
 */
export type SystemDebugOpenCommand = Extract<RawAuthorityCommandV1, { verb: "system-debug-open" }>;

/** §2: the debug task's write set, the whole repository (the original's denylist still applies). */
export const SYSTEM_DEBUG_TARGET_PATH = "**";
/**
 * #763, design D2. The established #419/#485 default is 1M, configurable through `criteriaReviewTokens`.
 */
export const CRITERIA_REVIEW_TOKEN_BUDGET = 1_000_000;

function criteriaReviewFunding(deps: SystemDebugOpenDeps, source: Extract<SystemDebugSource, { kind: "criteria-review" }>): { workTokens: number; groupTokens: number; handoff?: Grant["handoff"]; unfinished?: string } {
  const { store } = deps;
  const configured = readOrchestrationSettings(store).criteriaReviewTokens ?? CRITERIA_REVIEW_TOKEN_BUDGET;
  const parent = readGroup(store, source.groupId);
  const row = store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(source.groupId, source.taskId);
  const work = row === undefined ? null : JSON.parse(String(row.body)) as { grant: Grant };
  // An archived contract can have a token number that never became a ceiling. The work grant and hard intent are authority.
  const sourceWorkCap = minTokenCeiling(work?.grant.work.tokens ?? null, hardCapOf(work));
  const totalCap = Math.min(configured, parent.limit.tokens ?? configured);
  const workTokens = Math.min(totalCap, sourceWorkCap ?? totalCap);
  const proposal = readBudgetProposal(store, source.groupId);
  const binding = proposal.state === "confirmed" ? proposal.profiles?.handoff : undefined;
  const modelAssisted = binding !== undefined && deps.profileRouter.resolve("handoff", binding.profileId, binding.profileHash)
    .snapshot.profile.capabilities.handoffExecution === "model-assisted-v1";
  const handoff = modelAssisted ? work?.grant.handoff : undefined;
  if (workTokens === 0) return { workTokens: 0, groupTokens: totalCap, unfinished: "budget-unavailable" };
  // An approved handoff must fit with at least one work token. Never make a paid judge permanently unclaimable.
  if (handoff !== undefined && handoff.tokens >= totalCap) return { workTokens: 0, groupTokens: totalCap, unfinished: "budget-insufficient-for-handoff" };
  const groupTokens = workTokens + Math.min(handoff?.tokens ?? 0, totalCap - workTokens);
  return { workTokens, groupTokens, ...(handoff === undefined ? {} : { handoff }) };
}
/**
 * §2: the group id is derived from the source, so a second open is a lookup. A ladder's key leaves the run out: one
 * ladder debug group per (group, task) is the ladder's cap (kanban §6: at most 2 extra runs per task).
 */
export function systemDebugGroupId(source: SystemDebugSource): string {
  // Checks spec 2026-10-22 §6.1: a review and a finding's fix have their own prefixes (no prefix is another's prefix),
  // over the whole canonical source -- a review's runSeq makes each attempt its own group.
  if (source.kind === "model-review") return `sysreview-${sha256Canonical(source).slice(0, 16)}`;
  if (source.kind === "model-review-finding") return `sysfinding-${sha256Canonical(source).slice(0, 16)}`;
  const key = source.kind === "ladder" ? { kind: source.kind, groupId: source.groupId, taskId: source.taskId } : source;
  return `sysdebug-${source.kind}-${sha256Canonical(key).slice(0, 16)}`;
}
export type GroupSource = Extract<SystemDebugSource, { groupId: string }>;
/** The three kinds Orca opens for one source group (ladder, integration check, criteria review). */
export const isGroupSource = (source: SystemDebugSource): source is GroupSource => "groupId" in source;

function groupBody(store: ControlStore, groupId: string): Record<string, unknown> | null {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  return row === undefined ? null : JSON.parse(String(row.body)) as Record<string, unknown>;
}

/** The source task's contract as the archived plan froze it; null when there is no task or it cannot be read. */
function sourceContract(store: ControlStore, source: SystemDebugSource): TaskContract | null {
  if (!isGroupSource(source) || source.taskId === null) return null;
  try {
    const task = readArchivedPlan(store, source.groupId).plan.tasks.find((entry) => entry.taskId === source.taskId);
    return task === undefined ? null : taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson));
  } catch { return null; }
}

/** The source task's frozen agent and model (the plan layer of the debug group), so it runs where the original ran. */
function sourceAgent(store: ControlStore, source: SystemDebugSource): PartialSelection | undefined {
  if (!isGroupSource(source) || source.taskId === null) return undefined;
  const row = store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(source.groupId, source.taskId);
  const agent = row === undefined ? undefined : (JSON.parse(String(row.body)) as { agent?: { agent?: unknown; model?: unknown } }).agent;
  return typeof agent?.agent === "string" && typeof agent.model === "string" ? { agent: agent.agent, model: agent.model } : undefined;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

/** §2: the one-task plan. The original's paths, policies and budgets when there is one; the checks are the input's. */
export function buildSystemDebugPlanSource(input: SystemDebugInputV1, contract: TaskContract | null, repoPath: string, agent: PartialSelection | undefined, criteriaTokens?: number): SchedulerControlPlanSource {
  const goal = systemDebugGoalText(input, contract);
  const checks = unique(input.checks);
  const debug = taskContractSchema.parse({
    objective: { taskId: DEBUG_TASK_ID, goal, successCondition: `the checks pass: ${checks.join("; ")}`, nonGoals: [] },
    context: {
      // The cause may sit outside the original's write set (a check, a test, a shared module): the whole repository,
      // under the original's denylist (spec §2).
      // "**", not ".": writeSet.ts normalizes "**" to the whole repository, while "." is a directory literally named "."
      // to its segment comparison.
      repoPath, targetPaths: [SYSTEM_DEBUG_TARGET_PATH], relevantDocs: [...(contract?.context.relevantDocs ?? [])],
      buildTestCommands: checks, constraints: [],
      // The checks are the original task's; they need its setup to run. With no original task (an integration check, a
      // model-review finding) the open names the setup its groups' checks need (I3). Absent stays absent (never []).
      ...((contract?.context.setupCommands ?? input.setup) !== undefined ? { setupCommands: [...(contract?.context.setupCommands ?? input.setup)!] } : {}),
    },
    executionPolicy: { ...(contract?.executionPolicy ?? DEBUG_DEFAULT_EXECUTION_POLICY), ...(criteriaTokens === undefined ? {} : { tokenBudget: criteriaTokens }) },
    safetyPolicy: {
      // The debug task may have to change a check (§2), so the original's allowlist is not inherited; its denylist is.
      allowlistPaths: [], denylistPaths: [...(contract?.safetyPolicy.denylistPaths ?? [])],
      maxFilesTouched: DEBUG_DEFAULT_MAX_FILES_TOUCHED,
      humanGateConditions: [...(contract?.safetyPolicy.humanGateConditions ?? [])],
    },
    verification: { verifierType: DEBUG_VERIFIER_TYPE, requiredChecks: checks, rejectOn: [...DEBUG_REJECT_ON], evidenceRequired: [] },
    escalationAndExit: {},
  });
  return {
    goal: goal.split("\n", 1)[0]!,
    successConditions: [debug.objective.successCondition],
    ...(agent ? { agent } : {}),
    tasks: [{
      taskId: DEBUG_TASK_ID, dependencyTaskIds: [], targetVersion: 1,
      originalContract: debug, originalContractCanonicalJson: canonicalBytes(debug).toString("utf8"), originalContractHash: sha256Canonical(debug),
    }],
  };
}

export interface SystemDebugOpenDeps extends WebServiceDeps { repositoryPath: (repoId: string) => string }

function success(context: Parameters<Parameters<typeof applyWebCommand>[1]["apply"]>[0], groupId: string, created: boolean): { status: number; body: CommandSuccessV1 } {
  return { status: created ? 201 : 200, body: {
    schema: "orca-command-success-v1", commandId: context.rawCommand.commandId, actorId: context.rawCommand.actorId,
    verb: context.rawCommand.verb, target: context.rawCommand.target,
    commandRevision: created ? context.nextCommandRevision : context.currentCommandRevision,
    projectionSeq: created ? context.nextProjectionSeq : context.currentProjectionSeq,
    effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash,
    result: { kind: "system-debug-opened", groupId, created },
  } };
}

/**
 * §2: open (or find) the system debug group the source names. Imported with no estimate (as a correction's debug group:
 * its grant is the contract's own budget); a ladder group's work is folded back into its original group, so it carries
 * no integration scheme of its own (keep).
 */
export function applySystemDebugOpen(deps: SystemDebugOpenDeps, command: SystemDebugOpenCommand, reviewAgent?: PartialSelection): WebCommandResult {
  const { source, stackOn, repoId, facts, checks, review, setup } = command.payload;
  let repoPath: string | null = null, refusal: unknown = null;
  // Multi-directory projects spec §12: a debug group imports a plan, which a multi id refuses by name.
  if (deps.multiDirRepoId?.(repoId) ?? false) refusal = new ControlError("debug-multi-dir-unsupported", repoId);
  // Dir-requirements spec §5.2, §6.5: a system debug group imports a plan; on a `dir` project that is refused as import-plan is.
  else if ((deps.dirProjectOf?.(repoId) ?? null) !== null) refusal = new ControlError("dir-project-plan-import-unsupported", repoId);
  else try { repoPath = deps.repositoryPath(repoId); } catch (error) { refusal = error instanceof ControlError ? error : new ControlError("correction-repository-unknown", repoId); }
  return applyWebCommand<WebCommandResult>(deps.store, {
    rawCommand: command,
    expand: () => {
      if (refusal !== null) throw refusal;
      if ((source.kind === "model-review") !== (review !== undefined)) throw new ControlError("control-argument-invalid", "system-debug-review-inputs");
      return { ...command, schema: "orca-authority-command-v1" };
    },
    authorityChanged: (outcome) => "result" in outcome.body && outcome.body.result.kind === "system-debug-opened" && outcome.body.result.created,
    apply: (context) => {
      const groupId = command.target.groupId;
      if (systemDebugGroupId(source) !== groupId) throw new ControlError("plan-version-conflict", "system-debug-target-mismatch");
      const existing = groupBody(deps.store, groupId);
      if (existing !== null) {
        if (readSystemDebugMark(existing) === null) throw new ControlError("group-already-exists");
        return success(context, groupId, false);
      }
      const input: SystemDebugInputV1 = { schema: SYSTEM_DEBUG_INPUT_SCHEMA, source, stackOn, repoId, facts: [...facts], checks: [...checks], ...(setup === undefined ? {} : { setup: [...setup] }) };
      const inputJson = canonicalBytes(input).toString("utf8"), inputHash = sha256Canonical(input);
      const planId = debugPlanId(groupId);
      const contract = sourceContract(deps.store, source);
      const criteriaFunding = source.kind === "criteria-review" ? criteriaReviewFunding(deps, source) : undefined;
      // Checks spec §6.1 step 0: a review has its own read-only plan builder (the debug builder's write set is `**`).
      const planSource = source.kind === "model-review" && review !== undefined
        ? buildModelReviewPlanSource({ source, inputDir: review.inputDir, inputSha256: review.inputSha256, groups: [...review.groups], budgetTokens: review.budgetTokens, denylistPaths: [...review.denylistPaths] }, repoPath!)
        : buildSystemDebugPlanSource(input, contract, repoPath!, source.kind === "model-review-finding" ? reviewAgent : sourceAgent(deps.store, source), criteriaFunding?.workTokens);
      const plan = normalizeControlPlan({ ...planSource, repoId, planId });
      const stripped = review === undefined ? criteriaFunding : { workTokens: review.budgetTokens };
      const defaults = deps.defaults();
      writeImportedPlan(deps, {
        groupId, repoId, planId, plan, actorId: context.rawCommand.actorId, commandId: context.rawCommand.commandId,
        estimatorProfileId: defaults?.estimatorProfileId ?? null, estimatorProfileHash: defaults?.estimatorProfileHash ?? null, estimateMode: defaults?.estimateMode ?? "strict",
      }, null, stripped === undefined ? {} : { stripped });
      writeCanonicalRecord(deps.store, groupId, inputHash, inputJson);
      const body = groupBody(deps.store, groupId)!;
      // A review never lands (integration keep, spec §6.1); a ladder group folds back into its original instead.
      if (stackOn !== null || review !== undefined) delete body.integration;
      const unfinished = criteriaFunding?.unfinished;
      const mark: SystemDebugMark = {
        source, stackOn, inputHash, settled: unfinished === undefined ? null : { state: "unfinished", detail: unfinished, at: deps.store.now() },
        ...(review === undefined ? {} : { openedAt: deps.store.now(), review: { inputDir: review.inputDir, inputSha256: review.inputSha256, groups: [...review.groups], budgetTokens: review.budgetTokens,
          ...(review.admission === undefined ? {} : { admission: review.admission }) } }),
      };
      writeGroupBodyInTransaction(deps.store, groupId, JSON.stringify({ ...body, systemDebug: mark,
        ...(unfinished === undefined ? {} : { status: "done" }),
        ...(criteriaFunding === undefined ? {} : { criteriaReviewBudget: criteriaFunding.groupTokens }) }), { dependentGroups: debugProjectionDependents(deps.store, source) });
      deps.beforeCommit?.();
      return success(context, groupId, true);
    },
  }).body;
}

/** Records how a system debug group ended for its source (§3.4); written once, in its own transaction. */
export function settleSystemDebug(store: ControlStore, groupId: string, state: string, detail: string | null): void {
  store.transaction(() => { writeSystemDebugSettled(store, groupId, state, detail); });
}
/** The settle write inside the caller's transaction; whether this call wrote it (false: settled already, or no mark). */
export function writeSystemDebugSettled(store: ControlStore, groupId: string, state: string, detail: string | null): boolean {
  const body = groupBody(store, groupId);
  const mark = body === null ? null : readSystemDebugMark(body);
  if (body === null || mark === null || mark.settled !== null) return false;
  // Tester #467: a ladder or judge group whose run failed before any checkpoint (the checkpoint write is what sets
  // `review`) was still `ready` here, and groupDone.ts closes only `review`/`running` groups: it stayed ready with its
  // verdict recorded, counted as a blocked task needing a person. The settle moves it to `review` in the same write.
  const kind = mark.source.kind;
  if (kind === "criteria-review" && state === "unfinished" && detail === CRITERIA_REVIEW_BUDGET_EXHAUSTED) {
    // The run and its checkpoint keep the stop evidence. The finished judge has no parked continuation to raise.
    const work = readWork(store, groupId, DEBUG_TASK_ID) as ReturnType<typeof readWork> & { groupCapStop?: unknown };
    delete work.groupCapStop;
    work.status = "blocked";
    saveWork(store, groupId, work);
  }
  const ran = body.status === "ready" && (kind === "ladder" || kind === "criteria-review");
  writeGroupBodyInTransaction(store, groupId, JSON.stringify({ ...body, ...(ran ? { status: "review" } : {}), systemDebug: { ...mark, settled: { state, at: store.now(), detail: detail === null ? null : detail.slice(0, 500) } } }), { dependentGroups: debugProjectionDependents(store, mark.source) });
  return true;
}

/** Escalation and criteria-review summaries on the source group read this debug group's mark. */
function debugProjectionDependents(store: ControlStore, source: SystemDebugSource): string[] {
  if ((source.kind === "ladder" || source.kind === "criteria-review") && source.taskId !== null
    && store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(source.groupId)) {
    return [source.groupId];
  }
  return [];
}

/** The system debug groups, with their marks, in creation order. */
export function systemDebugGroups(store: ControlStore): Array<{ groupId: string; status: string; mark: SystemDebugMark }> {
  return store.db.prepare("SELECT id, body FROM groups WHERE id GLOB 'sysdebug-*' OR id GLOB 'sysreview-*' OR id GLOB 'sysfinding-*' ORDER BY rowid").all().flatMap((row) => {
    const body = JSON.parse(String(row.body)) as Record<string, unknown>;
    const mark = readSystemDebugMark(body);
    return mark === null ? [] : [{ groupId: String(row.id), status: String(body.status), mark }];
  });
}

type Work = { kind?: unknown; status?: unknown; currentRunId?: unknown; taskId?: unknown; grant?: Grant };
type DebugRun = { runId: string; state: string; drive?: DriveRecord; failureCode?: unknown; liveCeilingStop?: ExecutionReport["liveCeilingStop"] };
function tasksOf(store: ControlStore, groupId: string): Array<{ id: string; work: Work }> {
  return store.db.prepare("SELECT id, body FROM work_items WHERE group_id=? ORDER BY rowid").all(groupId)
    .map((row) => ({ id: String(row.id), work: JSON.parse(String(row.body)) as Work })).filter((entry) => entry.work.kind === "task");
}

function runBody(store: ControlStore, runId: unknown): DebugRun | null {
  if (typeof runId !== "string") return null;
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  return row === undefined ? null : JSON.parse(String(row.body)) as DebugRun;
}

/** A completed stop consumed the available work budget; a temporary share or intervention line is distinct. */
export function criteriaReviewBudgetExhausted(store: ControlStore, groupId: string): boolean {
  const work = tasksOf(store, groupId)[0]?.work;
  if (work === undefined) return false;
  const run = runBody(store, work.currentRunId);
  const stop = run?.liveCeilingStop;
  if (run === null || run.drive?.outcome !== "exhausted" || stop === undefined || stop.cause === "pause-line") return false;
  if (store.db.prepare("SELECT 1 FROM runs WHERE id=? AND active=1").get(run.runId) !== undefined) return false;
  if (stop.cause === "task-cap") return true;
  const { used, limit } = readGroup(store, groupId);
  const workCap = work.grant?.work.tokens ?? null;
  return (limit.tokens !== null && used.tokens + (work.grant?.handoff.tokens ?? 0) >= limit.tokens)
    || (workCap !== null && taskWorkTokens(store, groupId, DEBUG_TASK_ID) >= workCap);
}

/** The task's current run, when it ended terminally failed (blocked at C with a non-succeeded outcome). */
export function terminallyFailedRun(store: ControlStore, groupId: string, taskId: string): { runId: string; state: string; drive?: DriveRecord; failureCode?: unknown } | null {
  const task = tasksOf(store, groupId).find((entry) => entry.id === taskId);
  const run = task === undefined ? null : runBody(store, task.work.currentRunId);
  if (run === null || !isTerminallyFailedRun(run)) return null;
  // Terminal-closure spec 2026-11-07: routing never acts on a shape-only marker; a forged closure is not a candidate.
  if ((run as { terminalClosure?: unknown }).terminalClosure !== undefined && !validTerminalClosure(store, run as never)) return null;
  return run;
}

export function allTasksDone(store: ControlStore, groupId: string): boolean {
  const tasks = tasksOf(store, groupId);
  return tasks.length > 0 && tasks.every((entry) => entry.work.status === "done" || entry.work.status === "completed");
}

/** Whether any task of the group ended terminally failed (its own run is not escalated: no recursion, §2). */
export function anyTaskFailed(store: ControlStore, groupId: string): boolean {
  return tasksOf(store, groupId).some((entry) => { const run = runBody(store, entry.work.currentRunId); return run !== null && isTerminallyFailedRun(run); });
}

/** Tester #332: the settled state (and escalation reason) of a ladder whose debug run ended but cannot complete its task. */
export const DEBUG_SETTLE_FAILED = "debug-settle-failed";

/**
 * Tester #332: a task's current run that ended without failing (its outcome is known and it is not terminally failed) yet
 * cannot complete the task on its own -- blocked at a later step (a settle that failed), or `settled` with its task
 * blocked (a partial or empty result). Neither done nor failed, such a debug group was settled by no pass. Not stuck
 * (#332 review): a run whose task continues from it or waits for a person's decision -- a live-ceiling stop leaves it
 * `settled-recoverable` with the task `ready` (auto-continued) or `blocked` on `usagePause` / `groupCapStop`, and
 * `allowancePredecessorRunId` naming it (usagePause.ts classifyCeilingStop; executionDriver.ts settleTokenAllowance) --
 * nor a no-change result its goal judge still decides. `resumable`: a run-scoped recovery retry resumes it --
 * resumableBlockedRun and still active, as the panel pairs them (stopIntent.ts retryRun refuses an inactive one).
 */
export function stuckDebugRun(store: ControlStore, groupId: string): { runId: string; resumable: boolean; detail: string } | null {
  for (const { work } of tasksOf(store, groupId)) {
    if (work.status === "done" || work.status === "completed") continue;
    const run = runBody(store, work.currentRunId);
    const drive = run?.drive;
    if (run === null || drive === undefined || drive.outcome == null || isTerminallyFailedRun(run) || drive.noChangeJudge?.state === "pending") continue;
    if (run.state === "blocked") {
      const active = Number(store.db.prepare("SELECT active FROM runs WHERE id=?").get(run.runId)?.active ?? 0) === 1;
      return { runId: run.runId, resumable: active && resumableBlockedRun(run), detail: `${run.runId} blocked at ${String(drive.blockedAt)}: ${drive.blockedReason ?? "no reason recorded"}` };
    }
    const waits = work as Work & { usagePause?: unknown; groupCapStop?: unknown; allowancePredecessorRunId?: unknown };
    if (run.state === "settled" && work.status === "blocked" && waits.usagePause === undefined && waits.groupCapStop === undefined
      && waits.allowancePredecessorRunId !== run.runId) {
      return { runId: run.runId, resumable: false, detail: `${run.runId} settled with its task blocked${drive.blockedReason ? `: ${drive.blockedReason}` : ""}` };
    }
  }
  return null;
}

/**
 * §3.1: a ladder candidate -- a group Orca orchestrates (an orchestration record in mode `run`: a "Confirm only" group is
 * the person's to drive, so Orca adds no run to it), not itself a debug group, with a failed task and no ladder yet.
 * Nor a paused or stopped group (tester issue #61, 2026-10-26): its level-1 retry would be refused `stop-mode-conflict`,
 * and that refused row would count as level 1 done, so the next pass opened a ladder group the person had paused out of.
 * The candidate returns once the person resumes.
 */
/**
 * The orchestrated, non-flow-child groups every candidate pass below walks, in rowid order. #644 (2026-12-08 third
 * round): each pass skips an archived group in code, so when the membership projection is read the rows are first
 * narrowed to groups that may carry no terminal mark (unmarkedFilter: a superset) -- six passes per pump no longer read
 * every archived group's orchestration row. Without the projection the scan is as before.
 */
function orchestratedRows(store: ControlStore, withBody: boolean): Array<Record<string, unknown>> {
  const unmarked = unmarkedFilter(store, "g");
  return store.db.prepare(`SELECT g.id AS id, ${withBody ? "g.body AS body, " : ""}o.body AS orchestration FROM groups g JOIN group_orchestration o ON o.group_id=g.id
    WHERE ${flowRoleSql("g")} IS NOT 'child'${unmarked.sql} ORDER BY g.rowid`).all(...unmarked.params);
}

export function ladderCandidates(store: ControlStore): Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>>; repoId: string; exempt: boolean }> {
  const out: Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>>; repoId: string; exempt: boolean }> = [];
  // Flow engine spec §6.2, §9.6: a flow run's hidden child is the kernel's to settle (a failed effect is never retried
  // on its own); orca-auto confirmed it, but no ladder level acts on it.
  for (const row of orchestratedRows(store, true)) {
    const groupId = String(row.id);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(String(row.body)) as Record<string, unknown>;
      if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") continue;
    } catch { continue; }
    if (Object.hasOwn(body, "debug") || Object.hasOwn(body, "systemDebug") || isGroupArchived(store, groupId) || groupStopped(store, groupId)) continue;
    const repoId = (body.plan as { repoId?: unknown } | undefined)?.repoId;
    if (typeof repoId !== "string") continue;
    for (const { id: taskId } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId);
      if (run === null) continue;
      // ccloop stopped for a person's decision. Replaying the frozen contract would meet the same gate again.
      if (run.drive?.outcome === "blocked_waiting_human") continue;
      // Failure-cause spec 2026-10-21 §4-§5: a debug run cannot fix the agent's credentials, quota or program, and would only
      // fail the same way at the same cost; such a task stays with the person (a quota wait may retry it, quotaWaitCandidates).
      // Task setup and check retry spec 2026-11-04 §4.7: `setup-failed` is exempt too, but handed on marked `exempt` so
      // systemDebugPass records why (ladderSkip.ts); the other exempt causes stay the person's without a note.
      const cause = run.drive?.failureCause?.cause ?? "";
      // Worker-lost recovery spec 2026-11-12 §5.4: the machine lost the work, the task did not fail; its restart is
      // workerLostPass's (webService.ts), never a ladder level.
      if (cause === WORKER_LOST_CAUSE) continue;
      const exempt = LADDER_EXEMPT_CAUSES.has(cause);
      if (exempt && cause !== "setup-failed") continue;
      if (groupBody(store, systemDebugGroupId({ kind: "ladder", groupId, taskId, runId: null })) !== null) continue;
      out.push({ groupId, taskId, run, repoId, exempt });
    }
  }
  return out;
}

/**
 * Off-plan writes W4 (#346, Task 6 fix round 1): an orchestrated group's task (the groups the worker-lost pass reads: mode
 * `run`, not a flow child, not archived, not paused or stopped -- tester #61: a retry refused `stop-mode-conflict` would be
 * booked as the run's one automatic retry) whose current run ccloop stopped (`blocked_waiting_human`) for writing a parallel
 * sibling's claim, as the driver classified it when it recorded the block (`drive.parallelClaim`). Orca's own harvest bound
 * blocks such a write with outcome `succeeded`, which retry-task refuses; that run is not a candidate (final fix wave).
 */
export function parallelClaimCandidates(store: ControlStore): Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>> }> {
  const out: Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>> }> = [];
  for (const row of orchestratedRows(store, false)) {
    const groupId = String(row.id);
    try { if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") continue; } catch { continue; }
    if (isGroupArchived(store, groupId) || groupStopped(store, groupId)) continue;
    for (const { id: taskId } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId);
      if (run === null || run.state !== "blocked" || run.drive?.blockedAt !== "C" || run.drive.outcome !== "blocked_waiting_human" || run.drive.parallelClaim === undefined) continue;
      out.push({ groupId, taskId, run });
    }
  }
  return out;
}

/** §5.4: at most this many automatic restarts of a task whose runs keep losing their worker; the next loss blocks. */
export const WORKER_LOST_RESTARTS = 3;
/** §5.4: the command id of orca-auto's restart of a worker-lost run; its row (applied or refused) is the record. */
export function workerLostCommandId(taskId: string, runId: string): string { return `orca-auto-worker-lost-${taskId}-${runId}`; }

/**
 * Worker-lost recovery spec §5.4: an orchestrated group's task (the groups the quota wait reads: mode `run`, not a flow
 * child, not archived, not paused or stopped) whose current run ended terminally failed with cause `worker-lost`, and how
 * many of the task's runs in a row, ending with that one, lost their worker.
 */
export function workerLostCandidates(store: ControlStore): Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>>; consecutive: number }> {
  const out: Array<{ groupId: string; taskId: string; run: NonNullable<ReturnType<typeof terminallyFailedRun>>; consecutive: number }> = [];
  for (const row of orchestratedRows(store, false)) {
    const groupId = String(row.id);
    try { if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") continue; } catch { continue; }
    if (isGroupArchived(store, groupId) || groupStopped(store, groupId)) continue;
    for (const { id: taskId, work } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId);
      if (run === null || run.drive?.failureCause?.cause !== WORKER_LOST_CAUSE) continue;
      const lineage = (work as { lineageRunIds?: unknown }).lineageRunIds;
      // Tester follow-up I (review of #273, finding 1): lineageRunIds is kept sorted by id, and run ids are random, so its
      // order says nothing about when a run was claimed. The streak is walked newest first in claim order -- the runs
      // table's rowid, the order every other "earlier run" reader uses (fundedAllowance.ts, landingWatch.ts).
      const newestFirst = store.db.prepare("SELECT r.body AS body FROM runs r JOIN json_each(?) j ON j.value=r.id ORDER BY r.rowid DESC")
        .all(JSON.stringify(Array.isArray(lineage) ? lineage : []));
      let consecutive = 0;
      for (const row of newestFirst) {
        if ((JSON.parse(String(row.body)) as { drive?: DriveRecord }).drive?.failureCause?.cause !== WORKER_LOST_CAUSE) break;
        consecutive += 1;
      }
      out.push({ groupId, taskId, run, consecutive: Math.max(consecutive, 1) });
    }
  }
  return out;
}

/** Kanban spec §6 level 1: the retry-task command that re-dispatches a task once, and is the level's record. */
export function ladderLevelOneCommandId(taskId: string): string { return `orca-auto-ladder-l1-${taskId}`; }

/**
 * Failure-cause spec 2026-10-21 §4-§5: the causes the escalation ladder leaves to the person (or to a quota wait). A
 * `tool-rule-violated` run is terminal in ccloop (per-contract tool rules spec), and a debug run held to the same rules
 * would break them the same way. Task setup and check retry spec 2026-11-04 §4.7: a `setup-failed` run would fail its setup
 * again before the agent could change anything.
 */
// Tester follow-up J (#299): `model-unavailable` (ccloop 9c83b38: the provider answered 404 for the frozen model) would fail
// the same way on the same model; failover ruling D2 keeps a person's or plan's agent, so the person chooses another.
// Tester #369 residual (human approval 2026-11-20 of the research recommendation): ccloop ends a non-retryable provider 4xx
// (`provider-error`) terminally, and the panel's copy says Orca does not retry it; a debug run would meet the same refusal
// at the same cost, so the task stays with the person.
export const LADDER_EXEMPT_CAUSES: ReadonlySet<string> = new Set(["auth", "quota", "executable-missing", "tool-rule-violated", "setup-failed", "provider-error", MODEL_UNAVAILABLE_CAUSE]);
/** §5: how long a quota wait holds a failed task before Orca retries it (re-probe interval; no reset time is reported today). */
export const QUOTA_REPROBE_MS = 30 * 60_000;

/**
 * Failure-cause spec 2026-10-21 §5 ("on quota exhausted, wait instead of switching", per installation, default off): an
 * orchestrated group's task whose current run ended with cause `quota` on an installation the person set to wait, and
 * whose last activity (its `run-blocked` row) is at least QUOTA_REPROBE_MS old. The retry itself is the re-probe.
 * A paused or stopped group waits (issue #61): its retry would be refused and the refusal would use up this run's retry.
 */
export function quotaWaitCandidates(store: ControlStore, waiting: ReadonlySet<string>, now: number): Array<{ groupId: string; taskId: string; runId: string }> {
  if (waiting.size === 0) return [];
  const out: Array<{ groupId: string; taskId: string; runId: string }> = [];
  // Flow engine spec §6.2, §9.6: nor a flow run's hidden child (the kernel settles it; the person retries the step).
  for (const row of orchestratedRows(store, false)) {
    const groupId = String(row.id);
    try { if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") continue; } catch { continue; }
    if (isGroupArchived(store, groupId) || groupStopped(store, groupId)) continue;
    for (const { id: taskId } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId) as (ReturnType<typeof terminallyFailedRun> & { agent?: { agent?: unknown } }) | null;
      if (run === null || run.drive?.failureCause?.cause !== "quota" || typeof run.agent?.agent !== "string" || !waiting.has(run.agent.agent)) continue;
      const last = store.db.prepare("SELECT MAX(at) AS at FROM activity WHERE run_id=?").get(run.runId)?.at;
      if (typeof last !== "number" || now - last < QUOTA_REPROBE_MS) continue;
      out.push({ groupId, taskId, runId: run.runId });
    }
  }
  return out;
}

/**
 * Quota failover spec 2026-11-03 §8 (D2): the agent sources a person or a plan did not choose. An installation that came
 * from a person's panel choice (`task`, `group`) or a plan file (`task-plan`, `group-plan`) is a statement and is never
 * switched; one from the defaults, ccloop's descriptor, or an earlier failover may be.
 */
export const SWITCHABLE_AGENT_SOURCES: ReadonlySet<string> = new Set(["operator", "operator-agent", "descriptor", "failover"]);
/** The command id of orca-auto's one failover retry of a failed run; its row (applied or refused) is the record. */
export function failoverCommandId(taskId: string, runId: string): string { return `orca-auto-failover-${taskId}-${runId}`; }

/**
 * Quota failover spec §8: an orchestrated group's task whose current run ended with cause `quota` on an installation the
 * task may leave (D2), with no failover command for that run yet (a booked answer,
 * applied or refused, is final: a resend at a later group revision would be command-id-conflict). The groups are chosen
 * as for the quota wait.
 */
export function failoverCandidates(store: ControlStore): Array<{ groupId: string; taskId: string; runId: string; installation: string }> {
  const out: Array<{ groupId: string; taskId: string; runId: string; installation: string }> = [];
  for (const row of orchestratedRows(store, false)) {
    const groupId = String(row.id);
    try { if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") continue; } catch { continue; }
    if (isGroupArchived(store, groupId) || groupStopped(store, groupId)) continue;
    for (const { id: taskId, work } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId) as (ReturnType<typeof terminallyFailedRun> & { agent?: { agent?: unknown } }) | null;
      if (run === null || run.drive?.failureCause?.cause !== "quota" || typeof run.agent?.agent !== "string") continue;
      const source = (work as { agentProvenance?: { agent?: unknown } }).agentProvenance?.agent;
      if (typeof source !== "string" || !SWITCHABLE_AGENT_SOURCES.has(source)) continue;
      if (store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, failoverCommandId(taskId, run.runId)) !== undefined) continue;
      out.push({ groupId, taskId, runId: run.runId, installation: run.agent.agent });
    }
  }
  return out;
}

/**
 * Quota rest probe spec 2026-11-06 §2 Scope: an orchestrated group's task (the groups failoverCandidates reads) whose
 * current run ended with cause `quota` on installation I, where I is not set to wait (quotaWait keeps today's retry), I
 * is not resting at `now`, and failover did not move it -- its source may not be switched; or a failover command for the
 * run was refused; or, with none booked, this pass's failoverPass tried it and moved nothing (`unmoved`: no target, or
 * none resolved). A switchable task with no command and not in `unmoved` is failover's, never a probe's. `failedAt`:
 * when the failed run ended (its endedAt, else its last activity).
 */
export function quotaProbeCandidates(store: ControlStore, input: { waiting: ReadonlySet<string>; resting: ReadonlySet<string>; unmoved: ReadonlySet<string> }): Array<{ groupId: string; taskId: string; runId: string; installation: string; failedAt: number }> {
  const out: Array<{ groupId: string; taskId: string; runId: string; installation: string; failedAt: number }> = [];
  for (const row of orchestratedRows(store, false)) {
    const groupId = String(row.id);
    if (!isFailoverGroup(store, groupId)) continue;
    for (const { id: taskId, work } of tasksOf(store, groupId)) {
      const run = terminallyFailedRun(store, groupId, taskId) as (ReturnType<typeof terminallyFailedRun> & { agent?: { agent?: unknown }; endedAt?: unknown }) | null;
      if (run === null || run.drive?.failureCause?.cause !== "quota" || typeof run.agent?.agent !== "string") continue;
      const installation = run.agent.agent;
      if (input.waiting.has(installation) || input.resting.has(installation)) continue;
      const source = (work as { agentProvenance?: { agent?: unknown } }).agentProvenance?.agent;
      if (typeof source === "string" && SWITCHABLE_AGENT_SOURCES.has(source)) {
        // A booked command's status is HTTP-like (commandLedger.ts): 400 and above is a refusal.
        const booked = store.db.prepare("SELECT original_status AS status FROM commands WHERE group_id=? AND id=?").get(groupId, failoverCommandId(taskId, run.runId));
        if (booked === undefined ? !input.unmoved.has(run.runId) : !(Number(booked.status) >= 400)) continue;
      }
      const failedAt = typeof run.endedAt === "number" ? run.endedAt : Number(store.db.prepare("SELECT MAX(at) AS at FROM activity WHERE run_id=?").get(run.runId)?.at ?? 0);
      out.push({ groupId, taskId, runId: run.runId, installation, failedAt });
    }
  }
  return out;
}

/**
 * Quota failover spec §3 Route (session 3cfc2e73): whether orca-auto may route `groupId`'s tasks off a resting installation
 * before their first claim -- the groups failoverCandidates reads (orchestrated, not a flow child, not archived, not stopped).
 */
export function isFailoverGroup(store: ControlStore, groupId: string): boolean {
  const row = store.db.prepare(`SELECT o.body AS orchestration FROM groups g JOIN group_orchestration o ON o.group_id=g.id WHERE g.id=? AND ${flowRoleSql("g")} IS NOT 'child'`).get(groupId);
  if (row === undefined) return false;
  try { if ((JSON.parse(String(row.orchestration)) as { mode?: unknown }).mode !== "run") return false; } catch { return false; }
  return !isGroupArchived(store, groupId) && !groupStopped(store, groupId);
}

/** §3.1: the facts a ladder debug task is given -- what Orca recorded about the failed run, nothing interpreted. */
export function ladderFacts(run: { runId: string; drive?: DriveRecord; failureCode?: unknown }): string[] {
  const drive = run.drive;
  const facts = [`run ${run.runId} ended with outcome ${drive?.outcome ?? "unknown"}`];
  if (typeof drive?.stopReason === "string") facts.push(`ccloop's stop reason: ${drive.stopReason}`);
  if (typeof drive?.blockedReason === "string") facts.push(`Orca blocked it: ${drive.blockedReason}`);
  if (typeof run.failureCode === "string") facts.push(`failure code: ${run.failureCode}`);
  // Failure-cause spec 2026-10-21 §3: ccloop's typed cause and the last rejection it recorded, as recorded.
  if (drive?.failureCause !== undefined) facts.push(`ccloop's failure cause: ${drive.failureCause.cause}${drive.failureCause.phase === null ? "" : ` (in ${drive.failureCause.phase})`}${drive.failureCause.detail === null ? "" : `: ${drive.failureCause.detail}`}`);
  if (drive?.lastFailure !== undefined) facts.push(`the last rejection: ${drive.lastFailure.rejectCategory}${drive.lastFailure.failingCommand === null ? "" : ` (command: ${drive.lastFailure.failingCommand})`}`);
  if (typeof drive?.attemptSha === "string") facts.push(`the failed attempt's commit (not on the branch; read it with git show): ${drive.attemptSha}`);
  return facts.map((fact) => fact.slice(0, 4096));
}

type DebugInventoryKind = "ladder" | "criteria-review";
type DebugCandidate = { debugGroupId: string; groupId: string; taskId: string; runId: string | null; body: Record<string, unknown>; mark: SystemDebugMark };
const snapshotInventories = new WeakMap<object, Map<DebugInventoryKind, Map<string, DebugCandidate[]>>>();
type DebugStatement = ReturnType<ControlStore["db"]["prepare"]>;
const parentReads = new WeakMap<ControlStore, Map<DebugInventoryKind, DebugStatement> | null>();

function indexedDebugRows(store: ControlStore, kind: DebugInventoryKind, groupId: string) {
  let statements = parentReads.get(store);
  if (statements === undefined) {
    const definition = store.db.prepare("SELECT sql FROM main.sqlite_schema WHERE type='index' AND name=?").get(DEBUG_PARENT_INDEX)?.sql;
    parentReads.set(store, statements = definition === DEBUG_PARENT_INDEX_SQL ? new Map() : null);
  }
  if (statements === null) return undefined;
  let statement = statements.get(kind);
  if (statement === undefined) {
    const range = `SELECT rowid, id, body FROM groups INDEXED BY ${DEBUG_PARENT_INDEX}
      WHERE ${DEBUG_PARENT_ROWS} AND id GLOB 'sysdebug-${kind}-*' AND ${DEBUG_PARENT_KEY}`;
    // Two index searches rather than an OR (which can scan the partial index instead). The two sets cannot overlap.
    statement = store.db.prepare(`${range} = ? UNION ALL ${range} IS NULL ORDER BY rowid`);
    statements.set(kind, statement);
  }
  return statement.all(groupId);
}

function* decodeDebugRows(rows: Iterable<{ id?: unknown; body?: unknown }>, kind: DebugInventoryKind): Iterable<DebugCandidate> {
  for (const row of rows) {
    let body: Record<string, unknown>, mark: SystemDebugMark | null;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; mark = readSystemDebugMark(body); }
    catch { continue; }
    if (mark === null || mark.source.kind !== kind || mark.source.taskId === null) continue;
    const { groupId, taskId, runId } = mark.source;
    yield { debugGroupId: String(row.id), groupId, taskId, runId, body, mark };
  }
}

function* debugCandidatesOf(store: ControlStore, kind: DebugInventoryKind, groupId: string): Iterable<DebugCandidate> {
  const selected = indexedDebugRows(store, kind, groupId);
  if (selected !== undefined) {
    for (const candidate of decodeDebugRows(selected, kind)) if (candidate.groupId === groupId) yield candidate;
    return;
  }
  const readLegacy = () => decodeDebugRows(
    store.db.prepare(`SELECT id, body FROM groups WHERE id GLOB 'sysdebug-${kind}-*' ORDER BY rowid`).all(), kind);
  const snapshot = readSnapshotOf(store);
  if (snapshot === undefined) {
    for (const candidate of readLegacy()) if (candidate.groupId === groupId) yield candidate;
    return;
  }
  let inventories = snapshotInventories.get(snapshot);
  if (inventories === undefined) snapshotInventories.set(snapshot, inventories = new Map());
  let byParent = inventories.get(kind);
  if (byParent === undefined) {
    byParent = new Map();
    for (const candidate of readLegacy()) {
      const prior = byParent.get(candidate.groupId);
      if (prior === undefined) byParent.set(candidate.groupId, [candidate]);
      else prior.push(candidate);
    }
    inventories.set(kind, byParent);
  }
  yield* byParent.get(groupId) ?? [];
}

export type EscalationState = "debugging" | "rerunning" | "exhausted";

/**
 * §3.5: each ladder escalation of the group's tasks, by code from the debug group's mark and the tasks' runs.
 * `exhausted` (level 3, needs you): the debug group failed, refused or could not fold, or the rerun failed again.
 */
export function escalationsOf(store: ControlStore, groupId: string): Array<{ taskId: string; debugGroupId: string; state: EscalationState; reason: string | null }> {
  // A parent with no candidate needs no separate work or run read. Selection is shared only inside a SQLite snapshot.
  const out: Array<{ taskId: string; debugGroupId: string; state: EscalationState; reason: string | null }> = [];
  for (const { debugGroupId, taskId, runId, mark } of debugCandidatesOf(store, "ladder", groupId)) {
    const failed = terminallyFailedRun(store, groupId, taskId);
    // Done since: the rerun succeeded (or a person finished it); nothing is escalated any more.
    if (allTasksDone(store, groupId) || tasksOf(store, groupId).find((entry) => entry.id === taskId)?.work.status === "done") continue;
    if (mark.settled?.state === "superseded") continue;
    if (mark.settled === null) {
      // Tester #332: a debug run stuck short of done (its settle failed) is the person's now -- named, not "debugging".
      out.push(anyTaskFailed(store, debugGroupId) ? { taskId, debugGroupId, state: "exhausted", reason: "debug-task-failed" }
        : stuckDebugRun(store, debugGroupId) !== null ? { taskId, debugGroupId, state: "exhausted", reason: DEBUG_SETTLE_FAILED }
        : { taskId, debugGroupId, state: "debugging", reason: null });
    } else if (mark.settled.state === "folded") {
      // The rerun is the task's next run; the same failed run still current means the retry has not been claimed yet.
      out.push(failed !== null && failed.runId !== runId ? { taskId, debugGroupId, state: "exhausted", reason: "rerun-failed" } : { taskId, debugGroupId, state: "rerunning", reason: null });
    } else {
      out.push({ taskId, debugGroupId, state: "exhausted", reason: mark.settled.state });
    }
  }
  return out;
}

export type CriteriaReviewState = "debugging" | "justified" | "restored" | "unfinished" | "failed";

/**
 * Tester #174: the criteria-review judges opened for a group's flagged tasks, for the parent's summary. A failed judge
 * must be visible where the person looks (the parent), not only on the judge's own debug group. One read for groups
 * with no judge; the mark is the same one `readSystemDebugMark` validates everywhere else.
 */
/**
 * Tester #419: a judge whose work hit its group cap is blocked, not failed, and no pass will ever settle it -- the parent
 * used to read `debugging` forever. The cap is named so the parent can say what raises it.
 */
function debugGroupCapReached(store: ControlStore, groupId: string): boolean {
  return tasksOf(store, groupId).some((entry) => entry.work.status === "blocked"
    && (entry.work as Work & { groupCapStop?: unknown }).groupCapStop !== undefined);
}

/**
 * Issue #419 (lifecycle): why a converged judge is terminal. The convergence pass writes the reason beside the strict
 * archive mark; a judge a person archived (or a done judge with no verdict) has no note, so the mark itself names it.
 */
function derivedTerminalReason(body: Record<string, unknown>): string {
  const note = body.derivedArchive as { reason?: unknown } | undefined;
  if (typeof note?.reason === "string" && note.reason.length > 0) return note.reason;
  const kind = terminalKindOf(body);
  return kind === "closed" ? "derived-closed" : kind === "archived" ? "derived-archived" : "derived-done";
}

/**
 * Tester #485: the limit that funds a capped judge again, as ceilingStopWait (usagePause.ts) names it -- the debug group's
 * limit plus what its stopped run observed. Null when the group has no token limit or no stop recorded what it saw.
 */
function debugGroupRaiseLimitTo(store: ControlStore, groupId: string, body: Record<string, unknown>): number | null {
  const limit = (body.limit as { tokens?: unknown } | undefined)?.tokens;
  const observed = tasksOf(store, groupId).map((entry) => (entry.work as Work & { groupCapStop?: { observedTokens?: unknown } }).groupCapStop?.observedTokens)
    .find((tokens) => typeof tokens === "number");
  return typeof limit === "number" && typeof observed === "number" ? limit + Math.max(1, observed) : null;
}

export function criteriaReviewsOf(store: ControlStore, groupId: string): Array<{ taskId: string; debugGroupId: string; state: CriteriaReviewState; reason: string | null; raiseLimitTo?: number }> {
  const out: Array<{ taskId: string; debugGroupId: string; state: CriteriaReviewState; reason: string | null; raiseLimitTo?: number }> = [];
  for (const { body, mark, taskId, debugGroupId } of debugCandidatesOf(store, "criteria-review", groupId)) {
    // Issue #419 (lifecycle): a judge the convergence pass archived (parent terminal), or one already done, can no longer
    // conclude -- terminal `failed` with the reason, never `debugging` for the rest of the group's life. A verdict the
    // judge did record (justified/restored) is kept.
    const terminal = terminalKindOf(body) !== null || body.status === "done";
    // Tester #419: a judge that can no longer conclude (its run failed, or its work is blocked at the group cap) is a
    // terminal `failed` with the reason, not `debugging` for the rest of the group's life.
    const unfinished = mark.settled === null
      ? anyTaskFailed(store, debugGroupId) ? "debug-task-failed" : debugGroupCapReached(store, debugGroupId) ? "group-cap-reached" : null
      : null;
    const state: CriteriaReviewState = mark.settled === null
      ? terminal ? "failed" : unfinished === null ? "debugging" : "failed"
      : mark.settled.state === "justified" || mark.settled.state === "restored" || mark.settled.state === "unfinished" ? mark.settled.state : "failed";
    const converged = terminal && mark.settled === null ? derivedTerminalReason(body) : null;
    const reason = mark.settled?.detail ?? converged ?? unfinished;
    const raiseLimitTo = reason === "group-cap-reached" ? debugGroupRaiseLimitTo(store, debugGroupId, body) : null;
    out.push({ taskId, debugGroupId, state, reason, ...(raiseLimitTo === null ? {} : { raiseLimitTo }) });
  }
  return out;
}
