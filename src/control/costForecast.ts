import type { CostReference } from "./estimateHistory.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (#718): one rule for "what will this group's work cost".
 * A task's expectation and the outlier rule ask what a task here usually costs (the median, B1); a forecast asks what these
 * tasks will cost in total, whose expectation is n x mean for right-skewed costs. Pure: it takes plain inputs, so the
 * views, the card, `limitCheck`, `groupCapWait` and the import result feed it from what they already read; the store
 * adapter is fundedAllowance.ts `groupForecast` (beside limitCheck, outside the queries import cycle). It reads the group's
 * frozen reference (or, before confirm, its preview) and persons' intents only: it never scans history (I3). Tokens only;
 * display or a printed command, never a limit by itself (I6).
 */

/** At least this many of the group's own finished tasks and their mean forecasts the rest (B1's peers-first rule). */
export const FORECAST_MIN_PEERS = 3;
/** A task that has used more than its forecast is forecast at this multiple of its use so far (review S6). */
export const FORECAST_PAST_MULTIPLE = 2;

/** One task as the forecast reads it. */
export interface ForecastTask {
  /** Its work is finished (done): it costs what it used and is a peer of the others. */
  finished: boolean;
  /** A person's token amount (soft or hard, provenance human or system), else null. */
  intentTokens: number | null;
  /**
   * The work tokens its runs are known to have used: every run's when all are known, else the known runs' sum -- a lower
   * bound (review M2), the same runs the group's `used` already counts.
   */
  workUsed: number;
  /** Some run's usage is unknown or only approximate (or does not decode), so `workUsed` is a lower bound. */
  useUnknown: boolean;
  /** Its authored handoff allocation's tokens (0 when none or unlimited). */
  handoffTokens: number;
}
/** A task's use as the adapters read it from its runs: the known runs' work tokens, and whether any run's is not known. */
export interface TaskUse { tokens: number; unknown: boolean }
export const NO_USE: TaskUse = Object.freeze({ tokens: 0, unknown: false });
export type ForecastReference = Pick<CostReference, "tokens" | "meanTokens">;
export type TaskForecastSource = "intent" | "peers" | "history";
export type ForecastBasis = "peers" | "history" | "intent-only";
export interface GroupForecast { tokens: number; basis: ForecastBasis }
/** The work statuses of a finished task (its use is final, and it is a peer of the others). */
export const FORECAST_FINISHED: ReadonlySet<string> = new Set(["done", "completed"]);

/** The mean work tokens of the finished peers with known, non-zero use, or null below FORECAST_MIN_PEERS of them. */
export function peerMeanTokens(tasks: readonly ForecastTask[]): number | null {
  const peers = tasks.filter((task) => task.finished && !task.useUnknown && task.workUsed > 0).map((task) => task.workUsed);
  return peers.length < FORECAST_MIN_PEERS ? null : Math.round(peers.reduce((sum, used) => sum + used, 0) / peers.length);
}

/**
 * D4 `taskForecast`: a person's amount; else the group's finished peers' mean (at least FORECAST_MIN_PEERS); else the
 * reference's mean, else its median; else unknown (null). A task that has already used more than that is forecast at twice
 * its own use so far (its known use, a lower bound when some is unknown): under a heavy tail the remaining cost is about
 * what was spent.
 */
export function taskForecast(task: Pick<ForecastTask, "intentTokens" | "workUsed">, peerMean: number | null, reference: ForecastReference | null): { tokens: number; source: TaskForecastSource } | null {
  const base = task.intentTokens !== null ? { tokens: task.intentTokens, source: "intent" as const }
    : peerMean !== null ? { tokens: peerMean, source: "peers" as const }
    : reference !== null ? { tokens: reference.meanTokens ?? reference.tokens, source: "history" as const }
    : null;
  if (base === null) return null;
  const used = task.workUsed;
  return used > base.tokens ? { tokens: FORECAST_PAST_MULTIPLE * used, source: base.source } : base;
}

/**
 * D4 `forecastNeed`: what the group has used, plus for each unfinished task what its forecast has left (never below 0) and
 * its handoff allocation, plus the unspent goal-review allocation. Null when any unfinished task's forecast is unknown.
 * A task whose use is partly unknown has its known runs' use taken off its forecast (review M2): the group's `used`
 * already counts those runs, so adding its whole forecast on top would count them twice. `basis`: the peers' mean priced a task, else the reference did, else every unfinished task had a person's amount.
 */
export function forecastNeed(input: { tasks: readonly ForecastTask[]; usedTokens: number; reviewRemainingTokens: number; reference: ForecastReference | null }): GroupForecast | null {
  const peerMean = peerMeanTokens(input.tasks);
  let tokens = input.usedTokens + input.reviewRemainingTokens, peers = false, history = false;
  for (const task of input.tasks) {
    if (task.finished) continue;
    const forecast = taskForecast(task, peerMean, input.reference);
    if (forecast === null) return null;
    if (forecast.source === "peers") peers = true;
    if (forecast.source === "history") history = true;
    tokens += Math.max(0, forecast.tokens - task.workUsed) + task.handoffTokens;
  }
  return { tokens, basis: peers ? "peers" : history ? "history" : "intent-only" };
}
