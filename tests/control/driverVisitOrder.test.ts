import { expect, it } from "vitest";
import { blockRun } from "../../src/control/executionDriver.js";
import { freezeRun } from "../../src/control/stopIntent.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { requestState } from "./fixtures/handoffHarness.js";

it("visits ordinary and handoff-only runs in one ID order, without revisiting their overlap (#649)", async () => {
  const visited: Array<[string, "collect" | "handoff"]> = [];
  let observe = false;
  const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }], {
    behaviour: () => "stoppable-silent",
    wrapPort: port => ({
      ...port,
      async collect(envelope, afterSeq) {
        if (observe) visited.push([envelope.claim.runId, "collect"]);
        return port.collect(envelope, afterSeq);
      },
      async requestHandoff(envelope, request) {
        visited.push([envelope.claim.runId, "handoff"]);
        // No acknowledgement: a duplicated visit would send a second request in this same round.
        return { kind: "unknown", requestId: request.requestId };
      },
    }),
  });
  try {
    const ids = [await t.claim(), await t.claim(), await t.claim()];
    expect(new Set(ids).size).toBe(3);
    const [first, middle, last] = ids.sort() as [string, string, string];
    const driver = t.driver();
    await t.until(driver, () => ids.every(id => t.body(id).state === "accepted"));
    blockRun(t.deps, middle, "C", "peer-not-ready", {}, {}, null);
    const now = t.h.store.now();
    const [middleRequest, lastRequest] = t.h.store.transaction(() => [middle, last].map(id => freezeRun(t.h.store, "g", id,
      "handoff", 1, new Date(now).toISOString(), new Date(now + 600_000).toISOString())));
    expect(t.body(middle)).toMatchObject({ state: "blocked", drive: { blockedAt: "C" } });
    expect(t.body(last).state).toBe("accepted");
    expect(visited).toEqual([]);

    observe = true;
    await driver.round();

    expect(visited).toEqual([[first, "collect"], [middle, "handoff"], [last, "handoff"]]);
    expect([first, middle, last].map(id => t.body(id).state)).toEqual(["accepted", "blocked", "accepted"]);
    expect([middleRequest!, lastRequest!].map(id => requestState(t, id))).toEqual(["request-pending", "request-pending"]);
  } finally { await t.h.dispose(); }
});
