/**
 * Spec 2026-12-24-retire-preexisting-failure-question (#802): nobody is asked about a check that was red before the work. The
 * marker an agent on an older contract still writes is an ordinary decision, and the requirement review learns of such a
 * check from Orca's own base run alone. The one-attempt case (no lastFailure) is in finalRejection.test.ts.
 */
import { describe, expect, it } from "vitest";
import { reviewFacts } from "../../src/control/requirementReview.js";
import { redAtBaseFactLines } from "../../src/control/redAtBase.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const BASE = "b".repeat(40);
const failedRun = (t: Harness, id: string, taskId: string, command: string, generation: number) => t.h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g',?,?,0,?)")
  .run(id, taskId, generation, JSON.stringify({ runId: id, taskId, groupId: "g", state: "blocked", phase: "work", drive: { base: BASE, lastFailure: { rejectCategory: "required-check-failed", failingCommand: command, primaryTargetPaths: ["a"] } } }));
const answered = (t: Harness, command: string, result: string) => t.h.store.db.prepare(
  "INSERT INTO base_check_results(repo_id,base,command,result,tail,why,group_id,task_id,run_id,requested_at,at,attempts) VALUES ('repo',?,?,?,NULL,NULL,'other','x','run-x',1,5,1)").run(BASE, command, result);

describe("the review is told which failed checks were red at the base (K2)", () => {
  it("one line per command red at the base that a task of the group failed; green, unanswered and other groups' checks are not named", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      failedRun(t, "r1", "a", "npm test", 90); failedRun(t, "r2", "b", "npm test", 90);
      failedRun(t, "r3", "a", "npm run lint", 91); failedRun(t, "r4", "a", "npm run e2e", 92);
      t.h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('r5','g','a',93,0,'broken')").run();
      answered(t, "npm test", "red"); answered(t, "npm run lint", "green"); answered(t, "npm run e2e", "pending"); answered(t, "npm run build", "red");
      // mutation: drop the red filter -> lint and e2e lines, red. mutation: list every red row at the base -> a build line, red.
      expect(await redAtBaseFactLines(t.h.store, "g")).toEqual(["`npm test` was already red at the group's base, before any change: Orca ran it there after a, b failed it."]);
      // mutation: leave the lines out of reviewFacts -> red
      expect(await reviewFacts(t.repo, {}, git(t.repo, "rev-parse", "main"), t.h.store, "g")).toContain("`npm test` was already red at the group's base, before any change: Orca ran it there after a, b failed it.");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60_000));
});

describe("an agent's marker and an older Orca's records (acceptance 2, 4)", () => {
  it("a run that reports the marker lands with no activity row and no base run; an old row and a stored answer still read", async () => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [{ question: "Pre-existing failure: true", chose: "left it", alternatives: [{ option: "fix it", why_not: "not the task" }],
      because: "red before my change", undo: { how: "revert it", cost: "low", blast_radius: "one file" }, scope: "file", kind: "implementation", importance: "major" }] });
    try {
      const runId = await t.claim();
      await t.until(t.driver(), () => ["landed", "settled"].includes(t.body(runId).state), 120);
      // mutation: record the marker again at collect -> a row, red
      expect(t.h.store.db.prepare("SELECT count(*) AS n FROM activity WHERE kind='preexisting-failure'").get()!.n).toBe(0);
      expect(t.h.store.db.prepare("SELECT count(*) AS n FROM base_check_results").get()!.n).toBe(0);
      t.h.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES ('g','a',?,'preexisting-failure',?,1)").run(runId, JSON.stringify({ taskId: "a", runId, command: "true", chose: "left it" }));
      const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Record<string, unknown>;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body, preexistingFailureAnswers: { true: { answer: "relative", by: "user:o", at: 1 } } }));
      const view = readControlGroup(t.h.store, "epoch-test", "g");
      expect(view.summary.groupId).toBe("g");
      expect(view).not.toHaveProperty("preexistingFailures");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60_000));
});
