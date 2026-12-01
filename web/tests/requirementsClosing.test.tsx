// @vitest-environment jsdom
/**
 * Tester #542 (design 2026-12-01-final-answers-reach-criteria-design.md, review of revision 2, item 6): a closing round --
 * the one that folds the person's last free-text answers into the criteria -- is labelled as such in the Rounds list, and
 * a failed one says the criteria still predate the answers of the round before it, so a person does not agree to them
 * thinking their answers were taken in.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import type { RequirementViewV1, RoundBodyV1 } from "../src/controlTypes.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";

afterEach(cleanup);
const mount = (view: RequirementViewV1) =>
  render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} />);
/** Round 1 answered, round 2 its closing round in `closing`'s state. */
function withClosing(closing: Partial<RoundBodyV1>): RequirementViewV1 {
  const base = requirementView("answered");
  const one = base.rounds[0]!;
  const two: RoundBodyV1 = { ...one, roundNo: 2, answers: null, glossaryDecisions: null, adrDecisions: null, answeredAt: null, closing: true, ...closing };
  return { ...base, rounds: [one, two] };
}

describe("the closing round's label (#542)", () => {
  // Mutation "drop the closing branch of the round label" -> "Round 2 · ", red.
  it("labels a closing round as one, and a failed one with the round whose criteria stand", async () => {
    mount(withClosing({ state: "awaiting-answers", result: { ...requirementView("answered").rounds[0]!.result!, questions: [], glossary: [], adrs: [] } }));
    expect(screen.getByText(/^Closing round 2 · /)).toBeTruthy();
    expect(screen.queryByText(/^Round 2 · /)).toBeNull();
    cleanup();
    mount(withClosing({ state: "failed", result: null, reasonCode: "clarify-output-invalid" }));
    expect(screen.getByText(/^Closing round 2 failed — the criteria still predate your answers in round 1 · /)).toBeTruthy();
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      mount(withClosing({ state: "failed", result: null, reasonCode: "clarify-output-invalid" }));
      expect(screen.getByText(/^收尾轮次 2 失败——验收标准仍写于你第 1 轮的回答之前 · /)).toBeTruthy();
    } finally { await i18n.changeLanguage("en"); }
  });
});
