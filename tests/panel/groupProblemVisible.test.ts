// Tester #359 (#377 layer 4), plan 2026-11-18 tester batch D, Task V1: a requirement review that did not pass was only on
// the Web Problems row and `group show`. A group with every task done looked like "7/7, reviewing normally" to the card's
// firstFailure (tasks only), to `group brief`'s text and to `orca status`. The summary now carries a group-level problem
// beside firstFailure -- never instead of a task's failure -- and the brief and status read it.
import { describe, expect, it } from "vitest";
import { groupProblemLines } from "../../src/commands/domains/verbs.js";
import { workHealthCheck } from "../../src/commands/status.js";
import { withNeedsYou } from "../../src/panel/controlOverview.js";
import { groupSummarySchema } from "../../src/control/webProtocol.js";
import { readControlRecovery, readControlSummary, readGroupSummary } from "../../src/panel/controlViews.js";
import { cli, fakePanel, useFakePanels } from "../commands/fixtures/fakePanel.js";
import { driverHarness, git } from "../control/fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

useFakePanels();

const NOT_PASSED = { state: "not-passed", why: "unfunded", autoFixRounds: 1,
  rounds: [{ roundNo: 1, tip: "a".repeat(40), runId: null, at: 1, result: "unfunded", criteria: [], summary: "no budget for the fix" }] };

type Store = Awaited<ReturnType<typeof driverHarness>>["h"]["store"];
const setWork = (store: Store, taskId: string, status: string): void => {
  const row = store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id=?").get(taskId)!;
  store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id=?").run(JSON.stringify({ ...JSON.parse(String(row.body)), status }), taskId);
};
const setReview = (store: Store, review: unknown): void => {
  const row = store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!;
  store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...JSON.parse(String(row.body)), status: "review", requirementReview: review }));
};

