#!/usr/bin/env node
// Inventory of every hand-maintained copy of "one operation" and "one read" (#644 correction, 2026-12-07).
//
//   node --import tsx scripts/snapshot-mirror-inventory.mts
//
// The master design said five lists; the independent review said six; the runtime says thirteen. This script counts them
// from the live modules and the source text, so the Correction section can cite a command instead of a memory. It reads;
// it changes nothing, and it is not a gate: the numbers it prints are evidence, and a number that later moves is a fact
// about the tree, not a failure.
//
// Every count below is either read from a live module (imported) or matched in the source text with an anchored pattern.
// Structural counts (routes, dispatch arms, union members) come from the runtime where a runtime value exists, because a
// regex over minified/one-line source has produced wrong answers twice in this repository's history.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandVerbSchema } from "../src/control/webProtocol.js";
import { controlCommandRoutes } from "../src/panel/controlApi.js";
import { HUMAN_ONLY_FIELDS, SOCKET_TIER, VERB_ACCESS } from "../src/panel/humanOnly.js";
import { ESCAPE_HATCH_ONLY, REGISTRY } from "../src/commands/registry.js";

const root = resolve(import.meta.dirname, "..");
const text = (path: string): string => readFileSync(resolve(root, path), "utf8");
const lines = (path: string): number => text(path).split("\n").length - (text(path).endsWith("\n") ? 1 : 0);

const rows: Array<[string, string, string]> = [];
const add = (mirror: string, count: string, where: string): void => { rows.push([mirror, count, where]); };

// --- operation surface -----------------------------------------------------------------------------------------------
const routes = controlCommandRoutes("mirror-inventory");
const routeVerbs = new Set(routes.map((route) => route.verb));
add("routes (controlCommandRoutes)", `${routes.length} paths / ${routeVerbs.size} verbs`, "src/panel/controlApi.ts");
add("  dual-route verbs", String([...routeVerbs].filter((verb) => routes.filter((route) => route.verb === verb).length > 1).length), "");

const apiSource = text("src/panel/controlApi.ts");
const switchStart = apiSource.indexOf("switch (command.verb) {");
const switchEnd = apiSource.indexOf('default: throw new ControlError("route-not-found")', switchStart);
const switchBody = apiSource.slice(switchStart, switchEnd);
const arms = switchBody.split(/\n\s*case\s+/).slice(1).length;
const dispatchVerbs = new Set([...switchBody.matchAll(/case\s+"([a-z0-9-]+)"/g)].map((match) => match[1]));
add("dispatch switch", `${dispatchVerbs.size} verbs / ${arms} arms`, "src/panel/controlApi.ts");

// `filter` does not narrow `mapsTo`, so the verb names are read through a type guard rather than a cast.
const verbRows = REGISTRY.filter((def) => def.mapsTo.kind === "verb");
const cliVerbs = new Set(verbRows.flatMap((def) => (def.mapsTo.kind === "verb" ? [def.mapsTo.verb] : [])));
add("REGISTRY verb rows", `${verbRows.length} rows / ${cliVerbs.size} verbs`, "src/commands/domains/*.ts");
add("REGISTRY read / local rows", `${REGISTRY.filter((def) => def.mapsTo.kind === "read").length} / ${REGISTRY.filter((def) => def.mapsTo.kind === "local").length}`, "");

add("VERB_ACCESS", String(Object.keys(VERB_ACCESS).length), "src/panel/humanOnly.ts");
add("SOCKET_TIER", `${Object.keys(SOCKET_TIER).length} (${Object.values(SOCKET_TIER).filter((tier) => typeof tier === "function").length} predicates)`, "src/panel/humanOnly.ts");
add("HUMAN_ONLY_FIELDS", `${Object.keys(HUMAN_ONLY_FIELDS).length} verbs / ${Object.values(HUMAN_ONLY_FIELDS).reduce((n, fields) => n + fields.length, 0)} fields`, "src/panel/humanOnly.ts");
add("ESCAPE_HATCH_ONLY", String(ESCAPE_HATCH_ONLY.length), "src/commands/registry.ts");

