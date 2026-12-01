import { describe, expect, it } from "vitest";
import { applyPanelShutdown } from "../../src/panel/controlLifecycle.js";
import { CLARIFY_JSON_SCHEMA_V5 } from "../../src/control/requirementClarify.js";
import { readRequirementGroup, writeRound } from "../../src/control/requirementRecords.js";
import { groupStopState } from "../../src/control/stopIntent.js";
import { ControlError } from "../../src/control/errors.js";
import { recoverControl } from "../../src/control/recovery.js";
import { isSingleCallRun } from "../../src/control/webDispatch.js";
import { requirementSummaryOf } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE } from "./fixtures/requirementOutputs.js";

// N1 spec §5.2, §6, §7 and H7: a round is one single call on the generalised chain; code retries twice, then fails it.
describe("the clarify purpose on the single-call chain (N1 spec §7)", () => {
  it("drives round 1 from its wake to awaiting-answers through one single call, the overview fenced as data", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state !== "drafting");
      expect(x.round(1)).toMatchObject({ state: "awaiting-answers", retries: 0, result: { slug: "markdown-export", questions: [{ id: "R1.Q1" }, { id: "R1.Q2", dependsOn: ["R1.Q1"] }] } });
      expect(readRequirementGroup(x.store, "r").requirement.slug).toBe("markdown-export");
      expect(x.fake.calls.accept).toHaveLength(1);
      const sent = x.fake.calls.accept[0]!;
      // human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548: a single-directory round is sent the v5 schema (v4's plus the
      // required, nullable deliveryOrder); this still encodes the call's protocol, claim, schema and output cap.
      expect(sent).toMatchObject({ protocol: 3, inputCheckpoint: null, claim: { taskId: null, workItemId: "round-1" }, work: { kind: "single-call", responseSchema: CLARIFY_JSON_SCHEMA_V5, maxOutputTokens: 64_000 } });
      expect(sent.work.kind === "single-call" && sent.work.prompt).toContain("<<<ORCA-DATA repository-overview ");
      expect(sent.work.kind === "single-call" && sent.work.prompt).toContain("A note-taking tool.");
      const [run] = x.runs();
      expect(run).toMatchObject({ phase: "single-call", purpose: "clarify", state: "settled-restartable", active: 0, drive: { workspacePath: null } });
      expect(x.group()).toMatchObject({ status: "clarifying", used: { tokens: 777 }, reserved: { tokens: 0 } });
      expect(x.round(1).calls).toEqual([{ runId: run.runId, overviewHash: expect.stringMatching(/^[a-f0-9]{64}$/), commit: x.head(), usage: { tokens: 777, activeMs: 5, attempts: 1, sessions: 1 }, outcome: "valid", reason: null }]);
    } finally { await x.dispose(); }
  });

  it("retries an invalid output twice, telling the model what was wrong, then fails the round as clarify-output-invalid", async () => {
    const bad = { ...ROUND_ONE, questions: [], frontierEmpty: false };
    const x = await requirementHarness({ answers: [1, 2, 3].map(() => ({ purpose: "clarify" as const, output: bad })) });
    try {
      await x.until(() => x.round(1).state === "failed");
      expect(x.round(1)).toMatchObject({ state: "failed", retries: 2, reasonCode: "clarify-output-invalid", lastInvalidReason: "frontier-not-empty-without-questions" });
      expect(x.round(1).calls.map((call) => call.outcome)).toEqual(["invalid", "invalid", "invalid"]);
      const second = x.fake.calls.accept[1]!;
      expect(second.work.kind === "single-call" && second.work.prompt).toContain("<<<ORCA-DATA retry ");
      expect(x.group()).toMatchObject({ used: { tokens: 3 * 777 }, reserved: { tokens: 0 } });
    } finally { await x.dispose(); }
  });

  it("waits with requirement-budget-exhausted while the grant does not fit, and claims once set-limit raises the limit", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }], limit: { tokens: 999_999, activeMs: 14_400_000, attempts: 40, sessions: 40 } });
    try {
      await x.until(() => x.round(1).waiting !== null);
      expect(x.round(1)).toMatchObject({ state: "drafting", waiting: "requirement-budget-exhausted" });
      expect(x.runs()).toEqual([]);
      expect(x.service.setLimit(x.command("set-limit", { limit: { tokens: 10_000_000, activeMs: 14_400_000, attempts: 40, sessions: 40 } }))).toMatchObject({ result: { kind: "limit-set" } });
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.round(1).waiting).toBeNull();
    } finally { await x.dispose(); }
  });

  it("a handoff-stop interrupts the call in flight, books its usage, returns the unused grant, and completes the stop", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }], stoppable: true });
    try {
      await x.until(() => x.runs()[0]?.state === "accepted" && x.fake.calls.collect > 0);
      expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
      await x.until(() => x.round(1).state === "interrupted");
      expect(x.round(1).calls).toEqual([expect.objectContaining({ outcome: "interrupted", usage: { tokens: 777, activeMs: 5, attempts: 1, sessions: 1 } })]);
      expect(x.group()).toMatchObject({ used: { tokens: 777 }, reserved: { tokens: 0 } });
      expect(groupStopState(x.store, "r")).toBe("handoff-complete");
    } finally { await x.dispose(); }
  });

  it("a panel shutdown leaves a call in flight to the driver (DR17)", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }], stoppable: true });
    try {
      await x.until(() => x.runs()[0]?.state === "accepted");
      const shut = await applyPanelShutdown({ store: x.store, profileRouter: x.deps.router, epoch: "epoch-1", shutdownGraceMs: 1_000, exemptDriverRuns: true });
      expect((shut.result as { groups: Array<{ groupId: string; disposition: string }> }).groups).toEqual([expect.objectContaining({ groupId: "r", disposition: "skipped-driver-owned" })]);
      expect(x.store.db.prepare("SELECT COUNT(*) AS n FROM stop_intents").get()!.n).toBe(0);
    } finally { await x.dispose(); }
  });
  // Review fix round 1 (Rule 9): the three guards that keep a call from being spent where it must not be.
  it("a stopped group claims nothing: its requirement-call wake stays pending, no run, nothing reserved", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      // Stopped before the open wake is delivered: nothing is in flight, so the stop completes at once.
      expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
      expect(x.group().stopped).toBe(true);
      for (let i = 0; i < 3; i += 1) { await x.deliver(); await x.driver.round(); }
      expect(x.runs()).toEqual([]);
      expect(x.group()).toMatchObject({ reserved: { tokens: 0 }, used: { tokens: 0 } });
      expect(x.store.db.prepare("SELECT delivered FROM scheduler_wakes WHERE id='scheduler-wake:r:requirement-call:open'").get()).toEqual({ delivered: 0 });
      expect(x.round(1)).toMatchObject({ state: "drafting", calls: [] });
      expect(x.fake.calls.accept).toHaveLength(0);
    } finally { await x.dispose(); }
  });

  it("a run whose round left drafting after its claim is blocked at A2 as requirement-call-target-moved, and never sent", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.deliver();
      expect(x.runs()).toEqual([expect.objectContaining({ state: "starting", workItemId: "round-1" })]);
      writeRound(x.store, "r", { ...x.round(1), state: "interrupted" });
      await x.until(() => x.runs()[0]!.state === "blocked");
      expect(x.runs()[0]).toMatchObject({ drive: { blockedAt: "A2", blockedReason: "requirement-call-target-moved" } });
      expect(x.fake.calls.accept).toHaveLength(0);
    } finally { await x.dispose(); }
  });

  it("a repository the run cannot resolve blocks it at A2 as repository-path, and it is never sent", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      x.deps.resolveRepository = () => { throw new ControlError("recovery-blocked", "repository-gone"); };
      await x.until(() => x.runs()[0]?.state === "blocked");
      expect(x.runs()[0]).toMatchObject({ drive: { blockedAt: "A2", blockedReason: "repository-path" } });
      expect(x.fake.calls.accept).toHaveLength(0);
    } finally { await x.dispose(); }
  });
});

