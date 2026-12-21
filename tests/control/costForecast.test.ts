// Spec docs/superpowers/specs/2026-12-21-retire-estimate-history-forecast-design.md D4 (#718): one rule prices a group --
// `taskForecast` per task (a person's amount; the group's finished peers' mean from three; the frozen reference's mean, else
// its median; else unknown; a task past its forecast at twice its use) and `forecastNeed` over the group (used + each
// unfinished task's remainder and handoff + the unspent goal review; null when a task is unpriced).
import { describe, expect, it } from "vitest";
import { forecastNeed, peerMeanTokens, taskForecast, type ForecastTask } from "../../src/control/costForecast.js";
import { CONTINUATION_MIN_TOKENS } from "../../src/control/fundedAllowance.js";
import { capRaise } from "../../src/control/usagePause.js";

const M = 1_000_000;
const open = (extra: Partial<ForecastTask> = {}): ForecastTask => ({ finished: false, intentTokens: null, workUsed: 0, useUnknown: false, handoffTokens: 0, ...extra });
/** A finished task; null use is a task whose runs' usage is unknown (nothing of it known). */
const done = (workUsed: number | null): ForecastTask => ({ finished: true, intentTokens: null, workUsed: workUsed ?? 0, useUnknown: workUsed === null, handoffTokens: 0 });

describe("taskForecast (D4)", () => {
  it("a person's amount comes first, over the peers and the reference", () => {
    // mutation: drop the intent branch -> 4M from the peers, red
    expect(taskForecast({ intentTokens: 2 * M, workUsed: 0 }, 4 * M, { tokens: 3 * M, meanTokens: 5 * M })).toEqual({ tokens: 2 * M, source: "intent" });
  });

  it("then the group's finished peers' mean, over the reference", () => {
    // mutation: reference before peers -> 5M "history", red
    expect(taskForecast({ intentTokens: null, workUsed: 0 }, 4 * M, { tokens: 3 * M, meanTokens: 5 * M })).toEqual({ tokens: 4 * M, source: "peers" });
  });

  it("then the reference's mean, else its median; with neither, unknown", () => {
    // mutation: the median even when a mean is frozen -> 3M, red
    expect(taskForecast({ intentTokens: null, workUsed: 0 }, null, { tokens: 3 * M, meanTokens: 5 * M })).toEqual({ tokens: 5 * M, source: "history" });
    // mutation: only the mean (no median fallback) -> null, red
    expect(taskForecast({ intentTokens: null, workUsed: 0 }, null, { tokens: 3 * M })).toEqual({ tokens: 3 * M, source: "history" });
    // mutation: a default figure without a reference -> not null, red
    expect(taskForecast({ intentTokens: null, workUsed: 0 }, null, null)).toBeNull();
  });

  it("a task that has used more than its forecast is forecast at twice its use so far; at or under it, unchanged", () => {
    // mutation: drop the past-forecast rule -> 3M, red
    expect(taskForecast({ intentTokens: null, workUsed: 4 * M }, null, { tokens: 3 * M })).toEqual({ tokens: 8 * M, source: "history" });
    expect(taskForecast({ intentTokens: null, workUsed: 3 * M }, null, { tokens: 3 * M })).toEqual({ tokens: 3 * M, source: "history" });
    // A person's amount is passed the same way: the task has shown it costs more.
    expect(taskForecast({ intentTokens: 2 * M, workUsed: 5 * M }, null, null)).toEqual({ tokens: 10 * M, source: "intent" });
  });
});

describe("peerMeanTokens", () => {
  it("is the mean of at least three finished tasks with known, non-zero use, and none below three", () => {
    // mutation: count unfinished or unknown or zero-use tasks as peers -> a mean from two, red
    expect(peerMeanTokens([done(2 * M), done(4 * M), done(null), done(0), open({ workUsed: 9 * M })])).toBeNull();
    // mutation: FORECAST_MIN_PEERS 4 -> null, red; median instead of mean -> 2M, red
    expect(peerMeanTokens([done(1 * M), done(2 * M), done(6 * M)])).toBe(3 * M);
  });
});

