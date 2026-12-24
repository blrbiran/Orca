import { describe, expect, it } from "vitest";
import { withCommandContext } from "../../src/control/commandClient.js";
import { reviewWorld, type ReviewWorld } from "./fixtures/reviewWorld.js";
import type { SingleCallAnswer, SingleCallSeen } from "./fixtures/singleCallAnswers.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * #777 (spec 2026-12-23 review-split-on-output-cap): a requirement review whose whole call was cut at the provider's
 * output cap is asked again in two halves, and code joins them into the round's one answer.
 */
const CUT: SingleCallAnswer = { outcome: "failed", errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: "Incomplete response returned, reason: max_output_tokens" } };
const THREE = [{ id: "AC1", text: "a.txt says hello" }, { id: "AC2", text: "b.txt says world" }, { id: "AC3", text: "both end in a newline" }];
/** The ids a half's prompt asks, or null for a whole call. */
const asked = (call: SingleCallSeen): string[] | null => /Exactly these criterion ids must appear, once each: (.+)\./.exec(call.prompt)?.[1]?.split(", ") ?? null;
type Verdict = "met" | "not-met" | "cannot-judge";
const reply = (ids: readonly string[], verdicts: Record<string, Verdict> = {}, extra: Record<string, unknown> = {}): SingleCallAnswer => ({ outcome: "complete", output: { criteria: ids.map((id) => {
  const verdict = verdicts[id] ?? "met";
  return { id, verdict, evidence: verdict === "cannot-judge" ? [] : [{ path: "a", line: 1 }], missing: verdict === "met" ? null : `${id} is not shown`, fixableBy: "work", ...extra };
}), summary: `reviewed ${ids.join(" ")}` } });

const reviewCalls = (w: ReviewWorld) => w.calls.filter((call) => call.purpose === "requirement-review");
const results = (w: ReviewWorld) => w.t.h.store.db.prepare("SELECT body FROM activity WHERE group_id='g' AND kind='requirement-review' ORDER BY rowid").all()
  .map((row) => (JSON.parse(String(row.body)) as { result: string }).result);

/** Runs the group until its first review round is written, then three more rounds: a further call would show. */
async function review(answer: (call: SingleCallSeen, n: number, w: ReviewWorld) => SingleCallAnswer, options: { criteria?: typeof THREE; newDriver?: boolean } = {}): Promise<ReviewWorld> {
  let n = 0;
  const holder: { w?: ReviewWorld } = {};
  const w = await reviewWorld({ tasks: [{ taskId: "a" }], criteria: options.criteria ?? THREE, answer: (call) => answer(call, n += 1, holder.w!) });
  holder.w = w;
  try {
    await w.runAll();
    if (options.newDriver === true) {
      await w.t.until(w.driver, () => results(w).includes("split"), 120);
      await w.t.until(w.t.driver(), () => (w.review()?.rounds.length ?? 0) > 0, 120);
    } else await w.t.until(w.driver, () => (w.review()?.rounds.length ?? 0) > 0, 120);
    for (let i = 0; i < 3; i += 1) await w.driver.round();
    return w;
  } catch (error) { await w.t.h.dispose(); throw error; }
}

