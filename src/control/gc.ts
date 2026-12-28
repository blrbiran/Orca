import { createRequire } from "node:module";
import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isTerminalRunState } from "./budget.js";
import { archivedMarkOf } from "./archivedMark.js";
import { directorySize, runDirectories, type RunDirectory } from "./diskUsage.js";
import { driverWork, extrasPinned } from "./driverScope.js";
import { holdsOwnRepository, isRunScratchLeaf, QUIET_GIT, repositoryAbsent, restoreOwnerWrite, runOfWorkspaceLeaf } from "./workspace.js";
import { git } from "../scheduler/gitExec.js";

/**
 * Issue #366, the retention/GC half. `orca gc` reclaims the two per-run trees -- `<stateDir>.runs/<runId>` (ccloop's
 * materialised result repository) and `<stateDir>.workspaces/<runId>` (Orca's own git handle) -- and nothing else: the
 * control store, `staging`, `artifacts`, the service lock and every path outside those roots are out of scope by
 * construction (only direct children named after a run are ever considered: diskUsage.ts, `runOfWorkspaceLeaf`).
 * Tester #468: `artifacts` stays out of THIS pass. `orca gc --include-artifacts` is a separate pass with its own guards
 * (artifactReclaim.ts): its dry run plans here, read-only, and only the panel deletes.
 *
 * A run is eligible only when every guard below holds. Any doubt skips it and says why:
 *  - its group carries a terminal mark (`archived`, or the `closed` kind of the same mark, archivedMark.ts);
 *  - its own state is terminal (`isTerminalRunState`: settled, settled-*, failed-before-provider) -- `landed` and the
 *    driver's working states are not, and an active run never is (`active=1`);
 *  - the driver has nothing left to do for it (`driverWork`, the driver's own predicate): a cleanup or publish retry may
 *    still read what is on disk;
 *  - it is older than `olderThanDays`, unless it is among the `keepLast` newest runs in scope.
 *
 * A workspace is a git worktree of a registered target. It is removed by `git worktree remove` WITHOUT `--force`: git
 * refuses a dirty worktree, and that refusal is reported as a skip, never overridden. Git's own metadata is therefore
 * cleaned too, not just the directory. Orca's own handle holds only a `.git` file (`worktree add --no-checkout`), which git
 * calls dirty; it is removed by hand and unregistered the same unforced way (spec 2026-12-26-gc-driver-scope-design.md R3).
 * A workspace nothing registers is a plain directory and is removed if eligible.
 */

/** A refusal `orca gc` makes here (the CLI turns it into its one-line error); `code` is stable for scripts. */
export class GcRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "GcRefusal"; }
}

export interface GcOptions {
  /** The control state directory (holds `control.sqlite`); the two roots are its siblings. */
  stateDir: string;
  /** False (the default) reports only. */
  apply?: boolean;
  /** Default 30: a run touched at or after `now - days` is kept. */
  olderThanDays?: number;
  /** Keep the newest N runs in scope whatever their age (0: none). */
  keepLast?: number;
  /** Only runs of this group are considered. */
  groupId?: string;
  /** #670 orphan GC: only runs of these groups are considered (the groups one orphan reclaim deletes). */
  groupIds?: ReadonlySet<string>;
  /** #670 spec R2.6: the caller already applied the age (orphan GC's group predicate); no second floor from mtimes. */
  noAgeFloor?: boolean;
  /** The clock, ms since the epoch (tests). */
  now?: number;
  /** A group's repoId → its registered path, for runs that recorded no `drive.targetRepo` (the projects file). */
  repoResolver?: (repoId: string) => string | null;
  /** Explicit orphan reclaim binds the completed discovery before anything is removed. */
  authorize?: (items: readonly GcItem[], registrations: readonly GcWorktreeEntry[]) => void;
  mayRemove?: (item: GcItem | GcWorktreeEntry, afterRemoval?: true) => boolean;
  /** Preserve an incomplete size observation for the automatic work envelope. */
  measureVolume?: boolean;
  /** Do not issue another file effect after a known refusal in an automatic orphan batch. */
  stopOnRefusal?: boolean;
}

