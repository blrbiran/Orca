import type { ControlStore } from "../control/store.js";
import { ControlError } from "../control/errors.js";
import { readProjectionChanges, readProjectionState } from "../control/projectionJournal.js";
import { readGroupIntegration } from "../control/integrationScheme.js";
import { multiDirOf } from "../control/multiGroup.js";
import { readMultiLanding } from "../control/multiLandingRecord.js";
import { readSpendCapBlock } from "../control/spendCaps.js";
import { fullSuiteCommand } from "../control/fullSuite.js";
import { hasRequirementBlock } from "../control/requirementRecords.js";
import { awaitingPersonConfirm, type PersonConfirmCode } from "../control/autoConfirm.js";
import type { ImportDefaults } from "../control/planImport.js";
import { compareText, overviewSchema, type OverviewV1, type OverviewStepV1, type OverviewDestinationV1 } from "../control/webProtocol.js";
import { BUSY_WORK, budgetWaitOf, decodeRecoveryBlockerRow, readOverviewGroupSource, withoutFlowGroups, type GroupSourceCache } from "./controlViews.js";
import { withReadScope } from "../control/readScope.js";
import { membershipIds, type MembershipRead } from "../control/groupMembershipProjection.js";
import { closedJudgeWithoutVerdict } from "../control/systemDebugMark.js";
import { DEBUG_TASK_ID } from "../control/debugPlan.js";
import { repairableCeilingBlock } from "../control/driveRecord.js";

type Source = NonNullable<ReturnType<typeof readOverviewGroupSource>>;
const UNKNOWN_RUN = new Set(["unknown", "attempt-unknown", "attempt-proof-invalid"]);
const PRIORITY: Record<OverviewStepV1["kind"], number> = {
  "requirement-attention": 0, "task-attention": 0, "stop-review": 0, "recovery-review": 0, "integration-review": 0, "confirm-review": 0,
  "requirement-answer": 1, "requirement-review": 1, "budget-review": 2, "start-review": 3, "acceptance-warning": 4,
  // #337 §5.5: a noted review is shown like an acceptance warning -- a row, never "needs you".
  "review-note": 4,
};

/**
 * §9.2 (M-3): the reason a fired group waits, from the fire row the group's own `origin` names, or null when this group
 * was not fired by a schedule or its fire is not waiting. Synchronous and read-only, like every overview fact.
 */
function scheduledWaitingReason(store: ControlStore, groupId: string, body: Record<string, unknown>): string | null {
  const origin = body.origin as { kind?: unknown; scheduleId?: unknown; slot?: unknown } | undefined;
  if (origin?.kind !== "schedule" || typeof origin.scheduleId !== "string" || typeof origin.slot !== "number") return null;
  const row = store.db.prepare("SELECT reason FROM schedule_fires WHERE schedule_id=? AND slot=? AND group_id=? AND outcome='waiting' AND reason IS NOT NULL")
    .get(origin.scheduleId, origin.slot, groupId);
  return row === undefined ? null : `scheduled-waiting:${String(row.reason)}`;
}

/** Whether the project has adopted a full-suite command; settings that do not read say no (the row is only a warning). */
function projectHasFullSuite(store: ControlStore, repoId: string): boolean {
  try { return fullSuiteCommand(store, repoId) !== null; } catch { return false; }
}

type Add = (kind: OverviewStepV1["kind"], groupId: string | null, repoId: string | null, reason: string,
  destination: OverviewDestinationV1, identity: string, taskId?: string | null, runId?: string | null, ownerRequired?: boolean,
  fundingWait?: OverviewStepV1["fundingWait"]) => void;

