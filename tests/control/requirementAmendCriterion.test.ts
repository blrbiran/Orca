import { describe, expect, it } from "vitest";
import { canonicalBytes, sha256Canonical } from "../../src/control/canonicalJson.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { writeCanonicalRecord } from "../../src/control/snapshot.js";
import { applyPlanLibraryCommand, type PlanLibraryCommand } from "../../src/control/planLibrary/commands.js";
import { applyScheduleCommand, type ScheduleCommand } from "../../src/control/schedules/commands.js";
import { readConfirmedTaskExecution } from "../../src/control/executionSnapshot.js";
import { readRounds } from "../../src/control/requirementRecords.js";
import { AMENDED_CRITERIA_NOTE, reviewInputsOf } from "../../src/control/requirementReview.js";
import { saveReview } from "../../src/control/requirementReview.js";
import type { RequirementReview } from "../../src/control/requirementReviewRecord.js";
import { readGroupSummary, readRequirementView } from "../../src/panel/controlViews.js";
import { reviewWorld, verdicts, type ReviewWorld } from "./fixtures/reviewWorld.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * #542 criterion 3 (spec 2026-12-02 edit-accepted-criterion-lite, with Revision 1): a delivered group whose review found an
 * acceptance criterion itself wrong had two exits -- waive the review, or pay for a new requirement. A person may now
 * amend that criterion's text, append-only (the accepted text stays on record), only while the review is `not-passed`;
 * an explicit rerun then judges every criterion against the current text. Temp stores only (Rule 17).
 */
const PERSON = { client: "web", principal: "user:owner" };
// The socket agent carrying an owner's person token (`--as-person`).
const AS_PERSON = { client: "cli", principal: "agent:cli", personAuthority: true, personPrincipal: "user:owner" };
const AGENT = { client: "cli", principal: "agent:cli" };
type Answer = { result?: Record<string, unknown>; error?: { code: string; message: string } };
const NEW_TEXT = "a.txt says hello there";

const groupBody = (w: ReviewWorld) => String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body);
function amend(w: ReviewWorld, payload: { ac: string; text: string; note: string }, context: Record<string, unknown> = PERSON): Answer {
  const command = w.t.h.command("requirement-amend-criterion", payload);
  return withCommandContext(command.commandId, context as never, () => w.t.service.requirementAmendCriterion(command)) as Answer;
}

/** A group whose review is not-passed with AC1 left to the plan (no automatic fix), as in the tester's run. */
async function notPassed(answers: Array<Record<string, unknown>>): Promise<ReviewWorld> {
  const queue = [...answers];
  const w = await reviewWorld({ answer: () => ({ outcome: "complete", output: queue.shift() ?? verdicts({ AC1: "met", AC2: "met" }) }) });
  await w.runAll();
  await w.t.until(w.driver, () => w.review()?.state === "not-passed", 120);
  return w;
}
const planMiss = () => verdicts({ AC1: "not-met", AC2: "met" }, { AC1: "plan" });

