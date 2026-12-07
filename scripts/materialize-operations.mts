#!/usr/bin/env node
// Writes `src/panel/operations.ts` from the live hand lists (#644 S1 Task 1b).
//
//   node --import tsx scripts/materialize-operations.mts            # rewrite the module
//   node --import tsx scripts/materialize-operations.mts --check    # exit 1 if the module is stale
//
// The header and the interfaces are hand-written text at the top of the module; everything below `export const OPERATIONS`
// is replaced. Running it twice on the same tree must reproduce the same bytes, which is what makes the table reviewable
// in a diff. `--check` is what the routine gate can run: it says "the table matches the lists it was built from" *before*
// the lists are deleted, and after they are deleted it is the hand-owned table that the criteria compare against the
// frozen oracle.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deriveOperations } from "./derive-operations.mjs";

const root = resolve(import.meta.dirname, "..");
const modulePath = resolve(root, "src/panel/operations.ts");
const check = process.argv.includes("--check");

const marker = "export const OPERATIONS: OperationSurface = ";
const existing = readFileSync(modulePath, "utf8");
const headerAt = existing.indexOf(marker);
if (headerAt < 0) throw new Error(`${modulePath} does not contain the "${marker.trim()}" marker`);

const data = deriveOperations(readFileSync(resolve(root, "src/panel/controlApi.ts"), "utf8"));
const next = `${existing.slice(0, headerAt)}${marker}${JSON.stringify(data, null, 2)};\n`;

if (check) {
  if (next === existing) { process.stderr.write("operations table: up to date\n"); process.exit(0); }
  process.stderr.write("operations table: STALE -- run node --import tsx scripts/materialize-operations.mts\n");
  process.exit(1);
}
if (next === existing) { process.stderr.write("operations table: unchanged\n"); process.exit(0); }
writeFileSync(modulePath, next);
process.stderr.write(`operations table: wrote ${data.rows.length} verbs, ${data.gaps.length} gap(s) to ${modulePath}\n`);