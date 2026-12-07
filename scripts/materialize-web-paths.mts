#!/usr/bin/env node
// Writes `src/shared/controlCommandPaths.ts` from the operation descriptor (#644 S1 batch 2e).
//
//   node --import tsx scripts/materialize-web-paths.mts            # rewrite the module
//   node --import tsx scripts/materialize-web-paths.mts --check    # exit 1 if the module is stale
//
// The browser's `controlCommandPath` was a 64-case switch beside the server's own route table: a second copy of every
// path, kept equal by hand. The descriptor (`src/panel/operations.ts`) already carries each verb's route template, so
// this projects it into a pure-data module the browser may import (the import gate allows `src/shared/` across the
// browser boundary). The substitution of `:groupId` / `:taskId` / `:correctionId` stays in `web/src/controlApi.ts`:
// this file is data only.
//
// Three verbs carry two routes (`set-check-settings`, `set-scheduled-check`, `set-flow-settings`); the browser sends
// none of them, and a single template would have to pick one silently. They are left out, and the compile-time check
// in `controlApi.ts` (`Record<ControlAction["verb"], string>`) fails loudly if a verb the browser sends ever lacks a
// row.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { OPERATIONS } from "../src/panel/operations.js";

const root = resolve(import.meta.dirname, "..");
const modulePath = resolve(root, "src/shared/controlCommandPaths.ts");
const check = process.argv.includes("--check");

const marker = "export const CONTROL_COMMAND_PATHS = ";
const existing = readFileSync(modulePath, "utf8");
const headerAt = existing.indexOf(marker);
if (headerAt < 0) throw new Error(`${modulePath} does not contain the "${marker.trim()}" marker`);

const single = OPERATIONS.rows.filter((row) => row.routes.length === 1);
const dual = OPERATIONS.rows.filter((row) => row.routes.length !== 1).map((row) => row.verb);
if (dual.length !== 3) throw new Error(`expected the three dual-route verbs, found ${dual.length}: ${dual.join(", ")}`);

const table = Object.fromEntries(single.map((row) => [row.verb, row.routes[0]!.path]));
const next = `${existing.slice(0, headerAt)}${marker}${JSON.stringify(table, null, 2)} as const;\n`;

if (check) {
  if (next === existing) { process.stderr.write("command paths: up to date\n"); process.exit(0); }
  process.stderr.write("command paths: STALE -- run node --import tsx scripts/materialize-web-paths.mts\n");
  process.exit(1);
}
if (next === existing) { process.stderr.write("command paths: unchanged\n"); process.exit(0); }
writeFileSync(modulePath, next);
process.stderr.write(`command paths: wrote ${single.length} verbs to ${modulePath}\n`);
