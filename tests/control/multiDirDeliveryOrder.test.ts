import { describe, expect, it } from "vitest";
import { readDraft, readRound, writeRound, newDraft } from "../../src/control/requirementRecords.js";
import { multiSplitOutputSchema, type DeliveryOrder, type DraftBody, type MultiSplitOutput } from "../../src/control/requirementSchemas.js";
import {
  buildSplitPrompt, explainSplitReason, NAMED_BASELINE_SAMPLING_RULE, SPLIT_INSTRUCTION_MULTI_V6, SPLIT_INSTRUCTION_MULTI_V7, SPLIT_JSON_SCHEMA_MULTI_V6, SPLIT_JSON_SCHEMA_MULTI_V7,
  SPLIT_MULTI_UNIT_RULE, SPLIT_PROMPT_HEAD_MULTI_V6, SPLIT_PROMPT_HEAD_MULTI_V7,
} from "../../src/control/requirementSplit.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { multiHarness } from "./fixtures/multiRequirement.js";

/**
 * Spec 2026-12-02-multi-dir-delivery-order-design.md (#548 remainder; human ruling option B, with its Revision 1): a
 * multi-directory split names, per task, the Delivery order unit it does (`unit: U<i>`), and the same order check the
 * single-directory split gets runs over the tasks' dependency closure, with the per-directory write sets for the
 * scheduled ("serialized") half. Without these, a person's "Layer 2 after Layer 1" in a multi-directory idea is frozen at
 * consensus but never enforced -- the #548 failure, in a group of several directories.
 */

type Multi = Awaited<ReturnType<typeof multiHarness>>;
type Task = Omit<MultiSplitOutput["tasks"][number], "unit">;
const task = (taskId: string, opts: { dir?: string; path?: string; dependsOn?: string[]; unit?: string | null; traces?: string[] } = {}): Task & { unit?: string | null } => ({
  taskId, title: taskId, labels: [], goal: `Do ${taskId}.`, successCondition: "done",
  writes: [{ dir: opts.dir ?? "posts", targetPaths: [opts.path ?? `notes/${taskId}.md`], checks: ["true"] }],
  dependsOn: opts.dependsOn ?? [], traces: opts.traces ?? ["AC1", "AC2"], ...(opts.unit === undefined ? {} : { unit: opts.unit }),
});
const split = (...tasks: Array<Task & { unit?: string | null }>) => ({ notes: "", tasks });
/** An order: `after[i]` lists the ids unit U<i+1> follows. */
const order = (after: string[][], independent: string[][] = []): DeliveryOrder =>
  ({ units: after.map((a, i) => ({ id: `U${i + 1}`, name: `unit ${i + 1}`, after: a })), independent });
const SERIAL = order([[], ["U1"]]);
const delivery = (reasons: readonly string[]) => reasons.filter((reason) => reason.startsWith("delivery-order-"));
/** Gives a round (the seeded consensus round by default) a stated order before the split runs; `absent` drops the key. */
const stateOrder = (x: Multi, value: DeliveryOrder | null | "absent", roundNo = 1) => {
  const round = readRound(x.store, "r", roundNo);
  const { deliveryOrder: _dropped, ...rest } = round.result! as typeof round.result & { deliveryOrder?: unknown };
  writeRound(x.store, "r", { ...round, result: value === "absent" ? rest : { ...rest, deliveryOrder: value } });
};
/** Runs one multi split against `value` and returns draft 1 once it settles. */
async function judged(output: unknown, value: DeliveryOrder | null | "absent", extra?: (x: Multi) => void) {
  const x = await multiHarness({ answers: [{ purpose: "split", output }], startAt: "split" });
  try {
    stateOrder(x, value);
    extra?.(x);
    await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
    const draft = readDraft(x.store, "r", 1);
    return { draft, schema: (x.fake.calls.accept[0]!.work as unknown as { responseSchema: unknown }).responseSchema, prompt: x.promptOf(0) };
  } finally { await x.dispose(); }
}

