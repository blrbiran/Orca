// #777 Task 2: the Web RunReason explains only the complete fixed max_output_tokens marker from the existing
// failureCause field; old/partial/wrong failures keep the existing generic presentation. The requirement summary
// (old generic or new marked) is rendered from the already existing plain string without a second reader.
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { RequirementReviewPanel } from "../src/RequirementReviewPanel.js";
import { RunReason } from "../src/RunReason.js";
import type { RequirementReviewV1 } from "../src/controlTypes.js";
import { run } from "./fixtures/board.js";

const DETAIL = "Incomplete response returned, reason: max_output_tokens";
const EXPLANATION = "The provider reported that the response stopped at its max_output_tokens limit; the review call produced no verdict.";
const cause = (over: Partial<NonNullable<ReturnType<typeof run>["failureCause"]>> = {}) => ({ cause: "unknown", phase: null, retries: 0, detail: DETAIL, ...over });

afterEach(async () => { await i18n.changeLanguage("en"); });

describe("RunReason explains the exact max_output_tokens marker (#777)", () => {
  it("shows the fixed localized explanation for the complete marker, without printing the raw detail", async () => {
    const exact = run({ runId: "run-review", taskId: null, state: "settled-restartable", phase: "single-call", failureCause: cause() });
    const html = renderToStaticMarkup(<RunReason run={exact} />);
    // Mutation: return early for settled-restartable without checking the marker -> no explanation, red.
    expect(html).toContain('data-testid="run-max-output-tokens"');
    expect(html).toContain(EXPLANATION);
    expect(html).not.toContain(DETAIL);
    expect(html).not.toContain("Why it stopped: the cause is unknown");
    await i18n.changeLanguage("zh");
    const zh = renderToStaticMarkup(<RunReason run={exact} />);
    expect(zh).toContain("服务商报告响应在 max_output_tokens 上限处停止；这次审查调用没有给出结论。");
  });

  it("keeps old records without failureCause working and generic", () => {
    const old = run({ runId: "run-old", state: "settled-restartable", phase: "single-call" });
    const html = renderToStaticMarkup(<RunReason run={old} />);
    expect(html).not.toContain('data-testid="run-max-output-tokens"');
    expect(html).not.toContain(EXPLANATION);
    expect(html).not.toContain("Why it stopped");
  });

  it.each([
    ["partial detail", cause({ detail: "max_output_tokens" })],
    ["different message", cause({ detail: `${DETAIL} in answer` })],
    ["wrong cause", cause({ cause: "quota" })],
    ["null detail", cause({ detail: null })],
  ])("keeps a settled-restartable review's %s in the existing generic presentation", (_label, failureCause) => {
    const review = run({ runId: "run-review-nonmarker", taskId: null, state: "settled-restartable", phase: "single-call",
      outcome: null, failureCode: null, stopReason: null, blockedReason: null, failureCause });
    const html = renderToStaticMarkup(<RunReason run={review} />);
    // Mutation: bypass the early return only for the exact marker -> empty lineage for Task 1's negative review shape.
    expect(html).not.toBe("");
    expect(html).not.toContain('data-testid="run-max-output-tokens"');
    expect(html).not.toContain(EXPLANATION);
    expect(html).not.toContain(DETAIL);
    expect(html).toContain(failureCause.cause === "quota" ? "the agent&#x27;s quota or credits are used up" : "the cause is unknown");
  });

  it.each([
    ["partial detail", cause({ detail: "max_output_tokens" })],
    ["different message", cause({ detail: `${DETAIL} in answer` })],
    ["wrong cause", cause({ cause: "quota" })],
    ["null detail", cause({ detail: null })],
  ])("keeps %s in the existing generic presentation", (_label, failureCause) => {
    const failed = run({ runId: "run-blocked", state: "blocked", outcome: "failed", stopReason: "Error: codex-exit-error", failureCause });
    const html = renderToStaticMarkup(<RunReason run={failed} />);
    expect(html).not.toContain('data-testid="run-max-output-tokens"');
    expect(html).not.toContain(EXPLANATION);
    expect(html).not.toContain(DETAIL);
    expect(html).toContain(failureCause.cause === "quota" ? "the agent&#x27;s quota or credits are used up" : "the cause is unknown");
  });
});

describe("requirement review summary keeps old and marked strings verbatim (#777)", () => {
  const reviewWith = (summary: string): RequirementReviewV1 => ({
    state: "not-passed", why: "failed", autoFixRounds: 0,
    rounds: [{ roundNo: 1, tip: "a".repeat(40), runId: "run-review", at: 1, result: "failed", summary, criteria: [] }],
  });

  it("shows an old summary without adding a marker and shows the marked summary as written", async () => {
    const oldSummary = "review call failed: codex-exit-error";
    const oldHtml = renderToStaticMarkup(<RequirementReviewPanel groupId="g" review={reviewWith(oldSummary)} archived={false} revision={1} onCommand={vi.fn()} />);
    expect(oldHtml).toContain(oldSummary);
    expect(oldHtml).not.toContain("provider reported max_output_tokens");
    await i18n.changeLanguage("zh");
    const marked = `${oldSummary} — provider reported max_output_tokens`;
    const markedHtml = renderToStaticMarkup(<RequirementReviewPanel groupId="g" review={reviewWith(marked)} archived={false} revision={1} onCommand={vi.fn()} />);
    expect(markedHtml).toContain("provider reported max_output_tokens");
  });
});
