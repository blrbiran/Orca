import type { DecisionEvent } from "../ledger/schema.js";
import { writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { parseShell, type Word } from "../gate/shell.js";
import { git } from "../scheduler/gitExec.js";
import type { DispatchedAs } from "./commandClient.js";
import { exitsZero, restoreWorkspace, runSetup, snapshotWorkspace, withRestoreFailure, type WorkspaceSnapshot } from "./debugRepro.js";
import { gitChild, oneLine } from "./integrationGit.js";
import { QUIET_GIT } from "./workspace.js";

/**
 * Protect-acceptance-criteria spec 2026-10-21 §3-§4 (human: test changes are allowed; when the checks only pass because
 * they changed, or assertions were deleted or weakened, "可以先落地，不要block住，但是需要标红提醒人 review"; a change that
 * only adds tests: "不用提示"). Detection is code (Rule 5): the files that define the task's checks, what the attempt did
 * to them, and the weakening signals. Nothing here blocks or reverts; the landing writes a major `criteria` decision and
 * flags it (kanban spec §9a's flagged state). As-built §9: a `modified` change is re-run with the base versions of its
 * checks first (`runChecksAtBase`; passing there gives no notice), and a red flag is answered by
 * the group's acceptance record: a review round reads the change (testChangeReading.ts) before it is the person's.
 */
export type CriteriaChangeKind = "none" | "additive" | "modified" | "weakening";
export interface CriteriaChange { kind: CriteriaChangeKind; files: string[]; signals: string[] }

/** Test files by shape (spec §3.2's defaults; discovery configuration is classified separately below). */
const TEST_PATH = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.[^/]+$/;
const TEST_CONFIG_PATH = /(^|\/)(?:vitest|jest|playwright|karma)\.config\.[^/]+$|(^|\/)\.mocharc(?:\.[^/]+)?$|(^|\/)(?:pytest\.ini|tox\.ini|conftest\.py)$/i;
const WORKFLOW = /^\.github\/workflows\//;
/** An assertion call in JS/TS (and the common Python/Node `assert` forms); the count is per file, base vs attempt. */
const ASSERTION = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bassert\s+\S/g;
/** A test switched off or narrowed: skipped, focused or left as a todo. */
const SKIP = /\b(?:it|test|describe)\.(?:skip|only|todo)\b|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.skip|\bt\.skip\s*\(/g;
/** A script that can no longer fail. */
const NO_OP = /^\s*(?:exit\s+0|true|:|echo(?:\s.*)?)\s*;?\s*$/;

const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;

/** Paths run as check/setup code, not files merely read by a check (issue #198: `grep ... README.md`). */
const INTERPRETERS = new Set(["node", "nodejs", "bun", "deno", "tsx", "ts-node", "python", "python3", "ruby", "perl", "php", "bash", "sh", "zsh", "fish"]);
const WRAPPERS = new Set(["npx", "bunx"]);
const SHELLS = new Set(["bash", "sh", "zsh", "fish"]);
const CONFIG_FLAGS = new Set(["--config", "--config-file", "--project", "-p"]);
const INLINE_CODE = new Set(["-e", "--eval", "-p", "--print", "-c", "-lc", "-m"]);
const VALUE_OPTIONS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader"]);
const NODE_INPUT_OPTIONS = new Set([...VALUE_OPTIONS, "--env-file", "--env-file-if-exists", "--experimental-config-file", "--test-global-setup"]);
const NODE_PASSIVE_OPTIONS = new Set(["--no-warnings", "--trace-warnings", "--enable-source-maps", "--experimental-strip-types", "--experimental-transform-types"]);
const SHELL_PREFIXES = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "time"]);
const SHELL_CONTEXT = new Set(["cd", "pushd", "popd", "eval", "source", ".", "exec", "alias", "unalias", "set", "export", "unset", "trap", "command", "case", "for"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const sourceToken = (word: string): string => word.replace(/^\.\//, "");
const pathLike = (word: string): boolean => (word.includes("/") || /\.[A-Za-z0-9]+$/.test(word)) && !word.startsWith("-") && !word.includes("://");
const rootPath = (word: string): string | null => {
  const path = sourceToken(word);
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..") && !path.startsWith("~") && !/[\\\0]/.test(path) ? path : null;
};

/** `inputs`: the defining paths a check reads as its configuration (a config flag, a preload, an env file), not as a program it runs. */
interface CheckPathRoles { defining: Set<string>; inputs: Set<string>; observed: Set<string>; nodeEntries: Set<string>; npmScripts: Set<string> }

const emptyRoles = (): CheckPathRoles => ({ defining: new Set(), inputs: new Set(), observed: new Set(), nodeEntries: new Set(), npmScripts: new Set() });

function scanCheckCommand(command: string, roles: CheckPathRoles, canBindBin: boolean, depth = 0): void {
  if (depth > 2) return;
  const shell = parseShell(command);
  // A manifest ties a path to this root. Grouping or a shell command that can change resolution voids that evidence.
  const rooted = canBindBin && shell.problem === null && !shell.grouping && !shell.commands.some(({ words }) => {
    const program = words.find((word) => !ASSIGNMENT.test(word.text));
    return program !== undefined && ((program.dynamic && program.text !== "[") || SHELL_PREFIXES.has(program.text) || SHELL_CONTEXT.has(program.text));
  });
  const out = roles.defining;
  for (const { words: tokens } of shell.commands) {
    const words = tokens.map((token) => token.text);
    let i = 0;
    while (ASSIGNMENT.test(words[i] ?? "") || SHELL_PREFIXES.has(words[i] ?? "")) i += 1;
    if (words[i] === "env") {
      i += 1;
      while (words[i]?.startsWith("-")) i += words[i] === "-u" || words[i] === "--unset" ? 2 : 1;
      while (ASSIGNMENT.test(words[i] ?? "")) i += 1;
    }
    let program = sourceToken(words[i] ?? "");
    if (words[i] === "npm") {
      const verb = words[i + 1];
      const name = verb === "test" || verb === "t" ? "test" : verb === "run" || verb === "run-script" ? words[i + 2] : undefined;
      if (name !== undefined && !name.startsWith("-")) roles.npmScripts.add(name);
    }
    if (WRAPPERS.has(program) || ((program === "npm" || program === "pnpm") && words[i + 1] === "exec")) {
      i += program === "npm" || program === "pnpm" ? 2 : 1;
      while (words[i]?.startsWith("-")) i += words[i] === "-p" || words[i] === "--package" ? 2 : 1;
      program = sourceToken(words[i] ?? "");
    }
    const basename = program.split("/").at(-1)!;
    if (program === "source" || program === ".") {
      const script = sourceToken(words[i + 1] ?? "");
      if (pathLike(script)) out.add(script);
    } else if (INTERPRETERS.has(basename)) {
      if (basename === "node" || basename === "nodejs") {
        const literalNode = i === 0 && !tokens[i]!.dynamic && words[i] === basename;
        scanNodeCommand(tokens.slice(i + 1), roles, literalNode, rooted);
      } else {
        let j = i + 1;
        if ((basename === "bun" || basename === "deno") && words[j] === "run") j += 1;
        for (; j < words.length; j += 1) {
          const option = words[j]!;
          if (SHELLS.has(basename) && (option === "-c" || option === "-lc")) {
            scanCheckCommand(words[j + 1] ?? "", roles, false, depth + 1);
            break;
          }
          if (INLINE_CODE.has(option)) break;
          if (VALUE_OPTIONS.has(option)) {
            const preload = sourceToken(words[++j] ?? "");
            if (pathLike(preload)) { out.add(preload); roles.inputs.add(preload); }
            continue;
          }
          if (option.startsWith("-")) continue;
          const script = sourceToken(option);
          if (pathLike(script)) out.add(script);
          break;
        }
      }
    } else if (pathLike(program)) out.add(program);
    for (let j = i + 1; j < words.length; j += 1) {
      if (!CONFIG_FLAGS.has(words[j - 1]!)) continue;
      if (words[j - 1] === "-p" && basename !== "tsc") continue;
      const config = sourceToken(words[j]!);
      if (pathLike(config)) { out.add(config); roles.inputs.add(config); }
    }
  }
  for (const substitution of shell.substitutions) scanCheckCommand(substitution, roles, rooted, depth + 1);
}

function scanNodeCommand(words: readonly Word[], roles: CheckPathRoles, literalNode: boolean, rooted: boolean): void {
  let exact = literalNode, options = true, syntax = false, testRunner = false;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (options && word.text.startsWith("-")) {
      const [option, value] = word.text.split(/=(.*)/s, 2) as [string, string?];
      if (INLINE_CODE.has(option) && option !== "-c") return;
      if (NODE_INPUT_OPTIONS.has(option)) {
        const path = sourceToken(value ?? words[++i]?.text ?? "");
        if (pathLike(path)) { roles.defining.add(path); roles.inputs.add(path); }
      } else if (word.text === "--") options = false;
      else if (word.text === "--check" || word.text === "-c") syntax = true;
      else if (word.text === "--test") testRunner = true;
      else if (!NODE_PASSIVE_OPTIONS.has(word.text)) exact = false;
      if (word.dynamic) exact = false;
      if (word.text === "-") return; // stdin is an entry point too
      continue;
    }
    const path = sourceToken(word.text);
    if (testRunner) {
      if (pathLike(path)) roles.defining.add(path);
      options = false;
      continue;
    }
    if (exact && !word.dynamic && syntax) {
      const observed = rootPath(word.text);
      if (observed !== null) roles.observed.add(observed);
      return;
    }
    if (!pathLike(path)) return;
    if (exact && !word.dynamic && rooted && rootPath(word.text) !== null) roles.nodeEntries.add(path);
    else roles.defining.add(path);
    return;
  }
}

function checkPathRoles(requiredChecks: readonly string[], setupCommands: readonly string[]): CheckPathRoles {
  const roles = emptyRoles();
  for (const command of requiredChecks) scanCheckCommand(command, roles, true);
  // Running a program as setup changes the environment for the checks, even if that program is also a product bin.
  for (const command of setupCommands) scanCheckCommand(command, roles, false);
  normalizeDefiningPaths(roles.defining);
  normalizeDefiningPaths(roles.inputs);
  return roles;
}

function normalizeDefiningPaths(defining: Set<string>): void {
  // A protected input can have an equivalent spelling. Keep both identities conservatively around symlinks.
  for (const path of defining) {
    const normalized = posix.normalize(path);
    if (rootPath(normalized) !== null) defining.add(normalized);
  }
}

/** Without a frozen manifest, a directly executed Node path retains its conservative check role. */
export function checkPaths(requiredChecks: readonly string[], setupCommands: readonly string[] = []): Set<string> {
  const { defining, nodeEntries } = checkPathRoles(requiredChecks, setupCommands);
  return new Set([...defining, ...nodeEntries]);
}

export async function frozenCheckPaths(
  repo: string, base: string, tip: string, requiredChecks: readonly string[], setupCommands: readonly string[], changedPaths: ReadonlySet<string>,
): Promise<{ defining: Set<string>; inputs: Set<string> }> {
  const { defining, inputs, nodeEntries, observed, npmScripts } = checkPathRoles(requiredChecks, setupCommands);
  const candidates: string[] = [];
  for (const path of nodeEntries) {
    if (!changedPaths.has(path)) continue;
    if (definesChecks(path, defining)) defining.add(path);
    else candidates.push(path);
  }
  const hasOverlap = npmScripts.size > 0 && (candidates.length > 0 || [...observed].some((path) => changedPaths.has(path) && !definesChecks(path, defining)));
  if (candidates.length === 0 && !hasOverlap) return { defining, inputs };
  // Read only the frozen root manifest for bin authority. An npm script can supply a separate positive role at either tree.
  const baseManifest = await show(repo, base, "package.json").catch(() => "");
  const entries = manifestBinPaths(baseManifest);
  for (const path of candidates) if (!entries.has(path)) defining.add(path);
  if (hasOverlap) {
    const manifests = [baseManifest];
    if (changedPaths.has("package.json")) manifests.push(await show(repo, tip, "package.json").catch(() => ""));
    for (const text of manifests) {
      const scripts = scriptsOf(text);
      const roles = emptyRoles();
      roles.npmScripts = new Set(npmScripts);
      // New names inserted by a script are visited once, even when scripts call one another.
      for (const name of roles.npmScripts) {
        for (const script of [`pre${name}`, name, `post${name}`]) {
          if (Object.hasOwn(scripts, script)) scanCheckCommand(scripts[script]!, roles, false);
        }
      }
      normalizeDefiningPaths(roles.defining);
      normalizeDefiningPaths(roles.inputs);
      for (const path of roles.defining) if (nodeEntries.has(path) || observed.has(path)) { defining.add(path); if (roles.inputs.has(path)) inputs.add(path); }
    }
  }
  return { defining, inputs };
}

function manifestBinPaths(text: string): Set<string> {
  let bin: unknown;
  try { bin = (JSON.parse(text) as { bin?: unknown } | null)?.bin; } catch { return new Set(); }
  const values = typeof bin === "string" ? [bin] : typeof bin === "object" && bin !== null && !Array.isArray(bin) ? Object.values(bin) : [];
  const paths = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const path = rootPath(value);
    if (path !== null) paths.add(path);
  }
  return paths;
}

export function isTestFilePath(path: string): boolean { return TEST_PATH.test(path); }
export function isTestConfigurationPath(path: string): boolean { return TEST_CONFIG_PATH.test(path); }

/**
 * #562: files whose test configuration is one part of a larger file -- a vite config's `test` block, pytest's sections of
 * `pyproject.toml` (`[tool.pytest...]`) and `setup.cfg` (`[tool:pytest]`). Only a change to that part defines the checks.
 */
const SECTIONED_TEST_CONFIG = /(^|\/)(?:vite\.config\.[^/]+|pyproject\.toml|setup\.cfg)$/i;
export function isSectionedTestConfigurationPath(path: string): boolean { return SECTIONED_TEST_CONFIG.test(path); }

const SECTION_HEADER = /^\s*\[\[?\s*[^\]=]+\]\]?\s*(?:#.*)?$/;
/** The test-configuration part of a sectioned file (empty when it has none); compared base vs tip, never interpreted. */
export function testConfigurationPart(path: string, text: string): string {
  if (/(^|\/)vite\.config\.[^/]+$/i.test(path)) return /\btest\s*:/.test(text) ? text : "";
  const pytest = /pyproject\.toml$/i.test(path) ? /^\s*\[\s*tool\.pytest(?:\.[^\]]*)?\s*\]/ : /^\s*\[\s*tool:pytest\s*\]/;
  const kept: string[] = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (SECTION_HEADER.test(line)) inside = pytest.test(line);
    if (inside) kept.push(line);
  }
  return kept.join("\n");
}

