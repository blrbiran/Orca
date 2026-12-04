/**
 * Pre-existing failures spec 2026-11-18 L2 (#341): a check that was already red before a task changed anything becomes one
 * problem row on the group, keyed by the command, with three answers a person records for the review.
 *
 * Two sources feed a row (Task 3 ruling in the ledger):
 * - `agent`: a run's result carries a major decision whose question starts with the fixed marker the loop contract tells
 *   the agent verbatim (loopPlans.ts PREEXISTING_FAILURE_CONSTRAINT). Orca reads the marker, never free text (Rule 5),
 *   and records one `preexisting-failure` activity row per command per run when the run's terminal is collected.
 * - `base-check`: L3's base run answered red at the group's (repository, base) for a command one of this group's task
 *   runs failed with `required-check-failed` (baseCheckRecord.ts) -- whichever group's run asked for it first.
 *
 * The answers live in the group body under `preexistingFailureAnswers`, keyed by the command; a group with none has no
 * key, so every group recorded before this change keeps its bytes.
 */
import { recordActivity } from "./activity.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { answeredBaseChecksAt, baseCheckScopeOf, readBaseCheck, requestReportedBaseCheck } from "./baseCheckRecord.js";
import { terminalKindOf } from "./archivedMark.js";
import { applyWebCommand } from "./commandLedger.js";
import { dirWorkspaceOf } from "./dirGroup.js";
import { multiDirOf } from "./multiGroup.js";
import { reviewRequired } from "./requirementReviewRecord.js";
import { settlingPersonFor } from "./commandClient.js";
import { readConfirmedTaskExecution } from "./executionSnapshot.js";
import { ControlError } from "./errors.js";
import { cutUtf8 } from "./noChange.js";
import { reportedDecisionsOf } from "./reportedDecisions.js";
import { commandSuccess } from "./stopIntent.js";
import type { ControlStore } from "./store.js";
import type { CommandErrorBodyV1, CommandSuccessV1, PreexistingFailureAnswer, RawAuthorityCommandV1 } from "./webProtocol.js";

/** Spec L2, verbatim: the marker a reported decision's question starts with; the command follows it. */
export const PREEXISTING_FAILURE_PREFIX = "Pre-existing failure:";
/** Bounds on what one report keeps (the activity row and the problem row show them). */
export const PREEXISTING_COMMAND_MAX_BYTES = 1024;
export const PREEXISTING_CHOSE_MAX_BYTES = 2048;
export const PREEXISTING_SAID_MAX_BYTES = 2048;
/** At most this many distinct commands are kept from one run's report. */
export const PREEXISTING_PER_RUN_MAX = 16;

export interface PreexistingFailureReport { command: string; chose: string; said?: string }
export interface PreexistingFailureRow {
  command: string;
  /** The task runs whose agent reported it (first report first); empty when only the base run found it. */
  reportedBy: Array<{ taskId: string; runId: string; chose: string; said?: string }>;
  /**
   * Where Orca learned it: the agent's report, the base run, or both (in that order). Empty for an answered row whose
   * reports were pruned by activity retention (Task 2 review I-2): the answer is kept and still reaches the review.
   */
  sources: Array<"agent" | "base-check">;
  /** The base run's red answer: the run of this group that failed the check, and when the base answered. */
  baseCheck?: { taskId: string; runId: string; at: number };
  /**
   * Tester #466: only agents reported it, and Orca's own run of the command at the group's base was green, so the report is
   * not confirmed: the row does not wait for the person and the review is told the check passed at the base. Absent otherwise.
   */
  notConfirmedAtBase?: { at: number };
  verificationNote?: string;
  answer: PreexistingFailureAnswer | null;
  /** Who recorded the answer, and when; absent while unanswered. */
  answered?: { by: string; at: number };
  /** Task 2 review I-1: whether an answer can reach anyone -- the group has a requirement review that runs (answerableGroup). */
  answerable: boolean;
  /**
   * Tester #504: the group is finished (done, archived or closed), so nothing waits for an answer now; the answer is
   * recorded, and only a review rerun would read it. Absent otherwise, so every running group's row is what it was.
   */
  onlyRerunUsesIt?: boolean;
}

