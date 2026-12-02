import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLARIFY_INSTRUCTION_MULTI_V1, CLOSING_NOTE, CLOSING_NOTE_V5, buildClarifyPrompt } from "../../src/control/requirementClarify.js";
import { latestRound, newRound, readRequirementGroup } from "../../src/control/requirementRecords.js";
import { roundBodySchema } from "../../src/control/requirementSchemas.js";
import { commandSuccessObjectSchema } from "../../src/control/webProtocol.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { CLASSIFICATION, ROUND_ONE, VALID_SPLIT } from "./fixtures/requirementOutputs.js";

/**
 * Tester #542 (design 2026-12-01-final-answers-reach-criteria-design.md, "Revision 2" as amended by "Review of revision
 * 2"): a round's criteria are written BEFORE the person answers it, so the answers of the round that ends clarification
 * never reached any criterion -- the tester's free-text answer ("keep Layer 4 parallel") was contradicted by AC1 and ten
 * tasks ran to a criterion nobody agreed to. When that round carries a `text` answer, Orca now writes one more round, a
 * *closing round* (`closing: true`), whose call folds the answers into the statement and criteria and asks nothing; it
 * lands awaiting answers like any round, and the person ends clarification from it. Numbers below are the design's R2.5.
 */

type Harness = Awaited<ReturnType<typeof requirementHarness>>;
/** What a closing call writes: the answers folded in, nothing asked, the frontier empty. */
const CLOSING = {
  statement: "People can export a note as a CommonMark file; images are links relative to the note.",
  acceptanceCriteria: [{ id: "AC1", text: "An exported note opens as CommonMark." }, { id: "AC2", text: "Images are links relative to the note." }],
  questions: [], frontierEmpty: true, openBranches: ["sync to a cloud drive"], glossary: [], adrs: [],
};
const TEXT = "As links, relative to the note";
const BAD = { ...ROUND_ONE, questions: [], frontierEmpty: false };
const answer = (x: Harness, roundNo: number, kinds: { text?: boolean; finish?: boolean } = {}) => {
  const result = x.round(roundNo).result!;
  return {
    roundNo, glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: false })),
    answers: result.questions.map((q, i) => (kinds.text === true && i === result.questions.length - 1 ? { id: q.id, kind: "text", text: TEXT } : { id: q.id, kind: "recommended" })),
    ...(kinds.finish === true ? { finish: true } : {}),
  };
};
const resultOf = (sent: unknown) => (sent as { result: Record<string, unknown> }).result;
const promptOf = (x: Harness, call: number) => { const work = x.fake.calls.accept[call]!.work; return work.kind === "single-call" ? work.prompt : ""; };

describe("a finished round with a text answer gets a closing round (#542 R2.5 C1, C2)", () => {
  // C1. Mutation "close at once as today" (the #251 path for every finish) -> consensus is taken, no round 2, red.
  // C5 (prepare side). Mutation "`prepare` ignores `closing`" -> the closing prompt has the ordinary limits and no note, red.
  it("C1: --finish with a text answer queues closing round 2 (no consensus, no `finished`), and its prompt carries the answers, zero caps and the note", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }, { purpose: "clarify", output: CLOSING }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const sent = resultOf(x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text: true, finish: true }))));
      expect(sent).toMatchObject({ kind: "requirement-answered", roundNo: 1, nextRoundNo: null, closingRoundNo: 2, wakeId: expect.any(String) });
      expect(sent).not.toHaveProperty("finished");
      expect(readRequirementGroup(x.store, "r").requirement.consensus).toBeNull();
      expect(x.round(2)).toMatchObject({ state: "drafting", closing: true });
      expect(x.store.db.prepare("SELECT COUNT(*) AS n FROM scheduler_wakes WHERE group_id='r' AND kind='requirement-call' AND delivered=0").get()!.n).toBe(1);
      await x.until(() => x.round(2).state !== "drafting");
      const prompt = promptOf(x, 1);
      expect(prompt).toContain(TEXT);
      expect(prompt).toContain("Limits: round 2 of at most 2; in this round at most 0 questions, 0 glossary entries and 0 decisions.");
      // human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548 (§2, review A2): the single-directory closing note also
      // rewrites the delivery order (CLOSING_NOTE_V5); since the 2026-12-02 multi-directory spec (Revision 1 R1.2) so does a
      // multi round's. Only a frame without the flag (C6's explicit CLARIFY_INSTRUCTION_MULTI_V1 frame below) keeps CLOSING_NOTE.
      expect(prompt).toContain(CLOSING_NOTE_V5);
    } finally { await x.dispose(); }
  });

  // C2. Mutation "settlement takes consensus by itself over a closing round" -> consensus is set when round 2 lands, red.
  it("C2: the closing result lands awaiting answers with no consensus taken by Orca; a following --finish takes consensus over the closing round", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }, { purpose: "clarify", output: CLOSING }, { purpose: "split", output: VALID_SPLIT }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text: true, finish: true })));
      await x.until(() => x.round(2).state !== "drafting");
      expect(x.round(2)).toMatchObject({ state: "awaiting-answers", closing: true, result: { questions: [], statement: CLOSING.statement } });
      expect(readRequirementGroup(x.store, "r").requirement.consensus).toBeNull();
      const finished = resultOf(x.service.answerRequirement(x.command("requirement-answer", { roundNo: 2, answers: [], glossaryDecisions: [], adrDecisions: [], finish: true })));
      expect(finished).toMatchObject({ kind: "requirement-answered", roundNo: 2, nextRoundNo: null, finished: true });
      // Asserted on the consensus record: the document already renders the latest round with a result either way.
      expect(readRequirementGroup(x.store, "r").requirement.consensus!.roundNo).toBe(2);
      expect(latestRound(x.store, "r")!.roundNo).toBe(2);
      // Review of the #542 branch, item 4a (the end-to-end intent the #251 test had): the split is drafted from the
      // person's own words. Mutation "the document's Rounds section renders only the latest round" -> red.
      await x.until(() => x.fake.calls.accept.length === 3);
      const split = x.fake.calls.accept[2]!;
      expect(split.work.kind === "single-call" && split.work.prompt).toContain(TEXT);
    } finally { await x.dispose(); }
  });
});

