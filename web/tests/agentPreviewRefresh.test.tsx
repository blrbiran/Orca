// @vitest-environment jsdom
/**
 * Wave 3 review I-3 (plan T15): the preview a confirm carries is the server's resolution at one moment. The
 * server re-resolves at confirm time, so when the installation table or ccloop's answer moved, the confirm is
 * refused with `agent-selection-changed` -- and a page that keeps offering the old hash could then never
 * confirm without a reload. `App` owns the reads, so these criteria drive `App` against a fake panel; the
 * last describe covers the rest of App's agent wiring (the preferences command and what it hands the view).
 */
import { isOpenRead, openReadAnswer } from "./fixtures/openRead.js";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { agentField } from "./agentFieldControl.js";
import { optionsOf } from "./selectControl.js";
import type {
  AgentPreferencesViewV1, AgentSelectionPreviewV1, AgentsViewV1, Amount, ControlConfigV1, ControlSummaryV1, GroupViewV1, RecoveryViewV1,
} from "../src/controlTypes.js";
import { WORK_ITEM_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-26T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const summary: ControlSummaryV1 = {
  schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 4, resetRequired: false, dispatchBlocked: false,
  groups: [{ groupId: "g", repoId: "orca", state: "draft", commandRevision: 6, projectionSeq: 4, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 }],
};
const recovery: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "epoch-a", dispatchBlocked: false, blockers: [] };
const group: GroupViewV1 = { ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4, summary: summary.groups[0]!, graphVersion: 1,
  plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["done"] },
  proposal: { state: "editable", proposalVersion: 3, planHash: "a".repeat(64), budgetMode: null, contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: null },
  ledger: { groupLimit: amount(9_000_000), used: amount(0), committedRemaining: amount(0), explicitUnallocatedReserve: amount(9_000_000), budgetDeficit: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, usageUnknown: false, unmeteredRuns: 0 },
  allocations: [],
  workItems: [{ ...WORK_ITEM_DEFAULTS, taskId: "a", status: "draft", dependencyTaskIds: [], targetVersion: 1, configHash: null, originalContractHash: "e".repeat(64), derivedContractHash: null, currentRunId: null, pendingRunId: null, lineageRunIds: [] }],
  estimates: [], runs: [], checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
};
const agents: AgentsViewV1 = {
  schema: "orca-agents-view-v1",
  installations: [{ id: "claude", kind: "claude", defaults: { model: "claude-opus-5-5", contextWindow: "agent-default" }, contextOptions: ["agent-default", 1_000_000], version: "2.1.282" }],
};
const preferences: AgentPreferencesViewV1 = { schema: "orca-agent-preferences-v1", operatorId: "operator-1", revision: 1, preferences: { defaultAgent: "claude", perAgent: {} } };
const FIRST = "1".repeat(64);
const SECOND = "2".repeat(64);
const resolved = { kind: "resolved", frozen: {
  selection: { agent: "claude", model: "claude-opus-5-5", contextWindow: "agent-default" }, configHash: "e".repeat(64), timeoutMs: 1, killGraceMs: 1,
  capabilities: capability, partial: {}, provenance: { agent: "operator", model: "descriptor", contextWindow: "descriptor" },
} } as const;
const preview = (selectionsHash: string | null, unavailable = false): AgentSelectionPreviewV1 => ({
  schema: "orca-agent-selection-preview-v1", groupId: "g", proposalVersion: 3, groupOverrides: {}, taskOverrides: { a: null },
  // Ruling review R7: the plan's layers ride along with the preview; this fixture's plan names none.
  planLayers: { group: {}, tasks: { a: null } },
  slots: [
    { key: "reconcile", slot: "reconcile", taskId: null, outcome: resolved },
    { key: "task:a", slot: "worker", taskId: "a", outcome: unavailable ? { kind: "unavailable", code: "control-peer-exit" } : resolved },
  ],
  selectionsHash,
});
const PREVIEW_PATH = "/api/control/groups/g/agent-preview";
const CONFIRM_PATH = "/api/control/groups/g/confirm";

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const REPORT = { as_of: "2026-09-26T00:00:00.000Z", as_of_mode: "wall_clock", repos: [], correction_rate: { numerator_corrections_excluding_stale: 0, denominator_decisions: 0, rate_excluding_stale: null, corrections_total_including_stale: 0, by_decision_kind: [], buckets: [], caveats: [] }, repair_rate: { numerator_overturned: 0, denominator_corrections_including_stale: 0, rate: null, stale_only: { numerator_overturned: 0, denominator_corrections: 0, rate: null, known_bias: "" }, buckets: [], caveats: [] }, backlog: { open_corrections: 0, oldest_age_ms: null, oldest_correction_id: null, by_correction_kind: [] }, breakdown_by_correction_kind_including_stale: [], review_coverage: { available: false, reason: "none" }, unresolved_decisions: [], unkeyable_repos: [], malformed_lines: [] };

