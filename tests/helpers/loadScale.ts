/**
 * Load-scaled wall-clock budgets for test waits (session c9926f89, 2026-12-03).
 *
 * A test's wait budget (`until(..., 20_000)`, `waitForDriver({ deadlineMs })`, a criterion's own timeout) measures the
 * machine as well as the product. tests/control/allowanceHeldSettlement.test.ts went red in three consecutive gates at
 * load average 160-230 (on 10 cpus) and was green 3/3 at load 6-13, each run 17-25 s for its 2 tests (controller
 * reading, 2026-12-03 07:48): the waits ran out, nothing was wrong.
 *
 * The design: one multiplier, `load average (1 min) / cpu count`, floored at 1 and capped at LOAD_SCALE_CAP, read when a
 * budget is taken. Why each part:
 *   - floor 1: an idle (or merely busy) machine keeps exactly the budget the test wrote, so a slow-down of the product
 *     still fails where it always did. Scaling never shortens a budget.
 *   - cap: a real hang must still fail, bounded -- at most LOAD_SCALE_CAP times the written budget, whatever the load.
 *   - read at the wait, not once per process: the load a gate puts on the machine changes over its run.
 * Nothing here turns a red into a green: a wait that runs out still throws, and its message names the base budget, the
 * factor and the load it was taken at, so a reader can tell "slow under load" from "stuck". A wrong value is untouched --
 * an assertion fails at once, it never waits on a budget. The gate's own reruns stay as Rule 18 has them (labelled, never
 * folded into the gate's verdict); this only makes the first run's budgets fit the machine it ran on.
 *
 * LOAD_SCALE_CAP = 4 is a chosen bound, not a measured sufficiency: at load 230 on 10 cpus the raw ratio is 23, and no
 * run was measured at that load with a 4x budget. It keeps a hang inside 4x its written budget (a 30 s criterion: 120 s).
 */
import os from "node:os";
import { vi } from "vitest";

/** The most a load can stretch a budget: a hang still fails within this many times the written budget. */
export const LOAD_SCALE_CAP = 4;

export interface LoadReading { load: number; cpus: number }

/** The machine's 1-minute load average and cpu count, read now. */
export const readLoad = (): LoadReading => ({ load: os.loadavg()[0] ?? 0, cpus: os.availableParallelism() });

/** load / cpus, never below 1 (idle keeps the written budget) and never above LOAD_SCALE_CAP (a hang stays bounded). */
export function loadFactor({ load, cpus }: LoadReading): number {
  const ratio = cpus > 0 ? load / cpus : 1;
  return Math.min(LOAD_SCALE_CAP, Math.max(1, ratio));
}

export interface ScaledBudget { baseMs: number; ms: number; factor: number; reading: LoadReading }

/** `baseMs` stretched by the load read now. */
export function scaledBudget(baseMs: number, reading: LoadReading = readLoad()): ScaledBudget {
  const factor = loadFactor(reading);
  return { baseMs, ms: Math.round(baseMs * factor), factor, reading };
}

/** `baseMs` stretched by the load read now, as a plain number (a criterion's own timeout). */
export const loadScaledMs = (baseMs: number): number => scaledBudget(baseMs).ms;

/** "budget 80000 ms = 20000 ms x 4.00 (load 230.10 / 10 cpus, cap 4)": what a timeout message says it was given. */
export const describeBudget = (budget: ScaledBudget): string =>
  `budget ${budget.ms} ms = ${budget.baseMs} ms x ${budget.factor.toFixed(2)} (load ${budget.reading.load.toFixed(2)} / ${budget.reading.cpus} cpus, cap ${LOAD_SCALE_CAP})`;

/**
 * Polls `predicate` until it holds. `ms` is the budget written for an idle machine; it is stretched by the load read at
 * the start of the wait (never shortened, at most LOAD_SCALE_CAP times), so a gate under heavy load does not go red on a
 * wait that only ran out, while a predicate that never holds still throws within the cap. The message names the time
 * waited, the polls and the budget with its load, and keeps "before the deadline" so scripts/failureBuckets.mjs files it
 * as a timeout. It lives here, not in tests/control/fixtures/ccloopWorld.ts (which re-exports it), so a test that does
 * not run the real ccloop can use it without importing that world -- an import scripts/test-affected.mjs reads as "runs
 * the real ccloop" and defers.
 */
export async function until(predicate: () => boolean, ms: number, what: string, poll = 100): Promise<void> {
  const budget = scaledBudget(ms);
  const started = Date.now();
  const deadline = started + budget.ms;
  let polls = 0;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what} before the deadline: waited ${Date.now() - started} ms over ${polls} polls, ${describeBudget(budget)}`);
    await new Promise((resolve) => setTimeout(resolve, poll));
    polls += 1;
  }
}

/** vitest.config.ts's testTimeout: the default a test gets on an idle machine. */
export const DEFAULT_TEST_TIMEOUT_MS = 20_000;

/**
 * Sets the running file's default test timeout to DEFAULT_TEST_TIMEOUT_MS stretched by the load, and returns the budget
 * it set (tests/setup/loadScaledTimeout.ts calls it as each file starts). Why: the config's 20 s is fixed while the waits
 * inside a criterion (DRIVER_WAIT_MS = 20 s, until) stretch up to LOAD_SCALE_CAP times, so a criterion relying on the
 * default ran out of test time before its own wait did, and the gate showed vitest's bare "Test timed out in 20000ms"
 * instead of the wait's message naming what it waited for, for how long and at what load. The same factor keeps the
 * relation the config chose at idle, keeps exactly 20 s on an idle machine, and still bounds a hang. A test's own literal
 * timeout does not pass through here: the files whose waits stretch wrap theirs in loadScaledMs (loadScale.test.ts scans).
 */
export function applyLoadScaledTestTimeout(reading?: LoadReading): ScaledBudget {
  const budget = scaledBudget(DEFAULT_TEST_TIMEOUT_MS, reading);
  vi.setConfig({ testTimeout: budget.ms });
  return budget;
}
