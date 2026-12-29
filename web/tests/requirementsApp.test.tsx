// @vitest-environment jsdom
/**
 * N1 spec §11.2, DR25: App wires the Requirements section. A clarifying group has no group view, so after a requirement
 * command App reads the requirement view, never GET /api/control/groups/:id; an open that succeeded selects the new
 * requirement; an open that was refused made no group, so nothing is read for it and its refusal stays on screen.
 */
import { isOpenRead, openReadAnswer } from "./fixtures/openRead.js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNCERTAIN_COMMANDS_KEY } from "../src/controlApi.js";
import { App } from "../src/App.js";
import type { ControlSummaryV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { view as taskView } from "./fixtures/board.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";

const metrics = { report: { as_of: "2026-09-21T00:00:00.000Z", as_of_mode: "wall_clock", repos: [], correction_rate: { numerator_corrections_excluding_stale: 0, denominator_decisions: 0, rate_excluding_stale: null, corrections_total_including_stale: 0, by_decision_kind: [], buckets: [], caveats: [] }, repair_rate: { numerator_overturned: 0, denominator_corrections_including_stale: 0, rate: null, stale_only: { numerator_overturned: 0, denominator_corrections: 0, rate: null, known_bias: "" }, buckets: [], caveats: [] }, backlog: { open_corrections: 0, oldest_age_ms: null, oldest_correction_id: null, by_correction_kind: [] }, breakdown_by_correction_kind_including_stale: [], review_coverage: { available: false, reason: "none" }, unresolved_decisions: [], unkeyable_repos: [], malformed_lines: [] }, panel_review_coverage: { reviewed_high_tier: 0, high_tier_total: 0, rate: 0, caveat: "" } };
const recovery: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "e-1", dispatchBlocked: false, blockers: [] };
const summary: ControlSummaryV1 = summaryWith(requirementView("awaiting-answers"));

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** Every request the page made, as "METHOD url", in order. */
let requests: string[];
let openAnswer: { status: number; body: unknown };
let shownView: ReturnType<typeof requirementView>;

beforeEach(() => {
  requests = [];
  openAnswer = { status: 201, body: { schema: "orca-command-success-v1" } };
  shownView = requirementView("awaiting-answers");
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push(`${method} ${url}`);
    if (url === "/api/todo") return json({ rows: [] });
    if (url === "/api/projects") return json({ projects: [{ projectKey: "repo", controlRepoId: "repo" }] });
    if (url === "/api/metrics") return json(metrics);
    if (url === "/api/chains") return json({ repos: [] });
    if (url === "/api/control/config") return json(config);
    if (url.startsWith("/api/control/summary")) return json(summary);
    if (isOpenRead(url)) return json(openReadAnswer(url, summary));
    if (url === "/api/control/recovery") return json(recovery);
    if (url === "/api/control/agents") return json({ schema: "orca-agents-view-v1", installations: [] });
    if (url === "/api/control/operator/agent-preferences") return json({ schema: "orca-agent-preferences-v1", operatorId: "op", revision: 0, preferences: { perAgent: {} } });
    if (url === "/api/control/repositories/repo/workspace") return json({ schema: "orca-repository-workspace-v1", repoId: "repo", workspaceMode: "worktree", revision: 0 });
    const requirementPath = /^\/api\/control\/groups\/([^/]+)\/requirement$/.exec(url);
    if (requirementPath) return json({ ...shownView, summary: { ...shownView.summary, groupId: decodeURIComponent(requirementPath[1]!) } });
    if (method === "POST" && url === "/api/control/requirements") return json(openAnswer.body, openAnswer.status);
    if (method === "POST" && /^\/api\/control\/groups\/r\/requirement\/(answer|accept)$/.test(url)) return json({ schema: "orca-command-success-v1", commandRevision: 4 });
    return json({ error: { code: "group-not-found", message: url } }, 404);
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  // Ruling R1 (#219): cleared without a hashchange, so no event for "#" (Overview) lands inside the next criterion.
  window.history.replaceState(null, "", window.location.pathname);
  window.sessionStorage.clear();
});

const requirementList = async () => within(await screen.findByRole("navigation", { name: "Requirement list" }));

