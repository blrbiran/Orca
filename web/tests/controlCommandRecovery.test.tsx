// @vitest-environment jsdom
/**
 * Review finding (Task 10 round): a command id the browser is waiting on must
 * survive a lookup that could not conclude.
 *
 * Spec §9.2 says an unresolved id is retained across a reload and looked up
 * again; spec §4.1 makes `404 command-result-not-found` the one answer that
 * means "nothing durable happened, issue it again under a new id". Every other
 * answer -- a lost connection, a 5xx, a 401 -- leaves the outcome unknown, and
 * forgetting the id there is the dangerous direction: the person re-issues with
 * a fresh id while the ledger may already hold the first intent, which is a
 * second execution rather than a retry.
 *
 * Each `it` names the production line whose removal reddens it.
 */
import { isOpenRead, openReadAnswer } from "./fixtures/openRead.js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountContext } from "../src/AuthGate.js";
import { App } from "../src/App.js";
import { UNCERTAIN_COMMANDS_KEY, readUncertainCommands, recoverUncertainCommand } from "../src/controlApi.js";
import type { Amount, ControlConfigV1, GroupViewV1, ControlSummaryV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { RUN_DEFAULTS, WORK_ITEM_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const GROUP = "g";
const COMMAND = "cmd-lost";

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const provenance = () => ({
  tokens: { provenance: "human" as const, estimateId: null }, activeMs: { provenance: "human" as const, estimateId: null },
  attempts: { provenance: "human" as const, estimateId: null }, sessions: { provenance: "human" as const, estimateId: null },
});

const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a",
  repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{
    profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"],
    contextTokenizer: null, workMaxOutputTokens: 1000,
    declared: { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null },
    observed: { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null },
    observedAt: "2026-09-21T00:00:00.000Z", probeFailureCode: null,
  }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" },
  executionPort: "configured",  // Task 4b fixture: these criteria are not about the port.
  errorCatalog: [{ code: "command-result-not-found", status: 404 }],
};

const summary: ControlSummaryV1 = {
  schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 4, resetRequired: false, dispatchBlocked: false,
  groups: [{ groupId: GROUP, repoId: "orca", state: "running", commandRevision: 6, projectionSeq: 4, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 }],
};

const emptyRecovery: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "epoch-a", dispatchBlocked: false, blockers: [] };

const groupView: GroupViewV1 = { ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4, summary: summary.groups[0]!, graphVersion: 1,
  plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship web control", successConditions: ["panel serves"] },
  proposal: { state: "confirmed", proposalVersion: 2, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: {
    estimator: { profileId: "all", profileHash: "b".repeat(64) }, worker: { profileId: "all", profileHash: "b".repeat(64) },
    handoff: { profileId: "all", profileHash: "b".repeat(64) }, goalReview: { profileId: "all", profileHash: "b".repeat(64) } }, executionSnapshotHash: "c".repeat(64) },
  ledger: { groupLimit: amount(9_000_000), used: amount(1_000_000), committedRemaining: amount(3_000_000), explicitUnallocatedReserve: amount(5_000_000), budgetDeficit: amount(0), usageUnknown: false, unmeteredRuns: 0 },
  allocations: [{ ownerKind: "task", ownerId: "a", bucket: "work", state: "active", amount: amount(3_000_000), fieldProvenance: provenance() }],
  // Seam B (human ruling 2026-09-24, named under ruling 88): targetVersion is one positive safe integer from plan to wire.
  workItems: [{ ...WORK_ITEM_DEFAULTS, taskId: "a", status: "active", dependencyTaskIds: [], targetVersion: 1, configHash: "d".repeat(64), originalContractHash: "e".repeat(64), derivedContractHash: "f".repeat(64), currentRunId: "run-a", pendingRunId: null, lineageRunIds: ["run-a"] }],
  estimates: [],
  runs: [{ ...RUN_DEFAULTS, runId: "run-a", taskId: "a", estimateId: null, generation: 1, state: "running", phase: "work", claimOrdinal: 1, providerAttemptOrdinal: 1, profile: { profileId: "all", profileHash: "b".repeat(64) }, used: amount(1_000_000), remaining: amount(2_000_000), failureCode: null, evidenceIds: ["ev-1"] }],
  checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [COMMAND],
};

