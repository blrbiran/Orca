import { describe, expect, it } from "vitest";
import { classifyClarifyOutput } from "../../src/control/requirementClarify.js";
import { renderRequirementDocument } from "../../src/control/requirementDocument.js";
import { newRound } from "../../src/control/requirementRecords.js";
import type { RoundBody } from "../../src/control/requirementSchemas.js";
import { ROUND_ONE, ROUND_TWO } from "./fixtures/requirementOutputs.js";

/**
 * Tester #548 §6 (design 2026-12-01-delivery-order-at-consensus-design.md): the requirement document -- what the split is
 * shown, what `requirement show` and the accept view print, and what is frozen into the repository -- states the order
 * of the latest round with a result, after the acceptance criteria. `null` says no order was stated; a round written
 * before clarify v5 (the key absent) renders no section, so those documents keep their bytes (the golden in
 * requirementDocument.test.ts is built from such rounds).
 */
const id = "0123456789abcdef0123456789abcdef";
const context = (roundNo: number) => ({ roundNo, requirementId: id, earlierQuestionIds: roundNo === 1 ? [] : ["R1.Q1", "R1.Q2"], deliveryOrder: true as const });
const SERIAL = { units: [{ key: "model", name: "the model", after: [] }, { key: "cli", name: "the CLI", after: ["model"] }], independent: [] };
const PARALLEL = { units: [{ key: "model", name: "the model", after: [] }, { key: "cli", name: "the CLI", after: [] }], independent: [["model", "cli"]] };
function rounds(one: unknown, two: unknown): RoundBody[] {
  const first = classifyClarifyOutput({ ...ROUND_ONE, deliveryOrder: one }, context(1));
  const second = classifyClarifyOutput({ ...ROUND_TWO, deliveryOrder: two }, context(2));
  if (!first.ok || !second.ok) throw new Error("fixture outputs must classify");
  return [
    { ...newRound(1), state: "answered", result: first.result, answers: [], glossaryDecisions: [], adrDecisions: [] },
    { ...newRound(2), state: "answered", result: second.result, answers: [], glossaryDecisions: [], adrDecisions: [] },
  ];
}
const requirement = { requirementId: id, repoId: "repo", slug: "markdown-export", contentLanguage: "en" as const, createdOn: "2026-10-02",
  consensus: { roundNo: 2, at: "2026-10-02T08:06:00.000Z", openBranches: [], openQuestions: [] } };
const render = (rs: RoundBody[], language: "en" | "zh" = "en") => renderRequirementDocument({ groupId: "r", requirement: { ...requirement, contentLanguage: language }, rounds: rs, acceptedSplit: null });
const criteriaThenGlossary = (text: string) => text.slice(text.indexOf("## Acceptance criteria"), text.indexOf("## Glossary"));

describe("the Delivery order section (#548 criterion 5)", () => {
  // Mutation "render from the first round that has an order" -> round 1's `after U1` is rendered instead, red.
  it("renders the latest round's order after the criteria: one line per unit, then the parallel groups", () => {
    expect(criteriaThenGlossary(render(rounds(SERIAL, PARALLEL)))).toBe([
      "## Acceptance criteria", "", "- AC1: An exported note opens as CommonMark.", "- AC2: Images in the note are links in the file.", "",
      "## Delivery order", "", "- U1: the model", "- U2: the CLI", "- in parallel: U1, U2", "", "",
    ].join("\n"));
    expect(criteriaThenGlossary(render(rounds(PARALLEL, SERIAL)))).toContain("## Delivery order\n\n- U1: the model\n- U2: the CLI — after U1\n\n");
  });

  it("null renders the no-order line, in the content language", () => {
    expect(render(rounds(SERIAL, null))).toContain("## Delivery order\n\n(no stated order: the split may order the work freely)\n\n## Glossary");
    const zh = render(rounds(SERIAL, null), "zh");
    expect(zh).toContain("## 交付顺序\n\n（未声明交付顺序：拆分可以自由安排工作的先后）\n\n## 术语");
    expect(render(rounds(SERIAL, PARALLEL), "zh")).toContain("## 交付顺序\n\n- U1: the model\n- U2: the CLI\n- 并行：U1, U2\n");
    expect(render(rounds(PARALLEL, SERIAL), "zh")).toContain("- U2: the CLI — 在 U1 之后\n");
  });

  // Mutation "an absent key renders the null line" -> the v4 round's document gains a section, red.
  it("a round without the key (written before v5) renders no section", () => {
    const old = rounds(SERIAL, PARALLEL).map((round) => { const { deliveryOrder: _drop, ...result } = round.result!; return { ...round, result }; });
    expect(render(old)).not.toContain("Delivery order");
  });
});
