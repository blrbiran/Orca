// Test dedup tool end to end (spec docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md §9.2). A fixture
// repository is built at run time from tests/scripts/fixtures/test-dedup/*.fixture.ts (review I11) and the real CLI runs
// coverage, rank and evidence on it. Each fixture file stands for one way a wrong tool would delete a test that still
// carries weight; the verdicts below are the ones the spec requires.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = resolve("scripts/test-dedup/cli.mjs");
const fixtures = resolve("tests/scripts/fixtures/test-dedup");
const work = mkdtempSync(join(tmpdir(), "test-dedup-fixture-"));
const repo = join(work, "repo");
const out = join(work, "out");
afterAll(() => rmSync(work, { recursive: true, force: true }));

const git = (args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
const snapshot = () => `${git(["status", "--porcelain", "--ignored"]).stdout}\n--\n${git(["diff"]).stdout}\n--\n${git(["rev-parse", "HEAD"]).stdout}`;
function tool(args: string[]) {
  // --load-wait-seconds 0: the criterion measures verdicts, not the machine; the fixture runs are small.
  const r = spawnSync(process.execPath, [cli, ...args, ...(args[0] === "rank" ? [] : ["--load-wait-seconds", "0"])], { cwd: repo, encoding: "utf8" });
  writeFileSync(join(work, `${args[0]}.log`), r.stdout + r.stderr);
  return r;
}

type Mutant = { id: string; outcome: string; site: string; operator: string; killedBy: string | null };
type Candidate = { file: string; verdict: string; reason: string; witness?: string; survivors?: string[]; rule9Shape?: string; mutants: Mutant[] };
let report: { candidates: Candidate[]; universe: { partiallyBlind: Array<{ file: string }>; skipped: string[] }; R: string[] };
let before = "";

beforeAll(() => {
  mkdirSync(repo);
  for (const name of readdirSync(fixtures).filter((f) => f.endsWith(".fixture.ts"))) {
    const target = join(repo, name.replace(/\.fixture\.ts$/, ".ts").replaceAll("__", "/"));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(fixtures, name), target);
  }
  writeFileSync(join(repo, "package.json"), '{"type":"module"}\n');
  writeFileSync(join(repo, ".gitignore"), "node_modules\n");
  symlinkSync(resolve("node_modules"), join(repo, "node_modules"));
  git(["init", "--quiet"]);
  git(["add", "-A"]);
  git(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture"]);
  before = snapshot();
  const steps = [
    ["coverage", "--scope", "tests", "--out", out, "--link-node-modules", "--per-case"],
    ["rank", "--out", out],
    ["evidence", "--out", out, "--m", "6", "--run-timeout-ms", "20000"],
  ];
  for (const step of steps) {
    const r = tool(step);
    if (r.status !== 0) throw new Error(`test-dedup ${step[0]} exited ${r.status}:\n${r.stdout}${r.stderr}`);
  }
  report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
}, 1_800_000);

const of = (file: string) => report.candidates.find((c) => c.file === `tests/${file}`);

describe("test-dedup on the fixture repository", () => {
  it("of two identical files deletes exactly one, naming the other as the survivor", () => {
    const pair = ["base.test.ts", "dup.test.ts"].map(of);
    const redundant = pair.filter((c) => c?.verdict === "redundant");
    expect(redundant, JSON.stringify(pair)).toHaveLength(1);
    const other = redundant[0]!.file === "tests/base.test.ts" ? "tests/dup.test.ts" : "tests/base.test.ts";
    expect(redundant[0]!.survivors).toEqual([other]);
    expect(report.R).toContain(other);
  });

  it("same lines, different observable: unique, with an assertion-guided witness (coverage subset is not redundancy)", () => {
    const c = of("sameLines.test.ts");
    expect(c?.verdict, JSON.stringify(c)).toBe("unique");
    expect(c!.mutants.find((m) => m.id === c!.witness)?.site).toBe("assertion");
  });

  it("an assertion before the call kills nothing and is named as the Rule 9 shape", () => {
    expect(of("vacuous.test.ts")).toMatchObject({ verdict: "no-kill", rule9Shape: "asserts before it calls" });
  });

  it("a file that starts a node child is partially blind and never a candidate (review C3)", () => {
    expect(report.universe.partiallyBlind.map((p) => p.file)).toEqual(["tests/spawns.test.ts"]);
    expect(of("spawns.test.ts")).toBeUndefined();
  });

  it("a file whose cases never ran is skipped and never a candidate", () => {
    expect(report.universe.skipped).toEqual(["tests/skipped.test.ts"]);
    expect(of("skipped.test.ts")).toBeUndefined();
  });

  it("a case that kills nothing keeps its file (review C1)", () => {
    const c = of("multi.test.ts");
    expect(c?.verdict, JSON.stringify(c)).toBe("inconclusive");
    expect(c!.reason).toContain("case(s) with no kill");
  });

  it("a mutant that makes the candidate loop forever is inconclusive at the wall cap (review C4)", () => {
    const c = of("slow.test.ts");
    expect(c).toMatchObject({ verdict: "inconclusive", reason: "a candidate run hit the wall cap" });
  });

  it("the #660 shape: a dropped top-level array element is the witness that keeps the file (review C2, I3)", () => {
    const c = of("prompt.test.ts");
    expect(c?.verdict, JSON.stringify(c)).toBe("unique");
    expect(c!.mutants.find((m) => m.id === c!.witness)).toMatchObject({ site: "assertion", operator: "delete-element" });
  });

  it("a case's own beforeEach and afterEach are in the case's coverage, not in the file's load (spec §3.1)", () => {
    const dir = join(out, "coverage");
    const rec = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))).find((r) => r.file === "tests/hooks.test.ts");
    type Segs = Record<string, Array<[number, number]>>;
    const [only] = Object.values(rec.cases) as Array<{ scripts: Segs }>;
    const load = rec.load.scripts as Segs;
    expect(Object.keys(only.scripts).map((k) => k.slice(0, k.indexOf("@"))).sort()).toEqual(["src/hookA.ts", "src/hookB.ts"]);
    // The modules' top level ran at import (load); the function bodies ran inside the case window only.
    for (const [key, segs] of Object.entries(only.scripts)) {
      const overlaps = (load[key] ?? []).some(([s, e]) => segs.some(([cs, ce]) => cs < e && s < ce));
      expect(overlaps, key).toBe(false);
    }
  });

  it("validates its own report, and leaves the source repository byte-identical, ignored files included", () => {
    expect(tool(["validate", "--report", join(out, "report.json")]).status).toBe(0);
    expect(snapshot()).toBe(before);
  });
});
