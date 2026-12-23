/**
 * The plain-words meaning of a split hand-back reason, a leaf (#644 round seven): `orca requirement show` prints it
 * beside each reason, and the command registry loads that formatter for every command, `orca --help` included, so it
 * must not pull in the split validator (requirementSplit.ts re-exports it). Moved verbatim.
 */
import { LOOP_PLAN_IDS, type LoopRefusal } from "./loopPlans.js";

const PATH_MEANING = "this target path is not legal in the overview's commit: it goes through an existing file (its nearest existing ancestor must be a directory; the repository root counts), names an existing file or submodule as `<directory>/**`, or is not an exact relative path or `<directory>/**`; a new file, or `<directory>/**` for a new directory, under directories that do not exist yet is fine";
const COMMAND_MEANING = "an npm setup or check command names a script or workspace that does not exist in the overview's commit: name a script that is already in that package's `scripts` (as `manifests` lists them) and a workspace the root package.json lists, or a command that is not npm";
const EXPAND_MEANING: Record<LoopRefusal, string> = {
  "investigate-target": "an investigate task (loopPlan investigate, or no loopPlan and the label investigate) must name exactly one target path, an exact path with no `*`",
  "design-target": "a design task (loopPlan design, or no loopPlan and the label design or doc) must not name `**` as a target path",
  "path-shape": "a target path is not an exact relative path, `<directory>/**` or `**`",
  "unknown-plan": `the loopPlan is not one of ${LOOP_PLAN_IDS.join(", ")}`,
  "investigate-max-files": "an investigate task writes exactly one file",
  "skills-shape": "the task's skills are not a profile name or a list of skill names",
};

/**
 * #107: a hand-back reason's meaning in plain words, for the codes whose words are not already in the reason; null for
 * reasons that carry their checker's own message (`plan:`, other `import:` items, `graph:`, `schema:`). The reasons
 * themselves stay codes (stored, shown and asserted as such); the meaning is added where they are read.
 */
/**
 * Testers #515/#551: every delivery-graph hand-back had no words, so a model handed the same shape again and burned a
 * call. The codes are one flat prefix (`delivery-graph-unit-order:<a>:<b>`), so the sub-code is `parts[0]` minus the
 * shared prefix. Null for a code this does not know, as every other reason's meaning.
 */
function deliveryGraphMeaning(code: string, parts: readonly string[]): string | null {
  const at = (index: number): string => parts[index] ?? "?";
  switch (code.slice("delivery-graph-".length)) {
    case "unit-unknown-task": return `\`${at(2)}\` is listed under unit \`${at(1)}\` but no task has that taskId`;
    case "unit-unassigned": return `task \`${at(1)}\` is in no unit; every task belongs to exactly one`;
    case "unit-ambiguous": return `task \`${at(1)}\` is listed under more than one unit`;
    case "edge": return `task \`${at(1)}\` depends on \`${at(2)}\` in another unit, but its own unit's \`dependsOn\` does not name that unit; name the unit there (a dependency inside one unit needs no entry)`;
    case "independent": return `tasks \`${at(1)}\` and \`${at(2)}\` have an edge between units the requirement calls independent; remove the edge, or move one of the units out of that \`independent\` group`;
    case "layer": return `unit \`${at(2)}\` sits in a later \`independent\` wave but reaches no unit of the wave before it; add a dependency path from this unit to a unit in the previous wave`;
    case "independent-order": return `unit \`${at(1)}\` depends on unit \`${at(2)}\` directly or indirectly. Put dependent units in separate waves`;
    case "task-order": return `task \`${at(1)}\` must wait for all tasks in its declared predecessor unit \`${parts.slice(2).join(":")}\`. Add the missing task dependencies`;
    case "predecessor-without-tasks": return `task \`${at(1)}\` names a missing or empty predecessor unit \`${parts.slice(2).join(":")}\`. Give that unit a task or correct its name`;
    case "scheduled-order": return `task \`${at(1)}\` must follow \`${at(2)}\` in the effective schedule, but their units are declared independent. Separate overlapping writes or correct the independent groups`;
    case "final-verification": return `\`finalVerification\` names task \`${at(1)}\`, whose \`checks\` do not use a recognized direct full-suite command. Use a direct command such as \`npm test\`, \`npx vitest run\`, or \`pytest\`; Orca retries a red full-suite check and preserves both results. Keep lint or other checks as separate entries.`;
    default: return null;
  }
}

/**
 * Tester #548 §5: what each delivery-order code means. It sees only the code, so it names the ids and points at the
 * requirement document's Delivery order section, where the order is written.
 */
