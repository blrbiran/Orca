import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readRunActivity } from "../../src/control/activity.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import { writeHandoffRequest } from "../../src/control/stopIntent.js";
import { recordUsage } from "../../src/control/usage.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import type { WebFixtureTask } from "./fixtures/web.js";
import { taskRunNumber } from "../../web/src/runFacts.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Issue fixes spec §4 (issue 16, Orca's side of issue 15): ccloop's failure reason is kept, `retry-task` settles a run
 * ccloop ended failed as `settled-failed` and returns its task to `ready`, the driver archives and cleans that run, and
 * normal dispatch starts the task again from the group branch. Driven through the driver's synthetic ccloop
 * (fixtures/driverPort.ts); the real-ccloop scenario is in executionDriverE2E.test.ts.
 */

/** What ccloop reports for issue 15: PhaseExecutionError's message is String(error), so `Error: ` comes first. */
const FAILED_REASON = "Error: codex-result-invalid: /runs/run-x/attempt-1/execute-result.json";
type Harness = Awaited<ReturnType<typeof driverHarness>>;

/**
 * Task `a`'s runs end `failed` with FAILED_REASON until `succeedNext()`; every other task succeeds. The group limit gets
 * ten more attempts and sessions, so several retries fit (each re-reserves the failed run's one attempt and one session).
 */
async function failingHarness(tasks: readonly WebFixtureTask[] = [{ taskId: "a" }], files?: (workItemId: string) => Record<string, string>) {
  let failing = true;
  const t = await driverHarness(tasks, {
    behaviour: (id) => (id === "a" && failing ? "failed" : "succeed"),
    stopReason: (id) => (id === "a" && failing ? FAILED_REASON : null),
    ...(files === undefined ? {} : { files }),
  });
  const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
  const raised = t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, attempts: limit.attempts + 10, sessions: limit.sessions + 10 } }));
  if ("error" in raised) throw new Error(`set-limit refused: ${JSON.stringify(raised.error)}`);
  return { t, succeedNext: (): void => { failing = false; } };
}
const view = (t: Harness) => readControlGroup(t.h.store, "epoch-test", "g");
/** Claim task a's run and drive it until ccloop's terminal blocks it at C. */
async function failedRun(t: Harness): Promise<{ runId: string; driver: ReturnType<Harness["driver"]> }> {
  const runId = await t.claim();
  const driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "blocked");
  return { runId, driver };
}

const DIMENSIONS = ["tokens", "activeMs", "attempts", "sessions"] as const;
type Dimension = typeof DIMENSIONS[number];
const work = (t: Harness, taskId: string) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id=?").get(taskId)!.body));
const active = (t: Harness, runId: string): number => Number(t.h.store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)!.active);
/** Spec §4.2(2): the failed run's net new reservation per dimension -- its grant minus its remainder, work + handoff. */
const netOf = (run: Record<string, any>): Record<Dimension, number> =>
  Object.fromEntries(DIMENSIONS.map((d) => [d, run.grant.work[d] + run.grant.handoff[d] - run.remaining.work[d] - run.remaining.handoff[d]])) as Record<Dimension, number>;
const retry = (t: Harness, taskId = "a") => t.service.retryTask(t.h.command("retry-task", { taskId }));
/** A direct edit of one run body, for a state no fake produces on its own. */
const poke = (t: Harness, runId: string, change: (run: Record<string, any>) => void): void => t.h.store.transaction(() => {
  const run = t.body(runId);
  change(run);
  t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), runId);
});
const refusal = (result: ReturnType<typeof retry>) => ("error" in result ? { code: result.error.code, message: result.error.message } : { code: "accepted", message: "" });
/** Nothing moved: the run is still blocked and active, and no task-retried row was written. */
const unchanged = (t: Harness, runId: string): void => {
  expect(t.body(runId).state).toBe("blocked");
  expect(active(t, runId)).toBe(1);
  expect(readRunActivity(t.h.store, runId, 50).some((entry) => entry.kind === "task-retried")).toBe(false);
};

