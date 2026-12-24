import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { listFlaggedDecisions } from "../../src/control/flaggedDecisions.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { isGroupAcceptancePathOf } from "../../src/control/workspace.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { acceptanceProblem } from "../../src/control/groupAcceptanceRecord.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Tester follow-up E §5 (#241): every task's checks ran on its own attempt and (R2) on its merge, yet a later landing can
// break an earlier task's checks unseen -- the tester's group was 7/7 done while its final `npm test` failed. A group is
// now accepted on its final tip (the union of its done tasks' setup and required checks, in a scratch worktree) before it
// is delivered and done. The synthetic ccloop runs no checks, so every invocation recorded here is Orca's own. The check
// below fails only in the acceptance worktree and only while the flag file exists, so the post-merge checks stay green.

const LANDED = ["landed", "settled"];

const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "round-first" });

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const group = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
const acceptanceRows = (t: Harness) => readGroupActivity(t.h.store, "g", 200).filter((entry) => entry.kind === "group-acceptance");
const groupDoneRows = (t: Harness) => readGroupActivity(t.h.store, "g", 200).filter((entry) => entry.kind === "group-done");
const tip = (t: Harness) => git(t.repo, "rev-parse", "refs/heads/orca/g");

function scratch(): { log: string; flag: string; check: string } {
  const dir = mkdtempSync(join(tmpdir(), "orca-acc-"));
  const log = join(dir, "calls"), flag = join(dir, "red");
  // Green everywhere but the acceptance worktree; there, red while the flag exists.
  return { log, flag, check: `echo "$PWD" >> '${log}'; case "$PWD" in *group-acceptance-*) test ! -f '${flag}' ;; *) true ;; esac` };
}
// Ruling (2026-11-12, tester follow-up F): each acceptance check now has its own scratch worktree
// (`group-acceptance-<g>.check-<n>`), so these criteria name it by isGroupAcceptancePathOf instead of one fixed path.
const scratchDirs = (t: Harness): string[] => readdirSync(t.deps.roots.workspacesRoot).filter((name) => isGroupAcceptancePathOf(name, "g"));
const acceptanceCalls = (log: string): string[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter((line) => basename(line).startsWith("group-acceptance-")) : [];

describe("a group is accepted on its final tip before it is done (tester follow-up E §5, #241)", { timeout: loadScaledMs(90_000) }, () => {
  it("a failed acceptance keeps the group out of done, is not rerun on the same tip (even by a new driver), and reruns when the tip moves", async () => {
    const { log, flag, check } = scratch();
    writeFileSync(flag, "red\n");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check] }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      expect(ids.every((id) => LANDED.includes(t.body(id).state))).toBe(true);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      expect(record.tip).toBe(tip(t));
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(record.commands.map((c: { command: string; exit: string }) => [c.command, c.exit])).toEqual([[check, "1"], [check, "1"], [check, "1"]]);
      expect(acceptanceCalls(log).map((path) => isGroupAcceptancePathOf(basename(path), "g"))).toEqual([true, true, true]);
      expect(scratchDirs(t)).toEqual([]);
      // One activity row, with the record as its body; and the group is not done.
      expect(acceptanceRows(t).map((row) => row.body)).toEqual([record]);
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(group(t).status).not.toBe("done");
      expect(groupDoneRows(t)).toEqual([]);
      // The check would pass now, but the tip has not moved: nothing reruns, not even after a restart.
      rmSync(flag);
      const restarted = t.driver();
      for (let i = 0; i < 5; i += 1) await restarted.round();
      expect(acceptanceCalls(log)).toHaveLength(3);
      expect(group(t).acceptance.result).toBe("failed");
      // A person's commit on orca/g moves the tip: the acceptance reruns on it by itself, passes, and the group is done.
      const fix = join(t.h.root, "fix");
      git(t.repo, "worktree", "add", "-q", fix, "orca/g");
      writeFileSync(join(fix, "fixed"), "fixed\n");
      git(fix, "add", "fixed");
      git(fix, "commit", "-qm", "person: fix the group");
      git(t.repo, "worktree", "remove", fix);
      const moved = tip(t);
      await untilDeadline(restarted, () => group(t).status === "done");
      expect(group(t).acceptance).toMatchObject({ result: "passed", tip: moved });
      expect(acceptanceCalls(log)).toHaveLength(4);
      expect(acceptanceRows(t).map((row) => row.body.result)).toEqual(["passed", "failed"]);
    } finally { await t.h.dispose(); }
  });

  it("runs every union check after an earlier check fails and preserves each exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-acceptance-union-"));
    const log = join(dir, "checks");
    const first = `case "$PWD" in *group-acceptance-*) echo first >> '${log}'; exit 4 ;; *) true ;; esac`;
    const second = `case "$PWD" in *group-acceptance-*) echo second >> '${log}'; true ;; *) true ;; esac`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [first, second] }); try {
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(record.commands.slice(0, 4).map((command: { command: string; exit: string }) => [command.command, command.exit])).toEqual([[first, "4"], [first, "4"], [first, "4"], [second, "0"]]);
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["first", "first", "first", "second"]);
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-24 checks decide S3, S6.
  it("a red check after a failed setup fails the acceptance by the setup's name, compared with nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-acceptance-setup-failure-"));
    const log = join(dir, "commands");
    const setup = `case "$PWD" in *group-acceptance-*) echo setup >> '${log}'; exit 9 ;; *) true ;; esac`;
    const check = `case "$PWD" in *group-acceptance-*) echo check >> '${log}'; exit 4 ;; *) true ;; esac`;
    const t = await driverHarness([
      { taskId: "a", contextExtra: { setupCommands: [setup] } },
      { taskId: "b", contextExtra: { setupCommands: [setup] } },
    ], { requiredChecks: [check] }); try {
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      expect(record.commands.slice(0, 1).map((command: { command: string; exit: string }) => [command.command, command.exit])).toEqual([[`setup: ${setup}`, "9"]]);
      // Only the tip's own runs (one setup, the check and its two re-runs): no base run is made to excuse the red.
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["setup", "check", "check", "check"]);
      expect(record).not.toHaveProperty("identityComparisons");
      expect(acceptanceProblem(record)).toBe(`group-acceptance-failed:setup: ${setup}`);
    } finally { await t.h.dispose(); }
  });

  it("a failed setup its checks do not need is accepted, and a check green only on setup's visible change is red", async () => {
    const t = await driverHarness([
      { taskId: "a", contextExtra: { setupCommands: ["exit 9"] } }, { taskId: "b" },
    ], { requiredChecks: ["test -f a"] }); try {
      await t.claim(); await t.claim();
      await untilDeadline(t.driver(), () => group(t).status === "done");
      expect(group(t).acceptance).toMatchObject({ result: "passed" });
      expect(group(t).acceptance.commands[0]).toMatchObject({ command: "setup: exit 9", exit: "9" });
    } finally { await t.h.dispose(); }
    const u = await driverHarness([
      { taskId: "a", contextExtra: { setupCommands: ["echo made > made-by-setup"] } }, { taskId: "b" },
    ], { requiredChecks: ["case \"$PWD\" in *group-acceptance-*) test -f made-by-setup ;; *) true ;; esac"] }); try {
      await u.claim(); await u.claim();
      await untilDeadline(u.driver(), () => group(u).acceptance !== undefined);
      expect(group(u).acceptance.result).toBe("failed");
    } finally { await u.h.dispose(); }
  });

  it("a passing acceptance runs the tasks' setup union, then their checks once each, and the group is done after it", async () => {
    const { log, check } = scratch();
    const t = await driverHarness([
      { taskId: "a", contextExtra: { setupCommands: ["true"] } },
      { taskId: "b", contextExtra: { setupCommands: ["true", "echo set-up"] } },
    ], { requiredChecks: [check] }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      expect(ids.every((id) => LANDED.includes(t.body(id).state))).toBe(true);
      const record = group(t).acceptance;
      expect(record).toMatchObject({ result: "passed", tip: tip(t) });
      expect(record.tail).toBeUndefined();
      expect(record.commands.map((c: { command: string; exit: string }) => [c.command, c.exit])).toEqual([["setup: true", "0"], ["setup: echo set-up", "0"], [check, "0"]]);
      expect(acceptanceCalls(log)).toHaveLength(1);
      // The acceptance is recorded before the group is done, never after.
      const [accepted] = acceptanceRows(t), [done] = groupDoneRows(t);
      expect(accepted!.body).toEqual(record);
      expect(done!.seq).toBeGreaterThan(accepted!.seq);
    } finally { await t.h.dispose(); }
  });

  // A stopped driver leaves no acceptance check half-done: stop() aborts it and waits until its scratch worktree is gone, so
  // whatever comes next (a restart, a test's teardown removing the state directory) never races its git or its commands.
  it("stop() aborts a running acceptance check and returns only once its scratch worktree is removed, recording nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-acc-"));
    const started = join(dir, "started");
    const check = `case "$PWD" in *group-acceptance-*) touch '${started}'; sleep 30 ;; *) true ;; esac`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check] }); try {
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => existsSync(started));
      const before = Date.now();
      await driver.stop();
      expect(Date.now() - before).toBeLessThan(15_000);
      expect(scratchDirs(t)).toEqual([]);
      expect(group(t).acceptance).toBeUndefined();
      expect(acceptanceRows(t)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("a single landing that edits an existing test stays pending for a human disposition", async () => {
    const baseTest = "it('works', () => { expect(1).toBe(1); });\n";
    const t = await driverHarness([{ taskId: "a", targetPaths: ["tests/**", "a"] }], {
      requiredChecks: ["true"], files: () => ({ a: "a\n", "tests/existing.test.ts": `${baseTest}// additive-looking edit\n` }),
    }); try {
      mkdirSync(join(t.repo, "tests"), { recursive: true });
      writeFileSync(join(t.repo, "tests", "existing.test.ts"), baseTest);
      git(t.repo, "add", "tests/existing.test.ts"); git(t.repo, "commit", "-qm", "test baseline");
      await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      expect(group(t).acceptance).toMatchObject({ result: "test-change-pending", testChanges: { paths: ["tests/existing.test.ts"] } });
      expect(group(t).status).not.toBe("done");
    } finally { await t.h.dispose(); }
  });

  it("runs syntax and smoke checks on a new CLI subcommand without flagging the product edit (#764)", async () => {
    const cli = "src/cli.js";
    const checks = [
      `node --check ${cli}`,
      `out=$(node ${cli} new-command) && test "$out" = new && node ${cli} new-command >/dev/null`,
    ];
    const before = "if (process.argv[2] !== 'help') process.exit(2);\n";
    const after = "if (process.argv[2] === 'new-command') console.log('new');\nelse if (process.argv[2] !== 'help') process.exit(2);\n";
    const t = await driverHarness([{ taskId: "a", targetPaths: [cli], requiredChecks: checks }, { taskId: "b" }], {
      files: (taskId) => taskId === "a" ? { [cli]: after } : { [taskId]: `${taskId}\n` },
    });
    try {
      mkdirSync(join(t.repo, "src"));
      writeFileSync(join(t.repo, cli), before);
      writeFileSync(join(t.repo, "package.json"), JSON.stringify({ name: "fixture", bin: { fixture: `./${cli}` } }));
      git(t.repo, "add", "src", "package.json"); git(t.repo, "commit", "-qm", "CLI baseline");
      const runId = await t.claim(); await t.claim();
      await untilDeadline(t.driver(), () => group(t).acceptance !== undefined);
      expect(group(t).acceptance).toMatchObject({ result: "passed", testChanges: { paths: [], weakeningSignals: [] } });
      expect(group(t).acceptance.commands.map(({ command, exit }: { command: string; exit: string }) => [command, exit])).toEqual([
        [checks[0], "0"], [checks[1], "0"], ["true", "0"],
      ]);
      expect(t.body(runId).drive.landedCommit).not.toBeNull();
      expect(t.body(runId).drive.criteriaBase).toBeNull();
      expect(listFlaggedDecisions(t.h.store, "g")).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("keeps a person's prior acceptance bound to the original tip and digest (#764)", async () => {
    const path = "src/cli.js", requiredChecks = [`node --check ${path}`];
    const t = await driverHarness([{ taskId: "a", targetPaths: [path], requiredChecks }], {
      files: () => ({ [path]: "process.exitCode = 0;\n" }),
    });
    try {
      mkdirSync(join(t.repo, "src"));
      writeFileSync(join(t.repo, path), "process.exitCode = 2;\n");
      git(t.repo, "add", path); git(t.repo, "commit", "-qm", "CLI baseline");
      await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const current = group(t);
      const digest = "06c5baaa31e340b8da5733a7fcc6f38ec3e7bcef929e1f555ed3a2a317ae1a1f";
      // A record from the old scanner awaits the person's decision for its exact tip and checked paths.
      const stored = { ...current.acceptance, result: "test-change-pending", testChanges: {
        ...current.acceptance.testChanges, paths: [path], weakeningSignals: [`check-script-changed:${path}`], digest, pendingResult: "not-needed",
      } };
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...current, acceptance: stored }));
      const command = t.h.command("accept-test-changes", { tip: stored.tip, digest, note: "approved CLI update" });
      expect(await withCommandContext(command.commandId, { client: "web", principal: "user:owner" }, () => t.service.acceptTestChanges(command)))
        .toMatchObject({ result: { kind: "test-changes-accepted" } });
      const approved = group(t).acceptance, activities = acceptanceRows(t);
      expect(approved.testChanges.disposition).toMatchObject({ tip: stored.tip, digest });
      await t.driver().round();
      expect(group(t).acceptance).toEqual(approved);
      expect(acceptanceRows(t)).toEqual(activities);
    } finally { await t.h.dispose(); }
  });

  it("flags a check-script edit that lets failing product code pass and holds acceptance", async () => {
    const before = "import product from '../product.js';\nprocess.exit(product === 'expected' ? 0 : 1);\n";
    const after = "process.exit(0);\n";
    const t = await driverHarness([{ taskId: "a", targetPaths: ["a", "scripts/**"] }, { taskId: "b", requiredChecks: ["true"] }], {
      requiredChecks: ["node scripts/check-tests.mjs"],
      files: (taskId) => taskId === "a"
        ? { a: "a\\n", "scripts/check-tests.mjs": after }
        : { [taskId]: `${taskId}\\n` },
    });
    try {
      mkdirSync(join(t.repo, "scripts"), { recursive: true });
      writeFileSync(join(t.repo, "scripts", "check-tests.mjs"), before);
      writeFileSync(join(t.repo, "product.js"), "module.exports = 'wrong';\n");
      git(t.repo, "add", "scripts/check-tests.mjs", "product.js"); git(t.repo, "commit", "-qm", "check script baseline");
      const runId = await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined || group(t).status === "done");
      expect(group(t).acceptance).toMatchObject({
        result: "test-change-pending",
        testChanges: { paths: ["scripts/check-tests.mjs"], weakeningSignals: ["fewer-failing-exits:scripts/check-tests.mjs:1->0"], pendingResult: "passed", flags: [`${runId}/orca-criteria`] },
      });
      expect(t.body(runId).drive.criteriaBase).toEqual({ result: "failed", command: "node scripts/check-tests.mjs" });
      expect(listFlaggedDecisions(t.h.store, "g")).toEqual([expect.objectContaining({ decisionId: `${runId}/orca-criteria`, state: "flagged" })]);
    } finally { await t.h.dispose(); }
  });

  it("a group with one landed task records not-needed, runs nothing, writes no acceptance row, and is done", async () => {
    const { log, flag, check } = scratch();
    writeFileSync(flag, "red\n");
    const t = await driverHarness([{ taskId: "a" }], { requiredChecks: [check] }); try {
      await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      expect(group(t).acceptance).toMatchObject({ result: "not-needed", why: "single-landing", tip: tip(t), commands: [] });
      expect(acceptanceCalls(log)).toEqual([]);
      expect(acceptanceRows(t)).toEqual([]);
    } finally { await t.h.dispose(); }
  });
});
