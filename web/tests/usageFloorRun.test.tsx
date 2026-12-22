// @vitest-environment jsdom
/**
 * Spec 2026-11-03 soft-mode approximate usage: the runs table marks a booked floor. Fixtures as web/tests/driverRetry.test.tsx.
 * (Spec 2026-12-21-retire-estimate-history-forecast-design.md D1: the estimate run's charge-retry of §9 R1 left with the
 * estimate step; migration 29 refuses while an estimate run is active, so none is ever blocked on unknown usage.)
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import type { Amount, ControlConfigV1, GroupViewV1, RunViewV1 } from "../src/controlTypes.js";
import { RUN_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-25T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const run = (over: Partial<RunViewV1>): RunViewV1 => ({ ...RUN_DEFAULTS,
  runId: "run-a", taskId: "a", estimateId: null, generation: 1, state: "running", phase: "work", claimOrdinal: 1, providerAttemptOrdinal: 1,
  profile: { profileId: "all", profileHash: "b".repeat(64) }, used: amount(10), remaining: amount(90), failureCode: null, evidenceIds: [], ...over,
});
const view = (runs: RunViewV1[]): GroupViewV1 => ({ ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4,
  summary: { groupId: "g", repoId: "orca", state: "running", commandRevision: 6, projectionSeq: 4, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1, plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["done"] },
  proposal: { state: "confirmed", proposalVersion: 2, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: {
    estimator: { profileId: "all", profileHash: "b".repeat(64) }, worker: { profileId: "all", profileHash: "b".repeat(64) },
    handoff: { profileId: "all", profileHash: "b".repeat(64) }, goalReview: { profileId: "all", profileHash: "b".repeat(64) } }, executionSnapshotHash: "c".repeat(64) },
  ledger: { groupLimit: amount(9_000_000), used: amount(10), committedRemaining: amount(3_000_000), explicitUnallocatedReserve: amount(5_999_990), budgetDeficit: amount(0), usageUnknown: false, unmeteredRuns: 0 },
  allocations: [], workItems: [], runs, checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
});

afterEach(cleanup);

// Spec 2026-11-03 soft-mode approximate usage (session 43913afc): a run whose usage the tool did not report, in a group with
// no token limit, is booked at its floor and goes on; the runs table says the figure is a floor, never a reported number.
describe("a run whose usage is a booked floor", () => {
  // mutation: drop the badge -> no usage-approximate -> red; swap the two texts -> wrong words -> red
  it("marks the used figure as at least, and says when not even a floor was observed", () => {
    const withFloor = run({ runId: "run-f", state: "settled-restartable", used: amount(1_234), usageApproximate: { floorTokens: 1_234 } });
    const noFloor = run({ runId: "run-n", state: "settled-restartable", used: amount(0), usageApproximate: { floorTokens: null } });
    const plain = run({ runId: "run-p", state: "settled-restartable" });
    render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "runs", taskId: null, runId: null }} view={view([withFloor, noFloor, plain])} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
    expect(screen.getAllByTestId("usage-approximate").map((badge) => badge.textContent)).toEqual([
      "observed floor at least 1,234 tokens (usage not reported; not an exact total)",
      "observed floor unknown (usage not reported; booked zero is not proof of zero)",
    ]);
  });
});
