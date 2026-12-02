import { describe, expect, it } from "vitest";
import { reviewAnswers } from "../../src/control/groupProblemAnswers.js";

/**
 * Tester #392 (human ruling: 「去掉那个必然失败的 requirement feedback 下一步」): `orca requirement feedback` refuses on a
 * confirmed group (`requirement-already-accepted`), so a review left to a person must offer steps that work there.
 */
describe("review answers after confirm (#392)", () => {
  it("a plan criterion is answered by a new requirement, accept or rerun -- never requirement feedback", () => {
    const answers = reviewAnswers("g", "not-fixable-by-work", [{ id: "AC1", by: "plan" }, { id: "AC2", by: "person" }]);
    // mutation: keep the old `orca requirement feedback` first step -> red
    expect(answers.some((command) => command.includes("requirement feedback"))).toBe(false);
    // #542 (spec 2026-12-02 edit-accepted-criterion-lite R1.4): the amend step sits after the new requirement.
    expect(answers).toEqual([
      "orca requirement open --idea '<the requirement, with the plan changed>'",
      "orca requirement amend-criterion g --ac AC1 --text '<corrected criterion>' --note '<why>' --as-person",
      "orca group review-accept g --note '<why accept as is>'",
      "orca group review-rerun g --note '<what to look at>'",
    ]);
  });

  it("no plan criterion, and the other reviews, keep their existing answers", () => {
    expect(reviewAnswers("g", "not-fixable-by-work", [{ id: "AC2", by: "person" }])).toEqual([
      "orca requirement amend-criterion g --ac AC2 --text '<corrected criterion>' --note '<why>' --as-person",
      "orca group review-accept g --note '<why accept as is>'", "orca group review-rerun g --note '<what to look at>'"]);
    expect(reviewAnswers("g", "failed", [])).toEqual([
      "orca group review-fix g --goal '<what to fix>'", "orca group review-rerun g --note '<what to look at>'",
      "orca group review-accept g --note '<why accept as is>'"]);
  });

  // Tester #502: a check conflict can sit beside a plan-level not-met; the plan step must not be hidden by it.
  it("a check conflict with a plan criterion still offers the new requirement beside fix and accept", () => {
    const answers = reviewAnswers("g", "check-conflict", [{ id: "AC12", by: "plan" }]);
    // mutation: put the plan step behind the not-fixable-by-work branch only -> no requirement open, red
    expect(answers).toContain("orca requirement open --idea '<the requirement, with the plan changed>'");
    expect(answers).toContain("orca group review-accept g --note '<why accept as is>'");
    expect(answers).toContain("orca group review-fix g --goal '<what to fix>'");
  });
});

/**
 * Tester #599: a check conflict whose only left criterion is a person's cannot be repaired by a change to files, so
 * `review-fix` is an exit that by definition does nothing -- it led the list anyway, and the three steps that do work
 * (answer the pre-existing failure, recheck it, rerun the review) were nowhere. The fix still appears when a plan criterion
 * is left (a new plan can answer a conflict, #502).
 */
describe("a person-only check conflict does not lead with review-fix (#599)", () => {
  it("drops review-fix and keeps accept and rerun, naming the last round", () => {
    const answers = reviewAnswers("g", "check-conflict", [{ id: "AC12", by: "person" }]);
    // mutation: remove the person-only branch -> review-fix is first again, red
    expect(answers.some((command) => command.includes("review-fix"))).toBe(false);
    expect(answers).toEqual([
      "orca requirement amend-criterion g --ac AC12 --text '<corrected criterion>' --note '<why>' --as-person",
      "orca group review-accept g --note '<why accept as is>'",
      "orca group review-rerun g --note '<what to look at>'",
    ]);
  });

  it("keeps review-fix when a person criterion sits beside a plan one (#502 unchanged)", () => {
    expect(reviewAnswers("g", "check-conflict", [{ id: "AC1", by: "plan" }, { id: "AC2", by: "person" }]))
      .toContain("orca group review-fix g --goal '<what to fix>'");
  });

  it("a failed review with no criterion keeps review-fix, and a work-repairable conflict is unaffected", () => {
    expect(reviewAnswers("g", "failed", [])[0]).toBe("orca group review-fix g --goal '<what to fix>'");
    expect(reviewAnswers("g", "check-conflict", [])[0]).toBe("orca group review-fix g --goal '<what to fix>'");
  });
});

/**
 * #542 criterion 3 (spec 2026-12-02 edit-accepted-criterion-lite §2.5, Revision 1 R1.4): the tester's run ended with
 * `AC1 (plan)` left and three next steps, none of which changed the criterion that was itself wrong. Every review shape that
 * leaves a criterion to the plan or a person now offers amending it; one with nothing left does not.
 */
describe("the amend-criterion step (#542)", () => {
  const AMEND = (id: string) => `orca requirement amend-criterion g --ac ${id} --text '<corrected criterion>' --note '<why>' --as-person`;
  // Mutation "remove the amend line" -> each of these is missing it, red.
  it("is offered for a plan criterion, a person criterion and a person-only check conflict", () => {
    expect(reviewAnswers("g", "not-fixable-by-work", [{ id: "AC1", by: "plan" }])).toContain(AMEND("AC1"));
    expect(reviewAnswers("g", "not-fixable-by-work", [{ id: "AC3", by: "person" }])[0]).toBe(AMEND("AC3"));
    expect(reviewAnswers("g", "check-conflict", [{ id: "AC12", by: "plan" }])).toContain(AMEND("AC12"));
    expect(reviewAnswers("g", "check-conflict", [{ id: "AC12", by: "person" }])[0]).toBe(AMEND("AC12"));
  });

  it("is not offered when no criterion is left to the plan or a person", () => {
    for (const why of ["failed", "check-conflict", "not-fixable-by-work", "test-change-only"]) {
      expect(reviewAnswers("g", why, []).some((command) => command.includes("amend-criterion"))).toBe(false);
    }
  });
});
