import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import { commandSuccessSchema } from "../../src/control/webProtocol.js";
import { validateRetryGrantSource } from "../../src/control/retryGrant.js";
import { hasValidUsageSettlement } from "../../src/control/usageSettlement.js";
import { createExecutionProfileRouter, resolveProfile } from "../../src/control/profiles.js";
import { REGISTRY } from "../../src/commands/registry.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { groupStopState, latestRequestForRun } from "../../src/control/stopIntent.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup, readControlRecovery, readGroupSummary } from "../../src/panel/controlViews.js";
import { driverHarness, git, type HarnessOptions } from "./fixtures/driverHarness.js";
import type { FakeBehaviour } from "./fixtures/driverPort.js";
import { profileSnapshot } from "./fixtures/web.js";
import { active, work } from "./fixtures/handoffHarness.js";
import { ds, settle, sum } from "./fixtures/unknownFailure.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Group dead ends spec 2026-12-23 D4: a frozen run whose checkpoint is not complete (here: a real submodule, or an LFS
 * pointer, in the task's repository) ends the stop `handoff-partial`. The stop is finished, so it can be lifted with no
 * selections, and `task retry` starts that task again from the branch in both funding modes.
 */
type Harness = Awaited<ReturnType<typeof driverHarness>>;
const MODES = ["finite-legacy", "optional-v1"] as const;
type Mode = typeof MODES[number];

function addSubmodule(root: string): void {
  const vendor = join(root, "vendor-source"), repo = join(root, "repo");
  mkdirSync(vendor);
  git(vendor, "init", "-q", "-b", "main");
  writeFileSync(join(vendor, "lib.txt"), "lib\n");
  git(vendor, "add", "lib.txt"); git(vendor, "commit", "-qm", "lib");
  execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", "-q", vendor, "vendor"], { cwd: repo, stdio: "pipe" });
  git(repo, "commit", "-qm", "add the vendor submodule");
}
function addLfsPointer(root: string): void {
  const repo = join(root, "repo");
  writeFileSync(join(repo, "model.bin"), `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12345\n`);
  git(repo, "add", "model.bin"); git(repo, "commit", "-qm", "add an LFS pointer");
}

async function harness(mode: Mode, behaviour: (id: string) => FakeBehaviour, options: HarnessOptions & { prepare?: (root: string) => void; tasks?: { taskId: string; tokenBudget?: null }[]; ownLimit?: true } = {}) {
  const { prepare = addSubmodule, tasks = [{ taskId: "a" }], ownLimit, ...rest } = options;
  const t = await driverHarness(tasks, { ...rest, ...(mode === "optional-v1" ? { tokenPolicy: "optional-v1" as const, modelVersion: null, killGraceMs: 0 } : {}), behaviour, beforeConfirm: (h) => prepare(h.root) });
  if (ownLimit === true) return t;
  const limit = readWebGroup(t.h.store, "g").limit;
  expect(t.service.setLimit(t.h.command("set-limit", { limit: Object.fromEntries(ds.map((d) => [d, limit[d] === null ? 20_000_000 : limit[d]! * 5])) } as never))).not.toHaveProperty("error");
  return t;
}
const ledger = (t: Harness) => { const g = readWebGroup(t.h.store, "g"); return { used: structuredClone(g.used), reserved: structuredClone(g.reserved) }; };
const allocations = (t: Harness, id: string) => readBudgetProposal(t.h.store, "g").allocations.filter((a) => a.ownerKind === "task" && a.ownerId === id);
const states = (t: Harness, id: string) => allocations(t, id).map((a) => a.state);
/** The next claim as the driver makes it: a wait armed by the resume or start, else the round's own start wake. */
async function claimNext(t: Harness, driver: ReturnType<Harness["driver"]>): Promise<string> {
  if (t.h.store.db.prepare("SELECT 1 FROM scheduler_wakes WHERE group_id='g' AND delivered=0").get() === undefined) await driver.round();
  const claimed = await deliverScheduledStart(t.dispatch, "g");
  if (claimed.kind !== "claimed") throw new Error(JSON.stringify(claimed));
  return claimed.runId;
}
/** What the group itself keeps back for a reconciliation; every reservation beyond it is a task's. */
const HOLD = { tokens: 200_000, activeMs: 3_600_000, attempts: 1, sessions: 1 };
const plus = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(ds.map((d) => [d, a[d]! + b[d]!]));
const resume = (t: Harness, selections: unknown[] = []) => t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections } as never));
const retry = (t: Harness, taskId = "a") => t.service.retryTask(t.h.command("retry-task", { taskId }));
const rows = (t: Harness) => readControlRecovery(t.h.store, "epoch-test").stoppedTasks;
const failure = (t: Harness) => readGroupSummary(t.h.store, "g").card!.firstFailure;

