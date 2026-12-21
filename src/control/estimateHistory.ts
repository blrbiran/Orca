import type { ControlStore } from "./store.js";
import { groupRepoIdOf } from "./usageLedger.js";

/**
 * Tester #173 / #224 / #266 (follow-up L; human, round K: "at confirm, use the median actual spend of this repo's past
 * tasks as a reference, computed by code, and show the estimate/history ratio"). Before confirmation it is information
 * only. Confirmation reads it once: an expectation-model group freezes it as `costReference` (spec
 * 2026-12-21-task-cost-reference-design.md D1, #718; it replaced #224/#266's `expectationFloorTokens`), which a task's
 * expectation and the cost outlier rule read. No limit or refusal reads history.
 *
 * The sample is every task (a work item of kind `task`) of another group of the same repository (groupRepoIdOf, the
 * ledger's pick) whose status is `done` -- its work completed: landed, an accepted attempt, or accepted as no change. A
 * task's spend is the work tokens of all its runs, failed attempts included (each run's cumulative work: the ledger unit,
 * input + output + cacheRead + cacheWrite). Left out:
 * - system groups, any `systemDebug` mark (checks spec 2026-10-22 §2.3's rule, integrationCheck.ts landedGroups);
 * - a task with no run, or with a run whose usage is unknown or only approximate (its total is not known; the rule of the
 *   group view's `expected`, controlViews.ts taskWorkUsed).
 * Archived groups count: archiving a finished group does not undo what it spent.
 * Below HISTORY_MIN_SAMPLE tasks there is no median: too few to stand for the repository.
 */
export const HISTORY_MIN_SAMPLE = 3;
/**
 * Spec 2026-12-21-task-cost-reference-design.md D1 (#718): the newest this many qualifying tasks stand for the
 * repository. Bounding the sample bounds the walk: groups are read newest first and the walk stops here, where it used to
 * parse every run of every group of the repository (at confirm, and on every editable-proposal view read).
 */
