// #717/#718 (spec docs/superpowers/specs/2026-12-18-funding-derived-cap-wait-design.md): a task parked at the group cap is
// re-decided by the claim's own funding calculation on every driver pass. It continues by itself when a sibling returns its
// reservation (#717, no limit change); a person is asked only when nothing can return budget, and then with one limit that
// continues every parked task (#718).
import { describe, expect, it } from "vitest";
import { readStartEnvelope } from "../../src/control/executionDriver.js";
import { readGroup, readWork, saveWork } from "../../src/control/queries.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { readWebGroup } from "../../src/control/webService.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { groupCapWait, reconcileParkedWork } from "../../src/control/usagePause.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";
import { driverHarness } from "./fixtures/driverHarness.js";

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

describe("group-cap waits re-decided by funding (#717 #718)", { timeout: 300_000 }, () => {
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
});