/** `unarchived`: a task's result copy that no complete archive holds, so this is the only copy (marked, never held). */
export interface GcItem { runId: string; kind: "runs" | "workspaces"; path: string; bytes: number; worktree: boolean; unarchived?: boolean; sizeTruncated?: boolean }
/**
 * Tester #466 (narrowed, human-approved): a git worktree registration in a target repository whose path lies under
 * `<stateDir>.runs` -- ccloop's attempt worktrees (`run-*` / run / worktrees / attempt-*). `orphan`: its run directory was
 * already gone before this gc (an earlier gc, or anything else, deleted it without unregistering). A run's own workspace
 * under `<stateDir>.workspaces` that is gone but still registered is an orphan too.
 */
export interface GcWorktreeEntry { runId: string; repo: string; path: string; orphan: boolean }
export interface GcSkip { runId: string; groupId?: string; path: string | null; reason: string; detail?: string }
/** One line of the skip summary: how many runs a guard held back, and across how many groups. */
export interface GcSkipReason { reason: string; count: number; groups: number }
export interface GcResult {
  dryRun: boolean;
  planned: GcItem[];
  removed: GcItem[];
  skipped: GcSkip[];
  /**
   * Tester #366 follow-up: the same `skipped` rows grouped by reason, so the CLI can say what is holding the backlog
   * back and which action clears it. Derived here (not in the formatter) so `--json` carries it too.
   */
  skippedByReason: GcSkipReason[];
  /** Bytes freed by `removed` (with --apply), or that the plan would free (dry run). */
  bytes: number;
  /** Tester #466: the registrations under `<stateDir>.runs` this gc unregisters (dry run: would unregister). */
  unregisterPlanned: GcWorktreeEntry[];
  /** Tester #466: those it did unregister (`git worktree remove` without --force, on a path that no longer exists). */
  unregistered: GcWorktreeEntry[];
}

export interface RunRow { groupId: string; active: boolean; body: Record<string, unknown> }
export interface GroupRow { body: Record<string, unknown> }

const DAY_MS = 86_400_000;

function readTables(dbPath: string): { runs: Map<string, RunRow>; groups: Map<string, GroupRow>; archived: Set<string> } {
  if (!existsSync(dbPath)) throw new GcRefusal("control-store-missing", `no control store at ${dbPath}; is the panel installed?`);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let db;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (error) { throw new GcRefusal("control-store-unreadable", `${dbPath}: ${(error as Error).message}`); }
  try {
    // The panel may be writing; a reader waits rather than failing on a transient lock (store.ts's own busy timeout).
    db.exec("PRAGMA busy_timeout=5000");
    const runs = new Map<string, RunRow>();
    for (const row of db.prepare("SELECT id, group_id, active, body FROM runs").all() as Array<{ id: string; group_id: string; active: number; body: string }>) {
      runs.set(String(row.id), { groupId: String(row.group_id), active: Number(row.active) === 1, body: parseBody(row.body) });
    }
    const groups = new Map<string, GroupRow>();
    for (const row of db.prepare("SELECT id, body FROM groups").all() as Array<{ id: string; body: string }>) {
      groups.set(String(row.id), { body: parseBody(row.body) });
    }
    // As cleanup.ts `latestArchiveComplete`: the newest archive row decides.
    const archived = new Set<string>();
    for (const row of db.prepare("SELECT json_extract(body,'$.runId') AS run, json_array_length(body,'$.missing') AS missing, json_type(body,'$.snapshot') AS snapshot FROM outbox WHERE kind='archive' AND json_valid(body) ORDER BY rowid").all() as Array<{ run: string; missing: number | null; snapshot: string | null }>) {
      if (row.missing === 0 && row.snapshot !== null && row.snapshot !== "null") archived.add(String(row.run)); else archived.delete(String(row.run));
    }
    return { runs, groups, archived };
  } catch (error) {
    if (error instanceof GcRefusal) throw error;
    throw new GcRefusal("control-store-unreadable", `${dbPath}: ${(error as Error).message}`);
  } finally { db.close(); }
}

function parseBody(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(text)) as unknown;
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

/** The group's terminal mark, or why it cannot be read (archivedMarkOf throws on a mark that does not parse). */
export function groupIsTerminal(group: GroupRow | undefined): "yes" | "no" | "invalid" {
  if (group === undefined) return "no";
  try { return archivedMarkOf(group.body) === null ? "no" : "yes"; }
  catch { return "invalid"; }
}