export const COST_HISTORY_MAX = 50;
/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (#718): below this many tasks the history gives no mean.
 * A forecast of a group's total asks for the mean (n x mean is the expected total of right-skewed costs); with three or four
 * tasks one outlier is the mean, so a smaller sample forecasts with its median.
 */
export const HISTORY_MEAN_MIN_SAMPLE = 5;
export interface RepoTaskHistory { medianTokens: number | null; medianMs: number | null; meanTokens: number | null; sampleCount: number }

export function repoTaskHistory(store: ControlStore, groupId: string): RepoTaskHistory {
  const own = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  const repoId = own === undefined ? null : groupRepoIdOf(JSON.parse(String(own.body)) as Record<string, unknown>);
  const spent: Array<{ tokens: number; ms: number }> = [];
  if (repoId !== null) {
    // Newest groups first, each group's newest tasks first; `iterate` reads group rows only until the sample is full.
    groups: for (const row of store.db.prepare("SELECT id, body FROM groups WHERE id<>? ORDER BY rowid DESC").iterate(groupId)) {
      let body: Record<string, unknown>;
      try { body = JSON.parse(String(row.body)) as Record<string, unknown>; } catch { continue; } // its own reads name it
      if (groupRepoIdOf(body) !== repoId || Object.hasOwn(body, "systemDebug")) continue;
      type StoredRun = { unknown?: { work?: boolean }; usageApproximate?: unknown; cumulative?: { work?: { tokens?: number; activeMs?: number } } };
      const runs = new Map<string, StoredRun[]>();
      for (const r of store.db.prepare("SELECT work_item_id, body FROM runs WHERE group_id=?").all(String(row.id))) {
        const list = runs.get(String(r.work_item_id)) ?? [];
        try { list.push(JSON.parse(String(r.body))); } catch { list.push({ unknown: { work: true } }); } // unreadable: its total is not known
        runs.set(String(r.work_item_id), list);
      }
      for (const w of store.db.prepare("SELECT id, body FROM work_items WHERE group_id=? ORDER BY rowid DESC").all(String(row.id))) {
        let work: { kind?: unknown; status?: unknown };
        try { work = JSON.parse(String(w.body)) as typeof work; } catch { continue; }
        const taskRuns = runs.get(String(w.id)) ?? [];
        if (work.kind !== "task" || work.status !== "done" || taskRuns.length === 0) continue;
        if (taskRuns.some((r) => r.unknown?.work === true || r.usageApproximate !== undefined)) continue;
        spent.push({ tokens: taskRuns.reduce((sum, r) => sum + (r.cumulative?.work?.tokens ?? 0), 0), ms: taskRuns.reduce((sum, r) => sum + (r.cumulative?.work?.activeMs ?? 0), 0) });
        if (spent.length >= COST_HISTORY_MAX) break groups;
      }
    }
  }
  const enough = spent.length >= HISTORY_MIN_SAMPLE;
  const meanTokens = spent.length >= HISTORY_MEAN_MIN_SAMPLE ? Math.round(spent.reduce((sum, s) => sum + s.tokens, 0) / spent.length) : null;
  return { medianTokens: enough ? medianOf(spent.map((s) => s.tokens)) : null, medianMs: enough ? medianOf(spent.map((s) => s.ms)) : null, meanTokens, sampleCount: spent.length };
}

/**
 * What a group freezes at confirm (D1): the history's medians, or null below HISTORY_MIN_SAMPLE tasks; and (spec
 * 2026-12-21-retire-estimate-history-forecast-design.md D4) the mean work tokens, present only from
 * HISTORY_MEAN_MIN_SAMPLE tasks -- the forecast's per-task figure (costForecast.ts). A reference without it (frozen before,
 * or a smaller sample) forecasts with its median.
 */
export interface CostReference { tokens: number; activeMs: number | null; n: number | null; meanTokens?: number }
export function costReferenceFromHistory(history: RepoTaskHistory): CostReference | null {
  if (history.medianTokens === null) return null;
  return { tokens: history.medianTokens, activeMs: history.medianMs, n: history.sampleCount, ...(history.meanTokens === null || history.meanTokens <= 0 ? {} : { meanTokens: history.meanTokens }) };
}

/**
 * The group's frozen reference (D1): `costReference` written at confirm; for a group confirmed before it, the
 * `expectationFloorTokens` it froze then (max(1M, history median)) with no time or count (review B2); else null.
 */
export function costReferenceOf(group: unknown): CostReference | null {
  const body = group as { costReference?: unknown; expectationFloorTokens?: unknown } | null;
  const stored = body?.costReference as Partial<CostReference> | null | undefined;
  if (stored !== undefined && stored !== null && typeof stored === "object" && typeof stored.tokens === "number" && Number.isSafeInteger(stored.tokens) && stored.tokens > 0) {
    // A malformed time or count reads as unknown rather than failing the view's schema (review M5).
    const whole = (value: unknown, min: number): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : null;
    const mean = whole(stored.meanTokens, 1);
    return { tokens: stored.tokens, activeMs: whole(stored.activeMs, 0), n: whole(stored.n, 1), ...(mean === null ? {} : { meanTokens: mean }) };
  }
  if (stored === null) return null;
  const floor = body?.expectationFloorTokens;
  return typeof floor === "number" && Number.isSafeInteger(floor) && floor > 0 ? { tokens: floor, activeMs: null, n: null } : null;
}

/** The middle value; for an even count the mean of the two middle ones, rounded to a whole token. */
export function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** estimate / median to two significant digits (a 75x gap is 0.013, not 0.0); null when the median is 0. */
export function historyRatio(estimateTokens: number, medianTokens: number): number | null {
  return medianTokens <= 0 ? null : Number((estimateTokens / medianTokens).toPrecision(2));
}

/** The group view's `estimateHistory`: the history, and each task's estimate (null when none is ready) as a multiple of it. */
export interface EstimateHistoryView extends Omit<RepoTaskHistory, "medianMs" | "meanTokens"> {
  minimumSample: number;
  tasks: Array<{ taskId: string; estimateTokens: number | null; ratio: number | null }>;
}
export function estimateHistoryView(history: RepoTaskHistory, taskIds: readonly string[],
  estimate: { output: { tasks: ReadonlyArray<{ taskId: string; work: { tokens: number } }> } | null } | null): EstimateHistoryView {
  return { medianTokens: history.medianTokens, sampleCount: history.sampleCount, minimumSample: HISTORY_MIN_SAMPLE, tasks: taskIds.map((taskId) => {
    const estimateTokens = estimate?.output?.tasks.find((task) => task.taskId === taskId)?.work.tokens ?? null;
    return { taskId, estimateTokens, ratio: estimateTokens === null || history.medianTokens === null ? null : historyRatio(estimateTokens, history.medianTokens) };
  }) };
}
