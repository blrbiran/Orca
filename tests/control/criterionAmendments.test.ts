import { describe, expect, it } from "vitest";
import { amendmentsOf, currentCriteria } from "../../src/control/criterionAmendments.js";
import type { CriterionAmendment } from "../../src/control/requirementRecords.js";

/**
 * #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.3-§2.4, Revision 1 R1.7): the accepted criteria never change; a
 * person's amendments, applied in order, give the text the review judges against. A broken chain must never be applied
 * silently -- a review judged against a text nobody wrote would be a verdict on the wrong bar -- so it fails closed.
 */
const ACCEPTED = [{ id: "AC1", text: "rb-json runs after rb-report" }, { id: "AC2", text: "b.txt says world" }];
const entry = (n: number, from: string, text: string, ac = "AC1"): CriterionAmendment =>
  ({ n, ac, from, text, note: `why ${n}`, by: "user:owner", at: "2026-12-02T00:00:00.000Z", afterRound: n });

describe("the current criteria after amendments (#542)", () => {
  it("applies amendments in order; each names the accepted text and the latest amendment", () => {
    const chain = [entry(1, ACCEPTED[0]!.text, "rb-json stays parallel"), entry(2, "rb-json stays parallel", "rb-json stays parallel in its own file")];
    expect(currentCriteria(ACCEPTED, chain)).toEqual([
      { id: "AC1", text: "rb-json stays parallel in its own file", amended: { from: ACCEPTED[0]!.text, n: 2, by: "user:owner", note: "why 2" } },
      { id: "AC2", text: "b.txt says world" },
    ]);
    expect(currentCriteria(ACCEPTED, [])).toEqual(ACCEPTED);
  });

  // A2. Mutation "drop the chain check in currentCriteria" -> each of these applies silently, red.
  it("fails closed on a broken from, an unknown id or a gap in n", () => {
    const broken = [entry(1, ACCEPTED[0]!.text, "x"), entry(2, "not what entry 1 left", "y")];
    expect(() => currentCriteria(ACCEPTED, broken)).toThrow("requirement-criterion-amendments-invalid:2");
    expect(() => currentCriteria(ACCEPTED, [entry(1, "z", "y", "AC9")])).toThrow("requirement-criterion-amendments-invalid:1");
    expect(() => currentCriteria(ACCEPTED, [entry(2, ACCEPTED[0]!.text, "y")])).toThrow("requirement-criterion-amendments-invalid:1");
  });

  it("reads none from a block without the field, and refuses a stored shape it cannot read", () => {
    expect(amendmentsOf({ requirement: {} })).toEqual([]);
    expect(() => amendmentsOf({ requirement: { criterionAmendments: [{ n: 1 }] } })).toThrow("requirement-criterion-amendments-invalid:shape");
  });
});
