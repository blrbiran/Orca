// @vitest-environment jsdom
/**
 * #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.5, Revision 1 R1.6): the panel's requirement view listed the round's
 * accepted criteria only, so after a person amended one it showed the text the review no longer judges against. It now
 * shows the current text, with the accepted text, the person and the reason under it, in the app's language.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import type { RequirementViewV1 } from "../src/controlTypes.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";

afterEach(cleanup);
const mount = (view: RequirementViewV1) =>
  render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} />);
const amended = (): RequirementViewV1 => {
  const base = requirementView("answered");
  const accepted = base.rounds.find((r) => r.result !== null)!.result!.acceptanceCriteria[0]!;
  return { ...base, requirement: { ...base.requirement, criterionAmendments: [{ n: 1, ac: accepted.id, from: accepted.text, text: "the corrected criterion",
    note: "my answer said so", by: "user:owner", at: "2026-12-02T01:02:03.000Z", afterRound: 1 }] } };
};

describe("an amended criterion in the requirement view (#542)", () => {
  // Mutation "render nothing for criterionAmendments" -> the accepted text is listed and the note is missing, red.
  it("lists the current text and names the accepted one, in en and zh; nothing without amendments", async () => {
    const view = amended(), [first] = view.requirement.criterionAmendments!;
    mount(view);
    expect(screen.getByText(`${first!.ac}: the corrected criterion`, { exact: false })).toBeTruthy();
    expect(screen.getByTestId(`requirement-criterion-amended-${first!.ac}`).textContent)
      .toBe(`Amended after acceptance (#1, by user:owner at 2026-12-02T01:02:03.000Z); the accepted text was “${first!.from}”. Why: my answer said so`);
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      mount(amended());
      expect(screen.getByTestId(`requirement-criterion-amended-${first!.ac}`).textContent)
        .toBe(`验收后已修改（第 1 次，user:owner，2026-12-02T01:02:03.000Z）；原接受的文本是「${first!.from}」。原因：my answer said so`);
    } finally { await i18n.changeLanguage("en"); }
    cleanup();
    mount(requirementView("answered"));
    expect(screen.queryByTestId(`requirement-criterion-amended-${first!.ac}`)).toBeNull();
  });
});
