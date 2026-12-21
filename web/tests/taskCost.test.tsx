// @vitest-environment jsdom
/**
 * Tester #321 part C, the Web half: a task whose runs together cost a multiple of the group median (or ran past 30 minutes)
 * is a row in the group's Problems region and counted on its tab, and the task's detail says what it cost against what --
 * a notice, nothing to press. On its last attempt a running task's progress says one more failure ends the run. Named
 * mutations are at each assertion.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../src/i18n.js";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { progressText } from "../src/TaskDetail.js";
import { costLineText, flaggedText, groupTaskCosts } from "../src/TaskCost.js";
import type { GroupViewV1, WorkItemProgressV1 } from "../src/controlTypes.js";
import { config, run, view, workItem } from "./fixtures/board.js";

const NOW = Date.UTC(2026, 10, 16, 4, 0, 0);
const MIN = 60_000;
beforeEach(() => {
  globalThis.fetch = (async () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } })) as typeof fetch;
});
afterEach(async () => { cleanup(); await i18n.changeLanguage("en"); });

const landed = (runId: string, taskId: string, tokens: number, minutes: number) =>
  run({ runId, taskId, state: "landed", startedAt: NOW - 200 * MIN, endedAt: NOW - 100 * MIN, used: { tokens, activeMs: minutes * MIN, attempts: 1, sessions: 1 } });
/** Three ordinary tasks of 1M tokens and 5 minutes, and x: two runs, 4M tokens, 10 minutes -- 4x the median tokens. */
const group = (xTokens: number): GroupViewV1 => view(
  ["a", "b", "c", "x"].map((taskId) => workItem({ taskId, status: "completed", category: "done", currentRunId: `run-${taskId}` })),
  [landed("run-a", "a", 1_000_000, 5), landed("run-b", "b", 1_000_000, 5), landed("run-c", "c", 1_000_000, 5),
    landed("run-x0", "x", xTokens / 2, 5), landed("run-x", "x", xTokens / 2, 5)],
);
const mount = (value: GroupViewV1) => render(<ControlGroupView view={value} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} now={NOW} />);
const problemsTab = (): HTMLElement => screen.getByRole("tab", { name: "Problems" });

