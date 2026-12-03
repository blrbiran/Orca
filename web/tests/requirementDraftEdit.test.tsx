// @vitest-environment jsdom
/**
 * Tester follow-up K (#284, #265): beside each split-draft hint a person may apply it -- one button drops the parallel
 * candidates' edges, one per implied path adds the file to the task's targets. Each sends requirement-draft-edit for the
 * draft the person is reading (its number and hash); the server re-validates the edited split as the next draft. A draft
 * that is not awaiting review shows the hint without the button.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import i18n from "../src/i18n.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import { keptForDeliveryOf, type KeptForDelivery } from "../src/controlState.js";
import type { DraftViewV1, RequirementViewV1 } from "../src/controlTypes.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";

afterEach(async () => { cleanup(); await i18n.changeLanguage("en"); });
const show = (view: RequirementViewV1, onCommand: (command: unknown) => void = () => {}): HTMLElement =>
  render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ [view.summary.groupId]: view }} selected={view.summary.groupId} agents={null} language="en"
    onSelect={() => {}} onCommand={onCommand} refusal={null} />).container;
const withHints = (change: Partial<DraftViewV1> = {}): RequirementViewV1 => {
  const view = requirementView("awaiting-review");
  return { ...view, drafts: view.drafts.map((draft) => ({ ...draft, parallelCandidates: [{ before: "exporter", after: "images" }],
    impliedPathsOutsideTargets: [{ taskId: "images", path: "README.md", writers: ["exporter"] }], ...change })) };
};

describe("applying a split draft's hint from the panel (tester follow-up K)", () => {
  it("each button sends requirement-draft-edit for the draft being read", async () => {
    await i18n.changeLanguage("en");
    const sent: unknown[] = [];
    const page = show(withHints(), (command) => sent.push(command));
    // mutation: drop the button beside the parallel note -> no such element, red
    fireEvent.click(page.querySelector("[data-apply-parallel]")!);
    // mutation: drop the button beside the implied-path note -> no such element, red
    const add = page.querySelector("[data-add-implied-path]")!;
    expect(add.textContent).toBe("Add README.md to images");
    fireEvent.click(add);
    expect(sent).toEqual([
      // Ruling (2026-11-20, tester #384): the server now takes the pairs to drop; a Web button without a pair picker
      // keeps the old one-shot meaning (`all: true`), and the CLI is where a person names pairs.
      { verb: "requirement-draft-edit", groupId: "r", expectedRevision: 3, payload: { draftNo: 1, draftHash: "d".repeat(64), edit: { kind: "apply-parallel-candidates", all: true } } },
      { verb: "requirement-draft-edit", groupId: "r", expectedRevision: 3, payload: { draftNo: 1, draftHash: "d".repeat(64), edit: { kind: "add-implied-path", taskId: "images", path: "README.md" } } },
    ]);
  });

  it("a draft not awaiting review keeps the hints and offers no button", async () => {
    // mutation: drop the awaiting-review test from mayEdit -> the buttons show, red
    const page = show(withHints({ state: "rejected" }));
    expect(page.querySelector("[data-parallel-candidates]")).not.toBeNull();
    expect(page.querySelector("[data-apply-parallel]")).toBeNull();
    expect(page.querySelector("[data-add-implied-path]")).toBeNull();
  });
});

// #548/#617 (CLI parity): `apply-parallel --all` keeps the edges the Delivery order or the draft's unit graph needs and
// answers them as keptForDelivery; the CLI printed them, the panel's button said nothing, so a person read "Drop these
// edges" done while some stayed. The answer's kept edges are shown with the draft they are on and why each is kept.
describe("the panel shows the edges an apply-parallel kept for delivery", () => {
  const edges = [{ before: "exporter", after: "images", reasons: ["delivery-order-missing:U1:U2"] }];
  const answer = (result: Record<string, unknown>) => ({ commandId: "c", commandRevision: 4, result });

  it("reads them from a successful draft edit's answer, and nothing from any other answer", () => {
    // mutation: return null for every answer -> red
    expect(keptForDeliveryOf("r", 200, answer({ kind: "requirement-draft-edited", draftNo: 1, nextDraftNo: 2, keptForDelivery: edges })))
      .toEqual({ groupId: "r", nextDraftNo: 2, edges });
    expect(keptForDeliveryOf("r", 200, answer({ kind: "requirement-draft-edited", draftNo: 1, nextDraftNo: 2 }))).toBeNull();
    expect(keptForDeliveryOf("r", 409, { error: { code: "x", message: "y" } })).toBeNull();
  });

  it("names each kept edge and why, on the requirement it belongs to", async () => {
    await i18n.changeLanguage("en");
    const view = withHints();
    const kept: KeptForDelivery = { groupId: "r", nextDraftNo: 2, edges };
    const page = render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en"
      onSelect={() => {}} onCommand={() => {}} refusal={null} kept={kept} />).container;
    // mutation: drop the kept paragraph from RequirementsPanel -> null, red
    expect(page.querySelector("[data-kept-for-delivery]")?.textContent)
      .toBe("Draft 2 keeps 1 edge the delivery checks need, so it was not dropped: exporter → images (delivery-order-missing:U1:U2)");
    cleanup();
    // Another requirement open: its notice is not this one's.
    const other = render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en"
      onSelect={() => {}} onCommand={() => {}} refusal={null} kept={{ ...kept, groupId: "other" }} />).container;
    expect(other.querySelector("[data-kept-for-delivery]")).toBeNull();
  });
});
