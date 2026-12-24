/**
 * Tester follow-up G spec §3 (human: 「没有统一标准，一般会对照需求看具体实现的结果」): the requirement review record kept on
 * the group body as `requirementReview`, and the predicates the done gate (groupEdges.ts prerequisiteDone) and the views
 * read. Body reads only (no store module beyond the type), so modules on the driver's import cycle can read it without the
 * review runner (requirementReview.ts) -- as groupAcceptanceRecord.ts is kept.
 */
import { isFollowupG } from "./modelVersion.js";
import type { ControlStore } from "./store.js";

export type CriterionVerdictKind = "met" | "not-met" | "cannot-judge";
/**
 * Tester #343 (spec 2026-11-17 S5): who can meet a criterion -- `work` (changing repository files), `plan` (the accepted
 * plan itself) or `person` (only the person can decide). The reviewer classifies; code routes on it (Rule 5).
 */
export type FixableBy = "work" | "plan" | "person";
export interface CriterionVerdict {
  /** #544 (spec 2026-12-02 review-evidence-checked §2.6): `checked` -- what was verified there; absent before it. */
  id: string; verdict: CriterionVerdictKind; evidence: Array<{ path: string; line: number | null; checked?: string }>; missing: string | null;
  /** Required in every new answer; absent in a round recorded before S5. */
  fixableBy?: FixableBy;
  /**
   * #544 §2.4-§2.6, all absent before it: `prohibition` (true only: the reviewer's flag or Orca's floor), what was inspected
   * for it (occurrences Orca could not find in the material dropped; `inspectedCut` when the stored copy was cut to the
   * limits), and `unverified` -- Orca's lint reasons for a listing it could not check. Display only: no verdict changes.
   */
  prohibition?: true;
  inspected?: Array<{ path: string; occurrences: Array<{ line: number | null; text: string }> }>;
  inspectedCut?: true;
  unverified?: string[];
}
export type ReviewRoundResult = "passed" | "not-met" | "cannot-judge" | "invalid" | "failed" | "unfunded";
export interface ReviewRound {
  roundNo: number; tip: string; runId: string | null; at: number; result: ReviewRoundResult; criteria: CriterionVerdict[]; summary: string;
  /** The person's or agent's note a re-run carried into this round's prompt. */
  note?: string;
  /** The fix task this round opened, and who opened it (`auto`, or the principal of a hand fix). */
  fixTaskId?: string; fixBy?: string;
  /** Tester #340: the conflict the reviewer reported (a not-met criterion vs. a required check and the person's restriction). */
  checkConflict?: { criterionId: string; requiredCheck: string; because: string };
  /** Tester #343: the not-met criteria no automatic fix covers (fixableBy `plan` or `person`), left to the person. */
  leftToPerson?: string[];
  /**
   * Tester #377: the not-met criteria code judged red only because the base was already red (requirementReview.ts
   * relativePasses) -- not counted as not-met. Absent in a round with none, and in every round recorded before.
   */
  relativePass?: RelativePass[];
  /**
   * #721 (spec 2026-12-19 R2.5): the changed pre-existing tests this round was shown -- the tip and path digest it was
   * claimed with, the reviewer's classification, and the blockers code found per path (`not-text`, `not-shown`,
   * `too-many-test-files`). Absent in a round shown none, and in every round recorded before it.
   */
  testChanges?: ReviewRoundTestChanges;
}
export interface ReviewTestChangeAnswer { path: string; verdict: "follows-requirement" | "unexplained"; criteria: string[]; because: string }
/** `runId`: the call that classified them, when it is not the round's (a round asked in halves, spec 2026-12-23). */
export interface ReviewRoundTestChanges { runId?: string; tip: string; digest: string; answers: ReviewTestChangeAnswer[]; blockers: string[] }
/** Tester #377: a criterion about the full suite, red on the reviewed tip with an exit the group's base gave too. */
export interface RelativePass { criterionId: string; command: string; tipExits: string[]; baseExits: string[] }
/**
 * #337 (spec 2026-11-19 §5.1, human: 「不要卡在」): `noted` -- a folder or multi-directory group's review that did not pass,
 * after its automatic fix rounds. It keeps the `why`, is shown as a note (reviewNote), and satisfies the done gate.
 */
export type ReviewState = "pending" | "reviewing" | "passed" | "fixing" | "not-passed" | "accepted" | "not-run" | "noted";
export type ReviewWhy = "multi-repo" | "dir" | "unfunded" | "invalid" | "cannot-judge" | "rounds-exhausted" | "failed" | "check-conflict" | "not-fixable-by-work" | "test-change-only";
export interface RequirementReview {
  /** Spec 2026-12-24: the rounds ask only about the acceptance's test changes (testChangeReading.ts); absent: the requirement. */
  scope?: "test-changes";
  state: ReviewState; why?: ReviewWhy; rounds: ReviewRound[]; autoFixRounds: number;
  accepted?: { by: string; note: string; at: number };
  rerun?: { by: string; note: string; at: number };
}

/** The group body's review record; null when no review was ever recorded. */
export function reviewOf(body: unknown): RequirementReview | null {
  const value = (body as { requirementReview?: unknown } | null)?.requirementReview;
  return value === undefined || value === null || typeof value !== "object" ? null : value as RequirementReview;
}

