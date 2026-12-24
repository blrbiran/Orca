// @vitest-environment jsdom
/**
 * Tester #229 (plan 2026-11-10 follow-up B, T1 and T10): a run blocked after landing is not a ccloop failure -- task retry
 * refuses it -- and `orca recovery retry --run <id>` resumes it in place. T1 put that command on the board card's
 * `firstFailure.next`; the card shows it as code a person can copy, and shows nothing when the failure names no command.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardView } from "../src/BoardView.js";
import type { GroupSummaryV1 } from "../src/controlTypes.js";
import i18n from "../src/i18n.js";
import { CARD_BUDGET_DEFAULTS } from "./fixtures/board.js";

afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await i18n.changeLanguage("en"); });
const g = (groupId: string, firstFailure: NonNullable<GroupSummaryV1["card"]>["firstFailure"]): GroupSummaryV1 => ({
  groupId, repoId: "r", state: "running", commandRevision: 7, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0,
  completion: { done: 0, total: 2 }, counts: { idle: 1, running: 0, waiting: 0, blocked: 1, done: 0 }, executionPending: false,
  card: { budget: { ...CARD_BUDGET_DEFAULTS, usedTokens: 1, limitTokens: null, reservedTokens: 0, headroomTokens: null }, pendingDecisions: 0, firstFailure },
});
const NEXT = "orca recovery retry --run run-e7";

describe("the board card names the command a blocked run's failure gives (#229)", () => {
  it("shows next as copyable code, and Copy puts exactly that command on the clipboard", () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<BoardView groups={[g("blocked", { taskId: "a", cause: "artifact-id-conflict:acceptance-re:hash-row", next: NEXT })]} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} />);
    const line = within(screen.getByTestId("board-card-blocked")).getByTestId("board-card-failure-next");
    expect(line.querySelector("code")!.textContent).toBe(NEXT);
    fireEvent.click(within(line).getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenCalledWith(NEXT);
  });

  it("shows the failed check as text separate from its recovery command (#605)", () => {
    const failingCommand = "npm test <fixture>";
    render(<BoardView groups={[g("failed", { taskId: "a", cause: "required-check-failed", next: NEXT, ...{ failingCommand } })]} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} />);
    const card = within(screen.getByTestId("board-card-failed"));
    expect(card.getByText(failingCommand).textContent).toBe(failingCommand);
    expect(card.getByTestId("board-card-failure-next").querySelector("code")!.textContent).toBe(NEXT);
  });

  // 2026-12-24: a task held because its context hand-offs reached their limit read as a bare `task-held`.
  it.each([["en", "the task kept reaching its context limit", "split it into smaller tasks"], ["zh", "任务反复用满上下文", "拆成更小的任务"]])("says why a task stopped being continued, and what to do, in %s", async (language, cause, note) => {
    await i18n.changeLanguage(language);
    render(<BoardView groups={[g("limit", { taskId: "a", cause: "context-continuations-exhausted", next: "orca task continue g a", note: "the server's English" })]} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} />);
    const card = within(screen.getByTestId("board-card-limit"));
    // mutations: the cause missing from KNOWN_FAILURE_CAUSES / the note left as the server wrote it -> red
    expect(screen.getByTestId("board-card-limit").textContent).toContain(cause);
    expect(card.getByTestId("board-card-failure-note").textContent).toContain(note);
  });

  it("shows no command when the failure names none, nor when there is no failure", () => {
    render(<BoardView groups={[g("failed", { taskId: "a", cause: "required-check-failed" }), g("clean", null)]} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} />);
    for (const id of ["board-card-failed", "board-card-clean"]) {
      const card = screen.getByTestId(id);
      expect(within(card).queryByTestId("board-card-failure-next")).toBeNull();
      expect(card.querySelector("code")).toBeNull();
      expect(card.textContent).not.toContain("orca ");
    }
  });
});
