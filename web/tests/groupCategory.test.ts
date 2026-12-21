import { describe, expect, it } from "vitest";
import { boardColumn, GROUP_FILTER_KEY, groupCategory, matchesGroupFilter, needsAttention, readGroupFilter, writeGroupFilter } from "../src/groupCategory.js";
import type { GroupSummaryV1 } from "../src/controlTypes.js";

const zero = { idle: 0, running: 0, waiting: 0, blocked: 0, done: 0 };
const g = (over: Partial<GroupSummaryV1> = {}): GroupSummaryV1 => ({
  groupId: "g", repoId: "orca", state: "ready", commandRevision: 1, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false,
  recoveryBlockerCount: 0, completion: { done: 0, total: 2 }, counts: { ...zero, idle: 2 }, ...over,
});

/** Issue-fixes spec §6.4: a group's list category, first match wins: archived, attention, done, running, not started. */
describe("groupCategory (spec §6.4)", () => {
  it("1: archived", () => expect(groupCategory(g({ archived: true }))).toBe("archived"));
  // #668: the server's needs-you rule (src/panel/controlOverview.ts, tested by tests/commands/groupProblemSingleSource.test.ts
  // and tests/panel/controlWorkHealth.test.ts) is the only one; the Web reads its flag and re-derives nothing.
  it("2: needs attention exactly when the server says so, whatever the summary's other facts", () => {
    expect(groupCategory(g({ needsYou: true }))).toBe("attention");
    for (const over of [
      { counts: { ...zero, blocked: 1, idle: 1 } }, { recoveryBlockerCount: 1 }, { claimBlocked: true }, { state: "blocked" as const },
      { stopMode: "handoff" as const, stopState: "handoff-pending" as const },
    ]) {
      expect(needsAttention(g({ ...over, needsYou: false })), JSON.stringify(over)).toBe(false);
      expect(needsAttention(g(over)), `no flag: ${JSON.stringify(over)}`).toBe(false);
    }
  });
  it("3: done when every task is done", () => expect(groupCategory(g({ completion: { done: 2, total: 2 }, counts: { ...zero, done: 2 } }))).toBe("done"));
  it("keeps system drafts out of the confirmation column and files a settled draft under Done", () => {
    const draft = g({ state: "draft", systemDebug: { source: { kind: "criteria-review", groupId: "source", taskId: "a", runId: "r" }, stackOn: null, settled: null } });
    expect(boardColumn(draft)).toBe("queued");
    expect(boardColumn(g({ state: "draft" }))).toBe("awaiting-confirmation");
    expect(groupCategory({ ...draft, state: "done", storedState: "draft" })).toBe("done");
  });
  it("4: running when a task runs or waits, or the group runs or is in review", () => {
    expect(groupCategory(g({ counts: { ...zero, running: 1, idle: 1 } }))).toBe("running");
    expect(groupCategory(g({ counts: { ...zero, waiting: 1, idle: 1 } }))).toBe("running");
    expect(groupCategory(g({ state: "running" }))).toBe("running");
    expect(groupCategory(g({ state: "review" }))).toBe("running");
  });
  // #370 review 2 (M-d1): a ready group just started -- its start wake queued, every task still idle -- as the summary sends
  // it; the list and the board agree it is under way.
  it("4b: a ready group with a claim queued and no task moving is running, in the list and on the board alike", () => {
    const started = g({ executionPending: true, orchestration: { mode: "run", state: "started", waitingFor: [], refusal: null } });
    // mutation: drop the executionPending clause from groupCategory -> not-started, red here
    expect(groupCategory(started)).toBe("running");
    expect(boardColumn(started)).toBe("running");
  });
  it("5: otherwise not started (including a group with no plan tasks)", () => {
    expect(groupCategory(g())).toBe("not-started");
    expect(groupCategory(g({ completion: { done: 0, total: 0 }, counts: zero }))).toBe("not-started");
  });
  it("an older server's summary without counts, completion or stopState is not started, and does not throw", () => {
    const old = g();
    delete old.counts; delete old.completion; delete (old as { stopState?: unknown }).stopState;
    expect(groupCategory(old)).toBe("not-started");
  });
  it("takes the first match: archived beats attention, attention beats done, done beats running", () => {
    expect(groupCategory(g({ archived: true, needsYou: true }))).toBe("archived");
    expect(groupCategory(g({ needsYou: true, completion: { done: 2, total: 2 } }))).toBe("attention");
    expect(groupCategory(g({ state: "review", completion: { done: 2, total: 2 } }))).toBe("done");
    expect(needsAttention(g({ archived: true, needsYou: true }))).toBe(true);
  });
  it("All excludes archived; every other filter is its own category", () => {
    expect(matchesGroupFilter(g({ archived: true }), "all")).toBe(false);
    expect(matchesGroupFilter(g(), "all")).toBe(true);
    expect(matchesGroupFilter(g({ archived: true }), "archived")).toBe(true);
    expect(matchesGroupFilter(g(), "done")).toBe(false);
  });
});

describe("the remembered filter (spec §6.4: per viewer, storage may be missing or throw)", () => {
  const memory = (): Pick<Storage, "getItem" | "setItem"> => {
    const values = new Map<string, string>();
    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } };
  };
  const throwing: Pick<Storage, "getItem" | "setItem"> = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };

  it("reads back what was written, under its own key", () => {
    const storage = memory();
    writeGroupFilter(storage, "done");
    expect(storage.getItem(GROUP_FILTER_KEY)).toBe("done");
    expect(readGroupFilter(storage)).toBe("done");
  });
  it("answers All for nothing stored, an unknown value, missing storage and throwing storage", () => {
    const storage = memory();
    expect(readGroupFilter(storage)).toBe("all");
    storage.setItem(GROUP_FILTER_KEY, "everything");
    expect(readGroupFilter(storage)).toBe("all");
    expect(readGroupFilter(undefined)).toBe("all");
    expect(readGroupFilter(throwing)).toBe("all");
    expect(() => writeGroupFilter(throwing, "done")).not.toThrow();
  });
});
