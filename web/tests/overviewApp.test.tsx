// @vitest-environment jsdom
import { cleanup, render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { requirementView } from "./fixtures/requirement.js";
import { workItem, run } from "./fixtures/board.js";
import { rowKey } from "../src/DecisionList.js";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { AccountContext } from "../src/AuthGate.js";
import { ALPHA, BETA, decisionRow, groupSummary, installFakePanel, planGroupView } from "./fixtures/twoProjects.js";
import { optionsOf, pickOption, shownText } from "./selectControl.js";
import type { OverviewV1 } from "../src/controlTypes.js";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let overview: OverviewV1;
let metricsFail: boolean;
beforeEach(() => { window.location.hash = ""; metricsFail = false;
 overview = { schema: "orca-control-overview-v1", epoch: "epoch-a", changeSeq: 1, groups: [], steps: [], issues: [] }; });
afterEach(() => { cleanup(); window.localStorage.clear(); window.sessionStorage.clear(); vi.restoreAllMocks(); });
function setup() {
 const panel = installFakePanel(); const base = globalThis.fetch;
 globalThis.fetch = (async (input, init) => {
  // Tester #393(d): the poll may carry ?sinceChangeSeq=; this fake answers both spellings, as the route does.
  if (String(input).startsWith("/api/control/overview")) { panel.requests.push("GET /api/control/overview"); return json(overview); }
  if (String(input) === "/api/metrics" && metricsFail) return json({ code: "metrics-unavailable", message: "metrics unavailable" }, 503);
  return base(input, init);
 }) as typeof fetch;
 return panel;
}
it("opens Overview for an empty hash with progress before human work, without inventing work for running/dependencies", async () => {
 const panel = setup(); overview.groups = [groupSummary("running", ALPHA, { counts: { idle: 0, running: 1, waiting: 1, blocked: 0, done: 2 }, completion: { done: 2, total: 4 } })];
 render(<App />);
 const page = await screen.findByRole("region", { name: "Overview" });
 expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
 const progress = within(page).getByRole("region", { name: "Progress" });
 const queue = within(page).getByRole("region", { name: "Needs your attention" });
 expect(progress.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 await waitFor(() => expect(progress.textContent).toContain("2 / 4"));
 expect(within(queue).queryAllByRole("button")).toHaveLength(0);
 expect(panel.posts).toHaveLength(0);
});
it("metrics failure leaves healthy todo and control visible and shows metrics failure only in metrics", async () => {
 const panel = setup(); metricsFail = true; panel.todo = [decisionRow("alpha", "owed")]; overview.groups = [groupSummary("healthy", ALPHA)];
 render(<App />);
 const page = await screen.findByRole("region", { name: "Overview" });
 await within(page).findByRole("button", { name: /owed/ });
 expect(within(page).getByText(/healthy/)).toBeTruthy();
 expect(screen.getByTestId("nav-count-decisions").textContent).toBe("1");
 fireEvent.click(screen.getByRole("link", { name: "Metrics" }));
 expect(await screen.findByText(/metrics unavailable/)).toBeTruthy();
});
// Reported-decisions spec 2026-10-20 §6 (goal.md §1.3): minor decisions do not demand attention -- neither the sidebar
// count nor the Overview queue includes them -- yet the Unreviewed list still reveals them on request.
it("counts and queues only non-minor to-do rows, and the Unreviewed list still reveals the minor one", async () => {
 const panel = setup(); panel.todo = [decisionRow("alpha", "owed-major"), decisionRow("alpha", "owed-minor", { importance: "minor" })];
 render(<App />);
 const page = await screen.findByRole("region", { name: "Overview" });
 await within(page).findByRole("button", { name: /owed-major/ });
 expect(within(page).queryByRole("button", { name: /owed-minor/ })).toBeNull();
 expect(screen.getByTestId("nav-count-decisions").textContent).toBe("1");
 fireEvent.click(screen.getByRole("link", { name: /^Decisions/ }));
 expect(screen.queryByText("owed-minor")).toBeNull();
 fireEvent.click(await screen.findByRole("button", { name: "Show 1 minor" }));
 expect(await screen.findByText("owed-minor")).toBeTruthy();
});
it("All queue navigation reads the live owner and focuses its requested region without posting", async () => {
  // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker shows, and a switch made through it, while owner reads are pending
 window.localStorage.setItem("orca.projectView", "all");
 const panel = setup(); const ga = groupSummary("ga", ALPHA); const gb = groupSummary("gb", BETA);
 panel.summary.groups = [ga, gb]; panel.groupViews.ga = planGroupView(ga); panel.groupViews.gb = planGroupView(gb);
 overview.groups = [ga, gb]; overview.steps = [{ key: "budget-gb", groupId: "gb", repoId: BETA, taskId: null, runId: null, kind: "budget-review", reason: "budget-review", ownerRequired: false, destination: { kind: "group", groupId: "gb", region: "preparation", taskId: null, runId: null } }];
 render(<App />);
 const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: /budget.*gb/i }));
 await screen.findByRole("region", { name: "Control group gb" });
 await waitFor(() => expect(document.activeElement?.getAttribute("data-overview-region")).toBe("preparation"));
 expect(panel.requests).toContain("GET /api/control/groups/gb");
 expect(panel.requests).not.toContain("GET /api/control/groups/ga");
 expect(panel.posts).toHaveLength(0);
 expect(shownText(screen.getByRole("combobox", { name: "Project" }))).toBe("All projects");
});

