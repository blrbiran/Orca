import { describe, expect, it } from "vitest";
import { withCommandContext } from "../../src/control/commandClient.js";
import { reviewWorld, verdicts, type ReviewWorld } from "./fixtures/reviewWorld.js";
import { readControlRecovery, readGroupSummary } from "../../src/panel/controlViews.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readConfirmedTaskExecution } from "../../src/control/executionSnapshot.js";
import { fixTaskAllowlist } from "../../src/control/requirementReview.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Tester follow-up G spec §3.5: a requirement review that did not pass waits for a person or an orchestrating agent --
 * accept the group as it is (it is then done), run the review again with a note for the reviewer, or open a fix task by
 * hand (which does not use up an automatic round). Each is refused by name unless the review did not pass.
 */
const asAgent = <T>(commandId: string, fn: () => T): T => withCommandContext(commandId, { client: "cli", principal: "agent:cli" }, fn);
const refusal = (answer: unknown) => (answer as { error?: { code: string; message: string } }).error ?? null;

async function notPassed(answers: Array<Record<string, unknown>> = [verdicts({ AC1: "met", AC2: "cannot-judge" })], files?: (id: string) => Record<string, string | null>): Promise<ReviewWorld> {
  const queue = [...answers];
  const w = await reviewWorld({ ...(files === undefined ? {} : { harness: { files } }), answer: () => ({ outcome: "complete", output: queue.shift() ?? verdicts({ AC1: "met", AC2: "met" }) }) });
  await w.runAll();
  await w.t.until(w.driver, () => w.review()?.state === "not-passed", 120);
  return w;
}

const asPerson = <T>(commandId: string, fn: () => T): T => withCommandContext(commandId, { client: "web", principal: "user:owner" }, fn);

const FIX_CHECK = `test "$(cat a 2>/dev/null)" != rejected`;

async function fixingWorld(): Promise<ReviewWorld> {
  const w = await reviewWorld({ harness: { sealedOwnerProof: true, requiredChecks: [FIX_CHECK],
    files: (taskId) => taskId === "review-fix-1" ? { a: "rejected\n" } : { [taskId]: `${taskId}\n` },
    behaviour: (taskId) => taskId === "review-fix-1" ? "exhausted" : "succeed" },
    answer: () => ({ outcome: "complete", output: verdicts({ AC1: "not-met", AC2: "met" }) }) });
  await w.runAll();
  await w.t.until(w.driver, () => w.review()?.state === "fixing", 120);
  return w;
}

async function exhaustFix(w: ReviewWorld): Promise<string> {
  replenishStartWakes({ store: w.t.h.store, admissionGate: w.t.h.deps.admissionGate });
  const delivery = await deliverScheduledStart(w.t.dispatch, "g");
  if (delivery.kind !== "claimed") throw new Error(`fix claim: ${JSON.stringify(delivery)}`);
  const runId = delivery.runId;
  await w.t.until(w.driver, () => w.t.body(runId).state === "blocked", 60);
  expect(w.t.body(runId)).toMatchObject({ taskId: "review-fix-1", drive: { blockedReason: "terminal:exhausted", outcome: "exhausted" } });
  return runId;
}

