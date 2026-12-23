import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readDriverRun } from "../../src/control/driverCore.js";
import { otherSideOfWeb } from "../../src/control/driverLanding.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import type { WebFixtureTask } from "./fixtures/web.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Handoff delivery spec §5.2 (human ruling "parallel is not only two"; controller decisions N1, N2) and
// §11 I7 / §13.2 I-6: a landing that conflicts with several landed tasks is reconciled against all of them
// at once, a group has at most one landing reconciling at a time, and every reconciliation spawn is booked
// on the group, a second spawn after a moved tip included.
const LANDED = ["landed", "settled"];
// The reconciliation is a background process: its progress is wall-clock time, not rounds (execution
// driver deviation, Task 6 fix round 1, m3). Rounds 50 ms apart for at most 20 s.
const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "sleep-first" });

async function harness(tasks: readonly WebFixtureTask[], files: (id: string) => Record<string, string>, reconcile: { files: Record<string, string>; holdMs?: number; status?: string }) {
  const t = await driverHarness(tasks, { files });
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  await writeFile(t.deps.agentsTablePath, JSON.stringify({ status: "succeeded", spent: 7, holdMs: 0, ...reconcile }));
  // Deviation D12: by default the group's reserve (20% of base) is smaller than one task's token budget,
  // so a reconciliation is refused until another run settles. Raise the ceiling explicitly.
  const limit = readControlGroup(t.h.store, "epoch-test", "g").ledger.groupLimit;
  const raised = t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: limit.tokens! + 10_000_000 } }));
  if ("error" in raised) throw new Error(`set-limit refused: ${JSON.stringify(raised.error)}`);
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  const spawns = () => existsSync(`${t.deps.agentsTablePath}.runs`) ? readFileSync(`${t.deps.agentsTablePath}.runs`, "utf8").trim().split("\n") : [];
  const bookings = () => (t.h.store.db.prepare("SELECT id FROM outbox WHERE kind='reconcile-usage' ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id);
  const taskOf = (runId: string): string => t.body(runId).taskId;
  return { ...t, spawns, bookings, taskOf };
}

const shared = (id: string) => ({ "shared.txt": `${id}\n` });
const threeShared = [{ taskId: "a", targetPaths: ["shared.txt"] }, { taskId: "b", targetPaths: ["shared.txt"] }, { taskId: "d", targetPaths: ["shared.txt"] }];

describe("N1u: the other side of a conflict is every landed task it touches (spec §5.2 N1)", { timeout: loadScaledMs(60_000) }, () => {
  it("answers both landed tasks, sorted by task id, where the two-sided rule escalated \"2\"; none still escalates \"0\"", async () => {
    // Runs are visited by run id (a random UUID). The answer must be sorted by task id, so the fixture is
    // retried until b's run id sorts before a's -- the one order in which an unsorted answer shows.
    for (let tries = 0; ; tries += 1) {
      const t = await harness([{ taskId: "a" }, { taskId: "b" }, { taskId: "d" }], (id) => ({ [id]: `${id}\n` }), { files: {} });
      try {
        const ids = [await t.claim(), await t.claim(), await t.claim()];
        const byTask = new Map(ids.map((id) => [t.taskOf(id), id]));
        if (!(byTask.get("b")! < byTask.get("a")!)) { if (tries < 15) continue; throw new Error("run ids never sorted b before a"); }
        // Ruling: R2 (#241, plan 2026-11-10 T6) -- a clean merge onto a moved tip now waits for its post-merge check, which
        // runs off the round, so one direct stepD call no longer lands it (and a second caller would race the driver's own
        // check). The same driver lands a and b instead, rounds 50 ms apart up to a deadline; what is asserted is unchanged.
        const driver = t.driver();
        await t.until(driver, () => ids.every((id) => ["collected", ...LANDED].includes(t.body(id).state)));
        const abLanded = () => [byTask.get("a")!, byTask.get("b")!].every((id) => LANDED.includes(t.body(id).state));
        for (const deadline = Date.now() + loadScaledMs(20_000); !abLanded() && Date.now() < deadline;) { await driver.round(); if (!abLanded()) await new Promise((resolve) => setTimeout(resolve, 50)); }
        expect([t.body(byTask.get("a")!).state, t.body(byTask.get("b")!).state].every((state) => LANDED.includes(state))).toBe(true);
        const d = readDriverRun(t.h.store, byTask.get("d")!);
        expect(await otherSideOfWeb(t.h.store, t.repo, d, ["a", "b"])).toEqual({ taskIds: ["a", "b"] });
        expect(await otherSideOfWeb(t.h.store, t.repo, d, ["b"])).toEqual({ taskIds: ["b"] });
        expect(await otherSideOfWeb(t.h.store, t.repo, d, ["base.txt"])).toEqual({ escalate: "0" });
        return;
      } finally { await t.h.dispose(); }
    }
  });
});

describe("three runs conflicting on one file (spec §5.2 N1, N2)", { timeout: loadScaledMs(60_000) }, () => {
  it("lands all three with exactly two reconciliations, the second against both landed tasks", async () => {
    const t = await harness(threeShared, shared, { files: { "shared.txt": "a\nb\nd\n" } }); try {
      const ids = [await t.claim(), await t.claim(), await t.claim()];
      await untilDeadline(t.driver(), () => ids.every((id) => [...LANDED, "blocked"].includes(t.body(id).state)));
      expect(ids.map((id) => t.body(id).state).every((state) => LANDED.includes(state))).toBe(true);
      expect(t.spawns()).toHaveLength(2);
      const reconciled = ids.filter((id) => t.body(id).drive.reconcile !== null)
        .sort((x, y) => t.body(x).drive.reconcile.otherTaskIds.length - t.body(y).drive.reconcile.otherTaskIds.length);
      expect(reconciled).toHaveLength(2);
      const [once, twice] = reconciled.map((id) => ({ id, record: t.body(id).drive.reconcile, landed: t.body(id).drive.landedCommit }));
      const first = ids.find((id) => t.body(id).drive.reconcile === null)!;
      expect(once!.record).toMatchObject({ otherTaskIds: [t.taskOf(first)], otherTaskId: t.taskOf(first), spawnSeq: 1, outcome: "succeeded" });
      const both = [t.taskOf(first), t.taskOf(once!.id)].sort();
      expect(twice!.record).toMatchObject({ otherTaskIds: both, otherTaskId: both[0], spawnSeq: 1, outcome: "succeeded" });
      // Ruling (2026-11-12, tester follow-up H): #277 -- a landing's subject is the task's goal ("ship" here), its run id an Orca-Run trailer.
      expect(git(t.repo, "log", "-1", "--format=%s", once!.landed)).toMatch(new RegExp(`^[^:]+: ship \\(reconciled with ${t.taskOf(first)}\\)$`)); // #720: the subject leads with the task id
      expect(git(t.repo, "log", "-1", "--format=%s", twice!.landed)).toMatch(new RegExp(`^[^:]+: ship \\(reconciled with ${both.join(", ")}\\)$`)); // #720
      // Each task landed exactly once: no moved-tip reset re-landed anything (N2).
      expect(git(t.repo, "rev-list", "--first-parent", "--count", "main..refs/heads/orca/g")).toBe("3");
      expect(git(t.repo, "show", "refs/heads/orca/g:shared.txt")).toBe("a\nb\nd");
      // 10 tokens of work per task, 7 per reconciliation.
      expect(t.bookings()).toHaveLength(2);
      expect(readWebGroup(t.h.store, "g").used.tokens).toBe(44);
    } finally { await t.h.dispose(); }
  });

  it("N2: while one run of the group is reconciling, a sibling collected run does not land until the reconciliation has", async () => {
    const t = await harness([...threeShared.slice(0, 2), { taskId: "d" }], (id) => id === "d" ? { d: "d\n" } : shared(id), { files: { "shared.txt": "a\nb\n" }, holdMs: 5_000 }); try {
      const pair = [await t.claim(), await t.claim()];
      expect(pair.map(t.taskOf).sort()).toEqual(["a", "b"]);
      const driver = t.driver();
      await untilDeadline(driver, () => pair.some((id) => t.body(id).drive?.reconcile?.pid != null));
      const reconciling = pair.find((id) => t.body(id).state === "reconciling")!;
      // The driver armed the next start wake itself (replenishStartWakes); delivering it claims d.
      const delivered = await deliverScheduledStart(t.dispatch, "g");
      if (delivered.kind !== "claimed") throw new Error(`claim refused: ${JSON.stringify(delivered)}`);
      const sibling = delivered.runId;
      expect(t.taskOf(sibling)).toBe("d");
      await t.until(driver, () => t.body(sibling).state === "collected");
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      for (let i = 0; i < 3; i += 1) await driver.round();
      expect(t.body(reconciling).state).toBe("reconciling");
      expect(t.body(sibling).state).toBe("collected");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(tip);
      await untilDeadline(driver, () => [...pair, sibling].every((id) => LANDED.includes(t.body(id).state)));
      expect(t.spawns()).toHaveLength(1);
      expect(t.body(reconciling).drive.reconcile.spawnSeq).toBe(1);
      expect(git(t.repo, "rev-parse", `${t.body(sibling).drive.landedCommit}^1`)).toBe(t.body(reconciling).drive.landedCommit);
    } finally { await t.h.dispose(); }
  });
});

describe("a reconciliation reset by a moved tip and spawned again (spec §11 I7, §13.2 I-6)", { timeout: loadScaledMs(60_000) }, () => {
  it("books both spawns on the group under two distinct keys", async () => {
    const t = await harness(threeShared.slice(0, 2), shared, { files: { "shared.txt": "a\nb\n" }, holdMs: 1_500 }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.some((id) => t.body(id).drive?.reconcile?.pid != null));
      const runId = ids.find((id) => t.body(id).state === "reconciling")!;
      // A person moves orca/g while the reconciliation runs: its merge now has a stale first parent.
      git(t.repo, "checkout", "-q", "orca/g");
      await writeFile(`${t.repo}/person.txt`, "a person's own\n");
      git(t.repo, "add", "person.txt");
      git(t.repo, "commit", "-qm", "by hand");
      const moved = git(t.repo, "rev-parse", "HEAD");
      await untilDeadline(driver, () => ids.every((id) => [...LANDED, "blocked"].includes(t.body(id).state)));
      expect(ids.every((id) => LANDED.includes(t.body(id).state))).toBe(true);
      expect(t.spawns()).toHaveLength(2);
      expect(t.body(runId).drive.reconcile).toMatchObject({ spawnSeq: 2, outcome: "succeeded" });
      expect(git(t.repo, "rev-parse", `${t.body(runId).drive.landedCommit}^1`)).toBe(moved);
      // The second reconciliation ran on the moved tip: the person's commit survives the landing.
      expect(git(t.repo, "show", "refs/heads/orca/g:person.txt")).toBe("a person's own");
      await driver.round(); await driver.round();
      expect(t.bookings()).toEqual([`reconcile-usage:${runId}:spawn-1`, `reconcile-usage:${runId}:spawn-2`]);
      // 10 + 10 for the two tasks, 7 for each of the two reconciliation spawns.
      expect(readWebGroup(t.h.store, "g").used.tokens).toBe(34);
    } finally { await t.h.dispose(); }
  });
});

