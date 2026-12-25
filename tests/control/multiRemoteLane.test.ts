// Spec 2026-12-25-multi-remote-off-the-round-design.md: a remote that does not answer holds its own group's landing, not the
// driver's round. The lane does nothing but ask the remote; every record is written in a round.
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriverCrash, type RemoteAsk } from "../../src/control/driverCore.js";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { __setRunChildForTests, spawnRunChild } from "../../src/control/integrationGit.js";
import type { MultiLandingDeps } from "../../src/control/multiLanding.js";
import { initialLanding, readMultiLanding } from "../../src/control/multiLandingRecord.js";
import { multiDirOf } from "../../src/control/multiGroup.js";
import { readGroup, saveGroup } from "../../src/control/queries.js";
import { git } from "../../src/scheduler/gitExec.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { multiLandingWorld, type MultiLandingWorld } from "./fixtures/multiLandingWorld.js";

let w: MultiLandingWorld | null = null;
afterEach(async () => { __setRunChildForTests(null); await w?.dispose(); w = null; });

/** The remote lane by hand: a turn runs when the test says so. */
function lane() {
  const turns: Array<() => Promise<boolean>> = [], asks = new Map<string, RemoteAsk>();
  const remote: MultiLandingDeps["remote"] = { asks, start: (_groupId, turn) => { turns.push(turn); } };
  return { remote, asks, turns, run: () => turns.shift()!() };
}
const remoteCalls: string[] = [];
/** Records each git child that speaks to a remote. */
function watchRemote(): void {
  remoteCalls.length = 0;
  __setRunChildForTests(async (bin, args, opts) => {
    for (const verb of ["push", "fetch", "ls-remote"]) if (args.includes(verb)) remoteCalls.push(verb);
    return spawnRunChild(bin, args, opts);
  });
}

describe("a multi landing asks its remotes off the round", { timeout: loadScaledMs(60_000) }, () => {
  it("no round speaks to the remote, no turn writes the record, and the rounds after the answers land it all", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    watchRemote();
    const round = async (): Promise<void> => {
      const before = remoteCalls.length;
      await world.pass({ remote });
      // mutation: run the question inside the pass -> red
      expect(remoteCalls.length).toBe(before);
    };
    const turn = async (): Promise<void> => {
      const before = JSON.stringify(world.body()), seen = remoteCalls.length;
      expect(await l.run()).toBe(true);
      expect(remoteCalls.length).toBeGreaterThan(seen);
      expect(JSON.stringify(world.body())).toBe(before);
    };
    await round();
    expect(world.landing().state).toBe("idle");
    // Asked once however many rounds pass meanwhile. mutation: forget the question in flight -> two turns, red
    await round(); await round();
    expect(l.turns).toHaveLength(1);
    await turn();                                 // the target's tip
    await round();
    expect(world.landing()).toMatchObject({ state: "landing", pending: { landed: [] } });
    await round();                                // local lands in the round; the push is handed over
    expect(world.landing()).toMatchObject({ state: "landing", pending: { landed: ["local"] } });
    expect(world.tipOf(world.bare, "refs/heads/main")).toBe(world.remoteMain);
    await turn();                                 // the push
    expect(world.tipOf(world.bare, "refs/heads/main")).not.toBe(world.remoteMain);
    await round();
    expect(world.landing()).toMatchObject({ state: "landed", lastLanded: { local: world.localWork, remote: world.remoteWork, posts: world.postsWork } });
    expect(l.turns).toHaveLength(0);
    expect(l.asks.size).toBe(0);
  });

  it("a group stopped while its question waited asks nothing, and an answer that came during the stop is not used after it", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    const stop = (stopped: boolean): void => { world.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...world.body(), stopped })); };
    watchRemote();
    await world.pass({ remote });
    stop(true);
    // mutation: no look at the group in the turn -> the remote is asked, red
    expect(await l.run()).toBe(false);
    expect(remoteCalls).toEqual([]);
    stop(false);
    await world.pass({ remote });
    expect(await l.run()).toBe(true);
    stop(true);
    await world.pass({ remote });
    // mutation: keep the answer of a skipped group -> red
    expect(l.asks.size).toBe(0);
  });

  it("an answer for a work branch that moved since is asked for again", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    await world.pass({ remote });
    await l.run();
    const later = world.commitWith(world.repoOf(world.remote), world.remoteWork, { "remote.txt": "later\n" }, "remote later");
    world.repoOf(world.remote)(["update-ref", "refs/heads/orca/g", later]);
    await world.pass({ remote });
    // mutation: take any settled answer -> the plan is journaled, red
    expect(world.landing().state).toBe("idle");
    expect(l.turns).toHaveLength(1);
  });

  it("a push that landed before a crash is recorded by the next process, not pushed again", async () => {
    const world = w = await multiLandingWorld(), l = lane();
    await world.pass({ remote: l.remote }); await l.run();
    await world.pass({ remote: l.remote }); await world.pass({ remote: l.remote });
    await l.run();
    const pushed = world.tipOf(world.bare, "refs/heads/main");
    await expect(world.pass({ remote: l.remote, crash: (at) => { if (at === "multi-land-after-publish:remote") throw new DriverCrash(at); } })).rejects.toBeInstanceOf(DriverCrash);
    expect(world.landing().pending!.landed).toEqual(["local"]);
    const next = lane();
    watchRemote();
    await world.pass({ remote: next.remote }); await next.run(); await world.pass({ remote: next.remote });
    expect(world.landing()).toMatchObject({ state: "landed", lastLanded: { remote: world.remoteWork } });
    expect(remoteCalls).not.toContain("push");
    expect(world.tipOf(world.bare, "refs/heads/main")).toBe(pushed);
  });

  it("work that lands while the push is open keeps the group from ending landed", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    await world.pass({ remote }); await l.run(); await world.pass({ remote }); await world.pass({ remote });
    expect(world.landing().pending!.landed).toEqual(["local"]);
    const later = world.commitWith(world.repoOf(world.local), world.localWork, { "local.txt": "later\n" }, "local later");
    world.repoOf(world.local)(["update-ref", "refs/heads/orca/g", later]);
    await l.run(); await world.pass({ remote });
    // The group counts as done only when `landed`. mutation: end `landed` whatever moved -> red
    expect(world.landing()).toMatchObject({ state: "idle", pending: null, lastLanded: { local: world.localWork, remote: world.remoteWork } });
    await world.settle();
    expect(world.landing()).toMatchObject({ state: "landed", lastLanded: { local: later } });
  });

  it("an answer that came while the group was archived is not used after it is brought back", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    await world.pass({ remote }); await l.run();
    const body = world.body(), put = (value: unknown): void => { world.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(value)); };
    put({ ...body, archived: { at: 1, actor: "owner@example.invalid" } });
    await world.pass({ remote });
    // mutation: leave an archived group before its answer is dropped -> red
    expect(l.asks.size).toBe(0);
  });

  it("a remote that refuses is told as it was: the reason and its key on the record", async () => {
    const world = w = await multiLandingWorld(), l = lane(), remote = l.remote;
    world.repoOf(world.bare)(["update-ref", "-d", "refs/heads/main"]);
    await world.pass({ remote }); await l.run(); await world.pass({ remote });
    expect(world.landing()).toMatchObject({ state: "blocked", failedKey: "remote", reason: "multi-dir-target-missing:remote" });
  });
});