/** Handoff stop; every frozen run settled. */
async function stopAll(t: Harness, driver: ReturnType<Harness["driver"]>, runIds: string[]) {
  expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).not.toHaveProperty("error");
  await t.until(driver, () => runIds.every((id) => latestRequestForRun(t.h.store, "g", id)?.state.startsWith("settled-") === true));
}
async function stopped(mode: Mode, first: FakeBehaviour, options: Parameters<typeof harness>[2] = {}) {
  let behaviour = first;
  const t = await harness(mode, () => behaviour, options);
  const runId = await t.claim(), driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "accepted");
  await stopAll(t, driver, [runId]);
  return { t, runId, driver, set: (next: FakeBehaviour) => { behaviour = next; } };
}

describe.each(MODES)("a partial handoff stop is lifted and its task starts again (%s)", { timeout: loadScaledMs(60_000) }, (mode) => {
  it("stop -> handoff-partial -> resume with no selections -> task retry -> a new run, charging the group once", async () => {
    const { t, runId, driver, set } = await stopped(mode, "stoppable"); try {
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", recoverable: false, failureCode: "missing:submodule:vendor", drive: { outcome: null } });
      expect(groupStopState(t.h.store, "g")).toBe("handoff-partial");
      const settled = ledger(t), grant = t.body(runId).grant;
      expect(settled.used).toMatchObject({ tokens: 10, activeMs: 5, attempts: 1, sessions: 1 });
      // The settlement gave the remainder back; the allocations are done.
      expect(settled.reserved).toEqual(HOLD);
      expect(states(t, "a")).toEqual(["terminal", "terminal"]);

      // Each selection is still checked: a run with nothing to continue from is not one.
      expect(await resume(t, [{ taskId: "a", predecessorRunId: runId, checkpointId: t.body(runId).checkpointId }])).toHaveProperty("error.code", "continuation-predecessor-unrecoverable");
      expect(retry(t)).toHaveProperty("error.code", "stop-mode-conflict");
      // While the stop is up the retry is refused, so nothing names it.
      expect(rows(t)).toBeUndefined();
      expect(failure(t)).not.toHaveProperty("next");
      expect(await resume(t)).not.toHaveProperty("error");
      expect(groupStopState(t.h.store, "g")).toBe("none");
      expect(ledger(t)).toEqual(settled);

      expect(rows(t)).toEqual([{ groupId: "g", taskId: "a", runId, reason: "missing:submodule:vendor", next: ["orca task retry g a"] }]);
      expect(failure(t)).toEqual({ taskId: "a", cause: "missing:submodule:vendor", next: "orca task retry g a" });

      const command = t.h.command("retry-task", { taskId: "a", runId });
      const retried = t.service.retryTask(command);
      expect(commandSuccessSchema.safeParse(retried).success).toBe(true);
      expect(retried).toMatchObject({ result: { kind: "task-retried", taskId: "a", fromRunId: runId, discardedAttempt: { runId, outcome: null, reason: "missing:submodule:vendor" } } });
      expect(t.service.retryTask(command)).toEqual(retried);
      expect(t.body(runId)).toMatchObject({ state: "settled-failed", recoverable: false, drive: { cleanedUp: false } });
      expect(work(t, "a").status).toBe("ready");
      expect(states(t, "a")).toEqual(mode === "finite-legacy" ? ["retrying", "retrying"] : ["confirmed", "confirmed"]);
      // Finite-legacy reserves the full grant again at the retry; the optional policy reserves at the claim. Neither
      // gives the stopped run's remainder back a second time.
      expect(ledger(t)).toEqual({ used: settled.used, reserved: mode === "finite-legacy" ? plus(HOLD, sum(grant)) : settled.reserved });
      expect(rows(t)).toBeUndefined();
      // As after any retry, the source's cause shows until the next claim; it no longer asks for a command.
      expect(failure(t)).not.toHaveProperty("next");
      expect(() => validateRetryGrantSource(t.h.store, "g", work(t, "a"))).not.toThrow();
      expect(() => readControlGroup(t.h.store, "epoch-test", "g")).not.toThrow();

      set("succeed");
      const next = await claimNext(t, driver);
      expect(next).not.toBe(runId);
      expect(active(t, next)).toBe(1);
      expect(t.body(next).continuationIntentId).toBeNull();
      if (mode === "finite-legacy") expect(t.body(next).grant).toEqual(grant);
      expect(ledger(t).used).toEqual(settled.used);
      if (mode === "finite-legacy") {
        expect(ledger(t).reserved).toEqual(plus(HOLD, sum(grant)));
        expect(work(t, "a").retryGrantSourceRunId).toBe(runId);
      }
      expect(() => validateRetryGrantSource(t.h.store, "g", work(t, "a"))).not.toThrow();
      expect(() => readControlGroup(t.h.store, "epoch-test", "g")).not.toThrow();
      // Its change lands and the task is done, though a checkpoint of a repository with a submodule is always partial (D9).
      await t.until(driver, () => t.body(next).state === "settled");
      expect(t.body(next).drive.landedCommit).toEqual(expect.any(String));
      expect(work(t, "a").status).toBe("done");
    } finally { await t.h.dispose(); }
  });

  it("leaves used and reserved as a retry after a known failure does", async () => {
    const claimed = async (first: FakeBehaviour) => {
      let behaviour = first;
      const t = await harness(mode, () => behaviour); try {
        const runId = await t.claim(), driver = t.driver();
        if (first === "failed") await t.until(driver, () => t.body(runId).state === "blocked");
        else {
          await t.until(driver, () => t.body(runId).state === "accepted");
          await stopAll(t, driver, [runId]);
          expect(await resume(t)).not.toHaveProperty("error");
        }
        expect(retry(t)).not.toHaveProperty("error");
        const afterRetry = ledger(t);
        behaviour = "succeed";
        const next = await claimNext(t, driver);
        return { afterRetry, afterClaim: ledger(t), grant: t.body(next).grant };
      } finally { await t.h.dispose(); }
    };
    expect(await claimed("stoppable")).toEqual(await claimed("failed"));
  });

  it("starts again a run whose outcome was succeeded but whose change never landed, naming the attempt it discards", async () => {
    const t = await harness(mode, () => "succeed"); try {
      const runId = await t.claim(), driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "collected");
      // Blocked at D before anything landed.
      const refusing = createExecutionDriver({ ...t.deps, beforeCas: async () => { throw new Error("landing refused"); } });
      await t.until(refusing, () => t.body(runId).state === "blocked");
      await refusing.stop();
      expect(t.body(runId).drive).toMatchObject({ blockedAt: "D", outcome: "succeeded", landedCommit: null });
      await stopAll(t, driver, [runId]);
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", failureCode: "missing:submodule:vendor", drive: { outcome: "succeeded" } });
      expect(await resume(t)).not.toHaveProperty("error");
      expect(failure(t)).toMatchObject({ taskId: "a", next: "orca task retry g a" });
      expect(retry(t)).toMatchObject({ result: { fromRunId: runId, discardedAttempt: { runId, outcome: "succeeded", reason: "missing:submodule:vendor" } } });
      const next = await claimNext(t, driver);
      expect(() => validateRetryGrantSource(t.h.store, "g", work(t, "a"))).not.toThrow();
      await t.until(driver, () => t.body(next).state === "settled");
      expect(t.body(next).drive.landedCommit).toEqual(expect.any(String));
    } finally { await t.h.dispose(); }
  });

  it("continues a recoverable sibling from the same partial stop, and both tasks finish", async () => {
    // b's candidate alone is incomplete; the repository has no submodule, so a's checkpoint is whole.
    let finishing = false;
    const t = await harness(mode, (id) => finishing ? "succeed" : id === "b" ? "stoppable-missing" : "stoppable", { prepare: () => {}, tasks: [{ taskId: "a" }, { taskId: "b" }] }); try {
      const ids = [await t.claim(), await t.claim()], driver = t.driver();
      await t.until(driver, () => ids.every((id) => t.body(id).state === "accepted"));
      await stopAll(t, driver, ids);
      const a = ids.find((id) => t.body(id).taskId === "a")!;
      expect(groupStopState(t.h.store, "g")).toBe("handoff-partial");
      expect(t.body(a).state).toBe("settled-recoverable");
      expect(await resume(t, [{ taskId: "a", predecessorRunId: a, checkpointId: t.body(a).checkpointId }])).toMatchObject({ result: { kind: "resumed-from-handoff", pendingRuns: [expect.objectContaining({ taskId: "a" })] } });
      expect(rows(t)).toMatchObject([{ taskId: "b", next: ["orca task retry g b"] }]);
      expect(retry(t, "b")).not.toHaveProperty("error");
      finishing = true;
      const next = [await claimNext(t, driver), await claimNext(t, driver)];
      expect(next.map((id) => t.body(id).taskId).sort()).toEqual(["a", "b"]);
      await t.until(driver, () => work(t, "a").status === "done" && work(t, "b").status === "done");
    } finally { await t.h.dispose(); }
  });

  it("refuses unknown usage first; the advice is to settle it, and the settled task is then continuable", async () => {
    const { t, runId } = await stopped(mode, "stoppable-usage-unknown", { prepare: () => {} }); try {
      expect(t.body(runId).failureCode).toBe("usage-unsettled");
      expect(await resume(t)).not.toHaveProperty("error");
      const before = ledger(t);
      expect(retry(t)).toMatchObject({ error: { code: "task-not-retryable", message: "task-not-retryable:usage-unknown" } });
      expect(ledger(t)).toEqual(before);
      const next = "orca task settle-usage g a --acknowledge charge-remaining-grant";
      expect(rows(t)).toEqual([{ groupId: "g", taskId: "a", runId, reason: "usage-unsettled", next: [next] }]);
      expect(failure(t)).toMatchObject({ next });
      expect(await settle(t, runId)).not.toHaveProperty("error");
      expect(t.body(runId).state).toBe("settled-recoverable");
      expect(rows(t)).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-25-settle-usage-of-an-incomplete-stop-design.md: with the usage settled the run is what the same stop with
  // known usage leaves, so the retry takes it.
  it("unknown usage and an incomplete checkpoint: settle-usage, then task retry, and a new run lands", async () => {
    const { t, runId, driver, set } = await stopped(mode, "stoppable-usage-unknown"); try {
      expect(t.body(runId).failureCode).toBe("usage-unsettled;missing:submodule:vendor");
      expect(await resume(t)).not.toHaveProperty("error");
      expect(retry(t)).toHaveProperty("error.message", "task-not-retryable:usage-unknown");
      const next = "orca task settle-usage g a --acknowledge charge-remaining-grant";
      expect(rows(t)).toEqual([{ groupId: "g", taskId: "a", runId, reason: "usage-unsettled;missing:submodule:vendor", next: [next] }]);
      expect(failure(t)).toMatchObject({ next });
      const before = ledger(t), charge = sum(t.body(runId).remaining);
      expect(await settle(t, runId)).not.toHaveProperty("error");
      // Charged once, and nothing of it stays reserved in either mode. mutations: release nothing under the optional policy;
      // release in finite-legacy too (subtract refuses)
      expect(ledger(t)).toEqual({ used: plus(before.used, charge), reserved: HOLD });
      expect(states(t, "a")).toEqual(["terminal", "terminal"]);
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", recoverable: false, failureCode: "missing:submodule:vendor", usageSettlement: { reservationDisposition: "unrecoverable" } });
      expect(latestRequestForRun(t.h.store, "g", runId)).toMatchObject({ state: "settled-unrecoverable", failureCode: "missing:submodule:vendor" });
      expect(hasValidUsageSettlement(t.h.store, t.body(runId))).toBe(true);
      expect(rows(t)).toEqual([{ groupId: "g", taskId: "a", runId, reason: "missing:submodule:vendor", next: ["orca task retry g a"] }]);
      set("succeed");
      // The charge is the group's, not the task's own budget's. mutation: keep it in lineageWorkUsage -> refused, red
      expect(retry(t)).toMatchObject({ result: { kind: "task-retried", discardedAttempt: { runId, reason: "missing:submodule:vendor" } } });
      expect(await claimNext(t, driver)).not.toBe(runId);
      await t.until(driver, () => work(t, "a").status === "done");
    } finally { await t.h.dispose(); }
  });

  it.each([["whole", "recovered", null], ["incomplete", "unrecoverable", "missing:submodule:vendor"]] as const)("a succeeded run that never landed, its usage unknown and its checkpoint %s, is settled %s", async (kind, disposition, failureCode) => {
    const t = await harness(mode, () => "succeed", kind === "whole" ? { prepare: () => {} } : {}); try {
      const collect = t.fake.port.collect;
      t.fake.port.collect = async (envelope, after) => {
        const report = await collect(envelope, after);
        if (report.candidate && report.terminal && report.events.length) {
          report.events.push({ ...report.events[0]!, eventSeq: 3, bucket: "work", cumulative: null });
          report.candidate.usageHighWater = 3;
        }
        return report;
      };
      t.deps.router = createExecutionProfileRouter([resolveProfile(profileSnapshot(), t.fake.port)]);
      const refusing = createExecutionDriver({ ...t.deps, beforeCas: async () => { throw new Error("landing refused"); } });
      const runId = await t.claim();
      await t.until(refusing, () => t.body(runId).state === "blocked");
      await refusing.stop();
      await stopAll(t, t.driver(), [runId]);
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", drive: { outcome: "succeeded", landedCommit: null }, unknown: { work: true } });
      // mutation: refuse a succeeded run, as before -> red
      expect(await settle(t, runId)).not.toHaveProperty("error");
      expect(t.body(runId)).toMatchObject({ usageSettlement: { reservationDisposition: disposition }, failureCode });
      expect(hasValidUsageSettlement(t.h.store, t.body(runId))).toBe(true);
      // Both ways out the list names work under the optional policy; a finite-legacy one with its whole grant charged is continued.
      expect(await resume(t)).not.toHaveProperty("error");
      if (mode === "optional-v1") {
        // mutation: refuse a succeeded run's whole checkpoint, as before -> red
        expect(retry(t)).toMatchObject({ result: { kind: "task-retried", discardedAttempt: { runId, outcome: "succeeded" } } });
      }
    } finally { await t.h.dispose(); }
  });

  it("a stop settled so is still not one to continue from", async () => {
    const { t, runId } = await stopped(mode, "stoppable-usage-unknown"); try {
      expect(await settle(t, runId)).not.toHaveProperty("error");
      expect(groupStopState(t.h.store, "g")).toBe("handoff-partial");
      // mutation: settle it `recovered` -> the continuation is taken, red
      expect(await resume(t, [{ taskId: "a", predecessorRunId: runId, checkpointId: t.body(runId).checkpointId }])).toHaveProperty("error.code", "continuation-predecessor-unrecoverable");
      expect(await resume(t)).not.toHaveProperty("error");
    } finally { await t.h.dispose(); }
  });

  it.each([
    ["its request gives other reasons", (t: Harness) => t.h.store.db.prepare("UPDATE handoff_requests SET body=json_set(body,'$.failureCode','snapshot-missing') WHERE group_id='g'").run()],
    ["its request is closed otherwise", (t: Harness) => t.h.store.db.prepare("UPDATE handoff_requests SET state='settled-failed',body=json_set(body,'$.state','settled-failed') WHERE group_id='g'").run()],
    ["an artifact its checkpoint names is gone", (t: Harness, runId: string) => {
      const ref = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM checkpoints WHERE run_id=?").get(runId)!.body)).handoff.artifactId as string;
      rmSync(join(t.h.store.stateDir, "artifacts", ref, "data"), { force: true });
    }],
  ])("the settlement stops counting when %s", async (_name, tamper) => {
    const { t, runId } = await stopped(mode, "stoppable-usage-unknown"); try {
      expect(await settle(t, runId)).not.toHaveProperty("error");
      expect(hasValidUsageSettlement(t.h.store, t.body(runId))).toBe(true);
      tamper(t, runId);
      expect(hasValidUsageSettlement(t.h.store, t.body(runId))).toBe(false);
    } finally { await t.h.dispose(); }
  });
});

describe("the partial-stop retry's proof", { timeout: loadScaledMs(60_000) }, () => {
  it("an unresolved LFS pointer is one too", async () => {
    const { t, runId } = await stopped("finite-legacy", "stoppable", { prepare: addLfsPointer }); try {
      expect(t.body(runId).failureCode).toMatch(/^missing:lfs-pointer:.*model\.bin$/);
      expect(await resume(t)).not.toHaveProperty("error");
      expect(retry(t)).not.toHaveProperty("error");
      expect(await t.claim()).not.toBe(runId);
    } finally { await t.h.dispose(); }
  });

  it.each([
    ["the allocations are not both terminal", (t: Harness) => {
      const row = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM budget_proposals WHERE group_id='g'").get()!.body));
      row.allocations.find((a: { ownerId: string }) => a.ownerId === "a").state = "confirmed";
      t.h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'").run(JSON.stringify(row));
    }],
    ["the task is not blocked", (t: Harness) => t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify({ ...work(t, "a"), status: "held" }))],
    ["the task's grant is not the run's", (t: Harness) => t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.grant.work.attempts',9) WHERE group_id='g' AND id='a'").run()],
    ["the newest request does not say so", (t: Harness) => t.h.store.db.prepare("UPDATE handoff_requests SET body=json_set(body,'$.failureCode','run-abandoned') WHERE group_id='g'").run()],
  ])("refuses the retry when %s", async (_name, tamper) => {
    const { t } = await stopped("finite-legacy", "stoppable"); try {
      expect(await resume(t)).not.toHaveProperty("error");
      t.h.store.transaction(() => { tamper(t); });
      expect(retry(t)).toHaveProperty("error.message", "task-not-retryable:run-state:settled-unrecoverable");
    } finally { await t.h.dispose(); }
  });

  it("a usage event past a gap that never closes: neither the retry nor the settlement takes it, so archiving is named", async () => {
    const { t, runId } = await stopped("finite-legacy", "stoppable-usage-gap", { prepare: () => {} }); try {
      expect(await resume(t)).not.toHaveProperty("error");
      expect(retry(t)).toHaveProperty("error.message", "task-not-retryable:usage-pending");
      expect(await settle(t, runId)).toHaveProperty("error.code", "run-usage-pending");
      expect(rows(t)).toMatchObject([{ next: ["orca group archive g"] }]);
    } finally { await t.h.dispose(); }
  });

  it("an unlimited remainder is released by a person: the advice says so", async () => {
    const { t } = await stopped("optional-v1", "stoppable-usage-unknown", { prepare: () => {}, tasks: [{ taskId: "a", tokenBudget: null }], ownLimit: true }); try {
      expect(await resume(t)).not.toHaveProperty("error");
      expect(rows(t)).toMatchObject([{ next: ["orca task settle-usage g a --acknowledge release-unmetered --as-person"] }]);
    } finally { await t.h.dispose(); }
  });

  it("a settlement refused only for the group's reserve is still the advice: raising the limit lets it through", async () => {
    const { t, runId } = await stopped("finite-legacy", "stoppable-usage-unknown", { prepare: () => {}, ownLimit: true }); try {
      expect(await resume(t)).not.toHaveProperty("error");
      expect(await settle(t, runId)).toHaveProperty("error.code", "group-reserve-insufficient");
      expect(rows(t)).toMatchObject([{ next: ["orca task settle-usage g a --acknowledge charge-remaining-grant"] }]);
    } finally { await t.h.dispose(); }
  });

  it("finite-legacy needs the whole grant from the group's reserve: the stopped run's remainder is not counted again", async () => {
    const { t, runId } = await stopped("finite-legacy", "stoppable"); try {
      expect(await resume(t)).not.toHaveProperty("error");
      const { used, reserved } = ledger(t), exact = plus(plus(used, reserved), sum(t.body(runId).grant));
      const limit = (value: Record<string, number>) => expect(t.service.setLimit(t.h.command("set-limit", { limit: value } as never))).not.toHaveProperty("error");
      limit({ ...exact, tokens: exact.tokens! - 1 });
      expect(retry(t)).toHaveProperty("error.message", "group-reserve-insufficient:tokens:1");
      limit(exact as Record<string, number>);
      expect(retry(t)).not.toHaveProperty("error");
    } finally { await t.h.dispose(); }
  });

  // Independent review (2026-12-23): the retry was taken and then waited, unseen, for the other run's usage.
  const pair = async (b: FakeBehaviour, prepare: ((root: string) => void) | undefined, a: FakeBehaviour = "stoppable") => {
    const t = await harness("optional-v1", (id) => id === "b" ? b : a, { tasks: [{ taskId: "a" }, { taskId: "b" }], ...(prepare === undefined ? {} : { prepare }) });
    const ids = [await t.claim(), await t.claim()], driver = t.driver();
    await t.until(driver, () => ids.every((id) => t.body(id).state === "accepted"));
    await stopAll(t, driver, ids);
    expect(await resume(t)).not.toHaveProperty("error");
    return { t, ids, driver };
  };
  it("another ended run's unknown usage refuses the retry, and every row and the card name what ends that", async () => {
    const { t, ids } = await pair("stoppable-usage-unknown", undefined); try {
      const command = "orca task settle-usage g b --acknowledge charge-remaining-grant";
      expect(retry(t, "a")).toHaveProperty("error.message", "task-not-retryable:usage-unknown");
      expect(rows(t)!.map((row) => [row.taskId, row.next])).toEqual([["a", [command]], ["b", [command]]]);
      expect(failure(t)).toMatchObject({ taskId: "a", next: command });
      // Evidence that is gone can never be settled, so the advice is not a command that always fails.
      const ref = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM checkpoints WHERE run_id=?").get(ids[1]!)!.body)).handoff.artifactId as string;
      rmSync(join(t.h.store.stateDir, "artifacts", ref, "data"), { force: true });
      expect(rows(t)!.map((row) => row.next)).toEqual([["orca group archive g"], ["orca group archive g"]]);
    } finally { await t.h.dispose(); }
  });

  it("where that usage can be settled, settling it lets the retry through and a new run is claimed", async () => {
    // Only a's checkpoint is incomplete; b's is whole, so its unknown usage can be charged.
    const { t, ids, driver } = await pair("stoppable-usage-unknown", () => {}, "stoppable-missing"); try {
      const command = "orca task settle-usage g b --acknowledge charge-remaining-grant";
      expect(retry(t, "a")).toHaveProperty("error.message", "task-not-retryable:usage-unknown");
      expect(rows(t)!.map((row) => [row.taskId, row.next])).toEqual([["a", [command]], ["b", [command]]]);
      expect(failure(t)).toMatchObject({ taskId: "a", next: command });
      expect(await settle(t, ids[1]!, t.h.command("settle-unknown-usage" as never, { taskId: "b", runId: ids[1]!, generation: 1, acknowledge: "charge-remaining-grant" } as never))).not.toHaveProperty("error");
      expect(rows(t)!.find((row) => row.taskId === "a")!.next).toEqual(["orca task retry g a"]);
      expect(retry(t, "a")).not.toHaveProperty("error");
      expect(await claimNext(t, driver)).not.toBe(ids[0]);
    } finally { await t.h.dispose(); }
  });

  it("the CLI says the discarded attempt's work is not carried over", () => {
    const def = REGISTRY.find((d) => d.domain === "task" && d.action === "retry")!;
    const body = (outcome: string | null) => ({ result: { kind: "task-retried", taskId: "a", fromRunId: "run-1", discardedAttempt: { runId: "run-1", outcome, reason: "missing:submodule:vendor" } } });
    expect(def.format(body(null))).toContain("the new run starts from the group branch: the uncommitted work of run-1 is not carried over (missing:submodule:vendor)");
    expect(def.format(body("succeeded"))).toContain("the uncommitted work of run-1 (succeeded, never landed) is not carried over");
    expect(def.format({ result: { kind: "task-retried", taskId: "a", fromRunId: "run-1" } })).not.toContain("not carried over");
  });

  it("the grant source is refused once its request no longer proves the stop", async () => {
    const { t } = await stopped("finite-legacy", "stoppable"); try {
      expect(await resume(t)).not.toHaveProperty("error");
      expect(retry(t)).not.toHaveProperty("error");
      t.h.store.db.prepare("UPDATE handoff_requests SET body=json_set(body,'$.failureCode','run-abandoned') WHERE group_id='g'").run();
      expect(() => validateRetryGrantSource(t.h.store, "g", work(t, "a"))).toThrow("source-state");
    } finally { await t.h.dispose(); }
  });
});
