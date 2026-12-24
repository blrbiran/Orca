import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, ORCA_IDENTITY } from "../../src/scheduler/gitExec.js";

/**
 * git creates a worktree's administrative files one by one, and every `git worktree` command first reads those of all the
 * others. One that meets another's half-written `commondir` dies with `failed to read …/commondir` before it changes
 * anything: a run was blocked at a landing because a check worktree was being added at that moment. One whose directory is
 * removed between that read and the resolving of what it says dies with `Invalid path`: a run's post-merge check was blocked
 * because its own landing worktree was being removed.
 */
describe("a git worktree command that meets a worktree being created or removed", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  async function halfWritten(): Promise<{ repo: string; finish: () => void }> {
    root = mkdtempSync(join(tmpdir(), "orca-wt-race-"));
    const repo = join(root, "repo");
    await git(root, ["init", "-q", repo]);
    await git(repo, [...ORCA_IDENTITY, "commit", "-q", "--allow-empty", "-m", "x"]);
    await git(repo, ["worktree", "add", "-q", "--detach", join(root, "one")]);
    const file = join(repo, ".git/worktrees/one/commondir");
    truncateSync(file);
    return { repo, finish: () => writeFileSync(file, "../..\n") };
  }

  it.each([["list", ["list", "--porcelain"]], ["add", ["add", "-q", "--detach", "../two"]]])("%s waits for the other to finish", async (_name, args) => {
    const { repo, finish } = await halfWritten();
    const timer = setTimeout(finish, 120);
    try { await git(repo, ["worktree", ...args]); } finally { clearTimeout(timer); }
    expect(await git(repo, ["worktree", "list", "--porcelain"])).toContain("/one");
  });

  it("add waits for a removal that is under way", async () => {
    const { repo, finish } = await halfWritten();
    // What git sees when the directory goes after its `commondir` was read: a path that resolves to nothing.
    writeFileSync(join(repo, ".git/worktrees/one/commondir"), "gone/../../..\n");
    const timer = setTimeout(finish, 120);
    // mutation: drop the `Invalid path` alternative -> rejected at once, red
    try { await git(repo, ["worktree", "add", "-q", "--detach", "../two"]); } finally { clearTimeout(timer); }
    expect(await git(repo, ["worktree", "list", "--porcelain"])).toContain("/two");
  });

  it("one that stays half-written is still an error, and another failure is not repeated", async () => {
    const { repo, finish } = await halfWritten();
    await expect(git(repo, ["worktree", "list", "--porcelain"])).rejects.toThrow("commondir");
    finish();
    const started = Date.now();
    await expect(git(repo, ["worktree", "remove", join(root, "none")])).rejects.toThrow("is not a working tree");
    expect(Date.now() - started).toBeLessThan(700);
  });
});
