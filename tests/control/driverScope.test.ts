import { describe, expect, it } from "vitest";
import { driverWork } from "../../src/control/driverScope.js";
import { driverRunCandidates, isDriverRun } from "../../src/control/executionDriver.js";
import { basicSkip } from "../../src/control/gc.js";
import { isTerminalRunState } from "../../src/control/budget.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/** Spec 2026-12-26-gc-driver-scope-design.md R1: gc and the driver answer "is it finished with this run" from one place. */
describe("the driver and gc agree on every run", { timeout: loadScaledMs(60_000) }, () => {
  it("gc holds a terminal run exactly when the driver would still move it, and the driver's SQL lists each of those", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const id = await t.claim(), base = t.body(id), held: string[] = [];
      const group = { body: { archived: { at: 1, actor: "human" } } };
      const states = ["settled", "settled-failed", "settled-recoverable", "settled-restartable", "settled-unrecoverable", "failed-before-provider", "accepted", "blocked"];
      for (const state of states) for (const cleanedUp of [true, false]) for (const publishError of [null, "x", undefined]) for (const acceptance of ["pending", "done"]) {
        const body = { ...base, state, drive: { ...base.drive, cleanedUp, publishError }, operatorAcceptance: { state: acceptance } };
        const moves = isDriverRun(t.h.store, id, body as never);
        const name = JSON.stringify([state, cleanedUp, publishError, acceptance]);
        // mutation: give either side a clause of its own -> red on that combination.
        if (isTerminalRunState(state)) expect(basicSkip({ groupId: "g", active: false, body }, group) !== undefined, name).toBe(moves);
        if (!moves) continue;
        held.push(name);
        t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(body), id);
        expect(driverRunCandidates(t.h.store).map((row) => row.id), name).toContain(id);
      }
      // settled: 6 uncleaned + 4 unpublished; settled-failed: 6 uncleaned + 3 cleaned and pending; accepted: all 12.
      expect(held).toHaveLength(31);
    } finally { await t.h.dispose(); }
  });

  it("a damaged body holds nothing and throws nothing", () => {
    for (const drive of [null, "x", undefined]) expect(driverWork({ state: "settled", drive })).toBeNull();
  });
});
