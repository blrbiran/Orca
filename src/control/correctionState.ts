import { ZodError } from "zod";
import { deriveFixRunId } from "../corrections/fields.js";
import { CorrectRejection } from "../corrections/rejection.js";
import type { Correction } from "../corrections/schema.js";
import { readCorrections } from "../corrections/store.js";
import { CORRECTION_WITHDRAWALS_UNREADABLE, readWithdrawals } from "../corrections/withdrawals.js";
import { git, type GitOptions } from "../scheduler/gitExec.js";
import { closesCorrection, correctionPublicationObserver, type CorrectionPublicationItem } from "./correctionPublication.js";
import { requireDebugMark, type ClosingRecord, type DebugMark } from "./debugChecks.js";
import { debugGroupIds, debugGroupLive, repositoryOf } from "./debugGroup.js";
import { ControlError } from "./errors.js";
import { integrationTargetRef, readLedgerAtRef } from "./ledgerAtRef.js";
import { readGroup } from "./queries.js";
import type { ControlStore } from "./store.js";
import { QUIET_GIT, unsetInheritedGitEnv } from "./workspace.js";

/**
 * Debug-task design §12.1 (controller ruling C1, plan Task 6): a correction is closed when the ref's tree holds its
 * closing row -- the `decision` row deriveRows writes (src/corrections/derive.ts): id `<fixRunId>/1`, evidence naming
 * `correction <id>`. Read from git objects at `ref` only, never `git log --all`, so the rows a debug group landed on its
 * own branch (`orca/debug-<id>`) do not count until they reach the ref. A ref that does not resolve holds nothing.
 * Task 10 builds the full closed state on this one predicate.
 */
export async function correctionClosedAtRef(repo: string, ref: string, correctionId: string, fixRunId: string, options?: GitOptions): Promise<boolean> {
  const lines = await readLedgerAtRef(repo, ref, options);
  if (lines === null) return false;
  const id = `${fixRunId}/1`;
  return lines.some(({ value }) => closesCorrection(value, id, correctionId));
}

/** The fix run id a correction's closing rows are written under (by `--close` and by a debug landing alike). */
export function fixRunIdOf(correction: Correction): string {
  const { id, ...row } = correction;
  return deriveFixRunId(row, id);
}

export type CorrectionClosedState = { state: "open" } | { state: "closed"; ref: string; via: "debug-group" | "by-hand" };
/** The ref a correction is judged on, and what a closing found there is: a debug group's target, or the current branch. */
export type ClosedTarget = { ref: string; via: "debug-group" | "by-hand" };

/**
 * Plan Task 10, ruling C16 (human-ratified): computed, never stored -- closed when `target.ref`'s tree holds the closing
 * row (correctionClosedAtRef), not when a commit is an ancestor of it: under `squash` the landing commit never is. Reads
 * never fetch; a push scheme is judged on its local `refs/remotes/<remote>/<target>`. No target (`keep`) is open.
 */
export async function correctionClosedState(repo: string, correction: Correction, target: ClosedTarget | null, options?: GitOptions): Promise<CorrectionClosedState> {
  if (target === null || !(await correctionClosedAtRef(repo, target.ref, correction.id, fixRunIdOf(correction), options))) return { state: "open" };
  return { state: "closed", ref: target.ref, via: target.via };
}

/**
 * Ruling 6: the repository's current branch (`git symbolic-ref HEAD`); a detached HEAD (`-q`: exit 1, nothing printed)
 * is read as `HEAD`. Any other failure (not a repository, git missing) is thrown, not read as detached.
 */
export async function currentBranchRef(repo: string, options?: GitOptions): Promise<string> {
  try { return (await git(repo, [...QUIET_GIT, "symbolic-ref", "-q", "HEAD"], options)).trim(); }
  catch (error) {
    if ((error as { code?: unknown }).code === 1) return "HEAD";
    throw error;
  }
}

/**
 * Fix round 1: a closing found on a debug group's target is the debug group's only when its landing wrote the rows (the
 * mark's closing record, Task 9); otherwise a person put them there (`--close`, after stopping the group).
 */
export function closedVia(mark: DebugMark): "debug-group" | "by-hand" {
  return mark.closing?.state === "written" ? "debug-group" : "by-hand";
}

export interface CorrectionListItemV1 {
  correction: Correction;
  repoId: string | null;
  debugGroups: Array<{ groupId: string; ordinal: number; live: boolean; state: string }>;
  closed: CorrectionClosedState;
  /** The newest debug group's closing record (Task 9); null with no debug group, or before its landing. */
  closing: ClosingRecord | null;
  /** Withdraw Amendment items 3, 5: who withdrew it and when, from the withdrawals file; null while it stands. */
  withdrawn: { by: string; at: string } | null;
}

export interface CorrectionListDeps {
  store: ControlStore; correctionsDir: string; listRepositories: () => Array<{ repoId: string; path: string }>;
  /** As correction-debug-open's lookup (debugGroup.ts repositoryOf): the panel's own key first. */
  repoIdOfProjectKey?: (projectKey: string) => string;
}

