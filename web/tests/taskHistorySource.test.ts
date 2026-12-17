import { expect, it } from "vitest";
import type { OpenGroupsV1 } from "../src/controlTypes.js";
import { initialControlState, reduceControlState } from "../src/controlState.js";

const page = (seq: number, before: number | null, removedGroupIds: string[]): OpenGroupsV1 => ({
  schema: "orca-control-open-groups-v1", epoch: "epoch-a", changeSeq: seq, resetRequired: before === null,
  dispatchBlocked: false, groups: [], removedGroupIds, generation: 0,
  since: before === null ? null : { generation: 0, changeSeq: before },
});

it("delivers both accepted terminal-only updates to a single render, and deletes only the acknowledged prefix", () => {
  const owner = {};
  const start = reduceControlState(initialControlState(), { type: "open-summary", value: page(10, null, []) });
  const first = reduceControlState(start, { type: "open-summary", value: page(11, 10, ["x"]), historyOwner: owner });
  const ignored = reduceControlState(first, { type: "open-summary", value: page(12, 7, ["unaccepted"]), historyOwner: owner });
  const second = reduceControlState(ignored, { type: "open-summary", value: page(12, 11, ["y"]), historyOwner: owner });
  expect(second.acceptedHistory?.map(({ change }) => change.nonOpenIds)).toEqual([["x"], ["y"]]);
  expect(second.acceptedHistory?.every(entry => entry.owner === owner)).toBe(true);
  expect(second.departed).toBeUndefined();
  const consumed = reduceControlState(second, { type: "history-consumed", through: first.acceptedHistory![0]! });
  expect(consumed.acceptedHistory?.map(({ change }) => change.nonOpenIds)).toEqual([["y"]]);
});

it("does not schedule another history read on a same-checkpoint refresh", () => {
  const start = reduceControlState(initialControlState(), { type: "open-summary", value: page(10, null, []) });
  const unchanged = reduceControlState(start, { type: "open-summary", value: page(10, 10, []), historyOwner: {} });
  expect(unchanged.acceptedHistory).toBeUndefined();
});
