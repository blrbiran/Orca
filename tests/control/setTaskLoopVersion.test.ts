import { describe, expect, it } from "vitest";
import { expandRecipe } from "../../src/control/loopPlans.js";
import { readArchivedPlan } from "../../src/control/queries.js";
import { writeCanonicalRecord } from "../../src/control/snapshot.js";
import { effectivePlanTask, writeTaskAmendment } from "../../src/control/taskAmendments.js";
import { WebControlService } from "../../src/control/webService.js";
import { change, loop, workBody, writeWork, type Fixture } from "./fixtures/taskLoop.js";
import { webFixture } from "./fixtures/web.js";

/**
 * Ledger W7 ruling (2026-10-01): a set-task-loop naming the task's current plan with its current inputs keeps the
 * task's plan version -- only a change of plan or inputs expands at the current version. Otherwise, once v2 exists, a
 * budget-only change would silently re-expand a v1 task as v2, change its contract and mark it "changed". (The
 * one-click estimate suggestion this also protected left with the estimate step, spec 2026-12-21 D1.)
 */
const fixture = () => webFixture(undefined, [{ taskId: "a", loop: loop("a") }, { taskId: "c" }]);

/** Gives task a a v1 recipe, as a set-task-loop before v2 existed would have left it (the record set-task-loop writes). */
function makeV1(h: Fixture): void {
  const archived = readArchivedPlan(h.store, "g").plan.tasks.find((task) => task.taskId === "a")!;
  const repoPath = JSON.parse(archived.originalContractCanonicalJson).context.repoPath;
  const recipe = { ...archived.loop!, planVersion: 1, chosenBy: "explicit" as const };
  const expanded = expandRecipe("a", repoPath, recipe);
  if (!expanded.ok) throw new Error(expanded.reason);
  writeCanonicalRecord(h.store, "g", expanded.hash, expanded.canonicalJson);
  const amendmentHash = writeTaskAmendment(h.store, "g", { schema: "orca-task-amendment-v1", groupId: "g", taskId: "a", loopVersion: 1,
    previousContractHash: archived.originalContractHash, recipe, originalContractHash: expanded.hash, originalContractCanonicalJson: expanded.canonicalJson });
  writeWork(h, "a", { amendmentHash, loopVersion: 1, originalContractHash: expanded.hash, contract: { contentAddressedHash: expanded.hash } });
}
const effective = (h: Fixture) => effectivePlanTask(h.store, "g", readArchivedPlan(h.store, "g").plan.tasks.find((task) => task.taskId === "a")!, workBody(h, "a"));

describe("set-task-loop keeps the task's plan version unless the plan or its inputs change (W7)", () => {
  it("a budget-only change keeps a v1 task at v1, with the same contract bytes, and does not mark it changed", async () => {
    const h = await fixture();
    try {
      makeV1(h);
      const before = effective(h);
      expect(await new WebControlService(h.deps).setTaskLoop(change(h, "a", { base: 1, tokens: 2_000_000 }))).toMatchObject({ result: { kind: "task-loop-set", loopVersion: 2 } });
      const after = effective(h);
      expect(after.loop!.planVersion).toBe(1);
      expect(after.originalContractCanonicalJson).toBe(before.originalContractCanonicalJson);
      expect(workBody(h, "a").planChanged).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("an input change moves a v1 task to the current version", async () => {
    const h = await fixture();
    try {
      makeV1(h);
      expect(await new WebControlService(h.deps).setTaskLoop(change(h, "a", { base: 1, inputs: { goal: "write a, changed" } }))).toMatchObject({ result: { kind: "task-loop-set" } });
      // Ruling: human approved necessary criteria changes this round (session 4389b15f, 2026-11-18: 「这一轮必要的判据都允许改。」)
      // Rewritten for loop plan v5 (spec 2026-12-02-test-outcomes-across-runners-and-flaky-design.md §8.C, V1-c), on the V1-c controller's instruction; no human ruling for this round.
      // Version 6 (spec 2026-12-24-retire-preexisting-failure-question; the person, 2026-12-24: 「批准改写所有必要的判据」).
      expect(effective(h).loop!.planVersion).toBe(6);
      expect(workBody(h, "a").planChanged).toBe(true);
    } finally { await h.dispose(); }
  });
});