/** The answers the fake panel gives, in order, to the preview reads and to the confirms. */
let previewAnswers: Array<() => Response | Promise<Response>>;
let confirmAnswers: Array<() => Response>;
let previewReads: number;
let confirmedHashes: string[];
let preferenceReads: number;
/** Wave 4 review I-1: the configuration served, and answers the installation table read gives before it succeeds. */
let servedConfig: ControlConfigV1;
let agentsFailures: Array<() => Response>;
let agentsReads: number;
/** Ruling review R17: the installation table served (a criterion may record a new version), and the page's visibility. */
let servedAgents: AgentsViewV1;
let visibility: DocumentVisibilityState;
let preferencePosts: unknown[];

beforeEach(() => {
  previewReads = 0;
  confirmedHashes = [];
  preferenceReads = 0;
  servedConfig = config;
  agentsFailures = [];
  agentsReads = 0;
  servedAgents = agents;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  preferencePosts = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === "/api/todo") return json({ rows: [] });
    if (url === "/api/projects") return json({ projects: [{ projectKey: "orca", controlRepoId: "orca" }] });
    if (url === "/api/metrics") return json({ report: REPORT, panel_review_coverage: { reviewed_high_tier: 0, high_tier_total: 0, rate: 0, caveat: "" } });
    if (url === "/api/chains") return json({ repos: [] });
    if (url === "/api/control/config") return json(servedConfig);
    if (url.startsWith("/api/control/summary")) return json(summary);
    if (isOpenRead(url)) return json(openReadAnswer(url, summary));
    if (url === "/api/control/recovery") return json(recovery);
    if (url === "/api/control/repositories/orca/workspace") return json({ schema: "orca-repository-workspace-v1", repoId: "orca", workspaceMode: "worktree", revision: 0 });
    if (url === "/api/control/groups/g") return json(group);
    if (url === "/api/control/agents") {
      agentsReads += 1;
      return agentsFailures.shift()?.() ?? json(servedAgents);
    }
    if (url === "/api/control/operator/agent-preferences" && init?.method === "POST") {
      preferencePosts.push(JSON.parse(String(init.body)));
      return json({ error: { code: "revision-conflict", message: "stale", commandRevision: 2, evidenceIds: [], retryable: false } }, 409);
    }
    if (url === "/api/control/operator/agent-preferences") {
      preferenceReads += 1;
      // After a save the server is at the next revision (another tab may have saved, too). Ruling review R17: keyed on
      // the save having happened, since reads now also come from the page coming back into view.
      return json(preferencePosts.length === 0 ? preferences : { ...preferences, revision: 2 });
    }
    if (url === PREVIEW_PATH) {
      previewReads += 1;
      const answer = previewAnswers.shift();
      if (answer === undefined) throw new Error("a preview read nobody expected");
      return answer();
    }
    if (url === CONFIRM_PATH && init?.method === "POST") {
      confirmedHashes.push((JSON.parse(String(init.body)) as { payload: { selectionsHash: string } }).payload.selectionsHash);
      return confirmAnswers.shift()!();
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.sessionStorage.clear();
  window.location.hash = "";
});