describe("App and the Requirements section (N1 spec §11.2, DR25)", () => {
  it("reads the requirement view after a requirement command, never the group view a clarifying group does not have", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Accept all recommended" }));
    await waitFor(() => {
      const after = requests.slice(requests.indexOf("POST /api/control/groups/r/requirement/answer") + 1);
      expect(requests).toContain("POST /api/control/groups/r/requirement/answer");
      expect(after).toContain("GET /api/control/groups/r/requirement");
    });
    expect(requests).not.toContain("GET /api/control/groups/r");
  });

  it("opens the requirement it just created", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    window.location.hash = "#requirements"; render(<App />);
    const form = await screen.findByRole("form", { name: "New requirement" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Idea" }), { target: { value: "Let people print a page." } });
    fireEvent.click(within(form).getByRole("button", { name: "Start clarifying" }));
    expect(await screen.findByRole("article", { name: "markdown-export" })).toBeTruthy();
    expect(requests.filter((request) => /^GET \/api\/control\/groups\/requirement-[^/]+\/requirement$/.test(request))).toHaveLength(1);
  });

  it("reads nothing for an open that was refused, and keeps its refusal on screen", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    openAnswer = { status: 422, body: { error: { code: "idea-too-large", message: "idea-too-large", commandRevision: null } } };
    window.location.hash = "#requirements"; render(<App />);
    const form = await screen.findByRole("form", { name: "New requirement" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Idea" }), { target: { value: "Let people print a page." } });
    fireEvent.click(within(form).getByRole("button", { name: "Start clarifying" }));
    const section = within(screen.getByRole("region", { name: "Requirements" }));
    expect((await section.findByRole("alert")).textContent).toMatch(/^idea-too-large · /);
    expect(requests.filter((request) => /^GET \/api\/control\/groups\/requirement-/.test(request))).toEqual([]);
  });

  it("reads Task control's group view once a split is accepted, for the group is operated from there on", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    shownView = requirementView("awaiting-review");
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Accept this split" }));
    await waitFor(() => expect(requests.slice(requests.indexOf("POST /api/control/groups/r/requirement/accept") + 1)).toContain("GET /api/control/groups/r"));
    expect(requests).toContain("POST /api/control/groups/r/requirement/accept");
  });

  it("re-reads the open requirement on the summary poll that lists it", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    await waitFor(() => expect(requests).toContain("GET /api/control/groups/r/requirement"));
    const before = requests.filter((request) => request === "GET /api/control/groups/r/requirement").length;
    // The next 2 s poll answers a summary that lists r again.
    await waitFor(() => expect(requests.filter((request) => request === "GET /api/control/groups/r/requirement").length).toBeGreaterThan(before), { timeout: 4_000 });
  });

  it("cannot use a quote that arrives after the confirmation was closed", async () => {
    shownView = { ...shownView, summary: { ...shownView.summary, requirement: { ...shownView.summary.requirement!,
      blockedRun: { runId: "run-7", reason: "requirement-usage-unknown:omp-stalled" } } },
      blockedCallRecovery: { kind: "accounting", runId: "run-7" } };
    const original = globalThis.fetch;
    let finish: ((res: Response) => void) | undefined;
    globalThis.fetch = async (input, init) => String(input) === "/api/control/groups/r/runs/run-7/recovery-quote"
      ? new Promise<Response>(resolve => { finish = resolve; }) : original(input, init);
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    const open = await screen.findByRole("button", { name: "View settlement options" });
    expect(finish).toBeUndefined();
    fireEvent.click(open);
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => { finish!(json({ groupId: "r", runId: "run-7", commandRevision: 3,
      decision: { kind: "accounting", runId: "run-7", closed: false, grant: { tokens: 600_000, witness: "a".repeat(64) }, floor: null, observedTotal: null, refusal: null } })); });
    expect(screen.queryByRole("button", { name: "Charge 600,000 tokens" })).toBeNull();
    expect(requests.filter(value => value.startsWith("POST "))).toEqual([]);
  });

  it("returns a converted requirement's refused charge to the Requirements detail without adding origin to the wire", async () => {
    const witness = "a".repeat(64);
    shownView = { ...shownView, summary: { ...shownView.summary, state: "running", storedState: "running",
      requirement: { ...shownView.summary.requirement!, blockedRun: { runId: "run-7", reason: "requirement-review-usage-unknown" } } },
      blockedCallRecovery: { kind: "accounting", runId: "run-7" } };
    let tokens = 600_000;
    const original = globalThis.fetch;
    let submitted: unknown;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (isOpenRead(url)) return json(openReadAnswer(url, summaryWith(shownView)));
      if (url === "/api/control/groups/r/runs/run-7/recovery-quote") return json({ groupId: "r", runId: "run-7", commandRevision: 3,
        decision: { kind: "accounting", runId: "run-7", closed: false, grant: { tokens, witness: tokens === 600_000 ? witness : "b".repeat(64) }, floor: null, observedTotal: null, refusal: null } });
      if (init?.method === "POST" && url === "/api/control/recovery/retry") {
        requests.push(`POST ${url}`);
        submitted = JSON.parse(String(init.body));
        tokens = 599_000;
        return json({ error: { code: "run-usage-not-settleable", message: "run-usage-not-settleable:quote-stale", commandRevision: 3, evidenceIds: [], retryable: false } }, 409);
      }
      return original(input, init);
    };
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^Finished/ }));
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · running/ }));
    fireEvent.click(await screen.findByRole("button", { name: "View settlement options" }));
    fireEvent.click(await screen.findByRole("button", { name: "Charge 600,000 tokens" }));
    expect(await screen.findByText(/quote changed before it was booked/)).toBeDefined();
    fireEvent.click(await screen.findByRole("button", { name: "View settlement options" }));
    expect(await screen.findByRole("button", { name: "Charge 599,000 tokens" })).toBeDefined();
    expect(submitted).toEqual({ commandId: expect.any(String), expectedRevision: 3,
      payload: { scope: "run", runId: "run-7", acknowledge: "charge-remaining-grant", quoteWitness: witness } });
    expect(requests.slice(requests.indexOf("POST /api/control/recovery/retry") + 1)).toContain("GET /api/control/groups/r/requirement");
  });

  it("does not restore an older settlement refusal after a later command succeeds in the same requirement", async () => {
    shownView = { ...shownView, summary: { ...shownView.summary, requirement: { ...shownView.summary.requirement!,
      blockedRun: { runId: "run-7", reason: "requirement-usage-unknown:omp-stalled" } } },
      blockedCallRecovery: { kind: "accounting", runId: "run-7" } };
    const original = globalThis.fetch;
    let finish: ((res: Response) => void) | undefined;
    globalThis.fetch = async (input, init) => {
      if (String(input) === "/api/control/groups/r/runs/run-7/recovery-quote") return json({ groupId: "r", runId: "run-7", commandRevision: 3,
        decision: { kind: "accounting", runId: "run-7", closed: false, grant: { tokens: 600_000, witness: "a".repeat(64) }, floor: null, observedTotal: null, refusal: null } });
      if (String(input) === "/api/control/recovery/retry" && init?.method === "POST") return new Promise<Response>(resolve => { finish = resolve; });
      return original(input, init);
    };
    window.location.hash = "#requirements"; render(<App />);
    fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    fireEvent.click(await screen.findByRole("button", { name: "View settlement options" }));
    fireEvent.click(await screen.findByRole("button", { name: "Charge 600,000 tokens" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "Accept all recommended" }));
    const answer = "POST /api/control/groups/r/requirement/answer";
    await waitFor(() => expect(requests.slice(requests.indexOf(answer) + 1)).toContain("GET /api/control/groups/r/requirement"));
    expect(requests).toContain(answer);
    await act(async () => { finish!(json({ error: { code: "run-usage-not-settleable", message: "run-usage-not-settleable:quote-stale", commandRevision: 4,
      evidenceIds: [], retryable: false } }, 409)); });
    expect(await screen.findByRole("button", { name: "View settlement options" })).toBeDefined();
    expect(screen.queryByText(/quote changed before it was booked/)).toBeNull();
  });

  it("shows the refusal of a requirement command whose outcome is unknown in Requirements", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    openAnswer = { status: 503, body: { error: { code: "panel-draining", message: "panel-draining", commandRevision: null } } };
    window.location.hash = "#requirements"; render(<App />);
    const form = await screen.findByRole("form", { name: "New requirement" });
    fireEvent.change(within(form).getByRole("textbox", { name: "Idea" }), { target: { value: "Let people print a page." } });
    fireEvent.click(within(form).getByRole("button", { name: "Start clarifying" }));
    const section = within(screen.getByRole("region", { name: "Requirements" }));
    // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the words before the code (#220).
    expect((await section.findByRole("alert")).textContent).toMatch(/ · \S+$/);
    expect(requests).toContain("POST /api/control/requirements");
  });
});


