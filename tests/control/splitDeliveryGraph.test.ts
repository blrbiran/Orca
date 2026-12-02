import { describe, expect, it } from "vitest";
import { buildSplitPrompt, deliveryGraphProblems, explainSplitReason, SPLIT_INSTRUCTION_V8, SPLIT_INSTRUCTION_V9, withoutEmptySetup } from "../../src/control/requirementSplit.js";
import { splitOutputSchema, type SplitOutput } from "../../src/control/requirementSchemas.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";
import { newDraft } from "../../src/control/requirementRecords.js";
const newDraftFor = (draftNo: number) => newDraft(draftNo, 0);

// Split instruction v9 (spec 2026-11-23-split-instruction-v9-design.md, tester #385): the answer states the delivery
// graph the requirement gave it, and validateSplitDraft keeps the draft to that claim. Code cannot read prose, so the
// checks below are the model against its own `deliveryGraph` -- each a hand-back reason, not a refusal.
const base = VALID_SPLIT.tasks[0]!;
const task = (taskId: string, dependsOn: string[] = [], checks = ["node src/check.js"]) =>
  ({ ...base, taskId, title: taskId, targetPaths: ["src/a.js"], successCondition: "done", checks, dependsOn, traces: ["AC1"] });
const draft = (tasks: ReturnType<typeof task>[], deliveryGraph?: SplitOutput["deliveryGraph"]): SplitOutput =>
  ({ tasks, notes: "", ...(deliveryGraph === undefined ? {} : { deliveryGraph }) });

describe("split instruction v9 head and graph rule (#385)", () => {
  it("the v9 prompt says version 9 and carries the delivery-graph rule; v8's bytes are unchanged", () => {
    const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
    const v9 = buildSplitPrompt({ document: "D.", overview, earlierDrafts: [], instructionVersion: 9 });
    expect(v9.split("\n")[0]).toBe("Orca requirement split, instruction version 9.");
    expect(v9).toContain("deliveryGraph");
    // mutation: pick V8 for instructionVersion 9 -> the head assertion above is red.
    // A version-8 call keeps version 8's bytes: its head is version 8 and it never mentions the graph key.
    const v8 = buildSplitPrompt({ document: "D.", overview, earlierDrafts: [], instructionVersion: 8 });
    expect(v8.split("\n")[0]).toBe("Orca requirement split, instruction version 8.");
    expect(v8.startsWith(SPLIT_INSTRUCTION_V8)).toBe(true);
    expect(v8).not.toContain("deliveryGraph");
    expect(SPLIT_INSTRUCTION_V9).not.toBe(SPLIT_INSTRUCTION_V8);
  });
});

describe("a draft is checked against the delivery graph it claims (#385)", () => {
  it("a draft with no deliveryGraph passes untouched", () => {
    // mutation: flag a draft with no graph -> red
    expect(deliveryGraphProblems(draft([task("a")]))).toEqual([]);
  });

  it("names a task the graph does not claim", () => {
    // mutation: drop the unassigned loop -> red
    const output = draft([task("a"), task("b")], { units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }], independent: [], finalVerification: null });
    expect(deliveryGraphProblems(output)).toContain("delivery-graph-unit-unassigned:b");
  });

  it("refuses an edge outside the graph's order and accepts one inside it", () => {
    const graph: SplitOutput["deliveryGraph"] = {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }, { unit: "T2", taskIds: ["b"], dependsOn: [] }],
      independent: [["T1", "T2"]], finalVerification: null,
    };
    // mutation: allow every cross-unit edge -> the first assertion is red ("b" -> "a" leaks).
    expect(deliveryGraphProblems(draft([task("a"), task("b", ["a"])], graph))).toContain("delivery-graph-edge:b:a");
    // An edge the graph orders is fine: T2 follows T1.
    const ordered: SplitOutput["deliveryGraph"] = {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }, { unit: "T2", taskIds: ["b"], dependsOn: ["T1"] }],
      independent: [], finalVerification: null,
    };
    expect(deliveryGraphProblems(draft([task("a"), task("b", ["a"])], ordered))).toEqual([]);
  });

  it("refuses an edge between units the requirement calls independent", () => {
    const graph: SplitOutput["deliveryGraph"] = {
      units: [{ unit: "T2a", taskIds: ["a"], dependsOn: [] }, { unit: "T2b", taskIds: ["b"], dependsOn: [] }],
      independent: [["T2a", "T2b"]], finalVerification: null,
    };
    // mutation: drop the independence loop -> red
    expect(deliveryGraphProblems(draft([task("a"), task("b", ["a"])], graph))).toContain("delivery-graph-independent:b:a");
  });

  it("requires a wave-k unit to reach wave k-1, not only to avoid its own wave (#501)", () => {
    const graph: SplitOutput["deliveryGraph"] = {
      units: [
        { unit: "L1 schema", taskIds: ["schema"], dependsOn: [] },
        { unit: "L2 apply", taskIds: ["apply"], dependsOn: ["L1 schema"] },
        { unit: "L3 audit", taskIds: ["audit"], dependsOn: ["L1 schema"] },
        { unit: "L3 cli", taskIds: ["cli"], dependsOn: ["L2 apply"] },
      ],
      independent: [["L1 schema"], ["L2 apply"], ["L3 audit", "L3 cli"]], finalVerification: null,
    };
    const output = draft([task("schema"), task("apply", ["schema"]), task("audit", ["schema"]), task("cli", ["apply"])], graph);
    // mutation: drop the wave loop -> the audit unit is accepted beside Layer 2, red
    expect(deliveryGraphProblems(output)).toContain("delivery-graph-layer:audit:L3 audit");
    expect(deliveryGraphProblems(output)).not.toContain("delivery-graph-layer:cli:L3 cli");
  });

  it("a final-verification claim must actually run the suite; the positive shape passes", () => {
    const bad = draft([task("a", [], ["node src/check.js"])], {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }], independent: [], finalVerification: "a",
    });
    // mutation: accept any finalVerification task -> red
    expect(deliveryGraphProblems(bad)).toContain("delivery-graph-final-verification:a:command-not-recognized");
    const good = draft([task("a", [], ["npm test"])], {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }], independent: [], finalVerification: "a",
    });
    expect(deliveryGraphProblems(good)).toEqual([]);
  });

  it.each(["npm test || true", "npm test; exit 0", "grep -q 'npm test' README.md"])("does not count %s as final verification (#536)", (check) => {
    const output = draft([task("a", [], [check])], {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }], independent: [], finalVerification: "a",
    });
    const reason = deliveryGraphProblems(output)[0]!;
    expect(reason).toBe("delivery-graph-final-verification:a:command-not-recognized");
    expect(explainSplitReason(reason)).toContain("Orca retries a red full-suite check");
  });

  it.each(["node --test", "go test ./...", "npm test && true", "npm run test:full"])("recognizes %s without masking a failing suite (#536)", (check) => {
    const output = draft([task("a", [], [check])], {
      units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }], independent: [], finalVerification: "a",
    });
    expect(deliveryGraphProblems(output)).toEqual([]);
  });
});

