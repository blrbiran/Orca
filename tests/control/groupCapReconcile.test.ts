// #717/#718 (spec docs/superpowers/specs/2026-12-18-funding-derived-cap-wait-design.md): a task parked at the group cap is
// re-decided by the claim's own funding calculation on every driver pass. It continues by itself when a sibling returns its
// reservation (#717, no limit change); a person is asked only when nothing can return budget, and then with one limit that
// continues every parked task (#718).
import { describe, expect, it, vi } from "vitest";
import { readStartEnvelope, replenishStartWakes } from "../../src/control/executionDriver.js";
import { readGroup, readWork, saveGroup, saveWork } from "../../src/control/queries.js";
import { readControlGroup, readControlRecovery, readGroupSummary } from "../../src/panel/controlViews.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { budgetStateLines } from "../../src/commands/domains/verbs.js";
import { REGISTRY } from "../../src/commands/registry.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { installControlReadCounters } from "./fixtures/controlReadCounters.js";
import { readWebGroup } from "../../src/control/webService.js";
import { freshClaimWaitsForParked } from "../../src/control/fundedAllowance.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { groupCapWait, reconcileParkedWork } from "../../src/control/usagePause.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const M = 1_000_000;

interface Knobs { exhausted: Set<string>; workTokens: Map<string, number>; holding?: Set<string> }
async function harness(tasks: string[], limit: number, knobs: Knobs): Promise<Harness> {
  const t = await driverHarness(tasks.map(taskId => ({ taskId })), {
    tokenPolicy: "optional-v1", modelVersion: "followup-g",
    behaviour: (id: string) => knobs.exhausted.has(id) ? "exhausted" : knobs.holding?.has(id) ? "stoppable" : "succeed",
    workTokens: (id: string) => knobs.workTokens.get(id) ?? 10,
    liveCeilingStop: (id: string, envelope: StartEnvelope) => knobs.exhausted.has(id) && envelope.liveCeiling !== undefined
      ? { revision: envelope.liveCeiling.revision, tokens: envelope.liveCeiling.tokens, cause: "group" as const, observedTokens: knobs.workTokens.get(id) ?? 10, phase: "execute" as const, at: "mid-call" as const }
      : undefined,
    stopReason: (id: string) => knobs.exhausted.has(id) ? "live token ceiling reached" : null,
  });
  setLimit(t, limit);
  return t;
}
function setLimit(t: Harness, tokens: number): unknown {
  const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
  return t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens } }));
}
const work = (t: Harness, taskId: string) => readWork(t.h.store, "g", taskId) as unknown as Record<string, unknown> & { status: string };
async function settled(t: Harness, driver: ReturnType<Harness["driver"]>, runId: string, state: string): Promise<void> {
  try { await t.until(driver, () => t.body(runId).state === state, 400); }
  catch (error) { throw new Error(`${runId} is ${t.body(runId).state} (${JSON.stringify(t.body(runId).drive?.blockedReason ?? null)}), not ${state}`, { cause: error }); }
}

