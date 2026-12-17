import { expect, it } from "vitest";
import { STALE_CONTROL_READ } from "../src/controlApi.js";
import * as model from "../src/taskHistory.js";
import type { TaskHistoryCard, TaskHistoryRead, TaskHistoryV1 } from "../../src/contracts/taskHistoryProtocol.js";

const scope = { kind: "archived", repoId: "repo-a" } as const;
const source = { epoch: "epoch-a", generation: 1, changeSeq: 9 };
const card = (groupId: string): TaskHistoryCard => ({ ...scope, groupId, storedState: "done", goal: groupId, branch: `orca/${groupId}`,
  updatedAt: null, stopMode: null, stopState: null, needsYou: false, recoveryBlockerCount: 0 });
const reply = (cards: string[], partial: Partial<TaskHistoryV1> = {}): TaskHistoryV1 => ({ ...scope, ...source,
  schema: "orca-control-task-history-v1", resetRequired: false, cards: cards.map(card), unreadable: [], nextCursor: null, ...partial });
const settled = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function setup(openIds: readonly string[] = []) {
  const pending: { read: TaskHistoryRead; current: () => boolean; signal: AbortSignal | undefined;
    finish: (value: TaskHistoryV1 | typeof STALE_CONTROL_READ) => void; fail: (error: Error) => void }[] = [];
  const opening = new model.TaskHistoryOpening(scope, source, () => {}, (read, current, signal) =>
    new Promise((finish, fail) => pending.push({ read, current, signal, finish, fail })),
  () => true, id => openIds.includes(id));
  opening.retry();
  const ids = () => opening.snapshot().cards.map(row => row.groupId);
  const changes = (changeSeq: number, openIds: string[], nonOpenIds: string[]) => opening.observe({ ...source, changeSeq, reset: false, openIds, nonOpenIds });
  return { opening, pending, ids, changes };
}

it("continues an empty sparse page and later finds its tail without another gesture", async () => {
  const { opening, pending, ids } = setup();
  pending[0]!.finish(reply([], { nextCursor: "page-2" }));
  await settled();
  expect(pending[1]!.read).toEqual({ ...scope, cursor: "page-2" });
  expect(opening.snapshot().exhausted).toBe(false);
  pending[1]!.finish(reply(["z"]));
  await settled();
  expect(ids()).toEqual(["z"]);
  expect(opening.snapshot().exhausted).toBe(true);
});

it("keeps a changed ID masked from an old page after exact omission", async () => {
  const { pending, ids, changes } = setup();
  changes(10, [], ["a", "b"]);
  expect(pending[1]!.read).toEqual({ ...scope, ids: ["a", "b"] });
  pending[1]!.finish(reply(["b"], { changeSeq: 10 }));
  await settled();
  pending[0]!.finish(reply(["a", "z"]));
  await settled();
  expect(ids()).toEqual(["b", "z"]);
});

it("invalidates only the changed ID's ticket and finds a newer card behind the cursor", async () => {
  const { pending, ids, changes } = setup();
  pending[0]!.finish(reply(["q"], { nextCursor: "after-q" }));
  await settled();
  changes(10, [], ["a", "b"]);
  changes(11, [], ["a"]);
  pending[2]!.finish(reply(["a", "b"], { changeSeq: 10 }));
  await settled();
  expect(ids()).toEqual(["b", "q"]);
  expect(pending[3]!.read).toEqual({ ...scope, ids: ["a"] });
  pending[3]!.finish(reply(["a"], { changeSeq: 11 }));
  pending[1]!.finish(reply(["z"], { changeSeq: 10 }));
  await settled();
  expect(ids()).toEqual(["a", "b", "q", "z"]);
});

it("bounds exact batches and suppresses an exact result when open membership wins", async () => {
  const { pending, ids, changes } = setup();
  const names = Array.from({ length: 33 }, (_, i) => `x${i}`);
  changes(10, [], names);
  expect(pending[1]!.read).toEqual({ ...scope, ids: names.slice(0, 32) });
  changes(11, ["x0"], []);
  expect(pending).toHaveLength(2);
  pending[1]!.finish(reply(["x0"], { changeSeq: 10 }));
  await settled();
  expect(ids()).toEqual([]);
  expect(pending[2]!.read).toEqual({ ...scope, ids: ["x32"] });
});

it("resumes the accepted page after a failure and cannot restart after retirement", async () => {
  const { opening, pending, ids } = setup();
  pending[0]!.finish(reply(["q"], { nextCursor: "after-q" }));
  await settled();
  pending[1]!.fail(new Error("offline"));
  await settled();
  expect(ids()).toEqual(["q"]);
  expect(opening.snapshot().pageError).not.toBeNull();
  opening.retry();
  expect(pending[2]!.read).toEqual({ ...scope, cursor: "after-q" });
  opening.retire();
  expect(pending[2]!.current()).toBe(false);
  expect(pending[2]!.signal?.aborted).toBe(true);
  pending[2]!.finish(reply(["z"], { nextCursor: "unused" }));
  await settled();
  opening.retry();
  expect(pending).toHaveLength(3);
  expect(ids()).toEqual(["q"]);
});


it("does not show a card or diagnostic for an ID still in the latest open snapshot", async () => {
  const open = ["a"];
  const { opening, pending, ids, changes } = setup(open);
  pending[0]!.finish(reply(["a"]));
  await settled();
  expect(ids()).toEqual([]);
  opening.localChange("a");
  pending[1]!.finish(reply(["a"]));
  await settled();
  expect(ids()).toEqual([]);
  open.pop();
  changes(10, [], ["a"]);
  pending[2]!.finish(reply(["a"], { changeSeq: 10 }));
  await settled();
  expect(ids()).toEqual(["a"]);
});