/**
 * Tester follow-up K, item 1: THE needs-you rule. A group needs you exactly when the overview gives it a problem row --
 * one of these kinds -- and the summary's `needsYou` (what the Tasks list's "needs you" filter and the board's column
 * read) is computed from the same rows (`groupNeedsYou`), so Overview and Tasks cannot disagree. Seen from the person:
 *  - a stop that completed its handoff asks for no decision (only a stop still settling does; a pause they asked for is
 *    a state, #218);
 *  - a blocked task the escalation ladder is still debugging or rerunning is Orca's, not yet theirs (an exhausted
 *    ladder is theirs again);
 *  - a group stopped at a spend cap waits for their top-up, so it is theirs;
 *  - a blocked group, a start refused again and again, and a failed final acceptance are theirs too;
 *  - #552 (human ruling): a draft whose automatic confirm waits for a person (autoConfirm.ts PERSON_CONFIRM_CODES) is
 *    theirs -- a `confirm-review` row; a draft Orca will confirm itself is not.
 * `confirmDefaults` are the control config's import defaults the automatic confirm reads; undefined (no service, so the
 * defaults are unknown) leaves drafts out of the rule rather than reading every unlimited draft as defaults-missing.
 */
const PROBLEM_KINDS: ReadonlySet<OverviewStepV1["kind"]> = new Set(["requirement-attention", "task-attention", "stop-review", "recovery-review", "integration-review", "confirm-review"]);

function stepCollector(): { add: Add; values(): IterableIterator<OverviewStepV1> } {
  const rows = new Map<string, OverviewStepV1>();
  const add: Add = (kind, groupId, repoId, reason, destination, identity, taskId = null, runId = null, ownerRequired = false, fundingWait) => {
    const key = JSON.stringify([kind, groupId, identity]);
    rows.set(key, { key, kind, groupId, repoId, taskId, runId, reason, ownerRequired: ownerRequired || (rows.get(key)?.ownerRequired ?? false), destination,
      ...(fundingWait === undefined ? {} : { fundingWait }) });
  };
  return { add, values: () => rows.values() };
}

/** Why a group needs the person: its first problem row in the order Overview lists them (by row key). */
export type NeedsYouStep = Pick<OverviewStepV1, "kind" | "reason">;
/** The summary fields the rule above sets: the flag and, when a problem row raised it, that row (#749). */
export type NeedsYouFields = { needsYou: boolean; needsYouStep?: NeedsYouStep };

/** A group's steps and flag travel together, only after all its rules have read successfully. */
function collectGroupAttention(store: ControlStore, source: Source, confirmDefaults: ImportDefaults | null | undefined) {
  const collected = stepCollector();
  const confirmation = groupSteps(store, source, collected.add, confirmDefaults);
  const steps = [...collected.values()];
  let first: OverviewStepV1 | undefined;
  for (const step of steps) if (PROBLEM_KINDS.has(step.kind) && (first === undefined || step.key < first.key)) first = step;
  const fields: NeedsYouFields = first === undefined ? { needsYou: false } : { needsYou: true, needsYouStep: { kind: first.kind, reason: first.reason } };
  return { ...fields, fields, steps, confirmation };
}

/**
 * The summary's `needsYou` for one group, from the overview's own problem rows. Undefined when a stored fact the
 * overview needs does not read (the overview lists that group as an issue instead; callers then count it as needing you).
 */
export function groupNeedsYou(store: ControlStore, groupId: string, cache?: GroupSourceCache, confirmDefaults?: ImportDefaults | null): boolean | undefined {
  return groupNeedsYouFields(store, groupId, cache, confirmDefaults)?.needsYou;
}

function groupNeedsYouFields(store: ControlStore, groupId: string, cache?: GroupSourceCache, confirmDefaults?: ImportDefaults | null): NeedsYouFields | undefined {
  try {
    const source = readOverviewGroupSource(store, groupId, cache);
    return source === null ? { needsYou: false } : collectGroupAttention(store, source, confirmDefaults).fields;
  } catch { return undefined; }
}

/**
 * The summaries with `needsYou` set by the rule above. A group the overview could not read is listed there as an issue,
 * so it needs the person too (tester #668: the Web keeps no second rule for it).
 */
export function withNeedsYou<T extends { groupId: string }>(store: ControlStore, groups: T[], confirmDefaults?: ImportDefaults | null): Array<T & NeedsYouFields> {
  return groups.map((group) => ({ ...group, ...(groupNeedsYouFields(store, group.groupId, undefined, confirmDefaults) ?? { needsYou: true }) }));
}

