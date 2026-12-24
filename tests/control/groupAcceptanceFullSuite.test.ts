import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { acceptanceProblem, acceptanceSatisfied, fullSuiteWarning } from "../../src/control/groupAcceptanceRecord.js";
import { acceptanceResultOf } from "../../src/control/groupAcceptance.js";
import { landingWatchOf } from "../../src/control/landingWatchRecord.js";
import { deliverSchedulerWakes } from "../../src/control/dispatch.js";
import { createWebWakeHandlers } from "../../src/control/webDispatch.js";
import { isGroupAcceptancePathOf } from "../../src/control/workspace.js";
import { readRepositorySettingsBody, writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { acceptanceSetupDigest, failureIdentitiesOf, recordAcceptanceFailureIdentities } from "../../src/control/acceptanceFailureIdentity.js";
import { readSuiteCountBaseline } from "../../src/control/acceptanceSuiteBaseline.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Full suite spec 2026-11-12 (#279): a group was "done, acceptance passed" on 8 focused checks while its full suite was red
// on a behaviour between two tasks' areas. With the project's full-suite command set (its integration-check command), the
// acceptance runs it once after the union, once more when red; unset, nothing more runs (human: 「方案A」) and the record
// names what code would suggest -- never run until a person adopts it (「人采纳才用」).

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const group = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
const commandsOf = (t: Harness) => (group(t).acceptance.commands as Array<{ command: string; exit: string }>).map((c) => [c.command, c.exit]);

/** A person sets (adopts) the project's full-suite command: the integration-check command of its repository layer. */
function setSuite(t: Harness, command: string): void {
  const repoId = group(t).plan.repoId as string;
  const current = readRepositorySettingsBody(t.h.store, repoId) ?? { workspaceMode: "worktree" as const, revision: 0 };
  writeRepositorySettingsBody(t.h.store, repoId, { ...current, revision: current.revision + 1, checks: { ...current.checks, integrationCheck: { command } } });
}

const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "round-first" });

describe("acceptance shortfall classification", () => {
  it.each([[79, "failed"], [0, "failed"], [276, "passed"]] as const)(
    "classifies a green tip with %i tests against a 552-test base as %s",
    (tests, result) => {
      expect(acceptanceResultOf({
        failure: null,
        commands: [],
        suiteExits: ["0"],
        tests,
        evidence: { cwd: null, head: null, trackedFiles: null, testFiles: null, tests, baselineTests: 552 },
      })).toBe(result);
    },
  );
  it("classifies a same-suite retry from every red branch even when its final exit is green", () => {
    const known = { key: "known", file: "tests/a.test.js", testPath: ["known"], diagnosticHash: "d1" };
    const changed = { key: "changed", file: "tests/a.test.js", testPath: ["changed"], diagnosticHash: "d2" };
    const makeOutcome = (identity: typeof known, reason?: "new-failure" | "non-comparable") => ({
      failure: null,
      commands: [{ command: "npm test || npm test", exit: "0", ms: 1 }],
      suiteExits: ["1", "0"], tests: 1,
      identityComparisons: [{ command: "npm test || npm test", base: "base", setupDigest: "setup", reporter: "node-test-tap-v1" as const,
        baselineSource: "stored" as const,
        tipAttempts: [
          { exit: "1", failureIdentityStatus: "complete" as const, failureIdentities: [identity], reportedFailures: 1, blockCount: 1, tests: 1 },
          { exit: "0", reportedFailures: 0, blockCount: 1, tests: 1 },
        ],
        baseIdentities: [known], tipIdentities: [identity], ...(reason === undefined ? {} : { reason }) }],
    });
    expect(acceptanceResultOf(makeOutcome(known))).toBe("passed-relative");
    expect(acceptanceResultOf(makeOutcome(changed, "new-failure"))).toBe("failed");
    expect(acceptanceResultOf(makeOutcome(known, "non-comparable"))).toBe("failed");
  });
});

/** A suite command that logs where it ran and exits as `script` says; `runs` counts its runs (shell arithmetic). */