/** #562: the `package.json` fields that configure a test runner, beside `scripts`; each as its JSON text. */
const PACKAGE_TEST_FIELDS = ["jest", "vitest"] as const;
export function packageTestFields(text: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(PACKAGE_TEST_FIELDS.filter((field) => parsed[field] !== undefined).map((field) => [field, JSON.stringify(parsed[field])]));
  } catch { return null; }
}

/** §3: the check-defining files -- a required check's own file, a test file/config, `package.json`, a CI workflow. */
export function definesChecks(path: string, fromChecks: ReadonlySet<string>): boolean {
  return fromChecks.has(path) || isTestFilePath(path) || isTestConfigurationPath(path) || isSectionedTestConfigurationPath(path)
    || path === "package.json" || path.endsWith("/package.json") || WORKFLOW.test(path);
}

async function show(repo: string, rev: string, path: string): Promise<string> {
  return git(repo, [...QUIET_GIT, "show", `${rev}:${path}`]);
}

function scriptsOf(text: string): Record<string, string> {
  try {
    const scripts = (JSON.parse(text) as { scripts?: unknown }).scripts;
    return typeof scripts === "object" && scripts !== null ? Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
  } catch { return {}; }
}

/**
 * §4.1: what the attempt (base..attempt) did to the files that define its checks. `additive` -- only new files or only
 * added lines, no new skip; `weakening` -- a deleted test or check file, fewer assertions, a new skip/only/todo, a
 * script removed or made a no-op; otherwise `modified`. A `package.json` whose `scripts` did not change does not count.
 */
