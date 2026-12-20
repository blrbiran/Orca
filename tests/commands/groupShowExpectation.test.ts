// Tester follow-up G spec §2.2-§2.5 (plan Part B, O6): `orca group show` names, for an expectation-model group, a person's
// expectation (no estimate), a hard cap, a task waiting for a decision (with its ratio and the decide-usage command) and a
// task at the group cap (with the set-limit command and the codex overshoot note). A task without a budget state adds no
// line.
import { describe, expect, it } from "vitest";
import { budgetStateLines, expectationLines } from "../../src/commands/domains/verbs.js";

const NONE = { hardCapTokens: null, usagePause: null, usageStopped: null, groupCapStop: null };

describe("group show's budget lines (spec §2.2-§2.5)", () => {
  it("names the expectation, the ratio and the decision command", () => {
    expect(expectationLines({ workItems: [{ taskId: "a", lineageRunIds: ["r"], expected: { tokens: 1_000_000, source: "intent", estimateId: null, stale: false, usedTokens: 3_200_000 } }] }))
      .toEqual(["task a: used 3200000 tokens (×3.2 its expectation); expected 1000000 tokens from the amount a person set"]);
    // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): the commands are the server's
    // budgetState.next (controlViews.ts budgetWaitOf, the card's firstFailure too); the CLI renders them as sent.
    expect(budgetStateLines({ workItems: [
      { taskId: "a", budgetState: { ...NONE, usagePause: { usedTokens: 10_400_000, expectationTokens: 1_000_000, line: 10_000_000 },
        next: ["orca task decide-usage g1 a --decision continue", "orca task decide-usage g1 a --decision stop"] } },
      { taskId: "b", budgetState: { ...NONE, groupCapStop: { observedTokens: 2_900_000 }, next: ["orca group set-limit g1 --limit <a higher limit> --as-person"] } },
      { taskId: "c", budgetState: { ...NONE, hardCapTokens: 400_000, usageStopped: { principal: "agent:claude" }, next: ["orca task retry g1 c --as-person"] } },
      { taskId: "d" },
    ] })).toEqual([
      "task a: waiting for a decision: used 10400000, ×10.4 of the expectation (pause line 10000000)",
      "  next: orca task decide-usage g1 a --decision continue",
      "  or: orca task decide-usage g1 a --decision stop",
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #717/#718): one raise continues every parked task.
      "task b: group cap reached (this run used 2900000); one raise continues every parked task with its work",
      // Ruling: 「这次批准改写所有必要的判据。」(human, tester follow-up K) -- "stops between turns ... by one turn" was wrong:
      // `codex exec` runs one turn per phase, so its ceiling is checked only after the phase ends (#297, a hint only).
      "  note: a codex task's ceiling is checked only after a whole phase ends, so a single execute can go past the cap",
      "  next: orca group set-limit g1 --limit <a higher limit> --as-person",
      "task c: hard cap 400000 tokens (a person's; no pause line)",
      "task c: stopped over its expectation by agent:claude",
      // Ruling: human 2026-11-23 (「这次批准改写所有必要的判据」, tester #432) -- a stopped task names its exits, because a
      // group can read `state: running` with no run and no next while it waits on the person.
      // Ruling (tester #432, session 5d3d0c09): the second exit is printed only when the view says a task is claimable
      // (budgetState.groupHasClaimableTask); without it -- as here -- the line names the retry alone.
      "  next: orca task retry g1 c --as-person",
    ]);
    expect(budgetStateLines({ workItems: [{ taskId: "e", budgetState: { ...NONE, usageStopped: { principal: "agent:cli" }, groupHasClaimableTask: true, next: ["orca task retry g1 e --as-person"] } }] }))
      .toEqual(["task e: stopped over its expectation by agent:cli", "  note: the group's other ready tasks can continue meanwhile",
        "  next: orca task retry g1 e --as-person"]);
  });
});
