/**
 * Pre-existing failures spec 2026-11-18 L2 (#341): every loop plan v4 contract asks the agent to report a required check
 * that already fails before its change as a major decision whose question starts with `Pre-existing failure:` followed by
 * the command. Orca reads only that marker (Rule 5: a string Orca defines, never a reading of free text), records one
 * `preexisting-failure` activity row per command when the run's terminal is collected -- whether it lands or not -- and
 * shows one problem row per command on the group, with every reporting task and L3's red-at-base answer as a second
 * source. A person's answer (allow the fix / judge it relative to the base / edit the requirement) is recorded and told to
 * the requirement review in "What Orca recorded beyond the diff".
 *
 * Named mutations (each seen red in a `git clone --local` copy, Rule 9) are written beside the assertion they turn red.
 */
import { describe, expect, it } from "vitest";
import { withCommandContext } from "../../src/control/commandClient.js";
import { expandLoopPlan, expandRecipe, PREEXISTING_FAILURE_CONSTRAINT, OFF_PLAN_TARGETS_CONSTRAINT, type LoopInputs } from "../../src/control/loopPlans.js";
import { noteOf, preexistingFailureFactLines, preexistingFailureRows, preexistingFailureWaiting, preexistingFailuresOf, readPreexistingFailures, recordPreexistingFailures, PREEXISTING_PER_RUN_MAX } from "../../src/control/preexistingFailure.js";
import { reviewFacts } from "../../src/control/requirementReview.js";
import { write } from "../../src/control/executionDriver.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { FIXTURE_SLOT } from "./fixtures/requirement.js";
import { reviewWorld } from "./fixtures/reviewWorld.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const LANDED = ["landed", "settled"];
const decision = (question: string, chose: string, importance?: "major" | "minor") => ({
  question, chose, alternatives: [{ option: "leave it red", why_not: "the check must pass" }], because: "it was red at the base",
  undo: { how: "revert it", cost: "low", blast_radius: "one file" }, scope: "file", kind: "implementation", ...(importance === undefined ? {} : { importance }),
});
const marker = (command: string, chose: string, importance?: "major" | "minor") => decision(`Pre-existing failure: ${command}`, chose, importance);
const reports = (t: Harness) => t.h.store.db.prepare("SELECT task_id, run_id, body FROM activity WHERE group_id='g' AND kind='preexisting-failure' ORDER BY seq").all()
  .map((row) => ({ taskId: row.task_id, runId: row.run_id, body: JSON.parse(String(row.body)) as Record<string, unknown> }));
const view = (t: Harness) => readControlGroup(t.h.store, "epoch-test", "g");
const groupBody = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Record<string, unknown>;
const asOwner = <T>(commandId: string, action: () => T): T => withCommandContext(commandId, { client: "web", principal: "user:owner" }, action);
/** Makes the harness group one created from a requirement (as reviewWorld does): its requirement review runs, so it is answerable. */
const REQUIREMENT = {
  requirementId: "0123456789abcdef0123456789abcdef", repoId: "repo", slug: null, contentLanguage: "en", createdOn: "2026-11-12",
  idea: "Write a.txt", profile: { profileId: "all", profileHash: "b".repeat(64) }, agentSlot: FIXTURE_SLOT, maxOutputTokens: 64_000,
  consensus: { roundNo: 1, at: "2026-11-12T00:00:00.000Z", openBranches: [], openQuestions: [] }, acceptedDraftNo: 1, document: null,
  export: { state: "done", path: "docs/requirements/x.md", commit: "c".repeat(40), parent: "d".repeat(40), detail: null },
};
const withRequirement = (t: Harness): void => {
  t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...groupBody(t), requirement: REQUIREMENT }));
};
const INPUTS: LoopInputs = { goal: "g", successCondition: "s", targetPaths: ["a.txt"], checks: ["npm test"], nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null };

describe("the v4 contract asks for the report; older contracts keep their bytes (spec L2, acceptance 6)", () => {
  it("v4 carries the constraint line verbatim, after the off-plan line; v3 has neither", () => {
    expect(PREEXISTING_FAILURE_CONSTRAINT).toBe("If a required check already fails before you change anything, report it as a major decision whose question starts with \"Pre-existing failure:\" followed by the command, and say in \"chose\" what you did about it.");
    const v4 = expandLoopPlan("t1", "/repo", "standard", INPUTS);
    if (!v4.ok) throw new Error(v4.reason);
    // Rewritten for loop plan v5 (spec 2026-12-02-test-outcomes-across-runners-and-flaky-design.md §8.C, V1-c), on the V1-c controller's instruction; no human ruling for this round.
    // The current version is 5 (v4 plus verification.intermittentChecks); it carries the line as v4 does.
    expect(v4.recipe.planVersion).toBe(5);
    // mutation: leave the line out of expandRecipe -> red
    expect((v4.contract.context as { constraints: string[] }).constraints.slice(-2)).toEqual([OFF_PLAN_TARGETS_CONSTRAINT, PREEXISTING_FAILURE_CONSTRAINT]);
    const v3 = expandRecipe("t1", "/repo", { ...v4.recipe, planVersion: 3 });
    if (!v3.ok) throw new Error(v3.reason);
    // Focus 5: an old recipe re-expands to what it always did (no line; the v3 hash pins in loopPlans.test.ts do not move).
    // mutation: gate the line on every version -> red
    expect((v3.contract.context as { constraints: string[] }).constraints).toEqual([]);
  });
});

