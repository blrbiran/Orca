/** Helpers every write row uses: the row builder, the reads pins come from, and argument conversions. */
import { asPerson } from "../../control/asPerson.js";
import { sessionCleanupCommand } from "../../shared/sessionCleanupCommand.js";
import { leftToPerson, testChangeUndoHow } from "../../control/groupProblemAnswers.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { AcceptanceIdentityComparison } from "../../control/groupAcceptanceRecord.js";
import type { CommandVerbV1 } from "../../control/webProtocol.js";
import { EntryRejection } from "../../entry/envelope.js";
import type { CommandDef, FlagDef, PositionalDef, VerbMapping, WriteContext } from "../types.js";
import { OPERATIONS, type OperationCliSpelling } from "../../panel/operations.js";
import { isoTime, text } from "./format.js";
import { phaseEndBudgetLines, phaseEndOfRuns, type UsageRun } from "./usageLines.js";
import { groupUsageDetailLines, type UsageDetailLine } from "./usageDetailLines.js";
import { adviceOf, usedRatio, type SuggestionView } from "../../shared/budgetSuggestions.js";
import { USAGE_PAUSE_FRESH_START } from "../../control/driveRecord.js";

export const GROUP: PositionalDef = { name: "group", summary: "a group id or a unique prefix", required: true };
export const TASK: PositionalDef = { name: "task", summary: "a task id or a unique prefix", required: true };

/**
 * S1 batch 2c (#644): the CLI *data* of a row (summary, positionals, flags, access, examples, hidden, …) now lives in the
 * operation descriptor (`src/panel/operations.ts`, keyed by `domain` + `action`). The row keeps only *behaviour* (route,
 * payload, scope, hint, next, formatters). Before this batch both copies existed and a test kept them equal; now there is
 * one copy, so a new flag is edited in one place and the table cannot drift from the CLI.
 *
 * The lookup is lazy and memoised: `REGISTRY` is built at module load, and `operations.ts` imports nothing from here.
 * An unknown key is a load-time error, never a silent empty row (an empty row would parse no flags and refuse every
 * invocation, which reads like a product bug, not a table bug).
 */
let spellingIndex: Map<string, OperationCliSpelling> | undefined;
export function cliDataOf(domain: string, action: string): OperationCliSpelling {
  spellingIndex ??= new Map(OPERATIONS.rows.flatMap((row) => row.cli.map((cli) => [`${cli.domain} ${cli.action}`, cli])));
  const found = spellingIndex.get(`${domain} ${action}`);
  if (found === undefined) throw new Error(`commands: no CLI spelling for "${domain} ${action}" in the operation descriptor (src/panel/operations.ts)`);
  return found;
}

type Row = {
  domain: string; action: string; verb: CommandVerbV1; scope?: VerbMapping["scope"];
  route: VerbMapping["route"]; payload: VerbMapping["payload"]; scopeId?: VerbMapping["scopeId"]; requiresIfRevision?: boolean;
  conflictDocument?: VerbMapping["conflictDocument"]; hint?: CommandDef["hint"]; next?: CommandDef["next"];
  formatWith?: CommandDef["formatWith"];
  /**
   * Deprecated and ignored (S1 batch 2c, #644): these are read from the descriptor now. They stay optional in the type
   * only so the per-file sweep that deletes them can land in reviewable steps; a row that still passes one is a leftover,
   * never a second source.
   */
  summary?: string; positionals?: PositionalDef[]; flags?: FlagDef[]; access?: "open" | "token"; examples?: string[];
};

export const verb = (row: Row): CommandDef => {
  const data = cliDataOf(row.domain, row.action);
  return {
    domain: row.domain, action: row.action, summary: data.summary,
    // The descriptor stores these as flat records; the cast is the boundary between the JSON table (no literal types) and
    // the CLI's own types. `cliRegistry.test.ts` proves the records carry every field the old hand rows did, so a wrong
    // member here fails a criterion, not the compiler.
    positionals: data.positionals as PositionalDef[], flags: data.flags as FlagDef[],
    access: (data.access ?? "open") as CommandDef["access"],
    ...(data.hidden === true ? { hidden: true as const } : {}), ...(data.answersUnmounted === true ? { answersUnmounted: true as const } : {}),
    ...(data.exitCodes === undefined ? {} : { exitCodes: data.exitCodes }),
    mapsTo: {
      kind: "verb", verb: row.verb, scope: row.scope ?? "group", route: row.route, payload: row.payload,
      ...(row.scopeId === undefined ? {} : { scopeId: row.scopeId }), ...(row.requiresIfRevision ? { requiresIfRevision: true } : {}),
      ...(row.conflictDocument === undefined ? {} : { conflictDocument: row.conflictDocument }),
    },
    examples: data.examples, format: (body) => text(body), ...(row.hint === undefined ? {} : { hint: row.hint }),
    ...(row.next === undefined ? {} : { next: row.next }), ...(row.formatWith === undefined ? {} : { formatWith: row.formatWith }),
  };
};

export const invalid = (message: string): EntryRejection => new EntryRejection("control-cli-argument-invalid", message);
export const group = (c: WriteContext): string => c.ids.group!;
export const task = (c: WriteContext): string => c.ids.task!;
export const str = (c: WriteContext, flag: string): string | undefined => (typeof c.args.flags[flag] === "string" ? c.args.flags[flag] as string : undefined);
export const list = (c: WriteContext, flag: string): string[] => (Array.isArray(c.args.flags[flag]) ? c.args.flags[flag] as string[] : []);
export const newGroupId = (c: WriteContext): string => str(c, "group") ?? `g-${randomUUID().slice(0, 8)}`;

export function json(c: WriteContext, flag: string): unknown {
  const value = str(c, flag);
  if (value === undefined) return undefined;
  try { return JSON.parse(value) as unknown; } catch { throw invalid(`--${flag} wants JSON`); }
}

/** A clarify round as the requirement and flow views carry it: its state and the ids its result asks the person about. */
export interface ClarifyRoundView {
  roundNo: number; state?: string;
  /** Tester #542: set on a closing round only. */
  closing?: true;
  result?: { questions: Array<{ id: string }>; glossary: Array<{ id: string }>; adrs: Array<{ id: string }> } | null;
}
type ClarifyAnswer = { id: string; kind: "recommended" } | { id: string; kind: "text"; text: string };
type ClarifyDecision = { id: string; accept: boolean };
/**
 * Tester follow-up B T3 (#231): a round's answer as the Web's RoundForm.send makes it -- a question not named takes its
 * recommendation, a glossary entry or ADR not named is accepted -- with what the person named winning. An id the round
 * does not hold is sent as named, so the panel's refusal names it. A round not awaiting answers is sent as named.
 */
export function fillRoundAnswer(round: ClarifyRoundView | undefined, named: { answers: ClarifyAnswer[]; glossaryDecisions: ClarifyDecision[]; adrDecisions: ClarifyDecision[] }) {
  const result = round?.state === "awaiting-answers" ? round.result ?? null : null;
  if (result === null) return named;
  const fill = <T extends { id: string }>(ids: ReadonlyArray<{ id: string }>, given: T[], fallback: (id: string) => T): T[] =>
    [...ids.map(({ id }) => given.find((g) => g.id === id) ?? fallback(id)), ...given.filter((g) => !ids.some((i) => i.id === g.id))];
  return {
    answers: fill<ClarifyAnswer>(result.questions, named.answers, (id) => ({ id, kind: "recommended" })),
    glossaryDecisions: fill(result.glossary, named.glossaryDecisions, (id) => ({ id, accept: true })),
    adrDecisions: fill(result.adrs, named.adrDecisions, (id) => ({ id, accept: true })),
  };
}

/** `--file <path>`: a JSON document, read relative to cwd. */
export function file(c: WriteContext, flag = "file"): unknown {
  const path = str(c, flag);
  if (path === undefined) return undefined;
  let textValue: string;
  try { textValue = readFileSync(resolve(c.io.cwd, path), "utf8"); } catch (error) { throw invalid(`--${flag}: cannot read ${path}: ${(error as Error).message}`); }
  try { return JSON.parse(textValue) as unknown; } catch { throw invalid(`--${flag}: ${path} is not JSON`); }
}

export interface GroupView {
  summary: { groupId: string; commandRevision: number; state?: string; archived?: boolean };
  plan: { planHash: string; repoId?: string };
  proposal: { state?: string; proposalVersion: number; budgetMode: "strict" | "soft" | null; contextPolicy: { handoffAtContextTokens: number | null }; profiles: null | Record<"estimator" | "worker" | "handoff" | "goalReview", { profileId: string; profileHash: string } | null> };
  ledger: { groupLimit: { tokens: number | null; activeMs: number; attempts: number; sessions: number } };
  allocations: Array<{ ownerKind: string; ownerId: string; bucket: string; amount: Record<string, number | null>; fieldProvenance?: Record<string, { provenance: string; estimateId: string | null }> }>;
  workItems: Array<{ taskId: string; currentRunId: string | null; labelsVersion?: number; loopPlan?: { loopVersion: number } | null }>;
  // Tester #386: the run's outcome and what it used, for `task continue`'s next command; #389: the newest command ids,
  // which say whether Orca auto-confirmed the group (its confirm row is `orca-auto-confirm-unlimited-v<n>`).
  runs: Array<{ runId: string; taskId: string | null; checkpointId: string | null; unknownUsageSettlement?: { generation: number }; outcome?: string | null; used?: { tokens: number } }>;
  recentCommandIds?: string[];
  checkpoints: Array<{ checkpointId: string; runId: string; taskId: string; state: string }>;
  integration?: { schemeHash: string };
}
export interface ConfigView {
  plans: Array<{ planId: string; repoId: string }>;
  profiles: Array<{ profileId: string; profileHash: string }>;
  defaults: { estimatorProfileId: string; estimatorProfileHash: string; estimateMode: "strict" | "soft" } | null;
}

