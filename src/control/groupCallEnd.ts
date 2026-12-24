import { recordActivity } from "./activity.js";
import { isDirGroup } from "./dirGroup.js";
import { ControlError } from "./errors.js";
import { writeGroupBody } from "./groupWrites.js";
import { isMultiGroup } from "./multiGroup.js";
import { cutUtf8 } from "./noChange.js";
import { reviewOf, type RequirementReview, type ReviewRound } from "./requirementReviewRecord.js";
import type { ControlStore } from "./store.js";

/**
 * How a group's own call (a requirement review, a goal judge) ends its record without an answer. Spec 2026-12-23
 * group dead ends D3: a stop that closes the call's run ends the record in the same transaction, whatever its usage; before
 * it the review stayed `reviewing` and the judge `pending` with nothing left to end them. Kept free of the control import
 * cycle, so the stop path and recovery reach it without the review runner.
 */
type StoredRun = { runId: string; groupId: string; workItemId: string; state?: string; purpose?: unknown; executionId?: string | null;
  requirementReview?: { roundNo?: unknown; tip?: unknown }; noChangeJudge?: { taskId?: unknown; workRunId?: unknown };
  drive?: { prepared?: boolean; blockedReason?: string | null } };

export function saveReview(store: ControlStore, groupId: string, review: RequirementReview): void {
  const body = JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body)) as Record<string, unknown>;
  body.requirementReview = review;
  writeGroupBody(store, groupId, JSON.stringify(body));
}

/** #337 §5.1: a folder (dir) or multi-directory group -- reviewed like any other, and a review that did not pass ends `noted`. */
export function noteGroup(store: ControlStore, groupId: string): boolean {
  return isDirGroup(store, groupId) || isMultiGroup(store, groupId);
}

/**
 * #337 §5.1 (human: 「不要卡在」, ruling 2): the one mapping from a review that did not pass to `noted`, for a folder or
 * multi-directory group (the predicate is the group's kind, never the record's why). Every site that saves `not-passed`
 * applies it before both its saveReview and its recordActivity. A repository group's review is returned as it is, unless its
 * rounds ask only about test changes (spec 2026-12-24 rule 5): the acceptance record holds that group, not the review.
 */
export function settledReview(store: ControlStore, groupId: string, review: RequirementReview): RequirementReview {
  return review.state === "not-passed" && (review.scope === "test-changes" || noteGroup(store, groupId)) ? { ...review, state: "noted" } : review;
}

/** The current round ends `failed` with no answer, and the review as settledReview says. */
export function endRoundFailed(store: ControlStore, groupId: string, round: { tip: string; scope?: "test-changes"; runId: string | null; summary: string }): void {
  const current = reviewOf(JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body))) ?? { state: "pending" as const, rounds: [], autoFixRounds: 0 };
  const roundNo = current.rounds.length + 1;
  const ended: ReviewRound = { roundNo, tip: round.tip, runId: round.runId, at: store.now(), result: "failed", criteria: [], summary: round.summary,
    ...(current.rerun === undefined ? {} : { note: current.rerun.note }) };
  const { rerun: _rerun, why: _why, ...rest } = current;
  const next = settledReview(store, groupId, { ...rest, ...(round.scope === undefined ? {} : { scope: round.scope }), rounds: [...current.rounds, ended], state: "not-passed", why: "failed" });
  saveReview(store, groupId, next);
  recordActivity(store, { groupId, kind: "requirement-review", body: { roundNo, result: "failed", tip: round.tip, state: next.state } });
}

/** The judge's state on the task's work run (driveRecord noChangeJudge), and its block reason when it waits for a person. */
export function setJudgeState(store: ControlStore, workRunId: string, judge: { runId: string | null; state: "pending" | "met" | "not-met" | "cannot-judge" | "failed" | "unfunded"; finding?: string }, blockedReason?: string | null): void {
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(workRunId);
  if (!row) throw new ControlError("run-not-found");
  const run = JSON.parse(String(row.body)) as { drive?: Record<string, unknown> };
  run.drive = { ...run.drive!, noChangeJudge: judge, ...(blockedReason === undefined ? {} : { blockedReason }) };
  store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), workRunId);
}

/** A judge call that gave no verdict names its code on the task's run and waits for a person (reopen, or accept as no change). */
export function failJudge(store: ControlStore, judge: { groupId: string; taskId: string; workRunId: string; runId: string; code: string; finding: string }): void {
  setJudgeState(store, judge.workRunId, { runId: judge.runId, state: "failed", finding: judge.finding }, `no-change-judge-failed:${judge.code}`);
  recordActivity(store, { groupId: judge.groupId, taskId: judge.taskId, runId: judge.workRunId, kind: "no-change-judged", body: { judgeRunId: judge.runId, verdict: "failed", finding: judge.finding } });
}

/** In the caller's transaction, on a run already inactive: the record still waiting for exactly this run is ended; else nothing. */
export function endStoppedGroupCall(store: ControlStore, run: StoredRun): boolean {
  const latest = store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid DESC LIMIT 1").get(run.groupId, run.workItemId);
  if (latest?.id !== run.runId) return false;
  if (run.purpose === "requirement-review") {
    const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(run.groupId);
    const review = row === undefined ? null : reviewOf(JSON.parse(String(row.body)));
    if (review?.state !== "reviewing" || run.requirementReview?.roundNo !== review.rounds.length + 1) return false;
    const unprepared = run.drive?.prepared !== true && (run.executionId ?? null) === null;
    endRoundFailed(store, run.groupId, { runId: run.runId, tip: typeof run.requirementReview.tip === "string" ? run.requirementReview.tip : "",
      summary: unprepared ? unpreparedSummary(run) : "the review call was stopped before its answer was used" });
    return true;
  }
  const { taskId, workRunId } = run.noChangeJudge ?? {};
  if (run.purpose !== "no-change-judge" || typeof taskId !== "string" || typeof workRunId !== "string") return false;
  const work = store.db.prepare("SELECT body FROM runs WHERE id=?").get(workRunId);
  const judge = work === undefined ? undefined : (JSON.parse(String(work.body)) as { drive?: { noChangeJudge?: { state?: unknown } } }).drive?.noChangeJudge;
  if (judge?.state !== "pending") return false;
  failJudge(store, { groupId: run.groupId, taskId, workRunId, runId: run.runId, code: "call-stopped", finding: "the judge call was stopped before its answer was used" });
  return true;
}

/** Tester #334: why a review call never reached ccloop, bounded. */
export function unpreparedSummary(run: { state?: string; drive?: { blockedReason?: string | null } }): string {
  return `review could not be prepared: ${cutUtf8(run.drive?.blockedReason ?? `the run was ${String(run.state)} before it was prepared`, 500)}`;
}

/**
 * At boot: a review or judge an older version left waiting for a run a stop had already closed. Every run a call of either
 * purpose ever had is read once; recovery walks every run anyway.
 */
export function endLeftBehindGroupCalls(store: ControlStore): void {
  for (const row of store.db.prepare("SELECT body FROM runs WHERE active=0 AND (work_item_id LIKE 'requirement-review-%' OR work_item_id LIKE 'no-change-judge-%') ORDER BY rowid").all()) {
    // A row that is not JSON is recovery's own to name (`run-unreadable`); it is not this repair's to refuse.
    try { store.transaction(() => endStoppedGroupCall(store, JSON.parse(String(row.body)) as StoredRun)); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
}
