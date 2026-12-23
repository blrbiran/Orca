/**
 * CLI v2 spec §11: one registry defines each command once. These are its types; nothing here loads a handler.
 * Type-only imports keep this module free of the control plane (plan Review Focus 1).
 */
import type { CommandVerbV1 } from "../control/webProtocol.js";
import type { CliResponseV1 } from "../entry/envelope.js";
import type { ControlGetOptions } from "../entry/operations.js";

export type FlagType = "string" | "integer" | "boolean";

export interface FlagDef {
  /** Without the leading `--`. */
  name: string;
  type: FlagType;
  summary: string;
  required?: boolean;
  /** May be given more than once; the value is then a list. */
  repeatable?: boolean;
  /** Accounts spec §3.5 / CLI v2 §15: the panel refuses it without a person token; help and references say so. */
  humanOnly?: boolean;
  /** Tester #736: a global flag (without `--`) this one needs given explicitly; the usage line shows the pair (stateDirFlags.ts). */
  requires?: string;
}

export interface PositionalDef {
  name: string;
  summary: string;
  required: boolean;
  /** Takes every remaining positional. */
  variadic?: boolean;
  /** Tester #374b: the word is the global `--project`, given positionally (`orca project show <project>`). */
  isProject?: boolean;
}

/**
 * Spec §6.1: which counter `expectedRevision` is checked against. `corrections`, `flows` and (scheduled flows and groups
 * plan B2) `plan-library` are always 0; `schedule` is the schedule's own revision (0 while it does not exist).
 */
export type RevisionScope = "group" | "repository" | "operator" | "spend" | "orchestration" | "corrections" | "flows" | "plan-library" | "schedule";

export interface GlobalFlags {
  json: boolean;
  project?: string;
  controlStateDir?: string;
  quiet: boolean;
  verbose: boolean;
  help: boolean;
  commandId?: string;
  ifRevision?: number;
  asPerson: boolean;
}

export interface ParsedArgs {
  positionals: Record<string, string | string[]>;
  flags: Record<string, string | number | boolean | string[]>;
  global: GlobalFlags;
  /** Set for a `raw` command: the argv after its path, unparsed. */
  raw?: string[];
}

