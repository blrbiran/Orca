import { describe, expect, it } from "vitest";
import { withReviewEvidenceFields } from "./fixtures/singleCallAnswers.js";
import { buildReviewPrompt, classifyReviewOutput, REVIEW_DIFF_MAX_BYTES } from "../../src/control/requirementReview.js";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { allMet, CRITERIA, reviewWorld, verdicts, type ReviewWorld } from "./fixtures/reviewWorld.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Tester follow-up G spec §3.1-§3.3, §3.6-§3.8 (human: 「没有统一标准，一般会对照需求看具体实现的结果」; the playback 「同意」):
 * a requirement group created under follow-up G is reviewed against its acceptance criteria after every task is done and
 * its acceptance passed, and is done only when the review passes. A group created before the release, or not from a
 * requirement, is not reviewed. An answer that does not match the criteria, or a cannot-judge, stops the group in Problems.
 */
const settle = async (w: ReviewWorld, until: () => boolean) => {
  await w.runAll();
  await w.t.until(w.driver, until, 120);
};
const ids = CRITERIA.map((c) => c.id);

describe("the requirement review (tester follow-up G §3)", () => {
  it("a requirement group created under G is reviewed after acceptance and is done only when the review passes", async () => {
    const w = await reviewWorld();
    try {
      await settle(w, () => w.review()?.state === "passed");
      expect(w.calls.map((c) => c.purpose)).toEqual(["requirement-review"]);
      expect(w.review()!.rounds).toEqual([expect.objectContaining({ roundNo: 1, result: "passed" })]);
      await w.t.until(w.driver, () => w.groupStatus() === "done", 60);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(180000));

  it("a reviewed group is not done while its review is pending", async () => {
    const w = await reviewWorld({ answer: () => ({ outcome: "complete", output: verdicts({ AC1: "met", AC2: "cannot-judge" }) }) });
    try {
      await settle(w, () => w.review()?.state === "not-passed");
      for (let i = 0; i < 5; i += 1) await w.driver.round();
      // mutation M8a: drop the reviewSatisfied line in prerequisiteDone -> the done pass marks it done, red
      expect(w.groupStatus()).not.toBe("done");
      expect(w.review()).toMatchObject({ state: "not-passed", why: "cannot-judge" });
      expect(readGroupSummary(w.t.h.store, "g").requirementReview?.problem).toBe("requirement-review-not-passed:cannot-judge");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(180000));

  it("a group created before the release, or not from a requirement, is not reviewed", async () => {
    for (const options of [{ followupG: false }, { requirement: false }]) {
      const w = await reviewWorld(options);
      try {
        await w.runAll();
        await w.t.until(w.driver, () => w.groupStatus() === "done", 120);
        // mutation M8b: drop isFollowupG from reviewRequired -> a review call, red
        expect(w.calls).toEqual([]);
        expect(w.review()).toBeNull();
      } finally { await w.t.h.dispose(); }
    }
  }, loadScaledMs(240000));

  it("an answer that does not match the criteria is invalid", () => {
    // #544: the answer as a v2 reviewer sends it (checked, prohibition, inspected).
    const met = withReviewEvidenceFields(allMet()) as ReturnType<typeof allMet>;
    // mutation M8c: accept a missing id -> passed, red
    expect(classifyReviewOutput({ ...met, criteria: met.criteria.slice(0, 1) }, ids)).toEqual({ result: "invalid", reason: "criterion-missing:AC2" });
    expect(classifyReviewOutput({ ...met, criteria: [...met.criteria, { ...met.criteria[0]!, id: "AC9" }] }, ids)).toEqual({ result: "invalid", reason: "criterion-unknown:AC9" });
    expect(classifyReviewOutput({ ...met, criteria: [{ ...met.criteria[0]!, evidence: [] }, met.criteria[1]] }, ids)).toEqual({ result: "invalid", reason: "evidence-missing:AC1" });
    const notMet = withReviewEvidenceFields(verdicts({ AC1: "not-met", AC2: "met" })) as ReturnType<typeof verdicts>;
    expect(classifyReviewOutput({ ...notMet, criteria: [{ ...notMet.criteria[0]!, missing: null }, notMet.criteria[1]] }, ids)).toEqual({ result: "invalid", reason: "missing-unsaid:AC1" });
    expect(classifyReviewOutput(met, ids)).toMatchObject({ result: "passed" });
    // mutation M8d: treat cannot-judge as met -> passed, red
    expect(classifyReviewOutput(withReviewEvidenceFields(verdicts({ AC1: "met", AC2: "cannot-judge" })), ids)).toMatchObject({ result: "cannot-judge" });
    expect(classifyReviewOutput(withReviewEvidenceFields(verdicts({ AC1: "not-met", AC2: "cannot-judge" })), ids)).toMatchObject({ result: "cannot-judge" });
  });

  it("an invalid answer stops the group in Problems, never passes it", async () => {
    const w = await reviewWorld({ answer: () => ({ outcome: "complete", output: { criteria: [], summary: "?" } }) });
    try {
      await settle(w, () => w.review()?.state === "not-passed");
      expect(w.review()).toMatchObject({ state: "not-passed", why: "invalid", rounds: [expect.objectContaining({ result: "invalid" })] });
      expect(w.groupStatus()).not.toBe("done");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(180000));

  it("the prompt is bounded and names binaries", async () => {
    const big = "x".repeat(300_000);
    // Task b also adds an image (a NUL byte makes git call it binary).
    const w = await reviewWorld({ tasks: [{ taskId: "a" }, { taskId: "b", targetPaths: ["b", "img.png"] }],
      harness: { files: (id): Record<string, string | null> => (id === "a" ? { a: `${big}\n` } : { b: "b\n", "img.png": "\u0000PNG-BYTES-SECRET" }) } });
    try {
      await settle(w, () => w.review()?.state === "passed");
      const prompt = w.calls[0]!.prompt;
      const diff = prompt.slice(prompt.indexOf("The group's diff against its base:"));
      // mutation M8e: no cut -> the 300 KB file is in the prompt whole, red
      expect(Buffer.byteLength(diff, "utf8")).toBeLessThan(REVIEW_DIFF_MAX_BYTES + 2_000);
      expect(prompt).toContain(`The diff was cut at ${REVIEW_DIFF_MAX_BYTES} bytes`);
      expect(prompt).toContain("- AC1: a.txt says hello");
      expect(prompt).toMatch(/- A img\.png 17 [a-f0-9]{64} \(binary: named only, its bytes are not shown\)/);
      expect(prompt).not.toContain("PNG-BYTES-SECRET");
    } finally { await w.t.h.dispose(); }
    const named = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false,
      changedFiles: [{ path: "img.png", status: "A", bytes: 3, sha256: "f".repeat(64), binary: true }] });
    expect(named).toContain(`- A img.png 3 ${"f".repeat(64)} (binary: named only, its bytes are not shown)`);
    // #314: a criterion about the plan's structure is judgeable only when the accepted plan is in the prompt.
    const planned = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false, changedFiles: [],
      plan: { layers: [["a"], ["b"]], tasks: [
        { taskId: "a", title: "contract", dependsOn: [], targetPaths: ["src/a.ts"], successCondition: "a exists", checks: ["true"] },
        { taskId: "b", title: "metric", dependsOn: ["a"], targetPaths: ["src/b.ts"], successCondition: "b reads a", checks: ["node check.js"] },
      ] } });
    // mutation: drop the plan section from buildReviewPrompt -> these are absent.
    expect(planned).toContain("The accepted delivery plan");
    expect(planned).toContain("Layers (tasks in one layer may run together; every earlier layer finishes first): 1: a; 2: b");
    expect(planned).toContain("- b (metric): depends on a; writes src/b.ts; checks node check.js; success: b reads a");
  }, loadScaledMs(180000));

  it("matches dependency evidence to the criterion and requirement (#544)", () => {
    const prompt = buildReviewPrompt({
      idea: "Keep the retry adapter independent of policy evaluation.",
      statement: "backoff.js must not depend on policy.js.",
      criteria: [{ id: "AC1", text: "backoff.js must not import policy.js" }], openBranches: [], truncated: false,
      changedFiles: [{ path: "explain.js", status: "M", bytes: 31, sha256: "a".repeat(64), binary: false }],
      diff: "diff --git a/explain.js b/explain.js\n+import { policy } from './policy.js';",
    });
    expect(prompt).toContain("- AC1: backoff.js must not import policy.js");
    expect(prompt).toContain("+import { policy } from './policy.js';");
    expect(prompt).toContain("For every criterion, match the evidence to its exact subject and relation.");
    expect(prompt).toContain("For a dependency constraint, use the criterion, original requirement and agreed statement together to determine whether it describes a direct import or the transitive dependency graph.");
    expect(prompt).toContain("If those sources still permit materially different readings that would change the verdict, use cannot-judge and name the clarification needed; otherwise use your judgment for the evidence provided.");
    expect(prompt).toContain("- verdict cannot-judge: only when neither the diff, the files listed nor Orca's records above can show it;");
    expect(prompt).toContain("if the supplied material does not show the relevant subject and relation, name in `missing` which record or content would.");
  });

  // Tester #337: a criterion about a binary deliverable ("the logo is 16x32") needs the file's type and size; Orca reads
  // them from the blob it already hashes and the reviewer may cite them by path, so it is not steered to cannot-judge.
  it("names a changed binary's type and image size, read from its header (#337)", async () => {
    // A GIF header, 16x32 pixels (the NUL bytes make git call it binary).
    const w = await reviewWorld({ tasks: [{ taskId: "a" }, { taskId: "b", targetPaths: ["b", "logo.gif"] }],
      harness: { files: (id): Record<string, string | null> => (id === "a" ? { a: "a\n" } : { b: "b\n", "logo.gif": "GIF89a\u0010\u0000 \u0000\u0000PIXELS" }) } });
    try {
      await settle(w, () => w.review()?.state === "passed");
      // mutation: drop binaryFacts from groupChanges -> "(binary: named only, ...)", red
      expect(w.calls[0]!.prompt).toMatch(/- A logo\.gif 17 [a-f0-9]{64} \(binary: GIF image, 16x32 pixels; its other bytes are not shown\)/);
      expect(w.calls[0]!.prompt).not.toContain("PIXELS");
    } finally { await w.t.h.dispose(); }
    const prompt = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false,
      changedFiles: [{ path: "doc.pdf", status: "A", bytes: 9, sha256: "e".repeat(64), binary: true, kind: "PDF document (version 1.7); its page count is not read" }] });
    expect(prompt).toContain(`- A doc.pdf 9 ${"e".repeat(64)} (binary: PDF document (version 1.7); its page count is not read; its other bytes are not shown)`);
    // Review of #337: metadata is evidence only of itself (a PDF's hash does not show what it says), stated with the
    // evidence forms; the size is the stored one. mutation: drop either sentence -> red
    expect(prompt).toContain("A file's listed metadata (size, hash, type, stored pixel size) shows only those facts, never what its unshown content says.");
    expect(prompt).toContain("for a binary file, its type and stored pixel size (EXIF rotation is not read) when Orca could read them from its header");
    // A text file whose bytes start like a PDF is shown in the diff, not described by its header.
    // mutation: drop the !f.binary guard -> "(binary: PDF document ...)" on a text file, red
    const text = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false,
      changedFiles: [{ path: "notes.txt", status: "A", bytes: 5, sha256: "d".repeat(64), binary: false, kind: "PDF document; its page count is not read" }] });
    expect(text).toContain(`- A notes.txt 5 ${"d".repeat(64)}\n`);
  }, loadScaledMs(180000));

  // #542/#557: the reviewer is told the person's own text answers and the conflicts accepted with the plan, so it judges
  // the delivery against what the person decided rather than rediscovering an already-accepted conflict.
  it("carries accepted conflicts and human text answers into the review prompt (#542 #557)", () => {
    const prompt = buildReviewPrompt({
      idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false, changedFiles: [],
      humanAnswers: [{ id: "R1.Q1", question: "Keep rb-json parallel?", answer: "Keep Layer 4 fully parallel and give rb-json its own file.", recommendedAnswer: "Serialize rb-json after rb-report." }],
      acceptedConflicts: { draftNo: 2, acceptedAt: "2026-01-01T00:00:00.000Z", acceptedBy: "user:owner", entries: [{ criterion: "AC1", why: "AC1 says rb-json is serialized" }] },
    });
    // mutation: drop either section -> red
    expect(prompt).toContain("Human answers from clarification (the person's own decisions; they outrank the model's recommendation when they conflict):");
    expect(prompt).toContain("- R1.Q1: Keep rb-json parallel?");
    expect(prompt).toContain("answer: Keep Layer 4 fully parallel and give rb-json its own file.");
    expect(prompt).toContain("recommended: Serialize rb-json after rb-report.");
    expect(prompt).toContain("Conflicts accepted with draft 2 by user:owner (already known: judge the delivered work with them in mind; do not rediscover them as new findings):");
    expect(prompt).toContain("- AC1: AC1 says rb-json is serialized");
    // No such section for a group that has neither.
    const plain = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false, changedFiles: [] });
    expect(plain).not.toContain("Human answers from clarification");
    expect(plain).not.toContain("Conflicts accepted with draft");
  });

  // #640 disposition (2026-12-12): the review sees the idea's explicit shapes, the agreed forms and the accepted receipt;
  // a criterion directly about a signature records the observed parameter shape, without demanding output-changing use.
  it("carries the idea's signatures and the accepted receipt into the review prompt (#640)", () => {
    const expected = ["staleIds(issues, { now, staleAfterDays })"];
    const prompt = buildReviewPrompt({
      idea: "- `src/aging/policy.js` exports `staleIds(issues, { now, staleAfterDays })`",
      statement: "The statement writes `staleIds(issues, now, days)`.", criteria: CRITERIA, openBranches: [], diff: "", truncated: false, changedFiles: [],
      ideaShapes: [{ key: "staleIds", expected, found: [{ location: "statement", signature: "staleIds(issues, now, days)" }] }],
      acceptedIdeaShapes: { draftNo: 2, acceptedAt: "2026-01-01T00:00:00.000Z", acceptedBy: "user:owner", entries: [
        { kind: "unstated", key: "staleIds", expected, affirmedExport: true, found: [{ location: "statement", signature: "staleIds(issues, now, days)" }] },
      ] },
    });
    // mutation: drop the section or the receipt -> red
    expect(prompt).toContain("Function signatures the idea quotes, and the forms the agreed text gives:");
    expect(prompt).toContain("- staleIds: idea `staleIds(issues, { now, staleAfterDays })`; statement `staleIds(issues, now, days)`.");
    expect(prompt).toContain("When a criterion is directly about one of these signatures, its evidence item's `checked` must state the parameter shape you found at the delivered location; if the presented evidence does not show it, say what is missing in `missing`.");
    expect(prompt).toContain("A behavioral criterion need not show the signature, and a parameter need not change output.");
    expect(prompt).toContain("The original explicit signature governs unless the receipt confirms an unambiguous alternate form. An accepted omission records a gap and establishes no alternate signature.");
    expect(prompt).toContain("Signature findings accepted with draft 2 by user:owner:");
    expect(prompt).toContain("- Possible signature change for staleIds.");
    // No such section for a requirement that quotes no signature.
    const plain = buildReviewPrompt({ idea: "i", statement: "s", criteria: CRITERIA, openBranches: [], diff: "", truncated: false, changedFiles: [] });
    expect(plain).not.toContain("Function signatures the idea quotes");
  });

  it("an unfunded review is named and does not pass", async () => {
    let capped = false;
    const holder: { w?: ReviewWorld } = {};
    const w = await reviewWorld({ harness: { duringCollect: async () => {
      const t = holder.w?.t;
      if (t === undefined || capped) return;
      // The second task's collect: a spend cap reached before the review is claimed.
      if (t.h.store.db.prepare("SELECT 1 FROM work_items WHERE group_id='g' AND json_extract(body,'$.status')='done'").get() === undefined) return;
      capped = true;
      const cap = t.h.rawCommand("cap-1", 0, "set-spend-cap", { kind: "spend" } as never, { scope: "all", period: "total", tokens: 1 });
      const { withCommandContext } = await import("../../src/control/commandClient.js");
      withCommandContext(cap.commandId, { client: "web", principal: "user:owner" }, () => t.service.setSpendCap(cap as never));
    } } });
    holder.w = w;
    try {
      await settle(w, () => w.review()?.state === "not-passed");
      expect(w.review()).toMatchObject({ state: "not-passed", why: "unfunded", rounds: [expect.objectContaining({ result: "unfunded", runId: null })] });
      expect(w.calls).toEqual([]);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(180000));
});