/**
 * Task 2 review I-1: the answers are told only to the requirement review, so only a group whose review runs can be answered:
 * one created from a requirement under follow-up G (reviewRequired: not a plan-file group, flow child or debug group) that
 * is neither multi-directory nor dir (the review pass records those `not-run`, requirementReview.ts). Any other group's
 * rows are information only. (A dir flow group carries no requirement block, so reviewRequired already says no.)
 */
export function answerableGroup(store: ControlStore, groupId: string, body: unknown): boolean {
  return reviewRequired(store, groupId, body) && multiDirOf(body) === null && dirWorkspaceOf(body) === null;
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Tester #504: a finished group -- done, archived or closed -- has no current review to hear an answer. Its row is
 * recorded, and only a review rerun would read it. The answer command itself stays reachable (answerableGroup): a done
 * group's person may still record an answer for that rerun.
 */
function finishedGroup(body: unknown): boolean {
  return field(body, "status") === "done" || terminalKindOf(body) !== null;
}

/**
 * Tester #537: the aggregation key is the command, and agents write the marker's tail as free prose — five runs of the
 * same flaky test produced five rows because each phrased the explanation around `npm test` differently.
 *
 * The rules, in order (each step exists because a report in the tester's ledger needed it):
 *  1. A backticked first token is exact: the author delimited it, so nothing outside is part of it.
 *  2. A tail carrying a shell operator (`&&`, `|`, `;`, …) is one compound command; keep it whole. Truncating at the
 *     operator merged `true && true` into `true` — two different reports became one row.
 *  3. The first token must be executable-shaped (a known runner, a path, or a file with an extension). It takes one
 *     more word as its subcommand, and the npm family takes `run <script>`. Anything after that is prose.
 *  4. A tail with no executable-shaped first token keeps its whole text, so a report nobody can key still reaches the
 *     person and two different prose-only reports stay distinguishable.
 */
const RUNNERS = new Set([
  "npm", "npx", "pnpm", "yarn", "bun", "node", "deno", "python", "python3", "pytest", "pip", "go", "cargo", "rustc",
  "make", "cmake", "gradle", "mvn", "dotnet", "tsc", "vitest", "jest", "mocha", "eslint", "prettier", "biome", "ruff",
  "black", "mypy", "sh", "bash", "zsh", "swift", "xcodebuild", "docker", "kubectl",
]);
const npmFamily = (word: string): boolean => word === "npm" || word === "pnpm" || word === "yarn" || word === "bun";
const executableShaped = (word: string): boolean => RUNNERS.has(word) || word.includes("/") || /\.[a-z0-9]+$/i.test(word);

export function commandOfTail(tail: string): { command: string; recognized: boolean } {
  const trimmed = tail.trim();
  const quoted = /^`([^`]+)`/.exec(trimmed);
  if (quoted !== null) return { command: quoted[1].trim(), recognized: true };
  // A shell operator means the author wrote a compound command; keep it whole rather than cutting at the operator
  // (`true && true` truncated to `true` merged two different reports into one row).
  if (/&&|\|\||[|;<>]/.test(trimmed)) return { command: trimmed, recognized: true };
  const words = trimmed.split(/\s+/).filter((word) => word.length > 0);
  const bare = (word: string | undefined): string => (word ?? "").replace(/[,:;]+$/, "");
  const first = bare(words[0]);
  if (!executableShaped(first)) return { command: trimmed, recognized: false };
  const take = npmFamily(first) && bare(words[1]) === "run" ? 3 : 2;
  // A trailing parenthetical explanation is prose, not a further argument: `npm test (…)` keys as `npm test`. A trailing
  // comma (`npm test, test/…`) is the author's punctuation, not part of the command.
  return { command: words.slice(0, take).map((word) => word.replace(/[,:;]+$/, "")).join(" "), recognized: true };
}

/**
 * What the agent wrote after the command, as a note to show: the separator between the command and its note (`, …`,
 * `: …`, ` — …`) and one pair of parentheses around the whole note (`npm test (test/x.js probe)`) are the author's
 * punctuation, not the note. A paid acceptance (session c9926f89) showed `said: " (test/flaky.test.js …)"`, which the brief
 * printed after a colon as `:  (test/flaky.test.js …)` -- read as if the explanation before it had been dropped.
 * Undefined when nothing is left.
 */
export function noteOf(tail: string): string | undefined {
  let note = tail.trim().replace(/^[,;:\u2013\u2014]+\s*/u, "");
  if (/^\([^()]*\)$/.test(note)) note = note.slice(1, -1).trim();
  return note === "" ? undefined : note;
}

/**
 * Spec L2: the reported decisions that carry the marker -- major ones only (an absent grade reads as major, as every
 * reader of `importance` does), whose question starts with the marker exactly. The key is the command (`commandOfTail`),
 * so the same command reported in five phrasings is one row; a tail with no command keeps its whole text as the key, so
 * two different prose-only reports stay distinguishable. One entry per command, the first.
 */
export function preexistingFailuresOf(decisions: unknown[]): PreexistingFailureReport[] {
  const found = new Map<string, PreexistingFailureReport>();
  for (const decision of decisions) {
    if (field(decision, "importance") === "minor") continue;
    const question = field(decision, "question");
    if (typeof question !== "string" || !question.startsWith(PREEXISTING_FAILURE_PREFIX)) continue;
    let command = question.slice(PREEXISTING_FAILURE_PREFIX.length).trim();
    if (command.length >= 2 && command.startsWith("`") && command.endsWith("`")) command = command.slice(1, -1).trim();
    if (command === "") continue;
    const fullKey = commandOfTail(command).command;
    const key = cutUtf8(fullKey, PREEXISTING_COMMAND_MAX_BYTES);
    if (found.has(key)) continue;
    const chose = field(decision, "chose");
    const remainder = key !== "" && key === fullKey && command.startsWith(key) ? cutUtf8(command.slice(key.length), PREEXISTING_SAID_MAX_BYTES) : "";
    const said = noteOf(remainder);
    found.set(key, { command: key, chose: cutUtf8(typeof chose === "string" ? chose : "", PREEXISTING_CHOSE_MAX_BYTES), ...(said === undefined ? {} : { said }) });
    if (found.size >= PREEXISTING_PER_RUN_MAX) break;
  }
  return [...found.values()];
}

/**
 * Inside the caller's transaction, when a task run's terminal is collected (landed or not): one activity row per reported
 * command. A run that already has rows (a collect replayed after a crash) records nothing again. Returns how many.
 */
export function recordPreexistingFailures(store: ControlStore, run: { groupId: string; taskId: string; runId: string }, result: unknown): number {
  const reported = reportedDecisionsOf(result);
  if (reported.kind !== "array") return 0;
  const reports = preexistingFailuresOf(reported.entries);
  if (reports.length === 0) return 0;
  if (store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='preexisting-failure' LIMIT 1").get(run.runId) !== undefined) return 0;
  for (const report of reports) {
    recordActivity(store, { groupId: run.groupId, taskId: run.taskId, runId: run.runId, kind: "preexisting-failure", body: { taskId: run.taskId, runId: run.runId, ...report } });
    // Tester #466: the agent's word is checked once at the group's base when the command is one Orca may run.
    requestReportedBaseCheck(store, run, report.command);
  }
  return reports.length;
}

/** A task run of the group whose last rejection was `required-check-failed` on a named command (its stored drive). */
export interface FailedCheck { taskId: string; runId: string; command: string }
export function failedCheckOf(run: unknown): FailedCheck | null {
  const taskId = field(run, "taskId"), runId = field(run, "runId"), last = field(field(run, "drive"), "lastFailure");
  const command = field(last, "failingCommand");
  if (typeof taskId !== "string" || typeof runId !== "string" || field(last, "rejectCategory") !== "required-check-failed" || typeof command !== "string") return null;
  return { taskId, runId, command };
}

type AnswerRecord = { answer: PreexistingFailureAnswer; by: string; at: number };
const ANSWERS: readonly string[] = ["allow-fix", "relative", "edit-requirement"];
function answersOf(body: unknown): Map<string, AnswerRecord> {
  const stored = field(body, "preexistingFailureAnswers");
  const answers = new Map<string, AnswerRecord>();
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return answers;
  for (const [command, value] of Object.entries(stored)) {
    const answer = field(value, "answer"), by = field(value, "by"), at = field(value, "at");
    if (typeof answer === "string" && ANSWERS.includes(answer) && typeof by === "string" && typeof at === "number") answers.set(command, { answer: answer as PreexistingFailureAnswer, by, at });
  }
  return answers;
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The group's rows, by command. `scope` is the group's (repository, base) for the base-check source (null: none -- a
 * multi-directory or dir group, or no base yet); `failed` are its task runs that failed a check. Two indexed reads: the
 * group's `preexisting-failure` activity rows, and the answered base checks at exactly (repository, base).
 */
export function preexistingFailureRows(store: ControlStore, groupId: string, body: unknown, scope: { repoId: string; base: string } | null, failed: readonly FailedCheck[]): PreexistingFailureRow[] {
  const rows = new Map<string, PreexistingFailureRow>();
  const rowFor = (command: string): PreexistingFailureRow => {
    let row = rows.get(command);
    if (row === undefined) { row = { command, reportedBy: [], sources: [], answer: null, answerable: false }; rows.set(command, row); }
    return row;
  };
  for (const entry of store.db.prepare("SELECT body FROM activity WHERE group_id=? AND kind='preexisting-failure' ORDER BY seq").all(groupId)) {
    const report = JSON.parse(String(entry.body)) as { taskId: string; runId: string; command: string; chose: string; said?: unknown };
    // #537: the stored text is whatever the agent wrote after the marker; the row (and its answer key) is the command.
    const row = rowFor(commandOfTail(report.command).command);
    if (!row.sources.includes("agent")) row.sources.push("agent");
    if (!row.reportedBy.some((by) => by.runId === report.runId)) row.reportedBy.push({ taskId: report.taskId, runId: report.runId, chose: report.chose, ...(typeof report.said === "string" && noteOf(report.said) !== undefined ? { said: cutUtf8(noteOf(report.said)!, PREEXISTING_SAID_MAX_BYTES) } : {}) });
  }
  const answered = scope !== null && (failed.length > 0 || rows.size > 0) ? answeredBaseChecksAt(store, scope.repoId, scope.base) : [];
  if (scope !== null && failed.length > 0) {
    for (const check of answered) {
      if (check.result !== "red") continue;
      const own = failed.find((run) => run.command === check.command);
      if (own === undefined) continue;
      const row = rowFor(check.command);
      row.sources.push("base-check");
      row.baseCheck = { taskId: own.taskId, runId: own.runId, at: check.at ?? check.requestedAt };
    }
  }
  // Tester #466: a row only agents reported, whose command Orca ran at the group's base and found green, is not confirmed.
  for (const check of answered) {
    const row = rows.get(check.command);
    if (check.result === "green" && row !== undefined && !row.sources.includes("base-check")) row.notConfirmedAtBase = { at: check.at ?? check.requestedAt };
  }
  // Task 2 review I-2: an answer outlives its sources (activity retention may prune the only report): it keeps its row.
  for (const [command, answer] of answersOf(body)) {
    const row = rowFor(command);
    row.answer = answer.answer; row.answered = { by: answer.by, at: answer.at };
  }
  if (rows.size === 0) return [];
  const answerable = answerableGroup(store, groupId, body), finished = finishedGroup(body);
  const checksByTask = new Map<string, readonly string[] | null>();
  const confirmedChecks = (taskId: string): readonly string[] | null => {
    if (!checksByTask.has(taskId)) {
      try { checksByTask.set(taskId, readConfirmedTaskExecution(store, groupId, taskId).contract.verification.requiredChecks); }
      catch { checksByTask.set(taskId, null); } // Unreadable confirmation cannot establish why Orca did not run it.
    }
    return checksByTask.get(taskId) ?? null;
  };
  for (const row of rows.values()) {
    if (row.baseCheck === undefined && row.notConfirmedAtBase === undefined && row.reportedBy.length > 0
      && row.reportedBy.every(({ taskId }) => confirmedChecks(taskId)?.includes(row.command) === false)) {
      row.verificationNote = "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it";
    }
    row.answerable = answerable && !finished;
    // Tester #504: a finished group's row is recorded for a review rerun; it does not wait for an answer now.
    if (answerable && finished) row.onlyRerunUsesIt = true;
  }
  return [...rows.values()].sort((a, b) => compareText(a.command, b.command));
}

/** Outside a polled view: the same rows, reading the group's runs and base itself. */
export function readPreexistingFailures(store: ControlStore, groupId: string, body: unknown): PreexistingFailureRow[] {
  // Task 2 review minor 2: a run body that does not decode reports nothing, as in the view (it is named in unreadableRuns).
  const failed = store.db.prepare("SELECT body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId).flatMap((row) => {
    let run: unknown;
    try { run = JSON.parse(String(row.body)); } catch { return []; }
    const check = failedCheckOf(run);
    return check === null ? [] : [check];
  });
  return preexistingFailureRows(store, groupId, body, baseCheckScopeOf(store, groupId), failed);
}

/** What each answer tells the reviewer. */
const ANSWER_MEANS: Record<PreexistingFailureAnswer, string> = {
  "allow-fix": "the person allows the change that repaired it -- it is an allowed change, not a breach of the requirement",
  relative: "the person judges this check relative to the group's base -- failures already present at the base do not count against the work",
  "edit-requirement": "the person wants the requirement itself changed, which Orca cannot do to an accepted requirement yet -- judge the work against the requirement as it is written here",
};

/** Retain multiline text without allowing repeated attribution to grow without bound. */
function explanationLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  return lines.length <= 16 ? lines : [...lines.slice(0, 15), lines.slice(15).join("\\n")];
}

/** The review's "What Orca recorded beyond the diff" (spec L2): one line per row, with what the person answered. */
export function preexistingFailureFactLines(store: ControlStore, groupId: string, body: unknown): string[] {
  let remaining = 16_384;
  let omitted = false;
  const facts = readPreexistingFailures(store, groupId, body).flatMap((row) => {
    const learned = [
      ...(row.reportedBy.length === 0 ? [] : [`reported by ${row.reportedBy.map((by) => `${by.taskId} (chose: ${cutUtf8(by.chose, 300) || "nothing said"})`).join(", ")}`]),
      ...(row.baseCheck === undefined ? [] : [`red at the group's base when Orca ran it there after ${row.baseCheck.taskId} failed it`]),
    ].join("; ") || "its reports are no longer kept";
    const answer = row.answer === null ? "not answered by the person" : `answered "${row.answer}": ${ANSWER_MEANS[row.answer]}`;
    const explanations: string[] = [];
    for (const by of row.reportedBy) {
      if (by.said === undefined) continue;
      if (omitted) break;
      const prefix = `Reported explanation for \`${cutUtf8(row.command, 300)}\` by task ${by.taskId} (run ${by.runId}): `;
      for (const line of explanationLines(by.said)) {
        const fact = prefix + line;
        const bytes = Buffer.byteLength(fact, "utf8") + 1;
        if (bytes > remaining) {
          omitted = true;
          break;
        }
        remaining -= bytes;
        explanations.push(fact);
      }
    }
    if (row.notConfirmedAtBase !== undefined && row.answer === null) {
      return [`Reported pre-existing failure \`${cutUtf8(row.command, 300)}\` is not confirmed: ${learned}, but Orca ran it at the group's base and it passed there, so it was not failing before the group's work began. Judge this check as the requirement states it.`, ...explanations];
    }
    return [`Pre-existing failure \`${cutUtf8(row.command, 300)}\` (${row.verificationNote ?? "already failing before a task changed anything"}): ${learned}. ${answer}.`, ...explanations];
  });
  if (omitted) facts.push("Further pre-existing failure explanations omitted from the review; see the group view.");
  return facts;
}