it("does not check a receipt while posting and requires a new quote when reopened", async () => {
  const panel = setup(), group = groupSummary("quoted", ALPHA);
  const detail = planGroupView(group), witness = "a".repeat(64);
  detail.runs = [run({ taskId: null, phase: "single-call", purpose: "requirement-review", state: "blocked", blockedReason: "requirement-review-usage-unknown" })];
  detail.singleCallRecoveries = { "run-a": { kind: "accounting", runId: "run-a" } };
  let quoteTokens = 600_000;
  const quotePath = "/api/control/groups/quoted/runs/run-a/recovery-quote";
  panel.summary.groups = overview.groups = [group];
  panel.groupViews.quoted = detail;
  let resolveCharge: ((response: Response) => void) | undefined, failRead = false;
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input) === quotePath) {
      panel.requests.push(`GET ${quotePath}`);
      return json({ groupId: "quoted", runId: "run-a", commandRevision: 3, accountId: "u1", decision: {
        kind: "accounting", runId: "run-a", closed: false, grant: { tokens: quoteTokens, witness }, floor: null, observedTotal: null, refusal: null,
      } });
    }
    if (String(input).startsWith("/api/control/groups/quoted/commands/")) {
      panel.requests.push("GET receipt while pending");
      return json({ error: { code: "command-result-not-found", message: "no receipt yet" } }, 404);
    }
    if (String(input) === "/api/control/groups/quoted" && failRead) {
      panel.requests.push("GET /api/control/groups/quoted failed");
      return json({ error: { code: "group-not-found", message: "fixture refresh failed" } }, 404);
    }
    return base(input, init);
  };
  panel.onPost = async () => new Promise<Response>(resolve => { resolveCharge = resolve; });
  overview.steps = [{ key: "quoted-problem", groupId: "quoted", repoId: ALPHA, taskId: null, runId: "run-a", kind: "task-attention",
    reason: "review blocked", ownerRequired: false, destination: { kind: "group", groupId: "quoted", region: "problem", taskId: null, runId: "run-a" } }];
  const owner = { user: { id: "u1", name: "owner", roles: ["owner"] as const, mustChangePassword: false }, expiresAt: 0, sessionDays: 15 };
  render(<AccountContext.Provider value={owner as never}><App /></AccountContext.Provider>);
  fireEvent.click(await within(await screen.findByRole("region", { name: "Needs your attention" })).findByRole("button", { name: /quoted/ }));
  expect(panel.requests).not.toContain(`GET ${quotePath}`);
  const oldLabel = "Charge 600,000 tokens";
  fireEvent.click(await screen.findByRole("button", { name: "View settlement options" }));
  fireEvent.click(await screen.findByRole("button", { name: oldLabel }));
  await waitFor(() => expect(resolveCharge).toBeTypeOf("function"));
  const previousReads = panel.requests.filter(request => request.startsWith("GET /api/control/recovery")).length;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => expect(panel.requests.filter(request => request.startsWith("GET /api/control/recovery")).length).toBeGreaterThan(previousReads));
  expect(panel.requests).not.toContain("GET receipt while pending");
  fireEvent.click(screen.getByRole("tab", { name: /^Runs/ }));
  expect(screen.queryByRole("button", { name: oldLabel })).toBeNull();
  failRead = true;
  await act(async () => { resolveCharge!(json({ error: { code: "run-usage-not-settleable", message: "run-usage-not-settleable:quote-stale", commandRevision: 3, evidenceIds: [], retryable: false } }, 409)); });
  await waitFor(() => expect(panel.requests).toContain("GET /api/control/groups/quoted failed"));
  expect(screen.queryByRole("button", { name: oldLabel })).toBeNull();
  failRead = false;
  quoteTokens = 599_000;
  fireEvent.click(await screen.findByRole("button", { name: "View settlement options" }));
  expect(await screen.findByRole("button", { name: "Charge 599,000 tokens" })).toBeDefined();
  expect(panel.posts).toHaveLength(1);
});

