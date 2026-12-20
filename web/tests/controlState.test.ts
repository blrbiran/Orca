import { describe, expect, it } from "vitest";
import { initialControlState, reduceControlState } from "../src/controlState.js";
import type { ControlClientEvent, ControlClientState, ControlRefusal, UncertainCommand } from "../src/controlState.js";
import type { GroupViewV1, OpenGroupsV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const groupSummary = { groupId: "g", repoId: "r", state: "ready", commandRevision: 3, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 } as const;

/** The open-groups read (the Web's only poll since the one-build spec 2026-12-20 D6): a reset of the whole open set. */
const open = (over: Partial<OpenGroupsV1> = {}): OpenGroupsV1 => ({
  schema: "orca-control-open-groups-v1",
  epoch: "epoch-a",
  changeSeq: 1,
  resetRequired: true,
  dispatchBlocked: false,
  groups: [groupSummary],
  removedGroupIds: [],
  generation: 1,
  since: null,
  ...over,
});
/** A delta to the cursor (generation 1, `from`): only what moved. */
const delta = (from: number, over: Partial<OpenGroupsV1> = {}): OpenGroupsV1 =>
  open({ resetRequired: false, since: { changeSeq: from, generation: 1 }, changeSeq: from + 1, groups: [], ...over });

const recovery = (over: Partial<RecoveryViewV1> = {}): RecoveryViewV1 => ({
  schema: "orca-control-recovery-v1",
  epoch: "epoch-a",
  dispatchBlocked: false,
  blockers: [],
  ...over,
});

const groupView = (over: Partial<GroupViewV1> = {}): GroupViewV1 => ({ ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1",
  epoch: "epoch-a",
  changeSeq: 1,
  summary: groupSummary,
  graphVersion: 1,
  plan: { repoId: "r", planId: "p", planHash: "a".repeat(64), goal: "goal", successConditions: ["done"] },
  proposal: { state: "confirmed", proposalVersion: 1, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: "b".repeat(64) },
  ledger: {
    groupLimit: { tokens: 1000, activeMs: 0, attempts: 0, sessions: 0 },
    used: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 },
    committedRemaining: { tokens: 1000, activeMs: 0, attempts: 0, sessions: 0 },
    explicitUnallocatedReserve: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 },
    budgetDeficit: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 },
    usageUnknown: false, unmeteredRuns: 0,
  },
  allocations: [],
  workItems: [],
  estimates: [],
  runs: [],
  checkpoints: [],
  handoffRequests: [],
  stop: null,
  recoveryBlockers: [],
  recentCommandIds: [],
  ...over,
});

function apply(state: ControlClientState, ...events: ControlClientEvent[]): ControlClientState {
  return events.reduce(reduceControlState, state);
}

/** A cache holding a summary, one canonical group, one recovery view, an unsaved draft and an uncertain command. */
function populatedState(): ControlClientState {
  return apply(
    initialControlState(),
    { type: "open-summary", value: open() },
    { type: "group", value: groupView() },
    { type: "recovery", value: recovery() },
    { type: "draft", key: "g:task/a/work/tokens", text: "123" },
    { type: "command-uncertain", value: { groupId: "g", commandId: "cmd-1" } },
  );
}

