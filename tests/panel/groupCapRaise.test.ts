import { describe, expect, it } from "vitest";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { budgetStateLines } from "../../src/commands/domains/verbs.js";
import { groupCapWait } from "../../src/control/usagePause.js";
import { driverHarness } from "../control/fixtures/driverHarness.js";

const M = 1_000_000;

describe("historical group-cap waits (#718)", () => {
  it.each([null, "followup-g"] as const)("names an unverified stop under model %s without offering a group-only raise", async modelVersion => {
    const t = await driverHarness([{ taskId: "a" }], { modelVersion, ...(modelVersion === null ? {} : { tokenPolicy: "optional-v1" }) });
    try {
      const { store } = t.h;
      const work = JSON.parse(String(store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      work.status = "blocked";
      work.groupCapStop = { runId: "run-capped", at: 1, observedTokens: 2_900_000 };
      store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(work));
      if (modelVersion === null) store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',100000) WHERE id='g'").run();
      // A historical group or a stop without its predecessor cannot prove a useful raise.
      const detail = modelVersion === null ? "older group" : "no verified ceiling-stop predecessor";
      expect.soft(groupCapWait(store, "g")).toMatchObject({ state: "unknown", next: null });
      const first = readGroupSummary(store, "g").card?.firstFailure;
      expect(first).toMatchObject({ taskId: "a", cause: "group-cap-unverified", note: expect.stringContaining(detail) });
      expect(first?.next).toBeUndefined();
      const text = budgetStateLines(readControlGroup(store, "epoch", "g") as never).join("\n");
      expect(text).toContain(detail);
      expect(text).not.toMatch(/set-limit|nothing to do/);
    } finally { await t.h.dispose(); }
  });
});