describe("a cut review is asked in two halves (#777)", { timeout: loadScaledMs(180_000) }, () => {
  it("both met: one passed round with every criterion in order, also when a new driver takes over", async () => {
    const w = await review((call, n) => n === 1 ? CUT : reply(asked(call)!), { newDriver: true });
    try {
      expect(reviewCalls(w).map(asked)).toEqual([null, ["AC1", "AC2"], ["AC3"]]);
      // mutation: drop `first` at the join -> AC3 alone, invalid
      expect(w.review()).toMatchObject({ state: "passed", rounds: [{ roundNo: 1, result: "passed", runId: reviewCalls(w)[2]!.runId, summary: "reviewed AC1 AC2\nreviewed AC3" }] });
      expect(w.review()!.rounds[0]!.criteria.map((c) => [c.id, c.verdict])).toEqual([["AC1", "met"], ["AC2", "met"], ["AC3", "met"]]);
      expect(results(w)).toEqual(["split", "passed"]);
      const [whole, ...halves] = reviewCalls(w).map((call) => call.prompt);
      expect(whole).toContain("answer for every criterion, by its id.");
      for (const prompt of halves) {
        expect(prompt).toContain("- AC1: a.txt says hello\n- AC2: b.txt says world\n- AC3: both end in a newline");
        expect(prompt).not.toMatch(/answer for every criterion|Every criterion id above/);
      }
    } finally { await w.t.h.dispose(); }
  });

  it.each([["AC1", "not-met"], ["AC3", "not-met"], ["AC1", "cannot-judge"]] as const)("%s %s in its half decides the joined round once", async (id, verdict) => {
    const w = await review((call, n) => n === 1 ? CUT : reply(asked(call)!, { [id]: verdict }));
    try {
      // mutation: settle the first half alone -> two calls
      expect(reviewCalls(w)).toHaveLength(3);
      expect(w.review()).toMatchObject({ rounds: [{ result: verdict }], ...(verdict === "not-met" ? { state: "fixing", autoFixRounds: 1 } : { state: "not-passed", why: "cannot-judge" }) });
      expect(w.review()!.rounds[0]!.criteria.filter((c) => c.verdict !== "met").map((c) => c.id)).toEqual([id]);
    } finally { await w.t.h.dispose(); }
  });

  it.each([
    { name: "the first half cut again", answers: [CUT], result: "failed", summary: /max_output_tokens \(asked in halves after the output cap; this one asked AC1, AC2\)$/ },
    { name: "the second half cut again", answers: [reply(["AC1", "AC2"]), CUT], result: "failed", summary: /this one asked AC3\)$/ },
    { name: "a half in a broken shape", answers: [{ outcome: "failed", errorCode: "single-call-output-invalid" }], result: "failed", summary: /single-call-output-invalid \(asked in halves/ },
    { name: "a half that answers the other half's id", answers: [reply(["AC1", "AC2", "AC3"])], result: "invalid", summary: /criterion-unknown:AC3/ },
  ] as Array<{ name: string; answers: SingleCallAnswer[]; result: string; summary: RegExp }>)("$name ends the round, with no verdict and no further call", async ({ answers, result, summary }) => {
    // mutation: allow splitting a half, or check coverage against all ids -> another call or another reason
    const w = await review((_call, n) => n === 1 ? CUT : answers[n - 2] ?? reply(["AC3"]));
    try {
      expect(reviewCalls(w)).toHaveLength(answers.length + 1);
      expect(w.review()).toMatchObject({ state: "not-passed", why: result, rounds: [{ result, criteria: [], summary: expect.stringMatching(summary) }] });
    } finally { await w.t.h.dispose(); }
  });

  it("one criterion, or another provider failure, is not split; a cut re-ask is", async () => {
    const one = await review(() => CUT, { criteria: THREE.slice(0, 1) });
    try { expect(reviewCalls(one)).toHaveLength(1); } finally { await one.t.h.dispose(); }
    // mutation: split on any failure -> two calls
    const other = await review(() => ({ ...CUT, failureCause: { cause: "unknown", detail: "upstream connection closed" } }));
    try { expect(reviewCalls(other)).toHaveLength(1); } finally { await other.t.h.dispose(); }
    const again = await review((call, n) => n === 1 ? { outcome: "failed", errorCode: "single-call-output-invalid" } : n === 2 ? CUT : reply(asked(call)!));
    try {
      expect(results(again)).toEqual(["asked-again", "split", "passed"]);
      expect(reviewCalls(again)).toHaveLength(4);
    } finally { await again.t.h.dispose(); }
  });

  it("a second half that cannot be claimed fails the round and names what nobody reviewed", async () => {
    // mutation: settle the first half's verdicts when the second is refused -> passed
    const w = await review((call, n, world) => {
      if (n === 1) return CUT;
      const cap = world.t.h.rawCommand("cap-1", 0, "set-spend-cap", { kind: "spend" } as never, { scope: "all", period: "total", tokens: 1 });
      withCommandContext(cap.commandId, { client: "web", principal: "user:owner" }, () => world.t.service.setSpendCap(cap as never));
      return reply(asked(call)!);
    });
    try {
      expect(reviewCalls(w)).toHaveLength(2);
      expect(w.review()!.rounds).toEqual([expect.objectContaining({ result: "failed", criteria: [], summary: expect.stringContaining("review-half-unasked:AC3") })]);
    } finally { await w.t.h.dispose(); }
  });

  it("a prohibition the first half left unlisted stays unverified in the joined round", async () => {
    const w = await review((call, n) => n === 1 ? CUT : asked(call)!.includes("AC1") ? reply(asked(call)!, {}, { prohibition: true }) : reply(asked(call)!));
    try {
      // mutation: drop the first half's lint at the join -> no `unverified`
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds[0]!.criteria.map((c) => c.unverified)).toEqual([["prohibition-unlisted"], ["prohibition-unlisted"], undefined]);
    } finally { await w.t.h.dispose(); }
  });
});