/**
 * Tester #381: the warning `group confirm` printed once, kept: the brief and the group view carry the instruction the
 * group's newest estimate request used, when older than the newest (controlApi.ts estimatorInstructionOf); one line.
 */
export function groupInstructionLines(fact: unknown): string[] {
  const f = fact as { used?: unknown; newest?: unknown } | null | undefined;
  if (typeof f?.used !== "number" || typeof f.newest !== "number") return [];
  // #379-381 review (M6): the fact is the newest estimate request's, not every estimate's.
  return [`warning: this group's newest estimate request used estimate instruction ${f.used} (newest is ${f.newest}); its budget suggestions follow the older instruction`];
}

/** What the unestimated-default lines read: a group view, or `orca proposal show`'s document (no estimates in it). */
export interface UnestimatedSource {
  allocations?: GroupView["allocations"];
  plan?: { planHash: string };
  proposal?: { state?: string; proposalVersion?: number; budgetMode?: "strict" | "soft" | null };
  summary?: { state?: string; archived?: boolean };
  estimates?: SuggestionView["estimates"];
  /** Tester #495: the tasks' derived expectations; a person's amount (`source: "intent"`) makes a task not a default. */
  workItems?: Array<{ taskId: string; expected?: ExpectedView }>;
  ledger?: { groupLimit: { tokens: number | null } };
  /** Tester follow-up G §11: present (true) on a group of the expectation model, where task tokens are expectations. */
  expectationModel?: true;
}

/** Display-only: a finite token number cannot stop a provider request that has already begun. */
export function softCeilingLines(source: UnestimatedSource): string[] {
  return typeof source.ledger?.groupLimit.tokens === "number" && (source.proposal?.budgetMode === "soft" || source.expectationModel === true)
    ? ["soft stop: a Codex execute phase can exceed the group's remaining token limit before usage is observed"] : [];
}

/**
 * Session 3cfc2e73 D3 (spec 2026-11-05 §3.3): one line per task whose work tokens are unlimited by default -- no person
 * set them and no estimate was applied -- then the path to an estimate. Empty when there is none. `orca group confirm`,
 * `orca group show` and `orca proposal show` print it under their human output; their JSON is unchanged.
 * Dogfood run 3 F23 (session 86352010): the lines follow the state. A ready estimate for the current plan that was not
 * applied is named, and the path is `apply-estimate`, not a new estimate; an editable proposal is not told to reopen --
 * only a confirmed one (`afterConfirm`: confirm's own lines, read from the view before the confirm it reports) is.
 */
export function unestimatedLines(groupId: string, source: UnestimatedSource, opts: { afterConfirm?: boolean } = {}): string[] {
  // Tester #495: a task a person gave an expectation to (`expected.estimateId === null`) is not an unlimited default; it
  // reads in the usage lines. An estimate-derived expectation stays here, with the same value and floor wording.
  const items = new Map((source.workItems ?? []).map((item) => [item.taskId, item]));
  const tasks = (source.allocations ?? []).filter((a) => a.ownerKind === "task" && a.bucket === "work" && a.amount.tokens === null
    && a.fieldProvenance?.tokens?.provenance === "complex-1m-default" && items.get(a.ownerId)?.expected?.source !== "intent");
  if (tasks.length === 0) return [];
  // adviceOf answers only for an editable proposal; a confirmed one keeps its ready estimate for after a reopen.
  const ready = source.plan === undefined || source.estimates === undefined ? null
    : adviceOf({ plan: source.plan, proposal: { state: "editable", proposalVersion: source.proposal?.proposalVersion ?? 0 }, estimates: source.estimates } as SuggestionView);
  // Budget defaults spec 2026-11-11 §7 item 5: in a group with no token limit an estimate is each task's expectation, not a
  // ceiling, so a ready one is named by what it expects -- never as "not applied" -- and there is nothing to apply.
  // Tester follow-up I (seat K; dogfood g-28d9b560): so is a group of the expectation model with a token limit -- its
  // estimate is applied as each task's expectation, so it was still named "ready but not applied" after apply-estimate.
  const limitTokens = source.ledger?.groupLimit.tokens;
  // Spec 2026-12-21-task-cost-reference-design.md D2/D4: in an expectation-model group a task's expectation is the
  // repository's history (or a person's amount), never an estimate, so an estimate is named only as advice.
  if (source.expectationModel === true) {
    const lines = tasks.map((a) => {
      const expected = items.get(a.ownerId)?.expected;
      return `task ${a.ownerId}: tokens: unlimited (default; ${expected === undefined ? NO_EXPECTATION : expectationProvenance(expected)})`;
    });
    if (source.summary?.state === "done" || source.summary?.archived === true) return lines;
    const limit = typeof limitTokens === "number" ? ` and the group's token limit (${limitTokens}) is the only ceiling` : "";
    return [...lines, `in this group a task's tokens are an expectation${limit}; an estimate is advice and sets no expectation; to cap a task, set its tokens (orca proposal replace ${groupId} --file <ops.json> --if-revision <n>)`];
  }
  if (limitTokens === null) {
    const advisory = "in a group with no token limit an estimate is advisory: each task's expected tokens, not a ceiling";
    if (ready !== null) {
      const lines = tasks.map((a) => {
        const expected = items.get(a.ownerId)?.expected;
        const suggestion = ready.output.tasks.find((t) => t.taskId === a.ownerId)?.work.tokens;
        const tokens = expected?.tokens ?? suggestion;
        if (tokens === undefined) return `task ${a.ownerId}: tokens: unlimited (default, not estimated)`;
        return `task ${a.ownerId}: tokens: unlimited (default; ${expectationProvenance(expected ?? { tokens, source: "estimate", estimateId: ready.estimateId, stale: false })})`;
      });
      if (source.summary?.state === "done" || source.summary?.archived === true) return lines;
      return [...lines, `${advisory}; to cap a task, set its tokens (orca proposal replace ${groupId} --file <ops.json> --if-revision <n>)`];
    }
    if (source.summary?.state === "done" || source.summary?.archived === true) return tasks.map((a) => `task ${a.ownerId}: tokens: unlimited (default, not estimated)`);
    const reopen = `before the group starts, reopen its proposal with a proposal edit (orca proposal replace ${groupId} --file <ops.json> --if-revision <n>), then `;
    const editable = opts.afterConfirm !== true && source.proposal?.state === "editable";
    return [...tasks.map((a) => `task ${a.ownerId}: tokens: unlimited (default, not estimated)`),
      `to estimate: ${editable ? "" : reopen}orca group estimate ${groupId}, orca group confirm ${groupId} (${advisory})`];
  }
  const state = ready === null ? "default, not estimated" : `default; estimate ${ready.estimateId} is ready but not applied`;
  // A settled or archived group may still carry the default, but can no longer act on pre-start budget advice.
  if (source.summary?.state === "done" || source.summary?.archived === true) {
    return tasks.map((a) => `task ${a.ownerId}: tokens: unlimited (${state})`);
  }
  const editable = opts.afterConfirm !== true && source.proposal?.state === "editable";
  const reopen = `before the group starts, reopen its proposal with a proposal edit (orca proposal replace ${groupId} --file <ops.json> --if-revision <n>), then `;
  const path = ready === null
    ? `to estimate: ${editable ? "" : reopen}orca group estimate ${groupId}, orca group apply-estimate ${groupId}, orca group confirm ${groupId}`
    : `to apply it: ${editable ? "" : reopen}orca group apply-estimate ${groupId} (--dry-run shows what it sets), orca group confirm ${groupId}`;
  return [...tasks.map((a) => `task ${a.ownerId}: tokens: unlimited (${state})`), path];
}
/** What a view's `expected` says (webProtocol.ts). */
type ExpectedView = { tokens: number; source: "intent" | "history" | "default" | "estimate"; estimateId: string | null; stale: boolean; usedTokens?: number | null };
const NO_EXPECTATION = "no expectation: fewer than 3 finished tasks in this repository, and no amount set by a person";

/**
 * Tester #495, spec 2026-12-21-task-cost-reference-design.md D4: one wording for where an expectation came from, used by
 * both the default lines and the usage lines. In an expectation-model group it is a person's amount or the repository's
 * history; only a legacy unlimited group's comes from an estimate.
 */
function expectationProvenance(e: ExpectedView): string {
  if (e.source === "intent") return `expected ${e.tokens} tokens from the amount a person set`;
  if (e.source === "history") return `expected ${e.tokens} tokens from this repository's finished tasks (their median, at least 1,000,000)`;
  if (e.source === "default") return `expected ${e.tokens} tokens: the 1,000,000 default of a group confirmed before this repository's history was kept`;
  return `expected ${e.tokens} tokens from estimate ${e.estimateId}${e.stale ? " (stale)" : ""}`;
}

/**
 * Budget defaults spec 2026-11-11 §7 item 4: per task that has an expectation (the view derives one only in a group with no
 * token limit) and has run, what it used against what was expected -- "×3.2" -- or "unknown" when its usage is unknown.
 */
export function expectationLines(source: { workItems?: Array<{ taskId: string; lineageRunIds?: string[]; expected?: ExpectedView & { usedTokens: number | null } }> }): string[] {
  return (source.workItems ?? []).flatMap((item) => {
    const e = item.expected;
    if (e === undefined || (item.lineageRunIds?.length ?? 0) === 0) return [];
    const ratio = usedRatio(e);
    const used = e.usedTokens === null ? "unknown" : `${e.usedTokens} tokens${ratio === null ? "" : ` (×${ratio} its expectation)`}`;
    return [`task ${item.taskId}: used ${used}; ${expectationProvenance(e)}`];
  });
}

