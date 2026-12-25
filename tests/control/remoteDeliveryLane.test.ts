// Spec 2026-12-24 (remote delivery off the round), Revision 1: a remote that does not answer holds its own delivery, not
// the driver's round. Real git children; the push alone is held by the runner seam until the test lets it go.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriverCrash } from "../../src/control/driverCore.js";
import { createExecutionDriver, type ExecutionDriver } from "../../src/control/executionDriver.js";
import { __setRunChildForTests, gitChild, spawnRunChild, type ChildResult } from "../../src/control/integrationGit.js";
import { conflictCopyOf } from "../../src/control/integrationResolve.js";
import { integratePendingGroups } from "../../src/control/integrationPass.js";
import { newGroupIntegration, readGroupIntegration, type GroupIntegration, type IntegrationScheme } from "../../src/control/integrationScheme.js";
import { readGroup, saveGroup } from "../../src/control/queries.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { git } from "../../src/scheduler/gitExec.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const PUSH: IntegrationScheme = { delivery: "push-branch", trigger: "task", target: "main", remote: "origin" };
const LOCAL: IntegrationScheme = { delivery: "local", trigger: "task", method: "merge", target: "release" };
const record = (t: Harness): GroupIntegration => readGroupIntegration(readGroup(t.h.store, "g"))!;
const setRecord = (t: Harness, integration: GroupIntegration): void => {
  t.h.store.transaction(() => saveGroup(t.h.store, { ...readGroup(t.h.store, "g"), integration } as never));
};
const landed = (t: Harness): Promise<string> => git(t.repo, ["rev-parse", "refs/heads/orca/g"]).then((out) => out.trim());

async function world(tasks = ["a", "b"]) {
  const t = await driverHarness(tasks.map((taskId) => ({ taskId })));
  const bare = join(t.h.root, "remote.git");
  await git(t.h.root, ["init", "-q", "--bare", bare]);
  await git(t.repo, ["remote", "add", "origin", bare]);
  await git(t.repo, ["push", "-q", "origin", "main"]);
  setRecord(t, { ...newGroupIntegration(PUSH)!, frozen: true });
  return t;
}

/** Holds every push until `release`; `pushes` counts the ones started. `answer` replaces a push's own work. */
function holdPushes(answer?: (n: number) => ChildResult | Error | null) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen = { pushes: 0, active: 0, overlapped: false };
  __setRunChildForTests(async (bin, args, opts) => {
    if (!args.includes("push")) return spawnRunChild(bin, args, opts);
    const n = ++seen.pushes;
    if (++seen.active > 1) seen.overlapped = true;
    try {
      await gate;
      const instead = answer?.(n) ?? null;
      if (instead instanceof Error) throw instead;
      return instead ?? await spawnRunChild(bin, args, opts);
    } finally { seen.active -= 1; }
  });
  return { seen, release };
}

/** Only the driver's own rounds, with no timer: what it does not start by itself never happens here. */
async function kicked(driver: ExecutionDriver, done: () => boolean, what: string): Promise<void> {
  driver.kick();
  await vi.waitFor(() => { if (!done()) throw new Error(`the driver never reached: ${what}`); }, { timeout: 15_000, interval: 20 });
}

afterEach(() => { __setRunChildForTests(null); vi.restoreAllMocks(); });

