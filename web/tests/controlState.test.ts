import { describe, expect, it } from "vitest";
import { initialControlState, reduceControlState } from "../src/controlState.js";
import type { ControlClientEvent, ControlClientState, ControlRefusal, UncertainCommand } from "../src/controlState.js";
import type { ControlSummaryV1, GroupViewV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const groupSummary = { groupId: "g", repoId: "r", state: "ready", commandRevision: 3, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 } as const;

const summary = (over: Partial<ControlSummaryV1> = {}): ControlSummaryV1 => ({
  schema: "orca-control-summary-v1",
  epoch: "epoch-a",
  changeSeq: 1,
  resetRequired: false,
  dispatchBlocked: false,
  groups: [groupSummary],
  ...over,
});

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
    { type: "summary", value: summary() },
    { type: "group", value: groupView() },
    { type: "recovery", value: recovery() },
    { type: "draft", key: "g:task/a/work/tokens", text: "123" },
    { type: "command-uncertain", value: { groupId: "g", commandId: "cmd-1" } },
  );
}

describe("control client state machine", () => {
  it("drops canonical caches on epoch change but keeps unsaved drafts and uncertain command ids", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, { type: "summary", value: summary({ epoch: "new" }) });
    expect(next.epoch).toBe("new");
    expect(next.canonical).toEqual({});
    expect(next.recovery).toBeNull();
    expect(next.drafts).toEqual(populated.drafts);
    expect(next.uncertainCommandIds).toEqual(populated.uncertainCommandIds);
    expect(next.refetchRequired).toBe(true);
  });

  it("treats a server resetRequired the same as an epoch change", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, { type: "summary", value: summary({ changeSeq: 2, resetRequired: true }) });
    expect(next.canonical).toEqual({});
    expect(next.resetRequired).toBe(true);
    expect(next.drafts).toEqual(populated.drafts);
  });

  it("ignores a summary whose changeSeq is older than the cache", () => {
    const populated = reduceControlState(populatedState(), { type: "summary", value: summary({ changeSeq: 9 }) });
    expect(reduceControlState(populated, { type: "summary", value: summary({ changeSeq: 4 }) })).toBe(populated);
  });

  it("marks a projection gap for refetch instead of quietly merging past it", () => {
    const populated = populatedState();
    const next = reduceControlState(populated, { type: "summary", value: summary({ changeSeq: 30 }) });
    expect(next.changeSeq).toBe(30);
    expect(next.refetchRequired).toBe(true);
    expect(next.canonical).toEqual({});
    expect(Object.keys(next.groups)).toEqual(["g"]);
  });

  it("lifts the refetch mark on the next complete summary, but not on a partial one", () => {
    // Only a complete summary lists every group, so only it can show the projection is whole again; a partial
    // one lists what moved and says nothing about the rest. Left up, the mark keeps the page alarmed and keeps
    // every tick asking for everything.
    const gapped = reduceControlState(populatedState(), { type: "summary", value: summary({ changeSeq: 30 }) });
    expect(gapped.refetchRequired).toBe(true);
    const partial = reduceControlState(gapped, { type: "summary", value: summary({ changeSeq: 31 }), partial: true });
    expect(partial.refetchRequired).toBe(true);
    const complete = reduceControlState(gapped, { type: "summary", value: summary({ changeSeq: 31 }) });
    expect(complete.refetchRequired).toBe(false);
  });

  it("keeps the newer canonical body when an older group read arrives late", () => {
    const state = apply(initialControlState(), { type: "summary", value: summary() }, { type: "group", value: groupView({ changeSeq: 7 }) });
    const next = reduceControlState(state, { type: "group", value: groupView({ changeSeq: 5 }) });
    expect(next.canonical.g?.changeSeq).toBe(7);
  });

  it("drops the canonical cache of a group a complete summary no longer lists", () => {
    const state = apply(initialControlState(), { type: "summary", value: summary() }, { type: "group", value: groupView() });
    const next = reduceControlState(state, { type: "summary", value: summary({ changeSeq: 2, groups: [] }) });
    expect(next.canonical).toEqual({});
    expect(next.groups).toEqual({});
  });

  it("keeps untouched caches through a partial (sinceChangeSeq) summary", () => {
    const state = apply(initialControlState(), { type: "summary", value: summary() }, { type: "group", value: groupView() });
    const next = reduceControlState(state, { type: "summary", value: summary({ changeSeq: 2, groups: [] }), partial: true });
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
    const start = reduceControlState(initialControlState(), { type: "summary", value: summary() });
    const pending = reduceControlState(start, { type: "command-uncertain", value: uncertain });
    expect(pending.uncertainCommandIds).toEqual([uncertain]);
    expect(reduceControlState(pending, { type: "command-uncertain", value: uncertain }).uncertainCommandIds).toEqual([uncertain]);
    expect(reduceControlState(pending, { type: "command-resolved", value: uncertain }).uncertainCommandIds).toEqual([]);
  });

  it("parks and dismisses an unknown outcome without losing its original scope or known command metadata through an epoch", () => {
    const command: UncertainCommand = { groupId: "g", commandId: "cmd-park", verb: "start", payload: {} };
    let state = apply(initialControlState(), { type: "command-uncertain", value: command }, { type: "command-parked", value: command, reason: "group-missing" });
    expect(state.uncertainCommandIds).toEqual([{ ...command, parked: true, dismissed: false, reason: "group-missing" }]);
    state = apply(state, { type: "command-dismissed", value: command }, { type: "summary", value: summary({ epoch: "new" }) });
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
// summary. The client carries those rows like groups: a complete summary replaces them, a partial one moves a group
// between the two lists, so a stale summary of a now-broken group is never shown as if it were current.
describe("unreadable groups (issue 94)", () => {
  const reason = "group-body-invalid:Expected boolean, received number";
  it("a complete summary carries its unreadable rows into the summary view", async () => {
    const { summaryView } = await import("../src/controlState.js");
    const state = apply(initialControlState(), { type: "summary", value: summary({ unreadable: [{ groupId: "h", reason, requirement: false }] }) });
    expect(summaryView(state).unreadable).toEqual([{ groupId: "h", reason, requirement: false }]);
    expect(summaryView(state).groups.map((group) => group.groupId)).toEqual(["g"]);
    expect("unreadable" in summaryView(apply(initialControlState(), { type: "summary", value: summary() }))).toBe(false);
  });

  it("a partial summary that names a group unreadable drops its cached summary, and a readable one lifts it", async () => {
    const { summaryView } = await import("../src/controlState.js");
    const first = apply(initialControlState(), { type: "summary", value: summary() });
    const broken = apply(first, { type: "summary", partial: true, value: summary({ changeSeq: 2, groups: [], unreadable: [{ groupId: "g", reason, requirement: false }] }) });
    expect(summaryView(broken).groups).toEqual([]);
    expect(summaryView(broken).unreadable).toEqual([{ groupId: "g", reason, requirement: false }]);
    const mended = apply(broken, { type: "summary", partial: true, value: summary({ changeSeq: 3 }) });
    expect(summaryView(mended).groups.map((group) => group.groupId)).toEqual(["g"]);
    expect("unreadable" in summaryView(mended)).toBe(false);
  });
});