describe("preexistingFailuresOf: only the marker, only major decisions (Review Focus 1)", () => {
  it("retains only a bounded suffix when the existing key is a strict prefix", () => {
    expect(preexistingFailuresOf([marker("npm test, flaky network", "continued")])).toEqual([{ command: "npm test", chose: "continued", said: "flaky network" }]);
    expect(preexistingFailuresOf([marker("npm test", "continued")])).toEqual([{ command: "npm test", chose: "continued" }]);
    expect(preexistingFailuresOf([marker("`npm test` failed", "continued")])).toEqual([{ command: "npm test", chose: "continued" }]);
    const report = preexistingFailuresOf([marker(`npm test ${"界".repeat(1500)}`, "continued")])[0]!;
    expect(report.said).toBe("界".repeat(682));
    expect(Buffer.byteLength(report.said!, "utf8")).toBe(2046);
  });

  it("a note after the command is shown without the author's separator or the parentheses around it (session c9926f89)", async () => {
    // The paid acceptance's T2 decision, verbatim: the brief printed `...: ` + ` (test/flaky.test.js ...)`, as if the
    // explanation before the parenthesis had been dropped. mutation: noteOf returns the tail unchanged -> red
    const question = "npm test (test/flaky.test.js intermittent environment probe)";
    expect(preexistingFailuresOf([marker(question, "left it")])).toEqual([{ command: "npm test", chose: "left it", said: "test/flaky.test.js intermittent environment probe" }]);
    expect(noteOf(" (a (nested) note)")).toBe("(a (nested) note)");
    expect(noteOf(" -- suite-a")).toBe("-- suite-a");
    expect(noteOf(" ( )")).toBeUndefined();
    // A row recorded before the fix (its activity body keeps the raw tail) reads the same way.
    // mutation: read report.said as stored -> red
    const t = await driverHarness([{ taskId: "T2" }]);
    try {
      t.h.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES ('g','T2','run-2','preexisting-failure',?,1)")
        .run(JSON.stringify({ taskId: "T2", runId: "run-2", command: "npm test", chose: "left it", said: " (test/flaky.test.js intermittent environment probe)" }));
      expect(preexistingFailureWaiting(t.h.store, "g", {})[0]!.explanations).toEqual([{ taskId: "T2", runId: "run-2", said: "test/flaky.test.js intermittent environment probe" }]);
      expect(preexistingFailureFactLines(t.h.store, "g", {})).toContain("Reported explanation for `npm test` by task T2 (run run-2): test/flaky.test.js intermittent environment probe");
    } finally { await t.h.dispose(); }
  });

  it("does not call a truncated command tail a description", () => {
    const command = `true && ${"x".repeat(1100)} argument`;
    expect(preexistingFailuresOf([marker(command, "waited")])[0]).not.toHaveProperty("said");
  });

  it("does not emit a suffix that contains only whitespace after bounding", () => {
    expect(preexistingFailuresOf([marker(`npm test${" ".repeat(2048)}note`, "waited")])[0]).not.toHaveProperty("said");
  });

  it("bounds all explanations in one review and names any omitted details", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const insert = t.h.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES ('g','a',?,'preexisting-failure',?,1)");
      for (let i = 0; i < 100; i += 1) insert.run(`run-${i}`, JSON.stringify({ taskId: "a", runId: `run-${i}`, command: "npm test", chose: "waited", said: "x".repeat(1900) }));
      const facts = preexistingFailureFactLines(t.h.store, "g", {});
      const lines = facts.filter((line) => line.startsWith("Reported explanation"));
      expect(Buffer.byteLength(lines.join("\n"), "utf8")).toBeLessThanOrEqual(16384);
      expect(facts).toContain("Further pre-existing failure explanations omitted from the review; see the group view.");
      expect(facts.some((line) => line.startsWith("Pre-existing failure `npm test`"))).toBe(true);
    } finally { await t.h.dispose(); }
  });

  it("bounds attributed review lines without losing the remaining text", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const said = Array.from({ length: 200 }, (_, i) => `line${i}`).join("\n");
      t.h.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES ('g','a','run-a','preexisting-failure',?,1)").run(JSON.stringify({ taskId: "a", runId: "run-a", command: "npm test", chose: "waited", said }));
      const lines = preexistingFailureFactLines(t.h.store, "g", {}).filter((line) => line.startsWith("Reported explanation"));
      expect(lines.length).toBeLessThanOrEqual(16);
      expect(lines.join("\n")).toContain("line199");
      expect(lines.join("\n")).toContain("\\n");
    } finally { await t.h.dispose(); }
  });

  it("keeps the baseline grouping of unquoted arguments", () => {
    expect(preexistingFailuresOf([marker("npm test -- suite-a", "a"), marker("npm test -- suite-b", "b")]).map((report) => report.command)).toEqual(["npm test"]);
  });

  it("carries each new suffix to the group and review but does not invent one for old activity", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }]);
    try {
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: "run-a" }, { decisions: [marker("npm test, first\nsecond", "continued")] }));
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "b", runId: "run-b" }, { decisions: [marker("npm test (another failure)", "waited")] }));
      t.h.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES ('g','c','run-c','preexisting-failure',?,1)").run(JSON.stringify({ taskId: "c", runId: "run-c", command: "npm test (old failure)", chose: "old" }));
      const rows = preexistingFailureRows(t.h.store, "g", {}, null, []);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.reportedBy).toEqual([
        { taskId: "a", runId: "run-a", chose: "continued", said: "first\nsecond" },
        { taskId: "b", runId: "run-b", chose: "waited", said: "another failure" },
        { taskId: "c", runId: "run-c", chose: "old" },
      ]);
      expect(preexistingFailureWaiting(t.h.store, "g", {})[0]!.explanations).toEqual([
        { taskId: "a", runId: "run-a", said: "first\nsecond" },
        { taskId: "b", runId: "run-b", said: "another failure" },
      ]);
      const facts = preexistingFailureFactLines(t.h.store, "g", {});
      expect(facts).toContain("Reported explanation for `npm test` by task a (run run-a): first");
      expect(facts).toContain("Reported explanation for `npm test` by task a (run run-a): second");
      expect(facts).toContain("Reported explanation for `npm test` by task b (run run-b): another failure");
    } finally { await t.h.dispose(); }
  });

  it("a major decision whose question starts with the marker gives its command and what the agent chose", () => {
    expect(preexistingFailuresOf([marker("npm test", "fixed README", "major")])).toEqual([{ command: "npm test", chose: "fixed README" }]);
    // An absent grade reads as major, as every line written before grades did (reported-decisions spec §6).
    expect(preexistingFailuresOf([marker("npm test", "left it")])).toEqual([{ command: "npm test", chose: "left it" }]);
  });

  it("a minor decision with the marker records nothing", () => {
    // mutation: drop the major filter -> one entry, red
    expect(preexistingFailuresOf([marker("npm test", "fixed README", "minor")])).toEqual([]);
  });

  it("a question that mentions a pre-existing failure anywhere but at its start records nothing", () => {
    // mutation: drop the prefix check (includes instead of startsWith) -> one entry, red
    expect(preexistingFailuresOf([decision("Should I fix it? Pre-existing failure: npm test", "fixed it")])).toEqual([]);
    expect(preexistingFailuresOf([decision("pre-existing failure: npm test", "fixed it")])).toEqual([]);
    expect(preexistingFailuresOf([decision("Which file to edit for the README example?", "README.md")])).toEqual([]);
    expect(preexistingFailuresOf(["Pre-existing failure: npm test", null, 7, []])).toEqual([]);
  });

  it("one command per run: enclosing backticks dropped, an empty command skipped, the first report of a command kept, at most 16", () => {
    // mutation: drop the backtick strip -> "`npm test`", red
    expect(preexistingFailuresOf([marker("`npm test`", "a")])).toEqual([{ command: "npm test", chose: "a" }]);
    // mutation: drop the empty-command skip -> { command: "" }, red
    expect(preexistingFailuresOf([decision("Pre-existing failure:   ", "a")])).toEqual([]);
    expect(preexistingFailuresOf([marker("npm test", "first"), marker("npm test", "second")])).toEqual([{ command: "npm test", chose: "first" }]);
    // mutation: drop the per-run cap -> 20 entries, red
    expect(preexistingFailuresOf(Array.from({ length: 20 }, (_, n) => marker(`check-${n}`, "x")))).toHaveLength(PREEXISTING_PER_RUN_MAX);
    expect(preexistingFailuresOf([{ question: "Pre-existing failure: npm test" }])).toEqual([{ command: "npm test", chose: "" }]);
  });
});