type BudgetState = { hardCapTokens: number | null; usagePause: { usedTokens: number; expectationTokens: number | null; line: number; restartsFresh?: true } | null; usageStopped: { principal: string } | null; groupCapStop: { observedTokens: number } | null; groupHasClaimableTask?: boolean; next?: string[]; raiseScope?: "parked-tasks" | "group-forecast" };
/**
 * Tester follow-up G spec §2.3-§2.5 (plan O6): what waits on a person or an orchestrating agent in an expectation-model
 * group, with the command that answers it; a hard cap is named so the operator knows the task has no pause line.
 */
export function budgetStateLines(source: { workItems?: Array<{ taskId: string; budgetState?: BudgetState }> }): string[] {
  return (source.workItems ?? []).flatMap((item) => {
    const s = item.budgetState;
    if (s === undefined) return [];
    const lines: string[] = [];
    if (s.hardCapTokens !== null) lines.push(`task ${item.taskId}: hard cap ${s.hardCapTokens} tokens (a person's; no pause line)`);
    if (s.usagePause !== null) {
      const e = s.usagePause.expectationTokens;
      const ratio = e === null || e === 0 ? "" : `, ×${Math.round((s.usagePause.usedTokens / e) * 10) / 10} of the expectation`;
      lines.push(`task ${item.taskId}: waiting for a decision: used ${s.usagePause.usedTokens}${ratio} (pause line ${s.usagePause.line})`);
      if (s.usagePause.restartsFresh === true) lines.push(`  note: ${USAGE_PAUSE_FRESH_START}`);
    }
    // #717/#718: the server's next carries a set-limit only when a person is asked (one raise continues every parked task).
    // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: and what that raise pays for (raiseScope).
    if (s.groupCapStop !== null) lines.push((s.next ?? []).some((command) => command.includes("orca group set-limit "))
      ? `task ${item.taskId}: group cap reached (this run used ${s.groupCapStop.observedTokens}); one raise continues every parked task with its work${s.raiseScope === "group-forecast"
        ? "; the raise covers the group's forecast: expected to finish the group" : s.raiseScope === "parked-tasks" ? "; the raise continues the parked tasks only (no forecast for the rest of the group)" : ""}`
      : `task ${item.taskId}: parked at the group cap (this run used ${s.groupCapStop.observedTokens}); it continues with its work when running work returns budget -- nothing to do`,
      "  note: a codex task's ceiling is checked only after a whole phase ends, so a single execute can go past the cap");
    // Tester #432: a stopped task said only why it stopped; its supported exits are a retry (a fresh claim) or -- only when
    // the view says a task is claimable now -- continuing the group's other ready work.
    if (s.usageStopped !== null) lines.push(`task ${item.taskId}: stopped over its expectation by ${s.usageStopped.principal}`,
      ...(s.groupHasClaimableTask === true ? ["  note: the group's other ready tasks can continue meanwhile"] : []));
    // #668: the commands are the server's (controlViews.ts budgetWaitOf), the same the brief's first failure names; a
    // wait after a live-ceiling stop includes taking the stopped run's attempt (no more tokens).
    return [...lines, ...answerLines(s.next ?? []).map((line) => `  ${line.trimStart()}`)];
  });
}
/**
 * Tester #478: a refusal for a run a live ceiling stopped (control/usagePause.ts ceilingStopWait) ends with the command
 * that moves it on; `detail` is what follows the refusal's code. Undefined for any other refusal.
 */
export const ceilingStopNext = (detail: string): string | undefined =>
  detail.startsWith("live-ceiling-stop:") && detail.includes(":orca ") ? detail.slice(detail.lastIndexOf(":orca ") + 1) : undefined;
const withLines = (base: string, lines: string[]): string =>(lines.length === 0 ? base : `${base}\n${lines.join("\n")}`);
/** Issue #212: the authored work allocation is a request; a claim funds what the group limit leaves after handoffs. */
export function fundingLines(preview: unknown): string[] {
  const rows = (preview as { rows?: Array<{ taskId: string; authoredTokens: number | null; fundableTokens: number | null; reason: string | null; expectation?: boolean; taskCapTokens?: number; warning?: string }> } | null)?.rows ?? [];
  if (rows.length === 0) return [];
  const tokens = (n: number | null): string => n === null ? "unlimited" : String(n);
  // Tester #479: the limit's arithmetic (the panel's limitCheck), each warning named by its code, before the rows; and a
  // candidate the group's headroom leaves nothing for named after its row.
  const warnings = (preview as { limitCheck?: { warnings?: Array<{ code: string; message: string }> } } | null)?.limitCheck?.warnings ?? [];
  const slice = (row: { warning?: string }): string => row.warning === "budget-slice-zero" ? " [budget-slice-zero: the group's headroom leaves this lane nothing now]" : "";
  return [...warnings.map((w) => `warning: ${w.code}: ${w.message}`), "funding at the current group limit (the authored allocations are requests, not grants):",
    // Tester follow-up I (seat K): a funded claim with no token amount (no group token limit) is funded unlimited, not
    // "nothing"; a task waiting for its dependencies is named so, not as a missing budget.
    ...rows.map((row) => `${fundingRowLine(row, tokens)}${slice(row)}`)];
}
function fundingRowLine(row: { taskId: string; authoredTokens: number | null; fundableTokens: number | null; reason: string | null; expectation?: boolean; taskCapTokens?: number }, tokens: (n: number | null) => string): string {
      if (row.reason === "task-active") return `  task ${row.taskId}: already running (claim not applicable)`;
      if (row.reason === "task-done") return `  task ${row.taskId}: already done (claim not applicable)`;
      if (row.taskCapTokens !== undefined) return row.reason === null
        ? `  task ${row.taskId}: hard task cap ${row.taskCapTokens} total; claim-time share ${row.fundableTokens === null ? "unspecified" : row.fundableTokens}; the run uses the remaining cap`
        : `  task ${row.taskId}: hard task cap ${row.taskCapTokens} total; claim unavailable (${row.reason})`;
      if (row.expectation === true) {
        const intent = row.authoredTokens === null ? "unset" : String(row.authoredTokens);
        const prefix = `  task ${row.taskId}: authored token expectation ${intent}`;
        return row.reason === "dependencies-pending" ? `${prefix}; claim waits for its dependencies`
          : row.reason !== null ? `${prefix}; claim unavailable (${row.reason})`
          : `${prefix}; claim-time share ${row.fundableTokens === null ? "unspecified" : row.fundableTokens}; run ceiling follows any group limit or pause line`;
      }
      return `  task ${row.taskId}: authored ${tokens(row.authoredTokens)}; a claim now funds ${row.reason === "dependencies-pending" ? "nothing yet (it waits for its dependencies)"
        : row.reason !== null ? `nothing (${row.reason})` : tokens(row.fundableTokens)}`;
}
/** The group view's `estimateHistory` (src/control/estimateHistory.ts), absent on a confirmed proposal or an older panel. */
export interface EstimateHistory { medianTokens: number | null; sampleCount: number; minimumSample: number; tasks: Array<{ taskId: string; estimateTokens: number | null; ratio: number | null }> }
/**
 * Tester #173/#224/#266 (follow-up L; human, round K): the median work tokens of this repository's finished tasks, and
 * each task's estimate as a multiple of it, under `proposal show` and `group confirm`. Information only; none without it.
 */
export function historyLines(history: EstimateHistory | undefined): string[] {
  if (history === undefined) return [];
  if (history.medianTokens === null) {
    return [`history: too few finished tasks in this repository to compare the estimates with (${history.sampleCount}; at least ${history.minimumSample} needed)`];
  }
  return [`history: finished tasks of other groups in this repository used a median of ${history.medianTokens} tokens each (n=${history.sampleCount}; every run of a task, ledger units)`,
    ...history.tasks.map((task) => task.estimateTokens === null ? `  task ${task.taskId}: not estimated`
      : `  task ${task.taskId}: estimate ${task.estimateTokens} tokens, ${task.ratio === null ? "no multiple" : `${task.ratio}x`} that median`)];
}
/** A group view's reference and forecast (webProtocol.ts costReference, forecast); each absent on another group or an older panel. */
export interface ForecastSource { expectationModel?: true; costReference?: { tokens: number; n: number | null; meanTokens?: number }; forecast?: { tokens: number; basis: "peers" | "history" | "intent-only" } | null }
/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: one line under `proposal show`, `group confirm`, `group
 * show` and `group import` -- what a task of this repository usually costs, and what this group is expected to need
 * (control/costForecast.ts) -- so a limit is chosen against a realistic number. None for a group outside the expectation
 * model or from an older panel.
 */
export function forecastLines(source: ForecastSource | undefined): string[] {
  if (source === undefined || (source.expectationModel !== true && source.forecast === undefined)) return [];
  const r = source.costReference;
  const history = r === undefined ? "no history in this repository yet"
    : `this repository: a task usually costs ${r.tokens} tokens (median${r.n === null ? "" : ` of ${r.n}`})${r.meanTokens === undefined ? "" : `, mean ${r.meanTokens}`}`;
  const f = source.forecast;
  const need = f === undefined ? "" : f === null ? "; this group's need is unknown until a task has an amount a person set or three of its tasks finish"
    : `; this group needs about ${f.tokens} tokens (${f.basis === "peers" ? "from the mean of its finished tasks" : f.basis === "history" ? "from this repository's tasks" : "from the amounts persons set"}; used so far, the rest of each unfinished task, handoffs and goal review)`;
  return [`forecast: ${history}${need}`];
}
/**
 * Issue #212: agents read --json, not the funding lines. A body gains `funding`, the funding preview's rows (each task's
 * authored tokens and what a claim now funds, or why nothing), after its own fields; absent when the preview has no rows.
 */
