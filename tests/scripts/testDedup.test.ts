// Test dedup tool, pure core (spec docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md §9.1). Each criterion
// names the review finding it holds and why a wrong answer would delete a test that still carries weight.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// The core is plain JavaScript (it runs from node without a build); typed loosely here, as guardTests.test.ts does.
type Fn = (...args: any[]) => any;
const {
  applyMutant, assertionSites, assertionTargets, buildUniverse, candidateOutcome, flattenRanges, removalSet, rule9Shape,
  sitesAt, survivorKillQualifies, survivorStep, controlStep, verdictOf,
} = (await import(/* @vite-ignore */ pathToFileURL(resolve("scripts/test-dedup/core.mjs")).href)) as Record<string, Fn>;

const fn = (...ranges: Array<[number, number, number]>) => ({ ranges: ranges.map(([startOffset, endOffset, count]) => ({ startOffset, endOffset, count })) });

describe("coverage units (spec §3.2, review C5)", () => {
  it("an inner zero-count range carves a hole out of its covered outer range", () => {
    expect(flattenRanges([fn([0, 100, 1], [40, 60, 0])])).toEqual([[0, 40], [60, 100]]);
    expect(flattenRanges([fn([0, 100, 0]), fn([10, 20, 3])])).toEqual([[10, 20]]);
  });

  it("cuts every script at all files' boundaries, so different block splits compare on the same atoms", () => {
    // A saw the function as one block; B saw a hole in it. Without the shared cut A's [0,100) is not comparable to B's.
    const files = new Map([
      ["a.test.ts", new Map([["src/x.ts@1", [[0, 100]]]])],
      ["b.test.ts", new Map([["src/x.ts@1", [[0, 40], [60, 100]]]])],
    ]);
    const u = buildUniverse(files as never);
    expect(u.atoms.map((a: { start: number; end: number }) => [a.start, a.end])).toEqual([[0, 40], [40, 60], [60, 100]]);
    expect([...u.cov.get("a.test.ts")!]).toEqual([0, 1, 2]);
    expect([...u.cov.get("b.test.ts")!]).toEqual([0, 2]);
  });
});

describe("the removal set (spec §3.3)", () => {
  const cov = new Map([
    ["base.test.ts", Uint32Array.from([0, 1])],
    ["dup.test.ts", Uint32Array.from([0, 1])],
    ["empty.test.ts", new Uint32Array()],
  ]);
  const all = new Set(cov.keys());
  const wallMs = new Map([["base.test.ts", 10], ["dup.test.ts", 10], ["empty.test.ts", 50]]);

  it("of two identical files accepts exactly one: removing both would leave their atoms uncovered", () => {
    const set = removalSet({ cov, eligible: all, capable: all, wallMs, atomCount: 2 });
    expect(set.coverageRedundant.sort()).toEqual(["base.test.ts", "dup.test.ts"]);
    expect(set.accepted.map((a: { file: string }) => a.file)).toEqual(["base.test.ts"]);
    expect(set.R).toEqual(["dup.test.ts", "empty.test.ts"]);
  });

  it("never proposes a file that covers nothing: empty coverage means blind or skipped, not redundant", () => {
    const set = removalSet({ cov, eligible: all, capable: all, wallMs, atomCount: 2 });
    expect(set.coverageRedundant).not.toContain("empty.test.ts");
  });
});