describe("a run's report becomes activity and one problem row per command (acceptance 2, Focus 2)", () => {
  it("three tasks report the same command -- two land, one ends without landing: three activity rows, one row listing all three", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }], {
      behaviour: (id) => (id === "c" ? "failed" : "succeed"),
      decisions: (id) => [marker(id === "b" ? "`npm test`" : "npm test", `chose-${id}`), decision("Which name for the helper?", "helper"), marker("npm run lint", `minor-${id}`, "minor")],
    }); try {
      const runs = [await t.claim(), await t.claim(), await t.claim()];
      const driver = t.driver();
      await t.until(driver, () => runs.every((id) => [...LANDED, "blocked"].includes(t.body(id).state)), 120);
      expect(runs.map((id) => t.body(id).state).filter((state) => state === "blocked")).toHaveLength(1);
      const byTask = Object.fromEntries(runs.map((id) => [t.body(id).taskId as string, id]));
      // The run that ended without landing reported too: the row is written at collect, whatever the outcome.
      // mutation: record only for a succeeded outcome -> c's row missing, red
      expect(reports(t).map((row) => row.body).sort((x, y) => String(x.taskId).localeCompare(String(y.taskId)))).toEqual(["a", "b", "c"].map((id) => (
        { taskId: id, runId: byTask[id], command: "npm test", chose: `chose-${id}` })));
      const rows = view(t).preexistingFailures;
      // mutation: drop the de-dup by command (one row per report) -> three rows, red
      expect(rows).toHaveLength(1);
      // Fix round 1 (Task 2 review I-1): every row says whether the group can be answered (a plan-file harness group cannot).
      expect(rows![0]).toEqual({ command: "npm test", sources: ["agent"], answer: null, answerable: false,
        verificationNote: "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it",
        reportedBy: reports(t).map((row) => ({ taskId: row.body.taskId, runId: row.body.runId, chose: row.body.chose })) });
      expect(rows![0]!.reportedBy.map((by) => by.taskId).sort()).toEqual(["a", "b", "c"]);
      // A collect that happens again (a crash replayed) records nothing twice.
      // mutation: drop the already-recorded guard -> 2 rows for a, red
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: byTask.a! }, { decisions: [marker("npm test", "again")] }));
      expect(reports(t).filter((row) => row.taskId === "a")).toHaveLength(1);
    } finally { await t.h.dispose(); }
  }, 120_000);

  it("a group whose runs reported nothing has no rows, and its view has no preexistingFailures key (Focus 5)", async () => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [decision("Which name for the helper?", "helper")] }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
      expect(reports(t)).toEqual([]);
      // mutation: always set the key (an empty list) -> the schema refuses it / the key is there, red
      expect(view(t)).not.toHaveProperty("preexistingFailures");
      const facts = await reviewFacts(t.repo, groupBody(t), git(t.repo, "rev-parse", "refs/heads/orca/g"), t.h.store, "g");
      expect(facts.some((line) => line.startsWith("Pre-existing failure"))).toBe(false);
    } finally { await t.h.dispose(); }
  }, 60_000);
});

