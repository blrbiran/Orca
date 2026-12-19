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
import type { CommandDef, VerbMapping, WriteContext } from "../../src/commands/types.js";
import { HUMAN_ONLY_FIELDS, SOCKET_TIER, socketTier } from "../../src/panel/humanOnly.js";

const ROOT = join(import.meta.dirname, "..", "..");

/**
 * Literals that name a token row without being a command line to copy, each with why. Keyed by file and the whole
 * scanned line (the literal from the command to the next `orca `, trailing space dropped), so any other literal -- in
 * the same file too -- is still scanned.
 */
const NOT_A_COMMAND_LINE: ReadonlyArray<{ file: string; line: string; why: string }> = [
  { file: "src/commands/domains/verbs.ts", line: "orca task accept-attempt", why: "a prefix the brief matches ceilingStopExits' next against" },
  { file: "src/commands/domains/verbs.ts", line: "orca group set-limit", why: "a prefix the brief matches the group-cap stop's server next against (#717/#718)" },
  { file: "src/commands/local/addProject.ts", line: "orca project add is not available over MCP; a person registers a project in a terminal they attend, or in the Web UI", why: "a refusal naming the command, not a line to run" },
  { file: "src/commands/local/addProject.ts", line: "orca project add is not done by a run Orca dispatched; a person registers a project, from the Web UI or an attended session", why: "a refusal naming the command" },
  { file: "src/commands/local/removeProject.ts", line: "orca project remove is not available over MCP; a person removes a project in a terminal they attend, or in the Web UI", why: "a refusal naming the command" },
  { file: "src/commands/local/removeProject.ts", line: "orca project remove is not done by a run Orca dispatched; a person removes a project, from the Web UI or an attended session", why: "a refusal naming the command" },
  { file: "src/panel/permissions.ts", line: "orca project add", why: "the command's name in the socket refusal's table" },
  { file: "src/panel/permissions.ts", line: "orca project remove", why: "the command's name in the socket refusal's table" },
  { file: "web/src/locales/en.ts", line: "orca orchestration set --agent-top-up-cap).", why: "names the flag without a value; an agent may set it (AGENT_AMOUNT_FIELDS), open on the socket" },
  // Tester #670 residue: an empty orchestration set is now a usage error, so the scan's builder refuses this flag-only
  // mention (the stricter tier) where it once passed for want of --max-running-groups; the zh twin of the row above.
  { file: "web/src/locales/zh.ts", line: "orca orchestration set --agent-top-up-cap），只有人能给重试追加额度。", why: "names the flag without a value; an agent may set it (AGENT_AMOUNT_FIELDS), open on the socket" },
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

/**
 * Session c9926f89 (paid acceptance): `orca group set-integration <g> --delivery working-tree` and `orca project
 * set-integration ...` were printed without --as-person and refused. Neither row's flags carry a human-only field: the
 * socket tiers the WHOLE verb -- `set-integration-scheme` always `token` (the row said `open`), `set-group-integration` by a
 * predicate on the payload (`keep` open, any other delivery token). An open row whose verb the socket tiers by a predicate
 * is checked here by building the row's own payload from the literal's flags and asking the socket's own socketTier; a
 * payload the builder refuses (a placeholder, a missing flag) is `token`, the stricter tier, as the socket reads what it
 * cannot read. A row whose builder reads the panel (async) cannot be built from a literal: it is listed below with why,
 * and a test fails for any other such row, so it is classified the day it is added.
 */
const commandOf = (def: Pick<CommandDef, "domain" | "action">): string => `orca ${def.domain}${def.action === null ? "" : ` ${def.action}`}`;
const predicateRows = REGISTRY.filter((def) => def.access === "open" && def.mapsTo.kind === "verb" && typeof SOCKET_TIER[def.mapsTo.verb] === "function")
  .map((def) => ({ def, command: commandOf(def) })).sort((a, b) => b.command.length - a.command.length);
const BUILT_FROM_THE_PANEL: ReadonlyArray<{ command: string; why: string }> = [
  { command: "orca task settle-usage", why: "open for the agent's acknowledgements; a charge above 250,000 tokens is refused by amount, which no literal shows (its hint says which form is whose)" },
  { command: "orca plan save", why: "token only with --entry (appending a version); its examples carry --as-person with --entry" },
  ...["feedback", "edit", "rewind", "revise", "skip", "defer", "fill", "params", "stop", "retry", "repin", "accept"].map((action) => ({
    command: `orca flow ${action}`, why: "flow-message / flow-plan-step: token only for pause and resume (token rows) and a defer whose --effects proceed (its example carries --as-person); accept is accept-unchanged, open" })),
];

/** The shell words of `text`, quotes taken off ('a b' is one word), and the prose's closing punctuation off a bare word ("on)" is on). */
function shellWords(text: string): string[] {
  return [...text.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3]!.replace(/[`).,;:）。，；]+$/u, ""));
}

/** The socket tier of `line` (an `orca <row>` command line) built by the row's own payload builder; "async" when it reads the panel. */
export function payloadTier(def: CommandDef, line: string): "open" | "token" | "async" {
  const mapping = def.mapsTo as VerbMapping;
  const words = shellWords(line.slice(commandOf(def).length));
  const flags: Record<string, string | number | boolean | string[]> = {};
  const loose: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (!word.startsWith("--")) { loose.push(word); continue; }
    const eq = word.indexOf("=");
    const flag = def.flags.find((candidate) => candidate.name === word.slice(2, eq < 0 ? undefined : eq));
    if (flag === undefined) continue;
    if (flag.type === "boolean") { flags[flag.name] = true; continue; }
    const value = eq < 0 ? words[++i] ?? "" : word.slice(eq + 1);
    const typed = flag.type === "integer" ? Number(value) : value;
    flags[flag.name] = flag.repeatable ? [...(Array.isArray(flags[flag.name]) ? flags[flag.name] as string[] : []), value] : typed;
  }
  const positionals: Record<string, string | string[]> = {};
  def.positionals.forEach((positional, at) => {
    if (positional.variadic) positionals[positional.name] = loose.slice(at);
    else if (loose[at] !== undefined) positionals[positional.name] = loose[at]!;
  });
  const refuse = (): never => { throw new Error("a literal has no panel"); };
  const context = { args: { positionals, flags, global: { json: false, quiet: false, verbose: false, help: false, asPerson: false } },
    ids: new Proxy({}, { get: () => "g" }), read: refuse, upload: refuse, project: refuse, io: {} } as unknown as WriteContext;
  try {
    const payload = mapping.payload(context);
    if (payload instanceof Promise) { payload.catch(() => undefined); return "async"; }
    return socketTier(mapping.verb, payload) === "token" ? "token" : "open";
  } catch { return "token"; }
}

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
      const row = predicateRows.find(({ command: name }) => rest === name || rest.startsWith(`${name} `));
      const tier = row === undefined ? "open" : payloadTier(row.def, line);
      if (command === undefined && !flagged && tier !== "token") continue;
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
    // The scan has to be seen red before its green means anything (AGENTS.md Rule 9).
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

  it("an open row whose verb the socket tiers by a predicate is judged by the payload its own builder makes (session c9926f89)", () => {
    // mutation: drop the predicate-row test from the scan -> the first and third are [], red
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca group set-integration ${g} --delivery working-tree`;")).toEqual(["src/x.ts:1: orca group set-integration ${…} --delivery working-tree"]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca group set-integration ${g} --delivery keep`;")).toEqual([]);
    // A payload the builder refuses (local without --trigger/--method, so the line itself is refused) is the stricter tier.
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca group set-integration ${g} --delivery local --target <branch>`;")).toEqual(["src/x.ts:1: orca group set-integration ${…} --delivery local --target <branch>"]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = `orca group set-integration ${g} --delivery working-tree --as-person`;")).toEqual([]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = \"orca check schedule weekly --remove\";")).toEqual([]);
    expect(unflaggedTokenCommands("src/x.ts", "const a = \"orca check schedule weekly --kind model-review --cron '0 9 * * 1'\";")).toHaveLength(1);
  });

  it("an open CLI row never maps to a verb the socket always tiers token (session c9926f89: project set-integration said open)", () => {
    // mutation: settings.ts project set-integration back to the default access -> red
    const mislabelled = REGISTRY.filter((def) => def.access === "open" && def.mapsTo.kind === "verb" && SOCKET_TIER[def.mapsTo.verb] === "token").map(commandOf);
    expect(mislabelled).toEqual([]);
    // Every open predicate row whose builder reads the panel (the scan cannot judge it) is listed with why, and every
    // listed one still is such a row. mutation: drop a row from BUILT_FROM_THE_PANEL -> red
    expect(BUILT_FROM_THE_PANEL.map((entry) => entry.command).sort())
      .toEqual(predicateRows.filter(({ def }) => payloadTier(def, commandOf(def)) === "async").map(({ command }) => command).sort());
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
