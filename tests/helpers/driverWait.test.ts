// Tester #595: the shared driver wait. Its timeout must say how long it waited, how many rounds it ran and what for --
// the copies it replaced said none of that -- and still read as a timeout to the gate's failure buckets.
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRIVER_WAIT_TICK_MS, driverWait, waitForDriver } from "./driverWait.js";

const { classifyFailure } = (await import(/* @vite-ignore */ new URL("../../scripts/failureBuckets.mjs", import.meta.url).href)) as { classifyFailure: (text: string) => string };

/** A driver that counts its rounds and logs them beside the predicate's checks. */
function fakeDriver(log: string[] = []) {
  const driver = { rounds: 0, async round() { driver.rounds += 1; log.push("round"); } };
  return driver;
}

describe("the shared driver wait (#595)", () => {
  it("a missed deadline names the time waited, the rounds run and the predicate, and buckets as a timeout", async () => {
    const driver = fakeDriver();
    const error = await waitForDriver(driver, () => driver.rounds > 999999, { deadlineMs: 120, order: "round-first" }).then(() => new Error("resolved"), (caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(Error);
    const match = /^the driver did not reach the expected state before the deadline: waited (\d+) ms over (\d+) rounds for (.*); budget (\d+) ms = 120 ms x [\d.]+ \(load [\d.]+ \/ \d+ cpus, cap \d+\)$/.exec(error.message);
    // mutation: the old bare message -> null, red.
    expect(match, error.message).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(120);
    // The time waited is at least the budget it names (load-stretched, never below the written 120 ms).
    expect(Number(match![1])).toBeGreaterThanOrEqual(Number(match![4]));
    expect(Number(match![4])).toBeGreaterThanOrEqual(120);
    // mutation: never count rounds -> "0 rounds", red.
    expect(Number(match![2])).toBe(driver.rounds);
    expect(driver.rounds).toBeGreaterThan(0);
    expect(match![3]).toBe("() => driver.rounds > 999999");
    expect(classifyFailure(error.message)).toBe("timeout");
    const named = await waitForDriver(driver, () => false, { deadlineMs: 0, order: "sleep-first", what: "the landing" }).then(() => new Error("resolved"), (caught: unknown) => caught as Error);
    expect(named.message).toMatch(/over 0 rounds for the landing; budget 0 ms = 0 ms x /);
  });

  it("returns as soon as the predicate holds; round-first rounds at once, sleep-first sleeps a tick before its round", async () => {
    // The checks differ by order: round-first re-checks after its round before sleeping, sleep-first does not.
    for (const [order, expected] of [
      ["round-first", ["check", "round", "check", "check", "check"]],
      ["sleep-first", ["check", "round", "check", "check"]],
    ] as const) {
      const log: string[] = [];
      const driver = fakeDriver(log);
      vi.useFakeTimers();
      try {
        let done = false;
        const waiting = waitForDriver(driver, () => { log.push("check"); return driver.rounds >= 1; }, { deadlineMs: 5_000, order }).then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(0);
        // mutation: swap the two orders -> round-first has not rounded yet here (and sleep-first has), red.
        expect([order, driver.rounds, done]).toEqual(order === "round-first" ? [order, 1, true] : [order, 0, false]);
        await vi.advanceTimersByTimeAsync(DRIVER_WAIT_TICK_MS);
        await waiting;
        expect(log, order).toEqual(expected);
      } finally { vi.useRealTimers(); }
    }
  });

  it("a file's untilDeadline keeps its own budget, and a call may still pass its own", async () => {
    const driver = fakeDriver();
    const untilDeadline = driverWait({ deadlineMs: 80, order: "round-first" });
    // mutation: ignore the file's default budget (use DRIVER_WAIT_MS) -> this waits 20 s and the test times out, red.
    await expect(untilDeadline(driver, () => false)).rejects.toThrow(/waited \d+ ms/);
    const started = Date.now();
    await expect(untilDeadline(driver, () => false, 10)).rejects.toThrow(/before the deadline/);
    expect(Date.now() - started).toBeLessThan(80);
  });

  describe("under load (session c9926f89)", () => {
    afterEach(() => { vi.restoreAllMocks(); });
    it("stretches the budget by the load read at the wait, so a slow machine is not a red, and names it", async () => {
      // load 20 on 10 cpus: factor 2. A predicate that holds after 150 ms passes a written 100 ms budget only stretched.
      // mutation: waitForDriver ignores the load (deadline = deadlineMs) -> it throws at ~100 ms, red.
      vi.spyOn(os, "loadavg").mockReturnValue([20, 20, 20]);
      vi.spyOn(os, "availableParallelism").mockReturnValue(10);
      const driver = fakeDriver();
      const started = Date.now();
      await waitForDriver(driver, () => Date.now() - started >= 150, { deadlineMs: 100, order: "round-first" });
      const missed = await waitForDriver(driver, () => false, { deadlineMs: 30, order: "round-first" }).then(() => new Error("resolved"), (caught: unknown) => caught as Error);
      expect(missed.message).toMatch(/; budget 60 ms = 30 ms x 2\.00 \(load 20\.00 \/ 10 cpus, cap 4\)$/);
    });
  });
});