it("keeps a restored accounting intent through absent and malformed receipts, then resends exactly that intent", async () => {
  const panel = setup();
  const payload = { scope: "run", runId: "run-a", acknowledge: "charge-remaining-grant", quoteWitness: "a".repeat(64) };
  const saved = { groupId: "quoted", commandId: "saved-quoted-charge", verb: "recovery-retry",
    recoveryRevision: 3, recoveryOrigin: "group", recoveryAccountId: "u1", payload };
  const { groupId, commandId } = saved;
  const storageKey = "orca.control.uncertain";
  window.sessionStorage.setItem(storageKey, JSON.stringify([saved]));
  const result = { schema: "orca-command-success-v1", commandId, verb: "recovery-retry", actorId: "u1",
    target: { kind: "run", groupId, runId: "run-a" }, commandRevision: 4, projectionSeq: 7,
    effectivePayloadHash: "b".repeat(64), authorityCommandHash: "c".repeat(64),
    result: { kind: "recovery-observed", resolved: true, blockerCodes: [], evidenceIds: [], wakeIds: [] } };
  let malformed = false;
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input) === `/api/control/groups/${groupId}/commands/${commandId}`) {
      panel.requests.push(malformed ? "GET malformed receipt" : "GET missing receipt");
      return malformed ? json({ schema: "orca-command-lookup-v1", originalStatus: 200 })
        : json({ error: { code: "command-result-not-found", message: "missing" } }, 404);
    }
    return base(input, init);
  };
  panel.onPost = async () => json(result);
  const owner = { user: { id: "u1", name: "owner", roles: ["owner"] as const, mustChangePassword: false }, expiresAt: 0, sessionDays: 15 };
  render(<AccountContext.Provider value={owner as never}><App /></AccountContext.Provider>);
  const operations = await screen.findByRole("region", { name: "Uncertain operations" });
  expect(panel.requests).toContain("GET missing receipt");
  expect(panel.posts).toHaveLength(0);
  malformed = true;
  fireEvent.click(within(operations).getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(panel.requests).toContain("GET malformed receipt"));
  expect(window.sessionStorage.getItem(storageKey)).toContain(commandId);
  fireEvent.click(within(operations).getByRole("button", { name: "Resend the original settlement" }));
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull());
  expect(panel.posts).toEqual([{ url: "/api/control/recovery/retry", body: { commandId, expectedRevision: 3, payload } }]);
});

