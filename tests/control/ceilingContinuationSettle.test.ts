// #478 (spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.2, §6 criteria 6-8, 11): a live-ceiling stop ccloop judged
// resumable carries its continuation (allowanceContinuation, the saved state, the usage ledger) in the handoff packet. Orca
// validates it inside the ceiling settle, settles the run continuable, routes the task as before (auto-continue, group-cap
// wait, pause-line wait), and the next claim continues that run -- resuming its attempt, which is counted once (goal 2).
// The synthetic ccloop (fixtures/driverPort.ts `ceilingContinuation`) writes ccloop's packet shape (ccloop handoff.ts).
import { groupCapWait } from "../../src/control/usagePause.js";
import { describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { installControlReadCounters } from "./fixtures/controlReadCounters.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readGroupActivity } from "../../src/control/activity.js";
import { collectInto, readStartEnvelope, replenishStartWakes, stepC } from "../../src/control/executionDriver.js";
import { archiveAdmission } from "../../src/control/driverCore.js";
import { commitCandidate, readCommittedCheckpoint } from "../../src/control/checkpoints.js";
import { archiveRun } from "../../src/control/archive.js";
import { jointFunding, readFundedAllowance } from "../../src/control/fundedAllowance.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import type { Candidate } from "../../src/control/types.js";
import { readBudgetProposal, readGroup, readWork, saveGroup } from "../../src/control/queries.js";
import { persistedRunProblem, readControlGroup, readControlRecovery, readGroupSummary } from "../../src/panel/controlViews.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { budgetStateLines, ceilingStopNext } from "../../src/commands/domains/verbs.js";
import { readWebGroup, WebControlService } from "../../src/control/webService.js";
import { recordUsage } from "../../src/control/usage.js";
import { claimWork, setAllocationStates, syncWebBudget } from "../../src/control/budget.js";
import { settle } from "./fixtures/unknownFailure.js";
import { caps } from "./fixtures/store.js";
import { retryFundingOf } from "../../src/control/retryFunding.js";
import { deliverScheduledStart, settleProviderAttempt } from "../../src/control/webDispatch.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const M = 1_000_000;

interface Knobs { exhausted: boolean; workTokens: number; cause: "group" | "pause-line" | "task-cap"; nextPhase: "plan" | "execute" | "verify" | null; phase?: "plan" | "execute" | "verify"; at?: "mid-call" | "boundary"; savedStop?: unknown; currentAttempt?: number }
async function harness(limit: number, knobs: Knobs, extra: Parameters<typeof driverHarness>[1] = {}): Promise<Harness> {
  const stopOf = (envelope: StartEnvelope) => ({ revision: envelope.liveCeiling!.revision, tokens: envelope.liveCeiling!.tokens, cause: knobs.cause, observedTokens: knobs.workTokens, phase: knobs.phase ?? "execute", at: knobs.at ?? "mid-call" });
  const t = await driverHarness([{ taskId: "a" }], {
    tokenPolicy: "optional-v1", modelVersion: "followup-g",
    behaviour: () => knobs.exhausted ? "exhausted" : "stoppable",
    workTokens: () => knobs.workTokens,
    liveCeilingStop: (_id: string, envelope: StartEnvelope) => knobs.exhausted && envelope.liveCeiling !== undefined ? stopOf(envelope) : undefined,
    ceilingContinuation: () => knobs.nextPhase === null ? undefined : { nextPhase: knobs.nextPhase, currentAttempt: knobs.currentAttempt, ...(knobs.savedStop === undefined ? {} : { savedStop: knobs.savedStop }) },
    stopReason: () => knobs.exhausted ? "live token ceiling reached" : null,
    ...extra,
  });
  setLimit(t, limit);
  return t;
}
function setLimit(t: Harness, tokens: number, attempts?: number): unknown {
  const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
  return t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens, attempts: attempts ?? limit.attempts } }));
}
const work = (t: Harness) => readWork(t.h.store, "g", "a") as unknown as Record<string, unknown> & { status: string; grant: { work: { attempts: number } } };
/** The task's authored attempts, set before its first claim (a 1-attempt task, spec §6 criterion 3's Orca half). */
function authorAttempts(t: Harness, attempts: number): void {
  const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
  body.grant.work.attempts = attempts;
  t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(body));
}
const setIntent = (t: Harness, intent: unknown) => {
  const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
  body.tokenIntent = intent;
  t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(body));
};
async function nextRun(t: Harness, driver: ReturnType<Harness["driver"]>): Promise<string> {
  await driver.round();
  const delivered = await deliverScheduledStart(t.dispatch, "g");
  if (delivered.kind !== "claimed") throw new Error(`no claim: ${JSON.stringify(delivered)}`);
  return delivered.runId;
}
async function prepared(t: Harness, driver: ReturnType<Harness["driver"]>, runId: string): Promise<void> {
  for (let i = 0; i < 400 && t.body(runId).drive?.prepared !== true; i++) await driver.round();
}
/** What makes a continuation one (stepA2): its envelope's input checkpoint is the stopped run's, and it resumed that attempt. */
function expectContinues(t: Harness, second: string, first: string): void {
  expect(readStartEnvelope(t.h.store, t.body(second)).inputCheckpoint).toMatchObject({ predecessorRunId: first });
  expect(t.body(second).resumesAttemptOf).toBe(first);
  // Criterion 7 (Orca half): the lineage inherits the stopped run's work tokens whole, and its attempt once.
  expect(t.body(second).tokenPolicy.inheritedUsage).toMatchObject({ tokens: t.body(first).cumulative.work.tokens, attempts: 0 });
  // readFundedAllowance re-derives the same lineage from the stored rows, so the group view and retry can read the run.
  expect(readFundedAllowance(t.h.store, t.body(second))?.inheritedUsage.attempts).toBe(0);
  expect(persistedRunProblem(t.body(first))).toBeNull();
  expect(persistedRunProblem(t.body(second))).toBeNull();
}

