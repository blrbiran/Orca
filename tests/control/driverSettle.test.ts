import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { readArtifact } from "../../src/control/archive.js";
import { deliverSchedulerWakes } from "../../src/control/dispatch.js";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { DriverCrash } from "../../src/control/driverCore.js";
import { createWebWakeHandlers } from "../../src/control/webDispatch.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Execution driver spec §2.2 E and §2.1 (CR1): a landed run settles through the ledger's own
// checkpoint path, its workspace is cleaned, and the group keeps going without another start command.

describe("E: settle a landed run (spec §2.2, deviation D2)", () => {
  it("persists settled with the work done, acceptance naming the landing, and every ledger view still reading", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "landed");
      const before = readWebGroup(t.h.store, "g").ledger.committedRemaining.tokens;
      const remaining = t.body(runId).remaining;
      await t.until(driver, () => t.body(runId).drive?.cleanedUp === true);
      const run = t.body(runId);
      expect(run).toMatchObject({ state: "settled", recoverable: true });
      expect(t.h.store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)).toEqual({ active: 0 });
      expect(JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body)).status).toBe("done");
      const view = readControlGroup(t.h.store, "epoch-test", "g");
      // Ruling: tester #512. This run is a normal success; reading it as `settled-recoverable` made 8 succeeded runs
      // indistinguishable from the one handoff/ceiling stop in the same group. The persisted row stays `settled`.
      expect(view.runs.find((entry) => entry.runId === runId)!.state).toBe("settled-succeeded");
      expect(view.workItems.find((entry) => entry.taskId === "a")!.status).toBe("completed");
      expect(readWebGroup(t.h.store, "g").ledger.committedRemaining.tokens).toBe(before - remaining.work.tokens - remaining.handoff.tokens);
      const acceptance = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='acceptance'").get(`acceptance:${runId}`)!.body));
      expect(JSON.parse((await readArtifact(t.h.store, acceptance.source)).toString())).toMatchObject({ runId, checksPassed: true, landing: "landed", commit: run.drive.landedCommit });
      // Fix round 1 (review Important 2): "then the projection" is only true if publication actually
      // ran -- these are the exact rows `commitCandidate` (checkpoints.ts) queues for this settle.
      expect(t.h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(`projection:${run.checkpointId}`)).toEqual({ delivered: 1 });
      expect(t.h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(`task-handoff:g:a:${run.checkpointId}`)).toEqual({ delivered: 1 });
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='group-handoff' AND delivered=0").get()).toEqual({ n: 0 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  // Issue #192: a settle that took minutes left no line saying where the time went.
  it("names where a slow settle's time went, and is silent when it is fast", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const lines: string[] = [];
      const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true; });
      try {
        const driver = createExecutionDriver({ ...t.deps, settleSlowMs: 0 });
        await t.until(driver, () => t.body(runId).drive?.cleanedUp === true);
        const line = lines.find((entry) => entry.includes(`${runId}: settle took`));
        expect(line, lines.join("")).toBeDefined();
        expect(line).toMatch(/settle took \d+ ms \(archive \d+, acceptance \d+, commit \d+\)/);
      } finally { spy.mockRestore(); }
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  // Tester #332: a run held 316 s between landed and settled, and the timing line above cannot say whether it waited on the
  // single settle lane (settles never overlap) or settled slowly. Ruling (brief 2026-11-18-tester-small Part 2): each lane
  // settle measures its enqueue->start wait (monotonic) and appends it to the same line; a settle whose wait plus its own
  // time reaches the bound is written even when the settle itself was fast, or the hypothesis could never be seen.
  it("appends a queued settle's lane wait to its timing line, written even when the settle itself is fast (#332)", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const runs = [await t.claim(), await t.claim()];
      // Whichever run reaches the lane first is held there; the other one is the run that queues behind it.
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let first: string | null = null;
      t.deps.beforeSettle = async (id: string) => { if (first === null) { first = id; await held; } };
      const lines: string[] = [];
      const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true; });
      const pending: Promise<boolean>[] = [];
      try {
        const driver = createExecutionDriver({ ...t.deps, settleSlowMs: 800 });
        const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
        const other = (): string | null => first === null ? null : runs.find((id) => id !== first)!;
        // Rounds (each given 300 ms, as a round waits for the settles it started) until one run holds the lane and the
        // other has landed; one more round then puts the other's settle on the lane, if no earlier round already did.
        for (let i = 0; i < 60 && !(other() !== null && t.body(other()!).state === "landed"); i += 1) {
          const round = driver.round(); pending.push(round);
          await Promise.race([round, delay(300)]);
        }
        const queued = other();
        expect(queued).not.toBeNull();
        const last = driver.round(); pending.push(last);
        await Promise.race([last, delay(300)]);
        expect(t.body(queued!).state).toBe("landed");
        await delay(1500);
        release();
        await Promise.all(pending);
        await t.until(driver, () => t.body(queued!).drive?.cleanedUp === true);
        const line = lines.find((entry) => entry.includes(`${queued}: settle took`));
        // mutation (threshold on the settle's own time only) -> red here when the queued settle itself took under 800 ms.
        expect(line, lines.join("")).toBeDefined();
        // Existing fields first, unchanged; the wait is appended after them.
        expect(line).toMatch(/settle took \d+ ms \(archive \d+, acceptance \d+, commit \d+\), lane wait \d+ ms\n$/);
        // mutation (wait measured from the lane slot's start, not the enqueue) -> red: ~0 ms.
        expect(Number(/lane wait (\d+) ms/.exec(line!)![1])).toBeGreaterThanOrEqual(1500);
      } finally { release(); spy.mockRestore(); }
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60000));

  it("cleans only the run's own workspace and incoming ref, keeps its source directory, and never touches orca/<group>", async () => {    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).drive?.cleanedUp === true);
      const drive = t.body(runId).drive;
      expect(existsSync(drive.workspacePath)).toBe(false);
      expect(git(t.repo, "worktree", "list", "--porcelain").split("\n")).not.toContain(`worktree ${drive.workspacePath}`);
      // Its incoming ref is gone; the attempt the landing squashed stays pinned under refs/orca/runs/<runId> (#720 rev2 I3,
      // criterion rewritten 2026-12-19, Orca session cacc0708).
      expect(git(t.repo, "for-each-ref", "--format=%(refname) %(objectname)", "refs/orca/"))
        .toBe(`refs/orca/runs/${runId} ${git(t.repo, "log", "-1", "--format=%(trailers:key=Orca-Attempt,valueonly)", drive.landedCommit)}`);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(drive.landedCommit);
      expect(existsSync(drive.sourceDir)).toBe(true);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("settles an empty result without acceptance, so its work is blocked (deviation D14)", async () => {
    const t = await driverHarness([{ taskId: "a" }], { files: () => ({}) }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).drive?.cleanedUp === true);
      expect(t.body(runId).state).toBe("settled");
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='acceptance'").get()!.n).toBe(0);
      expect(JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body)).status).toBe("blocked");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("commits the checkpoint exactly once across a death after the acceptance", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const crashing = createExecutionDriver({ ...t.deps, crash: (point) => { if (point === "E-after-acceptance") throw new DriverCrash(point); } });
      await t.until(crashing, () => crashing.crashed !== null);
      expect(t.body(runId).state).toBe("landed");
      await t.until(t.driver(), () => t.body(runId).drive?.cleanedUp === true);
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)).toEqual({ n: 1 });
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind='acceptance'").get()).toEqual({ n: 1 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("R2b: an independent run settles while its sibling is blocked at B'", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { behaviour: (id) => (id === "a" ? "unknown" : "succeed") }); try {
      const a = await t.claim();
      const b = await t.claim();
      await t.until(t.driver(), () => t.body(a).state === "blocked" && t.body(b).drive?.cleanedUp === true);
      expect(t.body(a).drive.blockedReason).toBe("inspect-unknown");
      expect(t.body(b).state).toBe("settled");
      expect(t.fake.calls.inspect).toBe(10);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});

