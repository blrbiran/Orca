// Session c9926f89 (2026-12-03): load-scaled wait budgets. allowanceHeldSettlement went red in three gates at load
// 160-230 on 10 cpus and green 3/3 at load 6-13 -- its waits ran out, nothing was wrong. A wait's budget now stretches
// with the load, but it must never shrink (an idle slow-down still fails where it did) and never grow past the cap (a
// real hang still fails, bounded), and a wait that runs out must still be a red that reads as a timeout.
import { readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyLoadScaledTestTimeout, DEFAULT_TEST_TIMEOUT_MS, LOAD_SCALE_CAP, loadFactor, loadScaledMs, until, type ScaledBudget } from "./loadScale.js";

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

  // Session c9926f89, second round: a criterion's own test time must stretch as its waits do, or vitest's bare "Test timed
  // out in 90000ms" fails first and the wait's message (what, how long, at what load) is never seen.
  // tests/control/driverPostMergeRecord.test.ts went red that way at load ~20: a 40 s wait inside a fixed 90 s criterion.
  it("the default test timeout of this very test is the load-scaled one the setup file set when this file started", ({ task }) => {
    const set = (globalThis as { __orcaLoadScaledTestTimeout?: ScaledBudget }).__orcaLoadScaledTestTimeout;
    // mutation: drop tests/setup/loadScaledTimeout.ts from vitest.config.ts's setupFiles -> undefined, red.
    expect(set, "tests/setup/loadScaledTimeout.ts did not run").toBeDefined();
    expect(set!.baseMs).toBe(DEFAULT_TEST_TIMEOUT_MS);
    expect(task.timeout).toBe(set!.ms);
  });

  it("the setup stretches the default test timeout by the load and caps it", () => {
    const config = (globalThis as { __vitest_worker__?: { config: { testTimeout: number } } }).__vitest_worker__!.config;
    const before = config.testTimeout;
    try {
      // mutation: the setup computes the budget but never calls vi.setConfig -> testTimeout stays as it was, red.
      expect(applyLoadScaledTestTimeout({ load: 30, cpus: 10 }).ms).toBe(60_000);
      expect(config.testTimeout).toBe(60_000);
      expect(applyLoadScaledTestTimeout({ load: 230, cpus: 10 }).ms).toBe(DEFAULT_TEST_TIMEOUT_MS * LOAD_SCALE_CAP);
      expect(applyLoadScaledTestTimeout({ load: 2, cpus: 10 }).ms).toBe(DEFAULT_TEST_TIMEOUT_MS);
    } finally { vi.setConfig({ testTimeout: before }); }
  });

  it("no test file whose waits stretch keeps a bare test timeout or a wait of its own that does not", () => {
    const testsRoot = fileURLToPath(new URL("..", import.meta.url));
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : [path];
    });
    // A file "whose waits stretch": it imports the load-scaled waits, or a ccloop world built on them.
    const scaled = /^import [^;]* from ["'][./]+[^"']*(?:helpers\/driverWait|helpers\/loadScale|fixtures\/ccloopWorld|fixtures\/flowCcloopWorld)\.js["'];$/m;
    const offenders: string[] = [];
    for (const file of walk(testsRoot).filter((path) => path.endsWith(".test.ts")).sort()) {
      const source = readFileSync(file, "utf8");
      const name = relative(testsRoot, file);
      if (name === "helpers/loadScale.test.ts") continue; // this scan names the copies it looks for
      // The copies this replaced: their timeouts named neither the time waited nor the load, and their budgets never
      // stretched. Any file may not keep one, whatever it imports.
      // mutation: restore groupAcceptanceGuards.test.ts's own waitFor -> listed, red.
      for (const copy of ["timed out waiting for ${what}`)", "the driver did not reach the expected state in time"]) {
        if (source.includes(copy)) offenders.push(`${name}: a local wait copy (${copy})`);
      }
      if (!scaled.test(source)) continue;
      // mutation: put driverPostMergeRecord.test.ts's { timeout: 90_000 } back -> listed, red.
      // Handoff §4.0 item 5 (2026-12-03): `},30000);` and ` },75_000);` (no space after the comma) escaped this scan.
      // mutation: put tokenPolicyRuntime.test.ts's },75_000); back -> listed, red.
      for (const match of source.matchAll(/\{ timeout: [\d_]+ \}|^\s*\},\s*[\d_]+\);$/gm)) offenders.push(`${name}: a fixed test timeout ${match[0].trim()}`);
      // A polling loop's own deadline is a wait too (groupAcceptanceGuards' and chain/cli's 60 s loops escaped the scan).
      // mutation: put groupAcceptanceGuards.test.ts's Date.now() + 60_000 back -> listed, red.
      for (const match of source.matchAll(/\b(?:deadline|waitUntil)\s*=\s*Date\.now\(\)\s*\+\s*[\d_]+\b/g)) offenders.push(`${name}: a fixed wait deadline ${match[0]}`);
    }
    expect(offenders).toEqual([]);
  });
});
