// Tester #321 part C: an orchestrating agent polls `group brief` and reads `task show`; a task costing a multiple of its
// group (or running past 30 minutes) must reach it there too, in words and in --json, and be said to be a notice only.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { taskCostLine } from "../../src/commands/domains/usageLines.js";
import type { TaskCost } from "../../src/shared/taskCost.js";

useFakePanels();

const MIN = 60_000;
const T8: TaskCost = { taskId: "T8", runs: 3, tokens: 14_503_083, ms: 55.4 * MIN, underWay: false, comparable: 5, basis: "peers", medianTokens: 3_000_000, medianMs: 10 * MIN,
  tokensMultiple: 14_503_083 / 3_000_000, timeMultiple: 5.54, reasons: ["tokens-multiple", "time-multiple"] };
const T8_LINE = "cost: task T8: 3 runs, 55 min, 14,503,083 tokens; group median excluding this task, over 5 finished tasks: 3,000,000 tokens, 10 min; flagged: 4.8x the median tokens, 5.5x the median time (a notice: nothing was paused or stopped)";

describe("the cost line (#321 C)", () => {
  it("says what the task cost, against what, and why it is flagged", () => {
    expect(taskCostLine(T8)).toBe(T8_LINE);
  });

  it("names the repository's median before the group has its own (spec 2026-12-21 D3)", () => {
    // mutation: print the group-median wording for a history basis -> "group median excluding this task", red
    expect(taskCostLine({ ...T8, comparable: 2, basis: "history", medianTokens: 1_850_000, medianMs: null, tokensMultiple: 7.8, timeMultiple: null, reasons: ["tokens-multiple"] }))
      .toContain("; this repository's median task before this group: 1,850,000 tokens (2 of this group's tasks finished, 3 needed for its own median); flagged:");
  });

  it("says how many finished tasks there are when there is no median, and nothing flagged for an ordinary task", () => {
    expect(taskCostLine({ ...T8, runs: 1, underWay: true, comparable: 2, basis: null, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: [] }))
      .toBe("cost: task T8: 1 run, 55 min, 14,503,083 tokens so far; 2 finished tasks to compare with, 3 needed for a median");
    expect(taskCostLine({ ...T8, runs: 1, comparable: 1, basis: null, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: [] }))
      .toContain("; 1 finished task to compare with,");
    // With no median, a task past 30 minutes is flagged by the absolute line.
    expect(taskCostLine({ ...T8, runs: 1, comparable: 2, basis: null, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: ["long-running"] }))
      .toBe("cost: task T8: 1 run, 55 min, 14,503,083 tokens; 2 finished tasks to compare with, 3 needed for a median; flagged: over 30 min (a notice: nothing was paused or stopped)");
  });

  // Tester #539 (criterion 5): a task whose check was red and retried says so on its cost line, per check, with the count.
  it("names the checks the task was retried after (#539)", () => {
    const retries = [{ rejectCategory: "required-check-failed", command: "npm test", count: 3 }, { rejectCategory: "verifier-rejected", command: null, count: 1 }];
    // mutation: drop the retries from the line -> T8_LINE alone, red
    expect(taskCostLine(T8, retries)).toBe(`${T8_LINE}; retried after required-check-failed: npm test ×3; retried after verifier-rejected ×1`);
    expect(taskCostLine(T8, [])).toBe(T8_LINE);
  });

  it("says unknown usage is unknown, never a number of tokens (review ruling 2026-11-18)", () => {
    // mutation: drop the `cost.tokens === null` branch -> "null tokens" -> red
    expect(taskCostLine({ ...T8, tokens: null, tokensMultiple: null, reasons: ["time-multiple"] }))
      .toBe("cost: task T8: 3 runs, 55 min, tokens unknown; group median excluding this task, over 5 finished tasks: 3,000,000 tokens, 10 min; flagged: 5.5x the median time (a notice: nothing was paused or stopped)");
  });
});

const SUMMARY = { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 1, resetRequired: false, groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 7 }] };
const BRIEF = { schema: "orca-group-brief-v1", groupId: "g-alpha", state: "running", commandRevision: 7 };

describe("group brief (#321 C)", () => {
  it("prints a line per flagged task from costOutliers, and none without it", async () => {
    const flagged = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, costOutliers: [T8] } } });
    const out = await cli(["group", "brief", "g-alpha"], flagged.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: drop `...costs.map(taskCostLine)` from the brief's format -> red
    expect(out.stdout.split("\n")).toContain(`${T8_LINE}; its runs and retries: orca task show g-alpha T8`);
    const plain = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: BRIEF } });
    expect((await cli(["group", "brief", "g-alpha"], plain.dir)).stdout).not.toContain("cost: task");
  });
});

