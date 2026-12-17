// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { App } from "../src/App.js";
import { requirementView } from "./fixtures/requirement.js";
import { ALPHA, groupSummary, installFakePanel, planGroupView } from "./fixtures/twoProjects.js";

afterEach(() => { cleanup(); window.sessionStorage.clear(); window.localStorage.clear(); window.location.hash = ""; });

it("starts only the selected project's archived walk and keeps going through an empty page", async () => {
  const panel = installFakePanel();
  panel.summary = { ...panel.summary, groups: [groupSummary("old", ALPHA, { archived: true, state: "archived" })] };
  const path = `/api/control/task-history?kind=archived&repoId=${ALPHA}&limit=100`;
  const requested: string[] = [];
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("/api/control/task-history")) return base(input, init);
    requested.push(url);
    const first = url === path;
    return Response.json({ schema: "orca-control-task-history-v1", epoch: "epoch-a", generation: 0, changeSeq: 1,
      kind: "archived", repoId: ALPHA, resetRequired: false, nextCursor: first ? "tail" : null, unreadable: [],
      cards: first ? [] : [{ groupId: "late", storedState: "done", repoId: ALPHA, kind: "archived", goal: "the late card",
        branch: "orca/late", updatedAt: null, stopMode: null, stopState: null, recoveryBlockerCount: 0, needsYou: false }] });
  };
  window.location.hash = "#tasks";
  render(<App />);
  const chip = await screen.findByRole("button", { name: "Archived (1)" });
  expect(requested).toEqual([]);
  fireEvent.click(chip);
  expect(await screen.findByRole("button", { name: /^late · / })).toBeTruthy();
  expect(requested).toEqual([path, `${path}&cursor=tail`]);
  expect(panel.requests.some(r => r.includes("/api/control/group-history"))).toBe(false);
});

it("a closed history opening retires before a held page can resume", async () => {
  const panel = installFakePanel();
  panel.summary = { ...panel.summary, groups: [groupSummary("old", ALPHA, { archived: true, state: "archived" })] };
  let release!: (value: unknown) => void;
  const body = new Promise<unknown>(resolve => { release = resolve; });
  const base = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("/api/control/task-history")) return base(input, init);
    requests.push(url);
    return { ok: true, status: 200, json: () => body } as Response;
  };
  window.location.hash = "#tasks";
  render(<App scopedTasksHistory />);
  fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: /^All \(\d+\)$/ }));
  await act(async () => release({ schema: "orca-control-task-history-v1", epoch: "epoch-a", generation: 0, changeSeq: 1,
    kind: "archived", repoId: ALPHA, resetRequired: false, nextCursor: "must-not-follow", unreadable: [], cards: [] }));
  expect(requests).toHaveLength(1);
});


it("checks a narrow card's fresh owner once and reconciles the successful command by ID", async () => {
  const panel = installFakePanel();
  const group = groupSummary("arch", ALPHA, { archived: true, state: "archived", commandRevision: 7 });
  panel.summary = { ...panel.summary, groups: [group] };
  panel.groupViews = { arch: planGroupView(group) };
  const base = globalThis.fetch;
  const reads: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("/api/control/task-history")) return base(input, init);
    reads.push(url);
    return Response.json({ schema: "orca-control-task-history-v1", epoch: "epoch-a", generation: 0, changeSeq: 1,
      kind: "archived", repoId: ALPHA, resetRequired: false, nextCursor: null, unreadable: [],
      cards: url.includes("ids=") ? [] : [{ groupId: "arch", storedState: "done", repoId: ALPHA, kind: "archived", goal: "the archived card",
        branch: "orca/arch", updatedAt: null, stopMode: null, stopState: null, recoveryBlockerCount: 0, needsYou: false }] });
  };
  window.location.hash = "#tasks";
  render(<App scopedTasksHistory />);
  fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
  fireEvent.contextMenu(await screen.findByRole("button", { name: /^arch · / }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Unarchive" }));
  await waitFor(() => expect(panel.posts).toHaveLength(1));
  expect(panel.posts[0]).toMatchObject({ url: "/api/control/groups/arch/unarchive", body: { expectedRevision: 7 } });
  const beforePost = panel.requests.slice(0, panel.requests.indexOf("POST /api/control/groups/arch/unarchive"));
  expect(beforePost.filter(request => request === "GET /api/control/groups/arch")).toHaveLength(1);
  await waitFor(() => expect(reads.some(url => url.endsWith("&ids=arch"))).toBe(true));
  expect(screen.queryByRole("button", { name: /^arch · / })).toBeNull();
});


