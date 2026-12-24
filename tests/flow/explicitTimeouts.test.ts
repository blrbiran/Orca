import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Tester #594: `vitest.config.ts` raised the default testTimeout to 20 s after criterion after criterion lost assertions
 * to the 5 s default under load, and `tests/flow/driftLock.test.ts` was the one file the sweep missed — it had pinned 5 s
 * to double as a deadlock probe. The guard (`scripts/scan-explicit-timeouts.mjs`) finds any explicit suite budget below
 * the default so a new one cannot slip back in, and (2026-12-25) any budget written as a bare number: only loadScaledMs(N)
 * stretches with the load, and a 30 s literal went red four times in one gate at load ~40.
 *
 * Both arms are here on purpose: a scanner that reports nothing on this machine passes the same way whether it works or
 * is blind, so the must-catch fixtures below are synthetic files the scan must flag.
 */
const { scanExplicitTimeouts, SMALL_TIMEOUT_EXEMPTIONS } = (await import(
  /* @vite-ignore */ new URL("../../scripts/scan-explicit-timeouts.mjs", import.meta.url).href
)) as {
  scanExplicitTimeouts: (root: string) => Array<{ path: string; line: number; ms: number; why: "bare" | "small" }>;
  SMALL_TIMEOUT_EXEMPTIONS: Map<string, string>;
};

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/** A fresh root per criterion: a shared one made the must-not-catch arm read the must-catch arm's fixtures. */
function fixture(files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), "orca-timeouts-"));
  roots.push(base);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(base, "tests", name, ".."), { recursive: true });
    writeFileSync(join(base, "tests", name), text);
  }
  return base;
}

describe("the explicit-timeout guard (#594)", () => {
  it("flags a budget below the 20 s default, wherever a vitest call takes one, also when it stretches with the load", () => {
    const base = fixture({
      "flow/deep/nested.test.ts": `describe("a", () => {\n  describe("b", { timeout: loadScaledMs(1_000) }, () => {});\n});\n`,
      "flow/last.test.ts": `it("x", async () => {}, loadScaledMs(15_000));\n`,
      "flow/suite.test.ts": `describe("a", { timeout: 5_000 }, () => { it("x", async () => {}); });\n`,
    });
    // mutation: judge() answers null for a loadScaledMs call -> the first two are missed, red.
    expect(scanExplicitTimeouts(base).map((f) => [f.path, f.ms, f.why])).toEqual([
      ["tests/flow/deep/nested.test.ts", 1_000, "small"],
      ["tests/flow/last.test.ts", 15_000, "small"],
      ["tests/flow/suite.test.ts", 5_000, "bare"],
    ]);
  });

  it("flags a bare number of any size: a test's last argument, an options object, each(), a hook", () => {
    const base = fixture({
      "a.test.ts": `it("x", async () => {}, 30_000);\n`,
      "b.test.ts": `it("x", { timeout: 90_000 }, async () => {});\n`,
      "c.test.ts": `it.each([1, 2])("x %s", async () => {\n},60000);\n`,
      "d.test.ts": `beforeAll(async () => {}, 120_000);\n`,
    });
    // mutation: budgetsOf() drops the last-argument form -> a, c and d are missed, red.
    expect(scanExplicitTimeouts(base).map((f) => [f.path, f.ms, f.why])).toEqual([
      ["tests/a.test.ts", 30_000, "bare"], ["tests/b.test.ts", 90_000, "bare"], ["tests/c.test.ts", 60_000, "bare"], ["tests/d.test.ts", 120_000, "bare"],
    ]);
  });

  it("must-not-catch: an expect.poll budget, a hook's timeout data, a number in a string, and a stretched budget at or above the default", () => {
    const base = fixture({
      "gate/poll.test.ts": `await expect.poll(async () => 1, { timeout: 2_000 }).toEqual(1);\n`,
      "gate/hook.test.ts": `const HOOK = { timeout: 10 };\nexpect(HOOK).toBeDefined();\nsetTimeout(() => {}, 500);\n`,
      "gate/text.test.ts": 'const source = `it("x", () => {}, 5_000);`;\n',
      "gate/large.test.ts": `describe("a", { timeout: loadScaledMs(60_000) }, () => {});\nit("b", () => {}, loadScaledMs(20_000));\n`,
    });
    expect(scanExplicitTimeouts(base)).toEqual([]);
  });

  it("no test of this repository keeps one, and every exemption still names a file that does", () => {
    const real = scanExplicitTimeouts(join(import.meta.dirname, "..", ".."));
    // mutation: put gateCheck.test.ts's `}, 30_000);` back -> listed, red.
    expect(real.filter((f) => !SMALL_TIMEOUT_EXEMPTIONS.has(f.path)).map((f) => `${f.path}:${f.line} ${f.ms} ${f.why}`)).toEqual([]);
    for (const path of SMALL_TIMEOUT_EXEMPTIONS.keys()) {
      expect(real.map((f) => f.path), `exemption ${path} names no small timeout any more`).toContain(path);
    }
  });
});