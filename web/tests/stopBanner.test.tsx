// @vitest-environment jsdom
/**
 * Issue-fixes spec §3.2 (3), (4) and §3.4: a group stopped by a panel shutdown is left through the same resume dialog as a
 * human handoff-stop, every stopped group shows one banner (how it stopped, its state, the one way out), and the buttons
 * the stop mode refuses -- Start, Pause new tasks, Save progress and stop -- are not rendered.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  profiles: [{ profileId: "all", profileHash: "b".repeat(64), allowedWorkKinds: ["task", "budget-estimate", "handoff", "goal-review"], contextTokenizer: null, workMaxOutputTokens: 1000, declared: capability, observed: capability, observedAt: "2026-10-08T00:00:00.000Z", probeFailureCode: null }],
  defaults: { estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" }, executionPort: "configured", errorCatalog: [],
};
const settled: RunViewV1 = { ...RUN_DEFAULTS,
  runId: "run-a", taskId: "a", estimateId: null, generation: 1, state: "settled-restartable", phase: "work", claimOrdinal: 1, providerAttemptOrdinal: 1,
  profile: { profileId: "all", profileHash: "b".repeat(64) }, used: amount(10), remaining: amount(90), failureCode: null, evidenceIds: [], continuable: false,
};
type Stop = NonNullable<GroupViewV1["stop"]>;
const view = (state: GroupViewV1["summary"]["state"], stop: Stop | null): GroupViewV1 => ({ ...GROUP_VIEW_DEFAULTS,
  schema: "orca-control-group-v1", epoch: "epoch-a", changeSeq: 4,
  summary: { groupId: "g", repoId: "orca", state, commandRevision: 6, projectionSeq: 4, stopMode: stop?.mode ?? null, stopState: stop?.state ?? null, claimBlocked: false, recoveryBlockerCount: 0 },
  graphVersion: 1, plan: { repoId: "orca", planId: "plan-demo", planHash: "a".repeat(64), goal: "Ship", successConditions: ["done"] },
  proposal: { state: "confirmed", proposalVersion: 2, planHash: "a".repeat(64), budgetMode: "soft", contextPolicy: { handoffAtContextTokens: null }, profiles: null, executionSnapshotHash: "c".repeat(64) },
  ledger: { groupLimit: amount(9_000), used: amount(10), committedRemaining: amount(0), explicitUnallocatedReserve: amount(8_990), budgetDeficit: amount(0), usageUnknown: false, unmeteredRuns: 0 },
  allocations: [], workItems: [], runs: [settled], checkpoints: [], handoffRequests: [], stop, recoveryBlockers: [], recentCommandIds: [],
});
const shutdownStop = (state: Stop["state"]): Stop =>
  ({ mode: "shutdown", state, frozenRunIds: ["run-a"], acceptedAt: "2026-10-08T00:00:00.000Z", deadlineAt: "2026-10-08T00:02:00.000Z" });
const mount = (shown: GroupViewV1, onCommand = vi.fn()) => {
  render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "dispatch", taskId: null, runId: null }} view={shown} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={onCommand} />);
  return onCommand;
};
const refusedButtons = ["Start", "Pause new tasks", "Save progress and stop"];

afterEach(cleanup);

describe("leaving a panel shutdown (issue-fixes spec §3.2 (3))", () => {
  it("renders the resume dialog for a shutdown/handoff-complete group and no Start, Pause or Handoff-stop button", () => {
    const onCommand = mount(view("ready", shutdownStop("handoff-complete")));
    for (const name of refusedButtons) expect(screen.queryByRole("button", { name }), name).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Resume (no continuation)" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "resume-from-handoff", groupId: "g", expectedRevision: 6, payload: { selections: [] } });
  });

  it("offers no resume and none of the refused buttons while the shutdown's frozen runs are still settling", () => {
    mount(view("running", shutdownStop("handoff-pending")));
    expect(screen.queryByRole("button", { name: "Resume (no continuation)" })).toBeNull();
    for (const name of refusedButtons) expect(screen.queryByRole("button", { name }), name).toBeNull();
  });
});

describe("the stop banner (issue-fixes spec §3.2 (4))", () => {
  it("says how the group stopped, its state, and the one way out, at the top of the group view", () => {
    const { container } = render(<ControlGroupView focus={{ kind: "group", groupId: "g", region: "dispatch", taskId: null, runId: null }} view={view("ready", shutdownStop("handoff-complete"))} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
    const banner = screen.getByTestId("stop-banner");
    expect(banner.textContent).toContain("Stopped · The panel shut down while runs were active.");
    expect(banner.textContent).toContain("Ready to resume: use the resume button under Execution controls.");
    expect(banner.textContent).toContain("stop shutdown handoff-complete");
    // Above the plan line and everything after it: the first thing under the heading.
    const heading = container.querySelector("h2")!;
    expect(heading.nextElementSibling).toBe(banner);
  });

  it("names the settling state while a handoff-stop is still pending", () => {
    mount(view("running", { mode: "handoff", state: "handoff-pending", frozenRunIds: ["run-a"], acceptedAt: "2026-10-08T00:00:00.000Z", deadlineAt: "2026-10-08T00:30:00.000Z" }));
    expect(screen.getByTestId("stop-banner").textContent).toContain("Stopping: the frozen runs are still settling.");
  });

  it("does not offer Start on a paused ready group, because start refuses any stop intent; Continue execution is its way out", () => {
    const onCommand = mount(view("ready", { mode: "pause", state: "paused", frozenRunIds: [], acceptedAt: null, deadlineAt: null }));
    expect(screen.getByTestId("stop-banner").textContent).toContain("Way out: press Continue execution under Execution controls.");
    for (const name of refusedButtons) expect(screen.queryByRole("button", { name }), name).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue execution" }));
    expect(onCommand).toHaveBeenCalledWith({ verb: "resume-dispatch", groupId: "g", expectedRevision: 6, payload: {} });
  });

  it("renders no banner, and the Start button, for a ready group with no stop intent", () => {
    mount(view("ready", null));
    expect(screen.queryByTestId("stop-banner")).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  });

  // Feedback #53 (and the #47 half): a Web-started group stays `ready` through its first run; the server's
  // executionPending, not the stored state, says it is not startable and that its controls belong under Problems.
  it("does not offer Start on a ready group whose execution is pending", () => {
    const shown = view("ready", null); shown.summary.executionPending = true;
    mount(shown);
    expect(screen.getByRole("button", { name: "Pause new tasks" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start" }), "Start while execution is pending").toBeNull();
  });

  it("opens a pending-execution ready group's execution controls under Problems, not Preparation", () => {
    const shown = view("ready", null); shown.summary.executionPending = true;
    mount(shown);
    expect(screen.getByRole("tab", { selected: true }).textContent, "dispatch region").toBe("Problems");
  });

  // Final review M2: a handoff-partial stop has no recovery blocker, so Retry recovery never appears there. Rewritten
  // 2026-12-23 (group dead ends spec D4): archiving was the only way out; the banner now names the resume and the task's
  // retry, keeps Archive group for the run whose usage cannot be settled, and both buttons are offered.
  it("names the resume and the retry as the way out of handoff-partial, archiving as the last one, and no longer points at Retry recovery", async () => {
    mount(view("running", shutdownStop("handoff-partial")));
    const text = screen.getByTestId("stop-banner").textContent ?? "";
    expect(text).toContain("Way out: use a resume button under Execution controls, then Retry task on that task");
    expect(text).toContain("If its usage is unknown, settle the usage first; where that is refused, Archive group is the only way out.");
    expect(screen.getByRole("button", { name: "Resume (no continuation)" })).toBeTruthy();
    expect(text).not.toContain("Retry recovery");
    expect(screen.getByRole("button", { name: "Archive group" })).toBeTruthy();
    cleanup();
    await i18n.changeLanguage("zh");
    try {
      mount(view("running", shutdownStop("handoff-partial")));
      const zh = screen.getByTestId("stop-banner").textContent ?? "";
      expect(zh).toContain("出路：先用「执行控制」下的恢复按钮，再在那个任务上点「重试任务」");
      expect(zh).toContain("结算被拒绝时，只能「归档这个组」。");
      expect(zh).not.toContain("重试恢复");
      expect(screen.getByRole("button", { name: "归档这个组" })).toBeTruthy();
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("shows the banner in Chinese", async () => {
    await i18n.changeLanguage("zh");
    mount(view("ready", shutdownStop("handoff-complete")));
    const text = screen.getByTestId("stop-banner").textContent ?? "";
    expect(text).toContain("已停止 · 面板关闭时有运行在跑。");
    expect(text).toContain("可以恢复了：用「执行控制」下的恢复按钮。");
    expect(screen.getByRole("button", { name: "恢复（不续跑）" })).toBeTruthy();
  });
});