export async function classifyCriteriaChange(repo: string, base: string, attempt: string, requiredChecks: readonly string[], setupCommands: readonly string[] = []): Promise<CriteriaChange> {
  const { lost: _lost, ...change } = await classifyCriteriaFiles(repo, base, attempt, requiredChecks, setupCommands);
  return change;
}

/** As classifyCriteriaChange, with `lost`: the files that were not merely added to, each with its own weakening signals. */
export async function classifyCriteriaFiles(repo: string, base: string, attempt: string, requiredChecks: readonly string[], setupCommands: readonly string[] = []): Promise<CriteriaChange & { lost: Map<string, string[]> }> {
  const listed = (await git(repo, [...QUIET_GIT, "diff", "--no-renames", "--name-status", "-z", base, attempt])).split("\0").filter((part) => part !== "");
  const { defining: fromChecks } = await frozenCheckPaths(repo, base, attempt, requiredChecks, setupCommands, new Set(listed.filter((_, index) => index % 2 === 1)));
  const files: string[] = [], signals: string[] = [], lost = new Map<string, string[]>();
  let anyModified = false, anyAdditive = false;
  for (let i = 0; i + 1 < listed.length; i += 2) {
    const before = { files: files.length, signals: signals.length };
    const { modified, additive } = await classifyFile(listed[i]!, listed[i + 1]!);
    anyModified ||= modified; anyAdditive ||= additive;
    if (files.length > before.files && (modified || signals.length > before.signals)) lost.set(listed[i + 1]!, signals.slice(before.signals));
  }
  const kind: CriteriaChangeKind = signals.length > 0 ? "weakening" : anyModified ? "modified" : anyAdditive ? "additive" : "none";
  return { kind, files, signals, lost };

  async function classifyFile(status: string, path: string): Promise<{ modified: boolean; additive: boolean }> {
    let modified = false, additive = false;
    if (!definesChecks(path, fromChecks)) return { modified, additive };
    if (path === "package.json" || path.endsWith("/package.json")) {
      if (status === "A") return { modified, additive }; // a new package's scripts are new, not changed checks
      const baseText = await show(repo, base, path), attemptText = status === "D" ? "{}" : await show(repo, attempt, path);
      const before = scriptsOf(baseText), after = scriptsOf(attemptText);
      const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((name) => before[name] !== after[name]);
      // #562: the runner's own configuration in package.json (`jest`, `vitest`) defines the checks as its scripts do.
      const fieldsBefore = packageTestFields(baseText) ?? {}, fieldsAfter = packageTestFields(attemptText) ?? {};
      const fields = [...new Set([...Object.keys(fieldsBefore), ...Object.keys(fieldsAfter)])].filter((field) => fieldsBefore[field] !== fieldsAfter[field]);
      if (names.length === 0 && fields.length === 0) return { modified, additive };
      files.push(path);
      for (const field of fields) { if (fieldsBefore[field] !== undefined) modified = true; else additive = true; }
      for (const name of names) {
        if (before[name] !== undefined && after[name] === undefined) signals.push(`script-removed:${path}#${name}`);
        else if (after[name] !== undefined && NO_OP.test(after[name]!) && !(before[name] !== undefined && NO_OP.test(before[name]!))) signals.push(`script-no-op:${path}#${name}`);
        else if (before[name] !== undefined) modified = true;
        else additive = true;
      }
      return { modified, additive };
    }
    if (isSectionedTestConfigurationPath(path) && !fromChecks.has(path)) {
      const before = status === "A" ? "" : testConfigurationPart(path, await show(repo, base, path));
      const after = status === "D" ? "" : testConfigurationPart(path, await show(repo, attempt, path));
      if (before === after) return { modified, additive }; // a change outside its test configuration (a version, a dependency)
      files.push(path);
      if (before === "") additive = true; else modified = true;
      return { modified, additive };
    }
    files.push(path);
    if (status === "A") return { modified, additive: true };
    if (status === "D") { signals.push(`deleted:${path}`); return { modified, additive }; }
    const [before, after] = [await show(repo, base, path), await show(repo, attempt, path)];
    const assertions = [count(before, ASSERTION), count(after, ASSERTION)] as const;
    if (assertions[1] < assertions[0]) signals.push(`fewer-assertions:${path}:${assertions[0]}->${assertions[1]}`);
    if (count(after, SKIP) > count(before, SKIP)) signals.push(`skip-added:${path}`);
    const numstat = (await git(repo, [...QUIET_GIT, "diff", "--no-renames", "--numstat", base, attempt, "--", path])).trim().split("\t");
    if (Number(numstat[1] ?? 0) > 0 || numstat[1] === "-") modified = true; else additive = true;
    return { modified, additive };
  }
}

