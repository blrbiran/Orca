import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { z } from "zod";
import { RUN_ID } from "../ledger/writer.js";
import { canonicalBytes, sha256Canonical } from "../control/canonicalJson.js";
import { ControlError } from "../control/errors.js";
import { partialSelectionSchema, safeInteger } from "../control/schema.js";
import type { PartialSelection } from "../control/agentSelection.js";
import { inputLabelsSchema } from "../control/labels.js";
import { toolRulesSchema } from "../control/toolRules.js";
import { detectCycle } from "./graph.js";
import { expandLoopTask, loopPlanFileSchema, setupCommandsSchema, type LoopPlanFileInput, type LoopRecipe } from "../control/loopPlans.js";

export interface PlanTask {
  taskId: string;
  contract: string;
  dependsOn: string[];
  targetVersion?: number;
  /** Agent selection spec §6.2: this task's worker layer (a plan carries no configHash; confirmation freezes ccloop's). */
  agent?: PartialSelection;
  /** Labels and progress spec §2.2: sorted and deduplicated by the parser; absent when the plan names none. */
  labels?: string[];
}

/**
 * Loop plans spec §3.1 (D3): a task that names a built-in loop plan instead of a contract file. Web import expands it
 * (readSchedulerControlPlanSource); every CLI consumer refuses it by name (run.ts loadRound, spec §3.4, C1).
 */
export interface LoopPlanTask {
  taskId: string;
  loop: LoopPlanFileInput;
  dependsOn: string[];
  targetVersion?: number;
  agent?: PartialSelection;
  labels?: string[];
}

export function isLoopPlanTask(task: PlanTask | LoopPlanTask): task is LoopPlanTask {
  return "loop" in task;
}

export interface PlanFile {
  targetRepo: string;
  ccloopBin: string;
  runsDir: string;
  workBranch: string;
  policy: "local-merge";
  ledgerMode: "in-repo" | "out-of-repo";
  goal?: string;
  successConditions?: string[];
  /** Agent selection spec §6.2: the group worker and reconcile layers (controller ruling R7: no estimator layer). */
  agent?: PartialSelection;
  reconcileAgent?: PartialSelection;
  tasks: PlanTask[];
}

/** What loadPlan accepts (spec §3.1): either form of task. The CLI narrows it to a PlanFile once, in run.ts loadRound. */
export type LoadedPlanFile = Omit<PlanFile, "tasks"> & { tasks: Array<PlanTask | LoopPlanTask> };

export interface SchedulerControlPlanSource {
  goal: string;
  successConditions: string[];
  agent?: PartialSelection;
  reconcileAgent?: PartialSelection;
  tasks: Array<{
    taskId: string;
    dependencyTaskIds: string[];
    targetVersion: number;
    agent?: PartialSelection;
    labels?: string[];
    /** Loop plans spec §3.3: the recipe a loop task was expanded from; absent for a contract task. */
    loop?: LoopRecipe;
    originalContract: unknown;
    originalContractCanonicalJson: string;
    originalContractHash: string;
  }>;
}

export interface TrustedSchedulerPlanTarget {
  repositoryPath: string;
  planPath: string;
  validatePlanDescriptor(fd: number): void;
}

export type PlanRejection = { code: string; message: string };

/**
 * The plan-level up-front rejection codes (spec §2.3's six, plus the
 * task-id-shape check §2.3's own "mechanically decidable from the plan file
 * alone" test admits as a seventh), in the order `orca plan preview` prints them.
 *
 * 🔴 This list is the ONE source of these strings, and `loadPlan` below emits
 * them by destructuring it rather than by retyping the literals. Before the
 * final-review fix wave there was a second, hand-typed copy in
 * `planReport.ts`, which imported nothing from here: `checkLine` resolves a
 * code it cannot find in the rejections to `[pass] <code>`, so renaming a
 * code on one side produced a FALSE GREEN line in the report a human approves
 * a round from, and adding one produced a check that ran but was never shown.
 * Same reason `RUNTIME_CHECK` is destructured by `preflight.ts` instead of
 * being written out twice there.
 *
 * ⚠️ Keyed, not positional. The final review parked a finding that these
 * codes used to be pulled out of a flat array by POSITION, which made the
 * array's ORDER load-bearing for something order should have nothing to do
 * with — reordering it to change the report's print order would have rebound
 * every name to a different message. Measured afterwards (2026-09-05): four
 * existing criteria in `planFile.test.ts` do redden on a transposition,
 * because each asserts a literal code name against a plan violating exactly
 * that check, so the finding's "silently" was too strong. The order is
 * decoupled here anyway: a display-order change should not be able to reach
 * the bindings at all, and a record says which name means which code without
 * anyone counting entries.
 */
