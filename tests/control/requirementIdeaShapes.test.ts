import { describe, expect, it } from "vitest";
import { readDraft, readRequirementGroup, saveRequirementGroup } from "../../src/control/requirementRecords.js";
import { readRequirementView, requirementSummaryOf } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE, ROUND_TWO, VALID_SPLIT } from "./fixtures/requirementOutputs.js";

const IDEA = "Exports `evaluateAging(issues, { now, staleAfterDays })`, `staleIds(issues, { now, staleAfterDays })` and `oldestFirst(issues, { now })`.";
async function review(statement: string) {
  const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split",
    consensus: { statement, acceptanceCriteria: [{ id: "AC1", text: "Return counts." }, { id: "AC2", text: "Return IDs in sorted order." }] } });
  x.store.transaction(() => {
    const group = readRequirementGroup(x.store, "r");
    group.requirement.idea = IDEA;
    saveRequirementGroup(x.store, group);
  });
  await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
  return x;
}

type Harness = Awaited<ReturnType<typeof review>>;
const accept = (x: Harness, extra = {}) => x.service.acceptRequirementDraft(x.command("requirement-draft-accept", {
  draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash, ...extra,
}));
const block = (x: Harness) => x.store.db.prepare("SELECT body FROM groups WHERE id='r'").get()?.body;

describe("idea signature changes at accept (#640)", () => {
  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("refuses an explicit positional change before freezing, and keeps the override with the accepted draft only", async () => {
    const x = await review("`export function staleIds(issues, now, staleAfterDays)`.");
    try {
      const before = block(x);
      expect(await accept(x)).toMatchObject({ error: { code: "requirement-idea-shapes-changed", message: "requirement-idea-shapes-changed:staleIds" } });
      expect(block(x)).toBe(before);
      expect(readDraft(x.store, "r", 1).state).toBe("awaiting-review");
      expect(readRequirementView(x.store, "epoch", "r").requirement.ideaShapes).toContainEqual(expect.objectContaining({ kind: "changed", key: "staleIds" }));
      expect(await accept(x, { despiteIdeaChanges: true })).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      const accepted = readRequirementView(x.store, "epoch", "r").requirement;
      expect(accepted.ideaShapes).toBeUndefined();
      expect(accepted.acceptedIdeaShapes).toMatchObject({ draftNo: 1, acceptedBy: "human", acceptedAt: expect.any(String), entries: [{ kind: "changed", key: "staleIds" }] });
      expect(x.service.requirementResplit(x.command("requirement-resplit", { newGroupId: "fresh", feedback: "Split work differently." }))).toMatchObject({ result: { kind: "requirement-resplit" } });
      expect(readRequirementGroup(x.store, "fresh").requirement).not.toHaveProperty("acceptedIdeaShapes");
      expect(readRequirementGroup(x.store, "r").requirement).toHaveProperty("acceptedIdeaShapes");
    } finally { await x.dispose(); }
  });

  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("can revise the answered round before a closing round and accept the corrected split", async () => {
    const corrected = "Keep `staleIds(issues, { now, staleAfterDays })`.";
    const x = await requirementHarness({ answers: [
      { purpose: "clarify", output: { ...ROUND_ONE, frontierEmpty: true } },
      { purpose: "clarify", output: { ...ROUND_TWO, statement: "Export `function staleIds(issues, now, days)`." } },
      { purpose: "split", output: VALID_SPLIT },
      { purpose: "clarify", output: (prompt: string) => {
        expect(prompt).toContain(corrected);
        return { ...ROUND_TWO, statement: corrected };
      } },
      { purpose: "split", output: VALID_SPLIT },
    ] });
    try {
      x.store.transaction(() => {
        const group = readRequirementGroup(x.store, "r");
        group.requirement.idea = IDEA;
        saveRequirementGroup(x.store, group);
      });
      await x.until(() => x.round(1).state === "awaiting-answers");
      const first = x.round(1).result!;
      const answers = (text: string) => ({
        roundNo: 1,
        answers: first.questions.map(({ id }, index) => index === 0 ? { id, kind: "text", text } : { id, kind: "recommended" }),
        glossaryDecisions: first.glossary.map(({ id }) => ({ id, accept: true })),
        adrDecisions: first.adrs.map(({ id }) => ({ id, accept: false })),
      });
      expect(x.service.answerRequirement(x.command("requirement-answer", { ...answers("CommonMark please."), finish: true }))).toMatchObject({ result: { closingRoundNo: 2 } });
      const finish = async (roundNo: number) => {
        await x.until(() => x.round(roundNo).state === "awaiting-answers");
        expect(x.service.answerRequirement(x.command("requirement-answer", { roundNo, answers: [], glossaryDecisions: [], adrDecisions: [], finish: true })))
          .toMatchObject({ result: { finished: true } });
      };
      await finish(2);
      await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
      expect(await accept(x)).toMatchObject({ error: { code: "requirement-idea-shapes-changed" } });
      expect(x.service.requirementRevise(x.command("requirement-revise", answers(corrected)))).toMatchObject({ result: { revises: 1, closingRoundNo: 4, consensusWithdrawn: true } });
      await finish(4);
      await x.until(() => readDraft(x.store, "r", 2).state === "awaiting-review");
      expect(await accept(x, { draftNo: 2, draftHash: readDraft(x.store, "r", 2).draftHash })).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      expect(readDraft(x.store, "r", 1)).toMatchObject({ state: "rejected", reasonCode: "requirement-revised" });
    } finally { await x.dispose(); }
  });

  it("warns on the original prose-only drift and allows acceptance", async () => {
    const x = await review("`evaluateAging` returns counts. `staleIds` returns stale IDs. `oldestFirst` sorts IDs.");
    try {
      expect(requirementSummaryOf(x.store, "r").ideaShapes?.map(({ kind, key }) => [kind, key])).toEqual([
        ["unstated", "evaluateAging"], ["unstated", "staleIds"], ["unstated", "oldestFirst"],
      ]);
      expect(await accept(x)).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      expect(requirementSummaryOf(x.store, "r")).not.toHaveProperty("ideaShapes");
      expect(readRequirementGroup(x.store, "r").requirement).not.toHaveProperty("acceptedIdeaShapes");
    } finally { await x.dispose(); }
  });
});
