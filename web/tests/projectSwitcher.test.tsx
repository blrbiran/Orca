// @vitest-environment jsdom
/**
 * Project switcher spec (docs/superpowers/specs/2026-10-04-panel-project-switcher-design.md). One sidebar select
 * picks the project; Task control imports into that project's control repository with one of its own plans and
 * reads that repository's workspace mode, instead of always the first `--repo` and the first `--plan`. The choice is
 * this browser's, kept across a reload, and a page that cannot store it, or a panel with one project, behaves as
 * before.
 */
import { isOpenRead, openReadAnswer } from "./fixtures/openRead.js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { PROJECT_KEY } from "../src/project.js";
import { optionsOf as offered, pickOption, shownText } from "./selectControl.js";
import type { ControlConfigV1, ControlSummaryV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { findAndOpenImportMenu } from "./fixtures/newMenu.js";

// Fixtures copied from web/tests/controlPollSettles.test.tsx, with three repositories and their plans.
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a",
  repositories: [{ repoId: "alpha-11111111", displayName: "alpha" }, { repoId: "beta-22222222", displayName: "beta" }],
  plans: [
    { planId: "pa", repoId: "alpha-11111111", displayName: "Alpha plan" },
    { planId: "pb1", repoId: "beta-22222222", displayName: "Beta plan one" },
    { planId: "pb2", repoId: "beta-22222222", displayName: "Beta plan two" },
  ],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-29T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const summary: ControlSummaryV1 = { schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 1, resetRequired: false, dispatchBlocked: false, groups: [] };
const recovery: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "epoch-a", dispatchBlocked: false, blockers: [] };
const METRICS = { report: { as_of: "2026-09-21T00:00:00.000Z", as_of_mode: "wall_clock", repos: [], correction_rate: { numerator_corrections_excluding_stale: 0, denominator_decisions: 0, rate_excluding_stale: null, corrections_total_including_stale: 0, by_decision_kind: [], buckets: [], caveats: [] }, repair_rate: { numerator_overturned: 0, denominator_corrections_including_stale: 0, rate: null, stale_only: { numerator_overturned: 0, denominator_corrections: 0, rate: null, known_bias: "" }, buckets: [], caveats: [] }, backlog: { open_corrections: 0, oldest_age_ms: null, oldest_correction_id: null, by_correction_kind: [] }, breakdown_by_correction_kind_including_stale: [], review_coverage: { available: false, reason: "none" }, unresolved_decisions: [], unkeyable_repos: [], malformed_lines: [] }, panel_review_coverage: { reviewed_high_tier: 0, high_tier_total: 0, rate: 0, caveat: "" } };
const PROJECTS = { projects: [
  { projectKey: "alpha", controlRepoId: "alpha-11111111" },
  { projectKey: "beta", controlRepoId: "beta-22222222" },
  // Discovered under --root, not given with --repo: the control plane does not hold it.
  { projectKey: "gamma", controlRepoId: null },
] };
const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let projectsAnswer: { status: number; body: unknown };
let chainRepos: unknown[];
let memoryLists: string[];
let imports: Array<{ repoId: string; planId: string }>;
let workspaceReads: string[];

beforeEach(() => {
  projectsAnswer = { status: 200, body: PROJECTS }; imports = []; workspaceReads = []; chainRepos = []; memoryLists = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === "/api/todo") return jsonResponse({ rows: [] });
    if (url === "/api/metrics") return jsonResponse(METRICS);
    if (url === "/api/chains") return jsonResponse({ repos: chainRepos });
    if (url === "/api/memory/status") return jsonResponse({ adapter: { id: "ccmem", capabilities: { search: true, get: true, recordCorrection: false } }, health: { status: "ok" }, repos: PROJECTS.projects.map((entry) => ({ projectKey: entry.projectKey })) });
    if (url.startsWith("/api/memory/list")) {
      const projectKey = new URL(url, "http://panel.test").searchParams.get("projectKey")!;
      memoryLists.push(projectKey);
      return jsonResponse({ projectKey, query: "", page: { records: [], total: 0, truncated: false } });
    }
    if (url === "/api/projects") return jsonResponse(projectsAnswer.body, projectsAnswer.status);
    if (url === "/api/control/config") return jsonResponse(config);
    if (url.startsWith("/api/control/summary")) return jsonResponse(summary);
    if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, summary));
    if (url === "/api/control/recovery") return jsonResponse(recovery);
    const workspace = /^\/api\/control\/repositories\/([^/]+)\/workspace$/.exec(url);
    if (workspace) {
      workspaceReads.push(decodeURIComponent(workspace[1]!));
      return jsonResponse({ schema: "orca-repository-workspace-v1", repoId: decodeURIComponent(workspace[1]!), workspaceMode: "worktree", revision: 0 });
    }
    if (url === "/api/control/groups/import-plan" && init?.method === "POST") {
      const payload = (JSON.parse(String(init.body)) as { payload: { repoId: string; planId: string } }).payload;
      imports.push({ repoId: payload.repoId, planId: payload.planId });
      return jsonResponse({ error: { code: "route-not-found", message: "not served here", commandRevision: null, evidenceIds: [], retryable: false } }, 404);
    }
    if (url.startsWith("/api/control/")) return jsonResponse({ error: { code: "route-not-found", message: "not served here", commandRevision: null, evidenceIds: [], retryable: false } }, 404);
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
});

afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); vi.restoreAllMocks(); window.location.hash = ""; });

/** Ruling R1 (#219): only the current section renders, so a criterion opens the section it reads first. */
async function go(hash: string): Promise<void> { await act(async () => { window.location.hash = hash; window.dispatchEvent(new Event("hashchange")); }); }

const projectSelect = (): HTMLElement => {
  // Ruling: a modal import must close before the sidebar can change scope.
  if (screen.queryByRole("dialog", { name: "Import plan" }) !== null) fireEvent.click(screen.getByRole("button", { name: "Close" }));
  return screen.getByRole("combobox", { name: "Project" });
};
const importRegion = async (): Promise<HTMLElement> => {
  // Ruling: import stays closed until the Tasks entry is chosen.
  // Ruling (2026-11-13, tester follow-up J): 「这次批准改写所有必要的判据」 -- #306: Import a plan is an item of the Tasks page's "New" menu now, not a button of its own.
  if (screen.queryByRole("region", { name: "Import plan" }) === null) await findAndOpenImportMenu();
  return screen.findByRole("region", { name: "Import plan" });
};

describe("the project switcher", () => {
  it("A: imports into the chosen project's repository with one of that repository's plans", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    expect(shownText(projectSelect())).toBe("alpha");
    fireEvent.click(within(await importRegion()).getByRole("button", { name: "Import plan" }));
    await waitFor(() => expect(imports).toHaveLength(1));
    expect(imports[0]).toEqual({ repoId: "alpha-11111111", planId: "pa" });

    await pickOption(projectSelect(), "beta");
    const region = await importRegion();
    const plan = within(region).getByRole("combobox", { name: "Plan" });
    expect(shownText(plan)).toBe("Beta plan one");
    await pickOption(plan, "Beta plan two");
    fireEvent.click(within(region).getByRole("button", { name: "Import plan" }));
    await waitFor(() => expect(imports).toHaveLength(2));
    expect(imports[1]).toEqual({ repoId: "beta-22222222", planId: "pb2" });

    // Back to alpha and on to beta again: the plan is beta's first again, not the one chosen before.
    await pickOption(projectSelect(), "alpha");
    await pickOption(projectSelect(), "beta");
    expect(shownText(within(await importRegion()).getByRole("combobox", { name: "Plan" }))).toBe("Beta plan one");
  });

  it("A2: says a project is not under task control instead of importing into another repository", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    await pickOption(projectSelect(), "gamma");
    const region = await importRegion();
    expect(within(region).getByText(/not under task control/)).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Import plan" })).toBeNull();
  });

  it("B: reads the workspace mode of the chosen project's repository", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    await waitFor(() => expect(workspaceReads).toContain("alpha-11111111"));
    await pickOption(projectSelect(), "beta");
    await waitFor(() => expect(workspaceReads.at(-1)).toBe("beta-22222222"));
  });

  it("D: keeps the choice across a reload, and falls back to the first project when the stored one is gone", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    const first = render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    await pickOption(projectSelect(), "beta");
    first.unmount();
    render(<App />);
    await waitFor(() => expect(shownText(projectSelect())).toBe("beta"));
    cleanup();

    window.localStorage.setItem(PROJECT_KEY, "removed-since");
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    await waitFor(() => expect(shownText(projectSelect())).toBe("alpha"));
  });

  it("D2: still renders and starts at the first project when the browser refuses storage", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    expect(shownText(projectSelect())).toBe("alpha");
    await pickOption(projectSelect(), "beta");
    expect(shownText(projectSelect())).toBe("beta");
  });

  it("C: the Requirements, Chains and Memory selects are views of the one selection, both ways", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    chainRepos = ["alpha", "beta", "gamma"].map((repoKey) => ({ repoKey, defaultSessionTimeoutMin: null, chain: null, problem: null }));
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): Chains and Requirements no longer render together, so each view of
    // the one selection is read on its own section, with a navigation between them; every view and move is still asserted.
    window.location.hash = "#chains";
    render(<App />);
    await screen.findByRole("combobox", { name: "Project" });
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the Chains picker (its trigger, never Radix's hidden select) shows the one selection and moves it
    const chainSelect = (): HTMLElement => document.querySelector<HTMLElement>('form.chain-start [role="combobox"]')!;
    const requirementSelect = (): HTMLElement =>
      within(screen.getByRole("form", { name: "New requirement" })).getByRole("combobox", { name: "Repository" });
    await waitFor(() => expect(shownText(chainSelect())).toBe("alpha"));
    await go("#requirements");
    await waitFor(() => expect(shownText(requirementSelect())).toBe("alpha"));

    // Chains moves the selection: the sidebar and Requirements follow.
    await go("#chains");
    await waitFor(() => expect(shownText(chainSelect())).toBe("alpha"));
    await pickOption(chainSelect(), "beta");
    expect(shownText(projectSelect())).toBe("beta");
    await go("#requirements");
    expect(shownText(requirementSelect())).toBe("beta");
    // Requirements moves it back.
    await pickOption(requirementSelect(), "alpha");
    expect(shownText(projectSelect())).toBe("alpha");
    await go("#chains");
    expect(shownText(chainSelect())).toBe("alpha");
    // The sidebar moves it; Memory, opened afterwards, reads that project.
    await pickOption(projectSelect(), "gamma");
    expect(shownText(chainSelect())).toBe("gamma");
    window.location.hash = "#memory";
    await waitFor(() => expect(memoryLists).toContain("gamma"));
    expect(memoryLists[0]).toBe("gamma");
    // Memory moves it too, and a later sidebar change moves Memory.
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): a repository picked in Memory moves the one scope, and the sidebar's pick is what Memory shows
    const memorySelect = (): HTMLElement => within(document.querySelector<HTMLElement>(".memory-view")!).getByRole("combobox", { name: "Repository" });
    await waitFor(() => expect(document.querySelector(".memory-view [data-select-trigger]")).not.toBeNull());
    await pickOption(memorySelect(), "beta");
    expect(shownText(projectSelect())).toBe("beta");
    await pickOption(projectSelect(), "alpha");
    await waitFor(() => expect(memoryLists.at(-1)).toBe("alpha"));
    expect(shownText(memorySelect())).toBe("alpha");
    window.location.hash = "";
  });

  // Rewritten for the project registry (spec 2026-10-04-panel-project-registry-design.md §12 C5, human ruling P6): with
  // one project the control is shown -- it is where the person sees which project the panel works on.
  it("E: shows the project select with its one project when the panel has one project", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which project the sidebar picker chooses and shows, which plan the import sends, and that Requirements' picker moves the one scope
    projectsAnswer = { status: 200, body: { projects: [PROJECTS.projects[0]] } };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    await importRegion();
    await waitFor(() => expect(workspaceReads).toContain("alpha-11111111"));
    expect(shownText(projectSelect())).toBe("alpha");
    expect(await offered(projectSelect())).toEqual([["alpha", false]]);
  });

  // Replaces the switcher spec D2 fallback ("behaves as before": import into the first repository) per
  // docs/superpowers/specs/2026-10-06-panel-project-filtering-design.md §3/§8 (plan decision P1): with no project list a
  // target would be a guess. Controller ruling in .superpowers/sdd/2026-10-06-panel-project-filtering/progress.md,
  // Orca session 32306496.
  it("F: offers no import while the project list cannot be read", async () => {
    projectsAnswer = { status: 500, body: { code: "boom", message: "boom" } };
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the import form is in Task control, which renders only while it is the current section.
    window.location.hash = "#tasks";
    render(<App />);
    const region = await importRegion();
    await waitFor(() => expect(within(region).getByRole("note").textContent).toBe("The project list is unavailable; groups are not shown until it is read."));
    expect(within(region).queryByRole("button", { name: "Import plan" })).toBeNull();
    expect(imports).toEqual([]);
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  });
});
