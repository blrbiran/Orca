import { createHash } from "node:crypto";
import { git } from "../scheduler/gitExec.js";
import { QUIET_GIT } from "./workspace.js";
import { classifyCriteriaFiles, definesChecks, frozenCheckPaths, isSectionedTestConfigurationPath, isTestConfigurationPath, isTestFilePath, packageTestFields, testConfigurationPart } from "./criteriaProtection.js";

export interface ExistingTestChanges {
  paths: string[];
  weakeningSignals: string[];
  digest: string;
  /** Spec 2026-12-23 rule 3, when the group had open `test-change` flags: those this scan read; an answer to the record closes them. */
  flags?: string[];
  /** A path also compared with the tree before the landing that flagged it, and that commit. */
  since?: Record<string, string>;
}

/** An open flag's landing: the commit that landed the flagged run. */
export interface FlaggedLanding { decisionId: string; landed: string }

export interface AcceptanceCheckInputs { checks: readonly string[]; setupCommands: readonly string[] }

const ASSERTION = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(|\bassert\s+\S/g;
const SKIP = /\b(?:it|test|describe)\.(?:skip|only|todo)\b|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.skip|\bt\.skip\s*\(|\b(?:skip|only|todo)\s*:\s*(?:true|["'`][^"'`]*["'`])/g;
const TEST_DECLARATION = /\b(?:it|test)\s*(?:\.(?:only|skip|todo)\s*)?\(|\bx(?:it|test)\s*\(/g;
/** An exit that can be non-zero: any whose value is not literally 0. */
const FAILING_EXIT = /\bprocess\.exit(?:Code\s*=(?!=)|\s*\()(?!\s*(?:0\s*)?(?:[);\n]|$))|\bsys\.exit\s*\((?!\s*0?\s*\))|\bexit\s+(?!0\b)["'$\d]/g;
/** A failure a shell script swallows. */
const FAILURE_IGNORED = /\|\|\s*(?:true\b|:(?=\s|$))|\bset\s+\+[a-z]*e/g;
const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

async function show(repo: string, rev: string, path: string): Promise<string> {
  return git(repo, [...QUIET_GIT, "show", `${rev}:${path}`]);
}

function packageScripts(text: string): Record<string, string> | null {
  try {
    const scripts = (JSON.parse(text) as { scripts?: unknown } | null)?.scripts;
    return typeof scripts === "object" && scripts !== null
      ? Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {};
  } catch { return null; }
}

const packagePath = (path: string): boolean => path === "package.json" || path.endsWith("/package.json");
const workflowPath = (path: string): boolean => path.startsWith(".github/workflows/");

/** What a changed test file, or a changed program a check runs, lost: fewer assertions or tests, a new skip. */
function contentSignals(path: string, before: string, after: string, program: boolean): string[] {
  const signals: string[] = [];
  const fewer = (name: string, pattern: RegExp): void => {
    const was = count(before, pattern), is = count(after, pattern);
    if (is < was) signals.push(`${name}:${path}:${was}->${is}`);
  };
  fewer("fewer-assertions", ASSERTION);
  if (count(after, SKIP) > count(before, SKIP)) signals.push(`skip-added:${path}`);
  fewer("test-declaration-removed", TEST_DECLARATION);
  if (program) {
    fewer("fewer-failing-exits", FAILING_EXIT);
    if (count(after, FAILURE_IGNORED) > count(before, FAILURE_IGNORED)) signals.push(`failure-ignored:${path}`);
  }
  return signals;
}

/** Compare test files and the existing files that determine which checks run at this frozen base and checked tip. */
export async function existingTestChanges(
  repo: string, base: string, tip: string, inputs: AcceptanceCheckInputs = { checks: [], setupCommands: [] },
  landings: readonly FlaggedLanding[] = [],
): Promise<ExistingTestChanges> {
  const changed = (await git(repo, [...QUIET_GIT, "diff", "--no-renames", "--name-status", "-z", base, tip])).split("\0").filter((part) => part !== "");
  const { defining: fromChecks, inputs: configuration } = await frozenCheckPaths(repo, base, tip, inputs.checks, inputs.setupCommands, new Set(changed.filter((_, index) => index % 2 === 1)));
  const paths = new Set<string>();
  const weakeningSignals = new Set<string>();
  for (let index = 0; index + 1 < changed.length; index += 2) {
    const status = changed[index]!;
    const path = changed[index + 1]!;
    if (!definesChecks(path, fromChecks)) continue;

    if (packagePath(path)) {
      if (status === "A") continue;
      const baseText = await show(repo, base, path), tipText = status === "D" ? "{}" : await show(repo, tip, path);
      const before = packageScripts(baseText);
      const after = packageScripts(tipText);
      if (before === null || after === null) {
        paths.add(path);
        weakeningSignals.add(`package-scripts-unreadable:${path}`);
        continue;
      }
      const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((name) => before[name] !== after[name]);
      const changedExisting = names.filter((name) => before[name] !== undefined);
      // #562: the runner's own configuration in package.json (`jest`, `vitest`) decides which tests run, as scripts do; a
      // new one is gated as a new test config file is.
      const fieldsBefore = packageTestFields(baseText) ?? {}, fieldsAfter = packageTestFields(tipText) ?? {};
      const fields = [...new Set([...Object.keys(fieldsBefore), ...Object.keys(fieldsAfter)])].sort().filter((field) => fieldsBefore[field] !== fieldsAfter[field]);
      if (changedExisting.length === 0 && fields.length === 0) continue;
      paths.add(path);
      for (const name of changedExisting) {
        if (after[name] === undefined) weakeningSignals.add(`script-removed:${path}#${name}`);
        else weakeningSignals.add(`script-changed:${path}#${name}`);
      }
      for (const field of fields) weakeningSignals.add(`${fieldsBefore[field] === undefined ? "test-config-added" : "test-config-changed"}:${path}#${field}`);
      continue;
    }

    if (isSectionedTestConfigurationPath(path) && !fromChecks.has(path)) {
      const before = status === "A" ? "" : testConfigurationPart(path, await show(repo, base, path));
      const after = status === "D" ? "" : testConfigurationPart(path, await show(repo, tip, path));
      if (before === after) continue; // a change outside its test configuration (a version, a dependency)
      paths.add(path);
      weakeningSignals.add(before === "" ? `test-config-added:${path}` : `test-config-changed:${path}`);
      continue;
    }

    if (isTestFilePath(path)) {
      if (status === "A") {
        const after = await show(repo, tip, path);
        if (count(after, SKIP) > 0) {
          paths.add(path);
          weakeningSignals.add(`skip-added:${path}`);
        }
        continue;
      }
      paths.add(path);
      if (status === "D") {
        weakeningSignals.add(`deleted:${path}`);
        continue;
      }
      for (const signal of contentSignals(path, await show(repo, base, path), await show(repo, tip, path), fromChecks.has(path))) weakeningSignals.add(signal);
      continue;
    }

    if (isTestConfigurationPath(path)) {
      paths.add(path);
      weakeningSignals.add(status === "A" ? `test-config-added:${path}` : `test-config-changed:${path}`);
      continue;
    }
    if (workflowPath(path)) {
      if (status === "A") continue;
      paths.add(path);
      weakeningSignals.add(`workflow-changed:${path}`);
      continue;
    }
    if (fromChecks.has(path) && status !== "A") {
      paths.add(path);
      if (status === "D") weakeningSignals.add(`check-script-deleted:${path}`);
      else if (configuration.has(path)) weakeningSignals.add(`test-config-changed:${path}`);
      else for (const signal of contentSignals(path, await show(repo, base, path), await show(repo, tip, path), true)) weakeningSignals.add(signal);
    }
  }
  const flags: string[] = [], since: Record<string, string> = {};
  for (const { decisionId, landed } of landings) {
    let before: string, lost: Map<string, string[]>, outstanding: Map<string, string[]>;
    try {
      before = (await git(repo, [...QUIET_GIT, "rev-parse", "--verify", "--quiet", "--end-of-options", `${landed}^1`])).trim();
      ({ lost } = await classifyCriteriaFiles(repo, before, landed, inputs.checks, inputs.setupCommands));
      ({ lost: outstanding } = await classifyCriteriaFiles(repo, before, tip, inputs.checks, inputs.setupCommands));
    } catch { continue; } // not readable: the flag is not listed, so no answer here closes it
    if (lost.size === 0) continue; // flagged for something this scan does not see
    flags.push(decisionId);
    for (const path of lost.keys()) {
      const signals = outstanding.get(path);
      if (signals === undefined) continue; // restored, or only added to since
      paths.add(path);
      since[path] ??= before;
      for (const signal of signals) weakeningSignals.add(signal);
    }
  }
  const sortedPaths = [...paths].sort();
  return { paths: sortedPaths, weakeningSignals: [...weakeningSignals].sort(), digest: sha256(JSON.stringify(sortedPaths)),
    ...(landings.length === 0 ? {} : { flags, since }) };
}
