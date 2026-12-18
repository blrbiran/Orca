// Tester #478 (the brief's exit): a task stopped at its group cap was offered `orca group set-limit <g> --limit <a higher
// limit>` -- a placeholder the person has to work out before the command runs. The live-ceiling exits already named the
// figure (the limit plus what the stopped run used, usagePause.ts ceilingStopExits); the brief's first failure and group
// show now name the same figure, through one helper, so the line can be copied as printed.
import { describe, expect, it } from "vitest";
import { groupCapRaise } from "../../src/control/groupProblemAnswers.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { budgetStateLines } from "../../src/commands/domains/verbs.js";
import { groupCapWait } from "../../src/control/usagePause.js";
import { driverHarness } from "../control/fixtures/driverHarness.js";

const M = 1_000_000;

describe("a task stopped at its group cap names the limit to set (#478)", () => {
  it("the raise is the limit plus what the stopped run used, at least one token; a placeholder with no limit", () => {
    expect(groupCapRaise("g", 5 * M, 2_900_000)).toBe(`orca group set-limit g --limit ${5 * M + 2_900_000} --as-person`);
    expect(groupCapRaise("g", 5 * M, 0)).toBe(`orca group set-limit g --limit ${5 * M + 1} --as-person`);
    expect(groupCapRaise("g", null, 2_900_000)).toBe("orca group set-limit g --limit <a higher limit> --as-person");
  });

  it("the brief's first failure and group show print the concrete limit", async () => {
    const t = await driverHarness([{ taskId: "a" }], {});
    try {
      const limitNow = readWebGroup(t.h.store, "g").ledger.groupLimit;
      t.service.setLimit(t.h.command("set-limit", { limit: { ...limitNow, tokens: 20 * M } }));
      const work = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      work.status = "blocked";
      work.groupCapStop = { runId: "run-capped", at: 1, observedTokens: 2_900_000 };
      t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(work));
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #717/#718): the group-cap ask is one group-level
      // limit that funds every parked task (usagePause.ts groupCapWait), asked only when nothing can return budget.
      // A limit that already funds the parked task asks nobody (the next driver pass continues it).
      // mutation: treat a "continues" wait as the group's failure in cardFacts -> group-cap-reached at 20M, red
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure ?? null).toBeNull();
      expect(budgetStateLines(readControlGroup(t.h.store, "epoch", "g") as never).join("\n")).not.toContain("set-limit");
      // A limit that cannot fund it names the one limit that does.
      t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',100000) WHERE id='g'").run();
      const raise = groupCapWait(t.h.store, "g")!.next!;
      expect(raise).toMatch(/^orca group set-limit g --limit \d+ --as-person$/);
      // mutation: put `<a higher limit>` back in the card's group-cap-reached next -> red
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).toMatchObject({ taskId: "a", cause: "group-cap-reached", next: raise });
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): group show renders the server's
      // budgetState.next (budgetWaitOf, the card's derivation too). mutation: pass null as the limit in budgetStateView -> red
      expect(budgetStateLines(readControlGroup(t.h.store, "epoch", "g") as never)).toContain(`  next: ${raise}`);
    } finally { await t.h.dispose(); }
  });
});