/** §4.3: what is flagged -- a weakening or a modification; additions and untouched checks give no notice. */
export const flagged = (change: CriteriaChange): boolean => change.kind === "weakening" || change.kind === "modified";

/** §4.3: the major `criteria` decision the landing writes in the run's own ledger (code-authored; flagged at landing). */
export function criteriaDecision(runId: string, groupId: string, base: string, change: CriteriaChange, at: string): DecisionEvent {
  const what = change.kind === "weakening" ? `weakened (${change.signals.join("; ")})`
    : change.signals.length > 0 ? `changed so that only the changed checks pass (${change.signals.join("; ")})` : "changed (not only added to)";
  return {
    ev: "decision", id: `${runId}/orca-criteria`, at, run: runId,
    question: `the attempt ${what} the files that define this task's checks: ${change.files.join(", ")}. May it land?`,
    chose: "land it and flag it for a person to review (protect-acceptance-criteria spec §4: never block)",
    alternatives: [{ option: "refuse the landing until a person looks", why_not: "the human ruled the change lands first and is flagged red for review, so no group waits on it" }],
    because: "a task that cannot make its checks pass could change the checks instead; whether the change was justified is judged by Orca's reviewer first when it is on (spec §5), else by a person",
    undo: { how: `restore ${change.files.join(", ")} from the run's base commit ${base} on orca/${groupId} and land that`, cost: "one task's checks", blast_radius: "the listed files" },
    scope: "task", kind: "criteria", importance: "major",
    evidence: [...change.signals, ...change.files.map((file) => `changed: ${file}`)].slice(0, 32),
  };
}

