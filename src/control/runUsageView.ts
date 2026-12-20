import { isTerminalRunState } from "./budget.js";
import { groupCostReference } from "./expectationModel.js";
import type { ControlStore } from "./store.js";
import { costFinished, costOutliers, costUnderWay, type CostRun, type TaskCost } from "../shared/taskCost.js";

export interface UsageBreakdown { input: number; output: number; cacheRead: number; cacheWrite: number }

/** The newest time a usage delta of this run was booked (usage_ledger.applied_at); null before any. */
export function usageBookedAt(store: ControlStore, runId: string): number | null {
  const row = store.db.prepare("SELECT max(applied_at) AS at FROM usage_ledger WHERE run_id=?").get(runId);
  return row?.at == null ? null : Number(row.at);
}

/** The run's split of its bucket's usage by kind, from the newest event of that bucket that carries one; null without. */
export function usageBreakdownOf(store: ControlStore, runId: string, bucket: "work" | "handoff"): UsageBreakdown | null {
  for (const row of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? ORDER BY seq DESC").all(runId)) {
    const event = JSON.parse(String(row.body)) as { bucket: string; byModel?: Array<UsageBreakdown> | null };
    if (event.bucket !== bucket) continue;
    if (!Array.isArray(event.byModel)) return null;
    return event.byModel.reduce((sum, entry) => ({ input: sum.input + entry.input, output: sum.output + entry.output,
      cacheRead: sum.cacheRead + entry.cacheRead, cacheWrite: sum.cacheWrite + entry.cacheWrite }), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  }
  return null;
}

/**
 * A run still under way: not settled and not yet landed or ended (issue-fixes spec §5.2's endedAt). Tester #285 (follow-up
 * J): nor blocked -- a run the driver blocked (drive.blockedAt) is waiting on a person, not working, so its lagging usage is
 * not a phase in progress.
 */
export const runUnderWay = (run: { state: string; endedAt?: number; drive?: { blockedAt?: string | null } }): boolean =>
  run.endedAt === undefined && !isTerminalRunState(run.state) && run.state !== "blocked" && (run.drive?.blockedAt ?? null) === null;

/**
 * `orca group brief`'s note: the runs under way whose agent reports usage only at phase end, and the newest time any of
 * them booked usage; null when there is none, so the group's used figure is as live as its agents report.
 */
export function phaseEndUsageOf(store: ControlStore, groupId: string): { runIds: string[]; asOf: number | null } | null {
  const runIds = store.db.prepare("SELECT id, body FROM runs WHERE group_id=? ORDER BY id").all(groupId).flatMap((row) => {
    const body = JSON.parse(String(row.body)) as { state: string; endedAt?: number; drive?: { blockedAt?: string | null }; agentCapabilities?: { usageObservation?: string } };
    return runUnderWay(body) && body.agentCapabilities?.usageObservation === "phase-end" ? [String(row.id)] : [];
  });
  if (runIds.length === 0) return null;
  const times = runIds.map((runId) => usageBookedAt(store, runId)).filter((at): at is number => at !== null);
  return { runIds, asOf: times.length === 0 ? null : Math.max(...times) };
}

/** Tester #741: one run of a group still under way, as `group brief` names it. */
export interface ActiveRun { runId: string; taskId: string | null; phase: string; purpose?: string; startedAt: number | null; elapsedMs: number | null }

/**
 * Tester #741: `orca group brief`'s `activeRuns` -- every run of the group under way (runUnderWay), of any purpose: a
 * task's run and a group call such as a requirement review alike, which `counts` (the plan's tasks) does not show. Each
 * with when it started and how long it has run at `now`, so a poll tells a long call from a stuck one. Only the group's
 * active rows are read (runs_by_group), so a poll costs O(its current runs); null when none is under way.
 */
export function activeRunsOf(store: ControlStore, groupId: string, now: number): ActiveRun[] | null {
  const runs = store.db.prepare("SELECT id, body FROM runs WHERE group_id=? AND active=1 ORDER BY id").all(groupId).flatMap((row): ActiveRun[] => {
    const body = JSON.parse(String(row.body)) as { taskId?: string | null; phase: string; purpose?: string; state: string; startedAt?: number; endedAt?: number; drive?: { blockedAt?: string | null } };
    if (!runUnderWay(body)) return [];
    const startedAt = body.startedAt ?? null;
    return [{ runId: String(row.id), taskId: body.taskId ?? null, phase: body.phase, ...(body.purpose === undefined ? {} : { purpose: body.purpose }),
      startedAt, elapsedMs: startedAt === null ? null : Math.max(0, now - startedAt) }];
  });
  return runs.length === 0 ? null : runs;
}

/**
 * The group's stored runs as the cost reads them (taskCost.ts), each in its own bucket like the view's `used`. "Under
 * way" and "finished" are taskCost.ts's predicates, as the panel's and `task show`'s are, so every surface -- and the
 * live "over its expectation" mark (overExpectation.ts) -- agrees (review ruling 2026-11-18; spec 2026-12-21 D3).
 */
export function groupCostRuns(store: ControlStore, groupId: string): CostRun[] {
  return store.db.prepare("SELECT body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId).flatMap((row): CostRun[] => {
    let body: { taskId?: string | null; phase?: string; state: string; startedAt?: number; endedAt?: number;
      drive?: { outcome?: string | null }; unknown?: Record<"work" | "handoff", boolean>; cumulative?: Record<"work" | "handoff", { tokens: number; activeMs: number }> };
    // This runs inside every usage booking (the live mark): a run body it cannot read as a cost -- unparseable, or with no
    // usage of its bucket -- is left out rather than failing the booking; the run's own reads name it.
    try { body = JSON.parse(String(row.body)) as typeof body; } catch { return []; }
    const bucket = body.phase === "handoff" ? "handoff" : "work", used = body.cumulative?.[bucket];
    if (used === undefined || typeof used.tokens !== "number") return [];
    // A body without `unknown` (none is written so today: budget.ts sets it at claim) reads as known.
    return [{ taskId: body.taskId ?? null, tokens: used.tokens, usageKnown: body.unknown?.[bucket] !== true, activeMs: used.activeMs,
      startedAt: body.startedAt ?? null, endedAt: body.endedAt ?? null, underWay: costUnderWay(body),
      finished: costFinished({ state: body.state, outcome: body.drive?.outcome }) }];
  });
}

/**
 * Tester #321 part C: `orca group brief`'s `costOutliers` -- the tasks whose runs together cost a multiple of the
 * comparison median (finished peers, else the group's frozen history reference), or ran past the long-running line with
 * neither; null when none is. Display only.
 */
export function costOutliersOf(store: ControlStore, groupId: string, now: number): TaskCost[] | null {
  const outliers = costOutliers(groupCostRuns(store, groupId), now, groupCostReference(store, groupId));
  return outliers.length === 0 ? null : outliers;
}