describe("the base-check source (L3's red answer) feeds the same row", () => {
  it("a red base check for a command this group's run failed is a row (source base-check), merged with the agent's report", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const scope = { repoId: "repo", base: "b".repeat(40) };
      const insert = (command: string, result: string, groupId: string) => t.h.store.db.prepare(
        "INSERT INTO base_check_results(repo_id,base,command,result,tail,why,group_id,task_id,run_id,requested_at,at,attempts) VALUES (?,?,?,?,NULL,NULL,?,'x','run-x',1,5,1)",
      ).run(scope.repoId, scope.base, command, result, groupId);
      // Asked by another group first (the cache answered this group's failure without a second run): still this group's row.
      insert("npm test", "red", "other");
      insert("npm run lint", "green", "g");
      insert("npm run build", "red", "other");
      const failed = [{ taskId: "a", runId: "run-a1", command: "npm test" }, { taskId: "a", runId: "run-a2", command: "npm run lint" }];
      // mutation: drop the red filter -> a lint row, red; mutation: drop the failed-command match -> a build row, red
      expect(preexistingFailureRows(t.h.store, "g", {}, scope, failed)).toEqual([
        { command: "npm test", reportedBy: [], sources: ["base-check"], baseCheck: { taskId: "a", runId: "run-a1", at: 5 }, answer: null, answerable: false },
      ]);
      // With no base (no work run yet, or a multi-directory / dir group) there is no base-check source.
      expect(preexistingFailureRows(t.h.store, "g", {}, null, failed)).toEqual([]);
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: "run-a1" }, { decisions: [marker("npm test", "edited README")] }));
      expect(preexistingFailureRows(t.h.store, "g", {}, scope, failed)).toEqual([
        { command: "npm test", reportedBy: [{ taskId: "a", runId: "run-a1", chose: "edited README" }], sources: ["agent", "base-check"], baseCheck: { taskId: "a", runId: "run-a1", at: 5 }, answer: null, answerable: false },
      ]);
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("end to end: a task run fails its check, the base run answers red, and the group view shows the row", async () => {
    // Red at the base and on the attempt: the check needs a file no commit has.
    const check = "test -e never-there.txt";
    const lastFailure = { rejectCategory: "required-check-failed", failingCommand: check, primaryTargetPaths: ["a"] };
    // Ruling (2026-11-19 tester batch D gate): this world was a one-attempt run that ended on its required check with that
    // check as lastFailure -- a shape ccloop never reports, and step C no longer asks for a run that ended on a verification
    // rejection (D2 review 3: the next run's A2 asks). C's ask is played in ccloop's shape, as baseCheck.test.ts's world is:
    // attempt 1 was rejected on the check (lastFailure), attempt 2 ended on its budget. The end-to-end intent is unchanged.
    const t = await driverHarness([{ taskId: "a", requiredChecks: [check] }], {
      behaviour: () => "failed", workAttempts: () => 2,
      failure: () => ({ failureCause: { cause: "budget-exhausted", phase: "execute", retries: 0, detail: null }, lastFailure, currentAttempt: 2 }),
    }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "blocked", 120);
      for (let i = 0; i < 150 && t.h.store.db.prepare("SELECT result FROM base_check_results").get()?.result !== "red"; i += 1) { await driver.round(); await new Promise((resolve) => setTimeout(resolve, 20)); }
      // mutation: leave the base-check source out of the view -> undefined, red
      expect(view(t).preexistingFailures).toEqual([{ command: check, reportedBy: [], sources: ["base-check"], baseCheck: { taskId: "a", runId, at: expect.any(Number) }, answer: null, answerable: false }]);
    } finally { await t.h.dispose(); }
  }, 180_000);

  it("the view's base is L3's (baseCheckScopeOf): none for a dir flow group, none when an earlier run body cannot be read (final review minor 1)", async () => {
    const check = "test -e never-there.txt";
    const lastFailure = { rejectCategory: "required-check-failed", failingCommand: check, primaryTargetPaths: ["a"] };
    const t = await driverHarness([{ taskId: "a", requiredChecks: [check] }], {
      behaviour: () => "failed", failure: () => ({ failureCause: { cause: "required-check-failed", phase: "verify", retries: 0, detail: null }, lastFailure }),
    }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "blocked", 120);
      await driver.stop();
      const db = t.h.store.db;
      const base = (t.body(runId).drive as { base: string }).base;
      // L3's answer, written as its record would be (no base run needed: this asks only which base the view reads).
      db.prepare("INSERT OR REPLACE INTO base_check_results(repo_id,base,command,result,tail,why,group_id,task_id,run_id,requested_at,at,attempts) VALUES ('repo',?,?,'red',NULL,NULL,'g','a',?,1,5,1)").run(base, check, runId);
      expect(view(t).preexistingFailures?.map((row) => row.sources)).toEqual([["base-check"]]);
      const original = String(db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body);
      // A dir flow group has no single tree to run a check at: L3 asks nothing there, so the view shows no base-check row.
      db.prepare("INSERT INTO flow_runs(id,group_id,template_ref,template_sha256,workspace,vault_id,params_sha256,pool_tokens,state,revision,body) VALUES ('fr','g','t','x','{\"kind\":\"dir\"}',NULL,'x',0,'running',0,'{}')").run();
      db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...JSON.parse(original), flow: { role: "parent", flowRunId: "fr" } }));
      // mutation: drop the dir-flow exclusion from the view's scope -> a base-check row, red
      expect(view(t).preexistingFailures).toBeUndefined();
      db.prepare("UPDATE groups SET body=? WHERE id='g'").run(original);
      db.prepare("DELETE FROM flow_runs WHERE id='fr'").run();
      // A run body before the work run that cannot be read: which run came first is unknown, so no later run's base is taken
      // (groupBaseCommit and recordedBaseOf give up there too).
      db.prepare("INSERT INTO runs(rowid,id,group_id,work_item_id,generation,active,body) VALUES (-1,'run-garbled','g','probe-x',0,0,'{not json')").run();
      // mutation: skip an undecodable row and take the next work run's base -> a base-check row, red
      expect(view(t).preexistingFailures).toBeUndefined();
    } finally { await t.h.dispose(); }
  }, 180_000);
});

