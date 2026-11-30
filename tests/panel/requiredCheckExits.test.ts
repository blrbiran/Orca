import { describe, expect, it } from "vitest";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";

/**
 * Tester #605: a task whose run a required check ended showed a cause and no next step, while every other blocked cause
 * names one. The two exits exist (`orca task retry`, `orca task accept-attempt`); the card has to name them.
 *
 * The real shape is what the driver writes: blockRun moves the RUN to blocked and leaves the work item `running`
 * (executionDriver.ts blockRun; controlViews.ts's work-item view notes it). A criterion that set the work to blocked would
 * walk a state that never happens.
 */
const blockedByCheck = (h: Awaited<ReturnType<typeof webFixture>>, options: { active: boolean; outcome: string; state: string }) => {
  const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
  h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify({ ...work, currentRunId: "rc" }));
  h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rc','g','a',1,?,?)").run(options.active ? 1 : 0,
    JSON.stringify({ state: options.state, phase: "work", failureCode: null, drive: { blockedAt: "C", outcome: options.outcome,
      failureCause: { cause: "required-check-failed", phase: "verify", retries: 0, detail: null } } }));
};

describe("the card names the exits of a required check that ended a run (#605)", () => {
  // A settled failure is the one accept-attempt takes, so both exits are real there.
  it("names the retry and accept-attempt for a settled failed run", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      blockedByCheck(h, { active: false, outcome: "failed", state: "settled-failed" });
      // mutation: drop the required-check-failed branch -> next and alternatives are absent, red
      expect(readGroupSummary(h.store, "g").card!.firstFailure).toEqual({ taskId: "a", cause: "required-check-failed",
        next: "orca task retry g a", alternatives: ["orca task accept-attempt g a --run rc --note '<why its last attempt is acceptable>'"] });
    } finally { await h.dispose(); }
  });

  // A blocked-but-live run (blocked at C, not yet settled) refuses accept-attempt (`accept-attempt-run-not-settled`), so
  // only the retry is offered -- and it offers what does move the run, group close-run.
  it("offers no accept-attempt for a run that is still live", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      blockedByCheck(h, { active: true, outcome: "failed", state: "blocked" });
      const failure = readGroupSummary(h.store, "g").card!.firstFailure!;
      expect(failure.next).toBe("orca task retry g a");
      expect(failure).not.toHaveProperty("alternatives");
    } finally { await h.dispose(); }
  });
});