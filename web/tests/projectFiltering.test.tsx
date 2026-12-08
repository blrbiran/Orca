// @vitest-environment jsdom
/**
 * Project filtering spec §3, §5 (selection lifecycle), §8: the sidebar chooses "All projects" or one project; the
 * choice is this browser's (orca.projectView beside orca.project); a panel with fewer than two projects has no "All";
 * and whatever is open (group, requirement, decision) closes when the scope changes -- but not when the first project
 * list merely resolves. the first describes cover the selector, storage and the open details; "two-project lists" covers Task control, Requirements and the outcome-unknown line; "decision identity and count" covers the Decisions pane following the scope.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { PROJECT_KEY } from "../src/project.js";
import { PROJECT_VIEW_KEY } from "../src/projectScope.js";
import { HIDDEN_BY_FILTER } from "../src/DecisionsView.js";
import { rowKey } from "../src/DecisionList.js";
import { UNCERTAIN_COMMANDS_KEY } from "../src/controlApi.js";
import type { GroupSummaryV1, RequirementViewV1 } from "../src/controlTypes.js";
import { PLAN, amount, view as boardView, workItem } from "./fixtures/board.js";
import { requirementView } from "./fixtures/requirement.js";
import { optionsOf as offered, pickOption, shownText } from "./selectControl.js";
import { ALPHA, BETA, TWO_PROJECTS, decisionRow, groupSummary, installFakePanel, planGroupView, twoConfig } from "./fixtures/twoProjects.js";
import type { FakePanel } from "./fixtures/twoProjects.js";
import { openImportMenu } from "./fixtures/newMenu.js";

let panel: FakePanel;
beforeEach(() => { panel = installFakePanel(); });
// Tester round 2 §9.3: an opened decision is now in the URL and a remounted App opens it again, so each test starts at "/".
afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); vi.restoreAllMocks(); window.history.replaceState(null, "", "/"); });

/** Ruling R1 (#219): only the current section renders, so a criterion opens the section it reads first. */
async function go(hash: string): Promise<void> { await act(async () => { window.location.hash = hash; window.dispatchEvent(new Event("hashchange")); }); }

// Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the sidebar picker is driven by keyboard, read by its shown text.
const projectSelect = (): HTMLElement => screen.getByRole("combobox", { name: "Project" });
const optionNames = async (): Promise<string[]> => (await offered(projectSelect())).map(([name]) => name);
const chooseAll = (): Promise<void> => pickOption(projectSelect(), "All projects");
const ready = async (): Promise<void> => { await screen.findByRole("combobox", { name: "Project" }); };