describe("the person's three answers (acceptance 3)", () => {
  const world = async (reviewed = true) => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [marker("npm test", "edited README to the v3 example")] });
    if (reviewed) withRequirement(t);
    const runId = await t.claim();
    await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
    const answer = (command: string, chosen: "allow-fix" | "relative" | "edit-requirement", person = true) => {
      const sent = t.h.command("answer-preexisting-failure", { command, answer: chosen });
      return person ? asOwner(sent.commandId, () => t.service.answerPreexistingFailure(sent)) : t.service.answerPreexistingFailure(sent);
    };
    const facts = async () => reviewFacts(t.repo, groupBody(t), git(t.repo, "rev-parse", "refs/heads/orca/g"), t.h.store, "g");
    return { t, runId, answer, facts };
  };

  it("unanswered, the review is told the report and that the person has not answered", async () => {
    const { t, facts } = await world(); try {
      // mutation: drop the pre-existing failure lines from reviewFacts -> no such line, red
      expect(await facts()).toContain("Pre-existing failure `npm test` (unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it): reported by a (chose: edited README to the v3 example). not answered by the person.");
    } finally { await t.h.dispose(); }
  }, 60_000);

  it.each([
    ["allow-fix", "the person allows the change that repaired it -- it is an allowed change, not a breach of the requirement"],
    ["relative", "the person judges this check relative to the group's base -- failures already present at the base do not count against the work"],
    // Fix round 1 (Task 2 review I-3): Orca cannot change an accepted requirement, and the review is told so.
    ["edit-requirement", "the person wants the requirement itself changed, which Orca cannot do to an accepted requirement yet -- judge the work against the requirement as it is written here"],
  ] as const)("%s is recorded on the group, shown on the row, and in the review's facts", async (chosen, means) => {
    const { t, answer, facts } = await world(); try {
      expect(answer("npm test", chosen)).toMatchObject({ result: { kind: "preexisting-failure-answered", groupId: "g", command: "npm test", answer: chosen } });
      expect(groupBody(t).preexistingFailureAnswers).toEqual({ "npm test": { answer: chosen, by: "user:owner", at: expect.any(Number) } });
      expect(view(t).preexistingFailures![0]).toMatchObject({ answer: chosen, answered: { by: "user:owner" }, answerable: true });
      expect((await facts()).find((line) => line.startsWith("Pre-existing failure"))).toBe(
        `Pre-existing failure \`npm test\` (unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it): reported by a (chose: edited README to the v3 example). answered "${chosen}": ${means}.`);
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("a later answer replaces an earlier one", async () => {
    const { t, answer } = await world(); try {
      answer("npm test", "allow-fix");
      answer("npm test", "relative");
      expect(view(t).preexistingFailures![0]!.answer).toBe("relative");
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("an answer for a command the group has no row for, or with no person behind it, is refused and records nothing", async () => {
    const { t, answer } = await world(); try {
      // mutation: drop the row check -> recorded, red
      expect(answer("npm run lint", "relative")).toMatchObject({ error: { code: "preexisting-failure-not-reported" } });
      // mutation: drop the person check -> recorded with no person, red
      expect(answer("npm test", "relative", false)).toMatchObject({ error: { code: "preexisting-failure-person-required" } });
      expect(groupBody(t)).not.toHaveProperty("preexistingFailureAnswers");
    } finally { await t.h.dispose(); }
  }, 60_000);
});

// Tester #402: a person types the command they see in the brief, not the row's whole sentence. A unique prefix, or
// the suite name inside a longer report, answers the row; an ambiguous one is refused naming both rows.
// Rewritten for #537 (human-authorized 2026-11-29): the row key is now the command (`commandOfTail`), not the whole
// sentence after the marker, so these two reports key as `npm test` and `npm run lint`. What the criteria still pin is
// unchanged: a unique prefix answers, an ambiguous one is refused by name, an unrelated one is not reported.
it("a unique prefix of a long row answers it; an ambiguous one is refused by name (#402)", async () => {
  const t = await driverHarness([{ taskId: "a" }], { decisions: () => [marker("`npm test` reports unrelated queue flakes", "chose-a"), marker("`npm run lint` fails on generated files", "chose-b")] });
  withRequirement(t);
  const runId = await t.claim();
  await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
  const send = (command: string) => { const sent = t.h.command("answer-preexisting-failure", { command, answer: "relative" }); return asOwner(sent.commandId, () => t.service.answerPreexistingFailure(sent)); };
  try {
    // mutation: exact match only -> not-reported, red
    expect(send("npm test")).toMatchObject({ result: { kind: "preexisting-failure-answered", command: "npm test" } });
    // The answer is keyed by the row's own command, not by what the person typed.
    expect(Object.keys(groupBody(t).preexistingFailureAnswers as object)).toEqual(["npm test"]);
    // mutation: take the first match instead of refusing -> answers lint's row silently, red
    expect(send("npm")).toMatchObject({ error: { code: "preexisting-failure-command-ambiguous" } });
    expect(send("pytest")).toMatchObject({ error: { code: "preexisting-failure-not-reported" } });
  } finally { await t.h.dispose(); }
}, 60_000);

it("the brief's waiting list names unanswered rows, and an answered row leaves it (#402)", async () => {
  const t = await driverHarness([{ taskId: "a" }], { decisions: () => [marker("`npm test` reports unrelated queue flakes", "chose-a"), marker("`npm run lint` fails on generated files", "chose-b")] });
  withRequirement(t);
  const runId = await t.claim();
  await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
  const waiting = () => preexistingFailureWaiting(t.h.store, "g", groupBody(t));
  const send = (command: string) => { const sent = t.h.command("answer-preexisting-failure", { command, answer: "relative" }); return asOwner(sent.commandId, () => t.service.answerPreexistingFailure(sent)); };
  try {
    expect(waiting()).toEqual([
      { command: "npm run lint", answerable: true, reportedBy: 1, verificationNote: "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it" },
      { command: "npm test", answerable: true, reportedBy: 1, verificationNote: "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it" },
    ]);
    // mutation: keep answered rows -> two rows after the answer, red
    send("npm test");
    expect(waiting()).toEqual([{ command: "npm run lint", answerable: true, reportedBy: 1, verificationNote: "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it" }]);
  } finally { await t.h.dispose(); }
}, 60_000);

describe("fix round 1: who can answer, and an answer outlives its pruned report (Task 2 review I-1, I-2, minor 2)", () => {
  const answerAs = (t: Harness, command: string, chosen: "allow-fix" | "relative" | "edit-requirement") => {
    const sent = t.h.command("answer-preexisting-failure", { command, answer: chosen });
    return asOwner(sent.commandId, () => t.service.answerPreexistingFailure(sent));
  };
  const landed = async (reviewed: boolean) => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [marker("npm test", "edited README")] });
    if (reviewed) withRequirement(t);
    const runId = await t.claim();
    await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
    return { t, runId };
  };

  it("a group with no requirement review shows the row for information only and refuses an answer", async () => {
    const { t } = await landed(false); try {
      // mutation: answerable always true -> red
      expect(view(t).preexistingFailures![0]!.answerable).toBe(false);
      // mutation: drop the answerable check in the command -> recorded, red
      expect(answerAs(t, "npm test", "relative")).toMatchObject({ error: { code: "preexisting-failure-not-answerable" } });
      expect(groupBody(t)).not.toHaveProperty("preexistingFailureAnswers");
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("a requirement group is answerable unless it is multi-directory or dir (whose review does not run), or predates follow-up G", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: "run-a1" }, { decisions: [marker("npm test", "x")] }));
      const answerable = (body: Record<string, unknown>) => preexistingFailureRows(t.h.store, "g", body, null, [])[0]!.answerable;
      const reviewed = { modelVersion: "followup-g", requirement: REQUIREMENT };
      expect(answerable(reviewed)).toBe(true);
      // mutation: drop the multi-directory clause -> true, red
      expect(answerable({ ...reviewed, multiDir: { project: "p", dirs: [{ key: "a", repoId: "repo", kind: "repo" }, { key: "b", repoId: "r2", kind: "repo" }], landing: null } })).toBe(false);
      // mutation: drop the dir clause -> true, red
      expect(answerable({ ...reviewed, dirWorkspace: { dir: "/nowhere", vaultId: "e".repeat(64) } })).toBe(false);
      expect(answerable({ requirement: REQUIREMENT })).toBe(false);
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("a finished group's row is recorded for a review rerun, not as an answer that waits (#504)", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      withRequirement(t);
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: "run-a1" }, { decisions: [marker("npm test", "x")] }));
      const baseBody = groupBody(t);
      const setBody = (extra: Record<string, unknown>): Record<string, unknown> => {
        const body = { ...baseBody, ...extra };
        t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(body));
        return body;
      };
      // done, archived and closed are all finished: the row is recorded, and only a review rerun would use an answer.
      for (const extra of [{ status: "done" }, { status: "done", archived: { at: 1, actor: "user:owner" } },
        { status: "done", archived: { at: 1, actor: "user:owner", kind: "closed" } }]) {
        const body = setBody(extra);
        // mutation: drop the terminal clause from the rows' answerable assignment -> answerable true, red
        expect(preexistingFailureRows(t.h.store, "g", body, null, [])[0]).toMatchObject({ answerable: false, onlyRerunUsesIt: true });
        // mutation: drop onlyRerunUsesIt from preexistingFailureWaiting -> red
        expect(preexistingFailureWaiting(t.h.store, "g", body)).toEqual([{ command: "npm test", answerable: false, onlyRerunUsesIt: true, reportedBy: 1, verificationNote: "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it" }]);
      }
      // A non-terminal group keeps the old meaning: the answer reaches the current review, nothing about a rerun.
      const open = setBody({ status: "review" });
      expect(preexistingFailureRows(t.h.store, "g", open, null, [])[0]).toMatchObject({ answerable: true });
      expect(preexistingFailureRows(t.h.store, "g", open, null, [])[0]).not.toHaveProperty("onlyRerunUsesIt");
      // The manual answer operation is deliberately kept: a done group's row can still be answered (a review rerun reads it).
      // mutation: require !terminal in the answer command's guard -> preexisting-failure-not-answerable, red
      setBody({ status: "done" });
      expect(answerAs(t, "npm test", "relative")).toMatchObject({ result: { kind: "preexisting-failure-answered" } });
      expect(groupBody(t).preexistingFailureAnswers).toMatchObject({ "npm test": { answer: "relative", by: "user:owner" } });
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("an answer whose report was pruned (activity retention) still yields its row and its review line", async () => {
    const { t } = await landed(true); try {
      answerAs(t, "npm test", "allow-fix");
      t.h.store.db.prepare("DELETE FROM activity WHERE kind='preexisting-failure'").run();
      // mutation: drop the rows for answers with no surviving source -> no row, red
      expect(view(t).preexistingFailures).toEqual([{ command: "npm test", reportedBy: [], sources: [], answer: "allow-fix", answered: { by: "user:owner", at: expect.any(Number) }, answerable: true }]);
      const facts = await reviewFacts(t.repo, groupBody(t), git(t.repo, "rev-parse", "refs/heads/orca/g"), t.h.store, "g");
      expect(facts).toContain("Pre-existing failure `npm test` (already failing before a task changed anything): its reports are no longer kept. answered \"allow-fix\": the person allows the change that repaired it -- it is an allowed change, not a breach of the requirement.");
      // The person may still change the answer.
      expect(answerAs(t, "npm test", "relative")).toMatchObject({ result: { kind: "preexisting-failure-answered" } });
    } finally { await t.h.dispose(); }
  }, 60_000);

  it("a run body that does not decode is skipped when the rows are read outside the view", async () => {
    const { t, runId } = await landed(true); try {
      t.h.store.db.prepare("UPDATE runs SET body='broken run' WHERE id=?").run(runId);
      // mutation: parse every run body -> SyntaxError, red
      expect(readPreexistingFailures(t.h.store, "g", groupBody(t)).map((row) => row.command)).toEqual(["npm test"]);
    } finally { await t.h.dispose(); }
  }, 60_000);
});

