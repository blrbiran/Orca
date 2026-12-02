// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { controlCommandPath, type ControlAction } from "../src/controlApi.js";
import type { PreexistingFailureV1 } from "../src/controlTypes.js";
import { config, view } from "./usageRecoveryFixture.js";

/**
 * Pre-existing failures spec L2 (#341), the Web half: a check already red before a task changed anything is one row in the
 * group's Problems region -- each reporting task with what it chose, or Orca's red run at the base -- and an owner answers
 * it: allow the fix, judge it relative to the base, or edit the requirement, which is recorded and then opens the group's
 * requirement (no editor of its own). An unanswered row counts on the Problems tab. Named mutations (each seen red, Rule
 * 9) are written beside the assertion they turn red.
 */
afterEach(cleanup);
const ROW: PreexistingFailureV1 = {
  command: "npm test", sources: ["agent", "base-check"], answer: null, answerable: true,
  reportedBy: [{ taskId: "a", runId: "run-a", chose: "edited README" }, { taskId: "b", runId: "run-b", chose: "" }],
  baseCheck: { taskId: "c", runId: "run-c", at: 5 },
};
const show = (roles: ("owner" | "member")[], rows: PreexistingFailureV1[] | null = [ROW], answer: number | null = 7, region: "problem" | "results" = "problem", summary: Record<string, unknown> = {}) => {
  // The panel's sendControl answers the new revision on success, null on a refusal or an unknown outcome.
  const onCommand = vi.fn(async (_action: ControlAction) => answer), onSourceRequirement = vi.fn();
  render(<ControlGroupView focus={{ kind: "group", groupId: "g", region, taskId: null, runId: null }}
    view={{ ...view([]), ...(rows === null ? {} : { preexistingFailures: rows }), summary: { ...view([]).summary, ...summary } }}
    config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} roles={roles} refusal={null} onSourceRequirement={onSourceRequirement} />);
  return { onCommand, onSourceRequirement };
};
const row = () => document.querySelector('[data-problem-preexisting-failure="npm test"]') as HTMLElement;

