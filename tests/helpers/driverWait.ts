/**
 * Tester #595: the one "round the driver until a predicate holds" helper. It was copied into 19 test files in five
 * variants (20 s or 30 s, round-then-sleep or sleep-then-round, two driver types) whose timeout said only "the driver
 * did not reach the expected state before the deadline" -- not how long it waited, how many rounds it ran, or for what.
 *
 * The budget is wall-clock, not rounds: the driver's background work (a reconciliation, an acceptance run, a merge
 * check) progresses in real time between rounds (execution driver deviation, Task 6 fix round 1, m3), so a budget
 * measures the machine as well as the product. Source of the numbers: the copies' own budgets, kept as they were.
 * Idle reading (tester #595, Orca `e2ea22b8`, `npx vitest run tests/control/driverReconcileN.test.ts`): 5/5 green in
 * 33.60 s, the slowest criterion (N2) 9,675 ms -- about half of DRIVER_WAIT_MS. The same file lost 4 criteria in a full
 * gate at load 36.30, which is why the timeout now says what it waited, so a reader can tell "slow" from "stuck".
 * The message keeps "before the deadline": scripts/failureBuckets.mjs files it as a timeout by those words.
 * Session c9926f89 (2026-12-03): the budget is stretched by the load read at the start of the wait (./loadScale.ts --
 * never shortened, at most LOAD_SCALE_CAP times), and the message names the budget it was given and the load.
 */
import { describeBudget, scaledBudget } from "./loadScale.js";

/** The default budget of a driver wait: 20 s. */
export const DRIVER_WAIT_MS = 20_000;
/** The budget of the files whose criteria run a whole acceptance (a check command, a landing) per wait: 30 s. */
export const ACCEPTANCE_DRIVER_WAIT_MS = 30_000;
/** How long the helper sleeps between rounds. */
export const DRIVER_WAIT_TICK_MS = 50;

/** Anything with the driver's `round` (the execution driver, or a harness's wrapper around it). */
export interface RoundDriver { round(): Promise<unknown> }
/**
 * `round-first`: a round, then (if the predicate still fails) a sleep -- for state a round itself moves.
 * `sleep-first`: a sleep, then a round -- for background work that needs wall-clock time before a round can see it.
 */
export type DriverWaitOrder = "round-first" | "sleep-first";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A predicate's own source, one line, as the "for <what>" of a timeout when the caller names nothing. */
const describe = (predicate: () => boolean): string => predicate.toString().replace(/\s+/g, " ").trim();

/**
 * Rounds `driver` until `predicate` holds, or throws naming the time waited, the rounds run, what it waited for and the
 * budget (`deadlineMs` stretched by the load, ./loadScale.ts).
 */
export async function waitForDriver(driver: RoundDriver, predicate: () => boolean, options: { deadlineMs: number; order: DriverWaitOrder; what?: string }): Promise<void> {
  const budget = scaledBudget(options.deadlineMs);
  const started = Date.now();
  const deadline = started + budget.ms;
  let rounds = 0;
  while (!predicate() && Date.now() < deadline) {
    if (options.order === "sleep-first") {
      await sleep(DRIVER_WAIT_TICK_MS);
      await driver.round(); rounds += 1;
    } else {
      await driver.round(); rounds += 1;
      if (!predicate()) await sleep(DRIVER_WAIT_TICK_MS);
    }
  }
  if (!predicate()) {
    throw new Error(`the driver did not reach the expected state before the deadline: waited ${Date.now() - started} ms over ${rounds} rounds for ${options.what ?? describe(predicate)}; ${describeBudget(budget)}`);
  }
}

/**
 * A file's `untilDeadline(driver, predicate, deadlineMs?, what?)`, with the file's own budget and order as defaults --
 * the shape every copy had, so call sites stay as they were.
 */
export function driverWait(defaults: { deadlineMs: number; order: DriverWaitOrder }) {
  return (driver: RoundDriver, predicate: () => boolean, deadlineMs: number = defaults.deadlineMs, what?: string): Promise<void> =>
    waitForDriver(driver, predicate, { deadlineMs, order: defaults.order, ...(what === undefined ? {} : { what }) });
}
