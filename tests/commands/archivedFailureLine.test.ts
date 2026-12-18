import { describe, expect, it } from "vitest";
import { firstFailureLines } from "../../src/commands/domains/reads.js";

// Tester #726: an archived group's brief opened with `failure: budget-exhausted -- task T1`, read as a live failure.
// Mutation: label by blocked/other only -> "failure:", red.
describe("an archived group's first failure is history (#726)", () => {
  const card = { firstFailure: { taskId: "T1", cause: "budget-exhausted" } };
  it("is labelled last failure (archived); a live group's stays failure / problem", () => {
    expect(firstFailureLines({ state: "archived", card })[0]).toBe("last failure (archived): budget-exhausted — task T1");
    expect(firstFailureLines({ state: "running", card })[0]).toBe("failure: budget-exhausted — task T1");
    expect(firstFailureLines({ state: "blocked", card })[0]).toBe("problem: budget-exhausted — task T1");
  });
});