/** The driver's next round arms a start wake for the ready task (replenishStartWakes); delivering it claims a run. */
async function claimAgain(t: Harness, driver: ReturnType<Harness["driver"]>): Promise<string> {
  await driver.round();
  const delivered = await deliverScheduledStart(t.dispatch, "g");
  if (delivered.kind !== "claimed") throw new Error(`no claim: ${JSON.stringify(delivered)}`);
  return delivered.runId;
}
const archived = (t: Harness, runId: string): number =>
  Number(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='archive' AND json_extract(body,'$.runId')=?").get(runId)!.n);

describe("keeping ccloop's failure reason (spec §4.2(1))", () => {
  it("stores ccloop's stop reason on the drive record and gives it, with the outcome, to the run view", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      expect(t.body(runId).drive).toMatchObject({ blockedAt: "C", blockedReason: "terminal:failed", outcome: "failed", stopReason: FAILED_REASON });
      expect(view(t).runs.find((run) => run.runId === runId)).toMatchObject({ state: "blocked", blockedReason: "terminal:failed", outcome: "failed", stopReason: FAILED_REASON });
    } finally { await t.h.dispose(); }
  });

  it("stores no stop reason when ccloop stated none, and the view says null", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "exhausted" }); try {
      const { runId } = await failedRun(t);
      expect("stopReason" in t.body(runId).drive).toBe(false);
      expect(view(t).runs.find((run) => run.runId === runId)).toMatchObject({ outcome: "exhausted", stopReason: null });
    } finally { await t.h.dispose(); }
  });
});

describe("settled-failed in every reader (spec §4.2(4), review C2)", () => {
  it("renders a settled-failed run in the group view and refuses it any further usage", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      // A stand-in for retry-task (Task D3), the state's only writer: the run alone, made inactive.
      t.h.store.transaction(() => {
        const run = t.body(runId);
        run.state = "settled-failed";
        t.h.store.db.prepare("UPDATE runs SET body=?, active=0 WHERE id=?").run(JSON.stringify(run), runId);
      });
      expect(view(t).runs.map((run) => [run.runId, run.state])).toEqual([[runId, "settled-failed"]]);
      expect(() => recordUsage(t.h.store, { runId, generation: 1, eventSeq: 3, bucket: "work", cumulative: { tokens: 11, activeMs: 5, attempts: 1, sessions: 1 }, source: { artifactId: "late-usage", hash: "0".repeat(64) } }))
        .toThrow("run-already-settled");
    } finally { await t.h.dispose(); }
  });
});

