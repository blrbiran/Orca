// Tester #609 (and #478, #485, #498, whose exits it broke): a command line Orca prints for a person to copy -- a `next:`,
// a hint, a refusal's way out -- for a CLI row that is `access: "token"` is refused on the socket without --as-person
// (`control-person-token-required`). The examples were pinned (tokenExamples.test.ts); the lines the code assembles were
// not, and seven of them drifted. This scans every string and template literal under src/ and web/src/ with the
// TypeScript parser, so a NEW hint is caught the day it is written, not when someone copies it: each `orca <token row>`
// in a literal must carry --as-person before the next `orca ` in that literal, or be the argument of asPerson().
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { asPerson } from "../../src/control/asPerson.js";
import { REGISTRY } from "../../src/commands/registry.js";
import { HUMAN_ONLY_FIELDS, SOCKET_TIER } from "../../src/panel/humanOnly.js";

const ROOT = join(import.meta.dirname, "..", "..");

/**
 * Literals that name a token row without being a command line to copy, each with why. Keyed by file and the whole
 * scanned line (the literal from the command to the next `orca `, trailing space dropped), so any other literal -- in
 * the same file too -- is still scanned.
 */
const NOT_A_COMMAND_LINE: ReadonlyArray<{ file: string; line: string; why: string }> = [
  { file: "src/commands/domains/verbs.ts", line: "orca task accept-attempt", why: "a prefix the brief matches ceilingStopExits' next against" },
  { file: "src/commands/local/addProject.ts", line: "orca project add is not available over MCP; a person registers a project in a terminal they attend, or in the Web UI", why: "a refusal naming the command, not a line to run" },
  { file: "src/commands/local/addProject.ts", line: "orca project add is not done by a run Orca dispatched; a person registers a project, from the Web UI or an attended session", why: "a refusal naming the command" },
  { file: "src/commands/local/removeProject.ts", line: "orca project remove is not available over MCP; a person removes a project in a terminal they attend, or in the Web UI", why: "a refusal naming the command" },
  { file: "src/commands/local/removeProject.ts", line: "orca project remove is not done by a run Orca dispatched; a person removes a project, from the Web UI or an attended session", why: "a refusal naming the command" },
  { file: "src/panel/permissions.ts", line: "orca project add", why: "the command's name in the socket refusal's table" },
  { file: "src/panel/permissions.ts", line: "orca project remove", why: "the command's name in the socket refusal's table" },
];

const tokenCommands = REGISTRY.filter((def) => def.access === "token")
  .map((def) => `orca ${def.domain}${def.action === null ? "" : ` ${def.action}`}`)
  // Longest first: `orca flow settings set` before a shorter row that prefixes it.
  .sort((a, b) => b.length - a.length);

/**
 * Session c9926f89: an open row that wants a person token only for one flag -- a human-only payload field (humanOnly.ts
 * HUMAN_ONLY_FIELDS) whose socket tier is `token`, or a predicate that may say so (it reads the payload, which a literal
 * does not show, so the stricter tier) -- sent by the row's flag of the same name (`limit` -> --limit). A literal that
 * passes that flag needs --as-person as a token row does. A field the socket leaves `open` (recovery-retry.acknowledge,
 * confirm.integrationHash) is not one.
 */
const kebab = (field: string): string => field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
export const tokenFlags: ReadonlyArray<{ command: string; flag: string }> = Object.entries(HUMAN_ONLY_FIELDS).flatMap(([verb, fields]) =>
  (fields ?? []).filter((field) => SOCKET_TIER[`${verb}.${field}`] !== "open").flatMap((field) => REGISTRY
    .filter((def) => def.access === "open" && def.mapsTo.kind === "verb" && def.mapsTo.verb === verb && def.flags.some((flag) => flag.name === kebab(field)))
    .map((def) => ({ command: `orca ${def.domain}${def.action === null ? "" : ` ${def.action}`}`, flag: `--${kebab(field)}` }))));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

