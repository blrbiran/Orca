import { describe, expect, it } from "vitest";
import { CLOSING_NOTE_V5 } from "../../src/control/requirementClarify.js";
import { newDraft, readDraft, readRequirementGroup, readRound, saveRequirementGroup, writeRound } from "../../src/control/requirementRecords.js";
import type { DeliveryOrder, DraftBody, SplitOutput } from "../../src/control/requirementSchemas.js";
import {
  buildSplitPrompt, deliveryGraphProblems, deliveryOrderProblems, explainSplitReason, NAMED_BASELINE_SAMPLING_RULE, SPLIT_INSTRUCTION_V9, SPLIT_INSTRUCTION_V10, SPLIT_INSTRUCTION_V11, SPLIT_PROMPT_HEAD_V10, SPLIT_PROMPT_HEAD_V11,
} from "../../src/control/requirementSplit.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ISSUE_88_SPLIT, ROUND_ONE, VALID_SPLIT } from "./fixtures/requirementOutputs.js";

/**
 * Tester #548 §5 (design 2026-12-01-delivery-order-at-consensus-design.md, with "Review round 1"): the split is checked
 * against the order the requirement stated, frozen in the latest chain round with a result -- not only against its own
 * `deliveryGraph` claim. A split names each stated unit by id (U1, U2, ...) and may refine a unit into tasks or add units
 * of its own; it may not drop a unit, lose a stated edge (checked on the explicit `dependsOn` closure: every task of the
 * later unit reaches every task of the earlier one), or order two units stated to run in parallel. Each failure is a
 * hand-back reason within the existing retry budget.
 */

type Harness = Awaited<ReturnType<typeof requirementHarness>>;
const base = VALID_SPLIT.tasks[0]!;
const task = (taskId: string, dependsOn: string[] = [], targetPaths = [`src/${taskId}.ts`]) =>
  ({ ...base, taskId, title: taskId, targetPaths, successCondition: "done", checks: ["true"], dependsOn, traces: ["AC1", "AC2"] });
const unit = (name: string, taskIds: string[], dependsOn: string[] = []) => ({ unit: name, taskIds, dependsOn });
const draft = (tasks: ReturnType<typeof task>[], units?: ReturnType<typeof unit>[]): SplitOutput =>
  ({ tasks, notes: "", ...(units === undefined ? {} : { deliveryGraph: { units, independent: [], finalVerification: null } }) });
/** An order: `after[i]` lists the ids unit U<i+1> follows. */
const order = (after: string[][], independent: string[][] = []): DeliveryOrder =>
  ({ units: after.map((a, i) => ({ id: `U${i + 1}`, name: `unit ${i + 1}`, after: a })), independent });
const delivery = (reasons: readonly string[]) => reasons.filter((reason) => reason.startsWith("delivery-order-"));