describe("a pre-existing failure in Problems (spec L2)", () => {
  it.each(["en", "zh"])("attributes multiline reports to individual runs in %s", async (language) => {
    await i18n.changeLanguage(language);
    try {
      show(["member"], [{ ...ROW, reportedBy: [
        { taskId: "a", runId: "run-a1", chose: "one", said: `first\n  ${"x".repeat(300)}` },
        { taskId: "a", runId: "run-a2", chose: "two", said: "second" },
        { taskId: "b", runId: "run-b", chose: "old" },
      ] }]);
      const items = within(row()).getAllByRole("listitem");
      const first = items.find((item) => item.textContent?.includes("run-a1"))!;
      const second = items.find((item) => item.textContent?.includes("run-a2"))!;
      expect(first.textContent).toContain(`first\n  ${"x".repeat(300)}`);
      expect(first.textContent).not.toContain("second");
      expect(second.textContent).toContain("second");
      expect(first.querySelector(".whitespace-pre-wrap.wrap-anywhere")).not.toBeNull();
      expect(items.find((item) => item.textContent?.includes("old"))!.querySelector(".whitespace-pre-wrap")).toBeNull();
    } finally { await i18n.changeLanguage("en"); }
  });

  it("shows each task's explanation separately", () => {
    show(["member"], [{ ...ROW, reportedBy: [
      { taskId: "a", runId: "run-a", chose: "continued", said: "npm test, network failure" },
      { taskId: "b", runId: "run-b", chose: "waited", said: "npm test, ordering failure" },
    ] }]);
    expect(row().textContent).toContain("Explanation from task a (run run-a): npm test, network failure");
    expect(row().textContent).toContain("Explanation from task b (run run-b): npm test, ordering failure");
  });

  it("names the check, every reporting task with what it chose, and Orca's red run at the base", () => {
    show(["member"]);
    const text = row().textContent ?? "";
    expect(text).toContain("npm test was already failing before the work");
    expect(text).toContain("Reported by task a: npm test already failed before its change; its choice: edited README");
    expect(text).toContain("Reported by task b: npm test already failed before its change; its choice: (it said nothing)");
    // mutation: render an explanation when said is absent -> an empty explanation appears on old data.
    expect(text).not.toContain("Explanation from task");
    // mutation: drop the base-check line -> red
    expect(text).toContain("Orca ran npm test at the group's base after task c failed it: red there too.");
    // A member sees the row but not the answers (an owner's act, as a waiver).
    // mutation: offer the answers to every role -> red
    expect(within(row()).queryAllByRole("button")).toEqual([]);
  });

  it("an owner's answer sends exactly {command, answer} to the group's preexisting-failure route", () => {
    const { onCommand, onSourceRequirement } = show(["owner"]);
    fireEvent.click(within(row()).getByRole("button", { name: "Judge it relative to the base" }));
    expect(onCommand.mock.calls).toEqual([[{ verb: "answer-preexisting-failure", groupId: "g", expectedRevision: 6, payload: { command: "npm test", answer: "relative" } }]]);
    expect(controlCommandPath(onCommand.mock.calls[0]![0])).toBe("/api/control/groups/g/preexisting-failure");
    expect(onSourceRequirement).not.toHaveBeenCalled();
  });

  it("Edit the requirement is recorded too, then opens the group's requirement (the existing place it is read)", async () => {
    const { onCommand, onSourceRequirement } = show(["owner"]);
    fireEvent.click(within(row()).getByRole("button", { name: "Edit the requirement" }));
    expect(onCommand.mock.calls).toEqual([[{ verb: "answer-preexisting-failure", groupId: "g", expectedRevision: 6, payload: { command: "npm test", answer: "edit-requirement" } }]]);
    // mutation: drop the requirement route on edit-requirement -> not called, red
    await waitFor(() => expect(onSourceRequirement.mock.calls).toEqual([["g"]]));
    // Fix round 1 (Task 2 review I-3): the button's explanation does not promise a change Orca cannot make.
    expect(within(row()).getByRole("button", { name: "Edit the requirement" }).getAttribute("title")).toContain("Orca cannot change an accepted requirement yet");
  });

  it("a refused answer does not navigate (Task 2 review minor 1)", async () => {
    const { onCommand, onSourceRequirement } = show(["owner"], [ROW], null);
    fireEvent.click(within(row()).getByRole("button", { name: "Edit the requirement" }));
    await waitFor(() => expect(onCommand).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // mutation: navigate before the answer -> called, red
    expect(onSourceRequirement).not.toHaveBeenCalled();
  });

  it("a group with no requirement review shows the row for information only (Task 2 review I-1)", () => {
    show(["owner"], [{ ...ROW, answerable: false }]);
    // mutation: drop the answerable gate on the buttons -> three buttons, red
    expect(within(row()).queryAllByRole("button")).toEqual([]);
    expect(row().textContent).toContain("This group has no requirement review to tell, so there is nothing to answer: this is shown for information.");
    expect(row().textContent).not.toContain("recorded for the requirement review");
  });

  // Paid acceptance (session f2558b8e, 2026-12-03): #504 kept the answers on every finished row "for a rerun", but
  // review-rerun takes only a review that did not pass, and an archived group is not rerun. This case now names the review
  // state that makes a rerun possible (criterion rewritten with the fix; #504's intent -- recorded, not waiting -- kept).
  it("a finished group's row is recorded for a review rerun, and the answer stays available while its review did not pass (#504)", () => {
    show(["owner"], [{ ...ROW, answerable: false, onlyRerunUsesIt: true }], 7, "problem", { requirementReview: { state: "not-passed", rounds: [] } });
    // mutation: keep the not-answerable wording for a finished group -> red
    expect(row().textContent).toContain("This group is done. The row is recorded; a review-rerun would use this answer.");
    expect(row().textContent).not.toContain("there is nothing to answer");
    // The manual answer operation stays: an owner still sees its three answers.
    expect(within(row()).getAllByRole("button")).toHaveLength(3);
    // Nothing waits: an unanswered recorded row does not count as a problem.
    expect(screen.getByRole("tab", { name: /Problems/ }).textContent).not.toMatch(/\d/);
  });

  // Paid acceptance (session f2558b8e, 2026-12-03): a done group whose review passed, or an archived one, invited an answer
  // ("a review-rerun would use this answer", three buttons) that nothing would ever read -- review-rerun refuses both. The
  // row keeps its facts; it offers no answer and does not say one will be used. Same rule as `orca group brief`.
  it.each([
    ["review passed", { requirementReview: { state: "passed", rounds: [] } }],
    ["archived with a review that did not pass", { requirementReview: { state: "not-passed", rounds: [] }, archived: true }],
  ])("a finished group with no review to rerun (%s) shows the facts and invites no answer", (_label, summary) => {
    show(["owner"], [{ ...ROW, answerable: false, onlyRerunUsesIt: true }], 7, "problem", summary);
    // mutation: keep the answers on every finished row (the #504 gate) -> three buttons in the passed case, red
    expect(within(row()).queryAllByRole("button")).toEqual([]);
    // mutation: keep the onlyRerun wording on every finished row -> red in both cases
    expect(row().textContent).not.toContain("would use this answer");
    expect(row().textContent).toContain("This group is finished and no review will read an answer: the row is shown for information.");
    expect(row().textContent).toContain("Reported by task a");
  });

  it("zh has the finished-group wording too", async () => {
    await i18n.changeLanguage("zh");
    try {
      show(["owner"], [{ ...ROW, answerable: false, onlyRerunUsesIt: true }], 7, "problem", { requirementReview: { state: "passed", rounds: [] } });
      expect(row().textContent).toContain("这个组已经结束，不会再有复核读取回答：这条记录仅供告知。");
      expect(row().textContent).not.toContain("会用到这个回答");
    } finally { await i18n.changeLanguage("en"); }
  });

  it("an answered row says the answer and who gave it, and no longer counts on the Problems tab", () => {
    show(["owner"], [{ ...ROW, answer: "allow-fix", answered: { by: "user:owner", at: 9 } }]);
    expect(row().textContent).toContain("Answered: Allow the fix (by user:owner).");
    expect(within(row()).getByRole("button", { name: "Allow the fix" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("tab", { name: /Problems/ }).textContent).not.toMatch(/\d/);
  });

  it("an unanswered row counts on the Problems tab", () => {
    show(["owner"]);
    // mutation: leave unanswered rows out of the problem count -> no count, red
    expect(screen.getByRole("tab", { name: /Problems/ }).textContent).toContain("1");
  });

  it("an unanswerable row never counts: nothing could clear it (final review Important)", () => {
    // A base-check row on a group with no requirement review (plan file, flow child, debug) has no buttons, so if it counted
    // the Problems tab and the Results conclusion would say a problem waits forever.
    // Opened on Results, so the conclusion card is mounted beside the tab row.
    show(["owner"], [{ ...ROW, answerable: false }], 7, "results");
    // mutation: count every unanswered row regardless of answerable -> "1" on the tab and in the conclusion, red
    // Both places measured in one assertion, so neither short-circuits the other (Rule 9).
    expect({
      tabCounts: /\d/.test(screen.getByRole("tab", { name: /Problems/ }).textContent ?? ""),
      conclusionWaits: (document.body.textContent ?? "").includes("problem to look at"),
    }).toEqual({ tabCounts: false, conclusionWaits: false });
  });

  it("a view without rows shows none", () => {
    show(["owner"], null);
    expect(document.querySelector("[data-problem-preexisting-failure]")).toBeNull();
  });
});