add("commandVerbSchema", String(commandVerbSchema.options.length), "src/control/webProtocol.ts");
const protocolSource = text("src/control/webProtocol.ts");
const rawBlock = protocolSource.slice(protocolSource.indexOf("const rawAuthorityCommandVariants"), protocolSource.indexOf("const effectiveAuthorityCommandVariants"));
const effectiveBlock = protocolSource.slice(protocolSource.indexOf("const effectiveAuthorityCommandVariants"), protocolSource.indexOf("export const rawAuthorityCommandSchema"));
const literals = (block: string): number => (block.match(/verb\s*:\s*z\.literal\("/g) ?? []).length;
add("raw authority union", String(literals(rawBlock)), "src/control/webProtocol.ts");
add("effective authority union", String(literals(effectiveBlock)), "src/control/webProtocol.ts");

const webClient = text("web/src/controlApi.ts");
const unionBlock = webClient.slice(webClient.indexOf("export type ControlAction"), webClient.indexOf("/** The route a verb is served on"));
add("web ControlAction union", `${(unionBlock.match(/\| \{ verb:/g) ?? []).length} members / ${new Set([...unionBlock.matchAll(/verb: "([a-z0-9-]+)"/g)].map((m) => m[1])).size} verbs`, "web/src/controlApi.ts");
const webSwitch = webClient.slice(webClient.indexOf("export function controlCommandPath"));
const webSwitchBody = webSwitch.slice(0, webSwitch.indexOf("\n}\n"));
const webCases = new Set([...webSwitchBody.matchAll(/case "([a-z0-9-]+)":/g)].map((match) => match[1]));
add("web path switch", `${webCases.size} cases`, "web/src/controlApi.ts");
add("  route verbs with no web case", String([...routeVerbs].filter((verb) => !webCases.has(verb)).length), "");

const escapeHatch = text("skills/orca-control/references/escape-hatch.md");
add("escape-hatch route table", `${(escapeHatch.match(/^\| `POST /gm) ?? []).length} rows / ${escapeHatch.split("\n").length - 1} lines`, "skills/orca-control/references/escape-hatch.md (asserted hand-written)");

const webTypes = text("web/src/controlTypes.ts");
const namesOf = (source: string): string[] => [...source.matchAll(/^export (?:type|interface|const|function) (\w+)/gm)].map((match) => match[1]!);
const webNames = namesOf(webTypes), protocolNames = namesOf(protocolSource);
add("web/src/controlTypes.ts", `${webNames.length} exports (webProtocol ${protocolNames.length}; ${webNames.filter((name) => protocolNames.includes(name)).length} share a name)`, "web/src/controlTypes.ts");

// --- files the slice touches -----------------------------------------------------------------------------------------
const touched: Array<[string, number]> = [
  ["src/panel/controlApi.ts", lines("src/panel/controlApi.ts")],
  ["src/panel/humanOnly.ts", lines("src/panel/humanOnly.ts")],
  ["src/control/webProtocol.ts", lines("src/control/webProtocol.ts")],
  ["web/src/controlApi.ts", lines("web/src/controlApi.ts")],
  ["web/src/controlTypes.ts", lines("web/src/controlTypes.ts")],
  ["skills/orca-control/references/escape-hatch.md", lines("skills/orca-control/references/escape-hatch.md")],
  ["tests/panel/accessMatrix.test.ts", lines("tests/panel/accessMatrix.test.ts")],
  ["tests/commands/verbCoverage.test.ts", lines("tests/commands/verbCoverage.test.ts")],
  ["tests/entry/skill.test.ts", lines("tests/entry/skill.test.ts")],
  ["tests/panel/webParity.test.ts", lines("tests/panel/webParity.test.ts")],
  ["tests/commands/drift.test.ts", lines("tests/commands/drift.test.ts")],
];

process.stdout.write(`${JSON.stringify({ schema: "orca-mirror-inventory-v1", mirrors: rows, touched }, null, 2)}\n`);
process.stderr.write(`mirror inventory: ${rows.length} mirrors over ${touched.length} files\n`);