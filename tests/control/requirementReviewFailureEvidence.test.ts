import { describe, expect, it } from "vitest";
import { readControlGroup, readControlRecovery } from "../../src/panel/controlViews.js";
import { isMaxOutputTokensReviewFailure } from "../../src/control/singleCallFailure.js";
import { isMaxOutputTokensFailureCause } from "../../src/shared/reviewFailureEvidence.js";
import { allMet, CRITERIA, reviewWorld, type ReviewWorld } from "./fixtures/reviewWorld.js";
import type { SingleCallAnswer } from "./fixtures/singleCallAnswers.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const DETAIL = "Incomplete response returned, reason: max_output_tokens";
const EXACT = { outcome: "failed", errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: DETAIL } } as const;
const GENERIC = "review call failed: codex-exit-error";
const MARKED = `${GENERIC} — provider reported max_output_tokens`;
const runCause = { ...EXACT.failureCause, phase: null, retries: 0 };

/** `criteria`: one for a cut call, which a round of several asks again in halves (requirementReviewSplit.test.ts). */
async function driveReview(answer: SingleCallAnswer, check: (world: ReviewWorld, runId: string) => void, criteria?: typeof CRITERIA) {
  const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => answer, ...(criteria === undefined ? {} : { criteria }) });
  try {
    const store = w.t.h.store;
    const activeReviewRun = () => store.db.prepare("SELECT id, active FROM runs WHERE group_id='g' AND work_item_id='requirement-review-r1' ORDER BY rowid").get();
    await w.runAll();
    await w.t.until(w.driver, () => {
      const row = activeReviewRun();
      return row !== undefined && (row.active === 0 || w.t.body(String(row.id)).state === "blocked");
    }, 120);
    for (let i = 0; i < 3; i += 1) await w.driver.round();
    // A second claim, even before the provider sees it, would change the run count.
    const runs = store.db.prepare("SELECT id FROM runs WHERE group_id='g' AND work_item_id='requirement-review-r1'").all();
    expect(runs).toHaveLength(1);
    check(w, String(runs[0]!.id));
  } finally { await w.t.h.dispose(); }
}

const runView = (w: ReviewWorld, runId: string) => readControlGroup(w.t.h.store, "epoch", "g").runs.find((run) => run.runId === runId);

function expectFailedRound(w: ReviewWorld, runId: string, summary: string) {
  expect.soft(w.review()).toMatchObject({ state: "not-passed", why: "failed", autoFixRounds: 0,
    rounds: [{ runId, result: "failed", criteria: [], summary }] });
  expect(w.review()?.rounds[0]).not.toHaveProperty("fixTaskId");
  expect(w.groupStatus()).not.toBe("done");
}

