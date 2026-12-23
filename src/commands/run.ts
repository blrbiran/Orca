import { ControlError } from "../control/errors.js";
import { EntryRejection, localError } from "../entry/envelope.js";
import { helpResult } from "./help.js";
import { printLocal, printResponse } from "./output.js";
import { PanelAnswer } from "./panelAnswer.js";
import { GLOBAL_FLAGS, parseArgs, rawGlobals } from "./parse.js";
import { domainsOf, findCommand, REGISTRY } from "./registry.js";
import type { CommandDef, CommandIo, GlobalFlags, ParsedArgs } from "./types.js";

/** Help is asked for by name, so --quiet does not silence it. */
const printHelp = (topic: readonly string[], json: boolean, io: CommandIo, registry: readonly CommandDef[]): number =>
  printLocal(helpResult(topic, registry), { json, quiet: false }, io);

async function execute(def: CommandDef, args: ParsedArgs, io: CommandIo, registry: readonly CommandDef[]): Promise<number> {
  if (args.global.help && !def.raw) {
    return printHelp([def.domain, ...(def.action === null ? [] : def.action.split(" "))], args.global.json, io, registry);
  }
  const mapping = def.mapsTo;
  if (mapping.kind === "stream") return (await mapping.load())(args, io);
  if (mapping.kind === "local") {
    // CLI output spec 2026-12-23 I3: the handler is not handed stdout at run time either.
    const { stdout: _stdout, ...localIo } = io;
    const result = await (await mapping.load())(args, localIo);
    return printLocal(result, { json: args.global.json, quiet: args.global.quiet && def.domain !== "help" }, io);
  }
  const { runPanelCommand } = await import("./panelCommand.js");
  return runPanelCommand(def, args, io);
}

/**
 * Issue #142: global flags written before the command (`orca --json group list`, `orca --project X project show`,
 * `orca --help group list`) are moved behind the command words, so they mean exactly what the trailing form means.
 * Only known global flags are moved, each with its value (`--x v` or `--x=v`); the first other word stops the scan.
 */
export function hoistGlobalFlags(argv: readonly string[], registry: readonly CommandDef[] = REGISTRY): string[] {
  const leading = leadingGlobalFlags(argv);
  if (leading.length === 0) return [...argv];
  const words = argv.slice(leading.length);
  const found = findCommand(words, registry);
  // Flags go right after the command words (before any `--`), so parseArgs reads them as flags, not positionals.
  if ("def" in found) return [...words.slice(0, words.length - found.rest.length), ...leading, ...found.rest];
  return [...words, ...leading];
}

/** The known global flags argv starts with, each with its value. */
function leadingGlobalFlags(argv: readonly string[]): string[] {
  let i = 0;
  while (i < argv.length && argv[i]!.startsWith("--")) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=");
    const flag = GLOBAL_FLAGS.find((known) => known.name === arg.slice(2, eq === -1 ? undefined : eq));
    if (flag === undefined) break;
    i += flag.type === "boolean" || eq !== -1 || i + 1 >= argv.length ? 1 : 2;
  }
  return argv.slice(0, i);
}

/**
 * CLI v2 spec §4, §11: run argv through the registry. null = no registered command matches, so the caller may still try
 * the `panel`, `user` and `mcp` arms (their own grammar) before answering with `unknownCommand`.
 */
export async function runRegistered(typed: readonly string[], io: CommandIo, registry: readonly CommandDef[] = REGISTRY): Promise<number | null> {
  const argv = hoistGlobalFlags(typed, registry);
  const found = findCommand(argv, registry);
  if (!("def" in found)) {
    // Tester #374a: `orca <domain> --help` (or `orca --help <domain>`) is `orca help <domain>`, with the other global flags
    // around it (fix wave m-1); an unknown domain, or any other word, still is not.
    if (domainsOf(registry).includes(argv[0]!) && leadingGlobalFlags(argv.slice(1)).length === argv.length - 1 && argv.includes("--help")) {
      return printHelp([argv[0]!], argv.includes("--json"), io, registry);
    }
    if (leadingGlobalFlags(typed).includes("--help")) return printHelp([], argv.includes("--json"), io, registry);
    return null;
  }
  const { def, rest } = found;
  let global: GlobalFlags = rawGlobals(rest);
  try {
    const args: ParsedArgs = def.raw ? { positionals: {}, flags: {}, global, raw: rest } : parseArgs(def, rest);
    global = args.global;
    return await execute(def, args, io, registry);
  } catch (error) {
    const response = error instanceof EntryRejection ? localError(error)
      // Tester #734: a local command's ControlError is a refusal like any other -- one envelope, exit 1, its code once --
      // not a stack. Every local command relies on this instead of re-wrapping it (which printed the code twice).
      : error instanceof ControlError ? localError(new EntryRejection(error.code, error.detail ?? error.code))
      // A read a local command made and the panel refused (session.read): the panel's answer, exit 2.
      : error instanceof PanelAnswer ? error.response : null;
    if (response === null) throw error;
    return printResponse(response, { json: global.json, quiet: false, format: () => "" }, io);
  }
}

/**
 * #663: whether the caller asked for the envelope. `--json` before the command words is hoisted like every other global
 * flag, so `orca --json nope` answers in the same shape as `orca nope --json`.
 */
export function jsonRequested(typed: readonly string[], registry: readonly CommandDef[] = REGISTRY): boolean {
  return hoistGlobalFlags(typed, registry).includes("--json");
}

/** Spec §4: an unknown command names the nearest registered one and exits 1; null when nothing is near.
 *
 * #663: under `--json` the same refusal is the one-line envelope every other refusal uses, because
 * a caller's `JSON.parse(stdout)` must not crash on the most common mistake. Without `--json` the human line is
 * unchanged. `json` defaults to false so the MCP arm (which answers in its own envelope) keeps its stderr text.
 */
export function unknownCommand(typed: readonly string[], io: Pick<CommandIo, "stderr"> & Partial<Pick<CommandIo, "stdout">>, json = false, registry: readonly CommandDef[] = REGISTRY): number | null {
  const argv = hoistGlobalFlags(typed, registry);
  const found = findCommand(argv, registry);
  if ("def" in found || found.suggestion === null) return null;
  const message = `unknown command ${JSON.stringify(argv.filter((word) => !word.startsWith("-")).slice(0, 2).join(" "))}; did you mean orca ${found.suggestion}?`;
  // `stdout` is optional only so a caller that answers in its own channel (a test harness collecting stderr) keeps
  // working; every real entry point passes it, and a `--json` request without one still lands on stderr rather than
  // vanishing.
  if (json && io.stdout !== undefined) io.stdout(`${JSON.stringify(localError(new EntryRejection("control-cli-argument-invalid", message)))}\n`);
  else io.stderr(`orca: ${message}\n`);
  return 1;
}

export function processIo(stdinText?: string): CommandIo {
  return {
    stdout: (text) => { process.stdout.write(text); },
    stderr: (text) => { process.stderr.write(text); },
    env: process.env, cwd: process.cwd(), stdinIsTTY: process.stdin.isTTY === true,
    ...(stdinText === undefined ? {} : { stdinText }),
  };
}
