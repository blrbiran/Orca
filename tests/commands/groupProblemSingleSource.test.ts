// #668: a group's problem and the commands that answer it had one derivation on the panel (controlViews.ts) and another
// in the CLI (verbs.ts problem/next lines), so `group show`, `group brief` and the Web could name different next steps
// for the same group. The panel's derivation is now the only one -- the group's problems (groupProblemsOf) and a
// blocked task's budget wait (budgetWaitOf) -- and the CLI renders what it sends. For representative states, read from
// one store, the problem codes and commands `group show` and `group brief` print are exactly the panel's, in order, and
// the CLI prints no `next:` of its own.
import { groupCapWait } from "../../src/control/usagePause.js";
import { describe, expect, it } from "vitest";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { driverHarness, git } from "../control/fixtures/driverHarness.js";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";

useFakePanels();

type Harness = Awaited<ReturnType<typeof driverHarness>>;
type Problem = { code: string; next: string[] };

const patchGroup = (t: Harness, patch: Record<string, unknown>): void => {
  const row = t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!;
  t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...JSON.parse(String(row.body)), ...patch }));
};
const patchWork = (t: Harness, taskId: string, patch: Record<string, unknown>): void => {
  const row = t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id=?").get(taskId)!;
  t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id=?").run(JSON.stringify({ ...JSON.parse(String(row.body)), ...patch }), taskId);
};

/** `group show` and `group brief` text, each from the panel's own read of the same store. */
async function printed(t: Harness): Promise<{ show: string[]; brief: string[] }> {
  const summary = readGroupSummary(t.h.store, "g");
  const p = await fakePanel({
    "GET group-ids": { status: 200, body: { groupIds: ["g"] } },
    "GET groups/g": { status: 200, body: readControlGroup(t.h.store, "e", "g") },
    "GET groups/g/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...summary } },
  });
  const show = await cli(["group", "show", "g"], p.dir), brief = await cli(["group", "brief", "g"], p.dir);
  expect(show.code, show.stderr).toBe(0);
  expect(brief.code, brief.stderr).toBe(0);
  return { show: show.stdout.split("\n"), brief: brief.stdout.split("\n") };
}

/**
 * The group-level blocks a reader acts on: a top-level `problem: <code>` (a task's first failure names its task, so it is
 * not one) and the `next:` / `  or:` lines right after it. A `next:` line under no problem is the CLI's own advice and is
 * collected with a null code, so a reintroduced CLI derivation fails the comparison.
 */
function groupBlocks(lines: readonly string[]): Array<{ code: string | null; next: string[] }> {
  const blocks: Array<{ code: string | null; next: string[] }> = [];
  let open: { code: string | null; next: string[] } | null = null;
  for (const line of lines) {
    // A code can hold spaces (the failed command); a `why` the code does not already say follows in parentheses.
    const problem = /^problem: (.+?)(?: \([^()]*\))?$/.exec(line);
    if (problem !== null && !line.includes(" — task ")) { open = { code: problem[1]!, next: [] }; blocks.push(open); continue; }
    const next = /^next: (.+)$/.exec(line) ?? (open === null ? null : /^ {2}or: (.+)$/.exec(line));
    if (next !== null && !line.startsWith("next: orca group confirm ")) {
      if (open === null || (line.startsWith("next: ") && open.next.length > 0)) { open = { code: null, next: [] }; blocks.push(open); }
      open.next.push(next[1]!);
      continue;
    }
    open = null;
  }
  return blocks;
}

/** A task's budget wait as one reader prints it: the `  next:` / `  or:` commands after its line. */
function taskCommands(lines: readonly string[], heading: (line: string) => boolean): string[] {
  const at = lines.findIndex(heading);
  if (at < 0) return [];
  const commands: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const command = /^ {2}(?:next|or): (.+)$/.exec(line);
    if (command !== null) commands.push(command[1]!);
    else if (!line.startsWith("  ")) break;
  }
  return commands;
}

async function expectGroupProblemsRendered(t: Harness, expected: Problem[]): Promise<void> {
  const summary = readGroupSummary(t.h.store, "g");
  const served = (summary.groupProblems ?? []).map(({ code, next }) => ({ code, next }));
  expect(served).toEqual(expected);
  expect(summary.groupProblem ?? undefined).toEqual(summary.groupProblems?.[0]);
  const { show, brief } = await printed(t);
  expect(groupBlocks(show)).toEqual(served);
  expect(groupBlocks(brief)).toEqual(served);
}

const NOT_PASSED = { state: "not-passed", why: "unfunded", autoFixRounds: 1,
  rounds: [{ roundNo: 1, tip: "a".repeat(40), runId: null, at: 1, result: "unfunded", criteria: [], summary: "no budget for the fix" }] };
const FAILED = { tip: "a".repeat(40), result: "failed", commands: [{ command: "npm test", exit: "1", ms: 1 }], at: 1, tail: "1 failed" };
const RECHECK = "orca group recheck g", WAIVE = "orca group waive-acceptance g --note '<why>' --as-person";
const REVIEW_ANSWERS = ["orca group review-fix g --goal '<what to fix>'", "orca group review-rerun g --note '<what to look at>'", "orca group review-accept g --note '<why accept as is>'"];