describe("the spawn key after a spawn that died unbooked (controller ruling D-SPAWNKEY, 2026-09-25)", { timeout: loadScaledMs(60_000) }, () => {
  it("resumes above the largest booked spawn number, not the number of booked spawns", async () => {
    const t = await harness(threeShared.slice(0, 2), shared, { files: { "shared.txt": "a\nb\n" } }); try {
      const ids = [await t.claim(), await t.claim()];
      // Spawn 1 died without a terminal loop state, so it was never booked; spawn 2 was. A count of booked
      // spawns (1) would reuse the key spawn-2, and the booking dedup would swallow the new spawn's tokens.
      for (const id of ids) {
        t.h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'reconcile-usage',?,1)")
          .run(`reconcile-usage:${id}:spawn-2`, JSON.stringify({ groupId: "g", runId: id, spawnKey: "spawn-2", tokens: 7 }));
      }
      await untilDeadline(t.driver(), () => ids.every((id) => [...LANDED, "blocked"].includes(t.body(id).state)));
      expect(ids.every((id) => LANDED.includes(t.body(id).state))).toBe(true);
      const runId = ids.find((id) => t.body(id).drive.reconcile !== null)!;
      expect(t.body(runId).drive.reconcile).toMatchObject({ spawnSeq: 3, outcome: "succeeded" });
      expect(t.bookings()).toContain(`reconcile-usage:${runId}:spawn-3`);
      // 10 + 10 for the two tasks, 7 for the one reconciliation spawn this driver made (the seeded rows book nothing).
      expect(readWebGroup(t.h.store, "g").used.tokens).toBe(27);
    } finally { await t.h.dispose(); }
  });
});