describe("P7 (controller ruling 2026-09-25): a cleanup failure never blocks a settled run", () => {
  it("keeps the run settled with cleanedUp:false and cleanupError recorded, then finishes cleanup once the fault clears", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      let fail = true;
      // Faults only the resolveRepository call `stepE`'s cleanup makes after the run is already
      // `settled` in the store -- A2, D and R call the same deps.resolveRepository while the run is
      // still in an earlier state, so this leaves the run's path to `landed`/`settled` untouched.
      const faultyDeps = {
        ...t.deps,
        resolveRepository: (repoId: string) => {
          // A path git cannot read, while the workspace's own repository is there: not gone, so cleanup must fail and retry.
          // (A throw is a project no longer registered, which cleanup now survives: spec 2026-12-26-gc-driver-scope R4.)
          const repo = t.deps.resolveRepository(repoId);
          return fail && t.body(runId).state === "settled" ? `${repo}-unreachable` : repo;
        },
      };
      const driver = createExecutionDriver(faultyDeps);
      // Waits for the fault's own error to land on the run, not just for `settled` -- the per-run
      // error handler overwrites `cleanupError` with whatever the most recent attempt hit, and settle
      // and cleanup can both land within the same round once publication succeeds on its own first try.
      await t.until(driver, () => {
        const drive = t.body(runId).drive;
        return t.body(runId).state === "settled" && typeof drive?.cleanupError === "string" && drive.cleanupError.includes("ENOENT");
      });
      const failed = t.body(runId);
      expect(failed.state).toBe("settled");
      expect(failed.drive.cleanedUp).toBe(false);
      fail = false;
      await t.until(driver, () => t.body(runId).drive?.cleanedUp === true);
      const recovered = t.body(runId);
      expect(recovered.state).toBe("settled");
      expect(recovered.drive.cleanupError).toBe(null);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});

describe("fix round 1 (review Important 1/2): a publish failure after settle is its own field", () => {
  // Group dead-ends spec 2026-12-23 D1 (review I4).
  it("does not record another group's unwritable row on this run, and still delivers its own", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      t.h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES ('task-handoff:other','task-handoff',?,0)")
        .run(JSON.stringify({ groupId: "other", taskId: "a" }));
      await t.until(t.driver(), () => t.body(runId).drive?.cleanedUp === true);
      const run = t.body(runId);
      expect(run.drive.publishError).toBe(null);
      const delivered = (id: string) => t.h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(id);
      expect(delivered(`task-handoff:g:a:${run.checkpointId}`)).toEqual({ delivered: 1 });
      expect(delivered("task-handoff:other")).toEqual({ delivered: 0 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("records publishError separately from cleanupError, survives a successful cleanup, and clears only once publishing succeeds", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      // A poison outbox row inserted before this run's own: `publishPending`'s drain (projection.ts)
      // processes every undelivered `projection`/`task-handoff`/`group-handoff` row in one pass, in
      // rowid order, and reports the rows it could not write -- exactly what a broken handoff
      // packet or an IO fault would do, exercised here without touching the (now-fixed) fake port.
      t.h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES ('task-handoff:poison','task-handoff',?,0)")
        .run(JSON.stringify({ groupId: "g", taskId: "does-not-exist" }));
      const driver = t.driver();
      await t.until(driver, () => {
        const drive = t.body(runId).drive;
        return t.body(runId).state === "settled" && typeof drive?.publishError === "string";
      });
      const failed = t.body(runId);
      expect(failed.state).toBe("settled");
      expect(failed.drive.publishError).toContain("task-checkpoint-not-committed");
      // Cleanup does not wait on publication, and a successful cleanup must not erase publishError.
      await t.until(driver, () => t.body(runId).drive?.cleanedUp === true);
      expect(t.body(runId).state).toBe("settled");
      expect(t.body(runId).drive.publishError).not.toBe(null);
      expect(t.body(runId).drive.cleanupError).toBe(null);
      t.h.store.db.prepare("DELETE FROM outbox WHERE id='task-handoff:poison'").run();
      await t.until(driver, () => t.body(runId).drive?.publishError === null);
      const recovered = t.body(runId);
      expect(recovered.state).toBe("settled");
      expect(recovered.drive.cleanedUp).toBe(true);
      expect(t.h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(`projection:${recovered.checkpointId}`)).toEqual({ delivered: 1 });
      expect(t.h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(`task-handoff:g:a:${recovered.checkpointId}`)).toEqual({ delivered: 1 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});

describe("CR1: the group keeps going after one start command (spec §2.1)", () => {
  // Up to 200 rounds of real git subprocesses; comfortably under 5s alone, but this repo runs test
  // files in parallel, and under that contention it can cross the default vitest timeout.
  it("runs independent tasks side by side and a dependent task on top of its dependency", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }, { taskId: "c", dependsOn: ["a"] }]); try {
      await t.claim();
      const driver = t.driver();
      const { start } = createWebWakeHandlers({ ...t.dispatch, service: t.service });
      const workStatus = (id: string) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id=?").get(id)!.body)).status;
      const runOf = (task: string) => t.h.store.db.prepare("SELECT id FROM runs WHERE group_id='g' AND work_item_id=?").get(task);
      let sideBySide = false;
      for (let i = 0; i < 200 && !["a", "b", "c"].every((id) => workStatus(id) === "done"); i += 1) {
        await deliverSchedulerWakes(t.h.store, { start });
        await driver.round();
        const a = runOf("a"), b = runOf("b");
        if (a && b && t.body(String(a.id)).state !== "settled" && t.body(String(b.id)).state !== "settled") sideBySide = true;
      }
      expect(["a", "b", "c"].map(workStatus)).toEqual(["done", "done", "done"]);
      expect(sideBySide).toBe(true);
      const aLanded = t.body(String(runOf("a")!.id)).drive.landedCommit;
      const cBase = t.body(String(runOf("c")!.id)).drive.base;
      expect(() => git(t.repo, "merge-base", "--is-ancestor", aLanded, cBase)).not.toThrow();
      expect(git(t.repo, "show", "refs/heads/orca/g:c")).toBe("c");
      expect(Number(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM scheduler_wakes WHERE id LIKE 'drive:g:%'").get()!.n)).toBeGreaterThanOrEqual(2);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("arms nothing for a group nobody started", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      await t.driver().round();
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM scheduler_wakes WHERE kind='start'").get()).toEqual({ n: 0 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});

// Final review I1 (controller ruling, 2026-09-25): usage over a run's grant blocks a Web group (usage.ts),
// and that block is the group's only brake in soft mode. A settle must not lift it (checkpoints.ts), and the
// driver must neither re-arm dispatch for a blocked group nor start a provider attempt in one.
function setGroupStatus(store: { db: { prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } } }, status: string): void {
  const row = store.db.prepare("SELECT body FROM groups WHERE id='g'").get() as { body: string };
  store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...JSON.parse(row.body), status }));
}

describe("a group blocked by a budget breach (final review I1)", () => {
  it("a run that overspends its grant settles, and its group stays blocked with no new start wake", async () => {
    let tokens = 10;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b", dependsOn: ["a"] }], { workTokens: () => tokens }); try {
      const runId = await t.claim();
      tokens = t.body(runId).grant.work.tokens + 1;
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).drive?.cleanedUp === true);
      expect(t.body(runId).state).toBe("settled");
      expect(t.body(runId).breaches.length).toBeGreaterThan(0);
      // b depends only on a, which is done: without the brake, b is claimable and a start wake is armed.
      expect(JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body)).status).toBe("done");
      await driver.round(); await driver.round();
      expect(readWebGroup(t.h.store, "g").status).toBe("blocked");
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM scheduler_wakes WHERE group_id='g' AND id LIKE 'drive:%'").get()).toEqual({ n: 0 });
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE group_id='g'").get()).toEqual({ n: 1 });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("A1 reserves no provider attempt for a claimed run of a blocked group", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      setGroupStatus(t.h.store, "blocked");
      const driver = t.driver();
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(t.body(runId)).toMatchObject({ state: "starting", providerAttemptOrdinal: 0 });
      expect(t.fake.calls.accept).toHaveLength(0);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));

  it("B sends no accept for a prepared run once its group is blocked", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).drive?.prepared === true);
      setGroupStatus(t.h.store, "blocked");
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(t.body(runId).state).toBe("start-pending");
      expect(t.fake.calls.accept).toHaveLength(0);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30000));
});