const authoredCap = (attempts: number): Parameters<typeof driverHarness>[1] => ({
  beforeConfirm(h) {
    const service = new WebControlService(h.deps);
    expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [
      { target: { scope: "task", taskId: "a", allocation: "work", dimension: "attempts" }, value: attempts, provenance: "human" },
      { target: { scope: "goal-review", dimension: "attempts" }, value: 0, provenance: "human" },
    ] }))).toMatchObject({ result: expect.anything() });
  },
});

function groupAttempts(t: Harness): [number, number] {
  const group = readGroup(t.h.store, "g");
  return [group.used.attempts, group.reserved.attempts];
}

describe("a resumed attempt spends once (#762)", { timeout: loadScaledMs(300_000) }, () => {
  // Raw renewed holds refuse both tight limits. Projecting the raw remainder alone returns a slot too early at count 1.
  it.each([1, 3])("continues under a %i-attempt group cap and books only new attempts", async (cap) => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(cap));
    try {
      expect(setLimit(t, 20 * M, cap)).toMatchObject({ result: { kind: "limit-set" } });
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      expect(groupAttempts(t)).toEqual([1, 0]);
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      expect(t.body(second).grant.work.attempts).toBe(cap);
      expect(groupAttempts(t)).toEqual(cap === 1 ? [1, 0] : [1, 2]);
      const expected = cap === 1 ? [[1, 0], [1, 0]] : [[1, 2], [1, 2], [2, 1], [3, 0]];
      for (const [attempts, balance] of expected.entries()) {
        const event = { runId: second, generation: 1, eventSeq: attempts + 1, bucket: "work" as const,
          cumulative: { tokens: 0, activeMs: 0, attempts, sessions: attempts > 0 ? 1 : 0 },
          source: { artifactId: `usage-${second}-${attempts}`, hash: "a".repeat(64) } };
        expect(recordUsage(t.h.store, event).applied).toBe(true);
        expect(groupAttempts(t)).toEqual(balance);
        expect(t.body(second).remaining.work.attempts).toBe(cap - attempts);
        expect(recordUsage(t.h.store, event).applied).toBe(false);
        expect(groupAttempts(t)).toEqual(balance);
      }
      expect(readGroup(t.h.store, "g").used.sessions).toBe(2);
      expect(setLimit(t, 21 * M, cap)).toMatchObject({ result: { kind: "limit-set" } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("re-arms the same predecessor after proved no-start and returns its unused hold", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(1));
    try {
      expect(setLimit(t, 20 * M, 1)).toMatchObject({ result: { kind: "limit-set" } });
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      const noStart = { runId: second, phase: "work", firstAttemptProof: "invalid" } as const;
      const settled = settleProviderAttempt(t.dispatch, noStart);
      expect(settled.providerCalls).toBe(0);
      expect(groupAttempts(t)).toEqual([1, 0]);
      expect(settleProviderAttempt(t.dispatch, noStart).wakeId).toBe(settled.wakeId);
      expect(groupAttempts(t)).toEqual([1, 0]);
      expect(setLimit(t, 21 * M, 1)).toMatchObject({ result: { kind: "limit-set" } });
      const third = await nextRun(t, driver);
      await prepared(t, driver, third);
      expectContinues(t, third, first);
      expect(groupAttempts(t)).toEqual([1, 0]);
      expect(readGroup(t.h.store, "g").used.sessions).toBe(1);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it.each(["projected", "legacy"] as const)("releases a reparked continuation after a %s no-start", async (accounting) => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "execute" };
    const t = await harness(3 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const source = await t.claim();
      knobs.workTokens = t.body(source).liveCeiling.tokens;
      await t.until(driver, () => t.body(source).state === "settled-recoverable", 200);
      expect(work(t)).toMatchObject({ status: "blocked", groupCapStop: { runId: source } });
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toMatchObject([
        { runId: source, next: [expect.stringContaining("orca group set-limit"), expect.stringContaining(`--run ${source}`)] },
      ]);
      const used = readGroup(t.h.store, "g").used;
      expect(setLimit(t, 20 * M)).toMatchObject({ result: { kind: "limit-set" } });
      knobs.exhausted = false;
      const missed = await nextRun(t, driver);
      if (accounting === "legacy") {
        restoreOldResumedClaim(t, missed, true);
        expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).not.toHaveProperty("error");
        await t.until(driver, () => t.body(missed).state === "settled-restartable", 200);
        expect(await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }))).not.toHaveProperty("error");
      } else {
        expect(settleProviderAttempt(t.dispatch, { runId: missed, phase: "work", firstAttemptProof: "invalid" }).providerCalls).toBe(0);
      }
      expect(work(t)).toMatchObject({ status: "ready", currentRunId: missed, allowancePredecessorRunId: source });
      const spend = { schema: "orca-raw-command-v1", actorId: "owner", target: { kind: "spend" } } as const;
      const principal = { client: "web", principal: "user:owner" } as const;
      const scope = { scope: "all", period: "total" } as const;
      const set = { ...spend, commandId: "set-cap", expectedRevision: 0, verb: "set-spend-cap", payload: { ...scope, tokens: used.tokens } } as const;
      expect(withCommandContext(set.commandId, principal, () => t.service.setSpendCap(set))).toMatchObject({ result: { kind: "spend-cap-set" } });
      await driver.round();
      expect(work(t)).toMatchObject({ status: "blocked", currentRunId: missed, groupCapStop: { runId: source } });
      expect.soft(groupCapWait(t.h.store, "g")).toMatchObject({ state: "spend-cap", next: null });
      expect.soft(readControlGroup(t.h.store, "epoch", "g").workItems[0]?.budgetState?.next).toEqual(["orca usage show"]);
      expect.soft(readControlRecovery(t.h.store, "epoch").ceilingStops).toMatchObject([{ runId: source, next: ["orca usage show"] }]);
      expect.soft(setLimit(t, 21 * M)).toMatchObject({ result: { kind: "limit-set" } });
      const clear = { ...spend, commandId: "clear-cap", expectedRevision: 1, verb: "clear-spend-cap", payload: scope } as const;
      expect(withCommandContext(clear.commandId, principal, () => t.service.clearSpendCap(clear))).toMatchObject({ result: { kind: "spend-cap-cleared" } });
      const pointAt = t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.currentRunId',?) WHERE group_id='g' AND id='a'");
      pointAt.run(source);
      await driver.round();
      expect(work(t).status).toBe("blocked");
      expect(groupCapWait(t.h.store, "g")).toMatchObject({ state: "unknown", next: null });
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toMatchObject([{ runId: source, next: [] }]);
      if (accounting === "legacy") expect(setLimit(t, 22 * M)).toMatchObject({ error: { code: "recovery-blocked" } });
      pointAt.run(missed);
      if (accounting === "legacy") {
        const parked = work(t).groupCapStop;
        t.h.store.db.prepare("UPDATE work_items SET body=json_remove(body,'$.groupCapStop') WHERE group_id='g' AND id='a'").run();
        expect(setLimit(t, 22 * M)).toMatchObject({ error: { code: "recovery-blocked" } });
        t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.groupCapStop',json(?)) WHERE group_id='g' AND id='a'").run(JSON.stringify(parked));
        const holdOwner = t.h.store.db.prepare("UPDATE funded_allowances SET work_item_id=? WHERE run_id=?");
        holdOwner.run("invalid-owner", missed);
        await driver.round();
        expect(work(t).status).toBe("blocked");
        expect(groupCapWait(t.h.store, "g")).toMatchObject({ state: "unknown", next: null });
        holdOwner.run("a", missed);
      }
      await driver.round();
      expect(work(t)).toMatchObject({ status: "ready", allowancePredecessorRunId: source });
      expect(work(t)).not.toHaveProperty("groupCapStop");
      const resumed = await nextRun(t, driver);
      await prepared(t, driver, resumed);
      expectContinues(t, resumed, source);
      expect(readGroup(t.h.store, "g").used).toEqual(used);
      expect(groupAttempts(t)).toEqual([1, 2]);
    } finally { await t.h.dispose(); }
  });

  it("returns only the projected hold after a handoff proves no provider start", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const source = await t.claim();
      await t.until(driver, () => t.body(source).state === "settled-recoverable", 200);
      knobs.exhausted = false;
      const next = await nextRun(t, driver);
      expect(groupAttempts(t)).toEqual([1, 2]);
      expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).not.toHaveProperty("error");
      await t.until(driver, () => t.body(next).state === "settled-restartable", 200);
      expect(groupAttempts(t)).toEqual([1, 0]);
      expect(await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }))).not.toHaveProperty("error");
      const third = await nextRun(t, driver);
      await prepared(t, driver, third);
      expectContinues(t, third, source);
      expect(groupAttempts(t)).toEqual([1, 2]);
    } finally { await t.h.dispose(); }
  });

  it("follows its frozen predecessor despite a changed task pointer and can stop there again", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      const second = await nextRun(t, driver);
      t.h.store.db.prepare("UPDATE work_items SET body=json_remove(body,'$.allowancePredecessorRunId') WHERE group_id='g' AND id='a'").run();
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      await t.until(driver, () => t.body(second).state === "settled-recoverable", 200);
      expect(groupAttempts(t)).toEqual([1, 0]);
      const third = await nextRun(t, driver);
      await prepared(t, driver, third);
      expect(readStartEnvelope(t.h.store, t.body(third)).inputCheckpoint).toMatchObject({ predecessorRunId: second });
      expect(t.body(third).grant.work.attempts).toBe(3);
      expect(readFundedAllowance(t.h.store, t.body(third))?.inheritedUsage.attempts).toBe(0);
      expect(groupAttempts(t)).toEqual([1, 2]);
    } finally { await t.h.dispose(); }
  });

  it("books a forced unknown-usage charge in group units and keeps the raw receipt", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, { ...authoredCap(3), behaviour: () => knobs.exhausted ? "exhausted" : "failed-usage-unknown" });
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      await t.until(driver, () => t.body(second).state === "blocked", 200);
      expect(t.body(second)).toMatchObject({ unknown: { work: true }, remaining: { work: { attempts: 3 } } });
      expect(groupAttempts(t)).toEqual([1, 2]);
      const result = await settle(t, second);
      expect(result).toMatchObject({ result: { method: "remaining-grant", charged: { work: { attempts: 3 } } } });
      expect(t.body(second)).toMatchObject({ cumulative: { work: { attempts: 3 } }, remaining: { work: { attempts: 0 } } });
      expect(groupAttempts(t)).toEqual([3, 0]);
      expect(setLimit(t, 21 * M)).toMatchObject({ result: { kind: "limit-set" } });
    } finally { await t.h.dispose(); }
  });

  it.each(["new-attempt boundary", "zero attempts observed"] as const)("does not credit a %s", async (mode) => {
    const boundary = mode === "new-attempt boundary";
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: boundary ? "plan" : "execute",
      ...(boundary ? { currentAttempt: 2, phase: "plan", at: "boundary" } : {}) };
    const t = await harness(20 * M, knobs, { ...authoredCap(3), workAttempts: () => boundary ? 1 : 0 });
    try {
      const driver = t.driver();
      const source = await t.claim();
      await t.until(driver, () => t.body(source).state === "settled-recoverable", 200);
      expect(t.body(source).ceilingContinuation.resumesAttempt).toBe(!boundary);
      knobs.exhausted = false;
      const next = await nextRun(t, driver);
      expect(t.body(next)).not.toHaveProperty("resumesAttemptOf");
      expect(t.body(next).grant.work.attempts).toBe(boundary ? 2 : 3);
      expect(groupAttempts(t)).toEqual(boundary ? [1, 2] : [0, 3]);
    } finally { await t.h.dispose(); }
  });

  it("refuses the projected claim if the predecessor's committed bytes no longer match", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const source = await t.claim();
      await t.until(driver, () => t.body(source).state === "settled-recoverable", 200);
      const before = groupAttempts(t);
      t.h.store.db.prepare("UPDATE checkpoints SET body=body||' ' WHERE id=?").run(t.body(source).checkpointId);
      replenishStartWakes(t.dispatch);
      await expect(deliverScheduledStart(t.dispatch, "g")).rejects.toThrow("checkpoint-hash-mismatch");
      expect(t.h.store.db.prepare("SELECT id FROM runs WHERE group_id='g' AND active=1").all()).toEqual([]);
      expect(groupAttempts(t)).toEqual(before);
    } finally { await t.h.dispose(); }
  });

  it("refuses an overlapping claim through the bridge that cannot bind its start envelope", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const source = await t.claim();
      await t.until(driver, () => t.body(source).state === "settled-recoverable", 200);
      const group = readGroup(t.h.store, "g"), target = readWork(t.h.store, "g", "a");
      expect(() => claimWork(t.h.store, { groupId: "g", workItemId: "a", graphVersion: group.graphVersion, targetVersion: target.targetVersion,
        expectedRevision: group.revision, commandId: "bridge-claim", by: "service", capabilities: caps })).toThrow("resume-attempt-requires-web-dispatch");
      expect(groupAttempts(t)).toEqual([1, 0]);
    } finally { await t.h.dispose(); }
  });

  function restoreOldResumedClaim(t: Harness, runId: string, terminalAllocation = false): void {
    t.h.store.transaction(() => {
      t.h.store.db.prepare("UPDATE runs SET body=json_remove(body,'$.attemptAccounting') WHERE id=?").run(runId);
      const group = readGroup(t.h.store, "g");
      group.reserved.attempts += 1;
      syncWebBudget(t.h.store, group, null);
      saveGroup(t.h.store, group);
      if (terminalAllocation) setAllocationStates(t.h.store, "g", "a", "terminal");
    });
  }

  // A v29 renewal did not reopen terminal allocations; its no-start stop still parked the raw non-token hold.
  it("replaces an old no-start hold even when the historical task allocations are terminal", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      knobs.exhausted = false;
      const old = await nextRun(t, driver);
      restoreOldResumedClaim(t, old, true);
      expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).not.toHaveProperty("error");
      await t.until(driver, () => t.body(old).state === "settled-restartable", 200);
      expect(groupAttempts(t)).toEqual([1, 3]);
      expect(readBudgetProposal(t.h.store, "g").allocations.filter(a => a.ownerKind === "task").map(a => a.state)).toEqual(["terminal", "terminal"]);
      expect(setLimit(t, 21 * M, 4)).toMatchObject({ result: { kind: "limit-set" } });
      expect(groupAttempts(t)).toEqual([1, 3]);
      const pointAt = t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.currentRunId',?) WHERE group_id='g' AND id='a'");
      pointAt.run(first);
      expect(setLimit(t, 22 * M, 4)).toMatchObject({ error: { code: "recovery-blocked" } });
      pointAt.run(old);
      expect(await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }))).not.toHaveProperty("error");
      const resumed = await nextRun(t, driver);
      await prepared(t, driver, resumed);
      expectContinues(t, resumed, first);
      expect(groupAttempts(t)).toEqual([1, 2]);
      expect(setLimit(t, 21 * M, 3)).toMatchObject({ result: { kind: "limit-set" } });
    } finally { await t.h.dispose(); }
  });

  it("uses actual lineage for a fresh retry after an old resumed run reports zero attempts", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, { ...authoredCap(1), workAttempts: () => knobs.exhausted ? 1 : 0,
      behaviour: () => knobs.exhausted ? "exhausted" : "failed" });
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      knobs.exhausted = false;
      knobs.workTokens = 0;
      const old = await nextRun(t, driver);
      restoreOldResumedClaim(t, old);
      await t.until(driver, () => t.body(old).state === "blocked", 200);
      expect(t.body(old)).toMatchObject({ unknown: { work: false }, cumulative: { work: { attempts: 0 } } });
      expect(readFundedAllowance(t.h.store, t.body(old))?.inheritedUsage.attempts).toBe(0);
      expect(retryFundingOf(t.h.store, "g", "a", old)).toMatchObject({ inherited: { attempts: 1 }, fresh: { attempts: 0 } });
      const retry = t.service.retryTask(t.h.command("retry-task", { taskId: "a", runId: old }));
      expect(retry).toMatchObject({ error: { code: "task-not-retryable", message: expect.stringContaining("attempts") } });
      expect(groupAttempts(t)).toEqual([1, 1]);
    } finally { await t.h.dispose(); }
  });

  it("uses the raw hold and original allowance digest for an older resumed run", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs, authoredCap(3));
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      const second = await nextRun(t, driver);
      // Restore the older persisted form: only its reservation and discriminator differed.
      const run = t.body(second);
      const oldAllowance = readFundedAllowance(t.h.store, run);
      if (run.attemptAccounting !== undefined) t.h.store.transaction(() => {
        t.h.store.db.prepare("UPDATE runs SET body=json_remove(body,'$.attemptAccounting') WHERE id=?").run(second);
        const group = readGroup(t.h.store, "g");
        group.reserved.attempts += 1;
        syncWebBudget(t.h.store, group, null);
        saveGroup(t.h.store, group);
      });
      expect(readFundedAllowance(t.h.store, t.body(second))).toEqual(oldAllowance);
      expect(groupAttempts(t)).toEqual([1, 3]);
      expect(setLimit(t, 21 * M)).toMatchObject({ result: { kind: "limit-set" } });
      settleProviderAttempt(t.dispatch, { runId: second, phase: "work", firstAttemptProof: "invalid" });
      expect(groupAttempts(t)).toEqual([1, 0]);
    } finally { await t.h.dispose(); }
  });

});

