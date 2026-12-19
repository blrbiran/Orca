import { ideaShapeLine, type IdeaShapeFinding } from "../../control/ideaCodeShapes.js";
import { runMemoryLine, type RunMemoryView } from "../../memory/memoryState.js";
import { confirmWait } from "../confirmWait.js";
/**
 * CLI v2 plan Task 3: the read rows (spec §4). A row with one path prints that GET's body verbatim under --json; a
 * composed row (spec §14 R6 run show, proposal/task/project show) builds its body from the reads it names.
 */
import { stripVTControlCharacters } from "node:util";
import { EntryRejection } from "../../entry/envelope.js";
import type { GroupSummaryField } from "../../control/webProtocol.js";
import { readFailureCode, readRunGroup, resolveGroupId } from "../narrowReads.js";
import { PanelAnswer } from "../panelAnswer.js";
import { ProjectNotMounted } from "../resolve.js";
import type { CommandDef, FlagDef, PositionalDef, ReadMapping, WriteContext } from "../types.js";
import { compact, CUT_HINT, field, isoTime, scalarText, text } from "./format.js";
import { acceptanceLines, groupProblemLines, contextHandoffLines, deliveryLines, deliveryQuestionLines, emptyResultLines, keptLines, type KeptSummary, workingTreeLines, type WorkingTreeView, sessionCleanupLines, workerLostLines, formatWithUnestimated, fundingLines, groupInstructionLines, historyLines, noChangeLines, proposalDocument, reviewLines, softCeilingLines, unestimatedLines, withFunding, criteriaReviewLines, type EmptyResultRun, type EstimateHistory, type NoChangeItem } from "./verbs.js";
import type { FormatFailureWork } from "../../panel/formatFailureWork.js";
import { rejectsOutputSchema } from "../../shared/structuredOutputHint.js";
import { MODEL_UNAVAILABLE_CAUSE, modelUnavailableCommand, NARRATION_ONLY_CAUSE, recoveryRetryCommand } from "../../control/driveRecord.js";
import { REPEATED_FAILURE_STOP } from "../../shared/repeatedFailureStop.js";
import { offPlanWriteText, type OffPlanWrite } from "../../control/offPlanWrites.js";
import { goalPathLine, impliedPathAddedLine, impliedPathLine, requirementUnitLine, type GoalPathOutsideTargets, type ImpliedPathAddition, type ImpliedPathOutsideTargets, type RequirementUnitProblem } from "../../control/splitImpliedPaths.js";
import { deliveryProblemLine, type DeliveryProblem } from "../../control/requirementDelivery.js";
import { explainSplitReason } from "../../control/splitReasonMeaning.js";
import { AGENT_QUOTA_REASON } from "../../control/requirementSchemas.js";
import { truncateUtf8 } from "../../control/requirementOverview.js";
import { activeRunLines, phaseEndBudgetLines, runUsageLines, taskCostLine, type UsageRun } from "./usageLines.js";
import { sumCheckRetries, viewTaskCost, type TaskCost } from "../../shared/taskCost.js";
import { runUsageDetailLines, type UsageDetailLine } from "./usageDetailLines.js";
import { ORPHAN_DETAILS_FLAG } from "../stateDirFlags.js";

type Row = Omit<CommandDef, "access" | "mapsTo" | "examples" | "format" | "flags" | "positionals"> & {
  positionals?: PositionalDef[]; flags?: FlagDef[]; examples?: string[]; format?: CommandDef["format"];
  paths: ReadMapping["paths"]; compose?: ReadMapping["compose"];
};
const read = (row: Row): CommandDef => ({
  domain: row.domain, action: row.action, summary: row.summary, positionals: row.positionals ?? [], flags: row.flags ?? [], access: "open",
  mapsTo: { kind: "read", paths: row.paths, ...(row.compose === undefined ? {} : { compose: row.compose }) },
  examples: row.examples ?? [], format: row.format ?? ((body) => text(body)),
  ...(row.next === undefined ? {} : { next: row.next }),
  ...(row.answersUnmounted === true ? { answersUnmounted: true } : {}),
});
const GROUP: PositionalDef = { name: "group", summary: "a group id or a unique prefix", required: true };
const TASK: PositionalDef = { name: "task", summary: "a task id or a unique prefix", required: true };
const RUN: PositionalDef = { name: "run", summary: "a run id", required: true };
const ids = (context: WriteContext, name: string): string => context.ids[name]!;
const suiteCountNotice = Symbol("suite-count-notice");

type CountPair = import("zod").infer<typeof import("../../control/webProtocol.js").suiteCountEvidenceWithBriefSchema>;

function countPairMatches(groupId: string, pair: CountPair): boolean {
  const brief = pair.brief;
  if (pair.groupId !== groupId || brief.groupId !== groupId || brief.projectionSeq !== pair.projectionSeq) return false;
  const tipMatches = (tip: typeof pair.tip): boolean => {
    const record = brief.acceptance;
    if (tip.state === "not-recorded") return record === undefined;
    if (record === undefined || record.tip !== tip.tip || record.at !== tip.at) return false;
    if (tip.state === "not-run") return record.result === "not-run" && record.why === tip.why;
    if (tip.state === "evidence-unknown") return record.fullSuite === undefined;
    if (tip.state === "suite-not-set") return record.fullSuite?.command === null;
    if (tip.state === "suite-not-run") return record.fullSuite?.command != null && record.fullSuite.exits.length === 0;
    return tip.state === "unverified" && record.fullSuite !== undefined && record.fullSuite.command === tip.command && record.fullSuite.exits.length > 0;
  };
  if (!tipMatches(pair.tip)) return false;
  const delivered = pair.delivered;
  if (delivered.state === "no-target" || delivered.state === "record-not-current") return true;
  const record = brief.deliveredAcceptance;
  if (record === undefined || record.tip !== delivered.tip || record.commit !== delivered.commit || record.at !== delivered.at) return false;
  if (delivered.state === "same-tree") return record.result === "not-needed" && record.why === "same-tree"
    && (delivered.source.state === "not-recorded"
      ? brief.acceptance?.tip !== delivered.tip
      : delivered.source.tip === delivered.tip && tipMatches(delivered.source));
  if (delivered.state === "not-needed") return record.result === "not-needed" && record.why !== "same-tree";
  if (record.result === "not-needed") return false;
  if (delivered.state === "evidence-unknown") return record.evidence?.suiteTests === undefined;
  if (delivered.state === "suite-not-run") return record.evidence?.suiteTests?.length === 0;
  return (record.evidence?.suiteTests?.length ?? 0) > 0;
}

async function readCountPair(c: WriteContext): Promise<CountPair | null> {
  try {
    const { suiteCountEvidenceBriefOmittedSchema, suiteCountEvidenceWithBriefSchema } = await import("../../control/webProtocol.js");
    const answer = await c.read(`groups/${ids(c, "group")}/suite-count-evidence?include=brief-v1`);
    const omitted = suiteCountEvidenceBriefOmittedSchema.safeParse(answer);
    if (omitted.success) {
      // #616 remainder: the panel left its brief out because it failed the brief's schema; say where, keep the primary view.
      const at = omitted.data.briefOmitted.paths.length === 0 ? "" : ` at ${omitted.data.briefOmitted.paths.join(", ")}`;
      c.io.stderr(`suite-count advisory unavailable: the panel's brief does not match its schema${at} (brief-schema-mismatch)\n`);
      return null;
    }
    const result = suiteCountEvidenceWithBriefSchema.safeParse(answer);
    if (!result.success || !countPairMatches(ids(c, "group"), result.data)) {
      c.io.stderr("suite-count advisory unavailable: invalid or inconsistent response\n");
      return null;
    }
    return result.data;
  } catch (error) {
    const code = readFailureCode(error);
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    const reason = status === 404 && code === "route-not-found" ? "unsupported panel" : typeof status === "number" ? `${status} ${code}` : code === "unreadable" ? "network or transport error" : code;
    c.io.stderr(`suite-count advisory unavailable: ${reason}\n`);
    return null;
  }
}

function countNoticeLines(pair: CountPair): string[] {
  const { tip, delivered } = pair;
  return [
    tip.state === "unverified" ? "Suite test-count completeness was not verified." : tip.state === "evidence-unknown" ? "Suite test-count evidence is unavailable." : tip.state === "suite-not-run" ? "The configured suite has no recorded attempts." : "",
    delivered.state === "unverified" ? "Delivered suite test-count completeness was not verified." : delivered.state === "evidence-unknown" ? "Delivered suite test-count evidence is unavailable." : delivered.state === "suite-not-run" ? "The delivered tree has no recorded suite attempts." : delivered.state === "record-not-current" ? "The current delivery has no matching acceptance record." : delivered.state === "same-tree" ? delivered.source.state === "not-recorded" ? "The delivered tree matches the tip, but the tip's count evidence is unavailable." : "The delivered tree matches the tip; its count notice uses the tip's evidence." : "",
  ].filter(Boolean);
}

/**
 * Stuck-runs spec 2026-11-17 S4: every other field prints as the generic text did, byte for byte; a held task gets whole
 * lines, since its row (two commands) is longer than the generic one-line item, which is cut at 160 characters.
 */
function recoveryList(body: unknown): string {
  const { reviewFixStops, heldTasks, ceilingStops, unresolvedRuns, integrationBlocked, finishedHidden, ...rest } = (body ?? {}) as { reviewFixStops?: Array<{ groupId: string; taskId: string; runId: string; reason: string; next: string[] }>;
    heldTasks?: Array<{ groupId: string; taskId: string; runId: string; continuable: boolean; next: string[] }>;
    ceilingStops?: Array<{ groupId: string; taskId: string; runId: string; cause: string; next: string[] }>;
    unresolvedRuns?: Array<{ groupId: string; taskId: string; runId: string; code: string; next: string[] }>;
    integrationBlocked?: Array<{ groupId: string; delivery: string; reason: string; next: string }>; finishedHidden?: number };
  const lines = [text(rest)];
  if (reviewFixStops !== undefined && reviewFixStops.length > 0) {
    lines.push("reviewFixStops:");
    for (const row of reviewFixStops) {
      lines.push(`  - ${row.groupId} ${row.taskId}: ${row.reason} (run ${row.runId})`);
      for (const command of row.next) lines.push(`    next: ${command}`);
    }
  }
  // Tester #434: a delivery the record says was refused, whole lines like a held task's, with the command that retries it.
  if (integrationBlocked !== undefined && integrationBlocked.length > 0) {
    lines.push("integrationBlocked:");
    for (const row of integrationBlocked) {
      lines.push(`  - ${row.groupId}: ${row.delivery} delivery refused: ${row.reason}`);
      lines.push(`    next: ${row.next}`);
    }
  }
  // Tester #372: the finished handoff rows the default read leaves out.
  if (finishedHidden !== undefined) lines.push(`${finishedHidden} finished handoff row${finishedHidden === 1 ? "" : "s"} hidden (orca recovery list --all shows them)`);
  if (heldTasks !== undefined) {
    lines.push("heldTasks:");
    for (const row of heldTasks) {
      lines.push(`  - ${row.groupId} ${row.taskId}: held after run ${row.runId} stopped${row.continuable ? " (its checkpoint can be continued)" : ""}`);
      for (const command of row.next) lines.push(`    next: ${command}`);
    }
  }
  // #478 §5.4: a task waiting after a live-ceiling stop, with every way on, in whole lines as a held task's.
  if (ceilingStops !== undefined) {
    lines.push("ceilingStops:");
    for (const row of ceilingStops) {
      lines.push(`  - ${row.groupId} ${row.taskId}: run ${row.runId} stopped at the live ceiling (${row.cause === "group" ? "the group's token limit" : "its pause line"}) and waits`);
      for (const command of row.next) lines.push(`    next: ${command}`);
    }
  }
  // Stuck-runs spec S4 (third bullet), S2: a run a stop could not end, still running, in whole lines as a held task's.
  if (unresolvedRuns !== undefined) {
    lines.push("unresolvedRuns:");
    for (const row of unresolvedRuns) {
      lines.push(`  - ${row.groupId} ${row.taskId}: run ${row.runId} is still running (${row.code === "abandon-unresolved" ? "abandoned, ccloop did not stop it within the grace" : "its handoff's outcome is unknown"})`);
      for (const command of row.next) lines.push(`    next: ${command}`);
    }
  }
  return lines.join("\n");
}
/**
 * Tester #348 review: a run the read schema cannot decode, on a whole line (the compact line cut it off). The brief's
 * entries name their task (`taskId` null: the run is on no task); a task's own entries leave it out.
 */
type UnreadableRunEntry = { runId: string; taskId?: string | null; reason: string };
/**
 * Tester #552: the brief's next step for a draft group, only when a person must take it. `awaitingConfirm` (autoConfirm.ts
 * PERSON_CONFIRM_CODES) is set exactly then; without it something else moves the draft (Orca's automatic confirm, the
 * agent that created the group, a running estimate) or another line names the step (a resume), so no confirm is printed.
 */
function draftConfirmLines(groupId: string, state: unknown, awaitingConfirm: unknown): string[] {
  if (state !== "draft" || typeof awaitingConfirm !== "string") return [];
  // The same wording `orca status` prints for this wait (confirmWait.ts).
  const wait = confirmWait(groupId, awaitingConfirm);
  return [`next: ${wait.command}   (${groupId} ${wait.why}; orca proposal show ${groupId} shows its budget first)`];
}

/**
 * Tester #479: the brief's `budget-headroom-zero:<n>` warning (controlApi.ts) as a line with the arithmetic and the way on;
 * the headroom stayed a JSON field nobody read while a "parallel" pair ran one at a time.
 */