export function withFunding(body: unknown, preview: unknown): unknown {
  const rows = (preview as { rows?: unknown[] } | null)?.rows ?? [];
  // Tester #479, only-add: the limit's arithmetic follows `funding` when the panel answers one (a finite limit).
  const check = (preview as { limitCheck?: unknown } | null)?.limitCheck;
  return rows.length === 0 || typeof body !== "object" || body === null || "error" in body ? body : { ...body, funding: rows, ...(check === undefined ? {} : { limitCheck: check }) };
}
/**
 * Tester follow-up F §1 (#195, human ruling 「要改」) made the threshold optional and said it did nothing. #644 round eight:
 * the person ruled 2026-12-09 to activate the context protocol, so a threshold now acts -- under a worker profile that
 * observes context in realtime (executionDriver.ts contextObservedRun); the CLI cannot see the frozen profile's capability
 * here, so it names the condition. `orca group confirm` and `orca proposal show` say so under their human output; their
 * JSON is unchanged.
 */
export function contextHandoffLines(threshold: number | null): string[] {
  return [threshold === null
    ? "context hand-off: off (no threshold is set; --handoff-at-context-tokens is optional)"
    : `context hand-off: active at ${threshold} context tokens under a worker profile that observes context in realtime; the task then continues from its hand-off (at most 3 times in a row); under any other profile nothing acts on it`];
}
/** #721: a test-change disposition as the views read it -- a person's, the requirement review's, or one carried. */
interface TestChangeDispositionView { tip: string; digest: string; by: string; note: string; review?: { roundNo: number; runId: string | null }; carriedFrom?: string }
/** #721: who accepted the test changes, in words: a person or agent principal, or the requirement review's round. */
const dispositionBy = (d: TestChangeDispositionView): string => d.review === undefined ? d.by : `requirement review round ${d.review.roundNo}`;
/** #721: the reason and, for the review's acceptance, its undo (spec R2.3). */
const dispositionDetail = (groupId: string, d: TestChangeDispositionView): string[] => [`  why: ${d.note}`, ...(d.review === undefined ? [] : [`  undo: ${testChangeUndoHow(groupId)}`])];
/** #721: why the review's round left pending test changes to a person. */
const reviewBlockerLines = (b: { roundNo: number; blockers: string[] } | undefined): string[] =>
  b === undefined ? [] : [`  review round ${b.roundNo} did not accept them: ${b.blockers.join("; ")}`];
/** Human text of a group view or a proposal document, with the unestimated-default lines (D3). */
interface AcceptanceView { tip: string | null; result: string; why?: string; problem?: string; commands: Array<{ command: string; exit: string; ms: number }>; tail?: string; waived?: { by: string; note: string };
  testChanges?: { base?: string; paths: string[]; weakeningSignals: string[]; digest: string; error?: string; disposition?: TestChangeDispositionView; reviewBlockers?: { roundNo: number; blockers: string[] } };
  warning?: string; passedWithoutFullSuite?: true;
  fullSuite?: { command?: string | null; suggestion: string | null; baseline?: { tip: string; exits: string[]; tests?: number | null }; tests?: number | null; invocationTests?: Array<number | null>; baselineCount?: { state: "counted" | "unavailable"; tests: number | null; source?: "base-suite" | "failure-baseline" } };
  identityComparisons?: AcceptanceIdentityComparison[];
  intermittent?: Array<{ command: string; classification: string; exits: string[]; tests: Array<{ file: string; testPath: string[] }> }>;
  evidence?: { shortfall?: { tests: number; baselineTests: number }; tests?: number | null; baselineTests?: number | null; suiteTests?: Array<number | null>; baselineCount?: { state: "counted" | "unavailable"; tests: number | null; source?: "base-suite" | "failure-baseline" }; trackedFiles?: number | null; testFiles?: number | null; cwd?: string | null } }

/**
 * Tester follow-up K, item 2 (human ruling ①: Orca runs no suite a person did not set): the words for an acceptance with
 * no full-suite command, and -- when Orca detected one -- the command that adopts it. Shared with `group confirm`.
 */
export const FULL_SUITE_NOT_SET = "this project has no full-suite command";
export function adoptFullSuiteLine(suggestion: string | null | undefined): string[] {
  return typeof suggestion === "string" ? [`  Orca detected ${suggestion}; it runs only once adopted: orca check adopt --as-person`] : [];
}

type AcceptanceTarget = "tip" | "delivered commit";

function acceptanceReasonText(reason: NonNullable<AcceptanceIdentityComparison["reason"]>, target: AcceptanceTarget): string {
  switch (reason) {
    case "new-failure": return `the ${target} has a failing test identity not found at the base`;
    case "non-comparable": return `red output from the ${target} or the base could not be used to compare failing tests`;
    case "baseline-unavailable": return "no base result is available";
    case "base-green": return "the suite passed at the base";
    case "intermittent-introduced": return "red, then green on a re-run, but a failing test is in a file this group changed (or the group changed test support) -- make it deterministic";
    case "intermittent-unidentified-touched": return "red, then green on a re-run; the failing tests could not be read and this group changed test files";
  }
}

/** Spec 2026-12-02 V1-b: a check red first and green on a whole re-run, nothing owned -- information, never a problem. */
function intermittentLines(intermittent: ReadonlyArray<{ command: string; classification: string; exits: string[]; tests: Array<{ file: string; testPath: string[] }> }> | undefined): string[] {
  return (intermittent ?? []).map((item) => `intermittent (not counted): ${item.command} — exits ${item.exits.join(", ")}; ${item.classification === "intermittent"
    ? `failing tests, none in a file this group changed: ${item.tests.slice(0, 5).map((test) => [test.file, ...test.testPath].join(" > ")).join("; ")}${item.tests.length > 5 ? ` (+${item.tests.length - 5})` : ""}`
    : "the failing tests could not be read; this group changed no test file"}`);
}

function acceptanceDiagnosticLines(
  a: Pick<AcceptanceView, "identityComparisons" | "evidence" | "fullSuite"> & Partial<Pick<AcceptanceView, "intermittent">>,
  target: AcceptanceTarget = "tip",
): string[] {
  const lines: string[] = [...intermittentLines(a.intermittent)];
  for (const comparison of a.identityComparisons ?? []) {
    if (comparison.reason !== undefined) lines.push(`comparison: ${comparison.command} — ${comparison.reason}: ${acceptanceReasonText(comparison.reason, target)}`);
    if (comparison.tipAttempts.length > 1) {
      const red = comparison.tipAttempts.filter((attempt) => attempt.exit !== "0");
      const observed = red.map((attempt) => attempt.reportedFailures === undefined || attempt.reportedFailures === null
        // A test summary is whatever runner output ccloop read the counts from -- TAP, node:test's spec reporter, vitest
        // -- so the line names none of them (it said "TAP" for every format).
        ? "red branch had no complete test summary"
        : `red branch reported ${attempt.reportedFailures} ${attempt.reportedFailures === 1 ? "failure" : "failures"} in ${attempt.blockCount ?? 0} ${(attempt.blockCount ?? 0) === 1 ? "test summary" : "test summaries"}`);
      lines.push(`  ${comparison.command} invocation exits: ${comparison.tipAttempts.map((attempt) => attempt.exit).join(", ")}${observed.length === 0 ? "" : `; ${observed.join("; ")}`}`);
    }
  }
  const count = a.evidence?.baselineCount ?? a.fullSuite?.baselineCount;
  if (count?.state === "unavailable") lines.push("  full-suite count comparison unavailable at the base");
  else if (count?.state === "counted" && count.tests !== null) {
    const tipTests = a.evidence?.tests ?? a.fullSuite?.tests;
    if (tipTests !== undefined && tipTests !== null) lines.push(`  suite counts: ${target} ${tipTests} tests, base ${count.tests} tests`);
  }
  if (a.evidence?.shortfall !== undefined) {
    lines.push(`  the ${target}'s suite ran ${a.evidence.shortfall.tests} tests; the base ran ${a.evidence.shortfall.baselineTests}`);
    lines.push("  a measured suite-count shortfall cannot be waived");
  }
  return lines;
}

/**
 * #668: the group's problems as the server derived them (controlViews.ts groupProblemsOf) -- each code, why, and the
 * commands that answer it, `next:` then `  or:`. The CLI derives none of its own; the sections below give each one's
 * facts (output tail, test paths, criteria). An older panel sends only `groupProblem`.
 */
export function groupProblemLines(source: { groupProblem?: unknown; groupProblems?: unknown } | null | undefined): string[] {
  const problems = (Array.isArray(source?.groupProblems) ? source.groupProblems
    : source?.groupProblem === undefined || source.groupProblem === null ? [] : [source.groupProblem]) as Array<{ code: string; why: string; next: string[] }>;
  return problems.flatMap((p) => [`problem: ${p.code}${p.code.includes(p.why) ? "" : ` (${p.why})`}`, ...answerLines(p.next)]);
}

/**
 * Tester follow-up E §5 (#241): the group's acceptance on its final tip -- a failed one with its output tail, a pending
 * test change with its paths; anything else is one line. #668: the problem and its answers are groupProblemLines'.
 */
