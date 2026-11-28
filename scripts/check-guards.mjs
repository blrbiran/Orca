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
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { guardTestsFor } from "./guardTests.mjs";

const root = resolve(import.meta.dirname, "..");

function stagedPaths() {
  const r = spawnSync("git", ["diff", "--cached", "--name-only", "-z"], { cwd: root, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`check-guards: git diff --cached failed: ${r.stderr.trim()}`);
    process.exit(2);
  }
  return r.stdout.split("\0").filter(Boolean);
}

const flagAt = process.argv.indexOf("--paths");
const paths = flagAt === -1 ? stagedPaths() : process.argv.slice(flagAt + 1);
const guards = [...new Set(guardTestsFor(paths).map((entry) => entry.test))].filter((test) => existsSync(join(root, test)));
if (guards.length === 0) process.exit(0);

console.log(`check-guards: ${paths.filter((p) => guardTestsFor([p]).length).join(", ")} -> ${guards.join(", ")}`);
// Output to a file first, read back whole (CLAUDE.md Rule 14: never filter a verification run).
const dir = mkdtempSync(join(tmpdir(), "orca-check-guards-"));
const r = spawnSync(join(root, "node_modules", ".bin", "vitest"), ["run", ...guards, "--maxWorkers=1"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, TMPDIR: "/tmp" },
});
rmSync(dir, { recursive: true, force: true });
console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`);
if (r.status !== 0) {
  console.error("check-guards: a guard test failed; the commit is refused (full output above).");
  process.exit(1);
}