const rereadButton = (): HTMLButtonElement => screen.getByRole("button", { name: "Re-read agent selections" }) as HTMLButtonElement;
/** Fake timers that still follow the wall clock, so testing-library's own waits keep working; `pass` jumps ahead. */
const pass = async (ms: number): Promise<void> => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
/** Only after the preview has stopped or resolved: fire every timer, then flush the settled answers together.
 * Retry boundaries use `pass` so each answer/effect can schedule its next real backoff timeout.
 */
const passQuiescent = async (ms: number): Promise<void> => {
  await act(async () => { vi.advanceTimersByTime(ms); });
};
/** Real time for an answer the test just released to reach the page. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 100));
const confirmButton = (): HTMLButtonElement => screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement;

/** Ruling R1 (#219): the group list and the proposal view are Task control's, and only the current section is on the page. */
async function openGroup(): Promise<void> {
  window.location.hash = "#tasks";
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^g · draft/ }));
  await screen.findByRole("button", { name: "Confirm task plan" });
}

describe("App re-reads a group's agent preview when the one on screen can no longer be confirmed (wave 3 I-3)", () => {
  it("re-reads the preview once after a confirm refused with agent-selection-changed, and the next confirm carries the new hash", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    let release = (): void => {};
    const held = new Promise<Response>((resolve) => { release = () => resolve(json(preview(SECOND))); });
    previewAnswers = [() => json(preview(FIRST)), () => held];
    confirmAnswers = [
      () => json({ error: { code: "agent-selection-changed", message: "The agent selections changed since the preview.", commandRevision: 6, evidenceIds: [], retryable: false } }, 409),
      () => json({ error: { code: "revision-conflict", message: "stop here", commandRevision: 6, evidenceIds: [], retryable: false } }, 409),
    ];
    await openGroup();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(previewReads).toBe(1);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(previewReads).toBe(2));
    // While the new resolution is on its way, the refused one is gone: nothing can confirm on it again.
    expect(confirmButton().disabled).toBe(true);
    release();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(confirmedHashes).toEqual([FIRST, SECOND]));
    expect(previewReads).toBe(2);
  });

  // Rewritten for ruling review R17 (human ruling 2026-09-27: backoff 10, 20, 40, 80, 160 s): the first retry of a
  // read that did not conclude now comes after 10 s, not 2 s; it still offers the confirm only once a read concludes.
  it("re-reads the preview 10 s after a read that did not conclude, and only then offers the confirm", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    previewAnswers = [() => json({ error: { code: "control-internal-error", message: "ccloop did not answer", commandRevision: null, evidenceIds: [], retryable: true } }, 500), () => json(preview(FIRST))];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    expect(confirmButton().disabled).toBe(true);
    await pass(9_000);
    expect(previewReads).toBe(1);
    await pass(1_500);
    await waitFor(() => expect(previewReads).toBe(2));
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
  });

  // Rewritten for ruling review R17 (human ruling 2026-09-27; earlier rewritten in T15 fix round 1): an unavailable
  // slot is read again on the bounded backoff -- 10, 20, 40, 80, 160 s, five retries -- and then waits for the
  // operator's Re-read, which reads it once. The bound is what the T15 ruling was about: every read spawns ccloop.
  it("re-reads a preview whose slot was unavailable five times on the backoff, then waits for the operator's Re-read", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    previewAnswers = [...Array.from({ length: 6 }, () => () => json(preview(null, true))), () => json(preview(FIRST))];
    await openGroup();
    await screen.findByText(/unavailable for now/);
    expect(confirmButton().disabled).toBe(true);
    for (const [index, delay] of [10_000, 20_000, 40_000, 80_000, 160_000].entries()) {
      // Half way the next read has not happened; just past its delay it has (margins that do not add up step by step).
      await pass(delay / 2);
      expect(previewReads).toBe(index + 1);
      await pass(delay / 2 + 1_000);
      await waitFor(() => expect(previewReads).toBe(index + 2));
    }
    await waitFor(() => expect(screen.getByText(/Stopped after 5 retries/)).toBeTruthy());
    await passQuiescent(600_000);
    expect(previewReads).toBe(6);
    fireEvent.click(rereadButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    await passQuiescent(600_000);
    expect(previewReads).toBe(7);
  });

  // Rewritten for ruling review R17 (human ruling 2026-09-27): "exactly once" became the bounded backoff -- five retries
  // at 10, 20, 40, 80, 160 s -- after which the page waits for the operator; a read that concluded starts a new round.
  it("retries a preview read that did not conclude five times on the backoff, reports the failure once, and then waits for the operator's Re-read", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failed = () => json({ error: { code: "control-internal-error", message: "ccloop did not answer", commandRevision: null, evidenceIds: [], retryable: true } }, 500);
    previewAnswers = [...Array.from({ length: 6 }, () => failed), () => json(preview(FIRST)), failed, () => json(preview(SECOND))];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    for (const [index, delay] of [10_000, 20_000, 40_000, 80_000, 160_000].entries()) {
      // Half way the next read has not happened; just past its delay it has (margins that do not add up step by step).
      await pass(delay / 2);
      expect(previewReads).toBe(index + 1);
      await pass(delay / 2 + 1_000);
      await waitFor(() => expect(previewReads).toBe(index + 2));
    }
    await passQuiescent(600_000);
    expect(previewReads).toBe(6);
    expect(confirmButton().disabled).toBe(true);
    // Six failures of one code are one report on the page, not six.
    expect(screen.getAllByText(/ccloop did not answer/)).toHaveLength(1);
    fireEvent.click(rereadButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(previewReads).toBe(7);
    // A read that concluded gives the next failure a new round.
    fireEvent.click(rereadButton());
    await waitFor(() => expect(previewReads).toBe(8));
    await pass(10_500);
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(previewReads).toBe(9);
  });

  // Ruling review R17 (a), human ruling 2026-09-27: the operator fixes an installation outside the page, so coming back
  // to it reads the table, the preferences and the open preview again -- once, and a new round of retries.
  it("reads the table, the preferences and the open preview again when the page comes back into view", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    previewAnswers = [() => json(preview(FIRST)), () => json(preview(SECOND))];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    const before = { agents: agentsReads, preferences: preferenceReads };
    fireEvent.focus(window);
    await waitFor(() => expect(previewReads).toBe(2));
    await waitFor(() => expect({ agents: agentsReads, preferences: preferenceReads }).toEqual({ agents: before.agents + 1, preferences: before.preferences + 1 }));
    await settle();
    expect(previewReads).toBe(2);
  });

  // Ruling review R17 (b): the table's content, not the object read, keys the preview. Coming back with the same table
  // reads the preview once (the return itself); with a table that changed meanwhile, once more for the new table.
  it("reads the preview again for a table whose content changed, and not for the same table read again", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    previewAnswers = [() => json(preview(FIRST)), () => json(preview(FIRST)), () => json(preview(SECOND)), () => json(preview(SECOND))];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    fireEvent.focus(window);
    await waitFor(() => expect(previewReads).toBe(2));
    await settle(); await settle();
    expect(previewReads).toBe(2);
    servedAgents = { ...agents, installations: [{ ...agents.installations[0]!, version: "2.1.283" }] };
    fireEvent.focus(window);
    await waitFor(() => expect(previewReads).toBe(4));
    await settle(); await settle();
    expect(previewReads).toBe(4);
  });

  // Ruling review R17 (d): nothing is retried while the page is hidden; the return reads again and starts a new round.
  it("pauses the backoff while the page is hidden and reads again when it comes back", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    previewAnswers = [() => json(preview(null, true)), () => json(preview(FIRST))];
    await openGroup();
    await screen.findByText(/unavailable for now/);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(400_000);
    expect(previewReads).toBe(1);
    await waitFor(() => expect(screen.getByText(/paused while the page is hidden/)).toBeTruthy());
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(previewReads).toBe(2);
  });

  it("keeps the newer preview when the answer to an older read arrives after it", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    let release = (): void => {};
    const held = new Promise<Response>((resolve) => { release = () => resolve(json(preview(FIRST))); });
    previewAnswers = [() => held, () => json(preview(SECOND))];
    confirmAnswers = [() => json({ error: { code: "revision-conflict", message: "stop here", commandRevision: 6, evidenceIds: [], retryable: false } }, 409)];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    fireEvent.click(rereadButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    release();
    await settle();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(confirmedHashes).toEqual([SECOND]));
  });

  it("ignores a failure that answers an older read after a newer read concluded", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fail = (): void => {};
    const held = new Promise<Response>((resolve) => { fail = () => resolve(json({ error: { code: "control-internal-error", message: "late", commandRevision: null, evidenceIds: [], retryable: true } }, 500)); });
    previewAnswers = [() => held, () => json(preview(SECOND))];
    await openGroup();
    await waitFor(() => expect(previewReads).toBe(1));
    fireEvent.click(rereadButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fail();
    await settle();
    await pass(20_000);
    // Neither dropped nor retried: the late failure belongs to a read nobody is waiting for.
    expect(confirmButton().disabled).toBe(false);
    expect(previewReads).toBe(2);
  });
});

