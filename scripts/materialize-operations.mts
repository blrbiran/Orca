#!/usr/bin/env node
// Writes `src/panel/operations.ts` from the live hand lists (#644 S1 Task 1b).
//
//   node --import tsx scripts/materialize-operations.mts            # rewrite the module
//   node --import tsx scripts/materialize-operations.mts --check    # exit 1 if the module is stale
//
// The header and the interfaces are hand-written text at the top of the module; everything below `export const OPERATIONS`
// is replaced. Running it twice on the same tree must reproduce the same bytes, which is what makes the table reviewable
// in a diff.
//
// WHAT `--check` PROVES, AND WHAT IT NO LONGER CAN (S1 batch 2c, 2026-12-07): after 2c a write row's CLI data is read
// back *from this table* (`src/commands/domains/verbs.ts` `cliDataOf`), so the deriver's `cli` section is now a fixed
// point of the module rather than a copy of an independent list. A hand edit of a CLI field therefore round-trips and
// `--check` stays green -- measured, not assumed. The cli segment's equivalence proof is
// `tests/panel/cliRegistry.test.ts` against the frozen full-REGISTRY snapshot (`docs/research/evidence/644-cli-registry.json`);
// `--check` still guards the route, tier and dispatch segments, which continue to derive from the route-behaviour evidence
// and the tier tables.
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

const data = deriveOperations();
// The verb union is emitted beside the table: the wire enum is derived from it, and a `string` type there would widen
// every consumer (measured: web's own typecheck caught the loss of the literal union).
const verbUnion = data.rows.map((row) => JSON.stringify(row.verb)).join(" | ");
const next = `${existing.slice(0, headerAt)}${marker}${JSON.stringify(data, null, 2)};\n\n/** The descriptor's verb names, as a literal union (the wire enum is derived from it). */\nexport type OperationVerbName = ${verbUnion};\n`;

if (check) {
  if (next === existing) { process.stderr.write("operations table: up to date\n"); process.exit(0); }
  process.stderr.write("operations table: STALE -- run node --import tsx scripts/materialize-operations.mts\n");
  process.exit(1);
}
if (next === existing) { process.stderr.write("operations table: unchanged\n"); process.exit(0); }
writeFileSync(modulePath, next);
process.stderr.write(`operations table: wrote ${data.rows.length} verbs, ${data.gaps.length} gap(s) to ${modulePath}\n`);