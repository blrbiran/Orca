import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ORCA_IDENTITY, git } from "../scheduler/gitExec.js";
import { within } from "./archive.js";
import { privateDirectory } from "./paths.js";
import type { WorkspaceMode } from "./repositorySettingsRecord.js";

/**
 * Execution driver spec §3 and §5. Every git command the driver runs in a repository a person owns,
 * or in a copy of one, carries these: a hook or an fsmonitor configured there must not run on the
 * driver's behalf (handoff §7.2).
 */
export const QUIET_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

/**
 * Final review triage (deferred T11): a `GIT_*` variable in Orca's own environment (GIT_DIR, GIT_INDEX_FILE,
 * GIT_OBJECT_DIRECTORY, or what a git hook running Orca sets) would redirect what a git child of the requirement
 * overview or export reads and writes. Merged over process.env, this removes every one of them: Node leaves a variable
 * whose value is `undefined` out of the child's environment.
 */
export function unsetInheritedGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.keys(process.env).filter((key) => key.startsWith("GIT_")).map((key) => [key, undefined]));
}

export interface WorkspaceRoots { runsRoot: string; workspacesRoot: string }

/**
 * spec §3.2, deviation D9. `archiveRun` requires a source directory outside the store directory, and
 * the store directory is `<control root>/<repoKey>` itself, so the roots are its siblings: they move
 * with ORCA_CONTROL_DIR and --control-state-dir, and they are created 0700 (an existing one keeps its mode).
 */
export function controlWorkspaceRoots(stateDir: string): WorkspaceRoots {
  return { runsRoot: privateDirectory(`${stateDir}.runs`), workspacesRoot: privateDirectory(`${stateDir}.workspaces`) };
}

export const sourceDirOf = (roots: WorkspaceRoots, runId: string): string => join(roots.runsRoot, runId);
export const workspacePathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, runId);
export const landingPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `landing-${runId}`);
/**
 * Change-sized runs spec 2026-11-19 §5.3 (P2): where a v2 run's debug or criteria-base check runs its commands -- a
 * detached worktree of the target at the attempt, a direct child of the workspaces root (Rule 17, spec §9).
 */
export const checkPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `check-${runId}`);
/** Multi-directory projects spec §7.1: one flat leaf per written directory beyond the primary (`assertOwnPath` unchanged). */
export const extraWorkspacePathOf = (roots: WorkspaceRoots, runId: string, key: string): string => join(roots.workspacesRoot, `${runId}.dir-${key}`);
export const extraLandingPathOf = (roots: WorkspaceRoots, runId: string, key: string): string => join(roots.workspacesRoot, `landing-${runId}.dir-${key}`);
export const conflictPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `conflict-${runId}`);
/** Ruling R2 (#241): the scratch worktree a landing's merged tree is checked in before the work branch moves. */
export const postMergeCheckPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `post-merge-${runId}`);
/**
 * Tester follow-up E §5: the scratch worktree a group's acceptance check runs in, at the group branch tip. F §5 (w5): one per
 * check (`check` is the runner's own counter), so an aborted check's late cleanup can never remove the next check's tree.
 */
