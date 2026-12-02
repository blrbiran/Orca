import { describe, expect, it } from "vitest";
import { activeChain } from "../../src/control/clarifyChain.js";
import { readDraft, readDrafts, readRequirementGroup, readRounds, saveRequirementGroup } from "../../src/control/requirementRecords.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { requirementHarness, type QueuedAnswer } from "./fixtures/requirementHarness.js";
import { INVALID_SPLIT, ROUND_ONE, VALID_SPLIT } from "./fixtures/requirementOutputs.js";

/**
 * Flow engine spec §10.3 (Issue #76, W-76; criterion C10): a person revises an answered clarify round. Nothing they
 * answered is overwritten (the revision is a new row), the requirement re-advances from the revised round (a reached
 * consensus is withdrawn, a draft built on it is closed), the caps count the active chain -- not round numbers -- and
 * the next round sees the superseded answers as answers that may still apply, unless the person excluded them.
 */
type X = Awaited<ReturnType<typeof requirementHarness>>;
const { classification: _classification, ...LATER } = ROUND_ONE;
// ROUND_ONE's understanding has one criterion (AC1): a split tracing only it.
const SPLIT = { ...VALID_SPLIT, tasks: [VALID_SPLIT.tasks[0]!] };
const answersFor = (x: X, roundNo: number, typed: Record<number, string> = {}) => {
  const result = x.round(roundNo).result!;
  return {
    roundNo,
    answers: result.questions.map((q, i) => (typed[i] === undefined ? { id: q.id, kind: "recommended" } : { id: q.id, kind: "text", text: typed[i] })),
    glossaryDecisions: result.glossary.map((e) => ({ id: e.id, accept: true })), adrDecisions: result.adrs.map((a) => ({ id: a.id, accept: true })),
  };
};
const rows = (x: X) => x.store.db.prepare("SELECT round_no, state, body FROM requirement_rounds WHERE group_id='r' ORDER BY round_no").all();
const prompts = (x: X) => [...new Map(x.fake.calls.accept.map((e) => [e.claim.runId, (e.work as { prompt: string }).prompt])).values()];

// Ruling: human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据. Tester #542: a `text` answer in the round at the
// cap now queues a closing round (row 4), which would renumber every row below; round 3's answer "Third answer" is now its
// recommendation taken (recorded as an answer all the same), so the superseded-answer criteria keep their rows.
const THIRD = { ...LATER, questions: [LATER.questions[0]!, { ...LATER.questions[1]!, recommendedAnswer: "Third answer" }] };
/** Three answered rounds under a large class (cap 3); round 3's second answer is "Third answer" (its recommendation). */
async function threeRounds(extra: QueuedAnswer[]) {
  const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }, { purpose: "clarify", output: LATER }, { purpose: "clarify", output: THIRD }, ...extra] });
  await x.until(() => x.round(1).state === "awaiting-answers");
  expect(x.service.requirementClassify(x.command("requirement-classify", { scope: "large", clarity: "fair" }))).toMatchObject({ result: { kind: "requirement-classified" } });
  for (const n of [1, 2, 3]) {
    if (n > 1) await x.until(() => x.round(n).state === "awaiting-answers");
    expect(x.service.answerRequirement(x.command("requirement-answer", answersFor(x, n)))).toMatchObject({ result: { roundNo: n, nextRoundNo: n === 3 ? null : n + 1 } });
  }
  return x;
}

