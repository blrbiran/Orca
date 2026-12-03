// Tester #440: `requirement show` printed each draft with the generic 160-character `compact()`, so an invalid
// draft's `reasons` (which sit after `output` in the JSON) always fell outside the cut and the person could only
// learn why the draft came back through `--json`. Each draft with reasons now gets its own line, naming the reason
// code and the explanation the Web UI already shows (`explainSplitReason`).
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const draftWith = (over: Record<string, unknown>, requirement: { roundNo: number; draftNo: number; draftState?: string; reasonCode?: string } = { roundNo: 2, draftNo: 3 }) => ({
  schema: "orca-requirement-view-v1",
  summary: { groupId: "g-alpha", commandRevision: 5, requirement },
  rounds: [{ roundNo: 1 }],
  drafts: [{
    draftNo: 3, state: "invalid", autoRetry: 1, waiting: null, feedback: null, draftHash: "h",
    reasons: ["check-docs-only-suite:policy-readme"], layers: null, implicitEdges: null, impliedPathsAdded: null,
    output: { tasks: [{ taskId: "policy-readme", title: "Write the policy README", targetPaths: ["README.md"] }] },
    ...over
  }]
});

describe("orca requirement show names why a draft came back (#440)", () => {
  it("prints the reason code and its explanation for an invalid draft", async () => {
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body: draftWith({}) } });
    const out = await cli(["requirement", "show", "g-alpha"], w.dir);
    expect(out.code).toBe(0);
    const text = out.stdout;
    // mutation: drop the reasons lines -> this one is green while the two below are red
    expect(text).toContain("draft 3 invalid: check-docs-only-suite:policy-readme");
    // the explanation the Web UI shows comes from explainSplitReason, not the raw code alone
    expect(text).toMatch(/repository-wide test suite|required check runs/i);
    // and it says Orca re-drafts on its own, so a person is not left waiting
    expect(text).toMatch(/draft 4|re-?draft/i);
  });

  it("prints failed accurately and names the available recovery commands", async () => {
    const body = draftWith({ state: "failed", autoRetry: 0, reasonCode: "split-validation-exhausted", reasons: ["delivery-graph-final-verification:final-check"] });
    body.summary.requirement = { roundNo: 1, draftNo: 3, draftState: "failed", reasonCode: "split-validation-exhausted" };
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } });
    const out = await cli(["requirement", "show", "g-alpha"], w.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("draft 3 failed: delivery-graph-final-verification:final-check");
    expect(out.stdout).toContain("orca requirement revise g-alpha --round 1 --file <path>");
    expect(out.stdout).not.toContain("draft 3 rejected:");
  });

  // Ruling (human, 2026-12-03, session c9926f89, #515): recovery retry first, revise second.
  it("group brief names recovery retry, then revise, for an exhausted failed split", async () => {
    const w = await world({}, { "GET groups/g-alpha/brief": { status: 200, body: {
      groupId: "g-alpha", requirement: { roundNo: 1, draftNo: 3, draftState: "failed", reasonCode: "split-validation-exhausted" },
    } } });
    const out = await cli(["group", "brief", "g-alpha"], w.dir);
    expect(out.code).toBe(0);
    const retry = out.stdout.indexOf("next: orca recovery retry --group g-alpha   (splits again; the model sees why it was handed back)");
    expect(retry).toBeGreaterThan(-1);
    expect(out.stdout.indexOf("  or: orca requirement revise g-alpha --round 1 --file <path>   (when the requirement itself must change)")).toBeGreaterThan(retry);
    expect(out.stdout).toContain("every question, glossary, and ADR id");
  });

  it("failed consensus draft names recovery retry", async () => {
    const body = draftWith({ state: "failed", autoRetry: 0, reasonCode: "split-call-failed", reasons: [] });
    body.summary.requirement = { roundNo: 1, draftNo: 3, draftState: "failed", reasonCode: "split-call-failed" };
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } });
    const out = await cli(["requirement", "show", "g-alpha"], w.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("next: orca recovery retry --group g-alpha");
  });

  it("prints nothing extra for a draft with no reasons", async () => {
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body: draftWith({ state: "accepted", autoRetry: 0, reasons: [] }) } });
    const out = await cli(["requirement", "show", "g-alpha"], w.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).not.toContain("invalid:");
  });

  // Tester #515 (form C): a round whose output is valid but asks nothing sat at awaiting-answers with no run in flight, so
  // nothing was drafting, nothing waited on a model, and no command was running -- the group simply stopped. The person's
  // step was an empty `answer --finish`, which nothing named. Both lines now carry it.
  it("a round with no open questions names answer --finish instead of waiting silently (#515)", async () => {
    const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "awaiting-answers", openQuestions: 0, draftNo: null, draftState: null, reasonCode: null } }, rounds: [], drafts: [] };
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } });
    const out = await cli(["requirement", "show", "g-alpha"], w.dir);
    // mutation: drop the empty-round branch -> no next line, red
    expect(out.stdout).toContain("next: orca requirement answer g-alpha --finish");
    const brief = await world({}, { "GET groups/g-alpha/brief": { status: 200, body: {
      groupId: "g-alpha", state: "clarifying", requirement: { roundNo: 1, roundState: "awaiting-answers", openQuestions: 0, draftState: null } } } });
    const briefOut = await cli(["group", "brief", "g-alpha"], brief.dir);
    expect(briefOut.stdout).toContain("next: orca requirement answer g-alpha --finish");
  });

  // Tester #604: a clarification round whose calls all failed ends `failed` with no draft at all, so nothing above names an
  // exit; the person was left to abandon the group. `recovery retry --group` already re-drafts a failed or interrupted round
  // (stopIntent.ts retryRequirementInTransaction), so both lines name it -- and say the quota case needs a wait first.
  it("a failed clarification round names recovery retry (#604)", async () => {
    const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "failed", openQuestions: 0, draftNo: null, draftState: null, reasonCode: "clarify-call-failed" } }, rounds: [], drafts: [] };
    const out = await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir);
    // mutation: drop the failed-round branch -> no next line, red
    expect(out.stdout).toContain("next: orca recovery retry --group g-alpha");
    expect(out.stdout).toContain("clarify-call-failed");
    const brief = await world({}, { "GET groups/g-alpha/brief": { status: 200, body: {
      groupId: "g-alpha", state: "clarifying", requirement: { roundNo: 1, roundState: "failed", openQuestions: 0, draftNo: null, draftState: null, reasonCode: "clarify-output-invalid" } } } });
    expect((await cli(["group", "brief", "g-alpha"], brief.dir)).stdout).toContain("next: orca recovery retry --group g-alpha");
  });

  it("a quota-failed round names the wait or the agent switch before the retry (#604)", async () => {
    const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "failed", openQuestions: 0, draftNo: null, draftState: null, reasonCode: "requirement-agent-quota" } }, rounds: [], drafts: [] };
    const out = await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir);
    // mutation: drop the quota branch -> the plain line, which has neither of these, red
    expect(out.stdout).toContain("wait for the agent's quota to reset");
    expect(out.stdout).toContain("orca requirement set-agent g-alpha");
    expect(out.stdout).toContain("orca recovery retry --group g-alpha");
    expect(out.stdout).toContain("retrying now fails the same way");
  });

  // A failed round must not be told to run `answer --finish`: that needs an awaiting-answers round with a result, and the
  // retry line above is the only exit. Guards the branch order in requirementRecoveryLines (#604).
  it("a failed round never reads as an empty awaiting-answers round (#604)", async () => {
    const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "failed", openQuestions: 0, draftNo: null, draftState: null, reasonCode: "clarify-call-failed" } }, rounds: [], drafts: [] };
    const out = await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir);
    expect(out.stdout).not.toContain("--finish");
    expect(out.stdout).toContain("orca recovery retry --group g-alpha");
  });

  // #604 review: after consensus the summary still reports a failed round's state, but its reasonCode is the DRAFT's. The
  // round branch must not print a split reason under a round heading; a failed draft keeps its own line.
  it("a failed draft after consensus is not read as a failed round (#604)", async () => {
    const body = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 2, roundState: "failed", openQuestions: 0, draftNo: 1, draftState: "failed", reasonCode: "split-call-failed", consensus: { roundNo: 2 } } }, rounds: [], drafts: [] };
    const out = await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body } })).dir);
    // mutation: drop `&& requirement.draftState !== "failed"` -> the round line with a split reason code, red
    expect(out.stdout).not.toContain("the clarification round failed");
    expect(out.stdout).toContain("next: orca recovery retry --group g-alpha");
  });

  // The zero-question line must not appear once a draft exists: that group is not waiting on the person's clarification.
  it("does not name answer --finish when the round has questions or a draft exists", async () => {
    const withQuestions = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "awaiting-answers", openQuestions: 2, draftNo: null, draftState: null } }, rounds: [], drafts: [] };
    expect((await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body: withQuestions } })).dir)).stdout)
      .not.toContain("--finish");
    const withDraft = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5,
      requirement: { roundNo: 1, roundState: "answered", openQuestions: 0, draftNo: 1, draftState: "awaiting-review" } }, rounds: [], drafts: [] };
    expect((await cli(["requirement", "show", "g-alpha"], (await world({}, { "GET groups/g-alpha/requirement": { status: 200, body: withDraft } })).dir)).stdout)
      .not.toContain("--finish");
  });
});