// Spec 2026-12-25-collect-ahead-design.md: a round reads its runs' reports a few at a time; visits stay one by one, in order.
import { afterEach, describe, expect, it } from "vitest";
import type { ExecutionPort } from "../../src/control/executionPort.js";
import { ControlError } from "../../src/control/errors.js";
import { COLLECT_AHEAD, reportsAhead, type EarlyRead } from "../../src/control/reportEvidenceReader.js";
import { freezeRun } from "../../src/control/stopIntent.js";
import { DriverCrash } from "../../src/control/driverCore.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { driverHarness } from "./fixtures/driverHarness.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
let t: Harness | null = null;
afterEach(async () => { await t?.h.dispose(); t = null; });

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** `count` accepted runs that never finish by themselves; `onCollect` decides what each collect does once armed. */
async function accepted(count: number) {
  const seen: { runId: string; afterSeq: number }[] = [];
  let open = 0, most = 0, closed = 0;
  const state = { armed: false, onCollect: async (_runId: string, _call: number): Promise<void> => {}, onVisit: (_runId: string): void => {} };
  const calls = new Map<string, number>();
  t = await driverHarness(Array.from({ length: count }, (_, i) => ({ taskId: `t${i}` })), {
    behaviour: () => "stoppable-silent",
    wrapPort: (port): ExecutionPort => ({
      ...port,
      async collectWithEvidence(envelope, afterSeq) {
        const runId = envelope.claim.runId;
        if (state.armed) {
          seen.push({ runId, afterSeq });
          const call = (calls.get(runId) ?? 0) + 1;
          calls.set(runId, call);
          most = Math.max(most, ++open);
          try { await state.onCollect(runId, call); } finally { open -= 1; }
        }
        const report = await port.collect(envelope, afterSeq);
        // The visit reads `events`: that tells when a report is used, not when it was asked for.
        return {
          report: !state.armed ? report : Object.defineProperty({ ...report }, "events", { get() { state.onVisit(runId); return report.events; } }),
          readEvidence: (ref) => port.readEvidence!(ref),
          close: async () => { if (state.armed) closed += 1; },
        };
      },
    }),
  });
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) ids.push(await t.claim());
  ids.sort();
  const driver = t.driver();
  await t.until(driver, () => ids.every((id) => t!.body(id).state === "accepted"));
  state.armed = true;
  return { t, ids, driver, state, seen, calls, get open() { return open; }, get most() { return most; }, get closed() { return closed; } };
}