/**
 * Tester #402: what a person types under --command, resolved against the group's rows. Exact (backticks and spacing
 * ignored) first; else a unique row the text prefixes at a word boundary; else a unique row whose command contains the
 * text as a whole word run (a suite name inside a longer report); several matches are refused by name.
 */
export function matchPreexistingCommand<T extends { command: string }>(rows: readonly T[], given: string):
  { kind: "one"; row: T } | { kind: "none" } | { kind: "ambiguous"; candidates: string[] } {
  const words = (value: string): string[] => value.replace(/`/g, "").toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  const wanted = words(given);
  if (wanted.length === 0) return { kind: "none" };
  const tokenized = rows.map((row) => ({ row, tokens: words(row.command) }));
  const same = (tokens: string[]): boolean => tokens.length === wanted.length && tokens.every((token, index) => token === wanted[index]);
  const exact = tokenized.filter((entry) => same(entry.tokens));
  if (exact.length === 1) return { kind: "one", row: exact[0]!.row };
  const prefixes = tokenized.filter((entry) => entry.tokens.length > wanted.length && wanted.every((token, index) => entry.tokens[index] === token));
  const contains = (tokens: string[]): boolean => {
    for (let start = 0; start + wanted.length <= tokens.length; start += 1) {
      if (wanted.every((token, index) => tokens[start + index] === token)) return true;
    }
    return false;
  };
  const matched = prefixes.length > 0 ? prefixes : tokenized.filter((entry) => contains(entry.tokens));
  if (matched.length === 1) return { kind: "one", row: matched[0]!.row };
  if (matched.length === 0) return { kind: "none" };
  return { kind: "ambiguous", candidates: matched.map((entry) => entry.row.command) };
}

/** Tester #402: the rows the group brief names -- reported and not yet answered, with whether an answer would do anything. */
export function preexistingFailureWaiting(store: ControlStore, groupId: string, body: unknown): Array<{ command: string; answerable: boolean; onlyRerunUsesIt?: boolean; reportedBy: number; verificationNote?: string; explanations?: Array<{ taskId: string; runId: string; said: string }> }> {
  return readPreexistingFailures(store, groupId, body)
    .filter((row) => row.answer === null && row.notConfirmedAtBase === undefined)
    .map((row) => {
      const explanations = row.reportedBy.flatMap((by) => by.said === undefined ? [] : [{ taskId: by.taskId, runId: by.runId, said: by.said }]);
      return { command: row.command, answerable: row.answerable, ...(row.onlyRerunUsesIt === true ? { onlyRerunUsesIt: true as const } : {}), reportedBy: row.reportedBy.length, ...(row.verificationNote === undefined ? {} : { verificationNote: row.verificationNote }), ...(explanations.length === 0 ? {} : { explanations }) };
    })
    .sort((left, right) => compareText(left.command, right.command));
}

/**
 * Tester #466: whether the group's requirement review should wait -- an unanswered row only agents reported has its base
 * run still pending, so the review would be told an unconfirmed report Orca is about to confirm or not.
 */
export function reportedBaseCheckPending(store: ControlStore, groupId: string, body: unknown): boolean {
  const answers = answersOf(body);
  const commands = new Set(store.db.prepare("SELECT body FROM activity WHERE group_id=? AND kind='preexisting-failure'").all(groupId)
    .map((row) => (JSON.parse(String(row.body)) as { command: string }).command).filter((command) => !answers.has(command)));
  if (commands.size === 0) return false;
  const scope = baseCheckScopeOf(store, groupId);
  if (scope === null) return false;
  return [...commands].some((command) => readBaseCheck(store, { ...scope, command })?.result === "pending");
}

export type AnswerPreexistingFailureCommand = Extract<RawAuthorityCommandV1, { verb: "answer-preexisting-failure" }>;

/**
 * `answer-preexisting-failure` (a person's act, socket tier token): records the answer for one row of the group, keyed
 * by its command; a later answer replaces an earlier one. Refused when the group has no row for the command.
 */
export function applyAnswerPreexistingFailure(deps: { store: ControlStore }, command: AnswerPreexistingFailureCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId;
      const row = deps.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
      if (row === undefined) throw new ControlError("group-not-found");
      const body = JSON.parse(String(row.body)) as Record<string, unknown>;
      const { command: check, answer } = command.payload;
      const rows = readPreexistingFailures(deps.store, groupId, body);
      const match = matchPreexistingCommand(rows, check);
      if (match.kind === "none") throw new ControlError("preexisting-failure-not-reported", rows.map((entry) => entry.command).join(" | ") || undefined);
      if (match.kind === "ambiguous") throw new ControlError("preexisting-failure-command-ambiguous", match.candidates.join(" | "));
      const recorded = match.row.command;
      // Task 2 review I-1: with no requirement review to tell, an answer would do nothing; the rows are information only.
      // Tester #504: this stays answerableGroup, not the row's current-review `answerable` -- a done group may still record
      // an answer for a review rerun.
      if (!answerableGroup(deps.store, groupId, body)) throw new ControlError("preexisting-failure-not-answerable");
      const by = settlingPersonFor(command.commandId);
      if (by === null) throw new ControlError("preexisting-failure-person-required");
      const stored = field(body, "preexistingFailureAnswers");
      const answers = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
      const next = { ...body, preexistingFailureAnswers: { ...answers, [recorded]: { answer, by, at: deps.store.now() } } };
      writeGroupBodyInTransaction(deps.store, groupId, JSON.stringify(next));
      return commandSuccess(context, { kind: "preexisting-failure-answered", groupId, command: recorded, answer });
    },
  }).body;
}