function suite(script: string): { command: string; log: string; runs: () => string[] } {
  const dir = mkdtempSync(join(tmpdir(), "orca-suite-"));
  const log = join(dir, "calls"), counter = join(dir, "n");
  return {
    log,
    command: `echo "$PWD" >> '${log}'; n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; ${script}`,
    runs: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
  };
}

function tapFailure(name: string, tests = 1): string {
  return [
    "TAP version 13", "# Subtest: tests/acceptance.test.js", `    not ok 1 - ${name}`,
    "      ---", "      error: AssertionError", "      actual: 1", "      expected: 2", "      operator: strictEqual", "      ...",
    "    1..1", "    # tests 1", "    # pass 0", "    # fail 1", "not ok 1 - tests/acceptance.test.js", "  ---",
    "  error: 1 subtest failed", "  failureType: subtestsFailed", "  ...", `# tests ${tests}`, "# pass 0", "# fail 1", "",
  ].join("\n");
}

/** A suite that logs whether it ran in the tip tree (task a present) or the base tree, and exits as `script` says. */
function suiteAtBase(script: string): { command: string; runs: () => string[] } {
  const dir = mkdtempSync(join(tmpdir(), "orca-suite-"));
  const log = join(dir, "calls"), counter = join(dir, "n");
  return {
    command: `echo "$(test -f a && echo tip || echo base)" >> '${log}'; n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; ${script}`,
    runs: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
  };
}

