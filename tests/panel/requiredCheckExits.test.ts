import { describe, expect, it } from "vitest";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";

/**
 * Tester #605: a task blocked by `required-check-failed` showed a cause and no next step, while every other blocked cause
 * gets one (controlViews.ts firstFailure). The two exits exist (`orca task retry`, `orca task accept-attempt`); the card
 * has to name them, with the command that failed, or a person has to find them in `orca help task`.
 */
describe("the card's first failure names the exits of a blocked required check (#605)", () => {
  it("names the failing command and both exits for required-check-failed", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify({ ...work, status: "blocked", currentRunId: "rc" }));
      const run = JSON.stringify({ state: "blocked", failureCode: null, drive: { blockedAt: "C", outcome: "failed",
        failureCause: { cause: "required-check-failed", phase: "verify", retries: 0, detail: null },
        lastFailure: { rejectCategory: "required-check-failed", failingCommand: "npm test" } } });
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rc','g','a',1,1,?)").run(run);
      // mutation: drop the required-check-failed branch -> `next` and `failedCommand` are absent, red
      expect(readGroupSummary(h.store, "g").card!.firstFailure).toEqual({ taskId: "a", cause: "required-check-failed",
        next: "orca task retry g a", failedCommand: "npm test", alternatives: ["orca task accept-attempt g a --run rc --note '<why its last attempt is acceptable>'"] });
    } finally { await h.dispose(); }
  });

  // A verification rejection ccloop stated without a failing command (an older ccloop) still names the exits, but says no
  // command rather than inventing one.
  it("names the exits with no command when the record carries none", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify({ ...work, status: "blocked", currentRunId: "rc" }));
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rc','g','a',1,1,?)").run(
        JSON.stringify({ state: "blocked", failureCode: null, drive: { blockedAt: "C", outcome: "failed",
          failureCause: { cause: "required-check-failed", phase: "verify", retries: 0, detail: null },
          lastFailure: { rejectCategory: "required-check-failed", failingCommand: null } } }));
      const failure = readGroupSummary(h.store, "g").card!.firstFailure!;
      expect(failure.next).toBe("orca task retry g a");
      expect(failure).not.toHaveProperty("failedCommand");
    } finally { await h.dispose(); }
  });
});