const LOOKUP_PATH = `/api/control/groups/${GROUP}/commands/${COMMAND}`;

/** Held open until the test releases it, so the pending state is observable. */
interface Gate {
  release: (response: Response) => void;
  released: Promise<Response>;
}

function gate(): Gate {
  let release = (_response: Response): void => {};
  const released = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { release: release as (response: Response) => void, released };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Every control lookup the page asked for, so a claim can be made about attempts, not hopes. */
let lookups: string[];
let lookupGate: Gate;

beforeEach(() => {
  lookups = [];
  lookupGate = gate();
  window.sessionStorage.setItem(UNCERTAIN_COMMANDS_KEY, JSON.stringify([{ groupId: GROUP, commandId: COMMAND }]));
  globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url === "/api/todo") return jsonResponse({ rows: [] });
    if (url === "/api/metrics") return jsonResponse({ report: { as_of: "2026-09-21T00:00:00.000Z", as_of_mode: "wall_clock", repos: [], correction_rate: { numerator_corrections_excluding_stale: 0, denominator_decisions: 0, rate_excluding_stale: null, corrections_total_including_stale: 0, by_decision_kind: [], buckets: [], caveats: [] }, repair_rate: { numerator_overturned: 0, denominator_corrections_including_stale: 0, rate: null, stale_only: { numerator_overturned: 0, denominator_corrections: 0, rate: null, known_bias: "" }, buckets: [], caveats: [] }, backlog: { open_corrections: 0, oldest_age_ms: null, oldest_correction_id: null, by_correction_kind: [] }, breakdown_by_correction_kind_including_stale: [], review_coverage: { available: false, reason: "none" }, unresolved_decisions: [], unkeyable_repos: [], malformed_lines: [] }, panel_review_coverage: { reviewed_high_tier: 0, high_tier_total: 0, rate: 0, caveat: "" } });
    if (url === "/api/chains") return jsonResponse({ repos: [] });
    if (url === "/api/control/config") return jsonResponse(config);
    if (url.startsWith("/api/control/summary")) return jsonResponse(summary);
    if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, summary));
    if (url === "/api/control/recovery") return jsonResponse(emptyRecovery);
    if (url === `/api/control/groups/${GROUP}`) return jsonResponse(groupView);
    if (url === LOOKUP_PATH) {
      lookups.push(url);
      return await lookupGate.released;
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  window.location.hash = "";
});

/** The line ControlPanel shows while an id is unresolved, or null once it is gone. */
function pendingLine(): HTMLElement | null {
  return screen.queryByText(/Command outcome unknown, being looked up/);
}

/** The ids sessionStorage still holds the page waiting on. */
function storedIds(): string[] {
  const raw = window.sessionStorage.getItem(UNCERTAIN_COMMANDS_KEY);
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  return Array.isArray(parsed) ? (parsed as { commandId: string }[]).map((entry) => entry.commandId) : [];
}

/**
 * Renders App on Task control, where ControlPanel shows the pending line, and waits until the lookup for the reloaded
 * id has been attempted. Ruling R1 (#219): only the current section's pane is on the page.
 */
async function renderWaitingOnReloadedCommand(): Promise<void> {
  window.location.hash = "#tasks";
  render(<App />);
  await screen.findByText(/Command outcome unknown, being looked up/);
  await waitFor(() => expect(lookups).toEqual([LOOKUP_PATH]));
}