export function budgetHeadroomLines(body: unknown): string[] {
  const warning = ((field(body, "warnings") as unknown[] | undefined) ?? []).find((w): w is string => typeof w === "string" && w.startsWith("budget-headroom-zero:"));
  if (warning === undefined) return [];
  const n = Number(warning.slice("budget-headroom-zero:".length));
  const budget = (field(body, "card") as { budget?: { usedTokens: number; limitTokens: number | null; reservedTokens: number } } | undefined)?.budget;
  const groupId = field(body, "groupId");
  const figures = budget === undefined ? "" : ` (limit ${budget.limitTokens ?? "none"}, used ${budget.usedTokens}, reserved ${budget.reservedTokens} by running lanes and allocations)`;
  return [`warning: ${warning}: ${n} ready task${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} for budget -- the group's headroom is 0${figures}; claimed when a running lane ends, or raise the limit: orca group set-limit ${typeof groupId === "string" ? groupId : "<group>"} --limit <higher> --as-person`];
}
/**
 * Tester #726: an archived (or closed) group's stored lifecycle fields -- the status it was archived at, its stop, its
 * task counts and its orchestration -- are history, not the group's state now. The brief's text view sets them under one
 * `as archived:` heading after the rest; a live group's text and every group's --json keep them in place.
 */
const ARCHIVED_HISTORY_KEYS = ["storedState", "stopMode", "stopState", "counts", "orchestration"] as const;
function briefText(body: unknown): string {
  // Tester #741: the runs under way have their own lines; the generic dump does not print them again.
  const state = field(body, "state");
  if (state !== "archived" && state !== "closed") return text(body, "", new Set(["activeRuns"]));
  const history = Object.fromEntries(ARCHIVED_HISTORY_KEYS.flatMap((key) => field(body, key) === undefined ? [] : [[key, field(body, key)]]));
  const rest = text(body, "", new Set(["activeRuns", ...ARCHIVED_HISTORY_KEYS]));
  return Object.keys(history).length === 0 ? rest : `${rest}\nas ${state}:\n${text(history, "  ")}`;
}

/**
 * Tester #500: `card` is printed through compact()'s 160-character cut, which truncated a first failure's `next`
 * command. Its cause and whole command get their own lines; with no `next`, the cause alone (never an empty `next:`).
 */
export function firstFailureLines(body: unknown): string[] {
  const failure = (field(body, "card") as { firstFailure?: { taskId: string; cause: string; next?: string; alternatives?: string[]; failingCommand?: string } | null } | undefined)?.firstFailure;
  if (failure === undefined || failure === null) return [];
  // Tester #726: an archived group's failure is history, not a current state.
  const label = field(body, "state") === "archived" ? "last failure (archived)" : field(body, "state") === "blocked" ? "problem" : "failure";
  // Tester #605: a settled required check's owner also has a second exit (accept its last attempt), on its own line.
  return [`${label}: ${failure.cause} — task ${failure.taskId}`,
    ...(typeof failure.failingCommand === "string" ? [`  Failed check: ${failure.failingCommand}`] : []),
    ...(typeof failure.next === "string" && failure.next !== "" ? [`  next: ${failure.next}`] : []),
    ...(failure.alternatives ?? []).map((command) => `  or: ${command}`)];
}
function unreadableRunLines(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  return (entries as UnreadableRunEntry[]).map(({ runId, taskId, reason }) =>
    `run ${runId}${taskId === undefined ? "" : taskId === null ? " (no task)" : ` (task ${taskId})`} is unreadable: ${reason}`);
}

/**
 * Pre-existing failures spec L4 (#341): each check already known red at the group's base, in the spec's words, naming where
 * Orca learned it (a group's acceptance, or a task's base run) and when (UTC date).
 */
type KnownRedEntry = { command: string; source: "acceptance" | "base-check"; groupId: string; taskId?: string; at: number };
function knownRedAtBaseLines(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  return (entries as KnownRedEntry[]).map(({ command, source, groupId, taskId, at }) => {
    const date = isoTime(at).slice(0, 10);
    const where = source === "acceptance" ? `group ${groupId}'s acceptance` : `task ${taskId ?? "?"} of group ${groupId}, run at the base`;
    return `At this group's base, \`${command}\` was red (${where}, ${date})`;
  });
}

/** Tester #402: an unanswered pre-existing failure, as the brief names it, with the command that answers it. */
type PreexistingWaitingEntry = ReturnType<typeof import("../../control/preexistingFailure.js").preexistingFailureWaiting>[number];
function preexistingFailureWaitingLines(entries: unknown, groupId: string, state: { acceptance?: string; review?: string; archived?: boolean } = {}): string[] {
  if (!Array.isArray(entries)) return [];
  // Tester #599: what to run after answering, from the group's own state -- a failed acceptance is rechecked (recheck
  // refuses one that did not fail), and a review that did not pass is rerun so it reads the answer (rerun refuses any
  // other review state). A review yet to run reads the answer by itself, so nothing more is named then.
  const steps = [...(state.acceptance === "failed" ? [`orca group recheck ${groupId}`] : []),
    ...(state.review === "not-passed" ? [`orca group review-rerun ${groupId} --note '<after answering the pre-existing failure>'`] : [])];
  const afterAnswering = steps.length === 0 ? "" : `; then ${steps.join(", then ")}`;
  const naming = (command: string): string => /^`([^`]+)`/.exec(command)?.[1] ?? command;
  const answerCommand = (command: string, answers = "<allow-fix|relative|edit-requirement>"): string =>
    `orca group preexisting-failure ${groupId} --command "${naming(command)}" --answer ${answers} --as-person`;
  return (entries as PreexistingWaitingEntry[]).flatMap(({ command, answerable, onlyRerunUsesIt, verificationNote, explanations }) => {
    const report = verificationNote === undefined ? command : `${command} (${verificationNote})`;
    // Tester #504: a finished group's row is recorded, not waited on; the answer command stays reachable for a rerun.
    // Paid acceptance (session f2558b8e): only a review that did not pass can be rerun, and an archived group is not; on
    // any other finished group nothing would read an answer, so the row is a fact with no command to answer it.
    const line = onlyRerunUsesIt === true
      ? state.review === "not-passed" && state.archived !== true
        ? `A pre-existing failure is recorded; a review-rerun would use this answer: ${report}; ${answerCommand(command)}${afterAnswering}`
        : `A pre-existing failure is recorded (the group is finished${state.archived === true ? " and archived" : state.review === undefined ? "" : `, its requirement review ${state.review}`}; no review will read an answer): ${report}`
      : answerable
        // #719: nothing waits on the answer; without one the review judges by the accepted requirement, and only allow-fix
        // changes its verdict (requirementReview.ts relativePasses).
        // Tester #719 (remainder): relative restates what the accepted requirement already says, so the one answer worth
        // offering here is the one that changes the verdict; the CLI still takes the others.
        ? `A pre-existing failure is reported; answering is optional (without an answer the requirement review judges it by the accepted requirement; answer allow-fix only to permit the change that repaired it): ${report}; ${answerCommand(command, "allow-fix")}${afterAnswering}`
        : `A pre-existing failure is reported for information only (no requirement review to answer): ${report}`;
    return [line, ...(explanations ?? []).flatMap((by) => {
      const lines = stripVTControlCharacters(by.said).replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "").split(/\r\n|\r|\n/);
      const bounded = lines.length <= 16 ? lines : [...lines.slice(0, 15), lines.slice(15).join("\\n")];
      return bounded.map((text) => `Reported explanation for ${command} by task ${by.taskId} (run ${by.runId}): ${text}`);
    })];
  });
}

/** Tester #348 review: a quota probe's verdict on a whole line in `run show`; nothing for any other run. */
type ProbeVerdictView = { verdict: string; cause: string | null; detail: string | null; errorCode: string | null };
function probeVerdictLines(run: { purpose?: string; probeVerdict?: ProbeVerdictView } | undefined): string[] {
  const v = run?.probeVerdict;
  if (v === undefined) return [];
  return [`verdict: ${v.verdict} (${run?.purpose ?? "quota-probe"})${v.cause === null ? "" : `, cause ${v.cause}`}${v.errorCode === null ? "" : `, error ${v.errorCode}`}${v.detail === null ? "" : `, detail: ${v.detail}`}`];
}

/** `orca proposal show`'s unestimated-default lines, read in compose from the group view (Dogfood run 3 F23). */
let proposalNote: string[] = [];

interface GroupView { summary: { groupId: string; repoId?: string; state?: string; commandRevision: number; completion?: { done: number; total: number }; counts?: Record<string, number>; stopState?: string | null; executionPending?: boolean; overGrant?: boolean; archived?: boolean; recoveryBlockerCount?: number; projectionSeq?: number }; proposal: unknown; allocations: unknown[]; ledger: { groupLimit: unknown }; workItems: Array<{ taskId: string }>; runs: Array<{ runId: string; taskId: string | null }> }
interface Summary { groups: Array<{ groupId: string; repoId?: string; state?: string; storedState?: string; commandRevision?: number; goal?: string; counts?: { running?: number; blocked?: number; done?: number; idle?: number; waiting?: number; settling?: number }; completion?: { done: number; total: number }; stopState?: string | null; overGrant?: boolean; archived?: boolean; archiveKind?: "archived" | "closed" }> }

/**
 * Spec §14 R6: the group holding a run -- the one --group names, else the run's own (narrowReads.ts readRunGroup).
 * Tester follow-up E §3 (#242): a named group must list the run too; no server route takes a group and a run together,
 * so this is the only membership check, and it runs before the run's activity or evidence is read.
 */
async function groupOfRun(context: WriteContext, runId: string): Promise<string> {
  const named = context.args.flags.group;
  if (typeof named === "string") {
    const groupId = await resolveGroupId(context.read, named);
    const view = await context.read(`groups/${groupId}`) as GroupView;
    if (!view.runs.some((run) => run.runId === runId)) throw new EntryRejection("run-not-found", `run ${runId} is not in group ${groupId}`);
    return groupId;
  }
  return readRunGroup(context.read, runId);
}

/**
 * Tester #374 (c): the run `run show` located in its paths step, for its compose, keyed by the call's context (the MCP
 * server runs tool calls concurrently in one process; review I1).
 */
const shownRuns = new WeakMap<WriteContext, RunEntry>();
/** Read-degrade spec 2026-12-19 D2: a run's entry -- its view, or the run named unreadable with why (never both). */
type RunEntry = { groupId: string; run?: unknown; unreadable?: UnreadableRunEntry };
/**
 * Tester #374 (c): a run's entry by its id (GET runs/:runId) -- a clarifying group's requirement call included, whose group
 * view is refused -- with no scan of the groups. A named --group must hold the run (#242), checked before the activity or
 * evidence is read. A panel without that route (an older one, route-not-found) is read as before: the group view.
 */
async function runEntryOf(context: WriteContext, runId: string): Promise<RunEntry> {
  let entry: RunEntry;
  try { entry = await context.read(`runs/${runId}`) as RunEntry; }
  catch (error) {
    if (readFailureCode(error) !== "route-not-found") throw error;
    const groupId = await groupOfRun(context, runId);
    return { groupId, run: (await context.read(`groups/${groupId}`) as GroupView).runs.find((run) => run.runId === runId) };
  }
  const named = context.args.flags.group;
  if (typeof named === "string") {
    const groupId = await resolveGroupId(context.read, named);
    if (groupId !== entry.groupId) throw new EntryRejection("run-not-found", `run ${runId} is not in group ${groupId}`);
  }
  return entry;
}

/**
 * Tester #284: a draft line is compact JSON cut at 160 characters, so a draft's layers and its parallel candidates
 * (controlViews.ts readRequirementView) are spelled out after the body; --json is the body as served.
 */
/** Dogfood finding (3): requirementSplit.ts feedbackAfterRedraft, as the requirement view carries it. */
interface FeedbackAfterRedraft { feedbackDraftNo: number; feedback: string; redrafts: number[]; conflictsBefore: string[] }
/** Dogfood finding (3): one line saying the draft came from Orca's re-draft after the feedback, and what was reported before. */
function feedbackAfterRedraftLine(draftNo: number, carry: FeedbackAfterRedraft): string {
  // Review M4: the first re-drafted draft is the one that answered the feedback.
  const [first, ...again] = carry.redrafts;
  const before = carry.conflictsBefore.length === 0 ? "" : `; ${carry.redrafts.length === 1 ? "draft" : "drafts"} ${carry.redrafts.join(", ")} had reported that following it breaks ${carry.conflictsBefore.join(", ")}`;
  return `draft ${draftNo} came from Orca re-drafting draft ${first}, which answered your feedback on draft ${carry.feedbackDraftNo} ("${carry.feedback}")${again.length === 0 ? "" : ` (then re-drafting ${again.length === 1 ? "draft" : "drafts"} ${again.join(", ")})`}; draft ${draftNo} reports no conflict with that feedback, so check that it still follows it${before}. If it does not, send the feedback again: orca requirement feedback <group> --text "..."`;
}

/** #557: the conflicts the person accepted with the plan, as one brief line (absent when none were accepted). */
function acceptedConflictLines(requirement: unknown): string[] {
  const accepted = (requirement as { acceptedConflicts?: { draftNo?: unknown; acceptedBy?: unknown; entries?: Array<{ criterion?: unknown }> } } | undefined)?.acceptedConflicts;
  if (accepted === undefined || !Array.isArray(accepted.entries) || accepted.entries.length === 0) return [];
  const ids = accepted.entries.map((entry) => String(entry.criterion ?? "?"));
  return [`accepted conflicts: ${accepted.entries.length} (draft ${String(accepted.draftNo ?? "?")}, accepted by ${String(accepted.acceptedBy ?? "?")}): ${ids.join(", ")}`];
}

function ideaShapeLines(requirement: unknown): string[] {
  const view = requirement as { ideaShapes?: IdeaShapeFinding[]; acceptedIdeaShapes?: { draftNo: number; acceptedBy: string; entries: IdeaShapeFinding[] } } | undefined;
  const accepted = view?.acceptedIdeaShapes;
  return [...(view?.ideaShapes ?? []).map(ideaShapeLine), ...(accepted?.entries ?? []).map((finding) =>
    `Draft ${accepted!.draftNo} accepted by ${accepted!.acceptedBy}. ${ideaShapeLine(finding)}`)];
}

/** #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.5): one line per amendment of an accepted criterion, both texts. */
function criterionAmendmentLines(requirement: unknown): string[] {
  const amendments = (requirement as { criterionAmendments?: Array<{ n: number; ac: string; from: string; text: string; note: string; by: string; at: string; afterRound: number }> } | undefined)?.criterionAmendments;
  return (amendments ?? []).map((a) => `${a.ac} amended #${a.n} after review round ${a.afterRound} by ${a.by} at ${a.at}: ${JSON.stringify(a.from)} -> ${JSON.stringify(a.text)} (${a.note}); the requirement document keeps the accepted text`);
}

