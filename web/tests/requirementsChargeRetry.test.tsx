// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountContext } from "../src/AuthGate.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import type { ControlConfigV1, ControlSummaryV1, RequirementViewV1, SingleCallRecoveryQuoteV1 } from "../src/controlTypes.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mount = (view: RequirementViewV1, onCommand = vi.fn(), me: unknown = null) => {
  const element = (value: RequirementViewV1) => <AccountContext.Provider value={me as never}>
    <RequirementsPanel config={config as ControlConfigV1} summary={summaryWith(value) as ControlSummaryV1} views={{ r: value }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={onCommand} />
  </AccountContext.Provider>;
  const { rerender } = render(element(view));
  return { onCommand, update: (value: RequirementViewV1) => rerender(element(value)) };
};
const blocked = (charge?: { tokens: number; usageLowerBound: number | null }): RequirementViewV1 => {
  const view = requirementView("answered");
  const drafting = { ...view, rounds: [...view.rounds, { ...view.rounds[0]!, roundNo: 2, state: "drafting" as const, result: null, answers: null }] };
  return { ...drafting, summary: { ...drafting.summary, requirement: { ...drafting.summary.requirement!, roundNo: 2, roundState: "drafting",
    blockedRun: { runId: "run-7", reason: "requirement-usage-unknown:omp-stalled" }, ...(charge === undefined ? {} : { blockedRunCharge: charge }) } } };
};
const GRANT = "a".repeat(64), FLOOR = "b".repeat(64);
type Accounting = Extract<SingleCallRecoveryQuoteV1["decision"], { kind: "accounting" }>;
const accounting = (runId = "run-7", view = blocked()): RequirementViewV1 => ({
  ...view, blockedCallRecovery: { kind: "accounting", runId },
});
const openQuote = async (over: Partial<Accounting> = {}) => {
  const decision: Accounting = { kind: "accounting", runId: "run-7", closed: false, observedTotal: null,
    grant: { tokens: 1_000_000, witness: GRANT }, floor: null, refusal: null, ...over };
  vi.stubGlobal("fetch", vi.fn(async (url) => new Response(JSON.stringify({ groupId: "r", runId: "run-7", commandRevision: 3, decision }),
    { status: url === "/api/control/groups/r/runs/run-7/recovery-quote" ? 200 : 404 })));
  fireEvent.click(screen.getByRole("button", { name: "View settlement options" }));
  return screen.findByRole("group", { name: "View settlement options" });
};