describe("group show and group brief print the panel's group problems, and none of their own (#668)", { timeout: 60_000 }, () => {
  it("a requirement review that did not pass", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      patchGroup(t, { status: "review", requirementReview: NOT_PASSED });
      await expectGroupProblemsRendered(t, [{ code: "requirement-review-not-passed:unfunded", next: REVIEW_ANSWERS }]);
    } finally { await t.h.dispose(); }
  });

  it("a failed acceptance and a review that did not pass: both, acceptance first", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      patchGroup(t, { status: "review", acceptance: FAILED, requirementReview: NOT_PASSED });
      await expectGroupProblemsRendered(t, [{ code: "group-acceptance-failed:npm test", next: [RECHECK, WAIVE] },
        { code: "requirement-review-not-passed:unfunded", next: REVIEW_ANSWERS }]);
    } finally { await t.h.dispose(); }
  });

  // The CLI used to print its own problem (the scan error) and its own next (orca doctor) while the panel offered recheck
  // and waive for the same record. mutation: drop doctorFirst in groupProblemsOf -> no `orca doctor`, red here
  it("a test-change scan that could not finish is inspected first, on both readers", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      // The record groupAcceptance.ts writes when the scan throws: no commands ran, no digest.
      patchGroup(t, { status: "review", acceptance: { tip: "a".repeat(40), result: "failed", commands: [], at: 1,
        testChanges: { base: "b".repeat(40), paths: [], weakeningSignals: [], digest: "", error: "test-change-scan-failed: base revision is missing" } } });
      await expectGroupProblemsRendered(t, [{ code: "group-acceptance-failed:?", next: ["orca doctor", RECHECK, WAIVE] }]);
    } finally { await t.h.dispose(); }
  });

  it("a pending test change that is also the review's only failure: one problem, the review's answers folded in", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const tip = git(t.repo, "rev-parse", "main");
      patchGroup(t, { status: "review",
        acceptance: { tip, result: "test-change-pending", commands: [], at: 1, testChanges: { base: tip, paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed" } },
        requirementReview: { state: "not-passed", why: "test-change-only", autoFixRounds: 0, rounds: [{ roundNo: 1, tip, runId: null, at: 1, result: "not-met", summary: "only the test", criteria: [] }] } });
      await expectGroupProblemsRendered(t, [{ code: "test-change-pending", next: [
        `orca group accept-test-changes g --note '<why>' --tip ${tip} --digest ${"d".repeat(64)} --as-person`,
        "orca group review-rerun g --note '<after restoring the changed test paths>'", "orca group review-accept g --note '<why accept as is>'"] }]);
    } finally { await t.h.dispose(); }
  });

  it("no problem: neither reader prints a problem or a next", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      await expectGroupProblemsRendered(t, []);
    } finally { await t.h.dispose(); }
  });
});

describe("a blocked task's budget wait: group show's next and the brief's first failure are the panel's one list (#668)", { timeout: 60_000 }, () => {
  async function expectBudgetWaitRendered(t: Harness, heading: string, expected: string[]): Promise<void> {
    const item = readControlGroup(t.h.store, "e", "g").workItems.find((w) => w.taskId === "a")!;
    const failure = readGroupSummary(t.h.store, "g").card!.firstFailure!;
    expect(item.budgetState?.next).toEqual(expected);
    expect([failure.next, ...(failure.alternatives ?? [])]).toEqual(expected);
    const { show, brief } = await printed(t);
    expect(taskCommands(show, (line) => line.startsWith(`task a: ${heading}`))).toEqual(expected);
    expect(taskCommands(brief, (line) => line.startsWith(`problem: ${failure.cause} — task a`))).toEqual(expected);
  }

  it("at the group cap: the one group-level raise that continues every parked task", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #717/#718): the group-cap ask is one group-level
      // limit that funds every parked task (usagePause.ts groupCapWait), asked only when nothing can return budget.
      patchGroup(t, { limit: { ...(JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as { limit: object }).limit, tokens: 100_000 } });
      patchWork(t, "a", { status: "blocked", groupCapStop: { runId: "run-capped", at: 1, observedTokens: 2_900_000 } });
      const wait = groupCapWait(t.h.store, "g")!;
      expect(wait).toMatchObject({ state: "limit", taskIds: ["a"] });
      expect(wait.requiredLimit!.tokens).toBeGreaterThan(100_000);
      await expectBudgetWaitRendered(t, "group cap reached", [`orca group set-limit g --limit ${wait.requiredLimit!.tokens} --as-person`]);
    } finally { await t.h.dispose(); }
  });

  // The CLI printed `--decision continue [--note ...]  or  --decision stop` while the card printed `continue|stop`.
  it("at its pause line: continue, then stop", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      patchWork(t, "a", { status: "blocked", usagePause: { line: 10, multiple: 1, usedTokens: 12, expectationTokens: 1, runId: "run-paused", at: 1 } });
      await expectBudgetWaitRendered(t, "waiting for a decision", ["orca task decide-usage g a --decision continue", "orca task decide-usage g a --decision stop"]);
    } finally { await t.h.dispose(); }
  });

  it("stopped over its expectation: a fresh claim", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      patchWork(t, "a", { status: "blocked", usageStopped: { at: 1, principal: "user:owner" } });
      await expectBudgetWaitRendered(t, "stopped over its expectation", ["orca task retry g a --as-person"]);
    } finally { await t.h.dispose(); }
  });
});