describe("verdicts (spec §4.1)", () => {
  const killed = (cases: string[], killedBy: string | null = "s.test.ts") => ({ outcome: "killed", cases, killedBy });

  it("a candidate red counts only when the second run is red too (a flake is not a kill)", () => {
    expect(candidateOutcome({ failedCases: ["c1"] }, { failedCases: [] }).outcome).toBe("flaky");
    expect(candidateOutcome({ failedCases: ["c1"] }, { failedCases: ["c1"] })).toEqual({ outcome: "killed", cases: ["c1"] });
    expect(candidateOutcome({ timedOut: true, failedCases: [] }, null).outcome).toBe("timeout");
    expect(candidateOutcome({ collectError: true, failedCases: [] }, null).outcome).toBe("discarded");
  });

  it("a case that killed nothing keeps the file (review C1): deleting the file would lose that case unproved", () => {
    const v = verdictOf({ caseIds: ["c1", "c2"], mutants: [killed(["c1"]), killed(["c1"]), killed(["c1"])] });
    expect(v.verdict).toBe("inconclusive");
    expect(v.reason).toContain("c2");
  });

  it("a candidate that hit the wall cap is inconclusive, not a survived mutant (review C4)", () => {
    const v = verdictOf({ caseIds: ["c1"], mutants: [killed(["c1"]), killed(["c1"]), killed(["c1"]), { outcome: "timeout", cases: [], killedBy: null }] });
    expect(v.verdict).toBe("inconclusive");
  });

  it("a survivor run that did not finish every file proves nothing: inconclusive, never unique (P1 replay)", () => {
    // Three kills elsewhere would make it redundant; the unfinished survivor run must still stop that.
    const v = verdictOf({ caseIds: ["c1"], mutants: [killed(["c1"]), killed(["c1"]), killed(["c1"]), { outcome: "survivors-unfinished", cases: ["c1"], killedBy: null }] });
    expect(v.verdict).toBe("inconclusive");
  });

  it("one mutant only the candidate kills makes it unique, with that mutant as the witness", () => {
    const v = verdictOf({ caseIds: ["c1"], mutants: [{ outcome: "survived", cases: [], killedBy: null }, killed(["c1"]), killed(["c1"], null)] });
    expect(v).toMatchObject({ verdict: "unique", witness: 2 });
  });

  it("redundant needs k_min kills, every one killed elsewhere, every case killing; survivors are the killers", () => {
    expect(verdictOf({ caseIds: ["c1"], mutants: [killed(["c1"]), killed(["c1"])] }).verdict).toBe("inconclusive");
    const v = verdictOf({ caseIds: ["c1", "c2"], mutants: [killed(["c1"], "a.test.ts"), killed(["c2"], "b.test.ts"), killed(["c1", "c2"], "a.test.ts")] });
    expect(v).toMatchObject({ verdict: "redundant", survivors: ["a.test.ts", "b.test.ts"] });
    expect(verdictOf({ caseIds: ["c1"], mutants: [{ outcome: "survived", cases: [], killedBy: null }] }).verdict).toBe("no-kill");
  });

  it("a survivor's red is a kill only by assertion, with a green control run, and not from a known flake (review C4)", () => {
    const ok = { assertionFailure: true, timedOut: false, collectError: false, controlGreen: true, knownFlake: false };
    expect(survivorKillQualifies(ok)).toBe(true);
    expect(survivorKillQualifies({ ...ok, assertionFailure: false })).toBe(false);
    expect(survivorKillQualifies({ ...ok, timedOut: true })).toBe(false);
    expect(survivorKillQualifies({ ...ok, collectError: true })).toBe(false);
    expect(survivorKillQualifies({ ...ok, controlGreen: false })).toBe(false);
    expect(survivorKillQualifies({ ...ok, knownFlake: true })).toBe(false);
  });
});

describe("survivor batches (spec §15)", () => {
  // Survivors run in batches, fastest first. A batch that killed nothing is not the end while files remain: stopping
  // there would call a mutant unique that a slower survivor kills, and keep (or worse, mis-witness) a duplicate file.
  it("a quiet batch moves on to the next one; only the last quiet batch means no survivor kills it", () => {
    expect(survivorStep({ red: false, unfinished: false, remainingAfterBatch: 5 })).toBe("next-batch");
    expect(survivorStep({ red: false, unfinished: false, remainingAfterBatch: 0 })).toBe("none-killed");
    expect(survivorStep({ red: true, unfinished: true, remainingAfterBatch: 5 })).toBe("control");
    expect(survivorStep({ red: false, unfinished: true, remainingAfterBatch: 5 })).toBe("unfinished");
  });

  it("a control run that hit its wall cap is inconclusive, never a dropped kill (P2 replay: a false unique)", () => {
    expect(controlStep({ controlTimedOut: true, qualifies: false })).toBe("unfinished");
    expect(controlStep({ controlTimedOut: false, qualifies: false })).toBe("next");
    expect(controlStep({ controlTimedOut: false, qualifies: true })).toBe("killed");
  });
});

