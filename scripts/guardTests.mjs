/**
 * #591: guard tests read a file's *output* and never import it, so no module graph edge reaches them:
 * `tests/commands/drift.test.ts` compares the generated docs with the error registry, and
 * `tests/control/artifactReclaim.test.ts` walks ARTIFACT_HOLDER_TABLES against the schema. Both were red on main for a
 * commit that npm test did not select them for.
 *
 * #601/#602: two more guards had the same blind spot, and both shipped a red tree. A registry row's text is copied into
 * `skills/orca-control/references/*.md` by `npm run gen:cli-docs`, so any change under `src/commands/` can stale them --
 * a path table cannot list every domain file, so an entry ending in `/` matches that prefix. A user-visible literal in
 * `web/src` has to be added to the allow-list in `tests/panel/scanPanelText.test.ts`, and the scanner that finds it is a
 * script, not a module the test imports.
 *
 * The table lives here, not in the selector, so the pre-commit hook and `scripts/test-affected.mjs` cannot drift.
 */
import { lstatSync } from "node:fs";
import { join } from "node:path";

const GUARD_FILES = [
  { path: "src/control/errors.ts", test: "tests/commands/drift.test.ts" },
  { path: "src/control/migrations.ts", test: "tests/control/artifactReclaim.test.ts" },
  // #660: the deletion ledger and its gate. A ledger edit or a script edit selects the test that validates the
  // committed ledger, not only the fixtures.
  { path: "docs/superpowers/deletion-ledger.json", test: "tests/scripts/deletionLedger.test.ts" },
  { path: "scripts/check-deletion-ledger.mjs", test: "tests/scripts/deletionLedger.test.ts" },
  // #601: `generateDocs` reads REGISTRY, which is assembled from `src/commands/domains/*`, plus package.json's version.
  { path: "src/commands/", test: "tests/commands/drift.test.ts" },
  { path: "package.json", test: "tests/commands/drift.test.ts" },
  // #602: the allow-list is checked against the scanner's output over `web/src`.
  { path: "web/src/", test: "tests/panel/scanPanelText.test.ts" },
  { path: "scripts/scan-panel-text.mjs", test: "tests/panel/scanPanelText.test.ts" },
  // #644: cache eligibility reads the graph criterion's import closure without importing the test module. That closure
  // reaches `src/scheduler/graph.ts`, so a change there can cancel the criterion's eligibility (a type import of a module
  // that spawns, say) while the runtime and the cycle gate both pass -- two readers the mirror selection does not cover.
  { path: "src/scheduler/graph.ts", test: "tests/scripts/testResultsCache.test.ts" },
  { path: "tests/scheduler/graph.test.ts", test: "tests/scripts/testResultsCache.test.ts" },
];

/**
 * Tests that read a whole source directory and judge what they find there: any file below the prefix can turn them red, and
 * no import edge says so. A batch merged on 2026-12-24 printed a command without `--as-person`, and only test:full saw it.
 * The selector reads this table; the pre-commit hook does not (the scans take about 25 s together, once per gate).
 * `tests/scripts/guardTests.test.ts` finds a new scan that is missing here.
 */
export const TREE_SCANS = [
  ...["asPerson", "groupWriteBoundary", "importEachModule", "outboxKinds", "recordPruneRegistry", "artifactReclaim"]
    .map((name) => ({ path: "src/", test: `tests/control/${name}.test.ts` })),
  // Counts the source files a CLI start loads, in a child process, so no import names them: twice its limit was passed unseen.
  { path: "src/", test: "tests/commands/startupLoadSet.test.ts" },
  { path: "src/commands/", test: "tests/commands/resultWalk.test.ts" },
  { path: "src/agents/", test: "tests/commands/resultWalk.test.ts" },
  { path: "web/src/", test: "tests/control/asPerson.test.ts" },
  { path: "web/src/", test: "tests/panel/webPathsResolve.test.ts" },
  { path: "web/src/", test: "web/tests/tailwind.test.ts" },
];

const matches = (entry, path) => entry.path.endsWith("/") ? path.startsWith(entry.path) : path === entry.path;

export function regularGuardAt(root, test) {
  return lstatSync(join(root, test), { throwIfNoEntry: false })?.isFile() === true;
}

/** The guards a staged path activates, one entry per guarded path, duplicates collapsed. */
export function guardTestsFor(paths) {
  const out = [];
  for (const path of new Set(paths)) {
    // A guard that is itself changed (including removed) is also an input to the route.
    const tests = new Set(GUARD_FILES.filter((entry) => matches(entry, path) || entry.test === path).map((entry) => entry.test));
    for (const test of tests) out.push({ path, test });
  }
  return out;
}

/** Each tree scan the changed paths reach, once, with the first path that reaches it. */
export function treeScansFor(paths) {
  const out = new Map();
  for (const path of paths) for (const entry of TREE_SCANS) if (matches(entry, path) && !out.has(entry.test)) out.set(entry.test, path);
  return [...out].map(([test, path]) => ({ path, test }));
}
