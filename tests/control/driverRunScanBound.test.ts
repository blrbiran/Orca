import { describe, expect, it } from "vitest";
import { driverRunCandidates, driverRunIds, isDriverRun } from "../../src/control/executionDriver.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Tester #541: an idle panel's driver tick decoded EVERY run body in JavaScript (`SELECT id,body FROM runs`, no WHERE),
 * so idle CPU grew with history (about 1% on a 5 MB store, 9% on the tester's 119 MB one). The SQL now keeps only the
 * runs the driver could still move -- a superset of the unchanged JavaScript predicate -- so a finished run's body is
 * never decoded on a tick. The predicate itself is not changed: the same runs are driven.
 */
describe("the driver's per-tick run scan is bounded by live runs, not history (#541)", { timeout: loadScaledMs(120_000) }, () => {
  it("decodes no finished run, and drives exactly the runs the full predicate would", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).drive?.cleanedUp === true && t.body(runId).state === "settled");
      // 300 finished runs of history: copies of the settled, cleaned, published run under new ids.
      const row = t.h.store.db.prepare("SELECT group_id, work_item_id, generation, body FROM runs WHERE id=?").get(runId) as { group_id: string; work_item_id: string; generation: number; body: string };
      const done = JSON.parse(row.body);
      for (let i = 0; i < 300; i += 1) {
        const id = `run-history-${String(i).padStart(4, "0")}`;
        t.h.store.db.prepare("INSERT INTO runs VALUES (?,?,?,?,0,?)").run(id, row.group_id, `${row.work_item_id}-h${i}`, row.generation, JSON.stringify({ ...done, runId: id }));
      }
      // A finished run that a person's acceptance has re-opened is the driver's again (settled-failed + pending).
      const reopened = { ...done, runId: "run-reopened", state: "settled-failed", operatorAcceptance: { state: "pending" } };
      t.h.store.db.prepare("INSERT INTO runs VALUES (?,?,?,?,0,?)").run("run-reopened", row.group_id, `${row.work_item_id}-r`, row.generation, JSON.stringify(reopened));
      const candidates = driverRunCandidates(t.h.store).map((candidate) => candidate.id);
      // mutation: drop the SQL prefilter (scan every row again) -> 301+ candidates, red
      expect(candidates).not.toContain("run-history-0000");
      expect(candidates.length).toBeLessThan(5);
      expect(candidates).toContain("run-reopened");
      // Superset: every run the unchanged predicate accepts is a candidate, over every row in the store.
      const all = t.h.store.db.prepare("SELECT id, body FROM runs").all() as Array<{ id: string; body: string }>;
      const full = all.filter((entry) => isDriverRun(t.h.store, entry.id, JSON.parse(entry.body))).map((entry) => entry.id).sort();
      expect(driverRunIds(t.h.store)).toEqual(full);
      for (const id of full) expect(candidates).toContain(id);
    } finally { await t.h.dispose(); }
  });
});
