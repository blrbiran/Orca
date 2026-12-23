/**
 * #721 (spec 2026-12-19 review-accepts-test-changes, Revision 2): the requirement review's round on a tip whose acceptance
 * is `test-change-pending` classifies each changed pre-existing test file; code accepts the changes only when nothing
 * forbids it -- otherwise the person is asked, and the record says why. Driven through the real driver (reviewWorld).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { acceptanceLines } from "../../src/commands/domains/verbs.js";
import { listFlaggedDecisions } from "../../src/control/flaggedDecisions.js";
import { criteriaReviewCandidates } from "../../src/control/criteriaReview.js";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { ACCEPTANCE_DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { git } from "./fixtures/driverHarness.js";
import { allMet, reviewWorld, type ReviewWorld } from "./fixtures/reviewWorld.js";
import type { SingleCallAnswer, SingleCallSeen } from "./fixtures/singleCallAnswers.js";

const SNAP = "tests/snap.test.ts";
const BASE_SNAP = "import { expect, it } from 'vitest';\nit('writes v1', () => { expect(write()).toEqual({ version: 1 }); });\n";
// #721: the requirement adds a default field; the expected object follows it. Assertion and declaration counts are unchanged.
const AFTER_SNAP = BASE_SNAP.replace("{ version: 1 }", "{ version: 1, blockedBy: [] }");
const follows = (path = SNAP) => ({ path, verdict: "follows-requirement", criteria: ["AC1"], because: "AC1 adds blockedBy: [] to every v1 document" });

const groupBody = (w: ReviewWorld) => JSON.parse(String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Record<string, any>;
const reviewCalls = (w: ReviewWorld) => w.calls.filter((call) => call.purpose === "requirement-review");

/** Base files committed before the work; task `a` writes `changed` (and its own file), task `b` its own file. */
async function world(base: Record<string, string>, changed: Record<string, string>, answer: (call: SingleCallSeen) => SingleCallAnswer, extra: Record<string, string> = {}, requiredChecks = ["true"]) {
  const w = await reviewWorld({
    tasks: [{ taskId: "a", targetPaths: ["a", "tests/**"] }, { taskId: "b", targetPaths: ["b"] }],
    harness: { requiredChecks, files: (taskId) => (taskId === "a" ? { a: "a\n", ...changed } : { [taskId]: `${taskId}\n`, ...extra }) },
    answer,
  });
  for (const [path, content] of Object.entries(base)) {
    mkdirSync(dirname(join(w.t.repo, path)), { recursive: true });
    writeFileSync(join(w.t.repo, path), content);
    git(w.t.repo, "add", path);
  }
  git(w.t.repo, "commit", "-qm", "test base");
  return w;
}

const wait = driverWait({ deadlineMs: ACCEPTANCE_DRIVER_WAIT_MS, order: "round-first" });

/**
 * Claims and runs every ready task (as reviewWorld's runAll, with a deadline instead of a round count: a task that
 * modifies an existing test has its checks re-run at the base before it lands), then drives until `until`.
 */
async function settle(w: ReviewWorld, until: () => boolean): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    const ready = w.t.h.store.db.prepare("SELECT id FROM work_items WHERE group_id='g' AND json_extract(body,'$.status')='ready'").get();
    if (ready === undefined) break;
    replenishStartWakes({ store: w.t.h.store, admissionGate: w.t.h.deps.admissionGate });
    const delivered = await deliverScheduledStart(w.t.dispatch, "g");
    const runId = delivered.kind === "claimed" ? delivered.runId : await w.t.claim();
    await wait(w.driver, () => w.t.body(runId).drive?.cleanedUp === true);
  }
  await wait(w.driver, until);
}

