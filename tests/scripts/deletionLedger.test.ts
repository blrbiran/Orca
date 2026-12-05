// Four-repository master design §9 + Appendix D (#660): a removal is evidence, not an opinion. Every criterion below
// builds a small tree with a ledger and the files it names, so the script is exercised end to end, not mocked.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const script = resolve("scripts/check-deletion-ledger.mjs");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

function tree(ledger: unknown, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "deletion-ledger-"));
  roots.push(root);
  mkdirSync(join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "scripts", "check-deletion-ledger.mjs"), readFileSync(script, "utf8"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  mkdirSync(join(root, "docs", "superpowers"), { recursive: true });
  writeFileSync(join(root, "docs", "superpowers", "deletion-ledger.json"), JSON.stringify(ledger, null, 2));
  writeFileSync(join(root, "docs", "proof.log"), "evidence");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}
const run = (root: string) => {
  const r = spawnSync(process.execPath, [join(root, "scripts", "check-deletion-ledger.mjs"), "--json"], { cwd: root, encoding: "utf8" });
  return { status: r.status, report: r.stdout.length > 0 ? JSON.parse(r.stdout) : null, stderr: r.stderr };
};
const base = { id: "e1", slice: "649" };

describe("the deletion ledger refuses what is not proved", () => {
  it("accepts a retired behaviour with a caller inventory, a rollback matrix and an absent path", () => {
    const root = tree([{ ...base, rule: "retired-behaviour", removed: ["src/round.ts"], removed_with_implementation: true,
      caller_inventory: { command: "rg", commit: "abcdef1", log: "docs/proof.log" },
      rollback: { command: "node drill.mjs", commit: "abcdef1", log: "docs/proof.log" } }], {});
    expect(run(root).status, JSON.stringify(run(root).report)).toBe(0);
  });

  it("accepts a symbol retirement in a file that stays, and refuses the same file when the symbol is still declared", () => {
    const entry = { ...base, rule: "retired-behaviour", removed: ["src/service.ts#runRound"], removed_with_implementation: true,
      caller_inventory: { command: "rg", commit: "abcdef1", log: "docs/proof.log" },
      rollback: { command: "node drill.mjs", commit: "abcdef1", log: "docs/proof.log" } };
    const gone = tree([entry], { "src/service.ts": "export class ControlService { }\n" });
    expect(run(gone).status).toBe(0);
    const present = tree([entry], { "src/service.ts": "export class ControlService { runRound() {} }\n" });
    const refused = run(present);
    expect(refused.status).toBe(1);
    expect(refused.report.problems.join("\n")).toContain("symbol still declared: runRound");
  });

  it("refuses a removed path that still exists, a missing log, and a missing implementation flag", () => {
    const still = tree([{ ...base, rule: "retired-behaviour", removed: ["src/still.ts"], removed_with_implementation: true,
      caller_inventory: { command: "rg", commit: "abcdef1", log: "docs/proof.log" },
      rollback: { command: "node drill.mjs", commit: "abcdef1", log: "docs/proof.log" } }], { "src/still.ts": "" });
    expect(run(still).status).toBe(1);
    expect(run(still).report.problems.join("\n")).toContain("still present: src/still.ts");
    const noLog = tree([{ ...base, rule: "retired-behaviour", removed: ["src/gone.ts"], removed_with_implementation: true,
      caller_inventory: { command: "rg", commit: "abcdef1", log: "docs/absent.log" },
      rollback: { command: "node drill.mjs", commit: "abcdef1", log: "docs/proof.log" } }], {});
    expect(run(noLog).status).toBe(1);
    expect(run(noLog).report.problems.join("\n")).toContain("does not exist: docs/absent.log");
    const noFlag = tree([{ ...base, rule: "retired-behaviour", removed: ["src/gone.ts"],
      caller_inventory: { command: "rg", commit: "abcdef1", log: "docs/proof.log" },
      rollback: { command: "node drill.mjs", commit: "abcdef1", log: "docs/proof.log" } }], {});
    expect(run(noFlag).report.problems.join("\n")).toContain("removed_with_implementation");
  });

  it("accepts a still-supported removal with a survivor and a two-sided mutation, and refuses a one-sided one", () => {
    const entry = { ...base, rule: "still-supported", removed: ["tests/duplicate.test.ts"],
      survivor: ["tests/survivor.test.ts"],
      mutation: { file: "src/feature.ts", change: "drop the guard", removed_test_red: true, survivor_red: true },
      evidence: { command: "vitest run", commit: "abcdef1", log: "docs/proof.log" } };
    const files = { "tests/survivor.test.ts": "", "src/feature.ts": "" };
    expect(run(tree([entry], files)).status).toBe(0);
    const oneSided = tree([{ ...entry, mutation: { ...entry.mutation, survivor_red: false } }], files);
    const refused = run(oneSided);
    expect(refused.status).toBe(1);
    expect(refused.report.problems.join("\n")).toContain("survivor_red");
  });

  it("refuses a survivor that does not exist, an unknown rule, and a non-empty ledger that is not an array", () => {
    const entry = { ...base, rule: "still-supported", removed: ["tests/a.test.ts"], survivor: ["tests/absent.test.ts"],
      mutation: { file: "src/feature.ts", change: "x", removed_test_red: true, survivor_red: true },
      evidence: { command: "vitest run", commit: "abcdef1", log: "docs/proof.log" } };
    const missing = tree([entry], { "src/feature.ts": "" });
    expect(run(missing).report.problems.join("\n")).toContain("survivor does not exist");
    const unknown = tree([{ ...base, rule: "cleanup", removed: ["src/x.ts"] }], {});
    expect(run(unknown).report.problems.join("\n")).toContain("unknown rule");
    const notArray = tree({ entries: [] }, {});
    expect(run(notArray).status).toBe(1);
    expect(run(notArray).report.problems.join("\n")).toContain("JSON array");
  });
});
// The real ledger is the one that matters: the fixture criteria above prove the script's rules, this proves the
// committed ledger is valid right now, so a broken entry cannot land and only the fixtures stay green.
describe("the committed ledger", () => {
  it("passes its own gate", () => {
    const r = spawnSync(process.execPath, [script, "--json"], { cwd: resolve("."), encoding: "utf8" });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).ok).toBe(true);
  });
});