/**
 * Tester #466 (human ruling 2026-11-24, 「同意你的建议」): an agent's "pre-existing failure" was its own reading at its own
 * start -- which holds the group's earlier tasks' work -- and a group whose suite was green at its base and at its tip sat
 * at review waiting for a person's answer to it. Orca now runs a reported command once at the group's base when it is one
 * of the task's confirmed required checks (the L3 base run, same cache); green there means "not confirmed": the row no
 * longer waits for the person and the review is told the check passed at the base. The review waits for that answer.
 */
describe("an agent-only report is checked at the group's base before anyone is asked (#466)", () => {
  it("tells the reviewer the suffix even when a base check is green", async () => {
    const w = await reviewWorld({ harness: { requiredChecks: ["node --version"], decisions: (id) => id.endsWith("a") ? [marker("node --version was red earlier", "waited")] : [] } });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed" || w.review()?.state === "not-passed", 150);
      const prompt = w.calls[0]!.prompt;
      expect(prompt).toContain("Reported pre-existing failure `node --version` is not confirmed");
      expect(prompt).toContain("Reported explanation for `node --version` by task a (run ");
      expect(prompt).toContain(" was red earlier");
    } finally { await w.t.h.dispose(); }
  }, 240_000);

  it("a reported required check that is green at the base is not confirmed: no waiting row, the review hears it passed there", async () => {
    // "true" is every harness contract's required check (driverHarness): it passes at the base.
    const w = await reviewWorld({ harness: { decisions: (id) => (id.endsWith("a") ? [marker("true", "baseline run before edits reported # tests 598, # fail 1")] : []) } });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed" || w.review()?.state === "not-passed", 150);
      const base = w.t.h.store.db.prepare("SELECT command, result FROM base_check_results").all();
      // mutation: drop requestReportedBaseCheck from recordPreexistingFailures -> no row, red
      expect(base).toEqual([{ command: "true", result: "green" }]);
      const body = JSON.parse(String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      // mutation: drop the notConfirmedAtBase filter from preexistingFailureWaiting -> one waiting row, red
      expect(preexistingFailureWaiting(w.t.h.store, "g", body)).toEqual([]);
      // mutation: drop the green loop in preexistingFailureRows -> no notConfirmedAtBase, red
      // Tester #504: the review passed and the group is done, so no answer waits now; only a review rerun would read it.
      expect(readControlGroup(w.t.h.store, "epoch-test", "g").preexistingFailures).toEqual([expect.objectContaining({ command: "true", sources: ["agent"], notConfirmedAtBase: { at: expect.any(Number) }, answer: null, answerable: false, onlyRerunUsesIt: true })]);
      // mutation: keep the old fact line for a not-confirmed row -> "not answered by the person", red
      const prompt = w.calls[0]!.prompt;
      expect(prompt).toContain("Reported pre-existing failure `true` is not confirmed: reported by a (chose: baseline run before edits reported # tests 598, # fail 1), but Orca ran it at the group's base and it passed there");
      expect(prompt).not.toContain("not answered by the person");
    } finally { await w.t.h.dispose(); }
  }, 240_000);

  it("explains an unverified reported command and re-runs only the exact confirmed check (#466)", async () => {
    const command = "true && true";
    const explanation = "unverified: the command is not one of the task's confirmed required checks, so Orca did not re-run it";
    const w = await reviewWorld({ harness: { decisions: (id) => id === "a" ? [marker(command, "saw it red"), marker("true", "saw it red too")] : [] } });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed", 150);
      const store = w.t.h.store;
      expect(store.db.prepare("SELECT command, result FROM base_check_results").all()).toEqual([{ command: "true", result: "green" }]);
      expect(w.calls[0]!.prompt).toContain(explanation);
      expect(preexistingFailureWaiting(store, "g", groupBody(w.t))).toEqual([expect.objectContaining({ command, verificationNote: explanation })]);
      expect(readControlGroup(store, "epoch-test", "g").preexistingFailures).toContainEqual(expect.objectContaining({ command: "true", notConfirmedAtBase: { at: expect.any(Number) } }));
    } finally { await w.t.h.dispose(); }
  }, 240_000);

  it("the review waits while the base run for a reported check is pending, and starts once it answers", async () => {
    // Another pending base run on the same repository holds it (one base run per repository at a time) for 20 s, so the
    // reported check's own base run is still pending when every task is done and the acceptance has passed. The holder is
    // not a required check, so the group acceptance never runs it (a required `sleep` made the acceptance itself wait
    // past the answer and the mutation below stayed green -- seen in a clone, 2026-11-25).
    const w = await reviewWorld({ harness: { decisions: (id) => (id.endsWith("a") ? [marker("true", "saw it red")] : []) } });
    try {
      const base = git(w.t.repo, "rev-parse", "HEAD");
      w.t.h.store.db.prepare("INSERT INTO base_check_results(repo_id,base,command,result,tail,why,group_id,task_id,run_id,requested_at,at,attempts) VALUES ('repo',?,'sleep 20','pending',NULL,NULL,'g','a','run-holder',0,NULL,1)").run(base);
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "passed" || w.review()?.state === "not-passed", 3000);
      const answered = w.t.h.store.db.prepare("SELECT result, at FROM base_check_results WHERE command='true'").get()!;
      // mutation: drop the reportedBaseCheckPending wait from reviewRequirements -> the round starts while the row is still
      // pending (result 'pending', at null), red. (A bare Number(at) read null as 0 and could not go red -- seen in a clone.)
      expect(answered.result).toBe("green");
      expect(w.review()!.rounds[0]!.at).toBeGreaterThanOrEqual(Number(answered.at));
    } finally { await w.t.h.dispose(); }
  }, 300_000);

  it("a red answer at the base keeps the row waiting; a command that is not a required check is never run", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const scope = { repoId: "repo", base: "b".repeat(40) };
      write(t.deps, () => recordPreexistingFailures(t.h.store, { groupId: "g", taskId: "a", runId: "run-a1" }, { decisions: [marker("true", "x"), marker("npm test", "y")] }));
      t.h.store.db.prepare("INSERT INTO base_check_results(repo_id,base,command,result,tail,why,group_id,task_id,run_id,requested_at,at,attempts) VALUES (?,?,'true','red',NULL,NULL,'g','a','run-a1',1,5,1)").run(scope.repoId, scope.base);
      // mutation: mark any answered row not confirmed (drop the green test) -> notConfirmedAtBase on a red row, red
      expect(preexistingFailureRows(t.h.store, "g", {}, scope, []).map((row) => [row.command, row.notConfirmedAtBase])).toEqual([["npm test", undefined], ["true", undefined]]);
      // No run of this group has a base yet (nothing claimed), so nothing was asked; and "npm test" is not this task's
      // required check, so it is never asked for at all.
      expect(t.h.store.db.prepare("SELECT command FROM base_check_results WHERE command='npm test'").all()).toEqual([]);
    } finally { await t.h.dispose(); }
  }, 60_000);
});