describe("retry-task (spec §4.2(2))", () => {
  it("settles the failed run, returns the task to ready under the same grant, and the group view reads at once (review C1)", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      const failed = t.body(runId);
      const before = readWebGroup(t.h.store, "g").ledger;
      const revision = view(t).summary.commandRevision;
      const net = netOf(failed);
      expect(net.tokens).toBe(10);
      const at = Date.now();
      const result = retry(t);
      expect("error" in result ? result.error : result.result).toEqual({ kind: "task-retried", taskId: "a", fromRunId: runId });
      // Effect 1: the run alone moves -- usage booked stays, remainder stays on the run (remaining == grant - cumulative).
      const settled = t.body(runId);
      expect(settled).toMatchObject({ state: "settled-failed", remaining: failed.remaining, cumulative: failed.cumulative, drive: { ...failed.drive, cleanedUp: false } });
      expect(settled.endedAt).toBeGreaterThanOrEqual(at);
      expect(active(t, runId)).toBe(0);
      // Effect 1: remainder released, grant re-reserved -- net change grant - remaining, allocations still confirmed.
      const after = readWebGroup(t.h.store, "g").ledger;
      for (const d of DIMENSIONS) {
        expect(after.committedRemaining[d], d).toBe(before.committedRemaining[d] + net[d]);
        expect(after.explicitUnallocatedReserve[d], d).toBe(before.explicitUnallocatedReserve[d]! - net[d]);
      }
      expect(readBudgetProposal(t.h.store, "g").allocations.filter((row) => row.ownerId === "a").map((row) => row.state)).toEqual(["confirmed", "confirmed"]);
      // Effect 2: ready, currentRunId kept on the settled-failed run, grant unchanged.
      expect(work(t, "a")).toMatchObject({ status: "ready", currentRunId: runId, lineageRunIds: [runId], grant: failed.grant });
      // C1: the group view reads immediately, with the run settled-failed and its reason.
      const read = view(t);
      expect(read.summary.commandRevision).toBe(revision + 1);
      expect(read.runs.map((run) => [run.runId, run.state, run.stopReason])).toEqual([[runId, "settled-failed", FAILED_REASON]]);
      expect(read.workItems.find((item) => item.taskId === "a")!.status).toBe("ready");
      // Effect 4: two activity rows, newest first.
      expect(readRunActivity(t.h.store, runId, 10).slice(0, 2).map((entry) => [entry.kind, entry.body])).toEqual([
        ["task-retried", { fromRunId: runId }],
        ["run-settled", { state: "settled-failed", outcome: "failed", stopReason: FAILED_REASON }],
      ]);
      // Part D amendment: the settle row comes once, from saveRunBody's noteRunWrite -- retry-task writes no second one.
      expect(readRunActivity(t.h.store, runId, 50).filter((entry) => entry.kind === "run-settled")).toHaveLength(1);
    } finally { await t.h.dispose(); }
  });
});

