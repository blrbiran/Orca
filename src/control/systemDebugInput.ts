import type { z } from "zod";
import type { taskContractSchema } from "../scheduler/planFile.js";
import type { SystemDebugSource } from "./systemDebugMark.js";

export const SYSTEM_DEBUG_INPUT_SCHEMA = "orca-system-debug-input-v1";

export type TaskContract = z.infer<typeof taskContractSchema>;

const INSTRUCTION: Record<SystemDebugSource["kind"], string> = {
  "ladder": "The task below could not be completed: its run ended without success. Find why, and make it pass. Rule out first: a wrong or ambiguous check or task, the base already failing the check, the environment.",
  "integration-check": "Groups that each passed their own checks were combined on the target, and the checks below fail there. Find what the combination broke and fix it.",
  // Protect-acceptance-criteria spec §5 as built (§9): the judge and the fix are one run; an empty attempt is "justified".
  "criteria-review": "A landed task changed the tests or checks that define its acceptance, and Orca flagged it. Judge whether the task's goal required that change. If it did, change nothing. If it did not, restore the stronger criteria and fix the code so they pass.",
  // Checks spec 2026-10-22 §6.2 item 5, §6.5: the review is read-only (its own plan builder, Task 8); the fix is ordinary.
  "model-review": "Review the groups that landed in the range below for, in priority order: contract or convention drift between groups, duplication, and whole behaviour no check covers. Change no file except .orca-review/findings.json; every finding needs evidence from two groups; report nothing rather than guess.",
  "model-review-finding": "A review of groups that landed together found the problem below, with evidence from each involved group. Fix it so the involved groups agree, and keep their checks passing.",
};

/** §2: the goal, from the input alone (no model, no I/O): the same input gives the same bytes. */
export function systemDebugGoalText(input: SystemDebugInputV1, contract: TaskContract | null): string {
  const source = input.source;
  const where = source.kind === "model-review" ? `the range ${source.from}..${source.to} on ${source.target} (review ${source.runSeq})`
    : source.kind === "model-review-finding" ? `finding ${source.findingId} of review ${source.reviewGroupId}`
    : [`group ${source.groupId}`, ...(source.taskId === null ? [] : [`task ${source.taskId}`]), ...(source.runId === null ? [] : [`run ${source.runId}`])].join(", ");
  const lines = [
    `System debug task (${input.source.kind}) opened by Orca for ${where}.`,
    INSTRUCTION[input.source.kind],
    "If a check or the task itself is wrong or ambiguous, change it, and report that as a major decision with the reason; Orca flags it for the person.",
    "",
    "What Orca observed:",
    ...input.facts.map((fact) => `- ${fact}`),
    "",
    `The checks this task is held to: ${input.checks.join("; ")}`,
  ];
  if (contract !== null) lines.push(`The original task's goal: ${contract.objective.goal}`);
  return lines.join("\n") + "\n";
}

export interface SystemDebugInputV1 {
  schema: typeof SYSTEM_DEBUG_INPUT_SCHEMA; source: SystemDebugSource; stackOn: string | null; repoId: string; facts: string[]; checks: string[];
  /** Task setup spec 2026-11-04 §4.6 (I3): the open's setup, for a source with no task contract; absent when none. */
  setup?: string[];
}