describe("rounds with only recommended answers keep today's behaviour (#542 R2.5 C3, C4)", () => {
  // C3: golden -- the answer's bytes are #251's, key for key and in order; nothing extra is drafted or spent.
  it("C3: --finish with only recommended answers closes at once, with no new round and the answer byte-identical to #251's", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const sent = resultOf(x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { finish: true }))));
      expect(JSON.stringify(sent)).toBe(JSON.stringify({ kind: "requirement-answered", roundNo: 1, nextRoundNo: null, wakeId: sent.wakeId, finished: true }));
      expect(typeof sent.wakeId).toBe("string");
      expect(latestRound(x.store, "r")!.roundNo).toBe(1);
      expect(readRequirementGroup(x.store, "r").requirement.consensus).toMatchObject({ roundNo: 1 });
    } finally { await x.dispose(); }
  });

  // C4a. Mutation "drop the frontier side" of the end-of-clarification test -> an ordinary round 2 (no `closing`), red.
  it("C4a: a frontier-empty round with a text answer queues a closing round; with only recommended answers it queues none", async () => {
    for (const text of [true, false]) {
      const x = await requirementHarness({ answers: [{ purpose: "clarify", output: { ...ROUND_ONE, frontierEmpty: true } }] });
      try {
        await x.until(() => x.round(1).state === "awaiting-answers");
        const sent = resultOf(x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text }))));
        if (text) {
          expect(sent).toMatchObject({ nextRoundNo: null, closingRoundNo: 2, wakeId: expect.any(String) });
          expect(x.round(2)).toMatchObject({ state: "drafting", closing: true });
        } else {
          expect(JSON.stringify(sent)).toBe(JSON.stringify({ kind: "requirement-answered", roundNo: 1, nextRoundNo: null, wakeId: null }));
          expect(latestRound(x.store, "r")!.roundNo).toBe(1);
        }
      } finally { await x.dispose(); }
    }
  });

  // C4b. Mutation "drop the cap side" -> an ordinary round 2 past the cap (no `closing`), red.
  it("C4b: a round at the chain's cap with a text answer queues a closing round; with only recommended answers it queues none", async () => {
    const small = { ...ROUND_ONE, classification: { ...CLASSIFICATION, scope: "small", clarity: "clear" } };
    for (const text of [true, false]) {
      const x = await requirementHarness({ answers: [{ purpose: "clarify", output: small }, { purpose: "clarify", output: CLOSING }] });
      try {
        await x.until(() => x.round(1).state === "awaiting-answers");
        const sent = resultOf(x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text }))));
        if (text) {
          expect(sent).toMatchObject({ nextRoundNo: null, closingRoundNo: 2 });
          expect(x.round(2)).toMatchObject({ state: "drafting", closing: true });
          // The closing round is a chain position: its limits line names it as the last.
          await x.until(() => x.round(2).state !== "drafting");
          expect(promptOf(x, 1)).toContain("Limits: round 2 of at most 2; in this round at most 0 questions");
        } else {
          expect(sent).toMatchObject({ nextRoundNo: null, wakeId: null });
          expect(sent).not.toHaveProperty("closingRoundNo");
          expect(latestRound(x.store, "r")!.roundNo).toBe(1);
        }
      } finally { await x.dispose(); }
    }
  });
});

