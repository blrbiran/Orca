import { describe, expect, it } from "vitest";
import { readRunActivity } from "../../src/control/activity.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Tester follow-up E §4 (#245): only a failed post-merge check (ruling R2) left anything behind, in the block reason, so a
// person could not tell a landing whose merged tree was re-checked and passed from one that needed no check. Every landing
// through stepD's clean merge now records what happened on the drive (`postMergeCheck`), and a check that ran writes a
// `post-merge-check` activity row in the transaction of the landing (passed) or of the block (failed). Not-needed writes
// the drive field only.

const LANDED = ["landed", "settled"];

// Off-round check: wall-clock deadline, as driverPostMergeCheck.test.ts measures it.
const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "round-first" });

const isAncestor = (repo: string, commit: string, of: string): boolean => {
  try { git(repo, "merge-base", "--is-ancestor", commit, of); return true; } catch { return false; }
};

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const postMergeRows = (t: Harness, runId: string) => readRunActivity(t.h.store, runId, 200).filter((entry) => entry.kind === "post-merge-check");

describe("post-merge checks leave a record (tester follow-up E §4, #245)", { timeout: loadScaledMs(60_000) }, () => {
  it("a failed check records the command, its exit and output tail on the drive and in one activity row beside the block", async () => {
    const check = "echo pair-red-output; test ! -f a || test ! -f b";
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check] }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.some((id) => t.body(id).state === "blocked"));
      const second = ids.find((id) => t.body(id).state === "blocked")!, first = ids.find((id) => id !== second)!;
      await untilDeadline(driver, () => LANDED.includes(t.body(first).state));
      const drive = t.body(second).drive;
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const record = drive.postMergeCheck;
      expect(record.result).toBe("failed");
      expect(record.why).toBeUndefined();
      expect(record.attemptSha).toBe(drive.attemptSha);
      expect(record.oldTip).toBe(tip);
      // The landing commit that was checked and never landed: its only parent is the tip; it names the attempt (#720).
      expect(record.mergedSha).not.toBe(tip);
      expect(git(t.repo, "rev-list", "--parents", "-n", "1", record.mergedSha).split(" ")).toEqual([record.mergedSha, tip]);
      expect(git(t.repo, "log", "-1", "--format=%b", record.mergedSha)).toContain(`Orca-Attempt: ${drive.attemptSha}`);
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(record.commands).toHaveLength(3);
      expect(record.commands.map((entry: { exit: string }) => entry.exit)).toEqual(["1", "1", "1"]);
      expect(record.commands[0].command).toBe(check);
      expect(record.commands[0].exit).toBe("1");
      expect(Number.isSafeInteger(record.commands[0].ms) && record.commands[0].ms >= 0).toBe(true);
      expect(record.tail).toBe("pair-red-output");
      const rows = postMergeRows(t, second);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.body).toEqual(record);
      expect(rows[0]!.taskId).toBe(t.body(second).taskId);
      // The block and the row are one write: the row is not older than the run-blocked row it explains.
      const blockedRow = readRunActivity(t.h.store, second, 200).find((entry) => entry.kind === "run-blocked")!;
      expect(rows[0]!.seq).toBe(blockedRow.seq + 1);
      // The first landing's merge was onto the tip its attempt was tested on.
      expect(t.body(first).drive.postMergeCheck).toMatchObject({ result: "not-needed", why: "fast-forward", commands: [] });
    } finally { await t.h.dispose(); }
  });

  it("a passed check records every command it ran, lands with the merge it checked, and writes one activity row", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: ["test -f base.txt", "true"] }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.every((id) => LANDED.includes(t.body(id).state)) || ids.some((id) => t.body(id).state === "blocked"));
      expect(ids.every((id) => LANDED.includes(t.body(id).state))).toBe(true);
      const [first, second] = [...ids].sort((x, y) => (isAncestor(t.repo, t.body(x).drive.landedCommit, t.body(y).drive.landedCommit) ? -1 : 1));
      const drive = t.body(second!).drive;
      expect(drive.postMergeCheck.result).toBe("passed");
      expect(drive.postMergeCheck.why).toBeUndefined();
      expect(drive.postMergeCheck.tail).toBeUndefined();
      expect(drive.postMergeCheck.mergedSha).toBe(drive.landedCommit);
      expect(drive.postMergeCheck.oldTip).toBe(t.body(first!).drive.landedCommit);
      expect(drive.postMergeCheck.attemptSha).toBe(drive.attemptSha);
      expect(drive.postMergeCheck.commands.map((c: { command: string; exit: string }) => [c.command, c.exit])).toEqual([["test -f base.txt", "0"], ["true", "0"]]);
      const rows = postMergeRows(t, second!);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.body).toEqual(drive.postMergeCheck);
      // Not-needed writes the drive field only.
      expect(t.body(first!).drive.postMergeCheck).toMatchObject({ result: "not-needed", why: "fast-forward" });
      expect(postMergeRows(t, first!)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("a merge onto the tip the attempt was based on records not-needed (fast-forward) and writes no activity row", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => LANDED.includes(t.body(runId).state));
      const drive = t.body(runId).drive;
      expect(drive.postMergeCheck).toEqual({ result: "not-needed", why: "fast-forward", attemptSha: drive.attemptSha, mergedSha: drive.landedCommit, oldTip: drive.base, commands: [] });
      expect(postMergeRows(t, runId)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("a merge onto a tip that moved by a tree-neutral commit records not-needed (tree-equal)", async () => {
    let repo = "";
    let moved = "";
    const t = await driverHarness([{ taskId: "a" }], {
      // While the attempt is collected (its base fixed, D not yet run), orca/g gains a commit that changes no file.
      duringCollect: async () => {
        const base = git(repo, "rev-parse", "refs/heads/orca/g");
        moved = git(repo, "commit-tree", git(repo, "rev-parse", `${base}^{tree}`), "-p", base, "-m", "person: an empty commit");
        git(repo, "update-ref", "refs/heads/orca/g", moved, base);
      },
    });
    repo = t.repo;
    try {
      const runId = await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => LANDED.includes(t.body(runId).state) || t.body(runId).state === "blocked");
      expect(moved).not.toBe("");
      expect(moved).not.toBe(t.body(runId).drive.base);
      const drive = t.body(runId).drive;
      expect(LANDED).toContain(t.body(runId).state);
      expect(drive.postMergeCheck).toMatchObject({ result: "not-needed", why: "tree-equal", oldTip: moved, mergedSha: drive.landedCommit, commands: [] });
      expect(postMergeRows(t, runId)).toEqual([]);
    } finally { await t.h.dispose(); }
  });
  // `no-required-checks` and `no-task` have no criterion: a confirmed plan refuses a contract with no required checks
  // (control-plan-rejected:contract-shape) and every driver work run has a task, so neither is reachable from a fixture.
});