/**
 * Tester #393(b): the summary's needs-you flags taken from an overview read that already computed them, instead of a
 * second walk that re-reads every group. A group the overview lists takes its flag; one it could not read (an issue)
 * needs the person (#668); one it deliberately skipped (an archived or closed group) has no problem row.
 */
export function withNeedsYouFromOverview<T extends { groupId: string }>(overview: Pick<OverviewV1, "groups" | "issues">, groups: T[]): Array<T & NeedsYouFields> {
  const needs = new Map(overview.groups.flatMap((group) => group.needsYou === undefined ? [] : [[group.groupId, group.needsYouStep === undefined
    ? { needsYou: group.needsYou } : { needsYou: group.needsYou, needsYouStep: group.needsYouStep }] as const]));
  const unread = new Set(overview.issues.flatMap((issue) => issue.groupId === null ? [] : [issue.groupId]));
  return groups.map((group) => ({ ...group, ...(needs.get(group.groupId) ?? { needsYou: unread.has(group.groupId) }) }));
}

function groupSteps(store: ControlStore, source: Source, add: Add, confirmDefaults: ImportDefaults | null | undefined) {
    const { summary, body, proposal, workItems, runs, blockers } = source;
    const { groupId, repoId } = summary;
    const workById = new Map(workItems.map(work => [work.workItemId, work]));
    const runById = new Map(runs.map(run => [run.runId, run]));
    const groupDestination = (region: Extract<OverviewDestinationV1, {kind:"group"}>["region"], taskId: string | null = null, runId: string | null = null): OverviewDestinationV1 =>
      ({ kind: "group", groupId, region, taskId, runId });
    const requirementDestination = (region: Extract<OverviewDestinationV1, {kind:"requirement"}>["region"]): OverviewDestinationV1 => ({kind:"requirement", groupId, region});
    const requirement = summary.requirement;
    const attendedRuns = new Set<string>();
    if (requirement !== undefined) {
      if (body.status === "clarifying" && requirement.roundState === "awaiting-answers") {
        add("requirement-answer", groupId, repoId, "awaiting-answers", requirementDestination("answers"), `round:${requirement.roundNo}`);
      }
      if (body.status === "clarifying" && requirement.draftState === "awaiting-review") {
        add("requirement-review", groupId, repoId, "awaiting-review", requirementDestination("draft"), `draft:${requirement.draftNo}`);
      }
      const reasons = new Set<string>();
      if (requirement.waiting !== null) reasons.add(requirement.waiting);
      if (requirement.reasonCode !== null) reasons.add(requirement.reasonCode);
      if (["failed", "interrupted"].includes(requirement.draftState ?? "")) reasons.add(`draft-${requirement.draftState}`);
      if (["failed", "interrupted"].includes(requirement.roundState ?? "") && body.status === "clarifying") reasons.add(`round-${requirement.roundState}`);
      if (requirement.usageUnknown && body.status === "clarifying") reasons.add("requirement-usage-unknown");
      if (requirement.exportState === "conflict") reasons.add("requirement-export-conflict");
      for (const reason of reasons) add("requirement-attention", groupId, repoId, reason, requirementDestination("problem"), `${requirement.draftNo ?? requirement.roundNo}:${reason}`, null, null, reason === "requirement-budget-exhausted");
      if (requirement.blockedRun !== null) {
        attendedRuns.add(requirement.blockedRun.runId);
        add("requirement-attention", groupId, repoId, requirement.blockedRun.reason ?? "requirement-run-blocked", requirementDestination("problem"), `run:${requirement.blockedRun.runId}`, null, requirement.blockedRun.runId);
      }
    }
    for (const blocker of blockers) {
      add("recovery-review", groupId, repoId, blocker.code,
        blocker.scope === "global" ? {kind:"recovery"} : groupDestination("problem", null, blocker.runId),
        JSON.stringify([blocker.scope, groupId, blocker.runId, blocker.code]), null, blocker.runId);
    }
    // Issue #218 (human ruling 2026-11-10): a pause the person asked for is not a queue item; a stop still settling is.
    // Tester follow-up K (the needs-you rule above): nor is a stop that completed its handoff -- nothing is left to decide.
    if (summary.stopState !== null && summary.stopState !== "paused" && summary.stopState !== "handoff-complete") add("stop-review", groupId, repoId, summary.stopState, groupDestination("problem"), `stop:${summary.stopMode}`);
    // Issue #216: the ledger flag and the active run that set it are one problem; the run's row (below) owns it, and the
    // group's row is said only when no active run explains the flag.
    const runOwnsUnknown = runs.some(run => run.active && (run.unknown.work || run.unknown.handoff));
    if (body.ledger.usageUnknown && body.status !== "clarifying" && !runOwnsUnknown) add("recovery-review", groupId, repoId, "usage-unknown", groupDestination("problem"), JSON.stringify(["group", groupId, null, "usage-unknown"]), null, null, true);
    const capBlock = readSpendCapBlock(store, groupId);
    if (capBlock !== null) add(body.status === "clarifying" ? "requirement-attention" : "task-attention", groupId, repoId, "spend-cap-blocked", body.status === "clarifying" ? requirementDestination("problem") : groupDestination("problem"), "spend-cap-blocked", null, null, true);
    const ladderHolds = new Set((summary.escalation ?? []).filter(entry => entry.state !== "exhausted").map(entry => entry.taskId));
    // A stored group block has its own row. A block derived from task counts already has task rows below.
    if (body.status === "blocked") add("task-attention", groupId, repoId, "group-blocked", groupDestination("problem"), "group-blocked");
    const refusal = summary.orchestration?.refusal;
    if (refusal?.persistent === true) add("task-attention", groupId, repoId, refusal.code, groupDestination("problem"), "start-refused-persistent");
    // Tester follow-up K, item 2 (human ruling ①): an acceptance that ran no full suite is a row while the project still
    // has none adopted -- a warning (not in PROBLEM_KINDS), so the group is not "needs you" for it.
    if (summary.acceptance?.warning === "full-suite-not-set" && !projectHasFullSuite(store, repoId)) add("acceptance-warning", groupId, repoId, "full-suite-not-set", groupDestination("problem"), "full-suite-not-set");
    // #668: the group's own problems are the summary's groupProblems (controlViews.ts groupProblemsOf, the one derivation
    // `group show`, `group brief` and the card render) -- one row each, never a reading of the records of its own. They are
    // a failed (or test-change-pending) acceptance, the same on the delivered commit (delivery tail spec D3), a review fix
    // that stopped, and a requirement review that did not pass (tester #334/#336): each holds the group short of done until
    // a person answers it. The identity carries the first answer, which names the tip or commit, so two never merge.
    for (const problem of summary.groupProblems ?? []) add("task-attention", groupId, repoId, problem.code, groupDestination("problem"), `group-problem:${problem.code}:${problem.next[0] ?? ""}`);
    // #337 §5.5 (human: 「不要卡在」): a folder or multi-directory group's review that did not pass is noted -- a warn row in
    // the group's Problems region, not in PROBLEM_KINDS: nothing waits on the person, and the group is not held.
    const reviewNoteCode = summary.requirementReview?.note;
    if (reviewNoteCode !== undefined) add("review-note", groupId, repoId, reviewNoteCode, groupDestination("problem"), "requirement-review-noted");
    // Tester #328 residual: a decision a task's agent recorded that the landing refused to tier 0 waits for a person to
    // approve or reject it (the task's decisions, or `orca decision approve|reject`); the row names how many, per task.
    for (const { taskId, count } of summary.card?.tier0Pending ?? []) add("task-attention", groupId, repoId, `decision-tier0-pending:${count}`, groupDestination("problem", taskId), `tier0-decisions:${taskId ?? ""}`, taskId);
    const closedJudge = closedJudgeWithoutVerdict(body.status, summary.systemDebug, () => runs.some(run => run.active));
    for (const work of workItems) {
      const run = work.currentRunId == null ? undefined : runById.get(work.currentRunId);
      if (closedJudge && work.taskId === DEBUG_TASK_ID) {
        if (run !== undefined && repairableCeilingBlock(run, Number(run.active))) {
          add("recovery-review", groupId, repoId, "checkpoint-id-conflict", groupDestination("problem", work.taskId, run.runId), `run:${run.runId}`, work.taskId, run.runId);
        }
        continue;
      }
      const budgetWait = budgetWaitOf(store, groupId, work.taskId ?? work.workItemId, work);
      if (budgetWait?.cause === "group-cap-waiting") continue;
      if (budgetWait !== null || work.status === "blocked" || work.status === "held" || run?.state === "blocked") {
        if (run !== undefined) attendedRuns.add(run.runId);
        // The needs-you rule: a task the escalation ladder is still debugging or rerunning is Orca's, not yet yours.
        const reason = budgetWait?.cause ?? run?.drive?.blockedReason ?? run?.failureCode ?? `task-${work.status === "held" ? "held" : "blocked"}`;
        if (work.taskId === null || !ladderHolds.has(work.taskId)) add("task-attention", groupId, repoId, reason, groupDestination("problem", work.taskId, run?.runId ?? null), `task:${work.taskId}:${run?.runId ?? ""}`, work.taskId, run?.runId ?? null, false, budgetWait?.fundingWait);
      }
      if (work.status === "start-unknown" && run === undefined) add("recovery-review", groupId, repoId, "start-unknown", groupDestination("problem", work.taskId), `task:${work.taskId}:start-unknown`, work.taskId);
    }
    for (const run of runs) {
      if (!run.active) continue;
      if (UNKNOWN_RUN.has(run.state) || run.unknown.work || run.unknown.handoff) {
        const reason = run.unknown.work || run.unknown.handoff ? "usage-unknown" : run.failureCode ?? run.state;
        add("recovery-review", groupId, repoId, reason, groupDestination("problem", run.taskId, run.runId), JSON.stringify(["run", groupId, run.runId, reason]), run.taskId, run.runId, run.unknown.work || run.unknown.handoff);
      }
      if (run.state === "blocked" && !attendedRuns.has(run.runId)) {
        const reason = run.drive?.blockedReason ?? run.failureCode ?? "run-blocked";
        add("recovery-review", groupId, repoId, reason, groupDestination("problem", run.taskId, run.runId), JSON.stringify(["run", groupId, run.runId, reason]), run.taskId, run.runId);
      }
    }
    const integration = readGroupIntegration(body);
    if (integration?.state === "conflict" || integration?.state === "blocked") add("integration-review", groupId, repoId, integration.reason ?? `integration-${integration.state}`, groupDestination("integration"), `integration:${integration.schemeHash}`, null, null, true);
    // Dir-requirements spec §9.3: a stopped (or missing, or failed) placement is a needs-you row on the group's
    // integration region, which shows the placement block instead of the scheme picker.
    const placement = summary.placement;
    if (placement !== undefined) {
      const reason = ({ "folder-changed": "dir-folder-changed", "folder-unwritable": "dir-folder-unwritable", "folder-missing": "dir-folder-missing", failed: "dir-placement-failed" } as Record<string, string | undefined>)[placement.state];
      if (reason !== undefined) add("integration-review", groupId, repoId, reason, groupDestination("integration"), `placement:${placement.state}:${placement.watch ?? placement.detail ?? ""}`, null, null, true);
    }
    // Multi-directory projects spec §9.4, §9.5: a landing that stopped or partly landed is the person's, on the same region.
    const multi = multiDirOf(body);
    const landing = multi === null ? null : readMultiLanding(multi.landing);
    if (landing !== null) {
      const failed = landing.failedKey ?? "";
      if (landing.state === "partial") add("integration-review", groupId, repoId, "multi-dir-partially-landed", groupDestination("integration"), `multi-landing:partial:${failed}:${landing.reason ?? ""}`, null, null, true);
      else if (landing.state === "blocked") add("integration-review", groupId, repoId, "multi-dir-precheck-failed", groupDestination("integration"), `multi-landing:blocked:${failed}:${landing.reason ?? ""}`, null, null, true);
      else if (landing.state === "folder-changed" || landing.state === "folder-unwritable") {
        const reason = landing.state === "folder-changed" ? "dir-folder-changed" : "dir-folder-unwritable";
        add("integration-review", groupId, repoId, reason, groupDestination("integration"), `multi-landing:${landing.state}:${failed}`, null, null, true);
      }
    }
    // #552: the confirm a person must take over, at the preparation region where its button is; it is that draft's one
    // step, so the plain budget row below is not said beside it.
    const confirmCode = confirmDefaults === undefined ? null : awaitingPersonConfirm(store, body as Record<string, unknown>, confirmDefaults);
    if (confirmCode !== null) add("confirm-review", groupId, repoId, confirmCode, groupDestination("preparation"), `confirm:${proposal?.proposalVersion ?? ""}`);
    if (proposal?.state === "editable" && confirmCode === null && summary.systemDebug === undefined) {
      // §9.2 (M-3): a fired group's waiting fire names why it waits; the step stays the budget review at the budget region.
      const scheduled = scheduledWaitingReason(store, groupId, body);
      add("budget-review", groupId, repoId, scheduled ?? "proposal-editable", groupDestination("preparation"), `proposal:${proposal.proposalVersion}`, null, null, integration !== null);
    }
    const pendingWake = store.db.prepare("SELECT kind FROM scheduler_wakes WHERE group_id=? AND delivered=0").all(groupId)
      .some(row => ["start", "no-start", "resume", "continuation"].includes(String(row.kind)));
    const claimable = workItems.some(work => work.status === "ready" && work.dependsOn.every(id => workById.get(id)?.status === "done"));
    const executionBusy = workItems.some(work => BUSY_WORK.has(work.status)) || runs.some(run => run.active);
    if (summary.state === "ready" && proposal?.state === "confirmed" && proposal.executionSnapshotHash !== null
      && claimable && !executionBusy && !pendingWake && !store.dispatchBlocked && !body.ledger.usageUnknown
      && summary.stopState === null && !summary.claimBlocked && capBlock === null
      && (!hasRequirementBlock(body as {requirement?:unknown}) || requirement?.exportState === "done")) {
      add("start-review", groupId, repoId, "ready-to-start-review", groupDestination("dispatch"), `proposal:${proposal.proposalVersion}`);
    }
    return confirmCode;
}

