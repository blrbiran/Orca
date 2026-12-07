import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PlanFile, PlanRejection } from "./planFile.js";
import { RUNTIME_CHECK } from "./planReport.js";

const execFileAsync = promisify(execFile);

// Ruling 1 (task-6-brief.md): RUNTIME_CHECK is planReport.ts's single
// source of truth for these three code strings — imported, not retyped. A
// previous task invented a fourth spelling of one of these and it cost a
// review round; destructuring here rather than writing the literals out a
// second time is what makes that impossible to repeat. By key, not by
// position: see RUNTIME_CHECK's own comment.
const { WORK_BRANCH_ALREADY_EXISTS, BASE_NOT_A_COMMIT, DIRTY_WORKTREE } = RUNTIME_CHECK;

// Ruling R3: exactly this shape, no extra fields — renderPlanReport already
// takes `{ rejections: PlanRejection[] }` structurally, so this stays
// assignable to it with no change needed on the renderer's side.
export interface PreflightReport {
  rejections: PlanRejection[];
}

/**
 * Three-way, never two-way: git said yes, git said no, or git could not look.
 *
 * 🔴 Final review's promoted follow-up. Both ref reads used to be
 * `catch { return false }`, which collapses "there is no such ref" into the
 * same answer as "this is not a repository, I never looked" — and
 * `renderPlanReport`'s `checkLine` turns "no rejection carries this code"
 * into `[pass] <code>`. So pointing `targetRepo` at a directory that is not a
 * git repository printed a green `work-branch-already-exists` line, in the
 * report a human approves a round from, one line above two failures proving
 * git could not have answered it. A check that cannot answer must produce a
 * rejection; silence renders as a pass.
 *
 * The split is on git's own exit code, measured rather than assumed
 * (2026-09-05, git on darwin, `git rev-parse --verify --quiet`):
 * present ref → 0, absent ref or unborn branch → 1, not a repository or a
 * missing cwd → 128. `execFile` reports a non-numeric `code` (ENOENT) when
 * git is not on PATH at all, which is also "could not look" — so only an
 * exit code of exactly 1 is read as a real "no".
 */
type RefProbe = { known: boolean } | { unreadable: string };

async function probeRef(targetRepo: string, arg: string): Promise<RefProbe> {
  try {
    await execFileAsync("git", ["rev-parse", "--verify", "--quiet", arg], { cwd: targetRepo });
    return { known: true };
  } catch (err) {
    if ((err as { code?: unknown }).code === 1) return { known: false };
    return { unreadable: (err as Error).message.trim() };
  }
}

/**
 * Returns the porcelain output, or the reason it could not be read.
 *
 * 🔴 Final review, Important 5. This used to let the failure propagate, and
 * it was the first of the three checks to be able to fail rather than answer.
 * A `targetRepo` that is not a git repository at all — a typo in the plan
 * file, the purest exit-1 input error there is — therefore threw out of
 * `preflight`, out of `orca plan preview`, and reached the user as a raw node stack
 * with node's own exit code instead of §9.3's 1.
 *
 * ⚠️ The rest of that fix's reasoning said "the other two swallow their git
 * error and answer no", and treated that as merely a difference. It was the
 * bug the whole-branch review then found: answering "no" is what renders as
 * `[pass]`. Both ref reads now go through `probeRef` and report unreadability
 * the same way this one does — see its comment.
 *
 * The failure is reported under `dirty-worktree` rather than a fourth check
 * name, and that is deliberate: the check's claim is "the worktree is
 * verifiably clean before C checks a real person's worktree out onto W"
 * (§4.2.1), and a directory whose cleanliness cannot be read fails that claim
 * for real. Inventing a fourth spelling of a §4.2 check code is the exact
 * mistake preflight's own Ruling 1 comment above exists to prevent, and the
 * message says plainly what happened rather than implying uncommitted work.
 */
async function porcelainOf(targetRepo: string): Promise<{ output: string } | { unreadable: string }> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: targetRepo });
    return { output: stdout };
  } catch (err) {
    return { unreadable: (err as Error).message.trim() };
  }
}

/**
 * Ruling 甲 of the 2026-09-05 corrections/overturned spec §1.2, and §7 item 3
 * of the same spec: a target that is not a git repository must be refused by
 * name, as a rejection of its own, rather than as a side effect of checks
 * that were asking about something else.
 *
 * ⚠️ Deliberately NOT a member of RUNTIME_CHECK or PLAN_LEVEL_CHECK. Both of
 * those are rendered by `renderPlanReport`, which turns "no rejection carries
 * this code" into `[pass] <code>` — so adding this code there would print a
 * green line for a check `orca plan preview` never runs. It is a `run`-side up-front
 * rejection, in the same position as the guards on `--adapter-config` and
 * `ledgerMode`, and `orca plan preview`'s report is left exactly as it was.
 * *** ERRATUM (consolidation step 3, 2026-10-01, Orca session be653b22, controller ruling C-1) -- `orca run` and its
 * `--adapter-config` guard are deleted; this rejection is printed by `runPreparedRound`, the round the control path
 * *** #644 S5 (2026-12-08): `runPreparedRound` has retired; `orca plan preview` is the surviving caller of this
 * preflight (src/commands/local/devTools.ts), and it prints the same rejection. ***
 * runs. Text above kept verbatim. ***
 *
 * The question asked is narrower than "is this a repository": it is whether
 * `<targetRepo>/.git` is a directory, which is precisely the condition
 * `acquireRepoLock`'s non-recursive mkdir needs and could not state for
 * itself. `git rev-parse` is consulted only to tell the two failures apart in
 * the message — a path that is no repository at all, versus one that is
 * inside a repository but is not its root, where git answers happily while
 * the lock still has nowhere to go.
 *
 * ⚠️ The resolved git dir is reported, never compared. Measured 2026-09-06 on
 * darwin: `git rev-parse --absolute-git-dir` returns the REALPATH, so under a
 * symlinked temp dir it answers `/private/var/folders/…/.git` for a target
 * spelled `/var/folders/…`. A string comparison against `join(targetRepo,
 * ".git")` would therefore have rejected perfectly good repositories — every
 * scheduler scenario that runs a real round would have gone red for a reason
 * that has nothing to do with the target being wrong.
 */
