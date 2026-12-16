#!/usr/bin/env node
/**
 * #591: when a staged change can break a guard test that reads its output (never imports it), run that guard now. Two red
 * guards reached main because npm test's module graph could not see them and test:full was unreadable. Both take well
 * under a second, so paying for them per commit is cheaper than a gate nobody can read.
 *
 * Usage: node scripts/check-guards.mjs            (staged paths, from `git diff --cached --name-only`)
 *        node scripts/check-guards.mjs --paths a b  (explicit paths; used by the criterion)
 */
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { guardTestsFor, regularGuardAt } from "./guardTests.mjs";

const root = resolve(import.meta.dirname, "..");

function git(args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`check-guards: git ${args[0]} failed: ${r.error?.message ?? r.stderr.trim()}`);
    process.exit(2);
  }
  return r.stdout.split("\0").filter(Boolean);
}

const flagAt = process.argv.indexOf("--paths");
// A delete plus add covers both sides of a rename without a similarity walk.
const paths = flagAt === -1 ? git(["diff", "--cached", "--no-renames", "--name-only", "-z"]) : process.argv.slice(flagAt + 1);
const routes = guardTestsFor(paths);
const guards = [...new Set(routes.map((entry) => entry.test))];
if (guards.length === 0) process.exit(0);

const staged = new Map(flagAt === -1 ? git(["ls-files", "--stage", "-z", "--", ...guards]).flatMap((line) => {
  const match = /^(100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t(.+)$/s.exec(line);
  return match ? [[match[3], match[2]]] : [];
}) : []);
for (const test of guards) {
  if (!regularGuardAt(root, test) || (flagAt === -1 && !staged.has(test))) {
    console.error(`check-guards: guard-unavailable: ${test} must be a regular test file${flagAt === -1 ? " in the index and worktree" : ""}`);
    process.exit(2);
  }
  if (flagAt === -1) {
    const oid = staged.get(test);
    // Compare in Git's object format, respecting checkout transformations such as core.autocrlf.
    const actual = git(["hash-object", `--path=${test}`, "--", test])[0]?.trim();
    if (actual !== oid) {
      console.error(`check-guards: guard-unavailable: ${test} differs from the index`);
      process.exit(2);
    }
  }
}

console.log(`check-guards: ${[...new Set(routes.map((entry) => entry.path))].join(", ")} -> ${guards.join(", ")}`);
// Read both captured streams in full; preserve the runner's exit status.
const r = spawnSync(join(root, "node_modules", ".bin", "vitest"), ["run", ...guards, "--maxWorkers=1"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, TMPDIR: "/tmp" },
});
console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`);
if (r.status !== 0) {
  console.error("check-guards: a guard test failed; the commit is refused (full output above).");
  process.exit(1);
}