describe("forecastNeed (D4)", () => {
  it("is used + each unfinished task's remainder and handoff + the unspent goal review", () => {
    const need = forecastNeed({
      tasks: [done(3 * M), open({ workUsed: 1 * M, handoffTokens: 100_000 }), open({ handoffTokens: 100_000 })],
      usedTokens: 4 * M, reviewRemainingTokens: 500_000, reference: { tokens: 2 * M, meanTokens: 3 * M },
    });
    // 4M used; task 2: 3M - 1M + 0.1M; task 3: 3M + 0.1M; review 0.5M.
    // mutation: drop the handoff term -> 9.5M, red; drop reviewRemaining -> 9.2M, red; subtract nothing used -> 10.7M, red
    expect(need).toEqual({ tokens: 4 * M + 2.1 * M + 3.1 * M + 500_000, basis: "history" });
  });

  it("a task past its forecast keeps a remainder equal to its use so far", () => {
    // reference 1M, the task used 5M: forecast 10M, remainder 5M; 5M used.
    // mutation: max(0, f - used) without the past rule -> remainder 0, need 5M, red
    expect(forecastNeed({ tasks: [open({ workUsed: 5 * M })], usedTokens: 5 * M, reviewRemainingTokens: 0, reference: { tokens: M } })).toEqual({ tokens: 10 * M, basis: "history" });
  });

  it("is null when any unfinished task has no forecast", () => {
    // mutation: skip an unpriced task -> 2M, red
    expect(forecastNeed({ tasks: [open({ intentTokens: 2 * M }), open()], usedTokens: 0, reviewRemainingTokens: 0, reference: null })).toBeNull();
  });

  it("says what priced it: peers, the history, or only persons' amounts", () => {
    const three = [done(2 * M), done(2 * M), done(2 * M)];
    expect(forecastNeed({ tasks: [...three, open()], usedTokens: 6 * M, reviewRemainingTokens: 0, reference: { tokens: 9 * M } })).toEqual({ tokens: 8 * M, basis: "peers" });
    // mutation: basis "history" whenever a reference exists -> red
    expect(forecastNeed({ tasks: [open({ intentTokens: 2 * M })], usedTokens: 0, reviewRemainingTokens: 0, reference: { tokens: 9 * M } })).toEqual({ tokens: 2 * M, basis: "intent-only" });
    // Before any usage: the allocations plus the tasks' forecasts.
    expect(forecastNeed({ tasks: [open({ handoffTokens: 1 }), open({ handoffTokens: 1 })], usedTokens: 0, reviewRemainingTokens: 3, reference: { tokens: M } })).toEqual({ tokens: 2 * M + 5, basis: "history" });
  });

  it("a use with nothing known takes nothing off the task's forecast", () => {
    expect(forecastNeed({ tasks: [open({ workUsed: 0, useUnknown: true })], usedTokens: M, reviewRemainingTokens: 0, reference: { tokens: 2 * M } })).toEqual({ tokens: 3 * M, basis: "history" });
  });

  // Review M2: the group's `used` already counts the task's known earlier runs, so those come off its forecast even when a
  // later run's usage is unknown; and the past-forecast rule reads the known use.
  it("a partly unknown use takes its known runs off the task's forecast, and the 2x rule reads them", () => {
    // used 1M is the task's own known run; forecast 2M -> remainder 1M; need 2M.
    // mutation: an unknown use subtracts nothing (the pre-review rule) -> 3M, red
    expect(forecastNeed({ tasks: [open({ workUsed: M, useUnknown: true })], usedTokens: M, reviewRemainingTokens: 0, reference: { tokens: 2 * M } })).toEqual({ tokens: 2 * M, basis: "history" });
    // known 3M past a 2M forecast -> forecast 6M, remainder 3M; need 6M.
    // mutation: the 2x rule skipped for an unknown use -> remainder 0, need 3M, red
    expect(forecastNeed({ tasks: [open({ workUsed: 3 * M, useUnknown: true })], usedTokens: 3 * M, reviewRemainingTokens: 0, reference: { tokens: 2 * M } })).toEqual({ tokens: 6 * M, basis: "history" });
    // A finished task with a partly unknown use is no peer.
    // mutation: peers ignore useUnknown -> 2M, red
    expect(peerMeanTokens([done(2 * M), done(2 * M), { ...done(2 * M), useUnknown: true }])).toBeNull();
  });
});

describe("capRaise: the one raise at the group cap (D4)", () => {
  const dims = (tokens: number | null, activeMs = 10) => ({ tokens, activeMs, attempts: 10, sessions: 10 });
  it("only tokens short: the larger of the parked tasks' figure and the forecast", () => {
    // mutation: next from requiredLimit alone -> "6000000", red
    expect(capRaise(dims(4 * M), dims(6 * M), 14 * M)).toEqual({ limit: dims(14 * M), raised: String(14 * M), raiseScope: "group-forecast" });
    // A forecast below what the parked tasks need never lowers it, and is no evidence the group finishes there (review M1):
    // limit 4M, parked tasks need 6M, forecast 5M -> the parked tasks' figure, named as such.
    // mutation: raiseScope from tokens >= forecastLimit (the pre-review rule) -> "group-forecast", red
    expect(capRaise(dims(4 * M), dims(6 * M), 5 * M)).toEqual({ limit: dims(6 * M), raised: String(6 * M), raiseScope: "parked-tasks" });
    // A forecast equal to it sets nothing either.
    expect(capRaise(dims(4 * M), dims(6 * M), 6 * M)).toEqual({ limit: dims(6 * M), raised: String(6 * M), raiseScope: "parked-tasks" });
    // mutation: a raise without a forecast named group-forecast -> red
    expect(capRaise(dims(4 * M), dims(6 * M), null)).toEqual({ limit: dims(6 * M), raised: String(6 * M), raiseScope: "parked-tasks" });
  });

  it("another dimension short keeps the JSON form; its token value takes the max when tokens are limited", () => {
    // Only time is short: tokens 10M is not short, but the forecast says 14M.
    // mutation: leave the token value at max(limit, required) -> tokens 10000000, red
    expect(capRaise(dims(10 * M, 100), dims(8 * M, 200), 14 * M)).toEqual({ limit: dims(14 * M, 200), raised: `'{"tokens":${14 * M},"activeMs":200,"attempts":10,"sessions":10}'`, raiseScope: "group-forecast" });
    // Tokens unlimited: no token value to raise, and no forecast scope.
    expect(capRaise(dims(null, 100), dims(8 * M, 200), 14 * M)).toEqual({ limit: dims(null, 200), raised: `'{"tokens":null,"activeMs":200,"attempts":10,"sessions":10}'`, raiseScope: "parked-tasks" });
  });
});