export const TARGET_NOT_A_GIT_REPO = "target-not-a-git-repo";

export async function unlockableTargetRejection(targetRepo: string): Promise<PlanRejection | undefined> {
  const lockParent = join(targetRepo, ".git");
  const found = await stat(lockParent).catch(() => undefined);
  if (found?.isDirectory() === true) return undefined;

  const gitDir = await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], { cwd: targetRepo })
    .then(({ stdout }) => stdout.trim())
    .catch(() => undefined);

  return {
    code: TARGET_NOT_A_GIT_REPO,
    message:
      gitDir === undefined
        ? `${targetRepo} is not a git repository, so this round has nowhere to put the repo lock it takes before reading anything (${lockParent})`
        : `${targetRepo} is not the root of a git repository: git resolves it to ${gitDir}, while the repo lock this round takes has to live at ${lockParent}`,
  };
}

/**
 * spec §4.2's three runtime preflight checks (the two plan-level halves of
 * the "nine up-front checks" live in loadPlan already — see planReport.ts's
 * own PLAN_LEVEL_CHECKS comment). These cannot be evaluated from the plan
 * file alone: they need the target repo's actual on-disk state, which is why
 * they are a separate function rather than folded into loadPlan.
 *
 * All three checks read (git rev-parse, git status --porcelain) and never
 * write — spec §9.1(4) says explicitly that reading a ref or porcelain
 * output does not count as touching the repo. That is what lets `orca plan preview`
 * (spec §9.2: zero side effects on the target repo) call this function and
 * print real verdicts instead of leaving these three checks perpetually
 * "not evaluated".
 */
export async function preflight(plan: PlanFile, baseBranch: string): Promise<PreflightReport> {
  const rejections: PlanRejection[] = [];

  // S18 / §4.2 runtime rejection: an existing workBranch must never be
  // silently reused. Reuse would mean merging onto a branch that may already
  // carry someone else's un-landed work, with no record that anyone chose
  // to build on top of it.
  const workBranch = await probeRef(plan.targetRepo, `refs/heads/${plan.workBranch}`);
  if ("unreadable" in workBranch) {
    rejections.push({
      code: WORK_BRANCH_ALREADY_EXISTS,
      message:
        `cannot determine whether the branch ${JSON.stringify(plan.workBranch)} exists in ` +
        `${plan.targetRepo} (is it a git repository?): ${workBranch.unreadable}`,
    });
  } else if (workBranch.known) {
    rejections.push({
      code: WORK_BRANCH_ALREADY_EXISTS,
      message: `workBranch ${JSON.stringify(plan.workBranch)} already exists in ${plan.targetRepo}`,
    });
  }

  // S19 / §4.2 runtime rejection: the base is the base branch's HEAD at run
  // start (spec §4.2 — the work branch is cut from it, and each layer's base
  // is W's rolling HEAD), derived at runtime rather than a plan-file field. A
  // repository with zero commits at all is the honest fixture: its branch is
  // unborn and does not resolve to any commit yet.
  const base = await probeRef(plan.targetRepo, `${baseBranch}^{commit}`);
  if ("unreadable" in base) {
    // Same three-way split as the work branch above. This one already
    // rejected on an unreadable repo — but it said the branch "does not
    // resolve to a real commit", which is a claim about the branch, when the
    // truth is that nothing about the directory could be read at all.
    rejections.push({
      code: BASE_NOT_A_COMMIT,
      message:
        `cannot determine whether base branch ${JSON.stringify(baseBranch)} resolves to a commit in ` +
        `${plan.targetRepo} (is it a git repository?): ${base.unreadable}`,
    });
  } else if (!base.known) {
    rejections.push({
      code: BASE_NOT_A_COMMIT,
      message: `base branch ${JSON.stringify(baseBranch)} does not resolve to a real commit in ${plan.targetRepo}`,
    });
  }

  // S22 / §4.2.1: C checks out the target repo's own worktree onto W — that
  // is the main path, not a side effect — so it must never run on top of
  // work a human left uncommitted. Measured with `git status --porcelain`,
  // never `git diff`: diff is blind to an untracked file's content (§9.2's
  // own warning, same reasoning as S17's byte-identical porcelain check).
  const porcelain = await porcelainOf(plan.targetRepo);
  if ("unreadable" in porcelain) {
    rejections.push({
      code: DIRTY_WORKTREE,
      message:
        `cannot determine whether the worktree of ${plan.targetRepo} is clean ` +
        `(is it a git repository?): ${porcelain.unreadable}`,
    });
  } else if (porcelain.output.length > 0) {
    rejections.push({
      code: DIRTY_WORKTREE,
      message: `target repo worktree is not clean: ${plan.targetRepo}`,
    });
  }

  return { rejections };
}