export function acceptanceLines(groupId: string, a: AcceptanceView | undefined, requirementReviewState?: string): string[] {
  if (a === undefined) return [];
  const tip = a.tip === null ? "" : ` on ${a.tip.slice(0, 12)}`;
  if (a.result === "failed" && a.testChanges?.error !== undefined) {
    return [`acceptance: failed${tip}: the test-change scan could not finish (${a.testChanges.error}); inspect the repository before rechecking`];
  }
  const n = a.commands.length;
  const ran = `(${n} command${n === 1 ? "" : "s"}, ${Math.round(a.commands.reduce((sum, c) => sum + c.ms, 0) / 1000)} s)`;
  const notSet = a.warning === "full-suite-not-set"
    ? [`warning: full-suite-not-set: ${FULL_SUITE_NOT_SET}, so only the tasks' own checks ran`, ...adoptFullSuiteLine(a.fullSuite?.suggestion)] : [];
  const independentReview = requirementReviewState === "not-passed"
    ? ["requirement review: not-passed; independent of acceptance, with its own problem and next action"] : [];
  const acceptedTestChange = a.testChanges?.disposition === undefined ? [] : [
    `test changes: accepted by ${dispositionBy(a.testChanges.disposition)} on ${a.testChanges.disposition.tip.slice(0, 12)} (paths digest ${a.testChanges.disposition.digest.slice(0, 12)}): ${a.testChanges.paths.join(", ")}`,
    ...dispositionDetail(groupId, a.testChanges.disposition),
  ];
  if (a.result === "test-change-pending") {
    const changes = a.testChanges;
    return [
      `acceptance: test-change-pending on orca/${groupId}${a.tip === null ? "" : ` at ${a.tip.slice(0, 12)}`} (approve these exact test paths and tip, or restore them)`,
      `  changed test paths: ${changes?.paths.join(", ") ?? "?"}`, ...reviewBlockerLines(changes?.reviewBlockers),
      ...(changes === undefined ? [] : [`  weakening signals: ${changes.weakeningSignals.length === 0 ? NO_WEAKENING_SIGNAL : changes.weakeningSignals.join("; ")}`, `  checked path digest: ${changes.digest}`,
        `  without approving: restore the paths from base ${changes.base?.slice(0, 12) ?? "?"} on orca/${groupId}, commit the restored tip, and Orca checks it again`]),
    ];
  }
  if (a.result === "passed") return [`acceptance: passed${a.passedWithoutFullSuite === true ? " without a full suite" : ""}${tip} ${ran}`, ...acceptanceDiagnosticLines(a), ...acceptedTestChange, ...independentReview, ...notSet];
  if (a.result === "not-needed") return [`acceptance: not needed (${a.why ?? "?"})`, ...acceptedTestChange, ...independentReview, ...notSet];
  // #278: a work branch that no longer exists is recorded, not retried; a new landing checks it again.
  if (a.result === "not-run" && a.why === "work-branch-missing") return [`acceptance: not run (work-branch-missing: orca/${groupId} does not exist; checked again after a new landing)`];
  if (a.result === "not-run") return [`acceptance: not run (${a.why ?? "?"})`];
  if (a.result === "waived") return [`acceptance: waived${tip} by ${a.waived?.by ?? "?"}: ${a.waived?.note ?? ""}`, ...acceptanceDiagnosticLines(a), ...acceptedTestChange, ...independentReview];
  // #493 review: passed-relative can come from a required-check union, not only the configured full suite. Name each actual comparison.
  if (a.result === "passed-relative") {
    const relative = (a.identityComparisons ?? []).filter((comparison) => comparison.reason === undefined
      && comparison.baseIdentities.length > 0 && comparison.tipAttempts.some((attempt) => attempt.exit !== "0"));
    const base = relative[0]?.base ?? a.fullSuite?.baseline?.tip;
    const evidence = relative.length > 0 ? relative.map((comparison) => {
      const kind = comparison.command === a.fullSuite?.command ? "full suite" : "required check";
      const source = comparison.baselineSource === "stored" ? "stored" : "collected";
      return `${kind} \`${comparison.command}\` matched a known failure identity in the ${source} baseline${comparison.base === null ? "" : ` ${comparison.base.slice(0, 12)}`}`;
    }).join("; ") : a.fullSuite?.baseline !== undefined
      ? `${a.fullSuite.command ?? "full suite"} was already red there` : "the previous relative-pass evidence did not identify its command";
    return [`acceptance: passed relative to the base${base === undefined || base === null ? "" : ` ${base.slice(0, 12)}`}${tip} ${ran}: ${evidence}`, ...acceptanceDiagnosticLines(a), ...acceptedTestChange, ...independentReview];
  }
  // #668: the command is the one the server's problem names (groupAcceptanceRecord.ts failedCommandOf); its exit is read here.
  const command = a.problem?.startsWith("group-acceptance-failed:") === true ? a.problem.slice("group-acceptance-failed:".length) : undefined;
  const comparison = a.identityComparisons?.find((c) => c.command === command);
  const exit = comparison?.tipAttempts.filter((attempt) => attempt.exit !== "0").at(-1)?.exit
    ?? a.commands.filter((c) => c.command === command).at(-1)?.exit;
  return [
    `acceptance: failed${tip}${command === undefined ? "" : `: ${command} exited ${exit ?? "?"} on orca/${groupId}`}`,
    ...acceptedTestChange,
    ...acceptanceDiagnosticLines(a),
    ...(a.tail ?? "").split("\n").filter((line) => line !== "").map((line) => `  ${line}`),
  ];
}

/** Tester follow-up G spec §3.3: the requirement review as the group summary sends it. */
export interface ReviewView {
  state: string; why?: string; problem?: string; note?: string; autoFixRounds?: number;
  rounds: Array<{ roundNo: number; tip: string; result: string; summary?: string; criteria: Array<{ id: string; verdict: string; evidence: Array<{ path: string; line: number | null; checked?: string }>; missing: string | null; fixableBy?: string;
      prohibition?: true; inspected?: Array<{ path: string; occurrences: Array<{ line: number | null; text: string }> }>; inspectedCut?: true; unverified?: string[] }>; fixTaskId?: string;
    checkConflict?: { criterionId: string; requiredCheck: string; because: string }; leftToPerson?: string[];
    relativePass?: Array<{ criterionId: string; command: string; tipExits: string[]; baseExits: string[] }> }>;
  accepted?: { by: string; note: string };
}

/** Tester #377: one line per criterion Orca judged red only because the group's base was red too. */
const relativePassLines = (round: ReviewView["rounds"][number] | undefined): string[] => (round?.relativePass ?? []).map((r) =>
  `  ${r.criterionId} relative pass: \`${r.command}\` exited ${r.tipExits.join(", ")} on this tip and ${r.baseExits.join(", ")} at the group's base -- red before the group; not counted as not met`);

/** `next:` for the first command, `  or:` for each after it. */
const answerLines = (commands: readonly string[], note: (command: string) => string = () => ""): string[] =>
  commands.map((command, index) => `${index === 0 ? "next" : "  or"}: ${command}${note(command)}`);

/**
 * Tester follow-up G spec §3.3, §3.5: one line for a review that passed (or stands), and for one that did not pass its
 * problem code, each criterion of its last round, and the three commands that answer it.
 */
interface DeliveredView { tip: string; commit: string; result: string; why?: string; commands: Array<{ command: string; exit: string; ms: number }>; tail?: string; waived?: { by: string; note: string };
  identityComparisons?: AcceptanceIdentityComparison[];
  evidence?: { tests?: number | null; baselineTests?: number | null; baselineCount?: { state: "counted" | "unavailable"; tests: number | null; source?: "base-suite" | "failure-baseline" }; shortfall?: { tests: number; baselineTests: number } };
  testChanges?: { base?: string; paths: string[]; weakeningSignals: string[]; digest: string; error?: string; disposition?: TestChangeDispositionView; reviewBlockers?: { roundNo: number; blockers: string[] } }; problem?: string }
/** Delivery tail spec D3/D5: the acceptance on the delivered commit, and a delivery backing off -- with what answers each. */
export function deliveryLines(groupId: string, delivered: DeliveredView | undefined, integration: { retryAfter?: number; transient?: number; transientReason?: string | null } | undefined): string[] {
  const lines: string[] = [];
  if (integration?.retryAfter !== undefined) lines.push(`integration: retrying after ${isoTime(integration.retryAfter)} (failure ${integration.transient ?? "?"} in a row: ${integration.transientReason ?? "?"}); orca group integrate ${groupId} tries at the next round`);
  if (delivered === undefined) return lines;
  const on = `on ${delivered.commit.slice(0, 12)} (delivered tip ${delivered.tip.slice(0, 12)})`;
  if (delivered.result === "failed" && delivered.testChanges?.error !== undefined) {
    lines.push(`delivered acceptance: failed ${on}: the test-change scan could not finish (${delivered.testChanges.error}); inspect the repository before rechecking`);
  } else if (delivered.result === "test-change-pending") {
    // The panel names this problem only while the record belongs to the current delivery.
    if (delivered.problem !== "test-change-pending") return [...lines, `delivered acceptance: no current approval ${on}`];
    const changes = delivered.testChanges;
    lines.push(`delivered acceptance: test-change-pending ${on} (approve these exact delivered test paths, or restore them)`,
      `  changed test paths: ${changes?.paths.join(", ") ?? "?"}`,
      ...(changes === undefined ? [] : [`  weakening signals: ${changes.weakeningSignals.length === 0 ? NO_WEAKENING_SIGNAL : changes.weakeningSignals.join("; ")}`, `  checked path digest: ${changes.digest}`,
        `  without approving: restore the paths from base ${changes.base?.slice(0, 12) ?? "?"} in the delivered tree, then deliver a new commit`]));
  } else if (delivered.result === "not-needed") lines.push(`delivered acceptance: not needed (${delivered.why ?? "?"})`);
  else if (delivered.result === "waived") lines.push(`delivered acceptance: waived ${on} by ${delivered.waived?.by ?? "?"}: ${delivered.waived?.note ?? ""}`);
  else if (delivered.result !== "failed") {
    lines.push(`delivered acceptance: ${delivered.result} ${on}`);
    if (delivered.testChanges?.disposition !== undefined) lines.push(`  delivered test changes accepted by ${dispositionBy(delivered.testChanges.disposition)}${delivered.testChanges.disposition.carriedFrom === undefined ? "" : ` (carried from the tip ${delivered.testChanges.disposition.carriedFrom.slice(0, 12)})`}: ${delivered.testChanges.paths.join(", ")} (paths digest ${delivered.testChanges.disposition.digest.slice(0, 12)})`);
  } else lines.push(`delivered acceptance: failed ${on}${delivered.problem === undefined ? " (not the current delivery's)" : ""}`, ...(delivered.tail ? [`  ${delivered.tail.split("\n").slice(-3).join(" | ")}`] : []),
    ...acceptanceDiagnosticLines(delivered, "delivered commit"));
  return lines;
}