describe("retry-task refusals (spec §4.2(2), §4.4)", () => {
  it("refuses a task with no run, and a task whose run is still healthy", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: "task-not-retryable:no-run" });
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "accepted");
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: "task-not-retryable:run-state:accepted" });
      expect(active(t, runId)).toBe(1);
    } finally { await t.h.dispose(); }
  });

  // Ruling (2026-11-18 tester batch D review): title -- a succeeded run out of bounds is now retried (D5); the rest are refused.
  it("retries a succeeded run Orca's own bound stopped; refuses a run blocked for any other reason: a transient failure, another step", async () => {
    const outOfBounds = await failingHarness([{ taskId: "a", safetyPolicy: { denylistPaths: ["elsewhere.txt"] } }], () => ({ "elsewhere.txt": "x\n" })); try { // Ruling: human 「这次批准改写所有必要的判据」 (Orca session ca534c51, 2026-11-18) — v4 bounds a harvest by the denylist, so the out-of-bounds write is denied explicitly
      outOfBounds.succeedNext();
      const { runId } = await failedRun(outOfBounds.t);
      expect(outOfBounds.t.body(runId).drive).toMatchObject({ blockedAt: "C", outcome: "succeeded" });
      // Ruling (2026-11-18 tester batch D): D5 / human ruling on #352 salvage -- a run Orca's own bound stopped (outcome
      // succeeded, out-of-bounds) gets a retry exit; it was the dead end this line pinned. (Was: refused outcome:succeeded.)
      expect(refusal(retry(outOfBounds.t))).toEqual({ code: "accepted", message: "" });
    } finally { await outOfBounds.t.h.dispose(); }
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      // A collect that failed transiently blocks at C with no outcome (blockedStaysPut.test.ts).
      poke(t, runId, (run) => { run.drive.outcome = null; run.drive.blockedReason = "control-peer-timeout"; });
      // Ruling (2026-11-12, tester follow-up G): #267 -- that run is resumed by recovery-retry (it collects it again), so the
      // refusal names the command after the unchanged code and prefix. (Was: "task-not-retryable:outcome:none".)
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: `task-not-retryable:outcome:none:orca recovery retry --run ${runId}` });
      poke(t, runId, (run) => { run.drive.outcome = "failed"; run.drive.blockedAt = "E"; });
      // Ruling: plan 2026-11-10 tester follow-up B, T1 (#229) -- the refusal for a run blocked at a step other than C names
      // the command that resumes it in place (recovery-retry), since task retry never will; the code and prefix are unchanged. Human, 2026-11-10: "Allow all three (Recommended)".
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: `task-not-retryable:blocked-at:E:orca recovery retry --run ${runId}` });
      unchanged(t, runId);
    } finally { await t.h.dispose(); }
  });

  it("refuses while a handoff request is open, usage is unknown, or a usage event is pending (releaseRunReserve's conditions)", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      t.h.store.transaction(() => writeHandoffRequest(t.h.store, { requestId: "handoff-open", runId, state: "request-pending", deadlineAt: "2099-01-01T00:00:00.000Z", phaseAttemptOrdinal: 2, failureCode: null, evidenceIds: [] }, "g"));
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: "task-not-retryable:handoff-request-open:handoff-open" });
      t.h.store.transaction(() => t.h.store.db.prepare("DELETE FROM handoff_requests WHERE id='handoff-open'").run());
      poke(t, runId, (run) => { run.unknown.work = true; });
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: "task-not-retryable:usage-unknown" });
      poke(t, runId, (run) => { run.unknown.work = false; });
      t.h.store.transaction(() => t.h.store.db.prepare("INSERT INTO usage_events VALUES (?,?,?,?)").run(runId, t.body(runId).highWater + 1, "0".repeat(64), "{}"));
      expect(refusal(retry(t))).toEqual({ code: "task-not-retryable", message: "task-not-retryable:usage-pending" });
      unchanged(t, runId);
    } finally { await t.h.dispose(); }
  });

  it("refuses a stopped group with stop-mode-conflict and a clarifying group with group-state-invalid", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      const paused = await t.service.pauseDispatch(t.h.command("pause-dispatch", {}));
      expect("error" in paused ? paused.error : "paused").toBe("paused");
      expect(refusal(retry(t)).code).toBe("stop-mode-conflict");
      unchanged(t, runId);
    } finally { await t.h.dispose(); }
    const clarifying = await failingHarness(); try {
      const { runId } = await failedRun(clarifying.t);
      clarifying.t.h.store.transaction(() => clarifying.t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','clarifying') WHERE id='g'").run());
      expect(refusal(retry(clarifying.t))).toEqual({ code: "group-state-invalid", message: "group-state-invalid:clarifying" });
      unchanged(clarifying.t, runId);
    } finally { await clarifying.t.h.dispose(); }
  });

  it("refuses on either half of the stop guard alone: stopped without an intent, an intent without stopped", async () => {
    const stoppedOnly = await failingHarness(); try {
      const { runId } = await failedRun(stoppedOnly.t);
      stoppedOnly.t.h.store.transaction(() => stoppedOnly.t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.stopped',json('true')) WHERE id='g'").run());
      expect(Number(stoppedOnly.t.h.store.db.prepare("SELECT count(*) AS n FROM stop_intents WHERE group_id='g'").get()!.n)).toBe(0);
      expect(refusal(retry(stoppedOnly.t)).code).toBe("stop-mode-conflict");
      unchanged(stoppedOnly.t, runId);
    } finally { await stoppedOnly.t.h.dispose(); }
    const intentOnly = await failingHarness(); try {
      const { runId } = await failedRun(intentOnly.t);
      const paused = await intentOnly.t.service.pauseDispatch(intentOnly.t.h.command("pause-dispatch", {}));
      expect("error" in paused ? paused.error : "paused").toBe("paused");
      intentOnly.t.h.store.transaction(() => intentOnly.t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.stopped',json('false')) WHERE id='g'").run());
      expect(Number(intentOnly.t.h.store.db.prepare("SELECT count(*) AS n FROM stop_intents WHERE group_id='g'").get()!.n)).toBe(1);
      expect(refusal(retry(intentOnly.t)).code).toBe("stop-mode-conflict");
      unchanged(intentOnly.t, runId);
    } finally { await intentOnly.t.h.dispose(); }
  });

  it("refuses when the reserve cannot cover the new run, naming the dimension and the shortfall, and changes nothing", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      const ledger = readWebGroup(t.h.store, "g").ledger;
      // No token left unallocated: the limit is what is used plus what is committed.
      const lowered = t.service.setLimit(t.h.command("set-limit", { limit: { ...ledger.groupLimit, tokens: ledger.used.tokens + ledger.committedRemaining.tokens } }));
      expect("error" in lowered ? lowered.error : "lowered").toBe("lowered");
      const before = readWebGroup(t.h.store, "g").ledger;
      expect(before.explicitUnallocatedReserve.tokens).toBe(0);
      expect(netOf(t.body(runId)).tokens).toBe(10);
      expect(refusal(retry(t))).toEqual({ code: "group-reserve-insufficient", message: "group-reserve-insufficient:tokens:10" });
      expect(readWebGroup(t.h.store, "g").ledger).toEqual(before);
      unchanged(t, runId);
    } finally { await t.h.dispose(); }
  });

  it("counts the handoff bucket in the net reservation: the work part fits, the handoff part makes it short", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      const workNet = t.body(runId).grant.work.tokens - t.body(runId).remaining.work.tokens;
      expect(workNet).toBe(10);
      const ledger = readWebGroup(t.h.store, "g").ledger;
      // Exactly the work part's net is left unallocated (set before the poke below, which the ledger audit would refuse).
      const lowered = t.service.setLimit(t.h.command("set-limit", { limit: { ...ledger.groupLimit, tokens: ledger.used.tokens + ledger.committedRemaining.tokens + workNet } }));
      expect("error" in lowered ? lowered.error : "lowered").toBe("lowered");
      // The failed run spent 5 handoff tokens too (no fake handoff produces this on a failed run, so it is written directly).
      poke(t, runId, (run) => { run.remaining.handoff.tokens -= 5; run.cumulative.handoff = { ...run.cumulative.handoff, tokens: run.cumulative.handoff.tokens + 5 }; });
      expect(netOf(t.body(runId)).tokens).toBe(15);
      const before = readWebGroup(t.h.store, "g").ledger;
      expect(before.explicitUnallocatedReserve.tokens).toBe(workNet);
      expect(refusal(retry(t))).toEqual({ code: "group-reserve-insufficient", message: "group-reserve-insufficient:tokens:5" });
      expect(readWebGroup(t.h.store, "g").ledger).toEqual(before);
      unchanged(t, runId);
    } finally { await t.h.dispose(); }
  });
});