describe("a task costing a multiple of its group (#321 C)", () => {
  it("is a Problems row, listed but not counted on the tab (as GroupAllowances), and says it stopped nothing", async () => {
    mount(group(4_000_000));
    // Review ruling 2026-11-18 (Rule 7, the existing convention): a notice is listed in Problems, not counted as a problem.
    // mutation: add `+ costOutliers.length` to the Problems hint -> "1 to look at" -> red
    expect(problemsTab().textContent).not.toContain("to look at");
    await act(async () => { fireEvent.click(problemsTab()); });
    const panel = screen.getByRole("tabpanel", { name: "Problems" });
    // mutation: drop <CostOutlierRows> from the Problems region -> no row -> red
    const row = panel.querySelector('[data-cost-task-id="x"]');
    expect(row?.textContent).toBe("x costs more than a typical task here (4.0× the median tokens): 2 runs · 10 min · 4M tokens. A notice only: nothing was paused or stopped.");
    expect(panel.querySelectorAll("[data-cost-task-id]")).toHaveLength(1);
  });

  it("is not a row below the multiple", async () => {
    mount(group(2_900_000));
    expect(problemsTab().textContent).not.toContain("to look at");
    await act(async () => { fireEvent.click(problemsTab()); });
    expect(screen.getByRole("tabpanel", { name: "Problems" }).querySelector("[data-cost-task-id]")).toBeNull();
  });

  it("says in the task's detail what it cost against what, and why it is flagged", async () => {
    mount(group(4_000_000));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "x" })); });
    // mutation: drop the `cost` prop ControlGroupView passes to TaskDetail -> no line -> red
    expect(screen.getByTestId("task-cost-x").textContent).toBe("Cost: 2 runs · 10 min · 4M tokens (group median over 3 finished tasks: 1M tokens · 5 min)");
    expect(screen.getByTestId("task-cost-flagged-x").textContent).toContain("4.0× the median tokens");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "a" })); });
    expect(screen.getByTestId("task-cost-a").textContent).toContain("1 run · 5 min · 1M tokens");
    expect(screen.queryByTestId("task-cost-flagged-a")).toBeNull();
  });

  it("says there is no median with too few finished tasks, and that a running task's figures are so far", async () => {
    const two = view([workItem({ taskId: "a", status: "completed", category: "done" }), workItem({ taskId: "r", status: "active", category: "running", currentRunId: "run-r" })],
      [landed("run-a", "a", 1_000_000, 5), run({ runId: "run-r", taskId: "r", state: "running", startedAt: NOW - 3 * MIN, used: { tokens: 500_000, activeMs: 0, attempts: 1, sessions: 1 } })]);
    mount(two);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "r" })); });
    // mutation: drop the tooFew branch of costLineText -> a null median is read as one -> red
    // mutation: drop the soFar suffix -> red
    // mutation: drop tooFew_one (en plural) -> "1 finished tasks" -> red
    expect(screen.getByTestId("task-cost-r").textContent).toBe("Cost: 1 run · 3 min · 500K tokens so far (1 finished task to compare with; 3 are needed for a median)");
  });

  it("says a task with no median that ran past 30 minutes has run long, not that it costs more than its group", async () => {
    const long = view(["a", "x"].map((taskId) => workItem({ taskId, status: "completed", category: "done", currentRunId: `run-${taskId}` })),
      [landed("run-a", "a", 1_000_000, 5), landed("run-x", "x", 1_000_000, 31)]);
    mount(long);
    await act(async () => { fireEvent.click(problemsTab()); });
    // mutation: drop the long-running branch of flaggedText -> "costs more than its group ()" -> red
    expect(screen.getByRole("tabpanel", { name: "Problems" }).querySelector('[data-cost-task-id="x"]')?.textContent)
      .toBe("x has run over 30 minutes: 1 run · 31 min · 1M tokens. A notice only: nothing was paused or stopped.");
  });

  it("says unknown usage is unknown, and lists no row for a landing wait (the reviewer's probe)", async () => {
    // Four tasks collected (waiting to land), 5 minutes booked, started 40 minutes ago: none is under way, none long.
    const collected = view(["a", "b", "c", "d"].map((taskId) => workItem({ taskId, status: "active", currentRunId: `run-${taskId}` })),
      ["a", "b", "c", "d"].map((taskId) => run({ runId: `run-${taskId}`, taskId, state: "collected", startedAt: NOW - 40 * MIN,
        used: { tokens: 0, activeMs: 5 * MIN, attempts: 1, sessions: 1 }, ...(taskId === "a" ? { usageUnknown: true as const } : {}) })));
    mount(collected);
    await act(async () => { fireEvent.click(problemsTab()); });
    expect(screen.getByRole("tabpanel", { name: "Problems" }).querySelector("[data-cost-task-id]")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Progress" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "a" })); });
    // mutation: drop the `cost.tokens === null` branch of ownText -> red
    expect(screen.getByTestId("task-cost-a").textContent).toBe("Cost: 1 run · 5 min · tokens unknown (0 finished tasks to compare with; 3 are needed for a median)");
  });

  it("speaks Chinese", async () => {
    await i18n.changeLanguage("zh");
    mount(group(4_000_000));
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "问题" })); });
    expect(within(screen.getByRole("tabpanel", { name: "问题" })).getByText(/x 花费高于这里的一般 task（token 为中位数的 4\.0 倍）：2 次运行 · 10 分钟 · 4M token。仅为提示/)).toBeTruthy();
  });
});

