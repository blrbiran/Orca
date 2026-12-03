// #548/#501: a requirement whose latest round states no Delivery order freezes a document that says
// `(no stated order: the split may order the work freely)`, and `requirement accept` said nothing of it -- a person who
// wrote layers in the goal text read the split's order nowhere. The accept result now carries `noStatedDeliveryOrder`
// exactly when the document says so (null), and leaves it out for a stated order and for a round older than the section
// (absent), so those results keep their bytes; the CLI prints one line from it (requirementAcceptLimit.test.ts).
import { describe, expect, it } from "vitest";
import { readCanonicalRecord } from "../../src/control/snapshot.js";
import { readDraft, readRequirementGroup, readRounds, writeRound } from "../../src/control/requirementRecords.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

const STATED = { units: [{ id: "U1", name: "the export", after: [] }], independent: [] };

async function acceptWith(order: "absent" | null | typeof STATED) {
  const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split" });
  try {
    await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
    // Written once the draft awaits review: the split is validated against a stated order, and only accept is under test.
    if (order !== "absent") {
      const round = readRounds(x.store, "r")[0]!;
      writeRound(x.store, "r", { ...round, result: { ...round.result!, deliveryOrder: order } });
    }
    const done = await x.service.acceptRequirementDraft(x.command("requirement-draft-accept", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash! }));
    if ("error" in done) throw new Error(JSON.stringify(done));
    const document = readRequirementGroup(x.store, "r").requirement.document!;
    return { result: (done as { result: Record<string, unknown> }).result, text: JSON.parse(readCanonicalRecord(x.store, document.recordHash)).text as string };
  } finally { await x.dispose(); }
}

describe("requirement accept says when the requirement stated no Delivery order (#548/#501)", () => {
  it("carries noStatedDeliveryOrder when the frozen document says no order was stated", async () => {
    const { result, text } = await acceptWith(null);
    expect(text).toContain("(no stated order: the split may order the work freely)");
    // mutation: drop the field from the accept result -> undefined, red
    expect(result).toMatchObject({ kind: "requirement-draft-accepted", noStatedDeliveryOrder: true });
  });

  it("leaves it out for a stated order, and for a round older than the Delivery order section", async () => {
    for (const order of [STATED, "absent"] as const) {
      const { result, text } = await acceptWith(order);
      expect(text).not.toContain("(no stated order");
      // mutation: set the field whenever the latest result's order is not a stated one (`!== object`) -> absent sets it, red
      expect(result, String(order)).not.toHaveProperty("noStatedDeliveryOrder");
    }
  });
});