describe("control client state machine", () => {
  it("drops canonical caches on epoch change but keeps unsaved drafts and uncertain command ids", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, { type: "open-summary", value: open({ epoch: "new" }) });
    expect(next.epoch).toBe("new");
    expect(next.canonical).toEqual({});
    expect(next.recovery).toBeNull();
    expect(next.drafts).toEqual(populated.drafts);
    expect(next.uncertainCommandIds).toEqual(populated.uncertainCommandIds);
    expect(next.refetchRequired).toBe(true);
  });

  it("ignores a reset whose changeSeq is older than the cache", () => {
    const populated = reduceControlState(populatedState(), { type: "open-summary", value: open({ changeSeq: 9 }) });
    expect(reduceControlState(populated, { type: "open-summary", value: open({ changeSeq: 4 }) })).toBe(populated);
  });

  it("keeps the refetch mark through a delta and lifts it on the next reset", () => {
    const conflicted = reduceControlState(populatedState(), { type: "refusal", place: "group", groupId: "g",
      value: { status: 409, code: "revision-conflict", message: "stale", commandRevision: 8 } });
    expect(conflicted.refetchRequired).toBe(true);
    const moved = reduceControlState(conflicted, { type: "open-summary", value: delta(1, { groups: [groupSummary] }) });
    expect(moved.refetchRequired).toBe(true);
    expect(reduceControlState(moved, { type: "open-summary", value: open({ changeSeq: 3 }) }).refetchRequired).toBe(false);
  });

  it("keeps the newer canonical body when an older group read arrives late", () => {
    const state = apply(initialControlState(), { type: "open-summary", value: open() }, { type: "group", value: groupView({ changeSeq: 7 }) });
    const next = reduceControlState(state, { type: "group", value: groupView({ changeSeq: 5 }) });
    expect(next.canonical.g?.changeSeq).toBe(7);
  });

  it("drops the canonical cache of a group a reset no longer lists", () => {
    const state = apply(initialControlState(), { type: "open-summary", value: open() }, { type: "group", value: groupView() });
    const next = reduceControlState(state, { type: "open-summary", value: open({ changeSeq: 2, groups: [] }) });
    expect(next.canonical).toEqual({});
    expect(next.groups).toEqual({});
  });

  it("keeps untouched caches through a delta", () => {
    const state = apply(initialControlState(), { type: "open-summary", value: open() }, { type: "group", value: groupView() });
    const next = reduceControlState(state, { type: "open-summary", value: delta(1) });
    expect(Object.keys(next.canonical)).toEqual(["g"]);
    expect(next.refetchRequired).toBe(false);
  });

  // Rewritten for spec 2026-10-08 §2.2(d) (human-approved): the refusal is kept under its group, not in one global slot.
  it("clears the conflicted group cache on a revision conflict without touching drafts", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, {
      type: "refusal",
      place: "group",
      groupId: "g",
      value: { status: 409, code: "revision-conflict", message: "expectedRevision is stale", commandRevision: 8 },
    });
    expect(next.canonical).toEqual({});
    expect(next.refetchRequired).toBe(true);
    expect(next.drafts).toEqual(populated.drafts);
    expect(next.refusals.g?.code).toBe("revision-conflict");
    expect(next.refusals.g?.commandRevision).toBe(8);
    expect(next.panelRefusal).toBeNull();
  });

  // Spec 2026-10-08 §2.2(d): a refusal is shown where the person acted, until the next success there.
  const refused = (code: string): ControlRefusal => ({ status: 409, code, message: code, commandRevision: 6 });

  it("keeps one refusal per group, and a success for one group clears only that group's", () => {
    let state = reduceControlState(initialControlState(), { type: "refusal", place: "group", groupId: "g1", value: refused("stop-mode-conflict") });
    state = reduceControlState(state, { type: "refusal", place: "group", groupId: "g2", value: refused("group-state-invalid") });
    expect(state.refusals).toEqual({ g1: refused("stop-mode-conflict"), g2: refused("group-state-invalid") });
    state = reduceControlState(state, { type: "command-succeeded", place: "group", groupId: "g2" });
    expect(state.refusals).toEqual({ g1: refused("stop-mode-conflict") });
    state = reduceControlState(state, { type: "command-succeeded", place: "group", groupId: "g1" });
    expect(state.refusals).toEqual({});
  });

  it("keeps an import refusal apart from every group, cleared only by a successful import", () => {
    let state = reduceControlState(initialControlState(), { type: "refusal", place: "import", groupId: "group-c1", value: refused("control-plan-rejected") });
    state = reduceControlState(state, { type: "command-succeeded", place: "group", groupId: "group-c1" });
    expect(state.importRefusal).toEqual(refused("control-plan-rejected"));
    expect(state.refusals).toEqual({});
    state = reduceControlState(state, { type: "command-succeeded", place: "import", groupId: "group-c2" });
    expect(state.importRefusal).toBeNull();
  });

  it("keeps a refusal of no group and no import on the panel, untouched by any success", () => {
    let state = reduceControlState(initialControlState(), { type: "refusal", place: "panel", groupId: null, value: refused("http-503") });
    state = reduceControlState(state, { type: "command-succeeded", place: "group", groupId: "g" });
    state = reduceControlState(state, { type: "command-succeeded", place: "import", groupId: "group-c1" });
    expect(state.panelRefusal).toEqual(refused("http-503"));
    expect(state.refusals).toEqual({});
    expect(state.importRefusal).toBeNull();
  });

  it("retains an uncertain command id through lookup and removes it only when resolved", () => {
    const uncertain: UncertainCommand = { groupId: "g", commandId: "cmd-9" };
    const start = reduceControlState(initialControlState(), { type: "open-summary", value: open() });
    const pending = reduceControlState(start, { type: "command-uncertain", value: uncertain });
    expect(pending.uncertainCommandIds).toEqual([uncertain]);
    expect(reduceControlState(pending, { type: "command-uncertain", value: uncertain }).uncertainCommandIds).toEqual([uncertain]);
    expect(reduceControlState(pending, { type: "command-resolved", value: uncertain }).uncertainCommandIds).toEqual([]);
  });

  it("parks and dismisses an unknown outcome without losing its original scope or known command metadata through an epoch", () => {
    const command: UncertainCommand = { groupId: "g", commandId: "cmd-park", verb: "start", payload: {} };
    let state = apply(initialControlState(), { type: "command-uncertain", value: command }, { type: "command-parked", value: command, reason: "group-missing" });
    expect(state.uncertainCommandIds).toEqual([{ ...command, parked: true, dismissed: false, reason: "group-missing" }]);
    state = apply(state, { type: "command-dismissed", value: command }, { type: "open-summary", value: open({ epoch: "new" }) });
    expect(state.uncertainCommandIds).toEqual([{ ...command, parked: true, dismissed: true, reason: "group-missing" }]);
    state = reduceControlState(state, { type: "command-resumed", value: command });
    expect(state.uncertainCommandIds).toEqual([command]);
  });

  it("never applies a command result locally: only server reads move group state", () => {
    const populated = populatedState();
    const command: UncertainCommand = { groupId: "g", commandId: "cmd-2" };
    const pending = reduceControlState(populated, { type: "command-uncertain", value: command });
    expect(pending.groups).toEqual(populated.groups);
    expect(pending.canonical).toEqual(populated.canonical);
    const resolved = reduceControlState(pending, { type: "command-resolved", value: command });
    expect(resolved.groups).toEqual(populated.groups);
    expect(resolved.canonical).toEqual(populated.canonical);
    expect(resolved.changeSeq).toBe(populated.changeSeq);
  });

  it("purges for a foreign-epoch canonical body instead of caching it", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, { type: "group", value: groupView({ epoch: "epoch-b" }) });
    expect(next.epoch).toBe("epoch-b");
    expect(next.canonical).toEqual({});
    expect(next.drafts).toEqual(populated.drafts);
  });
});