/**
 * Tester #393(a): the groups an incremental read has to walk -- null for every visible group (a complete read), or the
 * changed ids the journal names, minus flow runs' groups (shown by the run page, as in a complete read). Empty means
 * nothing moved: the caller answers the tiny shape the summary answers for an unchanged since.
 */
function overviewGroupIds(store: ControlStore, changes: ReturnType<typeof readProjectionChanges> | null): string[] | null {
  if (changes === null || changes.resetRequired) return null;
  const ids = changes.groups.map((group) => group.groupId);
  if (ids.length === 0) return [];
  return withoutFlowGroups(store, ids);
}

/** Synchronous, request-local stored facts only. Navigation never asserts command eligibility. `sinceChangeSeq`: only
 * the groups that moved since it, or -- when none did -- the tiny empty shape the summary also answers. */
export function readControlOverview(store: ControlStore, epoch: string, sinceChangeSeq: number | null = null, cache?: GroupSourceCache, confirmDefaults?: ImportDefaults | null, selected?: OverviewSelection, membership?: MembershipRead, confirmations?: Map<string, PersonConfirmCode | null>): OverviewV1 {
  return withReadScope(store, () => readControlOverviewScoped(store, epoch, sinceChangeSeq, cache, confirmDefaults, selected, membership, confirmations));
}