it("the driver's rounds go on while a multi landing's push hangs, and the answer is taken without a timer", { timeout: loadScaledMs(60_000) }, async () => {
  const t = await driverHarness([{ taskId: "a" }]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const landing = () => readMultiLanding(multiDirOf(readGroup(t.h.store, "g") as never)!.landing)!;
  try {
    const bare = join(t.h.root, "remote.git");
    await git(t.h.root, ["init", "-q", "--bare", bare]);
    await git(t.repo, ["remote", "add", "origin", bare]);
    await git(t.repo, ["push", "-q", "origin", "main"]);
    const main = (await git(t.repo, ["rev-parse", "main"])).trim();
    const runId = await t.claim(), first = t.driver();
    await t.until(first, () => t.body(runId).state === "settled");
    await first.stop();
    t.h.store.transaction(() => saveGroup(t.h.store, { ...readGroup(t.h.store, "g"), multiDir: {
      project: "p", dirs: [{ key: "r", repoId: "repo", kind: "repo" }, { key: "kept", repoId: "kept", kind: "repo" }],
      landing: { ...initialLanding([{ key: "r", scheme: { delivery: "push-target", trigger: "task", method: "merge", target: "main", remote: "origin" } }, { key: "kept", scheme: { delivery: "keep" } }], 1), lastLanded: { r: main } },
    } } as never));
    let pushes = 0;
    __setRunChildForTests(async (bin, args, opts) => { if (args.includes("push")) { pushes += 1; await gate; } return spawnRunChild(bin, args, opts); });
    let rounds = 0;
    const driver = createExecutionDriver({ ...t.deps, resolveRepository: () => { rounds += 1; return t.repo; } });
    driver.kick();
    await vi.waitFor(() => { expect([pushes, landing()]).toEqual([1, expect.anything()]); }, { timeout: 15_000, interval: 20 });
    // Each round looks the group up again, and none waits. mutation: the driver passes no lane -> the round never ends, red
    for (let i = 0; i < 3; i += 1) {
      const before = rounds;
      await vi.waitFor(() => { driver.kick(); expect(rounds).toBeGreaterThan(before); }, { timeout: 5_000, interval: 50 });
    }
    expect(pushes).toBe(1);
    expect(landing().state).toBe("landing");
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await vi.waitFor(() => { expect(landing().state).toBe("landed"); }, { timeout: 15_000, interval: 20 });
    expect((await git(bare, ["rev-parse", "main"])).trim()).not.toBe(main);
    await driver.stop();
  } finally { release(); await t.h.dispose(); }
});