describe("what the split schema requires of a deliveryGraph still fails when missing (session f2558b8e)", () => {
  // `independent`, `finalVerification` and a unit's `dependsOn` default to their empty values (the JSON schema the model
  // is given leaves them optional); `units`, and each unit's `unit` and `taskIds`, it requires -- a graph without them
  // says nothing checkable, so it stays a schema refusal, as evaluateSplit reads the answer.
  const parse = (deliveryGraph: unknown) => splitOutputSchema.safeParse(withoutEmptySetup({ tasks: VALID_SPLIT.tasks, notes: "", deliveryGraph }));
  const issue = (deliveryGraph: unknown) => { const r = parse(deliveryGraph); return r.success ? null : `${r.error.issues[0]!.path.join(".")}:${r.error.issues[0]!.message}`; };
  const id = VALID_SPLIT.tasks[0]!.taskId;
  it("fills the three optional keys with their empty values", () => {
    const r = parse({ units: [{ unit: "U1", taskIds: [id] }] });
    expect(r.success && r.data.deliveryGraph).toEqual({ units: [{ unit: "U1", taskIds: [id], dependsOn: [] }], independent: [], finalVerification: null });
  });
  it("refuses a graph with no units, a unit with no taskIds or no name, and a null where a list is meant", () => {
    // mutation: default `units` (or `taskIds`) too -> the matching line is null, red
    expect(issue({ independent: [] })).toBe("deliveryGraph.units:Required");
    expect(issue({ units: [{ unit: "U1" }] })).toBe("deliveryGraph.units.0.taskIds:Required");
    expect(issue({ units: [{ taskIds: [id] }] })).toBe("deliveryGraph.units.0.unit:Required");
    expect(issue({ units: [{ unit: "U1", taskIds: [id] }], independent: null })).toBe("deliveryGraph.independent:Expected array, received null");
  });
});

describe("a codex split's required-nullable deliveryGraph is folded before the strict schema (#385)", () => {
  it("drops a null or empty-units deliveryGraph, and keeps a real one", () => {
    // #358: codex's strict projection makes an optional key required-nullable, so the model answers `"deliveryGraph": null`
    // when it names no units. The strict schema would refuse the whole call; the fold folds it away.
    // mutation: return raw for a null graph -> the first assertion is red (the key survives).
    const base = { tasks: VALID_SPLIT.tasks, notes: "" };
    expect(Object.hasOwn(withoutEmptySetup({ ...base, deliveryGraph: null }) as object, "deliveryGraph")).toBe(false);
    expect(Object.hasOwn(withoutEmptySetup({ ...base, deliveryGraph: { units: [], independent: [], finalVerification: null } }) as object, "deliveryGraph")).toBe(false);
    const real = { units: [{ unit: "T1", taskIds: [VALID_SPLIT.tasks[0]!.taskId], dependsOn: [] }], independent: [], finalVerification: null };
    expect(withoutEmptySetup({ ...base, deliveryGraph: real })).toMatchObject({ deliveryGraph: real });
  });
});

