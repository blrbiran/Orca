/**
 * #721 (spec 2026-12-19 review-accepts-test-changes, Revision 2): who may accept a group's changes to pre-existing tests,
 * decided in one place. A person always may (`accept-test-changes`); the requirement review's round on the same tip may,
 * when code finds nothing that forbids it -- the model only classifies each changed test file (Rule 5). The writer below
 * is the one write of a disposition, for both principals, and the carry rule (S6) keeps a disposition on a record
 * re-written for the identical tip and path set.
 */
import { recordActivity } from "./activity.js";
import { ControlError } from "./errors.js";
import { ratifyFlag } from "./flaggedDecisions.js";
import { writeGroupBody } from "./groupWrites.js";
import { testChangeUndoHow } from "./groupProblemAnswers.js";
import { acceptanceOf, acceptanceProblem, deliveredAcceptanceOf, type AcceptanceTestChangeDisposition, type AcceptanceTestChanges } from "./groupAcceptanceRecord.js";
import type { FlaggedLanding } from "./acceptanceTestChanges.js";
import { ORCHESTRATION_ACTOR } from "./orchestration.js";
import { reviewOf, type RequirementReview, type ReviewRound } from "./requirementReviewRecord.js";
import type { ControlStore } from "./store.js";

/** B1: at most this many changed test files are put to the reviewer; above it the person decides. */
export const MAX_REVIEW_TEST_PATHS = 40;
/** B1: the stored and asked bound of one path's reason, in bytes. */
export const TEST_CHANGE_REASON_MAX = 300;
/** Orca's own actor for a disposition the review's round settled: never a command principal (`user:` / `agent:`). */
export const REVIEW_TEST_CHANGE_PRINCIPAL = "orca-requirement-review";

export type TestChangeField = "acceptance" | "deliveredAcceptance";
type PendingRecord = { tip: string | null; commit?: string; result: string; testChanges?: AcceptanceTestChanges };
type Disposition = Omit<AcceptanceTestChangeDisposition, "tip" | "digest" | "at">;

const readBody = (store: ControlStore, groupId: string): Record<string, unknown> | null => {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  return row === undefined ? null : JSON.parse(String(row.body)) as Record<string, unknown>;
};
const recordOf = (body: unknown, field: TestChangeField): PendingRecord | null =>
  (field === "acceptance" ? acceptanceOf(body) : deliveredAcceptanceOf(body)) as PendingRecord | null;
/** The commit a record's test changes were checked on: the tip's, or the delivered commit (D3). */
const checkedCommit = (record: PendingRecord, field: TestChangeField): string | null => (field === "acceptance" ? record.tip : record.commit ?? null);
const pendingChanges = (record: PendingRecord | null): AcceptanceTestChanges | null =>
  record !== null && record.result === "test-change-pending" && record.testChanges !== undefined && record.testChanges.paths.length > 0
    && record.testChanges.disposition === undefined ? record.testChanges : null;

const CHECKS_PASSED: ReadonlySet<unknown> = new Set(["passed", "passed-relative", "not-needed"]);
/**
 * Spec 2026-12-24 rule 2: the tip's test changes are pending and a reader's answer could settle them. A failed check, a
 * weakening signal and too many files are the person's whatever a reader says.
 */
export function readerCanDecide(record: PendingRecord | null): boolean {
  const changes = pendingChanges(record);
  return changes !== null && CHECKS_PASSED.has(changes.pendingResult) && changes.weakeningSignals.length === 0 && changes.paths.length <= MAX_REVIEW_TEST_PATHS;
}

/** The tip acceptance's problem; none while a running round may still settle it (rule 6). The delivered commit's is apart. */
export function tipAcceptanceProblem(body: unknown): string | null {
  const record = acceptanceOf(body);
  return reviewOf(body)?.state === "reviewing" && readerCanDecide(record) ? null : acceptanceProblem(record);
}

/** The source a landing raises for a change to the files that define a task's checks. */
export const TEST_CHANGE_FLAG_SOURCE = "test-change";

/** Spec 2026-12-23 rule 3: the group's open `test-change` flags whose run has landed, for the scan. Read before the tip is. */
export function openTestChangeFlags(store: ControlStore, groupId: string): FlaggedLanding[] {
  return store.db.prepare(`SELECT f.decision_id AS id, json_extract(r.body,'$.drive.landedCommit') AS landed FROM flagged_decisions f
    JOIN runs r ON r.id=f.run_id WHERE f.group_id=? AND f.source=? AND f.state='flagged' ORDER BY f.rowid`).all(groupId, TEST_CHANGE_FLAG_SOURCE)
    .flatMap((row) => typeof row.landed === "string" ? [{ decisionId: String(row.id), landed: row.landed }] : []);
}

/**
 * Spec 2026-12-23 rule 4: a satisfied tip record answers the flags it lists. Idempotent, in the caller's transaction; a
 * failed or pending record, or one whose scan failed, answers nothing.
 */
