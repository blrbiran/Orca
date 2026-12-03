// Tester #551: `requirement accept` and `group confirm` of a requirement naming a full suite no task runs, in a project with
// no full-suite command, are refused requirement-full-suite-unset by the panel. The CLI sends the person's
// `--without-full-suite` as `withoutFullSuite: true`, and a refusal's first next line is the command that sets the
// project's suite (it then runs at acceptance); the second goes on without it.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const REFUSED = { status: 422, body: { error: { code: "requirement-full-suite-unset", message: "requirement-full-suite-unset:npm test", retryable: false } } };
const VIEW = { "GET groups/g-alpha/requirement": { status: 200, body: {
  schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement: { roundNo: 1, draftNo: 1 } },
  rounds: [{ roundNo: 1, state: "answered" }], drafts: [{ draftNo: 1, draftHash: "b".repeat(64), output: { tasks: [], notes: "" } }],
} } };

describe("a requirement naming a full suite this project has not set (#551)", () => {
  it("requirement accept refused: next sets the suite, then accepts without it", async () => {
    const w = await world({}, { ...VIEW, "POST groups/g-alpha/requirement/accept": REFUSED });
    const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
    expect(out.code).toBe(2);
    // mutation: drop the requirement accept row's next -> no next lines, red
    // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
    expect(out.stderr).toContain(`orca: next: orca check set integration-check --command 'npm test' --as-person --control-state-dir '${w.dir}'\norca: next: orca requirement accept g-alpha --without-full-suite --control-state-dir ${w.dir}`);
  });

  it("--without-full-suite sends withoutFullSuite; without it the payload is as before", async () => {
    const w = await world({}, VIEW);
    expect((await cli(["requirement", "accept", "g-alpha", "--without-full-suite", "--json"], w.dir)).code).toBe(0);
    expect((await cli(["requirement", "accept", "g-alpha", "--json"], w.dir)).code).toBe(0);
    // mutation: drop the flag from the payload -> no withoutFullSuite, red
    expect(w.posts().map((post) => post.payload)).toEqual([{ draftNo: 1, draftHash: "b".repeat(64), withoutFullSuite: true }, { draftNo: 1, draftHash: "b".repeat(64) }]);
  });

  it("group confirm refused: next sets the suite, then confirms without it; the flag is sent", async () => {
    const w = await world({}, { "POST groups/g-alpha/confirm": REFUSED });
    const out = await cli(["group", "confirm", "g-alpha"], w.dir);
    expect(out.code).toBe(2);
    // mutation: drop fullSuiteUnsetNext from the confirm row's next -> no next lines, red
    expect(out.stderr).toContain("orca: next: orca check set integration-check --command 'npm test' --as-person\norca: next: orca group confirm g-alpha --without-full-suite");
    await cli(["group", "confirm", "g-alpha", "--without-full-suite"], w.dir);
    // mutation: drop the flag from confirmPayload -> absent, red
    expect(w.posts().map((post) => (post.payload as { withoutFullSuite?: unknown }).withoutFullSuite)).toEqual([undefined, true]);
  });
});
