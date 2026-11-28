import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// #591: two guard tests read a file's output instead of importing it, so npm test's module graph never reached them and
// two red guards shipped on main. The table lives in one module so the selector and the pre-commit hook cannot drift.
const mod = (await import(/* @vite-ignore */ pathToFileURL(resolve("scripts/guardTests.mjs")).href)) as {
  guardTestsFor: (paths: string[]) => Array<{ path: string; test: string }>;
};

describe("the guard table (#591)", () => {
  it("maps the error registry and the schema onto the guards that read them", () => {
    expect(mod.guardTestsFor(["src/control/errors.ts"])).toEqual([{ path: "src/control/errors.ts", test: "tests/commands/drift.test.ts" }]);
    expect(mod.guardTestsFor(["src/control/migrations.ts"])).toEqual([{ path: "src/control/migrations.ts", test: "tests/control/artifactReclaim.test.ts" }]);
  });

  it("says nothing about a path no guard reads, and reports each path once", () => {
    expect(mod.guardTestsFor(["src/control/worker.ts", "docs/handoff/handoff.md"])).toEqual([]);
    expect(mod.guardTestsFor(["src/control/errors.ts", "src/control/errors.ts"])).toHaveLength(1);
  });
});

// The hook must run the guards when a guarded input is staged and stay silent otherwise; a hook that always runs them
// costs a full vitest start per commit, and one that never runs them is what shipped the red guards.
describe("the pre-commit guard trigger (#591)", () => {
  it("asks check-guards.mjs and blocks on its exit code without swallowing it", () => {
    const text = readFileSync(resolve("scripts/githooks/pre-commit"), "utf8");
    expect(text).toContain("node scripts/check-guards.mjs");
    expect(text).not.toMatch(/node scripts\/check-guards\.mjs[^\n]*\|\|/);
  });
});

// The selector and the hook must agree on which files are guarded. If they drift, the hook runs a guard the selector
// would not have selected (harmless but slow) or, worse, stops running one the selector still expects.
describe("the hook and the selector share one table (#591)", () => {
  it("test-affected.mjs imports guardTests.mjs instead of keeping its own copy", () => {
    const selector = readFileSync(resolve("scripts/test-affected.mjs"), "utf8");
    expect(selector).toContain('from "./guardTests.mjs"');
    expect(selector).not.toMatch(/const GUARD_FILES = \[/);
  });
});