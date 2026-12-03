import { vi } from "vitest";
import { scaledBudget, type ScaledBudget } from "../helpers/loadScale.js";

/**
 * The default test timeout stretches with the load, read when each test file starts (session c9926f89, 2026-12-03).
 *
 * vitest.config.ts's testTimeout (20 s) is fixed, while the waits inside a criterion (tests/helpers/driverWait.ts's
 * DRIVER_WAIT_MS = 20 s, tests/helpers/loadScale.ts's until) stretch with the load, up to LOAD_SCALE_CAP times. A
 * criterion relying on the default therefore ran out of test time before its own wait did: the gate then showed vitest's
 * bare "Test timed out in 20000ms" instead of the wait's message naming what it waited for, for how long and at what load.
 * Scaling the default by the same factor keeps the relation the config chose at idle (test time >= one wait), keeps
 * exactly 20 s on an idle machine (the factor is never below 1), and still bounds a hang (never above the cap).
 * A test's own literal timeout does not pass through here: the files whose waits stretch wrap theirs in loadScaledMs
 * (tests/helpers/loadScale.test.ts scans for a bare one).
 *
 * vitest reads the timeout when it collects a test, after the setup files ran, and resets vi.setConfig after each file.
 */
export const DEFAULT_TEST_TIMEOUT_MS = 20_000;

/** Sets this file's default test timeout from the load read now, and returns the budget it set. */
export function applyLoadScaledTestTimeout(reading?: Parameters<typeof scaledBudget>[1]): ScaledBudget {
  const budget = scaledBudget(DEFAULT_TEST_TIMEOUT_MS, reading);
  vi.setConfig({ testTimeout: budget.ms });
  return budget;
}

/** What this file's tests were given: tests/helpers/loadScale.test.ts compares a test's own timeout against it. */
(globalThis as { __orcaLoadScaledTestTimeout?: ScaledBudget }).__orcaLoadScaledTestTimeout = applyLoadScaledTestTimeout();