const PLAN_LEVEL_CHECK = {
  RELATIVE_PATH: "relative-path",
  DUPLICATE_TASK_ID: "duplicate-task-id",
  CYCLE: "cycle",
  CONTRACT_INSIDE_TARGET_REPO: "contract-inside-target-repo",
  WORK_BRANCH_IS_DEFAULT: "work-branch-is-default",
  UNSUPPORTED_POLICY: "unsupported-policy",
  UNUSABLE_TASK_ID: "unusable-task-id",
} as const;

/** The same codes as a list, in the order `orca plan preview` prints them. */
export const PLAN_LEVEL_CHECKS = Object.values(PLAN_LEVEL_CHECK);

const {
  RELATIVE_PATH,
  DUPLICATE_TASK_ID,
  CYCLE,
  CONTRACT_INSIDE_TARGET_REPO,
  WORK_BRANCH_IS_DEFAULT,
  UNSUPPORTED_POLICY,
  UNUSABLE_TASK_ID,
} = PLAN_LEVEL_CHECK;

const planTaskSchema = z
  .object({
    taskId: z.string().min(1),
    // Loop plans spec §3.1 (D3): exactly one of a contract file and a loop plan; both or neither is malformed.
    contract: z.string().min(1).optional(),
    loop: loopPlanFileSchema.optional(),
    dependsOn: z.array(z.string()),
    targetVersion: safeInteger.positive().optional(),
    agent: partialSelectionSchema.optional(),
    // Labels and progress spec §2.2: the vocabulary is checked here, at the input door; any order and duplicates in.
    labels: inputLabelsSchema.optional(),
  })
  .strict()
  .superRefine((task, ctx) => {
    if ((task.contract === undefined) === (task.loop === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "exactly-one-of-contract-or-loop" });
    }
  });

function loadedTask(task: z.infer<typeof planTaskSchema>): PlanTask | LoopPlanTask {
  const { contract, loop, ...rest } = task;
  // planTaskSchema's refinement admitted exactly one of the two.
  return contract !== undefined ? { ...rest, contract } : { ...rest, loop: loop! };
}

/** Loop plans spec §3.3: a loop task's expansion stands where a contract file's parse would. */
function expandPlanFileLoop(task: LoopPlanTask, targetRepo: string): { value: unknown; canonicalJson: string; hash: string; recipe: LoopRecipe } {
  const expanded = expandLoopTask(task.taskId, targetRepo, task.loop, task.labels ?? []);
  if (!expanded.ok) return sourceRejected(`loop-plan-invalid:${task.taskId}:${expanded.reason}`);
  return { value: expanded.contract, canonicalJson: expanded.canonicalJson, hash: expanded.hash, recipe: expanded.recipe };
}

// Shape-only: policy and workBranch are checked for the well-formed literal
// values a valid plan could have, but the *content* checks (unsupported
// policy, workBranch == default) are spec-level rejections below, not schema
// failures — a caller should see "unsupported-policy", not a zod message.
const planFileSchema = z
  .object({
    targetRepo: z.string().min(1),
    ccloopBin: z.string().min(1),
    runsDir: z.string().min(1),
    workBranch: z.string().min(1),
    policy: z.string().min(1),
    ledgerMode: z.enum(["in-repo", "out-of-repo"]),
    goal: z.string().min(1).optional(),
    successConditions: z.array(z.string().min(1)).optional(),
    // Agent selection spec §6.2; controller ruling R7: there is no estimatorAgent, so the strict schema refuses one.
    agent: partialSelectionSchema.optional(),
    reconcileAgent: partialSelectionSchema.optional(),
    tasks: z.array(planTaskSchema),
  })
  .strict();

const terminalStates = ["succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"] as const;
const terminalStatesSchema = z.array(z.enum(terminalStates)).refine(states =>
  states.length === terminalStates.length
  && new Set(states).size === terminalStates.length
  && terminalStates.every(state => states.includes(state)),
);