export function closeTestChangeFlags(store: ControlStore, groupId: string): void {
  const record = recordOf(readBody(store, groupId), "acceptance"), changes = record?.testChanges;
  if (record === null || record.result === "failed" || record.result === "test-change-pending" || changes === undefined || changes.error !== undefined) return;
  const open = new Set(openTestChangeFlags(store, groupId).map((flag) => flag.decisionId));
  const { disposition } = changes;
  for (const decisionId of changes.flags ?? []) {
    if (!open.has(decisionId)) continue;
    ratifyFlag(store, groupId, decisionId, { actorId: disposition?.by ?? ORCHESTRATION_ACTOR, via: "group-acceptance",
      commandId: `orca-auto-test-changes-${record.tip}`, at: new Date(store.now()).toISOString(),
      note: disposition?.note ?? `the accepted tip ${record.tip} no longer holds this change` });
  }
}

export type TestChangeDecision = { accept: true; round: ReviewRound } | { accept: false; roundNo: number | null; blockers: string[] };

/**
 * Spec R2-R8 (Revision 2, R2.5): null when the record has no test change awaiting a decision. The counting round is the
 * review's last round on the record's tip, and only while the review's state is `passed` with that round its last.
 * Every blocker is listed, so the person's question names them all.
 */
export function reviewTestChangeDecision(record: PendingRecord | null, review: RequirementReview | null): TestChangeDecision | null {
  const changes = pendingChanges(record);
  if (changes === null || record!.tip === null) return null;
  const round = review?.rounds.filter((item) => item.tip === record!.tip).at(-1);
  if (review === null || review === undefined || round === undefined) return { accept: false, roundNo: null, blockers: ["not-reviewed"] };
  // A later round on another tip: this record is not the one the review is about; no round counts for it.
  if (review.rounds.at(-1) !== round) return { accept: false, roundNo: null, blockers: [`review-not-passed:${review.state}`] };
  const blockers: string[] = [];
  if (review.state !== "passed") blockers.push(`review-not-passed:${review.state}`);
  else if (round.result !== "passed") blockers.push(`review-not-passed:${round.result}`);
  for (const signal of changes.weakeningSignals) blockers.push(`weakening:${signal}`);
  const seen = round.testChanges;
  if (seen === undefined) blockers.push("not-reviewed");
  else if (seen.tip !== record!.tip) blockers.push("stale-tip");
  else if (seen.digest !== changes.digest) blockers.push("stale-digest");
  else {
    blockers.push(...seen.blockers);
    const blockedPaths = new Set(seen.blockers.map((blocker) => blocker.slice(blocker.indexOf(":") + 1)));
    const met = new Set(round.criteria.filter((criterion) => criterion.verdict === "met").map((criterion) => criterion.id));
    // B1: a round shown too many paths classified none of them; its one blocker says so.
    const asked = seen.blockers.some((blocker) => blocker.startsWith("too-many-test-files:")) ? [] : changes.paths;
    for (const path of asked) {
      if (blockedPaths.has(path)) continue;
      const answer = seen.answers.find((item) => item.path === path);
      if (answer === undefined) blockers.push(`unclassified:${path}`);
      else if (answer.verdict !== "follows-requirement") blockers.push(`unexplained:${path}`);
      // N2: it cites a criterion, and every criterion it cites is met in this round. A `test-changes` round judges none: its
      // citations were checked against the plan when it was read (testChangeReading.ts answersCitingThePlan).
      else if (answer.criteria.length === 0 || (review.scope === undefined && !answer.criteria.every((id) => met.has(id)))) blockers.push(`criterion-not-met:${path}`);
    }
  }
  return blockers.length === 0 ? { accept: true, round } : { accept: false, roundNo: round.roundNo, blockers };
}

/**
 * N5: the one write of a test-change disposition -- a person's, the review's, or one carried (S6) -- as its own
 * read-modify-write in the caller's transaction. Refuses a record with nothing pending or whose checked commit or path
 * digest moved; writes the underlying `pendingResult` and one activity row (with the decision entry when given).
 */
export function writeTestChangeDisposition(store: ControlStore, groupId: string, field: TestChangeField, expect: { tip: string; digest: string },
  disposition: Disposition, decision?: Record<string, unknown>): Record<string, unknown> {
  const body = readBody(store, groupId);
  if (body === null) throw new ControlError("group-not-found");
  const record = recordOf(body, field);
  const changes = pendingChanges(record);
  if (changes === null || changes.pendingResult === undefined) throw new ControlError("group-acceptance-test-change-not-pending");
  if (checkedCommit(record!, field) !== expect.tip || changes.digest !== expect.digest) {
    throw new ControlError("group-acceptance-test-change-stale", "checked tip/digest changed; rerun group acceptance and review the current test paths");
  }
  const { reviewBlockers: _blockers, ...rest } = changes;
  const accepted = { ...record!, result: changes.pendingResult, testChanges: { ...rest, disposition: { ...disposition, tip: expect.tip, digest: expect.digest, at: store.now() } } };
  writeGroupBody(store, groupId, JSON.stringify({ ...body, [field]: accepted }));
  recordActivity(store, { groupId, kind: field === "acceptance" ? "group-acceptance" : "delivered-acceptance", body: { ...accepted, ...(decision === undefined ? {} : { decision }) } });
  closeTestChangeFlags(store, groupId);
  return accepted;
}

