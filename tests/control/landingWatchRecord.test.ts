// Tester #494: the landing watch's first observation recorded a check red when the file the check names did not exist
// yet -- the output of a later task -- so `states` and a green acceptance disagreed. Tester #603 (remainder): the watch
// no longer runs a check of a task that has not landed and guesses "not run" from its output (`Could not find`/ENOENT);
// it runs the landed tasks' checks only, and names the rest as not run. A check that ran is read by its exit alone.
import { describe, expect, it } from "vitest";
import { nextLandingWatch } from "../../src/control/landingWatchRecord.js";

const tip = (n: number): string => String(n).repeat(40);
const outcome = (commands: Array<{ command: string; exit: string; tail?: string }>) =>
  ({ setupFailure: null, commands: commands.map((command) => ({ ...command, ms: 5 })) });

// Tester #603: the record kept every command's raw outcome, so a watch of 8 unlanded tasks showed "a screen of exit 1".
// The commands not run are counted, not carried as outcomes; a real red and a real green still carry their own lines.
describe("#603: a check of a task not yet landed is counted as not run, not carried as a reading", () => {
  it("not-run commands are a count; green and red keep their outcomes", () => {
    const first = nextLandingWatch(null, {
      tip: tip(1), at: 1, coveredRunIds: ["r1"], landedTaskIds: ["t1"],
      notRun: ["node --test test/plan-a.test.js", "node --test test/plan-b.test.js"],
      outcome: outcome([{ command: "npm test", exit: "0" }, { command: "npm run lint", exit: "2", tail: "lint failed" }]),
    });
    expect(first.record.commands.map((c) => c.command)).toEqual(["npm test", "npm run lint"]);
    expect(first.record.notRun).toBe(2);
    // the state map names the not-run commands (the record decides "was it ever green"); never red
    expect(first.record.states["node --test test/plan-a.test.js"]).toBe("not-run");
    expect(first.record.states["npm run lint"]).toBe("red");
    expect(first.record.regressions).toEqual([]);
  });

  it("no not-run command gives no notRun field (a quiet record keeps its bytes)", () => {
    const first = nextLandingWatch(null, {
      tip: tip(1), at: 1, coveredRunIds: ["r1"], landedTaskIds: ["t1"], notRun: [], outcome: outcome([{ command: "npm test", exit: "0" }]),
    });
    expect(first.record).not.toHaveProperty("notRun");
    expect(first.record.commands.map((c) => c.command)).toEqual(["npm test"]);
  });
});

describe("spec 2026-12-24 S3: a failed setup", () => {
  const run = (n: number, setupExit: string, needed: boolean) => ({
    tip: tip(n), at: n, coveredRunIds: [`r${n}`], landedTaskIds: [`t${n}`], notRun: [],
    outcome: { ...outcome([{ command: "setup: pip install", exit: setupExit }]), setupFailure: needed ? { command: "setup: pip install", exit: setupExit, tail: "" } : null },
  });
  it("is a regression only when a check needed it", () => {
    const first = nextLandingWatch(null, run(1, "0", false)).record;
    // mutation: read the setup by its exit alone -> a regression, red.
    expect(nextLandingWatch(first, run(2, "1", false)).record).toMatchObject({ states: { "setup: pip install": "green" }, regressions: [] });
    expect(nextLandingWatch(first, run(2, "1", true)).turnedRed).toMatchObject([{ command: "setup: pip install" }]);
  });
});

describe("#494/#603: a check that ran is read by its exit, never by its output", () => {
  it("a landed task's check that cannot find its file is red, not not-run", () => {
    const first = nextLandingWatch(null, {
      tip: tip(1), at: 1, coveredRunIds: ["r1"], landedTaskIds: ["t1"], notRun: [],
      outcome: outcome([{ command: "node --test test/new.test.js", exit: "1", tail: "Error: ENOENT: no such file or directory, open 'test/new.test.js'" }]),
    });
    // mutation: read `Could not find|ENOENT` in the tail as not-run again -> "not-run", red here.
    expect(first.record.states["node --test test/new.test.js"]).toBe("red");
    expect(first.record).not.toHaveProperty("notRun");
  });

  it("the later task lands, its check runs, and is green", () => {
    const first = nextLandingWatch(null, {
      tip: tip(1), at: 1, coveredRunIds: ["r1"], landedTaskIds: ["t1"], notRun: ["node --test test/new.test.js"], outcome: outcome([]),
    });
    const second = nextLandingWatch(first.record, {
      tip: tip(2), at: 2, coveredRunIds: ["r1", "r2"], landedTaskIds: ["t2"], notRun: [],
      outcome: outcome([{ command: "node --test test/new.test.js", exit: "0" }]),
    });
    expect(second.record.states["node --test test/new.test.js"]).toBe("green");
    expect(second.turnedRed).toEqual([]);
  });

  it("a green check whose file later disappears is a regression", () => {
    const green = nextLandingWatch(null, {
      tip: tip(1), at: 1, coveredRunIds: ["r1"], landedTaskIds: ["t1"], notRun: [],
      outcome: outcome([{ command: "node --test test/old.test.js", exit: "0" }]),
    });
    const gone = nextLandingWatch(green.record, {
      tip: tip(2), at: 2, coveredRunIds: ["r1", "r2"], landedTaskIds: ["t2"], notRun: [],
      outcome: outcome([{ command: "node --test test/old.test.js", exit: "1", tail: "Could not find 'test/old.test.js'" }]),
    });
    expect(gone.record.states["node --test test/old.test.js"]).toBe("red");
    expect(gone.turnedRed.map((regression) => regression.command)).toEqual(["node --test test/old.test.js"]);
  });
});
