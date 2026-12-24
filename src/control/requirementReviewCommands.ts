import { recordActivity } from "./activity.js";
import { applyWebCommand } from "./commandLedger.js";
import { commandPrincipalFor, settlingPersonFor } from "./commandClient.js";
import { ControlError } from "./errors.js";
import { acceptanceTestChangeAnswers } from "./groupProblemAnswers.js";
import { openFixTask, reviewCriteriaOf, saveReview } from "./requirementReview.js";
import { readRequirementGroup, saveRequirementGroup } from "./requirementRecords.js";
import { reviewOf, terminalExhaustedReviewFix, type RequirementReview } from "./requirementReviewRecord.js";
import { testChangeRoundPossible } from "./testChangeReading.js";
import { commandSuccess } from "./stopIntent.js";
import type { ControlStore } from "./store.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

/**
 * Tester follow-up G spec §3.5 (controller's call): the three ways out of a requirement review that did not pass, for a
 * person and an orchestrating agent alike (§7). Each answers a `not-passed` review only (`requirement-review-not-open:<state>`).
 * - `review-accept`: the group is accepted as it is (`accepted`, with who and why); the done gate then holds.
 * - `review-rerun`: the review runs again on the same tip, its prompt carrying the note.
 * - `review-fix`: a fix task by hand, its goal the person's or agent's words; it does not use up an automatic round.
 */
export type ReviewAcceptCommand = Extract<RawAuthorityCommandV1, { verb: "review-accept" }>;
export type ReviewRerunCommand = Extract<RawAuthorityCommandV1, { verb: "review-rerun" }>;
export type ReviewFixCommand = Extract<RawAuthorityCommandV1, { verb: "review-fix" }>;
export type RequirementAmendCriterionCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-amend-criterion" }>;

/**
 * #337 §5.7: `review-accept` also answers a `noted` review (a folder or multi-directory group's, which does not hold the group);
 * rerun and fix stay refused there (`requirement-review-not-open:noted`): reopening a group that may be done and delivered
 * is a separate decision (spec Q2).
 */
function notPassed(store: ControlStore, groupId: string, accept?: ReviewAcceptCommand, rerun = false): RequirementReview {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) throw new ControlError("group-not-found");
  const body = JSON.parse(String(row.body)) as Record<string, unknown>;
  const review = reviewOf(body);
  // Spec 2026-12-24 rule 5: only a re-run a reader could decide on moves such a review; the acceptance's own command answers it.
  if (review?.scope === "test-changes") {
    if (!rerun) throw new ControlError("requirement-review-not-open", `test-changes; the answer is: ${acceptanceTestChangeAnswers(groupId)[0]}`);
    if (review.state !== "noted" || !testChangeRoundPossible(store, body)) throw new ControlError("requirement-review-not-open", `${review.state}; no reader can decide its test changes`);
    return review;
  }
  if (review?.state === "fixing" && accept !== undefined) {
    const stop = terminalExhaustedReviewFix(store, groupId, review);
    const refusal = stop === null ? "the fix has no closed exhausted attempt" : stop.refusal;
    if (refusal !== null) throw new ControlError("requirement-review-not-open", `fixing; ${refusal}`);
    if (settlingPersonFor(accept.commandId) === null) throw new ControlError("requirement-review-not-open", "fixing; accepting an exhausted fix requires a person (use --as-person)");
    return review;
  }
  if (review === null || !(review.state === "not-passed" || (accept !== undefined && review.state === "noted"))) throw new ControlError("requirement-review-not-open", review?.state ?? "none");
  return review;
}
const principalOf = (command: { commandId: string; actorId: string }): string => commandPrincipalFor(command.commandId) ?? command.actorId;

export function applyReviewAccept(deps: { store: ControlStore }, command: ReviewAcceptCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId, review = notPassed(deps.store, groupId, command), at = deps.store.now();
      const by = review.state === "fixing" ? settlingPersonFor(command.commandId)! : principalOf(command);
      const { why: _why, ...rest } = review;
      saveReview(deps.store, groupId, { ...rest, state: "accepted", accepted: { by, note: command.payload.note, at } });
      recordActivity(deps.store, { groupId, kind: "requirement-review", body: { action: "accepted", by, note: command.payload.note } });
      return commandSuccess(context, { kind: "review-accepted", groupId });
    },
  }).body;
}