/**
 * Tester #365(a): a done group delivered with `keep` has its files on orca/<group> only, not in the person's working tree;
 * where they are (the tip when the view has one), the commands that list and take them, and local delivery as the other
 * way -- for this group, and for later ones. `delivery` is the group's (a keep group has no integration record, so the
 * caller reads a missing one as keep); undefined says nothing.
 */
export interface KeptSummary { state?: string; acceptance?: { tip?: string | null }; placement?: unknown; multiDir?: unknown }
/** Local delivery's flags as `orca group set-integration` takes them: local wants a trigger and a method besides the target. */
const LOCAL_DELIVERY = "--delivery local --trigger group --method merge --target <branch>";
export function keptLines(groupId: string, s: KeptSummary | undefined, delivery: string | undefined): string[] {
  if (s?.state !== "done" || delivery !== "keep" || s.placement !== undefined || s.multiDir !== undefined) return [];
  const branch = `orca/${groupId}`, tip = s.acceptance?.tip ?? null;
  return [`delivery: keep -- the files are on ${branch}${tip === null ? "" : ` (tip ${tip.slice(0, 12)})`}, not in your working tree`,
    `  list them: git diff --name-only HEAD...${branch}`,
    `  take them: git checkout ${branch} -- <paths>   (this overwrites uncommitted edits in those paths)`,
    `  or deliver this group locally (needs a person token): ${asPerson(`orca group set-integration ${groupId} ${LOCAL_DELIVERY}`)}`,
    `  for later groups: ${asPerson(`orca project set-integration ${LOCAL_DELIVERY}`)}`];
}

/**
 * Working-tree delivery spec §4.6, §6 (#365): where a `working-tree` group's files went, or why they did not -- from the
 * integration record alone (state, reason, lastIntegrated). Any other delivery says nothing here.
 */
export interface WorkingTreeView { scheme?: { delivery?: string }; state?: string; reason?: string | null; lastIntegrated?: string | null; retryAfter?: number; waitingFor?: string }
const WORKING_TREE_NEXT: Readonly<Record<string, (groupId: string) => string>> = {
  "integration-working-tree-conflict": (g) => `commit, move or discard your copies of these paths, then Retry; or take the files yourself: git checkout orca/${g} -- <path>; or orca group set-integration ${g} --delivery keep`,
  "integration-working-tree-busy": () => "finish or abort it, then Retry",
  "integration-working-tree-unsupported": (g) => `take these files by hand (git checkout orca/${g} -- <path>), or use local delivery`,
  "integration-working-tree-unsafe-path": () => "replace that component or take the files by hand",
  "integration-working-tree-prerequisite": (g) => `deliver that group to the working tree too, take this group's files by hand, or orca group set-integration ${g} --delivery keep`,
  "integration-working-tree-write-failed": () => "fix the cause, then Retry; files already written are kept and skipped",
};
export function workingTreeLines(groupId: string, s: KeptSummary | undefined, integration: WorkingTreeView | undefined, checkoutPath?: unknown): string[] {
  if (integration?.scheme?.delivery !== "working-tree") return [];
  const branch = `orca/${groupId}`;
  if (integration.state === "blocked" && typeof integration.reason === "string") {
    const code = integration.reason.split(":")[0]!;
    const next = WORKING_TREE_NEXT[code];
    return [`delivery: working-tree blocked: ${integration.reason}`, ...(next === undefined ? [] : [`  next: ${next(groupId)}; orca group retry-integration ${groupId}`])];
  }
  // #365 review (controller ruling Q2): the read names the registered checkout when the panel knows it (spec §4.6 <path>).
  const into = typeof checkoutPath === "string" ? checkoutPath : "your working tree";
  if (s?.state !== "done") return [`delivery: working-tree -- will be written into ${into} once the group is accepted`];
  // spec §4.4 step 1: the server names the stacked prerequisite whose own working-tree delivery comes first.
  if (typeof integration.waitingFor === "string") return [`delivery: working-tree -- waiting for ${integration.waitingFor} to be written into your working tree first`];
  const tip = s.acceptance?.tip ?? null;
  if (integration.lastIntegrated != null && (tip === null || integration.lastIntegrated === tip))
    return [`delivery: working-tree -- written into ${into} (uncommitted, tip ${integration.lastIntegrated.slice(0, 12)}), including Orca's decision records under .decisions/`,
      `  review: git${typeof checkoutPath === "string" ? ` -C ${checkoutPath}` : ""} status`, `  the same files: git diff --name-only HEAD...${branch}`];
  return [`delivery: working-tree -- not written yet; a driver round writes it into your working tree${integration.retryAfter === undefined ? "" : " (backing off)"}`];
}

/**
 * Working-tree delivery spec §4.2 item 3, tester #503: optional help before the #365(a) kept lines, for a done keep
 * group whose read says the project saved no delivery default (`projectDeliveryChosen === false`; absent, an older
 * panel or a chosen project, says nothing). The same folder / multi exclusions as the kept lines. It is not a second
 * delivery conclusion: it says this project saved no default (the `delivery: keep` line says where this
 * group's files are), so it does not share the `delivery:` prefix and never says the group's delivery is "not chosen".
 */
export const DELIVERY_NOT_CHOSEN = "optional delivery choice: this project has no saved delivery default (a person's choice; needs a person token)";
export const DELIVERY_FOR_LATER = `  and for later groups: ${asPerson("orca project set-integration --delivery working-tree")}   (or --delivery keep)`;
export function deliveryQuestionLines(groupId: string, s: KeptSummary | undefined, delivery: string | undefined, chosen: unknown): string[] {
  if (chosen !== false || keptLines(groupId, s, delivery).length === 0) return [];
  return [DELIVERY_NOT_CHOSEN, `  put this group's files in your working tree instead (uncommitted): ${asPerson(`orca group set-integration ${groupId} --delivery working-tree`)}`, DELIVERY_FOR_LATER];
}

/**
 * Tester #498: the test-change scan recognises a few weakening patterns; "none detected" read as "not weakened" to the
 * person approving. The line says what the scan does not know.
 */
const NO_WEAKENING_SIGNAL = "none of the patterns this scan knows; the test content changed and the scan cannot judge whether it is looser -- read the diff before approving";

export interface CriteriaReviewView { taskId: string; debugGroupId: string; state: string; reason: string | null; raiseLimitTo?: number }
/**
 * Tester #419: a judge that will not conclude (failed, or blocked at its group cap) is named on the group whose task was
 * flagged, with what unblocks it -- the parent used to read `debugging` forever with no next step.
 * Tester #419/#485: when the parent's requirement review passed, the line says the criteria review is advisory (it cannot
 * change the parent), beside the debug group's next, instead of leaving a bare `failed` next to `review: passed`.
 */
export function criteriaReviewLines(reviews: CriteriaReviewView[] | undefined, reviewPassed = false): string[] {
  if (reviews === undefined) return [];
  const advisory = reviewPassed ? "the requirement review passed, so this criteria review is advisory and does not affect the main group" : null;
  return reviews.filter((review) => review.state === "failed" || review.state === "debugging").map((review) => {
    if (review.state === "debugging") return `criteria-review ${review.taskId}: debugging (${review.debugGroupId})${advisory === null ? "" : `; ${advisory}`}`;
    const why = review.reason === null ? "" : ` (${review.reason})`;
    const next = review.reason === "group-cap-reached"
      ? [asPerson(`orca group set-limit ${review.debugGroupId} --limit ${review.raiseLimitTo ?? "<tokens>"}`), `orca group show ${review.debugGroupId}`]
      : [`orca group show ${review.debugGroupId}`];
    return `criteria-review ${review.taskId}: ${review.state}${why} — ${review.debugGroupId}${advisory === null ? "" : `; ${advisory}`}; next: ${next.join("; ")}`;
  });
}

/**
 * #544 (spec 2026-12-02 review-evidence-checked §2.6): one criterion -- its first evidence with what was checked there, a
 * prohibition's listing (an empty one says the reviewer found none; code does not prove it complete) and Orca's reasons it
 * could not check it. A round recorded before #544 prints exactly as it did.
 */
export function criterionLines(c: ReviewView["rounds"][number]["criteria"][number]): string[] {
  const first = c.evidence[0];
  const lines = [`  ${c.id} ${c.verdict}: ${c.missing ?? first?.path ?? ""}${first?.checked === undefined ? "" : ` — checked: ${first.checked}`}`];
  if (c.inspected !== undefined) {
    const listed = c.inspected.length === 0 ? "nothing listed"
      : c.inspected.map((e) => `${e.path} (${e.occurrences.length === 0 ? "0 lines — reviewer found none" : `${e.occurrences.length} line${e.occurrences.length === 1 ? "" : "s"}`})`).join(", ");
    lines.push(`    inspected: ${listed}${c.inspectedCut === true ? " (cut)" : ""}`);
  }
  if (c.unverified !== undefined && c.unverified.length > 0) lines.push(`    unverified by Orca: ${c.unverified.join(", ")}`);
  return lines;
}