it("completes an Overview click even when background detail completes first", async () => {
  const panel = setup(), requirement = requirementView("awaiting-answers");
  requirement.epoch = "epoch-a";
  requirement.summary.repoId = requirement.requirement.repoId = ALPHA;
  requirement.summary.requirement!.blockedRun = { runId: "run-7", reason: "requirement-usage-unknown:omp-stalled" };
  const old = { ...requirement, blockedCallRecovery: { kind: "accounting" as const, runId: "run-7" } };
  panel.requirementViews.r = old;
  panel.summary.groups = overview.groups = [requirement.summary];
  overview.steps = [{ key: "requirement-problem", groupId: "r", repoId: ALPHA, taskId: null, runId: "run-7", kind: "requirement-attention", reason: "needed", ownerRequired: false,
    destination: { kind: "requirement", groupId: "r", region: "problem" } }];
  render(<App />);
  const openFromOverview = async () => fireEvent.click(await screen.findByRole("button", { name: /^Review requirement problem/ }));
  await openFromOverview();
  expect(await screen.findByRole("button", { name: "View settlement options" })).toBeDefined();
  fireEvent.click(screen.getByRole("link", { name: "Overview" }));
  const original = globalThis.fetch;
  let hold = true, completeOldRead: ((response: Response) => void) | undefined;
  globalThis.fetch = async (input, init) => {
    if (hold && String(input) === "/api/control/groups/r/requirement") {
      hold = false;
      return new Promise<Response>(resolve => { completeOldRead = resolve; });
    }
    return original(input, init);
  };
  await openFromOverview();
  expect(completeOldRead).toBeTypeOf("function");
  const after = panel.requests.length;
  panel.requirementViews.r = { ...old };
  // The normal poll still reads a retained selection while Overview is active. It supersedes the older navigation read.
  await waitFor(() => expect(panel.requests.slice(after)).toContain("GET /api/control/groups/r/requirement"), { timeout: 4_000 });
  await act(async () => { completeOldRead!(json(old)); });
  expect(screen.getByRole("link", { name: /^Requirements/ }).getAttribute("aria-current")).toBe("page");
  expect(await screen.findByRole("button", { name: "View settlement options" })).toBeDefined();
  expect(panel.requests.some(request => request.includes("recovery-quote"))).toBe(false);
});

