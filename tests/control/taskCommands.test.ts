import { describe, expect, it } from "vitest";
import { z } from "zod";
import { replaceTaskCommands, taskCommandsOf } from "../../src/control/taskCommands.js";
import { taskCommandFields } from "../../src/control/webProtocol.js";
import { currentLoopPlanVersion, expandRecipe, LOOP_RECIPE_SCHEMA, SETUP_CONSTRAINT, SETUP_ONLY_PREPARES_CONSTRAINT, type LoopInputs, type LoopRecipe } from "../../src/control/loopPlans.js";
import { taskContractSchema } from "../../src/scheduler/planFile.js";

// Spec 2026-12-25 C1, C2 (tester #805, #807).
const inputs: LoopInputs = { goal: "Fix math", successCondition: "it adds", targetPaths: ["src/math.js"], checks: ["npm test"], nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null };
const recipe = (planId: LoopRecipe["planId"], over: Partial<LoopInputs> = {}, planVersion = currentLoopPlanVersion(planId)!): LoopRecipe =>
  ({ schema: LOOP_RECIPE_SCHEMA, planId, planVersion, chosenBy: "explicit", inputs: { ...inputs, ...over } });
const contractOf = (from: LoopRecipe) => {
  const expanded = expandRecipe("a", "/repo", from);
  if (!expanded.ok) throw new Error(expanded.reason);
  return taskContractSchema.parse(expanded.contract);
};

describe("replaceTaskCommands: what a correction changes in the contract", () => {
  it("a loop task: the new lists go through the recipe, so everything else is what the plan says for them", () => {
    const before = recipe("standard", { setup: ["npm ci"] }), contract = contractOf(before);
    const next = replaceTaskCommands("a", contract, before, { checks: ["npm test -- math"], setup: ["npm ci --ignore-scripts"] })!;
    expect(next.contract).toEqual(contractOf(recipe("standard", { checks: ["npm test -- math"], setup: ["npm ci --ignore-scripts"] })));
    // The view and the plan library read the recipe. mutation: return the old recipe -> red
    expect(next.recipe!.inputs).toMatchObject({ checks: ["npm test -- math"], setup: ["npm ci --ignore-scripts"] });
    expect(before.inputs.checks).toEqual(["npm test"]);
  });

  it("removing or adding setup takes its constraint with it, at the task's own plan version", () => {
    for (const [version, line] of [[5, SETUP_CONSTRAINT], [6, SETUP_ONLY_PREPARES_CONSTRAINT]] as const) {
      const without = recipe("standard", {}, version), withSetup = recipe("standard", { setup: ["npm ci"] }, version);
      // mutation: edit setupCommands without re-expanding -> the constraint is missing, red
      const added = replaceTaskCommands("a", contractOf(without), without, { setup: ["npm ci"] })!;
      expect(added.contract.context.constraints).toContain(line);
      const removed = replaceTaskCommands("a", contractOf(withSetup), withSetup, { setup: [] })!;
      expect(removed.contract).toEqual(contractOf(without));
      expect(removed.recipe!.inputs).not.toHaveProperty("setup");
    }
  });

  it("a document plan keeps its own checks, and paths an earlier retry added stay", () => {
    const investigate = recipe("investigate", { targetPaths: ["docs/a.md"] }), contract = contractOf(investigate);
    contract.context.targetPaths.push("docs/b.md");
    contract.safetyPolicy.allowlistPaths.push("docs/b.md");
    const next = replaceTaskCommands("a", contract, investigate, { checks: ["test -s docs/a.md"] })!.contract;
    // mutation: write the list straight into requiredChecks -> the plan's document check is gone, red
    expect(next.verification.requiredChecks).toHaveLength(2);
    expect(next.verification.requiredChecks[0]).toBe(contract.verification.requiredChecks[0]);
    // mutation: drop the carry-over -> red
    expect(next.context.targetPaths).toEqual(["docs/a.md", "docs/b.md"]);
    expect(next.safetyPolicy.allowlistPaths).toEqual(contract.safetyPolicy.allowlistPaths);
  });

  it("a hand-written contract: its checks move in both lists, and a build command that was never a check stays", () => {
    const contract = contractOf(recipe("standard"));
    contract.context.buildTestCommands = ["npm run build", "npm test"];
    const next = replaceTaskCommands("a", contract, undefined, { checks: ["npm test -- math"], setup: ["npm ci"] })!;
    expect(next.recipe).toBeUndefined();
    expect(next.contract.verification.requiredChecks).toEqual(["npm test -- math"]);
    expect(next.contract.context.buildTestCommands).toEqual(["npm run build", "npm test -- math"]);
    expect(next.contract.context.setupCommands).toEqual(["npm ci"]);
    expect(replaceTaskCommands("a", next.contract, undefined, { setup: [] })!.contract.context).not.toHaveProperty("setupCommands");
  });

  it("the same lists change nothing", () => {
    const before = recipe("standard", { setup: ["npm ci"] });
    // mutation: drop the comparison -> not null, red
    expect(replaceTaskCommands("a", contractOf(before), before, { checks: ["npm test"], setup: ["npm ci"] })).toBeNull();
  });
});

describe("the two payload fields", () => {
  const schema = z.object(taskCommandFields).strict();
  it("takes whole lists: checks may not be empty, setup may", () => {
    expect(schema.safeParse({ checks: ["a"], setup: [] }).success).toBe(true);
    for (const wrong of [{ checks: [] }, { checks: [" "] }, { setup: ["a\nb"] }]) expect(schema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
  });
  it("is no correction at all when neither list is given", () => {
    expect(taskCommandsOf({})).toBeNull();
    expect(taskCommandsOf({ setup: [] })).toEqual({ setup: [] });
  });
});