export const groupAcceptancePathOf = (roots: WorkspaceRoots, groupId: string, check: number): string => join(roots.workspacesRoot, `group-acceptance-${groupId}.check-${check}`);
/** Whether a leaf of workspacesRoot is an acceptance scratch worktree of `groupId`: this naming, or round E's single path. */
export function isGroupAcceptancePathOf(name: string, groupId: string): boolean {
  const prefix = `group-acceptance-${groupId}`;
  return name === prefix || (name.startsWith(`${prefix}.check-`) && /^[0-9]+$/.test(name.slice(prefix.length + ".check-".length)));
}
/** Tester follow-up G §6.2 (#269): the scratch worktree one landing watch runs the group's checks in (one per watch, as acceptance). */
export const landingWatchPathOf = (roots: WorkspaceRoots, groupId: string, check: number): string => join(roots.workspacesRoot, `landing-watch-${groupId}.check-${check}`);
/** Whether a leaf of workspacesRoot is a landing-watch scratch worktree of `groupId`. */
export function isLandingWatchPathOf(name: string, groupId: string): boolean {
  const prefix = `landing-watch-${groupId}.check-`;
  return name.startsWith(prefix) && /^[0-9]+$/.test(name.slice(prefix.length));
}
export const reconcileRunsDirOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `reconcile-${runId}`);
/** Syncskill integration spec §10.6: the run's skill snapshot, the plugin dir ccloop is handed (runIds are `run-<uuid>`, so no collision). */
export const skillsPathOf = (roots: WorkspaceRoots, runId: string): string => join(roots.workspacesRoot, `skills-${runId}`);
/**
 * The run a leaf of workspacesRoot belongs to and goes with: its workspace, an extra directory's, its skill snapshot, or a
 * scratch tree one of its steps made (the names above, driverLanding.ts and acceptAttemptDriver.ts). Null for any other leaf.
 */
const SCRATCH = "(?:check|skills|landing|conflict|reconcile|post-merge|accept|accept-check|ledger)-";
const RUN_LEAF = new RegExp(`^(?:${SCRATCH})?(run-[A-Za-z0-9][A-Za-z0-9_-]*)(?:\\.dir-.+)?$`);
const RUN_SCRATCH = new RegExp(`^${SCRATCH}run-`);
export function runOfWorkspaceLeaf(name: string): string | null {
  return RUN_LEAF.exec(name)?.[1] ?? null;
}
/** Whether such a leaf is Orca's own scratch, which nobody works in. */
export const isRunScratchLeaf = (name: string): boolean => RUN_SCRATCH.test(name);
export const workBranchRef = (groupId: string): string => `refs/heads/orca/${groupId}`;
export const incomingRefOf = (runId: string): string => `refs/orca/incoming/${runId}`;

/** Only a direct child of `workspacesRoot` is the driver's to create or delete (spec §3.5). */
function assertOwnPath(roots: WorkspaceRoots, path: string): void {
  if (dirname(path) !== roots.workspacesRoot || !within(roots.workspacesRoot, path)) {
    throw new Error(`orca: refusing to touch ${path}, which is not a workspace this driver named`);
  }
}

export async function revParse(repo: string, rev: string): Promise<string> {
  return (await git(repo, [...QUIET_GIT, "rev-parse", "--verify", `${rev}^{commit}`])).trim();
}

/**
 * Tester #278: the group's work branch tip, or null when the branch does not exist. Told apart from a git failure by the
 * exit code alone (`--quiet`: 1 for a name that is not a commit, 128 for a repository git cannot read), never by message
 * text, which follows the person's locale. Any other failure throws, as `revParse`.
 */