// Tester #539: "I spent 1.5M extra tokens on a retry and only task show tells me why" -- the panel's cost line and the
// Problems row say it too, from the task's runs' saved results, as task show and group brief do.
describe("what a task was retried after (#539)", () => {
  const answers: Record<string, unknown> = {
    "/api/control/runs/run-x0/results": { schema: "orca-run-results-v1", runId: "run-x0", groupId: "g", taskId: "x",
      attempts: [{ attempt: 1, checkRetries: [{ rejectCategory: "required-check-failed", command: "npm test", count: 2 }] }, { attempt: 2 }] },
    "/api/control/runs/run-x/results": { schema: "orca-run-results-v1", runId: "run-x", groupId: "g", taskId: "x",
      attempts: [{ attempt: 1, checkRetries: [{ rejectCategory: "required-check-failed", command: "npm test", count: 1 }, { rejectCategory: "verifier-rejected", command: null, count: 1 }] }] },
    // An answer for another task is not this task's retry.
    "/api/control/runs/run-a/results": { schema: "orca-run-results-v1", runId: "run-a", groupId: "g", taskId: "x",
      attempts: [{ attempt: 1, checkRetries: [{ rejectCategory: "required-check-failed", command: "other", count: 9 }] }] },
  };
  const reads: string[] = [];
  beforeEach(() => {
    reads.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = String(input); reads.push(path);
      return path in answers ? new Response(JSON.stringify(answers[path]), { status: 200, headers: { "content-type": "application/json" } })
        : new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
  });
  it("names each check with its count on the task's cost line and its Problems row", async () => {
    mount(group(4_000_000));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "x" })); });
    // mutation: drop <TaskRetries> from TaskCostLine -> no line, red
    // mutation: read every run of the group, not the task's -> run-a's "other ×9" joins, red
    await waitFor(() => expect(screen.getByTestId("task-cost-retries-x").textContent)
      .toBe("Retried after: a required check failed (npm test) ×3; the verifier rejected the work ×1"));
    expect(reads.filter((path) => path.endsWith("/results")).sort()).toEqual(["/api/control/runs/run-x/results", "/api/control/runs/run-x0/results"]);
    // A task never retried gets no line.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "a" })); });
    expect(screen.queryByTestId("task-cost-retries-a")).toBeNull();
    await act(async () => { fireEvent.click(problemsTab()); });
    // mutation: drop <TaskRetries> from CostOutlierRows -> red
    await waitFor(() => expect(screen.getByRole("tabpanel", { name: "Problems" }).querySelector('[data-cost-task-id="x"] [data-testid="task-cost-retries-x"]')?.textContent)
      .toContain("a required check failed (npm test) ×3"));
  });

  it("speaks Chinese", async () => {
    await i18n.changeLanguage("zh");
    mount(group(4_000_000));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "x" })); });
    await waitFor(() => expect(screen.getByTestId("task-cost-retries-x").textContent).toMatch(/^重试原因：.+（npm test）×3；.+ ×1$/));
  });
});

describe("the attempt position (#321 C)", () => {
  const progress = (current: number, max: number, step: WorkItemProgressV1["step"]): WorkItemProgressV1 => ({ runId: "r", step, attempt: { current, max }, tokens: null, lastTransitionAt: null });
  it("says the last attempt of a run in progress is the last, and nothing otherwise", async () => {
    // mutation: drop the lastAttempt suffix -> red
    expect(progressText(progress(3, 3, "verify"))).toContain("attempt 3/3 (the last: one more failure ends this run)");
    expect(progressText(progress(2, 3, "verify"))).not.toContain("the last");
    // mutation: drop the in-progress step check -> a finished run's "3/3" says it -> red
    expect(progressText(progress(3, 3, "failed"))).not.toContain("the last");
    await i18n.changeLanguage("zh");
    expect(progressText(progress(3, 3, "execute"))).toContain("（最后一次：再失败这次运行就会结束）");
  });
});

// Spec 2026-12-21-task-cost-reference-design.md D3/D4 (#718): the panel computes the cost rule with the group view's frozen
// history reference, as the server does, so a group's first tasks are compared with something.
describe("the history reference in the panel (spec 2026-12-21 D3)", () => {
  it("shows both signals when a task exceeds the token median and the absolute time fallback (#757)", () => {
    const first = view([workItem({ taskId: "x", status: "completed", category: "done" })], [landed("run-x", "x", 4_000_000, 31)]);
    const cost = groupTaskCosts({ ...first, costReference: { tokens: 1_000_000, activeMs: null, n: 12 } }, NOW)[0]!;
    expect(cost.reasons).toEqual(["tokens-multiple", "long-running"]);
    expect(flaggedText(cost)).toContain("4.0× the median tokens");
    expect(flaggedText(cost)).toContain("over 30 minutes");
  });
  it("flags a group's first expensive task against the repository's median and says so", () => {
    const first = view([workItem({ taskId: "x", status: "active", category: "running", currentRunId: "run-x" })], [landed("run-x", "x", 7_000_000, 5)]);
    const withReference = { ...first, costReference: { tokens: 2_000_000, activeMs: null, n: 12 } } as GroupViewV1;
    // mutation: ignore view.costReference in groupTaskCosts -> no median, not flagged, red
    const cost = groupTaskCosts(withReference, NOW).find((entry) => entry.taskId === "x")!;
    expect(cost).toMatchObject({ basis: "history", medianTokens: 2_000_000, reasons: ["tokens-multiple"] });
    expect(costLineText(cost)).toContain("this repository's median task before this group: 2M tokens");
    expect(groupTaskCosts(first, NOW).find((entry) => entry.taskId === "x")).toMatchObject({ basis: null, reasons: [] });
  });
});