describe("recovery-retry on a terminally failed run (spec §4.2(3))", () => {
  it("refuses it with run-terminal-failed and leaves it blocked at C; a transiently blocked run still resumes", async () => {
    const { t } = await failingHarness(); try {
      const { runId } = await failedRun(t);
      t.h.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES ('blk-d5','g',?,'run','handoff-request-already-settled',?)")
        .run(runId, JSON.stringify({ evidenceIds: [] }));
      const refused = await t.service.recoveryRetry(t.h.runCommand("recovery-retry", runId, { scope: "run", runId }));
      expect("error" in refused ? refused.error.code : "resumed").toBe("run-terminal-failed");
      expect(t.h.store.db.prepare("SELECT id FROM recovery_blockers WHERE id='blk-d5'").get()).toBeDefined();
      expect(t.body(runId)).toMatchObject({ state: "blocked", drive: { blockedAt: "C", outcome: "failed", blockedReason: "terminal:failed" } });
      poke(t, runId, (run) => { run.drive.outcome = null; run.drive.blockedReason = "control-peer-timeout"; });
      const resumed = await t.service.recoveryRetry(t.h.runCommand("recovery-retry", runId, { scope: "run", runId }));
      expect("error" in resumed ? resumed.error : resumed.result).toMatchObject({ kind: "recovery-observed", resolved: true });
      expect(t.body(runId)).toMatchObject({ state: "accepted", drive: { blockedAt: null, blockedReason: null } });
    } finally { await t.h.dispose(); }
  });
});