describe("multi split v7: a task's unit, the prompt and the schema sent (M2, M8, W1, W2)", () => {
  // W1. Mutation "prepare still sends SPLIT_JSON_SCHEMA_MULTI_V6" -> no `unit` property, red: under
  // additionalProperties:false a real agent could never write it, so every validator test would stay green for nothing.
  // M2 (split half). Mutation "buildSplitPrompt keeps multi v6 as the default" -> head is v6's, red.
  it("a multi group's split call is sent multi v7 and its schema, where `unit` is a task property and not required", async () => {
    const { draft, schema, prompt } = await judged(split(task("a", { unit: "U1" }), task("b", { unit: "U2", dependsOn: ["a"] })), SERIAL);
    expect(prompt.startsWith(`${SPLIT_INSTRUCTION_MULTI_V7}\n\n`)).toBe(true);
    expect(SPLIT_INSTRUCTION_MULTI_V7.split("\n", 1)[0]).toBe(SPLIT_PROMPT_HEAD_MULTI_V7);
    expect(schema).toEqual(SPLIT_JSON_SCHEMA_MULTI_V7);
    const item = (SPLIT_JSON_SCHEMA_MULTI_V7 as { properties: { tasks: { items: { properties: Record<string, unknown>; required: string[] } } } }).properties.tasks.items;
    expect(item.properties.unit).toEqual({ type: "string" });
    // M8 (Revision 1, S4). Mutation "add unit to required" -> red.
    expect(item.required).not.toContain("unit");
    expect(draft).toMatchObject({ state: "awaiting-review", reasons: [] });
    expect((draft.output as MultiSplitOutput).tasks.map((t) => (t as { unit?: string }).unit)).toEqual(["U1", "U2"]);
  });

  it("multi v7 adds the unit rule, its answer key, named baseline guidance and its head to multi v6", () => {
    expect(SPLIT_INSTRUCTION_MULTI_V7.split(SPLIT_MULTI_UNIT_RULE).length).toBe(2);
    expect(SPLIT_INSTRUCTION_MULTI_V7
      .replace(SPLIT_PROMPT_HEAD_MULTI_V7, SPLIT_PROMPT_HEAD_MULTI_V6)
      .replace(`${NAMED_BASELINE_SAMPLING_RULE}\n`, "")
      .replace(`${SPLIT_MULTI_UNIT_RULE}\n`, "")
      .replace(", \"unit\": optional, the id of the Delivery order unit this task does", "")).toBe(SPLIT_INSTRUCTION_MULTI_V6);
    expect(SPLIT_MULTI_UNIT_RULE).toContain("A task has at most one `unit`");
    const v6 = (SPLIT_JSON_SCHEMA_MULTI_V6 as { properties: { tasks: { items: { properties: Record<string, unknown> } } } }).properties.tasks.items.properties;
    expect(v6).not.toHaveProperty("unit");
  });

  // W2. Mutation "drop MULTI_V7 from carries" -> the redraft loses the person's feedback, red.
  it("a multi v7 redraft after the person's feedback still carries that feedback", () => {
    const output = split(task("a", { unit: "U1" })) as MultiSplitOutput;
    const rejected: DraftBody = { ...newDraft(1, 0), state: "rejected", feedback: "Keep U2 after U1.", output, reasons: [] };
    const invalid: DraftBody = { ...newDraft(2, 0), state: "invalid", output, reasons: ["delivery-order-unit-untasked:U2"] };
    const prompt = buildSplitPrompt({ document: "D.", overview: { canonicalJson: "{}", hash: "a".repeat(64) }, earlierDrafts: [rejected, invalid], multi: true });
    expect(prompt.startsWith(`${SPLIT_INSTRUCTION_MULTI_V7}\n`)).toBe(true);
    expect(prompt).toContain("\"feedback\":\"Keep U2 after U1.\",\"feedbackOnDraft\":1");
    // The hand-back shows each task's unit with no branch (the earlier-draft block sends tasks whole).
    expect(prompt).toContain("\"unit\":\"U1\"");
    expect(prompt).toContain(`delivery-order-unit-untasked:U2 -- ${explainSplitReason("delivery-order-unit-untasked:U2")!}`);
  });

  // M8. Mutation "remove the null fold" -> `unit: null` is refused by the schema, red. Revision 1 S4: defence in depth for
  // an agent whose call has no optional-null projection (ccloop strips codex's already).
  it("a task's `unit: null` is stored without the key; a draft with no unit parses to the same bytes (its hash is as before)", async () => {
    const { draft } = await judged(split(task("a", { unit: null }), task("b", { dependsOn: ["a"] })), null);
    expect(draft).toMatchObject({ state: "awaiting-review", reasons: [] });
    expect((draft.output as MultiSplitOutput).tasks[0]).not.toHaveProperty("unit");
    const plain = split(task("a"), task("b", { dependsOn: ["a"] }));
    expect(multiSplitOutputSchema.parse(plain)).toEqual(plain);
  });
});