describe("the requirement review accepts the test changes it can explain (#721)", { timeout: loadScaledMs(240_000) }, () => {
  it("accepts a snapshot update every criterion explains: no person, the group is done", async () => {
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows()] } }));
    try {
      await settle(w, () => w.groupStatus() === "done");
      const acceptance = groupBody(w).acceptance;
      // mutation: drop the completion call site (applyReviewTestChangeDecision in completeInTransaction) -> stays test-change-pending
      expect(acceptance).toMatchObject({ result: "passed", testChanges: { paths: [SNAP], weakeningSignals: [],
        disposition: { by: "orca-requirement-review", review: { roundNo: 1 }, tip: acceptance.tip } } });
      expect(acceptance.testChanges.disposition.note).toContain(`${SNAP} follows AC1: AC1 adds blockedBy`);
      expect(acceptance.testChanges.reviewBlockers).toBeUndefined();
      expect(reviewCalls(w)).toHaveLength(1);
      expect(reviewCalls(w)[0]!.prompt).toContain("Pre-existing test and check files this group changed (Orca's scan; mechanical weakening signals: none):");
      expect(reviewCalls(w)[0]!.prompt).toContain(`- ${SNAP}`);
      // R2.6: the reviewer is not told what Orca does with the answer.
      expect(reviewCalls(w)[0]!.prompt).not.toContain("without asking");
      const decision = readGroupActivity(w.t.h.store, "g", 500).filter((row) => row.kind === "group-acceptance").map((row) => row.body as Record<string, any>).find((row) => row.decision !== undefined);
      expect(decision?.decision).toMatchObject({ tier: 1, undo: { how: expect.stringContaining("git revert --no-edit") } });
      const lines = acceptanceLines("g", readGroupSummary(w.t.h.store, "g").acceptance as never);
      expect(lines).toContain(`test changes: accepted by requirement review round 1 on ${acceptance.tip.slice(0, 12)} (paths digest ${acceptance.testChanges.digest.slice(0, 12)}): ${SNAP}`);
      expect(lines.some((line) => line.startsWith("  undo: git revert --no-edit"))).toBe(true);
    } finally { await w.t.h.dispose(); }
  });

  // Spec 2026-12-23 (one reader), acceptance 1-3: the check passes only with the changed test, so the landing raises a flag.
  const NEEDS_CHANGE = [`grep -q blockedBy ${SNAP} || test ! -e a`];
  it("a flagged landing opens no judge, and the review's acceptance closes the flag", async () => {
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows()] } }), {}, NEEDS_CHANGE);
    const candidates: number[] = [];
    try {
      await settle(w, () => { candidates.push(criteriaReviewCandidates(w.t.h.store, () => false).length); return w.groupStatus() === "done"; });
      // mutation: drop the reviewClassifiesTests skip -> a candidate while the flag is red
      expect(Math.max(...candidates)).toBe(0);
      expect(listFlaggedDecisions(w.t.h.store, "g")).toEqual([expect.objectContaining({ source: "test-change", state: "ratified",
        ratifiedBy: "orca-requirement-review", note: expect.stringContaining(`${SNAP} follows AC1`) })]);
      expect(reviewCalls(w)[0]!.prompt).toContain("(Orca's scan; mechanical weakening signals: none)");
    } finally { await w.t.h.dispose(); }
  });

  it("a later task's rewrite of a test the group itself added is shown against its earlier version", async () => {
    const NEW = "tests/new.test.ts", V2 = BASE_SNAP.replace("{ version: 1 }", "{ version: 2 }");
    const w = await reviewWorld({
      tasks: [{ taskId: "a", targetPaths: ["a", "tests/**"] }, { taskId: "b", targetPaths: ["b", "tests/**"], dependsOn: ["a"] }],
      harness: { requiredChecks: [`test ! -e b || grep -q 'version: 2' ${NEW}`], files: (taskId): Record<string, string> => (taskId === "a" ? { a: "a\n", [NEW]: BASE_SNAP } : { b: "b\n", [NEW]: V2 }) },
      answer: () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows(NEW)] } }),
    });
    try {
      await settle(w, () => w.groupStatus() === "done");
      const { testChanges } = groupBody(w).acceptance;
      expect(testChanges).toMatchObject({ paths: [NEW], weakeningSignals: [], disposition: { by: "orca-requirement-review" }, since: { [NEW]: expect.stringMatching(/^[a-f0-9]{40}$/) } });
      // mutation: leave `since` out of the contract, or its diffs out of the section -> the removed line is not in the prompt
      expect(reviewCalls(w)[0]!.prompt).toContain("-it('writes v1', () => { expect(write()).toEqual({ version: 1 }); });");
      expect(listFlaggedDecisions(w.t.h.store, "g").map((flag) => flag.state)).toEqual(["ratified"]);
    } finally { await w.t.h.dispose(); }
  });

  it("a review asked in halves classifies the test changes in the first, which the disposition names (#777)", async () => {
    let n = 0;
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => {
      n += 1;
      if (n === 1) return { outcome: "failed", errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: "Incomplete response returned, reason: max_output_tokens" } };
      const { criteria, summary } = allMet();
      return { outcome: "complete", output: { criteria: [criteria[n - 2]!], summary, ...(n === 2 ? { testChanges: [follows()] } : {}) } };
    });
    try {
      await settle(w, () => w.groupStatus() === "done");
      const calls = reviewCalls(w);
      expect(calls.map((call) => call.prompt.includes("Pre-existing test and check files this group changed"))).toEqual([true, true, false]);
      // mutation: leave the first half's test changes out of the second call -> never accepted
      expect(w.review()!.rounds[0]!.testChanges).toMatchObject({ runId: calls[1]!.runId, blockers: [], answers: [expect.objectContaining({ path: SNAP })] });
      expect(groupBody(w).acceptance.testChanges.disposition).toMatchObject({ by: "orca-requirement-review", review: { roundNo: 1, runId: calls[1]!.runId } });
    } finally { await w.t.h.dispose(); }
  });

  it("a path the review cannot explain leaves the flag red", async () => {
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => ({ outcome: "complete", output: { ...allMet(),
      testChanges: [{ ...follows(), verdict: "unexplained", because: "no criterion asks for blockedBy" }] } }), {}, NEEDS_CHANGE);
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      expect(listFlaggedDecisions(w.t.h.store, "g")).toEqual([expect.objectContaining({ state: "flagged" })]);
    } finally { await w.t.h.dispose(); }
  });

  it("an unexplained path leaves the change to the person and names it", async () => {
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => ({ outcome: "complete", output: { ...allMet(),
      testChanges: [{ ...follows(), verdict: "unexplained", because: "no criterion asks for blockedBy" }] } }));
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      // mutation: `some` instead of the every-path rule -> accepted
      expect(groupBody(w).acceptance).toMatchObject({ result: "test-change-pending", testChanges: { reviewBlockers: { roundNo: 1, blockers: [`unexplained:${SNAP}`] } } });
      expect(acceptanceLines("g", readGroupSummary(w.t.h.store, "g").acceptance as never)).toContain(`  review round 1 did not accept them: unexplained:${SNAP}`);
      expect(readGroupSummary(w.t.h.store, "g").groupProblem?.next[0]).toContain("orca group accept-test-changes g");
    } finally { await w.t.h.dispose(); }
  });

  it("an answer that classifies nothing is asked once more, then the person decides", async () => {
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: AFTER_SNAP }, () => ({ outcome: "complete", output: allMet() }));
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      // mutation: drop the test-changes re-ask -> one call
      expect(reviewCalls(w)).toHaveLength(2);
      expect(reviewCalls(w)[1]!.prompt).toContain("give one `testChanges` entry for each listed path");
      expect(groupBody(w).acceptance.testChanges.reviewBlockers).toEqual({ roundNo: 1, blockers: [`unclassified:${SNAP}`] });
    } finally { await w.t.h.dispose(); }
  });

  it("a weakening signal is absolute: no re-ask, no acceptance, whatever the classification", async () => {
    const weak = "import { expect, it } from 'vitest';\nit('writes v1', () => { write(); });\n";
    const w = await world({ [SNAP]: BASE_SNAP }, { [SNAP]: weak }, () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows()] } }));
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      // mutation: drop the weakening-signal rule -> accepted
      expect(groupBody(w).acceptance).toMatchObject({ result: "test-change-pending",
        testChanges: { reviewBlockers: { roundNo: 1, blockers: [`weakening:fewer-assertions:${SNAP}:1->0`] } } });
      expect(reviewCalls(w)).toHaveLength(1);
    } finally { await w.t.h.dispose(); }
  });

  it("a binary test fixture is not text: decided by code, never accepted", async () => {
    const BIN = "tests/fixture.bin";
    const w = await world({ [BIN]: "a\u0000b\n" }, { [BIN]: "a\u0000c\n" }, () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows(BIN)] } }));
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      // mutation: treat a binary path as text and shown -> accepted
      expect(groupBody(w).acceptance.testChanges.reviewBlockers).toEqual({ roundNo: 1, blockers: [`not-text:${BIN}`] });
      expect(reviewCalls(w)[0]!.prompt).toContain(`- ${BIN} (not text: its diff is not shown)`);
    } finally { await w.t.h.dispose(); }
  });

  it("more than 40 changed test files are not put to the reviewer", async () => {
    const base: Record<string, string> = {}, changed: Record<string, string> = {};
    for (let n = 0; n < 41; n += 1) { base[`tests/t${n}.test.ts`] = BASE_SNAP; changed[`tests/t${n}.test.ts`] = AFTER_SNAP; }
    const w = await world(base, changed, () => ({ outcome: "complete", output: allMet() }));
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      // mutation: raise the cap check -> the section is in the prompt and the blocker is absent
      expect(reviewCalls(w)[0]!.prompt).not.toContain("Pre-existing test and check files this group changed");
      expect(groupBody(w).acceptance.testChanges.reviewBlockers).toEqual({ roundNo: 1, blockers: ["too-many-test-files:41"] });
      expect(reviewCalls(w)).toHaveLength(1);
    } finally { await w.t.h.dispose(); }
  });

  it("a test diff the main diff cut is shown whole in its own section; one too large for it is not-shown", async () => {
    const big = `${"x".repeat(100)}\n`.repeat(2_100); // b's file sorts before tests/ and fills the 200 KB main diff
    const large = BASE_SNAP + `// ${"y".repeat(100)}\n`.repeat(700); // about 72 KB of diff: above the 64 KiB section bound
    const w = await world({ [SNAP]: BASE_SNAP, "tests/large.test.ts": BASE_SNAP }, { [SNAP]: AFTER_SNAP, "tests/large.test.ts": large },
      () => ({ outcome: "complete", output: { ...allMet(), testChanges: [follows(), follows("tests/large.test.ts")] } }), { b: big });
    try {
      await settle(w, () => groupBody(w).acceptance?.testChanges?.reviewBlockers !== undefined);
      const prompt = reviewCalls(w)[0]!.prompt;
      expect(prompt).toContain("(The diff was cut at 200000 bytes; what follows was not shown to you.)");
      expect(prompt).toContain("Whole diffs of changed test files the diff above does not show in full");
      expect(prompt).toContain("{ version: 1, blockedBy: [] }");
      // mutation: count every path as shown -> accepted
      expect(groupBody(w).acceptance.testChanges.reviewBlockers).toEqual({ roundNo: 1, blockers: ["not-shown:tests/large.test.ts"] });
    } finally { await w.t.h.dispose(); }
  });
});
