/**
 * Spec 2026-12-02 (test outcomes, Revision 1, V1-b) at group acceptance: a check red on its first run is re-run whole; a
 * green re-run with no failing test in a file the group changed passes the group (the #508 case: a lucky-green base no
 * longer fails a flake), and the record carries it as `intermittent`. The same flake in a test file the group added fails
 * with `intermittent-introduced`, whatever the base says.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecutionDriver } from "../../src/control/executionDriver.js";
import { readRepositorySettingsBody, writeRepositorySettingsBody } from "../../src/control/workspaceSettings.js";
import { acceptanceLines } from "../../src/commands/domains/verbs.js";
import { driverHarness } from "./fixtures/driverHarness.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const group = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
function setSuite(t: Harness, command: string): void {
  const repoId = group(t).plan.repoId as string;
  const current = readRepositorySettingsBody(t.h.store, repoId) ?? { workspaceMode: "worktree" as const, revision: 0 };
  writeRepositorySettingsBody(t.h.store, repoId, { ...current, revision: current.revision + 1, checks: { ...current.checks, integrationCheck: { command } } });
}
async function untilDeadline(driver: ExecutionDriver, predicate: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (!predicate() && Date.now() < deadline) { await driver.round(); if (!predicate()) await new Promise((resolve) => setTimeout(resolve, 50)); }
  if (!predicate()) throw new Error("the driver did not reach the expected state before the deadline");
}

const TAP = [
  "TAP version 13", "# Subtest: tests/acceptance.test.js", "    not ok 1 - ordering", "      ---", "      error: AssertionError",
  "      actual: 1", "      expected: 2", "      operator: strictEqual", "      ...", "    1..1", "    # tests 1", "    # pass 0", "    # fail 1",
  "not ok 1 - tests/acceptance.test.js", "  ---", "  error: 1 subtest failed", "  failureType: subtestsFailed", "  ...", "# tests 5", "# pass 4", "# fail 1", "",
].join("\n");
/** A suite red with TAP on its first tip run only; every base run is green; `runs` reads where each run happened. */
function flakySuite(): { command: string; runs: () => string[] } {
  const dir = mkdtempSync(join(tmpdir(), "orca-judged-")), log = join(dir, "calls"), counter = join(dir, "n");
  return {
    command: `where=$(test -f a && echo tip || echo base); echo $where >> '${log}'; if [ $where = base ]; then echo '# tests 5'; exit 0; fi; `
      + `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; if [ $n -eq 1 ]; then printf '%s' '${TAP}'; exit 1; fi; echo '# tests 5'; echo '# pass 5'; echo '# fail 0'`,
    runs: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
  };
}

describe("group acceptance judges a red first run", { timeout: 120_000 }, () => {
  it("#508: red at the tip once, green on the re-run, base green: passed, the flake recorded as information", async () => {
    const s = flakySuite();
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      await untilDeadline(t.driver(), () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed");
      expect(record.fullSuite).toMatchObject({ exits: ["1", "0"], flaky: true, tests: 5 });
      expect(record.intermittent).toEqual([{ command: s.command, classification: "intermittent", exits: ["1", "0"], tests: [{ file: "tests/acceptance.test.js", testPath: ["ordering"] }] }]);
      expect(record.identityComparisons).toBeUndefined();
      expect(record).not.toHaveProperty("reported");
      expect(acceptanceLines("g", record).join("\n")).toContain(`intermittent (not counted): ${s.command} — exits 1, 0; failing tests, none in a file this group changed: tests/acceptance.test.js > ordering`);
    } finally { await t.h.dispose(); }
  });

  it("the same flake in a test file the group added: failed, intermittent-introduced, no base run", async () => {
    const s = flakySuite();
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { files: (id) => id.endsWith("a") || id === "a"
      ? { a: "a\n", "tests/acceptance.test.js": "// new\n" } : { [id]: `${id}\n` } }); try {
      await t.claim(); await t.claim();
      setSuite(t, s.command);
      await untilDeadline(t.driver(), () => group(t).acceptance !== undefined && group(t).acceptance.result !== undefined && group(t).acceptance.tip !== undefined && group(t).acceptance.result !== "not-needed");
      const record = group(t).acceptance;
      expect(record.result === "failed" || record.testChanges?.pendingResult === "failed").toBe(true);
      expect(record.identityComparisons).toMatchObject([{ command: s.command, reason: "intermittent-introduced" }]);
      expect(record.intermittent).toBeUndefined();
      expect(s.runs().filter((where) => where === "base")).toHaveLength(1); // the base count only, never a base identity run
    } finally { await t.h.dispose(); }
  });

  it("an unreadable red then a green re-run fails when the group added a test file (intermittent-unidentified-touched)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-judged-u-")), counter = join(dir, "n");
    const command = `if [ ! -f a ]; then exit 0; fi; n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; test $n -ge 2`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { files: (id) => id === "a" || id.endsWith("a")
      ? { a: "a\n", "tests/new.test.js": "// new\n" } : { [id]: `${id}\n` } }); try {
      await t.claim(); await t.claim();
      setSuite(t, command);
      await untilDeadline(t.driver(), () => group(t).acceptance !== undefined && group(t).acceptance.result !== "not-needed");
      const record = group(t).acceptance;
      expect(record.result === "failed" || record.testChanges?.pendingResult === "failed").toBe(true);
      expect(record.fullSuite).toMatchObject({ exits: ["1", "0"], flaky: true });
      expect(record.identityComparisons).toMatchObject([{ command, reason: "intermittent-unidentified-touched" }]);
    } finally { await t.h.dispose(); }
  });

  it("the same test red at the base and the tip with a different message is pre-existing (compared by file and test path)", async () => {
    const tap = (message: string) => TAP.replace("error: AssertionError", `error: ${message}`);
    const command = `if [ -f a ]; then printf '%s' '${tap("tip timeout")}'; else printf '%s' '${tap("base assertion")}'; fi; exit 1`;
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]); try {
      await t.claim(); await t.claim();
      setSuite(t, command);
      await untilDeadline(t.driver(), () => group(t).status === "done");
      const record = group(t).acceptance;
      expect(record.result).toBe("passed-relative");
      const comparison = record.identityComparisons[0];
      expect(comparison.reason).toBeUndefined();
      expect(comparison.tipIdentities[0].diagnosticHash).not.toBe(comparison.baseIdentities[0].diagnosticHash);
    } finally { await t.h.dispose(); }
  });
});
