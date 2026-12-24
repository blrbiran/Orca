#!/usr/bin/env node
// Tester #594: vitest.config.ts raised the default testTimeout from 5 s to 20 s (ruling 2026-10-17) because criteria
// were losing 8-17 assertions to the old default under load. A handful of files still pin their own smaller budget with
// `describe(..., { timeout: N })`, and `tests/flow/driftLock.test.ts` pinned 5 s to double as a deadlock probe — under
// load that read as `Test timed out in 5000ms` against a measured 2.5 s idle run. A wall-clock budget below the
// repository default measures the machine, not the code.
//
// 2026-12-25: the same goes for a budget above the default that is a bare number. The default and the waits stretch with
// the load (tests/helpers/loadScale.ts); a bare `}, 30_000);` does not, and four gateCheck criteria went red on theirs in
// one gate at load ~40. Every explicit budget -- a test's, a suite's or a hook's -- is therefore written
// loadScaledMs(N). This is the one rule and the one scan for it.
//
// This guard finds those pins so a new one cannot slip back in, and keeps the exemptions named instead of implicit. It
// parses with the TypeScript compiler because the handoff records regex locators missing indented or wrapped calls; the
// regex below is only a cheap prefilter so the parse touches a few files rather than all of tests/.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/** Files that keep a budget below the repository default (20 s) and their reasons. Add here with the reason, never silently. */
export const SMALL_TIMEOUT_EXEMPTIONS = new Map([
  // 1 s store lock: the read side must not take it, and a 5 s bound keeps that failure a thrown CorrectRejection
  // (STORE_LOCK_TIMEOUT_MS = 1_000) rather than a timeout. The test path does no real I/O beyond a temp dir.
  ["tests/metrics/collect.test.ts", "mutation 20's positive control: the read side must throw at 1 s, not time out at 20"],
]);

const DEFAULT_TEST_TIMEOUT_MS = 20_000;
const TEST_FILES = /\.test\.(?:ts|tsx|mts|js|mjs)$/;

const BUDGETED = /^(describe|it|test|beforeAll|afterAll|beforeEach|afterEach)\b/;

/** Findings: `bare` (a number that does not stretch with the load) or `small` (stretched, but written below the default). */
export function scanExplicitTimeouts(root, { include = ["tests"] } = {}) {
  const findings = [];
  const files = include.flatMap((dir) => walk(join(root, dir)));
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (!/timeout\s*:\s*(?:[\d_]|loadScaledMs)|,\s*(?:[\d_]+|loadScaledMs\([\d_]+\))\s*,?\s*\)/.test(text)) continue; // cheap prefilter; the parse below decides
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        for (const budget of budgetsOf(node)) {
          const found = judge(budget);
          if (found === null) continue;
          const { line } = source.getLineAndCharacterOfPosition(budget.getStart(source));
          findings.push({ path: relative(root, file), line: line + 1, ...found });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}

/**
 * The budgets a vitest call is given: a last argument that is one, and `timeout` in an options object. Only calls of
 * describe/it/test/hooks count: `expect.poll(…, { timeout })` bounds a poll and `{ timeout: 10 }` in a hook-shaped fixture
 * is data -- counting those made the first run of this guard report two false positives (measured:
 * tests/chain/gateCheck.test.ts:291 and tests/gate/settings.test.ts:34).
 */
function budgetsOf(call) {
  if (!BUDGETED.test(call.expression.getText().replace(/\s+/g, ""))) return [];
  const out = call.arguments.length > 1 ? [call.arguments.at(-1)] : [];
  for (const argument of call.arguments) {
    if (!ts.isObjectLiteralExpression(argument)) continue;
    for (const property of argument.properties) if (ts.isPropertyAssignment(property) && property.name.getText() === "timeout") out.push(property.initializer);
  }
  return out;
}

function judge(node) {
  if (ts.isNumericLiteral(node)) return { ms: Number(node.text), why: "bare" };
  if (!ts.isCallExpression(node) || node.expression.getText() !== "loadScaledMs" || !node.arguments[0] || !ts.isNumericLiteral(node.arguments[0])) return null;
  const ms = Number(node.arguments[0].text);
  return ms < DEFAULT_TEST_TIMEOUT_MS ? { ms, why: "small" } : null;
}

function walk(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "fixtures" ? [] : walk(path);
    return TEST_FILES.test(entry.name) ? [path] : [];
  });
}

if (process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const root = process.cwd();
  const findings = scanExplicitTimeouts(root);
  const unexempt = findings.filter((finding) => !SMALL_TIMEOUT_EXEMPTIONS.has(finding.path));
  for (const finding of findings) {
    const why = SMALL_TIMEOUT_EXEMPTIONS.get(finding.path);
    console.log(`${why === undefined ? "UNEXEMPTED" : "exempt    "} ${finding.path}:${finding.line} timeout ${finding.ms} ms, ${finding.why}${why === undefined ? "" : ` (${why})`}`);
  }
  console.log(`scan-explicit-timeouts: ${findings.length} bare or below the ${DEFAULT_TEST_TIMEOUT_MS} ms default, ${unexempt.length} unexempted`);
  process.exit(unexempt.length === 0 ? 0 : 1);
}