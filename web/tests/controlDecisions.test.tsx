// @vitest-environment jsdom
/**
 * Control run decisions plan Task 11: a group's decisions in the panel. A decision kept outside the ledger says so, with its
 * reason, and asks for nothing; 纠正 opens the correction only for a decision in the working tree
 * of a known project; a blocked run's entries are listed under 未落地的决定; a settled run that reported nothing says so.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { RunDecisions } from "../src/RunDecisions.js";
import type { ControlAction } from "../src/controlApi.js";
import type { GroupDecisionsViewV1 } from "../src/controlTypes.js";
import i18n from "../src/i18n.js";
import { config, run, view, workItem, DECISION_DEFAULTS, IMPORTANCE_DEFAULT, DECISIONS_VIEW_DEFAULTS } from "./fixtures/board.js";

afterEach(async () => { cleanup(); await i18n.changeLanguage("en"); });

type DecisionRun = GroupDecisionsViewV1["tasks"][number]["runs"][number];
const decisionRun = (over: Partial<DecisionRun> = {}): DecisionRun => ({
  runId: "run-a", settled: true, reported: "array", decisions: [], pending: [], unlanded: [], ...over,
});
const pendingItem = (over: Partial<DecisionRun["pending"][number]> = {}): DecisionRun["pending"][number] => ({ ...IMPORTANCE_DEFAULT,
  pendingId: "pending-run-a-0", reason: 'kind-unknown:"opinion"', question: "Which store?", chose: "sqlite", state: "allowed", allowed: { by: "orca", via: "landing", at: 1, allowanceId: null }, ...over,
});
const decision = (where: DecisionRun["decisions"][number]["where"]): DecisionRun["decisions"][number] => ({ ...DECISION_DEFAULTS,
  id: "run-a/agent-1", where, question: "Which port?", chose: "8080", kind: "interface", scope: "task",
});
const groupDecisions = (runs: DecisionRun[], projectKey: string | null = "github.com/example/orca"): GroupDecisionsViewV1 => ({ ...DECISIONS_VIEW_DEFAULTS,
  schema: "orca-group-decisions-v1", groupId: "g", projectKey,
  tasks: [{ taskId: "a", runs }],
});

const showRun = (r: DecisionRun, over: { projectKey?: string | null; archived?: boolean; onCorrect?: (projectKey: string, decisionId: string) => void } = {}) => {
  const onCommand = vi.fn<(action: ControlAction) => void>();
  render(<RunDecisions groupId="g" revision={6} run={r} projectKey={over.projectKey === undefined ? "github.com/example/orca" : over.projectKey}
    onCommand={onCommand} onCorrect={over.onCorrect} archived={over.archived === true} />);
  return onCommand;
};

const showGroup = (decisions: GroupDecisionsViewV1, onCorrectDecision = vi.fn()) => {
  render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "progress", taskId: null, runId: null }}
    view={view([workItem({ taskId: "a", currentRunId: "run-a" })], [run({ runId: "run-a", state: "settled-recoverable" })])}
    config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} decisions={decisions} onCorrectDecision={onCorrectDecision} />);
  return onCorrectDecision;
};

// Ruling (human, 2026-12-24, "旧审批流：自动结清旧行并整块删除"; landed-undo spec 2026-12-23, Correction 1): nothing here waits for a person.
describe("decisions kept outside the ledger", () => {
  it("shows the entry, its reason and who settled it, and offers no action on it", async () => {
    showGroup(groupDecisions([decisionRun({ pending: [pendingItem()] })]));
    fireEvent.click(screen.getByRole("button", { name: "a", expanded: false }));
    const item = screen.getByRole("listitem", { name: "pending-run-a-0" });
    for (const text of ["Which store?", "sqlite", 'kind-unknown:"opinion"', "Kept here only (not in the ledger)"]) expect(item.textContent).toContain(text);
    // mutation: give the row an action again -> red
    expect(within(item).queryAllByRole("button")).toEqual([]);
    expect(within(item).queryAllByRole("textbox")).toEqual([]);
    cleanup();
    await i18n.changeLanguage("zh");
    showRun(decisionRun({ pending: [pendingItem()] }));
    expect(screen.getByText("只保留在这里（未写入台账）")).toBeTruthy();
  });

  it("names an answer a person gave before", () => {
    showRun(decisionRun({ pending: [
      pendingItem({ pendingId: "p-approved", state: "approved", allowed: undefined }), pendingItem({ pendingId: "p-rejected", state: "rejected", allowed: undefined }),
      pendingItem({ pendingId: "p-allowed", allowed: { by: "ana", via: "web", at: 1, allowanceId: null } }),
    ] }));
    const word = (name: string) => screen.getByRole("listitem", { name }).querySelector("span")!.textContent;
    expect([word("p-approved"), word("p-rejected"), word("p-allowed")]).toEqual(["Approved", "Rejected", "Allowed"]);
  });
});

describe("decision rows (control run decisions Task 11)", () => {
  it("the 纠正 action opens the correction for a working-tree decision", async () => {
    await i18n.changeLanguage("zh");
    const onCorrect = showGroup(groupDecisions([decisionRun({ decisions: [decision("working-tree")] })]));
    fireEvent.click(screen.getByRole("button", { name: "a", expanded: false }));
    fireEvent.click(screen.getByRole("button", { name: "纠正" }));
    // Tester round 2 §9.4 (#47): the run the correction starts from travels with it (group, task, run).
    expect(onCorrect.mock.calls).toEqual([["github.com/example/orca", "run-a/agent-1", { groupId: "g", taskId: "a", runId: "run-a" }]]);
  });

  it("the 纠正 action is disabled, with a note, for a not-yet-integrated decision", () => {
    const onCorrect = vi.fn();
    showRun(decisionRun({ decisions: [decision("group-branch")] }), { onCorrect });
    const row = screen.getByRole("listitem", { name: "run-a/agent-1" });
    const button = within(row).getByRole("button", { name: "Correct" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(row.textContent).toContain("Not yet integrated");
    expect(row.textContent).toContain("Correcting needs the decision in the checked-out working tree of a known project.");
    fireEvent.click(button);
    expect(onCorrect).not.toHaveBeenCalled();
    cleanup();
    // On the target branch but not checked out: no correction, and it is integrated, so no "not yet integrated".
    showRun(decisionRun({ decisions: [decision("target")] }), { onCorrect });
    const onTarget = screen.getByRole("listitem", { name: "run-a/agent-1" });
    expect([(within(onTarget).getByRole("button", { name: "Correct" }) as HTMLButtonElement).disabled, onTarget.textContent?.includes("Not yet integrated")]).toEqual([true, false]);
    cleanup();
    // In the working tree, but the project is not known: still no correction.
    showRun(decisionRun({ decisions: [decision("working-tree")] }), { onCorrect, projectKey: null });
    expect((screen.getByRole("button", { name: "Correct" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("what a run reported (control run decisions Task 11)", () => {
  it("lists a blocked run's entries under 未落地的决定", async () => {
    await i18n.changeLanguage("zh");
    showRun(decisionRun({ unlanded: [{ ...IMPORTANCE_DEFAULT, entryIndex: 0, question: "first", chose: "c" }, { ...IMPORTANCE_DEFAULT, entryIndex: 1, question: null, chose: "second" }] }));
    const list = screen.getByRole("list", { name: "未落地的决定" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["first → c", "— → second"]);
  });

  it("says the run reported no decisions", () => {
    showRun(decisionRun({ reported: "absent" }));
    expect(screen.getByRole("region", { name: "Decisions of run-a" }).textContent).toContain("This run reported no decisions");
    cleanup();
    // A run that has not settled may still report: it says nothing of the kind yet.
    showRun(decisionRun({ reported: "absent", settled: false }));
    expect(screen.getByRole("region", { name: "Decisions of run-a" }).textContent).not.toContain("This run reported no decisions");
    cleanup();
    showRun(decisionRun({ reported: "malformed" }));
    expect(screen.getByRole("region", { name: "Decisions of run-a" }).textContent).toContain("This run's decisions were not a list");
    cleanup();
    showRun(decisionRun({ reported: "unreadable" }));
    expect(screen.getByRole("region", { name: "Decisions of run-a" }).textContent).toContain("This run's saved report could not be read");
  });
});

// Kanban spec 2026-10-20 §9a (session 9ec98639): a landed decision Orca flagged is red until a person ratifies or corrects it.
describe("flagged decisions (kanban spec §9a)", () => {
  const flagged = (state: "flagged" | "ratified" | "corrected"): DecisionRun["decisions"][number] => ({
    ...decision("working-tree"), flag: { state, source: "reconcile", reason: "merged both sides", evidence: [] },
  });

  it("shows a flagged decision red with its reason, and Ratify sends ratify-flagged-decision for it", () => {
    const onCommand = showRun(decisionRun({ decisions: [flagged("flagged")] }));
    const item = screen.getByRole("listitem", { name: "run-a/agent-1" });
    expect(within(item).getByTestId("decision-flagged").getAttribute("data-tone")).toBe("danger");
    expect(item.textContent).toContain("Landed, flagged by reconcile: merged both sides");
    // Disagreeing is the existing correction, still offered beside it.
    expect(within(item).getByRole("button", { name: "Correct" })).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: "Ratify" }));
    expect(onCommand.mock.calls).toEqual([[{ verb: "ratify-flagged-decision", groupId: "g", expectedRevision: 6, payload: { decisionId: "run-a/agent-1" } }]]);
  });

  it("a ratified or corrected flag is a plain note with no Ratify", () => {
    showRun(decisionRun({ decisions: [flagged("ratified")] }));
    expect(screen.queryByTestId("decision-flagged")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ratify" })).toBeNull();
    expect(screen.getByText("Ratified")).toBeTruthy();
    cleanup();
    showRun(decisionRun({ decisions: [flagged("corrected")] }));
    expect(screen.queryByRole("button", { name: "Ratify" })).toBeNull();
    expect(screen.getByText("Corrected")).toBeTruthy();
  });

  it("lists a group-level flag with Ratify (kanban spec §9a.2)", () => {
    const onCommand = vi.fn();
    render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "progress", taskId: null, runId: null }}
      view={view([workItem({ taskId: "a", currentRunId: "run-a" })], [run({ runId: "run-a", state: "settled-recoverable" })])}
      config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={onCommand}
      decisions={{ ...groupDecisions([]), flaggedCount: 1, groupFlags: [{ decisionId: "integration-conflict:g:1", state: "flagged", source: "integration-conflict", reason: "an agent resolved it", evidence: [] }] }} />);
    const line = screen.getByTestId("group-flag");
    expect(line.textContent).toContain("Landed, flagged by integration-conflict: an agent resolved it");
    fireEvent.click(within(line).getByRole("button", { name: "Ratify" }));
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "ratify-flagged-decision", groupId: "g", payload: { decisionId: "integration-conflict:g:1" } });
  });

  it("the group says how many landed decisions are flagged, and says nothing when none is", () => {
    showGroup({ ...groupDecisions([decisionRun({ decisions: [flagged("flagged")] })]), flaggedCount: 1 });
    expect(screen.getByTestId("group-flagged").textContent).toBe("1 landed decision flagged for review");
    cleanup();
    showGroup({ ...groupDecisions([decisionRun({ decisions: [flagged("ratified")] })]), flaggedCount: 0 });
    expect(screen.queryByTestId("group-flagged")).toBeNull();
  });
});
