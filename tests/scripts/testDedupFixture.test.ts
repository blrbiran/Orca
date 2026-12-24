// Test dedup tool end to end (spec docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md §9.2). A fixture
// repository is built at run time from tests/scripts/fixtures/test-dedup/*.fixture.ts (review I11) and the real CLI runs
// coverage, rank and evidence on it. Each fixture file stands for one way a wrong tool would delete a test that still
// carries weight; the verdicts below are the ones the spec requires.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";

const cli = resolve("scripts/test-dedup/cli.mjs");
const fixtures = resolve("tests/scripts/fixtures/test-dedup");
const work = mkdtempSync(join(tmpdir(), "test-dedup-fixture-"));
const repo = join(work, "repo");
const out = join(work, "out");
const SECRETS = ["fixture-credential-value-7f3a", "fixture-credential-value-9c1e"];
afterAll(() => rmSync(work, { recursive: true, force: true }));

const git = (args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
const snapshot = () => `${git(["status", "--porcelain", "--ignored"]).stdout}\n--\n${git(["diff"]).stdout}\n--\n${git(["rev-parse", "HEAD"]).stdout}`;
function tool(args: string[]) {
  // --load-wait-seconds 0: the criterion measures verdicts, not the machine; the fixture runs are small.
  // Two fake credentials in the tool's environment: no report or meta file may ever carry them (2026-12-09 leak).
  const env = { ...process.env, SOME_API_KEY: SECRETS[0], X_TOKEN: SECRETS[1] };
  const r = spawnSync(process.execPath, [cli, ...args, ...(args[0] === "rank" ? [] : ["--load-wait-seconds", "0"])], { cwd: repo, encoding: "utf8", env });
  writeFileSync(join(work, `${args[0]}.log`), r.stdout + r.stderr);
  return r;
}

type Mutant = { id: string; outcome: string; site: string; operator: string; killedBy: string | null; survivorSearch?: string; logs: string[] };
type Candidate = { file: string; verdict: string; reason: string; reused?: string; witness?: string; survivors?: string[]; rule9Shape?: string; mutants: Mutant[] };
let report: { candidates: Candidate[]; universe: { partiallyBlind: Array<{ file: string }>; skipped: string[] }; R: string[] };
let before = "";
let rerun: typeof report & { vitestRuns: number };
let leanReport: { candidates: Candidate[] };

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
    // --witness: these criteria name unique witnesses, which spec §16.2 item 5 otherwise does not search for.
    ["evidence", "--out", out, "--m", "6", "--run-timeout-ms", "20000", "--witness"],
  ];
  const read = () => JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  for (const step of steps) {
    const r = tool(step);
    if (r.status !== 0) throw new Error(`test-dedup ${step[0]} exited ${r.status}:\n${r.stdout}${r.stderr}`);
  }
  report = read();
  // Spec §16.2 item 4: the same evidence again, under another id, reuses every finished entry.
  const again = tool(["evidence", "--out", out, "--m", "6", "--run-timeout-ms", "20000", "--witness", "--id", "rerun"]);
  if (again.status !== 0) throw new Error(`evidence rerun exited ${again.status}:\n${again.stdout}${again.stderr}`);
  rerun = read();
  // Spec §16.2 item 5: without --witness a file that cannot be redundant gets no survivor run.
  const lean = tool(["evidence", "--out", out, "--m", "6", "--run-timeout-ms", "20000", "--id", "lean", "--only", "tests/sameLines.test.ts"]);
  if (lean.status !== 0) throw new Error(`evidence lean exited ${lean.status}:\n${lean.stdout}${lean.stderr}`);
  leanReport = read();
}, loadScaledMs(1_800_000));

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
    // spawns: node directly; shNode: node under sh with its own env; shNodeAsync: promisify(execFile) (§14 C1);
    // execNode: exec's callback form (§14 I4); worker: a Worker, blinding by rule (§14 I4 (o)).
    expect(report.universe.partiallyBlind.map((p) => p.file).sort()).toEqual(
      ["tests/execNode.test.ts", "tests/shNode.test.ts", "tests/shNodeAsync.test.ts", "tests/spawns.test.ts", "tests/worker.test.ts"]);
    expect(of("spawns.test.ts")).toBeUndefined();
  });

  it("a shell blinds through the node process its tree started, not through its own name (spec §13-§14)", () => {
    type Call = { api: string; blinding: boolean; node: { execArgv: string[] } | null };
    const cov = JSON.parse(readFileSync(join(out, "coverage.json"), "utf8")) as Record<string, { status: string; partiallyBlind: boolean; blindingSpawns: Call[] }>;
    const sh = cov["tests/shNode.test.ts"]!;
    // Green in both runs: the caller's own NODE_OPTIONS (--require marker) still loads beside the injected one (I4 (q)).
    expect(sh.status).toBe("green");
    expect(sh.blindingSpawns.find((c) => c.api === "spawnSync")?.node?.execArgv).toContain("-e");
    // A shell with metacharacters whose tree started no node is not blind, and it is a survivor.
    expect(cov["tests/shPlain.test.ts"]).toMatchObject({ status: "green", partiallyBlind: false });
    expect(report.R).toContain("tests/shPlain.test.ts");
    // Two calls sharing one options object: neither it nor process.env was changed (green under the probe, §14 I2).
    expect(cov["tests/shared.test.ts"]).toMatchObject({ status: "green", partiallyBlind: false });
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

  it("a candidate scope narrows the candidates, never the survivors (spec §15, P2)", () => {
    // Run after the report above was written; rank rewrites only rank.json.
    expect(tool(["rank", "--out", out, "--candidate-scope", "tests/base.test.ts"]).status).toBe(0);
    const rank = JSON.parse(readFileSync(join(out, "rank.json"), "utf8")) as { accepted: Array<{ file: string }>; R: string[] };
    expect(rank.accepted.map((a) => a.file)).toEqual(["tests/base.test.ts"]);
    expect(rank.R).toContain("tests/dup.test.ts");
  });

  it("a second evidence run reuses every finished, load-independent entry with the same verdict (spec §16.2 item 4)", () => {
    const loadDependent = new Set(["timeout", "flaky", "survivors-unfinished"]);
    for (const c of report.candidates) {
      const again = rerun.candidates.find((x) => x.file === c.file)!;
      expect(again.verdict, c.file).toBe(c.verdict);
      const reusable = !(c.verdict === "inconclusive" && c.mutants.some((m) => loadDependent.has(m.outcome)));
      expect(typeof again.reused === "string", c.file).toBe(reusable);
    }
    // Not vacuous: a redundant and a unique entry were among the reused.
    expect(rerun.candidates.filter((c) => c.reused).map((c) => c.verdict)).toEqual(expect.arrayContaining(["redundant", "unique"]));
  });

  it("without --witness, a file that cannot be redundant runs no survivor and is inconclusive, not unique (spec §16.2 item 5)", () => {
    const first = of("sameLines.test.ts")!;
    expect(first.verdict).toBe("unique"); // with --witness
    const lean = leanReport.candidates.find((c) => c.file === "tests/sameLines.test.ts")!;
    expect(lean.verdict).toBe("inconclusive");
    const killed = lean.mutants.filter((m) => m.outcome === "killed");
    expect(killed.length).toBeGreaterThan(0);
    for (const m of killed) expect(m.survivorSearch).toBe("skipped");
    expect(lean.mutants.flatMap((m) => m.logs).filter((l) => /-(survivors|control)\.log$/.test(l))).toEqual([]);
  });

  it("records no credential from its environment in meta.json, report.json, the cache or the run logs (only an allowlist of names)", () => {
    const under = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(join(d, e.name)) : [join(d, e.name)]));
    const files = [join(out, "meta.json"), join(out, "report.json"), ...under(join(out, "cache")), ...under(join(out, "runs")).filter((f) => f.endsWith(".log"))];
    expect(under(join(out, "cache")).length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const needle of [...SECRETS, "SOME_API_KEY", "X_TOKEN"]) expect(text.includes(needle), `${file} contains ${needle}`).toBe(false);
    }
    // Not vacuous: the recorded env exists and carries an allowlisted name.
    expect(Object.keys(JSON.parse(readFileSync(join(out, "report.json"), "utf8")).env)).toContain("PATH");
  });

  it("validates its own report, and leaves the source repository byte-identical, ignored files included", () => {
    expect(tool(["validate", "--report", join(out, "report.json")]).status).toBe(0);
    expect(snapshot()).toBe(before);
  });
});