/** One group per project, plus a requirement of alpha, one decision per project; every one of them openable. */
function seedOpenables(): void {
  const requirement: RequirementViewV1 = requirementView("awaiting-answers");
  const rSummary = { ...requirement.summary, groupId: "r", repoId: ALPHA };
  panel.requirementViews["r"] = { ...requirement, epoch: "epoch-a", summary: rSummary, requirement: { ...requirement.requirement, repoId: ALPHA } };
  const ga = groupSummary("ga", ALPHA);
  const gb = groupSummary("gb", BETA);
  panel.summary = { ...panel.summary, groups: [ga, gb, rSummary] };
  panel.groupViews["ga"] = planGroupView(ga);
  panel.groupViews["gb"] = planGroupView(gb);
  panel.todo = [decisionRow("alpha", "run-a/1"), decisionRow("beta", "run-b/1")];
  for (const row of panel.todo) {
    panel.decisions[rowKey(row)] = { id: row.id, question: `question of ${row.id}`, chose: "c", because: "b", alternatives: [] };
  }
}
const openGroup = async (groupId: string): Promise<void> => {
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${groupId} · `) }));
  await screen.findByRole("region", { name: `Control group ${groupId}` });
};
const openDecision = async (id: string): Promise<void> => {
  await screen.findByText("epoch epoch-a");
  const button = await waitFor(() => {
    const found = screen.queryAllByRole("button").find((candidate) => candidate.closest(".decision-list") !== null && candidate.textContent?.includes(id));
    expect(found).toBeDefined(); return found!;
  });
  fireEvent.click(button!);
  expect((await screen.findByTestId("decision-question")).textContent).toBe(`question of ${id}`);
};

describe("view mode and persistence", () => {
  it("1: two projects offer All projects first; choosing it stores the view and keeps the project", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    render(<App />);
    await ready();
    expect(await optionNames()).toEqual(["All projects", "Alpha", "Beta"]);
    expect(shownText(projectSelect())).toBe("Alpha");
    // The project is stored when the person picks one (a first start stores nothing); All must leave that choice alone.
    await pickOption(projectSelect(), "Beta");
    await pickOption(projectSelect(), "Alpha");
    await chooseAll();
    await waitFor(() => expect(shownText(projectSelect())).toBe("All projects"));
    expect(window.localStorage.getItem(PROJECT_VIEW_KEY)).toBe("all");
    expect(window.localStorage.getItem(PROJECT_KEY)).toBe("alpha");
  });

  it("2: a stored All survives a reload; choosing a project leaves All and survives a reload too", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    window.localStorage.setItem(PROJECT_VIEW_KEY, "all");
    window.localStorage.setItem(PROJECT_KEY, "beta");
    const first = render(<App />);
    await ready();
    expect(shownText(projectSelect())).toBe("All projects");
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));
    expect(window.localStorage.getItem(PROJECT_VIEW_KEY)).toBe("project");
    expect(window.localStorage.getItem(PROJECT_KEY)).toBe("beta");
    first.unmount();
    render(<App />);
    await ready();
    expect(shownText(projectSelect())).toBe("Beta");
  });

  it("3: with one project there is no All option, and a stored All is normalised to project", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    panel.projects = { status: 200, body: { projects: [TWO_PROJECTS[0]] } };
    window.localStorage.setItem(PROJECT_VIEW_KEY, "all");
    render(<App />);
    await ready();
    expect(await optionNames()).toEqual(["Alpha"]);
    expect(shownText(projectSelect())).toBe("Alpha");
    await waitFor(() => expect(window.localStorage.getItem(PROJECT_VIEW_KEY)).toBe("project"));
  });

  it("4: a bogus stored view means project; storage that throws still renders and switches", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    window.localStorage.setItem(PROJECT_VIEW_KEY, "bogus");
    const first = render(<App />);
    await ready();
    expect(shownText(projectSelect())).toBe("Alpha");
    first.unmount();
    window.localStorage.clear();

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<App />);
    await ready();
    expect(await optionNames()).toEqual(["All projects", "Alpha", "Beta"]);
    await chooseAll();
    await waitFor(() => expect(shownText(projectSelect())).toBe("All projects"));
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));
  });
});

describe("selection lifecycle", () => {
  it("5: a project that disappears from the list falls back to the first, and its open group and decision close", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group (Task control) and the decision (Decisions) no longer
    // render together; both are opened, the group is seen still open on Task control when the list drops beta, and the
    // decision's close is read on Decisions.
    seedOpenables();
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    await pickOption(projectSelect(), "Beta");
    await openGroup("gb");
    await go("#decisions");
    await openDecision("run-b/1");
    await go("#tasks");
    expect(screen.getByRole("region", { name: "Control group gb" })).toBeTruthy();

    panel.projects = { status: 200, body: { projects: [TWO_PROJECTS[0]] } };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(shownText(projectSelect())).toBe("Alpha"));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Control group/ })).toBeNull());
    await go("#decisions");
    expect(screen.queryByTestId("decision-question")).toBeNull();
    expect(screen.getByText("Select a decision to read it.")).toBeTruthy();
  });

  it("7: a decision opened before the project list answers stays open when the list resolves", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedOpenables();
    let release!: () => void;
    panel.holdProjects = new Promise<void>((resolve) => { release = resolve; });
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await openDecision("run-a/1");
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    release();
    await ready();
    await waitFor(() => expect(shownText(projectSelect())).toBe("Alpha"));
    expect(screen.getByTestId("decision-question").textContent).toBe("question of run-a/1");
  });

  it("8: a failed project re-read neither closes the open group nor counts as a scope change when the list returns", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedOpenables();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group detail is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    await openGroup("ga");
    const focus = async (): Promise<void> => { await act(async () => { window.dispatchEvent(new Event("focus")); }); };
    const good = panel.projects;
    panel.projects = { status: 500, body: { code: "boom", message: "boom" } };
    await focus();
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull());
    expect(screen.getByRole("region", { name: "Control group ga" })).toBeTruthy();
    panel.projects = good;
    await focus();
    await ready();
    await waitFor(() => expect(shownText(projectSelect())).toBe("Alpha"));
    expect(screen.getByRole("region", { name: "Control group ga" })).toBeTruthy();
  });

  // Final fix wave (spec §9 "clear drafts on switch"): a task draft is the person's own data; a scope change closes the
  // detail, never the draft, and reopening the group shows it again.
  it("9: an unsaved plan draft survives a switch to Beta and back", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (tester #114): labels have no draft any more, so the criterion moves to the plan form, the draft a task still has
    const ga = groupSummary("ga", ALPHA);
    panel.summary = { ...panel.summary, groups: [ga] };
    const base = boardView([workItem({ taskId: "t", status: "ready", loopPlan: PLAN, objective: { goal: "g", successCondition: "s" } })]);
    const human = { provenance: "human", estimateId: null } as const;
    const allocations = [{ ownerKind: "task", ownerId: "t", bucket: "work", state: "draft-encumbered", amount: amount(2_000), fieldProvenance: { tokens: human, activeMs: human, attempts: human, sessions: human } }] as const;
    panel.groupViews["ga"] = { ...base, summary: ga, allocations: [...allocations], plan: { ...base.plan, repoId: ALPHA } };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group detail and its plan form are in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    await openGroup("ga");
    fireEvent.click(await screen.findByRole("button", { name: "t" }));
    fireEvent.click(await screen.findByRole("button", { name: "Change plan" }));
    fireEvent.change(within(screen.getByRole("form", { name: "Change plan t" })).getByRole("textbox", { name: "Goal" }), { target: { value: "half typed goal" } });
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull());
    await pickOption(projectSelect(), "Alpha");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Alpha"));
    await openGroup("ga");
    fireEvent.click(await screen.findByRole("button", { name: "t" }));
    expect((within(await screen.findByRole("form", { name: "Change plan t" })).getByRole("textbox", { name: "Goal" }) as HTMLInputElement).value).toBe("half typed goal");
  });

  it("6: changing the scope closes the open group, requirement and decision; the initial resolution closes nothing", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group, the requirement and the decision live on three
    // sections that no longer render together; each is opened on its own section, the group and requirement are seen still
    // open before the scope changes, and each close is read on its own section after it.
    seedOpenables();
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    await openGroup("ga");
    await go("#requirements");
    fireEvent.click(await within(await screen.findByRole("navigation", { name: "Requirement list" })).findByRole("button", { name: /^r · clarifying/ }));
    await screen.findByRole("article", { name: "markdown-export" });
    await go("#decisions");
    await openDecision("run-a/1");
    await go("#requirements");
    expect(screen.getByRole("article", { name: "markdown-export" })).toBeTruthy();
    await go("#tasks");
    expect(screen.getByRole("region", { name: "Control group ga" })).toBeTruthy();

    await chooseAll();
    await waitFor(() => expect(screen.queryByRole("region", { name: /Control group/ })).toBeNull());
    await go("#requirements");
    await screen.findByRole("navigation", { name: "Requirement list" });
    expect(screen.queryByRole("article", { name: "markdown-export" })).toBeNull();
    await go("#decisions");
    expect(screen.queryByTestId("decision-question")).toBeNull();
    expect(screen.getByText("Select a decision to read it.")).toBeTruthy();
  });
});

/**
 * Task 4 (spec §5, §6 targets, §7, §8; plan decisions P1, P4, P5): Task control's group list and Requirements' list show
 * only the chosen project's rows, or every row labelled with its repository in All projects; an unresolved project list
 * shows a note instead of rows and offers no import or new requirement; in All projects both forms need an explicit target.
 */
describe("two-project lists", () => {
  const requirementBlock = requirementView("awaiting-answers").summary.requirement;
  /** a1 (alpha, ready), b1 (beta, running), and the requirement-bearing ra (alpha) and rb (beta), both clarifying. */
  function seedLists(extra: GroupSummaryV1[] = []): void {
    const a1 = groupSummary("a1", ALPHA, { state: "ready" });
    const b1 = groupSummary("b1", BETA);
    const ra = groupSummary("ra", ALPHA, { state: "clarifying", requirement: requirementBlock });
    const rb = groupSummary("rb", BETA, { state: "clarifying", requirement: requirementBlock });
    panel.summary = { ...panel.summary, groups: [a1, b1, ra, rb, ...extra] };
    panel.groupViews["a1"] = planGroupView(a1);
    panel.groupViews["b1"] = planGroupView(b1);
  }
  const controlNav = (): HTMLElement => screen.getByRole("navigation", { name: "Control groups" });
  const requirementNav = (): HTMLElement => screen.getByRole("navigation", { name: "Requirement list" });
  /** Every row's text in a nav: Task control's buttons and links, or Requirements' buttons. */
  // Ruling (2026-11-19 #355 review): the card now sits in a positioned `.group-card-anchor` with its selection box (minor 1).
  const rows = (nav: HTMLElement): string[] =>
    Array.from(nav.querySelectorAll(":scope > .group-card-row > .group-card-anchor > .group-card, :scope > .group-card-row > button:first-child")).map((row) => row.textContent ?? "");
  const rowIds = (nav: HTMLElement): string[] => rows(nav).map((text) => text.split(" · ")[0]!);
  const listsReady = async (): Promise<void> => {
    await ready();
    await waitFor(() => expect(rows(controlNav()).length).toBeGreaterThan(0));
  };
  const importRegion = (): HTMLElement => {
    // Ruling: the import form opens from the Tasks entry instead of living on the page.
    // Ruling (2026-11-13, tester follow-up J): 「这次批准改写所有必要的判据」 -- #306: Import a plan is an item of the Tasks page's "New" menu now, not a button of its own.
    if (screen.queryByRole("region", { name: "Import plan" }) === null) openImportMenu();
    return screen.getByRole("region", { name: "Import plan" });
  };
  const newRequirement = (): HTMLElement => screen.getByRole("form", { name: "New requirement" });
  const repositorySelect = (scope: HTMLElement): HTMLElement => within(scope).getByRole("combobox", { name: "Repository" });
  const storeUncertain = (groupId: string, commandId: string): void => {
    window.sessionStorage.setItem(UNCERTAIN_COMMANDS_KEY, JSON.stringify([{ groupId, commandId }]));
  };

  it("1: Alpha lists only alpha's groups and requirements; Beta only beta's", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): Task control's list and Requirements' list no longer render
    // together, so each is read on its own section, in each scope.
    seedLists();
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    expect(rowIds(controlNav())).toEqual(["a1", "ra"]);
    await go("#requirements");
    await waitFor(() => expect(rowIds(requirementNav())).toEqual(["ra"]));
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(rowIds(requirementNav())).toEqual(["rb"]));
    await go("#tasks");
    await waitFor(() => expect(rowIds(controlNav())).toEqual(["b1", "rb"]));
  });

  it("2: All projects lists every row, each ending with its project's name", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): Task control's list and Requirements' list no longer render
    // together, so each is read on its own section.
    seedLists();
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await chooseAll();
    await waitFor(() => expect(rowIds(controlNav())).toEqual(["a1", "b1", "ra", "rb"]));
    const control = rows(controlNav());
    expect(control[0]).toMatch(/^a1 · ready.* · Alpha$/);
    expect(control[1]).toMatch(/^b1 · running.* · Beta$/);
    expect(control[2]).toMatch(/^ra · clarifying.* · Alpha$/);
    expect(control[3]).toMatch(/^rb · clarifying.* · Beta$/);
    await go("#requirements");
    expect(rows(requirementNav())).toEqual(["ra · clarifying · Alpha", "rb · clarifying · Beta"]);
  });

  it("3: a repository no project names is labelled by config's display name, else by its raw repoId", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    panel.config = { ...twoConfig, repositories: [...twoConfig.repositories, { repoId: "gamma-3", displayName: "Gamma" }] };
    seedLists([groupSummary("c1", "gamma-3"), groupSummary("z1", "zeta-9")]);
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group list is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await chooseAll();
    await waitFor(() => expect(rowIds(controlNav())).toContain("z1"));
    const byId = Object.fromEntries(rows(controlNav()).map((text) => [text.split(" · ")[0]!, text]));
    expect(byId["c1"]).toMatch(/ · Gamma$/);
    expect(byId["z1"]).toMatch(/ · zeta-9$/);
    for (const id of ["c1", "z1"]) expect(byId[id]).not.toMatch(/Alpha|Beta/);
  });

  it("4: a project the control plane does not hold lists no groups and says it is not under task control", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    panel.projects = { status: 200, body: { projects: [...TWO_PROJECTS, { projectKey: "gamma", name: "Gamma", controlRepoId: null, editable: true }] } };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): Task control (list, import) and Requirements (list, note, form)
    // no longer render together, so each is read on its own section.
    seedLists();
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await pickOption(projectSelect(), "Gamma");
    await waitFor(() => expect(rows(controlNav())).toEqual([]));
    await go("#requirements");
    expect(rows(requirementNav())).toEqual([]);
    expect(within(requirementNav()).getByRole("note").textContent).toMatch(/not under task control.*start requirements/);
    expect(screen.queryByRole("button", { name: "Start clarifying" })).toBeNull();
    await go("#tasks");
    expect(within(importRegion()).getByText(/not under task control/)).toBeTruthy();
    expect(within(importRegion()).queryByRole("button", { name: "Import plan" })).toBeNull();
  });

  it("5: an unresolved project list shows a note instead of rows and no import or new requirement; recovery and uncertain commands stay", async () => {
    panel.projects = { status: 500, body: { code: "boom", message: "boom" } };
    panel.recovery = { ...panel.recovery, blockers: [{ scope: "group", groupId: "b1", runId: null, code: "blocker-x", evidenceIds: [] }] };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): Task control (recovery, list, outcome-unknown line, import) and
    // Requirements (list, note, form) no longer render together, so each is read on its own section.
    storeUncertain("b1", "cmd-b");
    seedLists();
    window.location.hash = "#tasks";
    render(<App />);
    await screen.findByText(/blocker-x/);
    await waitFor(() => expect(panel.requests).toContain("GET /api/projects"));
    expect(within(controlNav()).getByRole("note").textContent).toBe("The project list is unavailable; groups are not shown until it is read.");
    expect(rows(controlNav())).toEqual([]);
    expect(screen.getByText(/Command outcome unknown, being looked up: cmd-b \(b1/)).toBeTruthy();
    expect(within(importRegion()).queryByRole("button", { name: "Import plan" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await go("#requirements");
    expect(rows(requirementNav())).toEqual([]);
    expect(within(requirementNav()).getByRole("note").textContent).toBe("The project list is unavailable; groups are not shown until it is read.");
    expect(screen.queryByRole("button", { name: "Start clarifying" })).toBeNull();
  });

  it("6: in All projects the import needs a chosen repository, lists only its plans, imports there and stays in All", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // gamma-3 is configured but no registered project holds it: not a target.
    panel.config = { ...twoConfig, repositories: [...twoConfig.repositories, { repoId: "gamma-3", displayName: "Gamma" }], plans: [...twoConfig.plans, { planId: "pa2", repoId: ALPHA, displayName: "Alpha plan 2" }, { planId: "pb2", repoId: BETA, displayName: "Beta plan 2" }] };
    seedLists();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await chooseAll();
    await waitFor(() => expect(shownText(repositorySelect(importRegion()))).toBe("Choose a repository"));
    expect(shownText(repositorySelect(importRegion()))).toBe("Choose a repository");
    expect(await offered(repositorySelect(importRegion()))).toEqual([["Choose a repository", true], ["Alpha", false], ["Beta", false]]);
    expect((within(importRegion()).getByRole("button", { name: "Import plan" }) as HTMLButtonElement).disabled).toBe(true);
    await pickOption(repositorySelect(importRegion()), "Beta");
    const plan = within(importRegion()).getByRole("combobox", { name: "Plan" });
    expect(await offered(plan)).toEqual([["Beta plan", false], ["Beta plan 2", false]]);
    const button = within(importRegion()).getByRole("button", { name: "Import plan" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(panel.posts.some((post) => post.url === "/api/control/groups/import-plan")).toBe(true));
    const sent = panel.posts.find((post) => post.url === "/api/control/groups/import-plan")!.body as { payload: { repoId: string; planId: string } };
    expect(sent.payload).toMatchObject({ repoId: BETA, planId: "pb" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(shownText(projectSelect())).toBe("All projects");
  });

  it("7: in All projects a new requirement needs a chosen repository and stays in All; in project mode the select moves the project", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the lists are read ready on Task control, then the New
    // requirement form is used on Requirements, which renders only while it is the current section.
    panel.config = { ...twoConfig, repositories: [...twoConfig.repositories, { repoId: "gamma-3", displayName: "Gamma" }] };
    seedLists();
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await go("#requirements");
    // Project mode: today's select, which moves the global project.
    expect(shownText(repositorySelect(newRequirement()))).toBe("alpha");
    await pickOption(repositorySelect(newRequirement()), "beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));

    await chooseAll();
    await waitFor(() => expect(shownText(repositorySelect(newRequirement()))).toBe("Choose a repository"));
    expect(await offered(repositorySelect(newRequirement()))).toEqual([["Choose a repository", true], ["Alpha", false], ["Beta", false]]);
    // A target chosen in All is forgotten when the person leaves All and comes back (no silent reuse, spec §6).
    await pickOption(repositorySelect(newRequirement()), "Alpha");
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));
    await chooseAll();
    await waitFor(() => expect(shownText(projectSelect())).toBe("All projects"));
    await waitFor(() => expect(shownText(repositorySelect(newRequirement()))).toBe("Choose a repository"));
    fireEvent.change(within(newRequirement()).getByRole("textbox", { name: "Idea" }), { target: { value: "export notes" } });
    const start = within(newRequirement()).getByRole("button", { name: "Start clarifying" }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    await pickOption(repositorySelect(newRequirement()), "Beta");
    expect(shownText(projectSelect())).toBe("All projects");
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    await waitFor(() => expect(panel.posts.some((post) => post.url === "/api/control/requirements")).toBe(true));
    const sent = panel.posts.find((post) => post.url === "/api/control/requirements")!.body as { payload: { repoId: string; idea: string } };
    expect(sent.payload).toMatchObject({ repoId: BETA, idea: "export notes" });
    expect(shownText(projectSelect())).toBe("All projects");
  });

  // Final review I2: All mode shows what will be imported, as project mode does, and a target without a plan imports nothing.
  it("11: in All projects a chosen target shows the repository, plan and estimate mode before the button enables", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedLists();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await chooseAll();
    await waitFor(() => expect(shownText(repositorySelect(importRegion()))).toBe("Choose a repository"));
    expect(within(importRegion()).queryByText(/estimate mode/)).toBeNull();
    await pickOption(repositorySelect(importRegion()), "Beta");
    expect(within(importRegion()).getByText(/^beta · Beta plan · estimate mode /)).toBeTruthy();
    expect((within(importRegion()).getByRole("button", { name: "Import plan" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("12: in All projects a chosen target without a plan says so and keeps the button disabled", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    panel.config = { ...twoConfig, plans: twoConfig.plans.filter((entry) => entry.repoId === ALPHA) };
    seedLists();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await chooseAll();
    await waitFor(() => expect(shownText(repositorySelect(importRegion()))).toBe("Choose a repository"));
    await pickOption(repositorySelect(importRegion()), "Beta");
    expect(within(importRegion()).getByRole("note").textContent).toBe("No plan is configured for this repository, so nothing can be imported into it.");
    expect(within(importRegion()).queryByText(/estimate mode/)).toBeNull();
    const button = within(importRegion()).getByRole("button", { name: "Import plan" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(panel.posts.some((post) => post.url === "/api/control/groups/import-plan")).toBe(false);
  });

  // Final review M1: a project whose repository the config does not list has no target; never the first repository.
  it("13: in project mode a project repository missing from the config gets a note, not the first repository", async () => {
    panel.config = { ...twoConfig, repositories: twoConfig.repositories.filter((entry) => entry.repoId === ALPHA) };
    window.localStorage.setItem(PROJECT_KEY, "beta");
    seedLists();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the New requirement form is in Requirements, which renders only while it is the current section.
    window.location.hash = "#requirements";
    render(<App />);
    await ready();
    await screen.findByText("This project's repository is not configured on this panel, so a requirement cannot be started here.");
    expect(screen.queryByRole("form", { name: "New requirement" })).toBeNull();
  });

  it("8: a partial summary that moves another project's group reads nothing whole again, and All then shows it moved", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      seedLists();
      // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group list is in Task control, which renders only while it is the current section.
      window.location.hash = "#tasks";
      render(<App />);
      await listsReady();
      // #646e: the tick reads the open groups; a cursor read is the "partial" one, a read without a cursor the complete one.
      const complete = (): number => panel.requests.filter((request) => request === "GET /api/control/open-groups").length;
      const partial = (): number => panel.requests.filter((request) => request.startsWith("GET /api/control/open-groups?sinceChangeSeq=")).length;
      const before = complete();
      expect(before).toBeGreaterThan(0);
      // #646e: the fake answers every open read whole (a reset), so it keeps the unmoved groups and moves b1.
      panel.summary = { ...panel.summary, changeSeq: panel.summary.changeSeq + 1,
        groups: panel.summary.groups.map((group) => group.groupId === "b1" ? groupSummary("b1", BETA, { state: "done" }) : group) };
      const partialBefore = partial();
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 2_000); });
      expect(partial()).toBeGreaterThanOrEqual(partialBefore + 3);
      expect(complete()).toBe(before);
      expect(rowIds(controlNav())).toEqual(["a1", "ra"]);
      await chooseAll();
      await waitFor(() => expect(rows(controlNav()).find((text) => text.startsWith("b1 · "))).toMatch(/^b1 · done.* · Beta$/));
      expect(screen.queryByText(/projection refetch required/)).toBeNull();
      expect(complete()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("9: the outcome-unknown line names every uncertain command with its repository, not only the open group's", async () => {
    storeUncertain("b1", "cmd-b");
    seedLists();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group list and the outcome-unknown line are in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    fireEvent.click(within(controlNav()).getByRole("button", { name: /^a1 · / }));
    await screen.findByRole("region", { name: "Control group a1" });
    expect(screen.getByText(/Command outcome unknown, being looked up/).textContent).toContain("cmd-b (b1 · Beta)");
  });

  it("10: a requirement opened before a project switch does not open its detail when its answer arrives after", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedLists();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const base = panel.onPost;
    panel.onPost = async (url, body) => {
      if (url !== "/api/control/requirements") return base(url, body);
      // The new requirement is readable, so only the guard can keep its detail closed.
      const groupId = (body as { payload: { groupId: string } }).payload.groupId;
      const view = requirementView("awaiting-answers");
      panel.requirementViews[groupId] = { ...view, epoch: "epoch-a", summary: { ...view.summary, groupId, repoId: ALPHA }, requirement: { ...view.requirement, repoId: ALPHA } };
      await held;
      return base(url, body);
    };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the lists are read ready on Task control, then the New
    // requirement form is used on Requirements, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await listsReady();
    await go("#requirements");
    fireEvent.change(within(newRequirement()).getByRole("textbox", { name: "Idea" }), { target: { value: "export notes" } });
    fireEvent.click(within(newRequirement()).getByRole("button", { name: "Start clarifying" }));
    await waitFor(() => expect(panel.posts.some((post) => post.url === "/api/control/requirements")).toBe(true));
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Beta"));
    await act(async () => { release(); });
    const groupId = (panel.posts.find((post) => post.url === "/api/control/requirements")!.body as { payload: { groupId: string } }).payload.groupId;
    await waitFor(() => expect(panel.requests).toContain(`GET /api/control/groups/${groupId}/requirement`));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(within(screen.getByRole("region", { name: "Requirements" })).queryByRole("article")).toBeNull();
  });
});

describe("decision identity and count", () => {
  const pane = (): HTMLElement => document.querySelector(".decisions") as HTMLElement;
  const count = (): string => within(pane()).getByTestId("decision-count").textContent ?? "";
  const listRows = (): string[] => Array.from(pane().querySelectorAll(".decision-list button")).map((row) => row.textContent ?? "");
  const kindSelect = (): HTMLElement => within(pane().querySelector<HTMLElement>(".filters")!).getByRole("combobox", { name: "Kind" });
  const decisionsSelect = (): HTMLElement => within(pane()).getByRole("combobox", { name: "Repository" });
  const optionsOf = async (select: HTMLElement): Promise<string[]> => (await offered(select)).map(([name]) => name);
  /** alpha/d1, beta/d1 (same id) and beta/d2; each readable, answering with its own project as the question. */
  function seedDecisions(): void {
    panel.todo = [decisionRow("alpha", "d1"), decisionRow("beta", "d1", { kind: "boundary" }), decisionRow("beta", "d2")];
    for (const row of panel.todo) {
      panel.decisions[rowKey(row)] = { id: row.id, question: `question of ${row.projectKey}/${row.id}`, chose: "c", because: "b", alternatives: [] };
    }
  }
  const settled = async (text: string): Promise<void> => { await waitFor(() => expect(count()).toBe(text)); };

  it("1: the pane lists only the chosen project's rows, counted within it; All lists every row of both, d1 twice", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedDecisions();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    await settled("1 of 1");
    expect(listRows()).toHaveLength(1);
    await pickOption(projectSelect(), "Beta");
    await settled("2 of 2");
    await chooseAll();
    await settled("3 of 3");
    expect(listRows().filter((text) => text.includes("d1"))).toHaveLength(2);
  });

  it("2: the kind filter narrows within the project, and an open decision filtered away is still named by the note", async () => {
    seedDecisions();
    window.localStorage.setItem(PROJECT_KEY, "beta");
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    await settled("2 of 2");
    fireEvent.click(Array.from(pane().querySelectorAll(".decision-list button")).find((row) => row.textContent?.includes("boundary"))!);
    await screen.findByTestId("decision-question");
    expect(within(pane()).queryByRole("note")).toBeNull();
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the kind picked in the filter narrows the list to that kind
    await pickOption(kindSelect(), /interface$/);
    await settled("1 of 2");
    expect(within(pane()).getByRole("note").textContent).toBe(HIDDEN_BY_FILTER);
  });

  it("3: a project with no rows shows Nothing to review and none of the others' rows", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedDecisions();
    panel.projects = { status: 200, body: { projects: [...TWO_PROJECTS, { projectKey: "gamma", name: "Gamma", controlRepoId: null, editable: true }] } };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    await pickOption(projectSelect(), "Gamma");
    await settled("0 of 0");
    expect(within(pane()).getByText(/^Nothing to review/)).toBeTruthy();
    expect(listRows()).toEqual([]);
  });

  it("4: the Decisions repository select and the sidebar selector are one state, in both directions", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedDecisions();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the Decisions picker offers the sidebar's options, and a pick in either is the one scope both show
    expect(await optionsOf(decisionsSelect())).toEqual(await optionNames());
    await pickOption(decisionsSelect(), "All projects");
    await waitFor(() => expect(shownText(projectSelect())).toBe("All projects"));
    expect(shownText(decisionsSelect())).toBe("All projects");
    expect(window.localStorage.getItem(PROJECT_VIEW_KEY)).toBe("all");
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(shownText(decisionsSelect())).toBe("Beta"));
    await pickOption(decisionsSelect(), "Alpha");
    await waitFor(() => expect(shownText(projectSelect())).toBe("Alpha"));
    expect(window.localStorage.getItem(PROJECT_VIEW_KEY)).toBe("project");
  });

  it("5: opening alpha/d1 reads alpha's decision, not beta's, though both are d1", async () => {
    seedDecisions();
    window.localStorage.setItem(PROJECT_VIEW_KEY, "all");
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    await settled("3 of 3");
    const alphaRow = Array.from(pane().querySelectorAll(".decision-list button")).find((row) => row.textContent?.includes("Alpha"))!;
    fireEvent.click(alphaRow);
    expect((await screen.findByTestId("decision-question")).textContent).toBe("question of alpha/d1");
    const reads = panel.requests.filter((request) => request.startsWith("GET /api/decision?"));
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain("projectKey=alpha");
  });

  it("6: the kind filter survives a project switch, and the pane never keeps a repository filter of its own", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedDecisions();
    window.localStorage.setItem(PROJECT_KEY, "beta");
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await ready();
    await settled("2 of 2");
    await pickOption(kindSelect(), /boundary$/);
    await settled("1 of 2");
    await chooseAll();
    await settled("1 of 3");
  });

  it("7: without a project list the pane keeps today's behaviour: every row, its own repository filter", async () => {
    seedDecisions();
    panel.projects = { status: 500, body: {} };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await screen.findByText("epoch epoch-a");
    await waitFor(() => expect(count()).toBe("3 of 3"));
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the pane's own repository filter offers "any" and each repository, and the one picked narrows the list
    await waitFor(async () => expect(await optionsOf(decisionsSelect())).toEqual(["any", "alpha", "beta"]));
    await pickOption(decisionsSelect(), "beta");
    await waitFor(() => expect(count()).toBe("2 of 3"));
  });

  it("8: a repository filter set before the project list arrived does not hide rows once the scope takes over", async () => {
    seedDecisions();
    let release!: () => void;
    panel.holdProjects = new Promise<void>((resolve) => { release = resolve; });
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the Decisions pane renders only while it is the current section.
    window.location.hash = "#decisions";
    render(<App />);
    await screen.findByText("epoch epoch-a");
    await waitFor(() => expect(count()).toBe("3 of 3"));
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): a repository picked in the pane's own filter before the scope arrived narrows the list, then stops counting
    await waitFor(async () => expect(await optionsOf(decisionsSelect())).toContain("beta"));
    await pickOption(decisionsSelect(), "beta");
    await waitFor(() => expect(count()).toBe("2 of 3"));
    await act(async () => { release(); });
    await ready();
    // Alpha is the chosen project: its one row shows, though the old filter named beta.
    await settled("1 of 1");
    expect(listRows()).toHaveLength(1);
  });
});

describe("group workspace", () => {
  /** alpha's group a1 and beta's group b1, both listed and openable; ALPHA works in a worktree, BETA in a clone. */
  function seedWorkspaces(): void {
    const a1 = groupSummary("a1", ALPHA);
    const b1 = groupSummary("b1", BETA);
    panel.summary = { ...panel.summary, groups: [a1, b1] };
    panel.groupViews["a1"] = planGroupView(a1);
    panel.groupViews["b1"] = planGroupView(b1);
    panel.workspaces[ALPHA] = { mode: "worktree" };
    panel.workspaces[BETA] = { mode: "clone" };
  }
  const gitRegion = (): HTMLElement => { const detail = screen.getByRole("region", { name: "Control group b1" }); fireEvent.click(within(detail).getByRole("tab", { name: "Results" })); return within(detail).getByRole("region", { name: "Git" }); };
  const workspaceRegion = (): HTMLElement | null => screen.queryByRole("region", { name: "Workspace mode" });

  it("1: an open group of another repository shows its own workspace mode, read from its own repository", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedWorkspaces();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group detail is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    await waitFor(() => expect(panel.requests).toContain(`GET /api/control/repositories/${ALPHA}/workspace`));
    await chooseAll();
    await openGroup("b1");
    await waitFor(() => expect(gitRegion().textContent).toContain("New runs use a private clone"));
    expect(panel.requests).toContain(`GET /api/control/repositories/${BETA}/workspace`);
  });

  it("2: a late reply for another repository does not overwrite the open group's workspace mode", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedWorkspaces();
    panel.workspaces[ALPHA] = { mode: "worktree", delayMs: 300 };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the group detail is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await ready();
    // Alpha is the chosen project, so its slow read is in flight; All and b1 follow at once.
    await chooseAll();
    await openGroup("b1");
    await waitFor(() => expect(gitRegion().textContent).toContain("New runs use a private clone"));
    // Let alpha's late reply land: it belongs to alpha's entry and must not be shown for b1.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    expect(gitRegion().textContent).toContain("New runs use a private clone");
  });

  it("2b: two reads of one repository: only the newest answer is applied", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedWorkspaces();
    panel.workspaces[BETA] = { mode: "worktree", delayMs: 300 };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the panel-level Workspace mode selector is in Settings > Project, which renders only while it is the current section.
    window.location.hash = "#settings/project";
    render(<App />);
    await ready();
    await pickOption(projectSelect(), "Beta");
    // The first beta read is in flight (slow, worktree); the setting changes and the next read is quick.
    await waitFor(() => expect(panel.requests.filter((r) => r === `GET /api/control/repositories/${BETA}/workspace`)).toHaveLength(1));
    panel.workspaces[BETA] = { mode: "clone" };
    await pickOption(projectSelect(), "Alpha");
    await pickOption(projectSelect(), "Beta");
    await waitFor(() => expect(workspaceRegion()?.textContent).toContain("a private clone"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    expect(workspaceRegion()?.textContent).toContain("a private clone");
  });

  it("3: the panel-level workspace selector shows in project mode only", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker chooses and shows, the options it and the target pickers offer, and which repository and plan reach the command
    seedWorkspaces();
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the panel-level Workspace mode selector is in Settings > Project, which renders only while it is the current section.
    window.location.hash = "#settings/project";
    render(<App />);
    await ready();
    await waitFor(() => expect(workspaceRegion()?.textContent).toContain("alpha-11111111"));
    await chooseAll();
    await waitFor(() => expect(workspaceRegion()).toBeNull());
  });
});