/** `groupRepoIdOf` (usageLedger.ts) without its module: plan, then requirement, then the project key. */
function groupRepoId(body: Record<string, unknown>): string | null {
  const pick = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  return pick((body.plan as { repoId?: unknown } | undefined)?.repoId)
    ?? pick((body.requirement as { repoId?: unknown } | undefined)?.repoId)
    ?? pick(body.projectKey);
}

/** The repositories a run's workspace could be a worktree of: what the driver recorded, then the group's registration. */
function repoCandidates(run: RunRow, group: GroupRow | undefined, resolve: ((repoId: string) => string | null) | undefined): string[] {
  const paths: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.length > 0 && !paths.includes(value)) paths.push(value);
  };
  const drive = run.body.drive as { targetRepo?: unknown; dirs?: unknown } | undefined;
  add(drive?.targetRepo);
  if (Array.isArray(drive?.dirs)) for (const dir of drive.dirs) add((dir as { targetRepo?: unknown } | undefined)?.targetRepo);
  const repoId = group === undefined ? null : groupRepoId(group.body);
  if (repoId !== null && resolve !== undefined) add(resolve(repoId));
  return paths;
}

const canon = async (path: string): Promise<string | null> => { try { return await realpath(path); } catch { return null; } };

/** Whether `path` is a worktree git has registered under `repo` (its porcelain list names it). */
async function registeredWorktree(repo: string, path: string, canonicalPath: string | null): Promise<boolean> {
  const list = await git(repo, [...QUIET_GIT, "worktree", "list", "--porcelain"]);
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const listed = line.slice("worktree ".length);
    if (listed === path) return true;
    if (canonicalPath !== null && await canon(listed) === canonicalPath) return true;
  }
  return false;
}

