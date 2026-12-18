// @vitest-environment jsdom
/**
 * #646e spec §3 (Web), §4 criterion 5, §7.1/§7.6/§7.7; open-deltas spec §5 and criterion 5. Why each holds:
 * - the 2 s tick now reads the open groups only, so a terminal group is in the client only while a surface loaded it, and
 *   every count a person sees of terminal groups must come from the server's `terminalCounts` -- else a chip, a part, or
 *   the board's Archived column says a smaller number than `/summary` did for the same store;
 * - an answer that is not to the client's cursor (another generation, an overlapping tick) must leave neither its groups
 *   nor its counts behind, or the list and the chips go stale until the next reset;
 * - a reset of the open map voids no detail, and the selected detail is never pruned (§7.7);
 * - every lookup that can hit a terminal group reads open ∪ terminal, else the group by id -- never silently skipped.
 * Fake fetch only (Rule 17).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { AuthGate } from "../src/AuthGate.js";
import { BoardView } from "../src/BoardView.js";
import { GroupList } from "../src/GroupList.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import { initialControlState, reduceControlState, summaryView, type ControlClientState } from "../src/controlState.js";
import type { ControlSummaryV1, GroupHistoryV1, GroupSummaryV1, OpenGroupsV1, TerminalCountV1 } from "../src/controlTypes.js";
import { ALPHA, BETA, groupSummary, installFakePanel, planGroupView, twoConfig, type FakePanel } from "./fixtures/twoProjects.js";
import { terminalCountsOf } from "./fixtures/openRead.js";
import { pickOption } from "./selectControl.js";

afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); window.location.hash = ""; vi.restoreAllMocks(); });

const done = { state: "done" as const, completion: { done: 1, total: 1 } };
const open = (over: Partial<OpenGroupsV1>): OpenGroupsV1 => ({
  schema: "orca-control-open-groups-v1", epoch: "epoch-a", changeSeq: 5, resetRequired: true, dispatchBlocked: false, groups: [],
  removedGroupIds: [], generation: 1, since: null, ...over,
});
const counts = (n: number): TerminalCountV1[] => [{ repoId: ALPHA, kind: "archived", requirement: false, n }];
const reduce = (state: ControlClientState, value: OpenGroupsV1, keep: string[] = []): ControlClientState =>
  reduceControlState(state, { type: "open-summary", value, keep });

describe("the open-summary reducer (open-deltas spec §5, criterion 5)", () => {
  const a = groupSummary("a", ALPHA), b = groupSummary("b", ALPHA);
  const reset = (): ControlClientState => reduce(initialControlState(), open({ groups: [a, b], terminalCounts: counts(2) }));

  // mutant "changeSeq only": the delta check ignores the generation -> the foreign-generation delta applies -> red
  it("drops a delta whose since names another generation at the same changeSeq, its counts too", () => {
    const state = reduce(reset(), open({ resetRequired: false, generation: 2, since: { changeSeq: 5, generation: 0 }, changeSeq: 6,
      groups: [], removedGroupIds: ["a"], terminalCounts: counts(3) }));
    expect(Object.keys(state.groups).sort()).toEqual(["a", "b"]);
    expect(state.terminalCounts).toEqual(counts(2));
    expect([state.generation, state.changeSeq]).toEqual([1, 5]);
  });

  // mutant "counts kept from a dropped delta": terminalCounts taken before the cursor check -> B's counts stay -> red
  // mutant "late reset applies": the (generation, changeSeq) order check removed -> the old reset rolls the map back -> red
  it("overlapping ticks leave neither stale counts nor a stale map", () => {
    const start = reset();
    const answerA = open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 7, removedGroupIds: ["a"], terminalCounts: counts(3) });
    const answerB = open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, groups: [{ ...a, state: "review" }], terminalCounts: counts(2) });
    const afterA = reduce(start, answerA);
    const afterB = reduce(afterA, answerB);
    expect(Object.keys(afterB.groups)).toEqual(["b"]);
    expect(afterB.terminalCounts).toEqual(counts(3));
    // A reset from before A (an older tick answered late) cannot roll the map back either.
    const late = reduce(afterB, open({ changeSeq: 5, groups: [a, b], terminalCounts: counts(2) }));
    expect(Object.keys(late.groups)).toEqual(["b"]);
    expect(late.terminalCounts).toEqual(counts(3));
  });

  // mutant "removed ids kept": the delta does not delete removedGroupIds -> a stays listed -> red
  it("drops removedGroupIds from the open map, keeps counts when a delta carries none, and names the id as departed", () => {
    const start = reset();
    const next = reduce(start, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, removedGroupIds: ["a"] }));
    expect(Object.keys(next.groups)).toEqual(["b"]);
    expect(next.terminalCounts).toEqual(counts(2));
    expect(next.departed).toEqual(["a"]);
  });

  // review 2 -- mutant "every removed id departs": a rewritten terminal group (removed, never open here) would ask for
  // terminal reads on every busy tick -> departed moves -> red
  it("does not take a removed id this client never held open as departed", () => {
    const start = reset();
    const next = reduce(start, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, removedGroupIds: ["t-rewritten"] }));
    expect(next.departed).toBe(start.departed);
    expect(next.groups).toEqual(start.groups);
  });

  // review 3 -- mutant "no empty-delta fast path": the steady tick rebuilds every map -> new identities -> red
  it("an empty delta keeps every map's identity and the merged list's", () => {
    const start = reduceControlState(reset(), { type: "terminal-groups", epoch: "epoch-a", groups: [groupSummary("t", ALPHA, { ...done, archived: true })], complete: false });
    const next = reduce(start, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, terminalCounts: counts(4) }));
    expect([next.changeSeq, next.terminalCounts]).toEqual([6, counts(4)]);
    expect(next.groups).toBe(start.groups);
    expect(next.unreadable).toBe(start.unreadable);
    expect(next.terminal).toBe(start.terminal);
    expect(next.canonical).toBe(start.canonical);
    expect(summaryView(next).groups).toBe(summaryView(start).groups);
  });

  // mutant "reset purges caches": the reset sets canonical to {} -> the open group's detail is gone -> red
  it("keeps the detail caches across a reset of the same epoch", () => {
    const start = reduceControlState(reset(), { type: "group", value: { ...planGroupView(b), epoch: "epoch-a", changeSeq: 5 } });
    const next = reduce(start, open({ generation: 2, changeSeq: 9, groups: [a, b] }));
    expect(Object.keys(next.canonical)).toEqual(["b"]);
    expect(next.refetchRequired).toBe(false);
  });

  // mutant "withoutStale prunes the selected": `keep` ignored -> the selected terminal detail is pruned -> red
  it("never prunes the selected detail of a group that turned terminal, and prunes an unselected one", () => {
    let state = reset();
    state = reduceControlState(state, { type: "group", value: { ...planGroupView(a), epoch: "epoch-a", changeSeq: 5 } });
    state = reduceControlState(state, { type: "group", value: { ...planGroupView(b), epoch: "epoch-a", changeSeq: 5 } });
    const next = reduce(state, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, removedGroupIds: ["a", "b"] }), ["a"]);
    expect(Object.keys(next.canonical)).toEqual(["a"]);
  });

  // #670 orphan GC -- mutant "deleted ids ignored": a deleted terminal group stays in the terminal map and the detail cache -> red
  it("drops deletedGroupIds from the terminal map and the detail cache, without a reset", () => {
    let state = reduceControlState(reset(), { type: "terminal-groups", epoch: "epoch-a", groups: [groupSummary("t", ALPHA, { ...done, archived: true })], complete: true });
    state = reduceControlState(state, { type: "group", value: { ...planGroupView(groupSummary("t", ALPHA, { ...done, archived: true })), epoch: "epoch-a", changeSeq: 5 } });
    const next = reduce(state, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, deletedGroupIds: ["t"] }));
    expect(next.terminal).toEqual({});
    expect(Object.keys(next.canonical)).toEqual([]);
    expect(next.resetRequired).toBe(false);
    expect(Object.keys(next.groups).sort()).toEqual(["a", "b"]);
  });

  // mutant "terminal kept over open": the reducer leaves an id seen open in the terminal map -> it is listed twice -> red
  it("lets open win: an id seen open leaves the terminal map", () => {
    let state = reset();
    state = reduceControlState(state, { type: "terminal-groups", epoch: "epoch-a", groups: [groupSummary("t", ALPHA, { ...done, archived: true })], complete: true });
    expect(summaryView(state).groups.map((group) => group.groupId).sort()).toEqual(["a", "b", "t"]);
    state = reduce(state, open({ resetRequired: false, since: { changeSeq: 5, generation: 1 }, changeSeq: 6, groups: [groupSummary("t", ALPHA, done)] }));
    expect(state.terminal).toEqual({});
    expect(summaryView(state).groups.filter((group) => group.groupId === "t")).toHaveLength(1);
  });
});

/**
 * One store's state, read both ways: `/summary` lists every group; the open read lists the open ones and counts the
 * terminal ones. §7.1: an unreadable terminal group is counted by its body key, so the open read counts it where
 * `/summary` (which can only name it in `unreadable`) did not -- the one deliberate difference, added below.
 */