describe("a round's reports are read ahead", { timeout: loadScaledMs(60_000) }, () => {
  it("reads at most four ahead of the visit, more than one, and visits in the old order", async () => {
    const w = await accepted(7), used: string[] = [];
    w.state.onCollect = async () => { for (let i = 0; i < 20; i += 1) await tick(); };
    w.state.onVisit = (runId) => { if (used.at(-1) !== runId) used.push(runId); };
    await w.driver.round();
    // mutation: COLLECT_AHEAD = 1 -> red; fill without the limit -> red
    expect(w.most).toBe(COLLECT_AHEAD + 1); // the first visit asks for itself, beside four ahead
    expect(used).toEqual(w.ids);
    expect([...w.calls.values()]).toEqual(w.ids.map(() => 1));
    expect(w.closed).toBe(7);
  });

  it("a slow visit does not let answers pile up: no more than four runs are asked before their visits", async () => {
    const asked: string[] = [], order = ["a", "b", "c", "d", "e", "f"];
    const ahead = reportsAhead(order, (runId): EarlyRead => ({ key: "k", read: async () => { asked.push(runId); return { report: { runId } as never, readEvidence: async () => Buffer.alloc(0) }; } }));
    await ahead.arrive("a");
    for (let i = 0; i < 20; i += 1) await tick();
    // `a` is its own visit's to ask. mutation: free the place when the read ends -> `f` too, red
    expect(asked).toEqual(["b", "c", "d", "e"]);
    await ahead.close();
    expect(asked).toHaveLength(4);
  });

  it("a run whose question changed is asked again, and the old answer is closed", async () => {
    const w = await accepted(2), [first, second] = w.ids as [string, string];
    let moved = false;
    w.state.onVisit = (runId) => {
      if (runId !== first || moved) return;
      moved = true;
      // As a usage event booked meanwhile would: the second run's next question starts later.
      const body = w.t.body(second);
      w.t.h.store.transaction(() => w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...body, highWater: body.highWater + 1 }), second));
    };
    await w.driver.round();
    const asked = w.seen.filter((c) => c.runId === second).map((c) => c.afterSeq);
    // mutation: use the early report whatever the key -> one question, red
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe(asked[0]! + 1);
    expect(w.closed).toBe(3);
  });

  it("a run whose stop was asked for by then goes to step H, not to its early answer", async () => {
    const w = await accepted(2), [first, second] = w.ids as [string, string];
    let moved = false, used = 0;
    w.state.onVisit = (runId) => {
      if (runId === second) used += 1;
      if (runId !== first || moved) return;
      moved = true;
      const now = w.t.h.store.now();
      w.t.h.store.transaction(() => freezeRun(w.t.h.store, "g", second, "handoff", 1, new Date(now).toISOString(), new Date(now + 600_000).toISOString()));
    };
    await w.driver.round();
    expect(moved).toBe(true);
    // The early answer is closed unread. mutation: compare only the key's numbers, not whether the run still asks -> red
    expect(w.closed).toBeGreaterThanOrEqual(2);
    expect(w.calls.get(second)).toBe(1);
    expect(used).toBe(0);
  });

  it("an early read that fails has no effect: the visit asks again and no run is blocked", async () => {
    const w = await accepted(4);
    // Not a transient code: taken as the visit's own error it would block the run at once.
    w.state.onCollect = async (runId, call) => { if (call === 1 && runId !== w.ids[0]) throw new ControlError("control-peer-exit", "ENOENT:/x: ccloop could not be started (ENOENT)"); };
    await w.driver.round();
    // mutation: rethrow the early error in arrive -> blocked, red
    expect(w.ids.map((id) => w.t.body(id).state)).toEqual(w.ids.map(() => "accepted"));
    expect(w.ids.map((id) => w.calls.get(id))).toEqual([1, 2, 2, 2]);
  });

  it("the visit's own failure still counts as before", async () => {
    const w = await accepted(2), [first, second] = w.ids as [string, string];
    w.state.onCollect = async (runId) => { if (runId === first) throw new ControlError("control-peer-exit", "ENOENT:/x: ccloop could not be started (ENOENT)"); };
    await w.driver.round();
    expect(w.t.body(first).state).toBe("blocked");
    expect(w.t.body(second).state).toBe("accepted");
    // The visit's question is asked once. mutation: read the visited run ahead as well -> asked twice, red
    expect(w.calls.get(first)).toBe(1);
  });

  it("a round cut by a crash or by stop waits for the reads it started, and closes them", async () => {
    const w = await accepted(4);
    w.state.onCollect = async () => { for (let i = 0; i < 20; i += 1) await tick(); };
    let crash = true;
    w.state.onVisit = () => { if (crash) { crash = false; throw new DriverCrash("C-after-terminal"); } };
    await w.driver.round().catch(() => false);
    // mutation: no finally around the loop -> three reads still open, red
    expect(w.open).toBe(0);
    expect(w.closed).toBe(4);

    const next = w.t.driver();
    const before = w.closed;
    const round = next.round();
    await tick();
    expect(w.open).toBeGreaterThan(1);
    await next.stop();
    expect(w.open).toBe(0);
    await round;
    // Nothing is asked once the driver is stopped. mutation: refuse the early answer of a stopped driver -> asked again, red
    expect(w.closed - before).toBeLessThanOrEqual(COLLECT_AHEAD);
    expect(w.calls.size).toBe(4);
  });

  it("once the driver is stopped no further run is asked", async () => {
    const w = await accepted(7);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    w.state.onCollect = async (runId) => { if (runId !== w.ids[0]) await held; };
    const visited = new Promise<void>((resolve) => { w.state.onVisit = (runId) => { if (runId === w.ids[0]) resolve(); }; });
    const round = w.driver.round();
    await visited;
    for (let i = 0; i < 50; i += 1) await tick();
    // The first visit is over and the round waits for the second run's answer: that is when the driver is stopped.
    const stopping = w.driver.stop();
    release();
    await stopping;
    await round;
    // mutation: start reads whether or not the driver is stopped -> a sixth run is asked, red
    expect(w.calls.size).toBe(COLLECT_AHEAD + 1);
    expect(w.open).toBe(0);
  });
});
