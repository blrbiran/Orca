// @vitest-environment jsdom
/**
 * Tester #548 (review of the branch, item 2): when the latest round explicitly states no delivery order after an earlier
 * round stated one, the split will be free. `requirement show` and `group brief` say so; the panel's requirement view
 * says it too, from the same summary field (`deliveryOrderDropped`), in the app's language.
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
const dropped = (): RequirementViewV1 => {
  const base = requirementView("answered");
  return { ...base, summary: { ...base.summary, requirement: { ...base.summary.requirement!, deliveryOrderDropped: { stated: 1, latest: 2 } } } };
};

describe("the dropped delivery order in the requirement view (#548)", () => {
  // Mutation "render nothing for deliveryOrderDropped" -> the note is missing, red.
  it("says round N stated an order and the latest states none, in en and zh; nothing without the field", async () => {
    mount(dropped());
    expect(screen.getByTestId("requirement-delivery-order-dropped").textContent).toBe("Delivery order: round 1 stated one, round 2 (latest) states none — the split will be free; answer or revise if the order still holds.");
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      mount(dropped());
      expect(screen.getByTestId("requirement-delivery-order-dropped").textContent).toBe("交付顺序：第 1 轮声明过，最新的第 2 轮声明没有——拆分将自由安排先后；如果原顺序仍然成立，请回答或修改该轮。");
    } finally { await i18n.changeLanguage("en"); }
    cleanup();
    mount(requirementView("answered"));
    expect(screen.queryByTestId("requirement-delivery-order-dropped")).toBeNull();
  });
});
