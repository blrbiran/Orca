import { execFileSync } from "node:child_process";
/**
 * Spec 2026-12-02 (test outcomes, Revision 1, V1-b): a judged check whose first run is red is re-run whole, unchanged, up to
 * twice; it passes only when a re-run exits 0 and no failing test is in a file the change touched. Real `node --test`
 * runs, a counter file outside the tree decides which run fails -- so a flake here is a real one.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkPassed, judgmentLine, runCheckObserved, runCheckRecorded, runCheckSequence } from "../../src/control/checkCommand.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const as = { runId: "run-judge" };

/** A tree with test/flaky.test.js failing on the runs `failOn` names (1-based), counted in a file outside the tree. */
function tree(failOn: number[]): { cwd: string; command: string } {
  const cwd = mkdtempSync(join(tmpdir(), "orca-judge-")), state = mkdtempSync(join(tmpdir(), "orca-judge-n-"));
  dirs.push(cwd, state);
  mkdirSync(join(cwd, "test"));
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  writeFileSync(join(cwd, "test", "flaky.test.js"), [
    'import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, writeFileSync } from "node:fs";',
    `const file = ${JSON.stringify(join(state, "n"))}; let n = 0; try { n = Number(readFileSync(file, "utf8")); } catch {} n += 1; writeFileSync(file, String(n));`,
    `test("sometimes", () => { assert.equal(${JSON.stringify(failOn)}.includes(n), false); });`,
  ].join("\n"));
  return { cwd, command: "node --test --test-reporter=tap" };
}
const judge = (changed: string[]) => ({ changedPaths: async () => changed });