/** Tester #548 §6 (Rule 12): the latest round dropped the order an earlier one stated, so the split will be free. */
function deliveryOrderDroppedLines(body: unknown): string[] {
  const requirement = ((field(body, "summary") as { requirement?: unknown } | undefined)?.requirement ?? field(body, "requirement")) as { deliveryOrderDropped?: { stated?: unknown; latest?: unknown } } | undefined;
  const dropped = requirement?.deliveryOrderDropped;
  if (dropped === undefined || typeof dropped.stated !== "number" || typeof dropped.latest !== "number") return [];
  return [`delivery order: round ${dropped.stated} stated one, round ${dropped.latest} (latest) states none — the split will be free; answer or revise if the order still holds`];
}

type RecoveryRequirement = { roundNo?: unknown; roundState?: unknown; openQuestions?: unknown; openProposals?: unknown; draftNo?: unknown; draftState?: unknown; reasonCode?: unknown; consensus?: unknown; closing?: unknown; closingAfter?: unknown };
function requirementRecoveryLines(body: unknown): string[] {
  const summary = field(body, "summary") as { groupId?: unknown; requirement?: RecoveryRequirement } | undefined;
  const briefRequirement = field(body, "requirement") as RecoveryRequirement | undefined;
  const requirement = summary?.requirement ?? briefRequirement;
  const groupId = summary?.groupId ?? field(body, "groupId");
  if (typeof groupId !== "string" || requirement === undefined) return [];
  // Tester #542 (design 2026-12-01, review of revision 2, items 2 and 5): a closing round folds the person's last answers
  // into the criteria. The summary carries `closing` only while clarification is open, so these lines need no other guard.
  // Ready supersedes the #515 hint below (printed once); failed replaces the #604 line below (its criteria predate the answers).
  if (requirement.closing === true) {
    const roundNo = String(requirement.roundNo);
    if (requirement.roundState === "drafting") return [`clarification closing: round ${roundNo} folds your answers into the acceptance criteria`];
    if (requirement.roundState === "awaiting-answers") return [`closing round ${roundNo} is ready: read the rewritten criteria, then finish with orca requirement answer ${groupId} --finish`];
    if (requirement.roundState === "failed") {
      const after = typeof requirement.closingAfter === "number" ? ` in round ${requirement.closingAfter}` : "";
      const why = typeof requirement.reasonCode === "string" && requirement.reasonCode !== "" ? ` (${requirement.reasonCode})` : "";
      const failed = `closing round ${roundNo} failed: the acceptance criteria are still the ones written before your answers${after}${why}`;
      const consensus = `orca requirement consensus ${groupId}   (accepts the criteria as they stand)`;
      // Review of the #542 branch, item 1: as #604 below, a round that ran out of quota fails the same way until it resets.
      if (requirement.reasonCode === AGENT_QUOTA_REASON) {
        return [failed, `next: wait for the agent's quota to reset (or switch the requirement's agent: orca requirement set-agent ${groupId}), then orca recovery retry --group ${groupId}   (retrying now fails the same way), or ${consensus}`];
      }
      return [failed, `next: orca recovery retry --group ${groupId}   (re-drafts the closing round), or ${consensus}`];
    }
  }
  // Tester #515 (form C): a round that asked nothing is valid output but leaves no run and no question -- the group waits
  // on a step nothing named. The fix is one empty answer that closes clarification. It sits before the failed-draft lines
  // because a round still awaiting answers has no draft to fail yet, and is judged by the round alone: a `revise` keeps
  // older drafts, so a non-null draftNo says nothing about the current round. An empty `--finish` ACCEPTS every glossary
  // entry and ADR it does not name (verbs.ts filledAnswer), so when any is still open the line says so rather than inviting
  // a silent default.
  if (requirement.consensus == null && requirement.roundState === "awaiting-answers" && requirement.openQuestions === 0) {
    const proposals = typeof requirement.openProposals === "number" ? requirement.openProposals : 0;
    return [proposals === 0
      ? `next: orca requirement answer ${groupId} --finish   (the round asked nothing; this closes clarification and drafts the split)`
      : `next: orca requirement answer ${groupId} --finish   (the round asked no question but ${proposals} glossary entr${proposals === 1 ? "y" : "ies"}/ADR decision${proposals === 1 ? "" : "s"} still open: --finish ACCEPTS them all by default; name --glossary <id>=reject or --adr <id>=reject to decline one, or orca requirement show ${groupId} to read them first)`];
  }
  // Tester #604: a round whose calls all failed ends `failed` with no draft, so neither branch above names an exit and the
  // person's only visible step was to abandon the group. `recovery retry --group` already re-drafts a failed or interrupted
  // round in place (stopIntent.ts retryRequirementInTransaction), so it is named -- with the quota variant: a round that ran
  // out of quota fails the same way until it resets or the agent changes, so those come first.
  // Review of the #542 branch, item 2: the summary carries no consensus, so `consensus == null` holds after one too; a
  // latest draft that is neither absent nor rejected (a revision closes drafts `rejected`) only exists after consensus,
  // when a retry of the round does nothing. (A failed draft keeps its own line below.)
  if (requirement.consensus == null && requirement.roundState === "failed" && (requirement.draftState == null || requirement.draftState === "rejected")) {
    const retry = `orca recovery retry --group ${groupId}`;
    const why = typeof requirement.reasonCode === "string" && requirement.reasonCode !== "" ? ` (${requirement.reasonCode})` : "";
    if (requirement.reasonCode === AGENT_QUOTA_REASON) return [`next: wait for the agent's quota to reset (or switch the requirement's agent: orca requirement set-agent ${groupId}), then ${retry}   (the clarification round failed${why}; retrying now fails the same way)`];
    return [`next: ${retry}   (the clarification round failed${why}: every call it made ended without a usable answer, so the re-draft runs with a fresh retry count)`];
  }
  if (requirement?.draftState !== "failed" || requirement.draftNo === null || requirement.draftNo === undefined) return [];
  if (requirement.reasonCode === "split-validation-exhausted" && typeof requirement.roundNo === "number") {
    const rounds = (field(body, "rounds") ?? []) as Array<{ roundNo?: number; result?: { questions?: Array<{ id: string }>; glossary?: Array<{ id: string }>; adrs?: Array<{ id: string }> } }>;
    const round = rounds.find((candidate) => candidate.roundNo === requirement.roundNo);
    const ids = [
      ...(round?.result?.questions ?? []).map((entry) => `answers:${entry.id}`),
      ...(round?.result?.glossary ?? []).map((entry) => `glossaryDecisions:${entry.id}`),
      ...(round?.result?.adrs ?? []).map((entry) => `adrDecisions:${entry.id}`),
    ];
    // Tester #515, human ruling 2026-12-03 (session c9926f89): the retry first -- a new split whose prompt names why the
    // last ones were handed back (buildSplitPrompt handedBackFor) -- then revise, when the requirement itself must change.
    return [`next: orca recovery retry --group ${groupId}   (splits again; the model sees why it was handed back)`,
      `  or: orca requirement revise ${groupId} --round ${requirement.roundNo} --file <path>   (when the requirement itself must change)${ids.length === 0 ? `; include every question, glossary, and ADR id shown by orca requirement show ${groupId} --json` : `; include every round id: ${ids.join(", ")}`}`];
  }
  return [`next: orca recovery retry --group ${groupId}`];
}

/**
 * Tester #739: an accepted draft is no longer edited -- feedback, drop-path and the other draft edits refuse with
 * requirement-already-accepted -- so its hints are not offered; its layers stay as the record of what ran.
 */
function acceptedDraftLines(draft: { draftNo: number; layers: string[][] | null }): string[] {
  return draft.layers === null ? [] : [`draft ${draft.draftNo} (accepted) layers: ${draft.layers.map((layer) => `[${layer.join(", ")}]`).join(" -> ")}`];
}

/**
 * Read-degrade spec 2026-12-19 D2: `group show` of a group still clarifying -- its requirement view, under a line saying
 * why there is no plan or task view.
 */
function clarifyingGroupShow(body: unknown): string {
  const summary = field(body, "summary") as { groupId?: unknown; archived?: unknown } | undefined;
  const groupId = String(summary?.groupId ?? "<group>");
  const where = summary?.archived === true ? "was archived while clarifying its requirement" : "is still clarifying its requirement";
  return [`group ${groupId} ${where} (never split into tasks): it has no plan or task view; its requirement view follows (as orca requirement show ${groupId})`, requirementShow(body)].join("\n");
}

function requirementShow(body: unknown): string {
  const drafts = (field(body, "drafts") ?? []) as Array<{ draftNo: number; layers: string[][] | null; parallelCandidates?: Array<{ before: string; after: string }>; impliedPathsOutsideTargets?: ImpliedPathOutsideTargets[]; goalPathsOutsideTargets?: GoalPathOutsideTargets[]; requirementUnits?: RequirementUnitProblem[]; requirementDelivery?: DeliveryProblem[]; runtimeDataPaths?: Array<{ taskId: string; dir?: string; path: string }>; feedbackAfterRedraft?: FeedbackAfterRedraft; impliedPathsAdded?: ImpliedPathAddition[] | null; overlapSerialized?: Array<{ a: string; b: string; paths: string[] }>; implicitEdges?: Array<{ from: string; to: string; conflicts: Array<{ a: string; b: string }> }> | null; reasons?: string[]; autoRetry?: number; state?: string; output?: { tasks?: Array<object>; requirementConflicts?: Array<{ criterion: string; feedback?: string; why: string }> } | null }>;
  // Tester #727: the hints name the group; the view's summary carries its id.
  const groupId = String((field(body, "summary") as { groupId?: unknown } | undefined)?.groupId ?? "<group>");
  const lines = drafts.flatMap((draft) => draft.state === "accepted" ? acceptedDraftLines(draft) : [
    // Tester #440: WHY the draft came back. It sits after `output` in the JSON, so the generic 160-character compact()
    // line below always cut it off and only `--json` showed it. The explanation is the one the Web UI prints.
    ...(draft.reasons ?? []).map((reason) => `draft ${draft.draftNo} ${draft.state}: ${reason}${explainSplitReason(reason) === null ? "" : ` -- ${explainSplitReason(reason)}`}${draft.state === "invalid" && (draft.autoRetry ?? 0) > 0 ? " (Orca re-drafts on its own)" : ""}`),
    ...(draft.layers === null ? [] : [`draft ${draft.draftNo} layers: ${draft.layers.map((layer) => `[${layer.join(", ")}]`).join(" -> ")}`]),
    // Tester #384: a declared edge whose pair a broad target-path overlap already orders (#268). The declaration adds no
    // order code does not already enforce, so a person drops exactly the pairs they name (or all of them on purpose).
    ...((draft.parallelCandidates ?? []).length === 0 ? [] : [`draft ${draft.draftNo} has dependsOn edges whose pairs their overlapping target paths already order (orca requirement apply-parallel ${groupId} --pair <before>:<after> drops one, --pair repeatable, --all drops every listed one, or send feedback): ${draft.parallelCandidates!.map((pair) => `${pair.before} ∥ ${pair.after}`).join(", ")}`]),
    // Tester #265: a hint, one line each; tester follow-up K: `orca requirement add-implied-path` gives the task the file,
    // or feedback moves the change to its writer.
    ...(draft.impliedPathsOutsideTargets ?? []).map((entry) => `draft ${draft.draftNo} ${impliedPathLine(entry)} (orca requirement add-implied-path ${groupId} --task ${entry.taskId} --path ${entry.path})`),
    // Tester #345: a path a task's goal names that no task may write; the split adds only a file the base commit lacks.
    ...(draft.goalPathsOutsideTargets ?? []).map((entry) => `draft ${draft.draftNo} ${goalPathLine(entry)} (if ${entry.taskId} must change it, send feedback to give it the file)`),
    // Tester #335: a pair no dependency orders, serialised only by an overlapping broad claim; narrow-path frees it.
    ...(draft.overlapSerialized ?? []).map((entry) => `draft ${draft.draftNo} ${entry.a} and ${entry.b} run one after the other only because their target paths overlap (${entry.paths.join(", ")}); orca requirement narrow-path ${groupId} --task <task> --path <path> --to <file> lets them run together`),
    // #379-381 review (M3): a pair the write-set rule orders because both tasks list one file (an implicit edge, #268);
    // drop-path frees it when one of them only reads the file. A multi split's claim is `<dir>:<path>`.
    ...(draft.implicitEdges ?? []).flatMap((edge) => [...new Set(edge.conflicts.filter((c) => c.a === c.b && !c.a.endsWith("**")).map((c) => c.a))].map((claim) => {
      const path = (draft.output?.tasks ?? []).some((t) => "writes" in t) ? claim.slice(claim.indexOf(":") + 1) : claim;
      return `draft ${draft.draftNo} ${edge.from} and ${edge.to} run one after the other because both list ${claim} as a target path; if one of them only reads it, orca requirement drop-path ${groupId} --task <${edge.from}|${edge.to}> --path ${path} lets them run together`;
    })),
    ...(draft.impliedPathsAdded ?? []).map((entry) => `draft ${draft.draftNo} ${impliedPathAddedLine(entry)}`),
    // Tester #385: a unit the requirement names with no task, or with a file its own task does not list; feedback fixes both.
    ...(draft.requirementUnits ?? []).map((entry) => `draft ${draft.draftNo} ${requirementUnitLine(entry)} (send feedback naming the task structure you want)`),
    ...(draft.requirementDelivery ?? []).map((entry) => `draft ${draft.draftNo} ${deliveryProblemLine(entry)} (send feedback asking for a final verification task)`),
    // #351 addendum: where the split itself reports its draft does not meet the requirement as written (not checked by code).
    ...(draft.output?.requirementConflicts ?? []).map((entry) => `draft ${draft.draftNo} requirement-conflict: ${entry.criterion} -- ${entry.why}${entry.feedback === undefined ? "" : ` (feedback: "${entry.feedback}")`}`),
    // Tester #362: a data file under a dot-directory the requirement names, listed as a target path (a hint). A multi
    // draft's entry is printed `<dir>:<path>`, as a multi claim is above; drop-path takes the path alone.
    ...(draft.runtimeDataPaths ?? []).map((entry) => `draft ${draft.draftNo} ${entry.taskId} lists ${entry.dir === undefined ? "" : `${entry.dir}:`}${entry.path}, a data file the requirement names, as a target path; if that is where the program keeps its data (not seed data the requirement asks to commit), drop it: orca requirement drop-path ${groupId} --task ${entry.taskId} --path ${entry.path}`),
    // Dogfood finding (3): Orca re-drafted after the person's feedback and nothing in this draft reports on it.
    ...(draft.feedbackAfterRedraft === undefined ? [] : [feedbackAfterRedraftLine(draft.draftNo, draft.feedbackAfterRedraft)]),
  ]);
  return [text(body), ...lines, ...ideaShapeLines(field(body, "requirement")), ...deliveryOrderDroppedLines(body), ...criterionAmendmentLines(field(body, "requirement")), ...requirementRecoveryLines(body)].join("\n");
}

