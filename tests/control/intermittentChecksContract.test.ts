/**
 * Test outcomes spec 2026-12-02-test-outcomes-across-runners-and-flaky-design.md §8.C (V1-c): loop plan version 5 sets
 * the contract's `verification.intermittentChecks: "rerun-v1"`, which ccloop (pinned at bce944a or later) reads as "re-run
 * a red required check whole and judge it by ccloop/test-outcomes". It is a plan version, not a default, because an
 * archived recipe must keep re-expanding to the bytes it was stored with (loop plans spec §2.2; loopRecipeCheck.ts):
 * turning the field on for v4 would make every archived v4 task fail its projection check.
 * The pinned ccloop's acceptance of the field is proven by tests/control/intermittentChecksE2E.test.ts.
 */
import { describe, expect, it } from "vitest";
import { expandLoopPlan, expandRecipe, intermittentChecks, LOOP_PLAN_IDS, LOOP_RECIPE_SCHEMA, type LoopInputs } from "../../src/control/loopPlans.js";
import { taskContractSchema } from "../../src/scheduler/planFile.js";

const inputs: LoopInputs = {
  goal: "add the export button", successCondition: "the export test passes",
  targetPaths: ["src/export.ts", "tests/export.test.ts"], checks: ["npm test"],
  nonGoals: [], relevantDocs: [], protectedPaths: ["src/vendor/**"], maxFilesTouched: null,
};

describe("loop plan version 5 opts every new loop contract into intermittent checks (§8.C)", () => {
  it.each([...LOOP_PLAN_IDS])("%s: the current contract carries the field and the strict contract schema keeps it", (planId) => {
    // Investigate writes exactly one report file (its refusal investigate-target otherwise).
    const expanded = expandLoopPlan("t1", "/r", planId, planId === "investigate" ? { ...inputs, targetPaths: ["report.md"] } : inputs);
    if (!expanded.ok) throw new Error(expanded.reason);
    expect(expanded.recipe.planVersion).toBe(6);
    // mutation: drop the emit in expandRecipe -> no field -> red
    expect((expanded.contract as { verification: Record<string, unknown> }).verification.intermittentChecks).toBe("rerun-v1");
    // mutation: drop the field from planFile.ts's verification schema -> the strict parse refuses the contract -> red
    expect(taskContractSchema.parse(JSON.parse(expanded.canonicalJson)).verification.intermittentChecks).toBe("rerun-v1");
  });

  it("only versions from 5 on set it", () => {
    expect([1, 2, 3, 4, 5, 6].map(intermittentChecks)).toEqual([false, false, false, false, true, true]);
  });

  it("a version-4 recipe re-expands to its old bytes", () => {
    // Golden hashes computed on c27e94fd (before plan version 5 existed) by expanding exactly these recipes with `tsx`
    // (expandRecipe("t1", "/r", recipe).hash). mutation: gate the field at version 4 -> the hashes move -> red.
    for (const [planId, hash] of [
      ["standard", "1b63799dc6e5041a90e781c18562ae286ee5418ba7ad8b26292268c77ce22df9"],
      ["bugfix", "dbf674d64e22210e6847e7a15af68419fc9e6ce24dd6e53bf23ced87966a52e7"],
    ] as const) {
      const v4 = expandRecipe("t1", "/r", { schema: LOOP_RECIPE_SCHEMA, planId, planVersion: 4, chosenBy: "explicit", inputs });
      if (!v4.ok) throw new Error(v4.reason);
      expect([planId, v4.hash]).toEqual([planId, hash]);
      expect((v4.contract as { verification: Record<string, unknown> }).verification).not.toHaveProperty("intermittentChecks");
    }
  });
});