// Tester #539 named a cost-flagged task's retries on the brief by reading the group's whole results (#730: 0.8 s of a
// 1.03 s poll, measured on the live panel, for a list that was empty). The brief an orchestrating agent polls now points
// at the one read that has them -- task show, which sums the task's own runs -- and reads nothing more itself.
describe("group brief's flagged task (#730)", () => {
  it("points at task show for a flagged task's runs and retries, and never reads the group's results", async () => {
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, costOutliers: [T8] } },
      "GET groups/g-alpha/results": { status: 200, body: { schema: "orca-group-results-v1", groupId: "g-alpha", tasks: [] } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: print taskCostLine(cost) alone in the brief -> no pointer, red
    expect(out.stdout.split("\n")).toContain(`${T8_LINE}; its runs and retries: orca task show g-alpha T8`);
    const json = await cli(["group", "brief", "g-alpha", "--json"], p.dir);
    expect(json.code, json.stderr).toBe(0);
    expect(Object.hasOwn(json.json().body, "taskRetries")).toBe(false);
    // mutation: read groups/<id>/results when a task is flagged (the #539 read) -> a request to it, red
    expect(p.requests.map((request) => request.path).filter((path) => path.includes("/results"))).toEqual([]);
  });
});

describe("task show (#321 C)", () => {
  const ended = (runId: string, taskId: string, tokens: number, minutes: number) => ({ runId, taskId, state: "landed", startedAt: 0, endedAt: minutes * MIN, used: { tokens, activeMs: minutes * MIN, attempts: 1, sessions: 1 } });
  const GROUP = {
    schema: "orca-control-group-v1", epoch: "e", changeSeq: 1, summary: { groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 7 },
    workItems: ["a", "b", "c", "x"].map((taskId) => ({ taskId, status: "completed", currentRunId: `run-${taskId}` })),
    runs: [ended("run-a", "a", 1_000_000, 5), ended("run-b", "b", 1_000_000, 5), ended("run-c", "c", 1_000_000, 5), ended("run-x0", "x", 2_000_000, 5), ended("run-x", "x", 2_000_000, 5)],
  };

  it("adds the task's cost to --json and prints its line", async () => {
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha": { status: 200, body: GROUP } });
    const json = await cli(["task", "show", "g-alpha", "x", "--json"], p.dir);
    expect(json.code, json.stderr).toBe(0);
    // mutation: drop `...(cost === null ? {} : { cost })` from the compose -> red
    expect(json.json().body.cost).toMatchObject({ taskId: "x", runs: 2, tokens: 4_000_000, comparable: 3, medianTokens: 1_000_000, reasons: ["tokens-multiple"] });
    const human = await cli(["task", "show", "g-alpha", "x"], p.dir);
    // mutation: drop the cost line from the format -> red
    expect(human.stdout.split("\n")).toContain("cost: task x: 2 runs, 10 min, 4,000,000 tokens; group median excluding this task, over 3 finished tasks: 1,000,000 tokens, 5 min; flagged: 4.0x the median tokens (a notice: nothing was paused or stopped)");
  });

  // Tester #539: the retries come from each of the task's runs' results (`checkRetries` per attempt), summed per check.
  it("sums the retries over the task's runs into --json and the cost line (#539)", async () => {
    const attempt = (checkRetries?: unknown[]) => ({ attempt: 1, ...(checkRetries === undefined ? {} : { checkRetries }) });
    const results = (runId: string, attempts: unknown[]) => ({ status: 200, body: { schema: "orca-run-results-v1", runId, groupId: "g-alpha", taskId: "x", attempts } });
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha": { status: 200, body: GROUP },
      "GET runs/run-x0/results": results("run-x0", [attempt([{ rejectCategory: "required-check-failed", command: "npm test", count: 2 }]), attempt()]),
      "GET runs/run-x/results": results("run-x", [attempt([{ rejectCategory: "required-check-failed", command: "npm test", count: 1 }, { rejectCategory: "verifier-rejected", command: null, count: 1 }])]),
      // Another task's run is not read into this task's line.
      "GET runs/run-a/results": results("run-a", [attempt([{ rejectCategory: "required-check-failed", command: "other", count: 9 }])]) });
    const json = await cli(["task", "show", "g-alpha", "x", "--json"], p.dir);
    expect(json.code, json.stderr).toBe(0);
    // mutation: drop the retries read from the compose -> absent, red
    expect(json.json().body.retries).toEqual([{ rejectCategory: "required-check-failed", command: "npm test", count: 3 }, { rejectCategory: "verifier-rejected", command: null, count: 1 }]);
    expect((await cli(["task", "show", "g-alpha", "x"], p.dir)).stdout).toContain("(a notice: nothing was paused or stopped); retried after required-check-failed: npm test ×3; retried after verifier-rejected ×1");
    // A panel without the results read (or none retried): no key, and the line as before.
    const plain = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha": { status: 200, body: GROUP } });
    const none = await cli(["task", "show", "g-alpha", "x", "--json"], plain.dir);
    expect(none.code, none.stderr).toBe(0);
    expect(Object.hasOwn(none.json().body, "retries")).toBe(false);
  });
});
