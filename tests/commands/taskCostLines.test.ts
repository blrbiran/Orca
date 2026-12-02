// Tester #321 part C: an orchestrating agent polls `group brief` and reads `task show`; a task costing a multiple of its
// group (or running past 30 minutes) must reach it there too, in words and in --json, and be said to be a notice only.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { taskCostLine } from "../../src/commands/domains/usageLines.js";
import type { TaskCost } from "../../src/control/taskCost.js";

useFakePanels();

const MIN = 60_000;
const T8: TaskCost = { taskId: "T8", runs: 3, tokens: 14_503_083, ms: 55.4 * MIN, underWay: false, comparable: 5, medianTokens: 3_000_000, medianMs: 10 * MIN,
  tokensMultiple: 14_503_083 / 3_000_000, timeMultiple: 5.54, reasons: ["tokens-multiple", "time-multiple"] };
const T8_LINE = "cost: task T8: 3 runs, 55 min, 14,503,083 tokens; group median excluding this task, over 5 finished tasks: 3,000,000 tokens, 10 min; flagged: 4.8x the median tokens, 5.5x the median time (a notice: nothing was paused or stopped)";

describe("the cost line (#321 C)", () => {
  it("says what the task cost, against what, and why it is flagged", () => {
    expect(taskCostLine(T8)).toBe(T8_LINE);
  });

  it("says how many finished tasks there are when there is no median, and nothing flagged for an ordinary task", () => {
    expect(taskCostLine({ ...T8, runs: 1, underWay: true, comparable: 2, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: [] }))
      .toBe("cost: task T8: 1 run, 55 min, 14,503,083 tokens so far; 2 finished tasks to compare with, 3 needed for a median");
    expect(taskCostLine({ ...T8, runs: 1, comparable: 1, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: [] }))
      .toContain("; 1 finished task to compare with,");
    // With no median, a task past 30 minutes is flagged by the absolute line.
    expect(taskCostLine({ ...T8, runs: 1, comparable: 2, medianTokens: null, medianMs: null, tokensMultiple: null, timeMultiple: null, reasons: ["long-running"] }))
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
    expect(out.stdout.split("\n")).toContain(T8_LINE);
    const plain = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: BRIEF } });
    expect((await cli(["group", "brief", "g-alpha"], plain.dir)).stdout).not.toContain("cost: task");
  });
});

// Tester #539: "I spent 1.5M extra tokens on a retry and only task show tells me why" -- the brief an orchestrating agent
// polls names a cost-flagged task's retries too, on its cost line and in --json as taskRetries. Only a flagged task's: the
// group's results are read only then, as the brief is polled and that read costs several times the brief.
describe("group brief's retries (#539)", () => {
  const results = (tasks: Array<{ taskId: string; runs: unknown[] }>) => ({ status: 200, body: { schema: "orca-group-results-v1", groupId: "g-alpha", tasks } });
  const retried = (checkRetries: unknown[]) => ({ runId: "r", attempts: [{ attempt: 1, checkRetries }, { attempt: 2 }] });
  const GROUP_RESULTS = results([
    { taskId: "T8", runs: [retried([{ rejectCategory: "required-check-failed", command: "npm test", count: 2 }]), retried([{ rejectCategory: "required-check-failed", command: "npm test", count: 1 }])] },
    { taskId: "y", runs: [retried([{ rejectCategory: "verifier-rejected", command: null, count: 1 }])] },
    { taskId: "z", runs: [{ runId: "rz", attempts: [{ attempt: 1 }] }] },
  ]);

  it("puts a flagged task's retries on its cost line and in --json, and no other task's", async () => {
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, costOutliers: [T8] } },
      "GET groups/g-alpha/results": GROUP_RESULTS });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    const lines = out.stdout.split("\n");
    // mutation: pass no retries to the brief's taskCostLine -> T8_LINE alone, red
    expect(lines).toContain(`${T8_LINE}; retried after required-check-failed: npm test ×3`);
    // y was retried but is not flagged: task show and the panel name it, the brief does not.
    // mutation: drop the flagged filter on the tasks read -> y in taskRetries (and in the text dump), red
    expect(out.stdout).not.toContain("verifier-rejected");
    const json = await cli(["group", "brief", "g-alpha", "--json"], p.dir);
    expect(json.code, json.stderr).toBe(0);
    // mutation: attach taskRetries to the text body only -> absent under --json, red
    expect(json.json().body.taskRetries).toEqual([{ taskId: "T8", retries: [{ rejectCategory: "required-check-failed", command: "npm test", count: 3 }] }]);
  });

  it("does not read the group's results when no task is flagged", async () => {
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: BRIEF }, "GET groups/g-alpha/results": GROUP_RESULTS });
    for (const argv of [["group", "brief", "g-alpha"], ["group", "brief", "g-alpha", "--json"]]) {
      const out = await cli(argv, p.dir);
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout).not.toContain("retried after");
    }
    // mutation: read the results whatever the brief says -> a request to groups/g-alpha/results, red
    expect(p.requests.map((request) => request.path).filter((path) => path.includes("/results"))).toEqual([]);
  });

  it("adds nothing when the results do not read (an older panel, a group without a plan) or nothing was retried", async () => {
    const extras: Array<Parameters<typeof fakePanel>[0]> = [{}, { "GET groups/g-alpha/results": results([{ taskId: "z", runs: [{ runId: "rz", attempts: [{ attempt: 1 }] }] }]) }];
    for (const extra of extras) {
      const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, costOutliers: [T8] } }, ...extra });
      const out = await cli(["group", "brief", "g-alpha"], p.dir);
      expect(out.code, out.stderr).toBe(0);
      expect(out.stdout.split("\n")).toContain(T8_LINE);
      expect(out.stdout).not.toContain("retries:");
      const json = await cli(["group", "brief", "g-alpha", "--json"], p.dir);
      expect(json.code, json.stderr).toBe(0);
      expect(Object.hasOwn(json.json().body, "taskRetries")).toBe(false);
    }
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
