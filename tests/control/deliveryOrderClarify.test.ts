import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { flowClarifyInstruction } from "../../src/control/clarifyHost.js";
import {
  buildClarifyPrompt, CLARIFY_INSTRUCTION_MULTI_V1, CLARIFY_INSTRUCTION_MULTI_V2, CLARIFY_INSTRUCTION_V3, CLARIFY_JSON_SCHEMA, CLARIFY_JSON_SCHEMA_V5, CLARIFY_PROMPT_HEAD,
  CLARIFY_INSTRUCTION_MULTI_V4, CLARIFY_INSTRUCTION_V6, CLARIFY_INSTRUCTION_V7, CLARIFY_PROMPT_HEAD_V6, CLARIFY_PROMPT_HEAD_V7, REAL_DATA_RULE,
  CLARIFY_INSTRUCTION_V5, CLARIFY_PROMPT_HEAD_V5, classifyClarifyOutput, CLOSING_NOTE, CLOSING_NOTE_V5, DELIVERY_ORDER_RULE,
} from "../../src/control/requirementClarify.js";
import { newRound } from "../../src/control/requirementRecords.js";
import { requirementSummaryOf } from "../../src/panel/controlViews.js";
import { buildSplitPrompt } from "../../src/control/requirementSplit.js";
import { FEEDBACK_CLARIFY_CAPS, FEEDBACK_CLARIFY_INSTRUCTION } from "../../src/flow/feedback/host.js";
import { multiHarness } from "./fixtures/multiRequirement.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE, ROUND_TWO } from "./fixtures/requirementOutputs.js";

/**
 * Tester #548 (design 2026-12-01-delivery-order-at-consensus-design.md, as amended by its "Review round 1"): the only
 * delivery graph Orca held was the split's own claim, so a split that dropped an edge from both its unit graph and its
 * tasks passed. Every single-directory clarify round (instruction v5) now writes the requirement's stated delivery order
 * next to its criteria, code numbers its units U1..Un, and the round that consensus closes over freezes it. A multi-
 * directory round, the flow host and the feedback host never see the key (A2).
 */

/** Four units as a requirement names them: model, then store, then a CLI and docs in parallel. */
const ORDER = {
  units: [
    { key: "model", name: "Layer 1: the policy model", after: [] },
    { key: "store", name: "Layer 2: the store", after: ["model"] },
    { key: "cli", name: "Layer 3: the CLI", after: ["store"] },
    { key: "docs", name: "Layer 3: the docs", after: ["store"] },
  ],
  independent: [["cli", "docs"]],
};
const STORED = {
  units: [
    { id: "U1", name: "Layer 1: the policy model", after: [] }, { id: "U2", name: "Layer 2: the store", after: ["U1"] },
    { id: "U3", name: "Layer 3: the CLI", after: ["U2"] }, { id: "U4", name: "Layer 3: the docs", after: ["U2"] },
  ],
  independent: [["U3", "U4"]],
};
const withOrder = (order: unknown) => ({ ...ROUND_ONE, deliveryOrder: order });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const promptAt = (x: { fake: { calls: { accept: Array<{ work: { kind: string } }> } } }, index: number): string => (x.fake.calls.accept[index]!.work as unknown as { prompt: string }).prompt;
const schemaAt = (x: { fake: { calls: { accept: Array<{ work: { kind: string } }> } } }, index: number): unknown => (x.fake.calls.accept[index]!.work as unknown as { responseSchema: unknown }).responseSchema;

describe("a v5 round stores the stated order by unit id (#548 criterion 1, A5)", () => {
  // Criterion 1. Mutation "store the model's keys" (no U<i> rewrite) -> the ids below are the keys, red.
  it("the order is stored with ids U1..Un and `after`/`independent` rewritten to ids", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.round(1).result!.deliveryOrder).toEqual(STORED);
    } finally { await x.dispose(); }
  });

  // A5: the schema sent requires the key, but an absent key with no earlier order is stored as null, so every existing
  // fixture stays valid (review of the branch, item 2: with an earlier order, absent carries it forward -- below).
  // `units: []` folds to null as an empty deliveryGraph does. Mutation "absent stays absent" -> `undefined`, red.
  it("an absent key and an empty unit list are both stored as null (no stated order)", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.round(1).result).toHaveProperty("deliveryOrder", null);
    } finally { await x.dispose(); }
    const context = { roundNo: 1, requirementId: "a".repeat(32), earlierQuestionIds: [], deliveryOrder: true as const };
    const empty = classifyClarifyOutput(withOrder({ units: [], independent: [] }), context);
    expect(empty.ok && empty.result.deliveryOrder).toBeNull();
  });
});

