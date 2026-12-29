// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlPanel } from "../src/ControlPanel.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import type { ControlConfigV1, ControlSummaryV1, RequirementViewV1 } from "../src/controlTypes.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";
import i18n from "../src/i18n.js";
import { EMPTY_DRAFTS, answerKey } from "../src/detailDrafts.js";

// N1 spec §11.2: the round form (each question preset to "use recommended", switchable to free text, "accept all
// recommended"), consensus with a second confirmation when open branches remain, and the draft's computed layers.
afterEach(cleanup);
const mount = (view: RequirementViewV1, onCommand = vi.fn()) => {
  render(<RequirementsPanel config={config as ControlConfigV1} summary={summaryWith(view) as ControlSummaryV1} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={onCommand} />);
  return onCommand;
};

describe("the Requirements section (N1 spec §11.2)", () => {
  it("presets every question to the recommended answer and sends them all with one click", () => {
    const onCommand = mount(requirementView("awaiting-answers"));
    expect(screen.getAllByRole("radio", { name: "Use recommended", checked: true })).toHaveLength(2);
    // "Accept all recommended" overrides an answer the person had started typing (spec §11.2: one click).
    const second = screen.getByRole("group", { name: /R1\.Q2/ });
    fireEvent.click(within(second).getByRole("radio", { name: "Own answer" }));
    fireEvent.change(within(second).getByRole("textbox"), { target: { value: "half-typed" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept all recommended" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-answer", groupId: "r", expectedRevision: 3, payload: {
      roundNo: 1, answers: [{ id: "R1.Q1", kind: "recommended" }, { id: "R1.Q2", kind: "recommended" }],
      glossaryDecisions: [{ id: "R1.G1", accept: true }], adrDecisions: [{ id: "R1.ADR1", accept: true }] } });
  });

  // Tester follow-up E §7 (#251): a secondary button answers the round as set and closes clarification in the same command
  // (payload finish: true); "Send answers" keeps its payload without the key.
  it("Answer and finish clarifying sends the answers as set with finish: true; Send answers sends no finish", () => {
    const onCommand = mount(requirementView("awaiting-answers"));
    const second = screen.getByRole("group", { name: /R1\.Q2/ });
    fireEvent.click(within(second).getByRole("radio", { name: "Own answer" }));
    fireEvent.change(within(second).getByRole("textbox"), { target: { value: "As links" } });
    fireEvent.click(screen.getByRole("button", { name: "Answer and finish clarifying" }));
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "requirement-answer", payload: { roundNo: 1, answers: [{ id: "R1.Q1", kind: "recommended" }, { id: "R1.Q2", kind: "text", text: "As links" }], finish: true } });
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(onCommand.mock.calls[1]![0].payload).not.toHaveProperty("finish");
  });

  it("sends a free-text answer and a rejected proposal as the person set them", () => {
    const onCommand = mount(requirementView("awaiting-answers"));
    const second = screen.getByRole("group", { name: /R1\.Q2/ });
    fireEvent.click(within(second).getByRole("radio", { name: "Own answer" }));
    fireEvent.change(within(second).getByRole("textbox"), { target: { value: "As links, relative to the note" } });
    fireEvent.click(within(screen.getByRole("group", { name: /R1\.ADR1/ })).getByRole("radio", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Send answers" }));
    expect(onCommand.mock.calls[0]![0].payload).toMatchObject({ answers: [{ id: "R1.Q1", kind: "recommended" }, { id: "R1.Q2", kind: "text", text: "As links, relative to the note" }], adrDecisions: [{ id: "R1.ADR1", accept: false }] });
  });

  it("asks a second time before consensus while the model still lists open branches, and names them", () => {
    const onCommand = mount(requirementView("answered"));
    fireEvent.click(screen.getByRole("button", { name: "We agree" }));
    expect(onCommand).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "The model still lists open branches" });
    expect(within(dialog).getByText("sync to a cloud drive")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Agree anyway" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-consensus", groupId: "r", expectedRevision: 3, payload: { roundNo: 1 } });
  });

  // Issue 88: consensus with questions of the current round unanswered closes the round without them, and the split is
  // drafted from the document, which lists them as not answered -- the dialog says so, and how many.
  it("asks before consensus while the current round's questions are unanswered, and says what happens to them", () => {
    const onCommand = mount(requirementView("awaiting-answers"));
    fireEvent.click(screen.getByRole("button", { name: "We agree" }));
    expect(onCommand).not.toHaveBeenCalled();
    let dialog = screen.getByRole("dialog", { name: "2 questions in round 1 are not answered" });
    expect(within(dialog).getByText(/nothing tells the model to take the recommended answers/)).toBeTruthy();
    // The open branches the model still lists are named in the same dialog.
    expect(within(dialog).getByText("sync to a cloud drive")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep discussing" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "We agree" }));
    dialog = screen.getByRole("dialog", { name: "2 questions in round 1 are not answered" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Agree anyway" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-consensus", groupId: "r", expectedRevision: 3, payload: { roundNo: 1 } });
  });

  // Tester #354 (batch D C3): consensus on a round with no questions wrote empty glossary and ADR decisions, so they fell
  // out of the document. With no questions and any glossary entry or ADR, "We agree" finishes by answering the round
  // (each accepted, as the round form's default), which closes clarification in the same command.
  describe("a round with no questions (#354)", () => {
    const zeroQuestions = (openBranches: string[], keepDecisions = true): RequirementViewV1 => {
      const base = requirementView("awaiting-answers");
      const result = { ...base.rounds[0]!.result!, questions: [], openBranches, ...(keepDecisions ? {} : { glossary: [], adrs: [] }) };
      return { ...base, rounds: [{ ...base.rounds[0]!, result }] };
    };
    const FINISH = { verb: "requirement-answer", groupId: "r", expectedRevision: 3, payload: {
      finish: true, roundNo: 1, answers: [], glossaryDecisions: [{ id: "R1.G1", accept: true }], adrDecisions: [{ id: "R1.ADR1", accept: true }] } };

    it("We agree answers the round with finish: true, accepting its glossary entries and ADRs", () => {
      const onCommand = mount(zeroQuestions([]));
      fireEvent.click(screen.getByRole("button", { name: "We agree" }));
      // mutation: keep the old consensus send -> requirement-consensus {roundNo: 1}, red here.
      expect(onCommand).toHaveBeenCalledWith(FINISH);
    });

    it("still asks first when open branches remain, then finishes the same way", () => {
      const onCommand = mount(zeroQuestions(["sync to a cloud drive"]));
      fireEvent.click(screen.getByRole("button", { name: "We agree" }));
      expect(onCommand).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole("dialog", { name: "The model still lists open branches" })).getByRole("button", { name: "Agree anyway" }));
      expect(onCommand).toHaveBeenCalledWith(FINISH);
    });

    // Batch D fix wave I-1: the person's Reject in the round form is honoured, and the answer draft is handed back so the
    // App's store clears it once sent.
    it("honours a Reject set in the round form", () => {
      const onCommand = mount(zeroQuestions([]));
      fireEvent.click(within(screen.getByRole("group", { name: /R1\.G1/ })).getByRole("radio", { name: "Reject" }));
      fireEvent.click(screen.getByRole("button", { name: "We agree" }));
      // mutation: always accept (ignore the stored decisions) -> red here.
      expect(onCommand).toHaveBeenCalledWith({ ...FINISH, payload: { ...FINISH.payload, glossaryDecisions: [{ id: "R1.G1", accept: false }] } });
    });

    it("passes the round's answer draft with the command, so the App clears it", () => {
      const view = zeroQuestions([]);
      const key = answerKey(view.summary.repoId, view.summary.groupId, view.requirement.requirementId, 1);
      const stored = { choice: {}, decisions: { "R1.ADR1": false } };
      const onCommand = vi.fn();
      render(<RequirementsPanel config={config as ControlConfigV1} summary={summaryWith(view) as ControlSummaryV1} views={{ r: view }} selected="r" agents={null} language="en"
        onSelect={() => {}} onCommand={onCommand} drafts={{ ...EMPTY_DRAFTS, answer: { [key]: stored } }} onDraft={() => {}} />);
      fireEvent.click(screen.getByRole("button", { name: "We agree" }));
      // mutation: drop the submitted draft argument -> red here.
      expect(onCommand).toHaveBeenCalledWith({ ...FINISH, payload: { ...FINISH.payload, adrDecisions: [{ id: "R1.ADR1", accept: false }] } }, { slot: "answer", key, value: stored });
    });

    it("with nothing to decide either, it is consensus as before", () => {
      const onCommand = mount(zeroQuestions([], false));
      fireEvent.click(screen.getByRole("button", { name: "We agree" }));
      expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-consensus", groupId: "r", expectedRevision: 3, payload: { roundNo: 1 } });
    });
  });

  // Issue 89: a split that failed shows why, and both ways on -- retry the split, or archive the requirement.
  it("shows a failed split's reasons with Retry and Archive", () => {
    const base = requirementView("awaiting-review");
    const reason = "graph:buildGraph: no schedulable task among a, b — a cycle slipped through";
    const view: RequirementViewV1 = {
      ...base,
      summary: { ...base.summary, requirement: { ...base.summary.requirement!, draftState: "failed", reasonCode: "split-validation-exhausted" } },
      drafts: [{ ...base.drafts[0]!, state: "failed", autoRetry: 2, draftHash: null, reasons: [reason], layers: null, implicitEdges: null, reasonCode: "split-validation-exhausted" }],
    };
    const onCommand = mount(view);
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.getByText(/failed code's checks three times/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
    fireEvent.click(screen.getByRole("button", { name: "Archive group" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "archive-group", groupId: "r", expectedRevision: 3, payload: {} });
  });

  it("shows the layers code computed and the conflict behind each implicit edge, and accepts with the draft hash", () => {
    const onCommand = mount(requirementView("awaiting-review"));
    expect(screen.getByText("Layer 1: exporter")).toBeTruthy();
    expect(screen.getByText("Layer 2: images")).toBeTruthy();
    expect(screen.getByText("exporter before images: src/** ∩ src/**")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Accept this split" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-draft-accept", groupId: "r", expectedRevision: 3, payload: { draftNo: 1, draftHash: "d".repeat(64) } });
  });

  it("explains a reason code in one line and retries the requirement", () => {
    const onCommand = mount(requirementView("failed"));
    expect(screen.getByText(/were invalid three times/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
  });

  // Tester follow-up E §7 (#125): a step whose last call failed says the call failed -- not that the model's output was
  // invalid three times -- beside the failed call's code and the provider's words, and is retried like the old codes.
  it("explains clarify-call-failed and split-call-failed in one line, beside the failed call's code and detail, with Retry", async () => {
    const call = { runId: "run-1", overviewHash: null, commit: null, usage: null, outcome: "failed" as const, reason: "codex-turn-failed", detail: "upstream 502" };
    const failedRound = requirementView("failed");
    const clarify: RequirementViewV1 = { ...failedRound, summary: { ...failedRound.summary, requirement: { ...failedRound.summary.requirement!, reasonCode: "clarify-call-failed" } },
      rounds: [{ ...failedRound.rounds[0]!, reasonCode: "clarify-call-failed", calls: [call] }] };
    const onCommand = mount(clarify);
    expect(screen.getByRole("alert").textContent).toContain("clarify-call-failed · This round's call failed, so the model gave no answer to check; the failed call's code and details are shown with it.");
    expect(screen.getByRole("alert").textContent).not.toContain("invalid three times");
    expect([...document.querySelectorAll('p[role="status"]')].map((p) => p.textContent)).toContain("codex-turn-failed · upstream 502");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
    cleanup();
    const base = requirementView("awaiting-review");
    const split: RequirementViewV1 = { ...base, summary: { ...base.summary, requirement: { ...base.summary.requirement!, draftState: "failed", reasonCode: "split-call-failed" } },
      drafts: [{ ...base.drafts[0]!, state: "failed", autoRetry: 2, draftHash: null, reasons: [], layers: null, implicitEdges: null, reasonCode: "split-call-failed", calls: [call] }] };
    mount(split);
    expect(screen.getByRole("alert").textContent).toContain("split-call-failed · The split's call failed, so the model gave no split to check; the failed call's code and details are shown with it.");
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      render(<RequirementsPanel config={config as ControlConfigV1} summary={summaryWith(clarify) as ControlSummaryV1} views={{ r: clarify }} selected="r" agents={null} language="zh" onSelect={() => {}} onCommand={vi.fn()} />);
      expect(screen.getByRole("alert").textContent).toContain("clarify-call-failed · 这一轮的调用失败了，模型没有给出可检查的回答；失败调用的代码和详情一并显示。");
    } finally { await i18n.changeLanguage("en"); }
  });

  // Dogfood finding (1) (session 3ba26002): a call that ended on an exhausted quota is not retried by Orca; the step says
  // why, when the quota resets (from the summary's agentQuota), and keeps Retry for after a switch or the reset.
  it("explains requirement-agent-quota with the reset time, beside the provider's words, with Retry", async () => {
    const resetAt = new Date(2026, 10, 23, 7, 13).getTime();
    const call = { runId: "run-1", overviewHash: null, commit: null, usage: null, outcome: "failed" as const, reason: "codex-exit-error", detail: "You've hit your usage limit.", cause: "quota" as const, resetAt };
    const failedRound = requirementView("failed");
    const quota: RequirementViewV1 = { ...failedRound, summary: { ...failedRound.summary, requirement: { ...failedRound.summary.requirement!, reasonCode: "requirement-agent-quota",
      agentQuota: { detail: "You've hit your usage limit.", resetAt, next: "switch or wait" } } },
      rounds: [{ ...failedRound.rounds[0]!, reasonCode: "requirement-agent-quota", calls: [call] }] };
    const onCommand = mount(quota);
    // mutation: drop the locale line or the REASONS entry -> red
    expect(screen.getByRole("alert").textContent).toContain("requirement-agent-quota · The agent's usage quota ran out, so Orca did not retry the call. Switch the requirement's agent, or wait until the quota resets, then retry.");
    // mutation: drop the reset line -> red
    // Review M9 (session 3ba26002): the time in the app's language, not the browser's.
    // mutation: format with the browser locale -> red (the test runner's locale is not zh)
    expect(screen.getByRole("alert").textContent).toContain(`The quota resets at ${new Date(resetAt).toLocaleString("en")}.`);
    expect([...document.querySelectorAll('p[role="status"]')].map((p) => p.textContent)).toContain("codex-exit-error · The model process exited with an error before it gave an answer. Look at the run's evidence, then retry the task. · You've hit your usage limit.");
    // Retry is there for any failed step (`stalled`), so the RETRYABLE entry is a redundant guard here, not pinned.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      render(<RequirementsPanel config={config as ControlConfigV1} summary={summaryWith(quota) as ControlSummaryV1} views={{ r: quota }} selected="r" agents={null} language="zh" onSelect={() => {}} onCommand={vi.fn()} />);
      expect(screen.getByRole("alert").textContent).toContain("requirement-agent-quota · 智能体的用量额度已用完，Orca 没有重试这次调用。请为需求换一个智能体，或等额度重置后再重试。");
      expect(screen.getByRole("alert").textContent).toContain(`额度将于 ${new Date(resetAt).toLocaleString("zh")} 重置。`);
    } finally { await i18n.changeLanguage("en"); }
  });
});

