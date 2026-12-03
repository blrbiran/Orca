// Tester #548 (design 2026-12-01-delivery-order-at-consensus-design.md §6): what the person reads. When the latest
// chain round states no order after an earlier chain round stated one, `requirement show` and `group brief` say the
// split will be free (Rule 12: a dropped order is never silent). A draft handed back for the order prints its reason with
// its meaning, and an exhausted one names `requirement revise` (no new exit).
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

type Requirement = Record<string, unknown>;
const showOf = async (requirement: Requirement, drafts: unknown[] = [], rounds: unknown[] = []) => {
  const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement }, rounds, drafts };
  return (await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir)).stdout;
};
const briefOf = async (requirement: Requirement) =>
  (await cli(["group", "brief", "g-alpha"], (await world({}, { "GET groups/g-alpha/brief": { status: 200, body: { groupId: "g-alpha", state: "clarifying", requirement } } })).dir)).stdout;
const base = { roundNo: 2, roundState: "awaiting-answers", openQuestions: 1, draftNo: null, draftState: null, reasonCode: null };
const DROPPED = "delivery order: round 1 stated one, round 2 (latest) states none — the split will be free; answer or revise if the order still holds";

describe("the dropped-order line (#548 criterion 15, CLI half)", () => {
  // Mutation "drop the line from brief" (or show) -> red.
  it("show and brief print it when the summary says the latest round dropped the order, and not otherwise", async () => {
    const dropped = { ...base, deliveryOrderDropped: { stated: 1, latest: 2 } };
    expect(await showOf(dropped)).toContain(DROPPED);
    expect(await briefOf(dropped)).toContain(DROPPED);
    expect(await showOf(base)).not.toContain("delivery order:");
    expect(await briefOf(base)).not.toContain("delivery order:");
  });
});

describe("a draft handed back for the order (#548 criterion 12, show half)", () => {
  // Ruling (human, 2026-12-03, session c9926f89, #515): an exhausted split offers recovery retry first, revise second.
  it("prints the reason with its meaning, and the exhausted draft names recovery retry, then requirement revise", async () => {
    const requirement = { ...base, roundNo: 1, roundState: "answered", openQuestions: 0, draftNo: 3, draftState: "failed", reasonCode: "split-validation-exhausted" };
    const draft = { draftNo: 3, state: "failed", autoRetry: 2, layers: null, reasons: ["delivery-order-missing:U1:U2"], output: null };
    const out = await showOf(requirement, [draft], [{ roundNo: 1, result: { questions: [{ id: "R1.Q1" }], glossary: [], adrs: [] } }]);
    expect(out).toContain("draft 3 failed: delivery-order-missing:U1:U2 -- the Delivery order section of the requirement document says `U2` comes after `U1`");
    expect(out).toContain("next: orca recovery retry --group g-alpha   (splits again; the model sees why it was handed back)");
    expect(out).toContain("  or: orca requirement revise g-alpha --round 1 --file <path>   (when the requirement itself must change); include every round id: answers:R1.Q1");
  });
});