describe("after retry-task: cleanup, a new run, success (spec §4.2(2), §4.4)", () => {
  // Several runs through the synthetic ccloop each; 30 s like driverSettle.test.ts, so a loaded full suite does not time them out.
  it("archives and removes the failed run's workspace, claims run 2 from the group branch through normal dispatch, and lands it", async () => {
    const { t, succeedNext } = await failingHarness(); try {
      const { runId, driver } = await failedRun(t);
      const failedDrive = t.body(runId).drive;
      expect(existsSync(failedDrive.workspacePath)).toBe(true);
      expect("error" in retry(t)).toBe(false);
      const head = git(t.repo, "rev-parse", "refs/heads/orca/g");
      succeedNext();
      const second = await claimAgain(t, driver);
      // That same round visited the settled-failed run: archived, its workspace gone, its source directory kept.
      expect(t.body(runId)).toMatchObject({ state: "settled-failed", drive: { cleanedUp: true, cleanupError: null } });
      expect(existsSync(failedDrive.workspacePath)).toBe(false);
      expect(existsSync(failedDrive.sourceDir)).toBe(true);
      expect(archived(t, runId)).toBeGreaterThan(0);
      expect(second).not.toBe(runId);
      expect(work(t, "a")).toMatchObject({ status: "running", currentRunId: second, lineageRunIds: [runId, second].sort() });
      expect(taskRunNumber(view(t), "a")).toBe(2);
      await t.until(driver, () => t.body(second).state === "settled" && t.body(second).drive?.cleanedUp === true);
      expect(t.body(second).drive.base).toBe(head);
      expect(t.body(second).drive.workspacePath).not.toBe(failedDrive.workspacePath);
      expect(work(t, "a")).toMatchObject({ status: "done", currentRunId: second });
      expect(git(t.repo, "show", "refs/heads/orca/g:a")).toBe("a");
      expect(new Map(view(t).runs.map((run) => [run.runId, run.state]))).toEqual(new Map([[runId, "settled-failed"], [second, "settled-succeeded"]]));
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("records a cleanup failure on the failed run, keeps it settled-failed, and still runs the new one", async () => {
    const { t, succeedNext } = await failingHarness(); try {
      const { runId, driver } = await failedRun(t);
      expect("error" in retry(t)).toBe(false);
      // #670: a registry miss now falls back to the recorded repository (2026-12-26 GC driver scope, R4).
      // Git itself must refuse the removal; lock only the failed run's own handle, not the project for its retry.
      const workspace = t.body(runId).drive.workspacePath as string;
      git(t.repo, "worktree", "lock", workspace);
      try {
        await driver.round();
        expect(t.body(runId)).toMatchObject({ state: "settled-failed", drive: { cleanedUp: false, cleanupError: expect.stringMatching(/locked/i) } });
        expect(existsSync(workspace)).toBe(true);
        succeedNext();
        const second = await claimAgain(t, driver);
        await t.until(driver, () => t.body(second).state === "settled" && t.body(second).drive?.cleanedUp === true);
        expect(t.body(runId).drive.cleanedUp).toBe(false);
        expect(work(t, "a").status).toBe("done");
      } finally { git(t.repo, "worktree", "unlock", workspace); }
      await t.until(driver, () => t.body(runId).drive.cleanedUp === true);
      expect(t.body(runId).drive.cleanupError).toBeNull();
      expect(existsSync(workspace)).toBe(false);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("retries twice: a short reserve on the second retry is refused by dimension and shortfall, and run 3 lands (review focus 2)", async () => {
    const { t, succeedNext } = await failingHarness(); try {
      const { runId: first, driver } = await failedRun(t);
      expect("error" in retry(t)).toBe(false);
      const second = await claimAgain(t, driver);
      await t.until(driver, () => t.body(second).state === "blocked");
      expect(t.body(second).drive).toMatchObject({ blockedAt: "C", outcome: "failed", stopReason: FAILED_REASON });
      expect(taskRunNumber(view(t), "a")).toBe(2);
      const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
      const ledger = readWebGroup(t.h.store, "g").ledger;
      const lowered = t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: ledger.used.tokens + ledger.committedRemaining.tokens } }));
      expect("error" in lowered ? lowered.error : "lowered").toBe("lowered");
      expect(netOf(t.body(second)).tokens).toBe(10);
      expect(refusal(retry(t))).toEqual({ code: "group-reserve-insufficient", message: "group-reserve-insufficient:tokens:10" });
      const restored = t.service.setLimit(t.h.command("set-limit", { limit }));
      expect("error" in restored ? restored.error : "restored").toBe("restored");
      expect("error" in retry(t)).toBe(false);
      succeedNext();
      const third = await claimAgain(t, driver);
      expect(taskRunNumber(view(t), "a")).toBe(3);
      await t.until(driver, () => t.body(third).state === "settled" && [first, second, third].every((id) => t.body(id).drive?.cleanedUp === true));
      expect(new Map(view(t).runs.map((run) => [run.runId, run.state]))).toEqual(new Map([[first, "settled-failed"], [second, "settled-failed"], [third, "settled-succeeded"]]));
      expect(work(t, "a")).toMatchObject({ status: "done", currentRunId: third });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});

/**
 * Stuck-runs spec 2026-11-17 S3 (#344 supplement): a run a handoff stopped mid-work settles `settled-recoverable` with its
 * task `held` and no outcome. task retry refused it -- `outcome:none` always, and `run-state:settled-recoverable` in a
 * token-policy group, whose settle releases the remainder and marks the allocations held without amounts -- so only the
 * Web's Continue or archiving the group got out. Retry now starts a fresh run (the checkpoint unused), booking the
 * commitment once: the token-policy settle already gave the remainder back, the legacy one parked it.
 */
describe("retry-task on a held task (stuck-runs S3)", () => {
  const ledger = (t: Harness) => readWebGroup(t.h.store, "g").ledger;
  const allocations = (t: Harness) => readBudgetProposal(t.h.store, "g").allocations.filter((a) => a.ownerKind === "task" && a.ownerId === "a");
  const sum = (pair: { work: Record<Dimension, number | null>; handoff: Record<Dimension, number> }) =>
    Object.fromEntries(DIMENSIONS.map((d) => [d, (pair.work[d] ?? 0) + pair.handoff[d]])) as Record<Dimension, number>;
  /** Task a runs until a handoff stops it mid-work; the stop is then lifted with nothing continued. */
  async function heldRun(options: { tokenPolicy?: "optional-v1" } = {}) {
    let behaviour: "stoppable" | "succeed" = "stoppable";
    const t = await driverHarness([{ taskId: "a" }], { ...options, behaviour: () => behaviour });
    const limit = ledger(t).groupLimit;
    const raised = t.service.setLimit(t.h.command("set-limit", { limit: Object.fromEntries(DIMENSIONS.map((d) => [d, limit[d] === null ? null : limit[d]! * 5])) } as never));
    if ("error" in raised) throw new Error(`set-limit refused: ${JSON.stringify(raised.error)}`);
    const runId = await t.claim();
    const driver = t.driver();
    await t.until(driver, () => t.body(runId).state === "accepted");
    expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).not.toHaveProperty("error");
    await t.until(driver, () => t.body(runId).state === "settled-recoverable");
    expect(await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }))).not.toHaveProperty("error");
    expect(work(t, "a").status).toBe("held");
    expect(t.body(runId).drive.outcome).toBeNull();
    return { t, runId, driver, succeed: () => { behaviour = "succeed"; } };
  }
  /** The fresh run: a new claim from the group branch, no checkpoint, that ccloop then finishes. */
  async function freshRunFinishes(t: Harness, driver: ReturnType<Harness["driver"]>, runId: string): Promise<string> {
    const next = await claimAgain(t, driver);
    expect(next).not.toBe(runId);
    await t.until(driver, () => work(t, "a").status === "done");
    const sent = t.fake.calls.accept.find((e) => e.claim.runId === next)!;
    expect(sent.inputCheckpoint).toBeNull();
    expect(t.body(next).continuationIntentId ?? null).toBeNull();
    return next;
  }

  it("token policy: retries a held run whose remainder the settle already released, and books nothing twice", async () => {
    const { t, runId, driver, succeed } = await heldRun({ tokenPolicy: "optional-v1" });
    try {
      expect(work(t, "a").fundingReleased).toBe(true);
      expect(allocations(t).map((a) => a.state)).toEqual(["held", "held"]);
      const before = ledger(t);
      expect(retry(t)).not.toHaveProperty("error");
      // The handoff's settle released the remainder; the retry releases and reserves nothing.
      expect(ledger(t).committedRemaining).toEqual(before.committedRemaining);
      expect(ledger(t).used).toEqual(before.used);
      expect(t.body(runId)).toMatchObject({ state: "settled-failed", recoverable: false });
      expect(active(t, runId)).toBe(0);
      expect(work(t, "a")).toMatchObject({ status: "ready", fundingReleased: true, currentRunId: runId });
      expect(allocations(t).map((a) => a.state)).toEqual(["confirmed", "confirmed"]);
      expect(() => view(t)).not.toThrow();
      succeed();
      const next = await claimAgain(t, driver);
      // The new claim reserves its own grant once, on top of what the retry left.
      for (const d of DIMENSIONS) expect(ledger(t).committedRemaining[d]).toBe(before.committedRemaining[d] + sum(t.body(next).grant)[d]);
      await t.until(driver, () => work(t, "a").status === "done");
      expect(t.fake.calls.accept.find((e) => e.claim.runId === next)!.inputCheckpoint).toBeNull();
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60_000));

  it("legacy: retries a held run with no outcome, releasing its parked remainder once and re-granting its claim grant", async () => {
    const { t, runId, driver, succeed } = await heldRun();
    try {
      const held = t.body(runId);
      expect(allocations(t).map((a) => a.state)).toEqual(["held", "held"]);
      const before = ledger(t);
      expect(retry(t)).not.toHaveProperty("error");
      const net = netOf(held);
      for (const d of DIMENSIONS) expect(ledger(t).committedRemaining[d]).toBe(before.committedRemaining[d] + net[d]);
      expect(ledger(t).used).toEqual(before.used);
      expect(t.body(runId)).toMatchObject({ state: "settled-failed", recoverable: false });
      expect(work(t, "a")).toMatchObject({ status: "ready", grant: held.grant, retryGrantSourceRunId: runId });
      // The run with no outcome is a valid retry source wherever the commitment is checked (dispatch, the panel).
      expect(() => view(t)).not.toThrow();
      succeed();
      const next = await freshRunFinishes(t, driver, runId);
      expect(t.body(next).grant).toEqual(held.grant);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60_000));
});

// Session 3cfc2e73, issue #150: a finished task answered task-not-retryable:run-state:settled-recoverable, which reads as
// a broken run. It now answers work-already-done -- after CLI v2 §14 R2's stale-run guard, which keeps its place first.
describe("retry on a finished task (#150)", () => {
  it("answers work-already-done; a stale runId still answers task-run-moved first", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "succeed" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => work(t, "a").status === "done");
      expect(refusal(retry(t)).code).toBe("work-already-done");
      expect(refusal(t.service.retryTask(t.h.command("retry-task", { taskId: "a", runId }))).code).toBe("work-already-done");
      expect(refusal(t.service.retryTask(t.h.command("retry-task", { taskId: "a", runId: "run-elsewhere" }))).code).toBe("task-run-moved");
      expect(work(t, "a")).toMatchObject({ status: "done", currentRunId: runId });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});