describe("#548 regression: the tester's rb2 split against the six-layer order (criterion 7, A7)", () => {
  // The requirement's own text was not available to this implementer (the tester's store); the order is written from
  // the tester's description of it in issue #548 (orca_archived_files/issue-20261023.md, "Issue 548"): six layers, each
  // after the one before ("Layer 2 depends on Layer 1", "rb-report/rb-docs depend on rb-cli"). Relabel table, from the
  // requirement's names to the ids code gives them: Layer 1 -> U1, Layer 2 -> U2, Layer 3 (rb-cli) -> U3, Layer 4
  // (rb-report, rb-docs) -> U4, Layer 5 (rb-docs-test) -> U5, Layer 6 (rb-final) -> U6. rb2's own unit names "Layer i"
  // are relabelled the same way (a v10 split names units by id); its tasks and edges are verbatim.
  const SIX = order([[], ["U1"], ["U2"], ["U3"], ["U4"], ["U5"]]);
  const RB2 = draft([
    task("rb-policy"), task("rb-clock"), task("rb-store"), task("rb-explain"),
    task("rb-budget-show", ["rb-policy", "rb-store", "rb-explain"]), task("rb-budget-spend", ["rb-policy", "rb-store", "rb-budget-show"]),
    task("rb-report"), task("rb-docs"), task("rb-docs-test", ["rb-docs", "rb-budget-show"]),
    task("rb-final", ["rb-policy", "rb-clock", "rb-store", "rb-explain", "rb-budget-show", "rb-budget-spend", "rb-report", "rb-docs", "rb-docs-test"]),
  ], [
    unit("U1", ["rb-policy", "rb-clock"]), unit("U2", ["rb-store", "rb-explain"]), unit("U3", ["rb-budget-show", "rb-budget-spend"], ["U1", "U2"]),
    unit("U4", ["rb-report", "rb-docs"]), unit("U5", ["rb-docs-test"], ["U3", "U4"]), unit("U6", ["rb-final"], ["U1", "U2", "U3", "U4", "U5"]),
  ]);
  // The tester's correct six-layer group (rb): each layer's tasks wait for every task of the layer before.
  const RB = draft([
    task("rb-policy"), task("rb-clock"), task("rb-store", ["rb-policy", "rb-clock"]), task("rb-explain", ["rb-policy", "rb-clock"]),
    task("rb-cli", ["rb-store", "rb-explain"]), task("rb-report", ["rb-cli"]), task("rb-docs", ["rb-cli"]), task("rb-json", ["rb-cli"]),
    task("rb-docs-test", ["rb-report", "rb-docs", "rb-json"]), task("rb-final", ["rb-docs-test"]),
  ], [
    unit("U1", ["rb-policy", "rb-clock"]), unit("U2", ["rb-store", "rb-explain"], ["U1"]), unit("U3", ["rb-cli"], ["U2"]),
    unit("U4", ["rb-report", "rb-docs", "rb-json"], ["U3"]), unit("U5", ["rb-docs-test"], ["U4"]), unit("U6", ["rb-final"], ["U5"]),
  ]);

  // Mutation "remove step 4" -> rb2 passes, red.
  it("rb2 loses the stated edges; rb passes with no delivery-order reason", () => {
    // Computed from SIX: Layer 2 waits for nothing (U1:U2); rb-report and rb-docs wait for nothing (U3:U4); and, under the
    // every-task-reaches-every-task reading, rb-docs-test does not wait for rb-report (U4:U5). The design's text names the
    // first two; the third follows from writing Layer 5 "after Layer 4" (see the relabel note above).
    expect(deliveryOrderProblems(RB2, SIX)).toEqual(["delivery-order-missing:U1:U2", "delivery-order-missing:U3:U4", "delivery-order-missing:U4:U5"]);
    expect(deliveryOrderProblems(RB, SIX)).toEqual([]);
  });
});

