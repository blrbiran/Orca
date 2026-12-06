#!/usr/bin/env node
// The frozen oracle for the operation-surface slice (2026-12-07 master design, S1): what today's five hand-maintained
// lists say, captured as data before any of them is generated. The slice's criterion compares the generated surface to
// this file; once they agree, the hand lists are deleted and this snapshot becomes the only record of what they said.
//
//   node --import tsx scripts/snapshot-operation-surface.mts > docs/research/evidence/644-operation-surface.json
//
// It reads the live modules, so it must run on the tree whose lists are the oracle (before the slice). A verb that is in
// VERB_ACCESS but has no route (the three escape-hatch-only verbs) is recorded as such, not silently dropped.
import { REGISTRY } from "../src/commands/registry.js";
import { VERB_ACCESS } from "../src/panel/humanOnly.js";
import { controlCommandRoutes } from "../src/panel/controlApi.js";
import { createHash } from "node:crypto";

const routes = controlCommandRoutes("surface-snapshot").map((route) => ({ verb: route.verb, path: route.path }));
const cliVerbs = REGISTRY.filter((def) => def.mapsTo.kind === "verb").map((def) => ({
  domain: def.domain, action: def.action, verb: def.mapsTo.verb,
  access: def.access ?? null, raw: def.raw ?? false, hidden: def.hidden ?? false,
}));
const cliReads = REGISTRY.filter((def) => def.mapsTo.kind === "read").map((def) => ({ domain: def.domain, action: def.action }));
const cliLocal = REGISTRY.filter((def) => def.mapsTo.kind === "local").map((def) => ({ domain: def.domain, action: def.action }));

const surface = {
  schema: "orca-operation-surface-snapshot-v1",
  capturedFrom: "REGISTRY + VERB_ACCESS + controlCommandRoutes (the hand lists this slice retires)",
  counts: {
    registryRows: REGISTRY.length,
    registryVerbRows: cliVerbs.length,
    distinctCliVerbs: new Set(cliVerbs.map((row) => row.verb)).size,
    registryReadRows: cliReads.length,
    registryLocalRows: cliLocal.length,
    routeVerbs: new Set(routes.map((route) => route.verb)).size,
    routePaths: routes.length,
    verbsInAccessTable: Object.keys(VERB_ACCESS).length,
  },
  routes,
  access: VERB_ACCESS,
  cli: { verbs: cliVerbs, reads: cliReads, local: cliLocal },
};
const text = JSON.stringify(surface, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`operation-surface snapshot: ${surface.counts.routeVerbs} route verbs, ${surface.counts.registryRows} registry rows, sha256 ${createHash("sha256").update(text).digest("hex")}\n`);