describe("amend one accepted criterion (#542)", () => {
  it("uses the person's amended signature criterion rather than the accepted shape on rerun (#640)", async () => {
    const original = "`staleIds(issues, {now})`";
    const revised = "`staleIds(issues, now)`";
    const w = await reviewWorld({ criteria: [{ id: "AC1", text: original }, { id: "AC2", text: "b.txt says world" }],
      answer: () => ({ outcome: "complete", output: planMiss() }) });
    try {
      const seeded = JSON.parse(groupBody(w));
      seeded.requirement.idea = `- \`src/x.js\` exports ${original}`;
      w.t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(seeded));
      await w.runAll();
      await w.t.until(w.driver, () => w.review()?.state === "not-passed", 120);
      expect(amend(w, { ac: "AC1", text: revised, note: "Use positional parameters." }).result).toMatchObject({ kind: "requirement-criterion-amended" });
      expect(w.t.service.reviewRerun(w.t.h.command("review-rerun", { note: "Apply the amendment." }))).toMatchObject({ result: { kind: "review-rerun-requested" } });
      await w.t.until(w.driver, () => w.review()?.state === "not-passed" && w.review()!.rounds.length === 2, 120);
      const prompt = w.calls[1]!.prompt;
      expect(prompt).toContain(`- staleIds: idea ${original}; AC1 ${revised}.`);
      expect(prompt).toContain("For a signature criterion the person amended, its current text takes precedence over the original signature and the acceptance receipt.");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(300000));

  // A1, A4, A5a-b, A6, A7.
  it("stores the amendment beside the accepted text; the rerun judges against it; review-fix waits for that rerun", async () => {
    const w = await notPassed([planMiss(), planMiss()]);
    try {
      // A6. Mutation "render the amendment block unconditionally" -> the first prompt carries it, red.
      expect(w.calls[0]!.prompt).not.toContain(AMENDED_CRITERIA_NOTE);
      expect(w.calls[0]!.prompt).not.toContain("amended after acceptance");
      // A frozen document's hashes must not move with an amendment (the fixture leaves it null; give it one).
      const seeded = JSON.parse(groupBody(w)) as { requirement: Record<string, unknown> };
      const record = { schema: "orca-requirement-document-v1", text: "# accepted\n- AC1: a.txt says hello\n" }, recordHash = sha256Canonical(record);
      w.t.h.store.transaction(() => writeCanonicalRecord(w.t.h.store, "g", recordHash, canonicalBytes(record).toString("utf8")));
      seeded.requirement.document = { sha256: "e".repeat(64), recordHash, frozenAt: "2026-11-12T00:00:00.000Z" };
      w.t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(seeded));
      const before = JSON.parse(groupBody(w)) as { requirement: Record<string, unknown> };
      const roundsBefore = JSON.stringify(readRounds(w.t.h.store, "g"));

      // A4. Mutation "skip the person check" -> the agent's amendment is stored, red.
      expect(amend(w, { ac: "AC1", text: NEW_TEXT, note: "my answer said so" }, AGENT).error).toMatchObject({ code: "requirement-amend-person-required" });
      expect(groupBody(w)).toBe(JSON.stringify(before));

      const answer = amend(w, { ac: "AC1", text: NEW_TEXT, note: "my answer said so" }, AS_PERSON);
      expect(answer.result).toEqual({ kind: "requirement-criterion-amended", groupId: "g", ac: "AC1", n: 1 });
      // A1. Mutation "overwrite the round's acceptanceCriteria instead of appending" -> the rounds move, red.
      expect(JSON.stringify(readRounds(w.t.h.store, "g"))).toBe(roundsBefore);
      const after = JSON.parse(groupBody(w)) as { requirement: Record<string, unknown> };
      const { criterionAmendments, ...rest } = after.requirement;
      expect(rest).toEqual(before.requirement);
      expect(criterionAmendments).toEqual([{ n: 1, ac: "AC1", from: "a.txt says hello", text: NEW_TEXT, note: "my answer said so",
        by: "user:owner", at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), afterRound: 1 }]);
      // `requirement show --json` carries both texts (the view's requirement).
      expect(readRequirementView(w.t.h.store, "epoch", "g").requirement.criterionAmendments).toEqual(criterionAmendments);
      // ... and so does the summary `group brief` reads (Revision 1 R1.6). Mutation "drop the field at controlViews.ts" -> red.
      expect(readGroupSummary(w.t.h.store, "g").requirement?.criterionAmendments).toEqual(criterionAmendments);
      // A5b: what lint and relative passes read (Revision 1 R1.1). Mutation "reviewInputsOf skips amendments" -> red.
      expect(reviewInputsOf(w.t.h.store, "g", after).criteria).toEqual([
        { id: "AC1", text: NEW_TEXT, amended: { from: "a.txt says hello", n: 1, by: "user:owner", note: "my answer said so" } },
        { id: "AC2", text: "b.txt says world" }]);

      // A7. Mutation "remove the afterRound comparison" -> the fix opens on findings judged against the old text, red.
      const workItems = () => Number(w.t.h.store.db.prepare("SELECT COUNT(*) AS n FROM work_items WHERE group_id='g'").get()!.n);
      const itemsBefore = workItems();
      expect(w.t.service.reviewFix(w.t.h.command("review-fix", { goal: "make AC1 met" }))).toMatchObject({ error: { code: "requirement-review-stale", message: "requirement-review-stale:amended" } });
      expect(workItems()).toBe(itemsBefore);

      expect(w.t.service.reviewRerun(w.t.h.command("review-rerun", { note: "AC1 was amended" }))).toMatchObject({ result: { kind: "review-rerun-requested" } });
      await w.t.until(w.driver, () => w.review()?.state === "not-passed" && w.review()!.rounds.length === 2, 120);
      // A5a. Mutations "reviewInputsOf skips amendments" and "prepare uses the round's accepted criteria" -> red.
      const prompt = w.calls[1]!.prompt;
      expect(prompt).toContain(`- AC1: ${NEW_TEXT}\n  (amended after acceptance by user:owner: "my answer said so"; the accepted text was: "a.txt says hello". Judge against the current text.)`);
      expect(prompt).toContain(`- AC2: b.txt says world\n${AMENDED_CRITERIA_NOTE}`);
      // A7: after a round settled on the amended text the hand fix opens.
      expect(w.t.service.reviewFix(w.t.h.command("review-fix", { goal: "make AC1 met" }))).toMatchObject({ result: { kind: "review-fix-opened" } });
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(300000));

  // A5c: the automatic fix's contract quotes the amended text. Mutation "reviewInputsOf skips amendments" -> red.
  it("an automatic fix after the rerun carries the amended criterion text", async () => {
    const w = await notPassed([planMiss(), verdicts({ AC1: "not-met", AC2: "met" })]);
    try {
      expect(amend(w, { ac: "AC1", text: NEW_TEXT, note: "my answer said so" }).result).toMatchObject({ n: 1 });
      expect(w.t.service.reviewRerun(w.t.h.command("review-rerun", { note: "AC1 was amended" }))).toMatchObject({ result: { kind: "review-rerun-requested" } });
      await w.t.until(w.driver, () => w.review()?.state === "fixing", 120);
      const goal = readConfirmedTaskExecution(w.t.h.store, "g", w.review()!.rounds.at(-1)!.fixTaskId!).contract.objective.goal;
      expect(goal).toContain(`- AC1 (${NEW_TEXT}): missing`);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(300000));

  // A3, A8.
  it("is refused outside a not-passed review and for a bad criterion, writing nothing; copies of an amended plan are refused", async () => {
    const w = await reviewWorld();
    try {
      const review = (state: string): RequirementReview => ({ state, rounds: [], autoFixRounds: 0 }) as unknown as RequirementReview;
      const refuse = (expected: { code: string; message: string }) => {
        const before = groupBody(w);
        expect(amend(w, { ac: "AC1", text: NEW_TEXT, note: "n" }).error).toMatchObject(expected);
        expect(groupBody(w)).toBe(before);
      };
      // Mutation "accept passed in the state predicate" (one per state) -> stored, red.
      refuse({ code: "requirement-review-not-open", message: "requirement-review-not-open:none" });
      for (const state of ["passed", "accepted", "noted", "fixing", "reviewing", "pending", "not-run"]) {
        w.t.h.store.transaction(() => saveReview(w.t.h.store, "g", review(state)));
        refuse({ code: "requirement-review-not-open", message: `requirement-review-not-open:${state}` });
      }
      w.t.h.store.transaction(() => saveReview(w.t.h.store, "g", review("not-passed")));
      // Mutation "drop the unknown-id check" / "drop the unchanged check" -> stored, red.
      const before = groupBody(w);
      expect(amend(w, { ac: "AC9", text: NEW_TEXT, note: "n" }).error).toMatchObject({ code: "requirement-criterion-unknown", message: "requirement-criterion-unknown:AC9 (criteria: AC1, AC2)" });
      expect(amend(w, { ac: "AC1", text: "a.txt says hello", note: "n" }).error).toMatchObject({ code: "requirement-criterion-unchanged" });
      expect(groupBody(w)).toBe(before);

      // A8: an unamended group's plan saves and schedules; once amended both are refused, writing nothing.
      const repo = w.t.h.root + "/repo";
      const library = (commandId: string) => withCommandContext(commandId, PERSON, () => applyPlanLibraryCommand({ store: w.t.h.store, resolveRepository: () => repo },
        { schema: "orca-raw-command-v1", commandId, actorId: "human", expectedRevision: 0, verb: "plan-library-save", target: { kind: "plan-library" },
          payload: { source: { kind: "group", groupId: "g" }, name: commandId } } as PlanLibraryCommand)) as Answer;
      const schedule = (commandId: string) => withCommandContext(commandId, PERSON, () => applyScheduleCommand({ store: w.t.h.store, knownRepository: () => true, resolveRepository: () => repo },
        { schema: "orca-raw-command-v1", commandId, actorId: "human", expectedRevision: Number(w.t.h.store.db.prepare("SELECT revision FROM groups WHERE id='g'").get()!.revision),
          verb: "schedule-from-group", target: { kind: "group", groupId: "g" }, payload: { scheduleId: `sch-${commandId}`, name: commandId, cron: "0 9 * * *", enabled: false } } as ScheduleCommand)) as Answer;
      expect(library("save-before").error).toBeUndefined();
      expect(schedule("from-before").error).toBeUndefined();
      expect(amend(w, { ac: "AC1", text: NEW_TEXT, note: "n" }).result).toMatchObject({ n: 1 });
      const rows = () => [w.t.h.store.db.prepare("SELECT COUNT(*) AS n FROM plan_library_versions").get()!.n, w.t.h.store.db.prepare("SELECT COUNT(*) AS n FROM schedules").get()!.n];
      const counted = rows();
      // Mutation "drop the check in plan-library-save" / "in schedule-from-group" -> saved, red.
      expect(library("save-after").error).toMatchObject({ code: "requirement-criterion-amended" });
      expect(schedule("from-after").error).toMatchObject({ code: "requirement-criterion-amended" });
      expect(rows()).toEqual(counted);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240000));
});
