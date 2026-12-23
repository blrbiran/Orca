// @vitest-environment jsdom
/**
 * The budget editor's allocation table: what a person types, and nothing an estimate offered. Spec
 * 2026-12-21-retire-estimate-history-forecast-design.md D1 (ruling: the single-call estimate spec §7 suggestion column,
 * "use N", "Apply row", "Apply all", "Re-estimate" and the rationale left with the estimate step): each row has its
 * owner, bucket, state and dimension cells only.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetEditor, DIMENSIONS, budgetFieldKey, editedOperations } from "../src/BudgetEditor.js";
import type { Amount, ControlConfigV1, GroupViewV1 } from "../src/controlTypes.js";
import { progressText } from "../src/TaskDetail.js";
import { WORK_ITEM_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const human = { provenance: "human", estimateId: null } as const;
const provenance = { tokens: human, activeMs: human, attempts: human, sessions: human };
const system = { provenance: "system", estimateId: null } as const;
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-26T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const PLAN = "a".repeat(64);
const view = (over: Partial<GroupViewV1> = {}): GroupViewV1 => ({ ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 1,
  summary: { groupId: "g", repoId: "orca", state: "draft", commandRevision: 3, projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1,
  plan: { repoId: "orca", planId: "plan-demo", planHash: PLAN, goal: "Ship", successConditions: ["passes"] },
  proposal: { state: "editable", proposalVersion: 2, planHash: PLAN, budgetMode: null, contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: null },
  ledger: { groupLimit: amount(90_000), used: amount(0), committedRemaining: amount(4_300), explicitUnallocatedReserve: amount(6_000), budgetDeficit: amount(0), usageUnknown: false, unmeteredRuns: 0 },
  allocations: [
    { ownerKind: "task", ownerId: "a", bucket: "work", state: "draft-encumbered", amount: amount(3_000), fieldProvenance: provenance },
    { ownerKind: "task", ownerId: "a", bucket: "handoff", state: "draft-encumbered", amount: amount(300), fieldProvenance: provenance },
    { ownerKind: "goal-review", ownerId: "g:goal-review", bucket: "review", state: "draft-encumbered", amount: amount(1_000), fieldProvenance: provenance },
    { ownerKind: "reserve", ownerId: "g:reserve", bucket: "reserve", state: "draft-encumbered", amount: amount(6_000), fieldProvenance: { tokens: system, activeMs: system, attempts: system, sessions: system } },
  ],
  workItems: [{ ...WORK_ITEM_DEFAULTS, taskId: "a", status: "draft", dependencyTaskIds: [], targetVersion: 1, configHash: null, originalContractHash: "e".repeat(64), derivedContractHash: null, currentRunId: null, pendingRunId: null, lineageRunIds: [] }],
  runs: [], checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
  ...over,
});
afterEach(cleanup);

describe("the allocation table (spec 2026-12-21 D1)", () => {
  // mutation: restore a per-row suggestion cell or any Use/Apply/Re-estimate control -> red
  it("has no suggestion cell, no apply or re-estimate control and no rationale", () => {
    const { container } = render(<BudgetEditor view={view()} config={config} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
    expect([...container.querySelectorAll("tbody tr")].map((row) => row.querySelectorAll("td").length)).toEqual(view().allocations.map(() => 3 + DIMENSIONS.length));
    expect(container.querySelectorAll("thead th")).toHaveLength(3 + DIMENSIONS.length);
    expect(screen.queryAllByRole("button").map((button) => button.textContent).filter((text) => /^(use |Apply|Re-estimate)/.test(text ?? ""))).toEqual([]);
    expect(container.querySelectorAll("details:not(.budget-allocations)")).toHaveLength(0);
  });
});

it("clears an explicit task ceiling to unlimited and sends null rather than zero",()=>{
 const initial=view();const target={scope:"task" as const,taskId:"a",allocation:"work" as const,dimension:"tokens" as const};
 const key=budgetFieldKey("g",target),drafts:Record<string,string>={};
 render(<BudgetEditor view={initial} config={config} drafts={drafts} onDraft={(k,v)=>{drafts[k]=v;}} onCommand={vi.fn()}/>);
 fireEvent.change(screen.getByLabelText(/^a work tokens/),{target:{value:""}});
 expect(editedOperations(initial,drafts)).toEqual([{target,value:null,provenance:"human"}]);
});
it("shows unlimited separately from finite used tokens and clears a externally removed ceiling",()=>{
 const initial=view();initial.ledger.groupLimit.tokens=null;initial.ledger.explicitUnallocatedReserve.tokens=null;initial.allocations[0]!.amount.tokens=null;
 const {rerender}=render(<BudgetEditor view={initial} config={config} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()}/>);
 expect((screen.getByLabelText(/^a work tokens/) as HTMLInputElement).value).toBe("");
 expect(screen.getAllByText(/Unlimited/).length).toBeGreaterThan(0);
 const finite=structuredClone(initial);finite.allocations[0]!.amount.tokens=500;
 rerender(<BudgetEditor view={finite} config={config} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()}/>);
 expect((screen.getByLabelText(/^a work tokens/) as HTMLInputElement).value).toBe("500");
 rerender(<BudgetEditor view={initial} config={config} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()}/>);
 expect((screen.getByLabelText(/^a work tokens/) as HTMLInputElement).value).toBe("");
});

it("shows finite used tokens for an unlimited ceiling without a percentage",()=>{
 const text=progressText({runId:"r",step:"execute",attempt:{current:1,max:3},tokens:{used:3_200_000,grant:null},lastTransitionAt:null});
 // Issue #84: the used figure is short (was "3200000").
 expect(text).toContain("3.2M tokens used");expect(text).toContain("unlimited");expect(text).not.toContain("%");
});