describe("requirement-revise (spec §10.3, C10)", () => {
  it("finishing a revised clarification appends a claimable draft without changing prior failed draft records", async () => {
    const x = await requirementHarness({ answers: [
      { purpose: "clarify", output: ROUND_ONE }, { purpose: "split", output: INVALID_SPLIT }, { purpose: "split", output: INVALID_SPLIT }, { purpose: "split", output: INVALID_SPLIT },
      { purpose: "clarify", output: ROUND_ONE }, { purpose: "split", output: SPLIT },
    ] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.service.answerRequirement(x.command("requirement-answer", { ...answersFor(x, 1), finish: true }))).toMatchObject({ result: { finished: true } });
      await x.until(() => readDraft(x.store, "r", 3).state === "failed");
      const historical = readDrafts(x.store, "r").map((draft) => structuredClone(draft));
      expect(historical).toHaveLength(3);
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 1, { 0: "changed" })))).toMatchObject({ result: { consensusWithdrawn: true } });
      await x.until(() => x.round(3).state === "awaiting-answers");
      expect(x.service.answerRequirement(x.command("requirement-answer", { ...answersFor(x, 3), finish: true }))).toMatchObject({ result: { finished: true } });
      expect(readDrafts(x.store, "r").slice(0, 3)).toEqual(historical);
      expect(readDraft(x.store, "r", 4)).toMatchObject({ state: "drafting", draftNo: 4 });
      await x.until(() => readDraft(x.store, "r", 4).state === "awaiting-review");
    } finally { await x.dispose(); }
  });

  it("appends a revision row, leaves rounds 1-3 byte-equal, and queues one call: a chain of 2 under cap 3 although round_no is 4", async () => {
    const x = await threeRounds([{ purpose: "clarify", output: LATER }]);
    try {
      const before = rows(x);
      const revised = x.service.requirementRevise(x.command("requirement-revise", { ...answersFor(x, 2, { 0: "GitHub-flavoured" }), reason: "we publish on GitHub" }));
      expect(revised).toMatchObject({ result: { kind: "requirement-revised", roundNo: 4, revises: 2, consensusWithdrawn: false, nextRoundNo: 5 } });
      expect(rows(x).slice(0, 3)).toEqual(before);
      const four = x.round(4);
      expect(four).toMatchObject({ state: "answered", revises: 2, reason: "we publish on GitHub", by: "human", result: x.round(2).result });
      expect(four.answers![0]).toEqual({ id: x.round(2).result!.questions[0]!.id, kind: "text", text: "GitHub-flavoured" });
      expect(activeChain(readRounds(x.store, "r"))).toEqual({ chain: [1, 4, 5], superseded: [2, 3] });
      expect(readRequirementView(x.store, "e", "r").clarify).toMatchObject({ chain: [1, 4, 5], stoppedAtCap: false });
      // The next round is drafted on the chain: numbered by its position, the superseded answers offered as recommended.
      await x.until(() => x.round(5).state === "awaiting-answers");
      const prompt = prompts(x).at(-1)!;
      expect(prompt).toContain("Limits: round 3 of at most 3;");
      expect(prompt).toContain("Earlier answers that may still apply");
      expect(prompt).toMatch(/superseded-rounds[^]*"answer":"Third answer"/);
      // Round 3 is no longer on the requirement's path: it is not among the chain's rounds.
      expect(prompt.slice(prompt.indexOf("<<<ORCA-DATA rounds"), prompt.indexOf("Earlier answers"))).not.toContain("Third answer");
    } finally { await x.dispose(); }
  });

  it("answering a round after a revision compares the chain, not round_no, to the cap", async () => {
    const x = await threeRounds([{ purpose: "clarify", output: LATER }]);
    try {
      // Revising round 1 leaves chain [4]; its next round is 5, at chain position 2 of 3.
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 1, { 0: "GitHub-flavoured" })))).toMatchObject({ result: { roundNo: 4, nextRoundNo: 5 } });
      await x.until(() => x.round(5).state === "awaiting-answers");
      expect(x.service.answerRequirement(x.command("requirement-answer", answersFor(x, 5)))).toMatchObject({ result: { roundNo: 5, nextRoundNo: 6 } });
    } finally { await x.dispose(); }
  });

  it("an excluded round's answers are not carried into the next round", async () => {
    const x = await threeRounds([{ purpose: "clarify", output: LATER }]);
    try {
      expect(x.service.requirementRevise(x.command("requirement-revise", { ...answersFor(x, 2, { 0: "GitHub-flavoured" }), exclude: [3] }))).toMatchObject({ result: { nextRoundNo: 5 } });
      expect(x.round(4).exclude).toEqual([3]);
      await x.until(() => x.round(5).state === "awaiting-answers");
      const prompt = prompts(x).at(-1)!;
      expect(prompt).toContain("superseded-rounds");
      expect(prompt).not.toContain("Third answer");
      // Only rounds this revision leaves off the chain may be excluded.
      expect(x.service.requirementRevise(x.command("requirement-revise", { ...answersFor(x, 5, { 0: "x" }), exclude: [1] }))).toMatchObject({ error: { code: "group-state-invalid" } });
    } finally { await x.dispose(); }
  });

  it("withdraws a reached consensus and closes the draft awaiting review as requirement-revised", async () => {
    const x = await threeRounds([{ purpose: "split", output: SPLIT }]);
    try {
      expect(x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 3 }))).toMatchObject({ result: { kind: "requirement-consensus" } });
      await x.until(() => x.store.db.prepare("SELECT state FROM requirement_drafts WHERE group_id='r' AND draft_no=1").get()!.state === "awaiting-review");
      // At the cap no ordinary next round is queued: chain [1, 2, 4] is 3 long. Review of the #542 branch, item 4b: the
      // copied row carries a text answer ("changed"), so its criteria predate it and closing round 5 is queued instead.
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 3, { 0: "changed" })))).toMatchObject({ result: { revises: 3, consensusWithdrawn: true, nextRoundNo: null, closingRoundNo: 5, wakeId: expect.any(String) } });
      expect(x.round(5)).toMatchObject({ state: "drafting", closing: true });
      const block = readRequirementGroup(x.store, "r").requirement;
      expect(block.consensus).toBeNull();
      expect(block.consensusWithdrawn).toMatchObject({ by: "human", revisedRound: 3 });
      // Review M1 (session 3ba26002): the latest draft at the withdrawal bounds the feedback a later re-draft carries.
      // mutation: drop lastDraftNo from the withdrawal record -> red
      expect(block.consensusWithdrawn?.lastDraftNo).toBe(1);
      const draft = JSON.parse(String(x.store.db.prepare("SELECT body FROM requirement_drafts WHERE group_id='r' AND draft_no=1").get()!.body));
      expect(draft).toMatchObject({ state: "rejected", reasonCode: "requirement-revised" });
    } finally { await x.dispose(); }
  });

  // #515 criterion 1: consensus after a revision queues the next draft (onConsensus numbers it latest + 1), and the
  // command's own answer must name that draft. It said `draftNo: 1` whatever was queued, so after a revise it named the
  // first draft, which the revision had already closed. Mutation (seen red): answer `draftNo: 1` again -> red.
  it("a consensus after a revision answers the draft it queued, not draft 1", async () => {
    const x = await threeRounds([{ purpose: "split", output: SPLIT }]);
    try {
      expect(x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 3 }))).toMatchObject({ result: { kind: "requirement-consensus", draftNo: 1 } });
      await x.until(() => x.store.db.prepare("SELECT state FROM requirement_drafts WHERE group_id='r' AND draft_no=1").get()!.state === "awaiting-review");
      const payload = answersFor(x, 3);
      expect(x.service.requirementRevise(x.command("requirement-revise", { ...payload, glossaryDecisions: payload.glossaryDecisions.map((d) => ({ ...d, accept: false })) })))
        .toMatchObject({ result: { roundNo: 4, consensusWithdrawn: true, wakeId: null } });
      const first = String(x.store.db.prepare("SELECT body FROM requirement_drafts WHERE group_id='r' AND draft_no=1").get()!.body);
      expect(x.service.requirementConsensus(x.command("requirement-consensus", { roundNo: 4 }))).toMatchObject({ result: { kind: "requirement-consensus", roundNo: 4, draftNo: 2 } });
      expect(JSON.parse(String(x.store.db.prepare("SELECT body FROM requirement_drafts WHERE group_id='r' AND draft_no=2").get()!.body))).toMatchObject({ state: "drafting" });
      // The earlier draft is left as the revision closed it.
      expect(String(x.store.db.prepare("SELECT body FROM requirement_drafts WHERE group_id='r' AND draft_no=1").get()!.body)).toBe(first);
    } finally { await x.dispose(); }
  });

  // Review of the #542 branch, item 4b: at the cap, a revision whose copied row has only recommended answers (here a
  // changed glossary decision) queues no call at all, as before #542.
  it("at the cap, a revision with only recommended answers queues no call", async () => {
    const x = await threeRounds([]);
    try {
      const payload = answersFor(x, 3);
      const sent = x.service.requirementRevise(x.command("requirement-revise", { ...payload, glossaryDecisions: payload.glossaryDecisions.map((d) => ({ ...d, accept: false })) })) as { result: Record<string, unknown> };
      expect(sent.result).toMatchObject({ roundNo: 4, revises: 3, nextRoundNo: null, wakeId: null });
      expect(sent.result).not.toHaveProperty("closingRoundNo");
      expect(Math.max(...readRounds(x.store, "r").map((r) => r.roundNo))).toBe(4);
    } finally { await x.dispose(); }
  });

  it("refuses identical answers (revision-unchanged), a round off the chain, and any revision after a draft was accepted", async () => {
    const x = await threeRounds([]);
    try {
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 2)))).toMatchObject({ error: { code: "revision-unchanged" } });
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 2, { 0: "y" })))).toMatchObject({ result: { roundNo: 4 } });
      // Round 3 is superseded now.
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 3, { 0: "z" })))).toMatchObject({ error: { code: "group-state-invalid" } });
      const group = readRequirementGroup(x.store, "r");
      x.store.transaction(() => saveRequirementGroup(x.store, { ...group, requirement: { ...group.requirement, acceptedDraftNo: 1 } }));
      expect(x.service.requirementRevise(x.command("requirement-revise", answersFor(x, 1, { 0: "w" })))).toMatchObject({ error: { code: "requirement-already-accepted" } });
    } finally { await x.dispose(); }
  });
});
