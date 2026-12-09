// @vitest-environment jsdom
/**
 * Agent selection spec §6.4/§6.8 (T15): the proposal view's agent editing. Every resolved field says which
 * layer it came from; a slot ccloop refused (or could not answer for now) is red with ccloop's code; the
 * confirm carries the hash of the resolution on screen, and only for the proposal version that resolution
 * was made for.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { agentField } from "./agentFieldControl.js";
import { optionsOf, shownText } from "./selectControl.js";
import { controlCommandPath } from "../src/controlApi.js";
import type {
  AgentSelectionPreviewV1, AgentSelectionV1, AgentsViewV1, Amount, ControlConfigV1, FrozenSlotV1, GroupViewV1, OperatorPreferencesV1, SelectionProvenanceV1,
} from "../src/controlTypes.js";
import { WORK_ITEM_DEFAULTS, GROUP_VIEW_DEFAULTS } from "./fixtures/board.js";

afterEach(() => cleanup());

const amount = (tokens: number): Amount => ({ tokens, activeMs: tokens * 10, attempts: 1, sessions: 1 });
const capability = { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null } as const;
const config: ControlConfigV1 = {
  schema: "orca-control-config-v1", epoch: "epoch-a", repositories: [{ repoId: "orca", displayName: "Orca" }],
  plans: [{ planId: "plan-demo", repoId: "orca", displayName: "Demo plan" }],
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-09-26T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const agents: AgentsViewV1 = {
  schema: "orca-agents-view-v1",
  installations: [
    { id: "claude", kind: "claude", defaults: { model: "claude-opus-5-5", contextWindow: "agent-default" }, contextOptions: ["agent-default", 1_000_000], version: "2.1.282" },
    { id: "codex", kind: "codex", defaults: { model: "gpt-6-sol", contextWindow: "agent-default" }, contextOptions: ["agent-default"], version: "0.155.1" },
  ],
};
const claude: AgentSelectionV1 = { agent: "claude", model: "claude-opus-5-5", contextWindow: "agent-default" };
const frozen = (selection: AgentSelectionV1, provenance: SelectionProvenanceV1): FrozenSlotV1 => ({
  selection, configHash: "e".repeat(64), timeoutMs: 120_000, killGraceMs: 5_000, capabilities: capability, partial: { agent: selection.agent }, provenance,
});
const HASH = "f".repeat(64);
const resolvedPreview = (over: Partial<AgentSelectionPreviewV1> = {}): AgentSelectionPreviewV1 => ({
  schema: "orca-agent-selection-preview-v1", groupId: "g", proposalVersion: 3, groupOverrides: {}, taskOverrides: { a: null, b: { agent: "codex" } },
  // Ruling review R7: the plan's layers ride along with the preview; this fixture's plan names none.
  planLayers: { group: {}, tasks: { a: null, b: null } },
  slots: [
    { key: "reconcile", slot: "reconcile", taskId: null, outcome: { kind: "resolved", frozen: frozen(claude, { agent: "operator", model: "descriptor", contextWindow: "descriptor" }) } },
    { key: "task:a", slot: "worker", taskId: "a", outcome: { kind: "resolved", frozen: frozen(claude, { agent: "operator", model: "operator-agent", contextWindow: "descriptor" }) } },
    { key: "task:b", slot: "worker", taskId: "b", outcome: { kind: "resolved", frozen: frozen({ agent: "codex", model: "gpt-6-sol", contextWindow: "agent-default" }, { agent: "task", model: "descriptor", contextWindow: "descriptor" }) } },
  ],
  selectionsHash: HASH, ...over,
});
const rejectedPreview = (): AgentSelectionPreviewV1 => {
  const base = resolvedPreview({ taskOverrides: { a: null, b: { agent: "codex", contextWindow: 1_000_000 } } });
  return { ...base, slots: [base.slots[0]!, base.slots[1]!, { key: "task:b", slot: "worker", taskId: "b", outcome: { kind: "rejected", code: "agent-context-unsupported" } }], selectionsHash: null };
};
const unavailablePreview = (): AgentSelectionPreviewV1 => {
  const base = resolvedPreview();
  return { ...base, slots: [base.slots[0]!, base.slots[1]!, { key: "task:b", slot: "worker", taskId: "b", outcome: { kind: "unavailable", code: "control-peer-exit" } }], selectionsHash: null };
};
const workItem = (taskId: string, over: Partial<GroupViewV1["workItems"][number]> = {}): GroupViewV1["workItems"][number] => ({ ...WORK_ITEM_DEFAULTS,
  taskId, status: "draft", dependencyTaskIds: [], targetVersion: 1, configHash: null, originalContractHash: "e".repeat(64), derivedContractHash: null,
  currentRunId: null, pendingRunId: null, lineageRunIds: [], ...over,
});
const view = (over: Partial<GroupViewV1> = {}): GroupViewV1 => ({ ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4,
  summary: { groupId: "g", repoId: "orca", state: "draft", commandRevision: 6, projectionSeq: 4, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1, plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["done"] },
  proposal: { state: "editable", proposalVersion: 3, planHash: "a".repeat(64), budgetMode: null, contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: null },
  ledger: { groupLimit: amount(9_000_000), used: amount(0), committedRemaining: amount(0), explicitUnallocatedReserve: amount(9_000_000), budgetDeficit: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, usageUnknown: false, unmeteredRuns: 0 },
  allocations: [], workItems: [workItem("a"), workItem("b")], estimates: [], runs: [], checkpoints: [], handoffRequests: [], stop: null, recoveryBlockers: [], recentCommandIds: [],
  ...over,
});
const renderView = (props: { view?: GroupViewV1; preview?: AgentSelectionPreviewV1 | null; drafts?: Record<string, string>; onCommand?: Mock<(...args: any[]) => any>; preferences?: OperatorPreferencesV1 }) =>
  render(<ControlGroupView view={props.view ?? view()} config={config} uncertain={[]} drafts={props.drafts ?? {}} onDraft={vi.fn()} onCommand={props.onCommand ?? vi.fn()} agents={agents} preview={props.preview === undefined ? resolvedPreview() : props.preview} agentPreferences={props.preferences} />);
const row = (container: HTMLElement, key: string): HTMLElement => container.querySelector(`tr[data-slot="${key}"]`) as HTMLElement;
// Session b999cc81: the context picker is read as a person reads it (its offered names, in order); each name is mapped
// back to the context value it stands for, and a name with no mapping fails the criterion.
const CONTEXT_OF_NAME: Record<string, string> = { inherit: "", "agent default": "agent-default", "1000000 tokens": "1000000" };
const options = async (container: HTMLElement, name: string): Promise<string[]> =>
  (await optionsOf(agentField(container, name.replace(/:context$/, ""), "context"))).map(([label]) => {
    const value = CONTEXT_OF_NAME[label];
    if (value === undefined) throw new Error(`unmapped context option ${label}`);
    return value;
  });

describe("agent selection in the proposal view (agent selection spec §6.8)", () => {
  it("shows the blocked estimate's selected-Agent compatibility reason locally", () => {
    const estimate: GroupViewV1["estimates"][number] = {
      estimateId: "estimate-1", estimateVersion: 1, state: "blocked-capability", profile: { profileId: "all", profileHash: "b".repeat(64) },
      mode: "soft", requestHash: null, outputHash: null, output: null, reasonCode: "estimate-blocked-capability",
      compatibilityReasonCodes: ["single-call-unavailable"],
    };
    const { container } = renderView({ view: view({ estimates: [estimate] }) });
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #219/R1: only the selected region is rendered; the
    // estimate lines are in Technical, so it is opened before they are read.
    fireEvent.click(screen.getByRole("tab", { name: "Technical details" }));
    expect(container.textContent).toContain("single-call-unavailable");
  });
  it("names the concrete inherited value and source beside task fields", () => {
    const { container } = renderView({});
    const fields = container.querySelector('fieldset[aria-label="Task a"]') as HTMLElement;
    expect(fields.textContent).toContain("inherit claude from operator");
    expect(fields.textContent).toContain("inherit claude-opus-5-5 from operator-agent");
    expect(fields.textContent).toContain("inherit agent default from descriptor");
  });
  it("uses the server's group primary preview for estimator inheritance labels", () => {
    const primary = frozen({ agent: "claude", model: "claude-fable-5", contextWindow: 1_000_000 },
      { agent: "group-primary", model: "group-primary", contextWindow: "group-primary" });
    const preview = resolvedPreview({ rolePreviews: { worker: { kind: "resolved", frozen: primary }, estimator: { kind: "resolved", frozen: primary } } });
    const { container } = renderView({ preview });
    const fields = container.querySelector('fieldset[aria-label="Group estimator"]') as HTMLElement;
    expect(fields.textContent).toContain("inherit claude from group primary");
    expect(fields.textContent).toContain("inherit claude-fable-5 from group primary");
    expect(fields.textContent).toContain("inherit 1000000 tokens from group primary");
  });
  it("retains an unsupported task context draft and disables submitting that layer", () => {
    const { container } = renderView({ drafts: { "g:agent:task:b:context": "1000000" } });
    const task = row(container, "task:b");
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the unsupported draft stays shown in task b's context picker
    expect(shownText(agentField(task, "g:agent:task:b", "context"))).toBe("1000000");
    // The pickers are buttons now (role=combobox); the layer's first real button is its submit.
    expect((task.querySelector("button:not([role=combobox])") as HTMLButtonElement).disabled).toBe(true);
    expect(task.querySelector('[role="alert"]')?.textContent).toMatch(/context/i);
  });

  it("switches a group Agent without carrying the previous installation's model or context", () => {
    const onCommand = vi.fn();
    const { container } = renderView({ onCommand, preferences: { defaultAgent: "claude", perAgent: {} },
      preview: resolvedPreview({ groupOverrides: { worker: { agent: "claude", model: "claude-m", contextWindow: 1_000_000 } } }),
      drafts: { "g:agent:group:worker:agent": "codex" } });
    expect((container.querySelector('input[name="g:agent:group:worker:model"]') as HTMLInputElement).value).toBe("");
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): after the agent switch the context picker shows inherit (value "") again
    expect(shownText(agentField(container, "g:agent:group:worker", "context"))).toBe("inherit");
    fireEvent.click(screen.getByRole("button", { name: "Set group worker agent" }));
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ payload: { partial: { agent: "codex" } } });
  });
  it("shows each task's resolved agent, model and context with the layer each came from", () => {
    const { container } = renderView({});
    const a = row(container, "task:a").textContent!;
    expect(a).toContain("claude from operator");
    expect(a).toContain("claude-opus-5-5 from operator-agent");
    expect(a).toContain("agent default from descriptor");
    expect(row(container, "task:b").textContent).toContain("codex from task");
    expect(row(container, "reconcile").textContent).toContain("claude from operator");
  });

  it("shows a slot ccloop refused in red with ccloop's code, and offers no confirm", () => {
    const { container } = renderView({ preview: rejectedPreview() });
    const cell = row(container, "task:b").querySelector('[role="alert"]') as HTMLElement;
    expect(cell.textContent).toContain("agent-context-unsupported");
    expect(cell.textContent).toContain("rejected");
    expect(cell.style.color).toBe("red");
    expect((screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a slot ccloop could not answer for now in red with the code, worded as unavailable rather than refused, and offers no confirm", () => {
    const { container } = renderView({ preview: unavailablePreview() });
    const cell = row(container, "task:b").querySelector('[role="alert"]') as HTMLElement;
    expect(cell.textContent).toContain("control-peer-exit");
    expect(cell.textContent).toContain("unavailable for now");
    expect(cell.textContent).not.toContain("rejected");
    expect(cell.style.color).toBe("red");
    expect((screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends proposal-set-agent for a task and for a group slot, bound to the revision and proposal version on screen", () => {
    const onCommand = vi.fn();
    renderView({ onCommand, drafts: {
      "g:agent:task:a:agent": "codex",
      "g:agent:group:reconcile:agent": "codex", "g:agent:group:reconcile:model": "gpt-6-sol",
    } });
    fireEvent.click(screen.getByRole("button", { name: "Set agent for task a" }));
    fireEvent.click(screen.getByRole("button", { name: "Set group reconcile agent" }));
    expect(onCommand.mock.calls.map(([action]) => action)).toEqual([
      { verb: "proposal-set-agent", groupId: "g", expectedRevision: 6, payload: { baseProposalVersion: 3, scope: { kind: "task", taskId: "a" }, partial: { agent: "codex" } } },
      { verb: "proposal-set-agent", groupId: "g", expectedRevision: 6, payload: { baseProposalVersion: 3, scope: { kind: "group", slot: "reconcile" }, partial: { agent: "codex", model: "gpt-6-sol" } } },
    ]);
  });

  it("clears a task's own layer with a null partial, not an empty one", () => {
    const onCommand = vi.fn();
    renderView({ onCommand });
    fireEvent.click(screen.getByRole("button", { name: "Clear agent for task b" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "proposal-set-agent", groupId: "g", expectedRevision: 6, payload: { baseProposalVersion: 3, scope: { kind: "task", taskId: "b" }, partial: null } });
    expect((screen.getByRole("button", { name: "Clear agent for task a" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // Wave 3 review, T15 item 3: a layer that names no agent inherits the one the layers BELOW it resolve to
  // (spec §6.3 slotLayers), so its context dropdown offers that agent's options -- not whatever some other
  // slot happened to resolve to.
  it("offers each layer's context over the agent that layer inherits from the layers below it", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): each layer's context picker offers exactly the inherited agent's options, in order
    const { container } = renderView({ preferences: { defaultAgent: "codex", perAgent: {}, estimator: { agent: "claude" } } });
    // worker: operator default (codex); estimator: operator-estimator (claude), never the group worker layer;
    // reconcile: operator default (codex) with no operator-reconcile or group worker agent; task a: group worker, else codex.
    expect(await options(container, "g:agent:group:worker:context")).toEqual(["", "agent-default"]);
    expect(await options(container, "g:agent:group:estimator:context")).toEqual(["", "agent-default", "1000000"]);
    expect(await options(container, "g:agent:group:reconcile:context")).toEqual(["", "agent-default"]);
    expect(await options(container, "g:agent:task:a:context")).toEqual(["", "agent-default"]);
    cleanup();
    // With no explicit estimator role, the group worker is also its primary baseline.
    const second = renderView({
      preferences: { defaultAgent: "codex", perAgent: {} },
      preview: resolvedPreview({ groupOverrides: { worker: { agent: "claude" } } }),
    }).container;
    expect(await options(second, "g:agent:group:reconcile:context")).toEqual(["", "agent-default", "1000000"]);
    expect(await options(second, "g:agent:task:a:context")).toEqual(["", "agent-default", "1000000"]);
    expect(await options(second, "g:agent:group:estimator:context")).toEqual(["", "agent-default", "1000000"]);
    cleanup();
    // An operator reconcile agent sits below the group layers of the reconcile slot only.
    const third = renderView({ preferences: { defaultAgent: "codex", perAgent: {}, reconcile: { agent: "claude" } } }).container;
    expect(await options(third, "g:agent:group:reconcile:context")).toEqual(["", "agent-default", "1000000"]);
    expect(await options(third, "g:agent:task:a:context")).toEqual(["", "agent-default"]);
  });

  it("confirms with the selectionsHash of the resolution on screen", () => {
    const onCommand = vi.fn();
    renderView({ onCommand });
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0]).toMatchObject({ verb: "confirm", groupId: "g", payload: { proposalVersion: 3, selectionsHash: HASH } });
  });

  it("does not confirm on a resolution made for another proposal version, and says it is re-reading", () => {
    const onCommand = vi.fn();
    const { container } = renderView({ onCommand, preview: resolvedPreview({ proposalVersion: 2 }) });
    const button = screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("for proposal v2");
  });

  it("shows a confirmed group's frozen selection from its work items and its reconcile slot, and no editing", () => {
    const { container } = renderView({
      preview: resolvedPreview({ proposalVersion: 2 }),
      view: view({
        summary: { groupId: "g", repoId: "orca", state: "ready", commandRevision: 7, projectionSeq: 5, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0 },
        proposal: { state: "confirmed", proposalVersion: 3, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: {
          estimator: { profileId: "all", profileHash: "b".repeat(64) }, worker: { profileId: "all", profileHash: "b".repeat(64) },
          handoff: { profileId: "all", profileHash: "b".repeat(64) }, goalReview: { profileId: "all", profileHash: "b".repeat(64) } }, executionSnapshotHash: "c".repeat(64) },
        workItems: [
          workItem("a", { status: "ready", configHash: "d".repeat(64), agent: { agent: "codex", model: "gpt-6-luna", contextWindow: "agent-default" }, agentProvenance: { agent: "task", model: "task", contextWindow: "descriptor" } }),
          workItem("b", { status: "ready", configHash: "d".repeat(64), agent: claude, agentProvenance: { agent: "operator", model: "descriptor", contextWindow: "descriptor" } }),
        ],
        agents: { reconcile: frozen({ agent: "claude", model: "claude-fable-5", contextWindow: 1_000_000 }, { agent: "operator-reconcile", model: "operator-reconcile", contextWindow: "group-reconcile" }) },
      }),
    });
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #219/R1: a ready group opens on Progress and the
    // other regions are not rendered, so Preparation, where the selection is, is opened first (and "no editing" below is
    // then read on a rendered editor, not an absent one).
    fireEvent.click(screen.getByRole("tab", { name: "Preparation" }));
    // Review P23 m2: the budget editor says "frozen at confirmation" too, so the text is looked for in this section only.
    expect(container.querySelector('section[aria-label="Agent selection"]')!.textContent).toContain("frozen at confirmation");
    expect(row(container, "task:a").textContent).toContain("gpt-6-luna from task");
    expect(row(container, "reconcile").textContent).toContain("claude-fable-5 from operator-reconcile");
    expect(row(container, "reconcile").textContent).toContain("1000000 tokens from group-reconcile");
    expect(screen.queryByRole("button", { name: /Set agent for task/ })).toBeNull();
  });

  it("routes proposal-set-agent to the group's proposal/agent path", () => {
    expect(controlCommandPath({ verb: "proposal-set-agent", groupId: "g", expectedRevision: 1, payload: { baseProposalVersion: 1, scope: { kind: "task", taskId: "a" }, partial: null } }))
      .toBe("/api/control/groups/g/proposal/agent");
  });
});

// Ruling review R7 (human ruling 2026-09-27): each level shows the plan's values under the panel's own layer; a field
// the operator leaves empty is not sent (it inherits the plan's value), and "ignore the plan's <field>" sends null.
describe("the plan's layer under the panel's at each level (ruling review R7)", () => {
  const withPlan = (over: Partial<AgentSelectionPreviewV1> = {}): AgentSelectionPreviewV1 => resolvedPreview({
    taskOverrides: { a: null, b: null },
    planLayers: { group: { worker: { agent: "codex", model: "gpt-6-plan" } }, tasks: { a: { model: "task-plan-model" }, b: null } },
    ...over,
  });
  const prefs: OperatorPreferencesV1 = { defaultAgent: "claude", perAgent: {} };
  const box = (container: HTMLElement, name: string): HTMLInputElement | null => container.querySelector(`input[type="checkbox"][name="${name}"]`);

  it("shows concrete value and source for Agent, model and context masked from the plan", () => {
    const inherited = frozen({ agent: "claude", model: "claude-fable-5", contextWindow: 1_000_000 },
      { agent: "operator", model: "operator-agent", contextWindow: "operator-agent" });
    const preview = withPlan({
      planLayers: { group: { worker: { agent: "codex", model: "gpt-6-plan", contextWindow: "agent-default" } }, tasks: { a: null, b: null } },
      groupOverrides: { worker: { agent: null, model: null, contextWindow: null } },
      rolePreviews: { worker: { kind: "resolved", frozen: inherited }, estimator: { kind: "resolved", frozen: inherited } },
    });
    const { container } = renderView({ preview, preferences: { defaultAgent: "claude", perAgent: { claude: { model: "claude-fable-5", contextWindow: 1_000_000 } } } });
    const fields = container.querySelector('fieldset[aria-label="Group worker"]') as HTMLElement;
    expect(fields.textContent).toContain("inherit claude from operator");
    expect(fields.textContent).toContain("inherit claude-fable-5 from operator-agent");
    expect(fields.textContent).toContain("inherit 1000000 tokens from operator-agent");
  });

  it("shows the plan's values with a box to ignore each, and sends a ticked one as null", () => {
    const onCommand = vi.fn();
    const { container } = renderView({ onCommand, preview: withPlan(), preferences: prefs, drafts: { "g:agent:task:a:mask:model": "1" } });
    expect(screen.getByText(/ignore the plan's agent \(codex\)/)).toBeTruthy();
    expect(screen.getByText(/ignore the plan's model \(gpt-6-plan\)/)).toBeTruthy();
    expect(box(container, "g:agent:task:a:mask:model")!.checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Set agent for task a" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand.mock.calls[0]![0].payload.partial).toEqual({ model: null });
  });

  it("sends only the field the operator set, leaving the plan's others to be inherited", () => {
    const onCommand = vi.fn();
    renderView({ onCommand, preview: withPlan(), preferences: prefs, drafts: { "g:agent:group:worker:model": "gpt-6-panel" } });
    fireEvent.click(screen.getByRole("button", { name: "Set group worker agent" }));
    expect(onCommand.mock.calls[0]![0].payload).toEqual({ baseProposalVersion: 3, scope: { kind: "group", slot: "worker" }, partial: { model: "gpt-6-panel" } });
  });

  it("sends agent null when the plan's agent is ignored, and offers the context of the agent below instead of the plan's", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the masked plan agent changes which contexts the picker offers, and null is what is sent
    const onCommand = vi.fn();
    const unmasked = renderView({ preview: withPlan(), preferences: prefs });
    expect(await options(unmasked.container, "g:agent:group:worker:context")).toEqual(["", "agent-default"]);
    unmasked.unmount();
    const { container } = renderView({ onCommand, preview: withPlan(), preferences: prefs, drafts: { "g:agent:group:worker:mask:agent": "1", "g:agent:group:worker:context": "1000000" } });
    expect(await options(container, "g:agent:group:worker:context")).toEqual(["", "agent-default", "1000000"]);
    fireEvent.click(screen.getByRole("button", { name: "Set group worker agent" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
    // The 1M window is sent: it is what the agent below (claude) can express, though the plan's codex cannot.
    expect(onCommand.mock.calls[0]![0].payload.partial).toEqual({ agent: null, contextWindow: 1_000_000 });
  });

  it("offers no box where the plan wrote nothing at that level", () => {
    const { container } = renderView({ preview: withPlan(), preferences: prefs });
    expect(container.querySelectorAll('input[type="checkbox"][name^="g:agent:task:b:mask:"]')).toHaveLength(0);
    expect(container.querySelectorAll('input[type="checkbox"][name^="g:agent:group:estimator:mask:"]')).toHaveLength(0);
  });

  it("shows a stored panel null as the plan's value ignored", () => {
    const { container } = renderView({ preview: withPlan({ taskOverrides: { a: { model: null }, b: null } }), preferences: prefs });
    const ticked = box(container, "g:agent:task:a:mask:model");
    expect(ticked).not.toBeNull();
    expect(ticked!.checked).toBe(true);
  });

  // ccloop error codes spec (2026-10-15) §4.6: a slot's ccloop code is explained beside it, and an estimate's reason too.
  it("explains a slot's ccloop code and an estimate's ccloop reason in words beside the code", () => {
    const base = resolvedPreview();
    const preview = { ...base, slots: [base.slots[0]!, base.slots[1]!, { key: "task:b", slot: "worker" as const, taskId: "b", outcome: { kind: "unavailable" as const, code: "omp-model-catalog-unavailable" } }], selectionsHash: null };
    const estimate: GroupViewV1["estimates"][number] = { estimateId: "estimate-1", estimateVersion: 1, state: "failed", profile: { profileId: "all", profileHash: "b".repeat(64) },
      mode: "soft", requestHash: null, outputHash: null, output: null, reasonCode: "estimate-call-failed:omp-new-thing" };
    const { container } = renderView({ preview, view: view({ estimates: [estimate] }) });
    expect(row(container, "task:b").querySelector('[role="alert"]')!.textContent).toContain("omp-model-catalog-unavailable · omp could not list its model catalog. Check that omp is installed and starts, then retry.");
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #219/R1: the estimate line is in Technical, which is
    // rendered only once it is opened.
    fireEvent.click(screen.getByRole("tab", { name: "Technical details" }));
    expect(container.textContent).toContain("estimate-call-failed:omp-new-thing");
  });

  // Fix-wave ruling (final review m1): the estimate line already shows the reason code, so an unknown code is not repeated after it.
  it("shows an estimate's unknown ccloop code once", () => {
    const estimate: GroupViewV1["estimates"][number] = { estimateId: "estimate-1", estimateVersion: 1, state: "failed", profile: { profileId: "all", profileHash: "b".repeat(64) },
      mode: "soft", requestHash: null, outputHash: null, output: null, reasonCode: "estimate-call-failed:omp-new-thing" };
    const { container } = renderView({ view: view({ estimates: [estimate] }) });
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #219/R1: the estimate line is in Technical.
    fireEvent.click(screen.getByRole("tab", { name: "Technical details" }));
    const line = [...container.querySelectorAll("li")].find((li) => li.textContent!.includes("estimate-call-failed"))!;
    expect(line.textContent).toMatch(/ · estimate-call-failed:omp-new-thing$/);
  });

  // Controller ruling on A7 (plan R3): an unknown code's explanation is the code itself, so the slot shows it once.
  it("shows a slot's unknown ccloop code once, not beside itself", () => {
    const base = resolvedPreview();
    const preview = { ...base, slots: [base.slots[0]!, base.slots[1]!, { key: "task:b", slot: "worker" as const, taskId: "b", outcome: { kind: "unavailable" as const, code: "omp-new-thing" } }], selectionsHash: null };
    const { container } = renderView({ preview });
    expect(row(container, "task:b").querySelector('[role="alert"]')!.textContent).toBe("unavailable for now, Re-read to ask again · omp-new-thing");
  });
});
