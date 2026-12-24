/** What `orca status` says of the groups waiting on a person: which, in what order, and the command that answers each. */
import { describe, expect, it } from "vitest";
import { finishedGroup } from "../../src/control/groupStatus.js";
import { currentWorkFacts } from "../../src/control/workHealth.js";

describe("the groups that need a person", () => {
  const needs = (...groups: Array<Record<string, unknown> & { groupId: string }>) => currentWorkFacts({ groups: groups.map((group) => ({ needsYou: true, ...group })) }, 0).needsYou;

  it("lists them by id, whatever order the summary has", () => {
    expect(needs({ groupId: "c" }, { groupId: "a" }, { groupId: "b" }).map((need) => need.groupId)).toEqual(["a", "b", "c"]);
  });

  it("answers with the group problem of the row's own code, before any task failure", () => {
    const card = { firstFailure: { next: "orca task retry g t" } };
    const groupProblems = [{ code: "other", next: ["orca other"] }, { code: "test-change-pending", next: ["orca group accept-test-changes g"] }];
    expect(needs({ groupId: "g", needsYouStep: { kind: "task-attention", reason: "test-change-pending" }, groupProblems, card })[0]).toMatchObject({ reason: "test-change-pending", next: "orca group accept-test-changes g" });
    // A task row takes the task's own answer; any other row does not borrow it.
    expect(needs({ groupId: "g", needsYouStep: { kind: "task-attention", reason: "task-failed" }, groupProblems, card })[0]).toMatchObject({ next: "orca task retry g t" });
    expect(needs({ groupId: "g", needsYouStep: { kind: "requirement-attention", reason: "x" }, card })[0]).toMatchObject({ next: "orca group brief g" });
  });

  it("a done group is finished only once none of its runs is active", () => {
    expect([finishedGroup("done", () => false), finishedGroup("done", () => true), finishedGroup("review", () => false)]).toEqual([true, false, false]);
  });
});
