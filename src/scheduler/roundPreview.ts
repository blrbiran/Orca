import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { buildGraph, type TaskGraph } from "./graph.js";
import { isLoopPlanTask, loadPlan, type PlanFile, type PlanRejection, type PlanTask } from "./planFile.js";
import { emptyRequiredChecksPairs, renderPlanReport } from "./planReport.js";
import type { PreflightReport } from "./preflight.js";

const execFileAsync = promisify(execFile);

/**
 * The branch W is cut from: the target repo's CURRENTLY CHECKED-OUT branch.
 *
 * ⚠️ Named `baseBranch`, not `defaultBranch` (final review, Important 7's
 * second half). It used to be called the default branch everywhere, and that
 * name was simply false: `git symbolic-ref --short HEAD` answers "what is
 * checked out", so running orca while sitting on `feature/x` cuts W from
 * `feature/x` and always did. The BEHAVIOUR is deliberately unchanged in this
 * fix wave — it is factually the base, and the branch's criteria are built on
 * it — but a name that says something the code does not do is the kind of
 * drift this repository pays for later. Resolving the repository's TRUE
 * default branch (origin/HEAD, say) is registered as a follow-up.
 *
 * spec §9.2: `plan` reads this name but never mutates it — `git symbolic-ref`
 * with no second argument is a read. A repo with nothing checked out (bare, or
 * a fresh --bare clone) has no branch to compare against; falling back to ""
 * rather than throwing lets every other check still run and get reported,
 * instead of a caller fixing exceptions one at a time.
 *
 * ⚠️ It is read ONCE, at the start, and everything downstream uses that value
 * — including land.ts's refusal to check out that branch. It must not be
 * re-read after `checkoutWorkBranch` has run, because by then HEAD is W and
 * the answer would be "the base branch is W".
 */
async function resolveBaseBranch(repoPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: repoPath });
    return stdout.trim();
  } catch {
    return "";
  }
}

/**
 * The base branch's tip, read best-effort so the plan report can print it
 * (final review, Important 7). Null rather than a throw when the branch is
 * unborn or the path is not a repository at all: preflight's
 * `base-not-a-commit` is the check that reports that, and this read must not
 * pre-empt it with an exception.
 */