const fixture: GroupSummaryV1[] = [
  groupSummary("o1", ALPHA), groupSummary("o2", BETA, done),
  groupSummary("x1", ALPHA, { ...done, archived: true }), groupSummary("x2", BETA, { ...done, archived: true }),
  groupSummary("c1", ALPHA, { ...done, archived: true, archiveKind: "closed" }),
  groupSummary("r1", ALPHA, { ...done, archived: true, requirement: { slug: "r1" } as GroupSummaryV1["requirement"] }),
  groupSummary("r2", ALPHA, { ...done, requirement: { slug: "r2" } as GroupSummaryV1["requirement"] }),
];
const unreadableTerminal: TerminalCountV1 = { repoId: ALPHA, kind: "closed", requirement: false, n: 1 };
const project = { kind: "project" as const, repoId: ALPHA };
const chips = (): string[] => within(screen.getByRole("group", { name: "Show groups" })).getAllByRole("button").map((button) => button.textContent ?? "");
const parts = (): string[] => within(screen.getByRole("group", { name: "Which requirements to list" })).getAllByRole("button").map((button) => button.textContent ?? "");

describe("counts equal the /summary-based counts for the same state (#646e criterion 5)", () => {
  // mutant "chips count the map": the Closed/Archived chip counts the loaded terminal groups -> 0 with none loaded -> red
  it("task-list chips", () => {
    render(<GroupList groups={fixture} selected={null} scope={project} onSelect={vi.fn()} />);
    const fromSummary = chips();
    cleanup();
    render(<GroupList groups={fixture.filter((group) => group.archived !== true)} selected={null} scope={project} onSelect={vi.fn()}
      terminalCounts={[...terminalCountsOf(fixture), unreadableTerminal]} />);
    // The unreadable closed one is the only difference (§7.1).
    expect(chips()).toEqual(fromSummary.map((text) => text.replace(/^Closed \((\d+)\)$/, (_, n: string) => `Closed (${Number(n) + 1})`)));
  });

  it("requirements parts", () => {
    const props = { config: twoConfig, views: {}, selected: null, agents: null, language: "en" as const, onSelect: vi.fn(), onCommand: vi.fn(), scope: project };
    const summary = (groups: GroupSummaryV1[]): ControlSummaryV1 => ({ schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 1, resetRequired: false, dispatchBlocked: false, groups });
    render(<RequirementsPanel {...props} summary={summary(fixture)} />);
    const fromSummary = parts();
    cleanup();
    render(<RequirementsPanel {...props} summary={summary(fixture.filter((group) => group.archived !== true))} terminalCounts={terminalCountsOf(fixture)} />);
    expect(parts()).toEqual(fromSummary);
  });

  it("the board's Archived column is the terminal count plus its flow cards", () => {
    const flows = [{ flowRunId: "f1", state: "done", needsYou: 0, templateRef: "builtin/x@1", dir: null, projectId: null, poolDrawn: 0, poolTokens: 1 }] as never;
    const column = (): string => within(screen.getByRole("region", { name: "Archived" })).getByRole("heading").textContent ?? "";
    render(<BoardView groups={fixture} scope={project} onOpen={vi.fn()} onCommand={vi.fn()} prefs={{ view: "board", showArchived: true }} flows={flows} />);
    const fromSummary = column();
    cleanup();
    // mutant "board counts the map": the column counts its loaded cards -> 0 + 1 -> red
    render(<BoardView groups={fixture.filter((group) => group.archived !== true)} scope={project} onOpen={vi.fn()} onCommand={vi.fn()}
      prefs={{ view: "board", showArchived: true }} flows={flows} terminalCounts={terminalCountsOf(fixture)} />);
    expect(column()).toBe(fromSummary);
  });

  // mutant "empty state counts the open map only": `none` is listed.length === 0 -> "No control groups yet" -> red
  it("an all-archived store is not empty on any surface", () => {
    const archived = fixture.filter((group) => group.archived === true);
    render(<GroupList groups={[]} selected={null} scope={project} onSelect={vi.fn()} terminalCounts={terminalCountsOf(archived)} />);
    expect(screen.queryByText(/No control groups yet/)).toBeNull();
    cleanup();
    render(<RequirementsPanel config={twoConfig} summary={{ schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 1, resetRequired: false, dispatchBlocked: false, groups: [] }}
      views={{}} selected={null} agents={null} language="en" onSelect={vi.fn()} onCommand={vi.fn()} scope={project} terminalCounts={terminalCountsOf(archived)} />);
    expect(screen.queryByText(/No requirements yet/)).toBeNull();
    cleanup();
    render(<BoardView groups={[]} scope={project} onOpen={vi.fn()} onCommand={vi.fn()} terminalCounts={terminalCountsOf(archived)} />);
    expect(screen.queryByTestId("board-empty")).toBeNull();
  });
});

