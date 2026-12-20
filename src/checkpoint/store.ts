import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { git } from "../scheduler/gitExec.js";

/**
 * Spec 2026-12-20-dev-checkpoints-outside-repo D1: checkpoints live in the repository's common git directory, never in
 * its history. Every worktree of one repository shares the directory, a clone has its own, nothing is pushed.
 */
export const STORE_SUBDIR = join("orca", "checkpoints");
/** D3: a checkpoint dated further ahead than this is not a candidate for "the newest" (a clock or a forged date). */
export const FUTURE_TOLERANCE_MS = 5 * 60_000;

export interface RepoPaths {
  /** The worktree's top level. */
  repo: string;
  /** `<common git dir>/orca/checkpoints`, absolute. */
  store: string;
}

/** One git call for both paths (review N4: the hook runs on every tool call). */
export async function repoPaths(start: string, runGit: typeof git): Promise<RepoPaths> {
  const [repo, common] = (await runGit(start, ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir"])).trim().split("\n");
  return { repo, store: join(common, STORE_SUBDIR) };
}

export const checkpointFileName = (runId: string): string => `${runId}.json`;

/** 0700 directories when created (an existing one keeps its mode, Rule 17), 0600 file through a temporary name in the same directory, so no reader sees a torn file. */
export async function writeCheckpointFile(store: string, runId: string, text: string): Promise<string> {
  await mkdir(store, { recursive: true, mode: 0o700 });
  const path = join(store, checkpointFileName(runId));
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return path;
}