// #668 remainder: the Overview's "needs you" (controlOverview.ts) decided a group's problems and a parked task's budget wait
// by its own reading of the records, so it could disagree with the summary's groupProblems and the card's firstFailure
// for the same store -- e.g. an acceptance whose only failure is a pending test change was a group problem with a
// person-only answer, yet no Overview row and needsYou false. The Overview now takes both from the same derivations.
describe("the Overview's needs-you agrees with the group's problems and the card's budget wait (#668)", { timeout: 60_000 }, () => {
  /** The overview's group-level problem rows (task-attention, the group's Problems region, no task) and its flag. */
  function overviewOf(t: Harness): { needsYou: boolean | undefined; reasons: string[] } {
    const overview = readControlOverview(t.h.store, "e");
    const group = overview.groups.find((g) => g.groupId === "g");
    const reasons = overview.steps.filter((s) => s.groupId === "g" && s.kind === "task-attention" && s.taskId === null
      && s.destination.kind === "group" && s.destination.region === "problem").map((s) => s.reason);
    return { needsYou: group?.needsYou, reasons };
  }

  const states: Array<[string, (t: Harness) => void]> = [
    ["a requirement review that did not pass", (t) => patchGroup(t, { status: "review", requirementReview: NOT_PASSED })],
    ["a failed acceptance and a review that did not pass", (t) => patchGroup(t, { status: "review", acceptance: FAILED, requirementReview: NOT_PASSED })],
    // The disagreement this pins: a pending test change is a group problem whose only answer is a person's approval.
    ["an acceptance waiting on a test-change approval", (t) => {
      const tip = git(t.repo, "rev-parse", "main");
      patchGroup(t, { status: "review", acceptance: { tip, result: "test-change-pending", commands: [], at: 1,
        testChanges: { base: tip, paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed" } } });
    }],
    ["no problem", () => undefined],
  ];
  for (const [name, arrange] of states) {
    it(`${name}: one row per served problem, and needs-you exactly when there is one`, async () => {
      const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
        patchWork(t, "a", { status: "done" }); patchWork(t, "b", { status: "done" });
        arrange(t);
        const served = (readGroupSummary(t.h.store, "g").groupProblems ?? []).map((p) => p.code);
        // mutation: restore the overview's own acceptance rule (summary.acceptance.result === "failed") -> the
        // test-change-pending case has no row and needsYou false, red here
        expect(overviewOf(t)).toEqual({ needsYou: served.length > 0, reasons: served });
      } finally { await t.h.dispose(); }
    });
  }

  const waits: Array<[string, Record<string, unknown>]> = [
    // The harness's group has no token limit, so the current limit already funds the parked task: group-cap-waiting.
    ["parked at the group cap that the limit funds again", { status: "blocked", groupCapStop: { runId: "run-capped", at: 1, observedTokens: 2_900_000 } }],
    ["at its pause line", { status: "blocked", usagePause: { line: 10, multiple: 1, usedTokens: 12, expectationTokens: 1, runId: "run-paused", at: 1 } }],
    ["stopped over its expectation", { status: "blocked", usageStopped: { at: 1, principal: "user:owner" } }],
    // A pause line beside a stale group-cap record: the card names the pause (budgetWaitOf checks it first), so the
    // Overview must not skip the task as a cap wait budget can answer by itself.
    ["at its pause line beside a group-cap record", { status: "blocked", usagePause: { line: 10, multiple: 1, usedTokens: 12, expectationTokens: 1, runId: "run-paused", at: 1 },
      groupCapStop: { runId: "run-capped", at: 1, observedTokens: 2_900_000 } }],
  ];
  for (const [name, patch] of waits) {
    it(`a task ${name}: the Overview needs you exactly when the card names a failure`, async () => {
      const t = await driverHarness([{ taskId: "a" }]); try {
        patchWork(t, "a", patch);
        const failure = readGroupSummary(t.h.store, "g").card?.firstFailure ?? null;
        const taskRows = readControlOverview(t.h.store, "e").steps.filter((s) => s.groupId === "g" && s.taskId === "a");
        // mutation: in controlOverview.ts skip every blocked task with a groupCapStop when the cap wait is not limit/unknown
        // (the overview's own rule, ignoring the pause budgetWaitCause checks first) -> the last case has no row, red here
        expect(taskRows.length > 0).toBe(failure !== null);
        expect(overviewOf(t).needsYou).toBe(failure !== null);
      } finally { await t.h.dispose(); }
    });
  }
});