it("a second poll does not supersede a slow first recovery response", async () => {
  installFakePanel();
  const base = globalThis.fetch;
  let released!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { released = resolve; });
  let recoveries = 0, openReads = 0;
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith("/api/control/open-groups")) openReads++;
    if (String(input) !== "/api/control/recovery") return base(input, init);
    recoveries++;
    return first;
  };
  window.location.hash = "#tasks";
  render(<App scopedTasksHistory />);
  await waitFor(() => expect(recoveries).toBeGreaterThan(0));
  expect(openReads).toBe(1);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(openReads).toBe(1);
  await act(async () => released(Response.json({ schema: "orca-control-recovery-v1", epoch: "epoch-a", dispatchBlocked: false, blockers: [] })));
  expect(await screen.findByRole("navigation", { name: "Control groups" })).toBeTruthy();
});


it("opens the same archived requirement when the canonical group read says it is not split", async () => {
  const panel = installFakePanel();
  const card = groupSummary("archived-idea", ALPHA, { archived: true, state: "archived", storedState: "draft" });
  const idea = requirementView("awaiting-answers");
  panel.summary = { ...panel.summary, groups: [card] };
  panel.requirementViews[card.groupId] = { ...idea, epoch: panel.summary.epoch,
    summary: { ...idea.summary, groupId: card.groupId, repoId: ALPHA, archived: true, state: "archived", storedState: "clarifying" },
    requirement: { ...idea.requirement, repoId: ALPHA } };
  const base = globalThis.fetch;
  globalThis.fetch = async (input, init) => String(input) === "/api/control/groups/archived-idea"
    ? Response.json({ error: { code: "requirement-not-split" } }, { status: 422 }) : base(input, init);
  window.location.hash = "#tasks";
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Archived (1)" }));
  fireEvent.click(await screen.findByRole("button", { name: /^archived-idea · / }));
  expect(await screen.findByRole("article", { name: "markdown-export" })).toBeTruthy();
  expect(window.location.hash).toBe("#requirements/archived-idea");
});


it("an old close receipt does not cancel a newer archived detail read", async () => {
  const panel = installFakePanel();
  const a = groupSummary("a", ALPHA, { state: "archived", storedState: "done", archived: true });
  const b = groupSummary("b", ALPHA, { state: "archived", storedState: "done", archived: true });
  panel.summary = { ...panel.summary, groups: [a, b] };
  panel.groupViews = { a: planGroupView(a), b: planGroupView(b) };
  let completeClose!: (reply: Response) => void;
  panel.onPost = () => new Promise(resolve => { completeClose = resolve; });
  const base = globalThis.fetch;
  let completeB!: (reply: Response) => void;
  globalThis.fetch = (input, init) => String(input) === "/api/control/groups/b"
    ? new Promise(resolve => { completeB = resolve; }) : base(input, init);
  window.location.hash = "#tasks";
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Archived (2)" }));
  const first = await screen.findByRole("button", { name: /^a · / });
  fireEvent.click(first);
  await screen.findByRole("region", { name: "Control group a" });
  fireEvent.contextMenu(first);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Close group" }));
  await waitFor(() => expect(panel.posts[0]?.url).toBe("/api/control/groups/a/close"));
  fireEvent.click(screen.getByRole("button", { name: /^b · / }));
  await waitFor(() => expect(completeB).toBeDefined());
  await act(async () => completeClose(Response.json({ schema: "orca-command-success-v1", commandRevision: 7 })));
  await act(async () => completeB(Response.json(panel.groupViews.b)));
  expect(await screen.findByRole("region", { name: "Control group b" })).toBeTruthy();
  expect(window.location.hash).toBe("#tasks/b");
});

it("a pending ordinary detail read can finish after leaving and returning to Tasks", async () => {
  const panel = installFakePanel();
  const group = groupSummary("retained", ALPHA);
  panel.summary = { ...panel.summary, groups: [group] };
  const base = globalThis.fetch;
  let resolve!: (reply: Response) => void, reads = 0;
  const pending = new Promise<Response>(done => { resolve = done; });
  globalThis.fetch = (input, init) => String(input) === "/api/control/groups/retained"
    ? (reads++, pending) : base(input, init);
  window.location.hash = "#tasks";
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^retained · / }));
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(screen.getByRole("link", { name: "Board" }));
  await screen.findByRole("heading", { name: "Board" });
  fireEvent.click(screen.getByRole("link", { name: "Task control" }));
  await screen.findByRole("navigation", { name: "Control groups" });
  await act(async () => resolve(Response.json(planGroupView(group))));
  expect(await screen.findByRole("region", { name: "Control group retained" })).toBeTruthy();
});
