// @vitest-environment jsdom
/**
 * Tester round 2 spec §4.2.3 (ruling H1, C4): a group a work run blocked says which run and why, and its preparation
 * editors turn read-only (the server refuses every prestart command there). Spec 2026-12-21-retire-estimate-history-
 * forecast-design.md D1 (ruling: the estimate's own over-grant and deficit lines left with the step): an older group's
 * estimate run over its grant was advice only, so it is named nowhere -- not as a line, not as the blocked run.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import type { AgentSelectionPreviewV1, AgentsViewV1, GroupViewV1, RunViewV1 } from "../src/controlTypes.js";
import { amount, config, run, view } from "./fixtures/board.js";

afterEach(cleanup);

const draft = (runs: RunViewV1[], over: Partial<GroupViewV1> = {}): GroupViewV1 => {
  const base = view([], runs);
  return { ...base, summary: { ...base.summary, state: "draft" }, proposal: { ...base.proposal, state: "editable", profiles: null, budgetMode: null, executionSnapshotHash: null }, ...over };
};
const estimateRun = (over: Partial<RunViewV1>): RunViewV1 => run({ runId: "run-est", taskId: null, estimateId: "est-1", phase: "estimate", state: "settled-restartable", ...over });
const agents: AgentsViewV1 = { schema: "orca-agents-view-v1", installations: [] } as unknown as AgentsViewV1;
const preview = (v: GroupViewV1): AgentSelectionPreviewV1 => ({
  schema: "orca-agent-selection-preview-v1", groupId: "g", proposalVersion: v.proposal.proposalVersion, groupOverrides: {}, taskOverrides: {},
  planLayers: { group: {}, tasks: {} }, slots: [], selectionsHash: "9".repeat(64),
} as unknown as AgentSelectionPreviewV1);
const show = (v: GroupViewV1) => render(<ControlGroupView view={v} config={config} uncertain={[]} drafts={{}} onDraft={() => {}} onCommand={() => {}} agents={agents} preview={preview(v)} onRereadPreview={() => {}} />);

describe("an older group's estimate run over its grant (spec 2026-12-21 D1)", () => {
  // mutation: GrantBanners drops the phase filter -> the estimate run is a run-over-grant line -> red
  it("shows no line for it, while a work run over its grant still has one", () => {
    show(draft([estimateRun({ used: amount(150), grant: amount(100), overGrant: ["tokens"] }), run({ runId: "run-w", used: amount(150), grant: amount(100), overGrant: ["tokens"] })]));
    expect(screen.getAllByTestId("run-over-grant").map((line) => line.textContent?.includes("run-w"))).toEqual([true]);
    expect(screen.queryByTestId("blocked-banner")).toBeNull();
  });
});

describe("a blocked group (C4)", () => {
  it("names the first non-estimate over-grant run in an alert and turns the preparation editors read-only", () => {
    const v = draft([
      estimateRun({ overGrant: ["tokens"], grant: amount(100) }),
      run({ runId: "run-w", used: amount(150), grant: amount(100), overGrant: ["tokens"] }),
    ]);
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #219/R1: a blocked group opens on Progress and the
    // other regions are not rendered (they were hidden), so the editors are read with Preparation opened; the read-only
    // assertions below would otherwise pass on an absent panel.
    show({ ...v, summary: { ...v.summary, state: "blocked" } });
    const alert = screen.getByTestId("blocked-banner");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe("This group is blocked: run run-w went over its tokens grant (150 of 100). No new step starts in it, and preparation changes are refused.");
    fireEvent.click(screen.getByRole("tab", { name: "Preparation" }));
    // Review minor 11: reading the preview again is not an edit, so it stays offered (and proves Preparation is rendered).
    expect(screen.getByRole("button", { name: "Re-read agent selections" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm task plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set group worker agent" })).toBeNull();
  });

  it("keeps both editors open for the same group while it is a draft", () => {
    show(draft([run({ runId: "run-w", used: amount(150), grant: amount(100), overGrant: ["tokens"] })]));
    expect(screen.getByRole("button", { name: "Confirm task plan", hidden: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set group worker agent", hidden: true })).toBeTruthy();
  });
});
