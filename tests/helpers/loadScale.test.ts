// Session c9926f89 (2026-12-03): load-scaled wait budgets. allowanceHeldSettlement went red in three gates at load
// 160-230 on 10 cpus and green 3/3 at load 6-13 -- its waits ran out, nothing was wrong. A wait's budget now stretches
// with the load, but it must never shrink (an idle slow-down still fails where it did) and never grow past the cap (a
// real hang still fails, bounded), and a wait that runs out must still be a red that reads as a timeout.
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOAD_SCALE_CAP, loadFactor, loadScaledMs } from "./loadScale.js";
import { until } from "../control/fixtures/ccloopWorld.js";

const { classifyFailure } = (await import(/* @vite-ignore */ new URL("../../scripts/failureBuckets.mjs", import.meta.url).href)) as { classifyFailure: (text: string) => string };

const stubLoad = (load: number, cpus: number) => {
  vi.spyOn(os, "loadavg").mockReturnValue([load, load, load]);
  vi.spyOn(os, "availableParallelism").mockReturnValue(cpus);
};

describe("load-scaled wait budgets", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("never shortens a budget, follows load per cpu, and stops at the cap", () => {
    // mutation: drop the floor -> 0.63 at the idle reading the file was green 3/3 at, red.
    expect(loadFactor({ load: 6.3, cpus: 10 })).toBe(1);
    // mutation: a constant factor (or load alone, not per cpu) -> not 3, red.
    expect(loadFactor({ load: 30, cpus: 10 })).toBe(3);
    // mutation: drop the cap -> 23 at the load the gates went red at, red.
    expect(LOAD_SCALE_CAP).toBe(4);
    expect(loadFactor({ load: 230, cpus: 10 })).toBe(LOAD_SCALE_CAP);
    expect(loadFactor({ load: 5, cpus: 0 })).toBe(1);
    stubLoad(25, 10);
    expect(loadScaledMs(30_000)).toBe(75_000);
  });

  it("the real-ccloop world's until waits longer under load, so a slow machine is not a red", async () => {
    // load 20 on 10 cpus: factor 2. Holds after 300 ms, beyond the written 200 ms, inside the stretched 400 ms.
    // mutation: until ignores the load (deadline = ms) -> it throws at ~200 ms, red.
    stubLoad(20, 10);
    const started = Date.now();
    await until(() => Date.now() - started >= 300, 200, "a slow but moving world", 10);
  });

  it("a predicate that never holds still throws, within the capped budget, as a timeout", async () => {
    // load 1000 on 10 cpus: ratio 100, capped at 4 -> 200 ms for a written 50 ms.
    // mutation: drop the cap -> 5,000 ms, the elapsed bound below goes red.
    stubLoad(1000, 10);
    const started = Date.now();
    const error = await until(() => false, 50, "a stuck world", 5).then(() => new Error("resolved"), (caught: unknown) => caught as Error);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(200);
    expect(elapsed).toBeLessThan(2_000);
    expect(error.message).toMatch(/^timed out waiting for a stuck world before the deadline: waited \d+ ms over \d+ polls, budget 200 ms = 50 ms x 4\.00 \(load 1000\.00 \/ 10 cpus, cap 4\)$/);
    // mutation: the old "timed out waiting for X" alone -> "other", and the gate never marks it load-suspect, red.
    expect(classifyFailure(error.message)).toBe("timeout");
  });
});