/** Spec §14 R7: the retained-result lookup needs its scope; exactly one scope flag (the global --project included). */
/** Tester #736: the help and the refusal say the same thing -- the scope flags are one required choice, not options. */
const COMMAND_SCOPES = "exactly one of --group <group>, --project <project>, --operator, --spend, --corrections, --orchestration";

async function commandScope(context: WriteContext): Promise<string> {
  const { flags, global } = context.args;
  const chosen = ["group", "operator", "spend", "corrections", "orchestration"].filter((name) => flags[name] !== undefined);
  if (global.project !== undefined) chosen.push("project");
  if (chosen.length !== 1) throw new EntryRejection("control-cli-argument-invalid", `orca command show wants ${COMMAND_SCOPES}`);
  switch (chosen[0]) {
    case "group": return resolveGroupId(context.read, String(flags.group));
    case "project": return `@repository:${(await context.project()).repoId}`;
    case "operator": return `@operator:${String(field(await context.read("operator/agent-preferences"), "operatorId"))}`;
    default: return `@${chosen[0]}`;
  }
}

/**
 * Tester #272 (2): a run's whole entry is ~5-10 KB, so `group show --json` on a group with a few dozen runs costs an
 * agent hundreds of KB. `--runs summary` keeps, per run, only what says where it stands (absent fields stay absent).
 */