describe("the closing call is held to zero caps (#542 R2.5 C5)", () => {
  // C5 (recordClarify side). Mutation "`recordClarify` ignores `closing`" -> the question is accepted and round 2 awaits
  // its answer, red. Asserted through settlement, not by calling the classifier with caps (that would read back our input).
  it("C5: a closing result that asks a question is invalid under the caps check and retried; the retry lands", async () => {
    const asks = { ...CLOSING, questions: [ROUND_ONE.questions[0]!], frontierEmpty: false };
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }, { purpose: "clarify", output: asks }, { purpose: "clarify", output: CLOSING }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text: true, finish: true })));
      await x.until(() => x.round(2).state === "awaiting-answers");
      expect(x.round(2).calls.map((call) => [call.outcome, call.reason])).toEqual([["invalid", "cap:questions:1>0"], ["valid", null]]);
      expect(x.round(2).result!.questions).toEqual([]);
      // The retry is a closing call too: the note and the zero caps again, with the retry block after the note.
      const retry = promptOf(x, 2);
      // human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548: the single-directory note is CLOSING_NOTE_V5.
      expect(retry.indexOf(CLOSING_NOTE_V5)).toBeGreaterThan(-1);
      expect(retry.indexOf(CLOSING_NOTE_V5)).toBeLessThan(retry.indexOf("<<<ORCA-DATA retry"));
    } finally { await x.dispose(); }
  });
});

describe("other rounds' prompts keep their bytes (#542 R2.5 C6)", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const overview = { canonicalJson: "{}", hash: "a".repeat(64) };
  const earlier = [{ ...newRound(1), state: "answered" as const, result: { slug: "x", statement: "S.", acceptanceCriteria: [{ id: "AC1", text: "C." }], questions: [], frontierEmpty: true, openBranches: [], glossary: [], adrs: [] }, answers: [], glossaryDecisions: [], adrDecisions: [] }];
  const base = { idea: "A fixed idea.", contentLanguage: "en" as const, overview, earlier, retryReason: "cap:questions:1>0", limits: { roundNo: 2, classification: null, roundCap: 3 },
    superseded: [{ ...earlier[0]!, roundNo: 3 }] };
  const multi = { instruction: CLARIFY_INSTRUCTION_MULTI_V1, contextName: "project-overview" };
  // Pinned on main at fdcd2506, before #542 (a round-2 retry with a superseded block, in both frames), with `npx tsx`
  // over this same input on the unmodified source.
  const PINNED = { single: "9f8af5910279798289f577176f4e4b9065429f418e0f21e99e9a749008d2914e", multi: "d1a6f289b7d3e6cbff6fb556f115a146a46c322c9118026760395a6438d8b0c6" };
  it("C6: a round that is not closing is built byte for byte as before, single- and multi-directory", () => {
    expect(sha(buildClarifyPrompt(base))).toBe(PINNED.single);
    expect(sha(buildClarifyPrompt({ ...base, frame: multi }))).toBe(PINNED.multi);
  });
  it("C6: a closing round's prompt carries the note in both frames, after the superseded block and before the retry block", () => {
    for (const frame of [undefined, multi]) {
      const prompt = buildClarifyPrompt({ ...base, ...(frame === undefined ? {} : { frame }), closing: true });
      const at = prompt.indexOf(CLOSING_NOTE);
      expect(at).toBeGreaterThan(prompt.indexOf("ORCA-DATA superseded-rounds aaaaaaaaaaaaaaaa>>>"));
      expect(at).toBeLessThan(prompt.indexOf("<<<ORCA-DATA retry"));
      // Without the note it is the ordinary prompt: the block is the only addition.
      expect(prompt.replace(`${CLOSING_NOTE}\n\n`, "")).toBe(buildClarifyPrompt({ ...base, ...(frame === undefined ? {} : { frame }) }));
    }
  });
});

