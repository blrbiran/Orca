// @vitest-environment jsdom
/**
 * Agent selection spec §6.4 step 3 (§12 C4), plan W5-M9 / review P11: a confirmation carries the hash of the
 * selections the operator saw. Until the panel has previewed them (plan T15 wires the preview) the Confirm button
 * must send nothing -- a confirmation without a selectionsHash would be refused by the server anyway, and sending
 * one bound to no preview is exactly what the hash exists to prevent.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetEditor } from "../src/BudgetEditor.js";
import { pickOption } from "./selectControl.js";
import type { Amount, ControlConfigV1, GroupViewV1 } from "../src/controlTypes.js";
import { WORK_ITEM_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const provenance = { tokens: { provenance: "human", estimateId: null }, activeMs: { provenance: "human", estimateId: null }, attempts: { provenance: "human", estimateId: null }, sessions: { provenance: "human", estimateId: null } } as const;
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-26T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const view: GroupViewV1 = { ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 1,
  summary: { groupId: "g", repoId: "orca", state: "draft", commandRevision: 3, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1,
  plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["passes"] },
  proposal: { state: "editable", proposalVersion: 2, planHash: "a".repeat(64), budgetMode: null, contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: null },
  ledger: { groupLimit: amount(9_000), used: amount(0), committedRemaining: amount(3_000), explicitUnallocatedReserve: amount(6_000), budgetDeficit: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, usageUnknown: false, unmeteredRuns: 0 },
  allocations: [{ ownerKind: "task", ownerId: "a", bucket: "work", state: "draft-encumbered", amount: amount(3_000), fieldProvenance: provenance }],
  workItems: [{ ...WORK_ITEM_DEFAULTS, taskId: "a", status: "draft", dependencyTaskIds: [], targetVersion: 1, configHash: null, originalContractHash: "e".repeat(64), derivedContractHash: null, currentRunId: null, pendingRunId: null, lineageRunIds: [] }],
  estimates: [], runs: [], checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
};

afterEach(cleanup);

describe("confirming needs the previewed selectionsHash (agent selection spec §6.4 step 3)", () => {
  it("allows explicit execution profiles and budget mode with no estimator default", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the budget mode and the three profiles picked are the ones the confirmation carries
    const onCommand = vi.fn();
    render(<BudgetEditor view={view} config={{ ...config, defaults: null }} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} selectionsHash={"9".repeat(64)} />);
    await pickOption(screen.getByRole("combobox", { name: "Budget mode" }), "soft");
    for (const name of ["Worker profile", "Handoff profile", "Goal review profile"]) await pickOption(screen.getByRole("combobox", { name }), "all");
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "confirm", payload: {
      budgetMode: "soft", profileIds: { estimator: null, worker: "all", handoff: "all", goalReview: "all" },
      profileHashes: { estimator: null, worker: "b".repeat(64), handoff: "b".repeat(64), goalReview: "b".repeat(64) },
    } });
  });
  it("does not send a confirmation when no selectionsHash was previewed", () => {
    const onCommand = vi.fn();
    render(<BudgetEditor view={view} config={config} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("sends the previewed selectionsHash with the confirmation", () => {
    const onCommand = vi.fn();
    render(<BudgetEditor view={view} config={config} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} selectionsHash={"9".repeat(64)} />);
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "confirm", groupId: "g", payload: { selectionsHash: "9".repeat(64), proposalVersion: 2 } });
  });
});

// Kanban spec 2026-10-20 §3.1 (session 9ec98639): confirming says it starts the group; "Confirm only" sends hold.
describe("start on confirm (kanban spec §3.1)", () => {
  it("says confirming starts the group; the default confirm sends no hold, and Confirm only sends hold: true", () => {
    const onCommand = vi.fn();
    render(<BudgetEditor view={view} config={config} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} selectionsHash={"9".repeat(64)} />);
    expect(screen.getByTestId("confirm-starts-note").textContent).toBe("Confirming starts this group on its own as soon as a slot is free.");
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    // mutation: the default button passes hold -> "hold" in the payload, red
    expect(Object.hasOwn(onCommand.mock.calls[0]![0].payload, "hold")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm only, don't run yet" }));
    expect(onCommand.mock.calls[1]![0]).toMatchObject({ verb: "confirm", payload: { hold: true, selectionsHash: "9".repeat(64) } });
  });
});

// Tester #479 (controller decision, session 5d3d0c09): a limit below the goal-review and handoff allocations it pays first
// is refused on confirm unless the person accepts the shortfall; Web says so and offers that choice explicitly.
describe("a limit below the goal-review and handoff allocations (#479)", () => {
  const short: GroupViewV1 = { ...view, allocations: [...view.allocations,
    { ownerKind: "goal-review", ownerId: "g:goal-review", bucket: "review", state: "draft-encumbered", amount: amount(6_000), fieldProvenance: provenance },
    { ownerKind: "task", ownerId: "a", bucket: "handoff", state: "draft-encumbered", amount: amount(3_001), fieldProvenance: provenance }] };
  it("names the shortfall, holds Confirm until it is accepted, then sends acceptShortfall", () => {
    const onCommand = vi.fn();
    render(<BudgetEditor view={short} config={config} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} selectionsHash={"9".repeat(64)} />);
    // mutation: drop the shortfall note -> not found, red
    expect(screen.getByTestId("limit-below-allocations").textContent).toContain("The group limit (9,000) is below its goal-review and handoff allocations (9,001)");
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Accept the shortfall/ }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    // mutation: drop acceptShortfall from the payload -> the server refuses it, red here
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "confirm", payload: { acceptShortfall: true } });
  });
  it("at exactly the limit there is no note and the confirm carries no acceptShortfall", () => {
    const onCommand = vi.fn();
    const equal: GroupViewV1 = { ...short, allocations: short.allocations.map((a) => a.bucket === "handoff" ? { ...a, amount: amount(3_000) } : a) };
    render(<BudgetEditor view={equal} config={config} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} selectionsHash={"9".repeat(64)} />);
    expect(screen.queryByTestId("limit-below-allocations")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand.mock.calls[0]![0].payload).not.toHaveProperty("acceptShortfall");
  });
});