// Feedback archive uses the requirement read/refusal channel, even though its verb is shared with task groups.
describe("App requirement archive routing", () => {
  it.each([200, 409])("routes archive response %s to the requirement view", async (status) => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
    shownView = requirementView("failed");
    const original = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url === "/api/control/groups/r/archive") {
        requests.push(`POST ${url}`);
        if (status === 200) { shownView = { ...shownView, summary: { ...shownView.summary, archived: true } }; return json({ schema: "orca-command-success-v1", commandRevision: 4 }); }
        return json({ error: { code: "archive-call-in-flight", message: "requirement", commandRevision: 3 } }, 409);
      }
      return original(input, init);
    };
    window.location.hash = "#requirements"; render(<App />); fireEvent.click(await (await requirementList()).findByRole("button", { name: /^r · clarifying/ }));
    const archive = await screen.findByRole("button", { name: "Archive group" });
    // Open before the archive, so the closing below is observed, not assumed.
    expect((await requirementList()).getByRole("button", { name: /^r · clarifying/ }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(archive);
    // Tester #63: a successful archive closes the requirement's open view ("Show archived" brings it back). Was: the view
    // stayed on its Unarchive. Ruling: human 「同意修改」, Orca session 3cd8fb02, 2026-10-27. The channel this case pins is
    // unchanged: the answer is read through the requirement read, never the group read (asserted below).
    const item = (await requirementList()).getByRole("button", { name: /^r · clarifying/ });
    if (status === 200) {
      await waitFor(() => expect(requests).toContain("POST /api/control/groups/r/archive"));
      // The list marks the open requirement (aria-current); once archived, none is open.
      await waitFor(() => expect(item.getAttribute("aria-current")).toBe("false"));
    }
    // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the words before the code (#220).
    else expect(await within(await screen.findByRole("region", { name: "Requirements" })).findByText(/ · archive-call-in-flight$/)).toBeTruthy();
    expect(requests).not.toContain("GET /api/control/groups/r");
  });
});