it.each(["answers", "draft", "problem"] as const)("opens exact requirement owner at %s region without group GET or POST", async (region) => {
 const panel = setup(); const requirement = requirementView(region === "draft" ? "awaiting-review" : "awaiting-answers");
 requirement.epoch = "epoch-a"; requirement.summary.repoId = ALPHA; requirement.requirement.repoId = ALPHA;
 panel.requirementViews.r = requirement; panel.summary.groups = [requirement.summary]; overview.groups = [requirement.summary];
 overview.steps = [{ key: "requirement-target", groupId: "r", repoId: ALPHA, taskId: null, runId: null, kind: region === "draft" ? "requirement-review" : region === "problem" ? "requirement-attention" : "requirement-answer", reason: "needed", ownerRequired: false, destination: { kind: "requirement", groupId: "r", region } }];
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: /^(Answer requirement|Review split|Review requirement problem)/ }));
 await waitFor(() => expect(document.activeElement?.getAttribute("data-overview-region")).toBe(region));
 expect(panel.requests).toContain("GET /api/control/groups/r/requirement"); expect(panel.requests).not.toContain("GET /api/control/groups/r"); expect(panel.posts).toHaveLength(0);
});
it("same-name decision queue entries open their exact composite owner despite ordinary Decisions filters", async () => {
 // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- Overview remounts when shown again, so its region is read anew
 // after coming back from Decisions (the one held from the first visit is no longer in the page).
 window.localStorage.setItem("orca.projectView", "all"); const panel = setup(); panel.todo = [decisionRow("alpha", "same"), decisionRow("beta", "same", { kind: "boundary" })];
 for (const row of panel.todo) panel.decisions[rowKey(row)] = { id: row.id, question: row.projectKey + " exact question", chose: "c", because: "b", alternatives: [] };
 render(<App />); await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(screen.getByRole("link", { name: /^Decisions/ }));
 await waitFor(() => expect(document.querySelector('[data-section="decisions"]')?.getAttribute("data-active")).toBe("true"));
 // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): an ordinary Kind filter picked in Decisions narrows the list, and the Overview entries still open their exact owner
 const kind = (): HTMLElement => within(document.querySelector<HTMLElement>(".decisions .filters")!).getByRole("combobox", { name: "Kind" });
 await waitFor(async () => expect((await optionsOf(kind())).map(([name]) => name)).toContain("🟠 interface"));
 await pickOption(kind(), "🟠 interface");
 await waitFor(() => expect(document.querySelectorAll(".decision-list button")).toHaveLength(1));
 fireEvent.click(screen.getByRole("link", { name: "Overview" }));
 await waitFor(() => expect(document.querySelector('[data-section="overview"]')?.getAttribute("data-active")).toBe("true"));
 const pageAgain = await screen.findByRole("region", { name: "Overview" });
 const buttons = await within(pageAgain).findAllByRole("button", { name: "Review decision · same" });
 expect(buttons).toHaveLength(2);
 fireEvent.click(buttons[1]!);
 expect((await screen.findByTestId("decision-question")).textContent).toBe("beta exact question");
 await waitFor(() => expect(document.activeElement?.getAttribute("data-overview-region")).toBe("decision"));
 expect(panel.requests.some((r) => r.includes("projectKey=beta") && r.includes("decisionId=same"))).toBe(true);
 expect(panel.posts).toHaveLength(0);
});
function groupQueue(panel: ReturnType<typeof setup>) {
 const ga = groupSummary("ga", ALPHA); const gb = groupSummary("gb", BETA); panel.summary.groups = [ga, gb];
 panel.groupViews.ga = planGroupView(ga); panel.groupViews.gb = planGroupView(gb); overview.groups = [ga, gb];
 overview.steps = [ga, gb].map((g) => ({ key: "budget-" + g.groupId, groupId: g.groupId, repoId: g.repoId, taskId: null, runId: null, kind: "budget-review" as const, reason: "editable", ownerRequired: false, destination: { kind: "group" as const, groupId: g.groupId, region: "preparation" as const, taskId: null, runId: null } }));
}
it.each(["removed", "wrong-body", "archived"])("a %s live owner shows reread/unavailable rather than opening a borrowed detail", async (kind) => {
 window.localStorage.setItem("orca.projectView", "all"); const panel = setup(); groupQueue(panel);
 if (kind === "removed") delete panel.groupViews.gb;
 if (kind === "wrong-body") panel.groupViews.gb = panel.groupViews.ga!;
 if (kind === "archived") panel.groupViews.gb = { ...panel.groupViews.gb!, summary: { ...panel.groupViews.gb!.summary, archived: true } };
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review budget · gb" }));
 expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("no longer available"));
 expect(screen.queryByRole("region", { name: "Control group gb" })).toBeNull(); expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull(); expect(panel.posts).toHaveLength(0);
});
it("an older owner response cannot reopen after a newer navigation", async () => {
 window.localStorage.setItem("orca.projectView", "all"); const panel = setup(); groupQueue(panel); const base = globalThis.fetch;
 let release!: (value: Response) => void; const held = new Promise<Response>((resolve) => { release = resolve; });
 globalThis.fetch = (async (input, init) => String(input) === "/api/control/groups/ga" ? held : base(input, init)) as typeof fetch;
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review budget · ga" }));
 fireEvent.click(within(page).getByRole("button", { name: "Review budget · gb" }));
 await screen.findByRole("region", { name: "Control group gb" });
 await act(async () => { release(json(panel.groupViews.ga)); });
 expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull(); expect(document.activeElement?.getAttribute("data-overview-region")).toBe("preparation");
 expect(panel.posts).toHaveLength(0);
});
it("an owner read older than the live projection cannot reopen after progress refresh", async () => {
 const panel = setup(); groupQueue(panel); const base = globalThis.fetch; let release!: (value: Response) => void;
 const held = new Promise<Response>((resolve) => { release = resolve; });
 globalThis.fetch = (async (input, init) => String(input) === "/api/control/groups/ga" ? held : base(input, init)) as typeof fetch;
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review budget · ga" }));
 overview = { ...overview, changeSeq: 8, groups: overview.groups.map((g) => ({ ...g, commandRevision: 9, projectionSeq: 8, ...(g.groupId === "ga" ? { goal: "ga refreshed" } : {}) })) };
 // Wait for the real App active Overview source to render the new projection before releasing the earlier owner read (changeSeq 4).
 await within(page).findByRole("button", { name: "ga refreshed" }, { timeout: 7_000 });
 await act(async () => { release(json(panel.groupViews.ga)); });
 expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull();
 expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("no longer available"));
});