describe("the shared exact max_output_tokens matcher", () => {
  const exact = { outcome: "failed" as const, errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: ` ${DETAIL}\n` } };

  it("matches the complete saved shape with surrounding whitespace and normalized code only", () => {
    expect(isMaxOutputTokensReviewFailure("codex-exit-error", exact)).toBe(true);
    expect(isMaxOutputTokensFailureCause({ cause: "unknown", detail: DETAIL })).toBe(true);
    expect(isMaxOutputTokensReviewFailure("codex-exit-error", { ...exact, errorCode: "codex-exit-error:exit" })).toBe(true);
  });

  it.each([
    ["old record without a cause", "codex-exit-error", { outcome: "failed" as const, errorCode: "codex-exit-error", failureCause: null }],
    ["old/unmarked detail", "codex-exit-error", { ...exact, failureCause: { cause: "unknown", detail: "provider finished" } }],
    ["summary marker only", "codex-exit-error", { ...exact, failureCause: { cause: "unknown", detail: "provider reported max_output_tokens" } }],
    ["success with phrase in answer", "codex-exit-error", { ...exact, outcome: "complete" as const }],
    ["aborted call", "codex-exit-error", { ...exact, outcome: "aborted" as const }],
    ["partial detail", "codex-exit-error", { ...exact, failureCause: { cause: "unknown", detail: "max_output_tokens" } }],
    ["different message", "codex-exit-error", { ...exact, failureCause: { cause: "unknown", detail: `${DETAIL} in answer` } }],
    ["wrong cause", "codex-exit-error", { ...exact, failureCause: { cause: "quota", detail: DETAIL } }],
    ["wrong normalized code", "codex-turn-failed", exact],
    ["valid JSON is not an exit error", "codex-exit-error", { ...exact, errorCode: "single-call-output-invalid" }],
  ] as Array<[string, string, { outcome: "failed" | "complete" | "aborted"; errorCode: string; failureCause: { cause: string; detail: string | null } | null }]>)(
    "rejects %s", (_label, failure, facts) => expect(isMaxOutputTokensReviewFailure(failure, facts)).toBe(false));

  it("keeps the fixed detail matcher exact and the cause typed unknown", () => {
    expect(isMaxOutputTokensFailureCause(null)).toBe(false);
    expect(isMaxOutputTokensFailureCause(undefined)).toBe(false);
    expect(isMaxOutputTokensFailureCause({ cause: "unknown", detail: null })).toBe(false);
    expect(isMaxOutputTokensFailureCause({ cause: "unknown", detail: `${DETAIL}.` })).toBe(false);
    expect(isMaxOutputTokensFailureCause({ detail: DETAIL })).toBe(false);
  });
});