describe("the proposal view when the installation table cannot be read, and after a refused selection (wave 4 review I-1, M-1)", () => {
  const agentSection = (): HTMLElement => document.querySelector('section[aria-label="Agent selection"]') as HTMLElement;

  // Rewritten for ruling review R17 (human ruling 2026-09-27): "once" became the bounded backoff, five retries at 10,
  // 20, 40, 80, 160 s; after them the operator's Re-read still reads the table and then the preview.
  it("retries a failed installation table read five times on the backoff, then re-reads it and the preview when the operator presses Re-read", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failed = () => json({ error: { code: "control-internal-error", message: "ccloop did not answer", commandRevision: null, evidenceIds: [], retryable: true } }, 500);
    agentsFailures = Array.from({ length: 6 }, () => failed);
    previewAnswers = [() => json(preview(FIRST))];
    await openGroup();
    await waitFor(() => expect(agentSection().textContent).toContain("control-internal-error"));
    for (const [index, delay] of [10_000, 20_000, 40_000, 80_000, 160_000].entries()) {
      await pass(delay / 2);
      expect(agentsReads).toBe(index + 1);
      await pass(delay / 2 + 1_000);
      await waitFor(() => expect(agentsReads).toBe(index + 2));
    }
    await passQuiescent(600_000);
    expect(agentsReads).toBe(6);
    expect(previewReads).toBe(0);
    expect(agentSection().textContent).not.toContain("Resolving");
    expect(confirmButton().disabled).toBe(true);
    fireEvent.click(rereadButton());
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(agentsReads).toBe(7);
    expect(previewReads).toBe(1);
  });

  it("says why on an unconfigured port -- the server's code, no endless resolving, no retry -- and offers no confirm", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    servedConfig = { ...config, executionPort: "unconfigured" };
    const unconfigured = () => json({ error: { code: "control-port-unconfigured", message: "No execution port is configured.", commandRevision: null, evidenceIds: [], retryable: false } }, 422);
    agentsFailures = [unconfigured, unconfigured, unconfigured];
    previewAnswers = [];
    await openGroup();
    await waitFor(() => expect(agentSection().textContent).toContain("control-port-unconfigured"));
    expect(agentSection().textContent).not.toContain("Resolving");
    await pass(20_000);
    expect(agentsReads).toBe(1);
    expect(previewReads).toBe(0);
    expect(confirmButton().disabled).toBe(true);
  });

  it("does not raise a red panel refusal or the red nav dot when a no-port panel's agents read answers control-port-unconfigured (taste round 2, H1-b)", async () => {
    servedConfig = { ...config, executionPort: "unconfigured" };
    const unconfigured = () => json({ error: { code: "control-port-unconfigured", message: "No execution port is configured.", commandRevision: null, evidenceIds: [], retryable: false } }, 422);
    agentsFailures = [unconfigured, unconfigured, unconfigured];
    previewAnswers = [];
    // The fixture summary sits at changeSeq 4, which a first read takes for a gap and marks refetch-required -- a
    // second, unrelated reason for the dot. Serve changeSeq 1 so only the agents refusal could light it.
    const served = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      String(input).startsWith("/api/control/summary") ? json({ ...summary, changeSeq: 1 }) : served(input, init)) as typeof fetch;
    // // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the no-port note and a panel refusal line are Task control's; the page opens there.
    window.location.hash = "#tasks";
    render(<App />);
    // The amber no-port note says why at panel level ...
    await waitFor(() => expect(document.querySelector('p[role="note"][data-tone="warn"]')).not.toBeNull());
    // ... the agents read has answered 422 control-port-unconfigured (the agent-section text is covered by the case above) ...
    await waitFor(() => expect(agentsReads).toBe(1));
    await settle();
    // ... and neither the panel refusal line (ControlPanel's p[role=alert][data-status]) nor the red dot is raised for it.
    expect([...document.querySelectorAll('p[role="alert"][data-status]')].map((line) => line.textContent)).toEqual([]);
    expect(screen.queryByTestId("nav-dot-tasks")).toBeNull();
  });

  it("drops the preview a confirm was refused on as agent-selection-rejected, so the refused hash cannot be sent again", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- openGroup opens Task control first.
    let release = (): void => {};
    const held = new Promise<Response>((resolve) => { release = () => resolve(json(preview(SECOND))); });
    previewAnswers = [() => json(preview(FIRST)), () => held];
    confirmAnswers = [() => json({ error: { code: "agent-selection-rejected", message: "a:agent-version-drift", commandRevision: 6, evidenceIds: [], retryable: false } }, 422)];
    await openGroup();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(previewReads).toBe(2));
    expect(confirmButton().disabled).toBe(true);
    release();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(confirmedHashes).toEqual([FIRST]);
  });
});