describe("a multi split against the stated order (M3-M7)", () => {
  // M3. Mutation "evaluateMultiSplit passes no order" -> no reason, red. (Edits re-validate through the same call: M9.)
  it("U2's task does not reach U1's: delivery-order-missing:U1:U2; with the edge: none", async () => {
    expect(delivery((await judged(split(task("a", { unit: "U1" }), task("b", { unit: "U2" })), SERIAL)).draft.reasons)).toEqual(["delivery-order-missing:U1:U2"]);
    expect((await judged(split(task("a", { unit: "U1" }), task("b", { unit: "U2", dependsOn: ["a"] })), SERIAL)).draft).toMatchObject({ state: "awaiting-review", reasons: [] });
  });

  // M4. Mutation "direct dependsOn instead of the closure" -> delivery-order-missing:U1:U3, red.
  it("closure: U3's task reaches U1's only through a U2 task: no reason", async () => {
    const output = split(task("a", { unit: "U1" }), task("b", { unit: "U2", dependsOn: ["a"] }), task("c", { unit: "U3", dependsOn: ["b"] }));
    expect((await judged(output, order([[], [], ["U1"]]))).draft).toMatchObject({ state: "awaiting-review", reasons: [] });
  });

  // M5. Mutation "build the multi graph's write sets unqualified" -> the two-directory pair is serialized, red.
  it("parallel units: an explicit edge is `extra`; overlapping paths in one directory are `serialized`; the same path in two directories is free", async () => {
    const PAR = order([[], []], [["U1", "U2"]]);
    expect(delivery((await judged(split(task("a", { unit: "U1" }), task("b", { unit: "U2", dependsOn: ["a"] })), PAR)).draft.reasons)).toEqual(["delivery-order-extra:U1:U2"]);
    const oneDir = await judged(split(task("a", { unit: "U1", path: "README.md" }), task("b", { unit: "U2", path: "README.md" })), PAR);
    expect(oneDir.draft).toMatchObject({ state: "invalid", reasons: ["delivery-order-serialized:U1:U2"], layers: null });
    // Each task's only write, so each is its own primary: posts:README.md and alpha:README.md never conflict.
    const twoDirs = await judged(split(task("a", { unit: "U1", path: "README.md" }), task("b", { unit: "U2", dir: "alpha", path: "README.md" })), PAR);
    expect(twoDirs.draft).toMatchObject({ state: "awaiting-review", reasons: [] });
  });

  // M6 (Revision 1, S7). Mutation "pass the single code through unmapped" -> delivery-order-unit-missing, whose meaning
  // names `deliveryGraph` (a key a multi split does not have), red.
  it("listed units with no task are `unit-untasked`, one per unit; an extra task without unit is free; the meaning names `unit`", async () => {
    expect(delivery((await judged(split(task("a"), task("b", { dependsOn: ["a"] })), SERIAL)).draft.reasons))
      .toEqual(["delivery-order-unit-untasked:U1", "delivery-order-unit-untasked:U2"]);
    const output = split(task("a", { unit: "U1" }), task("b", { unit: "U2", dependsOn: ["a"] }), task("setup"));
    expect(delivery((await judged(output, order([[], ["U1"], ["U2"]]))).draft.reasons)).toEqual(["delivery-order-unit-untasked:U3"]);
    expect((await judged(output, SERIAL)).draft).toMatchObject({ state: "awaiting-review", reasons: [] });
    const meaning = explainSplitReason("delivery-order-unit-untasked:U3")!;
    expect(meaning).toContain("`unit: U3`");
    expect(meaning).not.toContain("deliveryGraph");
  });

  // M7. Mutation "read the order of the latest chain round that states one" (skipping a later null) -> the parallel split
  // is checked against round 1's serial order, red. A round written before multi v2 (key absent) checks nothing either.
  it("no stated order (null in the latest round, or the key absent): exactly today's reasons", async () => {
    const PARALLEL = split(task("a", { unit: "U1" }), task("b", { unit: "U2" }));
    const laterNull = await judged(PARALLEL, SERIAL, (x) => {
      const first = readRound(x.store, "r", 1);
      writeRound(x.store, "r", { ...first, roundNo: 2, result: { ...first.result!, deliveryOrder: null } });
    });
    expect(laterNull.draft).toMatchObject({ state: "awaiting-review", reasons: [] });
    expect((await judged(PARALLEL, "absent")).draft).toMatchObject({ state: "awaiting-review", reasons: [] });
  });
});