describe("saved requirement-review failure evidence (#777)", { timeout: loadScaledMs(180_000) }, () => {
  it("keeps the exact saved Codex failure in a completed round and run", async () => {
    await driveReview(EXACT, (w, runId) => {
      expectFailedRound(w, runId, MARKED);
      expect.soft(runView(w, runId)).toMatchObject({ state: "settled-restartable", failureCause: runCause });
      expect(w.t.h.store.db.prepare("SELECT 1 FROM outbox WHERE id=?").get(`single-call-result:g:${runId}`)).toBeDefined();
    }, CRITERIA.slice(0, 1));
  });

  it("matches the full detail with surrounding whitespace and the normalized code", async () => {
    await driveReview({ ...EXACT, errorCode: "codex-exit-error:exit", failureCause: { cause: "unknown", detail: ` \t${DETAIL}\r\n` } },
      (w, runId) => {
        expectFailedRound(w, runId, MARKED);
        expect(runView(w, runId)?.failureCause).toEqual(runCause);
      }, CRITERIA.slice(0, 1));
  });

  it.each([
    { name: "old record without a cause", answer: { outcome: "failed" }, summary: GENERIC, cause: null },
    { name: "null detail", answer: { ...EXACT, failureCause: { cause: "unknown", detail: null } }, summary: GENERIC, cause: { ...runCause, detail: null } },
    { name: "empty detail", answer: { ...EXACT, failureCause: { cause: "unknown", detail: " \t " } }, summary: GENERIC, cause: { ...runCause, detail: null } },
    { name: "partial detail", answer: { ...EXACT, failureCause: { cause: "unknown", detail: "max_output_tokens" } }, summary: GENERIC, cause: { ...runCause, detail: "max_output_tokens" } },
    { name: "quoted fragment and private path", answer: { ...EXACT, failureCause: { cause: "unknown", detail: `other error: ${DETAIL} /private/fixture/prompt.json` } }, summary: GENERIC, cause: { ...runCause, detail: expect.stringContaining("other error") } },
    { name: "different casing", answer: { ...EXACT, failureCause: { cause: "unknown", detail: DETAIL.toLowerCase() } }, summary: GENERIC, cause: { ...runCause, detail: DETAIL.toLowerCase() } },
    { name: "extra punctuation", answer: { ...EXACT, failureCause: { cause: "unknown", detail: `${DETAIL}.` } }, summary: GENERIC, cause: { ...runCause, detail: `${DETAIL}.` } },
    { name: "different failure", answer: { ...EXACT, failureCause: { cause: "unknown", detail: "upstream connection closed" } }, summary: GENERIC, cause: { ...runCause, detail: "upstream connection closed" } },
    { name: "wrong cause", answer: { ...EXACT, failureCause: { cause: "quota", detail: DETAIL } }, summary: GENERIC, cause: { cause: "quota", phase: null, retries: 0, detail: DETAIL } },
    { name: "wrong code", answer: { ...EXACT, errorCode: "codex-turn-failed" }, summary: "review call failed: codex-turn-failed", cause: runCause },
    { name: "aborted outcome", answer: { ...EXACT, outcome: "aborted" }, summary: GENERIC, cause: runCause },
  ] satisfies Array<{ name: string; answer: SingleCallAnswer; summary: string; cause: unknown }>)("keeps the generic summary for $name", async ({ answer, summary, cause }) => {
    await driveReview(answer, (w, runId) => {
      expectFailedRound(w, runId, summary);
      expect(runView(w, runId)?.failureCause).toEqual(cause);
    });
  });

  it("keeps the successful verdict when the answer quotes the provider phrase", async () => {
    const summary = `The requirement's help text includes \"${DETAIL}\".`;
    await driveReview({ outcome: "complete", output: { ...allMet(), summary } }, (w, runId) => {
      expect(w.review()).toMatchObject({ state: "passed", rounds: [{ runId, result: "passed", summary }] });
      expect(runView(w, runId)?.failureCause).toBeNull();
    });
  });

  it("bounds saved detail at a UTF-8 boundary", async () => {
    await driveReview({ ...EXACT, failureCause: { cause: "unknown", detail: "界".repeat(169) + "a🐋tail" } }, (w, runId) => {
      expectFailedRound(w, runId, GENERIC);
      const detail = runView(w, runId)?.failureCause?.detail;
      expect(detail).toBe(`${"界".repeat(169)}a…`);
      expect(Buffer.byteLength(detail!, "utf8")).toBeLessThanOrEqual(512);
    });
  });

  it("keeps a single-line run detail with credentials and private paths redacted", async () => {
    const secret = "synthetic-credential-12345";
    const privatePath = "/private/fixture/prompt.json";
    const detail = `provider error\r\nAPI_KEY=${secret}\t${privatePath}\u001b[31m\u0085\u2028line`;
    await driveReview({ ...EXACT, failureCause: { cause: "unknown", detail } }, (w, runId) => {
      expectFailedRound(w, runId, GENERIC);
      const saved = runView(w, runId)?.failureCause?.detail;
      expect(saved).toContain("provider error");
      expect(saved).toContain("line");
      expect(saved).not.toContain(secret);
      expect(saved).not.toContain(privatePath);
      expect(saved).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u);
    });
  });

  it("keeps the cause on a C-blocked run while review and accounting stay open", async () => {
    await driveReview({ ...EXACT, tokens: null }, (w, runId) => {
      expect(w.review()).toMatchObject({ state: "reviewing", rounds: [], autoFixRounds: 0 });
      expect(w.groupStatus()).not.toBe("done");
      expect(w.t.body(runId)).toMatchObject({ unknown: { work: true }, drive: { blockedAt: "C" } });
      expect.soft(runView(w, runId)).toMatchObject({ state: "blocked", blockedReason: "requirement-review-usage-unknown:codex-exit-error", failureCause: runCause });
      expect(w.t.body(runId)).not.toHaveProperty("singleCallSettlement");
      const recovery = readControlRecovery(w.t.h.store, "epoch");
      expect(recovery.blockedCalls?.find((row) => row.runId === runId)).toMatchObject({ next: `orca recovery retry --run ${runId} --acknowledge charge-remaining-grant --as-person` });
      expect(recovery.terminalRuns?.find((row) => row.runId === runId)).toBeUndefined();
      expect(w.t.h.store.db.prepare("SELECT 1 FROM outbox WHERE id=?").get(`single-call-result:g:${runId}`)).toBeUndefined();
    });
  });
});
