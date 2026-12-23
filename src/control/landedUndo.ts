/**
 * Landed-undo spec 2026-12-23 (#785): how a run's landed work is undone. One task is one commit named by its run trailer
 * (#720), so Orca knows this and no agent is asked. Every string here passes validateLine's executable check.
 */
import { flowGroupOf } from "../flow/groups.js";
import type { NoChangeProof } from "../ledger/schema.js";
import { dirWorkspaceOf } from "./dirGroup.js";
import type { FrozenDirWorkspace } from "./dirWorkspace.js";
import type { DriverRun } from "./driverCore.js";
import { revertLandingCommand, runTrailer } from "./landingMessage.js";
import { multiDirOf } from "./multiGroup.js";
import { readGroup } from "./queries.js";
import type { ControlStore } from "./store.js";

export interface LandedUndo { readonly how: string; readonly noChange?: NoChangeProof }

const inRepository = (groupId: string, runId: string): string =>
  `on the branch that holds this work (orca/${groupId}, or the branch it was delivered to): ${revertLandingCommand(groupId, runId)}`;

interface Folder { readonly name: string; readonly vaultId: string }
const folderAt = (frozen: FrozenDirWorkspace): Folder => ({ name: frozen.dir, vaultId: frozen.vaultId });

/** R1: a folder has no worktree to revert in; the task's change is taken from the vault and applied in reverse. */
const inFolder = (folder: Folder, groupId: string, runId: string): string =>
  `in the folder ${folder.name}: v="\${ORCA_VAULT_DIR:-$HOME/.orca/vault}/${folder.vaultId}.git"; `
  + `c=$(git --git-dir="$v" log -1 --format=%H --grep='^${runTrailer(runId)}$' orca/${groupId}); `
  + `git --git-dir="$v" diff --binary "$c" "$c^" -- . ':(exclude).decisions' | GIT_CEILING_DIRECTORIES="$(dirname "$(pwd -P)")" git apply`;

function folderOf(store: ControlStore, groupId: string, group: unknown): Folder | null {
  const flow = flowGroupOf(store, groupId, group);
  if (flow !== null && flow.workspaceKind === "dir" && flow.vaultId !== null) return { name: `of project ${flow.projectId}`, vaultId: flow.vaultId };
  const frozen = dirWorkspaceOf(group);
  return frozen === null ? null : folderAt(frozen);
}

/** The undo of what this run lands: every directory it wrote, each by its kind. */
export function landedUndoOf(store: ControlStore, run: DriverRun): LandedUndo {
  const { groupId, runId } = run;
  const group = readGroup(store, groupId);
  const multi = multiDirOf(group);
  if (multi === null) {
    const folder = folderOf(store, groupId, group);
    return { how: folder === null ? inRepository(groupId, runId) : inFolder(folder, groupId, runId) };
  }
  // A directory without an attempt got at most a ledger-only commit, which carries no run trailer.
  const written = new Set((run.drive?.dirs ?? []).filter((dir) => dir.attemptSha != null).map((dir) => dir.key));
  return {
    how: multi.dirs.filter((dir) => written.has(dir.key)).map((dir) => dir.dirWorkspace === undefined
      ? `in the repository ${dir.key}, ${inRepository(groupId, runId)}` : inFolder(folderAt(dir.dirWorkspace), groupId, runId)).join("\nand "),
  };
}

/** The undo of a run that changed no file: the controller's own proof when it measured one. */
export function unchangedUndoOf(run: DriverRun): LandedUndo {
  const drive = run.drive;
  if (drive?.noChange != null) return { how: "nothing to undo: the task changed no file", noChange: drive.noChange };
  return { how: `nothing to undo: the task changed no file (\`git diff --stat ${drive?.base} ${drive?.attemptSha}\` prints nothing)` };
}
