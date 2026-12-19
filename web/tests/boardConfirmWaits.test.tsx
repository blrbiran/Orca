// @vitest-environment jsdom
/**
 * Tester #552 (human ruling: one needs-you rule): a draft whose automatic confirm waits for a person sat in "Awaiting
 * confirmation" beside drafts Orca confirms itself, so nothing on the board said which ones were the person's. The server's
 * needs-you rule now names it (`needsYou`, with `awaitingConfirm` saying why): its card is in Needs you, says why in the
 * person's language, and leads to the group's preparation region, where the confirm button is.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { BoardView } from "../src/BoardView.js";
import type { GroupSummaryV1 } from "../src/controlTypes.js";

afterEach(() => { cleanup(); });
const draft = (groupId: string, extra: Partial<GroupSummaryV1> = {}): GroupSummaryV1 => ({
  groupId, repoId: "r", state: "draft", commandRevision: 3, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0,
  completion: { done: 0, total: 2 }, counts: { idle: 2, running: 0, waiting: 0, blocked: 0, done: 0 }, executionPending: false, ...extra,
});
const WAITS = draft("g-limited", { needsYou: true, needsYouStep: { kind: "confirm-review", reason: "limited" }, awaitingConfirm: "limited" });
const AUTO = draft("g-auto", { needsYou: false });

describe("a draft whose automatic confirm waits for a person (#552)", () => {
  it("is in Needs you with its reason and a way to the confirm; a draft Orca confirms stays in Awaiting confirmation", () => {
    const onPrepare = vi.fn();
    render(<BoardView groups={[WAITS, AUTO]} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} onPrepare={onPrepare} />);
    const needsYou = screen.getByRole("region", { name: "Needs you" });
    const awaiting = screen.getByRole("region", { name: "Awaiting confirmation" });
    expect(within(needsYou).queryByTestId("board-card-g-limited")).not.toBeNull();
    expect(within(awaiting).queryByTestId("board-card-g-auto")).not.toBeNull();
    expect(within(awaiting).queryByTestId("board-card-g-limited")).toBeNull();
    const card = screen.getByTestId("board-card-g-limited");
    // mutation: drop the confirm line from the card -> no line, red here
    const line = within(card).getByTestId("board-card-confirm-waits");
    expect(line.textContent).toContain("Has a token limit, so Orca does not confirm it");
    // Not the generic "recovery needs you" fallback: the confirm line is the reason.
    expect(within(card).queryByTestId("board-card-reason")).toBeNull();
    // mutation: drop the button's onPrepare call -> not called, red here
    fireEvent.click(within(line).getByRole("button", { name: "Open to confirm" }));
    expect(onPrepare).toHaveBeenCalledWith(WAITS);
    expect(within(screen.getByTestId("board-card-g-auto")).queryByTestId("board-card-confirm-waits")).toBeNull();
  });

  it("says each reason the summary can carry, in English and Chinese", async () => {
    // Tester #551 adds full-suite-unset (a requirement naming a full suite no task runs, with none set for the project).
    const codes = ["limited", "delivery-scheme", "defaults-missing", "proposal-not-editable", "already-attempted", "correction-debug", "full-suite-unset"] as const;
    const groups = codes.map((code) => draft(`g-${code}`, { needsYou: true, awaitingConfirm: code }));
    const texts = async (language: string): Promise<string[]> => {
      await i18n.changeLanguage(language);
      render(<BoardView groups={groups} scope={{ kind: "all" }} onOpen={vi.fn()} onCommand={vi.fn()} onPrepare={vi.fn()} />);
      // The reason alone, without the button's own label (which is translated either way).
      const seen = codes.map((code) => {
        const line = within(screen.getByTestId(`board-card-g-${code}`)).getByTestId("board-card-confirm-waits");
        return (line.textContent ?? "").replace(within(line).getByRole("button").textContent ?? "", "").trim();
      });
      cleanup();
      return seen;
    };
    try {
      const en = await texts("en"), zh = await texts("zh");
      // A missing key renders the key path itself; each line is its own sentence in each language.
      for (const text of [...en, ...zh]) expect(text).not.toContain("board.card");
      expect(new Set(en).size).toBe(codes.length);
      expect(new Set(zh).size).toBe(codes.length);
      // A zh key that is missing falls back to the English line: each zh line must be its own.
      // mutation: drop one zh reason -> that card shows the English line, red here
      expect(codes.filter((_, index) => zh[index] === en[index])).toEqual([]);
    } finally { await i18n.changeLanguage("en"); }
  });
});
