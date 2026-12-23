/**
 * Tester #285: `used` is booked work while a Codex response observation can arrive between phase ends. These lines
 * distinguish booked usage from provisional response usage, name recent transcript output, and show usage by kind
 * once the run has ended. Times are UTC.
 */
import { isTerminalRunState } from "../../control/budget.js";
import { TRANSCRIPT_STALE_MS, transcriptLive } from "../../shared/transcriptLiveness.js";
import { COST_LONG_RUNNING_MS, COST_MIN_COMPARABLE_TASKS, type CostReason, type TaskCost } from "../../shared/taskCost.js";
import type { CheckRetry } from "../../control/taskResultProtocol.js";
import { isoTime } from "./format.js";

export interface UsageRun {
  runId?: string; state?: string; endedAt?: number | null; used?: { tokens: number };
  usageObservation?: string; usageAt?: number; usageBreakdown?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  usageLowerBound?: number;
  /** The run's work usage is unknown even when the ledger's cumulative figure is zero. */
  usageUnknown?: boolean;
  /** Soft-mode approximate booking: a numeric observed floor, or null when no floor was observed. */
  usageApproximate?: { floorTokens: number | null };
  outcome?: string | null;
  failureCause?: { cause: string; phase: string } | null;
  liveUsage?: { attempt: number; phase: "plan" | "execute" | "verify"; tokens: number; observedAt: string; revision: number };
}

const clock = (ms: number, seconds = false): string => `${isoTime(ms).slice(11, seconds ? 19 : 16)}Z`;
const count = (n: number): string => n.toLocaleString("en-US");
/** Under way: not ended (issue-fixes spec §5.2), not settled, and (tester #285, follow-up J) not blocked. */
export const underWay = (run: UsageRun): boolean => run.endedAt == null && typeof run.state === "string" && !isTerminalRunState(run.state) && run.state !== "blocked";
const PHASE_END = "booked usage updates only when a phase ends";
const BOOKED_NOTE = "booked to the ledger; not provider-attested spend";
const UNKNOWN_USED = "used: unknown (usage is unknown, not zero; the booked figure is not a provider total)";

/** Ended-run usage: used is bookkeeping, unknown is never zero, and an approximate floor is separate from booked tokens. */
function endedUsageLines(run: UsageRun): string[] {
  return [
    ...(run.usageUnknown === true ? [UNKNOWN_USED]
      : run.used === undefined ? [] : [`used: ${count(run.used.tokens)} tokens (${BOOKED_NOTE})`]),
    ...(run.usageApproximate === undefined ? []
      : run.usageApproximate.floorTokens === null
        ? ["approximate floor: unknown (usage not reported; booked zero is not proof of zero provider spend)"]
        : [`approximate floor: at least ${count(run.usageApproximate.floorTokens)} tokens (usage not reported; observed lower-bound booking, not an exact total)`]),
  ];
}

/** `orca run show`: the used figure's footing, the transcript's last write, and the split once the run has ended. */
export function runUsageLines(run: UsageRun | undefined, lastTranscriptAt: number | undefined, now: number = Date.now()): string[] {
  if (run === undefined) return [];
  const live = underWay(run);
  // Tester #285 (follow-up J): "producing output" only for a run not blocked whose transcript was written within
  // TRANSCRIPT_STALE_MS; a blocked run, or a stale write, says when the output stopped instead.
  const transcript = lastTranscriptAt === undefined || (!live && run.state !== "blocked") ? []
    : transcriptLive(run, lastTranscriptAt, now) ? [`transcript: producing output, last at ${clock(lastTranscriptAt, true)}`]
      : [`transcript: no output since ${clock(lastTranscriptAt, true)}${run.state === "blocked" ? " (the run is blocked)" : ` (over ${TRANSCRIPT_STALE_MS / 60_000} minutes ago)`}`];
  return [
    ...(live && run.usageObservation === "phase-end" && run.used !== undefined
      ? [`used: ${count(run.used.tokens)} tokens (${run.usageAt === undefined ? "no phase has ended yet" : `as of the last phase end at ${clock(run.usageAt)}`}; ${PHASE_END})`] : []),
    ...(live && run.usageObservation === "realtime" && run.liveUsage !== undefined && run.used !== undefined
      ? [`used: ${count(run.used.tokens)} tokens (${run.usageAt === undefined ? "no work event booked yet" : `last booked at ${clock(run.usageAt)}`}; response reading is provisional)`] : []),
    ...(live && run.liveUsage !== undefined
      ? [`observed: at least ${count(run.liveUsage.tokens)} tokens in ${run.liveUsage.phase} (attempt ${run.liveUsage.attempt}), last response at ${run.liveUsage.observedAt} (provisional: not booked; any live ceiling is checked after an observed response, so an in-flight request may pass it)`] : []),
    ...(!live ? endedUsageLines(run) : []),
    ...(!live && run.usageLowerBound !== undefined
      ? [`observed: at least ${count(run.usageLowerBound)} tokens across calls with incomplete usage reports (lower bound)`] : []),
    ...(!live && run.usageLowerBound === undefined && (run.outcome === "failed" || run.outcome === "exhausted") && run.failureCause?.cause === "stalled"
      && run.liveUsage !== undefined && run.failureCause.phase === run.liveUsage.phase
      ? [`observed: at least ${count(run.liveUsage.tokens)} tokens in ${run.liveUsage.phase} (attempt ${run.liveUsage.attempt}), last sampled response at ${run.liveUsage.observedAt} (provisional)`] : []),
    ...transcript,
    ...(!live && run.usageBreakdown !== undefined ? [`usage by kind: input ${count(run.usageBreakdown.input)} / output ${count(run.usageBreakdown.output)} / cacheRead ${count(run.usageBreakdown.cacheRead)}${run.usageBreakdown.cacheWrite > 0 ? ` / cacheWrite ${count(run.usageBreakdown.cacheWrite)}` : ""}`] : []),
  ];
}