describe("what match means (#548 §5; criteria 8-11)", () => {
  // Criterion 8. Mutation "direct dependsOn instead of the closure" -> c does not list a directly, red.
  it("U1 -> U3 met through a U2 task is no reason", () => {
    const output = draft([task("a"), task("b", ["a"]), task("c", ["b"])], [unit("U1", ["a"]), unit("U2", ["b"]), unit("U3", ["c"])]);
    expect(deliveryOrderProblems(output, order([[], [], ["U1"]]))).toEqual([]);
    expect(deliveryOrderProblems(draft([task("a"), task("b"), task("c", ["b"])], [unit("U1", ["a"]), unit("U2", ["b"]), unit("U3", ["c"])]), order([[], [], ["U1"]])))
      .toEqual(["delivery-order-missing:U1:U3"]);
  });

  // Criterion 9. Mutation "treat every unordered pair as independent" -> the free case reports extra, red.
  it("an edge between units stated parallel is `extra`; between units the order leaves free it is not", () => {
    const output = draft([task("a"), task("b", ["a"]), task("c", ["b"])], [unit("U1", ["a"]), unit("U2", ["b"]), unit("U3", ["c"])]);
    expect(deliveryOrderProblems(output, order([[], ["U1"], ["U1"]], [["U2", "U3"]]))).toEqual(["delivery-order-extra:U2:U3"]);
    expect(deliveryOrderProblems(output, order([[], ["U1"], ["U1"]]))).toEqual([]);
    // Ids sort by number, not text: U10 after U9.
    const many = order([[], [], [], [], [], [], [], [], [], []], [["U10", "U9"]]);
    const ten = draft(Array.from({ length: 10 }, (_, i) => task(`t${i + 1}`, i === 9 ? ["t9"] : [])), Array.from({ length: 10 }, (_, i) => unit(`U${i + 1}`, [`t${i + 1}`])));
    expect(deliveryOrderProblems(ten, many)).toEqual(["delivery-order-extra:U9:U10"]);
  });

  // Criterion 10. Mutation "require the unit sets equal" -> `setup` is reported, red.
  it("a stated unit missing (or holding no task) is named; no graph at all is one reason; a unit of the split's own is free", () => {
    const four = order([[], ["U1"], ["U2"], ["U3"]]);
    const output = draft([task("setup"), task("a", ["setup"]), task("b", ["a"]), task("c", ["b"])],
      [unit("setup", ["setup"]), unit("U1", ["a"]), unit("U2", ["b"], ["U1"]), unit("U3", ["c"], ["U2"]), unit("U4", [])]);
    expect(deliveryOrderProblems(output, four)).toEqual(["delivery-order-unit-missing:U4"]);
    expect(deliveryOrderProblems(draft([task("a")]), four)).toEqual(["delivery-order-graph-missing"]);
  });

  // Review of the branch, item 3. Mutation "take the first split unit named U2 only" -> d's missing edge is not seen, red.
  it("every split unit named by a stated id counts, not only the first", () => {
    const output = draft([task("a"), task("b", ["a"]), task("d")], [unit("U1", ["a"]), unit("U2", ["b"], ["U1"]), unit("U2", ["d"])]);
    expect(deliveryOrderProblems(output, order([[], ["U1"]]))).toEqual(["delivery-order-missing:U1:U2"]);
  });

  // Criterion 11. Mutation "treat null as an empty order that requires a graph" -> graph-missing on every fixture, red.
  it("no stated order (null) and an old round (absent) give no reason on the existing split fixtures", () => {
    for (const output of [VALID_SPLIT, ISSUE_88_SPLIT] as SplitOutput[]) {
      expect(deliveryOrderProblems(output, null)).toEqual([]);
      expect(deliveryOrderProblems(output, undefined)).toEqual([]);
    }
  });

  // Review A3. Mutation "run the layer check regardless" -> delivery-graph-layer with an order in force, red.
  it("with an order in force the #501 wave check is replaced; without one it runs as today", () => {
    const output: SplitOutput = { ...draft([task("schema"), task("apply", ["schema"]), task("audit", ["schema"]), task("cli", ["apply"])]), deliveryGraph: {
      units: [unit("L1", ["schema"]), unit("L2", ["apply"], ["L1"]), unit("L3a", ["audit"], ["L1"]), unit("L3b", ["cli"], ["L2"])],
      independent: [["L1"], ["L2"], ["L3a", "L3b"]], finalVerification: null } };
    expect(deliveryGraphProblems(output)).toContain("delivery-graph-layer:audit:L3a");
    expect(deliveryGraphProblems(output, true).filter((reason) => reason.startsWith("delivery-graph-layer"))).toEqual([]);
  });

  it("each delivery-order code has its meaning, pointing at the Delivery order section", () => {
    for (const reason of ["delivery-order-graph-missing", "delivery-order-unit-missing:U4", "delivery-order-missing:U1:U2", "delivery-order-extra:U2:U3", "delivery-order-serialized:U2:U3"]) {
      expect(explainSplitReason(reason)).toContain("Delivery order section");
    }
    expect(explainSplitReason("delivery-order-missing:U1:U2")).toContain("`U2`");
    expect(explainSplitReason("delivery-order-serialized:U2:U3")).toContain("after both");
  });
});

/** Gives round 1 (the seeded consensus round) a stated order before the split call runs. */
const stateOrder = (x: Harness, value: DeliveryOrder | null, roundNo = 1) => {
  const round = readRound(x.store, "r", roundNo);
  writeRound(x.store, "r", { ...round, result: { ...round.result!, deliveryOrder: value } });
};
const promptAt = (x: Harness, index: number): string => (x.fake.calls.accept[index]!.work as unknown as { prompt: string }).prompt;
/** Two tasks writing different files, no edge: units U1 and U2 run in parallel. */
const PARALLEL = draft([{ ...task("exporter"), traces: ["AC1"] }, { ...task("images"), traces: ["AC2"] }], [unit("U1", ["exporter"]), unit("U2", ["images"])]);
const SERIAL_ORDER = order([[], ["U1"]]);

