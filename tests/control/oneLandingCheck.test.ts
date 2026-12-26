import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stepAcceptAttempt } from "../../src/control/acceptAttemptDriver.js";
import type { AcceptCheck, DriverContext, PostMergeCheck } from "../../src/control/driverCore.js";
import { stepD } from "../../src/control/driverLanding.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import type { ExecutionPort } from "../../src/control/executionPort.js";
import { postMergeCheckPathOf } from "../../src/control/workspace.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { driverHarness } from "./fixtures/driverHarness.js";

// Spec 2026-12-25-one-landing-check-at-a-time-design.md: every finished run of a group used to merge onto the same tip and check
// that merge; one landed, and all the others began again.
const LANDED = ["landed", "settled"];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "round-first" });

/** Independent tasks whose check notes where it runs and, on a merged tree, waits while `hold` exists; the watch of a landed tip does not. */
async function world(taskIds: string[], options: Parameters<typeof driverHarness>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orca-one-check-"));
  const log = join(dir, "calls"), hold = join(dir, "hold");
  const check = `echo "$PWD" >> '${log}'; case "$PWD" in *landing-watch-*) ;; *) while test -f '${hold}'; do sleep 0.05; done;; esac; true`;
  const t = await driverHarness(taskIds.map((taskId) => ({ taskId })), { requiredChecks: [check], ...options });
  const ids: string[] = [];
  for (const _ of taskIds) ids.push(await t.claim());
  const landed = () => ids.filter((id) => LANDED.includes(t.body(id).state)).length;
  /** The worktrees a landing's check ran in; the watch of a landed tip has its own (#269). */
  const checks = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).filter((path) => !basename(path).startsWith("landing-watch-"));
  /** The run whose check is running, and the end of that check. */
  const checked = () => ids.find((id) => checks()[0]!.includes(id))!;
  const checkEnds = async () => {
    const path = postMergeCheckPathOf(t.deps.roots, checked());
    await rm(hold, { force: true });
    await vi.waitFor(() => expect(existsSync(path)).toBe(false), { timeout: loadScaledMs(10_000) });
    await sleep(200); // the answer is noted right after its worktree is gone
  };
  return { t, ids, hold, landed, checks, checked, checkEnds, dispose: async () => { await rm(hold, { force: true }); await t.h.dispose(); await rm(dir, { recursive: true, force: true }); } };
}