export interface CommandIo {
  stdout(text: string): void;
  stderr(text: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Given by a caller that already holds stdin (tests, the hook entry); else read from process.stdin on demand. */
  stdinText?: string;
  stdinIsTTY: boolean;
  /** The x-orca-client this invocation sends (agent entry spec §6); `cli` when unset. `orca mcp serve` sets mcp:<name>. */
  client?: string;
  /** A secret typed at the terminal with echo off (`orca login`); a seam for the criteria. Default: ttySecret.ts. */
  readSecret?(prompt: string): Promise<string>;
  /** The real ~/.orca --password-stdin refuses to touch (passwordStdin.ts); a seam for the criteria. Default: realOrcaDir(). */
  realOrcaDir?: string;
  /**
   * CLI browser login spec §6.11: open a URL in the system browser (`orca auth login`); a seam so no criterion opens a real
   * one. Default: `open` (macOS) or `xdg-open`, no shell, detached. A rejection only means the URL is printed, not opened.
   */
  openUrl?(url: string): Promise<void>;
}

/**
 * CLI output spec 2026-12-23 I3: what a local command sees. It has no stdout; it returns its answer and run.ts prints it.
 * Progress a person must see while the command runs goes to stderr.
 */
export type LocalIo = Omit<CommandIo, "stdout">;

/** Spec §14 R1(b): what was sent, so an uncertain outcome can be replayed byte-for-byte by `orca command retry`. */
export interface SentRequest { route: string; expectedRevision: number; payload: unknown; commandId: string }

/** A local command's answer, printed once by output.ts printLocal. */
export interface LocalResult {
  /** The line `--json` prints: status 0 refused here, 2xx answered, else the panel's error. */
  response: CliResponseV1;
  /** Human text for a body that names no error. */
  text(body: unknown): string;
  /** Overrides the code the status gives (exitCodeFor). */
  exitCode?: number;
  /** The commands to run next after a refusal. */
  next?: readonly string[];
  request?: SentRequest;
}

export type LocalHandler = (args: ParsedArgs, io: LocalIo) => Promise<LocalResult>;
/** A command whose stdout is its own protocol or a terminal session (StreamMapping). */
export type StreamHandler = (args: ParsedArgs, io: CommandIo) => Promise<number>;

/** What a write's builders see: the parsed arguments and a read that is fresh for this invocation (spec §4). */
export interface WriteContext {
  args: ParsedArgs;
  /** Ids already resolved against the panel (group, task, run, repo, …). */
  ids: Record<string, string>;
  /** GET over the socket, memoised for this invocation only; a non-2xx answer throws a PanelAnswer. */
  read(path: string, options?: ControlGetOptions): Promise<unknown>;
  /** Gaps spec §4.7: POST raw bytes (an attachment) outside the command ledger; a non-2xx answer throws a PanelAnswer. */
  upload(path: string, bytes: Buffer): Promise<unknown>;
  /** Spec §4 "Project": --project, else the registered repository holding cwd, else the only one. */
  project(): Promise<{ repoId: string; projectKey: string; path: string; kind?: "dir" | "multi"; dirs?: string[] }>;
  io: LocalIo;
}

export interface VerbMapping {
  kind: "verb";
  verb: CommandVerbV1;
  /** The control route without `/api/control/`. */
  route(context: WriteContext): string | Promise<string>;
  /** A function when one row writes either of two scopes (checks spec 2026-10-22 §4.1: `orca check set --global`). */
  scope: RevisionScope | ((context: WriteContext) => RevisionScope);
  /** The group (scope "group") or repository (scope "repository") the revision is read from; default ids.group / ids.repo. */
  scopeId?(context: WriteContext): string | Promise<string>;
  payload(context: WriteContext): unknown | Promise<unknown>;
  /** Spec §6.3: the only command the CLI refuses without --if-revision. */
  requiresIfRevision?: boolean;
  /** Spec §6.3: on revision-conflict the answer also carries the current document, read fresh. */
  conflictDocument?(context: WriteContext): Promise<unknown>;
}

export interface ReadMapping {
  kind: "read";
  /** One path: the body is that GET's body verbatim. Several: `compose` builds the body (spec §14 R6). */
  paths(context: WriteContext): string[] | Promise<string[]>;
  compose?(bodies: unknown[], context: WriteContext): unknown | Promise<unknown>;
}

export interface LocalMapping {
  kind: "local";
  load(): Promise<LocalHandler>;
}

/** CLI output spec 2026-12-23 §3: keeps the raw streams, so --json and --quiet do not bind it. tests/commands/resultWalk.test.ts lists them. */
export interface StreamMapping {
  kind: "stream";
  load(): Promise<StreamHandler>;
}

export interface CommandDef {
  domain: string;
  /** null: the domain is the command (`orca status`). Several words for a nested action (`chain start`). */
  action: string | null;
  summary: string;
  /** Left out of the top-level help; `orca help <domain>` lists it. */
  hidden?: boolean;
  positionals: PositionalDef[];
  flags: FlagDef[];
  /** CLI v2 §15.1: who may run it over the socket. `panel-local` = runs here, needs no panel. */
  access: "open" | "token" | "panel-local";
  mapsTo: VerbMapping | ReadMapping | LocalMapping | StreamMapping;
  /** The handler parses its own argv (`orca control`, which keeps its own grammar). */
  raw?: boolean;
  /**
   * Project remove spec 2026-11-25 §6.2 b (tester #470): the row answers a registered project that is not mounted itself
   * (`project show`), so the --project check lets `project-not-mounted` through to it; every other row is refused by it.
   */
  answersUnmounted?: boolean;
  /** Per-command exit codes beyond 0 ok / 1 refused here / 2 panel error / 3 crash (spec §7, §14 R8). */
  exitCodes?: Record<number, string>;
  examples: string[];
  /** Human text for a 2xx body; a local row's text is its LocalResult's. */
  format(body: unknown): string;
  /**
   * Tester #369 (c), review of D4 (I6): human text for a 2xx body that reads the panel after the answer (the invocation's
   * own context, nothing kept between invocations); used instead of `format` for human output. One that throws gives `format`'s.
   */
  formatWith?(body: unknown, context: WriteContext): Promise<string>;
  /**
   * Tester follow-up F §4 (#173): the body --json prints for a 2xx answer, when the row adds what its human text says
   * (only-add, e.g. `warnings`); default: the body as answered.
   */
  jsonBody?(body: unknown): unknown;
  /**
   * Issue #143: the next step for a panel error, printed after its error line (human output only); undefined = none.
   * Tester follow-up E §7 (#246): it may read through the invocation's context (absent when the refusal came before
   * one existed); it is asked only for human output, and a hint that throws is no hint.
   */
  hint?(error: { code: string; message: string }, context?: WriteContext): string | undefined | Promise<string | undefined>;
  /**
   * Tester #272 (4): the commands to run next after a panel refusal (each one a whole command line), under --json as the
   * error body's `next` array (only-add) and in human text as `orca: next:` lines; undefined or empty = none. Asked only
   * when the invocation's context exists; one that throws gives none.
   */
  next?(error: { code: string; message: string }, context: WriteContext): string[] | undefined | Promise<string[] | undefined>;
}

export type FindResult = { def: CommandDef; rest: string[] } | { suggestion: string | null };

export type { CliResponseV1 };