describe("the split is checked against the frozen order (#548 criteria 6, 9b, 12, 13, 14)", () => {
  // Criterion 6. Mutation "read the round named by consensus.roundNo" -> round 2 has no result, so no order, red.
  it("consensus over a failed latest round checks the order of the previous round with a result", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "split", output: PARALLEL }], startAt: "split" });
    try {
      stateOrder(x, SERIAL_ORDER);
      writeRound(x.store, "r", { ...readRound(x.store, "r", 1), roundNo: 2, state: "failed", result: null, reasonCode: "clarify-output-invalid", answers: null, glossaryDecisions: null, adrDecisions: null, answeredAt: null });
      const group = readRequirementGroup(x.store, "r");
      group.requirement.consensus = { ...group.requirement.consensus!, roundNo: 2 };
      saveRequirementGroup(x.store, group);
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      expect(delivery(readDraft(x.store, "r", 1).reasons)).toEqual(["delivery-order-missing:U1:U2"]);
    } finally { await x.dispose(); }
  });

  // Criterion 9b. Mutation "ignore implicit edges" -> the pair both writing answer.txt passes, red.
  it("units stated parallel whose tasks write one file are `serialized`", async () => {
    const output = { ...VALID_SPLIT, tasks: [VALID_SPLIT.tasks[0]!, { ...VALID_SPLIT.tasks[1]!, dependsOn: [] }], deliveryGraph: { units: [unit("U1", ["exporter"]), unit("U2", ["images"])], independent: [], finalVerification: null } };
    const x = await requirementHarness({ answers: [{ purpose: "split", output }], startAt: "split" });
    try {
      stateOrder(x, order([[], []], [["U1", "U2"]]));
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      expect(delivery(readDraft(x.store, "r", 1).reasons)).toEqual(["delivery-order-serialized:U1:U2"]);
    } finally { await x.dispose(); }
  });

  // Criterion 12. Mutations: "explainSplitReason returns null for delivery-order-" -> no meaning in handedBackFor, red;
  // "leave v10 out of the deliveryGraph branch" -> the earlier-draft block has no deliveryGraph, red.
  it("a mismatching draft is handed back with its reason and meaning, and after the budget the draft fails exhausted", async () => {
    const x = await requirementHarness({ answers: [1, 2, 3].map(() => ({ purpose: "split" as const, output: PARALLEL })), startAt: "split" });
    try {
      stateOrder(x, SERIAL_ORDER);
      await x.until(() => readDraft(x.store, "r", 3).state === "failed");
      expect([1, 2, 3].map((n) => [readDraft(x.store, "r", n).state, readDraft(x.store, "r", n).autoRetry])).toEqual([["invalid", 0], ["invalid", 1], ["failed", 2]]);
      expect(readDraft(x.store, "r", 3)).toMatchObject({ reasonCode: "split-validation-exhausted", reasons: ["delivery-order-missing:U1:U2"] });
      const second = promptAt(x, 1);
      expect(second.split("\n", 1)[0]).toBe(SPLIT_PROMPT_HEAD_V11);
      const block = /<<<ORCA-DATA earlier-draft ([0-9a-f]{16})\n([\s\S]*?)\nORCA-DATA earlier-draft \1>>>/.exec(second)!;
      const earlier = JSON.parse(block[2]!) as { deliveryGraph?: unknown; handedBackFor: string[] };
      expect(earlier.deliveryGraph).toEqual(PARALLEL.deliveryGraph);
      expect(earlier.handedBackFor).toEqual([`delivery-order-missing:U1:U2 -- ${explainSplitReason("delivery-order-missing:U1:U2")!}`]);
    } finally { await x.dispose(); }
  });

  // Review A8: mutation "leave v10 out of the standing-feedback branch" -> the redraft loses the person's feedback, red.
  it("a v11 redraft after the person's feedback still carries that feedback", () => {
    const rejected: DraftBody = { ...newDraft(1, 0), state: "rejected", feedback: "Keep U2 after U1.", output: PARALLEL, reasons: [] };
    const invalid: DraftBody = { ...newDraft(2, 0), state: "invalid", output: PARALLEL, reasons: ["delivery-order-missing:U1:U2"] };
    const prompt = buildSplitPrompt({ document: "D.", overview: { canonicalJson: "{}", hash: "a".repeat(64) }, earlierDrafts: [rejected, invalid] });
    expect(prompt.startsWith(`${SPLIT_INSTRUCTION_V11}\n`)).toBe(true);
    expect(prompt).toContain("\"feedback\":\"Keep U2 after U1.\",\"feedbackOnDraft\":1");
    // v10 adds the delivery-order and named baseline sampling rules and changes the head.
    expect(SPLIT_INSTRUCTION_V10
      .replace(SPLIT_PROMPT_HEAD_V10, "Orca requirement split, instruction version 9.")
      .replace(`${NAMED_BASELINE_SAMPLING_RULE}\n`, "")
      .replace(/- When the requirement's Delivery order section lists units[^\n]*\n/, "")).toBe(SPLIT_INSTRUCTION_V9);
  });

  // Criterion 13, rewritten (human 「这次批准改写所有必要的判据」, Orca session f2558b8e, 2026-12-03). Was: apply-parallel --all
  // on the edge U2 needs is refused by the re-validation (draft-edit-invalid:...delivery-order-missing:U1:U2), with the
  // mutation "evaluateSplit passes no order" -> accepted as draft 2. That pinned the refusal but also the bug the handoff
  // lists ("parallelCandidates 不认交付顺序要求的边"): the edge was still offered as a parallel candidate (requirement show,
  // the panel's "Drop these edges"), and the refusal came only from the validator. Same intent -- an edit never loses an
  // edge the stated order needs -- now enforced where the edge is offered: it is no candidate, and --pair on it is refused
  // naming the stated pair first. The mutation "evaluateSplit passes no order" stays covered by criterion 6 above (the
  // same function judges the model's split); the multi-directory file covers --all dropping the edges it can.
  it("an edge the order needs is not offered, and --pair on it is refused naming the stated pair", async () => {
    // A valid v10 shape: each unit claims the unit its tasks wait for, so the unit graph keeps core -> more too (#534).
    const overlap = draft([task("core", [], ["src/**"]), task("later", ["core"], ["src/later.ts"]), task("more", ["core"], ["src/more.ts"])],
      [unit("U1", ["core"]), unit("U2", ["later"], ["U1"]), unit("U3", ["more"], ["U1"])]);
    const x = await requirementHarness({ answers: [{ purpose: "split", output: overlap }], startAt: "split" });
    const editDraft = (change: Record<string, unknown>) =>
      x.service.editRequirementDraft(x.command("requirement-draft-edit", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash, edit: change }));
    try {
      stateOrder(x, order([[], ["U1"], []]));
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      const before = readDraft(x.store, "r", 1);
      expect(before).toMatchObject({ state: "awaiting-review", reasons: [] });
      // Before the fix: [core -> later, core -> more], each refused by the re-validation once applied.
      expect(readRequirementView(x.store, "e", "r").drafts[0]!.parallelCandidates).toEqual([]);
      // mutation: applyRequirementDraftEdit passes editedSplit no order -> only the unit graph's reason is named, red
      expect(await editDraft({ kind: "apply-parallel-candidates", pairs: [{ before: "core", after: "later" }] })).toMatchObject({ error: { code: "group-state-invalid",
        message: "group-state-invalid:draft-edit-delivery-edge:core:later:delivery-order-missing:U1:U2; delivery-graph-task-order:later:U1" } });
      // mutation: drop the kept count from the no-candidates refusal -> the plain message, red
      expect(await editDraft({ kind: "apply-parallel-candidates", all: true }))
        .toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:draft-edit-no-parallel-candidates:delivery-kept:2" } });
      expect(readDraft(x.store, "r", 1)).toEqual(before);
      expect(() => readDraft(x.store, "r", 2)).toThrow();
    } finally { await x.dispose(); }
  });

  // Criterion 14 (#542 composition). Mutation "read the order from the latest round that asked questions" -> round 1's
  // serial order is checked and the parallel split is handed back, red.
  it("after a closing round, the split is checked against the closing round's order", async () => {
    const CLOSING = { statement: "S.", acceptanceCriteria: [{ id: "AC1", text: "A." }, { id: "AC2", text: "B." }], questions: [], frontierEmpty: true, openBranches: [], glossary: [], adrs: [],
      deliveryOrder: { units: [{ key: "a", name: "exporter", after: [] }, { key: "b", name: "images", after: [] }], independent: [["a", "b"]] } };
    const first = { ...ROUND_ONE, deliveryOrder: { units: [{ key: "a", name: "exporter", after: [] }, { key: "b", name: "images", after: ["a"] }], independent: [] } };
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: first }, { purpose: "clarify", output: CLOSING }, { purpose: "split", output: PARALLEL }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const result = x.round(1).result!;
      x.service.answerRequirement(x.command("requirement-answer", { roundNo: 1, finish: true, glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: true })),
        answers: result.questions.map((q, i) => (i === 0 ? { id: q.id, kind: "text", text: "Keep them parallel" } : { id: q.id, kind: "recommended" })) }));
      await x.until(() => x.round(2).state === "awaiting-answers");
      expect(promptAt(x, 1)).toContain(CLOSING_NOTE_V5);
      x.service.answerRequirement(x.command("requirement-answer", { roundNo: 2, answers: [], glossaryDecisions: [], adrDecisions: [], finish: true }));
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      expect(readDraft(x.store, "r", 1)).toMatchObject({ state: "awaiting-review", reasons: [] });
    } finally { await x.dispose(); }
  });
});