function deliveryOrderMeaning(code: string, parts: readonly string[]): string | null {
  const at = (index: number): string => parts[index] ?? "?";
  const section = "the Delivery order section of the requirement document";
  switch (code.slice("delivery-order-".length)) {
    case "graph-missing": return `${section} lists units, but the draft has no \`deliveryGraph\`; add one that names each listed unit by its id (U1, U2, …) as \`units[].unit\``;
    // Spec 2026-12-02 §2.4 (Revision 1 S7): the multi split's name for unit-missing; it has `unit` on tasks, no deliveryGraph.
    case "unit-untasked": return `${section} lists unit \`${at(1)}\`, but no task has \`unit: ${at(1)}\`; give that unit at least one task`;
    case "unit-missing": return `${section} lists unit \`${at(1)}\`, but no \`deliveryGraph\` unit is named \`${at(1)}\` or it has no task; name a unit \`${at(1)}\` and give it at least one task`;
    case "missing": return `${section} says \`${at(2)}\` comes after \`${at(1)}\`, but not every task of \`${at(2)}\` waits (directly or through other tasks) for every task of \`${at(1)}\`; add the missing task dependencies`;
    case "extra": return `${section} says \`${at(1)}\` and \`${at(2)}\` run in parallel, but a task of one waits (directly or through other tasks) for a task of the other; remove that dependency`;
    case "serialized": return `${section} says \`${at(1)}\` and \`${at(2)}\` run in parallel, but their tasks list overlapping target paths, so Orca must run them one after the other; separate their target paths, or, when both must change one file, move that change into a unit of its own after both`;
    default: return null;
  }
}

export function explainSplitReason(reason: string): string | null {
  const parts = reason.split(":");
  if (parts[0]?.startsWith("delivery-order-") === true) return deliveryOrderMeaning(parts[0], parts);
  // Tester #515/#551: a hand-back from the delivery graph had no words, so a model handed the same shape again. These
  // codes are one flat prefix (`delivery-graph-unit-order:a:b`), not a `delivery-graph:` head with a sub-code.
  if (parts[0]?.startsWith("delivery-graph-") === true) return deliveryGraphMeaning(parts[0], parts);
  switch (parts[0]) {
    case "expand": return EXPAND_MEANING[parts.at(-1) as LoopRefusal] ?? null;
    case "path": return PATH_MEANING;
    case "command": return COMMAND_MEANING;
    case "trace": return "this id is neither an acceptance criterion's id nor an accepted decision's id in the requirement document";
    case "untraced": return "no task traces this acceptance criterion; every one must be traced by at least one task";
    case "dir": return "this is not a directory key the project overview lists";
    case "checks-primary": return "the task's first writes entry (its primary directory) has no checks";
    case "ledger-path": return "only the task's first writes entry (its primary directory) may name `.decisions` as a target path";
    case "bugfix-test-scope": return "this bugfix uses reproduce-first but its writable target paths include no regression test; add a test path or choose a loop without reproduce-first";
    case "setup-lockfile": return "this setup command runs `npm ci`, or an `npm install` that writes package-lock.json, but the repository root commits no package-lock.json or npm-shrinkwrap.json: `npm ci` fails without one, and a setup that creates the lockfile is refused; omit `setup` if nothing needs installing, else use `npm install --no-package-lock`";
    case "check-module-system": return "this check runs `node -e` (or `--eval`, `-p`) with `require(` of something other than a Node built-in, but the package.json of the directory it runs in says \"type\": \"module\", so the repository's files are ES modules that require() cannot load as the check expects; run the repository's own test scripts (as `manifests` lists them), or load modules with `node --input-type=module -e` and `await import(...)`";
    case "check-git-state": return "this check reads git history or the diff (`git diff --name-only`, `git diff --stat`, `git rev-parse` or `git log`), so it tests what was committed rather than the delivered files, and fails once an earlier task has landed; check the delivered files or run the repository's tests instead (`git diff --exit-code`, asserting a formatter changed nothing, is fine), and do not write verify-only tasks";
    case "check-docs-only-suite": return "this task's deliverable is a document (its plan is design or investigate) or every target path of this task is documentation, but a required check runs the repository-wide test suite (such as `npm test`, `pytest` or `go test ./...`), which this task cannot repair if it fails in source it may not change; check the delivered documents instead (for example `test -s README.md` or `grep -q '<heading>' docs/guide.md`), or run only a test that reads them; the repository-wide suite belongs to a task that changes source";
    case "check-write-scope": return "the task's check names a committed test file outside the task's targetPaths, so the task could not change that test to make the check pass (another task writing it does not count); add the file (or its directory as `<directory>/**`) to this task's targetPaths, or check only files this task may write";
    case "import":
      if (parts[1] === "duplicate-dependency") return "the task names the same dependency twice";
      if (parts[1] === "dangling-dependency") return "the task depends on a taskId no task in this split has";
      if (parts[1] === "duplicate-success-condition") return "two acceptance criteria have the same text, so the plan's success conditions repeat";
      return null;
    default: return null;
  }
}
