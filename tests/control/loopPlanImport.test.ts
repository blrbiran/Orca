import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { expandRecipe } from "../../src/control/loopPlans.js";
import { readArchivedPlan } from "../../src/control/queries.js";
import { webFixture } from "./fixtures/web.js";

/**
 * Loop plans spec §3.3 (criterion 6, import half; R12): a loop task's recipe is archived inside its plan entry, so
 * planHash -- which reaches the proposal, the snapshot and the confirm check -- covers it, and the stored contract is
 * exactly the recipe's expansion. A hand-written task's entry gains no key: its archive bytes and planHash stay what
 * they were.
 */
const LOOP = { goal: "write a", successCondition: "a exists", targetPaths: ["a"], checks: ["true"] };

describe("Web import of a loop task (spec §3.3, criterion 6)", () => {
  it("archives the recipe with the task, and the stored contract is the recipe's expansion", async () => {
    // Rewritten under human ruling H19 (2026-10-01) for loop plans v2.
    const h = await webFixture(undefined, [{ taskId: "a", labels: ["bug"], loop: LOOP }]);
    try {
      const task = readArchivedPlan(h.store, "g").plan.tasks[0]!;
      // Ruling: human approved necessary criteria changes this round (session 4389b15f, 2026-11-18: 「这一轮必要的判据都允许改。」)
      // Rewritten for loop plan v5 (spec 2026-12-02-test-outcomes-across-runners-and-flaky-design.md §8.C, V1-c), on the V1-c controller's instruction; no human ruling for this round.
      expect(task.loop).toEqual({ schema: "orca-loop-recipe-v1", planId: "bugfix", planVersion: 5, chosenBy: "labels",
        inputs: { ...LOOP, nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null } });
      const repoPath = JSON.parse(task.originalContractCanonicalJson).context.repoPath;
      expect(repoPath).toBe(join(h.root, "repo"));
      const again = expandRecipe("a", repoPath, task.loop!);
      expect(again.ok && again.canonicalJson).toBe(task.originalContractCanonicalJson);
    } finally { await h.dispose(); }
  });

  // Final review Important 1 (correcting controller ruling P7, which dropped the equality as a self-read): the equality
  // recomputes the hash from the archived plan, recipe included, and compares it with the stored planHash -- it is what
  // ties planHash to these bytes; the inequality alone holds for a planHash computed over anything else.
  it("puts the recipe under planHash: the same plan without it hashes differently", async () => {
    const h = await webFixture(undefined, [{ taskId: "a", loop: LOOP }]);
    try {
      const archived = readArchivedPlan(h.store, "g");
      expect(sha256Canonical(archived.plan)).toBe(archived.planHash);
      const withoutRecipe = { ...archived.plan, tasks: archived.plan.tasks.map(({ loop: _loop, ...task }) => task) };
      expect(sha256Canonical(withoutRecipe)).not.toBe(archived.planHash);
    } finally { await h.dispose(); }
  });

  it("gives a hand-written task's archived entry no loop key", async () => {
    const h = await webFixture(undefined, [{ taskId: "a" }]);
    try { expect(Object.keys(readArchivedPlan(h.store, "g").plan.tasks[0]!)).not.toContain("loop"); }
    finally { await h.dispose(); }
  });
});
