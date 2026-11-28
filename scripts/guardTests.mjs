/**
 * #591: two guard tests read a file's *output* and never import it, so no module graph edge reaches them:
 * `tests/commands/drift.test.ts` compares the generated docs with the error registry, and
 * `tests/control/artifactReclaim.test.ts` walks ARTIFACT_HOLDER_TABLES against the schema. Both were red on main for a
 * commit that npm test did not select them for.
 *
 * The table lives here, not in the selector, so the pre-commit hook and `scripts/test-affected.mjs` cannot drift.
 */
const GUARD_FILES = [
  { path: "src/control/errors.ts", test: "tests/commands/drift.test.ts" },
  { path: "src/control/migrations.ts", test: "tests/control/artifactReclaim.test.ts" },
];

/** The guards a staged path activates, one entry per guarded path, duplicates collapsed. */
export function guardTestsFor(paths) {
  const wanted = new Set(paths);
  return GUARD_FILES
    .filter((entry) => wanted.has(entry.path))
    .map((entry) => ({ path: entry.path, test: entry.test }));
}
