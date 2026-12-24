/**
 * Spec 2026-12-24 (one reader for every group): a group with no requirement review has the test changes its acceptance
 * holds read by one review round that asks only about them. Driven through the real driver over a real repository.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { reviewLines } from "../../src/commands/domains/verbs.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { endStoppedGroupCall } from "../../src/control/groupCallEnd.js";
import { listFlaggedDecisions } from "../../src/control/flaggedDecisions.js";
import { applyReviewAccept, applyReviewFix, applyReviewRerun } from "../../src/control/requirementReviewCommands.js";
import { readArchivedPlan } from "../../src/control/queries.js";
import { answersCitingThePlan, reviewScopeOf, testChangeRoundDue, testChangeRoundPossible } from "../../src/control/testChangeReading.js";
import { writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { readerCanDecide, tipAcceptanceProblem } from "../../src/control/testChangeApproval.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { groupProblemsFrom, readGroupSummary } from "../../src/panel/controlViews.js";
import { ACCEPTANCE_DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { git } from "./fixtures/driverHarness.js";
import { reviewWorld, type ReviewWorld } from "./fixtures/reviewWorld.js";
import type { SingleCallAnswer, SingleCallSeen } from "./fixtures/singleCallAnswers.js";

const SNAP = "tests/snap.test.ts";
const BASE = "import { expect, it } from 'vitest';\nit('writes v1', () => { expect(write()).toEqual({ version: 1 }); });\n";
const AFTER = BASE.replace("{ version: 1 }", "{ version: 1, blockedBy: [] }");
const NEEDS_CHANGE = [`grep -q blockedBy ${SNAP} || test ! -e a`];
const follows = (criteria = ["S1"]) => ({ path: SNAP, verdict: "follows-requirement", criteria, because: "the plan adds blockedBy" });
const answers = (...testChanges: unknown[]): SingleCallAnswer => ({ outcome: "complete", output: { testChanges } });

const body = (w: ReviewWorld) => JSON.parse(String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Record<string, any>;
const calls = (w: ReviewWorld) => w.calls.filter((call) => call.purpose === "requirement-review");
const wait = driverWait({ deadlineMs: ACCEPTANCE_DRIVER_WAIT_MS, order: "round-first" });

async function world(answer: (call: SingleCallSeen) => SingleCallAnswer | "pending", after = AFTER) {
  const w = await reviewWorld({ requirement: false, answer,
    tasks: [{ taskId: "a", targetPaths: ["a", "tests/**"] }, { taskId: "b", targetPaths: ["b"] }],
    harness: { requiredChecks: NEEDS_CHANGE, files: (taskId): Record<string, string> => (taskId === "a" ? { a: "a\n", [SNAP]: after } : { b: "b\n" }) } });
  mkdirSync(dirname(join(w.t.repo, SNAP)), { recursive: true });
  writeFileSync(join(w.t.repo, SNAP), BASE);
  git(w.t.repo, "add", SNAP); git(w.t.repo, "commit", "-qm", "test base");
  return w;
}
async function settle(w: ReviewWorld, until: () => boolean): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    if (w.t.h.store.db.prepare("SELECT id FROM work_items WHERE group_id='g' AND json_extract(body,'$.status')='ready'").get() === undefined) break;
    replenishStartWakes({ store: w.t.h.store, admissionGate: w.t.h.deps.admissionGate });
    const delivered = await deliverScheduledStart(w.t.dispatch, "g");
    const runId = delivered.kind === "claimed" ? delivered.runId : await w.t.claim();
    await wait(w.driver, () => w.t.body(runId).drive?.cleanedUp === true);
  }
  await wait(w.driver, until);
}
const pendingWith = (w: ReviewWorld, why: string) => () => w.review()?.state === "noted" && w.review()?.why === why;
const judges = (w: ReviewWorld) => w.t.h.store.db.prepare("SELECT id FROM groups WHERE id GLOB 'sysdebug-*'").all();

describe("a group with no requirement review has its test changes read once", { timeout: loadScaledMs(240_000) }, () => {
  it("accepts what the plan asked for: one call, no judge, the flag answered, the group done", async () => {
    let whileRunning: { problems: unknown[]; decidable: boolean } | null = null;
    const w = await world(() => {
      // Rule 6. mutation: drop the `reviewing` test in tipAcceptanceProblem -> a problem is asked while the round runs
      whileRunning = { problems: groupProblemsFrom("g", body(w), null), decidable: readerCanDecide(body(w).acceptance) };
      return answers(follows());
    });
    try {
      await settle(w, () => w.groupStatus() === "done");
      const { acceptance } = body(w);
      expect(acceptance).toMatchObject({ result: "passed", testChanges: { paths: [SNAP], disposition: { by: "orca-requirement-review", review: { roundNo: 1 }, tip: acceptance.tip } } });
      expect(w.review()).toMatchObject({ scope: "test-changes", state: "passed", rounds: [{ result: "passed", criteria: [] }] });
      expect(whileRunning).toEqual({ problems: [], decidable: true });
      expect(calls(w)).toHaveLength(1);
      const { goal, successConditions } = readArchivedPlan(w.t.h.store, "g").plan, { prompt } = calls(w)[0]!;
      for (const shown of [`- goal: ${goal}`, `- S1: ${successConditions[0]}`, "- task:a: ", `- ${SNAP}`, "blockedBy: []"]) expect(prompt).toContain(shown);
      expect(listFlaggedDecisions(w.t.h.store, "g")).toEqual([expect.objectContaining({ source: "test-change", state: "ratified", ratifiedBy: "orca-requirement-review" })]);
      expect(judges(w)).toEqual([]);
      expect(readGroupSummary(w.t.h.store, "g").requirementReview?.scope).toBe("test-changes");
      expect(reviewLines("g", w.review() as never)[0]).toMatch(/^test change review: passed on [0-9a-f]{12} \(round 1\)$/);
    } finally { await w.t.h.dispose(); }
  });

  it("an unexplained change is the person's: noted, no fix task, one round a tip; a re-run asks again", async () => {
    let n = 0;
    const w = await world(() => (n += 1) === 1 ? answers({ path: SNAP, verdict: "unexplained", criteria: [], because: "nothing asks for it" }) : answers(follows()));
    try {
      await settle(w, pendingWith(w, "test-change-only"));
      // mutation: drop the one-round-per-tip test -> a second call
      for (let i = 0; i < 6; i += 1) await w.driver.round();
      expect(calls(w)).toHaveLength(1);
      expect(body(w).acceptance.result).toBe("test-change-pending");
      expect(w.t.h.store.db.prepare("SELECT count(*) AS n FROM work_items WHERE group_id='g' AND id LIKE 'review-fix%'").get()!.n).toBe(0);
      expect(listFlaggedDecisions(w.t.h.store, "g")[0]!.state).toBe("flagged");
      const summary = readGroupSummary(w.t.h.store, "g");
      expect(summary.groupProblems).toEqual([expect.objectContaining({ code: "test-change-pending", next: [expect.stringContaining("accept-test-changes g"), expect.stringContaining("group review-rerun g")] })]);
      expect(summary.requirementReview?.note).toBeUndefined();
      expect(reviewLines("g", w.review() as never).join("\n")).not.toContain("review-accept");
      const command = (verb: string, payload: object) => w.t.h.command(verb as never, payload as never) as never;
      expect(applyReviewAccept({ store: w.t.h.store }, command("review-accept", { note: "x" }))).toMatchObject({ error: { code: "requirement-review-not-open" } });
      expect(applyReviewFix({ store: w.t.h.store }, command("review-fix", { goal: "x" }))).toMatchObject({ error: { code: "requirement-review-not-open" } });
      expect(applyReviewRerun({ store: w.t.h.store }, command("review-rerun", { note: "look at S1" }))).not.toHaveProperty("error");
      await wait(w.driver, () => w.groupStatus() === "done");
      expect(calls(w)).toHaveLength(2);
      expect(calls(w)[1]!.prompt).toContain("look at S1");
      expect(body(w).acceptance.testChanges.disposition.review.roundNo).toBe(2);
    } finally { await w.t.h.dispose(); }
  });

  it("an answer citing an id the plan does not have is asked once more, then left to the person", async () => {
    const w = await world(() => answers(follows(["AC9"])));
    try {
      await settle(w, pendingWith(w, "invalid"));
      expect(calls(w)).toHaveLength(2);
      // mutation: drop `scope` from the second call's contract -> it is asked as a requirement review
      expect(calls(w)[1]!.responseSchema).toEqual(calls(w)[0]!.responseSchema);
      expect(calls(w)[1]!.prompt).toContain("citing only ids listed above");
      expect(body(w).acceptance.result).toBe("test-change-pending");
    } finally { await w.t.h.dispose(); }
  });

  it("a call cut at the output cap is a failed round, not one asked in halves", async () => {
    const w = await world(() => ({ outcome: "failed", errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: "Incomplete response returned, reason: max_output_tokens" } }));
    try {
      await settle(w, pendingWith(w, "failed"));
      expect(calls(w)).toHaveLength(1);
      expect(tipAcceptanceProblem(body(w))).toBe("test-change-pending");
    } finally { await w.t.h.dispose(); }
  });

  it("with the switch off nobody reads; on again, a round that cannot be claimed or asked ends for the person", async () => {
    const w = await world(() => "pending");
    const { store } = w.t.h;
    const enable = (criteriaReview: boolean) => store.transaction(() => writeRepositorySettingsBody(store, "repo", { workspaceMode: "worktree", revision: 1, criteriaReview }));
    const rerun = () => { const answer = applyReviewRerun({ store }, w.t.h.command("review-rerun" as never, { note: "again" } as never) as never); if ("error" in answer) throw new Error(JSON.stringify(answer)); };
    const last = () => w.review()!.rounds.at(-1)!;
    try {
      enable(false);
      await settle(w, () => body(w).acceptance?.result === "test-change-pending");
      for (let i = 0; i < 6; i += 1) await w.driver.round();
      expect([w.review(), calls(w)]).toEqual([null, []]);

      // The claim itself fails for a reason no retry changes: no work run names its execution profile.
      const profiles = store.db.prepare("SELECT id, body FROM runs WHERE group_id='g'").all().map((row) => ({ id: row.id!, body: String(row.body) }));

      const setRuns = (edit: (text: string) => string) => { for (const row of profiles) store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(edit(row.body), row.id); };
      setRuns((text) => { const run = JSON.parse(text) as Record<string, unknown>; delete run.executionProfile; return JSON.stringify(run); });
      enable(true);
      // mutation: leave `claiming` unset for this scope -> no record, tried again every round
      await wait(w.driver, pendingWith(w, "failed"));
      expect(w.review()).toMatchObject({ scope: "test-changes", rounds: [{ result: "failed", runId: null, summary: "requirement-review-profile" }] });
      setRuns((text) => text);

      // A call stopped before it was prepared, then one stopped before its answer was used.
      const reviewRun = () => JSON.parse(String(store.db.prepare("SELECT body FROM runs WHERE group_id='g' AND work_item_id LIKE 'requirement-review-%' ORDER BY rowid DESC").get()!.body));
      for (const [prepared, summary] of [[false, "could not be prepared"], [true, "stopped before its answer was used"]] as const) {
        rerun();
        await wait(w.driver, () => w.review()?.state === "reviewing" && (reviewRun().drive?.prepared === true || !prepared));
        const run = reviewRun();
        expect(store.transaction(() => endStoppedGroupCall(store, prepared ? run : { ...run, executionId: null, drive: { ...run.drive, prepared: false } }))).toBe(true);
        store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(run.runId);
        expect(w.review()).toMatchObject({ scope: "test-changes", state: "noted", why: "failed" });
        expect(last().summary).toContain(summary);
      }

      // No reader may decide now: the re-run is refused by name instead of waiting for a round that never comes.
      enable(false);
      expect(rerun).toThrow("requirement-review-not-open");
      expect(body(w).acceptance.result).toBe("test-change-pending");
      expect(tipAcceptanceProblem(body(w))).toBe("test-change-pending");
    } finally { await w.t.h.dispose(); }
  });

  it("a group that cannot fund the round keeps the person's question, with the round named unfunded", async () => {
    const w = await world(() => answers(follows()));
    const { store } = w.t.h;
    try {
      store.transaction(() => writeRepositorySettingsBody(store, "repo", { workspaceMode: "worktree", revision: 1, criteriaReview: false }));
      await settle(w, () => body(w).acceptance?.result === "test-change-pending");
      const cap = w.t.h.rawCommand("cap-1", 0, "set-spend-cap", { kind: "spend" } as never, { scope: "all", period: "total", tokens: 1 });
      withCommandContext(cap.commandId, { client: "web", principal: "user:owner" }, () => w.t.service.setSpendCap(cap as never));
      store.transaction(() => writeRepositorySettingsBody(store, "repo", { workspaceMode: "worktree", revision: 2, criteriaReview: true }));
      await wait(w.driver, pendingWith(w, "unfunded"));
      expect(w.review()).toMatchObject({ scope: "test-changes", rounds: [{ result: "unfunded", runId: null }] });
      expect(calls(w)).toEqual([]);
      expect(tipAcceptanceProblem(body(w))).toBe("test-change-pending");
    } finally { await w.t.h.dispose(); }
  });

  it("a weakening signal is never put to a reader", async () => {
    const w = await world(() => answers(follows()), "import { it } from 'vitest';\nit('writes v1', () => { write(); /* blockedBy */ });\n");
    try {
      await settle(w, () => body(w).acceptance?.result === "test-change-pending");
      for (let i = 0; i < 6; i += 1) await w.driver.round();
      expect(calls(w)).toEqual([]);
      expect(w.review()).toBeNull();
      expect(readGroupSummary(w.t.h.store, "g").groupProblems?.[0]?.next).toEqual([expect.stringContaining("accept-test-changes")]);
      expect(judges(w)).toEqual([]);
    } finally { await w.t.h.dispose(); }
  });

  it("which groups, and when, from the records alone", async () => {
    const w = await reviewWorld({ requirement: false });
    const { store } = w.t.h;
    try {
      const tip = "a".repeat(40);
      const pending = (changes: object = {}) => ({ ...body(w), acceptance: { tip, result: "test-change-pending", testChanges: { paths: [SNAP], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed", ...changes } } });
      expect(reviewScopeOf(store, "g", pending())).toBe("test-changes");
      for (const other of [{ status: "done" }, { systemDebug: { source: { kind: "ladder" } } }, { flow: { role: "child" } }, { dirWorkspace: { dir: "/x", vaultId: "a".repeat(64) } }]) {
        expect(reviewScopeOf(store, "g", { ...pending(), ...other }), JSON.stringify(other)).toBeNull();
      }
      expect(testChangeRoundDue(store, pending(), null)).toBe(true);
      for (const no of [{ pendingResult: "failed" }, { weakeningSignals: ["x"] }, { paths: Array.from({ length: 41 }, (_, i) => `t${i}`) }, { disposition: { by: "p" } }]) {
        expect(testChangeRoundDue(store, pending(no), null), JSON.stringify(no)).toBe(false);
      }
      const round = (at: string) => ({ roundNo: 1, tip: at, runId: null, at: 1, result: "failed" as const, criteria: [], summary: "" });
      const review = (state: "noted" | "pending" | "reviewing", at = tip) => ({ scope: "test-changes" as const, state, rounds: [round(at)], autoFixRounds: 0 });
      expect([review("noted"), review("noted", "b".repeat(40)), review("pending"), review("reviewing", "b".repeat(40))].map((r) => testChangeRoundDue(store, pending(), r))).toEqual([false, true, true, false]);
      // Rule 6 hides only what a running round can decide.
      const problem = (changes: object, state: "noted" | "reviewing") => tipAcceptanceProblem({ ...pending(changes), requirementReview: review(state) });
      expect([problem({}, "reviewing"), problem({}, "noted"), problem({ weakeningSignals: ["x"] }, "reviewing")]).toEqual([null, "test-change-pending", "test-change-pending"]);
      const delivered = { ...body(w), requirementReview: review("reviewing"), integration: undefined, deliveredAcceptance: { tip, commit: tip, result: "test-change-pending", testChanges: pending().acceptance.testChanges } };
      expect(tipAcceptanceProblem(delivered)).toBeNull();
      store.transaction(() => writeRepositorySettingsBody(store, "repo", { workspaceMode: "worktree", revision: 1, criteriaReview: false }));
      expect(testChangeRoundPossible(store, pending())).toBe(false);
    } finally { await w.t.h.dispose(); }
  });

  it("an answer counts only when every id it cites is the plan's, and a following one cites at least one", () => {
    const plan = [{ id: "goal", text: "g" }, { id: "S1", text: "s" }];
    const a = (criteria: string[], verdict: "follows-requirement" | "unexplained" = "follows-requirement") => ({ path: "t", verdict, criteria, because: "b" });
    expect(answersCitingThePlan([a(["S1"]), a(["S1", "S2"]), a([]), a([], "unexplained")], plan)).toEqual([a(["S1"]), a([], "unexplained")]);
  });
});
