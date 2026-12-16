#!/usr/bin/env node
// Spec §2.1: the always-loaded policy has a 200-line budget. The Claude filename remains the native loader.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";

const LIMIT = 200;
const bodyPath = "AGENTS.md";
const loaderPath = "CLAUDE.md";
const staged = process.argv[2] === "--staged";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr.trim());
  return result.stdout;
}

function readPolicyFile(path) {
  if (!staged) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`${path} must be a regular file`);
    return readFileSync(path, "utf8");
  }
  // Read by the object identified by the index entry, not a possibly changed worktree path.
  const entry = /^(100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t([^\0]+)\0$/.exec(git(["ls-files", "--stage", "-z", "--", path]));
  if (!entry || entry[3] !== path) throw new Error(`${path} must be a regular staged file`);
  return git(["cat-file", "blob", entry[2]]);
}

try {
  const loader = readPolicyFile(loaderPath);
  if (loader.replaceAll("\r\n", "\n") !== `@${bodyPath}\n`) throw new Error(`${loaderPath} must contain only the native @${bodyPath} import`);
  const policy = readPolicyFile(bodyPath);
  if (!policy.trim()) throw new Error(`${bodyPath} is empty`);
  const lines = policy.split("\n").length - (policy.endsWith("\n") ? 1 : 0);
  if (lines > LIMIT) throw new Error(`${bodyPath}: ${lines} lines exceeds the hard budget of ${LIMIT} (spec §2.1)`);
  console.log(`ok: ${bodyPath} is ${lines}/${LIMIT} lines; ${loaderPath} imports it`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