// Task 13 implementer additions (session b5e8d368, 2026-10-02): the branches the plan's five criteria do not reach.
const withSummary = (view: RequirementViewV1, requirement: Partial<NonNullable<RequirementViewV1["summary"]["requirement"]>>): RequirementViewV1 =>
  ({ ...view, summary: { ...view.summary, requirement: { ...view.summary.requirement!, ...requirement } } });

describe("the Requirements section, the rest of its branches (N1 spec §11.2)", () => {
  it("defaults the new requirement's content language to the UI language and opens it on a registered repository", () => {
    const onCommand = vi.fn();
    const view = requirementView("answered");
    // The panel speaks Chinese here (language prop); the criterion still reads the English catalogue, set up in tests/setup.ts.
    render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{}} selected={null} agents={null} language="zh" onSelect={() => {}} onCommand={onCommand} />);
    const form = screen.getByRole("form", { name: "New requirement" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Idea" }), { target: { value: "Let people print a page." } });
    fireEvent.click(within(form).getByRole("button", { name: "Start clarifying" }));
    const action = onCommand.mock.calls[0]![0];
    expect(action).toEqual({ verb: "requirement-open", groupId: action.payload.groupId, expectedRevision: 0, payload: {
      groupId: action.payload.groupId, repoId: "repo", idea: "Let people print a page.", contentLanguage: "zh",
      limit: { tokens: null, activeMs: 14_400_000, attempts: 40, sessions: 40 } } });
    expect(action.payload.groupId).toMatch(/^requirement-/);
  });

  it("offers no new-requirement form when no repository is registered", () => {
    const view = requirementView("answered");
    render(<RequirementsPanel config={{ ...config, repositories: [] }} summary={summaryWith(view)} views={{}} selected={null} agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} />);
    expect(screen.getByRole("note").textContent).toBe("No repository is registered with this panel.");
    expect(screen.queryByRole("form", { name: "New requirement" })).toBeNull();
  });

  it("lists every group that carries a requirement and opens the one clicked", () => {
    const onSelect = vi.fn();
    const view = requirementView("answered");
    render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{}} selected={null} agents={null} language="en" onSelect={onSelect} onCommand={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Requirement list" })).getByRole("button", { name: /^r · clarifying/ }));
    expect(onSelect).toHaveBeenCalledWith("r");
  });

  it("explains an exhausted budget without a retry, and raises the limit instead", () => {
    const onCommand = mount(withSummary(requirementView("answered"), { waiting: "requirement-budget-exhausted" }));
    expect(screen.getByText(/does not fit the limit/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    const form = screen.getByRole("form", { name: "Raise the limit" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Token limit" }), { target: { value: "12000000" } });
    fireEvent.click(within(form).getByRole("button", { name: "Raise the limit" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "set-limit", groupId: "r", expectedRevision: 3, payload: { limit: { tokens: 12_000_000, activeMs: 0, attempts: 0, sessions: 0 } } });
  });

  it("retries a round the person stopped, which carries no reason code", () => {
    const view = requirementView("answered");
    const onCommand = mount({ ...view, rounds: [...view.rounds, { ...view.rounds[0]!, roundNo: 2, state: "interrupted", result: null, answers: null }] });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
  });

  it("shows drafting with a stop button that stops the call in flight", () => {
    const view = requirementView("answered");
    const onCommand = mount({ ...view, rounds: [...view.rounds, { ...view.rounds[0]!, roundNo: 2, state: "drafting", result: null, answers: null }] });
    // Issue #87: it says what is drafted (was /The model is drafting\./).
    expect(screen.getByText(/The model is drafting round 2's questions\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "handoff-stop", groupId: "r", expectedRevision: 3, payload: {} });
  });

  it("sends a draft back with the person's feedback", () => {
    const onCommand = mount(requirementView("awaiting-review"));
    fireEvent.change(screen.getByRole("textbox", { name: "Feedback" }), { target: { value: "Fold the two into one." } });
    fireEvent.click(screen.getByRole("button", { name: "Send back" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "requirement-draft-feedback", groupId: "r", expectedRevision: 3, payload: { draftNo: 1, feedback: "Fold the two into one." } });
  });

  it("explains a path-blocked export, a conflict told apart by its reason code, and retries it", () => {
    const view = withSummary(requirementView("awaiting-review"), { reasonCode: "requirement-export-path-blocked", exportState: "conflict" });
    const onCommand = mount({ ...view, requirement: { ...view.requirement, export: { ...view.requirement.export, state: "conflict", detail: "path:.orca" } } });
    expect(screen.getByRole("alert").textContent).toMatch(/^requirement-export-path-blocked · .*\.orca/);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
  });

  it("explains a pending export, and names the export commit once it is done", () => {
    const view = requirementView("awaiting-review");
    const at = (state: "pending" | "done", commit: string | null): RequirementViewV1 => ({ ...view, requirement: { ...view.requirement, export: { ...view.requirement.export, state, commit } } });
    mount(at("pending", null));
    expect(screen.getByRole("status").textContent).toMatch(/^requirement-export-pending · /);
    cleanup();
    mount(at("done", "c0ffee1"));
    expect(screen.getByText("Export: done · Commit c0ffee1")).toBeTruthy();
  });

  it("names a refused requirement command's reason code in one line", () => {
    const view = requirementView("answered");
    render(<RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()}
      refusal={{ status: 422, code: "requirement-not-split", message: "requirement-not-split", commandRevision: 3 }} />);
    // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the words before the code (#220).
    expect(screen.getByRole("alert").textContent).toMatch(/not been split.* · requirement-not-split$/);
  });
});

describe("a clarifying group in Task control (N1 spec §11.2)", () => {
  it("links to Requirements with a badge instead of opening the group there", () => {
    const view = requirementView("answered");
    const onSelect = vi.fn();
    render(<ControlPanel config={config} summary={summaryWith(view)} recovery={{ schema: "orca-control-recovery-v1", epoch: "e-1", dispatchBlocked: false, blockers: [] }}
      groups={{}} selected={null} drafts={{}} uncertain={[]} refusal={null} refetchRequired={false} onSelect={onSelect} onDraft={() => {}} onCommand={() => {}} />);
    const groups = screen.getByRole("navigation", { name: "Control groups" });
    expect(within(groups).getByRole("button", { name: "More actions" })).toBeTruthy();
    const link = within(groups).getByRole("link");
    expect(link.getAttribute("href")).toBe("#requirements");
    expect(link.textContent).toBe("r · clarifying · requirement — open in Requirements");
  });
});

// Final review fix wave (session b5e8d368, 2026-10-02), finding 3: a round that waits because usage is unknown says so,
// and offers neither a retry nor a raise (neither clears unknown usage in version 1).
describe("a requirement whose usage is unknown (final review finding 3)", () => {
  it("names requirement-usage-unknown in one line, with no retry and no raise", () => {
    const view = requirementView("answered");
    mount(withSummary({ ...view, rounds: [...view.rounds, { ...view.rounds[0]!, roundNo: 2, state: "drafting", result: null, answers: null, waiting: "requirement-usage-unknown" }] },
      { roundNo: 2, roundState: "drafting", waiting: "requirement-usage-unknown", usageUnknown: true }));
    expect(screen.getByRole("alert").textContent).toMatch(/^requirement-usage-unknown · .*usage is unknown/);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Raise the limit" })).toBeNull();
  });
});

// Final review fix wave, findings 4 and 5: a blocked call is named with a run-scoped retry; a stopped requirement with
// no call in flight offers Retry (which lifts the stop) and no second Stop.
describe("a blocked or stopped requirement (final review findings 4 and 5)", () => {
  const drafting = (): RequirementViewV1 => {
    const view = requirementView("answered");
    return withSummary({ ...view, rounds: [...view.rounds, { ...view.rounds[0]!, roundNo: 2, state: "drafting", result: null, answers: null }] }, { roundNo: 2, roundState: "drafting" });
  };

  it("names a blocked call's reason and retries that run", () => {
    const onCommand = mount(withSummary({ ...drafting(), blockedCallRecovery: { kind: "retry", runId: "run-7" } }, { blockedRun: { runId: "run-7", reason: "repository-path" } }));
    expect(screen.getByRole("alert").textContent).toMatch(/^repository-path · This step's call is blocked/);
    fireEvent.click(screen.getByRole("button", { name: "Retry this call" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "run", runId: "run-7" } });
  });

  it("offers Retry, and no Stop, on a stopped requirement whose round is still drafting", () => {
    const view = drafting();
    const onCommand = mount({ ...view, summary: { ...view.summary, stopMode: "handoff", stopState: "handoff-complete" } });
    expect(screen.getByRole("alert").textContent).toMatch(/Stopped; no call is made until Retry lifts the stop\./);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
  });

  // Issue 91: a stop whose frozen call could not hand off (partial) or whose outcome is unknown (unresolved) offered no
  // Retry, so the requirement sat stopped with nothing to press. The server lifts the first and asks again for the second.
  // Review fix (minor 4): an unresolved stop offers Retry only when the server says it can act (stopRetryable).
  it.each(["handoff-partial", "handoff-unresolved"] as const)("offers Retry on a requirement stopped in %s", (stopState) => {
    const view = withSummary(drafting(), { stopRetryable: true });
    const onCommand = mount({ ...view, summary: { ...view.summary, stopMode: "handoff", stopState } });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "group", groupId: "r" } });
  });

  it("keeps the explanation but offers no Retry on an unresolved stop the retry cannot act on", () => {
    const view = withSummary(drafting(), { stopRetryable: false });
    mount({ ...view, summary: { ...view.summary, stopMode: "handoff", stopState: "handoff-unresolved" } });
    expect(screen.getByRole("alert").textContent).toContain("a stopped call's outcome is not known yet");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

// Review fix (important 1, issue 94): a requirement group whose stored body does not parse is named on the Requirements
// page too (the server says which unreadable groups hold a requirement), so the page never drops it silently.
describe("an unreadable requirement group on the Requirements page (issue 94)", () => {
  it("shows a row naming the requirement group's id and parse error, and not a plan group's", () => {
    const view = requirementView("answered");
    const reason = "group-body-invalid:Expected boolean, received number";
    const summary = { ...summaryWith(view), unreadable: [{ groupId: "g-1e36", reason, requirement: true }, { groupId: "g-plan", reason, requirement: false }] } as ControlSummaryV1;
    render(<RequirementsPanel config={config as ControlConfigV1} summary={summary} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} />);
    const rows = screen.getAllByRole("alert").filter((row) => row.textContent!.includes("cannot be read"));
    expect(rows.map((row) => row.textContent)).toEqual([`g-1e36 · stored group cannot be read: ${reason}`]);
  });
});