describe("a delivery to a remote does not hold the round", { timeout: loadScaledMs(60_000) }, () => {
  it("another run is claimed, lands and settles while a push hangs, and no second delivery of the group starts", async () => {
    const t = await world(); const { seen, release } = holdPushes(); try {
      const driver = t.driver();
      const first = await t.claim();
      // mutation: the pass awaits the turn instead of handing it over -> `b` never settles, red
      await kicked(driver, () => seen.pushes === 1 && t.body(first).state === "settled", "the held push");
      const tipA = await landed(t);
      const second = await t.claim();
      await kicked(driver, () => t.body(second).state === "settled", "b settled during the push");
      expect(await landed(t)).not.toBe(tipA);
      // mutation: busy() answers false -> a second turn is queued and pushes after the first, seen below
      expect(record(t)).toMatchObject({ lastIntegrated: null, pending: { tip: tipA } });
      expect(seen.pushes).toBe(1);
      // The rounds that landed b have ended: none of them is left to pick b's delivery up.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      release();
      // No timer and no further kick: the finished delivery starts the round that finds b's landing due.
      // mutation: a delivery that moved its record asks for no round -> red
      await vi.waitFor(async () => { expect(record(t).lastIntegrated).toBe(await landed(t)); }, { timeout: 15_000, interval: 20 });
      expect(seen).toMatchObject({ pushes: 2, overlapped: false });
    } finally { release(); await t.h.dispose(); }
  });

  it("a copy the lane is making and a scheme changed to local both wait for the turn to end", async () => {
    const t = await world(["a"]); const { seen, release } = holdPushes(); try {
      const driver = t.driver();
      const runId = await t.claim();
      await kicked(driver, () => seen.pushes === 1 && t.body(runId).state === "settled", "the held push");
      const copy = conflictCopyOf(t.deps.roots.workspacesRoot, "g", 1);
      mkdirSync(copy, { recursive: true });
      await git(t.repo, ["branch", "release", "main"]);
      setRecord(t, { ...newGroupIntegration(LOCAL)!, frozen: true });
      for (let i = 0; i < 3; i += 1) await driver.round();
      // mutation: the busy check after the copy removal, or gone -> the copy is deleted / the local delivery ran, red
      expect(existsSync(copy)).toBe(true);
      expect(record(t)).toMatchObject({ lastIntegrated: null, pending: null });
      release();
      // The turn that ended moved nothing (its scheme is gone), so the next round is the timer's: here, a kick.
      await vi.waitFor(() => { driver.kick(); expect(record(t).lastIntegrated).not.toBeNull(); }, { timeout: 15_000, interval: 50 });
      await vi.waitFor(() => { driver.kick(); expect(existsSync(copy)).toBe(false); }, { timeout: 15_000, interval: 50 });
      expect(record(t).scheme.delivery).toBe("local");
      await git(t.repo, ["merge-base", "--is-ancestor", await landed(t), "release"]);
    } finally { release(); await t.h.dispose(); }
  });

  it("a queued turn whose group became local meanwhile leaves it to the round", async () => {
    const t = await world(["a"]); try {
      const runId = await t.claim();
      const { release } = holdPushes(); release();
      const turns: Array<() => Promise<boolean>> = [];
      const pass = () => integratePendingGroups({ store: t.h.store, roots: t.deps.roots, admissionGate: t.deps.admissionGate, repoPathOf: () => t.repo, now: Date.now,
        ghBin: "/nonexistent/gh", stopped: () => false, offRound: { busy: () => false, start: (_groupId, turn) => { turns.push(turn); } } });
      setRecord(t, { ...record(t), frozen: false });
      await t.until(t.driver(), () => t.body(runId).state === "settled");
      setRecord(t, { ...record(t), frozen: true });
      expect(await pass()).toBe(false);
      expect(turns).toHaveLength(1);
      await git(t.repo, ["branch", "release", "main"]);
      setRecord(t, { ...newGroupIntegration(LOCAL)!, frozen: true });
      expect(await turns[0]!()).toBe(false); // mutation: the turn does not decide again -> it merges locally off the round, red
      expect(record(t)).toMatchObject({ lastIntegrated: null, pending: null });
      expect(await pass()).toBe(true);
      expect(turns).toHaveLength(1);
      expect(record(t).lastIntegrated).toBe(await landed(t));
    } finally { await t.h.dispose(); }
  });

  // Independent review 2026-12-24: the pass reads every group and lists the copies before its loop.
  it("a copy a turn recorded while the pass was with an earlier group is kept", async () => {
    const t = await world(["a"]); try {
      const copy = conflictCopyOf(t.deps.roots.workspacesRoot, "g", 1);
      mkdirSync(copy, { recursive: true });
      let asked = 0;
      const busy = (): boolean => {
        // The turn ends just before the pass asks about its group: the record now names the copy.
        if (++asked === 1) setRecord(t, { ...record(t), state: "conflict", reason: "integration-conflict",
          conflict: { attempt: 1, key: "integrate-g-1", base: "a".repeat(40), tip: "b".repeat(40), paths: ["f"] } } as GroupIntegration);
        return false;
      };
      await integratePendingGroups({ store: t.h.store, roots: t.deps.roots, admissionGate: t.deps.admissionGate, repoPathOf: () => t.repo, now: Date.now,
        ghBin: "/nonexistent/gh", stopped: () => false, offRound: { busy, start: () => undefined } });
      expect(asked).toBe(1);
      expect(existsSync(copy)).toBe(true); // mutation: the record not read again -> the copy is deleted, red
    } finally { await t.h.dispose(); }
  });

  it("stop() waits for the push in flight", async () => {
    const t = await world(["a"]); const { seen, release } = holdPushes(); try {
      const driver = t.driver();
      const runId = await t.claim();
      await kicked(driver, () => seen.pushes === 1 && t.body(runId).state === "settled", "the held push");
      let activeAtStop = -1;
      const stopping = driver.stop().then(() => { activeAtStop = seen.active; });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      release(); await stopping;
      expect(activeAtStop).toBe(0); // mutation: stop() does not await the lane -> 1, red
      expect(record(t).lastIntegrated).toBe(await landed(t));
    } finally { release(); await t.h.dispose(); }
  });

  it("a crash point in a turn ends the driver, and the next driver finishes from the write-ahead record", async () => {
    const t = await world(["a"]); try {
      await t.claim();
      const crashing = createExecutionDriver({ ...t.deps, crash: (at) => { if (at === "after-publish") throw new DriverCrash(at); } });
      await kicked(crashing, () => crashing.crashed !== null, "the crash"); // mutation: the turn swallows DriverCrash -> red
      expect(record(t)).toMatchObject({ lastIntegrated: null, pending: { tip: await landed(t) } });
      await crashing.stop();
      await kicked(t.driver(), () => record(t).lastIntegrated !== null, "the finished delivery");
    } finally { await t.h.dispose(); }
  });

  it("a turn that throws is named, and the lane takes the next one", async () => {
    const t = await world(["a"]); try {
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      const runId = await t.claim();
      let broken = true;
      const { seen, release } = holdPushes(() => {
        if (!broken) return null;
        // The record is unreadable when the turn wants to settle: outside the pass's per-group handling.
        broken = false;
        const body = String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body);
        t.h.store.db.prepare("UPDATE groups SET body='{' WHERE id='g'").run();
        // Readable again once the turn was named, not after a fixed time: a busy machine reached the settle later than that.
        const named = setInterval(() => {
          if (!stderr.mock.calls.some(([line]) => String(line).startsWith("orca-driver: integration g:"))) return;
          clearInterval(named);
          t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(body);
        }, 20);
        named.unref();
        return null;
      });
      const driver = t.driver();
      await kicked(driver, () => seen.pushes === 1 && t.body(runId).state === "settled", "the held push");
      release();
      // mutation: no catch in the turn -> an unhandled rejection, and the lane skips every later turn, red
      await vi.waitFor(() => { driver.kick(); expect(record(t).lastIntegrated).not.toBeNull(); }, { timeout: 15_000, interval: 50 });
      expect(stderr.mock.calls.some(([line]) => String(line).startsWith("orca-driver: integration g:"))).toBe(true);
    } finally { await t.h.dispose(); }
  });
});

describe("git worktree in a delivery (Revision 1, B3)", () => {
  it("is asked again while another worktree is being created or removed, and no other failure is", async () => {
    const answers = ["fatal: failed to read .git/worktrees/x/commondir: Success", "fatal: Invalid path '/r/.git/worktrees/x': No such file or directory", ""];
    let calls = 0;
    __setRunChildForTests(async () => { const stderr = answers[calls++] ?? ""; return { code: stderr === "" ? 0 : 128, stdout: "", stderr }; });
    expect((await gitChild("/", ["worktree", "list", "--porcelain"])).code).toBe(0); // mutation: no retry -> 128, red
    expect(calls).toBe(3);
    calls = 0;
    expect((await gitChild("/", ["merge-base", "a", "b"])).code).toBe(128);
    expect(calls).toBe(1);
  });
});