export function reviewLines(groupId: string, review: ReviewView | undefined): string[] {
  if (review === undefined) return [];
  const last = review.rounds.at(-1);
  // #544 §2.6: a passed review still shows what each prohibition's `met` rests on, and any listing Orca could not check.
  if (review.state === "passed") return [`review: passed on ${(last?.tip ?? "?").slice(0, 12)} (round ${last?.roundNo ?? "?"})`, ...relativePassLines(last),
    ...(last?.criteria ?? []).filter((c) => c.prohibition === true || (c.unverified?.length ?? 0) > 0).flatMap(criterionLines)];
  if (review.state === "accepted") return [`review: accepted as it is by ${review.accepted?.by ?? "?"}: ${review.accepted?.note ?? ""}`];
  const left = leftToPerson(last);
  const leftLine = left.length === 0 ? [] : [`left to a person (no change to files can meet them): ${left.map((c) => `${c.id} (${c.by})`).join(", ")}`];
  if (review.state === "fixing") return [`review: fixing (task ${last?.fixTaskId ?? "?"}, round ${last?.roundNo ?? "?"})`, ...relativePassLines(last), ...leftLine];
  // #337 §5.5, §5.7: a folder or multi-directory group's review that did not pass is noted -- the group is not held; the
  // person may accept it, and further work is a new requirement on the project (rerun and fix are refused on it).
  if (review.state === "noted") return [
    `review: noted (${review.why ?? "?"})`,
    `note: ${review.note ?? `requirement-review-noted:${review.why ?? "?"}`}`,
    ...(last?.summary ? [`review: ${last.summary}`] : []),
    ...(last?.criteria ?? []).flatMap(criterionLines),
    ...answerLines([`orca group review-accept ${groupId} --note '<why accept as is>'`, "open a new requirement on the project for further work"]),
  ];
  if (review.state !== "not-passed") return [`review: ${review.state}${review.why === undefined ? "" : ` (${review.why})`}`];
  // #668: the problem and its answers are groupProblemLines' (the server's reviewAnswers); these are its facts.
  return [
    `review: not-passed (${review.why ?? "?"})`,
    ...(last?.summary ? [`review: ${last.summary}`] : []),
    ...(last?.criteria ?? []).flatMap(criterionLines),
    ...relativePassLines(last),
    // Tester #340: the three facts of a reported check conflict, and what a person decides.
    ...(last?.checkConflict === undefined ? [] : [
      `conflict: criterion ${last.checkConflict.criterionId}`, `  required check: ${last.checkConflict.requiredCheck}`, `  because: ${last.checkConflict.because}`,
      "  decide which one gives way: change the requirement or the check (review-fix with a goal), or accept as is"]),
    ...leftLine,
  ];
}

interface LandingWatchView { tip?: string; supersededBy?: "acceptance"; notRun?: number; regressions: Array<{ command: string; landedTaskIds: string[]; tip: string; exit: string; tail?: string; problem: string }> }

/**
 * Tester follow-up G §6.2 (#269): a check that turned red on the group branch after a landing, one problem per regression,
 * with the tasks that landed, its output tail and what answers it. No lines without a regression.
 */
export function landingWatchLines(groupId: string, w: LandingWatchView | undefined): string[] {
  // Tester #371: the watch stopped and the group acceptance decides the final tip; no landing will run it again.
  // Tester #494: label the last watch tip explicitly. Its states are historical once acceptance takes over.
  if (w?.supersededBy === "acceptance") {
    const superseded = `landing watch superseded by acceptance (last watch tip ${(w.tip ?? "").slice(0, 12) || "?"})`;
    return w.regressions.length === 0 ? [superseded]
      : [superseded, `  its last record had ${w.regressions.length} regression${w.regressions.length === 1 ? "" : "s"}: ${w.regressions.map((r) => r.command).join(", ")}; the acceptance on the final tip decides`];
  }
  const notRun = w?.notRun !== undefined && w.notRun > 0
    ? [`landing watch: ${w.notRun} command(s) did not run yet — the file each names is a later task's; they are counted, not failures`]
    : [];
  return [...notRun, ...(w?.regressions ?? []).flatMap((r) => [
    `problem: ${r.problem} (after ${r.landedTaskIds.join(", ")} landed; exited ${r.exit} on orca/${groupId} at ${r.tip.slice(0, 12)})`,
    ...(r.tail ?? "").split("\n").filter((line) => line !== "").map((line) => `  ${line}`),
    "next: add a task that fixes it, or wait for the task that owns it; the watch runs again on the next landing",
  ])];
}

interface AllowanceView {
  allowanceId: string; by: string; via: string; at: number;
  request: { type: "path"; paths: Array<{ repoKey: string | null; path: string }> } | { type: "pending-decision"; kind: string | null; scope: string | null } | { type: "flagged-decision"; source: string; kind: string | null; scope: string | null };
  from: { runId?: string; pendingId?: string; decisionId?: string };
  revoked?: { by: string; at: number };
}

/** Tester follow-up G §6.3 (#189): what this group lets through, each with who, how, when and from which request. */
export function allowanceLines(allowances: readonly AllowanceView[] | undefined): string[] {
  if (allowances === undefined || allowances.length === 0) return [];
  const what = (r: AllowanceView["request"]): string => r.type === "path" ? `paths ${r.paths.map((p) => p.repoKey === null ? p.path : `${p.repoKey}:${p.path}`).join(", ")}`
    : r.type === "pending-decision" ? `pending decisions of kind ${r.kind ?? "?"} scope ${r.scope ?? "?"}`
    : `${r.source} flags of kind ${r.kind ?? "?"} scope ${r.scope ?? "?"}`;
  return ["allowed in this group:", ...allowances.map((a) => `  ${a.allowanceId}: ${what(a.request)} by ${a.by} via ${a.via} at ${isoTime(a.at)} from ${a.from.runId ?? a.from.pendingId ?? a.from.decisionId ?? "?"}${a.revoked === undefined ? "" : ` (revoked by ${a.revoked.by} at ${isoTime(a.revoked.at)})`}`)];
}

/** A run as the group view lists it, for the empty-result lines. */
export interface EmptyResultRun { runId?: unknown; taskId?: unknown; blockedReason?: unknown }

/**
 * Tester follow-up F §4 (empty-result): a task blocked because its attempt changed nothing (executionDriver.ts
 * EMPTY_RESULT_REASON) showed only the bare code. Say what happened and what the operator can do today. Verified on this
 * round's base: `task retry` refuses the finished run (task-not-retryable:run-state:settled) and `task set-loop` refuses
 * a started task (task-already-started), so no command moves this task in its group; the ways on are a new group. An
 * exit in the same group is out of scope this round (design §7).
 */
// Tester follow-up G spec §1 / §10.1: a provable no change now completes (or is judged); empty-result is left only for an
// attempt that is not a provable no change (its tree differs from its base, or it is a criteria-review verdict).
export function emptyResultLines(runs: readonly EmptyResultRun[]): string[] {
  return runs.filter((run) => run.blockedReason === "empty-result").flatMap((run) => [
    `task ${String(run.taskId ?? "?")}: empty-result: run ${String(run.runId ?? "?")} finished without changing any file, so there was nothing to land and the task stays blocked`,
    "  this attempt is not a provable no change (its tree differs from its base, or it is a criteria-review verdict), so it cannot complete in this group and orca task reopen does not apply",
    "  if a change was needed: say in the task what to change, and run it in a new group",
  ]);
}

/**
 * Worker-lost recovery spec 2026-11-12 §5.6: a run whose ccloop worker died (the machine restarted or the process was
 * killed), and one whose worker ccloop cannot check, in words with what happens next -- `group show` (each task's current
 * run) and `run show` print the same lines.
 */
export function workerLostLines(runs: ReadonlyArray<EmptyResultRun & { failureCause?: { cause?: unknown } | null }>): string[] {
  return runs.flatMap((run) => {
    const id = String(run.runId ?? "?"), task = String(run.taskId ?? "?");
    if (run.failureCause?.cause === "worker-lost") return [`task ${task}: worker lost (the machine restarted or the process was killed): run ${id}`,
      "  Orca starts the task again by itself, without using up its attempts (at most 3 times in a row); orca recovery list names what holds it"];
    if (typeof run.blockedReason === "string" && run.blockedReason.startsWith("worker-undetermined")) return [`task ${task}: ccloop cannot tell whether run ${id}'s worker is alive`,
      `  make sure no worker process of the run is left, then check again: orca recovery retry --run ${id}`];
    return [];
  });
}

/**
 * Tester #349 (human's ruling, session 4389b15f, 2026-11-18): a Codex session ccloop could not delete keeps the run's
 * prompt in its private rollout; `run show` names it with the command that deletes it (the Web run view says the same).
 */
export function sessionCleanupLines(run: { sessionCleanup?: unknown } | undefined): string[] {
  const entries = Array.isArray(run?.sessionCleanup) ? run.sessionCleanup as Array<{ threadId?: unknown; home?: unknown; state?: unknown; detail?: unknown; command?: unknown; userHome?: unknown }> : [];
  return entries.flatMap((entry) => {
    const id = String(entry.threadId ?? "?");
    // Review: only a `failed` deletion is retried once more; a `retry-failed` one never is again.
    const state = entry.state === "retry-failed" ? ", and the automatic retry failed too; it will not be retried again" : "; the next cleanup tries once more";
    const command = Array.isArray(entry.command) && entry.command.every((word) => typeof word === "string") ? entry.command as string[] : undefined;
    return [`session cleanup: Codex session ${id} could not be deleted${state}: ${String(entry.detail ?? "")}`,
      `  delete it by hand: ${sessionCleanupCommand({ threadId: id, home: String(entry.home ?? "?"), ...(command === undefined ? {} : { command }),
        ...(typeof entry.userHome === "string" ? { userHome: entry.userHome } : {}) })}`];
  });
}

