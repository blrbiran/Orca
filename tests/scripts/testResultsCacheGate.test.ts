import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * R10-A (spec 2026-12-10-content-addressed-test-results-design.md §7–§8): the gate reuses a file's green when nothing
 * it reads moved, and re-runs it when a transitive import or a named fixture moves. Each case drives the real
 * `scripts/test-affected.mjs` against a throwaway repo, so the partition, the "never ran" rule and the printed counts
 * are exercised together.
 */
const REPO = join(import.meta.dirname, "..", "..");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A tiny repository whose two tests import a shared module, so the closure and the fixture scan both matter. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "r10-gate-"));
  dirs.push(root);
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });
  mkdirSync(join(root, "tests", "fixtures"), { recursive: true });
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "setup"), { recursive: true });
  // The gate resolves `vitest` for the child run and `typescript` for its web-program probe from the fixture root;
  // linkRuntime() symlinks both from REPO, so the fixture never copies a store.
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fx", private: true, scripts: { test: "node scripts/test-affected.mjs", typecheck: "true" } }));
  writeFileSync(join(root, "package-lock.json"), "{}\n");
  writeFileSync(join(root, "vitest.config.ts"), 'export default { test: { environment: "node", include: ["tests/**/*.test.ts"] } };\n');
  writeFileSync(join(root, "setup", "noop.ts"), "\n");
  // The fixture's own gate is a copy of the real one plus its two helpers, so it runs the same code under test.
  for (const f of ["test-affected.mjs", "testResultsCache.mjs", "gateShared.mjs", "guardTests.mjs", "testPrerequisites.mjs", "failureBuckets.mjs"]) {
    writeFileSync(join(root, "scripts", f), readFileSync(join(REPO, "scripts", f), "utf8"));
  }
  writeFileSync(join(root, "tests", "a.test.ts"), 'import { expect, it } from "vitest";\nimport { value } from "../src/shared.js";\nit("a", () => { expect(value()).toBe(1); });\n');
  writeFileSync(join(root, "tests", "b.test.ts"), 'import { expect, it } from "vitest";\nimport { fixtureValue } from "../src/other.js";\nit("b", () => { expect(fixtureValue()).toBe(2); });\n');
  writeFileSync(join(root, "tests", "fixtures", "x.json"), '{"n":2}\n');
  writeFileSync(join(root, "src", "shared.ts"), 'import { leaf } from "./leaf.js";\nexport const value = () => leaf();\n');
  writeFileSync(join(root, "src", "leaf.ts"), "export const leaf = () => 1;\n");
  writeFileSync(join(root, "src", "other.ts"), 'import { readFileSync } from "node:fs";\nexport const fixtureValue = () => (JSON.parse(readFileSync(new URL("../tests/fixtures/x.json", import.meta.url), "utf8")) as { n: number }).n;\n');
  // #682: the gate looks for main; exercise the fixture even when Git would default to another branch.
  const init = spawnSync("git", ["-c", "init.defaultBranch=master", "init", "-q", "-b", "main"], { cwd: root, encoding: "utf8" });
  expect(init.status, init.stderr).toBe(0);
  spawnSync("git", ["config", "user.email", "t@example.com"], { cwd: root });
  spawnSync("git", ["config", "user.name", "t"], { cwd: root });
  spawnSync("git", ["add", "-A"], { cwd: root });
  spawnSync("git", ["commit", "-qm", "fixture"], { cwd: root });
  return root;
}
/** A vitest, TypeScript and a node available inside the fixture, without copying the real node_modules. */
function linkRuntime(root: string): void {
  spawnSync("ln", ["-s", join(REPO, "node_modules", "vitest"), join(root, "node_modules", "vitest")]);
  spawnSync("ln", ["-s", join(REPO, "node_modules", ".bin"), join(root, "node_modules", ".bin")]);
  spawnSync("ln", ["-s", join(REPO, "node_modules", "@vitest"), join(root, "node_modules", "@vitest")]);
  spawnSync("ln", ["-s", join(REPO, "node_modules", "vite"), join(root, "node_modules", "vite")]);
  // The copied gate requires `typescript` from the fixture root to probe whether a changed src file is in the web program.
  spawnSync("ln", ["-s", join(REPO, "node_modules", "typescript"), join(root, "node_modules", "typescript")]);
}
function gate(root: string, args: string[] = ["--full"]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(root, "scripts", "test-affected.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(REPO, "node_modules", ".bin")}:${process.env.PATH}`, ORCA_GATE_LOCK: join(root, "gate.lock"), TMPDIR: join(root, "tmp") },
    timeout: 180_000,
  });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
function dirty(root: string, rel: string, text: string): void { writeFileSync(join(root, rel), text); }

describe("the gate reuses and invalidates", () => {
  it("reuses an unchanged file after a run and re-runs one whose transitive import moved", () => {
    const root = fixture();
    linkRuntime(root);
    mkdirSync(join(root, "tmp"), { recursive: true });
    // First gate: both run, nothing is reused.
    const first = gate(root);
    expect(first.status, first.out).toBe(0);
    expect(first.out).toMatch(/reused 0/);
    // Leave the tree dirty so the whole-tree green stamp cannot short-circuit (spec §8 criterion 2).
    dirty(root, "src/leaf.ts", "export const leaf = () => 1; // touched\n");
    const second = gate(root);
    expect(second.status, second.out).toBe(0);
    // tests/a.test.ts reaches leaf.ts, so its key moved; tests/b.test.ts does not, so it is reused.
    expect(second.out).toMatch(/reused 1 test files/);
    expect(second.out).toMatch(/reused root tests\/b\.test\.ts/);
    expect(second.out).not.toMatch(/reused root tests\/a\.test\.ts/);
  }, loadScaledMs(200_000));

  it("re-runs a file when a fixture it names changes", () => {
    const root = fixture();
    linkRuntime(root);
    mkdirSync(join(root, "tmp"), { recursive: true });
    expect(gate(root).status).toBe(0);
    dirty(root, "tests/fixtures/x.json", '{"n":3}\n');
    const second = gate(root);
    // b.test.ts reads the fixture: its key moved. a.test.ts is reused.
    expect(second.out).not.toMatch(/reused root tests\/b\.test\.ts/);
    expect(second.out).toMatch(/reused root tests\/a\.test\.ts/);
  }, loadScaledMs(200_000));

  it("--force ignores the cache", () => {
    const root = fixture();
    linkRuntime(root);
    mkdirSync(join(root, "tmp"), { recursive: true });
    expect(gate(root).status).toBe(0);
    dirty(root, "src/leaf.ts", "export const leaf = () => 1; // touched\n");
    const forced = gate(root, ["--full", "--force"]);
    expect(forced.out).toMatch(/reused 0 test files/);
  }, loadScaledMs(200_000));
});
