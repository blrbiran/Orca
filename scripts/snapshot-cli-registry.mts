#!/usr/bin/env node
// Freezes the full CLI registry before S1 batch 2c turns the 126 hand verb rows into a projection of the descriptor (#644).
//
//   node --import tsx scripts/snapshot-cli-registry.mts > docs/research/evidence/644-cli-registry.json
//
// The surface snapshot (`644-operation-surface.json`) carries only domain/action/verb/access/raw/hidden, which cannot
// prove that a generated row keeps `repeatable`, `humanOnly`, `variadic` or the exact summary/positional text. This file
// records every *data* field of every verb row (the behaviour functions stay where they are, so only their presence and
// the scope literal/function kind are captured; a function's source text is not a stable identity across transforms,
// the probe in the 2a oracle is what proves behaviour).
import { REGISTRY } from "../src/commands/registry.js";
import { createHash } from "node:crypto";

const sort = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(sort)
    : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sort((value as Record<string, unknown>)[key])]))
    : value;

const rows = REGISTRY.filter((def) => def.mapsTo.kind === "verb").map((def) => {
  const mapsTo = def.mapsTo as Extract<typeof def.mapsTo, { kind: "verb" }>;
  return {
    key: `${def.domain} ${def.action}`,
    verb: mapsTo.verb,
    domain: def.domain,
    action: def.action,
    summary: def.summary,
    hidden: def.hidden ?? null,
    raw: def.raw ?? null,
    answersUnmounted: def.answersUnmounted ?? null,
    exitCodes: def.exitCodes ?? null,
    positionals: def.positionals.map((p) => ({ name: p.name, summary: p.summary, required: p.required, ...(p.variadic ? { variadic: true } : {}), ...(p.isProject ? { isProject: true } : {}) })),
    flags: def.flags.map((f) => ({ name: f.name, type: f.type, summary: f.summary, ...(f.required ? { required: true } : {}), ...(f.repeatable ? { repeatable: true } : {}), ...(f.humanOnly ? { humanOnly: true } : {}) })),
    access: def.access,
    examples: def.examples,
    requiresIfRevision: mapsTo.requiresIfRevision === true,
    // Behaviour, by identity kind only: the functions do not move in 2c.
    hasPayload: typeof mapsTo.payload === "function",
    hasRoute: typeof mapsTo.route === "function",
    hasScopeId: typeof mapsTo.scopeId === "function",
    hasConflictDocument: typeof mapsTo.conflictDocument === "function",
    scope: typeof mapsTo.scope === "function" ? "function" : mapsTo.scope,
    hasHint: typeof def.hint === "function",
    hasNext: typeof def.next === "function",
    hasFormatWith: typeof def.formatWith === "function",
    hasJsonBody: typeof def.jsonBody === "function",
  };
}).sort((a, b) => a.key.localeCompare(b.key));

const snapshot = {
  schema: "orca-cli-registry-snapshot-v1",
  capturedFrom: "src/commands/registry.ts REGISTRY verb rows, before S1 batch 2c",
  counts: { rows: rows.length },
  rows: sort(rows),
};
const text = JSON.stringify(snapshot, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`cli registry: ${rows.length} verb rows, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}\n`);