/** The note a review's disposition carries: each path, the criteria it follows, and why. */
function reviewNote(round: ReviewRound): string {
  const parts = (round.testChanges?.answers ?? []).map((answer) => `${answer.path} follows ${answer.criteria.join(", ")}: ${answer.because}`);
  const note = `requirement review round ${round.roundNo}: ${parts.join("; ")}`;
  return Buffer.byteLength(note, "utf8") <= 2048 ? note : `${Buffer.from(note, "utf8").subarray(0, 2045).toString("utf8").replace(/\uFFFD+$/u, "")}...`;
}

/**
 * Site 1 and site 2 (spec R2.5): apply the review's decision to the tip's acceptance record. Accepts as the person would,
 * or records why it did not (`reviewBlockers`, only when a round counts). Answers what happened, null when nothing waits.
 */
export function applyReviewTestChangeDecision(store: ControlStore, groupId: string): "accepted" | "left-to-person" | null {
  const body = readBody(store, groupId);
  if (body === null) return null;
  const record = recordOf(body, "acceptance");
  const decision = reviewTestChangeDecision(record, reviewOf(body));
  if (decision === null) return null;
  const changes = record!.testChanges!;
  if (decision.accept) {
    const round = decision.round, paths = changes.paths.join(", ");
    writeTestChangeDisposition(store, groupId, "acceptance", { tip: record!.tip!, digest: changes.digest },
      { by: REVIEW_TEST_CHANGE_PRINCIPAL, note: reviewNote(round), review: { roundNo: round.roundNo, runId: round.testChanges?.runId ?? round.runId } },
      { tier: 1, question: `may the changed pre-existing tests ${paths} on ${record!.tip} be accepted?`,
        chose: `accepted by requirement review round ${round.roundNo}: no weakening signal, every path follows a met criterion`,
        because: reviewNote(round),
        undo: { how: testChangeUndoHow(groupId), cost: "the group's delivered test changes", blast_radius: "this group's delivery" } });
    return "accepted";
  }
  if (decision.roundNo !== null) {
    const current = changes.reviewBlockers;
    if (current?.roundNo !== decision.roundNo || current.blockers.join("\n") !== decision.blockers.join("\n")) {
      writeGroupBody(store, groupId, JSON.stringify({ ...body, acceptance: { ...record, testChanges: { ...changes, reviewBlockers: { roundNo: decision.roundNo, blockers: decision.blockers } } } }));
    }
  }
  return "left-to-person";
}

/** S6: where `recheck-acceptance` keeps a removed record's disposition until the next record for that field is written. */
export interface KeptTestChangeDisposition { field: TestChangeField; disposition: AcceptanceTestChangeDisposition }

/** S6, at recheck: the removed record's disposition, kept on the body (the caller writes the body). */
export function keepTestChangeDisposition(body: Record<string, unknown>, field: TestChangeField, record: { testChanges?: AcceptanceTestChanges }): void {
  const disposition = record.testChanges?.disposition;
  if (disposition === undefined) return;
  body.keptTestChangeDisposition = { field, disposition } satisfies KeptTestChangeDisposition;
}

/**
 * Site 2 (spec R2.5, R2.8): after a record for `field` was written, in the same transaction. A kept disposition is
 * consumed -- carried when the new record is pending for the identical (checked commit, digest), dropped otherwise --
 * then, on the tip's record, the review's decision applies.
 */
export function settleTestChanges(store: ControlStore, groupId: string, field: TestChangeField): void {
  const body = readBody(store, groupId);
  if (body === null) return;
  const kept = body.keptTestChangeDisposition as KeptTestChangeDisposition | undefined;
  if (kept !== undefined && kept.field === field) {
    delete body.keptTestChangeDisposition;
    writeGroupBody(store, groupId, JSON.stringify(body));
    const record = recordOf(body, field);
    const changes = pendingChanges(record);
    if (changes !== null && checkedCommit(record!, field) === kept.disposition.tip && changes.digest === kept.disposition.digest) {
      const { tip: _tip, digest: _digest, at: _at, ...given } = kept.disposition;
      writeTestChangeDisposition(store, groupId, field, { tip: kept.disposition.tip, digest: kept.disposition.digest }, given);
      return;
    }
  }
  if (field !== "acceptance") return;
  applyReviewTestChangeDecision(store, groupId);
  closeTestChangeFlags(store, groupId);
}
