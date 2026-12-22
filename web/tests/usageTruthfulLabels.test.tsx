// @vitest-environment jsdom
/**
 * #777 Task 2: the runs table labels ledger usage as booked, unknown work as unknown rather than zero, an approximate
 * floor separately from booked used tokens (numeric or null), and an observed lower bound separately. Fixtures follow
 * usageFloorRun.test.tsx / driverRetry.test.tsx; no wire schema fields are added.
 */
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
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

afterEach(async () => { cleanup(); await i18n.changeLanguage("en"); });

const mount = (runs: RunViewV1[]) => render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "runs", taskId: null, runId: null }}
  view={view(runs)} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
const row = (runId: string): HTMLElement => document.querySelector<HTMLElement>(`tr[data-run-id="${runId}"]`)!;

describe("the runs table names what usage is and is not known (#777)", () => {
  it("labels booked usage, unknown work, numeric/null approximate floors and lower bounds separately", () => {
    const ordinary = run({ runId: "run-ordinary", state: "settled-restartable", used: amount(9_544) });
    const unknown = run({ runId: "run-unknown", state: "blocked", used: amount(0), usageUnknown: true });
    const numeric = run({ runId: "run-numeric", state: "settled-restartable", used: amount(1_500), usageApproximate: { floorTokens: 1_234 } });
    const noFloor = run({ runId: "run-no-floor", state: "settled-restartable", used: amount(0), usageApproximate: { floorTokens: null } });
    const lower = run({ runId: "run-lower", state: "settled-restartable", used: amount(1_500), usageLowerBound: 1_234 });
    mount([ordinary, unknown, numeric, noFloor, lower]);

    // Ordinary booked value: labelled booked, not provider-attested, with the exact used number in its title.
    const ordinaryCell = within(row("run-ordinary"));
    expect(ordinaryCell.getByTestId("usage-booked").textContent).toBe("booked");
    expect(ordinaryCell.getByTestId("usage-booked").getAttribute("title")).toBe("Booked to the ledger; not provider-attested spend.");
    expect(ordinaryCell.getByText("9.5K").getAttribute("title")).toBe("9,544");
    expect(row("run-ordinary").textContent).not.toMatch(/provider-reported|reported by the provider/i);

    // Unknown work is unknown, not a zero usage total.
    const unknownCell = within(row("run-unknown"));
    expect(unknownCell.getByTestId("usage-unknown").textContent).toBe("usage unknown (not zero)");
    expect(unknownCell.queryByTestId("usage-booked")).toBeNull();

    // Numeric floor: used.tokens (1,500) != floorTokens (1,234); both remain observable and the floor is not exact.
    const numericCell = within(row("run-numeric"));
    expect(numericCell.getByText("1.5K").getAttribute("title")).toBe("1,500");
    expect(numericCell.getByTestId("usage-approximate").textContent).toBe("observed floor at least 1,234 tokens (usage not reported; not an exact total)");
    expect(numericCell.getByTestId("usage-booked")).toBeTruthy();

    // Null floor: booked 0 stays booked, while the floor is explicitly unknown and never "at least 0".
    const noFloorCell = within(row("run-no-floor"));
    expect(noFloorCell.getByText("0").getAttribute("title")).toBe("0");
    expect(noFloorCell.getByTestId("usage-approximate").textContent).toBe("observed floor unknown (usage not reported; booked zero is not proof of zero)");
    expect(row("run-no-floor").textContent).not.toContain("at least 0");

    // Lower bound is its own observed note, separate from booked used tokens.
    const lowerCell = within(row("run-lower"));
    expect(lowerCell.getByText("1.5K").getAttribute("title")).toBe("1,500");
    expect(lowerCell.getByTestId("usage-lower-bound").textContent).toBe("observed lower bound: at least 1,234 tokens");
  });

  it("uses the same truthful labels in Chinese", async () => {
    await i18n.changeLanguage("zh");
    const numeric = run({ runId: "run-numeric", state: "settled-restartable", used: amount(1_500), usageApproximate: { floorTokens: 1_234 } });
    const unknown = run({ runId: "run-unknown", state: "blocked", used: amount(0), usageUnknown: true });
    const lower = run({ runId: "run-lower", state: "settled-restartable", used: amount(1_500), usageLowerBound: 1_234 });
    mount([numeric, unknown, lower]);
    expect(within(row("run-unknown")).getByTestId("usage-unknown").textContent).toBe("用量未知（不为零）");
    expect(within(row("run-numeric")).getByTestId("usage-booked").textContent).toBe("入账");
    expect(within(row("run-numeric")).getByTestId("usage-booked").getAttribute("title")).toBe("记入台账；不能证明服务商上报的实际消耗。");
    expect(within(row("run-numeric")).getByTestId("usage-approximate").textContent).toBe("观测下限至少 1,234 个 token（用量未上报；不是精确总数）");
    expect(within(row("run-lower")).getByTestId("usage-lower-bound").textContent).toBe("观测下限：至少 1,234 个 token");
  });
});
