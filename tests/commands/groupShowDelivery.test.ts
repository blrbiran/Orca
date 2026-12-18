import { describe, expect, it } from "vitest";
import { acceptanceLines, deliveryLines } from "../../src/commands/domains/verbs.js";

it("names a failed test-change scan without presenting it as a flaky test (#565)", () => {
  const failed = { tip: "a".repeat(40), result: "failed", commands: [], testChanges: {
    paths: [], weakeningSignals: [], digest: "", error: "test-change-scan-failed: base revision is missing",
  } };
  for (const lines of [
    acceptanceLines("g1", failed),
    deliveryLines("g1", { ...failed, commit: "b".repeat(40) }, undefined),
  ]) {
    const text = lines.join("\n");
    expect(text).toContain("test-change-scan-failed: base revision is missing");
    // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): `orca doctor` is the server's first answer
    // (groupProblems; tests/commands/groupProblemSingleSource.test.ts); the section says what to do in words.
    expect(text).toContain("inspect the repository before rechecking");
    expect(text).not.toMatch(/flaky|exited \?/);
  }
});

// Delivery tail spec D3/D5 (#333, #336): `group show` says a delivery backing off (when, why, what tries now) and the
// acceptance on the delivered commit, with what answers a red one.
describe("group show's delivery lines", () => {
  // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): the bound approval command is the server's
  // groupProblem (asserted on a real delivery in tests/control/deliveredAcceptance.test.ts); the section names the commit.
  it("names the delivered commit the approval is for, not the group's tip (#721)", () => {
    const commit = "b".repeat(64), digest = "d".repeat(64);
    const record = { tip: "a".repeat(64), commit, result: "test-change-pending", commands: [],
      testChanges: { paths: ["tests/a.test.ts"], weakeningSignals: [], digest } };
    const lines = deliveryLines("g1", { ...record, problem: "test-change-pending" }, undefined);
    expect(lines).toContain(`delivered acceptance: test-change-pending on ${commit.slice(0, 12)} (delivered tip ${"a".repeat(12)}) (approve these exact delivered test paths, or restore them)`);
    expect(lines.join("\n")).not.toMatch(/^(problem|next): /m);
  });

  it("does not offer approval for a delivered record the panel no longer calls current (#721)", () => {
    const lines = deliveryLines("g1", { tip: "a".repeat(40), commit: "b".repeat(40), result: "test-change-pending", commands: [],
      testChanges: { paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64) } }, undefined);
    expect(lines.join("\n")).not.toContain("accept-test-changes");
  });

  it("names a backoff with the next retry, the failure and the integrate command", () => {
    // mutation: drop the backoff line -> [], red
    expect(deliveryLines("g1", undefined, { retryAfter: Date.UTC(2026, 10, 17, 4, 0, 0), transient: 2, transientReason: "ssh timed out" }))
      .toEqual(["integration: retrying after 2026-11-17T04:00:00.000Z (failure 2 in a row: ssh timed out); orca group integrate g1 tries at the next round"]);
    expect(deliveryLines("g1", undefined, {})).toEqual([]);
  });

  // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): a red one's problem and its recheck/waive
  // are the server's groupProblems (groupProblemSingleSource.test.ts); the section is the record's facts.
  it("says a delivered acceptance's result, and a red one's output tail", () => {
    const red = { tip: "a".repeat(40), commit: "b".repeat(40), result: "failed", commands: [{ command: "npm test", exit: "1", ms: 9 }], tail: "x\nnot ok 3", problem: "delivered-acceptance-failed:npm test" };
    expect(deliveryLines("g1", red, undefined)).toEqual([
      `delivered acceptance: failed on bbbbbbbbbbbb (delivered tip aaaaaaaaaaaa)`, "  x | not ok 3",
    ]);
    // An earlier delivery's red record is no current problem (the server names none): it says so.
    expect(deliveryLines("g1", { ...red, problem: undefined }, undefined)[0]).toBe("delivered acceptance: failed on bbbbbbbbbbbb (delivered tip aaaaaaaaaaaa) (not the current delivery's)");
    expect(deliveryLines("g1", { ...red, result: "not-needed", why: "same-tree", commands: [] }, undefined)).toEqual(["delivered acceptance: not needed (same-tree)"]);
    expect(deliveryLines("g1", { ...red, result: "passed" }, undefined)).toEqual(["delivered acceptance: passed on bbbbbbbbbbbb (delivered tip aaaaaaaaaaaa)"]);
  });
});
