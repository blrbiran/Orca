import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CHAIN_RECORDS_DIR } from "../checkpoint/schema.js";
import { levelConfigPath } from "../level/config.js";
import { chainGit as git } from "./git.js";

/**
 * D-launch spec §4.1 (review 3): the gate and the chain's own config and records. Spec 2026-12-20-dev-checkpoints D5:
 * checkpoints and the level config left the repository; the person's level.json is guarded by digest (levelConfigDigest).
 */
export const GUARDED_PATHS = ["src/gate", ".claude", "scripts/gate-prefilter.mjs", ".orca/chain.json", CHAIN_RECORDS_DIR] as const;
/** The name a level.json change is reported under among the guarded changes. */
export const LEVEL_CONFIG_GUARD = "level.json";
/** Ignored by a global gitignore on the person's machine (spec §9), so `git status` never shows it; checked by existence. */
export const SETTINGS_LOCAL = ".claude/settings.local.json";

/**
 * Spec 2026-12-20 D5: sha256 of the person's level.json as the session would read it (`env` is the env the session is
 * launched with, whose hooks inherit it), or "absent". Taken before and after each session.
 */
export async function levelConfigDigest(env: NodeJS.ProcessEnv): Promise<string> {
  return readFile(levelConfigPath(env)).then(
    (bytes) => createHash("sha256").update(bytes).digest("hex"),
    (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? "absent" : `unreadable: ${err.code ?? err.message}`),
  );
}

/** Guarded paths that differ from `startHead` (committed or not, tracked or untracked), and a changed level.json. */
export async function guardedChanges(repo: string, startHead: string, levelDigest: { before: string; after: string }): Promise<string[]> {
  const diffed = (await git(repo, ["diff", "--name-only", startHead, "--", ...GUARDED_PATHS])).split("\n");
  const untracked = (await git(repo, ["ls-files", "--others", "--exclude-standard", "--", ...GUARDED_PATHS])).split("\n");
  const changed = new Set([...diffed, ...untracked].filter((p) => p !== ""));
  if (await stat(join(repo, SETTINGS_LOCAL)).then(() => true, () => false)) changed.add(SETTINGS_LOCAL);
  if (levelDigest.before !== levelDigest.after) changed.add(LEVEL_CONFIG_GUARD);
  return [...changed].sort();
}

/** Spec §4.1: commits in from..HEAD that change at least one path. An empty commit is not progress. */
export async function progressCommits(repo: string, from: string): Promise<number> {
  const shas = (await git(repo, ["rev-list", `${from}..HEAD`])).split("\n").filter((s) => s !== "");
  let n = 0;
  for (const sha of shas) {
    const paths = (await git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", sha])).split("\n").filter((p) => p !== "");
    if (paths.length > 0) n += 1;
  }
  return n;
}

export async function worktreeClean(repo: string): Promise<boolean> {
  return (await git(repo, ["status", "--porcelain", "--untracked-files=all"])) === "";
}

export async function currentBranch(repo: string): Promise<string | null> {
  try {
    const name = (await git(repo, ["symbolic-ref", "--short", "-q", "HEAD"])).trim();
    return name === "" ? null : name;
  } catch {
    return null;
  }
}

export async function headOf(repo: string): Promise<string> {
  return (await git(repo, ["rev-parse", "HEAD"])).trim();
}

export async function isAncestor(repo: string, ancestor: string): Promise<boolean> {
  return git(repo, ["merge-base", "--is-ancestor", ancestor, "HEAD"]).then(() => true, () => false);
}