describe("a resumable live-ceiling stop keeps its paid work (#478 §5.2)", { timeout: loadScaledMs(300_000) }, () => {
  // mutation: drop `ceilingContinuation=mark` in settleCeilingStop's onSettled -> no mark, no resumesAttemptOf, red
  // mutation: drop the resumedAttempts subtraction in inheritedWorkUsage -> grant attempts 0, no claim, red
  it("is continuable and auto-continues at ≥1M headroom; a 1-attempt task resumes its only attempt", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs);
    try {
      authorAttempts(t, 1);
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      expect(t.body(first)).toMatchObject({ recoverable: true, ceilingContinuation: { nextPhase: "execute", resumesAttempt: true } });
      expect((await readCommittedCheckpoint(t.h.store, first)).missing).toEqual([]);
      expect(work(t)).toMatchObject({ status: "ready", allowancePredecessorRunId: first });
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      expect(t.body(second).grant.work.attempts).toBe(1);
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("below 1M it waits at the group cap, and set-limit continues it", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "verify" };
    const t = await harness(3 * M, knobs);
    try {
      const driver = t.driver();
      const first = await t.claim();
      knobs.workTokens = t.body(first).liveCeiling.tokens - 100_000;
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      expect(t.body(first)).toMatchObject({ recoverable: true, ceilingContinuation: { nextPhase: "verify", resumesAttempt: true } });
      expect(work(t)).toMatchObject({ status: "blocked", groupCapStop: { runId: first } });
      const checkpointId = t.body(first).checkpointId;
      const next = await t.service.continueTask(t.h.taskCommand("continue-task", "a", { predecessorRunId: first, checkpointId }) as never);
      expect(next).toMatchObject({ error: { code: "work-already-active", message: expect.stringContaining("orca group set-limit g --limit") } });
      expect(work(t)).toMatchObject({ status: "blocked", groupCapStop: { runId: first } });
      // Change only the row so a bypass of the existing file/row proof would issue the same advice.
      const row = t.h.store.db.prepare("SELECT body FROM checkpoints WHERE id=?").get(checkpointId)!;
      t.h.store.db.prepare("UPDATE checkpoints SET body=? WHERE id=?").run(`${String(row.body)}\n`, checkpointId);
      const corrupted = await t.service.continueTask(t.h.taskCommand("continue-task", "a", { predecessorRunId: first, checkpointId }) as never);
      expect(corrupted).toMatchObject({ error: { code: "continuation-predecessor-unrecoverable" } });
      expect(JSON.stringify(corrupted)).not.toContain("set-limit");
      t.h.store.db.prepare("UPDATE checkpoints SET body=? WHERE id=?").run(String(row.body), checkpointId);
      expect(setLimit(t, 13 * M)).toMatchObject({ result: { kind: "limit-set" } });
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Tester #717: a ceiling checkpoint is written by commitCandidate (JSON.stringify bytes); assertPredecessor compared
  // sha256Canonical, so it refused every such checkpoint once its task was held. RED on 3e40f67f with
  // continuation-predecessor-unrecoverable. Mutation: restore the sha256Canonical comparison in assertPredecessor -> red.
  it("a held task whose predecessor is a ceiling checkpoint registers its continuation (#717)", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "verify" };
    const t = await harness(3 * M, knobs);
    try {
      const driver = t.driver();
      const first = await t.claim();
      knobs.workTokens = t.body(first).liveCeiling.tokens - 100_000;
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      await driver.stop();
      const checkpointId = t.body(first).checkpointId as string;
      const row = t.h.store.db.prepare("SELECT hash,body FROM checkpoints WHERE id=?").get(checkpointId)!;
      expect(String(row.body)).toBe(JSON.stringify(JSON.parse(String(row.body)))); // commitCandidate's byte form
      // The task parked as held (the commitment kept, no budget wait), as a handoff-stopped task is.
      const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      body.status = "held"; delete body.groupCapStop; delete body.usagePause; delete body.allowancePredecessorRunId;
      t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(body));
      const next = await t.service.continueTask(t.h.taskCommand("continue-task", "a", { predecessorRunId: first, checkpointId }) as never);
      expect(next).not.toMatchObject({ error: { code: "continuation-predecessor-unrecoverable" } });
      expect(next).toMatchObject({ result: expect.anything() });
    } finally { await t.h.dispose(); }
  });

  it("at the pause line it waits, and decide-usage continue continues it", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 10_400_000, cause: "pause-line", nextPhase: "execute" };
    const t = await harness(100 * M, knobs);
    try {
      setIntent(t, { tokens: M, hard: false, provenance: "human", estimateId: null });
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      expect(t.body(first)).toMatchObject({ recoverable: true, ceilingContinuation: { nextPhase: "execute", resumesAttempt: true } });
      expect(work(t)).toMatchObject({ status: "blocked", usagePause: { runId: first } });
      const next = await t.service.continueTask(t.h.taskCommand("continue-task", "a", { predecessorRunId: first, checkpointId: t.body(first).checkpointId }) as never);
      expect(next).toMatchObject({ error: { code: "work-already-active", message: expect.stringContaining("orca task decide-usage g a --decision continue") } });
      expect(work(t)).toMatchObject({ status: "blocked", usagePause: { runId: first } });
      const answer = t.service.usagePauseDecide(t.h.taskCommand("usage-pause-decide", "a", { decision: "continue" } as never));
      expect(answer).toMatchObject({ result: { kind: "usage-pause-decided", decision: "continue" } });
      expect(answer).not.toMatchObject({ result: { note: expect.anything() } });
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure).toBeNull();
      expect(readControlOverview(t.h.store, "epoch").steps.some(step => step.taskId === "a" && step.kind === "task-attention")).toBe(false);
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toBeUndefined();
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Returning to the old ready-only grant check drops the refusal on every surface despite a real scheduler decision.
  it.each(["group", "outer", "both", "no-start"] as const)("names a ready pause continuation's %s funding refusal on direct reads", async (binder) => {
    const now = Date.UTC(2026, 11, 22, 12);
    const knobs: Knobs = { exhausted: true, workTokens: 10_400_000, cause: "pause-line", nextPhase: "execute" };
    const t = await harness(100 * M, knobs, { storeNow: () => now });
    // This case pins a weekly cap. Book the collected usage in that same week, not the host's current week.
    t.deps.now = () => new Date(now);
    const { store } = t.h;
    try {
      setIntent(t, { tokens: M, hard: false, provenance: "human", estimateId: null });
      const driver = t.driver();
      const runId = await t.claim();
      await t.until(driver, () => t.body(runId).state === "settled-recoverable", 200);
      expect(t.service.usagePauseDecide(t.h.taskCommand("usage-pause-decide", "a", { decision: "continue" } as never)))
        .toMatchObject({ result: { kind: "usage-pause-decided" } });
      expect(work(t)).toMatchObject({ status: "ready", allowancePredecessorRunId: runId });
      expect(work(t)).not.toHaveProperty("groupCapStop");
      if (binder === "no-start") {
        const missed = await nextRun(t, driver);
        expect(settleProviderAttempt(t.dispatch, { runId: missed, phase: "work", firstAttemptProof: "invalid" }).providerCalls).toBe(0);
        expect(work(t)).toMatchObject({ status: "ready", currentRunId: missed, allowancePredecessorRunId: runId });
      }
      const before = jointFunding(store, now).of("g").funded.get("a");
      expect(before?.allowance?.grant.work.sessions).toBeGreaterThan(0);
      const oldLimit = readWebGroup(store, "g").ledger.groupLimit;
      const groupBinds = binder !== "outer", outerBinds = binder === "outer" || binder === "both";
      if (groupBinds) {
        const { used, reserved } = readGroup(store, "g");
        expect(t.service.setLimit(t.h.command("set-limit", { limit: { ...oldLimit, sessions: used.sessions + reserved.sessions } })))
          .toMatchObject({ result: { kind: "limit-set" } });
      }
      const spend = { schema: "orca-raw-command-v1", actorId: "owner", target: { kind: "spend" } } as const;
      const principal = { client: "web", principal: "user:owner" } as const;
      const scope = { scope: "all", period: "week" } as const;
      if (outerBinds) {
        const used = Number(store.db.prepare("SELECT SUM(tokens) AS used FROM usage_ledger").get()!.used);
        const set = { ...spend, commandId: "ready-set-cap", expectedRevision: 0, verb: "set-spend-cap", payload: { ...scope, tokens: used } } as const;
        expect(withCommandContext(set.commandId, principal, () => t.service.setSpendCap(set))).toMatchObject({ result: { kind: "spend-cap-set" } });
      }
      const allocation = jointFunding(store, now).of("g");
      expect(allocation.skipped.has("a")).toBe(false);
      expect(allocation.refused.get("a")).toMatchObject({ allowance: null, reason: groupBinds ? "group-budget-unavailable" : "spend-cap-reached" });
      expect(allocation.refused.get("a")?.dimensions).toEqual(groupBinds ? ["sessions"] : undefined);
      expect(allocation.refused.get("a")?.cap?.scope).toBe(outerBinds ? "all" : undefined);

      const expected = { dimensions: groupBinds ? ["sessions"] : [], ...(outerBinds ? { cap: { scope: "all", period: "week" } } : {}) };
      const cause = outerBinds ? "spend-cap-reached" : "group-cap-reached";
      const state = readControlGroup(store, "epoch", "g").workItems[0]?.budgetState;
      const card = readGroupSummary(store, "g").card?.firstFailure;
      const row = readControlOverview(store, "epoch").steps.find(step => step.taskId === "a" && step.kind === "task-attention");
      const recovery = readControlRecovery(store, "epoch").ceilingStops?.find(stop => stop.runId === runId);
      expect.soft(state).toMatchObject({ fundingWait: expected, groupCapStop: null });
      expect.soft(card).toMatchObject({ taskId: "a", cause, fundingWait: expected });
      expect.soft(row).toMatchObject({ reason: cause, fundingWait: expected });
      expect.soft(recovery).toMatchObject({ cause: "pause-line", fundingWait: expected, next: state?.next });
      if (groupBinds) expect.soft(state?.budgetWaitDetail).toEqual(expect.stringContaining("sessions"));
      if (outerBinds) {
        expect.soft(state?.budgetWaitDetail).toEqual(expect.stringContaining("resets"));
        expect.soft(state?.next?.[0]).toBe("orca usage show");
        expect.soft(state?.next?.some(command => command.includes("set-limit"))).toBe(false);
        const clear = { ...spend, commandId: "ready-clear-cap", expectedRevision: 1, verb: "clear-spend-cap", payload: scope } as const;
        expect(withCommandContext(clear.commandId, principal, () => t.service.clearSpendCap(clear))).toMatchObject({ result: { kind: "spend-cap-cleared" } });
      }
      if (binder === "group") {
        const app = express();
        registerControlReadRoutes(app, { store, epoch: "epoch", config: { readView: async () => { throw new Error("unused"); } } }, "web");
        const server = app.listen(0, "127.0.0.1");
        try {
          await new Promise<void>(resolve => server.once("listening", resolve));
          const port = (server.address() as AddressInfo).port;
          const read = async () => {
            const counters = installControlReadCounters(store);
            try {
              const response = await fetch(`http://127.0.0.1:${port}/api/control/open-groups`);
              const body = await response.json();
              expect(response.status).toBe(200);
              return { body, ...counters.snapshot() };
            } finally { counters.restore(); }
          };
          const initial = await read();
          expect(initial.body).toMatchObject({ groups: [{ groupId: "g", needsYou: true, card: { firstFailure: { fundingWait: expected } } }] });
          expect.soft(initial.executions.filter(({ sql }) => /\bFROM spend_caps\b/i.test(sql))).toHaveLength(1);
          const insert = store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
          for (let i = 0; i < 12; i++) insert.run(`archive-${i}`, JSON.stringify({ groupId: `archive-${i}`, archived: { at: now, actor: "fixture" } }));
          const after = await read();
          expect.soft([...after.groupParses.keys()].filter(key => key.includes("groups:archive-"))).toEqual([]);
          expect.soft(after.executions.some(q => q.method === "run")).toBe(false);
          insert.run("unrelated-invalid", "null");
          const damaged = await read();
          expect.soft(damaged.body).toMatchObject({ groups: [{ groupId: "g", card: { firstFailure: { note: expect.stringContaining("could not verify") } } }] });
          expect.soft(JSON.stringify(damaged.body)).not.toContain("orca group set-limit g");
          expect.soft(readControlGroup(store, "epoch", "g").workItems[0]?.budgetState?.budgetWaitDetail).toEqual(expect.stringContaining("could not verify"));
          store.db.prepare("DELETE FROM groups WHERE id=?").run("unrelated-invalid");
        } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
      }
      if (binder === "no-start") {
        expect(recovery?.next.some(command => command.includes("accept-attempt"))).toBe(false);
        // An imported or repaired task can have an exhausted authored grant. The old stop no longer takes a retry.
        const sessions = store.db.prepare("UPDATE work_items SET body=json_set(body,'$.grant.work.sessions',?) WHERE group_id='g' AND id='a'");
        const original = readWork(store, "g", "a").grant.work.sessions;
        sessions.run(1);
        expect(jointFunding(store, now).of("g").skipped.get("a")).toBe("grant-exhausted");
        expect(readControlRecovery(store, "epoch").ceilingStops).toMatchObject([{ runId, cause: "pause-line", next: ["orca proposal show g"], detail: expect.stringContaining("own grant") }]);
        sessions.run(original);
      }
      if (groupBinds) {
        const command = readControlGroup(store, "epoch", "g").workItems[0]?.budgetState?.next?.[0];
        const proposal = /^orca group set-limit g --limit '(.+)' --as-person$/.exec(command ?? "");
        expect.soft(proposal).not.toBeNull();
        if (proposal !== null) {
          const limit = JSON.parse(proposal[1]!);
          expect(limit).toMatchObject({ tokens: oldLimit.tokens, attempts: oldLimit.attempts, activeMs: oldLimit.activeMs });
          expect(t.service.setLimit(t.h.command("set-limit", { limit }))).toMatchObject({ result: { kind: "limit-set" } });
        }
      }
      expect(readControlRecovery(store, "epoch").ceilingStops).toBeUndefined();
      knobs.exhausted = false;
      const resumed = await nextRun(t, driver);
      await prepared(t, driver, resumed);
      expectContinues(t, resumed, runId);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // The boundary before a new attempt starts that attempt afresh: nothing is resumed, so nothing is subtracted.
  it("a stop at the boundary before a new attempt resumes no attempt", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "plan", phase: "plan", at: "boundary" };
    const t = await harness(20 * M, knobs);
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "blocked", 200);
      // A boundary plan stop carries the previous attempt's rejection in ccloop; this fixture's attempt-1 packet has none,
      // so it is refused by name -- the plan-without-rejection exception is attempt 1's plan cut mid-call only.
      expect(t.body(first)).toMatchObject({ state: "blocked", drive: { blockedAt: "C", blockedReason: "ceiling-continuation:resume-handoff-invalid:allowance-evidence" } });
      await driver.stop();
    } finally { await t.h.dispose(); }
    const cut: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "plan", phase: "plan", at: "mid-call" };
    const u = await harness(20 * M, cut);
    try {
      const driver = u.driver();
      const first = await u.claim();
      await u.until(driver, () => u.body(first).state === "settled-recoverable", 200);
      expect(u.body(first)).toMatchObject({ recoverable: true, ceilingContinuation: { nextPhase: "plan", resumesAttempt: true } });
      await driver.stop();
    } finally { await u.h.dispose(); }
  });

  // mutation: drop the validateAllowanceCheckpoint call in ceilingContinuationMark -> settled-recoverable, red
  it("a forged continuation (its saved stop is not the reported one) blocks the run at C by name", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute", savedStop: { cause: "pause-line", phase: "execute", at: "mid-call" } };
    const t = await harness(20 * M, knobs);
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "blocked", 200);
      expect(t.body(first).drive).toMatchObject({ blockedAt: "C", blockedReason: "ceiling-continuation:resume-handoff-invalid:allowance-evidence", outcome: "exhausted" });
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(first)).toEqual({ n: 0 });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Criterion 8 / review focus 3: the checkpoint is written, the DB transaction (and onSettled) never ran; the next C visit
  // finishes it from the orphan, and a re-settle of the same report changes nothing.
  it("a crash between commit and onSettled re-settles to the same state", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: "execute" };
    const t = await harness(20 * M, knobs);
    try {
      const driver = t.driver();
      const runId = await t.claim();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const report = await collectInto(t.deps, t.body(runId));
      const sourceDir = t.body(runId).drive.sourceDir;
      const raw = report.candidate!;
      const archive = await archiveRun(t.h.store, { runId, sourceDir, repoDir: join(sourceDir, "repo"), stopProof: raw.stopProof }, archiveAdmission(t.deps));
      const checkpointId = `ceiling-${runId}`;
      const candidate: Candidate = { ...raw, checkpointId, artifacts: [...archive.artifacts, ...raw.artifacts, raw.handoff], snapshot: archive.snapshot };
      await expect(commitCandidate(t.h.store, candidate, { ...archiveAdmission(t.deps), afterArchive: async () => { throw new Error("crash after file"); } })).rejects.toThrow("crash after file");
      const original = JSON.parse(readFileSync(join(t.h.store.stateDir, "checkpoints", runId, `${checkpointId}.json`), "utf8")) as Candidate;
      expect(await stepC(t.deps, runId)).toBe(true);
      const once = { run: t.body(runId), work: work(t) };
      expect(once.run).toMatchObject({ state: "settled-recoverable", recoverable: true, ceilingContinuation: { nextPhase: "execute", resumesAttempt: true } });
      expect(once.work).toMatchObject({ status: "ready", allowancePredecessorRunId: runId });
      expect((await readCommittedCheckpoint(t.h.store, runId)).snapshot).toEqual(original.snapshot);
      // A late visit of the same report (the driver's next round) settles nothing again.
      await stepC(t.deps, runId);
      await driver.round();
      expect(t.body(runId)).toEqual(once.run);
      expect(work(t)).toEqual(once.work);
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)).toEqual({ n: 1 });
      expect(readGroupActivity(t.h.store, "g", 50).filter(e => e.kind === "group-cap-reached")).toHaveLength(1);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Criterion 11 (regression guard): a ceiling stop whose packet carries no continuation settles as before -- no mark, and
  // its continuation is charged the stopped attempt as every other later run is.
  it("a stop without a continuation is unchanged", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 2 * M, cause: "group", nextPhase: null };
    const t = await harness(20 * M, knobs);
    try {
      const driver = t.driver();
      const first = await t.claim();
      await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
      expect(t.body(first)).not.toHaveProperty("ceilingContinuation");
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      expect(t.body(second)).not.toHaveProperty("resumesAttemptOf");
      expect(t.body(second).tokenPolicy.inheritedUsage.attempts).toBe(1);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });
});

