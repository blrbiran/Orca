// Session 3cfc2e73 D3 (spec 2026-11-05 §3.3, criterion 16): a task's work tokens that nobody set are the unlimited default;
// group confirm's, group show's and proposal show's human output say so per task. Their JSON is unchanged. Spec
// 2026-12-21-retire-estimate-history-forecast-design.md D1 (「这一轮批准改写所有必要的判据」): there is no estimate to
// name or apply, so the line no longer says "not estimated" and the path is how to cap a task -- set its tokens -- with
// the reopen step only where the proposal is no longer editable (F23).
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const LINE = "task t1: tokens: unlimited (default)";
const SET = "set its tokens (orca proposal replace g-alpha --file <ops.json> --if-revision <n>)";
const REOPEN = "before the group starts, reopen its proposal with a proposal edit: ";
/** Task t1's work tokens: null, with the given provenance (complex-1m-default is what import writes). */
async function unestimated(provenance = "complex-1m-default") {
  const w = await world();
  const work = w.state.view.allocations[0]!;
  (work.amount as { tokens: number | null }).tokens = null;
  work.fieldProvenance.tokens = { provenance, estimateId: null };
  return w;
}

describe("the unestimated default is named (criterion 16)", () => {
  it("confirm's and group show's human output name the unlimited default and how to cap a task", async () => {
    const w = await unestimated();
    const confirmed = await cli(["group", "confirm", "g-alpha"], w.dir);
    expect(confirmed.code).toBe(0);
    expect(confirmed.stdout).toContain(LINE);
    expect(confirmed.stdout).toContain(SET);
    const shown = await cli(["group", "show", "g-alpha"], w.dir);
    expect(shown.stdout).toContain(LINE);
    expect(shown.stdout).toContain(SET);
    // mutation: name the retired estimate path again -> red
    expect(`${confirmed.stdout}${shown.stdout}`).not.toMatch(/group estimate|apply-estimate|not estimated/);
  });

  it("proposal show names it too", async () => {
    const w = await unestimated();
    const shown = await cli(["proposal", "show", "g-alpha"], w.dir);
    expect(shown.stdout).toContain(LINE);
    expect(shown.stdout).toContain(SET);
  });

  it("JSON output is unchanged, and a person's own unlimited tokens are not called a default", async () => {
    const w = await unestimated();
    const json = await cli(["group", "confirm", "g-alpha", "--json"], w.dir);
    expect(json.stdout).not.toContain("unlimited (default)");
    const person = await unestimated("human");
    const confirmed = await cli(["group", "confirm", "g-alpha"], person.dir);
    expect(confirmed.code).toBe(0);
    expect(confirmed.stdout).not.toContain("unlimited (default)");
    expect((await cli(["group", "show", "g-alpha"], person.dir)).stdout).not.toContain("unlimited (default)");
  });
});

// Dogfood run 3 F23 (session 86352010): confirm said "not estimated" while a ready estimate sat unapplied, and its hint told
// an editable proposal to reopen. The lines now follow the state.
describe("a completed group keeps its default visible without pre-start advice (#179)", () => {
  it.each(["done", "archived"])("%s group show and proposal show omit cap/confirm actions", async (state) => {
    const w = await unestimated();
    w.state.view.summary.state = state === "done" ? "done" : "review";
    if (state === "archived") (w.state.view.summary as typeof w.state.view.summary & { archived: boolean }).archived = true;
    w.state.view.proposal.state = "confirmed";
    for (const args of [["group", "show", "g-alpha"], ["proposal", "show", "g-alpha"]]) {
      const out = (await cli(args, w.dir)).stdout;
      expect(out).toContain(LINE);
      expect(out).not.toContain("to cap a task");
      expect(out).not.toContain("orca group confirm g-alpha");
      expect(out).not.toContain("reopen its proposal");
    }
  });
});

describe("the unlimited-default lines follow the proposal state (F23)", () => {
  it("an editable proposal is not told to reopen; confirm's lines, read before the confirm, are", async () => {
    const w = await unestimated();
    for (const args of [["group", "show", "g-alpha"], ["proposal", "show", "g-alpha"]]) {
      const out = (await cli(args, w.dir)).stdout;
      // mutation: drop the editable branch (always the reopen step) -> red
      expect(out, args.join(" ")).toContain(`; to cap a task, ${SET}\n`);
    }
    // mutation: confirm's lines read the pre-confirm proposal as editable (no afterConfirm) -> no reopen step, red
    expect((await cli(["group", "confirm", "g-alpha"], w.dir)).stdout).toContain(`; to cap a task, ${REOPEN}${SET}\n`);
  });

  it("an expectation-model group with a token limit names the limit as the only ceiling, and no expectation without history (spec 2026-12-21 D4)", async () => {
    const w = await unestimated();
    (w.state.view as Record<string, unknown>).expectationModel = true;
    const limit = (w.state.view as unknown as { ledger: { groupLimit: { tokens: number | null } } }).ledger.groupLimit.tokens;
    expect(limit).not.toBeNull();
    for (const args of [["proposal", "show", "g-alpha"], ["group", "confirm", "g-alpha"]]) {
      const out = (await cli(args, w.dir)).stdout;
      expect(out, args.join(" ")).toContain("task t1: tokens: unlimited (default; no expectation: fewer than 3 finished tasks in this repository, and no amount set by a person)");
      // An expectation-model group's task tokens are edited as intents before or after confirm, so it is never told to reopen.
      expect(out, args.join(" ")).toContain(`in this group a task's tokens are an expectation and the group's token limit (${limit}) is the only ceiling; to cap a task, ${SET}`);
    }
  });

  it("warns before confirmation that a finite Codex run can overshoot its soft ceiling (#225)", async () => {
    const w = await unestimated();
    (w.state.view as Record<string, unknown>).expectationModel = true;
    for (const args of [["proposal", "show", "g-alpha"], ["group", "confirm", "g-alpha"]]) {
      const out = (await cli(args, w.dir)).stdout;
      expect(out).toContain("soft stop: a Codex execute phase can exceed the group's remaining token limit before usage is observed");
    }
  });

  it("shows the soft ceiling warning before confirmation even with an explicit finite task amount (#225 review)", async () => {
    const w = await unestimated();
    (w.state.view.allocations[0]!.amount as { tokens: number | null }).tokens = 500;
    (w.state.view.proposal as { budgetMode: "soft" | "strict" | null }).budgetMode = "soft";
    for (const args of [["proposal", "show", "g-alpha"], ["group", "show", "g-alpha"], ["group", "confirm", "g-alpha"]]) {
      const out = (await cli(args, w.dir)).stdout;
      expect(out, args.join(" ")).toContain("soft stop: a Codex execute phase can exceed the group's remaining token limit before usage is observed");
      expect(out).not.toContain("task t1: tokens: unlimited");
    }
  });
});