describe("the requirement review's exits (tester follow-up G §3.5)", () => {
  it("accept as is makes a not-passed group done, by an agent too", async () => {
    const w = await notPassed();
    try {
      const command = w.t.h.command("review-accept", { note: "AC2 is checked by hand" });
      expect(asAgent(command.commandId, () => w.t.service.reviewAccept(command))).toMatchObject({ result: { kind: "review-accepted" } });
      // mutation M10a: accept without setting the state -> never done, red
      expect(w.review()).toMatchObject({ state: "accepted", accepted: { by: "agent:cli", note: "AC2 is checked by hand" } });
      await w.t.until(w.driver, () => w.groupStatus() === "done", 60);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));

  it("only a person can accept after the exhausted fix's accounting closes and its attempt is no longer pending", async () => {
    const w = await fixingWorld();
    try {
      const accept = () => {
        const command = w.t.h.command("review-accept", { note: "the exhausted fix cannot continue" });
        return asPerson(command.commandId, () => w.t.service.reviewAccept(command));
      };
      const runId = await exhaustFix(w);
      const before = readControlRecovery(w.t.h.store, "epoch");
      expect(before.reviewFixStops).toEqual([expect.objectContaining({ taskId: "review-fix-1", reason: "terminal:exhausted",
        next: [`orca group close-run g --run ${runId}`] })]);
      expect(refusal(accept())).toMatchObject({ message: expect.stringContaining(`orca group close-run g --run ${runId}`) });
      expect(w.t.service.closeRun(w.t.h.command("close-run", { runId }))).toMatchObject({ result: { kind: "run-closed" } });
      const command = w.t.h.command("review-accept", { note: "agent tries to accept" });
      expect(refusal(asAgent(command.commandId, () => w.t.service.reviewAccept(command)))).toMatchObject({
        message: expect.stringContaining("--as-person"),
      });
      const request = w.t.h.command("accept-attempt", { taskId: "review-fix-1", runId, note: "consider the exhausted attempt" });
      await asPerson(request.commandId, async () => {
        expect(await w.t.service.acceptAttempt(request)).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      });
      expect(refusal(accept())).toMatchObject({ message: expect.stringContaining("attempt acceptance is pending") });
      await w.t.until(w.driver, () => w.t.body(runId).operatorAcceptance?.state === "refused", 60);
      const reason = `check-failed:${FIX_CHECK}`;
      const next = ["orca group review-accept g --note '<why accept after the fix stopped>' --as-person"];
      expect(readControlRecovery(w.t.h.store, "epoch").reviewFixStops).toEqual([expect.objectContaining({ taskId: "review-fix-1",
        reason: `terminal:exhausted; attempt-accept-refused:${reason}`, next })]);
      expect(readGroupSummary(w.t.h.store, "g")).toMatchObject({ state: "blocked", counts: { blocked: 1, done: 2, running: 0 },
        groupProblem: { code: "requirement-review-fix-exhausted", why: `attempt-accept-refused:${reason}`, next } });
      expect(accept()).toMatchObject({ result: { kind: "review-accepted" } });
      expect(w.review()).toMatchObject({ state: "accepted", accepted: { by: "user:owner", note: "the exhausted fix cannot continue" } });
      expect(readControlRecovery(w.t.h.store, "epoch").reviewFixStops).toBeUndefined();
      expect(w.groupStatus()).not.toBe("done");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));

  it("rerun carries the note into the next review prompt", async () => {
    const w = await notPassed();
    try {
      const command = w.t.h.command("review-rerun", { note: "look at b.txt line 1 again" });
      expect(w.t.service.reviewRerun(command)).toMatchObject({ result: { kind: "review-rerun-requested" } });
      await w.t.until(w.driver, () => w.review()?.state === "passed", 120);
      expect(w.calls).toHaveLength(2);
      expect(w.calls[1]!.prompt).toContain("look at b.txt line 1 again");
      expect(w.review()!.rounds[1]).toMatchObject({ result: "passed", note: "look at b.txt line 1 again" });
      expect(w.review()!.rerun).toBeUndefined();
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));

  it("review-fix by hand opens a task that does not use up an automatic round", async () => {
    const w = await notPassed([verdicts({ AC1: "met", AC2: "cannot-judge" })], (id) => (id.startsWith("review-fix-") ? { "notes.md": `${id}\n` } : { [id]: `${id}\n` }));
    try {
      const command = w.t.h.command("review-fix", { goal: "write notes.md", paths: ["notes.md"] });
      expect(w.t.service.reviewFix(command)).toMatchObject({ result: { kind: "review-fix-opened", taskId: "review-fix-1" } });
      // mutation M10b: count a hand fix in autoFixRounds -> 1, red
      expect(w.review()).toMatchObject({ state: "fixing", autoFixRounds: 0 });
      expect(w.review()!.rounds.at(-1)).toMatchObject({ fixTaskId: "review-fix-1", fixBy: "human" });
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed", 120);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(300000));

  // Follow-up L (dogfood g-28d9b560): a fix task that could not be appended answered a bare recovery-blocked:review-fix,
  // hiding why. The refusal now names the cause, and nothing is appended.
  it("review-fix that cannot append its task names the cause", async () => {
    const w = await notPassed();
    try {
      const runId = String(w.t.h.store.db.prepare("SELECT id FROM runs WHERE group_id='g' ORDER BY rowid LIMIT 1").get()!.id);
      w.t.h.store.db.prepare("UPDATE runs SET active=1 WHERE id=?").run(runId);
      expect(refusal(w.t.service.reviewFix(w.t.h.command("review-fix", { goal: "g" })))).toMatchObject({
        code: "recovery-blocked", message: "recovery-blocked:review-fix:recovery-blocked:append-while-active" });
      expect(w.t.h.store.db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE group_id='g' AND id LIKE 'review-fix-%'").get()!.n).toBe(0);
      w.t.h.store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(runId);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));

  // Follow-up L (dogfood g-28d9b560): `review-fix --path test/tags.test.js` opened a task whose allowlist (the other tasks'
  // union) did not admit that new file, so the run stopped on an allowlist miss. An empty union still allows every path.
  it("a hand fix's paths are allowed even when the tasks carry an allowlist; an empty allowlist stays empty", async () => {
    // mutation N1: targetPaths left out of a non-empty allowlist -> red; N2: targetPaths added to an empty one -> red
    expect(fixTaskAllowlist([["src/a.js"], ["src/a.js", "test/a.test.js"]], ["src/a.js", "test/tags.test.js"])).toEqual(["src/a.js", "test/a.test.js", "test/tags.test.js"]);
    expect(fixTaskAllowlist([[], []], ["test/tags.test.js"])).toEqual([]);
    const w = await notPassed([verdicts({ AC1: "met", AC2: "cannot-judge" })], (id) => (id.startsWith("review-fix-") ? { "notes.md": `${id}\n` } : { [id]: `${id}\n` }));
    try {
      expect(w.t.service.reviewFix(w.t.h.command("review-fix", { goal: "write notes.md", paths: ["notes.md"] }))).toMatchObject({ result: { kind: "review-fix-opened" } });
      expect(readConfirmedTaskExecution(w.t.h.store, "g", "review-fix-1").contract.safetyPolicy.allowlistPaths).toEqual([]);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));

  it("each is refused unless the review is not-passed", async () => {
    const w = await reviewWorld();
    try {
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed", 120);
      expect(refusal(w.t.service.reviewAccept(w.t.h.command("review-accept", { note: "n" })))).toMatchObject({ code: "requirement-review-not-open", message: "requirement-review-not-open:passed" });
      expect(refusal(w.t.service.reviewRerun(w.t.h.command("review-rerun", { note: "n" })))).toMatchObject({ code: "requirement-review-not-open" });
      expect(refusal(w.t.service.reviewFix(w.t.h.command("review-fix", { goal: "g" })))).toMatchObject({ code: "requirement-review-not-open" });
      expect(w.review()!.state).toBe("passed");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));
});
