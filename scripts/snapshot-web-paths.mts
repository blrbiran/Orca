#!/usr/bin/env node
// Freezes the browser's verb -> path table before S1 batch 2e turns the switch into data (#644).
//
//   node --import tsx scripts/snapshot-web-paths.mts > docs/research/evidence/644-web-paths.json
//
// `controlCommandPath` answers the URL a write goes to, and it is a 64-case switch beside the server's own route table. The
// oracle for turning it into data is the answer itself, per verb, with a fixed group id: two verbs on the same template,
// or a template that changes one segment, both show up as a changed string.
//
// The switch reads `action.groupId` through `segment()`; this snapshot calls the real function, so the oracle is what the
// browser would send. Verbs whose action carries more than a group id are recorded with their own fixture.
import { controlCommandPath, type ControlAction } from "../web/src/controlApi.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

/** The verbs the switch names: every `case "..."` in the function, in source order. */
function switchVerbs(): string[] {
  const source = readFileSync(resolve(import.meta.dirname, "..", "web/src/controlApi.ts"), "utf8");
  const start = source.indexOf("export function controlCommandPath");
  const block = source.slice(start, source.indexOf("\n}\n", start));
  return [...block.matchAll(/case "([a-z0-9-]+)":/g)].map((match) => match[1]!);
}

const GROUP = "g-probe";
/** A fixture action per verb: only `groupId` and `verb` are read by the switch, so everything else is a placeholder. */
const actionFor = (verb: string): ControlAction => ({ verb, groupId: GROUP, expectedRevision: 0, payload: {} }) as unknown as ControlAction;

const rows = switchVerbs().map((verb) => ({ verb, path: controlCommandPath(actionFor(verb)) }));
const snapshot = {
  schema: "orca-web-paths-snapshot-v1",
  capturedFrom: "web/src/controlApi.ts controlCommandPath, before S1 batch 2e",
  counts: { verbs: rows.length },
  group: GROUP,
  paths: rows.sort((a, b) => a.verb.localeCompare(b.verb)),
};
const text = JSON.stringify(snapshot, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`web paths: ${rows.length} verbs, ${new Set(rows.map((row) => row.path)).size} distinct paths, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}\n`);