import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DriverCrash } from "../../src/control/driverCore.js";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// #720, squash landing spec (2026-12-19, rev 1 §9 + rev 2): a task lands on orca/<group> as ONE commit -- one parent, its
// run named by an `Orca-Run` trailer, its attempt by `Orca-Attempt` and kept under refs/orca/runs/<runId>.
const LANDED = ["landed", "settled"];
const decision = {
  question: "q", chose: "c", alternatives: [{ option: "o", why_not: "w" }], because: "b",
  undo: { how: `git revert --no-edit ${"b".repeat(40)}`, cost: "c", blast_radius: "r" }, scope: "task", kind: "interface",
};
const parentsOf = (repo: string, commit: string): string[] => git(repo, "rev-list", "--parents", "-n", "1", commit).split(" ").slice(1);
const crashAfterSwap = (t: Awaited<ReturnType<typeof driverHarness>>) =>
  createExecutionDriver({ ...t.deps, crash: (point) => { if (point === "D-after-cas") throw new DriverCrash(point); } });

describe("#720: one commit per task on orca/<group>", { timeout: loadScaledMs(60_000) }, () => {
  it("T1: three tasks leave three commits titled <taskId>: <goal>, no merge and no attempt commit", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }]); try {
      const base = git(t.repo, "rev-parse", "HEAD"); // orca/g is made from HEAD at the first claim
      const ids = [await t.claim(), await t.claim(), await t.claim()];
      await t.until(t.driver(), () => ids.every((id) => LANDED.includes(t.body(id).state)), 200);
      // mutation: produce with `git commit` (a merge) again -> the attempt's bare "ship" subjects and three merges appear, red
      expect(git(t.repo, "log", "--format=%s", `${base}..refs/heads/orca/g`).split("\n").sort()).toEqual(["a: ship", "b: ship", "c: ship"]);
      expect(git(t.repo, "rev-list", "--min-parents=2", `${base}..refs/heads/orca/g`)).toBe("");
      for (const id of ids) {
        const drive = t.body(id).drive;
        expect(git(t.repo, "log", "-1", "--format=%b", drive.landedCommit)).toContain(`Orca-Run: ${id}\nOrca-Attempt: ${drive.attemptSha}`);
      }
    } finally { await t.h.dispose(); }
  });

  it("T3/T4: a task is undone by a plain revert, and `git show` of its landing is its change", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
      const landed = t.body(runId).drive.landedCommit;
      // mutation (both): produce with `git commit` (a merge) again -> `git show` lists nothing (--cc of a clean merge), and
      // `git revert` without -m refuses a merge, red
      expect(git(t.repo, "show", "--format=", "--name-only", landed).split("\n")).toContain("a");
      const scratch = await mkdtemp(join(tmpdir(), "orca-revert-"));
      try {
        git(t.repo, "worktree", "add", "-q", "--detach", join(scratch, "w"), landed);
        git(join(scratch, "w"), "revert", "--no-edit", landed);
        expect(git(join(scratch, "w"), "rev-parse", "HEAD^{tree}")).toBe(git(t.repo, "rev-parse", `${landed}^1^{tree}`));
        git(t.repo, "worktree", "remove", "--force", join(scratch, "w"));
      } finally { await rm(scratch, { recursive: true, force: true }); }
    } finally { await t.h.dispose(); }
  });

  it("T13: a v1 run's attempt stays reachable under refs/orca/runs/<runId> after cleanup and a pruning gc", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "settled" && t.body(runId).drive.cleanedUp === true, 200);
      const drive = t.body(runId).drive;
      expect(drive.runRef ?? null).toBeNull(); // the synthetic ccloop's default is v1: C pinned nothing, D did
      expect(git(t.repo, "rev-parse", `refs/orca/runs/${runId}`)).toBe(drive.attemptSha);
      git(t.repo, "reflog", "expire", "--expire=now", "--all");
      git(t.repo, "gc", "-q", "--prune=now");
      // mutation: skip pinLanding -> cleanup dropped the incoming ref, the attempt is pruned, red
      expect(git(t.repo, "cat-file", "-t", drive.attemptSha)).toBe("commit");
    } finally { await t.h.dispose(); }
  });
});