describe("declared unit order (#534 #548)", () => {
  it("requires each task to follow each declared predecessor unit even without independent groups", () => {
    const graph = { units: [
      { unit: "schema", taskIds: ["schema"], dependsOn: [] },
      { unit: "apply", taskIds: ["first", "second"], dependsOn: ["schema"] },
    ], independent: [], finalVerification: null };
    expect(deliveryGraphProblems(draft([task("schema"), task("first", ["schema"]), task("second")], graph)))
      .toEqual(["delivery-graph-task-order:second:schema"]);
    expect(deliveryGraphProblems(draft([task("schema"), task("first", ["schema"]), task("second", ["first"])], graph)))
      .toEqual([]);
  });

  it("waits for all tasks in a predecessor unit", () => {
    const graph = { units: [
      { unit: "schema", taskIds: ["core", "migration"], dependsOn: [] },
      { unit: "apply", taskIds: ["apply"], dependsOn: ["schema"] },
    ], independent: [], finalVerification: null };
    expect(deliveryGraphProblems(draft([task("core"), task("migration"), task("apply", ["core"])], graph)))
      .toContain("delivery-graph-task-order:apply:schema");
  });

  it.each([[], [{ unit: "schema", taskIds: [], dependsOn: [] }]])("rejects a predecessor without a task (%j)", (...units) => {
    const output = draft([task("apply")], { units: [
      ...units, { unit: "apply", taskIds: ["apply"], dependsOn: ["schema"] },
    ], independent: [], finalVerification: null });
    expect(deliveryGraphProblems(output)).toContain("delivery-graph-predecessor-without-tasks:apply:schema");
  });

  it("rejects transitive dependencies within the first independent group", () => {
    const output = draft([task("a"), task("b", ["a"]), task("c", ["b"])], {
      units: [
        { unit: "one", taskIds: ["a"], dependsOn: [] },
        { unit: "two", taskIds: ["b"], dependsOn: ["one"] },
        { unit: "three", taskIds: ["c"], dependsOn: ["two"] },
      ], independent: [["one", "three"]], finalVerification: null,
    });
    expect(deliveryGraphProblems(output)).toEqual(["delivery-graph-independent-order:three:one"]);
  });

  it("keeps numbered unit names as labels", () => {
    expect(deliveryGraphProblems(draft([task("a"), task("b")], { units: [
      { unit: "Stage 1", taskIds: ["a"], dependsOn: [] },
      { unit: "Stage 2", taskIds: ["b"], dependsOn: [] },
    ], independent: [], finalVerification: null }))).toEqual([]);
  });

  it("explains how to repair a missing unit edge and a wave mismatch (#515 #551)", () => {
    expect(explainSplitReason("delivery-graph-task-order:second:schema")).toContain("task `second`");
    expect(explainSplitReason("delivery-graph-edge:second:first")).toContain("dependsOn");
    expect(explainSplitReason("delivery-graph-layer:apply:Stage 2")).toContain("previous wave");
  });
});

// Tester #551/#515: a task naming a unit two layers back (already reached through its own unit's order) was handed back
// with delivery-graph-edge, though the edge changes nothing; and the hand-back carried only the earlier draft's tasks,
// so the model rewrote a unit graph it could not see. The edge rule now reads the unit graph's closure, and a v9
// revision carries the earlier draft's deliveryGraph.
describe("a redundant edge to an earlier layer, and the graph in the hand-back (#551)", () => {
  const chain: SplitOutput["deliveryGraph"] = {
    units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }, { unit: "T2", taskIds: ["b"], dependsOn: ["T1"] }, { unit: "T3", taskIds: ["c"], dependsOn: ["T2"] }],
    independent: [], finalVerification: null,
  };
  it("accepts an edge to a unit the task's unit reaches transitively", () => {
    // mutation: allow only the unit's direct dependsOn again -> delivery-graph-edge:c:a, red
    expect(deliveryGraphProblems(draft([task("a"), task("b", ["a"]), task("c", ["b", "a"])], chain))).toEqual([]);
  });
  it("still refuses an edge to a unit the task's unit does not reach", () => {
    const later: SplitOutput["deliveryGraph"] = { ...chain!, units: [{ unit: "T1", taskIds: ["a"], dependsOn: [] }, { unit: "T2", taskIds: ["b"], dependsOn: [] }] };
    // mutation: allow every cross-unit edge -> no problem, red
    expect(deliveryGraphProblems(draft([task("a"), task("b", ["a"])], later))).toContain("delivery-graph-edge:b:a");
  });
  it("a v9 revision carries the earlier draft's deliveryGraph; a v8 one keeps its bytes", () => {
    const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
    const earlier = { ...newDraftFor(1), state: "invalid", output: draft([task("a")], chain), reasons: ["delivery-graph-layer:a:T1"] } as never;
    const v9 = buildSplitPrompt({ document: "D.", overview, earlierDrafts: [earlier], instructionVersion: 9 });
    // mutation: drop the graph from the earlier-draft block -> red
    expect(v9).toContain('"deliveryGraph":{"units":[{"unit":"T1"');
    const v8 = buildSplitPrompt({ document: "D.", overview, earlierDrafts: [earlier], instructionVersion: 8 });
    expect(v8).not.toContain('"deliveryGraph"');
  });
});