// Criterion 16 ("a multi group's split never reports a delivery-order- reason") is retired: human 2026-12-02 (controller,
// session b1bc857e), option B -- a multi split is checked against the order through each task's `unit` (spec
// 2026-12-02-multi-dir-delivery-order-design.md, Revision 1 R1.2). Its replacement is tests/control/multiDirDeliveryOrder.test.ts
// (M3-M7); the same fixture shape, with no task naming a unit, is now handed back `delivery-order-unit-untasked` there (M6).

/**
 * Orca session f2558b8e paid acceptance (2026-12-03): the v10 rule tells the model not to copy the Delivery order
 * section's parallel groups into `independent`, and the JSON schema it is given requires only `units` (and each unit's
 * `unit`, `taskIds`). Zod required `independent`, `finalVerification` and each unit's `dependsOn` anyway, so a model that
 * followed the rule and omitted `independent` was refused `schema:deliveryGraph.independent:Required` -- two of three
 * drafts, then a hand-run `orca recovery retry`. Omitted, each is its empty value: the draft must be judged exactly as
 * the same draft with the empties written out, not skipped -- so a draft that breaks the order is still handed back.
 */
describe("a deliveryGraph omitting what the split schema leaves optional is judged as with explicit empties", () => {
  const omitted = (output: SplitOutput) => ({ ...output, deliveryGraph: { units: output.deliveryGraph!.units.map(({ unit: name, taskIds }) => ({ unit: name, taskIds })) } });
  const settle = async (output: unknown, value: DeliveryOrder) => {
    const x = await requirementHarness({ answers: [{ purpose: "split", output: output as SplitOutput }], startAt: "split" });
    try {
      stateOrder(x, value);
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      // The draft hash is of the expanded plan, which names this harness's own directories, so two harnesses differ there;
      // the stored output is what the plan is expanded from.
      const { state, reasons, output: stored, draftHash } = readDraft(x.store, "r", 1);
      return { state, reasons, output: stored, hashed: draftHash !== null };
    } finally { await x.dispose(); }
  };

  it("a matching draft awaits review, stored as the explicit one", async () => {
    const parallel = order([[], []], [["U1", "U2"]]);
    const explicit = await settle(PARALLEL, parallel);
    // mutation: drop the defaults on deliveryGraphSchema -> state "invalid", reason schema:deliveryGraph.independent:Required -> red
    const bare = await settle(omitted(PARALLEL), parallel);
    expect(explicit.state).toBe("awaiting-review");
    expect(bare).toEqual(explicit);
  });

  it("a mismatching draft is still handed back with the same reason", async () => {
    const explicit = await settle(PARALLEL, SERIAL_ORDER);
    const bare = await settle(omitted(PARALLEL), SERIAL_ORDER);
    expect(delivery(bare.reasons)).toEqual(["delivery-order-missing:U1:U2"]);
    expect(bare).toEqual(explicit);
  });
});
