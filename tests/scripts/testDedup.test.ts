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
  sitesAt, survivorStep, controlStep, verdictOf, judgeBatch, killerOf, survivorBatches, resultKey, cacheable, searchSurvivors,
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

  it("a survivor's red is a kill only by assertion, with a green control run, and not from a known flake (review C4, spec §16)", () => {
    const failed = (name: string) => ({ state: "failed", errors: [], cases: [{ state: "failed", errors: [{ name }] }] });
    const modules = new Map<string, unknown>([
      ["a.test.ts", failed("AssertionError")],
      ["b.test.ts", failed("Error")], // a crash or a timeout of a case: never a kill
      ["c.test.ts", { state: "failed", errors: [{ name: "Error" }], cases: [] }], // a collection error
      ["d.test.ts", failed("AssertionError")], // a known load flake
      ["e.test.ts", failed("AssertionError")],
      ["f.test.ts", { state: "passed", errors: [], cases: [{ state: "passed", errors: [] }] }],
    ]);
    const batch = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "e.test.ts", "f.test.ts"];
    const judged = judgeBatch({ batch, modules, flakes: new Set(["d.test.ts"]) });
    // Every red file is judged in this batch (none re-run, spec §16.2 item 2'(a)); only a and e go to the control.
    expect(judged.qualifying).toEqual(["a.test.ts", "e.test.ts"]);
    expect(judged.tried).toEqual(batch);
    expect(judged.unfinished).toBe(false);
    // A run that did not report a file (killed at its cap) leaves it unfinished, and nothing from it qualifies.
    const capped = judgeBatch({ batch: ["a.test.ts"], modules: new Map([["a.test.ts", undefined]]), flakes: new Set() });
    expect(capped).toEqual({ tried: [], unfinished: true, qualifying: [] });
    // The killer is the first qualifying file, in batch order, that is green on the restored tree.
    expect(killerOf({ qualifying: ["a.test.ts", "e.test.ts"], controlGreen: new Set(["e.test.ts"]) })).toBe("e.test.ts");
    expect(killerOf({ qualifying: ["a.test.ts", "e.test.ts"], controlGreen: new Set(["a.test.ts", "e.test.ts"]) })).toBe("a.test.ts");
    expect(killerOf({ qualifying: ["a.test.ts"], controlGreen: new Set() })).toBeNull();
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

  it("earlier killers of the candidate run first and alone; the rest fastest first; every survivor in exactly one batch (spec §16)", () => {
    const wall = new Map([["s1", 5], ["s2", 1], ["s3", 3], ["k", 9], ["s4", 2]]);
    const batches = survivorBatches({ survivors: ["s1", "s2", "s3", "k", "s4"], priorKillers: ["k", "gone"], wallMs: (f: string) => wall.get(f), size: 2 });
    expect(batches).toEqual([["k"], ["s2", "s4"], ["s3", "s1"]]);
    expect(survivorBatches({ survivors: ["s1", "s2"], priorKillers: [], wallMs: (f: string) => wall.get(f), size: 30 })).toEqual([["s2", "s1"]]);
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

describe("reuse of finished entries (spec §16.2 item 4)", () => {
  const base = { tree: "t1", file: "tests/a.test.ts", cases: ["c1"], mutants: [{ file: "src/a.ts", start: 1, end: 2, replacement: '""', survivors: ["tests/b.test.ts"] }],
    R: ["tests/b.test.ts", "tests/c.test.ts"], kMin: 3, M: 12, batchSize: 30, runTimeoutMs: undefined, node: "v24", vitest: "5.0.3", toolHash: "h1",
    coverageHash: "c1", outsideHash: "o1", witness: false };
  it("an equal input is an equal key; each input the verdict depends on changes it", () => {
    expect(resultKey(base)).toBe(resultKey({ ...base, R: [...base.R].reverse() }));
    const changes = [{ tree: "t2" }, { R: ["tests/b.test.ts"] }, { toolHash: "h2" }, { cases: ["c1", "c2"] }, { kMin: 2 },
      { mutants: [{ ...base.mutants[0], replacement: "true" }] }, { mutants: [{ ...base.mutants[0], survivors: [] }] },
      { coverageHash: "c2" }, { outsideHash: "o2" }, { witness: true }];
    for (const change of changes) expect(resultKey({ ...base, ...change }), JSON.stringify(change)).not.toBe(resultKey(base));
  });
  it("load-dependent inconclusive entries and unreached candidates are never stored", () => {
    const m = (outcome: string) => ({ outcome });
    expect(cacheable({ verdict: "redundant", mutants: [m("killed")] })).toBe(true);
    expect(cacheable({ verdict: "inconclusive", mutants: [m("killed")] })).toBe(true); // e.g. fewer than k_min kills
    for (const o of ["timeout", "flaky", "survivors-unfinished"]) expect(cacheable({ verdict: "inconclusive", mutants: [m("killed"), m(o)] }), o).toBe(false);
    expect(cacheable({ verdict: "not-reached", mutants: [] })).toBe(false);
  });
});

describe("survivor search only where a deletion is possible (spec §16.2 item 5)", () => {
  const k = (cases: string[]) => ({ outcome: "killed", cases, killedBy: null });
  it("searches only when the candidate alone already has k_min kills and every case killing, or with --witness", () => {
    expect(searchSurvivors({ caseIds: ["a", "b"], mutants: [k(["a"]), k(["b"]), k(["a"])], kMin: 3 })).toBe(true);
    expect(searchSurvivors({ caseIds: ["a", "b"], mutants: [k(["a"]), k(["b"])], kMin: 3 })).toBe(false); // < k_min
    expect(searchSurvivors({ caseIds: ["a", "b"], mutants: [k(["a"]), k(["a"]), k(["a"])], kMin: 3 })).toBe(false); // b silent
    expect(searchSurvivors({ caseIds: ["a", "b"], mutants: [k(["a"])], kMin: 3, witness: true })).toBe(true);
    expect(searchSurvivors({ caseIds: ["a"], mutants: [k(["a"]), k(["a"]), k(["a"]), { outcome: "timeout", cases: [] }], kMin: 3, witness: true })).toBe(false);
  });
  it("a killed mutant whose survivors were not searched is never a witness, and never counts toward redundant", () => {
    const skipped = { ...k(["a"]), survivorSearch: "skipped" };
    expect(verdictOf({ caseIds: ["a"], mutants: [skipped, skipped], kMin: 3 }).verdict).toBe("inconclusive");
    expect(verdictOf({ caseIds: ["a"], mutants: [skipped, skipped, skipped], kMin: 3 })).toMatchObject({ verdict: "inconclusive", reason: "a killed mutant was not searched in survivors" });
  });
});