describe("group acceptance and the project's full suite (spec §4)", { timeout: loadScaledMs(90_000) }, () => {
  it("#387: the record carries what the suite said it ran (`# tests N`), the evidence a partial run cannot fake", async () => {
    const s = suite("echo '# tests 79'; echo '# pass 79'; echo '# fail 0'; true");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.fullSuite).toMatchObject({ exits: ["0"], flaky: false, tests: 79 });
      expect(fullSuiteWarning(record)).toBeNull();
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-02 §4.2 (the human set the #383 ruling aside, 2026-12-02): task-run reports are not evidence about this
  // tree, so a green first run is one run and not flaky. This case used to encode the opposite (#383).
  it("a suite task runs reported red is still run once when its first run is green (spec 2026-12-02 §4.2, replaces #383)", async () => {
    const s = suite("true");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      // What a task run's report left behind before spec 2026-12-24-retire-preexisting-failure-question (an old activity row).
      t.h.store.db.prepare("INSERT INTO activity(group_id,kind,body,at) VALUES ('g','preexisting-failure',?,0)")
        .run(JSON.stringify({ taskId: "a", runId: "run-reported", command: s.command, chose: "left it for the owner" }));
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(record.fullSuite).toMatchObject({ exits: ["0"], flaky: false });
      expect(record.fullSuite).not.toHaveProperty("reported");
      expect(s.runs()).toHaveLength(2); // one green tip run and one base count
      expect(fullSuiteWarning(record)).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("#383: a suite no task run reported red stays non-flaky after its single green", async () => {
    const s = suite("true");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      // No report behind it: one green suffices, and the record carries no `reported` field.
      expect(record.fullSuite).toMatchObject({ command: s.command, suggestion: null, exits: ["0"], flaky: false,
        invocationTests: [null], baselineCount: { state: "unavailable", tests: null, source: "base-suite" } });
      expect(s.runs()).toHaveLength(2);
    } finally { await t.h.dispose(); }
  });

  it("unset: only the union runs, the group is done, and the record names the suggestion without running it", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      // The repository's checkout has a test script: "npm test" is suggested. Run in the scratch tree it would fail (no
      // package.json is committed), so a suggestion that ran would turn this acceptance red.
      writeFileSync(join(t.repo, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(commandsOf(t)).toEqual([["true", "0"]]);
      expect(record.fullSuite).toEqual({ command: null, suggestion: "npm test", exits: [], flaky: false });
      expect(fullSuiteWarning(record)).toBe("full-suite-not-set");
    } finally { await t.h.dispose(); }
  });

  it("set: the suite runs once after the union, in the acceptance's scratch tree, and the group is done", async () => {
    const s = suite("true");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(commandsOf(t)).toEqual([["true", "0"], [s.command, "0"], [`baseline: ${s.command}`, "0"]]);
      expect(record.fullSuite).toMatchObject({ command: s.command, suggestion: null, exits: ["0"], flaky: false,
        invocationTests: [null], baselineCount: { state: "unavailable", tests: null, source: "base-suite" } });
      expect(s.runs().map((path) => isGroupAcceptancePathOf(basename(path), "g"))).toEqual([true, true]);
      expect(fullSuiteWarning(record)).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("collects and caches a base suite count after a green tip run, then fails a measured shortfall", async () => {
    const s = suiteAtBase(`if [ -f a ]; then echo '# tests 79'; else echo '# tests 552'; fi; true`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.fullSuite).toMatchObject({
        tests: 79,
        invocationTests: [79],
        baselineCount: { state: "counted", tests: 552, source: "base-suite" },
      });
      expect(record.evidence).toMatchObject({
        tests: 79,
        suiteTests: [79],
        baselineTests: 552,
        baselineCount: { state: "counted", tests: 552, source: "base-suite" },
        shortfall: { tests: 79, baselineTests: 552 },
      });
      expect(record.result).toBe("failed");
      expect(s.runs()).toEqual(["tip", "base"]);
      expect(group(t).status).not.toBe("done");
    } finally { await t.h.dispose(); }
  });

  it("the base suite is counted by the same reader as the tip, not only from a `# tests N` line (session f2558b8e)", async () => {
    // Orca session f2558b8e (2026-12-03): node 24 prints its spec reporter into a pipe, so a `node --test` base printed no
    // `# tests N`; the tip's count came from the shared outcome reader but the base's only from that line, so the base was
    // `unavailable` and #387's shortfall rule could not fire. A pytest summary stands in for any output the reader counts.
    const s = suiteAtBase(`if [ -f a ]; then echo '===== 79 passed in 0.10s ====='; else echo '===== 552 passed in 0.20s ====='; fi; true`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.fullSuite).toMatchObject({ invocationTests: [79], baselineCount: { state: "counted", tests: 552, source: "base-suite" } });
      expect(record.evidence).toMatchObject({ baselineTests: 552, shortfall: { tests: 79, baselineTests: 552 } });
      expect(record.result).toBe("failed");
      expect(s.runs()).toEqual(["tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  it("a red base whose failing tests cannot be read keeps its count from the same reader (session f2558b8e)", async () => {
    // As above, red at both: the failing tests are unreadable (a summary with no FAILED line, as node's spec reporter gives
    // none Orca can place), so the base is re-run for the comparison and its record keeps the count that run printed.
    const s = suiteAtBase(`if [ -f a ]; then echo '===== 1 failed, 78 passed in 0.10s ====='; else echo '===== 1 failed, 551 passed in 0.20s ====='; fi; exit 1`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.fullSuite).toMatchObject({ invocationTests: [79, 79, 79], baseline: { exits: ["1"], tests: 552 } });
      expect(record.result).toBe("failed");
    } finally { await t.h.dispose(); }
  });

  it("a red task check's failure-baseline re-run keeps the count the shared reader gives (node:test spec, no `# tests N`)", async () => {
    // The re-run at the base of a red check other than the suite records the base's failing tests and its count. That count
    // is what a later group reads as its suite count when this command becomes the suite (readSuiteCountBaseline's
    // failure-baseline fallback), so #387's shortfall rule needs it. node 22.23.4 / 24.x print the spec reporter into a
    // pipe: no `# tests N` line, only `ℹ tests N`; the tip was counted by the shared reader and this re-run was not.
    const spec = ["✖ known failure (1.2ms)", "ℹ tests 552", "ℹ suites 0", "ℹ pass 551", "ℹ fail 1", "ℹ cancelled 0", "ℹ duration_ms 10", "",
      "✖ failing tests:", "", "test at tests/acceptance.test.js:1:1", "✖ known failure (1.2ms)", "  AssertionError: 1 !== 2", ""].join("\n");
    // Red only in the acceptance's scratch trees (tip and base), so each task's own run of it passes.
    const check = `case "$PWD" in *group-acceptance-*) mkdir -p tests; touch tests/acceptance.test.js; printf '%s' '${spec}'; exit 1 ;; *) true ;; esac`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [check] }); try {
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      const comparison = record.identityComparisons.find((item: { command: string }) => item.command === check);
      expect(comparison).toMatchObject({ baselineSource: "collected" });
      expect(comparison.baseIdentities.map((identity: { testPath: string[] }) => identity.testPath)).toEqual([["known failure"]]);
      const key = { repoId: "repo", base: git(t.repo, "rev-parse", "main"), command: check, setupDigest: acceptanceSetupDigest([]), reporter: "node-test-tap-v1" as const };
      // mutation: count the re-run from a `# tests N` line only (testsRan(answer.tail)) -> null, no later suite count, red
      expect(readSuiteCountBaseline(t.h.store, key)).toMatchObject({ state: "counted", tests: 552, source: "failure-baseline" });
    } finally { await t.h.dispose(); }
  });

  it("reuses a durable exact-key count without rerunning the base suite", async () => {
    const s = suiteAtBase(`if [ -f a ]; then echo '# tests 79'; else echo '# tests 552'; fi; true`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const base = git(t.repo, "rev-parse", "main");
      setSuite(t, s.command);
      t.h.store.db.prepare(`INSERT INTO acceptance_suite_baselines
        (repo_id,base,command,setup_digest,reporter,state,tests,exit,source,observed_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run("repo", base, s.command, acceptanceSetupDigest([]), "node-test-tap-v1", "counted", 552, "0", "base-suite", 1);
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      expect(record.evidence).toMatchObject({ baselineTests: 552, shortfall: { tests: 79, baselineTests: 552 } });
      expect(record.fullSuite.baselineCount).toMatchObject({ state: "counted", tests: 552 });
      expect(s.runs()).toEqual(["tip"]);
    } finally { await t.h.dispose(); }
  });

  it("an unavailable base count recorded before the installed reader was built is counted again (session c9926f89)", async () => {
    // A node:test spec-reporter base recorded `unavailable` before ccloop 7abc371 counted `ℹ tests N` would otherwise
    // stand forever, and the shortfall rule never fire for that base.
    const s = suiteAtBase(`if [ -f a ]; then printf 'ℹ tests 79\\nℹ fail 0\\n'; else printf 'ℹ tests 552\\nℹ fail 0\\n'; fi; true`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const base = git(t.repo, "rev-parse", "main");
      setSuite(t, s.command);
      t.h.store.db.prepare(`INSERT INTO acceptance_suite_baselines
        (repo_id,base,command,setup_digest,reporter,state,tests,exit,source,observed_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run("repo", base, s.command, acceptanceSetupDigest([]), "node-test-tap-v1", "unavailable", null, "0", "base-suite", 1);
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      // mutation: return any cached row from loadSuiteCountBaselineOnce -> unavailable, no base run, passed, red
      expect(record.fullSuite.baselineCount).toMatchObject({ state: "counted", tests: 552, source: "base-suite" });
      expect(record.evidence).toMatchObject({ shortfall: { tests: 79, baselineTests: 552 } });
      expect(record.result).toBe("failed");
      expect(s.runs()).toEqual(["tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  it("an unsupported completed base count is visible as unavailable", async () => {
    const s = suiteAtBase("true");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(record.fullSuite).toMatchObject({ baselineCount: { state: "unavailable", tests: null } });
      expect(record.evidence).toMatchObject({ baselineCount: { state: "unavailable", tests: null }, baselineTests: null });
      expect(s.runs()).toEqual(["tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  it("a timed-out base suite does not cache an unavailable count", async () => {
    const s = suiteAtBase(`if [ -f a ]; then echo '# tests 552'; else sleep 2; fi; true`);
    const t = await driverHarness([{ taskId: "a", perAttemptTimeoutMs: 1000 }, { taskId: "b", perAttemptTimeoutMs: 1000 }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const key = { repoId: "repo", base: git(t.repo, "rev-parse", "main"), command: s.command, setupDigest: acceptanceSetupDigest([]), reporter: "node-test-tap-v1" as const };
      expect(t.h.store.db.prepare(`SELECT count(*) AS n FROM acceptance_suite_baselines WHERE repo_id=? AND base=? AND command=? AND setup_digest=? AND reporter=?`)
        .get(key.repoId, key.base, key.command, key.setupDigest, key.reporter)!.n).toBe(0);
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-02 §4 (unreadable red, then a green whole re-run, no test file changed): passes as
  // intermittent-unidentified. This case used to encode #383's "not excused by a green retry"; the touched-test-file
  // counterpart that still fails is in groupAcceptanceJudged.test.ts.
  it("an unsupported red suite followed by a green re-run passes as intermittent-unidentified when no test file changed", async () => {
    const s = suite("test $n -ge 2");
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(record.fullSuite).toMatchObject({ exits: ["1", "0"], flaky: true });
      expect(record.identityComparisons).toBeUndefined();
      expect(record.intermittent).toEqual([{ command: s.command, classification: "intermittent-unidentified", exits: ["1", "0"], tests: [] }]);
      expect(s.runs()).toHaveLength(3); // red, green, and the base count
    } finally { await t.h.dispose(); }
  });

  // #543/#564, spec 2026-12-02 §4.2: a passing suite is counted from the run that decided it. A red first run that stopped
  // early (jest --bail, pytest -x) prints a small count; taking the smallest count over all runs would turn an intermittent
  // pass into a shortfall against the base, a failure no waiver answers.
  it("a red run that stopped early, then a green re-run: counted from the green run, so no shortfall", async () => {
    const s = suiteAtBase(`if [ -f a ]; then if [ $n -eq 1 ]; then echo '# tests 3'; exit 1; fi; echo '# tests 552'; else echo '# tests 552'; fi; true`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      // mutation: count a passing suite by the smallest count of any run -> tests 3, shortfall, failed, red
      expect(record.result).toBe("passed");
      expect(record.fullSuite).toMatchObject({ exits: ["1", "0"], flaky: true, tests: 552, invocationTests: [3, 552] });
      expect(record.evidence).toMatchObject({ tests: 552, baselineTests: 552 });
      expect(record.evidence.shortfall).toBeUndefined();
      expect(s.runs()).toEqual(["tip", "tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  it("#387: a cached baseline keeps the base's test count, so a short tip run is still failed", async () => {
    const tipOutput = tapFailure("known flaky check", 79);
    const s = suite(`printf '%s' '${tipOutput}'; exit 1`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const base = git(t.repo, "rev-parse", "main");
      setSuite(t, s.command);
      const parsed = failureIdentitiesOf(tipOutput, "node-test-tap-v1", t.repo);
      recordAcceptanceFailureIdentities(t.h.store, {
        repoId: "repo", base, command: s.command, setupDigest: acceptanceSetupDigest([]), reporter: "node-test-tap-v1",
        identities: parsed.identities, source: "group-acceptance", groupId: "prior", runId: "prior-run", at: 1, tests: 552, exit: "1",
      });
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      // mutation: drop the cached tests/exit from the baseline lookup -> passed-relative, red
      expect(record.result).toBe("failed");
      expect(record.evidence?.shortfall).toEqual({ tests: 79, baselineTests: 552 });
      expect(s.runs()).toHaveLength(3); // all three are tip runs (V1-b); the cached baseline means no base run
    } finally { await t.h.dispose(); }
  });

  it("a stored base identity cannot excuse a different failing test identity at the tip", async () => {
    const output = (name: string) => tapFailure(name);
    const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
    const knownOutput = output("known flaky check");
    const newOutput = output("new regression");
    const command = `if [ -f a ]; then printf '%s' ${quote(newOutput)}; else printf '%s' ${quote(knownOutput)}; fi; exit 1`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      const base = git(t.repo, "rev-parse", "main");
      setSuite(t, command);
      const known = failureIdentitiesOf(knownOutput, "node-test-tap-v1", t.repo);
      expect(known.parseStatus).toBe("complete");
      expect(known.identities.map((identity) => identity.testPath)).toEqual([["known flaky check"]]);
      recordAcceptanceFailureIdentities(t.h.store, {
        repoId: "repo", base, command, setupDigest: acceptanceSetupDigest([]), reporter: "node-test-tap-v1",
        identities: known.identities, source: "group-acceptance", groupId: "prior", runId: "prior-run", at: 1,
      });
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      const comparison = record.identityComparisons[0];
      expect(comparison).toMatchObject({ command, base, baselineSource: "collected", reason: "new-failure" });
      expect(comparison.baseIdentities.map((identity: { file: string; testPath: string[] }) => [identity.file, identity.testPath])).toEqual([["tests/acceptance.test.js", ["known flaky check"]]]);
      expect(comparison.tipIdentities.map((identity: { file: string; testPath: string[] }) => [identity.file, identity.testPath])).toEqual([["tests/acceptance.test.js", ["new regression"]]]);
    } finally { await t.h.dispose(); }
  });

  it.each(["command", "setup"] as const)("collects the exact base after a %s mismatch instead of reusing the old baseline", async (mismatch) => {
    const dir = mkdtempSync(join(tmpdir(), "orca-acceptance-exact-key-"));
    const log = join(dir, "runs"), output = tapFailure("known flaky check");
    const command = `if [ -f a ]; then echo tip >> '${log}'; else echo base >> '${log}'; fi; printf '%s' '${output}'; exit 1`;
    const setupCommands = mismatch === "setup" ? ["echo configured setup"] : [];
    const context = setupCommands.length === 0 ? {} : { contextExtra: { setupCommands } };
    const tasks = [{ taskId: "a", ...context }, { taskId: "b", ...context }];
    const t = await driverHarness(tasks); try {
      const base = git(t.repo, "rev-parse", "main");
      setSuite(t, command);
      const parsed = failureIdentitiesOf(output, "node-test-tap-v1", t.repo);
      recordAcceptanceFailureIdentities(t.h.store, {
        repoId: "repo", base, command: mismatch === "command" ? `${command} ` : command,
        setupDigest: mismatch === "setup" ? acceptanceSetupDigest([]) : acceptanceSetupDigest(setupCommands), reporter: "node-test-tap-v1",
        identities: parsed.identities, source: "group-acceptance", groupId: "prior", runId: "prior-run", at: 1,
      });
      await t.claim(); await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const comparison = group(t).acceptance.identityComparisons[0];
      expect(group(t).acceptance.result).toBe("passed-relative");
      expect(comparison).toMatchObject({ command, base, baselineSource: "collected" });
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["tip", "tip", "tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  // Spec 2026-12-24 checks decide S6: the same red at the tip and at the base after a failed setup would read as a relative
  // pass; what both runs met is the missing preparation.
  it.each([["at the tip and the base", "echo no-venv; exit 9", "failed", undefined], ["only at the base", "test -f a", "failed", "baseline-unavailable"]] as const)(
    "a suite red the same way after a setup that failed %s is no relative pass", async (_where, setup, expected, reason) => {
      const command = `printf '%s' '${tapFailure("known flaky check")}'; exit 1`;
      const context = { contextExtra: { setupCommands: [setup] } };
      const t = await driverHarness([{ taskId: "a", ...context }, { taskId: "b", ...context }]); try {
        setSuite(t, command);
        await t.claim(); await t.claim();
        await untilDeadline(t.driver(), () => group(t).acceptance !== undefined);
        const record = group(t).acceptance;
        expect(record.result).toBe(expected);
        expect(record.identityComparisons?.[0]?.reason).toBe(reason);
        // mutation: keep the red check as the failure -> its output, not the setup's, red.
        expect(record.tail).toContain(reason === undefined ? "no-venv" : "known flaky check");
        expect(acceptanceProblem(record)).toBe(`group-acceptance-failed:${reason === undefined ? `setup: ${setup}` : command}`);
        // mutation: record the unprepared base's red -> a row a later group would be excused by, red.
        expect(t.h.store.db.prepare("SELECT count(*) AS n FROM acceptance_failure_baselines").get()!.n).toBe(0);
        expect(t.h.store.db.prepare("SELECT count(*) AS n FROM acceptance_suite_baselines").get()!.n).toBe(0);
      } finally { await t.h.dispose(); }
    });

  // Spec 2026-12-02 §4: red then green on a whole re-run, the failing test not in a file the group changed, passes as
  // intermittent whatever the base had. These two cases used to encode #383 (a red attempt counted after a green retry).
  it.each([["new failure", "passed", "new regression"], ["known failure", "passed", "known flaky check"]] as const)(
    "a red full-suite attempt followed by green, with a %s identity, is %s as intermittent",
    async (_label, expectedResult, tipName) => {
      const knownOutput = tapFailure("known flaky check");
      const tipOutput = tapFailure(tipName);
      const s = suite(`if [ "$n" -eq 1 ]; then printf '%s' '${tipOutput}'; exit 1; else true; fi`);
      const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
        const base = git(t.repo, "rev-parse", "main");
        setSuite(t, s.command);
        const known = failureIdentitiesOf(knownOutput, "node-test-tap-v1", t.repo);
        recordAcceptanceFailureIdentities(t.h.store, {
          repoId: "repo", base, command: s.command, setupDigest: acceptanceSetupDigest([]), reporter: "node-test-tap-v1",
          identities: known.identities, source: "group-acceptance", groupId: "prior", runId: "prior-run", at: 1,
        });
        await t.claim(); await t.claim();
        const driver = t.driver();
        await untilDeadline(driver, () => group(t).acceptance !== undefined);
        const record = group(t).acceptance;
        expect(record.result).toBe(expectedResult);
        expect(record.fullSuite).toMatchObject({ exits: ["1", "0"], flaky: true });
        expect(record.identityComparisons).toBeUndefined();
        expect(record.intermittent).toEqual([{ command: s.command, classification: "intermittent", exits: ["1", "0"], tests: [{ file: "tests/acceptance.test.js", testPath: [tipName] }] }]);
        expect(s.runs()).toHaveLength(3); // red, green, and the base count
      } finally { await t.h.dispose(); }
    },
  );

  it("red twice at the tip, green at the base: the acceptance failed (this group broke it)", async () => {
    const red = tapFailure("tip-only failure");
    const s = suiteAtBase(`if [ -f a ]; then printf '%s' '${red}'; exit 1; else true; fi`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      expect(record.result).toBe("failed");
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(commandsOf(t)).toEqual([["true", "0"], [s.command, "1"], [s.command, "1"], [s.command, "1"], [`baseline: ${s.command}`, "0"]]);
      expect(record.fullSuite).toMatchObject({ command: s.command, suggestion: null, exits: ["1", "1", "1"], flaky: false, tests: 1,
        invocationTests: [1, 1, 1], baselineCount: { state: "unavailable", tests: null, source: "base-suite" } });
      expect(record.fullSuite.baseline).toBeUndefined();
      expect(acceptanceProblem(record)).toBe(`group-acceptance-failed:${s.command}`);
      // The baseline was still measured, once green at the base (base runs are not judged, so no re-run there).
      expect(s.runs()).toEqual(["tip", "tip", "tip", "base"]);
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(group(t).status).not.toBe("done");
    } finally { await t.h.dispose(); }
  });

  it("#387: a tip suite that ran far fewer tests than the base is failed, not passed relative, and the record says why", async () => {
    const tipOutput = tapFailure("same known failure", 79);
    const baseOutput = tapFailure("same known failure", 552);
    const s = suiteAtBase(`if [ -f a ]; then printf '%s' '${tipOutput}'; else printf '%s' '${baseOutput}'; fi; exit 1`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      // mutation: classify on baselineRed alone -> passed-relative, red
      expect(record.result).toBe("failed");
      expect(record.fullSuite).toMatchObject({ tests: 79, baseline: { tests: 552 } });
      // The record carries where the suite ran and what it saw, so the next incident is decidable without a tester.
      expect(record.evidence).toMatchObject({ tests: 79, baselineTests: 552, shortfall: { tests: 79, baselineTests: 552 } });
      expect(record.evidence.cwd).toContain("group-acceptance");
      expect(record.evidence.trackedFiles).toBeGreaterThan(0);
      // The problem names the last command the record holds (the base's, after the comparison); its prefix is the code.
      expect(acceptanceProblem(record)).toContain("group-acceptance-failed:");
    } finally { await t.h.dispose(); }
  });

  it("red twice at the tip and at the base: passed relative to the base, and the group is done (spec 2026-11-16)", async () => {
    const red = tapFailure("known flaky test");
    const s = suiteAtBase(`printf '%s' '${red}'; exit 1`);
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const base = git(t.repo, "rev-parse", "main");
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed-relative");
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(commandsOf(t)).toEqual([["true", "0"], [s.command, "1"], [s.command, "1"], [s.command, "1"], [`baseline: ${s.command}`, "1"]]);
      expect(record.fullSuite).toMatchObject({ command: s.command, exits: ["1", "1", "1"], baseline: { tip: base, exits: ["1"] } });
      expect(fullSuiteWarning(record)).toBe(`full-suite-pre-existing:${s.command}`);
      expect(acceptanceProblem(record)).toBeNull();
      expect(s.runs()).toEqual(["tip", "tip", "tip", "base"]);
    } finally { await t.h.dispose(); }
  });

  // Review of #377 (C1): a task check red at the tip stops the union before the suite runs; the base was still compared
  // and a red suite there made the record passed-relative, so acceptance was satisfied with a red task check.
  it("a task check red at the tip with the suite red at the base: failed, and the base is not compared (#377 review C1)", async () => {
    const s = suiteAtBase("false");
    // Red only in the acceptance's scratch tree, so each task's own run of it passes.
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { requiredChecks: [`case "$PWD" in *group-acceptance-*) exit 7 ;; *) true ;; esac`] }); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).acceptance !== undefined);
      const record = group(t).acceptance;
      // mutation: drop the suiteExits test before the base comparison (and at the classification) -> passed-relative, red
      expect(record.result).toBe("failed");
      expect(record.fullSuite.baseline).toBeUndefined();
      expect(record.fullSuite.exits).toEqual([]);
      // Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a red first run is re-run whole up to twice; this count encodes that.
      expect(commandsOf(t).map(([, exit]) => exit)).toEqual(["7", "7", "7"]);
      expect(s.runs()).toEqual([]);
      expect(acceptanceSatisfied(t.h.store, "g", group(t))).toBe(false);
    } finally { await t.h.dispose(); }
  });

  it("set: a group with one landing is checked too (the suite ran on no task's tree)", async () => {
    const s = suite("true");
    const t = await driverHarness([{ taskId: "a" }]); try {
      setSuite(t, s.command);
      await t.claim();
      const driver = t.driver();
      await untilDeadline(driver, () => group(t).status === "done");
      expect(group(t).acceptance).toMatchObject({ result: "passed", fullSuite: { command: s.command, exits: ["0"] } });
      expect(s.runs()).toHaveLength(2);
      // The group waited for it: done is recorded after the acceptance, never before (the gate reads the setting).
      const rows = readGroupActivity(t.h.store, "g", 200);
      const accepted = rows.find((row) => row.kind === "group-acceptance"), done = rows.find((row) => row.kind === "group-done");
      expect(done!.seq).toBeGreaterThan(accepted!.seq);
    } finally { await t.h.dispose(); }
  });

  it("the landing watch keeps running only the union, never the suite (#269)", async () => {
    const s = suite("true");
    // b never finishes, so the group is never all done and only the watch runs on a's landing.
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { behaviour: (id) => id === "b" ? "stoppable-silent" : "succeed" }); try {
      setSuite(t, s.command);
      await t.claim();
      const driver = t.driver();
      const { start } = createWebWakeHandlers({ ...t.dispatch, service: t.service });
      for (let i = 0; i < 80 && landingWatchOf(group(t)) === null; i += 1) {
        await deliverSchedulerWakes(t.h.store, { start });
        await driver.round();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(Object.keys(landingWatchOf(group(t))!.states)).toEqual(["true"]);
      expect(s.runs()).toEqual([]);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(120_000));
});