it.each(["task", "run"])("a disappeared requested %s rejects navigation to a misleading problem region", async (kind) => {
 const panel = setup(); groupQueue(panel); overview.steps = [{ ...overview.steps[0]!, kind: "task-attention", destination: { kind: "group", groupId: "ga", region: "problem", taskId: kind === "task" ? "missing-task" : null, runId: kind === "run" ? "missing-run" : null } }];
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review task problem · ga" }));
 expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("no longer available"));
 expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull(); expect(panel.posts).toHaveLength(0);
});
it("leaving scope while an owner GET is pending cannot reopen its old detail", async () => {
  // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker shows, and a switch made through it, while owner reads are pending
 const panel = setup(); groupQueue(panel); const base = globalThis.fetch; let release!: (value: Response) => void;
 const held = new Promise<Response>((resolve) => { release = resolve; });
 globalThis.fetch = (async (input, init) => String(input) === "/api/control/groups/ga" ? held : base(input, init)) as typeof fetch;
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review budget · ga" }));
 await pickOption(screen.getByRole("combobox", { name: "Project" }), "Beta");
 await act(async () => { release(json(panel.groupViews.ga)); });
 expect(screen.queryByRole("region", { name: "Control group ga" })).toBeNull(); expect(panel.posts).toHaveLength(0);
});

it("a task/run attention destination opens the requested task before focusing its problem region", async () => {
 const panel = setup(); groupQueue(panel); panel.groupViews.ga = { ...panel.groupViews.ga!, workItems: [workItem({ taskId: "target-task", currentRunId: "target-run" })], runs: [run({ runId: "target-run", taskId: "target-task" })] };
 overview.steps = [{ ...overview.steps[0]!, kind: "task-attention", destination: { kind: "group", groupId: "ga", region: "problem", taskId: "target-task", runId: "target-run" } }];
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review task problem · ga" }));
 const detail = await screen.findByRole("region", { name: "Control group ga" });
 // Ruling (2026-11-13, tester follow-up J): 「这次批准改写所有必要的判据」 -- #293: the task detail is rendered only in Progress and Results;
 // the task is still the open one (Progress shows it), while Problems takes the focus.
 await waitFor(() => expect(document.activeElement?.getAttribute("data-overview-region")).toBe("problem"));
 expect(within(detail).queryByRole("region", { name: "Task target-task" })).toBeNull();
 fireEvent.click(within(detail).getByRole("tab", { name: "Progress" }));
 expect(within(detail).getByRole("region", { name: "Task target-task" })).toBeTruthy();
 expect(panel.posts).toHaveLength(0);
});