// Final review fix wave (session b5e8d368, 2026-10-02), finding 1: a round attempted twice must not look like a legacy
// run after a panel restart -- recovery would block dispatch for every group in the panel.
describe("a panel restart after a retried round (final review finding 1)", () => {
  it("keeps every attempt's run a single call, so recovery leaves it to the driver and blocks no dispatch", async () => {
    const bad = { ...ROUND_ONE, questions: [], frontierEmpty: false };
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: bad }, { purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const runs = x.runs();
      expect(runs.map((run) => [run.workItemId, run.state])).toEqual([["round-1", "settled-restartable"], ["round-1", "settled-restartable"]]);
      expect(runs.map((run) => isSingleCallRun(x.store, run.runId))).toEqual([true, true]);
      await x.driver.stop();
      const recovered = await recoverControl(x.store, x.fake.port, undefined, { driverOwnsWebRuns: true });
      expect(recovered.blockedRunIds).toEqual([]);
      expect(x.store.dispatchBlocked).toBe(false);
    } finally { await x.dispose(); }
  });
});

// Final review fix wave, finding 3: a requirement call is never claimed -- and so never paid for -- while the clarifying
// ledger's usage is unknown. As on a plan group (webDispatch.ts "usage-unknown"), nothing in version 1 clears unknown
// usage: recovery-retry re-queues the round, and the round waits with the reason named.
describe("a call while the requirement's usage is unknown (final review finding 3)", () => {
  it("is not claimed after recovery-retry: the round waits with requirement-usage-unknown and only the first call was sent", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE, tokens: null }, { purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.runs()[0]?.state === "blocked");
      expect(x.runs()[0]).toMatchObject({ drive: { blockedReason: "requirement-usage-unknown" } });
      expect(x.group().ledger.usageUnknown).toBe(true);
      expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
      await x.until(() => x.round(1).state === "interrupted");
      expect(await x.service.recoveryRetry(x.command("recovery-retry", { scope: "group", groupId: "r" }))).toMatchObject({ result: { kind: "recovery-observed", resolved: true } });
      await x.until(() => x.round(1).waiting !== null);
      expect(x.round(1)).toMatchObject({ state: "drafting", waiting: "requirement-usage-unknown" });
      expect(requirementSummaryOf(x.store, "r")).toMatchObject({ roundState: "drafting", waiting: "requirement-usage-unknown" });
      expect(x.fake.calls.accept).toHaveLength(1);
      expect(x.runs()).toHaveLength(1);
      expect(x.group().reserved).toEqual({ tokens: 0, activeMs: 0, attempts: 0, sessions: 0 });
    } finally { await x.dispose(); }
  });
});

