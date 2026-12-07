#!/usr/bin/env node
// Generates the route table inside `skills/orca-control/references/escape-hatch.md` from the operation descriptor (#644 S1
// batch 2f), and proves the frozen 99-row table it replaces (`docs/research/evidence/644-escape-hatch-routes.json`).
//
//   node --import tsx scripts/gen-escape-hatch-table.mts            # rewrite the table in place
//   node --import tsx scripts/gen-escape-hatch-table.mts --check    # exit 1 if it is stale
//
// The file stays hand-written prose except the table: the prose explains the escape hatch, the table is one row per
// route-bearing verb with a minimal payload. Before 2f all 99 rows were typed by hand and `tests/commands/drift.test.ts`
// asserted the file was *hand-written* -- the sixth copy of the same route list. This script is what makes it a view.
//
// Payload examples stay DATA in the frozen snapshot: they are minimal valid examples that depend on a verb's schema
// shapes and cannot be derived from the descriptor. The route and the verb are generated; a payload that the snapshot
// does not know is emitted as `{}` and flagged on stderr (so a new verb is visible, not silently empty).
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { OPERATIONS } from "../src/panel/operations.js";

const root = resolve(import.meta.dirname, "..");
const target = resolve(root, "skills/orca-control/references/escape-hatch.md");
const snapshotPath = resolve(root, "docs/research/evidence/644-escape-hatch-routes.json");
const BEGIN = "<!-- generated:routes -->";
const END = "<!-- /generated:routes -->";

interface FrozenRow { verb: string; route: string; payload: string }
const frozen = JSON.parse(readFileSync(snapshotPath, "utf8")) as { rows: FrozenRow[] };

/** `<groupId>` in the frozen route becomes the descriptor's `:groupId`; the descriptor carries the leading /api/control/. */
const descriptorPath = (frozenRoute: string): string => `/api/control/${frozenRoute.replace(/<([^>]+)>/g, ":$1")}`;

const missing: string[] = [];
// Iterate the frozen table's order, not the descriptor's: the order is a presentation choice the prose refers to (owner-only
// rows near section 6), and keeping it makes the 2f diff one line per row rather than a re-sort.
const descriptorPaths = new Map<string, string[]>();
for (const row of OPERATIONS.rows) descriptorPaths.set(row.verb, row.routes.map((route) => route.path));
const rows: string[] = [];
for (const entry of frozen.rows) {
  const paths = descriptorPaths.get(entry.verb) ?? [];
  if (!paths.includes(descriptorPath(entry.route))) { missing.push(`${entry.verb} ${entry.route} (no such route on the descriptor)`); continue; }
  rows.push(`| \`POST ${entry.route}\` | ${entry.verb} | ${entry.payload} |`);
}
// A descriptor route the frozen table never listed would silently vanish from the reference: name it.
const covered = new Set(frozen.rows.map((entry) => `${entry.verb} ${descriptorPath(entry.route)}`));
for (const [verb, paths] of descriptorPaths) for (const path of paths) if (!covered.has(`${verb} ${path}`)) missing.push(`${verb} ${path} (descriptor route with no frozen payload example)`);

const table = ["| Route | Verb | Payload example |", "| --- | --- | --- |", ...rows].join("\n");
const block = `${BEGIN}\n${table}\n${END}`;

const text = readFileSync(target, "utf8");
const begin = text.indexOf(BEGIN);
const end = text.indexOf(END);
let next: string;
if (begin === -1 || end === -1) {
  // First run: replace the hand table (header line through the last `| `POST …` |` line).
  const legacyStart = text.indexOf("| Route | Verb | Payload example |");
  if (legacyStart === -1) throw new Error(`${target} has neither the generated markers nor the hand table`);
  const after = text.indexOf("\n\n", legacyStart);
  const legacyEnd = after === -1 ? text.length : after;
  next = `${text.slice(0, legacyStart)}${block}${text.slice(legacyEnd)}`;
} else {
  next = `${text.slice(0, begin)}${block}${text.slice(end + END.length)}`;
}

if (missing.length > 0) process.stderr.write(`escape-hatch: ${missing.length} descriptor route(s) have no frozen payload example:\n  ${missing.join("\n  ")}\n`);
if (process.argv.includes("--check")) {
  if (next === text) { process.stderr.write("escape-hatch table: up to date\n"); process.exit(0); }
  process.stderr.write("escape-hatch table: STALE -- run node --import tsx scripts/gen-escape-hatch-table.mts\n");
  process.exit(1);
}
if (next === text) { process.stderr.write("escape-hatch table: unchanged\n"); process.exit(0); }
writeFileSync(target, next);
process.stderr.write(`escape-hatch table: wrote ${rows.length} rows to ${target}\n`);
