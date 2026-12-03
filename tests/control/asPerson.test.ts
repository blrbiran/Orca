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
      const command = tokenCommands.find((name) => rest === name || rest.startsWith(`${name} `));
      if (command === undefined) continue;
      const next = rest.indexOf("orca ", 1);
      const line = next < 0 ? rest : rest.slice(0, next);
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
  });

  it("no literal under src/ or web/src/ prints a token command without --as-person", () => {
    const missing = ["src", "web/src"].flatMap((dir) => sources(join(ROOT, dir)))
      .flatMap((path) => unflaggedTokenCommands(relative(ROOT, path), readFileSync(path, "utf8")));
    expect(missing, "copy one of these and the socket refuses it with control-person-token-required").toEqual([]);
  });
});
