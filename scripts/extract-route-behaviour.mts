#!/usr/bin/env node
// Extracts the two behaviour tables batch 2a moves out of `controlApi.ts` (#644).
//
//   node --import tsx scripts/extract-route-behaviour.mts > /tmp/extracted.json
//
// Reading the live source is the point: the tables must hold *today's* builders and dispatch statements byte for byte, so
// the criterion can prove the move changed nothing. The script prints them; it does not write source.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = readFileSync(resolve(root, "src/panel/controlApi.ts"), "utf8");

const routeStart = source.indexOf("export function controlCommandRoutes");
const routeEnd = source.indexOf("export function registerControlMutationRoutes");
const routeBody = source.slice(routeStart, routeEnd);

// Each route object: { path, verb, target: <expression> }. Multi-line objects are tolerated; the target expression runs to
// the entry's closing brace. Entries are separated by `},` at the array's indentation.
const entries: Array<{ path: string; verb: string; target: string }> = [];
// A comment may sit between any two fields (measured: `set-workspace-mode` has one between `verb` and `target`).
const GAP = String.raw`(?:\s|\/\/[^\n]*\n)*`;
const entryRe = new RegExp(String.raw`\{${GAP}path:\s*"([^"]+)",${GAP}verb:\s*"([^"]+)",${GAP}target:\s*([\s\S]*?)\s*\},?(?=\s*(?:\/\/|\{|path:|\];))`, "g");
for (const match of routeBody.matchAll(entryRe)) {
  entries.push({ path: match[1]!, verb: match[2]!, target: match[3]!.replace(/\s+/g, " ").trim() });
}

// A builder is either a bare identifier defined above the route function, or an inline arrow. The inline arrows are named
// by their verb; two of them close over `actorId`, so they stay functions of it.
const NAMED = new Set(["scoped", "fromParams", "spendScoped", "orchestrationScoped", "flowsScoped", "planLibraryScoped", "scheduleScoped", "repositoryScoped", "correctionsScoped", "debugOpenScoped"]);

const dispatchStart = source.indexOf("switch (command.verb) {");
const dispatchEnd = source.indexOf('default: throw new ControlError("route-not-found")', dispatchStart);
const dispatchBody = source.slice(dispatchStart, dispatchEnd);
const arms: Record<string, string> = {};
for (const part of dispatchBody.split(/\n\s*case\s+/).slice(1)) {
  const first = /^"([a-z0-9-]+)":/.exec(part);
  if (first === null) continue;
  const verbs = [first[1]!];
  let rest = part.slice(first[0].length);
  for (;;) {
    const more = /^\s*case\s+"([a-z0-9-]+)":/.exec(rest);
    if (more === null) break;
    verbs.push(more[1]!);
    rest = rest.slice(more[0].length);
  }
  const statement = rest.split("break;")[0]!.trim();
  for (const verb of verbs) arms[verb] = statement;
}

const builders: Record<string, string> = {};
for (const entry of entries) {
  const bare = /^[A-Za-z_$][\w$]*$/.test(entry.target) ? entry.target : null;
  if (bare !== null && NAMED.has(bare)) continue;               // reused named builder: defined once, referenced
  if (bare === null) builders[entry.verb] = entry.target;        // inline arrow: one per verb
}

// Distinct handlers: `service.method` / `await service.method`, plus the one that takes the principal.
const handlers: Record<string, { call: string; awaited: boolean; extra: string | null }> = {};
for (const [verb, statement] of Object.entries(arms)) {
  const plain = /^(await )?service\.([A-Za-z0-9_]+)\(command\);$/.exec(statement);
  if (plain !== null) { handlers[verb] = { call: plain[2]!, awaited: plain[1] !== undefined, extra: null }; continue; }
  const extra = /^(await )?service\.([A-Za-z0-9_]+)\(command, (\{[^}]*\})\);$/.exec(statement);
  if (extra !== null) { handlers[verb] = { call: extra[2]!, awaited: extra[1] !== undefined, extra: extra[3]! }; continue; }
  handlers[verb] = { call: `UNPARSED: ${statement}`, awaited: true, extra: null };
}

process.stdout.write(`${JSON.stringify({ schema: "orca-route-extraction-v1", entries, builders, handlers }, null, 2)}\n`);
process.stderr.write(`extracted: ${entries.length} route entries, ${Object.keys(builders).length} inline builders, ${Object.keys(handlers).length} handler arms, ${Object.values(handlers).filter((h) => h.call.startsWith("UNPARSED")).length} unparsed\n`);