// Final review fix wave, finding 4: a requirement's blocked call is on the requirement summary with its reason, and
// the documented way out -- recovery-retry on the run -- re-runs the step it was blocked at.
describe("a blocked requirement call (final review finding 4)", () => {
  it("shows an A2 repository-path block on the summary, and a run-scoped recovery-retry re-runs A2 to the answer", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      const resolve = x.deps.resolveRepository;
      x.deps.resolveRepository = () => { throw new ControlError("recovery-blocked", "repository-gone"); };
      await x.until(() => x.runs()[0]?.state === "blocked");
      const [run] = x.runs();
      expect(requirementSummaryOf(x.store, "r")).toMatchObject({ roundState: "drafting", waiting: null, reasonCode: null, blockedRun: { runId: run.runId, reason: "repository-path" } });
      x.deps.resolveRepository = resolve;
      expect(await x.service.recoveryRetry(x.command("recovery-retry", { scope: "run", runId: run.runId }, { kind: "run", groupId: "r", runId: run.runId }))).toMatchObject({ result: { kind: "recovery-observed", resolved: true } });
      await x.until(() => x.round(1).state === "awaiting-answers");
      expect(x.runs()).toEqual([expect.objectContaining({ runId: run.runId, state: "settled-restartable" })]);
      expect(requirementSummaryOf(x.store, "r").blockedRun).toBeNull();
    } finally { await x.dispose(); }
  });

  it("names a run blocked on unknown usage at C the same way", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE, tokens: null }] });
    try {
      await x.until(() => x.runs()[0]?.state === "blocked");
      expect(requirementSummaryOf(x.store, "r").blockedRun).toEqual({ runId: x.runs()[0]!.runId, reason: "requirement-usage-unknown" });
    } finally { await x.dispose(); }
  });
});
