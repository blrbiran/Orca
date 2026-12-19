/**
 * #670 orphan GC spec §5.3: the automatic reclaim's setting -- absent ttlDays is on at 30 days, "off" stops it, the hold
 * list is added to and removed from, an omitted value keeps what was stored, and a set that changes nothing is a no-op.
 */
import { describe, expect, it } from "vitest";
import { orchestrationRevision, readOrchestrationSettings } from "../../src/control/orchestration.js";
import { WebControlService } from "../../src/control/webService.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";

describe("the orphanReclaim orchestration setting", () => {
  // Mutations: drop the hold merge (add replaces) / drop the change from the no-op test -> red.
  it("stores ttl and holds, keeps them when omitted, and refuses a no-op", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]);
    try {
      const service = new WebControlService(h.deps);
      const set = (id: string, payload: Record<string, unknown>) => service.setOrchestrationSettings(h.rawCommand(id, orchestrationRevision(h.store), "set-orchestration-settings", { kind: "orchestration" }, payload) as never);
      expect(readOrchestrationSettings(h.store).orphanReclaim).toBeUndefined();
      expect("error" in set("off", { maxRunningGroups: 3, orphanReclaimTtl: "off" })).toBe(false);
      expect(readOrchestrationSettings(h.store).orphanReclaim).toEqual({ ttlDays: "off" });
      expect("error" in set("hold", { maxRunningGroups: 3, orphanHoldAdd: ["g-b", "g-a"] })).toBe(false);
      expect("error" in set("hold2", { maxRunningGroups: 3, orphanHoldAdd: ["g-c"], orphanHoldRemove: ["g-a"] })).toBe(false);
      expect(readOrchestrationSettings(h.store).orphanReclaim).toEqual({ ttlDays: "off", hold: ["g-b", "g-c"] });
      expect("error" in set("cap", { maxRunningGroups: 4 })).toBe(false);
      expect(readOrchestrationSettings(h.store)).toMatchObject({ maxRunningGroups: 4, orphanReclaim: { ttlDays: "off", hold: ["g-b", "g-c"] } });
      expect(set("same", { maxRunningGroups: 4, orphanHoldAdd: ["g-b"] })).toMatchObject({ error: { code: "no-op-command" } });
      expect("error" in set("days", { maxRunningGroups: 4, orphanReclaimTtl: 45 })).toBe(false);
      expect(readOrchestrationSettings(h.store).orphanReclaim).toEqual({ ttlDays: 45, hold: ["g-b", "g-c"] });
    } finally { await h.dispose(); }
  });
});

describe("tester #670 residue: set is a partial update", () => {
  // Mutations: make maxRunningGroups required again -> "orphanReclaimTtl alone" refused, red; merge an omitted cap as the
  // default (3) instead of the stored one -> cap 5 lost, red; compare the payload's cap (not the merged one) in the no-op
  // check -> the empty payload writes, red.
  it("a setting left out keeps its stored value, the answer names the merged cap, and an empty payload is a no-op", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]);
    try {
      const service = new WebControlService(h.deps);
      const set = (id: string, payload: Record<string, unknown>) => service.setOrchestrationSettings(h.rawCommand(id, orchestrationRevision(h.store), "set-orchestration-settings", { kind: "orchestration" }, payload) as never);
      expect("error" in set("cap", { maxRunningGroups: 5 })).toBe(false);
      expect(set("ttl", { orphanReclaimTtl: 30 })).toMatchObject({ result: { kind: "orchestration-settings-set", maxRunningGroups: 5 } });
      expect(readOrchestrationSettings(h.store)).toMatchObject({ maxRunningGroups: 5, orphanReclaim: { ttlDays: 30 } });
      const revision = orchestrationRevision(h.store);
      expect(set("empty", {})).toMatchObject({ error: { code: "no-op-command" } });
      expect(orchestrationRevision(h.store)).toBe(revision);
    } finally { await h.dispose(); }
  });
});

describe("#670 review S2: one deleter at a time", () => {
  // Mutation: serializeGc runs the action at once -> the second starts before the first ends -> red.
  it("artifact and orphan reclaim share one serial chain; a failure does not break it", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]);
    try {
      const service = new WebControlService(h.deps);
      const events: string[] = [];
      let release!: () => void;
      const first = service.serializeGc(async () => { events.push("first:start"); await new Promise<void>((resolve) => { release = resolve; }); events.push("first:end"); throw new Error("boom"); });
      const second = service.serializeGc(async () => { events.push("second:start"); return 2; });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toEqual(["first:start"]);
      release();
      await expect(first).rejects.toThrow("boom");
      expect(await second).toBe(2);
      expect(events).toEqual(["first:start", "first:end", "second:start"]);
    } finally { await h.dispose(); }
  });
});