describe("an absent key carries the order forward; only an explicit null clears it (#548 review of the branch, item 2)", () => {
  type Harness = Awaited<ReturnType<typeof requirementHarness>>;
  const answerAll = (x: Harness) => {
    const result = x.round(1).result!;
    x.service.answerRequirement(x.command("requirement-answer", { roundNo: 1, answers: result.questions.map((q) => ({ id: q.id, kind: "recommended" })),
      glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: true })) }));
  };
  // Controller decision: a v5 answer that omits the key must not silently clear an order the person already saw.
  // Mutation "absent => null" (A5 as first built) -> round 2 stores null, red.
  it("round 2 without the key keeps round 1's stored order", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }, { purpose: "clarify", output: ROUND_TWO }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      answerAll(x);
      await x.until(() => x.round(2).state === "awaiting-answers");
      expect(x.round(2).result!.deliveryOrder).toEqual(STORED);
      expect(requirementSummaryOf(x.store, "r")).not.toHaveProperty("deliveryOrderDropped");
    } finally { await x.dispose(); }
  });

  // Mutation "explicit null carries forward too" -> round 2 keeps the order and no warning, red.
  it("round 2 with an explicit null clears it, and the summary says the order was dropped", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }, { purpose: "clarify", output: { ...ROUND_TWO, deliveryOrder: null } }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      answerAll(x);
      await x.until(() => x.round(2).state === "awaiting-answers");
      expect(x.round(2).result).toHaveProperty("deliveryOrder", null);
      expect(requirementSummaryOf(x.store, "r").deliveryOrderDropped).toEqual({ stated: 1, latest: 2 });
    } finally { await x.dispose(); }
  });
});

describe("the classifier refuses an order code cannot hold (#548 criterion 2)", () => {
  const dup = { ...ORDER, units: [...ORDER.units, { key: "cli", name: "again", after: [] }] };
  const unknown = { ...ORDER, units: [ORDER.units[0]!, { ...ORDER.units[1]!, after: ["schema"] }] };
  const cycle = { units: [{ key: "a", name: "A", after: ["b"] }, { key: "b", name: "B", after: ["a"] }], independent: [] };
  // A -> B -> C, with A and C declared parallel: ordered only through B.
  const third = { units: [{ key: "a", name: "A", after: [] }, { key: "b", name: "B", after: ["a"] }, { key: "c", name: "C", after: ["b"] }], independent: [["a", "c"]] };

  // Mutation "drop the cycle check" -> the third call is valid, red.
  it("a duplicate key, an unknown key and a cycle are each invalid with their own reason, retried through recordClarify", async () => {
    const x = await requirementHarness({ answers: [dup, unknown, cycle].map((order) => ({ purpose: "clarify" as const, output: withOrder(order) })) });
    try {
      await x.until(() => x.round(1).state === "failed");
      expect(x.round(1).calls.map((call) => [call.outcome, call.reason])).toEqual([
        ["invalid", "delivery-order-duplicate-key"], ["invalid", "delivery-order-unknown-unit:schema"], ["invalid", "delivery-order-cycle:a"],
      ]);
    } finally { await x.dispose(); }
  });

  // Review of the branch, item 3. Mutation "drop the duplicate-name check" -> the order is accepted with two units of one name, red.
  it("two units with one name are refused", () => {
    const twice = { units: [{ key: "a", name: "Layer 1", after: [] }, { key: "b", name: "Layer 1", after: ["a"] }], independent: [] };
    expect(classifyClarifyOutput(withOrder(twice), { roundNo: 1, requirementId: "a".repeat(32), earlierQuestionIds: [], deliveryOrder: true }))
      .toEqual({ ok: false, reason: "delivery-order-duplicate-name:Layer 1" });
  });

  // Mutation "check independence on direct `after` only" -> A and C are not directly ordered, the first call is valid, red.
  it("two units of one parallel group ordered through a third are invalid; the retry lands", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: withOrder(third) }, { purpose: "clarify", output: withOrder(ORDER) }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.round(1).calls.map((call) => [call.outcome, call.reason])).toEqual([["invalid", "delivery-order-independent-ordered:a:c"], ["valid", null]]);
    } finally { await x.dispose(); }
  });
});