describe("group-cap waits re-decided by funding (#717 #718)", { timeout: loadScaledMs(300_000) }, () => {
  it("#717: a task parked while a sibling holds budget continues by itself, in its stopped attempt, when the sibling settles", async () => {
    const knobs: Knobs = { exhausted: new Set(["a"]), workTokens: new Map(), holding: new Set(["b"]) };
    const t = await harness(["a", "b"], 6 * M, knobs);
    try {
      const driver = t.driver();
      const runA = await t.claim();
      const runB = await t.claim();
      // a uses its whole slice; b still holds its reservation, so nothing is left for a's continuation.
      knobs.workTokens.set("a", t.body(runA).liveCeiling.tokens);
      await settled(t, driver, runA, "settled-recoverable");
      expect(work(t, "a")).toMatchObject({ status: "blocked", groupCapStop: { runId: runA } });
      // Nobody is asked while b can still return budget.
      // mutation: treat every wait as `limit` in groupCapWait -> state "limit", red
      expect(groupCapWait(t.h.store, "g")).toMatchObject({ taskIds: ["a"], state: "releasable", next: null });
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure?.cause).not.toBe("group-cap-reached");
      // Nothing is asked for: accepting the attempt is offered as an alternative, never as the next step.
      const accept = expect.stringContaining(`orca task accept-attempt g a --run ${runA}`);
      const stop = readControlRecovery(t.h.store, "epoch").ceilingStops!;
      // mutation: list accept-attempt in `next` of a wait that ends by itself -> red in each of the two views
      expect(stop).toEqual([expect.objectContaining({ taskId: "a", next: [], alternatives: [accept], detail: expect.stringContaining("There is nothing to do") })]);
      const view = readControlGroup(t.h.store, "epoch", "g");
      const state = view.workItems.find(item => item.taskId === "a")!.budgetState!;
      expect(state).toMatchObject({ alternatives: [accept], ceilingStop: { next: [] } });
      expect(state).not.toHaveProperty("next");
      const recoveryText = REGISTRY.find(def => def.domain === "recovery" && def.action === "list")!.format({ ceilingStops: stop });
      // mutation: drop either printer's alternatives line -> red
      for (const text of [budgetStateLines(view).join("\n"), recoveryText]) {
        expect(text).toContain("There is nothing to do");
        expect(text).toContain("  or: orca task accept-attempt g a ");
        expect(text).not.toContain("next: ");
      }
      // mutation: drop the stopped branch of the releasable detail -> red
      const running = readGroup(t.h.store, "g");
      t.h.store.transaction(() => saveGroup(t.h.store, { ...running, stopped: true }));
      expect(groupCapWait(t.h.store, "g")!.detail).toContain("once it is resumed");
      t.h.store.transaction(() => saveGroup(t.h.store, running));
      const limitBefore = readGroup(t.h.store, "g").limit;
      // b finishes cheaply and gives its reservation back.
      knobs.holding!.delete("b");
      await settled(t, driver, runB, "accepted");
      // mutation: drop reconcileParkedWork from the driver pass -> a stays blocked, red
      await t.until(driver, () => work(t, "a").status === "ready", 200);
      expect(work(t, "a")).not.toHaveProperty("groupCapStop");
      expect(readGroup(t.h.store, "g").limit).toEqual(limitBefore);
      knobs.exhausted.delete("a");
      await driver.round();
      const delivered = await deliverScheduledStart(t.dispatch, "g");
      expect(delivered).toMatchObject({ kind: "claimed" });
      const again = (delivered as { runId: string }).runId;
      expect(t.body(again).taskId).toBe("a");
      for (let i = 0; i < 400 && t.body(again).drive?.prepared !== true; i++) await driver.round();
      expect(readStartEnvelope(t.h.store, t.body(again)).inputCheckpoint).not.toBeNull();
      // The continuation is never claimed below its useful minimum.
      expect(t.body(again).liveCeiling.tokens).toBeGreaterThanOrEqual(M);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("#718: two parked tasks with nothing running get one ask whose limit continues both, and one token less does not", async () => {
    const knobs: Knobs = { exhausted: new Set(["a", "b"]), workTokens: new Map() };
    const t = await harness(["a", "b"], 4 * M, knobs);
    try {
      const driver = t.driver();
      const runA = await t.claim();
      const runB = await t.claim();
      knobs.workTokens.set("a", t.body(runA).liveCeiling.tokens);
      knobs.workTokens.set("b", t.body(runB).liveCeiling.tokens);
      await settled(t, driver, runA, "settled-recoverable");
      await settled(t, driver, runB, "settled-recoverable");
      await driver.round();
      expect(work(t, "a").status).toBe("blocked");
      expect(work(t, "b").status).toBe("blocked");
      const wait = groupCapWait(t.h.store, "g")!;
      // mutation: size the ask from one run's observed tokens (the old groupCapRaise) -> one raise leaves b parked, red
      expect(wait).toMatchObject({ taskIds: ["a", "b"], state: "limit" });
      const needed = wait.requiredLimit!.tokens!;
      expect(wait.next).toBe(`orca group set-limit g --limit ${needed} --as-person`);
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure).toMatchObject({ cause: "group-cap-reached", next: expect.stringContaining(`--limit ${needed}`) });
      expect(setLimit(t, needed - 1)).toMatchObject({ result: { kind: "limit-set" } });
      expect([work(t, "a").status, work(t, "b").status]).not.toEqual(["ready", "ready"]);
      expect(setLimit(t, needed)).toMatchObject({ result: { kind: "limit-set" } });
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "ready"]);
      expect(groupCapWait(t.h.store, "g")).toBeNull();
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("asks for no more than a person's hard cap leaves each parked task", async () => {
    const knobs: Knobs = { exhausted: new Set(["a", "b"]), workTokens: new Map() };
    const t = await harness(["a", "b"], 4 * M, knobs);
    try {
      const driver = t.driver();
      const runs = [await t.claim(), await t.claim()];
      const used = new Map(["a", "b"].map((id, i) => [id, t.body(runs[i]!).liveCeiling.tokens as number]));
      for (const [id, tokens] of used) knobs.workTokens.set(id, tokens);
      for (const run of runs) await settled(t, driver, run, "settled-recoverable");
      // Set once both are parked, so that the group's slice and not the cap is what stopped them.
      for (const [id, tokens] of used) t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.tokenIntent',json(?)) WHERE group_id='g' AND id=?")
        .run(JSON.stringify({ tokens: tokens + 300_000, hard: true, provenance: "human", estimateId: null }), id);
      await driver.round();
      const group = readGroup(t.h.store, "g") as unknown as { used: { tokens: number }; reserved: { tokens: number } };
      const handoffs = ["a", "b"].reduce((sum, id) => sum + (work(t, id) as unknown as { grant: { handoff: { tokens: number } } }).grant.handoff.tokens, 0);
      const needed = groupCapWait(t.h.store, "g")!.requiredLimit!.tokens!;
      // mutation: take the hard cap out of the continuation minimum -> 2,000,000 instead of 600,000, red
      expect(needed).toBe(group.used.tokens + group.reserved.tokens + handoffs + 600_000);
      expect(setLimit(t, needed)).toMatchObject({ result: { kind: "limit-set" } });
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "ready"]);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it.each(["total", "week"] as const)("explains a shared %s spend cap that can fund only one of two parked continuations", async period => {
    const knobs: Knobs = { exhausted: new Set(["a", "b"]), workTokens: new Map() };
    const t = await harness(["a", "b"], 4 * M, knobs);
    try {
      const driver = t.driver();
      const a = await t.claim();
      const b = await t.claim();
      knobs.workTokens.set("a", t.body(a).liveCeiling.tokens);
      knobs.workTokens.set("b", t.body(b).liveCeiling.tokens);
      await settled(t, driver, a, "settled-recoverable");
      await settled(t, driver, b, "settled-recoverable");
      await driver.round();
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["blocked", "blocked"]);
      const used = Number(t.h.store.db.prepare("SELECT SUM(tokens) AS used FROM usage_ledger").get()!.used);
      t.h.store.db.prepare("INSERT INTO spend_caps VALUES ('all',?,?,0,'human')").run(period, used + 1_500_000);
      const counters = installControlReadCounters(t.h.store);
      let view: ReturnType<typeof readControlGroup>;
      try {
        view = readControlGroup(t.h.store, "epoch", "g");
        const { executions } = counters.snapshot();
        // Removing the scoped funding-input memo re-reads the joint population for the dry proposal or the next task.
        expect.soft(executions.filter(q => /\bFROM spend_caps\b/i.test(q.sql))).toHaveLength(1);
        expect(executions.filter(q => q.method === "run")).toEqual([]);
      } finally { counters.restore(); }
      // Checking one task or only the present refusals would offer a group-only raise here.
      expect.soft(groupCapWait(t.h.store, "g")).toMatchObject({ state: "spend-cap", next: null });
      const detail = expect.stringContaining(`all ${period} spend cap`);
      expect(budgetStateLines(view).join("\n")).toEqual(detail);
      if (period === "week") expect(budgetStateLines(view).join("\n")).toContain("resets");
      for (const id of ["a", "b"]) {
        const state = view.workItems.find(item => item.taskId === id)?.budgetState;
        expect(state).toMatchObject({ budgetWaitDetail: detail, next: ["orca usage show", expect.stringContaining("orca task accept-attempt")] });
      }
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure).toMatchObject({ cause: "spend-cap-reached", next: "orca usage show", note: detail });
      expect(readControlOverview(t.h.store, "epoch").steps).toEqual(expect.arrayContaining([expect.objectContaining({ groupId: "g", taskId: "a", reason: "spend-cap-reached" })]));
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toEqual(expect.arrayContaining([expect.objectContaining({ taskId: "a", detail, next: ["orca usage show", expect.stringContaining("orca task accept-attempt")] })]));
      const command = t.h.command("retry-task", { taskId: "a", runId: a });
      const retry = withCommandContext(command.commandId, { client: "web", principal: "user:owner", personAuthority: true }, () => t.service.retryTask(command));
      const recovery = await t.service.recoveryRetry(t.h.runCommand("recovery-retry", a, { scope: "run", runId: a }));
      for (const result of [retry, recovery]) {
        expect(result).toMatchObject({ error: { message: detail } });
        expect(JSON.stringify(result)).not.toContain("orca group set-limit");
      }
      expect((await deliverScheduledStart(t.dispatch, "g")).kind).not.toBe("claimed");
      // Even if a person independently raises the group limit, the outer-only refusal still names the cap.
      expect(setLimit(t, 6 * M)).toMatchObject({ result: { kind: "limit-set" } });
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "blocked"]);
      expect(groupCapWait(t.h.store, "g")).toMatchObject({ state: "spend-cap", taskIds: ["b"], next: null });
      const handoffTokens = ["a", "b"].reduce((sum, id) => sum + readWork(t.h.store, "g", id).grant.handoff.tokens, 0);
      t.h.store.db.prepare("UPDATE spend_caps SET tokens=?").run(used + 2 * M + handoffTokens);
      const cleared = groupCapWait(t.h.store, "g");
      expect(cleared, cleared?.detail).toMatchObject({ state: "continues" });
      await driver.round();
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "ready"]);
      // If an outer cap tightens again before either task claims, the unfunded continuation must park again.
      t.h.store.db.prepare("UPDATE spend_caps SET tokens=?").run(used + 1_500_000);
      await driver.round();
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "blocked"]);
      expect(groupCapWait(t.h.store, "g")).toMatchObject({ state: "spend-cap", taskIds: ["b"] });
      if (period === "week") {
        // Clear the spend cap before the next tick. B is still parked and could take part in that tick's allocation.
        const { store } = t.h;
        store.db.prepare("DELETE FROM spend_caps WHERE scope='all' AND period='week'").run();
        const group = readGroup(store, "g");
        expect(t.service.setLimit(t.h.command("set-limit", { limit: { ...group.limit, sessions: group.used.sessions + group.reserved.sessions } })))
          .toMatchObject({ result: { kind: "limit-set" } });
        expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "blocked"]);
        const wait = readControlGroup(store, "epoch", "g").workItems.find(item => item.taskId === "a")?.budgetState;
        expect(wait).toMatchObject({ fundingWait: { dimensions: ["sessions"] }, next: ["orca proposal show g", expect.stringContaining("accept-attempt")] });
      }
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: the raise is sized to the group's forecast when that is
  // more than the parked tasks need, so the work still to run does not park again; the view says which it is.
  it("D4: the one raise names max(requiredLimit, forecast) and says it is expected to finish the group", async () => {
    const knobs: Knobs = { exhausted: new Set(["a", "b"]), workTokens: new Map() };
    const t = await harness(["a", "b"], 4 * M, knobs);
    try {
      const driver = t.driver();
      const runA = await t.claim();
      const runB = await t.claim();
      knobs.workTokens.set("a", t.body(runA).liveCeiling.tokens);
      knobs.workTokens.set("b", t.body(runB).liveCeiling.tokens);
      await settled(t, driver, runA, "settled-recoverable");
      await settled(t, driver, runB, "settled-recoverable");
      await driver.round();
      const plain = groupCapWait(t.h.store, "g")!;
      // No reference, no amounts: no forecast, the parked tasks' figure as before.
      expect(plain).toMatchObject({ state: "limit", forecastLimit: null, raiseScope: "parked-tasks", next: `orca group set-limit g --limit ${plain.requiredLimit!.tokens} --as-person` });
      // The group froze a 20M reference at confirm: each parked task is expected to cost 20M.
      const group = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...group, costReference: { tokens: 20 * M, activeMs: null, n: null } }));
      const wait = groupCapWait(t.h.store, "g")!;
      expect(wait.forecastLimit).toBeGreaterThanOrEqual(40 * M);
      // mutation: next from requiredLimit alone -> the parked figure, red
      expect(wait).toMatchObject({ state: "limit", raiseScope: "group-forecast", next: `orca group set-limit g --limit ${wait.forecastLimit} --as-person` });
      expect(wait.forecastLimit!).toBeGreaterThan(wait.requiredLimit!.tokens!);
      // The task view carries the scope beside the command (group show words it; the panel shows it).
      // mutation: drop raiseScope from budgetState -> absent, red
      const item = readControlGroup(t.h.store, "epoch", "g").workItems.find((w) => w.taskId === "a");
      expect(item?.budgetState).toMatchObject({ raiseScope: "group-forecast", next: [wait.next, expect.any(String)] });
      expect(setLimit(t, wait.forecastLimit!)).toMatchObject({ result: { kind: "limit-set" } });
      expect([work(t, "a").status, work(t, "b").status]).toEqual(["ready", "ready"]);
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("does not revive a capped multi-directory attempt or offer unsupported commands", async () => {
    const knobs: Knobs = { exhausted: new Set(["a"]), workTokens: new Map() };
    const t = await harness(["a"], 3 * M, knobs);
    try {
      const driver = t.driver();
      const run = await t.claim();
      knobs.workTokens.set("a", t.body(run).liveCeiling.tokens);
      await settled(t, driver, run, "settled-recoverable");
      // This stored stop has a prepared predecessor (which A2 cannot continue for a multi-directory group).
      expect(t.body(run).drive.base).toBeTruthy();
      const multi = { project: "multi", dirs: [{ key: "main", repoId: "repo", kind: "repo" }, { key: "other", repoId: "extra", kind: "repo" }] };
      t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.multiDir',json(?)) WHERE id='g'").run(JSON.stringify(multi));
      expect.soft(groupCapWait(t.h.store, "g")).toMatchObject({ state: "unknown", next: null, detail: expect.stringContaining("multi-directory") });
      expect.soft(readControlRecovery(t.h.store, "epoch").ceilingStops).toMatchObject([{ taskId: "a", next: [] }]);
      setLimit(t, 10 * M);
      await driver.round();
      expect(work(t, "a").status).toBe("blocked");
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("a ready continuation the group's budget cannot fund at its minimum is parked again, and is not revived below it", async () => {
    const knobs: Knobs = { exhausted: new Set(["a"]), workTokens: new Map() };
    const t = await harness(["a"], 3 * M, knobs);
    try {
      const driver = t.driver();
      const runA = await t.claim();
      knobs.workTokens.set("a", t.body(runA).liveCeiling.tokens - 100_000);
      await settled(t, driver, runA, "settled-recoverable");
      // Headroom is ~100k: below the continuation minimum, so it stays parked across passes.
      for (let i = 0; i < 3; i++) await driver.round();
      expect(work(t, "a").status).toBe("blocked");
      // A legacy auto-continued row (ready, unfunded) is parked again by the next reconciliation.
      const legacy = work(t, "a");
      delete legacy.groupCapStop;
      legacy.status = "ready";
      t.h.store.transaction(() => saveWork(t.h.store, "g", legacy as never));
      // mutation: drop the re-park branch of reconcileParkedWork -> stays ready, red
      const result = t.h.store.transaction(() => reconcileParkedWork(t.h.store, t.h.store.now()));
      expect(result.parked).toEqual(["a"]);
      expect(work(t, "a")).toMatchObject({ status: "blocked", groupCapStop: { runId: runA } });
      expect((await deliverScheduledStart(t.dispatch, "g")).kind).not.toBe("claimed");
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Fan-out acceptance 2026-12-24: b landed, its unused ceiling came back but not yet its handoff reserve, and a fresh task
  // took what was free; the parked one stayed parked although the whole return funded it, and a person was asked for a raise.
  /** a parked at the cap, b landed with its settle held, c ready and unclaimed; the limit is `short` tokens under a's continuation. */
  async function landedBesideParked(short: number) {
    const knobs: Knobs = { exhausted: new Set(["a"]), workTokens: new Map(), holding: new Set(["b"]) };
    const t = await harness(["a", "b", "c"], 3 * M, knobs);
    const driver = t.driver();
    const runA = await t.claim(), runB = await t.claim();
    knobs.workTokens.set("a", t.body(runA).liveCeiling.tokens);
    await settled(t, driver, runA, "settled-recoverable");
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), atSettle = new Promise<void>(resolve => { entered = resolve; });
    t.deps.beforeSettle = async id => { if (id === runB) { entered(); await held; } };
    // b uses its whole ceiling, so its handoff reserve is all it still has to give back.
    knobs.workTokens.set("b", t.body(runB).liveCeiling.tokens);
    knobs.holding!.delete("b");
    let landing!: Promise<boolean>, inSettle = false;
    for (let i = 0; i < 400 && !inSettle; i++) {
      landing = driver.round();
      inSettle = await Promise.race([landing.then(() => false), atSettle.then(() => true)]);
    }
    expect(t.body(runB).state).toBe("landed");
    const group = readGroup(t.h.store, "g");
    setLimit(t, group.used.tokens + group.reserved.tokens + M + readWork(t.h.store, "g", "a").grant.handoff.tokens - short);
    expect([work(t, "a").status, work(t, "c").status]).toEqual(["blocked", "ready"]);
    replenishStartWakes({ store: t.h.store, admissionGate: t.h.deps.admissionGate });
    return { t, driver, runB, release: async () => { release(); await landing; } };
  }

  it("a fresh task does not take the budget a landed sibling is still returning to a parked one", async () => {
    const { t, driver, runB, release } = await landedBesideParked(1);
    try {
      // b's handoff reserve, still held, is what a is short of.
      expect(readWork(t.h.store, "g", "b").grant.handoff.tokens).toBeGreaterThanOrEqual(1);
      const limit = readGroup(t.h.store, "g").limit;
      // mutation: drop the endedRunActive hold -> c is claimed, red
      const router = t.dispatch.profileRouter!, resolve = vi.fn(router.resolve);
      expect(await deliverScheduledStart({ ...t.dispatch, profileRouter: { ...router, resolve } }, "g")).toEqual({ kind: "blocked", reason: "parked-work-first" });
      // mutation: hold it only inside the claim transaction -> the agent is probed for a claim that cannot happen, red
      expect(resolve).not.toHaveBeenCalled();
      // A continuation is parked work itself, so it never waits for it.
      const c = readWork(t.h.store, "g", "c"), at = t.h.store.now();
      expect(freshClaimWaitsForParked(t.h.store, "g", "c", at)).toBe(true);
      t.h.store.transaction(() => saveWork(t.h.store, "g", { ...c, allowancePredecessorRunId: runB } as never));
      // mutation: drop the continuation exemption -> true, red
      expect(freshClaimWaitsForParked(t.h.store, "g", "c", at)).toBe(false);
      t.h.store.transaction(() => saveWork(t.h.store, "g", c));
      // The same wait of a ready continuation, before a pass parks it, asks for nothing either.
      const parked = readWork(t.h.store, "g", "a"), { groupCapStop: _stop, ...lifted } = parked as typeof parked & { groupCapStop?: unknown };
      t.h.store.transaction(() => saveWork(t.h.store, "g", { ...lifted, status: "ready" } as never));
      // mutation: give the ready wait its `next` back -> red
      expect(readControlRecovery(t.h.store, "epoch").ceilingStops).toEqual([expect.objectContaining({ taskId: "a", next: [],
        alternatives: [expect.stringContaining("orca task accept-attempt g a ")], detail: expect.stringContaining("There is nothing to do") })]);
      t.h.store.transaction(() => saveWork(t.h.store, "g", parked));
      await release();
      expect(t.body(runB).state).toBe("settled");
      // The settle kicks the pump before the next pass revives a.
      // mutation: drop the funded-parked hold -> c is claimed here, red
      expect(work(t, "a").status).toBe("blocked");
      expect(await deliverScheduledStart(t.dispatch, "g")).toEqual({ kind: "blocked", reason: "parked-work-first" });
      await driver.round();
      expect(work(t, "a").status).toBe("ready");
      const claimed = await deliverScheduledStart(t.dispatch, "g") as { runId: string };
      expect(t.body(claimed.runId).taskId).toBe("a");
      expect(t.body(claimed.runId).liveCeiling.tokens).toBeGreaterThanOrEqual(M);
      expect(readGroup(t.h.store, "g").limit).toEqual(limit);
    } finally { await release(); await t.h.dispose(); }
  });

  it.each(["settled", "blocked"] as const)("parked work no return can fund lets a fresh task go once the landed sibling is %s", async (ending) => {
    const { t, driver, runB, release } = await landedBesideParked(900_000);
    try {
      expect(await deliverScheduledStart(t.dispatch, "g")).toEqual({ kind: "blocked", reason: "parked-work-first" });
      if (ending === "settled") await release();
      // mutation: count a blocked run (it waits for a person) as still returning budget -> c never starts, red
      else t.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.state','blocked','$.drive.blockedAt','E','$.drive.blockedReason','test') WHERE id=?").run(runB);
      expect(work(t, "a").status).toBe("blocked");
      const claimed = await deliverScheduledStart(t.dispatch, "g") as { runId: string };
      expect(t.body(claimed.runId)?.taskId).toBe("c");
      if (ending === "settled") await driver.round();
    } finally { await release(); await t.h.dispose(); }
  });

  it.each(["older model", "unverified predecessor"] as const)("parked work no pass revives (%s) holds no fresh task, while a sibling lands or after", async (why) => {
    const { t, driver, runB, release } = await landedBesideParked(1);
    try {
      expect(freshClaimWaitsForParked(t.h.store, "g", "c", t.h.store.now())).toBe(true);
      if (why === "older model") t.h.store.db.prepare("UPDATE groups SET body=json_remove(body,'$.modelVersion') WHERE id='g'").run();
      else t.h.store.db.prepare("UPDATE work_items SET body=json_remove(body,'$.allowancePredecessorRunId') WHERE group_id='g' AND id='a'").run();
      expect(t.body(runB).state).toBe("landed");
      // mutation: hold for any parked task while an ended run is active -> true, red
      expect(freshClaimWaitsForParked(t.h.store, "g", "c", t.h.store.now())).toBe(false);
      await release();
      // The limit now covers a, and still no pass revives it.
      // mutation: fund parked work whatever the group's model or predecessor -> c is held forever, red
      setLimit(t, 10 * M);
      t.h.store.transaction(() => reconcileParkedWork(t.h.store, t.h.store.now()));
      expect(work(t, "a").status).toBe("blocked");
      const claimed = await deliverScheduledStart(t.dispatch, "g") as { runId: string };
      expect(t.body(claimed.runId)?.taskId).toBe("c");
      await driver.stop();
    } finally { await release(); await t.h.dispose(); }
  });
});
