import { z } from "zod";
import { taskContractSchema } from "../scheduler/planFile.js";
import { canonicalBytes } from "./canonicalJson.js";
import { expandRecipe, SETUP_BOUNDS, setupCommandSchema, type LoopRecipe } from "./loopPlans.js";

/**
 * Spec 2026-12-25 (tester #805, #807): the commands a stopped task's exit corrects -- `task retry` and `task accept-attempt`
 * take the task's whole new check or setup list. This file is the one place that says what such a correction changes in
 * the task's contract; observedPathAmendment.ts keeps the record and replays it through here.
 */
type TaskContract = z.infer<typeof taskContractSchema>;

const check = z.string().max(4096).refine((text) => text.trim().length > 0, "command-empty");
const once = (list: readonly string[]): boolean => new Set(list).size === list.length;
/** The two payload fields, shared by both verbs. `setup: []` removes the setup; an absent list is unchanged. */
export const taskCommandFields = {
  checks: z.array(check).min(1).max(32).refine(once, "command-repeated").optional(),
  setup: z.array(setupCommandSchema).max(SETUP_BOUNDS.commands).refine(once, "command-repeated").optional(),
};
export interface TaskCommands { checks?: string[] | undefined; setup?: string[] | undefined }

export function taskCommandsOf(payload: TaskCommands): TaskCommands | null {
  if (payload.checks === undefined && payload.setup === undefined) return null;
  return { ...(payload.checks === undefined ? {} : { checks: [...payload.checks] }), ...(payload.setup === undefined ? {} : { setup: [...payload.setup] }) };
}

/**
 * The task's contract and recipe under the new lists. A loop task's recipe takes them in its inputs and is expanded again at
 * its own plan version, so the constraint a setup brings and a document plan's own checks follow the plan; the paths
 * earlier retries added (the only other thing a chain record changes) are carried over. A hand-written contract takes them
 * directly. Null when nothing changes; throws when the plan or the contract schema does not take the lists.
 */
export function replaceTaskCommands(taskId: string, contract: TaskContract, recipe: LoopRecipe | undefined, commands: TaskCommands): { contract: TaskContract; recipe: LoopRecipe | undefined } | null {
  let next: TaskContract, nextRecipe: LoopRecipe | undefined;
  if (recipe !== undefined) {
    const { setup, ...inputs } = recipe.inputs, wanted = commands.setup ?? setup ?? [];
    nextRecipe = { ...recipe, inputs: { ...inputs, checks: [...(commands.checks ?? inputs.checks)], ...(wanted.length === 0 ? {} : { setup: [...wanted] }) } };
    const expanded = expandRecipe(taskId, contract.context.repoPath, nextRecipe);
    if (!expanded.ok) throw new Error(expanded.reason);
    const fresh = structuredClone(expanded.contract) as unknown as TaskContract;
    fresh.context.targetPaths = [...contract.context.targetPaths];
    fresh.safetyPolicy.allowlistPaths = [...contract.safetyPolicy.allowlistPaths];
    next = fresh;
  } else {
    next = structuredClone(contract);
    if (commands.checks !== undefined) {
      const old = contract.verification.requiredChecks;
      next.verification.requiredChecks = [...commands.checks];
      next.context.buildTestCommands = [...new Set([...contract.context.buildTestCommands.filter((entry) => !old.includes(entry)), ...commands.checks])];
    }
    if (commands.setup !== undefined) {
      if (commands.setup.length === 0) delete next.context.setupCommands; else next.context.setupCommands = [...commands.setup];
    }
  }
  if (canonicalBytes(next).equals(canonicalBytes(contract))) return null;
  const valid = taskContractSchema.safeParse(next);
  if (!valid.success) throw new Error(valid.error.issues[0]?.message ?? "contract-invalid");
  return { contract: next, recipe: nextRecipe };
}