describe("#720: a landing published before a death is recognised by its trailer (spec §5, rev 2 B1)", { timeout: loadScaledMs(60_000) }, () => {
  it("T6: the landing rewritten (same message, new commit) is adopted, not landed twice", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const crashing = crashAfterSwap(t);
      await t.until(crashing, () => crashing.crashed === "D-after-cas");
      await crashing.stop();
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const rewritten = git(t.repo, "-c", "user.name=p", "commit-tree", `${landed}^{tree}`, "-p", `${landed}^1`, "-m", git(t.repo, "log", "-1", "--format=%B", landed));
      expect(rewritten).not.toBe(landed);
      git(t.repo, "update-ref", "refs/heads/orca/g", rewritten, landed);
      await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
      // mutation: match by parents only (no trailer) -> a second landing, red
      expect(t.body(runId).drive.landedCommit).toBe(rewritten);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(rewritten);
    } finally { await t.h.dispose(); }
  });

  it("T7: a landing made as a merge before #277 (no trailer, second parent the attempt) is still recognised", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const crashing = crashAfterSwap(t);
      await t.until(crashing, () => crashing.crashed === "D-after-cas");
      await crashing.stop();
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const attempt = t.body(runId).drive.attemptSha;
      const legacy = git(t.repo, "commit-tree", `${landed}^{tree}`, "-p", `${landed}^1`, "-p", attempt, "-m", `orca: land ${runId}`);
      git(t.repo, "update-ref", "refs/heads/orca/g", legacy, landed);
      await t.until(t.driver(), () => LANDED.includes(t.body(runId).state));
      // mutation: drop the second-parent match -> the attempt is merged again on top of the legacy merge, red
      expect(t.body(runId).drive.landedCommit).toBe(legacy);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(legacy);
    } finally { await t.h.dispose(); }
  });

  it("T15: the landing moved off the first-parent chain by a person's merge is adopted, never landed twice", async () => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [decision] }); try {
      const runId = await t.claim();
      const crashing = crashAfterSwap(t);
      await t.until(crashing, () => crashing.crashed === "D-after-cas");
      await crashing.stop();
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const merged = git(t.repo, "commit-tree", `${landed}^{tree}`, "-p", `${landed}^1`, "-p", landed, "-m", "person: merge the landing");
      git(t.repo, "update-ref", "refs/heads/orca/g", merged, landed);
      await t.until(t.driver(), () => LANDED.includes(t.body(runId).state) || t.body(runId).state === "blocked");
      // mutation: restore --first-parent (and drop the ledger guard) -> the run lands a second commit (or blocks), red
      expect(t.body(runId).state).not.toBe("blocked");
      expect(t.body(runId).drive.landedCommit).toBe(landed);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(merged);
    } finally { await t.h.dispose(); }
  });

  it("the run's ledger on the tip with no commit naming the run blocks by name instead of landing twice", async () => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [decision] }); try {
      const runId = await t.claim();
      const crashing = crashAfterSwap(t);
      await t.until(crashing, () => crashing.crashed === "D-after-cas");
      await crashing.stop();
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      expect(git(t.repo, "ls-tree", "--name-only", landed, `.decisions/${runId}.jsonl`)).toBe(`.decisions/${runId}.jsonl`);
      const stripped = git(t.repo, "commit-tree", `${landed}^{tree}`, "-p", `${landed}^1`, "-m", "a person's own message");
      git(t.repo, "update-ref", "refs/heads/orca/g", stripped, landed);
      await t.until(t.driver(), () => t.body(runId).state === "blocked");
      // mutation: remove the ledger guard -> the attempt merges again onto the stripped commit and lands a second commit, red
      expect(t.body(runId).drive.blockedReason).toContain("landing-outcome-unknown");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(stripped);
    } finally { await t.h.dispose(); }
  });

  it("T8: an attempt a person already put on orca/<group> lands as the run's commit instead of blocking", async () => {
    // attemptRef: a v2 run, whose attempt C already pinned in the target, so the person can fast-forward to it.
    const t = await driverHarness([{ taskId: "a" }], { attemptRef: true }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "collected");
      const old = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const attempt = t.body(runId).drive.attemptSha;
      git(t.repo, "update-ref", "refs/heads/orca/g", attempt, old); // a fast-forward by hand
      await t.until(driver, () => LANDED.includes(t.body(runId).state) || t.body(runId).state === "blocked");
      // mutation: restore the reachable-but-unnamed throw (landing-outcome-unknown) -> blocked, red
      expect(t.body(runId).state).not.toBe("blocked");
      const landed = t.body(runId).drive.landedCommit;
      expect(parentsOf(t.repo, landed)).toEqual([attempt]);
      expect(git(t.repo, "rev-parse", `${landed}^{tree}`)).toBe(git(t.repo, "rev-parse", `${attempt}^{tree}`));
    } finally { await t.h.dispose(); }
  });
});
