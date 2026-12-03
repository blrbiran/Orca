import { applyLoadScaledTestTimeout, type ScaledBudget } from "../helpers/loadScale.js";

/**
 * The default test timeout stretches with the load, read when each test file starts (session c9926f89, 2026-12-03).
 * Why: tests/helpers/loadScale.ts, applyLoadScaledTestTimeout. vitest reads a test's timeout when it collects the test,
 * after the setup files ran, and resets vi.setConfig after each file.
 *
 * What this file's tests were given is recorded for tests/helpers/loadScale.test.ts, which compares a test's own timeout
 * against it (that test file must not apply the scaling itself, or it could not tell this setup file never ran).
 */
(globalThis as { __orcaLoadScaledTestTimeout?: ScaledBudget }).__orcaLoadScaledTestTimeout = applyLoadScaledTestTimeout();
