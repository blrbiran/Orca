import { describe, expect, it, vi } from "vitest";
import { latestDraft, readDraft } from "../../src/control/requirementRecords.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { SPLIT_REASON_MEANINGS } from "../../src/shared/splitReasonMeaning.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

// Issue 89 (human: fix the problem, not the tester's patch). When computing a split's layers threw (issue 88's cycle
// was one way), the error escaped the split's evaluation, the driver blocked the call's run at C and the draft stayed
// drafting. Nothing moved it on: retrying the run judged the same output and threw again, the group's retry found no
// failed draft to redraft, and archive was refused because the draft's call was still pending. Issue 88 removed that
// cycle, so this file makes buildGraph throw on purpose to keep the way out under test whatever the next throw is.
const graphFails = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/scheduler/graph.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/scheduler/graph.js")>();
  return { ...original, buildGraph: (...args: Parameters<typeof original.buildGraph>) => {
    if (graphFails.on) throw new Error("buildGraph: no schedulable task among a, b — a cycle slipped through");
    return original.buildGraph(...args);
  } };
});

describe("a split whose layers code cannot compute (issue 89)", () => {
  it("is handed back with the error as its reason, fails after the automatic retries with every run closed, and can be retried or archived", async () => {
    graphFails.on = true;
    // Tester #515 (ruling 2026-12-03): the exits offer this retry FIRST because the new split's prompt says why the last
    // ones were handed back; the fourth answer records the prompt it was given.
    let fourthPrompt = "";
    const answers = [1, 2, 3].map(() => ({ purpose: "split" as const, output: VALID_SPLIT as unknown }));
    answers.push({ purpose: "split" as const, output: (prompt: string) => { fourthPrompt = prompt; return VALID_SPLIT; } });
    const x = await requirementHarness({ answers: answers as never, startAt: "split" });
    try {
      await x.until(() => readDraft(x.store, "r", 3).state === "failed");
      const reason = "graph:buildGraph: no schedulable task among a, b — a cycle slipped through";
      expect(readDraft(x.store, "r", 1)).toMatchObject({ state: "invalid", reasons: [reason], layers: null });
      expect(readDraft(x.store, "r", 3)).toMatchObject({ state: "failed", reasonCode: "split-validation-exhausted", reasons: [reason] });
      // The point of the issue: no call is left in motion, so nothing holds the requirement.
      expect(x.runs().map((run) => run.active)).toEqual([0, 0, 0]);
      // The person's retry drafts again, and this time the layers compute.
      graphFails.on = false;
      expect(await x.service.recoveryRetry(x.command("recovery-retry", { scope: "group", groupId: "r" }))).toMatchObject({ result: { resolved: true } });
      await x.until(() => readDraft(x.store, "r", 4).state !== "drafting");
      expect(latestDraft(x.store, "r")).toMatchObject({ draftNo: 4, state: "awaiting-review" });
      // mutation: drop handedBackFor from buildSplitPrompt's earlier-draft fence -> the reason is not in the prompt, red
      expect(fourthPrompt).toContain('"handedBackFor":["graph:buildGraph: no schedulable task among a, b');
    } finally { graphFails.on = false; await x.dispose(); }
  });

  it("can be archived once it failed", async () => {
    graphFails.on = true;
    const x = await requirementHarness({ answers: [1, 2, 3].map(() => ({ purpose: "split" as const, output: VALID_SPLIT })), startAt: "split" });
    try {
      await x.until(() => readDraft(x.store, "r", 3).state === "failed");
      expect(x.service.archiveGroup(x.command("archive-group", {}))).toMatchObject({ result: { kind: "archived", groupId: "r" } });
    } finally { graphFails.on = false; await x.dispose(); }
  });

  it("the requirement view says what each hand-back code means, and leaves out one that is already a message (#784)", async () => {
    const untraced = { ...VALID_SPLIT, tasks: VALID_SPLIT.tasks.map((task) => ({ ...task, traces: ["AC1"] })) };
    const x = await requirementHarness({ answers: [{ purpose: "split", output: untraced }, { purpose: "split", output: VALID_SPLIT }], startAt: "split" });
    try {
      await x.until(() => readDraft(x.store, "r", 1).state === "invalid" && latestDraft(x.store, "r")?.state === "awaiting-review");
      const [first, second] = readRequirementView(x.store, "e", "r").drafts;
      expect(first!.reasons).toEqual(["untraced:AC2"]);
      // mutation: return `shown` instead of `explained` for a draft without layers -> red
      expect(first!.reasonMeanings).toEqual({ "untraced:AC2": SPLIT_REASON_MEANINGS.untraced });
      expect(second).not.toHaveProperty("reasonMeanings");
    } finally { await x.dispose(); }
  });
});