// Group dead ends spec 2026-12-23 D7: `recovery retry` puts a run blocked at R straight back to `reconciling`. Step R then
// spawned it at once, beside a sibling's resolution and from a tip that was already stale; both were paid for.
describe("a retried reconciliation keeps one at a time (group dead ends spec D7)", { timeout: loadScaledMs(90_000) }, () => {
  const alive = (line: string): boolean => { try { process.kill(Number(line.split(" ")[1]), 0); return true; } catch { return false; } };

  it("queues behind a sibling's running reconciliation instead of spawning beside it", async () => {
    const t = await harness(threeShared, shared, { files: { "shared.txt": "a\nb\nd\n" }, status: "failed" }); try {
      const ids = [await t.claim(), await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.some((id) => t.body(id).state === "blocked"));
      const retried = ids.find((id) => t.body(id).state === "blocked")!;
      expect(t.body(retried).drive).toMatchObject({ blockedAt: "R", blockedReason: "reconcile-terminal:failed" });
      const release = `${t.deps.agentsTablePath}.release`;
      await writeFile(t.deps.agentsTablePath, JSON.stringify({ status: "succeeded", spent: 7, holdUntil: release, files: { "shared.txt": "a\nb\nd\n" } }));
      await untilDeadline(driver, () => ids.some((id) => id !== retried && t.body(id).state === "reconciling" && t.body(id).drive.reconcile?.pid != null));
      expect("error" in await t.service.recoveryRetry(t.h.runCommand("recovery-retry", retried, { scope: "run", runId: retried }))).toBe(false);
      let live = 0;
      for (let i = 0; i < 20; i += 1) { await driver.round(); await new Promise((resolve) => setTimeout(resolve, 50)); live = Math.max(live, t.spawns().filter(alive).length); }
      // mutation: drop groupHasReconcilingRun from step R's check -> 2, red
      expect(live).toBe(1);
      expect(t.body(retried)).toMatchObject({ state: "collected", drive: { reconcile: null } });
      await writeFile(release, "");
      await untilDeadline(driver, () => ids.every((id) => [...LANDED, "blocked"].includes(t.body(id).state)));
      expect(ids.map((id) => t.body(id).state).every((state) => LANDED.includes(state))).toBe(true);
      expect(t.spawns()).toHaveLength(3);
      // Both of the retried run's spawns are booked, under two keys, and the sibling's one.
      expect(t.bookings().filter((key) => key.startsWith(`reconcile-usage:${retried}:`))).toEqual([1, 2].map((n) => `reconcile-usage:${retried}:spawn-${n}`));
      expect(t.bookings()).toHaveLength(3);
    } finally { await t.h.dispose(); }
  });

  it("starts from the group branch as it is now, not from the tip the failed one was built on", async () => {
    const t = await harness(threeShared.slice(0, 2), shared, { files: { "shared.txt": "a\nb\n" }, status: "failed" }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.some((id) => t.body(id).state === "blocked"));
      const retried = ids.find((id) => t.body(id).state === "blocked")!;
      git(t.repo, "checkout", "-q", "orca/g");
      await writeFile(`${t.repo}/person.txt`, "a person's own\n");
      git(t.repo, "add", "person.txt"); git(t.repo, "commit", "-qm", "by hand");
      const moved = git(t.repo, "rev-parse", "HEAD");
      git(t.repo, "checkout", "-q", "main");
      await writeFile(t.deps.agentsTablePath, JSON.stringify({ status: "succeeded", spent: 7, holdMs: 0, files: { "shared.txt": "a\nb\n" } }));
      expect("error" in await t.service.recoveryRetry(t.h.runCommand("recovery-retry", retried, { scope: "run", runId: retried }))).toBe(false);
      await untilDeadline(driver, () => [...LANDED, "blocked"].includes(t.body(retried).state));
      expect(LANDED).toContain(t.body(retried).state);
      expect(git(t.repo, "rev-parse", `${t.body(retried).drive.landedCommit}^1`)).toBe(moved);
      // mutation: drop the tip comparison from step R's check -> 3 (one paid for on the stale tip), red
      expect(t.spawns()).toHaveLength(2);
    } finally { await t.h.dispose(); }
  });
});
