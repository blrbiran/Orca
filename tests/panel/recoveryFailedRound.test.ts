// Tester #604 (remainder): a clarification round whose calls all failed ends `failed` with no draft and no blocked run.
// `orca status` sends the person to recovery, but `recovery list` named nothing for it. It now lists the round with the
// command that re-drafts it in place.
import { describe, expect, it } from "vitest";
import { readControlRecovery } from "../../src/panel/controlViews.js";
import { requirementHarness } from "../control/fixtures/requirementHarness.js";
import { ROUND_ONE } from "../control/fixtures/requirementOutputs.js";
import { loadScaledMs } from "../helpers/loadScale.js";

describe("recovery list names a failed clarification round (#604)", () => {
  it("a round failed with no draft is listed with recovery retry --group; an answered round is not", async () => {
    const bad = { ...ROUND_ONE, questions: [], frontierEmpty: false };
    const x = await requirementHarness({ answers: [1, 2, 3].map(() => ({ purpose: "clarify" as const, output: bad })) });
    try {
      await x.until(() => x.round(1).state === "failed");
      // mutation: drop failedRoundRows from readControlRecovery -> no failedRounds, red here.
      expect(readControlRecovery(x.store, "e").failedRounds).toEqual([
        { groupId: "r", roundNo: 1, reason: "clarify-output-invalid", next: "orca recovery retry --group r" },
      ]);
    } finally { await x.dispose(); }
  }, loadScaledMs(60_000));

  it("a round awaiting answers is not listed", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      // mutation: list every requirement round regardless of its state -> a row here, red.
      expect(readControlRecovery(x.store, "e")).not.toHaveProperty("failedRounds");
    } finally { await x.dispose(); }
  }, loadScaledMs(60_000));
});