/** `orca group show` / `group brief`: the group's used figure lags while such a run is under way. */
export function phaseEndBudgetLines(runIds: readonly string[], asOf: number | null): string[] {
  if (runIds.length === 0) return [];
  return [`budget: used is as of the last phase end${asOf === null ? "" : ` at ${clock(asOf)}`} for ${runIds.length} run${runIds.length === 1 ? "" : "s"} under way (${runIds.join(", ")}); ${PHASE_END}`];
}

const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`;
const COST_REASON_WORDS: Record<CostReason, (cost: TaskCost) => string> = {
  "tokens-multiple": (cost) => `${cost.tokensMultiple!.toFixed(1)}x the median tokens`,
  "time-multiple": (cost) => `${cost.timeMultiple!.toFixed(1)}x the median time`,
  "long-running": () => `over ${minutes(COST_LONG_RUNNING_MS)}`,
};

/**
 * Tester #321 part C: one task's cost over all its runs against the group median (taskCost.ts), for `group brief` (each
 * flagged task) and `task show` (the task). A flagged task says so, and that nothing was paused: the line is a notice.
 * Tester #539: `retries` (task show), the checks the task was retried after (sumCheckRetries), each with its count.
 */
export function taskCostLine(cost: TaskCost, retries: readonly CheckRetry[] = []): string {
  // Unknown usage is not 0 (review ruling 2026-11-18): it is said to be unknown.
  const own = `${cost.runs} run${cost.runs === 1 ? "" : "s"}, ${minutes(cost.ms)}, ${cost.tokens === null ? "tokens unknown" : `${count(cost.tokens)} tokens`}${cost.underWay ? " so far" : ""}`;
  // Spec 2026-12-21-task-cost-reference-design.md D3: before three of the group's own tasks have finished, the comparison
  // is the repository's median frozen at confirm (its time may be unknown for a group confirmed before it was kept).
  const against = cost.basis === null || cost.medianTokens === null
    ? `${cost.comparable} finished task${cost.comparable === 1 ? "" : "s"} to compare with, ${COST_MIN_COMPARABLE_TASKS} needed for a median`
    : cost.basis === "history"
      ? `this repository's median task before this group: ${count(Math.round(cost.medianTokens))} tokens${cost.medianMs === null ? "" : `, ${minutes(cost.medianMs)}`} (${cost.comparable} of this group's tasks finished, ${COST_MIN_COMPARABLE_TASKS} needed for its own median)`
      : `group median excluding this task, over ${cost.comparable} finished tasks: ${count(Math.round(cost.medianTokens))} tokens, ${minutes(cost.medianMs!)}`;
  const flagged = cost.reasons.map((reason) => COST_REASON_WORDS[reason](cost));
  const retried = retries.map((retry) => `; retried after ${retry.rejectCategory}${retry.command === null ? "" : `: ${retry.command}`} ×${retry.count}`).join("");
  return `cost: task ${cost.taskId}: ${own}; ${against}${flagged.length === 0 ? "" : `; flagged: ${flagged.join(", ")} (a notice: nothing was paused or stopped)`}${retried}`;
}

/**
 * Tester #741: the brief's `activeRuns` (runUsageView.ts activeRunsOf), one line each: what the run is for -- a group
 * call's purpose, or the task and its phase -- and how long it has run, so a long requirement review reads as running.
 */
export function activeRunLines(runs: ReadonlyArray<{ runId: string; taskId: string | null; phase: string; purpose?: string; elapsedMs: number | null }> | undefined): string[] {
  return (runs ?? []).map((run) => `running: ${run.purpose ?? `task ${run.taskId ?? "?"} ${run.phase}`} (${run.runId}), ${run.elapsedMs === null ? "not started yet" : `${minutes(run.elapsedMs)} so far`}`);
}

/** The group view's runs under way whose agent reports at phase end, and the newest time any of them booked usage. */
export function phaseEndOfRuns(runs: readonly UsageRun[]): { runIds: string[]; asOf: number | null } {
  const phaseEnd = runs.filter((run) => underWay(run) && run.usageObservation === "phase-end" && typeof run.runId === "string");
  const times = phaseEnd.flatMap((run) => (run.usageAt === undefined ? [] : [run.usageAt]));
  return { runIds: phaseEnd.map((run) => run.runId!), asOf: times.length === 0 ? null : Math.max(...times) };
}