/**
 * Multi-directory projects spec §6.4/§11.1: ccloop's contract `context.repoKey` and `context.additionalRepos`, mirrored
 * from ccloop's own schema (an extra repository's paths are relative to its root; at most seven of them). Both are
 * optional with no default, so a single-repository contract's bytes are unchanged.
 */
const repoKeySchema = z.string().regex(/^[a-z0-9_](?:[a-z0-9._-]*[a-z0-9_])?$/);
const additionalRepoSchema = z.object({
  key: repoKeySchema, repoPath: z.string().min(1), targetPaths: z.array(z.string()).min(1),
  allowlistPaths: z.array(z.string()).optional(), denylistPaths: z.array(z.string()).optional(), requiredChecks: z.array(z.string()).optional(),
}).strict();

/** Closed ccloop V1 contract shape, mirrored from the foundation validator. */
export const taskContractSchema = z.object({
  objective: z.object({
    taskId: z.string().min(1), goal: z.string().min(1), successCondition: z.string().min(1),
    nonGoals: z.array(z.string()).default([]),
  }).strict(),
  context: z.object({
    repoPath: z.string().min(1), targetPaths: z.array(z.string()).min(1),
    relevantDocs: z.array(z.string()).default([]), buildTestCommands: z.array(z.string()).min(1),
    constraints: z.array(z.string()).default([]),
    setupCommands: setupCommandsSchema.optional(),
    repoKey: repoKeySchema.optional(), additionalRepos: z.array(additionalRepoSchema).min(1).max(7).optional(),
  }).strict().superRefine((context, issues) => {
    if ((context.repoKey === undefined) !== (context.additionalRepos === undefined)) {
      issues.addIssue({ code: z.ZodIssueCode.custom, message: "repoKey is present if and only if additionalRepos is" });
    }
    const keys = [context.repoKey, ...(context.additionalRepos ?? []).map((repo) => repo.key)];
    if (context.additionalRepos !== undefined && new Set(keys).size !== keys.length) {
      issues.addIssue({ code: z.ZodIssueCode.custom, message: "repository keys must be unique and differ from repoKey" });
    }
  }),
  executionPolicy: z.object({
    autonomyLevel: z.literal("L2"), maxAttempts: z.number().int().positive(),
    perAttemptTimeoutMs: z.number().int().positive(), totalRuntimeBudgetMs: z.number().int().positive(),
    tokenBudget: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable().default(null), worktreeRequired: z.literal(true),
    partialOutcomeRecoveryWindowMs: z.number().int().nonnegative(),
    // ccloop per-contract tool rules spec 2026-10-22 §2: optional; absent, the contract is byte-identical to before.
    toolRules: toolRulesSchema.optional(),
  }).strict(),
  safetyPolicy: z.object({
    allowlistPaths: z.array(z.string()).default([]), denylistPaths: z.array(z.string()).default([]),
    maxFilesTouched: z.number().int().positive(), humanGateConditions: z.array(z.string()).default([]),
  }).strict(),
  verification: z.object({
    verifierType: z.enum(["command", "agent"]), requiredChecks: z.array(z.string()).min(1),
    rejectOn: z.array(z.string()).min(1), evidenceRequired: z.array(z.string()).default([]),
    commandChecksDecideGoal: z.literal(true).optional(),
    // Test outcomes spec 2026-12-02 §8.C (V1-c), mirroring ccloop's contract schema: optional, no default.
    intermittentChecks: z.literal("rerun-v1").optional(),
  }).strict(),
  escalationAndExit: z.object({
    escalationTargets: z.array(z.string()).default([]), pauseOn: z.array(z.string()).default([]),
    stopOn: z.array(z.string()).default([]), terminalStates: terminalStatesSchema.default(() => [...terminalStates]),
  }).strict(),
}).strict().superRefine((contract, issues) => {
  if (contract.verification.commandChecksDecideGoal !== true) return;
  if (contract.verification.verifierType !== "command" || contract.context.setupCommands !== undefined || contract.context.additionalRepos !== undefined) {
    issues.addIssue({ code: z.ZodIssueCode.custom, path: ["verification", "commandChecksDecideGoal"], message: "decisive command checks require a command verifier, one repository and no setup" });
  }
});