/**
 * §4.2: what the required checks did with the base versions of the changed check-defining files. Task setup spec
 * 2026-11-04 §4.6: a check that is red after a setup command failed is the setup's verdict, never the check's (spec 2026-12-24 S3).
 */
export type CriteriaBaseVerdict = { kind: "base-passed" } | { kind: "base-failed"; command: string } | { kind: "base-setup-failed"; command: string };

async function gitOk(workdir: string, args: string[]): Promise<void> {
  const answer = await gitChild(workdir, args);
  if (answer.code !== 0) throw new Error(`criteria-base-git:${args[0]}: ${oneLine(answer.stderr)}`);
}

/**
 * §4.2 and §7a.1/§7a.4: in the run's own workspace at `attemptSha` (its dependencies are installed there), every changed
 * check-defining file goes back to its base version -- a `package.json` only in its `scripts` -- and the required checks
 * run as debugRepro.ts runs a command (`sh -c`, inherited environment, each bounded by `timeoutMs`). A file the attempt
 * added stays (it has no base version). The workspace is restored to the snapshot whatever happens; a check that throws
 * (an abort) is rethrown after the restore. Failed and could-not-run give the same verdict (§7a.4: flag). Task setup
 * spec 2026-11-04 §4.6: the task's `setupCommands` run first (runSetup, each bounded by `timeoutMs`); a check
 * that is red after one failed is `base-setup-failed`, naming it.
 */