describe("only the single-directory requirement host takes the key (#548 criteria 3, 4, 16; A2, A9)", () => {
  // Criterion 3 (second half; the first half is superseded by A5). Mutation "pass the option to every host" (the
  // classifier takes the order by default) -> the flow and feedback classifications accept the key, red.
  it("the flow-host and feedback-host classifiers still refuse an output that carries deliveryOrder", () => {
    const flow = classifyClarifyOutput(withOrder(ORDER), { roundNo: 1, requirementId: "a".repeat(32), earlierQuestionIds: [] });
    const feedback = classifyClarifyOutput({ ...withOrder(ORDER), glossary: [], adrs: [], classification: undefined }, { roundNo: 1, requirementId: "a".repeat(32), earlierQuestionIds: [], caps: FEEDBACK_CLARIFY_CAPS });
    for (const result of [flow, feedback]) expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^schema::Unrecognized key/) });
  });

  // Criterion 4: goldens pinned on main at d393ee5d (unmodified source, `npx tsx` over these same inputs).
  const PINNED = {
    v3: "cdab7affb3aacb5470a07282c9a56c6416af3fbfc7fdac9788423260830c8ae6", multi: "a270ad72ed84fc0d11d1493efe09aa33457099376ce5ee54337b06076bc160f9",
    schema: "e43d2f64ca1e741c6ec0802e4f6ad5084e6cd2328b8af5c6c9bc0e9e7f87aa34", flow: "c8520134b9c780066f436c86273930973f587569d731a5ca0c532d507089f272",
    feedback: "3f16d640d079813125c15a280a73ec53c068cb87698a5960502ad505c8b9a845", closing: "c98627965fca18900c66979125a0d864b34765ff111c9272da63b7e0ffbbb93e",
    split5: "fa06f7d742e3a26f12aebc8e84d0d9baf90447f495e2aba2b635405e908449a2", split6: "4cc4a0957423bbb63e77711739a40d45d134b222d7200e2c2e10c7656eff1cb9",
    split7: "c7e091cdb1c1f0668e035d60fda07ef94716acba68df37908c3eb3e76d741cea", split8: "8afb270e55f77417f54d754fb698f4bdd7ef8330c4d569a921a70aa33bd737a3",
    split9: "6022d82a238449e099b44639ac1e3d459c7386f8faa5d81aac2eb59fff69e0e8", multi5: "2ec53297b3a0dc9d4e28cd308b4d6a6787b65b6e9db857ff9ecf0daf74dfed1f",
    multi6: "f035c5d70338e61292ed00b0f88686f274f26158b6acf9cc96f9967a528c3e08",
    multiRound2: "11a57e08d9d29a1bd8b8656fe21cc98d085f75a1262c8cf8a7378ad54ddb2763", multiClosing: "5f769c1990deab4f31815426cc71af497ec173b54d3b890449f0e80db8d79674",
  };
  it("the older instructions, schemas, flow and feedback frames, split v5..v9 and multi v5/v6 keep their bytes", () => {
    const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
    expect(sha(CLARIFY_INSTRUCTION_V3)).toBe(PINNED.v3);
    expect(sha(CLARIFY_INSTRUCTION_MULTI_V1)).toBe(PINNED.multi);
    expect(sha(JSON.stringify(CLARIFY_JSON_SCHEMA))).toBe(PINNED.schema);
    expect(sha(flowClarifyInstruction({ background: "B.", focus: null, sections: ["One"], zeroRound: false }))).toBe(PINNED.flow);
    expect(sha(FEEDBACK_CLARIFY_INSTRUCTION)).toBe(PINNED.feedback);
    expect(sha(CLOSING_NOTE)).toBe(PINNED.closing);
    for (const v of [5, 6, 7, 8, 9] as const) expect(sha(buildSplitPrompt({ document: "D.", overview, earlierDrafts: [], instructionVersion: v }))).toBe(PINNED[`split${v}`]);
    for (const v of [5, 6] as const) expect(sha(buildSplitPrompt({ document: "D.", overview, earlierDrafts: [], multi: true, instructionVersion: v }))).toBe(PINNED[`multi${v}`]);
  });

  // A10: a multi round 2 (an earlier round without the key) and the multi closing note keep their bytes.
  it("a multi-directory round-2 prompt and closing prompt keep their bytes", () => {
    const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
    const earlier = [{ ...newRound(1), state: "answered" as const, result: { slug: "x", statement: "S.", acceptanceCriteria: [{ id: "AC1", text: "C." }], questions: [], frontierEmpty: true, openBranches: [], glossary: [], adrs: [] }, answers: [], glossaryDecisions: [], adrDecisions: [] }];
    const base = { idea: "A fixed idea.", contentLanguage: "en" as const, overview, earlier, retryReason: null, limits: { roundNo: 2, classification: null, roundCap: 3 }, frame: { instruction: CLARIFY_INSTRUCTION_MULTI_V1, contextName: "project-overview" } };
    expect(sha(buildClarifyPrompt(base))).toBe(PINNED.multiRound2);
    expect(sha(buildClarifyPrompt({ ...base, closing: true }))).toBe(PINNED.multiClosing);
  });

  // Review of the #548 branch, item 1: the C7 golden was regenerated for v5, so the bytes a v4 round-2 prompt carries for
  // an answered earlier round (one recommended answer, one typed, an accepted and a rejected glossary entry) -- the part
  // the `"deliveryOrder" in result` branch of earlierRounds could disturb -- are pinned here, on main at d393ee5d (`npx tsx`
  // over these same inputs in a fresh `git clone --local` at that commit). Mutation "always emit the key" -> red.
  it("a v4 and a multi-directory round 2 after an answered round keep their bytes", () => {
    const overview = { canonicalJson: "{}", hash: "b".repeat(64) };
    const result = { slug: "x", statement: "S.", acceptanceCriteria: [{ id: "AC1", text: "C." }],
      questions: [{ id: "R1.Q1", key: "a", question: "Q1?", recommendedAnswer: "Yes", why: "W.", dependsOn: [] }, { id: "R1.Q2", key: "b", question: "Q2?", recommendedAnswer: "No", why: "W.", dependsOn: ["R1.Q1"] }],
      frontierEmpty: false, openBranches: [], glossary: [{ id: "R1.G1", term: "note", definition: "A page." }, { id: "R1.G2", term: "folder", definition: "Rejected." }], adrs: [] };
    const earlier = [{ ...newRound(1), state: "answered" as const, result, answers: [{ id: "R1.Q1", kind: "recommended" as const, text: "Yes" }, { id: "R1.Q2", kind: "text" as const, text: "Only on Sundays" }],
      glossaryDecisions: [{ id: "R1.G1", accept: true }, { id: "R1.G2", accept: false }], adrDecisions: [] }];
    const base = { idea: "A fixed idea.", contentLanguage: "en" as const, overview, earlier, retryReason: null, limits: { roundNo: 2, classification: null, roundCap: 3 } };
    expect(sha(buildClarifyPrompt(base))).toBe("6177ae5c385b24aaff5ce790a8a32a560d00298058b2b096d0c57081499d600e");
    expect(sha(buildClarifyPrompt({ ...base, frame: { instruction: CLARIFY_INSTRUCTION_MULTI_V1, contextName: "project-overview" } }))).toBe("b306158f06c466720df5d6c5bb734c73e9151039b8b2fdc2815a0e02b24d53fc");
  });

  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("a single-directory round is sent the v7 head and the v5 schema, which requires deliveryOrder as object-or-null", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(promptAt(x, 0).split("\n", 1)[0]).toBe(CLARIFY_PROMPT_HEAD_V7);
      expect(promptAt(x, 0)).toContain("When the idea spells out a function signature in code");
      expect(schemaAt(x, 0)).toEqual(CLARIFY_JSON_SCHEMA_V5);
      const v5 = CLARIFY_JSON_SCHEMA_V5 as { required: string[]; properties: { deliveryOrder: { anyOf: Array<{ type: string }> } } };
      expect(v5.required).toContain("deliveryOrder");
      expect(v5.properties.deliveryOrder.anyOf.map((entry) => entry.type)).toEqual(["object", "null"]);
      // Each of V5's three additions to V4's text is there (a replace that misses its target would leave V4's bytes).
      expect(CLARIFY_INSTRUCTION_V5).toContain(`## Delivery order\n\n${DELIVERY_ORDER_RULE}\n\n## Size and limits`);
      expect(CLARIFY_INSTRUCTION_V5).toContain("  \"deliveryOrder\": null, or { \"units\": [ { \"key\"");
      expect(CLARIFY_INSTRUCTION_V5).toContain("the statement, acceptance criteria and delivery order (`deliveryOrder`");
      expect(CLARIFY_INSTRUCTION_V5.replace(CLARIFY_PROMPT_HEAD_V5, CLARIFY_PROMPT_HEAD).length).toBeGreaterThan(CLARIFY_INSTRUCTION_V3.length);
    } finally { await x.dispose(); }
  });

  // human 2026-12-02 (relayed by the controller, session b1bc857e): option B -- multi-directory requirements state the
  // order too. This replaces 12-01 criterion 16 and criterion 4's "a multi round with the v4 head" (spec
  // 2026-12-02-multi-dir-delivery-order-design.md Revision 1, R1.2): a multi round now gets clarify multi v2 (v5's text with
  // the several-directories sentence) and the v5 schema, and its order is stored with ids, as a single-directory round's is.
  // M1 mutation "leave deliveryOrder off MULTI_DIR_FRAME" -> the v4 head and schema are sent and the key refused, red.
  // M2 mutation "point MULTI_DIR_FRAME at CLARIFY_INSTRUCTION_V5" -> the several-directories sentence is missing, red.
  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("a multi-directory round is sent multi v4 (v7 head, several directories) and the v5 schema, and stores the order with ids", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }] });
    try {
      await x.open();
      await x.until(() => x.round(1).state === "awaiting-answers");
      const prompt = x.promptOf(0);
      expect(prompt.split("\n", 1)[0]).toBe(CLARIFY_PROMPT_HEAD_V7);
      expect(prompt.startsWith(`${CLARIFY_INSTRUCTION_MULTI_V4}\n`)).toBe(true);
      expect(prompt).toContain("When the idea spells out a function signature in code");
      expect(prompt).toContain("for a project made of several directories (repositories or folders), listed in order; the first is the primary");
      expect(prompt).not.toContain("for one software repository");
      expect(prompt).toContain("<<<ORCA-DATA project-overview ");
      expect(prompt).toContain(`## Delivery order\n\n${DELIVERY_ORDER_RULE}`);
      expect(schemaAt(x, 0)).toEqual(CLARIFY_JSON_SCHEMA_V5);
      expect(x.round(1).calls.map((call) => call.outcome)).toEqual(["valid"]);
      expect(x.round(1).result!.deliveryOrder).toEqual(STORED);
    } finally { await x.dispose(); }
  });

  // M1 (omission rules on the multi frame). Mutation "leave deliveryOrder off MULTI_DIR_FRAME" -> the explicit null is
  // refused as an unknown key, red. The text check pins multi v2 as v5 with exactly the one sentence replaced.
  it("a multi round with an explicit null stores null; multi v2 is v5 with one sentence replaced", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: withOrder(null) }] });
    try {
      await x.open();
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.round(1).result!.deliveryOrder).toBeNull();
    } finally { await x.dispose(); }
    expect(CLARIFY_INSTRUCTION_MULTI_V2.replace("for a project made of several directories (repositories or folders), listed in order; the first is the primary", "for one software repository"))
      .toBe(CLARIFY_INSTRUCTION_V5);
  });

  // #806 (spec 2026-12-25-real-data-criterion-design.md I1, I2). Mutation "drop the REAL_DATA_RULE replace from V7" -> the
  // rule is missing, red; mutation "build multi v4 on v6" -> red on the second line.
  it("v7 is v6 plus the real-data rule, once, in both frames", () => {
    expect(CLARIFY_INSTRUCTION_V7.split(REAL_DATA_RULE)).toHaveLength(2);
    expect(CLARIFY_INSTRUCTION_MULTI_V4.split(REAL_DATA_RULE)).toHaveLength(2);
    expect(CLARIFY_INSTRUCTION_V7.replace(CLARIFY_PROMPT_HEAD_V7, CLARIFY_PROMPT_HEAD_V6).replace(`## Data another program writes\n\n${REAL_DATA_RULE}\n\n`, "")).toBe(CLARIFY_INSTRUCTION_V6);
  });

  // M10 (narrowed by Revision 1). Mutation "leave deliveryOrder off MULTI_DIR_FRAME" -> the closing prompt carries
  // CLOSING_NOTE (statement and criteria only), red.
  it("a multi closing round's prompt asks for the delivery order too (CLOSING_NOTE_V5)", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }, { purpose: "clarify", output: ROUND_TWO }] });
    try {
      await x.open();
      await x.until(() => x.round(1).state === "awaiting-answers");
      const result = x.round(1).result!;
      x.service.answerRequirement(x.command("requirement-answer", { roundNo: 1, finish: true, glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: true })),
        answers: result.questions.map((q, i) => (i === 0 ? { id: q.id, kind: "text", text: "Keep the CLI after the store" } : { id: q.id, kind: "recommended" })) }));
      await x.until(() => x.fake.calls.accept.length > 1);
      expect(x.promptOf(1)).toContain(CLOSING_NOTE_V5);
    } finally { await x.dispose(); }
  });
});

