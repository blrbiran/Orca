import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// #591: two guard tests read a file's output instead of importing it, so npm test's module graph never reached them and
// two red guards shipped on main. The table lives in one module so the selector and the pre-commit hook cannot drift.
const mod = (await import(/* @vite-ignore */ pathToFileURL(resolve("scripts/guardTests.mjs")).href)) as {
  guardTestsFor: (paths: string[]) => Array<{ path: string; test: string }>;
  treeScansFor: (paths: string[]) => Array<{ path: string; test: string }>;
  TREE_SCANS: ReadonlyArray<{ path: string; test: string }>;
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

  // #601: a registry row's summary is copied into the generated references, so a domain file change staled them and the
  // guard that would catch it was never selected. #602: the panel text allow-list is checked against a script's output.
  it("selects the generator's guard from any registry domain file, package.json, and the panel scanner's inputs", () => {
    expect(mod.guardTestsFor(["src/commands/domains/settings.ts"])).toEqual([{ path: "src/commands/domains/settings.ts", test: "tests/commands/drift.test.ts" }]);
    expect(mod.guardTestsFor(["package.json"])).toEqual([{ path: "package.json", test: "tests/commands/drift.test.ts" }]);
    expect(mod.guardTestsFor(["web/src/GroupFullSuiteWarning.tsx"])).toEqual([{ path: "web/src/GroupFullSuiteWarning.tsx", test: "tests/panel/scanPanelText.test.ts" }]);
    expect(mod.guardTestsFor(["scripts/scan-panel-text.mjs"])).toEqual([{ path: "scripts/scan-panel-text.mjs", test: "tests/panel/scanPanelText.test.ts" }]);
  });

  it("selects the cache eligibility guard when the graph criterion alone changes", () => {
    expect(mod.guardTestsFor(["tests/scheduler/graph.test.ts"])).toEqual([
      { path: "tests/scheduler/graph.test.ts", test: "tests/scripts/testResultsCache.test.ts" },
    ]);
  });

  // #644: the criterion's closure reaches src/scheduler/graph.ts, so changing that source can flip eligibility while both
  // the import graph (its importers are selected) and the runtime (unchanged) look fine to every other reader.
  it("selects the cache eligibility guard when the graph source changes", () => {
    expect(mod.guardTestsFor(["src/scheduler/graph.ts"])).toEqual([
      { path: "src/scheduler/graph.ts", test: "tests/scripts/testResultsCache.test.ts" },
    ]);
  });

  it("a prefix entry matches below the directory and nothing outside it", () => {
    expect(mod.guardTestsFor(["src/commands/domains/reads.ts"])).toHaveLength(1);
    expect(mod.guardTestsFor(["src/commands-other/x.ts"])).toEqual([]);
    expect(mod.guardTestsFor(["web/src2/x.tsx"])).toEqual([]);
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

// 2026-12-24: npm test did not select asPerson.test.ts for a change that broke it, because it reads src/ and imports little.
describe("tests that scan a source directory are selected by any change below it", () => {
  // How this repository's tests name a source tree they list: join(ROOT, "src"), resolve("src"), files("src"), "../../src".
  const NAMES_TREE = /(?:resolve|files|sources|literals|walk|scan)\("(?:web\/)?src"\)|join\([^)\n]*(?:ROOT|import\.meta\.dirname)[^)\n]*"src"\)|new URL\("(?:\.\.\/)+src\/?"|"\.\.\/\.\.\/src"|\["src\/[a-z]+"(?:, "src\/[a-z]+")*\]\.flatMap|\["src", "web\/src"\]/;
  const testFiles = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.test\.tsx?$/.test(name)).map((name) => join(dir, name));

  it("every scan is in the table, and every entry exists", () => {
    const listed = new Set(mod.TREE_SCANS.map((entry) => entry.test));
    const scans = [...testFiles("tests"), ...testFiles("web/tests")].filter((file) => {
      const text = readFileSync(file, "utf8");
      return text.includes("readdirSync(") && NAMES_TREE.test(text) && file !== "tests/scripts/guardTests.test.ts";
    });
    // The one entry that lists no directory: it counts what a child process loads from src/.
    expect([...scans, "tests/commands/startupLoadSet.test.ts"].sort()).toEqual([...listed].sort());
    for (const file of listed) expect(existsSync(file), file).toBe(true);
  });

  it("a change under src/ or web/src/ selects the scan of printed commands; one elsewhere selects none", () => {
    expect(mod.treeScansFor(["src/panel/server.ts"]).map((row) => row.test)).toContain("tests/control/asPerson.test.ts");
    expect(mod.treeScansFor(["web/src/locales/en.ts"]).map((row) => row.test)).toEqual(expect.arrayContaining(["tests/control/asPerson.test.ts", "web/tests/tailwind.test.ts"]));
    expect(mod.treeScansFor(["src2/a.ts", "docs/a.md"])).toEqual([]);
  });
});