describe("App's recovery of an uncertain command", () => {
  it("keeps Dismiss after an in-flight Check again reports the group still missing", async () => {
    const fallback = globalThis.fetch;
    const heldCheck = gate();
    const found = { schema: "orca-command-lookup-v1", originalStatus: 202, body: {
      schema: "orca-command-success-v1", commandId: COMMAND, actorId: "human", verb: "start", target: { kind: "group", groupId: GROUP },
      commandRevision: 7, projectionSeq: 5, effectivePayloadHash: "1".repeat(64), authorityCommandHash: "2".repeat(64),
      result: { kind: "scheduled", operation: "start", wakeId: "wake-1" },
    } };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/control/summary")) return jsonResponse({ ...summary, groups: [] });
      if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, { ...summary, groups: [] }));
      if (url === LOOKUP_PATH) {
        lookups.push(url);
        if (lookups.length === 2) return heldCheck.released;
        return lookups.length === 1
          ? jsonResponse({ error: { code: "group-not-found", message: "No group", commandRevision: null, evidenceIds: [], retryable: false } }, 404)
          : jsonResponse(found);
      }
      return fallback(input, init);
    });
    render(<App />);
    await screen.findByText(/The task group no longer exists; this operation's outcome cannot be confirmed/);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(lookups).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(readUncertainCommands(window.sessionStorage)[0]?.dismissed).toBe(true));
    const writes = vi.spyOn(Storage.prototype, "setItem");
    heldCheck.release(jsonResponse({ error: { code: "group-not-found", message: "No group", commandRevision: null, evidenceIds: [], retryable: false } }, 404));
    await waitFor(() => expect(writes.mock.calls.filter(([key]) => key === UNCERTAIN_COMMANDS_KEY)).toHaveLength(1));
    await waitFor(() => expect(readUncertainCommands(window.sessionStorage)[0]?.dismissed).toBe(true));
    expect(screen.queryByText(/The task group no longer exists; this operation's outcome cannot be confirmed/)).toBeNull();
    expect(lookups).toHaveLength(2);
    fireEvent.click(screen.getByText("Dismissed uncertain operations"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(lookups).toHaveLength(3);
  });

  it.each([500, 503])("keeps a %i group-not-found lookup as a transient unresolved outcome", async (status) => {
    vi.stubGlobal("fetch", async () => jsonResponse({ error: { code: "group-not-found", message: "Temporary error", commandRevision: null, evidenceIds: [], retryable: true } }, status));
    expect((await recoverUncertainCommand(GROUP, COMMAND)).kind).toBe("unresolved");
  });
  it.each(["@repository:orca", "@operator:owner", "@spend"])("never treats a command scope %s as a missing group", async (scope) => {
    vi.stubGlobal("fetch", async () => jsonResponse({ error: { code: "group-not-found", message: "No group", commandRevision: null, evidenceIds: [], retryable: false } }, 404));
    expect((await recoverUncertainCommand(scope, COMMAND)).kind).toBe("unresolved");
  });
  // #646e spec §3 item 4 changed this one: under the open-only tick an unlisted group may be a terminal one, so the lookup
  // reads it by id once instead of skipping it (this fixture still serves its view); nothing else is read.
  it("resolves a retained result for a group missing from the list, reading it by id once", async () => {
    const fallback = globalThis.fetch;
    const reads: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/control/summary")) return jsonResponse({ ...summary, groups: [] });
      if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, { ...summary, groups: [] }));
      if (url === LOOKUP_PATH) {
        lookups.push(url);
        return jsonResponse({ schema: "orca-command-lookup-v1", originalStatus: 202, body: {
          schema: "orca-command-success-v1", commandId: COMMAND, actorId: "human", verb: "start", target: { kind: "group", groupId: GROUP },
          commandRevision: 7, projectionSeq: 5, effectivePayloadHash: "1".repeat(64), authorityCommandHash: "2".repeat(64),
          result: { kind: "scheduled", operation: "start", wakeId: "wake-1" },
        } });
      }
      if (url === `/api/control/groups/${GROUP}`) reads.push(url);
      return fallback(input, init);
    });
    render(<App />);
    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(lookups).toEqual([LOOKUP_PATH]);
    await waitFor(() => expect(reads).toEqual([`/api/control/groups/${GROUP}`]));
  });

  it.each([202, 409])("settles a retained %i receipt for an unlisted group without a full-list refresh", async (originalStatus) => {
    const fallback = globalThis.fetch;
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/control/summary")) return jsonResponse({ ...summary, groups: [] });
      if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, { ...summary, groups: [] }));
      return fallback(input, init);
    });
    await renderWaitingOnReloadedCommand();
    // #646e: the list the tick reads is the open groups now.
    const duringLookup = requests.filter((request) => request === "GET /api/control/open-groups").length;
    expect(duringLookup).toBeGreaterThan(0);
    const accepted = { schema: "orca-command-success-v1", commandId: COMMAND, commandRevision: 7, projectionSeq: 5 };
    const refused = { error: { code: "revision-conflict", message: "Conflict", commandRevision: 7, evidenceIds: [], retryable: false } };
    lookupGate.release(jsonResponse({ schema: "orca-command-lookup-v1", originalStatus, body: originalStatus === 202 ? accepted : refused }));
    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(lookups).toEqual([LOOKUP_PATH]);
    expect(requests.filter((request) => request === "GET /api/control/open-groups")).toHaveLength(duringLookup);
    expect(requests.filter((request) => request.startsWith("POST "))).toEqual([]);
  });

  it("resolves a kept receipt while the initial list is still in flight", async () => {
    const fallback = globalThis.fetch;
    const list = gate();
    const lists: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      // #646e: the list the tick reads is the open groups now.
      if (url.startsWith("/api/control/open-groups")) {
        lists.push(url);
        return list.released;
      }
      return fallback(input, init);
    });
    window.location.hash = "#tasks";
    render(<App />);
    try {
      await waitFor(() => expect(lists).toEqual(["/api/control/open-groups"]));
      await waitFor(() => expect(lookups).toEqual([LOOKUP_PATH]));
      lookupGate.release(jsonResponse({ schema: "orca-command-lookup-v1", originalStatus: 202, body: {
        schema: "orca-command-success-v1", commandId: COMMAND, commandRevision: 7, projectionSeq: 5,
      } }));
      await waitFor(() => expect(storedIds()).toEqual([]));
      expect(lists).toHaveLength(1);
    } finally { list.release(jsonResponse(openReadAnswer("/api/control/open-groups", { ...summary, groups: [] }))); }
  });

  it("does not refresh a listed group's detail after a retained refusal", async () => {
    const fallback = globalThis.fetch;
    const details: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/control/groups/${GROUP}`) {
        details.push(url);
        return jsonResponse({ error: { code: "recovery-blocked", message: "Detail unavailable" } }, 503);
      }
      return fallback(input, init);
    });
    await renderWaitingOnReloadedCommand();
    lookupGate.release(jsonResponse({ schema: "orca-command-lookup-v1", originalStatus: 409,
      body: { error: { code: "control-command-conflict", message: "Original refusal", commandRevision: 6, evidenceIds: [], retryable: false } } }));
    await waitFor(() => expect(storedIds()).toEqual([]));
    expect(details).toEqual([]);
  });

  it("keeps a recovered revision refusal when the selected group's invalidation read fails", async () => {
    const fallback = globalThis.fetch;
    let detailReads = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/projects") return jsonResponse({ projects: [{ projectKey: "orca", controlRepoId: "orca" }] });
      if (String(input) === `/api/control/groups/${GROUP}` && ++detailReads > 1) {
        return jsonResponse({ error: { code: "recovery-blocked", message: "Detail unavailable" } }, 503);
      }
      return fallback(input, init);
    });
    await renderWaitingOnReloadedCommand();
    fireEvent.click(await screen.findByRole("button", { name: "g · running" }));
    await screen.findByRole("region", { name: `Control group ${GROUP}` });
    lookupGate.release(jsonResponse({ schema: "orca-command-lookup-v1", originalStatus: 409,
      body: { error: { code: "revision-conflict", message: "Original refusal", commandRevision: 7, evidenceIds: [], retryable: false } } }));
    await waitFor(() => expect(detailReads).toBeGreaterThan(1));
    await waitFor(() => expect(storedIds()).toEqual([]));
    fireEvent.click(screen.getByRole("link", { name: "Board" }));
    expect((await screen.findByTestId(`card-refusal-${GROUP}`)).textContent).toContain("revision-conflict");
  });

  it("parks a missing group once, preserves its identity after dismissal and reload, then checks once on request", async () => {
    const fallback = globalThis.fetch;
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") posts.push(url);
      if (url.startsWith("/api/control/summary")) return jsonResponse({ ...summary, groups: [] });
      if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, { ...summary, groups: [] }));
      if (url === LOOKUP_PATH) {
        lookups.push(url);
        return jsonResponse({ error: { code: "group-not-found", message: "No control group was found.", commandRevision: null, evidenceIds: [], retryable: false } }, 404);
      }
      return fallback(input, init);
    });
    const first = render(<App />);
    await screen.findByText(/The task group no longer exists; this operation's outcome cannot be confirmed/);
    expect(lookups).toEqual([LOOKUP_PATH]);
    // Ruling: human 「这次批准改写所有必要的判据」 (tester round 2026-10-28, controller session a9f9d6de, final pass): App writes the ids in an
    // effect after the render (App.tsx writeUncertainCommands), so these reads wait for it, as the other cases here already do;
    // asserting right after the text raced the effect under a loaded run. mutation: drop the effect's write -> never parked, red
    await waitFor(() => expect(readUncertainCommands(window.sessionStorage)).toEqual([{ groupId: GROUP, commandId: COMMAND, parked: true, dismissed: false, reason: "group-missing" }]));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(readUncertainCommands(window.sessionStorage)[0]?.dismissed).toBe(true));
    expect(screen.queryByText(/The task group no longer exists; this operation's outcome cannot be confirmed/)).toBeNull();
    first.unmount();
    render(<App />);
    await screen.findByText("Dismissed uncertain operations");
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(lookups).toEqual([LOOKUP_PATH]);
    expect(storedIds()).toEqual([COMMAND]);
    expect(posts).toEqual([]);
    // A separate visible parked item can be checked explicitly after reload.
    fireEvent.click(screen.getByText("Dismissed uncertain operations"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(lookups).toHaveLength(2));
    expect(posts).toEqual([]);
  });

  it("resumes ordinary retry after a manual check meets a temporary error", async () => {
    const fallback = globalThis.fetch;
    const retained = { schema: "orca-command-lookup-v1", originalStatus: 202, body: {
      schema: "orca-command-success-v1", commandId: COMMAND, actorId: "human", verb: "start", target: { kind: "group", groupId: GROUP },
      commandRevision: 7, projectionSeq: 5, effectivePayloadHash: "1".repeat(64), authorityCommandHash: "2".repeat(64),
      result: { kind: "scheduled", operation: "start", wakeId: "wake-1" },
    } };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/control/summary")) return jsonResponse({ ...summary, groups: [] });
      if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, { ...summary, groups: [] }));
      if (url === LOOKUP_PATH) {
        lookups.push(url);
        if (lookups.length === 1) return jsonResponse({ error: { code: "group-not-found", message: "No group", commandRevision: null, evidenceIds: [], retryable: false } }, 404);
        if (lookups.length === 2) return new Response(null, { status: 503 });
        return jsonResponse(retained);
      }
      return fallback(input, init);
    });
    render(<App />);
    await screen.findByText(/The task group no longer exists; this operation's outcome cannot be confirmed/);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(lookups).toHaveLength(2));
    expect(storedIds()).toEqual([COMMAND]);
    await waitFor(() => expect(storedIds()).toEqual([]), { timeout: 3_500 });
    expect(lookups).toHaveLength(3);
  });
  it("keeps the id when the lookup itself could not conclude", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the refusal and the pending line are Task control's; the page opens there.
    window.location.hash = "#tasks";
    render(<App />);
    await waitFor(() => expect(lookups).toEqual([LOOKUP_PATH]));
    lookupGate.release(new Response(null, { status: 503 }));

    // The refusal the failed lookup surfaced, which is also the point the page has
    // settled: asserting the id survives before this would pass on a race.
    await screen.findByText(/http-503/);
    // Load-bearing: the id must still be there for the next tick to look up
    // again. It goes red when App erases a command whose lookup could not conclude.
    expect(pendingLine()).not.toBeNull();
    expect(storedIds()).toEqual([COMMAND]);
  });

  it("drops the id only when the server says no result was ever retained", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the helper opens Task control, where the pending line is.
    await renderWaitingOnReloadedCommand();
    lookupGate.release(jsonResponse({ error: { code: "command-result-not-found", message: "No retained command result was found.", commandRevision: 6, evidenceIds: [], retryable: false } }, 404));

    await waitFor(() => expect(pendingLine()).toBeNull());
    await waitFor(() => expect(storedIds()).toEqual([])); // the write effect's race (Ruling line above)
  });

  it("drops the id when the lookup returns the command's retained result", async () => {
    // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the helper opens Task control, where the pending line is.
    await renderWaitingOnReloadedCommand();
    lookupGate.release(jsonResponse({ schema: "orca-command-lookup-v1", originalStatus: 202, body: {
      schema: "orca-command-success-v1", commandId: COMMAND, actorId: "human", verb: "start", target: { kind: "group", groupId: GROUP },
      commandRevision: 7, projectionSeq: 5, effectivePayloadHash: "1".repeat(64), authorityCommandHash: "2".repeat(64),
      result: { kind: "scheduled", operation: "start", wakeId: "wake-1" },
    } }));

    await waitFor(() => expect(pendingLine()).toBeNull());
    await waitFor(() => expect(storedIds()).toEqual([])); // the write effect's race (Ruling line above)
  });
});

it("D9 uses authenticated App roles and retains the original command id after losing its POST answer", async () => {
  // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- the group list is Task control's; the page opens there.
  window.sessionStorage.clear();
  const fallback = globalThis.fetch;
  const posted: { commandId: string; expectedRevision: number; payload: unknown }[] = [];
  const r = { ...groupView.runs[0]!, state: "blocked", outcome: "failed", unknownUsageSettlement: { generation: 1, highWater: 2, remaining: { work: amount(2), handoff: amount(3) }, allowed: true, refusalReason: null, acknowledge: "charge-remaining-grant" } };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/projects") return jsonResponse({ projects: [{ projectKey: "orca", controlRepoId: "orca" }] });
    if (url === `/api/control/groups/${GROUP}/settle-unknown-usage`) { posted.push(JSON.parse(String(init?.body))); throw new Error("lost answer"); }
    if (url.startsWith(`/api/control/groups/${GROUP}/commands/`)) return new Response(null, { status: 503 });
    if (url === `/api/control/groups/${GROUP}`) return jsonResponse({ ...groupView, runs: [r] });
    return fallback(input, init);
  });
  try {
    window.location.hash = "#tasks";
    render(<AccountContext.Provider value={{ user: { id: "owner", name: "Owner", roles: ["owner"], mustChangePassword: false }, expiresAt: Date.now() + 86400000, sessionDays: 1 }}><App /></AccountContext.Provider>);
    fireEvent.click(await screen.findByRole("button", { name: "g · running" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Runs and evidence" }));
    fireEvent.click(await screen.findByRole("button", { name: "Settle unknown usage" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "I understand and approve this charge" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm irreversible settlement" }));
    await screen.findByText(/lost answer/);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.payload).toEqual({ taskId: "a", runId: "run-a", generation: 1, acknowledge: "charge-remaining-grant" });
    expect(storedIds()).toEqual([posted[0]!.commandId]);
    expect(readUncertainCommands(window.sessionStorage)[0]).toMatchObject({
      groupId: GROUP, commandId: posted[0]!.commandId, verb: "settle-unknown-usage", payload: posted[0]!.payload,
    });
    expect(pendingLine()).not.toBeNull();
  } finally { vi.unstubAllGlobals(); }
});