// #478 §5.3-§5.4 (criteria 9, 10): the second exit -- take what the stopped run made -- is named on every surface, and a
// refused acceptance gives the continuation and the wait back while a landed one ends them.
const OWNER = { client: "web", principal: "user:owner" } as const;
const accept = (t: Harness, runId: string, id: string) => withCommandContext(id, OWNER, () =>
  t.service.acceptAttempt(t.h.command("accept-attempt", { taskId: "a", runId, note: "the attempt is enough" }, id) as never));
async function capWait(knobs: Knobs, extra: Parameters<typeof driverHarness>[1] = {}): Promise<{ t: Harness; driver: ReturnType<Harness["driver"]>; first: string }> {
  const t = await harness(3 * M, knobs, extra);
  const driver = t.driver();
  const first = await t.claim();
  knobs.workTokens = t.body(first).liveCeiling.tokens - 100_000;
  await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
  expect(work(t)).toMatchObject({ status: "blocked", groupCapStop: { runId: first } });
  return { t, driver, first };
}

describe("a waiting ceiling stop's exits (#478 §5.3, §5.4)", { timeout: loadScaledMs(300_000) }, () => {
  // mutation: drop the ceilingStopExits call in the group summary (orAccept "") -> firstFailure.next without accept, red
  // mutation: drop ceilingStopRows from readControlRecovery -> ceilingStops undefined, red
  it("group brief, group show and recovery list name set-limit and accept-attempt", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "execute" };
    const { t, driver, first } = await capWait(knobs);
    try {
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #717/#718): the group-cap ask is one group-level
      // limit that funds every parked task (usagePause.ts groupCapWait), asked only when nothing can return budget.
      const raise = groupCapWait(t.h.store, "g")!.next!;
      expect(raise).toMatch(/^orca group set-limit g --limit \d+ --as-person$/);
      const take = `orca task accept-attempt g a --run ${first} --note '<why the attempt is enough>' --as-person`;
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): one derivation (controlViews.ts
      // budgetWaitOf) gives the card its next and alternatives and group show its budgetState.next.
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).toMatchObject({ cause: "group-cap-reached", next: raise, alternatives: [take] });
      expect(budgetStateLines(readControlGroup(t.h.store, "epoch", "g") as never)).toEqual(expect.arrayContaining([`  next: ${raise}`, `  or: ${take}`]));
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toEqual([{ groupId: "g", taskId: "a", runId: first, cause: "group", next: [raise, take] }]);
      // The printed raise is batch A's (ceilingStopWait): one way on, worded once.
      const command = t.h.command("retry-task", { taskId: "a", runId: first });
      const retried = withCommandContext(command.commandId, { client: "web", principal: "user:owner", personAuthority: true }, () => t.service.retryTask(command)) as { error: { message: string } };
      expect(ceilingStopNext(retried.error.message.slice("task-not-retryable:".length))).toBe(raise);
      // Tester #811: the same task in a group that ended is history, on the card and in the recovery list.
      expect(readGroupSummary(t.h.store, "g").card!.budgetAlerts).toBeDefined();
      t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done') WHERE id='g'").run();
      // mutation: read every unarchived group in ceilingStopRows -> the row again, red
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toBeUndefined();
      // mutation: count a finished group's alerts -> groupCapReached 1, red
      expect(readGroupSummary(t.h.store, "g").card).not.toHaveProperty("budgetAlerts");
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Review focus 4. mutation: drop the ceilingRestore branch in acceptAttemptDriver.ts refuse -> settled-failed, red
  it("a refused accept on a resumable ceiling run stays continuable and waiting", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "execute" };
    // The task's own check refuses the attempt on the merged tree (the attempt wrote `a`).
    const { t, driver, first } = await capWait(knobs, { requiredChecks: ["test ! -f a"] });
    try {
      expect(await accept(t, first, "acc-refused")).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      await t.until(driver, () => t.body(first).operatorAcceptance?.state === "refused", 600);
      expect(t.body(first)).toMatchObject({ state: "settled-recoverable", recoverable: true, ceilingContinuation: { nextPhase: "execute" } });
      expect(t.body(first)).not.toHaveProperty("operatorSettlement");
      expect(work(t)).toMatchObject({ status: "blocked", groupCapStop: { runId: first }, allowancePredecessorRunId: first });
      expect(persistedRunProblem(t.body(first))).toBeNull();
      expect(setLimit(t, 13 * M)).toMatchObject({ result: { kind: "limit-set" } });
      knobs.exhausted = false;
      const second = await nextRun(t, driver);
      await prepared(t, driver, second);
      expectContinues(t, second, first);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // mutation: drop the wait deletes in completeAcceptedAttempt -> groupCapStop kept, red
  it("a landed accept clears the wait and no continuation starts", async () => {
    const knobs: Knobs = { exhausted: true, workTokens: 0, cause: "group", nextPhase: "execute" };
    const { t, driver, first } = await capWait(knobs);
    try {
      expect(await accept(t, first, "acc-landed")).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      await t.until(driver, () => work(t).status === "done", 600);
      expect(work(t)).not.toHaveProperty("groupCapStop");
      expect(work(t)).not.toHaveProperty("allowancePredecessorRunId");
      await driver.round();
      expect((await deliverScheduledStart(t.dispatch, "g")).kind).not.toBe("claimed");
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE group_id='g' AND work_item_id='a'").get()).toEqual({ n: 1 });
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toBeUndefined();
      await driver.stop();
    } finally { await t.h.dispose(); }
  });
});