/**
 * Plan Task 10 / design §12.1: every recorded correction with its repository, debug groups and computed closed state.
 * The ref (ruling 6): the newest debug group's integration target, a closing there being the debug group's when its
 * landing wrote the rows (closedVia); with no debug group, or a newest one under `keep` (no target), the repository's
 * current branch, a closing there being by hand. A correction whose repository is not configured is open. Reads only:
 * no fetch, no write. A store line that does not parse refuses by name (corrections-store-unreadable).
 */
async function* correctionCandidates(deps: CorrectionListDeps, options?: GitOptions, isolateRouteErrors = false) {
  let withdrawals: Awaited<ReturnType<typeof readWithdrawals>>;
  try { withdrawals = await readWithdrawals(deps.correctionsDir); }
  catch (error) {
    // The booked code (Task 6), not a 500: a damaged file is the person's to fix by hand.
    if (error instanceof CorrectRejection && error.code === CORRECTION_WITHDRAWALS_UNREADABLE) throw new ControlError("correction-withdrawals-unreadable", error.message);
    throw error;
  }
  const withdrawnBy = new Map(withdrawals.map((row) => [row.correctionId, { by: row.by, at: row.at }]));
  let corrections: Correction[];
  try { corrections = await readCorrections(deps.correctionsDir); }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof ZodError) throw new ControlError("corrections-store-unreadable", error instanceof ZodError ? error.issues[0]?.message ?? "row invalid" : error.message);
    throw error;
  }
  for (const correction of corrections) {
    options?.signal?.throwIfAborted();
    let routeUnavailable = false;
    const repository = await repositoryOf(deps, correction.projectKey, options).catch((error: unknown) => {
      if (!isolateRouteErrors) throw error;
      options?.signal?.throwIfAborted();
      routeUnavailable = true;
      return null;
    });
    options?.signal?.throwIfAborted();
    const marks = debugGroupIds(deps.store, correction.id).map((groupId) => {
      const group = readGroup(deps.store, groupId);
      return { groupId, mark: requireDebugMark(group), live: debugGroupLive(deps.store, groupId), state: String((group as { status?: unknown }).status) };
    });
    yield { correction, repository, routeUnavailable, marks, group: marks.at(-1), withdrawn: withdrawnBy.get(correction.id) ?? null };
  }
}

async function selectedTarget(store: ControlStore, group: { groupId: string; mark: DebugMark } | undefined, branch: () => Promise<string>) {
  const integrated = group === undefined ? null : await integrationTargetRef(store, group.groupId);
  const target: ClosedTarget = integrated === null ? { ref: await branch(), via: "by-hand" } : { ref: integrated, via: closedVia(group!.mark) };
  return { target, fallback: integrated === null };
}

export async function readCorrectionList(deps: CorrectionListDeps, options?: GitOptions): Promise<CorrectionListItemV1[]> {
  const items: CorrectionListItemV1[] = [];
  for await (const { correction, repository, marks, group, withdrawn } of correctionCandidates(deps, options)) {
    const path = repository?.path;
    const closed = path === undefined ? { state: "open" as const } : await correctionClosedState(path, correction,
      (await selectedTarget(deps.store, group, () => currentBranchRef(path, options))).target, options);
    items.push({ correction, repoId: repository?.repoId ?? null,
      debugGroups: marks.map(({ groupId, mark, live, state }) => ({ groupId, ordinal: mark.ordinal, live, state })),
      closed, closing: group?.mark.closing ?? null, withdrawn });
  }
  return items;
}

/** No private publication evidence is returned via the public correction list. */
export async function readCorrectionsForPublication(deps: CorrectionListDeps, options?: GitOptions): Promise<CorrectionPublicationItem[]> {
  const gitOptions = { ...options, env: { ...unsetInheritedGitEnv(), ...options?.env } };
  const observe = correctionPublicationObserver(gitOptions);
  const branches = new Map<string, Promise<string>>();
  const items: CorrectionPublicationItem[] = [];
  for await (const { correction, repository, routeUnavailable, group, withdrawn } of correctionCandidates(deps, gitOptions, true)) {
    const repositoryPath = repository?.path ?? null;
    let source: CorrectionPublicationItem["source"] = routeUnavailable ? { state: "unavailable", reason: "target" } : { state: "open" };
    if (repositoryPath !== null && withdrawn === null) {
      try {
        const { target, fallback } = await selectedTarget(deps.store, group, () => {
          let branch = branches.get(repositoryPath);
          if (branch === undefined) branches.set(repositoryPath, branch = currentBranchRef(repositoryPath, gitOptions));
          return branch;
        });
        source = fallback && (!target.ref.startsWith("refs/heads/") || target.ref.startsWith("refs/heads/orca/"))
          ? { state: "unavailable", reason: "target" }
          : await observe(repositoryPath, target.ref, correction, fixRunIdOf(correction));
      } catch {
        options?.signal?.throwIfAborted();
        source = { state: "unavailable", reason: "target" };
      }
    }
    items.push({ correction, repositoryPath, withdrawn, source });
  }
  return items;
}