// Issue 94: a group whose stored body does not parse is listed by the server as unreadable instead of failing the whole
// read. The client carries those rows like groups: a reset replaces them, a delta moves a group between the two lists,
// so a stale summary of a now-broken group is never shown as if it were current.
describe("unreadable groups (issue 94)", () => {
  const reason = "group-body-invalid:Expected boolean, received number";
  it("a reset carries its unreadable rows into the summary view", async () => {
    const { summaryView } = await import("../src/controlState.js");
    const state = apply(initialControlState(), { type: "open-summary", value: open({ unreadable: [{ groupId: "h", reason, requirement: false }] }) });
    expect(summaryView(state).unreadable).toEqual([{ groupId: "h", reason, requirement: false }]);
    expect(summaryView(state).groups.map((group) => group.groupId)).toEqual(["g"]);
    expect("unreadable" in summaryView(apply(initialControlState(), { type: "open-summary", value: open() }))).toBe(false);
  });

  it("a delta that names a group unreadable drops its cached summary, and a readable one lifts it", async () => {
    const { summaryView } = await import("../src/controlState.js");
    const first = apply(initialControlState(), { type: "open-summary", value: open() });
    const broken = apply(first, { type: "open-summary", value: delta(1, { unreadable: [{ groupId: "g", reason, requirement: false }] }) });
    expect(summaryView(broken).groups).toEqual([]);
    expect(summaryView(broken).unreadable).toEqual([{ groupId: "g", reason, requirement: false }]);
    const mended = apply(broken, { type: "open-summary", value: delta(2, { groups: [groupSummary] }) });
    expect(summaryView(mended).groups.map((group) => group.groupId)).toEqual(["g"]);
    expect("unreadable" in summaryView(mended)).toBe(false);
  });
});
