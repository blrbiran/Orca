// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/i18n.js";
import { GroupForecast } from "../src/GroupForecast.js";
import { UsagePause } from "../src/UsagePause.js";
import type { GroupViewV1 } from "../src/controlTypes.js";
import { workItem } from "./fixtures/board.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (#718), the Web half: the budget editor and the group page
 * show what a task of this repository usually costs and what the group is expected to need, a token limit below that
 * need in amber, and beside a group-cap wait what the suggested raise pays for.
 */
afterEach(cleanup);
const view = (extra: Partial<GroupViewV1>, limitTokens: number | null = null) =>
  ({ expectationModel: true, ledger: { groupLimit: { tokens: limitTokens, activeMs: 1, attempts: 1, sessions: 1 } }, ...extra }) as unknown as GroupViewV1;

describe("the group's forecast (D4)", () => {
  it("names the reference with its mean and the need; a limit below the need is a warning", () => {
    render(<GroupForecast view={view({ costReference: { tokens: 2_000_000, activeMs: 0, n: 5, meanTokens: 4_000_000 }, forecast: { tokens: 9_000_000, basis: "history" } }, 4_500_000)} testId="f" />);
    const note = screen.getByTestId("f");
    // mutation: render nothing -> no node, red
    expect(note.textContent).toContain("median of 5 finished tasks), mean 4M");
    expect(note.textContent).toContain("needs about 9M tokens (from this repository's tasks");
    // mutation: compare the limit with <= or drop the warning -> absent, red
    expect(screen.getByTestId("f-below").getAttribute("data-tone")).toBe("warn");
  });

  it("no history and no amounts: says so; a limit at the need has no warning; a group outside the model shows nothing", () => {
    render(<GroupForecast view={view({ forecast: null }, 4_500_000)} testId="f" />);
    expect(screen.getByTestId("f").textContent).toContain("No history in this repository yet.");
    expect(screen.getByTestId("f").textContent).toContain("unknown until a task has an amount a person set");
    cleanup();
    render(<GroupForecast view={view({ forecast: { tokens: 3_000_000, basis: "intent-only" } }, 3_000_000)} testId="f" />);
    expect(screen.queryByTestId("f-below")).toBeNull();
    cleanup();
    const { container } = render(<GroupForecast view={{ ...view({}), expectationModel: undefined } as unknown as GroupViewV1} testId="f" />);
    expect(container.textContent).toBe("");
  });

  it("a group-cap wait says what the suggested raise pays for", () => {
    const NONE = { hardCapTokens: null, overExpectation: null, usagePause: null, usageStopped: null, groupCapStop: { runId: "r", at: 1, observedTokens: 2_900_000 } };
    render(<UsagePause groupId="g" revision={1} item={workItem({ taskId: "a", status: "blocked", budgetState: { ...NONE, raiseScope: "group-forecast" } })} onCommand={vi.fn()} archived={false} />);
    // mutation: ignore raiseScope -> no scope note, red
    expect(screen.getByTestId("budget-group-cap-scope").textContent).toContain("expected to finish the group");
  });
});