it("a concrete project keeps an unknown registry owner visibly unavailable rather than borrowing its prior project context", async () => {
  // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker shows, and a switch made through it, while owner reads are pending
 const panel = setup(); const unknown = groupSummary("unknown-owner", "not-in-registry"); panel.summary.groups = [unknown]; panel.groupViews[unknown.groupId] = planGroupView(unknown); overview.groups = [unknown];
 overview.steps = [{ key: "unknown-budget", groupId: unknown.groupId, repoId: unknown.repoId, taskId: null, runId: null, kind: "budget-review", reason: "editable", ownerRequired: false, destination: { kind: "group", groupId: unknown.groupId, region: "preparation", taskId: null, runId: null } }];
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 const button = await within(page).findByRole("button", { name: "Review budget · unknown-owner" });
 await waitFor(() => expect(shownText(screen.getByRole("combobox", { name: "Project" }))).toBe("Alpha"));
 expect(within(page).getAllByText(/owner not in registry/).length).toBeGreaterThan(0);
 const registryReads = panel.requests.filter((r) => r === "GET /api/projects").length;
 fireEvent.click(button);
 expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("no longer available"));
 await waitFor(() => expect(panel.requests.filter((r) => r === "GET /api/projects").length).toBeGreaterThan(registryReads));
 expect(document.querySelector('[data-section="overview"]')?.getAttribute("data-active")).toBe("true");
 expect(screen.queryByRole("region", { name: "Control group unknown-owner" })).toBeNull();
 expect(panel.requests.some((r) => r === "GET /api/control/groups/unknown-owner")).toBe(false);
 expect(shownText(screen.getByRole("combobox", { name: "Project" }))).toBe("Alpha"); expect(panel.posts).toHaveLength(0);
});
it("All may inspect an unknown registry owner through its exact live group GET without changing or guessing project context", async () => {
  // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker shows, and a switch made through it, while owner reads are pending
 window.localStorage.setItem("orca.projectView", "all"); const panel = setup(); const unknown = groupSummary("unknown-all", "not-in-registry"); panel.summary.groups = [unknown]; panel.groupViews[unknown.groupId] = planGroupView(unknown); overview.groups = [unknown];
 overview.steps = [{ key: "unknown-all-budget", groupId: unknown.groupId, repoId: unknown.repoId, taskId: null, runId: null, kind: "budget-review", reason: "editable", ownerRequired: false, destination: { kind: "group", groupId: unknown.groupId, region: "preparation", taskId: null, runId: null } }];
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 fireEvent.click(await within(page).findByRole("button", { name: "Review budget · unknown-all" }));
 await screen.findByRole("region", { name: "Control group unknown-all" });
 await waitFor(() => expect(document.activeElement?.getAttribute("data-overview-region")).toBe("preparation"));
 expect(panel.requests).toContain("GET /api/control/groups/unknown-all");
 expect(shownText(screen.getByRole("combobox", { name: "Project" }))).toBe("All projects"); expect(panel.posts).toHaveLength(0);
});

it("an unknown decision project in concrete scope rereads registry and sources without using the prior project owner", async () => {
  // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): which scope the sidebar picker shows, and a switch made through it, while owner reads are pending
 const panel = setup(); panel.todo = [decisionRow("unmapped-project", "unknown-decision")]; panel.decisions[rowKey(panel.todo[0]!)] = { id: "unknown-decision", question: "unknown owner's question", chose: "c", because: "b", alternatives: [] };
 render(<App />); const page = await screen.findByRole("region", { name: "Overview" });
 const button = await within(page).findByRole("button", { name: "Review decision · unknown-decision" });
 await waitFor(() => expect(shownText(screen.getByRole("combobox", { name: "Project" }))).toBe("Alpha"));
 const registryReads = panel.requests.filter((r) => r === "GET /api/projects").length;
 fireEvent.click(button); expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("no longer available"));
 await waitFor(() => expect(panel.requests.filter((r) => r === "GET /api/projects").length).toBeGreaterThan(registryReads));
 expect(panel.requests.some((r) => r.startsWith("GET /api/decision?"))).toBe(false);
 expect(document.querySelector('[data-section="overview"]')?.getAttribute("data-active")).toBe("true"); expect(panel.posts).toHaveLength(0);
});