/**
 * F5: a replay of the tester's `blocker-dogfood-20261217-1` shape -- six tasks whose actual work tokens are the measured
 * ones, limit 4.5M, the frozen reference B1 gave that group (median 1.85M, no mean). Modelled at the level of the cap's
 * inputs, not the driver: two lanes run tasks in plan order, 50k tokens per lane per step; when the next step would pass the
 * limit, the running tasks park and the person takes the suggested raise. The parked tasks' figure is modelled as
 * `used + parked x CONTINUATION_MIN_TOKENS` (the claim's continuation minimum; the real one is jointFunding's); the forecast
 * and the raise are the real forecastNeed and capRaise. Handoff and goal-review allocations are left at 0.
 */
function replay(withForecast: boolean): Array<{ at: number; next: number; peers: boolean }> {
  const costs = [3_562_583, 1_754_734, 12_690_687, 2_727_553, 3_845_188, 3_635_912];
  const tasks = costs.map((cost) => ({ cost, used: 0 }));
  const step = 50_000, lanes = 2, reference = { tokens: 1_850_000 };
  let limit = 4_500_000;
  const raises: Array<{ at: number; next: number; peers: boolean }> = [];
  for (let guard = 0; tasks.some((t) => t.used < t.cost) && guard < 100_000; guard++) {
    const running = tasks.filter((t) => t.used < t.cost).slice(0, lanes);
    const used = tasks.reduce((sum, t) => sum + t.used, 0);
    if (used + running.length * step > limit) {
      const view: ForecastTask[] = tasks.map((t) => ({ finished: t.used >= t.cost, intentTokens: null, workUsed: t.used, useUnknown: false, handoffTokens: 0 }));
      const forecast = withForecast ? forecastNeed({ tasks: view, usedTokens: used, reviewRemainingTokens: 0, reference })?.tokens ?? null : null;
      const required = used + running.length * CONTINUATION_MIN_TOKENS;
      const next = Number(capRaise({ tokens: limit, activeMs: 10, attempts: 10, sessions: 10 }, { tokens: required, activeMs: 10, attempts: 10, sessions: 10 }, forecast).raised);
      raises.push({ at: used, next, peers: peerMeanTokens(view) !== null });
      limit = next;
      continue;
    }
    for (const t of running) t.used = Math.min(t.cost, t.used + step);
  }
  return raises;
}

describe("F5: the tester's six-task group at a 4.5M limit", () => {
  it("warns at confirm: the forecast is above the limit before anything runs", () => {
    const tasks = Array.from({ length: 6 }, () => open());
    // 6 x 1.85M = 11.1M > 4.5M: limit-below-forecast (limitCheck compares the limit with exactly this).
    expect(forecastNeed({ tasks, usedTokens: 0, reviewRemainingTokens: 0, reference: { tokens: 1_850_000 } })!.tokens).toBe(11_100_000);
  });

  it("with the forecast, at most one more raise after the first cap stop once peers have finished; far fewer raises than requiredLimit alone", () => {
    const forecast = replay(true), parkedOnly = replay(false);
    const firstPeers = forecast.findIndex((r) => r.peers);
    // Observed (this model): 3 raises with the forecast, 12 without. The tester raised 3 times by hand, each a guess.
    // mutation: the replay without the forecast (requiredLimit alone) -> 12 raises, red
    expect(forecast.length).toBeLessThanOrEqual(3);
    expect(firstPeers).toBeGreaterThanOrEqual(0);
    expect(forecast.length - 1 - firstPeers).toBeLessThanOrEqual(1);
    expect(parkedOnly.length).toBeGreaterThanOrEqual(10);
    // Every raise is sized at least to the forecast's figure, never below what the parked tasks need.
    for (const r of forecast) expect(r.next).toBeGreaterThan(r.at);
  });
});