export function applyReviewRerun(deps: { store: ControlStore }, command: ReviewRerunCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId, review = notPassed(deps.store, groupId, undefined, true), by = principalOf(command), at = deps.store.now();
      const { why: _why, ...rest } = review;
      saveReview(deps.store, groupId, { ...rest, state: "pending", rerun: { by, note: command.payload.note, at } });
      recordActivity(deps.store, { groupId, kind: "requirement-review", body: { action: "rerun", by, note: command.payload.note } });
      return commandSuccess(context, { kind: "review-rerun-requested", groupId });
    },
  }).body;
}

export function applyReviewFix(deps: { store: ControlStore }, command: ReviewFixCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId, review = notPassed(deps.store, groupId), by = principalOf(command);
      const last = review.rounds.at(-1);
      if (last === undefined) throw new ControlError("requirement-review-not-open", "no-round");
      // #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.6): the last round was judged against a criterion text a
      // person has since amended; a fix built from its findings would pair them with the new text. Rerun first.
      const amended = readRequirementGroup(deps.store, groupId).requirement.criterionAmendments?.at(-1);
      if (amended !== undefined && review.rounds.length === amended.afterRound) throw new ControlError("requirement-review-stale", "amended");
      const opened = openFixTask(deps.store, groupId, last, by, command.payload.goal, command.payload.paths);
      // Follow-up L: say what refused the fix task (it used to be a bare recovery-blocked:review-fix).
      if ("refused" in opened) throw new ControlError(opened.refused === "unfunded" ? "group-budget-unavailable" : "recovery-blocked", `review-fix:${opened.detail}`);
      const rounds = review.rounds.map((round) => round === last ? { ...round, fixTaskId: opened.taskId, fixBy: by } : round);
      const { why: _why, ...rest } = review;
      saveReview(deps.store, groupId, { ...rest, rounds, state: "fixing" });
      recordActivity(deps.store, { groupId, kind: "requirement-review", body: { action: "fix-opened", by, taskId: opened.taskId, goal: command.payload.goal } });
      return commandSuccess(context, { kind: "review-fix-opened", groupId, taskId: opened.taskId });
    },
  }).body;
}

/**
 * #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.1-§2.3): a person amends one accepted criterion's text, append-only,
 * on a `not-passed` review only (no round can read the old text mid-flight there). The accepted round, the frozen document
 * and the plan are untouched; the next round (`review-rerun`) judges against the amended text.
 */
export function applyRequirementAmendCriterion(deps: { store: ControlStore }, command: RequirementAmendCriterionCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId, { ac, text, note } = command.payload;
      const by = settlingPersonFor(command.commandId);
      if (by === null) throw new ControlError("requirement-amend-person-required");
      const review = notPassed(deps.store, groupId);
      const group = readRequirementGroup(deps.store, groupId);
      const criteria = reviewCriteriaOf(deps.store, groupId, group);
      const target = criteria.find((c) => c.id === ac);
      if (target === undefined) throw new ControlError("requirement-criterion-unknown", `${ac} (criteria: ${criteria.map((c) => c.id).join(", ")})`);
      if (target.text === text) throw new ControlError("requirement-criterion-unchanged", ac);
      const old = group.requirement.criterionAmendments ?? [];
      const n = old.length + 1;
      saveRequirementGroup(deps.store, { ...group, requirement: { ...group.requirement, criterionAmendments: [...old,
        { n, ac, from: target.text, text, note, by, at: new Date(deps.store.now()).toISOString(), afterRound: review.rounds.length }] } });
      recordActivity(deps.store, { groupId, kind: "requirement-review", body: { action: "criterion-amended", ac, n, by } });
      return commandSuccess(context, { kind: "requirement-criterion-amended", groupId, ac, n });
    },
  }).body;
}
