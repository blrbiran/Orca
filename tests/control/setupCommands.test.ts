import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runSetup } from "../../src/control/debugRepro.js";
import { setupCommandsOf, unionSetup } from "../../src/control/setupUnion.js";

/**
 * Task setup spec 2026-11-04 §4.6: Orca's own check runs install a task's setup first. runSetup is what the criteria base
 * run and the reproduce-first check call; unionSetup is how several tasks' setup becomes one list (the integration check,
 * the conflict-resolution contracts). Every assertion reads a file the commands wrote or the value answered.
 */
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function repoDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "orca-setup-")));
  dirs.push(dir);
  await writeFile(join(dir, ".gitignore"), "*.txt\n");
  await writeFile(join(dir, "kept"), "kept\n");
  for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "base"]]) execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  return dir;
}

describe("runSetup (spec §4.6; spec 2026-12-24 checks decide S1, S2)", () => {
  it("runs every command in order in the directory, also after one that failed, and names the first that did", async () => {
    const dir = await repoDir();
    const log = join(dir, "log.txt");
    expect(await runSetup(dir, ["printf 'one\\n' >> log.txt", "printf 'two\\n' >> log.txt"], 10_000, { runId: "run-t" })).toEqual({ failed: null, ready: true });
    // Relative paths: the commands ran in `dir`, in the order given.
    expect(readFileSync(log, "utf8")).toBe("one\ntwo\n");
    expect(await runSetup(dir, ["printf 'three\\n' >> log.txt", "exit 4", "touch after.txt", "exit 5"], 10_000, { runId: "run-t" })).toEqual({ failed: "exit 4", ready: true });
    expect(readFileSync(log, "utf8")).toBe("one\ntwo\nthree\n");
    expect(existsSync(join(dir, "after.txt"))).toBe(true);
  });

  it("puts back what a command changed that Git can see, and keeps ignored files", async () => {
    const dir = await repoDir();
    expect(await runSetup(dir, ["echo x > kept; touch new; touch ignored.txt"], 10_000, { runId: "run-t" })).toEqual({ failed: null, ready: true });
    expect(readFileSync(join(dir, "kept"), "utf8")).toBe("kept\n");
    expect([existsSync(join(dir, "new")), existsSync(join(dir, "ignored.txt"))]).toEqual([false, true]);
  });

  it("a tree that cannot be put back is not ready for a check", async () => {
    const dir = await repoDir();
    expect(await runSetup(dir, ["git -c user.name=t -c user.email=t@t commit -qm moved --allow-empty"], 10_000, { runId: "run-t" })).toEqual({ failed: "(put the worktree back)", ready: false });
  });

  it("a command that outlives its bound is a failure, not a hang", async () => {
    expect(await runSetup(await repoDir(), ["sleep 5"], 200, { runId: "run-t" })).toEqual({ failed: "sleep 5", ready: true });
  });
});

describe("unionSetup (spec §4.6)", () => {
  it("is the tasks' setup in first-seen order, each command once; undefined when no task has any", () => {
    expect(unionSetup([["npm ci"], undefined, ["npm ci", "make gen"], ["make gen", "pip install -e ."]])).toEqual(["npm ci", "make gen", "pip install -e ."]);
    expect(unionSetup([undefined, [], undefined])).toBeUndefined();
    expect(unionSetup([])).toBeUndefined();
  });

  it("reads a contract's setup defensively", () => {
    expect(setupCommandsOf({ context: { setupCommands: ["npm ci", 3] } })).toEqual(["npm ci"]);
    expect(setupCommandsOf({ context: {} })).toBeUndefined();
    expect(setupCommandsOf(null)).toBeUndefined();
  });
});