describe("a judged check", { timeout: loadScaledMs(60_000) }, () => {
  it("red first, green on the re-run, the test not in the change: passes as intermittent after exactly two runs", async () => {
    const { cwd, command } = tree([1]);
    const observed = await runCheckObserved(cwd, command, 30_000, as, undefined, judge(["src/feature.js"]));
    expect(observed.runs.map((run) => run.exit)).toEqual(["1", "0"]);
    expect(observed.answer).toMatchObject({ exit: "1", verdict: "pass", judgment: { classification: "intermittent", exits: ["1", "0"], tests: [{ file: "test/flaky.test.js", testPath: ["sometimes"] }] } });
    expect(checkPassed(observed.answer)).toBe(true);
  });

  it("the same flake in a test file the change touched is introduced, and fails", async () => {
    const { cwd, command } = tree([1]);
    const answer = await runCheckRecorded(cwd, command, 30_000, as, undefined, judge(["test/flaky.test.js"]));
    expect(answer).toMatchObject({ verdict: "fail", judgment: { classification: "intermittent-introduced", owned: [{ file: "test/flaky.test.js" }] } });
    expect(checkPassed(answer)).toBe(false);
    expect(judgmentLine(answer)).toContain("test/flaky.test.js > sometimes");
  });

  it("red in every run is consistent: three runs, and it fails", async () => {
    const { cwd, command } = tree([1, 2, 3]);
    const observed = await runCheckObserved(cwd, command, 30_000, as, undefined, judge([]));
    expect(observed.runs).toHaveLength(3);
    expect(observed.answer).toMatchObject({ verdict: "fail", judgment: { classification: "consistent", exits: ["1", "1", "1"] } });
  });

  it("the owned test red only in a re-run still makes it introduced", async () => {
    const { cwd, command } = tree([1, 2]);
    writeFileSync(join(cwd, "test", "other.test.js"), 'import { test } from "node:test"; test("fine", () => {});');
    const observed = await runCheckObserved(cwd, command, 30_000, as, undefined, judge(["test/flaky.test.js"]));
    expect(observed.runs.map((run) => run.exit)).toEqual(["1", "1", "0"]);
    expect(observed.answer.judgment?.classification).toBe("intermittent-introduced");
  });

  it("unreadable red output passes only when the change touched no test file", async () => {
    const make = () => { const { cwd } = tree([]); const counter = join(cwd, "..", `${cwd.split("/").pop()}-n`); return { cwd, command: `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; test $n -ge 2` }; };
    const a = make();
    expect((await runCheckRecorded(a.cwd, a.command, 30_000, as, undefined, judge(["src/x.js"]))).judgment?.classification).toBe("intermittent-unidentified");
    const b = make();
    const touched = await runCheckRecorded(b.cwd, b.command, 30_000, as, undefined, judge(["src/x.js", "test/new.test.js"]));
    expect(touched).toMatchObject({ verdict: "fail", judgment: { classification: "intermittent-unidentified-touched", touchedTestFiles: ["test/new.test.js"] } });
  });

  it("a re-run past its bound is unobserved, and fails", async () => {
    const { cwd } = tree([]);
    const counter = join(cwd, "..", `${cwd.split("/").pop()}-t`);
    const command = `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; if [ $n -eq 1 ]; then exit 1; fi; sleep 5`;
    const answer = await runCheckRecorded(cwd, command, 300, as, undefined, judge([]));
    expect(answer).toMatchObject({ exit: "1", verdict: "fail", judgment: { classification: "unobserved", exits: ["1", "timeout 300 ms", "timeout 300 ms"] } });
  });

  it("the change's paths are read only after a green re-run, and an unreadable change keeps the red", async () => {
    let reads = 0;
    const consistent = tree([1, 2, 3]);
    await runCheckRecorded(consistent.cwd, consistent.command, 30_000, as, undefined, { changedPaths: async () => { reads += 1; return []; } });
    expect(reads).toBe(0);
    const flaky = tree([1]);
    const answer = await runCheckRecorded(flaky.cwd, flaky.command, 30_000, as, undefined, { changedPaths: async () => { throw new Error("no diff"); } });
    expect(answer).toMatchObject({ verdict: "fail", judgment: { classification: "ownership-unavailable" } });
  });

  it("without a judge, or with a green first run, it runs once and the answer has no verdict (records unchanged)", async () => {
    const red = tree([1]);
    const observed = await runCheckObserved(red.cwd, red.command, 30_000, as);
    expect(observed.runs).toHaveLength(1);
    expect(observed.answer).not.toHaveProperty("verdict");
    expect(checkPassed(observed.answer)).toBe(false);
    const green = tree([]);
    const passed = await runCheckObserved(green.cwd, green.command, 30_000, as, undefined, judge([]));
    expect(passed.runs).toHaveLength(1);
    expect(passed.answer).not.toHaveProperty("judgment");
  });

  it("a sequence lists each run, goes on after an intermittent pass, and never re-runs setup", async () => {
    const { cwd, command } = tree([1]);
    for (const args of [["init", "-q"], ["commit", "-qm", "base", "--allow-empty"]]) execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
    const counter = join(cwd, "..", `${cwd.split("/").pop()}-s`);
    const setup = `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; true`;
    const outcome = await runCheckSequence(cwd, [setup], [command, "true"], 30_000, as, undefined, judge([]));
    expect(outcome.failure).toBeNull();
    expect(outcome.commands.map((entry) => [entry.command, entry.exit])).toEqual([[`setup: ${setup}`, "0"], [command, "1"], [command, "0"], ["true", "0"]]);
    expect(outcome.intermittent).toEqual([{ command, classification: "intermittent", exits: ["1", "0"], tests: [{ file: "test/flaky.test.js", testPath: ["sometimes"] }] }]);
    // Spec 2026-12-24 S3: the check decides; only a red one after a failed setup is a failure, and it is the setup's.
    const failingSetup = await runCheckSequence(cwd, ["exit 3"], ["exit 4", "true"], 30_000, as);
    expect(failingSetup.commands.map((entry) => [entry.command, entry.exit])).toEqual([["setup: exit 3", "3"], ["exit 4", "4"]]);
    expect(failingSetup.failure).toMatchObject({ command: "setup: exit 3", exit: "3" });
    expect((await runCheckSequence(cwd, ["exit 3"], ["true"], 30_000, as)).failure).toBeNull();
  });
});