type OverviewSelection = { groupIds: readonly string[]; changeSeq: number; groupFactsOnly?: true };
function readControlOverviewScoped(store: ControlStore, epoch: string, sinceChangeSeq: number | null, cache?: GroupSourceCache, confirmDefaults?: ImportDefaults | null, selected?: OverviewSelection, membership?: MembershipRead, confirmations?: Map<string, PersonConfirmCode | null>): OverviewV1 {
  const changes = sinceChangeSeq === null || selected !== undefined ? null : readProjectionChanges(store, sinceChangeSeq);
  const changed = selected?.groupIds ?? overviewGroupIds(store, changes);
  const changeSeq = selected?.changeSeq ?? changes?.changeSeq ?? readProjectionState(store).changeSeq;
  if (changed !== null && changed.length === 0) return overviewSchema.parse({ schema: "orca-control-overview-v1", epoch, changeSeq, groups: [], steps: [], issues: [] });
  const groups: OverviewV1["groups"] = [], issues: OverviewV1["issues"] = [];
  const steps: OverviewStepV1[] = [];
  const observed = confirmations === undefined ? undefined : new Map<string, PersonConfirmCode | null>();
  // Flow engine spec §6.2: a flow run's groups are shown by its run page (Task 16), not here.
  // #644 §9.5 A0: a complete read walks the card set (open + diagnostic), never the archived history.
  const rows = (changed ?? membershipIds(store, "cards", membership)).map((id) => ({ id }));
  for (const row of rows) {
    const groupId = String(row.id);
    let repoId: string | null = null;
    try {
      const source = readOverviewGroupSource(store, groupId, cache);
      if (source === null) continue;
      repoId = source.summary.repoId;
      if (source.summary.archived) continue;
      const attention = collectGroupAttention(store, source, confirmDefaults);
      for (const step of attention.steps) steps.push(step);
      groups.push({ ...source.summary, ...attention.fields });
      if (source.summary.state === "draft" && confirmDefaults !== undefined) observed?.set(groupId, attention.confirmation);
    } catch (error) {
      issues.push({ groupId, repoId, reason: error instanceof ControlError ? error.detail ?? error.code : "stored-group-invalid" });
    }
  }
  // The scoped health reader obtains global facts from its separate blocker authority scan.
  if (selected?.groupFactsOnly !== true) {
    // Ownerless global recovery stays ownerless. A service safety latch is observable even without a blocker row.
    const global = stepCollector();
    for (const row of store.db.prepare("SELECT group_id,run_id,scope,code,body FROM recovery_blockers WHERE scope='global' AND group_id IS NULL ORDER BY id").all()) {
      try {
        const blocker = decodeRecoveryBlockerRow(row,"ownerless-global");
        global.add("recovery-review", null, null, blocker.code, {kind:"recovery"}, JSON.stringify(["global", null, blocker.runId, blocker.code]), null, blocker.runId);
      } catch {
        issues.push({groupId:null,repoId:null,reason:"recovery-blocker-invalid"});
      }
    }
    if (store.dispatchBlocked) global.add("recovery-review", null, null, "dispatch-blocked", {kind:"recovery"}, JSON.stringify(["global", null, null, "dispatch-blocked"]));
    // Group dead-ends spec 2026-12-23 D1: an unwritten publication leaves dispatch open, and is still the person's to see.
    else if (store.dispatchObligations.length > 0) global.add("recovery-review", null, null, "publication-unresolved", {kind:"recovery"}, JSON.stringify(["global", null, null, "publication-unresolved"]));
    for (const step of global.values()) steps.push(step);
  }
  const overview = overviewSchema.parse({ schema:"orca-control-overview-v1", epoch, changeSeq, groups,
    steps: steps.sort((a,b) => PRIORITY[a.kind] - PRIORITY[b.kind] || compareText(a.key,b.key)), issues });
  if (observed !== undefined && confirmations !== undefined) for (const [groupId, verdict] of observed) confirmations.set(groupId, verdict);
  return overview;
}