describe("a requirement call blocked on unknown usage (§9 R1, R6)", () => {
  it("shows the amount and lower bound, then sends the acknowledgement for that exact quote", async () => {
    const { onCommand } = mount(accounting());
    expect(within(screen.getByRole("alert")).queryByRole("button", { name: "Retry this call" })).toBeNull();
    const confirm = await openQuote({ observedTotal: 1_234 });
    expect(confirm.textContent).toContain("At least 1,234 tokens were observed");
    expect(confirm.textContent).not.toMatch(/retry|restart/);
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Charge 1,000,000 tokens" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3,
      payload: { scope: "run", runId: "run-7", acknowledge: "charge-remaining-grant", quoteWitness: GRANT } });
  });

  it("names no lower bound when ccloop observed none, and Cancel sends nothing", async () => {
    const { onCommand } = mount(accounting());
    const shown = await openQuote();
    expect(shown.textContent).not.toContain("At least");
    fireEvent.click(within(shown).getByRole("button", { name: "Cancel" }));
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("tells a member that an owner charges it, with no control that would be refused", () => {
    mount(accounting(), vi.fn(), { user: { id: "u-m", name: "m", roles: ["member"], mustChangePassword: false }, expiresAt: 0, sessionDays: 1 });
    expect(screen.queryByRole("button", { name: "View settlement options" })).toBeNull();
    expect(within(screen.getByRole("alert")).getByRole("note").textContent).toBe("Only an owner can settle this call's usage.");
  });

  it("names the refusal and does not recommend retrying an accounting block with neither method", async () => {
    const { onCommand } = mount(accounting());
    const shown = await openQuote({ grant: null, refusal: "remaining-grant-invalid" });
    expect(shown.textContent).toContain("No charge can be quoted for this call");
    expect(shown.textContent).toContain("remaining-grant-invalid");
    expect(screen.queryByRole("button", { name: "Retry this call" })).toBeNull();
    expect(document.body.textContent).not.toContain("a step stopped or failed; retry it.");
    expect(onCommand).not.toHaveBeenCalled();
  });

  it("distinguishes zero additional tokens from observed total and sends the floor witness", async () => {
    const { onCommand } = mount(accounting());
    const shown = await openQuote({ observedTotal: 500, floor: { total: 500, additional: 0, witness: FLOOR } });
    expect(shown.textContent).toContain("At least 500 tokens were observed");
    fireEvent.click(within(shown).getByRole("button", { name: "Charge 0 tokens (approximate)" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3,
      payload: { scope: "run", runId: "run-7", acknowledge: "charge-observed-floor", quoteWitness: FLOOR } });
  });

  it("uses the current quote rather than a legacy summary for available methods and numbers", async () => {
    const { onCommand } = mount(accounting("run-7", blocked({ tokens: 700_000, usageLowerBound: 500 })));
    const shown = await openQuote({ grant: { tokens: 600_000, witness: GRANT }, floorInvalid: true });
    expect(shown.textContent).not.toContain("At least 500 tokens");
    expect(shown.textContent).toContain("recorded usage floor is invalid");
    expect(within(shown).queryByRole("button", { name: /approximate/ })).toBeNull();
    fireEvent.click(within(shown).getByRole("button", { name: "Charge 600,000 tokens" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3,
      payload: { scope: "run", runId: "run-7", acknowledge: "charge-remaining-grant", quoteWitness: GRANT } });
  });

  it("keeps plain retry for an explicitly non-accounting block", () => {
    const { onCommand } = mount({ ...blocked(), blockedCallRecovery: { kind: "retry", runId: "run-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Retry this call" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith({ verb: "recovery-retry", groupId: "r", expectedRevision: 3, payload: { scope: "run", runId: "run-7" } });
  });

  it("does not infer an action from legacy detail or a decision for another run", () => {
    const legacy = { ...blocked({ tokens: 700_000, usageLowerBound: 500 }), blockedCallSettlement: { grantTokens: 700_000, floor: null } };
    const { onCommand, update } = mount(legacy);
    const noAction = () => {
      expect(screen.getByRole("alert").textContent).toContain("Recovery details for this call are unavailable");
      expect(screen.queryByRole("button", { name: /charge|retry/i })).toBeNull();
      expect(onCommand).not.toHaveBeenCalled();
    };
    noAction();
    update(accounting("run-other", legacy));
    noAction();
  });

  it("reads the current witness on re-opening even if the amount stayed the same", async () => {
    const { onCommand } = mount(accounting());
    const initial = await openQuote();
    fireEvent.click(within(initial).getByRole("button", { name: "Cancel" }));
    const updated = await openQuote({ grant: { tokens: 1_000_000, witness: FLOOR } });
    expect(onCommand).not.toHaveBeenCalled();
    fireEvent.click(within(updated).getByRole("button", { name: "Charge 1,000,000 tokens" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: expect.objectContaining({ quoteWitness: FLOOR }) }));
  });

  it("offers settlement without promising to restart a call the stop already closed", async () => {
    const { onCommand } = mount(accounting());
    const confirm = await openQuote({ closed: true });
    expect(confirm.textContent).not.toMatch(/retry|restart|reserves another grant/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Charge the closed call's grant (1,000,000 tokens)" }));
    expect(onCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: expect.objectContaining({ quoteWitness: GRANT }) }));
  });
});