async function resolveBaseSha(repoPath: string, branch: string): Promise<string | null> {
  if (branch === "") return null;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`], {
      cwd: repoPath,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Everything `orca plan preview` prints and everything `orca run` needs before it
 * spends a cent, derived exactly once.
 * *** ERRATUM (consolidation step 3 final review, 2026-10-01, Orca session be653b22, controller ruling FW-8) -- `orca run` is deleted; what
 * needs this before a round spends anything is now runPreparedRound, called by the control path and the test
 * harness (tests/scheduler/sandbox.ts runRoundForTest). Text kept verbatim. ***
 * *** #644 S5 (2026-12-08): both named callers are gone. `orca plan preview` is now the only reader of this type
 * (src/commands/local/devTools.ts); the driver reads the confirmed snapshot instead. ***
 *
 * spec §9.4 is the reason this type exists at all: two implementations of
 * "read → validate → compute write sets → build the graph → layer it" WILL
 * drift, and the direction they drift in is the worst one — the picture a
 * person approved stops being the graph that runs. `plan` and `run` are not
 * two code paths that agree; they are one function, called twice.
 *
 * *** ERRATUM (consolidation step 3, 2026-10-01, Orca session be653b22, controller ruling C-1) -- `orca run` is
 * deleted; the round this describes now runs through `runPreparedRound` from the control path (and, in tests,
 * tests/scheduler/sandbox.ts runRoundForTest). Text above kept verbatim. ***
 * *** #644 S5 (2026-12-08): `runPreparedRound` and `runRoundForTest` have both retired; plan preview is the only
 * surviving consumer of this interface. ***
 */
export interface Round {
  plan: PlanFile;
  graph: TaskGraph;
  contracts: Map<string, unknown>;
  /** The branch W is cut from — see `resolveBaseBranch` for why not "default". */
  baseBranch: string;
  /** That branch's tip, or null when it is unborn / unreadable. */
  baseSha: string | null;
  /** The plan file's raw bytes — the round id is derived from them (§2.1). */
  planBytes: Buffer;
}

export async function loadRound(planPath: string): Promise<{ round: Round } | { rejections: PlanRejection[] }> {
  let planBytes: Buffer;
  try {
    planBytes = await readFile(planPath);
  } catch (err) {
    return {
      rejections: [{ code: "unreadable-plan", message: `cannot read plan file ${planPath}: ${(err as Error).message}` }],
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(planBytes.toString("utf8"));
  } catch (err) {
    return {
      rejections: [{ code: "unreadable-plan", message: `cannot read plan file ${planPath}: ${(err as Error).message}` }],
    };
  }

  const rawTargetRepo = (raw as { targetRepo?: unknown } | null)?.targetRepo;
  const targetRepo = typeof rawTargetRepo === "string" ? rawTargetRepo : "";
  const baseBranch = targetRepo ? await resolveBaseBranch(targetRepo) : "";
  const baseSha = targetRepo ? await resolveBaseSha(targetRepo, baseBranch) : null;

  const result = loadPlan(raw, baseBranch);
  // Loop plans spec §3.4 (C1): a loop task names a recipe only Web import expands. Refused by name, before any contract
  // is read -- never dropped from the round -- and reported with loadPlan's other rejections, all at once (final review
  // Minor 3), so it is read from the raw tasks: a plan loadPlan rejects has no parsed tasks.
  const rawTasks = (raw as { tasks?: unknown } | null)?.tasks;
  const loopRejections: PlanRejection[] = (Array.isArray(rawTasks) ? rawTasks : []).flatMap((task: unknown) => {
    const taskId = typeof task === "object" && task !== null && "loop" in task ? (task as { taskId?: unknown }).taskId : undefined;
    return typeof taskId === "string" ? [{
      code: `loop-plan-cli-unsupported:${taskId}`,
      message: `task ${taskId} names a loop plan; loop plans run only through the Web panel (orca panel)`,
    }] : [];
  });
  if ("rejections" in result || loopRejections.length > 0) {
    return { rejections: [..."rejections" in result ? result.rejections : [], ...loopRejections] };
  }
  const plan: PlanFile = { ...result.plan, tasks: result.plan.tasks.filter((task): task is PlanTask => !isLoopPlanTask(task)) };

  // buildGraph's contracts map is the already-loaded contract per task, not a
  // path to go read one (graph.ts's own doc comment on that parameter) —
  // reading each task's contract file here, at the I/O seam, is what keeps
  // that layer pure. loadPlan's contract-inside-target-repo rejection
  // guarantees every contract path lives outside targetRepo, so this is not a
  // read against the repo either.
  //
  // 🔴 Both the read and the parse are guarded (final review, Important 1).
  // They used to be neither, and `loadRound` is called OUTSIDE both runRound's
  // and runPlan's try blocks — so a typo in a contract path, the purest exit-1
  // input error there is, printed `Error: ENOENT ... at async loadRound` and
  // exited 3. `rejections` is the shape this function already speaks in, so
  // there is nothing new for a caller to handle.
  // *** ERRATUM (consolidation step 3, 2026-10-01, Orca session be653b22, controller ruling C-1) -- `runRound` is deleted; loadRound is
  // called by `orca plan preview`, the control path and the test harness (tests/scheduler/sandbox.ts runRoundForTest). ***
  const contracts = new Map<string, unknown>();
  const contractRejections: PlanRejection[] = [];
  for (const task of plan.tasks) {
    let bytes: string;
    try {
      bytes = await readFile(task.contract, "utf8");
    } catch (err) {
      contractRejections.push({
        code: "unreadable-contract",
        message: `cannot read the contract for ${task.taskId} at ${task.contract}: ${(err as Error).message}`,
      });
      continue;
    }
    try {
      contracts.set(task.taskId, JSON.parse(bytes));
    } catch (err) {
      contractRejections.push({
        code: "unreadable-contract",
        message: `the contract for ${task.taskId} at ${task.contract} is not valid JSON: ${(err as Error).message}`,
      });
    }
  }
  // Reported all at once, like loadPlan's own rejections: a caller who fixes
  // one contract path and re-runs N times is a caller this is wasting.
  if (contractRejections.length > 0) return { rejections: contractRejections };

  return { round: { plan, graph: buildGraph(plan, contracts), contracts, baseBranch, baseSha, planBytes } };
}

export function renderRound(round: Round, preflightReport: PreflightReport, verbose: boolean): string {
  // Fix round 1, finding 2 (Task 5): the requiredChecks-union escalation
  // warning (spec §5.3 / §9.1(6)) needs the contracts map, which the round
  // already holds. Attached onto the graph rather than threaded as a fifth
  // parameter, since PlanGraphExtras is already the seam renderPlanReport
  // reads it from.
  const annotated = { ...round.graph, emptyRequiredChecksPairs: emptyRequiredChecksPairs(round.graph, round.contracts) };
  return renderPlanReport(annotated, round.plan, preflightReport, {
    verbose,
    runtimeChecksEvaluated: true,
    // Final review, Important 7: where W starts, printed for the human who
    // approves the round. Read once, in loadRound, from the same values
    // `runRound` schedules on — not re-read here, where HEAD may already be W.
    // *** ERRATUM (consolidation step 3 final review, 2026-10-01, Orca session be653b22, controller ruling FW-8) -- `runRound` is deleted; the round that
    // schedules on these values is runPreparedRound's. ***
    // *** #644 S5 (2026-12-08): no round schedules on these any more; the base is printed for the person approving
    // the plan, and the driver reads its own base at claim time. ***
    base: { branch: round.baseBranch, sha: round.baseSha },
  });
}