function readRegularUtf8(path: string, validateDescriptor?: (fd: number) => void): string {
  let fd: number | undefined;
  try {
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || realpathSync(path) !== path) {
      throw new ControlError("control-plan-rejected", "unsafe-source-file");
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd, { bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw new ControlError("control-plan-rejected", "source-file-changed");
    validateDescriptor?.(fd);
    const bytes = readFileSync(fd);
    const after = fstatSync(fd, { bigint: true });
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs) {
      throw new ControlError("control-plan-rejected", "source-file-changed");
    }
    validateDescriptor?.(fd);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { throw new ControlError("control-plan-rejected", "invalid-utf8"); }
  } catch (error) {
    if (error instanceof ControlError) throw error;
    throw new ControlError("control-plan-rejected", `unreadable-source:${path}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function sourceRejected(detail: string): never {
  throw new ControlError("control-plan-rejected", detail);
}

/**
 * Spec 2026-10-08 §2.2(b): one refusal carries every item, one per line. A JSON key or a contract path can hold a line
 * break, so one inside an item is written as the two characters `\n` (`\r` likewise) and the separator stays unambiguous.
 */
function rejectItems(items: readonly string[]): never {
  return sourceRejected(items.map(item => item.replace(/\r/g, "\\r").replace(/\n/g, "\\n")).join("\n"));
}

type TaskOriginal = { value: unknown; canonicalJson: string; hash: string; recipe?: LoopRecipe };

/** A task's contract (or loop expansion), or the item naming why it cannot be read -- so stage 2 sees every task's. */
function originalOrItem(task: PlanTask | LoopPlanTask, targetRepo: string): TaskOriginal | string {
  try {
    return isLoopPlanTask(task) ? expandPlanFileLoop(task, targetRepo) : { ...parseContract(task.contract, task.taskId), recipe: undefined };
  } catch (error) {
    if (error instanceof ControlError && error.code === "control-plan-rejected") return error.detail ?? error.code;
    throw error;
  }
}

function parseContract(path: string, taskId: string): { value: unknown; canonicalJson: string; hash: string } {
  let raw: unknown;
  try { raw = JSON.parse(readRegularUtf8(path)); }
  catch (error) {
    if (error instanceof ControlError) throw error;
    return sourceRejected(`contract-json:${taskId}`);
  }
  const parsed = taskContractSchema.safeParse(raw);
  if (!parsed.success || parsed.data.objective.taskId !== taskId) {
    return sourceRejected(`contract-shape:${taskId}`);
  }
  let bytes: Buffer;
  try { bytes = canonicalBytes(parsed.data); }
  catch { return sourceRejected(`contract-canonical:${taskId}`); }
  return { value: parsed.data, canonicalJson: bytes.toString("utf8"), hash: sha256Canonical(parsed.data) };
}

/**
 * Adapts the allowlisted scheduler format into the data needed by Web import.
 * The paths are consumed only here; callers archive the returned bytes and do
 * not retain a path as execution authority.
 */
export function readSchedulerControlPlanSource(target: TrustedSchedulerPlanTarget): SchedulerControlPlanSource {
  const { planPath, repositoryPath } = target;
  let raw: unknown;
  try { raw = JSON.parse(readRegularUtf8(planPath, fd => target.validatePlanDescriptor(fd))); }
  catch (error) {
    if (error instanceof ControlError) throw error;
    return sourceRejected("plan-json");
  }
  return schedulerControlPlanSourceOf(raw, repositoryPath);
}

/**
 * N1 spec §8.3.1: the Web import's checks over a plan object, with no file read (the split validator calls it too).
 * Spec 2026-10-08 §2.2(c): stage 1 is loadPlan's schema check -- its issues are the whole list, there is no plan to check
 * further; otherwise stage 2 collects the plan-level items, then each task's in plan order, and only a plan with none is
 * imported. A plan with one problem is refused exactly as before: one item, the same code and status.
 */
export function schedulerControlPlanSourceOf(raw: unknown, repositoryPath: string): SchedulerControlPlanSource {
  const loaded = loadPlan(raw, "");
  // Labels and progress spec §8 R12: a malformed plan's message -- which names a refused label -- travels in its item.
  if ("rejections" in loaded) return rejectItems(loaded.rejections.map(item => item.code === "malformed" ? `malformed:${item.message}` : item.code));
  const plan = loaded.plan;
  const items: string[] = [];
  if (plan.targetRepo !== repositoryPath) items.push("target-repo-mismatch");
  if (plan.goal === undefined) items.push("missing-goal");
  if (plan.successConditions === undefined || plan.successConditions.length === 0) items.push("missing-success-conditions");
  else if (new Set(plan.successConditions).size !== plan.successConditions.length) items.push("duplicate-success-condition");
  const taskIds = new Set(plan.tasks.map(task => task.taskId));
  const originals = new Map<string, TaskOriginal>();
  for (const task of plan.tasks) {
    if (new Set(task.dependsOn).size !== task.dependsOn.length) items.push(`duplicate-dependency:${task.taskId}`);
    if (task.dependsOn.some(dependency => !taskIds.has(dependency))) items.push(`dangling-dependency:${task.taskId}`);
    if (task.targetVersion === undefined) items.push(`missing-target-version:${task.taskId}`);
    const original = originalOrItem(task, plan.targetRepo);
    if (typeof original === "string") items.push(original);
    else originals.set(task.taskId, original);
  }
  if (items.length > 0) return rejectItems(items);
  return {
    // No item above means goal, a non-empty successConditions and every targetVersion are present.
    goal: plan.goal!,
    successConditions: [...plan.successConditions!],
    ...(plan.agent ? { agent: plan.agent } : {}),
    ...(plan.reconcileAgent ? { reconcileAgent: plan.reconcileAgent } : {}),
    tasks: plan.tasks.map(task => {
      const original = originals.get(task.taskId)!;
      return {
        taskId: task.taskId,
        dependencyTaskIds: [...task.dependsOn],
        targetVersion: task.targetVersion!,
        ...(task.agent ? { agent: task.agent } : {}),
        ...(task.labels && task.labels.length > 0 ? { labels: [...task.labels] } : {}),
        ...(original.recipe ? { loop: original.recipe } : {}),
        originalContract: original.value,
        originalContractCanonicalJson: original.canonicalJson,
        originalContractHash: original.hash,
      };
    }),
  };
}

/**
 * A path counts as "inside" targetRepo only when it does not escape via
 * "..". node:path.relative is used rather than startsWith, which would
 * wrongly match a sibling directory that merely shares targetRepo as a
 * string prefix (e.g. targetRepo "/abs/repo" and contract "/abs/repo-2/x").
 *
 * `rel === ""` — contract and targetRepo are the same path — counts as INSIDE
 * (final-review fix wave, deferred minor 11). It used to count as outside,
 * because `relative(x, x)` is the empty string and the old test read
 * `rel !== "" && …`. That is the one input where the answer matters most:
 * §2.4.1 leans its entire "the write set can be computed once, at graph
 * construction time" argument on no contract being rewritable by an upstream
 * task, and a contract path that IS the repository is as inside as a path can
 * get.
 *
 * ⚠️ Symlinks are deliberately NOT resolved here, and that is a departure
 * from the review's suggestion, surfaced rather than silently skipped: this
 * module is the zero-I/O layer (`loadPlan` is called before a single file is
 * opened), and `realpath` on a contract path that does not exist yet THROWS —
 * which would put an unhandled exception back on the exact input-error path
 * this fix wave exists to turn into a clean exit 1. Registered as a follow-up
 * for the I/O layer, where a not-yet-existing path can be handled honestly.
 */
function isInsideRepo(targetRepo: string, contract: string): boolean {
  const rel = relative(targetRepo, contract);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * The up-front rejections named by `PLAN_LEVEL_CHECKS` — spec §2.3's six plus
 * the task-id-shape check below — all reported at once rather than
 * short-circuiting on the first: a caller who fixes one problem and re-runs
 * seven times is a caller this function is wasting. This layer is pure: no
 * filesystem, no git. baseBranch is passed in because discovering it belongs
 * to the CLI, against the target repo, not to this module.
 */
export function loadPlan(raw: unknown, baseBranch: string): { plan: LoadedPlanFile } | { rejections: PlanRejection[] } {
  const parsed = planFileSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      rejections: parsed.error.issues.map((issue) => ({
        code: "malformed",
        message: `${issue.path.join(".") || "<root>"}: ${issue.message}`,
      })),
    };
  }
  const data = parsed.data;
  const rejections: PlanRejection[] = [];

  // 1. relative-path — every path field must be absolute. A relative path
  // resolves against whatever CWD the orchestrator happens to be in.
  const pathFields: Array<[string, string]> = [
    ["targetRepo", data.targetRepo],
    ["ccloopBin", data.ccloopBin],
    ["runsDir", data.runsDir],
  ];
  for (const task of data.tasks) {
    // Loop plans spec §3.1: only a contract task names a file; a loop task has no path to check.
    if (task.contract !== undefined) pathFields.push([`tasks[${task.taskId}].contract`, task.contract]);
  }
  for (const [field, value] of pathFields) {
    if (!isAbsolute(value)) {
      rejections.push({ code: RELATIVE_PATH, message: `${field} must be an absolute path, got ${JSON.stringify(value)}` });
    }
  }

  // 2. duplicate-task-id — taskId is the join key everywhere downstream;
  // a duplicate would make dependsOn ambiguous.
  const seen = new Set<string>();
  for (const task of data.tasks) {
    if (seen.has(task.taskId)) {
      rejections.push({ code: DUPLICATE_TASK_ID, message: `duplicate taskId: ${task.taskId}` });
    }
    seen.add(task.taskId);
  }

  // 3. cycle — a task graph with a cycle has no valid execution order.
  // detectCycle is shared with the graph layer (ruling R2, Task 4 SDD
  // ledger): it used to be a private DFS duplicated here, which this project's
  // review rubric treats as a defect once a real shared home exists.
  if (detectCycle(data.tasks)) {
    rejections.push({ code: CYCLE, message: "the task graph has a cycle" });
  }

  // 4. contract-inside-target-repo — the premise that lets the write set be
  // computed once, at graph construction time: a contract inside the repo
  // could be rewritten by an upstream task (spec §2.4.1).
  for (const task of data.tasks) {
    if (task.contract !== undefined && isInsideRepo(data.targetRepo, task.contract)) {
      rejections.push({
        code: CONTRACT_INSIDE_TARGET_REPO,
        message: `contract for ${task.taskId} lives inside targetRepo: ${task.contract}`,
      });
    }
  }

  // 5. work-branch-is-default — merging into the branch the round is cut
  // from is tier 0, mechanically forbidden rather than a matter of policy.
  // The code keeps its spec name; what it compares against is the base branch
  // (run.ts's `resolveBaseBranch`: the target repo's currently checked-out
  // branch), which is not necessarily the repository's true default.
  if (data.workBranch === baseBranch) {
    rejections.push({ code: WORK_BRANCH_IS_DEFAULT, message: `workBranch must not equal the base branch (${baseBranch})` });
  }

  // 6. unsupported-policy — rebase / pull-request are configuration this
  // version recognises and does not implement. Silently downgrading to a
  // local merge is the failure mode this rejects instead of hiding.
  if (data.policy !== "local-merge") {
    rejections.push({ code: UNSUPPORTED_POLICY, message: `unsupported policy: ${JSON.stringify(data.policy)}` });
  }

  // 7. unusable-task-id — a taskId that cannot become a legal run id
  // (spec §2.1's `orca-<taskId>-<hash8>`, validated by the ledger writer's own
  // RUN_ID). Mechanically decidable from the plan file alone, which by §2.3's
  // own logic is what makes something an up-front rejection rather than a
  // runtime failure.
  //
  // 🔴 It used to be neither: `deriveRunId` threw, and its first call sits
  // deep inside the layer loop, so a taskId like "team/alpha" cost a branch
  // creation, a checkout of a real person's worktree and a ledger commit
  // before dying with a raw node stack and exit 3. The same `RUN_ID` is
  // imported here that runId.ts imports, so this can never disagree with the
  // throw it front-runs.
  for (const task of data.tasks) {
    if (!RUN_ID.test(task.taskId)) {
      rejections.push({
        code: UNUSABLE_TASK_ID,
        message:
          `taskId ${JSON.stringify(task.taskId)} cannot become a run id ` +
          `(it must match ${RUN_ID}); spec §2.1 derives every run id as orca-<taskId>-<hash8>`,
      });
    }
  }

  if (rejections.length > 0) {
    return { rejections };
  }

  return { plan: { ...data, policy: "local-merge", tasks: data.tasks.map(loadedTask) } };
}