export async function workBranchTip(repo: string, groupId: string): Promise<string | null> {
  try {
    return (await git(repo, [...QUIET_GIT, "rev-parse", "--verify", "--quiet", `${workBranchRef(groupId)}^{commit}`])).trim();
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

/**
 * spec §5.1: `orca/<groupId>` is created from the target repository's current HEAD commit and is never
 * checked out. Create-only (`update-ref <ref> <new> ""`), so a concurrent creator wins and this reads
 * whatever it created. Never deleted.
 */
export async function ensureWorkBranch(targetRepo: string, groupId: string, startPoint: string | null = null): Promise<string> {
  const ref = workBranchRef(groupId);
  try { return await revParse(targetRepo, ref); } catch { /* absent: create it below */ }
  // Kanban spec 2026-10-20 §9a.1: a group whose prerequisite is not delivered locally starts from that prerequisite's
  // branch (stacked); otherwise from the target's HEAD, as always.
  const head = await revParse(targetRepo, startPoint ?? "HEAD");
  try { await git(targetRepo, [...QUIET_GIT, "update-ref", ref, head, ""]); } catch { /* created concurrently */ }
  return revParse(targetRepo, ref);
}

/**
 * #670 spec R3.4 (and Slice A review B1): the repository is absent -- its path is ENOENT, the workspace's `.git` file
 * names a gitdir that is ENOENT too, and the nearest existing ancestor of the repository path is an ordinary directory on
 * the state directory's device. An unplugged volume removes `/Volumes/<X>` on macOS, leaving `/Volumes` (same device as
 * `/`) as the nearest ancestor: a mount-point parent (`/Volumes`, `/media`, `/mnt`, `/run/media` and their direct
 * children) or a mount point itself (its device differs from its parent's) is never evidence of absence -- unreadable.
 */
export interface AbsenceIo { missing(path: string): boolean; readGit(workspace: string): string | null; dev(path: string): number | null }
const MOUNT_PARENTS = new Set(["/Volumes", "/media", "/mnt", "/run/media"]);
const realAbsenceIo: AbsenceIo = {
  missing: (path) => { try { lstatSync(path); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; } },
  readGit: (workspace) => {
    try { return readFileSync(join(workspace, ".git"), "utf8"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }
  },
  dev: (path) => { try { return statSync(path).dev; } catch { return null; } },
};
export function repositoryAbsent(repo: string, workspace: string, stateDir: string, io: AbsenceIo = realAbsenceIo): boolean {
  if (!io.missing(repo)) return false;
  let text: string | null;
  try { text = io.readGit(workspace); } catch { return false; } // a .git directory (a clone) or unreadable
  let gitdir: string | null = null;
  if (text !== null && text !== "") {
    const match = /^gitdir:\s*(.+)$/m.exec(text);
    if (match === null) return false;
    gitdir = resolve(workspace, match[1]!.trim()); // relative under worktree.useRelativePaths
  }
  if (gitdir !== null && !io.missing(gitdir)) return false;
  let ancestor = dirname(repo);
  while (io.missing(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) return false;
    ancestor = parent;
  }
  if (MOUNT_PARENTS.has(ancestor) || MOUNT_PARENTS.has(dirname(ancestor))) return false;
  const dev = io.dev(ancestor), parentDev = io.dev(dirname(ancestor)), stateDev = io.dev(stateDir);
  if (dev === null || stateDev === null) return false;
  if (dirname(ancestor) !== ancestor && parentDev !== dev) return false; // the ancestor is itself a mount point
  return dev === stateDev;
}

/** A clone-mode workspace is its own repository (`.git` is a directory), so no repository ever registers it. */
export function holdsOwnRepository(path: string): boolean {
  try { return lstatSync(join(path, ".git")).isDirectory(); } catch { return false; }
}

/** The repository a worktree's `.git` file points into, by its text (the repository itself may be gone); null without one. */
function repositoryNamedBy(workspace: string): string | null {
  let text: string;
  try { text = readFileSync(join(workspace, ".git"), "utf8"); } catch { return null; }
  const gitdir = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
  return gitdir === undefined ? null : resolve(workspace, gitdir).replace(/\/worktrees\/[^/]+$/, "").replace(/\/\.git$/, "");
}

/**
 * The repository to clean `workspace` from. The registry is asked first (a project may have moved); one no longer registered
 * must not keep its runs from being cleaned, so the run's own record and then the workspace itself are asked. Null: nothing
 * names a repository, so what is left is a plain directory.
 */
export function repositoryToClean(registered: () => string, recorded: string | null | undefined, workspace: string): string | null {
  try { return registered(); } catch { return recorded ?? repositoryNamedBy(workspace); }
}

async function registeredWorktree(targetRepo: string, path: string): Promise<boolean> {
  const list = await git(targetRepo, [...QUIET_GIT, "worktree", "list", "--porcelain"]);
  return list.split("\n").some((line) => line === `worktree ${path}`);
}

/**
 * A path the driver named: a registered worktree goes through git, anything else is deleted from disk. A repository that is
 * really gone (or none: null) registers nothing; one that cannot be read right now throws, and the caller tries again.
 */
export async function removeOwnPath(targetRepo: string | null, roots: WorkspaceRoots, path: string): Promise<void> {
  assertOwnPath(roots, path);
  if (targetRepo !== null && !holdsOwnRepository(path) && await registeredWorktree(targetRepo, path).catch((error: unknown) => {
    if (repositoryAbsent(targetRepo, path, roots.workspacesRoot)) return false;
    throw error;
  })) await git(targetRepo, [...QUIET_GIT, "worktree", "remove", "--force", path]);
  await rm(path, { recursive: true, force: true });
}

/** A checkout rooted exactly at `path` whose HEAD is `base`; a parent repository answering for it does not count. */
async function checkedOutAt(path: string, base: string): Promise<boolean> {
  try {
    if ((await git(path, [...QUIET_GIT, "rev-parse", "--show-toplevel"])).trim() !== path) return false;
    return await revParse(path, "HEAD") === base;
  } catch { return false; }
}

/**
 * spec §3.2 / step A2: reuse a workspace already at `base`, otherwise delete this driver's own path and rebuild it.
 * Change-sized runs spec 2026-11-19 §5.1 (P0): the workspace is a git handle for ccloop, never a checkout -- ccloop only
 * reads objects and refs in it and cuts attempt worktrees from its HEAD. So nothing is checked out (it holds only
 * `.git`, with an empty index: nothing may run `status` in it), and a clone's HEAD is set to `base`, detached, with
 * `update-ref` (a clone's HEAD is the target's current branch, and ccloop cuts an attempt from HEAD). A clone left by a
 * crash between the two commands is rebuilt by the reuse check when its HEAD is not base; when the target's current branch
 * was at base, its HEAD (that branch, not detached) already resolves to base and it is reused as it is (P0 review M6) --
 * which is what ccloop needs, since it cuts an attempt from HEAD's commit.
 */
export async function ensureWorkspace(targetRepo: string, mode: WorkspaceMode, path: string, base: string, roots: WorkspaceRoots): Promise<void> {
  assertOwnPath(roots, path);
  if (existsSync(path)) {
    if (await checkedOutAt(path, base)) return;
    await removeOwnPath(targetRepo, roots, path);
  }
  if (mode === "worktree") {
    await git(targetRepo, [...QUIET_GIT, "worktree", "add", "--no-checkout", "--detach", path, base]);
    return;
  }
  await git(roots.workspacesRoot, [...QUIET_GIT, "clone", "--local", "--no-checkout", targetRepo, path]);
  await git(path, [...QUIET_GIT, "update-ref", "--no-deref", "HEAD", await revParse(path, base)]);
}

/**
 * spec §3.3: the attempt commit is made from the result repository ccloop materialised
 * (`<sourceDir>/repo`), never read from `refs/ccloop/run/attempts/<n>`. A dirty tree is committed on
 * top of its HEAD; a clean one is taken as it is.
 */
export async function commitAttempt(resultRepo: string): Promise<string> {
  const status = await git(resultRepo, [...QUIET_GIT, "status", "--porcelain", "--untracked-files=all"]);
  if (status.trim().length > 0) {
    await git(resultRepo, [...QUIET_GIT, "add", "-A"]);
    await git(resultRepo, [...QUIET_GIT, ...ORCA_IDENTITY, "commit", "--allow-empty", "-m", "orca: attempt result"]);
  }
  return revParse(resultRepo, "HEAD");
}

/**
 * spec §5.1: move `ref` to `next` only if it is still at `old`. False means someone moved it.
 * Final review I2 (controller ruling, 2026-09-25): false is answered only when the tip really is somewhere
 * else now. Any other refusal (a leftover `<ref>.lock`, a broken repository) throws with git's own words, so
 * the run is blocked by name instead of being retried every round with nothing recorded.
 */
export async function compareAndSwap(repo: string, ref: string, next: string, old: string): Promise<boolean> {
  try {
    await git(repo, [...QUIET_GIT, "update-ref", ref, next, old]);
    return true;
  } catch (error) {
    const current = await revParse(repo, ref).catch(() => null);
    if (current !== null && current !== old) return false;
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail = (typeof stderr === "string" && stderr.trim().length > 0 ? stderr : (error as Error).message).replace(/\s+/g, " ").trim();
    throw new Error(`cas-failed:${ref}: ${detail}`);
  }
}

/** Syncskill integration spec §10.6: `chmod -R a-w`, files and directories; a symbolic link is left as it is (chmod would follow it). */
export async function makeReadOnly(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) for (const entry of await readdir(path)) await makeReadOnly(join(path, entry));
  await chmod(path, stat.mode & 0o555);
}

/** `chmod -R u+w` (and u+x on directories, so they can be entered): undoes makeReadOnly for the owner. A missing path is fine. */
export async function restoreOwnerWrite(path: string): Promise<void> {
  let stat;
  try { stat = await lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (stat.isSymbolicLink()) return;
  await chmod(path, (stat.mode & 0o777) | (stat.isDirectory() ? 0o300 : 0o200));
  if (stat.isDirectory()) for (const entry of await readdir(path)) await restoreOwnerWrite(join(path, entry));
}

/**
 * Syncskill integration spec §10.6 (controller ruling, Task 6): the one way a run's skill snapshot is removed -- by A2
 * before it injects (a leftover is never reused) and by cleanupRunWorkspace. The snapshot is read-only, which a recursive
 * rm cannot empty, so the owner's write permission is restored first.
 */
export async function removeSkillsSnapshot(targetRepo: string | null, roots: WorkspaceRoots, runId: string): Promise<void> {
  const dir = skillsPathOf(roots, runId);
  assertOwnPath(roots, dir);
  await restoreOwnerWrite(dir);
  await removeOwnPath(targetRepo, roots, dir);
}

/**
 * spec §3.5: a settled run's own workspace, its skill snapshot and its incoming ref. `orca/<groupId>` is never touched.
 * Syncskill integration spec §10.6: the snapshot is keyed on the runId, never on the drive record's `skills`, so a run
 * whose A2 died or was blocked before recording it (restartRun) loses it too.
 */
export async function cleanupRunWorkspace(targetRepo: string | null, roots: WorkspaceRoots, runId: string, workspacePath: string): Promise<void> {
  if (basename(workspacePath) !== runId) throw new Error(`orca: refusing to clean ${workspacePath}, which is not named after ${runId}`);
  await removeOwnPath(targetRepo, roots, workspacePath);
  // Change-sized runs §5.3, §9 (P2 review): a v2 run's check worktree is removed after its verdict and remade on a restart;
  // one a run left behind (it left `accepted` while the check ran) goes here at the latest. A v1 run never has one, and the
  // existence test keeps its cleanup exactly as it was (no extra git call).
  const check = checkPathOf(roots, runId);
  if (existsSync(check)) await removeOwnPath(targetRepo, roots, check);
  await removeSkillsSnapshot(targetRepo, roots, runId);
  if (targetRepo !== null) await git(targetRepo, [...QUIET_GIT, "update-ref", "-d", incomingRefOf(runId)]).catch(() => undefined);
}

/**
 * Multi-directory projects spec §7.1: an extra directory's workspace and its incoming ref. The skill snapshot belongs to
 * the primary (skills inject there only), so it is not removed here.
 */
export async function cleanupExtraWorkspace(targetRepo: string, roots: WorkspaceRoots, runId: string, key: string): Promise<void> {
  const path = extraWorkspacePathOf(roots, runId, key);
  if (basename(path) !== `${runId}.dir-${key}`) throw new Error(`orca: refusing to clean ${path}, which is not named after ${runId}.dir-${key}`);
  await removeOwnPath(targetRepo, roots, path);
  await git(targetRepo, [...QUIET_GIT, "update-ref", "-d", incomingRefOf(runId)]).catch(() => undefined);
}