// Spec 2026-12-02 (test outcomes, Revision 1, V1-b, S7d): the post-merge check is judged against the task's OWN diff, so a
// sibling task's flaky test does not block this task, while its own flaky test does. Each task adds tests/<task>.test.js;
// the check is red on its first run in the landed tree only, naming either the sibling's test file or this task's own,
// and green on the re-run. #720 (squash landing, rev 2 S1): the landing commit has one parent, so the script tells the
// post-merge run from ccloop's own by the landing's `Orca-Attempt` trailer (absent in ccloop's run -> exit 0) and diffs
// explicitly (only runs in the post-merge check's own worktree count: the landing watch of the task that landed first runs
// the same command, and under load took the first, red run): the sibling's side is attempt..HEAD, the task's own is merge-base(HEAD^1, attempt)..attempt.
describe("post-merge checks are judged against the task's own change (spec 2026-12-02)", { timeout: loadScaledMs(90_000) }, () => {
  const flaky = (side: "sibling" | "own") => {
    const counter = `${process.env.TMPDIR ?? "/tmp"}/orca-pm-${side}-${process.pid}-${Date.now()}`;
    const range = side === "sibling" ? "$a HEAD" : "$(git merge-base HEAD^1 $a) $a";
    return `case "$PWD" in */post-merge-*) ;; *) exit 0;; esac; a=$(git log -1 --format=%B HEAD | sed -n 's/^Orca-Attempt: //p'); if [ -z "$a" ]; then exit 0; fi; n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; `
      + `if [ $n -gt 1 ]; then exit 0; fi; f=$(git diff --name-only ${range} -- tests | head -n 1); `
      + `printf 'TAP version 13\\n# Subtest: %s\\n    not ok 1 - order\\n      ---\\n      error: boom\\n      ...\\n    1..1\\nnot ok 1 - %s\\n  ---\\n  error: 1 subtest failed\\n  failureType: subtestsFailed\\n  ...\\n# tests 1\\n# pass 0\\n# fail 1\\n' "$f" "$f"; exit 1`;
  };
  const files = (id: string) => ({ [id]: `${id}\n`, [`tests/${id.replace(/[^a-z0-9]/gi, "-")}.test.js`]: "// test\n" });

  it("a sibling's flaky test: red, then green on the re-run, not in this task's diff -- landed, recorded as intermittent", async () => {
    const check = flaky("sibling");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check], files }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.every((id) => LANDED.includes(t.body(id).state)), 40_000);
      const record = ids.map((id) => t.body(id).drive.postMergeCheck).find((item) => item?.result === "passed" && item.commands.length > 0);
      expect(record.commands.map((entry: { exit: string }) => entry.exit)).toEqual(["1", "0"]);
      expect(record.intermittent).toMatchObject([{ command: check, classification: "intermittent", exits: ["1", "0"] }]);
    } finally { await t.h.dispose(); }
  });

  it("its own flaky test: red, then green on the re-run, in this task's diff -- blocked, and the reason names it", async () => {
    const check = flaky("own");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check], files }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => ids.some((id) => t.body(id).state === "blocked"), 40_000);
      const blocked = ids.find((id) => t.body(id).state === "blocked")!;
      const drive = t.body(blocked).drive;
      expect(drive.postMergeCheck).toMatchObject({ result: "failed" });
      expect(drive.postMergeCheck.commands.map((entry: { exit: string }) => entry.exit)).toEqual(["1", "0"]);
      expect(drive.blockedReason).toContain("intermittent, and the change owns it");
    } finally { await t.h.dispose(); }
  });
});