describe("one landing check at a time in a group", { timeout: loadScaledMs(60_000) }, () => {
  it("five independent runs land with one check each at most", async () => {
    const w = await world(["a", "b", "c", "d", "e"]); try {
      const driver = w.t.driver();
      await untilDeadline(driver, () => w.landed() === 5);
      // The first merges onto the tip it was tested on. mutation: let every run check its own merge -> more than four, red
      expect(w.checks()).toHaveLength(4);
      expect(new Set(w.checks()).size).toBe(4);
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("a run waits for a sibling's check only: not for another group's, nor for one whose run is no longer collected", async () => {
    const w = await world(["a", "b", "c"]); try {
      const driver = w.t.driver();
      writeFileSync(w.hold, "");
      await untilDeadline(driver, () => w.checks().length === 1 && w.landed() === 1 && w.ids.filter((id) => w.t.body(id).state === "collected").length === 2);
      for (let i = 0; i < 3; i += 1) await driver.round();
      // mutation: drop the rule -> the third run checks its merge too, red
      expect(w.checks()).toHaveLength(1);
      const checked = w.checked();
      const waiting = w.ids.find((id) => id !== checked && w.t.body(id).state === "collected")!;

      const groupId = w.t.body(waiting).groupId as string;
      /** Whether the waiting run starts its check beside one of `checked` that carries `group`. */
      const starts = async (group: string): Promise<boolean> => {
        const other: PostMergeCheck = { controller: new AbortController(), groupId: group, old: "", next: "", settled: null };
        const context: DriverContext = { reconciling: new Map(), stopped: false, postMergeChecks: new Map([[checked, other]]) };
        await stepD(w.t.deps, waiting, context);
        const mine = context.postMergeChecks!.get(waiting);
        if (mine === undefined) return false;
        mine.controller.abort();
        await vi.waitFor(() => expect(mine.settled).not.toBeNull(), { timeout: loadScaledMs(10_000) });
        return true;
      };
      expect(await starts(groupId)).toBe(false);
      // mutation: ignore the group -> false, red
      expect(await starts("another-group")).toBe(true);
      const row = w.t.h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(checked) as { body: string };
      w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(row.body), state: "blocked" }), checked);
      // mutation: ignore the state -> a check nobody visits holds the group for ever, false, red
      expect(await starts(groupId)).toBe(true);
      w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(row.body, checked);
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("two finished runs that both have a check do not wait for each other", async () => {
    const w = await world(["a", "b", "c"]); try {
      const driver = w.t.driver();
      writeFileSync(w.hold, "");
      await untilDeadline(driver, () => w.checks().length === 1 && w.landed() === 1 && w.ids.filter((id) => w.t.body(id).state === "collected").length === 2);
      const [one, two] = w.ids.filter((id) => w.t.body(id).state === "collected") as [string, string];
      const context: DriverContext = { reconciling: new Map(), stopped: false, postMergeChecks: new Map() };
      await rm(w.hold, { force: true });
      await stepD(w.t.deps, one, context);
      const mine = context.postMergeChecks!.get(one)!;
      await vi.waitFor(() => expect(mine.settled).not.toBeNull(), { timeout: loadScaledMs(10_000) });
      // A run whose visit was blocked keeps its check; retried, it is finished again, beside one that began meanwhile.
      context.postMergeChecks!.set(two, { ...mine, settled: null });
      // mutation: ask for the turn before taking one's own answer -> neither ever lands, red
      await stepD(w.t.deps, one, context);
      expect(LANDED).toContain(w.t.body(one).state);
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("a started driver takes a check's answer when it is there, not at its next tick", async () => {
    const w = await world(["a", "b", "c"]); try {
      const driver = w.t.driver();
      writeFileSync(w.hold, "");
      driver.start(3_600_000);
      driver.kick();
      await vi.waitFor(() => expect([w.landed(), w.checks().length]).toEqual([1, 1]), { timeout: loadScaledMs(DRIVER_WAIT_MS), interval: 50 });
      await sleep(1_000); // the driver has nothing left to do
      await w.checkEnds();
      // mutation: no wake when a check ends -> the second run waits an hour for the timer, red
      await vi.waitFor(() => expect(w.landed()).toBe(3), { timeout: loadScaledMs(DRIVER_WAIT_MS), interval: 50 });
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("a check that ends while a round is past its run is taken on by the next round", async () => {
    let slow = "", armed = false, calls = 0, entered!: () => void, release!: () => void;
    const inVisit = new Promise<void>((resolve) => { entered = resolve; }), released = new Promise<void>((resolve) => { release = resolve; });
    const w = await world(["a", "b", "c"], {
      behaviour: (item) => (item === slow ? "stoppable-silent" : "succeed"),
      wrapPort: (port): ExecutionPort => ({
        ...port,
        async collectWithEvidence(envelope, afterSeq) {
          if (armed && envelope.claim.workItemId === slow) {
            calls += 1;
            // The read ahead of the visit fails, so that the visit itself asks, and waits.
            if (calls === 1) throw new Error("no answer ahead");
            entered();
            await released;
          }
          return { report: await port.collect(envelope, afterSeq), readEvidence: (ref) => port.readEvidence!(ref) };
        },
      }),
    }); try {
      // The run visited last never finishes: a round waits for it when it is past the run with the check.
      const last = [...w.ids].sort().at(-1)!;
      slow = w.t.body(last).workItemId;
      writeFileSync(w.hold, "");
      const driver = w.t.driver();
      await untilDeadline(driver, () => w.checks().length === 1 && w.landed() === 1 && w.t.body(last).state === "accepted");
      const checked = w.checked();
      for (let quiet = 0; quiet < 3; await sleep(100)) quiet = await driver.round() ? 0 : quiet + 1;
      driver.start(3_600_000);
      armed = true;
      driver.kick();
      await inVisit;
      await w.checkEnds();
      expect(w.t.body(checked).state).toBe("collected");
      release();
      // mutation: the wake joins the round in flight -> nothing until the timer, red
      await vi.waitFor(() => expect(LANDED).toContain(w.t.body(checked).state), { timeout: loadScaledMs(10_000), interval: 50 });
      await driver.stop();
    } finally { release(); await w.dispose(); }
  });

  it("a driver that was not started begins no round when a check ends", async () => {
    const w = await world(["a", "b"]); try {
      const driver = w.t.driver();
      writeFileSync(w.hold, "");
      await untilDeadline(driver, () => w.checks().length === 1 && w.landed() === 1);
      await w.checkEnds();
      await sleep(1_500);
      // mutation: wake a driver that is not started -> landed, red
      expect(w.t.body(w.checked()).state).toBe("collected");
      await untilDeadline(driver, () => w.landed() === 2);
      await driver.stop();
    } finally { await w.dispose(); }
  });
});

// Correction 2026-12-27 of the same spec: an attempt a person accepted lands on the same branch, so it takes the same turn.
describe("an accepted attempt takes the group's one landing check too", { timeout: loadScaledMs(90_000) }, () => {
  const OWNER = { client: "web", principal: "user:owner" };
  /** Tasks named f* fail and their attempts are accepted; the others succeed. All are finished, and one check is held. */
  async function accepted(taskIds: string[]) {
    const w = await world(taskIds, { behaviour: (item) => (item.startsWith("f") ? "failed" : "succeed"), sealedOwnerProof: true });
    const failed = w.ids.filter((id) => (w.t.body(id).taskId as string).startsWith("f"));
    const driver = w.t.driver();
    await untilDeadline(driver, () => failed.every((id) => w.t.body(id).state === "blocked"));
    for (const [index, id] of failed.entries()) {
      const closed = w.t.service.closeRun(w.t.h.command("close-run", { runId: id }, `close-${index}`));
      if ("error" in closed) throw new Error(JSON.stringify(closed));
    }
    await untilDeadline(driver, () => failed.every((id) => w.t.body(id).drive.cleanedUp === true));
    const accept = async () => {
      for (const [index, id] of failed.entries()) {
        const command = w.t.h.command("accept-attempt", { taskId: w.t.body(id).taskId, runId: id, note: "read the diff" }, `accept-${index}`);
        expect(await withCommandContext(command.commandId, OWNER, () => w.t.service.acceptAttempt(command))).toMatchObject({ result: { runId: id } });
      }
    };
    const done = () => failed.filter((id) => w.t.body(id).operatorAcceptance?.state === "landed").length;
    return { ...w, driver, failed, accept, done };
  }

  it("three accepted at once are checked once each, and a held check holds the others", async () => {
    const w = await accepted(["f1", "f2", "f3"]); try {
      writeFileSync(w.hold, "");
      await w.accept();
      await untilDeadline(w.driver, () => w.checks().length >= 1);
      for (let i = 0; i < 3; i += 1) await w.driver.round();
      // mutation: drop the rule for accepted attempts -> three checks side by side, red
      expect(w.checks()).toHaveLength(1);
      await rm(w.hold, { force: true });
      await untilDeadline(w.driver, () => w.done() === 3);
      expect(w.checks()).toHaveLength(3);
      await w.driver.stop();
    } finally { await w.dispose(); }
  });

  it("the turn is one for both kinds: each waits for the other's check, and only while that run is still to land", async () => {
    const w = await accepted(["a", "f1"]); try {
      await untilDeadline(w.driver, () => w.landed() === 1);
      await w.accept();
      const [ordinary, attempt] = [w.ids.find((id) => !w.failed.includes(id))!, w.failed[0]!];
      const groupId = w.t.body(attempt).groupId as string;
      const set = (id: string, change: object) => w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...w.t.body(id), ...change }), id);
      const empty = (): DriverContext => ({ reconciling: new Map(), stopped: false, postMergeChecks: new Map(), acceptChecks: new Map() });
      const starts = async (checks: ReadonlyMap<string, AcceptCheck | PostMergeCheck>, id: string): Promise<boolean> => {
        const mine = checks.get(id);
        if (mine === undefined) return false;
        mine.controller.abort();
        await vi.waitFor(() => expect(mine.settled).not.toBeNull(), { timeout: loadScaledMs(10_000) });
        return true;
      };
      const landedBody = w.t.body(ordinary);

      // An ordinary run's check holds the accepted attempt while that run is `collected`, and no longer.
      const beside = async (state: string): Promise<boolean> => {
        const context = empty();
        context.postMergeChecks!.set(ordinary, { controller: new AbortController(), groupId, old: "", next: "", settled: null });
        set(ordinary, { state });
        try { await stepAcceptAttempt(w.t.deps, attempt, context); } finally { set(ordinary, landedBody); }
        return starts(context.acceptChecks!, attempt);
      };
      expect(await beside("collected")).toBe(false);
      expect(await beside("blocked")).toBe(true);

      // And the accepted attempt's check holds the ordinary run while the acceptance is pending.
      const held = empty();
      held.acceptChecks!.set(attempt, { controller: new AbortController(), groupId, old: "", next: "", attemptSha: "", pending: [], settled: null });
      set(ordinary, { state: "collected" });
      // mutation: look at one kind of check only -> it goes on and finds its landing, true, red
      expect(await stepD(w.t.deps, ordinary, held)).toBe(false);
      const intent = w.t.body(attempt).operatorAcceptance;
      // A stopped group visits no accepted attempt, but still lands what was finished, and its handoff waits for that.
      const group = w.t.h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId) as { body: string };
      const setGroup = (body: string) => w.t.h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(body, groupId);
      setGroup(JSON.stringify({ ...JSON.parse(group.body), stopped: true }));
      // mutation: count the accepted attempt of a stopped group -> the handoff never ends, false, red
      expect(await stepD(w.t.deps, ordinary, held)).toBe(true);
      setGroup(group.body);
      set(ordinary, { state: "collected" });
      set(attempt, { operatorAcceptance: { ...intent, state: "refused" } });
      expect(await stepD(w.t.deps, ordinary, held)).toBe(true);
      set(attempt, { operatorAcceptance: intent });
      await untilDeadline(w.driver, () => w.done() === 1);
      await w.driver.stop();
    } finally { await w.dispose(); }
  });

  it("two checks that did start side by side do not wait for each other", async () => {
    const w = await accepted(["f1", "f2"]); try {
      await w.accept();
      const [one, two] = w.failed as [string, string];
      const context: DriverContext = { reconciling: new Map(), stopped: false, postMergeChecks: new Map(), acceptChecks: new Map() };
      await stepAcceptAttempt(w.t.deps, one, context);
      const mine = context.acceptChecks!.get(one)!;
      await vi.waitFor(() => expect(mine.settled).not.toBeNull(), { timeout: loadScaledMs(10_000) });
      context.acceptChecks!.set(two, { ...mine, settled: null });
      // mutation: ask for the turn before taking one's own answer -> neither ever lands, red
      await stepAcceptAttempt(w.t.deps, one, context);
      expect(w.t.body(one).operatorAcceptance.state).toBe("landed");
      await w.driver.stop();
    } finally { await w.dispose(); }
  });

  it("a started driver takes an accepted attempt's answer when it is there", async () => {
    const w = await accepted(["f1", "f2"]); try {
      await w.accept();
      w.driver.start(3_600_000);
      w.driver.kick();
      // mutation: no wake when an accepted attempt's check ends -> nothing until the timer, red
      await vi.waitFor(() => expect(w.done()).toBe(2), { timeout: loadScaledMs(20_000), interval: 50 });
      await w.driver.stop();
    } finally { await w.dispose(); }
  });
});