const RUNS_MODES = ["full", "summary"] as const;
const RUN_SUMMARY_FIELDS = ["runId", "taskId", "phase", "state", "outcome", "blockedReason", "used", "closure", "evidenceMissing"] as const;
function runsMode(c: WriteContext): typeof RUNS_MODES[number] {
  const value = c.args.flags.runs;
  if (value === undefined) return "full";
  if (!(RUNS_MODES as readonly unknown[]).includes(value)) throw new EntryRejection("control-cli-argument-invalid", `--runs wants ${RUNS_MODES.join(" or ")}, not ${JSON.stringify(value)}`);
  return value as typeof RUNS_MODES[number];
}
const runSummary = (run: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(RUN_SUMMARY_FIELDS.filter((key) => run[key] !== undefined).map((key) => [key, run[key]]));
/**
 * Tester #272 (2) rest: the default stays the full view (agents and the Web read its shape), so a full view over this
 * many bytes ends its human text with one line naming the smaller reads; --json is never changed.
 */
const LARGE_SHOW_BYTES = 50_000;
/** The group `group show` read in full, for its output's tip (one command per CLI process); null after a summary read. */
let fullShowGroup: string | null = null;
function largeShowTip(body: unknown): string[] {
  const groupId = fullShowGroup;
  fullShowGroup = null;
  if (groupId === null) return [];
  const bytes = Buffer.byteLength(JSON.stringify(body));
  return bytes <= LARGE_SHOW_BYTES ? [] : [`tip: this full view is ${Math.round(bytes / 1000)} KB; poll with orca group brief ${groupId}, and read runs with orca group show ${groupId} --runs summary`];
}

/**
 * Tester #469: a run whose settlement or closure evidence is gone from disk renders; this line names it, and the exit that
 * works. Retry and close-run re-check that evidence and refuse; archiving the group (no run of it active) does not read it.
 */
export function evidenceMissingLines(groupId: string, runs: Array<{ runId?: unknown; closure?: unknown; evidenceMissing?: unknown }>, archived = false): string[] {
  return runs.flatMap((run) => !Array.isArray(run.evidenceMissing) || run.evidenceMissing.length === 0 ? [] : [
    `evidence missing: run ${String(run.runId)}${run.closure === "evidence-missing" ? " (closed; its closure cannot be re-checked)" : ""}: ${run.evidenceMissing.join(", ")}`
    // Tester #723: an archived group's evidence is usually gone because gc reclaimed it; there is nothing left to do.
    + (archived ? " -- the group is archived; its result is kept and nothing needs doing"
      : ` -- its result is kept, but retry and close-run refuse on it; to put it away: orca group archive ${groupId} (orca doctor counts what is missing)`)]);
}

/**
 * Tester #272 (2): `group list --json` answered every group's whole summary (173 KB on 90 groups). `--fields` keeps the
 * named fields of each group; a name the group summary does not define is refused with the ones it does.
 */
async function listFields(c: WriteContext): Promise<ReadonlySet<GroupSummaryField> | null> {
  const value = c.args.flags.fields;
  if (value === undefined) return null;
  if (!c.args.global.json) throw new EntryRejection("control-cli-argument-invalid", "--fields shapes the --json items: pass --json");
  const names = String(value).split(",").map((name) => name.trim()).filter((name) => name !== "");
  const { groupSummaryFields } = await import("../../control/webProtocol.js");
  const unknown = names.filter((name) => !(groupSummaryFields as readonly string[]).includes(name));
  if (names.length === 0 || unknown.length > 0) {
    throw new EntryRejection("control-cli-argument-invalid", `${names.length === 0 ? "--fields names no field" : `--fields: unknown field${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}`}; a group has ${groupSummaryFields.join(", ")}`);
  }
  return new Set(names as GroupSummaryField[]);
}

const GROUP_LIST_TEXT_FIELDS = ["repoId", "state", "storedState", "commandRevision", "goal", "counts", "completion", "stopState", "overGrant", "archived", "archiveKind"] as const satisfies readonly GroupSummaryField[];

async function groupListProbe(context: WriteContext, path: string): Promise<{ body: unknown } | null> {
  try {
    return { body: await context.read(path, { rejectIncompleteResponse: true }) };
  } catch (error) {
    if (!(error instanceof PanelAnswer) || error.response.status !== 404) throw error;
    const { commandErrorBodySchema } = await import("../../control/webProtocol.js");
    const refusal = commandErrorBodySchema.safeParse(error.response.body);
    if (!refusal.success || refusal.data.error.code !== "route-not-found") throw error;
    return null;
  }
}

async function readCompactGroupList(context: WriteContext, fields: ReadonlySet<GroupSummaryField>): Promise<Summary> {
  const { groupListResponseSchema } = await import("../../control/webProtocol.js");
  const found = await groupListProbe(context, `group-list?fields=${encodeURIComponent([...fields].join(","))}`);
  if (found === null) return await context.read("summary") as Summary;
  const {body} = found;
  if (!groupListResponseSchema(fields).safeParse(body).success) {
    throw new EntryRejection("control-cli-response-invalid", "the panel answered group-list with an invalid response");
  }
  // Validate the parsed JSON without replacing it with Zod's schema-ordered object. V1's decorations are appended.
  const summary = { ...body as Summary, schema: "orca-control-summary-v1" };
  return summary;
}

async function readCurrentGroupList(context: WriteContext, repoId: string | undefined): Promise<unknown> {
  const { controlSummarySchema, groupListCurrentResponseSchema, groupListCurrentFromSummary, groupListCurrentBody } = await import("../../control/webProtocol.js");
  const found = await groupListProbe(context, "group-list-current");
  let body: unknown;
  if (found === null) {
    const legacy = controlSummarySchema.safeParse(await context.read("summary", { rejectIncompleteResponse: true }));
    if (!legacy.success || !legacy.data.resetRequired) {
      throw new EntryRejection("control-cli-response-invalid", "the old panel did not answer with a complete group summary");
    }
    body = groupListCurrentFromSummary(legacy.data);
  } else body = found.body;
  const parsed = groupListCurrentResponseSchema.safeParse(body);
  if (!parsed.success) throw new EntryRejection("control-cli-response-invalid", "the panel answered group-list-current with an invalid response");
  return repoId === undefined ? parsed.data : groupListCurrentBody(parsed.data,parsed.data.groups.filter(group => group.repoId === repoId));
}

async function readGroupList(context: WriteContext): Promise<unknown> {
  const repoId = context.args.global.project === undefined ? undefined : (await context.project()).repoId;
  const full = context.args.flags.full === true;
  if (full && (!context.args.global.json || context.args.flags.fields !== undefined)) {
    throw new EntryRejection("control-cli-argument-invalid", "--full requires --json and cannot be combined with --fields");
  }
  const keep = await listFields(context);
  let body: Summary;
  if (full) {
    body = await context.read("summary") as Summary;
  } else if (context.args.global.json && keep === null) {
    return readCurrentGroupList(context,repoId);
  } else {
    const fields = new Set<GroupSummaryField>(keep ?? GROUP_LIST_TEXT_FIELDS);
    if (repoId !== undefined) fields.add("repoId");
    body = await readCompactGroupList(context, fields);
  }
  if (repoId !== undefined) body = { ...body, groups: body.groups.filter((group) => group.repoId === repoId) };
  if (keep === null) return body;
  const { projectGroupSummary } = await import("../../control/webProtocol.js");
  return { ...body, groups: body.groups.map((group) => projectGroupSummary(group, keep)) };
}

// Leave room for the group's other columns. The byte cap includes the ellipsis.
const GROUP_LIST_GOAL_MAX_BYTES = 120;
const GROUP_LIST_GOAL_ELLIPSIS = "…";

function groupListGoal(goal = ""): string {
  const flat = goal.replace(/[\s\u0085]+/g, " ").trim();
  if (Buffer.byteLength(flat) <= GROUP_LIST_GOAL_MAX_BYTES) return flat;
  return truncateUtf8(flat, GROUP_LIST_GOAL_MAX_BYTES - Buffer.byteLength(GROUP_LIST_GOAL_ELLIPSIS)) + GROUP_LIST_GOAL_ELLIPSIS;
}

const groupList = (body: unknown): string => {
  // Tester #370: archived groups are listed (Issue 151), last; the order is otherwise the panel's. Tester #355: closed ones too.
  const groups = [...((body as Summary).groups ?? [])].sort((a, b) => Number(a.archived === true) - Number(b.archived === true));
  return groups.length === 0 ? "no groups" : groups.map((g) => {
    const count = g.counts?.running ?? 0, settling = g.counts?.settling ?? 0;
    // Tester #361 review (M1): the panel derives `running` from the tasks under way, settling ones included, and says how many.
    const live = g.state === "running" && count + settling > 0 ? `running · ${count + settling} task${count + settling === 1 ? "" : "s"}${settling === 0 ? "" : ` (${settling} settling)`}`
      // A panel before #361 sends the stored word and its running count.
      : count > 0 && (g.state === "ready" || g.state === "review") ? `${g.state} · running ${count} task${count === 1 ? "" : "s"}` : g.state ?? "";
    // Tester #370: an archived group's stored state is not what it is now; it reads `archived (was <state>)` -- the stored
    // state (#361 review I4), never the derived `running`.
    // Tester #355: a closed group is done by definition, so it reads `closed` alone.
    const state = g.archived !== true ? live : g.archiveKind === "closed" ? "closed" : `archived (was ${g.storedState ?? g.state ?? "?"})`;
    // Tester #166: the list used to hide a paused, over-grant or blocked group behind its state word.
    const flags = [
      g.stopState !== null && g.stopState !== undefined ? (g.stopState === "paused" ? "paused" : `stopping (${g.stopState})`) : "",
      g.overGrant === true ? "over grant" : "",
      (g.counts?.blocked ?? 0) > 0 ? `blocked ${g.counts!.blocked}` : "",
    ].filter((flag) => flag !== "").join(", ");
    const completion = g.completion === undefined ? "" : `  done ${g.completion.done}/${g.completion.total}`;
    const goal = groupListGoal(g.goal);
    return `${g.groupId}  ${g.repoId ?? ""}  ${state}${flags === "" ? "" : ` · ${flags}`}${completion}  rev ${g.commandRevision ?? "?"}${goal ? `  ${goal}` : ""}`;
  }).join("\n");
};

interface ProjectRow { projectKey: string; controlRepoId: string | null; path: string; kind?: string; dirs?: Array<{ projectKey: string }> }

/**
 * Issue 146: each row names its kind; a multi lists its members instead of the primary's path it carries for display.
 * Issue 148: a projects file the panel could not apply, and edits waiting for a restart, are said after the rows.
 */
/** Spec 2026-11-25 §6.2 b: the project, or the facts of a registered project that is not mounted. */
async function unmountedOr(context: WriteContext): Promise<Awaited<ReturnType<WriteContext["project"]>> | { unmounted: ProjectNotMounted["facts"] }> {
  try { return await context.project(); }
  catch (error) { if (error instanceof ProjectNotMounted) return { unmounted: error.facts }; throw error; }
}

/** `orca project show`: the settings as text, or the not-mounted line and its next step. */
const projectShow = (body: unknown): string => {
  if (field(body, "mounted") !== false) return text(body);
  const next = (field(body, "next") as string[] | undefined) ?? [];
  return [`${String(field(body, "projectKey"))}: registered, not mounted: ${String(field(body, "reason"))}: ${String(field(body, "path"))}`, ...next.map((line) => `next: ${line}`)].join("\n");
};

const projectList = (body: unknown): string => {
  const rows = (field(body, "projects") as ProjectRow[] | undefined) ?? [];
  // Project remove spec 2026-11-25 §6.2 b (tester #470): a row whose folder is gone says so, not "(no control)".
  const missingKeys = new Set(((field(body, "missingPaths") as string[] | undefined) ?? []).map((line) => line.slice(0, line.indexOf(": "))));
  const lines = rows.map((p) => `${p.projectKey}  ${p.kind ?? "repo"}  ${p.controlRepoId ?? (missingKeys.has(p.projectKey) ? "(not mounted)" : "(no control)")}  ${p.kind === "multi" ? `members ${(p.dirs ?? []).map((d) => d.projectKey).join(", ")}` : p.path}`);
  if (lines.length === 0) lines.push("no projects");
  const fileError = field(body, "fileError");
  if (typeof fileError === "string") lines.push(`error: the projects file is not in effect (the list above is the last good one): ${fileError}`);
  const missing = field(body, "missingPaths");
  if (Array.isArray(missing) && missing.length > 0) lines.push(`warning: folder not found, not mounted: ${missing.join("; ")} (restore the folder, or orca project remove <id> --as-person)`);
  const pending = field(body, "pendingRestart");
  if (Array.isArray(pending) && pending.length > 0) lines.push(`restart needed for: ${pending.join(", ")} (orca panel restart)`);
  return lines.join("\n");
};

/** `orca run transcript`: the listing, or one call's window; the window options are the Web route's query (tail|before|after). */
function transcriptPath(context: WriteContext): string {
  const { flags } = context.args;
  const run = encodeURIComponent(ids(context, "run"));
  const call = flags.call, before = flags.before, after = flags.after;
  if (call === undefined) {
    if (before !== undefined || after !== undefined || flags.thinking === true) throw new EntryRejection("control-cli-argument-invalid", "--before, --after and --thinking choose a window of one call: pass --call <attempt>/<phase>/<seq>");
    return `runs/${run}/transcripts`;
  }
  const match = /^([0-9]+)\/([a-z][a-z-]{0,31})\/([0-9]+)$/.exec(String(call));
  if (match === null) throw new EntryRejection("control-cli-argument-invalid", `--call wants <attempt>/<phase>/<seq> as orca run transcript ${ids(context, "run")} lists it, not ${JSON.stringify(call)}`);
  if (before !== undefined && after !== undefined) throw new EntryRejection("control-cli-argument-invalid", "pass at most one of --before and --after");
  const query = [before !== undefined ? `before=${String(before)}` : after !== undefined ? `after=${String(after)}` : "tail=1", ...(flags.thinking === true ? ["include=thinking"] : [])];
  return `runs/${run}/transcripts/${match[1]}/${match[2]}/${match[3]}?${query.join("&")}`;
}

interface TranscriptCallRow { attempt: number; phase: string; seq: number; runtime: string | null; recorded: boolean; bytes: number | null; final: boolean; warnings?: string[] }
interface TranscriptEvent { at: number; kind: string; meta?: Record<string, string>; num?: Record<string, number>; flag?: Record<string, boolean>; fields?: Record<string, { text: string; more: boolean }> }

/** Issue #184: one evidence entry's content, under the identity the panel answered with (text or base64). */
function evidenceContent(body: unknown): string {
  const b = body as { evidenceId?: string; sha256?: string; byteLength?: number; truncated?: boolean; encoding?: string; text?: string; base64?: string };
  if (b.encoding === undefined) return text(body); // the manifest, as before
  const head = `evidence ${b.evidenceId ?? "?"}  sha256 ${b.sha256 ?? "?"}  ${b.byteLength ?? "?"} B${b.truncated === true ? " (truncated)" : ""}`;
  if (b.encoding === "utf8") return `${head}\n${b.text ?? ""}`;
  return `${head}  encoding base64 (binary; pipe through base64 -d to keep the bytes)\n${b.base64 ?? ""}`;
}

function transcriptText(body: unknown): string {
  const b = body as { schema?: string; available?: boolean; reason?: string; calls?: TranscriptCallRow[]; events?: TranscriptEvent[]; start?: number; end?: number; runtime?: string; final?: boolean };
  if (b.schema === "orca-run-transcripts-v1") {
    if (b.available === false) return `transcripts unavailable: ${b.reason ?? "unknown"}`;
    const calls = b.calls ?? [];
    return calls.length === 0 ? "no transcript calls" : calls.map((c) => [
      `${c.attempt}/${c.phase}/${c.seq}  ${c.runtime ?? "?"}  ${c.recorded ? `${c.bytes ?? "?"} B` : "not recorded"}${c.final ? "  final" : "  live"}`,
      ...(c.warnings ?? []).map((line) => `  warning: ${line}`),
    ].join("\n")).join("\n");
  }
  const events = b.events ?? [];
  const lines = events.map((e) => {
    const meta = e.meta === undefined ? "" : ` ${Object.entries(e.meta).map(([k, v]) => `${k}=${v}`).join(" ")}`;
    const fields = Object.entries(e.fields ?? {}).map(([k, f]) => `  ${k}: ${f.text}${f.more ? " …" : ""}`);
    return [`@${e.at} ${e.kind}${meta}`, ...fields].join("\n");
  });
  return [`${b.runtime ?? "?"} window [${b.start ?? "?"}, ${b.end ?? "?"})${b.final ? " final" : " live"}`, ...(lines.length === 0 ? ["(no events)"] : lines)].join("\n");
}

interface PostMergeCheckView { result: string; why?: string; commands: Array<{ command: string; exit: string; ms: number }>; tail?: string }

/**
 * Tester follow-up E §4 (#245): one line for what the landing's post-merge check did -- passed (how many commands, how
 * long), not needed (why), or failed (the command and its exit) with its output tail on indented lines below.
 */
export function postMergeCheckLines(check: PostMergeCheckView | undefined): string[] {
  if (check === undefined) return [];
  if (check.result === "not-needed") return [`post-merge check: not needed (${check.why ?? "?"})`];
  // #245: the driver stopped while the check ran; nothing moved, and the next driver merges and checks again.
  if (check.result === "skipped") return [`post-merge check: skipped (${check.why ?? "?"}); the run did not land, and the next driver merges and checks again`];
  const n = check.commands.length;
  const ran = `(${n} command${n === 1 ? "" : "s"}, ${Math.round(check.commands.reduce((sum, c) => sum + c.ms, 0) / 1000)} s)`;
  if (check.result === "passed") return [`post-merge check: passed ${ran}`];
  const last = check.commands.at(-1);
  return [`post-merge check: failed: ${last?.command ?? "?"} exited ${last?.exit ?? "?"} ${ran}`, ...(check.tail ?? "").split("\n").filter((line) => line !== "").map((line) => `  ${line}`)];
}

/**
 * Session 3cfc2e73 D7 (#158): an omp execute format failure keeps the attempt's work only under ccloop's attempt refs.
 * Name them, what each changed against the attempt's base, and the read-only git to look at it, so a person can take
 * the work by hand.
 */
/** Off-plan writes spec W3 (#346): a landed run's paths outside its task's targetPaths, in one line; none without a record. */
function offPlanWriteLines(run: { offPlanWrites?: OffPlanWrite }): string[] {
  return run.offPlanWrites === undefined ? [] : [`off-plan writes: ${offPlanWriteText(run.offPlanWrites)}`];
}

/** Tester #274: the field ccloop's strict execute shape refused (runDiagnosis.ts formatField), as run show and run results print it. */
function formatFieldLine(field: string): string {
  return `the agent's answer did not fit the execute format; refused: ${field}`;
}

function formatFailureLines(work: FormatFailureWork | undefined): string[] {
  if (work === undefined) return [];
  const base = work.attemptBase;
  return [
    `execute format failure (attempt ${work.attempt}): the attempt's work is kept under ${work.refs.length === 1 ? "this ref" : "these refs"} in the project repository${base === null ? "" : `, on base ${base.slice(0, 12)}`}`,
    ...work.issues.map((issue) => `  refused: ${issue.path === "" ? "(top level)" : issue.path}: ${issue.message}`),
    ...work.refs.flatMap((ref) => ref.commit === null
      ? [`  ${ref.ref}: not found in the project repository (not published yet, or removed)`]
      : [`  ${ref.ref} = ${ref.commit.slice(0, 12)}: ${ref.files.length}${ref.filesMore ? "+" : ""} file${ref.files.length === 1 && !ref.filesMore ? "" : "s"} changed`,
        ...ref.stat.map((line) => `    ${line.trim()}`),
        ...(base === null ? [] : [`    see it: git diff ${base.slice(0, 12)} ${ref.ref}`])]),
  ];
}

interface RunResultsBody {
  runId?: string; groupId?: string; taskId?: string | null; availability?: string; source?: { status: string; reason: string | null };
  attempts?: Array<{ attempt: number; current: boolean; execution: string; verification: string; outputs: Array<{ status: string }> }>;
  recoverability?: Recoverability;
  /** Tester #274: added by compose from the group view's run (runDiagnosis.ts formatField); absent when it names none. */
  formatField?: string;
}
type Eligibility = { status: string; reason?: string } | { unreadable: string };
/**
 * Tester follow-up F §4 (#183): whether the run's saved result can be recovered, as `run results` adds it to the results
 * body (--json too, only-add): yes with the command that does it, no with the eligibility's reason, or unknown with the
 * code the eligibility read failed with.
 */
interface Recoverability { recoverable: "yes" | "no" | "unknown"; reason: string | null; next: string | null }

function recoverabilityOf(eligibility: Eligibility, b: RunResultsBody): Recoverability {
  if ("unreadable" in eligibility) return { recoverable: "unknown", reason: eligibility.unreadable, next: null };
  if (eligibility.status !== "eligible") return { recoverable: "no", reason: eligibility.reason ?? eligibility.status, next: null };
  return { recoverable: "yes", reason: null, next: b.taskId != null && b.groupId !== undefined ? `orca task verify-saved-result ${b.groupId} ${b.taskId}` : null };
}

/**
 * Tester #183 + D17: `run results` printed a truncated dump, so a rejected verification was invisible, and its availability
 * said nothing about recovery. One line per attempt, then whether the saved result can be recovered and the command that does it.
 * Tester follow-up F §4 (#183): the availability is the task result capture's (the task's explanation and outputs), not
 * the saved result's; `results: available` above `recoverable: no` read as a contradiction, so the line names what it is.
 */
function runResultsText(body: unknown): string {
  const b = body as RunResultsBody;
  const source = b.source === undefined || b.source.status === "available" ? "" : ` (source ${b.source.status}${b.source.reason === null ? "" : `: ${b.source.reason}`})`;
  const lines = [`run ${b.runId ?? "?"}  group ${b.groupId ?? "?"}  task ${b.taskId ?? "-"}`, `task explanation and outputs: ${b.availability ?? "?"}${source}`];
  if (b.formatField !== undefined) lines.push(formatFieldLine(b.formatField));
  for (const a of b.attempts ?? []) {
    const counts = new Map<string, number>();
    for (const output of a.outputs) counts.set(output.status, (counts.get(output.status) ?? 0) + 1);
    const outputs = a.outputs.length === 0 ? "0" : `${a.outputs.length} (${[...counts].map(([status, n]) => `${n} ${status}`).join(", ")})`;
    lines.push(`attempt ${a.attempt}${a.current ? " (current)" : ""}: execution ${a.execution}, verification ${a.verification}, outputs ${outputs}`);
  }
  const r = b.recoverability;
  if (r === undefined) return lines.join("\n");
  lines.push(r.recoverable === "yes" ? "recoverable: yes" : `recoverable: ${r.recoverable} (${r.reason ?? "?"})`);
  if (r.next !== null) lines.push(`next: ${r.next}`);
  return lines.join("\n");
}

type CompletedRun = { runId?: string; taskId?: string | null; executionCompleteBeforeVerification?: { sourceKind: string; attempt: number } };

/**
 * Tester #263 (follow-up I): an exhausted run whose execute had completed stopped before verification, not mid-work; a
 * person reading only `exhausted` re-runs it from scratch. The facts, and the commands that verify the saved result.
 */
function executionCompleteLines(groupId: string, run: CompletedRun | undefined): string[] {
  const done = run?.executionCompleteBeforeVerification;
  if (run === undefined || done === undefined) return [];
  const runId = run.runId ?? "<run>";
  return [
    `execution: completed (attempt ${done.attempt}); verification: not run -- the run stopped on its budget after execute (saved source: ${done.sourceKind})`,
    `To verify the saved result instead of re-running: orca run eligibility ${runId}${run.taskId == null ? "" : `, then orca task verify-saved-result ${groupId} ${run.taskId}`}`,
  ];
}

/**
 * Tester D19: an installation's model here is the default a run gets when nothing chose another, not what any run ran on
 * (`orca run show` names that); the line says so.
 */
type LiveCeilingRun = { liveCeiling?: { tokens: number; cause: string; revision: number }; liveCeilingStop?: { tokens: number; cause: string; observedTokens: number; phase: string; at: string };
  ceilingContinuation?: { nextPhase: string; resumesAttempt: boolean } };
/**
 * #478 (spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.2): whether a ceiling stop continues where it stopped -- at
 * which phase, with which paid evidence -- or why it cannot (a person's hard cap; a stop that carried no continuation).
 */
export function ceilingContinuationLine(cause: string, continuation: LiveCeilingRun["ceilingContinuation"]): string {
  if (continuation === undefined) return cause === "task-cap" ? "no continuation: a person's hard cap ends the task" : "no continuation: the stop carried none, so the next run starts the task at plan";
  const paid = continuation.nextPhase === "verify" ? "the paid plan and execution" : continuation.nextPhase === "execute" ? "the paid plan" : "the previous attempt's verdict";
  return `continues at ${continuation.nextPhase} with ${paid}${continuation.resumesAttempt ? ", in the same attempt" : ""}`;
}
/**
 * Tester #290 / #297 (follow-up J): `run show` names the run's live ceiling and the stop at it. `codex exec` runs one turn
 * per phase, so a codex run's ceiling is checked only once the whole phase ends and a single execute can go past it (the
 * dogfood run used 63M under a 10M pause line; follow-up K corrected "between turns"); the human ruled a note, never a
 * block (「codex 提示就好」).
 */
export function liveCeilingLines(run: LiveCeilingRun | undefined, agentKind: string | undefined): string[] {
  if (run?.liveCeiling === undefined) return [];
  const count = (n: number): string => n.toLocaleString("en-US");
  const stop = run.liveCeilingStop;
  return [
    `live ceiling: ${count(run.liveCeiling.tokens)} tokens (${run.liveCeiling.cause}, revision ${run.liveCeiling.revision})`,
    ...(stop === undefined ? [] : [`stopped at the live ceiling: ${count(stop.observedTokens)} tokens used against ${count(stop.tokens)} (${stop.cause}, ${stop.phase}, ${stop.at})`]),
    ...(stop === undefined ? [] : [ceilingContinuationLine(stop.cause, run.ceilingContinuation)]),
    ...(agentKind === "codex" ? ["note: codex runs one turn per phase, so its live ceiling is checked only after the whole phase ends; a single execute can go past the ceiling (and the group limit) before it stops"] : []),
  ];
}

function agentList(body: unknown): string {
  const b = body as { installations?: Array<{ id: string; kind?: string; version?: string; defaults?: { model?: string } }>; rests?: Array<{ installation: string; until: number; source: string }> };
  const lines = (b.installations ?? []).map((i) => `${i.id}  ${i.kind ?? "?"}  ${i.version ?? "?"}  default model ${i.defaults?.model ?? "?"}`);
  if (lines.length === 0) lines.push("no agent installations");
  for (const rest of b.rests ?? []) lines.push(`${rest.installation} rests until ${isoTime(rest.until)} (${rest.source})`);
  return lines.join("\n");
}

interface DecisionsBody {
  // orca-group-decisions-v1 always names its group (webProtocol.ts), so no line needs a `<group>` stand-in (#727).
  groupId: string; pendingCount?: number; flaggedCount?: number;
  tasks?: Array<{ taskId: string; runs: Array<{
    runId: string;
    decisions?: Array<{ id: string; question: string; chose: string; importance: string; flag: { state: string } | null }>;
    pending?: Array<{ pendingId: string; reason: string; question: string | null; chose: string | null; state: string; importance: string }>;
    unlanded?: Array<{ entryIndex: number; question: string | null; chose: string | null; importance: string }>;
  }> }>;
}

/**
 * Tester #189: `decision list` printed a truncated dump, so the pendingId an approve or reject needs could not be read
 * off it. One line per decision; a pending one still waiting gets the exact commands that answer it.
 */
function decisionList(body: unknown): string {
  const b = body as DecisionsBody;
  const group = b.groupId;
  const said = (question: string | null, chose: string | null) => `${question ?? "?"} -> ${chose ?? "?"}`;
  const lines = [`group ${group}  pending ${b.pendingCount ?? 0}  flagged ${b.flaggedCount ?? 0}`];
  for (const task of b.tasks ?? []) for (const run of task.runs) {
    for (const d of run.decisions ?? []) lines.push(`landed ${d.id} (${d.importance}): ${said(d.question, d.chose)}${d.flag === null ? "" : ` [${d.flag.state}]`}`);
    for (const p of run.pending ?? []) {
      lines.push(`pending ${p.pendingId} (${run.runId}, ${p.importance}, ${p.reason}): ${said(p.question, p.chose)}${p.state === "pending" ? "" : ` [${p.state}]`}`);
      if (p.state === "pending") {
        lines.push(`  approve: orca decision approve ${group} ${p.pendingId} --undo-how '<an executable undo>'`);
        lines.push(`  reject:  orca decision reject ${group} ${p.pendingId} [--because '<why>']`);
      }
    }
    for (const u of run.unlanded ?? []) lines.push(`unlanded ${run.runId} #${u.entryIndex} (${u.importance}): ${said(u.question, u.chose)} (never landed; no pending id to approve)`);
  }
  if (lines.length === 1) lines.push("no decisions");
  return lines.join("\n");
}

export const READ_ROWS: CommandDef[] = [
  read({ domain: "project", action: "list", summary: "the registered projects: key, kind, control repository id, and root (a multi's member projects)", paths: () => ["projects"],
    format: projectList }),
  read({ domain: "project", action: "show", summary: "the project's workspace mode and integration settings (and their revision); a registered project that is not mounted says so",
    positionals: [{ name: "project", required: false, isProject: true, summary: "the project (id or path), as --project; default: the registered repository holding cwd" }],
    answersUnmounted: true, format: projectShow,
    paths: async (context) => {
      const p = await unmountedOr(context);
      return "unmounted" in p ? [] : [`repositories/${p.repoId}/workspace`, `repositories/${p.repoId}/integration`];
    },
    compose: async (bodies, context) => {
      const p = await unmountedOr(context);
      // Project remove spec 2026-11-25 §6.2 b (tester #470): what `project list` lists, `show` answers -- registered, not mounted.
      if ("unmounted" in p) {
        const { projectKey, path, reason } = p.unmounted;
        return { schema: "orca-project-show-v1", repoId: null, projectKey, path, mounted: false, reason, next: [`orca project remove ${projectKey} --as-person`] };
      }
      // Issue 146: a dir or multi project says so (a multi with its members); a repository's body keeps its shape.
      return {
        schema: "orca-project-show-v1", repoId: p.repoId, projectKey: p.projectKey, path: p.path,
        ...(p.kind === undefined ? {} : { kind: p.kind }), ...(p.dirs === undefined ? {} : { dirs: p.dirs }),
        workspace: bodies[0], integration: bodies[1],
      };
    } }),
  // Issue 151: every group by default (spec §4); with --project, only that project's groups.
  read({ domain: "group", action: "list", summary: "every group (with --project, that project's); default JSON is a versioned inventory with id, repository and state only for archived/closed groups",
    paths: () => [], // The composed read probes the compact route before deciding whether to read summary.
    flags: [{ name: "full", type: "boolean", summary: "with --json: keep the complete legacy summary, including archive details" },
      { name: "fields", type: "string", summary: "with --json: keep only these comma-separated fields of each group (groupId is always kept), e.g. state,completion" }],
    examples: ["orca group list", "orca group list --json --fields state,completion,counts", "orca group list --json --full"],
    compose: (_bodies, context) => readGroupList(context),
    format: groupList }),
  // #664: groups whose repoId no registered project owns (a removed project leaves its history behind). Read-only and
  // local: it needs no panel answer, opens the store read-only, and offers no removal -- that stays a person's call.
  // #670 Slot A: --details adds typed unplaceable bodies and SQL last activity, still without bytes or removal.
  {
    domain: "group", action: "orphans",
    summary: "groups whose project is no longer registered (read-only). A removed project leaves its groups in the control store; this lists them so they are not invisible. A flow, dir or multi-directory group is owned by its project, not by the vault its plan names; a group whose owner cannot be named is not listed here (--details names it as unplaceable). `orca gc --orphans` deletes archived ones",
    positionals: [], flags: [ORPHAN_DETAILS_FLAG], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/orphans.js")).runOrphans },
    exitCodes: { 0: "reported (an empty list means every group belongs to a registered project)", 1: "refused here: no projects file, an invalid projects file, or no readable control store" },
    examples: ["orca group orphans", "orca group orphans --details --control-state-dir /path/to/state", "orca group orphans --json"],
    format: () => "",
  },
  read({ domain: "group", action: "show", summary: "one group's full view (large; poll with group brief, and read runs with --runs summary first); under --json the group's state fields are nested under `.body.summary` (e.g. `.body.summary.acceptance.tip`), beside `.body.runs`, `.body.plan` and the rest of the view", positionals: [GROUP],
    flags: [{ name: "runs", type: "string", summary: `${RUNS_MODES.join(" or ")}: full (default) prints each run's whole entry; summary prints one compact entry per run (${RUN_SUMMARY_FIELDS.join(", ")})` }],
    examples: ["orca group show g1", "orca group show g1 --runs summary --json", "orca group show g1 --json | jq .body.summary.acceptance.tip"],
    // Read-degrade spec 2026-12-19 D2: a group still clarifying (never split; archived or not) has no plan, so no group
    // view (N1 DR25); "show me this group" answers its requirement view instead of refusing. Its state stays at .body.summary.
    paths: (c) => { runsMode(c); return []; },
    compose: async (_bodies, c) => {
      let view: unknown;
      try { view = await c.read(`groups/${ids(c, "group")}`); }
      catch (error) {
        if (readFailureCode(error) !== "requirement-not-split") throw error;
        fullShowGroup = null;
        return c.read(`groups/${ids(c, "group")}/requirement`);
      }
      fullShowGroup = runsMode(c) === "full" ? ids(c, "group") : null;
      const shown = runsMode(c) === "full" ? view : { ...(view as object), runs: (view as { runs: Array<Record<string, unknown>> }).runs.map(runSummary) };
      // #616: the advisory only decorates the text view; under --json its result was discarded, so it is not read.
      if (c.args.global.json) return shown;
      const pair = await readCountPair(c);
      if (pair === null) return shown;
      const original = view as { epoch?: unknown; summary?: unknown };
      const { groupBriefV1Schema } = await import("../../control/webProtocol.js");
      const summary = groupBriefV1Schema.safeParse({ schema: "orca-group-brief-v1", ...(original.summary as object) });
      if (original.epoch !== pair.epoch || !summary.success || !countPairMatches(ids(c, "group"), { ...pair, brief: summary.data })) {
        c.io.stderr("suite-count advisory unavailable: inconsistent group view\n");
        return shown;
      }
      return Object.defineProperty(shown as object, suiteCountNotice, { value: countNoticeLines(pair) });
    },
    format: (body) => field(body, "schema") === "orca-requirement-view-v1" ? clarifyingGroupShow(body) : [formatWithUnestimated(body), ...((body as { [suiteCountNotice]?: string[] })[suiteCountNotice] ?? []), ...evidenceMissingLines((body as GroupView).summary.groupId, (body as GroupView).runs, (body as GroupView).summary.archived === true), ...largeShowTip(body)].join("\n") }),
  // Issue #199: the summary route answers the compact body itself, so a poll ships neither the full view's plan and
  // runs nor a clarifying group's refusal (its full view is refused; its summary is not).
  read({ domain: "group", action: "brief", summary: "one group's state, completion, counts and blockers, without the full view; under --json the same fields are flat at `.body` (e.g. `.body.acceptance.tip`, where group show has `.body.summary.acceptance.tip`), plus brief-only keys such as `.body.warnings`", positionals: [GROUP],
    examples: ["orca group brief g1", "orca group brief g1 --json | jq .body.acceptance.tip"],
    paths: (c) => [`groups/${ids(c, "group")}/brief`],
    compose: async ([brief], c) => {
      // #616: the advisory only decorates the text view; under --json its result was discarded, so it is not read.
      if (c.args.global.json) return brief;
      const pair = await readCountPair(c);
      return pair !== null ? Object.defineProperty(pair.brief, suiteCountNotice, { value: countNoticeLines(pair) }) : brief;
    },
    // Tester #285: the brief names the runs under way whose agent reports usage only at phase end (controlApi.ts).
    format: (body) => { const note = field(body, "phaseEndUsage") as { runIds: string[]; asOf: number | null } | undefined;
      const groupId = field(body, "groupId"), acceptance = field(body, "acceptance") as Parameters<typeof acceptanceLines>[1];
      const costs = (field(body, "costOutliers") as TaskCost[] | undefined) ?? [];
      return [...firstFailureLines(body), ...groupProblemLines(body as Parameters<typeof groupProblemLines>[0]),
        briefText(body), ...((body as { [suiteCountNotice]?: string[] })[suiteCountNotice] ?? []),
        ...activeRunLines(field(body, "activeRuns") as Parameters<typeof activeRunLines>[0]), ...requirementRecoveryLines(body), ...deliveryOrderDroppedLines(body), ...acceptedConflictLines(field(body, "requirement")), ...ideaShapeLines(field(body, "requirement")), ...criterionAmendmentLines(field(body, "requirement")), ...budgetHeadroomLines(body), ...(note === undefined ? [] : phaseEndBudgetLines(note.runIds, note.asOf)),
        // Tester follow-up K, item 2: the acceptance line show prints, with its full-suite warning.
        ...(typeof groupId === "string" ? acceptanceLines(groupId, acceptance, (field(body, "requirementReview") as { state?: string } | undefined)?.state) : []),
        ...(typeof groupId === "string" ? deliveryLines(groupId, field(body, "deliveredAcceptance") as Parameters<typeof deliveryLines>[1], field(body, "integration") as { retryAfter?: number; transient?: number; transientReason?: string | null } | undefined) : []),
        // Tester #359: a review that did not pass, with what answers it, as group show prints it.
        ...(typeof groupId === "string" ? reviewLines(groupId, field(body, "requirementReview") as Parameters<typeof reviewLines>[1]) : []),
        // Tester #419: a criteria-review judge that failed or is blocked at its cap, with the next step; #419/#485: advisory
        // beside a passed requirement review.
        ...criteriaReviewLines(field(body, "criteriaReviews") as Parameters<typeof criteriaReviewLines>[0],
          (field(body, "requirementReview") as { state?: string } | undefined)?.state === "passed"),
        // Tester #321 part C: each task costing a multiple of the group median, or running long, in words.
        // #730: its retries are task show's (summed over the task's own runs); the polled brief points there and reads
        // no group results (0.8 s of a 1.03 s poll).
        ...(typeof groupId === "string" ? costs.map((cost) => `${taskCostLine(cost)}; its runs and retries: orca task show ${groupId} ${cost.taskId}`) : []),
        // Tester #348 review: each run the read schema cannot decode, with its task.
        ...unreadableRunLines(field(body, "unreadableRuns")),
        // Pre-existing failures spec L4 (#341): what Orca already knows was red at this group's base.
        ...knownRedAtBaseLines(field(body, "knownRedAtBase")),
        // Tester #402: the rows that wait for an answer, with the command that answers each.
        ...(typeof groupId === "string" ? preexistingFailureWaitingLines(field(body, "preexistingFailuresWaiting"), groupId,
          { acceptance: acceptance?.result, review: (field(body, "requirementReview") as { state?: string } | undefined)?.state, archived: field(body, "archived") === true }) : []),
        // Tester #365(a): where a kept delivery's files are, from the brief's own delivery (absent: nothing said).
        // Working-tree delivery spec §4.2 item 3: the first-use question, before the kept lines.
        ...(typeof groupId === "string" ? deliveryQuestionLines(groupId, body as KeptSummary, field(body, "delivery") as string | undefined, field(body, "projectDeliveryChosen")) : []),
        ...(typeof groupId === "string" ? keptLines(groupId, body as KeptSummary, field(body, "delivery") as string | undefined) : []),
        // spec §4.6: a working-tree group's record, as the brief carries it (absent for every other delivery).
        ...(typeof groupId === "string" ? workingTreeLines(groupId, body as KeptSummary, field(body, "integration") as WorkingTreeView | undefined, field(body, "checkoutPath")) : []),
        // Tester #381: the older estimate instruction group confirm warned about, kept.
        ...groupInstructionLines(field(body, "estimatorInstruction")),
        // Tester #552: a draft group whose plan a person must confirm names that step; no other draft does (audit 2026-12-03).
        ...(typeof groupId === "string" ? draftConfirmLines(groupId, field(body, "state"), field(body, "awaitingConfirm")) : [])].join("\n"); } }),
  read({ domain: "requirement", action: "show", summary: "a requirement's rounds, drafts and document", positionals: [GROUP], paths: (c) => [`groups/${ids(c, "group")}/requirement`],
    format: requirementShow }),
  read({ domain: "proposal", action: "show", summary: "the group's budget proposal: version, allocations, group limit, revision", positionals: [GROUP],
    paths: (c) => [`groups/${ids(c, "group")}`, `groups/${ids(c, "group")}/funding-preview`],
    // Dogfood run 3 F23: the document carries no estimates, so its lines are read from the view it is composed from (the
    // confirm row's pattern, one command per CLI process); its JSON is unchanged.
    // Issue #212: --json carries the funding rows the human lines are made from (only-add; absent when there are none).
    // Tester #173/#224/#266 (follow-up L): the view's estimateHistory as lines and, only-add, as --json's `estimateHistory`.
    compose: ([view, funding]) => {
      const v = view as Parameters<typeof proposalDocument>[0], history = (view as { estimateHistory?: EstimateHistory }).estimateHistory;
      proposalNote = [...unestimatedLines(v.summary.groupId, v), ...softCeilingLines(v), ...fundingLines(funding), ...historyLines(history), ...contextHandoffLines(v.proposal.contextPolicy.handoffAtContextTokens)];
      const body = withFunding(proposalDocument(v), funding) as Record<string, unknown>;
      return history === undefined ? body : { ...body, estimateHistory: history };
    },
    format: (body) => {
      const { funding: _shownAsLines, estimateHistory: _historyAsLines, ...document } = body as Record<string, unknown>;
      const lines = proposalNote; proposalNote = []; return lines.length === 0 ? text(document) : `${text(document)}\n${lines.join("\n")}`;
    } }),
  read({ domain: "task", action: "show", summary: "one task of a group and its runs", positionals: [GROUP, TASK], paths: (c) => [`groups/${ids(c, "group")}`],
    compose: async ([view], c) => {
      const v = view as GroupView;
      // Tester #321 part C: the task's cost over all its runs against the group median (only-add; absent without runs).
      const cost = viewTaskCost(v.runs as Parameters<typeof viewTaskCost>[0], ids(c, "task"), Date.now());
      const runs = v.runs.filter((r) => r.taskId === ids(c, "task"));
      // Tester #539: the checks the task was retried after, from each of its runs' results (only-add; a run whose results do
      // not read, as on an older panel, adds nothing).
      const results = await Promise.all(runs.map((run) => c.read(`runs/${encodeURIComponent(String(run.runId))}/results`).catch(() => ({}))));
      const retries = sumCheckRetries(results as Parameters<typeof sumCheckRetries>[0]);
      return { schema: "orca-task-show-v1", groupId: v.summary.groupId, revision: v.summary.commandRevision, task: v.workItems.find((w) => w.taskId === ids(c, "task")), runs,
        ...(cost === null ? {} : { cost }), ...(retries.length === 0 ? {} : { retries }) };
    },
    // Tester follow-up F §4 (empty-result): the task's current run, when its attempt changed nothing, in words.
    format: (body) => {
      const b = body as { groupId?: string; task?: NoChangeItem; runs?: Array<EmptyResultRun & { offPlanWrites?: OffPlanWrite }>; cost?: TaskCost; retries?: Parameters<typeof taskCostLine>[1] };
      const current = (b.runs ?? []).filter((run) => run.runId === b.task?.currentRunId);
      const lines = [...emptyResultLines(current), ...noChangeLines(b.groupId ?? "?", b.task === undefined ? [] : [b.task], current), ...(b.cost === undefined ? [] : [taskCostLine(b.cost, b.retries)]),
        // Tester #348 review: this task's runs the read schema cannot decode.
        ...unreadableRunLines((b.task as { unreadableRuns?: unknown } | undefined)?.unreadableRuns), ...current.flatMap(offPlanWriteLines)];
      // Tester #731: the cost and retries have their own line above; the generic dump does not print them a second time.
      const rest = text(body, "", new Set(b.cost === undefined ? [] : ["cost", "retries"]));
      return lines.length === 0 ? rest : `${rest}\n${lines.join("\n")}`;
    } }),
  // Tester follow-up G Part 4.7: a task's handoffs -- every run's version, or one run's summary and handoff with --run.
  read({ domain: "task", action: "handoff", summary: "a task's handoffs: every run's version and summary, or one run's handoff and summary with --run", positionals: [GROUP, TASK],
    flags: [{ name: "run", type: "string", summary: "the run whose handoff to print" }],
    paths: (c) => typeof c.args.flags.run === "string" ? [`groups/${ids(c, "group")}/handoffs/${ids(c, "task")}/${c.args.flags.run}`] : [`groups/${ids(c, "group")}`],
    compose: ([body], c) => {
      if (typeof c.args.flags.run === "string") return body;
      const handoffs = ((body as { handoffs?: Array<{ taskId: string }> }).handoffs ?? []).filter((entry) => entry.taskId === ids(c, "task"));
      return { schema: "orca-task-handoffs-v1", groupId: ids(c, "group"), taskId: ids(c, "task"), handoffs };
    },
    format: (body) => {
      const b = body as { schema?: string; handoffs?: Array<{ runId: string; outcome: string; handoff: { state: string; reason: string | null }; summary: { state: string; reason: string | null }; summaryText: string | null }>; handoff?: string | null; summary?: string | null };
      if (b.schema === "orca-task-handoff-v1") return ["summary:", b.summary ?? "(none)", "", "handoff:", b.handoff ?? "(none)"].join("\n");
      if ((b.handoffs ?? []).length === 0) return "no handoffs";
      const state = (file: { state: string; reason: string | null }): string => file.reason === null ? file.state : `${file.state} (${file.reason})`;
      return (b.handoffs ?? []).map((entry) => [`run ${entry.runId} (${entry.outcome}): handoff ${state(entry.handoff)}, summary ${state(entry.summary)}`,
        ...(entry.summaryText === null ? [] : entry.summaryText.replace(/\n$/, "").split("\n").map((line) => `  ${line}`))].join("\n")).join("\n");
    } }),
  read({ domain: "run", action: "show", summary: "one run: its entry in the group view, the newest 10 activity rows, the evidence summary",
    positionals: [RUN], flags: [{ name: "group", type: "string", summary: "the run's group, checked to hold the run (default: the run's own group)" }],
    // Read-degrade spec D2: an unreadable run's evidence is not listed (its manifest refuses with the same reason).
    paths: async (c) => {
      const located = await runEntryOf(c, ids(c, "run"));
      shownRuns.set(c, located);
      return [`runs/${ids(c, "run")}/activity`, ...(located.unreadable === undefined ? [`runs/${ids(c, "run")}/evidence`] : [])];
    },
    compose: async ([activity, evidence], c) => {
      const located = shownRuns.get(c)!;
      shownRuns.delete(c);
      const entries = (field(activity, "entries") as unknown[] | undefined) ?? [];
      const manifest = (field(evidence, "entries") as Array<{ evidenceId: string; kind: string; byteLength: number | null; missing?: true }> | undefined) ?? [];
      // Tester #285: the transcript's last write, when the listing gives one; a refused or older listing adds nothing.
      const lastTranscriptAt = field(await c.read(`runs/${ids(c, "run")}/transcripts`).catch(() => null), "lastTranscriptAt");
      const run = located.run;
      // Tester #297 (follow-up J; human: 「codex 提示就好」): the kind of a run's installation when it has a live ceiling, so the
      // text can say a codex run's ceiling is checked only after a whole phase. An agents read that fails adds nothing.
      const installation = (run as { liveCeiling?: unknown; agent?: { installation: string } } | undefined)?.liveCeiling === undefined ? undefined : (run as { agent?: { installation: string } }).agent?.installation;
      const agentKind = installation === undefined ? undefined
        : ((field(await c.read("agents").catch(() => null), "installations") as Array<{ id: string; kind?: string }> | undefined) ?? []).find((entry) => entry.id === installation)?.kind;
      return {
        schema: "orca-run-show-v1", groupId: located.groupId, ...(located.unreadable === undefined ? { run } : { unreadable: located.unreadable }),
        ...(typeof lastTranscriptAt === "number" ? { lastTranscriptAt } : {}),
        ...(typeof agentKind === "string" ? { agentKind } : {}),
        activity: { entries: entries.slice(0, 10), more: entries.length > 10 },
        ...(located.unreadable !== undefined ? {} : { evidence: { count: manifest.length, entries: manifest.map(({ evidenceId, kind, byteLength, missing }) => ({ evidenceId, kind, byteLength, ...(missing === true ? { missing } : {}) })) } }),
      };
    },
    format: (body) => {
      const b = body as { groupId: string; run: { runId?: string; taskId?: string | null; state?: string; phase?: string; outcome?: string | null; agent?: { installation: string; model: string | null }; stopReason?: string | null; pathPolicyMisses?: Array<{ repoKey: string | null; path: string }>; offPlanWrites?: OffPlanWrite; failureCause?: { cause: string; phase: string | null; retries: number; detail: string | null } | null; diagnosis?: { formatFailureWork?: FormatFailureWork; failureCause?: { detail: string | null }; formatField?: string }; postMergeCheck?: PostMergeCheckView; catalogMiss?: string } | undefined; activity: { entries: Array<{ kind: string; at: number; body: unknown }> }; evidence?: { count: number }; unreadable?: UnreadableRunEntry };
      // Issue #140: why a run stopped is what a person opens run show for; it gets whole lines, not the 160-char line.
      const cause = b.run?.failureCause ?? null;
      const why = [
        ...(b.run?.state === undefined ? [] : [`state: ${b.run.state}`]),
        // Tester #469: evidence gone from disk, by id, and the exit that works.
        ...evidenceMissingLines(b.groupId, b.run === undefined ? [] : [b.run as Record<string, unknown>]),
        // Tester #348 review: a quota probe's verdict (the compact line above cuts off before it).
        ...probeVerdictLines(b.run as { purpose?: string; probeVerdict?: ProbeVerdictView } | undefined),
        // Tester D19: the agent and model this run was frozen with, not the installation's default.
        ...(b.run?.agent === undefined ? [] : [`agent: ${b.run.agent.installation}, model ${b.run.agent.model ?? "(the agent's default)"}`]),
        ...runUsageLines(b.run as UsageRun | undefined, (body as { lastTranscriptAt?: number }).lastTranscriptAt),
        ...liveCeilingLines(b.run as LiveCeilingRun | undefined, (body as { agentKind?: string }).agentKind),
        ...runUsageDetailLines((b.run as { usageDetail?: UsageDetailLine[] } | undefined)?.usageDetail),
        ...(b.run?.stopReason == null ? [] : [`stopReason: ${b.run.stopReason}`]),
        // #748: what memory the run got, or why none (one wording, memoryState.ts runMemoryLine).
        ...((b.run as { memory?: RunMemoryView } | undefined)?.memory === undefined ? [] : [runMemoryLine((b.run as { memory: RunMemoryView }).memory)]),
        // Tester #235 (follow-up K): ccloop's repeated-failure stop ends `exhausted` while attempts remain; say what it is.
        ...(b.run?.stopReason === REPEATED_FAILURE_STOP ? ["why: the same failure repeated, so it stopped (not a budget or attempt limit)"] : []),
        // Tester #267: a work run blocked before ccloop stated an outcome is resumed where it stopped, not retried as a task.
        ...(b.run?.state === "blocked" && b.run.phase === "work" && b.run.outcome === null && b.run.runId !== undefined ? [`To resume it where it stopped: ${recoveryRetryCommand(b.run.runId)}`] : []),
        ...(cause === null ? [] : [`failureCause: ${cause.cause}${cause.phase === null ? "" : ` (phase ${cause.phase})`}${cause.retries > 0 ? `, ${cause.retries} retr${cause.retries === 1 ? "y" : "ies"}` : ""}`]),
        ...(cause?.detail == null ? [] : [`detail: ${cause.detail}`]),
        // Issue #209: a 0-usage rate limit on a model the agent's catalog does not list may be the provider refusing the model.
        ...(b.run?.catalogMiss === undefined ? [] : [`hint: this run used no tokens and its model is not in the agent's catalog (${b.run.catalogMiss}); the provider may have refused the model rather than limited the rate. Choose a listed model (agent preferences, or the group's agent selection) and retry the task.`]),
        // Tester follow-up J (#299): a provider 404 on the model is not retried and the model is never switched by Orca.
        ...(cause?.cause !== MODEL_UNAVAILABLE_CAUSE ? [] : [`hint: the provider does not serve model ${b.run?.agent?.model ?? "(the agent's default)"} for ${b.run?.agent?.installation ?? "this agent"}; Orca does not retry it or switch the model. Choose another agent or model: ${b.run?.taskId
          // Tester #368a: a task's run means the group started, and proposal set-agent is refused from then on; the retry's
          // --agent resolves the installation's default model, never the operator's preferences (agentSwitch.ts), so the
          // retry names the model (#368 b).
          ? `${modelUnavailableCommand(b.groupId, b.run.taskId)}.`
          : "orca agent set-preferences (the operator's model), or orca proposal set-agent / orca requirement set-agent (this group's selection)."}`]),
        // Tester #347: the agent stopped after a short message without working; not a format problem of a finished answer.
        ...(cause?.cause !== NARRATION_ONLY_CAUSE ? [] : ["hint: the agent ended its turn after a short message without doing the task (no tool, command or file change, no answer). The next retry of this task is told so."]),
        // #122: a provider's 400 about the response format has one way out, ccloop's opt-in prompt mode.
        ...(rejectsOutputSchema([cause?.detail, b.run?.diagnosis?.failureCause?.detail, b.run?.stopReason])
          ? [`hint: the provider refused the structured-output request (--output-schema). Set "structuredOutput": "prompt" on the codex installation ${b.run?.agent?.installation ?? "the run used"} in the agents table; ccloop never chooses it on its own.`] : []),
        // Off-plan writes spec W3 (#346): beside the path misses, what a landed run changed outside its targetPaths.
        ...(b.run === undefined ? [] : offPlanWriteLines(b.run)),
        ...(b.run?.pathPolicyMisses?.length ? ["observed path misses:", ...b.run.pathPolicyMisses.map((miss) => `  ${miss.repoKey === null ? "" : `${miss.repoKey}:`}${miss.path}`), ...(b.run.taskId ? [`To allow only these paths: orca task retry ${b.groupId} ${b.run.taskId} --allow-observed-paths`] : [])] : []),
        // Tester #274: the field ccloop's strict execute shape refused in the agent's answer.
        ...(b.run?.diagnosis?.formatField === undefined ? [] : [formatFieldLine(b.run.diagnosis.formatField)]),
        ...formatFailureLines(b.run?.diagnosis?.formatFailureWork),
        ...emptyResultLines(b.run === undefined ? [] : [b.run as EmptyResultRun]),
        ...workerLostLines(b.run === undefined ? [] : [b.run as EmptyResultRun]),
        ...sessionCleanupLines(b.run as { sessionCleanup?: unknown } | undefined),
        ...executionCompleteLines(b.groupId, b.run as CompletedRun | undefined),
        ...postMergeCheckLines(b.run?.postMergeCheck),
      ];
      // The run and each activity body stay one summary line; a cut one says once where the whole value is (#731).
      const cut = { any: false };
      return [`group ${b.groupId}`, ...(b.unreadable === undefined ? [`run ${compact(b.run, undefined, cut)}`] : unreadableRunLines([b.unreadable])), ...why, "activity (newest first):", ...b.activity.entries.map((e) => `  ${scalarText("at", e.at)} ${e.kind} ${compact(e.body, 100, cut)}`),
        b.evidence === undefined ? "evidence: not listed (the run is unreadable)" : `evidence: ${b.evidence.count} entr${b.evidence.count === 1 ? "y" : "ies"}`,
        ...(cut.any ? [CUT_HINT] : [])].join("\n");
    } }),
  read({ domain: "run", action: "activity", summary: "a run's newest 200 activity rows, newest first", positionals: [RUN], paths: (c) => [`runs/${ids(c, "run")}/activity`] }),
  // Issue #184: an agent that has an evidence id from the manifest can read that entry's content, not only list it.
  read({ domain: "run", action: "evidence", summary: "a run's evidence manifest, or one entry's content when --id names it",
    positionals: [RUN],
    flags: [
      { name: "id", type: "string", summary: "an evidence id the manifest lists: print that entry's content" },
      { name: "max-bytes", type: "integer", summary: "with --id: cap the content sent (default 262144; 0 sends the whole entry)" },
    ],
    examples: ["orca run evidence run-1", "orca run evidence run-1 --id ev-1"],
    paths: (c) => {
      const path = `runs/${ids(c, "run")}/evidence`;
      const id = c.args.flags.id;
      if (typeof id !== "string") return [path];
      const max = c.args.flags["max-bytes"];
      return [`${path}/${id}/content${typeof max === "number" ? `?maxBytes=${max}` : ""}`];
    },
    format: (body) => evidenceContent(body) }),
  // Live transcript spec Correction (session 3cfc2e73, F5): the socket serves the Web's transcript routes; a run Orca
  // dispatched is refused there. Without --call: the run's calls (no paths); with it: one window, the tail by default.
  read({ domain: "run", action: "transcript", summary: "a run's agent transcript: its calls, or one call's window (tail by default), redacted as the Web shows it",
    positionals: [RUN],
    flags: [
      { name: "call", type: "string", summary: "<attempt>/<phase>/<seq> as the call list prints it (default: list the calls)" },
      { name: "before", type: "integer", summary: "the window ending at this byte offset: pass a shown window's start to page back" },
      { name: "after", type: "integer", summary: "the window starting at this byte offset: pass a shown window's end to follow" },
      { name: "thinking", type: "boolean", summary: "include thinking events" },
    ],
    examples: ["orca run transcript run-1", "orca run transcript run-1 --call 1/plan/1", "orca run transcript run-1 --call 1/plan/1 --before 4096"],
    paths: (c) => [transcriptPath(c)], format: transcriptText }),
  read({ domain: "run", action: "results", summary: "a run's saved results: the task's explanation and outputs per attempt, and whether the saved result can be recovered",
    positionals: [RUN], paths: (c) => [`runs/${ids(c, "run")}/results`],
    // Tester follow-up F §4 (#183): --json reads the eligibility too and adds `recoverability` to the body (only-add);
    // --quiet prints nothing, so it reads nothing more.
    compose: async ([results], c) => {
      if (c.args.global.quiet || typeof results !== "object" || results === null) return results;
      let eligibility: Eligibility;
      try { eligibility = await c.read(`runs/${ids(c, "run")}/saved-result-eligibility`) as Eligibility; }
      catch (error) { eligibility = { unreadable: readFailureCode(error) }; }
      // Tester #274: the refused field of a format failure, from the run's entry in its group view, for the human text only
      // (--json keeps its two reads and its bytes; `run show --json` carries diagnosis.formatField).
      let formatField: string | undefined;
      const groupId = (results as RunResultsBody).groupId;
      if (groupId !== undefined && !c.args.global.json) {
        try { formatField = (await c.read(`groups/${groupId}`) as { runs: Array<{ runId: string; diagnosis?: { formatField?: string } }> }).runs.find((r) => r.runId === ids(c, "run"))?.diagnosis?.formatField; }
        catch { formatField = undefined; }
      }
      return { ...results, recoverability: recoverabilityOf(eligibility, results as RunResultsBody), ...(formatField === undefined ? {} : { formatField }) };
    },
    format: runResultsText }),
  read({ domain: "run", action: "eligibility", summary: "whether a run's saved result can be verified instead of re-run", positionals: [RUN], paths: (c) => [`runs/${ids(c, "run")}/saved-result-eligibility`] }),
  read({ domain: "decision", action: "list", summary: "a group's landed, pending and unlanded decisions", positionals: [GROUP], paths: (c) => [`groups/${ids(c, "group")}/decisions`], format: decisionList }),
  read({ domain: "correction", action: "list", summary: "every recorded correction, its debug groups and closed state", paths: () => ["corrections"] }),
  read({ domain: "agent", action: "list", summary: "the agent installations the panel can run", paths: () => ["agents"], format: agentList }),
  // Session af2ceee1 F7: an agent could not read the preferences it was about to replace with `agent set-preferences`.
  read({ domain: "agent", action: "preferences", summary: "the operator's current agent preferences (defaultAgent, perAgent, estimator, reconcile, review) and their revision", paths: () => ["operator/agent-preferences"] }),
  read({ domain: "agent", action: "models", summary: "an installation's models", positionals: [{ name: "installation", summary: "an installation id", required: true }],
    paths: (c) => [`agents/${ids(c, "installation")}/models`] }),
  read({ domain: "usage", action: "show", summary: "tokens used per model, the caps and the spend revision",
    flags: [
      { name: "scope", type: "string", summary: "all (default) or repo:<repoId>" }, { name: "from", type: "integer", summary: "epoch ms" },
      { name: "to", type: "integer", summary: "epoch ms" }, { name: "group-by", type: "string", summary: "model|repo|day|week|month" },
    ],
    paths: ({ args }) => {
      const query = [`scope=${encodeURIComponent(String(args.flags.scope ?? "all"))}`];
      for (const [flag, key] of [["from", "from"], ["to", "to"], ["group-by", "groupBy"]] as const) if (args.flags[flag] !== undefined) query.push(`${key}=${encodeURIComponent(String(args.flags[flag]))}`);
      return [`usage?${query.join("&")}`];
    } }),
  read({ domain: "orchestration", action: "show", summary: "how many groups run at once, and how many hold a slot now", paths: () => ["orchestration"] }),
  read({ domain: "recovery", action: "list", summary: "what blocks dispatch: global, group and run blockers, tasks held for a person, and runs a stop could not end", paths: (c) => [c.args.flags.all === true ? "recovery?all=1" : "recovery"],
    flags: [{ name: "all", type: "boolean", summary: "also list the handoff rows whose request is finished" }], format: recoveryList }),
  read({ domain: "command", action: "show", summary: `a command's retained result, looked up under its scope: ${COMMAND_SCOPES}`,
    positionals: [{ name: "commandId", summary: "the id the CLI printed (cli-<uuid>)", required: true }],
    flags: [
      { name: "group", type: "string", summary: "a group's command" }, { name: "operator", type: "boolean", summary: "an operator setting's command" },
      { name: "spend", type: "boolean", summary: "a spend command" }, { name: "corrections", type: "boolean", summary: "a correction command" },
      { name: "orchestration", type: "boolean", summary: "an orchestration command" },
    ],
    examples: ["orca command show cli-0f1e… --group g1", "orca command show cli-0f1e… --spend"],
    paths: async (c) => [`groups/${await commandScope(c)}/commands/${ids(c, "commandId")}`] }),
];
