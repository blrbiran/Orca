// Tester #542 (design 2026-12-01-final-answers-reach-criteria-design.md, "Revision 2" as amended by its review): a round
// that ends clarification with an answer in the person's own words is followed by a closing round, whose call folds the
// answers into the criteria. The person must know it is running, when it is ready, and -- if it fails -- that the
// criteria still predate their answers; `requirement show` and `group brief` say so, and `answer` / `revise` name it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

type Requirement = Record<string, unknown>;
const showOf = async (requirement: Requirement) => {
  const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement }, rounds: [], drafts: [] };
  return (await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir)).stdout;
};
const briefOf = async (requirement: Requirement) =>
  (await cli(["group", "brief", "g-alpha"], (await world({}, { "GET groups/g-alpha/brief": { status: 200, body: { groupId: "g-alpha", state: "clarifying", requirement } } })).dir)).stdout;
const base = { roundNo: 2, openQuestions: 0, draftNo: null, draftState: null, reasonCode: null };
const DRAFTING = "clarification closing: round 2 folds your answers into the acceptance criteria";
const READY = "closing round 2 is ready: read the rewritten criteria, then finish with orca requirement answer g-alpha --finish";
const FAILED = "closing round 2 failed: the acceptance criteria are still the ones written before your answers in round 1";
const count = (text: string, part: string) => text.split(part).length - 1;

describe("show and brief while a closing round runs (#542 R2.5 C7)", () => {
  // C7. Mutation "drop the drafting branch" -> no closing line, red.
  it("drafting: both say the closing round folds the answers in", async () => {
    const requirement = { ...base, roundState: "drafting", closing: true };
    expect(await showOf(requirement)).toContain(DRAFTING);
    expect(await briefOf(requirement)).toContain(DRAFTING);
  });

  // C7. Mutation "print the #515 hint beside the ready line" -> `answer g-alpha --finish` twice, red.
  it("ready: both name reading the criteria and finishing, and the #515 zero-question hint is not printed a second time", async () => {
    const requirement = { ...base, roundState: "awaiting-answers", openProposals: 0, closing: true };
    for (const out of [await showOf(requirement), await briefOf(requirement)]) {
      expect(out).toContain(READY);
      expect(count(out, "orca requirement answer g-alpha --finish")).toBe(1);
      expect(out).not.toContain("the round asked nothing");
    }
  });

  it("not otherwise: an ordinary drafting or empty round, or an answered closing round, prints no closing line", async () => {
    for (const requirement of [{ ...base, roundState: "drafting" }, { ...base, roundState: "awaiting-answers" }, { ...base, roundState: "answered", closing: true }]) {
      const out = await showOf(requirement);
      expect(out).not.toContain("closing round");
      expect(out).not.toContain("clarification closing");
    }
  });
});

describe("show and brief after a closing round failed (#542 R2.5 C9)", () => {
  // C9. Mutation "keep the #604 line for a closing round" -> "the clarification round failed" is printed, red.
  it("names the failure, the round whose criteria stand, and both exits, in place of the #604 line", async () => {
    const requirement = { ...base, roundState: "failed", reasonCode: "clarify-output-invalid", closing: true, closingAfter: 1 };
    for (const out of [await showOf(requirement), await briefOf(requirement)]) {
      expect(out).toContain(FAILED);
      expect(out).toContain("orca recovery retry --group g-alpha");
      expect(out).toContain("orca requirement consensus g-alpha");
      expect(out).not.toContain("the clarification round failed");
    }
  });
});

// Review of the #542 branch, item 1: a closing round that ran out of quota fails the same way on an immediate retry, so
// it keeps #604's quota wording. Mutation "drop the quota branch of the closing failure" -> the plain retry exit, red.
describe("a closing round that failed on the agent's quota (#542 review item 1)", () => {
  it("says to wait for the quota (or switch the agent) before the retry, and still names consensus", async () => {
    const requirement = { ...base, roundState: "failed", reasonCode: "requirement-agent-quota", closing: true, closingAfter: 1 };
    for (const out of [await showOf(requirement), await briefOf(requirement)]) {
      expect(out).toContain(FAILED);
      expect(out).toContain("wait for the agent's quota to reset");
      expect(out).toContain("orca requirement set-agent g-alpha");
      expect(out).toContain("retrying now fails the same way");
      expect(out).toContain("orca requirement consensus g-alpha");
    }
  });
});

