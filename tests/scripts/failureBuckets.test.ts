import { describe, expect, it } from "vitest";

/**
 * Tester #595: a full gate reported 20 red files with no way to tell a load artifact from a product failure, and every
 * round cost a hand re-run of each red against an idle machine. `scripts/failureBuckets.mjs` classifies the failure text
 * and, above a load threshold, marks a file whose only failures were timeouts as `load-suspect`.
 *
 * The bucket never changes the exit status (that is `test-affected`'s own), so what matters here is that the three
 * shapes are told apart, and that an idle machine does NOT get the discount.
 */
const { LOAD_THRESHOLD, classifyFailure, loadFromUptime, summarizeFailures, failureLines } = (await import(
  /* @vite-ignore */ new URL("../../scripts/failureBuckets.mjs", import.meta.url).href
)) as {
  LOAD_THRESHOLD: number;
  classifyFailure: (message: string) => "timeout" | "assertion" | "other";
  loadFromUptime: (text: string) => number | null;
  summarizeFailures: (report: unknown, options?: { load?: number | null }) => {
    files: Array<{ file: string; counts: Record<string, number>; loadSuspect: boolean; failures: Array<{ name: string; bucket: string }> }>;
    totals: Record<string, number>;
    load: number | null;
    loadSuspect: number;
    suspect: boolean;
  };
  failureLines: (summary: unknown) => string[];
};

const file = (name: string, failures: Array<{ fullName: string; message: string }>) => ({
  name,
  status: "failed",
  message: "",
  assertionResults: failures.map((failure) => ({ title: failure.fullName, fullName: failure.fullName, status: "failed", failureMessages: [failure.message] })),
});
const report = (...files: unknown[]) => ({ testResults: files });

describe("a gate's failures are bucketed by kind and by load (#595)", () => {
  it("classifyFailure tells a budget from an assertion from a crash", () => {
    expect(classifyFailure("Error: Test timed out in 20000ms.")).toBe("timeout");
    expect(classifyFailure("the driver did not reach the expected state before the deadline")).toBe("timeout");
    expect(classifyFailure("marker timeout: no marker within 10000")).toBe("timeout");
    expect(classifyFailure("AssertionError: expected 'a' to be 'b'")).toBe("assertion");
    expect(classifyFailure("expected [ 1 ] to deeply equal [ 2 ]")).toBe("assertion");
    expect(classifyFailure("Error: ENOTEMPTY: directory not empty, rmdir '.git'")).toBe("other");
  });

  it("loadFromUptime reads the one-minute average out of uptime's own text", () => {
    expect(loadFromUptime("11:54  up 2 days,  6:15, 17 users, load averages: 36.30 17.70 13.18")).toBe(36.3);
    expect(loadFromUptime("load average: 1.05, 0.98, 0.90")).toBe(1.05);
    expect(loadFromUptime("uptime unavailable")).toBeNull();
  });

  it("above the threshold a timeout-only file is load-suspect; an assertion file is not", () => {
    const summary = summarizeFailures(report(
      file("/r/tests/a.test.ts", [{ fullName: "A times out", message: "Error: Test timed out in 20000ms." }]),
      file("/r/tests/b.test.ts", [{ fullName: "B is wrong", message: "AssertionError: expected 1 to be 2" }]),
      file("/r/tests/c.test.ts", [
        { fullName: "C times out", message: "Error: Test timed out in 5000ms." },
        { fullName: "C is wrong too", message: "AssertionError: expected 1 to be 2" },
      ]),
    ), { load: LOAD_THRESHOLD + 10 });
    expect(summary.totals).toEqual({ timeout: 2, assertion: 2, other: 0 });
    expect(summary.files.map((f) => [f.file, f.loadSuspect])).toEqual([
      ["/r/tests/a.test.ts", true],   // timeout only: the machine's doing
      ["/r/tests/b.test.ts", false],  // an assertion is never a load artifact
      ["/r/tests/c.test.ts", false],  // a mixed file keeps its assertion visible
    ]);
    expect(summary.loadSuspect).toBe(1);
    expect(failureLines(summary).some((line) => line.includes("load-suspect, not a product failure"))).toBe(true);
  });

  it("at or below the threshold the same timeout is a plain failure: an idle machine timing out is a real budget", () => {
    const summary = summarizeFailures(report(file("/r/tests/a.test.ts", [{ fullName: "A times out", message: "Test timed out in 20000ms" }])), { load: 3 });
    expect(summary.files[0].loadSuspect).toBe(false);
    expect(summary.totals.timeout).toBe(1);
    expect(failureLines(summary).some((line) => line.includes("load-suspect"))).toBe(false);
    // The bucket line still reports the load, so the reader can judge without re-running anything.
    expect(failureLines(summary).join("\n")).toContain("load average 3.00");
  });

  it("a green run adds no bucket lines", () => {
    expect(failureLines(summarizeFailures(report(), { load: 40 }))).toEqual([]);
  });
});