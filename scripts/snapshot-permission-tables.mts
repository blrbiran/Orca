#!/usr/bin/env node
// Freezes every permission answer the hand tables in `src/panel/humanOnly.ts` give, before S1 batch 2f deletes them (#644).
//
//   node --import tsx scripts/snapshot-permission-tables.mts > docs/research/evidence/644-permission-tables.json
//
// Why this snapshot and not the hand tables themselves: after 2f the hand tables are gone, so the equivalence proof
// ("the derived table answers as the hand table did") must compare against bytes frozen while the hand tables still
// existed. `tests/panel/accessMatrix.test.ts` walks 55 of the 100 verbs row by row; this file covers all 100, plus every
// `SOCKET_TIER` entry (verb-level and `verb.field`) over a payload corpus that exercises each predicate's branches.
//
// A tier predicate is behaviour, not data, so the snapshot records its *answer* for each probe, never its source text
// (source text is not stable across transforms; 2a measured that twice).
import { createHash } from "node:crypto";
import { HUMAN_ONLY_FIELDS, HUMAN_ONLY_VERBS, SOCKET_TIER, VERB_ACCESS } from "../src/panel/humanOnly.js";

/** The same corpus `tests/panel/derivedAccess.test.ts` uses: each entry reaches at least one predicate branch. */
export const PROBES: ReadonlyArray<Record<string, unknown>> = [
  {},
  { choice: "accept-unchanged" },
  { choice: "run" },
  { capOnly: true, operations: [] },
  { capOnly: true, operations: [{ op: "add" }] },
  { kind: "command", body: { command: "pause" } },
  { kind: "command", body: { command: "defer", effects: { step: "proceed" } } },
  { kind: "command", body: { command: "defer", effects: { step: "wait" } } },
  { kind: "message" },
  { set: { command: "npm test" } },
  { set: { budgetTokens: 10 } },
  { set: { trigger: "task" } },
  { integration: { delivery: "keep" } },
  { integration: { delivery: "push-branch" } },
  { criteriaReviewTokens: 1 },
  { remove: true },
  { enabled: false },
  { proposedGroupLimit: 1 },
  { operations: [{ op: "remove" }] },
];

const answer = (entry: unknown, payload: Record<string, unknown>): unknown =>
  typeof entry === "function" ? (entry as (p: unknown) => unknown)(payload) : entry;

const socketEntries = Object.fromEntries(
  Object.keys(SOCKET_TIER).sort().map((entry) => [entry, PROBES.map((payload) => answer((SOCKET_TIER as Record<string, unknown>)[entry], payload))]),
);

const snapshot = {
  schema: "orca-permission-tables-snapshot-v1",
  capturedFrom: "src/panel/humanOnly.ts VERB_ACCESS / SOCKET_TIER / HUMAN_ONLY_FIELDS / HUMAN_ONLY_VERBS, before S1 batch 2f",
  counts: {
    verbs: Object.keys(VERB_ACCESS).length,
    socketEntries: Object.keys(SOCKET_TIER).length,
    probes: PROBES.length,
    humanOnlyFieldVerbs: Object.keys(HUMAN_ONLY_FIELDS).length,
    humanOnlyVerbs: HUMAN_ONLY_VERBS.length,
  },
  probes: PROBES,
  verbAccess: Object.fromEntries(Object.keys(VERB_ACCESS).sort().map((verb) => [verb, (VERB_ACCESS as Record<string, string>)[verb]])),
  socketTier: socketEntries,
  humanOnlyFields: Object.fromEntries(Object.keys(HUMAN_ONLY_FIELDS).sort().map((verb) => [verb, [...(HUMAN_ONLY_FIELDS as Record<string, readonly string[]>)[verb]!]])),
  humanOnlyVerbs: [...HUMAN_ONLY_VERBS].sort(),
};

const text = JSON.stringify(snapshot, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`permission tables: ${snapshot.counts.verbs} verbs, ${snapshot.counts.socketEntries} socket entries, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}\n`);