/** A literal's text with each `${...}` as `${…}`; null for a node that is not a string or template literal. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `\${…}${span.literal.text}`).join("");
  return null;
}

const isAsPersonArgument = (node: ts.Node): boolean =>
  ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression) && node.parent.expression.text === "asPerson"
  && node.parent.arguments[0] === node;

/** Every `orca <token row>` in a literal of `text` (a file's source) without --as-person, as `file:line: command line`. */
export function unflaggedTokenCommands(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    const literal = literalText(node);
    if (literal === null) { ts.forEachChild(node, visit); return; }
    if (isAsPersonArgument(node)) return;
    for (const at of [...literal.matchAll(/orca /g)].map((match) => match.index)) {
      const rest = literal.slice(at);
      const next = rest.indexOf("orca ", 1);
      const line = next < 0 ? rest : rest.slice(0, next);
      const command = tokenCommands.find((name) => rest === name || rest.startsWith(`${name} `));
      const flagged = tokenFlags.some(({ command: name, flag }) => rest.startsWith(`${name} `) && new RegExp(`\\s${flag}(?=[\\s=]|$)`).test(line));
      if (command === undefined && !flagged) continue;
      if (line.includes("--as-person")) continue;
      if (NOT_A_COMMAND_LINE.some((entry) => entry.file === file && entry.line === line.trimEnd())) continue;
      out.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${line.trimEnd()}`);
    }
  };
  visit(source);
  return out;
}

describe("a person-token command Orca prints carries --as-person (#609)", () => {
  it("asPerson appends the flag the socket asks a person-token command for", () => {
    expect(asPerson("orca group waive-acceptance g --note '<why>'")).toBe("orca group waive-acceptance g --note '<why>' --as-person");
  });

  it("the scan names a token command without the flag, and passes it with the flag or through asPerson", () => {
    // The scan has to be seen red before its green means anything (CLAUDE.md Rule 9).
    expect(unflaggedTokenCommands("src/x.ts", "const a = `next: orca group set-limit ${g} --limit 5`;")).toEqual(["src/x.ts:1: orca group set-limit ${…} --limit 5"]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `next: orca group set-limit ${g} --limit 5 --as-person`;")).toEqual([]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `next: ${asPerson(`orca group set-limit ${g} --limit 5`)}  (why)`;")).toEqual([]);
    // The flag on a LATER command in the same literal does not cover an earlier one.
    expect(unflaggedTokenCommands("src/x.ts", "const a = \"orca run abandon g --run r; orca task retry g t --as-person\";")).toEqual(["src/x.ts:1: orca run abandon g --run r;"]);
    // An open row is left alone (tokenExamples' regression 4): no flag is forced on it.
    expect(unflaggedTokenCommands("src/x.ts", "const a = \"orca group recheck g\";")).toEqual([]);
    // Session c9926f89: an open row whose one flag wants a person token is named when it passes that flag, not otherwise.
    // mutation: drop the tokenFlags test from the scan -> [], red
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca requirement open --idea x --limit 5`;")).toEqual(["src/x.ts:1: orca requirement open --idea x --limit 5"]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca requirement open --idea x --limit 5 --as-person`;")).toEqual([]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca requirement open --idea x`;")).toEqual([]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca requirement open --idea x --limited`;")).toEqual([]);
  });

  it("the flag-level rows come from the socket's own table, so the scan is not empty", () => {
    // mutation: read only static "token" tiers -> the predicate row drops out, red; read none -> [], red
    expect(tokenFlags).toEqual(expect.arrayContaining([
      { command: "orca requirement open", flag: "--limit" },
      { command: "orca flow start", flag: "--pool" },
      { command: "orca proposal set-budget", flag: "--proposed-group-limit" },
    ]));
    // recovery-retry.acknowledge is open on the socket (a charge above 250,000 tokens is refused by amount, not by flag).
    expect(tokenFlags.some(({ command }) => command === "orca recovery retry")).toBe(false);
  });

  it("no literal under src/ or web/src/ prints a token command without --as-person", () => {
    const missing = ["src", "web/src"].flatMap((dir) => sources(join(ROOT, dir)))
      .flatMap((path) => unflaggedTokenCommands(relative(ROOT, path), readFileSync(path, "utf8")));
    expect(missing, "copy one of these and the socket refuses it with control-person-token-required").toEqual([]);
  });
});