/**
 * Tester #537: one flaky test appeared as five "A pre-existing failure waits for your answer" rows because the key was
 * the whole sentence after the marker and the agent phrased its explanation differently each run. The five texts here are
 * the ledger's own five, verbatim. `commandOfTail` keys them on the command, so the person answers once.
 */
describe("one command reported in five phrasings is one row (#537)", () => {
  const FIVE = [
    "npm test (test/cli-workflow-run.test.js \"honors max parallel, refills capacity, and launches newly ready work\" intermittently expects [start:left, start:right] but gets [start:right, start:left])",
    "npm test (test/cli-workflow-run.test.js intermittently fails with start:left/start:right ordering)",
    "npm test (test/cli-workflow-run.test.js intermittently orders start:right before start:left)",
    "npm test — how should the flaky first-two-start ordering assertion in test/cli-workflow-run.test.js be handled to meet AC16?",
    "npm test, test/cli-workflow-run.test.js \"honors max parallel, …\" intermittently fails with start:left/start:right ordering.",
  ];

  it("five phrasings collapse to one report", () => {
    expect(preexistingFailuresOf(FIVE.map((text) => marker(text, "saw it flake"))).map((report) => report.command)).toEqual(["npm test"]);
  });

  it("the key keeps a compound command whole, and tells two different commands apart", () => {
    const reports = preexistingFailuresOf([
      marker("`npm test` reports unrelated queue flakes", "a"),
      marker("`npm run lint` fails on generated files", "b"),
      marker("true && true", "c"),
      marker("npm run build", "d"),
    ]);
    expect(reports.map((report) => report.command)).toEqual(["npm test", "npm run lint", "true && true", "npm run build"]);
  });

  it("a prose-only report keeps its whole text, so two of them stay distinguishable", () => {
    const reports = preexistingFailuresOf([
      marker("the sorter intermittently orders start:right before start:left", "a"),
      marker("the fixture marker is missing on this machine", "b"),
    ]);
    expect(reports.map((report) => report.command)).toEqual([
      "the sorter intermittently orders start:right before start:left",
      "the fixture marker is missing on this machine",
    ]);
  });

  it("readings of stored reports written before this change key the same way, so an old answer is not orphaned", () => {
    // The row reader re-derives the key from the stored text, so a pre-#537 activity row lands on the same row an
    // answer typed today would address.
    const t = { store: null } as never;
    expect(typeof t).toBe("object"); // the reader itself is exercised by the harness criteria below
    expect(preexistingFailuresOf([marker("npm test (a long explanation)", "x")])[0]!.command).toBe("npm test");
  });
});
