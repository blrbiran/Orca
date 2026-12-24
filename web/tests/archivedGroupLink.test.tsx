// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import type { GroupSummaryV1 } from "../src/controlTypes.js";
import { ALPHA, groupSummary, installFakePanel, planGroupView } from "./fixtures/twoProjects.js";
import type { FakePanel } from "./fixtures/twoProjects.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.location.hash = ""; });

let panel: FakePanel;
beforeEach(() => { panel = installFakePanel(); });
/** The overview route the fixture does not serve; the real one lists no archived group, so callers pass the live ones. */
function serveOverview(groups: GroupSummaryV1[]): void {
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => String(input).startsWith("/api/control/overview")
    ? new Response(JSON.stringify({ schema: "orca-control-overview-v1", epoch: panel.summary.epoch, changeSeq: panel.summary.changeSeq, groups, steps: [], issues: [] }), { status: 200, headers: { "content-type": "application/json" } })
    : base(input, init)) as typeof fetch;
}

it("a link to an archived group is unavailable and falls back to the list (#63)", async () => {
  const ordinary = groupSummary("old", ALPHA, { archived: true });
  panel.summary = { ...panel.summary, groups: [ordinary] };
  panel.groupViews = { old: planGroupView(ordinary) };
  serveOverview([]);
  window.location.hash = "#tasks/old";
  render(<App />);
  await waitFor(() => expect(window.location.hash).toBe("#tasks"));
  expect(screen.queryByRole("region", { name: "Control group old" })).toBeNull();
});