describe("App wires the operator's agent defaults (agent selection spec §6.8)", () => {
  it("saves the defaults as { preferences } under the revision read, reads them back, re-reads the open group's preview, and hands them to the proposal view", async () => {
    // // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the group's proposal view is on Task control and the
    // defaults' Save is on Settings > Agents; they were on one page while every section stayed mounted. The group is opened
    // on Task control, then the defaults are saved from Settings: the group stays open in App, so its preview is re-read.
    previewAnswers = [() => json(preview(FIRST)), () => json(preview(SECOND))];
    window.location.hash = "#tasks";
    const { container } = render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^g · draft/ }));
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    // The group worker layer names no agent, so its context offers what the operator's default (claude) can express.
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the group worker's context picker offers inherit plus claude's options, in order
    const options = (await optionsOf(agentField(container, "g:agent:group:worker", "context"))).map(([name]) => name);
    expect(options).toEqual(["inherit", "agent default", "1000000 tokens"]);
    expect(previewReads).toBe(1);
    await act(async () => { window.location.hash = "#settings/agents"; window.dispatchEvent(new Event("hashchange")); });
    fireEvent.click(await screen.findByRole("button", { name: "Save agent preferences" }));
    // Review P5: the revision lives in the envelope only.
    await waitFor(() => expect(preferencePosts).toHaveLength(1));
    expect(preferencePosts[0]).toMatchObject({ expectedRevision: 1, payload: { preferences: { defaultAgent: "claude", perAgent: {} } } });
    expect(Object.keys((preferencePosts[0] as { payload: object }).payload)).toEqual(["preferences"]);
    await waitFor(() => expect(preferenceReads).toBe(2));
    // New preferences may resolve the group differently, so its preview is read again.
    await waitFor(() => expect(previewReads).toBe(2));
  });
});
