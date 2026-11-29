import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Tester #594: `vitest.config.ts` raised the default testTimeout to 20 s after criterion after criterion lost assertions
 * to the 5 s default under load, and `tests/flow/driftLock.test.ts` was the one file the sweep missed — it had pinned 5 s
 * to double as a deadlock probe. The guard (`scripts/scan-explicit-timeouts.mjs`) finds any explicit suite budget below
 * the default so a new one cannot slip back in.
 *
 * Both arms are here on purpose: a scanner that reports nothing on this machine passes the same way whether it works or
 * is blind, so the must-catch fixtures below are synthetic files the scan must flag.
 */
const { scanExplicitTimeouts, SMALL_TIMEOUT_EXEMPTIONS } = (await import(
  /* @vite-ignore */ new URL("../../scripts/scan-explicit-timeouts.mjs", import.meta.url).href
)) as {
  scanExplicitTimeouts: (root: string) => Array<{ path: string; line: number; ms: number }>;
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
  it("flags a describe / it budget below the 20 s default", () => {
    const base = fixture({
      "flow/small.test.ts": `describe("a", { timeout: 5_000 }, () => { it("x", async () => {}); });\n`,
      "flow/smallIt.test.ts": `it("x", { timeout: 2_000 }, async () => {});\n`,
      "flow/deep/smallNested.test.ts": `describe("a", () => {\n  describe("b", { timeout: 1_000 }, () => {});\n});\n`,
    });
    expect(scanExplicitTimeouts(base).map((f) => [f.path, f.ms])).toEqual([
      ["tests/flow/deep/smallNested.test.ts", 1_000],
      ["tests/flow/small.test.ts", 5_000],
      ["tests/flow/smallIt.test.ts", 2_000],
    ]);
  });

  it("must-not-catch: an expect.poll budget, a hook's timeout data, and a budget at or above the default", () => {
    const base = fixture({
      "gate/poll.test.ts": `await expect.poll(async () => 1, { timeout: 2_000 }).toEqual(1);\n`,
      "gate/hook.test.ts": `const HOOK = { timeout: 10 };\nexpect(HOOK).toBeDefined();\n`,
      "gate/large.test.ts": `describe("a", { timeout: 60_000 }, () => {});\ndescribe("b", { timeout: 20_000 }, () => {});\n`,
    });
    expect(scanExplicitTimeouts(base)).toEqual([]);
  });

  it("every exemption names a file that still carries a small timeout, so a stale exemption shows", () => {
    // Run against the real tree: an exemption for a file that no longer pins a budget is a stale exemption.
    const real = scanExplicitTimeouts(join(import.meta.dirname, "..", ".."));
    for (const path of SMALL_TIMEOUT_EXEMPTIONS.keys()) {
      expect(real.map((f) => f.path), `exemption ${path} names no small timeout any more`).toContain(path);
    }
  });
});