describe("the next round sees the order, and the closing note names it (#548 A1, A2, A10; #542 composition)", () => {
  // A1/A10. Mutation "drop deliveryOrder from earlierRounds" -> round 2's rounds block has no order, red.
  it("round 2's rounds block carries round 1's stored order", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: withOrder(ORDER) }, { purpose: "clarify", output: ROUND_TWO }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const result = x.round(1).result!;
      x.service.answerRequirement(x.command("requirement-answer", { roundNo: 1, answers: result.questions.map((q) => ({ id: q.id, kind: "recommended" })),
        glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: true })) }));
      await x.until(() => x.round(2).state !== "drafting");
      const rounds = /<<<ORCA-DATA rounds ([0-9a-f]{16})\n([\s\S]*?)\nORCA-DATA rounds \1>>>/.exec(promptAt(x, 1))!;
      expect((JSON.parse(rounds[2]!) as Array<Record<string, unknown>>)[0]!.deliveryOrder).toEqual(STORED);
    } finally { await x.dispose(); }
  });

  it("the single-directory closing note asks for the delivery order too; the multi note is #542's", () => {
    expect(CLOSING_NOTE_V5).toBe(CLOSING_NOTE.replace("Rewrite the statement and acceptance criteria so", "Rewrite the statement, acceptance criteria and delivery order so"));
    expect(CLOSING_NOTE_V5).not.toBe(CLOSING_NOTE);
    const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
    const base = { idea: "I.", contentLanguage: "en" as const, overview, earlier: [], retryReason: null, limits: { roundNo: 2, classification: null, roundCap: 3 }, closing: true as const };
    const single = buildClarifyPrompt({ ...base, frame: { instruction: "V5.", contextName: "repository-overview", deliveryOrder: true } });
    expect(single).toContain(CLOSING_NOTE_V5);
    expect(buildClarifyPrompt({ ...base, frame: { instruction: CLARIFY_INSTRUCTION_MULTI_V1, contextName: "project-overview" } })).toContain(CLOSING_NOTE);
  });
});
