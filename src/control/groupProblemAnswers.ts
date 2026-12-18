/**
 * Tester #359 review (M2): the commands that answer a group-level problem, in the order they are offered. One place for the
 * summary's `groupProblem.next` (controlViews.ts) and the CLI's `next:` / `or:` lines (commands/domains/verbs.ts), so the two
 * cannot drift. Commands only; each reader adds its own words around them.
 */

import { asPerson } from "./asPerson.js";
import { commitShaSchema } from "./webProtocol.js";

/** Tester #343: a not-met criterion no automatic fix covers, with who can meet it (`plan`, else a person). */
export interface LeftCriterion { id: string; by: string }

/**
 * Tester #599 review: whether the last round left any not-met criterion a change to files could repair. `leftToPerson`
 * drops those on purpose (they get a fix task), so this reads the round's own criteria -- a person-level check conflict
 * beside a work-level miss still has a review-fix that does something.
 */
export function hasWorkFixable(last: { criteria: ReadonlyArray<{ verdict?: string; fixableBy?: string; id: string; evidence?: unknown[] }>; relativePass?: ReadonlyArray<{ criterionId: string }> } | undefined): boolean {
  const relative = new Set((last?.relativePass ?? []).map((r) => r.criterionId));
  return (last?.criteria ?? []).some((c) => c.verdict === "not-met" && !relative.has(c.id) && (c.fixableBy ?? "work") === "work");
}

/** Tester #343: the last round's criteria left to a person, each with its `fixableBy` (a person when unrecorded). */
export function leftToPerson(last: { leftToPerson?: string[]; criteria: ReadonlyArray<{ id: string; fixableBy?: string }> } | undefined): LeftCriterion[] {
  return (last?.leftToPerson ?? []).map((id) => ({ id, by: last!.criteria.find((c) => c.id === id)?.fixableBy ?? "person" }));
}

/**
 * Follow-up G §3.5: a review that did not pass -- fix, rerun, accept. Tester #343: one whose criteria no change to files can
 * meet gets no fix task; a criterion only the plan can meet is answered by a new requirement first. Tester #392: that used
 * to suggest `orca requirement feedback`, which refuses after confirm (`requirement-already-accepted`); a new requirement is
 * the step that works on a confirmed group.
 */
export function reviewAnswers(groupId: string, why: string | undefined, left: ReadonlyArray<LeftCriterion>, options: { workFixable?: boolean } = {}): string[] {
  const rerun = `orca group review-rerun ${groupId} --note '<what to look at>'`, accept = `orca group review-accept ${groupId} --note '<why accept as is>'`;
  if (why === "test-change-only") return [
    `orca group review-rerun ${groupId} --note '<after restoring the changed test paths>'`, accept,
  ];
  // Tester #343/#392: a criterion only the plan can meet is answered by a new requirement (the step that works on an
  // accepted group). Tester #502: that holds in every review shape that records one, a check conflict included.
  const plan = left.some((c) => c.by === "plan") ? ["orca requirement open --idea '<the requirement, with the plan changed>'"] : [];
  // Tester #599: a check conflict no plan criterion is left for is a person's -- no change to files can repair it, so
  // review-fix would be an exit that by definition does nothing. Those answers are accept, or rerun once the conflict is
  // answered (preexisting-failure --answer relative, then recheck); the brief's waiting rows carry that first step.
  // Tester #599 review: a conflict is person-only only when no not-met criterion is left for work. `left` drops those
  // (requirementReview.ts leftToPersonOf), so the caller passes what it knows: `workFixable` true keeps review-fix. When the
  // caller does not say, a conflict with a person criterion and no plan criterion is read as person-only, the reported shape.
  const workFixable = options.workFixable ?? false;
  // #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.5, Revision 1 R1.4): a criterion left to the plan or a person
  // may itself be wrong; a person corrects its text (the accepted text is kept), then reruns the review.
  const amend = left.length === 0 ? [] : [`orca requirement amend-criterion ${groupId} --ac ${left[0]!.id} --text '<corrected criterion>' --note '<why>' --as-person`];
  if (why === "check-conflict" && plan.length === 0 && left.length > 0 && !workFixable) return [...amend, accept, rerun];
  if (why !== "not-fixable-by-work") return [`orca group review-fix ${groupId} --goal '<what to fix>'`, ...plan, ...amend, rerun, accept];
  return [...plan, ...amend, accept, rerun];
}

/**
 * Tester #478: the raise that lets a task stopped at its group cap go on, as a number to copy: the group's token limit
 * plus what the stopped run used (at least one token) -- the same figure the live-ceiling exits name. A placeholder only
 * when the limit is not known (or unlimited, which has nothing to add to).
 */
export function groupCapRaise(groupId: string, limitTokens: number | null | undefined, observedTokens: number | undefined): string {
  const limit = typeof limitTokens === "number" ? String(limitTokens + Math.max(1, observedTokens ?? 0)) : "<a higher limit>";
  return asPerson(`orca group set-limit ${groupId} --limit ${limit}`);
}

/** Follow-up E §5 (#241): a failed acceptance is rechecked; only command failures are waivable, never a measured test-count shortfall. */
export function acceptanceAnswers(groupId: string, shortfall = false, waiverNote = "why"): string[] {
  const recheck = `orca group recheck ${groupId}`;
  return shortfall ? [recheck] : [recheck, asPerson(`orca group waive-acceptance ${groupId} --note '<${waiverNote}>'`)];
}

/** #721 (spec R2.3): the undo of a test-change acceptance the requirement review made, as text a person can execute. */
export function testChangeUndoHow(groupId: string): string {
  return `git revert --no-edit <the commit this group delivered, as \`orca group show ${groupId}\` names it>; for a group that keeps its work on orca/${groupId}, `
    + `commit the test paths restored from the group's base on orca/${groupId}, and Orca checks the new tip again`;
}

export function acceptanceTestChangeAnswers(groupId: string, tip?: string | null, digest?: string): string[] {
  const bound = commitShaSchema.safeParse(tip).success && typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest);
  return [asPerson(`orca group accept-test-changes ${groupId} --note '<why>' --tip ${bound ? tip : "<tip>"} --digest ${bound ? digest : "<digest>"}`)];
}

/** Delivery tail spec D3: a failed acceptance on the delivered commit -- recheck it, or a person waives it. */
export function deliveredAcceptanceAnswers(groupId: string, shortfall = false): string[] {
  return acceptanceAnswers(groupId, shortfall, "why the delivered tree is accepted");
}