it.each(["clarifying", "draft"] as const)("recovers a lost %s requirement archive response through the requirement channel without resending", async (state) => {
  // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
  shownView = requirementView("failed"); shownView.summary.state = state;
  window.sessionStorage.setItem(UNCERTAIN_COMMANDS_KEY, JSON.stringify([{ groupId: "r", commandId: "lost-archive" }]));
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/control/summary")) { requests.push(`GET ${url}`); return json(summaryWith(shownView)); }
    if (isOpenRead(url)) { requests.push(`GET ${url}`); return json(openReadAnswer(url, summaryWith(shownView))); }
    if (url === "/api/control/groups/r") { requests.push(`GET ${url}`); return json({ ...taskView([]), epoch: shownView.epoch, changeSeq: shownView.changeSeq, plan: { ...taskView([]).plan, repoId: "repo" }, summary: shownView.summary }); }
    if (url === "/api/control/groups/r/commands/lost-archive") {
      requests.push(`GET ${url}`);
      return json({ schema: "orca-command-lookup-v1", originalStatus: 409, body: {
        error: { code: "archive-call-in-flight", message: "requirement", commandRevision: 3, evidenceIds: [], retryable: false },
      } });
    }
    return original(input, init);
  };
  window.location.hash = "#requirements"; render(<App />);
  // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the words before the code (#220).
  expect(await within(await screen.findByRole("region", { name: "Requirements" })).findByText(/ · archive-call-in-flight$/)).toBeTruthy();
  expect(requests).toContain("GET /api/control/groups/r/commands/lost-archive");
  if (state === "clarifying") expect(requests).not.toContain("GET /api/control/groups/r");
  else await waitFor(() => expect(requests).toContain("GET /api/control/groups/r"));
  expect(requests.some((request) => request.startsWith("POST "))).toBe(false);
  expect(JSON.parse(window.sessionStorage.getItem(UNCERTAIN_COMMANDS_KEY) ?? "[]")).toEqual([]);
});

it.each(["clarifying", "draft"] as const)("unarchives an archived %s requirement through its actual read channel", async (state) => {
  // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- only the current section is mounted, so the page opens on Requirements.
  shownView = requirementView("answered"); shownView.summary = { ...shownView.summary, state, archived: true };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("/api/control/summary")) { requests.push(`GET ${url}`); return json(summaryWith(shownView)); }
    if (isOpenRead(url)) { requests.push(`GET ${url}`); return json(openReadAnswer(url, summaryWith(shownView))); }
    if (init?.method === "POST" && url === "/api/control/groups/r/unarchive") {
      requests.push(`POST ${url}`); shownView = { ...shownView, summary: { ...shownView.summary, archived: false, commandRevision: 4 } };
      return json({ schema: "orca-command-success-v1", commandRevision: 4 });
    }
    if (url === "/api/control/groups/r") { requests.push(`GET ${url}`); return json({ ...taskView([]), epoch: shownView.epoch, changeSeq: shownView.changeSeq, plan: { ...taskView([]).plan, repoId: "repo" }, summary: shownView.summary }); }
    return original(input, init);
  };
  window.location.hash = "#requirements"; render(<App />);
  // Ruling (human, session 663fb68e, 「Q1 a」): the box became the Archived filter.
  fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
  fireEvent.click(await (await requirementList()).findByRole("button", { name: `r · ${state}` }));
  fireEvent.click(await screen.findByRole("button", { name: "Unarchive" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Unarchive" })).toBeNull());
  expect(requests.filter(request => request === "GET /api/control/groups/r/requirement")).toHaveLength(2);
  if (state === "clarifying") expect(requests).not.toContain("GET /api/control/groups/r");
  else expect(requests).toContain("GET /api/control/groups/r");
});
