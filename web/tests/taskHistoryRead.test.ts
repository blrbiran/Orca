import { afterEach, expect, it, vi } from "vitest";
import { onLoginRequired } from "../src/api.js";
import * as api from "../src/controlApi.js";

const scope = { kind: "archived", repoId: "repo-a" } as const;
const card = { groupId: "a", ...scope, storedState: "done", goal: "keep the exact card", branch: "orca/a",
  updatedAt: null, stopMode: null, stopState: null, recoveryBlockerCount: 0, needsYou: false };
const diagnostic = { groupId: "a", ...scope, reason: "snapshot missing", requirement: false };
const reply = { schema: "orca-control-task-history-v1", epoch: "epoch-a", generation: 1, changeSeq: 9,
  ...scope, resetRequired: false, cards: [card], unreadable: [], nextCursor: null };

afterEach(() => vi.unstubAllGlobals());

it("asks only for a terminal category and project, and exact reads do not page", async () => {
  const get = vi.fn(async (_path: string) => Response.json(reply));
  vi.stubGlobal("fetch", get);
  expect(await api.fetchTaskHistory({ ...scope, cursor: null }, () => true)).toEqual(reply);
  expect(await api.fetchTaskHistory({ ...scope, ids: ["a", "b"] }, () => true)).toEqual(reply);
  expect(get.mock.calls.map(([path]) => path)).toEqual([
    "/api/control/task-history?kind=archived&repoId=repo-a&limit=100",
    "/api/control/task-history?kind=archived&repoId=repo-a&ids=a%2Cb",
  ]);
});

it.each([
  ["different category", { kind: "closed", cards: [{ ...card, kind: "closed" }] }],
  ["different project", { repoId: "repo-b", cards: [{ ...card, repoId: "repo-b" }] }],
  ["card from a foreign project", { cards: [{ ...card, repoId: "repo-b" }] }],
  ["duplicate verdict", { unreadable: [diagnostic] }],
  ["unasked exact ID", { cards: [{ ...card, groupId: "c" }] }],
  ["exact continuation", { nextCursor: "page-2" }],
  ["exact reset", { resetRequired: true, cards: [] }],
  ["invalid card state", { cards: [{ ...card, storedState: "archived" }] }],
])("does not supply an absence verdict for %s", async (_name, change) => {
  vi.stubGlobal("fetch", async () => Response.json({ ...reply, ...change }));
  await expect(api.fetchTaskHistory({ ...scope, ids: ["a", "b"] }, () => true))
    .rejects.toMatchObject({ refusal: { code: "task-history-response-invalid" } });
});

it("refuses a reset that also names a card, and accepts a clean reset", async () => {
  const emptyReset = { ...reply, cards: [], resetRequired: true };
  const get = vi.fn().mockImplementationOnce(async () => Response.json({ ...reply, resetRequired: true }))
    .mockImplementationOnce(async () => Response.json(emptyReset));
  vi.stubGlobal("fetch", get);
  await expect(api.fetchTaskHistory({ ...scope, cursor: "previous" }, () => true))
    .rejects.toMatchObject({ refusal: { code: "task-history-response-invalid" } });
  await expect(api.fetchTaskHistory({ ...scope, cursor: "previous" }, () => true)).resolves.toEqual(emptyReset);
});

it("retires a response during JSON decoding before it can notify auth; a current 401 notifies", async () => {
  let start!: () => void, release!: (body: unknown) => void;
  const began = new Promise<void>((resolve) => { start = resolve; });
  const held = new Promise<unknown>((resolve) => { release = resolve; });
  const body = { error: { code: "login-required", message: "login required" } };
  const response = new Response(null, { status: 401 });
  vi.spyOn(response, "json").mockImplementation(() => { start(); return held; });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response).mockImplementation(async () => Response.json(body, { status: 401 })));
  const notified = vi.fn(), unsubscribe = onLoginRequired(notified);
  try {
    let current = true;
    const old = api.fetchTaskHistory({ ...scope, cursor: null }, () => current);
    await began;
    current = false;
    release(body);
    expect(await old).toBe(api.STALE_CONTROL_READ);
    expect(notified).not.toHaveBeenCalled();
    await expect(api.fetchTaskHistory({ ...scope, cursor: null }, () => true)).rejects
      .toMatchObject({ refusal: { code: "login-required" } });
    expect(notified).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});