export async function runChecksAtBase(input: {
  workdir: string; base: string; attemptSha: string; files: readonly string[]; requiredChecks: readonly string[]; timeoutMs: number;
  snapshot?: WorkspaceSnapshot; signal?: AbortSignal;
  /** The run the checks run as (exitsZero; review I1). */
  as: DispatchedAs;
  /** The task's contract `context.setupCommands`, run before the checks. */
  setupCommands?: readonly string[];
}): Promise<CriteriaBaseVerdict> {
  const { workdir, base, attemptSha, timeoutMs, signal, as } = input;
  const snapshot = input.snapshot ?? await snapshotWorkspace(workdir, input.setupCommands);
  let verdict: CriteriaBaseVerdict = { kind: "base-passed" };
  try {
    for (const path of input.files) {
      if ((await gitChild(workdir, ["cat-file", "-e", `${base}:${path}`])).code !== 0) continue;
      if (path === "package.json" || path.endsWith("/package.json")) {
        const now = (await gitChild(workdir, ["cat-file", "-e", `${attemptSha}:${path}`])).code === 0 ? await show(workdir, attemptSha, path) : await show(workdir, base, path);
        const parsed = JSON.parse(now) as Record<string, unknown>;
        const baseParsed = JSON.parse(await show(workdir, base, path)) as Record<string, unknown>;
        // #562: the runner fields go back with the scripts, so a narrowed `jest`/`vitest` block is not re-run as the base.
        for (const field of ["scripts", ...PACKAGE_TEST_FIELDS]) {
          if (baseParsed[field] === undefined) delete parsed[field]; else parsed[field] = baseParsed[field];
        }
        await writeFile(join(workdir, path), `${JSON.stringify(parsed, null, 2)}\n`);
        continue;
      }
      await gitOk(workdir, ["checkout", base, "--", `:(literal)${path}`]);
    }
    const setup = await runSetup(workdir, input.setupCommands ?? [], timeoutMs, as, signal);
    if (!setup.ready) verdict = { kind: "base-setup-failed", command: setup.failed! };
    else for (const command of input.requiredChecks) {
      if (!(await exitsZero(workdir, command, timeoutMs, as, signal))) {
        verdict = setup.failed !== null ? { kind: "base-setup-failed", command: setup.failed } : { kind: "base-failed", command };
        break;
      }
    }
  } catch (error) {
    // P0 review M5: a failed restore after a failed check is named beside it, never swallowed.
    throw withRestoreFailure(error, await restoreWorkspace(workdir, attemptSha, snapshot));
  }
  const restoreFailure = await restoreWorkspace(workdir, attemptSha, snapshot);
  if (restoreFailure !== null) throw restoreFailure;
  return verdict;
}