// Review of the #542 branch, item 2: the summary has no consensus field, so after `requirement consensus` over a failed
// round (a closing round's, typically) the #604 retry line kept printing, though a retry then does nothing. A draft that
// is drafting or awaiting review only exists after consensus; a rejected one (a revision closed it) or none means
// clarification is still open. Mutation "drop the draft-state guard" -> the retry line after consensus, red.
describe("the #604 failed-round line once consensus was taken (#542 review item 2)", () => {
  it("is not printed when the latest draft follows a consensus, and still is before one", async () => {
    for (const draftState of ["drafting", "awaiting-review"]) {
      const requirement = { roundNo: 2, roundState: "failed", openQuestions: 0, draftNo: 1, draftState, reasonCode: null };
      expect(await showOf(requirement), draftState).not.toContain("orca recovery retry");
      expect(await briefOf(requirement), draftState).not.toContain("orca recovery retry");
    }
    for (const [draftNo, draftState] of [[null, null], [1, "rejected"]] as const) {
      const requirement = { roundNo: 2, roundState: "failed", openQuestions: 0, draftNo, draftState, reasonCode: "clarify-output-invalid" };
      expect(await showOf(requirement), String(draftState)).toContain("next: orca recovery retry --group g-alpha");
    }
  });
});

const ROUND = { roundNo: 1, state: "awaiting-answers", result: { questions: [{ id: "R1.Q1", recommendedAnswer: "CommonMark" }], glossary: [], adrs: [] } };
const view = { "GET groups/g-alpha/requirement": { status: 200, body: {
  schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement: { roundNo: 1, draftNo: null } }, rounds: [ROUND], drafts: [],
} } };
const NAMED = "round 2 rewrites the statement and acceptance criteria from your answers; when it lands, read them (orca requirement show g-alpha) and finish with orca requirement answer g-alpha --finish";

describe("answer and revise name the closing round they queued (#542 R2.3)", () => {
  // Mutation "drop the closingRoundNo branch" -> the plain result line only, red.
  it("answer: the line names the closing round and its next steps; --json gains next: requirement show", async () => {
    const answered = { "POST groups/g-alpha/requirement/answer": { status: 200, body: { commandId: "c", commandRevision: 6, result: { kind: "requirement-answered", roundNo: 1, nextRoundNo: null, wakeId: "w", closingRoundNo: 2 } } } };
    const w = await world({}, { ...view, ...answered });
    const text = await cli(["requirement", "answer", "g-alpha", "--answer", "R1.Q1=As links", "--finish"], w.dir);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout).toContain(NAMED);
    expect(text.stdout).not.toContain("clarification closed");
    const json = await cli(["requirement", "answer", "g-alpha", "--answer", "R1.Q1=As links", "--finish", "--json"], w.dir);
    expect(json.json().body).toMatchObject({ next: "orca requirement show g-alpha" });
  });

  it("revise: the line names the closing round; --json gains next: requirement show", async () => {
    const revised = { "POST groups/g-alpha/requirement/revise": { status: 200, body: { commandId: "c", commandRevision: 6, result: {
      kind: "requirement-revised", roundNo: 1, revises: 1, consensusWithdrawn: false, nextRoundNo: null, wakeId: "w", closingRoundNo: 2 } } } };
    const w = await world({}, { ...view, ...revised });
    const file = join(w.dir, "answers.json");
    writeFileSync(file, JSON.stringify({ answers: [{ id: "R1.Q1", kind: "text", text: "As links" }], glossaryDecisions: [], adrDecisions: [] }));
    const text = await cli(["requirement", "revise", "g-alpha", "--round", "1", "--file", file], w.dir);
    expect(text.code, text.stderr).toBe(0);
    expect(text.stdout).toContain(NAMED);
    const json = await cli(["requirement", "revise", "g-alpha", "--round", "1", "--file", file, "--json"], w.dir);
    expect(json.json().body).toMatchObject({ next: "orca requirement show g-alpha" });
  });
});

// Review of the #542 branch, item 3: consensus is refused (round-state) while the closing round drafts; the hint must not
// say "answer with --finish next time" -- the person did, and the closing round is the result. Mutation "drop the closing
// branch of consensusHint" -> the old drafting hint, red.
describe("consensus while the closing round drafts (#542 review item 3)", () => {
  it("names the closing round folding the answers in, not --finish next time", async () => {
    const refusal = { "POST groups/g-alpha/requirement/consensus": { status: 409, body: { error: { code: "group-state-invalid", message: "group-state-invalid:round-state", commandRevision: 5, evidenceIds: [], retryable: false } } } };
    const drafting = { "GET groups/g-alpha/requirement": { status: 200, body: {
      schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement: { roundNo: 2, draftNo: null } },
      rounds: [{ roundNo: 1, state: "answered" }, { roundNo: 2, state: "drafting", result: null, closing: true }], drafts: [],
    } } };
    const out = await cli(["requirement", "consensus", "g-alpha"], (await world({}, { ...drafting, ...refusal })).dir);
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("round 2 is the closing round, folding your answers into the acceptance criteria; when it lands, read them (orca requirement show g-alpha) and finish with orca requirement answer g-alpha --finish");
    expect(out.stderr).not.toContain("--finish next time");
  });
});