/** Tester follow-up G spec §1.2: a task's no-change record as the group view lists it. */
export interface NoChangeItem { taskId?: unknown; currentRunId?: unknown; noChangeCompletion?: { runId?: unknown; ordinal?: unknown; decidedBy?: unknown } }
const NO_CHANGE_BLOCK_PREFIXES = ["no-change-twice", "no-change-judge-failed", "no-change-judge-unfunded", "no-change-not-met"];

/**
 * Tester follow-up G spec §1.2, §1.4, §10.1: each task completed with no change (who decided, a second time said so) and
 * its revoke command; each task stopped as a provable no change and the two commands that answer it.
 */
export function noChangeLines(groupId: string, items: readonly NoChangeItem[], runs: readonly EmptyResultRun[]): string[] {
  const done = items.filter((item) => item.noChangeCompletion !== undefined).flatMap((item) => {
    const record = item.noChangeCompletion!, task = String(item.taskId ?? "?");
    const nth = record.ordinal === 2 ? ", 2nd time" : typeof record.ordinal === "number" && record.ordinal > 2 ? `, ${record.ordinal}th time` : "";
    return [`task ${task}: no change (${String(record.decidedBy ?? "?")}${nth}) in run ${String(record.runId ?? "?")}`,
      `  revoke: orca task reopen ${groupId} ${task} --note '<what to change>'`];
  });
  const stopped = runs.filter((run) => typeof run.blockedReason === "string" && NO_CHANGE_BLOCK_PREFIXES.some((p) => run.blockedReason === p || (run.blockedReason as string).startsWith(`${p}:`))).flatMap((run) => {
    const task = String(run.taskId ?? "?");
    return [`task ${task}: ${String(run.blockedReason)}: run ${String(run.runId ?? "?")} changed nothing and waits for a decision`,
      `next: orca task accept-no-change ${groupId} ${task} --note '<why>'`,
      `  or: orca task reopen ${groupId} ${task} --note '<what to change>'`];
  });
  return [...done, ...stopped];
}

export function formatWithUnestimated(body: unknown): string {
  const b = body as (UnestimatedSource & { summary?: { groupId?: string; acceptance?: AcceptanceView; requirementReview?: { state?: string }; landingWatch?: LandingWatchView; allowances?: AllowanceView[] }; groupId?: string }) | null;
  const groupId = b?.summary?.groupId ?? b?.groupId;
  const live = new Set(["starting", "unknown", "attempt-unknown", "running", "collected", "landed", "reconciling"]);
  const runs = b === null ? [] : (b as { runs?: Array<{ taskId?: unknown; state?: unknown } & EmptyResultRun> }).runs ?? [];
  const count = runs.filter((run) => typeof run.taskId === "string" && typeof run.state === "string" && live.has(run.state)).length;
  // Empty-result: only a task's current run (an older one was replaced and says nothing about the task now).
  const current = new Set(((b as { workItems?: Array<{ currentRunId?: unknown }> } | null)?.workItems ?? []).map((item) => item.currentRunId));
  return withLines(text(body), [...(count > 0 ? [`execution: ${count} task run${count === 1 ? "" : "s"} in progress`] : []),
    ...emptyResultLines(runs.filter((run) => current.has(run.runId))),
    ...workerLostLines(runs.filter((run) => current.has(run.runId))),
    ...(typeof groupId === "string" ? noChangeLines(groupId, (b as { workItems?: NoChangeItem[] } | null)?.workItems ?? [], runs.filter((run) => current.has(run.runId))) : []),
    ...(typeof groupId === "string" && b !== null ? unestimatedLines(groupId, b) : []),
    ...(b === null ? [] : softCeilingLines(b)),
    ...groupInstructionLines((b as { estimatorInstruction?: unknown } | null)?.estimatorInstruction),
    ...(b === null ? [] : expectationLines(b as Parameters<typeof expectationLines>[0])),
    ...forecastLines(b as ForecastSource | null ?? undefined),
    // Tester #285: the group's used figure lags while a run whose agent reports at phase end is under way.
    ...((note) => phaseEndBudgetLines(note.runIds, note.asOf))(phaseEndOfRuns(runs as UsageRun[])),
    ...groupUsageDetailLines(runs as Array<{ usageDetail?: UsageDetailLine[] }>),
    ...(b === null ? [] : budgetStateLines(b as Parameters<typeof budgetStateLines>[0])),
    ...groupProblemLines(b?.summary as Parameters<typeof groupProblemLines>[0]),
    ...(typeof groupId === "string" ? acceptanceLines(groupId, b?.summary?.acceptance, b?.summary?.requirementReview?.state) : []),
    ...(typeof groupId === "string" ? deliveryLines(groupId, (b?.summary as { deliveredAcceptance?: DeliveredView } | undefined)?.deliveredAcceptance,
      (b as { integration?: { retryAfter?: number; transient?: number; transientReason?: string | null } } | null)?.integration) : []),
    // A keep group has no integration record (newGroupIntegration returns null for keep): a missing one is keep.
    ...(typeof groupId === "string" ? deliveryQuestionLines(groupId, b?.summary as KeptSummary | undefined,
      (b as { integration?: { scheme?: { delivery?: string } } } | null)?.integration?.scheme?.delivery ?? "keep", (b as { projectDeliveryChosen?: unknown } | null)?.projectDeliveryChosen) : []),
    ...(typeof groupId === "string" ? keptLines(groupId, b?.summary as KeptSummary | undefined,
      (b as { integration?: { scheme?: { delivery?: string } } } | null)?.integration?.scheme?.delivery ?? "keep") : []),
    ...(typeof groupId === "string" ? workingTreeLines(groupId, b?.summary as KeptSummary | undefined, (b as { integration?: WorkingTreeView } | null)?.integration, (b as { checkoutPath?: unknown } | null)?.checkoutPath) : []),
    ...(typeof groupId === "string" ? reviewLines(groupId, (b?.summary as { requirementReview?: ReviewView } | undefined)?.requirementReview) : []),
    // Tester #419: a criteria-review judge that failed or is blocked at its cap, with the next step.
    ...criteriaReviewLines((b?.summary as { criteriaReviews?: CriteriaReviewView[]; requirementReview?: { state?: string } } | undefined)?.criteriaReviews,
      (b?.summary as { requirementReview?: { state?: string } } | undefined)?.requirementReview?.state === "passed"),
    // Tester #419/#485: a criteria-review judge's code-defined work cap, so `group show` never hides the bound it died at.
    ...((budget) => typeof budget === "number" ? [`criteria review budget: ${budget} tokens (the judge's work grant when its source task has no token ceiling; the orchestration setting criteriaReviewTokens overrides it)`] : [])((b?.summary as { systemDebug?: { criteriaReviewBudget?: number } } | undefined)?.systemDebug?.criteriaReviewBudget),
    ...(typeof groupId === "string" ? landingWatchLines(groupId, b?.summary?.landingWatch) : []),
    ...allowanceLines(b?.summary?.allowances),
    ...((h) => h === undefined ? [] : [`named-source history: ${h.state}${h.targetTip ? `, target ${h.targetTip}` : ""}${h.reason ? ` (${h.reason})` : ""}`,
      ...h.sourceRefs.map((source) => `  ${source.taskId}: ${source.ref} -> ${source.sourceSha ?? "not bound"}`)])((b as { integration?: { history?: { state: string; targetTip: string | null; reason: string | null; sourceRefs: Array<{ taskId: string; ref: string; sourceSha: string | null }> } } } | null)?.integration?.history)]);
}

/** `orca proposal show`'s body: the proposal part of the group view and the revision it was read at. */
export function proposalDocument(view: GroupView & { ledger: { groupLimit: unknown } }): unknown {
  return { schema: "orca-proposal-view-v1", groupId: view.summary.groupId, revision: view.summary.commandRevision, proposal: view.proposal, allocations: view.allocations, groupLimit: view.ledger.groupLimit };
}

export const groupView = async (c: WriteContext): Promise<GroupView> => await c.read(`groups/${group(c)}`) as GroupView;
export const config = async (c: WriteContext): Promise<ConfigView> => await c.read("config") as ConfigView;

export async function workItem(c: WriteContext): Promise<GroupView["workItems"][number]> {
  const item = (await groupView(c)).workItems.find((w) => w.taskId === task(c));
  if (item === undefined) throw new EntryRejection("id-not-found", `no task ${task(c)} in ${group(c)}`);
  return item;
}

export async function currentRun(c: WriteContext): Promise<string> {
  const item = await workItem(c);
  if (item.currentRunId === null) throw new EntryRejection("task-has-no-run", `task ${task(c)} of ${group(c)} has no current run`);
  return item.currentRunId;
}

/**
 * The checkpoint a continuation resumes from: the one the run itself records (`run.checkpointId`), as the server's
 * assertPredecessor requires (continuation.ts), in a state the view can read. Tester #344: this looked for a `complete`
 * checkpoint, while every handoff checkpoint is `partial` (the server refuses any other), so `task continue` and
 * `group resume-handoff --continue` never found one from the CLI; the Web button worked.
 */
export async function checkpointOf(c: WriteContext, runId: string): Promise<string> {
  const view = await groupView(c);
  const recorded = view.runs.find((run) => run.runId === runId)?.checkpointId ?? null;
  const found = recorded === null ? undefined : view.checkpoints.find((cp) => cp.checkpointId === recorded && cp.runId === runId && cp.state !== "unknown");
  if (found === undefined) throw new EntryRejection("checkpoint-not-found", `run ${runId} records no checkpoint to continue from`);
  return found.checkpointId;
}

export async function profileBinding(c: WriteContext, profileId: string): Promise<{ profileId: string; profileHash: string }> {
  const profile = (await config(c)).profiles.find((p) => p.profileId === profileId);
  if (profile === undefined) throw new EntryRejection("id-not-found", `no profile ${profileId} in the panel's config`);
  return { profileId: profile.profileId, profileHash: profile.profileHash };
}