describe("App on the open read (#646e §3 items 1, 3, 4)", () => {
  let panel: FakePanel;
  const history = (): string[] => panel.requests.filter((request) => request.startsWith("GET /api/control/group-history"));
  beforeEach(() => {
    panel = installFakePanel();
    const x1 = groupSummary("x1", ALPHA, { ...done, archived: true });
    panel.summary = { ...panel.summary, groups: [groupSummary("o1", ALPHA), x1] };
    panel.groupViews = { o1: planGroupView(groupSummary("o1", ALPHA)), x1: planGroupView(x1) };
  });

  // #716: the one project in view (alpha) is the history's scope.
  const historyPageUrl = `/api/control/group-history?kind=terminal&surface=tasks&repoId=${ALPHA}&limit=100`;
  const firstHistoryPage: GroupHistoryV1 = {
    schema: "orca-control-group-history-v1", epoch: "epoch-a", changeSeq: 1, resetRequired: false,
    groups: [groupSummary("x1", ALPHA, { ...done, archived: true })], unreadable: [], nextCursor: "next-page",
  };
  const loginRequired = { error: { code: "login-required", message: "log in to this panel", commandRevision: null, evidenceIds: [], retryable: false } };

  function holdFirstHistoryJson(status: number): { decoding: Promise<void>; release: (body: unknown) => void } {
    let beganDecoding!: () => void;
    let release!: (body: unknown) => void;
    const decoding = new Promise<void>((resolve) => { beganDecoding = resolve; });
    const body = new Promise<unknown>((resolve) => { release = resolve; });
    const response = new Response(null, { status });
    vi.spyOn(response, "json").mockImplementation(() => { beganDecoding(); return body; });
    const base = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input) === "/api/auth/me") {
        return Response.json({ user: { id: "u1", name: "amy", roles: ["member"], mustChangePassword: false },
          expiresAt: Date.now() + 14 * 86_400_000, sessionDays: 15 });
      }
      if (String(input) === historyPageUrl && history().length === 0) {
        panel.requests.push(`GET ${historyPageUrl}`);
        return response;
      }
      return base(input, init);
    };
    return { decoding, release };
  }

  it.each([
    { status: 401, body: loginRequired },
    { status: 200, body: firstHistoryPage },
  ])("ignores a retired history $status decoded after the same user logs in again", async ({ status, body }) => {
    const held = holdFirstHistoryJson(status);
    window.location.hash = "#tasks";
    render(<AuthGate><App scopedTasksHistory={false} /></AuthGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    await held.decoding;

    fireEvent.click(screen.getByRole("button", { name: /log out/i }));
    await screen.findByRole("form", { name: /log in/i });
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "amy" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: /log in/i }));
    await screen.findByRole("button", { name: /^x1 · / });
    const replacementRequests = history();

    await act(async () => { held.release(body); });
    expect(screen.queryByRole("form", { name: /log in/i })).toBeNull();
    expect(history()).toEqual(replacementRequests);
  });

  it("ends the current session when its history body decodes a login-required 401", async () => {
    const held = holdFirstHistoryJson(401);
    window.location.hash = "#tasks";
    render(<AuthGate><App scopedTasksHistory={false} /></AuthGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    await held.decoding;
    await act(async () => { held.release(loginRequired); });
    expect(await screen.findByRole("form", { name: /log in/i })).toBeTruthy();
  });

  it("continues history after closing Archived in the same App and epoch", async () => {
    const held = holdFirstHistoryJson(200);
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    await held.decoding;
    fireEvent.click(screen.getByRole("button", { name: /^All\b/ }));
    await act(async () => { held.release(firstHistoryPage); });
    expect(history()).toEqual([`GET ${historyPageUrl}`, `GET ${historyPageUrl}&cursor=next-page`]);
  });

  it("drops an old epoch's history network failure while the surface is closed", async () => {
    const base = globalThis.fetch;
    let rejectOldPage!: (error: Error) => void;
    const oldPage = new Promise<Response>((_, reject) => { rejectOldPage = reject; });
    globalThis.fetch = async (input, init) => {
      if (String(input) === historyPageUrl && history().length === 0) {
        panel.requests.push(`GET ${historyPageUrl}`);
        return oldPage;
      }
      return base(input, init);
    };
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    await waitFor(() => expect(history()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /^All\b/ }));

    panel.summary = { ...panel.summary, epoch: "epoch-b", groups: [groupSummary("o2", ALPHA), groupSummary("x2", ALPHA, { ...done, archived: true })] };
    panel.recovery = { ...panel.recovery, epoch: "epoch-b" };
    document.dispatchEvent(new Event("visibilitychange"));
    await screen.findByRole("button", { name: /^o2 · / });

    await act(async () => { rejectOldPage(new Error("retired history network failure")); });
    expect(screen.queryByText(/http-unreachable/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
    expect(await screen.findByRole("button", { name: /^x2 · / })).toBeTruthy();
  });

  // mutant "always wanted": terminalWanted ignores the surfaces -> history is read on the All chip -> red
  it("polls /open-groups, never /summary, and walks the history only while the Archived chip is chosen", async () => {
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    const nav = await screen.findByRole("navigation", { name: "Control groups" });
    await within(nav).findByRole("button", { name: /^o1 · / });
    expect(panel.requests.some((request) => request.startsWith("GET /api/control/summary"))).toBe(false);
    expect(screen.getByRole("button", { name: "Archived (1)" })).toBeTruthy();
    expect(history()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Archived (1)" }));
    expect(await within(nav).findByRole("button", { name: /^x1 · / })).toBeTruthy();
    expect(history()).toHaveLength(1);
  });

  // mutant "no by-id loader": the render-time lookups are not read by id -> the blocker names no repository -> red
  it("a recovery blocker and a prerequisite that are terminal resolve by their by-id read", async () => {
    const o1 = groupSummary("o1", ALPHA, { dependsOn: ["x1"] });
    panel.summary = { ...panel.summary, groups: [o1, groupSummary("x1", ALPHA, { ...done, archived: true })] };
    panel.groupViews = { ...panel.groupViews, o1: planGroupView(o1) };
    panel.recovery = { ...panel.recovery, blockers: [{ scope: "group", groupId: "x1", runId: null, code: "cleanup-pending", evidenceIds: [] }] };
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    const recovery = await screen.findByRole("region", { name: "Recovery" });
    await waitFor(() => expect(within(recovery).getByText(/x1 · Alpha/)).toBeTruthy());
    fireEvent.click(await within(screen.getByRole("navigation", { name: "Control groups" })).findByRole("button", { name: /^o1 · / }));
    expect((await screen.findByTestId("dependency-state-x1", {}, { timeout: 3_000 })).textContent).toBe("Archived");
    expect(panel.requests.filter((request) => request === "GET /api/control/groups/x1")).toHaveLength(1);
  });

  // mutant "no by-id fallback in resolveUncertain": the archived group is skipped -> its view is never read -> red
  it("a lost archive-group answer resolves through the by-id read", async () => {
    window.sessionStorage.setItem("orca.control.uncertain", JSON.stringify([{ groupId: "x1", commandId: "lost-archive", verb: "archive-group", payload: {} }]));
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/control/groups/x1/commands/lost-archive"
      ? new Response(JSON.stringify({ schema: "orca-command-lookup-v1", originalStatus: 200, body: { schema: "orca-command-success-v1", commandId: "lost-archive", commandRevision: 7, projectionSeq: 5 } }), { status: 200, headers: { "content-type": "application/json" } })
      : base(input, init)) as typeof fetch;
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem("orca.control.uncertain") ?? "[]")).toEqual([]));
    await waitFor(() => expect(panel.requests).toContain("GET /api/control/groups/x1"));
  });

  // a card on a terminal surface: the owner comes from the terminal map (sendGroupCardAction, sendControl's owner)
  it("unarchives a card of the Archived chip, its owner read from the terminal map", async () => {
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    const nav = screen.getByRole("navigation", { name: "Control groups" });
    const card = await within(nav).findByRole("button", { name: /^x1 · / });
    fireEvent.contextMenu(card);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unarchive" }));
    await waitFor(() => expect(panel.posts.map((post) => post.url)).toEqual(["/api/control/groups/x1/unarchive"]));
    // Review 6 -- mutant "groupSummaryOf skips the terminal map": the owner is then read by id first -> two reads -> red.
    const beforePost = panel.requests.slice(0, panel.requests.indexOf("POST /api/control/groups/x1/unarchive"));
    expect(beforePost.filter((request) => request === "GET /api/control/groups/x1")).toEqual(["GET /api/control/groups/x1"]);
    await act(async () => { await Promise.resolve(); });
  });

  // review 1 -- mutant "any failure is a miss": the 503 is remembered for the epoch -> never read again -> red
  it("a by-id read that failed with a 503 is read again on a later tick and resolves", async () => {
    panel.recovery = { ...panel.recovery, blockers: [{ scope: "group", groupId: "x1", runId: null, code: "cleanup-pending", evidenceIds: [] }] };
    const base = globalThis.fetch;
    let refused = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((url === "/api/control/groups/x1" || url === "/api/control/groups/x1/requirement") && refused < 2) {
        refused++; panel.requests.push(`GET ${url}`);
        return new Response(JSON.stringify({ error: { code: "panel-busy", message: "busy", commandRevision: null, evidenceIds: [], retryable: true } }), { status: 503, headers: { "content-type": "application/json" } });
      }
      return base(input, init);
    }) as typeof fetch;
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    const recovery = await screen.findByRole("region", { name: "Recovery" });
    await waitFor(() => expect(within(recovery).getByText(/x1 · Alpha/)).toBeTruthy(), { timeout: 5_000 });
    expect(refused).toBe(2);
  }, 10_000);

  // review 2 -- mutant "no by-id read for a departed id": the group that just turned archived is not loaded -> red
  it("a group that leaves the open set while Archived is shown joins it by id, without walking from page 1 again", async () => {
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    const nav = screen.getByRole("navigation", { name: "Control groups" });
    await within(nav).findByRole("button", { name: /^x1 · / });
    const o1 = groupSummary("o1", ALPHA, { ...done, archived: true });
    panel.summary = { ...panel.summary, changeSeq: 2, groups: [o1, groupSummary("x1", ALPHA, { ...done, archived: true })] };
    panel.groupViews = { ...panel.groupViews, o1: planGroupView(o1) };
    expect(await within(nav).findByRole("button", { name: /^o1 · / }, { timeout: 5_000 })).toBeTruthy();
    expect(history()).toHaveLength(1);
  }, 10_000);

  // review 4 -- mutant "a failed walk is not retried": the walk stops at the 503 -> x1 never listed -> red
  it("a history walk that failed is tried again on a later tick, and the failure is said", async () => {
    const base = globalThis.fetch;
    let refused = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/control/group-history") && refused === 0) {
        refused++;
        return new Response(JSON.stringify({ error: { code: "panel-busy", message: "busy", commandRevision: null, evidenceIds: [], retryable: true } }), { status: 503, headers: { "content-type": "application/json" } });
      }
      return base(input, init);
    }) as typeof fetch;
    window.location.hash = "#tasks";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
    expect(await screen.findByText(/panel-busy/)).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Control groups" });
    expect(await within(nav).findByRole("button", { name: /^x1 · / }, { timeout: 5_000 })).toBeTruthy();
  }, 10_000);

  // #716 -- mutant "unscoped walk": fetchGroupHistory drops repoId (or App passes null) -> the Board's walk reads beta's
  // history too (an unscoped request) -> red
  it("the Board's Show archived walks only the project in view; All projects walks every project", async () => {
    const y1 = groupSummary("y1", BETA, { ...done, archived: true });
    panel.summary = { ...panel.summary, groups: [...panel.summary.groups, y1] };
    panel.groupViews = { ...panel.groupViews, y1: planGroupView(y1) };
    window.location.hash = "#board";
    render(<App />);
    const board = within(await screen.findByRole("region", { name: "Board" }));
    fireEvent.click(board.getByRole("checkbox", { name: "Show closed and archived" }));
    expect(await screen.findByTestId("board-card-x1")).toBeTruthy();
    expect(history().length).toBeGreaterThan(0);
    expect(history().every((request) => request.includes(`repoId=${ALPHA}`))).toBe(true);
    expect(screen.queryByTestId("board-card-y1")).toBeNull();
    const scoped = history().length;
    await pickOption(screen.getByRole("combobox", { name: "Project" }), "All projects");
    expect(await screen.findByTestId("board-card-y1")).toBeTruthy();
    expect(history().slice(scoped).every((request) => !request.includes("repoId="))).toBe(true);
  });

  // #716 -- mutant "unscoped walk" as above, on the requirements' Archived part -> red
  it("the requirements' Archived part walks only the project in view", async () => {
    window.location.hash = "#requirements";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Archived \(\d+\)$/ }));
    await waitFor(() => expect(history().length).toBeGreaterThan(0));
    expect(history().every((request) => request.includes("surface=requirements") && request.includes(`repoId=${ALPHA}`))).toBe(true);
  });

  // review 5 -- mutant "always surface=tasks": the requirements' part walks every terminal group -> red
  it("the requirements' Archived part walks requirement groups only", async () => {
    window.location.hash = "#requirements";
    render(<App scopedTasksHistory={false} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Archived \(\d+\)$/ }));
    await waitFor(() => expect(history().length).toBeGreaterThan(0));
    expect(history().every((request) => request.includes("surface=requirements"))).toBe(true);
  });
});