describe("a second answer while the closing round drafts (#542 R2.5 C8)", () => {
  // C8. Mutation "drop the closing-round-in-flight refusal" -> the old `round-not-awaiting-answers` detail, red.
  it("C8: is refused as group-state-invalid naming closing-round-in-flight:2; consensus is still refused as round-state", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const first = answer(x, 1, { text: true, finish: true });
      x.service.answerRequirement(x.command("requirement-answer", first));
      for (const roundNo of [1, 2]) {
        expect(x.service.answerRequirement(x.command("requirement-answer", { ...first, roundNo }))).toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:closing-round-in-flight:2" } });
      }
      expect(x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 2 }))).toMatchObject({ error: { code: "group-state-invalid", message: expect.stringContaining("round-state") } });
      expect(x.round(2).state).toBe("drafting");
    } finally { await x.dispose(); }
  });
});

describe("a failed closing round (#542 R2.5 C9)", () => {
  // C9. Mutation "drop the failed closing heading" -> the frozen document never says its criteria predate the answers, red.
  it("C9: the summary names it and the round it follows; a consensus taken then leaves the failure heading in the document", async () => {
    const x = await requirementHarness({ answers: [ROUND_ONE, BAD, BAD, BAD].map((output) => ({ purpose: "clarify" as const, output })) });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text: true, finish: true })));
      await x.until(() => x.round(2).state === "failed");
      expect(x.round(2)).toMatchObject({ closing: true, result: null });
      expect(readRequirementView(x.store, "e", "r").summary.requirement).toMatchObject({ roundNo: 2, roundState: "failed", closing: true, closingAfter: 1 });
      expect(x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 2 }))).toMatchObject({ result: { kind: "requirement-consensus", roundNo: 2 } });
      const document = readRequirementView(x.store, "e", "r").document;
      expect(document).toContain("### Closing round 2 failed — the acceptance criteria above predate the answers of round 1");
      // After consensus the summary no longer reports a closing round in flight.
      expect(readRequirementView(x.store, "e", "r").summary.requirement).not.toHaveProperty("closing");
    } finally { await x.dispose(); }
  });

  // C9 negative: a closing round that landed is headed "Closing round", with no failure heading.
  it("C9: a landed closing round is headed as a closing round and carries no failure heading", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }, { purpose: "clarify", output: CLOSING }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      x.service.answerRequirement(x.command("requirement-answer", answer(x, 1, { text: true, finish: true })));
      await x.until(() => x.round(2).state === "awaiting-answers");
      expect(readRequirementView(x.store, "e", "r").summary.requirement).toMatchObject({ roundState: "awaiting-answers", closing: true });
      expect(readRequirementView(x.store, "e", "r").summary.requirement).not.toHaveProperty("closingAfter");
      x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 2 }));
      const document = readRequirementView(x.store, "e", "r").document;
      expect(document).toContain("### Closing round 2\n");
      expect(document).not.toContain("failed —");
    } finally { await x.dispose(); }
  });
});

describe("a revision ending on a copied round with a text answer (#542 R2.5 C10)", () => {
  it("C10: requirement revise queues a closing round after the copied row", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: { ...ROUND_ONE, frontierEmpty: true } }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      x.service.answerRequirement(x.command("requirement-answer", answer(x, 1)));
      const { finish: _finish, ...payload } = answer(x, 1, { text: true });
      const sent = resultOf(x.service.requirementRevise(x.command("requirement-revise", payload)));
      expect(sent).toMatchObject({ kind: "requirement-revised", roundNo: 2, revises: 1, nextRoundNo: null, closingRoundNo: 3, wakeId: expect.any(String) });
      expect(x.round(3)).toMatchObject({ state: "drafting", closing: true });
    } finally { await x.dispose(); }
  });
});

describe("the records and results stay strict (#542 R2.5, schema goldens)", () => {
  it("a round body takes `closing: true` only; the answered and revised results take `closingRoundNo`", () => {
    expect(roundBodySchema.safeParse({ ...newRound(2), closing: true }).success).toBe(true);
    expect(roundBodySchema.safeParse({ ...newRound(2), closing: false }).success).toBe(false);
    expect(Object.keys(newRound(2))).not.toContain("closing");
    const result = commandSuccessObjectSchema.shape.result;
    expect(result.safeParse({ kind: "requirement-answered", roundNo: 1, nextRoundNo: null, wakeId: "w", closingRoundNo: 2 }).success).toBe(true);
    expect(result.safeParse({ kind: "requirement-revised", roundNo: 2, revises: 1, consensusWithdrawn: false, nextRoundNo: null, wakeId: "w", closingRoundNo: 3 }).success).toBe(true);
    // `finished` stays `true` or absent (review of revision 2, item 3): the closing path omits it rather than widening it.
    expect(result.safeParse({ kind: "requirement-answered", roundNo: 1, nextRoundNo: null, wakeId: "w", finished: "after-closing-round" }).success).toBe(false);
  });
});
