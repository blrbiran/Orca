// Spec docs/superpowers/specs/2026-12-21-retire-estimate-history-forecast-design.md D4 (#718): `proposal show`, `group
// confirm`, `group show` and `group import` print one forecast line -- what a task of this repository usually costs and
// what this group is expected to need -- and a group-cap wait says what its raise pays for.
import { describe, expect, it } from "vitest";
import { budgetStateLines, forecastLines } from "../../src/commands/domains/verbs.js";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { groupView, world } from "./fixtures/world.js";

useFakePanels();

const REFERENCE = { tokens: 2_000_000, activeMs: 0, n: 5, meanTokens: 4_000_000 };
const LINE = "forecast: this repository: a task usually costs 2000000 tokens (median of 5), mean 4000000; this group needs about 9000000 tokens (from this repository's tasks; used so far, the rest of each unfinished task, handoffs and goal review)";
const NO_HISTORY = "forecast: no history in this repository yet; this group's need is unknown until a task has an amount a person set or three of its tasks finish";
const withForecast = (extra: Record<string, unknown>) => ({ "GET groups/g-alpha": { status: 200, body: { ...groupView(), expectationModel: true, ...extra } } });

describe("the forecast line (D4)", () => {
  it("names the reference (median, count, mean) and the group's need; a reference without a mean or count says less", () => {
    // mutation: forecastLines answers [] -> no line, red
    expect(forecastLines({ expectationModel: true, costReference: REFERENCE, forecast: { tokens: 9_000_000, basis: "history" } })).toEqual([LINE]);
    expect(forecastLines({ expectationModel: true, costReference: { tokens: 1_850_000, n: null }, forecast: { tokens: 3_000_000, basis: "peers" } }))
      .toEqual(["forecast: this repository: a task usually costs 1850000 tokens (median); this group needs about 3000000 tokens (from the mean of its finished tasks; used so far, the rest of each unfinished task, handoffs and goal review)"]);
    // mutation: the no-history branch prints a reference -> red
    expect(forecastLines({ expectationModel: true, forecast: null })).toEqual([NO_HISTORY]);
    // A group outside the expectation model, or an older panel: nothing.
    expect(forecastLines({})).toEqual([]);
  });

  it("proposal show, group confirm and group show print it", async () => {
    const w = await world({}, withForecast({ costReference: REFERENCE, forecast: { tokens: 9_000_000, basis: "history" } }));
    // mutation: drop it from proposal show's note -> red
    expect((await cli(["proposal", "show", "g-alpha"], w.dir)).stdout).toContain(LINE);
    // mutation: drop it from confirm's note -> red
    expect((await cli(["group", "confirm", "g-alpha"], (await world({}, withForecast({ costReference: REFERENCE, forecast: { tokens: 9_000_000, basis: "history" } }))).dir)).stdout).toContain(LINE);
    // mutation: drop it from group show's lines -> red
    expect((await cli(["group", "show", "g-alpha"], w.dir)).stdout).toContain(LINE);
    expect((await cli(["group", "show", "g-alpha"], (await world({}, withForecast({ forecast: null }))).dir)).stdout).toContain(NO_HISTORY);
    expect((await cli(["group", "show", "g-alpha"], (await world()).dir)).stdout).not.toContain("forecast:");
  });

  it("group import prints the import result's reference and forecast", async () => {
    const body = { schema: "orca-command-success-v1", commandId: "c", actorId: "human", verb: "import-plan", target: { kind: "group", groupId: "g-new" }, commandRevision: 1, projectionSeq: 1,
      effectivePayloadHash: "h", authorityCommandHash: "h", result: { kind: "imported", groupId: "g-new",
        forecast: { reference: REFERENCE, need: { tokens: 9_000_000, basis: "history" } } } };
    const w = await world({}, { "POST groups/import-plan": { status: 201, body } });
    const out = await cli(["group", "import", "plan-a", "--group", "g-new"], w.dir);
    expect(out.code).toBe(0);
    // mutation: drop the forecast from the import format -> red
    expect(out.stdout).toContain(`\n${LINE}\nnext: `);
    // Spec D1: the import names no estimate, so there is no estimate state or reason line.
    expect(out.stdout).not.toMatch(/^(estimate|reason):/m);
  });

  it("a group-cap wait says whether its raise is expected to finish the group or continues the parked tasks only", () => {
    const NONE = { hardCapTokens: null, usagePause: null, usageStopped: null, groupCapStop: { observedTokens: 2_900_000 } };
    const next = ["orca group set-limit g1 --limit 40000000 --as-person"];
    // mutation: ignore raiseScope -> no scope words, red
    expect(budgetStateLines({ workItems: [{ taskId: "b", budgetState: { ...NONE, next, raiseScope: "group-forecast" } }] })[0])
      .toBe("task b: group cap reached (this run used 2900000); one raise continues every parked task with its work; the raise covers the group's forecast: expected to finish the group");
    expect(budgetStateLines({ workItems: [{ taskId: "b", budgetState: { ...NONE, next, raiseScope: "parked-tasks" } }] })[0])
      .toBe("task b: group cap reached (this run used 2900000); one raise continues every parked task with its work; the raise continues the parked tasks only (no forecast for the rest of the group)");
  });
});
