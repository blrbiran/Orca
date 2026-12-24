import { describe, expect, it } from "vitest";
import { complex1mDefaults } from "../../src/control/estimator.js";

describe("the default ledger of a plan", () => {
  it("builds the five-task complex-1m ledger exactly and rejects aggregate overflow", () => {
    // Ruling (human, 2026-11-14, current session: all necessary criteria may be rewritten): #311 keeps one handoff attempt/session per task beyond the 20% group buffer.
    // Spec 2026-12-21-retire-estimate-history-forecast-design.md D1 (「这一轮批准改写所有必要的判据」): no estimate grant is in the
    // base any more, so each dimension is one ESTIMATE_GRANT (1M tokens, 30 min, 1 attempt, 1 session) below what it was.
    // Spec 2026-12-24-review-spends-its-reserve N5: the review's reserve is 200,000 tokens, 800,000 below what it was.
    expect(complex1mDefaults(5)).toEqual({ base: { tokens: 16700000, activeMs: 84600000, attempts: 16, sessions: 16 }, reserve: { tokens: 3340000, activeMs: 16920000, attempts: 9, sessions: 9 }, limit: { tokens: 20040000, activeMs: 101520000, attempts: 25, sessions: 25 } });
    expect(() => complex1mDefaults(Number.MAX_SAFE_INTEGER)).toThrow("numeric-overflow");
  });
  // #311: an eight-task group must keep its ordinary buffer after accepting one estimated handoff per task.
  it("reserves a handoff attempt and session per task beyond the ordinary group buffer", () => {
    const defaults = complex1mDefaults(8);
    // Eight task work grants (3 each) and one review: 25 commitments; 8 handoffs add 8.
    expect(defaults.base.attempts).toBe(25);
    expect(defaults.base.sessions).toBe(25);
    expect(defaults.limit.attempts).toBeGreaterThanOrEqual(25 + 8 + 5);
    expect(defaults.limit.sessions).toBeGreaterThanOrEqual(25 + 8 + 5);
  });
});
