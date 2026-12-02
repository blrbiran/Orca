/**
 * Tester #560 §2.6: the daily record prune's switch is the orchestration setting `recordPrune` -- absent is off (spec Revision 2), a
 * person's `orca orchestration set --record-prune on|off` stores true|false, and a later set that omits it keeps what was stored (the
 * criteriaReview pattern). Rule 17: a temp store.
 */
import { describe, expect, it } from "vitest";
import { orchestrationRevision, readOrchestrationSettings } from "../../src/control/orchestration.js";
import { WebControlService } from "../../src/control/webService.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";

describe("the recordPrune orchestration setting", () => {
  it("is absent (off) until set; off is stored; an omitted value keeps it", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]);
    try {
      const service = new WebControlService(h.deps);
      const set = (id: string, payload: Record<string, unknown>) => service.setOrchestrationSettings(h.rawCommand(id, orchestrationRevision(h.store), "set-orchestration-settings", { kind: "orchestration" }, payload) as never);
      expect(readOrchestrationSettings(h.store).recordPrune).toBeUndefined();
      expect("error" in set("off", { maxRunningGroups: 3, recordPrune: false })).toBe(false);
      expect(readOrchestrationSettings(h.store).recordPrune).toBe(false);
      expect("error" in set("cap", { maxRunningGroups: 4 })).toBe(false);
      expect(readOrchestrationSettings(h.store)).toMatchObject({ maxRunningGroups: 4, recordPrune: false });
      expect("error" in set("on", { maxRunningGroups: 4, recordPrune: true })).toBe(false);
      expect(readOrchestrationSettings(h.store).recordPrune).toBe(true);
    } finally { await h.dispose(); }
  });
});