describe("mutation sites (spec §4.2)", () => {
  const prompt = [
    'export const HEADER = "Fixture prompt, version 5.";',
    'export const RULE_B = "- Rule B: checks read the delivered files.";',
    "const PARTS = [HEADER, RULE_B];",
    'export const PROMPT = PARTS.join("\\n");',
  ].join("\n");

  it("asserting an imported constant reaches its top-level declaration and its use as an array element (review C2, #660)", () => {
    const targets = assertionTargets('import { PROMPT, RULE_B } from "../src/prompt";\nit("x", () => { expect(PROMPT).toContain(RULE_B); });');
    expect(targets.names.sort()).toEqual(["PROMPT", "RULE_B"]);
    const sites = assertionSites(prompt, targets);
    const mutated = sites.map((m: never) => applyMutant(prompt, m));
    expect(mutated).toContain(prompt.replace("[HEADER, RULE_B]", "[HEADER]"));
    expect(mutated).toContain(prompt.replace('"- Rule B: checks read the delivered files."', '""'));
    expect(sites.every((m: { site: string }) => m.site === "assertion")).toBe(true);
  });

  it("an asserted literal reaches src literals that equal or contain it", () => {
    const targets = assertionTargets('it("x", () => { expect(header()).toBe("Fixture prompt, version 5."); });');
    const sites = assertionSites(prompt, targets);
    expect(sites.map((m: never) => applyMutant(prompt, m))).toContain(prompt.replace('"Fixture prompt, version 5."', '""'));
  });

  it("coverage-guided sites carry the operators: + term deletion, boundary, negation, return, statement", () => {
    const src = "export function f(a: number, b: number) {\n  if (a < b) g();\n  return a + b;\n}\n";
    const ops = (offset: number) => sitesAt(src, offset).map((m: { operator: string }) => m.operator);
    expect(ops(src.indexOf("if"))).toEqual(expect.arrayContaining(["boundary", "negate-condition", "delete-statement"]));
    expect(ops(src.indexOf("return"))).toEqual(expect.arrayContaining(["delete-term", "return-undefined"]));
  });
});

describe("the Rule 9 shape", () => {
  it("names a case whose only assertion reads its own literal before calling the code", () => {
    const text = 'import { add } from "../src/calc";\nit("asserts first", () => { const v = 5; expect(v).toBe(5); add(2, 3); });';
    expect(rule9Shape(text)).toBe("asserts first");
    expect(rule9Shape('import { add } from "../src/calc";\nit("calls first", () => { const v = add(2, 3); expect(v).toBe(5); });')).toBeNull();
  });
});

describe("the child probe (spec §13.2 item 2, §14 I3)", () => {
  // A node child whose record cannot be written must fail to start: a silent failure would read as "no node started"
  // and clear a file that ran src in a child. The working dir case proves the probe loads and writes at all.
  it("records a node process in its call dir, and refuses to start one whose record cannot be written", () => {
    const work = mkdtempSync(join(tmpdir(), "dedup-child-probe-"));
    try {
      const probe = pathToFileURL(resolve("scripts/test-dedup/childProbe.mjs")).href;
      const run = (dir: string) => spawnSync(process.execPath, ["-e", "0"], { env: { ...process.env, NODE_OPTIONS: `--import=${probe}?d=${encodeURIComponent(dir)}` } });
      const callDir = join(work, "call");
      mkdirSync(callDir);
      expect(run(callDir).status).toBe(0);
      expect(readdirSync(callDir)).toHaveLength(1);
      const notADir = join(work, "file");
      writeFileSync(notADir, "");
      expect(run(notADir).status).not.toBe(0);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