describe("a not-passed requirement review is a group problem (#359)", { timeout: loadScaledMs(60_000) }, () => {
  it("every task done: the summary names the review's problem and its three answers; firstFailure stays the tasks'", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      setWork(t.h.store, "a", "done"); setWork(t.h.store, "b", "done");
      setReview(t.h.store, NOT_PASSED);
      const summary = readGroupSummary(t.h.store, "g");
      expect(groupSummarySchema.safeParse(summary).success).toBe(true);
      // mutation: drop the groupProblem assignment in readGroupSummaryFromSnapshot -> red here
      expect(summary.groupProblem).toEqual({ code: "requirement-review-not-passed:unfunded", why: "unfunded", next: [
        "orca group review-fix g --goal '<what to fix>'", "orca group review-rerun g --note '<what to look at>'", "orca group review-accept g --note '<why accept as is>'",
      ] });
      expect(summary.card?.firstFailure).toBeNull();
    } finally { await t.h.dispose(); }
  });

  // Review Focus 1: the task's failure still wins firstFailure; the group problem only sits beside it.
  it("a failed task keeps firstFailure, and the group problem is still given", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      setWork(t.h.store, "a", "done"); setWork(t.h.store, "b", "blocked");
      setReview(t.h.store, NOT_PASSED);
      const summary = readGroupSummary(t.h.store, "g");
      expect(summary.card?.firstFailure).toMatchObject({ taskId: "b", cause: "task-blocked" });
      expect(summary.groupProblem?.code).toBe("requirement-review-not-passed:unfunded");
    } finally { await t.h.dispose(); }
  });

  // #359 review (M2): the summary's next and `group show`'s lines come from one place (groupProblemAnswers.ts). A review
  // whose criteria no change to files can meet, one of them by the plan, is answered by a new plan draft first.
  // Tester #392 (human ruling 2026-11-20: drop the requirement-feedback next, it fails after confirm): the plan branch names
  // `orca requirement open --idea`, which works after a split is accepted.
  it("not fixable by work, one criterion the plan's: next leads with a new requirement, as group show does", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      setWork(t.h.store, "a", "done");
      const review = { state: "not-passed", why: "not-fixable-by-work", autoFixRounds: 0, rounds: [{ roundNo: 1, tip: "a".repeat(40), runId: null, at: 1, result: "not-met",
        criteria: [{ id: "c1", verdict: "not-met", evidence: [], missing: "a plan step", fixableBy: "plan" }], summary: "the plan omits it", leftToPerson: ["c1"] }] };
      setReview(t.h.store, review);
      const summary = readGroupSummary(t.h.store, "g");
      // mutation: groupProblemOf's own not-fixable list ([accept, rerun]) -> no requirement-open first, red here
      // #542 (spec 2026-12-02 edit-accepted-criterion-lite R1.4): amending the left criterion follows the new requirement.
      expect(summary.groupProblem?.next).toEqual(["orca requirement open --idea '<the requirement, with the plan changed>'",
        "orca requirement amend-criterion g --ac c1 --text '<corrected criterion>' --note '<why>' --as-person",
        "orca group review-accept g --note '<why accept as is>'", "orca group review-rerun g --note '<what to look at>'"]);
      // #668: group show renders the summary's problems; it has no review answers of its own.
      const shown = groupProblemLines(summary).filter((line) => /^(next|  or): /.test(line)).map((line) => line.replace(/^(next|  or): /, ""));
      expect(shown).toEqual(summary.groupProblem?.next);
    } finally { await t.h.dispose(); }
  });

  it("a passed review, or none, is no group problem", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      expect(readGroupSummary(t.h.store, "g")).not.toHaveProperty("groupProblem");
      setReview(t.h.store, { ...NOT_PASSED, state: "passed", why: undefined });
      expect(readGroupSummary(t.h.store, "g")).not.toHaveProperty("groupProblem");
    } finally { await t.h.dispose(); }
  });

  it("group brief's text names the review's problem and its answers", async () => {
    const brief = { schema: "orca-group-brief-v1", groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 5,
      requirementReview: { ...NOT_PASSED, problem: "requirement-review-not-passed:unfunded" },
      // #668: the brief is the summary, so it carries the server's groupProblems.
      groupProblems: [{ code: "requirement-review-not-passed:unfunded", why: "unfunded", next: ["orca group review-fix g-alpha --goal '<what to fix>'", "orca group review-rerun g-alpha --note '<what to look at>'"] }] };
    const p = await fakePanel({ "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", groups: [{ groupId: "g-alpha", state: "review", commandRevision: 5 }] } },
      "GET groups/g-alpha/brief": { status: 200, body: brief } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    const lines = out.stdout.split("\n");
    // mutation: drop groupProblemLines from the brief's format -> red here
    expect(lines).toContain("problem: requirement-review-not-passed:unfunded");
    expect(lines).toContain("  or: orca group review-rerun g-alpha --note '<what to look at>'");
  });

  it("orca status counts a group with a group problem as work waiting on a person", async () => {
    const p = await fakePanel({
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", groups: [
        { groupId: "g1", counts: { blocked: 0 }, stopState: null, needsYou: true, needsYouStep: { kind: "task-attention", reason: "requirement-review-not-passed:unfunded" },
          groupProblems: [{ code: "requirement-review-not-passed:unfunded", why: "unfunded", next: ["orca group review-rerun g1"] }] },
        // #222: an archived group's problem is not live work.
        { groupId: "old", archived: true, counts: { blocked: 0 }, stopState: null, needsYou: true, groupProblem: { code: "requirement-review-not-passed:failed", why: "failed", next: ["x"] } },
      ] } },
      "GET recovery": { status: 200, body: { schema: "orca-control-recovery-v1", blockers: [] } },
    });
    const check = await workHealthCheck({ env: { PATH: process.env.PATH, HOME: p.dir }, stateDirFlag: p.dir, checkout: process.cwd() });
    expect(check).toMatchObject({ level: "warn", subject: "work" });
    // #359 review I2: status counts the server's needs-you rule; the group's problem supplies the command.
    expect(check.fact).toContain("1 needing you (g1 requirement-review-not-passed:unfunded: orca group review-rerun g1)");
  });

  // #359 review I2: every task done and the group acceptance failed on the final tip -- a person's (recheck or waive). The
  // card's firstFailure is the tasks' and empty; `orca status` said ok. The check fails only in the acceptance worktree.
  it("every task done and the group acceptance failed: the group problem names it, and orca status is not ok", async () => {
    const check = `case "$PWD" in *group-acceptance-*) false ;; *) true ;; esac`;
    // Two tasks: a one-task group's tip is its only task's checked merge, so its acceptance is not needed.
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check] }); try {
      await t.claim(); await t.claim();
      const driver = t.driver();
      const deadline = Date.now() + loadScaledMs(30_000);
      while (readGroupSummary(t.h.store, "g").acceptance?.result !== "failed" && Date.now() < deadline) { await driver.round(); await new Promise((r) => setTimeout(r, 50)); }
      const summary = readGroupSummary(t.h.store, "g");
      expect(summary.acceptance?.result).toBe("failed");
      expect(summary.completion).toEqual({ done: 2, total: 2 });
      expect(summary.card?.firstFailure).toBeNull();
      // mutation: drop the acceptance branch of groupProblemOf -> red here
      expect(summary.groupProblem).toEqual({ code: summary.acceptance!.problem, why: "group-acceptance-failed", next: ["orca group recheck g", "orca group waive-acceptance g --note '<why>' --as-person"] });
      const read = readControlSummary(t.h.store, "e", null), groups = withNeedsYou(t.h.store, read.groups);
      expect(groups[0]).toMatchObject({ groupId: "g", needsYou: true });
      const status = async (body: unknown) => {
        const p = await fakePanel({ "GET summary": { status: 200, body }, "GET recovery": { status: 200, body: readControlRecovery(t.h.store, "e") } });
        return workHealthCheck({ env: { PATH: process.env.PATH, HOME: p.dir }, stateDirFlag: p.dir, checkout: process.cwd() });
      };
      expect(await status({ ...read, groups })).toMatchObject({ level: "warn", subject: "work" });
      // A panel before #359 sends needsYou and no groupProblem: the needs-you rule alone makes it a warning.
      // mutation: drop `needsYou` from workHealthCheck's count -> red here (level ok)
      expect(await status({ ...read, groups: groups.map(({ groupProblem: _, ...group }) => group) })).toMatchObject({ level: "warn", subject: "work" });
    } finally { await t.h.dispose(); }
  });

  it("a measured shortfall's group problem offers recheck but no waiver", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const shortfall = { tip: "a".repeat(40), result: "failed", commands: [{ command: "npm test", exit: "0", ms: 1 }], at: 1,
        evidence: { cwd: null, head: "a".repeat(40), trackedFiles: 4, testFiles: 2, tests: 79, suiteTests: [79], baselineTests: 552,
          baselineCount: { state: "counted", tests: 552, source: "base-suite" }, shortfall: { tests: 79, baselineTests: 552 } } };
      const row = t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...JSON.parse(String(row.body)), status: "review", acceptance: shortfall }));
      expect(readGroupSummary(t.h.store, "g").groupProblem).toEqual({
        code: "group-acceptance-failed:npm test", why: "group-acceptance-failed", next: ["orca group recheck g"],
      });
    } finally { await t.h.dispose(); }
  });

  it("shows changed test paths and the person-only acceptance disposition", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const groupBody = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      const tip = git(t.repo, "rev-parse", "main");
      groupBody.acceptance = { tip, result: "test-change-pending", commands: [], at: 1,
        testChanges: { base: tip, paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed" } };
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(groupBody));
      const summary = readGroupSummary(t.h.store, "g");
      expect(summary.acceptance).toMatchObject({ problem: "test-change-pending", testChanges: { paths: ["tests/a.test.ts"] } });
      // Ruling (2026-12-17, #721): copy the checked tip and digest; approval is still person-only.
      const approve = `orca group accept-test-changes g --note '<why>' --tip ${tip} --digest ${"d".repeat(64)} --as-person`;
      expect(summary.groupProblem).toEqual({ code: "test-change-pending", why: "test-change-pending", next: [approve] });
      groupBody.requirementReview = { state: "not-passed", why: "test-change-only", autoFixRounds: 0,
        rounds: [{ roundNo: 1, tip, runId: null, at: 1, result: "not-met", summary: "only the changed test", criteria: [
          { id: "AC1", verdict: "not-met", evidence: [{ path: "tests/a.test.ts", line: 1 }], missing: "the test change is not accepted", fixableBy: "work" },
        ] }] };
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(groupBody));
      expect(readGroupSummary(t.h.store, "g").groupProblem).toEqual({ code: "test-change-pending", why: "test-change-review", next: [
        approve, "orca group review-rerun g --note '<after restoring the changed test paths>'", "orca group review-accept g --note '<why accept as is>'",
      ] });
    } finally { await t.h.dispose(); }
  });
});
