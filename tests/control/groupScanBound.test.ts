import { describe, expect, it } from "vitest";
import { DISPATCHABLE_GROUP_STATES, replenishStartWakes } from "../../src/control/executionDriver.js";
import { autoConfirmCandidates, integrationConflictCandidates, replenishGroupCandidates } from "../../src/control/groupScans.js";
import { WebControlService } from "../../src/control/webService.js";
import { webFixture } from "./fixtures/web.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Tester #541, groups side: after the runs scan was bounded, three passes still decoded every group body on every tick
 * (the driver's start-wake replenish, the automatic confirm of unlimited groups, the integration-conflict hand-off), so
 * idle CPU kept growing with the number of groups ever made. Each pass now reads only the rows its own first test could
 * accept, chosen in SQL -- a superset of that test, so the same groups are acted on.
 */
type Body = Record<string, unknown>;
describe("the panel's per-tick group scans are bounded by live groups, not history (#541)", { timeout: loadScaledMs(120_000) }, () => {
  it("history is not a candidate, every group the passes' own tests accept is, and no pass scans every group", async () => {
    const h = await webFixture(undefined, [{ taskId: "a" }]);
    try {
      const g = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Body;
      const insert = (id: string, body: Body | string) => h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)")
        .run(id, typeof body === "string" ? body : JSON.stringify({ ...body, groupId: id }));
      for (let i = 0; i < 300; i += 1) insert(`history-${String(i).padStart(4, "0")}`, { ...g, status: "done" });
      insert("live-running", { ...g, status: "running" });
      insert("stopped-running", { ...g, status: "running", stopped: true });
      insert("draft-with-plan", { ...g, status: "draft" });
      insert("conflicted", { ...g, status: "done", integration: { state: "conflict" } });
      insert("garbled", "{not json");

      const replenish = replenishGroupCandidates(h.store, DISPATCHABLE_GROUP_STATES).map((row) => row.id);
      const confirm = autoConfirmCandidates(h.store).map((row) => row.id);
      const conflicts = integrationConflictCandidates(h.store).map((row) => row.id);
      // mutation: any pass back to `SELECT ... FROM groups` with no WHERE -> history is a candidate, red
      for (const ids of [replenish, confirm, conflicts]) expect(ids).not.toContain("history-0000");
      expect(replenish).toContain("live-running");
      expect(replenish).not.toContain("stopped-running");
      expect(confirm).toContain("draft-with-plan");
      expect(conflicts).toEqual(["conflicted"]);
      // An unreadable body stays where the pass names it as a failure, and is dropped where the pass skipped it silently.
      expect(replenish).toContain("garbled");
      expect(confirm).toContain("garbled");

      // Superset of each pass's own first test, over every row in the store.
      const all = h.store.db.prepare("SELECT id, body FROM groups").all().map((row) => {
        try { return { id: String(row.id), body: JSON.parse(String(row.body)) as Body }; } catch { return { id: String(row.id), body: null }; }
      });
      for (const { id, body } of all) {
        if (body === null) continue;
        if (Object.hasOwn(body, "planHash") && body.stopped !== true && DISPATCHABLE_GROUP_STATES.has(String(body.status))) expect(replenish).toContain(id);
        if (body.status === "draft" && Object.hasOwn(body, "planHash")) expect(confirm).toContain(id);
        if ((body.integration as { state?: unknown } | undefined)?.state === "conflict") expect(conflicts).toContain(id);
      }

      // Wiring: run the three passes against a store that records every statement prepared on it.
      const seen: string[] = [];
      const db = h.store.db;
      const recording = new Proxy(db, {
        get(target, prop) {
          if (prop === "prepare") return (sql: string) => { seen.push(sql); return target.prepare(sql); };
          const value = Reflect.get(target, prop, target) as unknown;
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      (h.store as { db: typeof db }).db = recording;
      try {
        replenishStartWakes({ store: h.store, admissionGate: h.deps.admissionGate });
        const service = new WebControlService(h.deps);
        await service.autoConfirmUnlimitedPass();
        await service.autoResolveIntegrationConflicts();
      } finally { (h.store as { db: typeof db }).db = db; }
      // mutation: a pass keeps its unfiltered scan -> its SELECT is seen here, red
      const unfiltered = seen.filter((sql) => /FROM groups\s+ORDER BY/i.test(sql));
      expect(unfiltered).toEqual([]);
    } finally { await h.dispose(); }
  });
});
