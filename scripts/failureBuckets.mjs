#!/usr/bin/env node
/**
 * Tester #595: a full gate's reds were mostly load artifacts — timeouts and missed deadlines — and the gate itself said
 * nothing about it, so every round cost the reader a hand-triage of each red against an idle re-run. This module turns the
 * failure text and the machine's load average into three named buckets so the summary can say it:
 *
 *   - timeout — the criterion ran out of its own wall-clock budget (`Test timed out`, `before the deadline`,
 *     `marker timeout`). Under load these are the machine, not the code; the fixture's own budget is the number that
 *     has to change, and the row says so.
 *   - assertion — an expectation failed. Kept as a product failure unless the same file is green on an idle re-run.
 *   - other — a crash, a missing module, ENOTEMPTY and the like: neither a budget nor a product assertion.
 *
 * The bucket is a reporting fact, never a verdict: `load-suspect` is only attached when the load average at the end of
 * the run was above `LOAD_THRESHOLD`, so an idle machine still reports every timeout as a failure. Nothing here changes
 * what vitest ran or what the exit status is.
 */
import { relative } from "node:path";

export const LOAD_THRESHOLD = 20;

/** The shapes a wall-clock budget reports as. Kept together so a new message shape is one edit, not a grep. */
const TIMEOUT_PATTERNS = [
  /Test timed out in (\d+) ?ms/i,
  /before the deadline/i,
  /marker[- ]timeout/i,
  /did not (?:exit|reach|start) within \d+ ?ms/i,
  /no (?:socket|ready) line/i,
];

export function classifyFailure(message) {
  const text = String(message ?? "");
  if (TIMEOUT_PATTERNS.some((pattern) => pattern.test(text))) return "timeout";
  if (/AssertionError|expected .* to (?:be|equal|deeply equal|match|contain|have)/is.test(text)) return "assertion";
  return "other";
}

/** Load average at the moment of the answer, from `uptime`'s own text; null when it cannot be read. */
export function loadFromUptime(text) {
  const found = /load averages?:\s*([\d.]+)/.exec(String(text ?? ""));
  return found === null ? null : Number(found[1]);
}

/**
 * Buckets one suite's vitest JSON. `load` is the run's load average: above the threshold, timeouts are marked
 * `load-suspect` and counted apart; at or below it they stay plain failures (an idle machine timing out is a real
 * problem with the budget).
 */
export function summarizeFailures(report, { load = null } = {}) {
  const suspect = load !== null && load > LOAD_THRESHOLD;
  const files = [];
  const totals = { timeout: 0, assertion: 0, other: 0 };
  for (const file of report?.testResults ?? []) {
    const failures = (file.assertionResults ?? []).filter((test) => test.status === "failed");
    if (failures.length === 0) continue;
    const buckets = failures.map((test) => ({
      name: test.fullName ?? test.title ?? "(unnamed)",
      bucket: classifyFailure((test.failureMessages ?? []).join("\n") || file.message),
    }));
    const counts = { timeout: 0, assertion: 0, other: 0 };
    for (const entry of buckets) counts[entry.bucket] += 1;
    for (const key of Object.keys(counts)) totals[key] += counts[key];
    files.push({ file: file.name, counts, failures: buckets, loadSuspect: suspect && counts.timeout > 0 && counts.assertion === 0 });
  }
  const loadSuspect = files.filter((file) => file.loadSuspect).length;
  return { files, totals, load, loadSuspect, suspect };
}

/** The lines a run adds to its own report; quiet when everything failed for a reason the bucket cannot attribute. */
export function failureLines(summary) {
  const lines = [];
  if (summary.files.length === 0) return lines;
  const { totals, load, loadSuspect, suspect } = summary;
  lines.push(`test-affected: failures by bucket: ${totals.timeout} timeout, ${totals.assertion} assertion, ${totals.other} other` +
    ` (load average ${load === null ? "unreadable" : load.toFixed(2)})`);
  if (suspect) {
    lines.push(`test-affected: ${loadSuspect} failing file(s) timed out with no assertion failure at load ` +
      `${load.toFixed(2)} > ${LOAD_THRESHOLD}: load-suspect, not a product failure on its own; re-run them on an idle machine ` +
      `(npm test -- --rerun-failed) before filing`);
  }
  for (const file of summary.files) {
    const where = file.loadSuspect ? "load-suspect" : "failed";
    const parts = Object.entries(file.counts).filter(([, n]) => n > 0).map(([key, n]) => `${n} ${key}`);
    lines.push(`  ${where} ${file.file}: ${parts.join(", ")}`);
  }
  return lines;
}
/**
 * Tester #612: the files a suite selected that its vitest report never names -- a worker that never started
 * (`Failed to start forks worker`, `Timeout waiting for worker to respond`) leaves no test result, only an
 * `Errors N errors` count, so such a file was in neither failed nor passed. `selected` are root-relative paths (web ones
 * keep their `web/` prefix); the report names absolute paths.
 */
export function neverRanFiles(selected, report, root) {
  const seen = new Set((report?.testResults ?? []).map((result) => relative(root, result.name)));
  return selected.filter((file) => !seen.has(file));
}

/** The report lines for a suite's never-ran files; none when every selected file was reported. */
export function neverRanLines(suite, files) {
  if (files.length === 0) return [];
  return [
    `test-affected: never ran: ${files.length} ${suite} file(s) selected but absent from vitest's report ` +
      `(a worker that never started -- look for "Failed to start forks worker" above); they count as failed, ` +
      `and npm test -- --rerun-failed re-runs them`,
    ...files.map((file) => `  never ran ${suite} ${file}`),
  ];
}
