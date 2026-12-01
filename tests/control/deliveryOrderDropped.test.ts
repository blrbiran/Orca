import { describe, expect, it } from "vitest";
import { readRound, writeRound } from "../../src/control/requirementRecords.js";
import type { DeliveryOrder, RoundBody } from "../../src/control/requirementSchemas.js";
import { requirementSummaryOf } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";

/**
 * Tester #548 §6 (Rule 12): when the latest chain round with a result states no order (`null`) and an earlier chain round
 * stated one, the summary says so (`deliveryOrderDropped`, chain positions), and `requirement show` / `group brief` print
 * it (tests/commands/deliveryOrderReads.test.ts). Only the chain counts: a superseded round's order is not in force.
 */
const ORDER: DeliveryOrder = { units: [{ id: "U1", name: "model", after: [] }, { id: "U2", name: "cli", after: ["U1"] }], independent: [] };
type Harness = Awaited<ReturnType<typeof requirementHarness>>;
/** Rounds 1..n copied from the seeded round 1, each with the order given (and `revises` where given). */
const seed = (x: Harness, rows: Array<{ order: DeliveryOrder | null; revises?: number }>) => {
  const first = readRound(x.store, "r", 1);
  rows.forEach((row, i) => {
    const round: RoundBody = { ...first, roundNo: i + 1, result: { ...first.result!, deliveryOrder: row.order }, ...(row.revises === undefined ? {} : { revises: row.revises }) };
    writeRound(x.store, "r", round);
  });
};

describe("the summary names a dropped order (#548 criterion 15)", () => {
  // Mutation "scan all rounds instead of the chain" -> the superseded round 2's order counts, the third case is red.
  it("present for chain object -> null; absent when the latest states one, or only a superseded round did", async () => {
    const x = await requirementHarness({ answers: [], startAt: "split" });
    try {
      seed(x, [{ order: ORDER }, { order: null }]);
      expect(requirementSummaryOf(x.store, "r").deliveryOrderDropped).toEqual({ stated: 1, latest: 2 });
      seed(x, [{ order: null }, { order: ORDER }]);
      expect(requirementSummaryOf(x.store, "r")).not.toHaveProperty("deliveryOrderDropped");
      // Chain [1, 3]: round 3 revises round 2, whose order is superseded.
      seed(x, [{ order: null }, { order: ORDER }, { order: null, revises: 2 }]);
      expect(requirementSummaryOf(x.store, "r")).not.toHaveProperty("deliveryOrderDropped");
    } finally { await x.dispose(); }
  });
});
