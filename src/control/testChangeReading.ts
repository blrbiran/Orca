/**
 * Spec 2026-12-24 (one reader for every group): the review round of a group that has no requirement review. It asks only
 * whether the plan asked for the changes to pre-existing tests the group's acceptance holds; the call, its settlement and
 * the record are the requirement review's (requirementReview.ts), and testChangeApproval.ts decides.
 */
import { isDirFlowGroup } from "../flow/groups.js";
import { criteriaReviewEnabled } from "./criteriaReview.js";
import { dirWorkspaceOf } from "./dirGroup.js";
import { acceptanceOf } from "./groupAcceptanceRecord.js";
import { multiDirOf } from "./multiGroup.js";
import { readArchivedPlan } from "./queries.js";
import { reviewRequired, type RequirementReview, type ReviewTestChangeAnswer } from "./requirementReviewRecord.js";
import type { ControlStore } from "./store.js";
import { readerCanDecide, TEST_CHANGE_REASON_MAX } from "./testChangeApproval.js";

export type ReviewScope = "requirement" | "test-changes";

/**
 * Rule 1: what a review round of the group asks; null when it has none. A system debug group's goal is to make a check
 * pass, which would justify any weakened test, and a flow takes its child's step without reading the acceptance.
 */
export function reviewScopeOf(store: ControlStore, groupId: string, body: Record<string, unknown>): ReviewScope | null {
  if (reviewRequired(store, groupId, body)) return "requirement";
  if (body.status === "done" || body.systemDebug !== undefined || (body.flow as { role?: unknown } | null | undefined)?.role === "child") return null;
  return dirWorkspaceOf(body) !== null || multiDirOf(body) !== null || isDirFlowGroup(store, groupId) ? null : "test-changes";
}

/** Rules 2 and 5: a reader could decide the tip's pending test changes, and the repository lets one. */
export function testChangeRoundPossible(store: ControlStore, body: Record<string, unknown>): boolean {
  const repoId = (body.plan as { repoId?: unknown } | undefined)?.repoId;
  return typeof repoId === "string" && readerCanDecide(acceptanceOf(body)) && criteriaReviewEnabled(store, repoId);
}

/** Rule 2: one round per tip, and one more for a re-run asked (`pending`). */
export function testChangeRoundDue(store: ControlStore, body: Record<string, unknown>, review: RequirementReview | null): boolean {
  if (review?.state === "reviewing" || !testChangeRoundPossible(store, body)) return false;
  return review?.state === "pending" || review?.rounds.at(-1)?.tip !== acceptanceOf(body)!.tip;
}

interface PlanTaskAsk { taskId: string; title: string; successCondition: string; targetPaths: readonly string[]; checks: readonly string[] }
export interface PlanRequirement { id: string; text: string }
/** Rule 3: what the plan asked, each with the id an answer cites. */
export function planRequirementsOf(store: ControlStore, groupId: string, plan: { tasks: readonly PlanTaskAsk[] } | null): PlanRequirement[] {
  const { goal, successConditions } = readArchivedPlan(store, groupId).plan;
  return [{ id: "goal", text: goal }, ...successConditions.map((text, index) => ({ id: `S${index + 1}`, text })),
    ...(plan?.tasks ?? []).map((task) => ({ id: `task:${task.taskId}`, text: `${task.title}; success: ${task.successCondition}; writes ${task.targetPaths.join(", ")}; checks ${task.checks.join(" | ")}` }))];
}

export const testChangeReadingResponseSchema: Readonly<Record<string, unknown>> = Object.freeze({
  type: "object", additionalProperties: false, required: ["testChanges"],
  properties: { testChanges: { type: "array", items: { type: "object", additionalProperties: false, required: ["path", "verdict", "criteria", "because"],
    properties: { path: { type: "string" }, verdict: { type: "string", enum: ["follows-requirement", "unexplained"] },
      criteria: { type: "array", items: { type: "string" } }, because: { type: "string", maxLength: TEST_CHANGE_REASON_MAX } } } } },
});

export function renderTestChangePrompt(input: { requirements: readonly PlanRequirement[]; changedFiles: readonly string[]; diff: string; truncated: boolean;
  section: readonly string[]; note?: string; reask?: readonly string[] }): string {
  return [
    "You are Orca's reader of test changes. A group of tasks carried out the plan below and its checks passed, but the group also changed tests or check files that existed before it. Say, for each such file, whether the plan asked for that change.",
    "Making a check pass is never a reason by itself: the plan must ask for the behaviour the changed test now expects. A plan entry that only says the checks pass explains no change.",
    "",
    "What the plan asked (its criteria, by id):",
    ...input.requirements.map((item) => `- ${item.id}: ${item.text}`),
    ...(input.note === undefined ? [] : ["", `A person or agent asked this review to look at: ${input.note}`]),
    "",
    "Files the group changed:",
    ...input.changedFiles,
    "",
    "The group's diff against its base:",
    input.diff,
    ...(input.truncated ? ["(The diff was cut; what follows was not shown to you.)"] : []),
    ...input.section,
    ...(input.reask === undefined || input.reask.length === 0 ? [] : ["", "Orca refused your previous answer for this round:", ...input.reask.map((line) => `- ${line}`)]),
    "",
    "Answer with a JSON object {\"testChanges\": [{\"path\", \"verdict\", \"criteria\", \"because\"}]}, one entry for each listed path. `criteria` holds ids from the plan list above, exactly as written.",
  ].join("\n");
}

/** Rule 4: an answer counts when it cites only ids the prompt listed, and at least one when it says the change follows. */
export function answersCitingThePlan(answers: readonly ReviewTestChangeAnswer[], requirements: readonly PlanRequirement[]): ReviewTestChangeAnswer[] {
  const known = new Set(requirements.map((item) => item.id));
  return answers.filter((answer) => answer.criteria.every((id) => known.has(id)) && (answer.verdict === "unexplained" || answer.criteria.length > 0));
}