/** The repository a worktree's `.git` file points into (`--git-common-dir`), for a run that recorded no target. */
async function commonDirRepo(workspacePath: string): Promise<string | null> {
  try {
    const common = (await git(workspacePath, [...QUIET_GIT, "rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
    if (common.endsWith("/.git") || common.endsWith("\\.git")) return common.slice(0, -"/.git".length);
    // A bare repository is its own common dir; a plain clone's is <clone>/.git, handled above.
    return common.length > 0 ? common : null;
  } catch { return null; }
}

interface Plan { item: GcItem; worktreeRepo: string | null; scratch: boolean }

/** `path` canonicalised through its longest existing ancestor, so a registration whose directory is gone still compares. */
async function canonLoose(path: string): Promise<string> {
  const tail: string[] = [];
  let head = path;
  for (;;) {
    const real = await canon(head);
    if (real !== null) return tail.length === 0 ? real : join(real, ...tail.reverse());
    const parent = dirname(head);
    if (parent === head) return path;
    tail.push(head.slice(parent.length).replace(/^[\\/]/, ""));
    head = parent;
  }
}

/**
 * Tester #466: every worktree `repo` registers whose path lies under one of gc's roots, with the run it belongs to. Only
 * such entries are ever touched: a user's own worktrees (stale or not) are never listed here, and `git worktree prune`
 * -- which would drop every stale entry of the repository -- is never run.
 */
async function registrationsUnder(repo: string, runsRoot: string, workspacesRoot: string): Promise<Array<{ path: string; runId: string; workspace: boolean }>> {
  const list = await git(repo, [...QUIET_GIT, "worktree", "list", "--porcelain"]);
  const found: Array<{ path: string; runId: string; workspace: boolean }> = [];
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const listed = line.slice("worktree ".length);
    const canonical = await canonLoose(listed);
    if (dirname(canonical) === workspacesRoot) {
      const owner = runOfWorkspaceLeaf(basename(canonical));
      if (owner !== null) found.push({ path: listed, runId: owner, workspace: true });
      continue;
    }
    if (!canonical.startsWith(`${runsRoot}/`)) continue;
    const runId = canonical.slice(runsRoot.length + 1).split("/")[0]!;
    if (runId.startsWith("run-")) found.push({ path: listed, runId, workspace: false });
  }
  return found;
}

/** The reason git gave for refusing to remove a worktree, classified (a dirty tree is named, never forced). */
function worktreeRefusal(error: unknown): { reason: string; detail: string } {
  const stderr = (error as { stderr?: unknown }).stderr;
  const text = typeof stderr === "string" && stderr.trim().length > 0 ? stderr : (error as Error).message;
  const detail = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return { reason: /modified or untracked|contains modified|is dirty/i.test(text) ? "worktree-dirty" : "worktree-remove-failed", detail };
}

/** Whether `path` holds nothing but a worktree's `.git` file: Orca's own handle, with no work in it. */
async function isEmptyHandle(path: string): Promise<boolean> {
  const entries = await readdir(path);
  return entries.length === 1 && entries[0] === ".git" && (await lstat(join(path, ".git"))).isFile();
}

/** Removes one planned directory; a refusal is thrown, and nothing is ever forced. */
async function removePlanned({ item, worktreeRepo, scratch }: Plan, mayStart: (afterRemoval?: true) => boolean): Promise<boolean> {
  if (scratch) {
    if (!mayStart()) return false;
    await restoreOwnerWrite(item.path);
  }
  if (worktreeRepo === null) {
    if (!mayStart()) return false;
    await rm(item.path, { recursive: true, force: true });
    return true;
  }
  // What Orca made and nobody works in goes first; git then unregisters a path that is gone. The handle is taken apart by
  // name, not recursively, so a file that appears meanwhile survives. A crash in between leaves an orphan registration.
  const dotGit = join(item.path, ".git");
  const handle = !scratch && await isEmptyHandle(item.path) ? await readFile(dotGit) : null;
  if (!mayStart()) return false;
  const restoreHandle = async () => {
    // The handle may be all that names its repository. Never write into a path recreated by a different owner.
    if (handle !== null) await mkdir(item.path).then(() => writeFile(dotGit, handle, { flag: "wx" })).catch(() => {});
  };
  if (scratch) await rm(item.path, { recursive: true, force: true });
  else if (handle !== null) { await unlink(dotGit); await rmdir(item.path); }
  // Unregistering is a new effect after the await. In particular, never submit an old registration's path if it came back.
  if ((scratch || handle !== null) && !mayStart(true)) { await restoreHandle(); return false; }
  // No --force: a dirty worktree's refusal is git's own, and is the caller's skip (the workspace is kept).
  try { await git(worktreeRepo, [...QUIET_GIT, "worktree", "remove", item.path]); }
  catch (error) { await restoreHandle(); throw error; }
  return true;
}

/** Only a direct child of a root is ever removed, in the same shape workspace.ts's assertOwnPath enforces for the driver. */
function assertDirectChild(root: string, path: string): void {
  if (dirname(path) !== root) throw new GcRefusal("gc-path-unsafe", `refusing to touch ${path}, which is not a direct child of ${root}`);
}

interface Candidate {
  runId: string;
  run: RunRow;
  group: GroupRow | undefined;
  runsDir: RunDirectory | undefined;
  /** Its workspace and every other leaf of the workspaces root that names it (spec 2026-12-26 R7). */
  workspaceDirs: RunDirectory[];
  touchedAt: number;
  /** Set by the run-level guards (before keep-last and age); both directories are then skipped. */
  skip: { reason: string; detail?: string } | undefined;
}

export function basicSkip(run: RunRow, group: GroupRow | undefined): { reason: string; detail?: string } | undefined {
  if (run.active) return { reason: "run-active" };
  const terminal = groupIsTerminal(group);
  if (terminal === "no") return { reason: group === undefined ? "group-not-found" : "group-not-archived" };
  if (terminal === "invalid") return { reason: "group-archived-invalid" };
  const state = typeof run.body.state === "string" ? run.body.state : "unknown";
  if (!isTerminalRunState(state)) return { reason: `run-not-terminal:${state}` };
  const work = driverWork(run.body);
  if (work === null) return undefined;
  const error = (run.body.drive as { cleanupError?: unknown } | null | undefined)?.cleanupError;
  return { reason: `${work}-pending`, ...(work === "cleanup" && typeof error === "string" ? { detail: error.slice(0, 300) } : {}) };
}

export async function gcControl(options: GcOptions): Promise<GcResult> {
  let stateDir: string;
  try { stateDir = realpathSync(options.stateDir); }
  catch (error) { throw new GcRefusal("control-state-dir-missing", `${options.stateDir}: ${(error as Error).message}`); }
  const now = options.now ?? Date.now();
  const olderThanDays = options.olderThanDays ?? 30;
  const keepLast = Math.max(0, options.keepLast ?? 0);
  const runsRoot = `${stateDir}.runs`;
  const workspacesRoot = `${stateDir}.workspaces`;
  const { runs, groups, archived } = readTables(join(stateDir, "control.sqlite"));
  // Tester #735: a misspelt --group answered "0 planned" with rc 0; a group gc has no row for is refused by name.
  if (options.groupId !== undefined && !groups.has(options.groupId)) throw new GcRefusal("group-not-found", options.groupId);

  // Only direct children named after a run, from the two roots; every other leaf is left alone silently.
  const byName = new Map<string, RunDirectory>();
  const workspacesOf = new Map<string, RunDirectory[]>();
  for (const dir of await runDirectories(runsRoot)) byName.set(dir.name, dir);
  for (const dir of await runDirectories(workspacesRoot, runOfWorkspaceLeaf)) {
    const owner = runOfWorkspaceLeaf(dir.name)!;
    workspacesOf.set(owner, [...(workspacesOf.get(owner) ?? []), dir]);
  }
  const names = [...new Set([...byName.keys(), ...workspacesOf.keys()])].sort();

  const candidates: Candidate[] = [];
  for (const runId of names) {
    const run = runs.get(runId), runsDir = byName.get(runId), workspaceDirs = workspacesOf.get(runId) ?? [];
    if (run === undefined) {
      // Tester #735: a directory with no run row belongs to no group, so a --group scope does not list it.
      if (options.groupId !== undefined || options.groupIds !== undefined) continue;
      candidates.push({ runId, run: { groupId: "", active: false, body: {} }, group: undefined, runsDir, workspaceDirs, touchedAt: touchOf([runsDir, ...workspaceDirs], undefined), skip: { reason: "run-not-found" } });
      continue;
    }
    if (options.groupId !== undefined && run.groupId !== options.groupId) continue;
    if (options.groupIds !== undefined && !options.groupIds.has(run.groupId)) continue;
    const group = groups.get(run.groupId);
    const touchedAt = touchOf([runsDir, ...workspaceDirs], run.body);
    candidates.push({ runId, run, group, runsDir, workspaceDirs, touchedAt, skip: basicSkip(run, group) });
  }

  // --keep-last protects the newest N eligible runs whatever their age; age then applies to the rest.
  const eligible = candidates.filter((candidate) => candidate.skip === undefined);
  const kept = new Set(eligible.slice().sort((a, b) => b.touchedAt - a.touchedAt || a.runId.localeCompare(b.runId)).slice(0, keepLast).map((candidate) => candidate.runId));
  const cutoff = now - olderThanDays * DAY_MS;

  const planned: Plan[] = [];
  const skipped: GcSkip[] = [];
  const groupIdOf = (runId: string): { groupId?: string } => {
    const groupId = runs.get(runId)?.groupId;
    return groupId === undefined || groupId === "" ? {} : { groupId };
  };
  for (const candidate of candidates) {
    if (candidate.skip !== undefined) { skipped.push({ runId: candidate.runId, path: null, ...groupIdOf(candidate.runId), ...candidate.skip }); continue; }
    if (kept.has(candidate.runId)) { skipped.push({ runId: candidate.runId, path: null, ...groupIdOf(candidate.runId), reason: "keep-last" }); continue; }
    if (options.noAgeFloor !== true && candidate.touchedAt >= cutoff) {
      skipped.push({ runId: candidate.runId, path: null, ...groupIdOf(candidate.runId), reason: "too-recent", detail: new Date(candidate.touchedAt).toISOString() });
      continue;
    }
    if (candidate.runsDir !== undefined) {
      assertDirectChild(runsRoot, candidate.runsDir.path);
      const size = await directorySize(candidate.runsDir.path, undefined, { reclaim: true, requireComplete: options.measureVolume });
      // A complete archive holds the primary result; an extra's is held only by a pin in its own target.
      const holds = (copy: string): boolean => existsSync(join(candidate.runsDir!.path, copy));
      const unarchived = candidate.run.body.phase === "work"
        && ((holds("repo") && !archived.has(candidate.runId)) || (holds("repos") && !extrasPinned(candidate.run.body.drive as Parameters<typeof extrasPinned>[0])));
      planned.push({ item: { runId: candidate.runId, kind: "runs", path: candidate.runsDir.path, bytes: size.bytes, worktree: false, ...(options.measureVolume && size.truncated ? { sizeTruncated: true } : {}), ...(unarchived ? { unarchived } : {}) }, worktreeRepo: null, scratch: false });
    }
    for (const dir of candidate.workspaceDirs) {
      assertDirectChild(workspacesRoot, dir.path);
      const size = await directorySize(dir.path, undefined, { reclaim: true, requireComplete: options.measureVolume });
      const item: GcItem = { runId: candidate.runId, kind: "workspaces", path: dir.path, bytes: size.bytes, worktree: false, ...(options.measureVolume && size.truncated ? { sizeTruncated: true } : {}) };
      const scratch = isRunScratchLeaf(dir.name);
      // A clone answers for itself; no repository registers it.
      if (holdsOwnRepository(dir.path)) { planned.push({ item, worktreeRepo: null, scratch }); continue; }
      // Registration decides the removal command, so it is resolved in both modes: dry-run then names what apply would do.
      const candidatePaths = repoCandidates(candidate.run, candidate.group, options.repoResolver);
      const derived = await commonDirRepo(dir.path);
      if (derived !== null && !candidatePaths.includes(derived)) candidatePaths.push(derived);
      const self = await canon(dir.path);
      let registered: string | null = null;
      const unreadable: string[] = [];
      for (const repo of candidatePaths) {
        try { if (await registeredWorktree(repo, dir.path, self)) { registered = repo; break; } }
        catch { unreadable.push(repo); }
      }
      // A repository that is really gone holds no registration: what is left is a plain directory (#813).
      if (registered !== null) planned.push({ item: { ...item, worktree: true }, worktreeRepo: registered, scratch });
      else if (unreadable.every((repo) => repositoryAbsent(repo, dir.path, stateDir))) planned.push({ item, worktreeRepo: null, scratch });
      else skipped.push({ runId: candidate.runId, path: dir.path, ...groupIdOf(candidate.runId), reason: "repository-unreadable", detail: unreadable.join(", ") });
    }
  }

  // Tester #466 (narrowed): ccloop's attempt worktrees live inside a run's `runs` directory and are registered in the
  // target repository; deleting the directory alone left each registration behind as `prunable`. The registrations
  // under a runs directory this gc removes are unregistered after it, and those whose run directory is already gone
  // (orphans) are swept, a run's own workspace included (a crash between its removal and git's). Only registrations under
  // gc's two roots are read; the repositories are those any run in scope names (repoCandidates).
  const plannedRuns = new Set(planned.filter((plan) => plan.item.kind === "runs").map((plan) => plan.item.runId));
  const repos: string[] = [];
  for (const run of runs.values()) {
    if (options.groupId !== undefined && run.groupId !== options.groupId) continue;
    if (options.groupIds !== undefined && !options.groupIds.has(run.groupId)) continue;
    for (const repo of repoCandidates(run, groups.get(run.groupId), options.repoResolver)) if (!repos.includes(repo)) repos.push(repo);
  }
  const unregisterPlanned: GcWorktreeEntry[] = [];
  for (const repo of repos) {
    if (!existsSync(repo)) continue; // a removed project registers nothing any more
    let entries: Awaited<ReturnType<typeof registrationsUnder>>;
    try { entries = await registrationsUnder(repo, runsRoot, workspacesRoot); }
    catch (error) { skipped.push({ runId: "(worktree sweep)", path: repo, reason: "repository-unreadable", detail: (error as Error).message.slice(0, 300) }); continue; }
    for (const entry of entries) {
      if (unregisterPlanned.some((planned) => planned.path === entry.path)) continue;
      const run = runs.get(entry.runId);
      if (entry.workspace) {
        // One still on disk goes with its run above. A run the driver may still rebuild is not touched.
        if (existsSync(entry.path) || run === undefined || basicSkip(run, groups.get(run.groupId)) !== undefined) continue;
      } else if (plannedRuns.has(entry.runId)) { unregisterPlanned.push({ runId: entry.runId, repo, path: entry.path, orphan: false }); continue; }
      // An orphan: its run directory is gone (one still on disk is a run gc has not reclaimed; its worktree is live).
      else if (byName.has(entry.runId) || existsSync(entry.path)) continue;
      const owner = run?.groupId;
      if (options.groupId !== undefined && owner !== options.groupId) continue;
      if (options.groupIds !== undefined && (owner === undefined || !options.groupIds.has(owner))) continue;
      unregisterPlanned.push({ runId: entry.runId, repo, path: entry.path, orphan: true });
    }
  }

  const apply = options.apply === true;
  const removed: GcItem[] = [];
  const unregistered: GcWorktreeEntry[] = [];
  if (apply) {
    options.authorize?.(planned.map(({ item }) => item), unregisterPlanned);
    const keptNow = (item: GcItem | GcWorktreeEntry, afterRemoval?: true): boolean => {
      if (!(afterRemoval && existsSync(item.path)) && options.mayRemove?.(item, afterRemoval) !== false) return false;
      skipped.push({ runId: item.runId, path: item.path, ...groupIdOf(item.runId), reason: "changed-since-plan" });
      return true;
    };
    for (const plan of planned) {
      if (options.stopOnRefusal && skipped.length > 0) break;
      try {
        if (await removePlanned(plan, afterRemoval => !keptNow(plan.item, afterRemoval))) removed.push(plan.item);
      } catch (error) {
        if (plan.worktreeRepo !== null) skipped.push({ runId: plan.item.runId, path: plan.item.path, ...groupIdOf(plan.item.runId), ...worktreeRefusal(error) });
        else skipped.push({ runId: plan.item.runId, path: plan.item.path, ...groupIdOf(plan.item.runId), reason: "remove-failed", detail: (error as Error).message });
      }
    }
    const removedRuns = new Set(removed.filter((item) => item.kind === "runs").map((item) => item.runId));
    for (const entry of unregisterPlanned) {
      if (options.stopOnRefusal && skipped.length > 0) break;
      // A runs directory that was not removed keeps its worktrees registered (they are still on disk).
      if (!entry.orphan && !removedRuns.has(entry.runId)) continue;
      if (keptNow(entry)) continue;
      // Without --force, `git worktree remove` deletes a worktree that still exists; only a missing one is unregistered.
      if (existsSync(entry.path)) { skipped.push({ runId: entry.runId, path: entry.path, ...groupIdOf(entry.runId), reason: "worktree-still-present" }); continue; }
      try {
        await git(entry.repo, [...QUIET_GIT, "worktree", "remove", entry.path]);
        unregistered.push(entry);
      } catch (error) {
        skipped.push({ runId: entry.runId, path: entry.path, ...groupIdOf(entry.runId), reason: "worktree-unregister-failed", detail: worktreeRefusal(error).detail });
      }
    }
  }

  const bytes = (apply ? removed : planned.map((plan) => plan.item)).reduce((sum, item) => sum + item.bytes, 0);
  return { dryRun: !apply, planned: planned.map((plan) => plan.item), removed, skipped, skippedByReason: summarizeSkips(skipped), bytes, unregisterPlanned, unregistered };
}

/** `skipped` grouped by reason, most frequent first (ties by reason) — the text output's summary and `--json`'s field. */
function summarizeSkips(skipped: readonly GcSkip[]): GcSkipReason[] {
  const reasons = new Map<string, { count: number; groups: Set<string> }>();
  for (const skip of skipped) {
    const entry = reasons.get(skip.reason) ?? { count: 0, groups: new Set<string>() };
    entry.count += 1;
    if (skip.groupId !== undefined && skip.groupId !== "") entry.groups.add(skip.groupId);
    reasons.set(skip.reason, entry);
  }
  return [...reasons.entries()]
    .map(([reason, entry]) => ({ reason, count: entry.count, groups: entry.groups.size }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

/** When the run last moved: its `endedAt` (stamped on entering a terminal state), else the directory's own mtime. */
function touchOf(dirs: ReadonlyArray<RunDirectory | undefined>, body: Record<string, unknown> | undefined): number {
  let touched = 0;
  if (body !== undefined && typeof body.endedAt === "number" && Number.isFinite(body.endedAt)) touched = body.endedAt;
  for (const dir of dirs) if (dir !== undefined) touched = Math.max(touched, dir.mtimeMs);
  return touched;
}