/** #531/#547: the fixing round's current terminal run and the action its accounting state permits. */
export function terminalExhaustedReviewFix(store: Pick<ControlStore, "db">, groupId: string, review: RequirementReview | null) {
  if (review?.state !== "fixing") return null;
  const taskId = review.rounds.at(-1)?.fixTaskId;
  if (taskId === undefined) return null;
  const workRow = store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(groupId, taskId);
  if (workRow === undefined) return null;
  const work = JSON.parse(String(workRow.body)) as { kind?: string; status?: string; currentRunId?: string; pendingRunId?: string } | null;
  if (work?.kind !== "task" || typeof work.currentRunId !== "string" || work.pendingRunId != null) return null;
  const row = store.db.prepare("SELECT id,active,body FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, taskId);
  if (row?.id !== work.currentRunId) return null;
  const run = JSON.parse(String(row.body)) as { runId?: string; groupId?: string; taskId?: string; phase?: string; state?: string;
    unknown?: { work?: boolean; handoff?: boolean }; drive?: { blockedAt?: string; blockedReason?: string; outcome?: string };
    operatorAcceptance?: { state?: string; reason?: string | null }; mode?: unknown; recoveryOf?: unknown } | null;
  if (run === null || run.runId !== row.id || run.groupId !== groupId || run.taskId !== taskId || run.phase !== "work"
    || run.drive?.blockedAt !== "C" || run.drive.outcome !== "exhausted" || run.drive.blockedReason !== "terminal:exhausted") return null;
  const active = Number(row.active) === 1;
  // Before close-run the task can still be stored as running even though its run is terminal.
  if (active ? run.state !== "blocked" || (work.status !== "running" && work.status !== "blocked")
    : run.state !== "settled-failed" || work.status !== "blocked") return null;
  const runId = work.currentRunId;
  const acceptanceRefusal = run.operatorAcceptance?.state === "refused" ? run.operatorAcceptance.reason ?? null : null;
  const inspect = `orca run show ${runId}`;
  const close = `orca group close-run ${groupId} --run ${runId}`;
  let refusal: string | null = null;
  let next = `orca group review-accept ${groupId} --note '<why accept after the fix stopped>' --as-person`;
  if (active) {
    const canClose = work.status === "running" && run.mode === undefined && run.recoveryOf === undefined && run.unknown?.work === false && run.unknown.handoff === false;
    next = canClose ? close : inspect;
    refusal = canClose ? `close its accounting first with ${close}` : `resolve its open accounting first (see ${inspect})`;
  } else if (store.db.prepare("SELECT 1 FROM runs WHERE group_id=? AND active=1").get(groupId) !== undefined) {
    next = `orca group brief ${groupId}`;
    refusal = "wait for the group's active runs to stop";
  } else if (store.db.prepare("SELECT 1 FROM runs WHERE group_id=? AND CASE WHEN json_valid(body) THEN json_extract(body,'$.operatorAcceptance.state')='pending' ELSE 0 END").get(groupId) !== undefined) {
    next = inspect;
    refusal = "attempt acceptance is pending";
  }
  return { taskId, runId, acceptanceRefusal, refusal, next };
}

/**
 * §3.1, §3.8, §10.5: a group created from a requirement under follow-up G is reviewed; a group created before the release,
 * an imported plan or a flow, a flow run's hidden child and a debug group Orca opened itself are not.
 */
export function reviewRequired(_store: Pick<ControlStore, "db">, _groupId: string, body: unknown): boolean {
  const b = (body ?? {}) as { requirement?: unknown; flow?: { role?: unknown } | null; systemDebug?: unknown; debug?: unknown };
  if (b.requirement === undefined || !isFollowupG(body)) return false;
  return b.flow?.role !== "child" && b.systemDebug === undefined && b.debug === undefined;
}

// #337 §5.1, §9: `noted` ends a folder or multi-directory group's review; `not-run` stays satisfied for the records before it.
const SATISFIED: ReadonlySet<ReviewState> = new Set(["passed", "accepted", "not-run", "noted"]);

/** §3.6: the done gate -- a reviewed group is done only when its review passed, a person or agent accepted it, or it cannot run. */
export function reviewSatisfied(store: Pick<ControlStore, "db">, groupId: string, body: unknown): boolean {
  if (!reviewRequired(store, groupId, body)) return true;
  const review = reviewOf(body);
  return review !== null && SATISFIED.has(review.state);
}

/** §3.5: the problem a review that did not pass shows (Problems, Board, `group show`); null otherwise. */
export function reviewProblem(review: RequirementReview | null): string | null {
  return review?.state === "not-passed" ? `requirement-review-not-passed:${review.why ?? "?"}` : null;
}

/**
 * #337 §5.5: the note a `noted` review shows (a Problems row that is not "needs you"); null otherwise. reviewProblem is
 * separate. A `test-changes` review says nothing here: the acceptance problem already says what is open.
 */
export function reviewNote(review: RequirementReview | null): string | null {
  return review?.state === "noted" && review.scope === undefined ? `requirement-review-noted:${review.why ?? "?"}` : null;
}
