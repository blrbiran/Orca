// Issue #144(d)/#140 (dogfood run 3, session 86352010) made `orca group import` and `orca group estimate` print the
// estimate state and reason on their own lines. Spec 2026-12-21-retire-estimate-history-forecast-design.md D1
// (「这一轮批准改写所有必要的判据」): no import names an estimate and `group estimate` is gone, so those lines left with them;
// what is left is the import's pointer to the checks before confirmation (#164), its --json unchanged, and the removed verb
// refused as an unknown command.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const imported = { schema: "orca-command-success-v1", commandId: "c", actorId: "human", verb: "import-plan",
  target: { kind: "group", groupId: "g-new" }, commandRevision: 1, projectionSeq: 1, effectivePayloadHash: "h", authorityCommandHash: "h",
  result: { kind: "imported", groupId: "g-new" } };

describe("group import's human output (#164) without an estimate", () => {
  it("group import points to its agent and budget checks before confirmation, and names no estimate", async () => {
    const w = await world({}, { "POST groups/import-plan": { status: 201, body: imported } });
    const out = await cli(["group", "import", "plan-a", "--group", "g-new"], w.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("orca proposal show g-new");
    expect(out.stdout).toContain("orca control get groups/g-new/agent-preview");
    // mutation: print the old `estimate:` / `reason:` lines again -> red
    expect(out.stdout).not.toMatch(/^(estimate|reason):/m);
    // A machine consumer receives the panel answer unchanged.
    const json = await cli(["group", "import", "plan-a", "--group", "g-new", "--json"], w.dir);
    expect(JSON.parse(json.stdout)).toMatchObject({ status: 201, body: imported });
  });

  it("group estimate is no longer a command, and posts nothing", async () => {
    const w = await world();
    const out = await cli(["group", "estimate", "g-alpha"], w.dir);
    expect(out.code).not.toBe(0);
    expect(w.posts()).toEqual([]);
  });
});