// Handoff open item (session f2558b8e, 2026-12-03; #548/#617/#501): an overlap-ordered edge the stated order needs was
// offered as a parallel candidate, and apply-parallel on it failed only at the re-validation (delivery-order-missing). A
// multi split has no unit graph of its own, so the stated order is the only delivery check that keeps an edge here.
describe("apply-parallel against the stated order (multi-directory)", () => {
  const OVERLAP = split(task("core", { path: "notes/**", unit: "U1" }), task("reads", { path: "notes/r.md", dependsOn: ["core"], unit: "U2" }),
    task("more", { path: "notes/m.md", dependsOn: ["core"], unit: "U3" }));
  const edit = (x: Multi, change: Record<string, unknown>) =>
    x.service.editRequirementDraft(x.command("requirement-draft-edit", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash, edit: change }));

  it("the edge U2 needs is not offered, --pair on it is refused naming U1:U2, and --all drops the rest and reports it kept", async () => {
    const x = await multiHarness({ answers: [{ purpose: "split", output: OVERLAP }], startAt: "split" });
    try {
      stateOrder(x, order([[], ["U1"], []]));
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      expect(readDraft(x.store, "r", 1)).toMatchObject({ state: "awaiting-review", reasons: [] });
      // mutation: the view passes parallelCandidates no order -> core -> reads listed too, red
      expect(readRequirementView(x.store, "e", "r").drafts[0]!.parallelCandidates).toEqual([{ before: "core", after: "more" }]);
      // mutation: editedSplit ignores the order -> refused later as draft-edit-invalid:delivery-order-missing:U1:U2, red
      expect(await edit(x, { kind: "apply-parallel-candidates", pairs: [{ before: "core", after: "reads" }] }))
        .toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:draft-edit-delivery-edge:core:reads:delivery-order-missing:U1:U2" } });
      expect(readDraft(x.store, "r", 1)).toMatchObject({ state: "awaiting-review", feedback: null });
      // mutation: drop keptForDelivery from the result -> red
      expect(await edit(x, { kind: "apply-parallel-candidates", all: true })).toMatchObject({ result: { kind: "requirement-draft-edited", draftNo: 1, nextDraftNo: 2,
        keptForDelivery: [{ before: "core", after: "reads", reasons: ["delivery-order-missing:U1:U2"] }] } });
      expect(Object.fromEntries((readDraft(x.store, "r", 2).output as MultiSplitOutput).tasks.map((t) => [t.taskId, t.dependsOn]))).toEqual({ core: [], reads: ["core"], more: [] });
      expect(readDraft(x.store, "r", 2)).toMatchObject({ state: "awaiting-review", reasons: [] });
      // mutation: drop the kept clause from the note -> the plain note, red
      expect(readDraft(x.store, "r", 1).feedback).toBe("person edit: dropped dependsOn core -> more (parallel candidates); kept 1 the delivery checks need: core -> reads (delivery-order-missing:U1:U2)");
    } finally { await x.dispose(); }
  });

  it("without a stated order every overlap candidate is offered, as before", async () => {
    const x = await multiHarness({ answers: [{ purpose: "split", output: OVERLAP }], startAt: "split" });
    try {
      stateOrder(x, null);
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      expect(readRequirementView(x.store, "e", "r").drafts[0]!.parallelCandidates).toEqual([{ before: "core", after: "reads" }, { before: "core", after: "more" }]);
      expect(await edit(x, { kind: "apply-parallel-candidates", all: true })).not.toHaveProperty("result.keptForDelivery");
    } finally { await x.dispose(); }
  });
});
