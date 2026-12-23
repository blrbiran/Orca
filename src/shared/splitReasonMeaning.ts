/**
 * The plain-words meaning of a split hand-back reason (#107, #784): one table, read by the split prompt, `orca requirement
 * show` (text and `--json`) and the panel. A reason stays a code wherever it is stored; its meaning is added where it is read.
 * Plain values, no imports: every `orca` start and the browser bundle load it.
 *
 * A key is the code's head, or `expand:<refusal>` / `import:<item>` where the head alone says nothing. `{{n}}` is the
 * code's n-th part (`delivery-graph-edge:<1>:<2>`), `{{n+}}` that part and all after it. A code with no entry (`plan:`, `graph:`,
 * `schema:`, other `import:` items) carries its checker's own message. The Chinese table (web/src/locales/zh.ts
 * `zhSplitReasons`) has the same keys; web/tests/requirementsFlow.test.tsx holds the two equal.
 */
export const SPLIT_REASON_MEANINGS: Readonly<Record<string, string>> = {
  "expand:investigate-target": "an investigate task (loopPlan investigate, or no loopPlan and the label investigate) must name exactly one target path, an exact path with no `*`",
  "expand:design-target": "a design task (loopPlan design, or no loopPlan and the label design or doc) must not name `**` as a target path",
  "expand:path-shape": "a target path is not an exact relative path, `<directory>/**` or `**`",
  "expand:unknown-plan": "the loopPlan is not one of standard, bugfix, refactor, design, investigate",
  "expand:investigate-max-files": "an investigate task writes exactly one file",
  "expand:skills-shape": "the task's skills are not a profile name or a list of skill names",
  path: "this target path is not legal in the overview's commit: it goes through an existing file (its nearest existing ancestor must be a directory; the repository root counts), names an existing file or submodule as `<directory>/**`, or is not an exact relative path or `<directory>/**`; a new file, or `<directory>/**` for a new directory, under directories that do not exist yet is fine",
  command: "an npm setup or check command names a script or workspace that does not exist in the overview's commit: name a script that is already in that package's `scripts` (as `manifests` lists them) and a workspace the root package.json lists, or a command that is not npm",
  trace: "this id is neither an acceptance criterion's id nor an accepted decision's id in the requirement document",
  untraced: "no task traces this acceptance criterion; every one must be traced by at least one task",
  dir: "this is not a directory key the project overview lists",
  "checks-primary": "the task's first writes entry (its primary directory) has no checks",
  "ledger-path": "only the task's first writes entry (its primary directory) may name `.decisions` as a target path",
  "bugfix-test-scope": "this bugfix uses reproduce-first but its writable target paths include no regression test; add a test path or choose a loop without reproduce-first",
  "setup-lockfile": "this setup command runs `npm ci`, or an `npm install` that writes package-lock.json, but the repository root commits no package-lock.json or npm-shrinkwrap.json: `npm ci` fails without one, and a setup that creates the lockfile is refused; omit `setup` if nothing needs installing, else use `npm install --no-package-lock`",
  "check-module-system": "this check runs `node -e` (or `--eval`, `-p`) with `require(` of something other than a Node built-in, but the package.json of the directory it runs in says \"type\": \"module\", so the repository's files are ES modules that require() cannot load as the check expects; run the repository's own test scripts (as `manifests` lists them), or load modules with `node --input-type=module -e` and `await import(...)`",
  "check-git-state": "this check reads git history or the diff (`git diff --name-only`, `git diff --stat`, `git rev-parse` or `git log`), so it tests what was committed rather than the delivered files, and fails once an earlier task has landed; check the delivered files or run the repository's tests instead (`git diff --exit-code`, asserting a formatter changed nothing, is fine), and do not write verify-only tasks",
  "check-docs-only-suite": "this task's deliverable is a document (its plan is design or investigate) or every target path of this task is documentation, but a required check runs the repository-wide test suite (such as `npm test`, `pytest` or `go test ./...`), which this task cannot repair if it fails in source it may not change; check the delivered documents instead (for example `test -s README.md` or `grep -q '<heading>' docs/guide.md`), or run only a test that reads them; the repository-wide suite belongs to a task that changes source",
  "check-write-scope": "the task's check names a committed test file outside the task's targetPaths, so the task could not change that test to make the check pass (another task writing it does not count); add the file (or its directory as `<directory>/**`) to this task's targetPaths, or check only files this task may write",
  "import:duplicate-dependency": "the task names the same dependency twice",
  "import:dangling-dependency": "the task depends on a taskId no task in this split has",
  "import:duplicate-success-condition": "two acceptance criteria have the same text, so the plan's success conditions repeat",
  "delivery-graph-unit-unknown-task": "`{{2}}` is listed under unit `{{1}}` but no task has that taskId",
  "delivery-graph-unit-unassigned": "task `{{1}}` is in no unit; every task belongs to exactly one",
  "delivery-graph-unit-ambiguous": "task `{{1}}` is listed under more than one unit",
  "delivery-graph-edge": "task `{{1}}` depends on `{{2}}` in another unit, but its own unit's `dependsOn` does not name that unit; name the unit there (a dependency inside one unit needs no entry)",
  "delivery-graph-independent": "tasks `{{1}}` and `{{2}}` have an edge between units the requirement calls independent; remove the edge, or move one of the units out of that `independent` group",
  "delivery-graph-layer": "unit `{{2}}` sits in a later `independent` wave but reaches no unit of the wave before it; add a dependency path from this unit to a unit in the previous wave",
  "delivery-graph-independent-order": "unit `{{1}}` depends on unit `{{2}}` directly or indirectly. Put dependent units in separate waves",
  "delivery-graph-task-order": "task `{{1}}` must wait for all tasks in its declared predecessor unit `{{2+}}`. Add the missing task dependencies",
  "delivery-graph-predecessor-without-tasks": "task `{{1}}` names a missing or empty predecessor unit `{{2+}}`. Give that unit a task or correct its name",
  "delivery-graph-scheduled-order": "task `{{1}}` must follow `{{2}}` in the effective schedule, but their units are declared independent. Separate overlapping writes or correct the independent groups",
  "delivery-graph-final-verification": "`finalVerification` names task `{{1}}`, whose `checks` do not use a recognized direct full-suite command. Use a direct command such as `npm test`, `npx vitest run`, or `pytest`; Orca retries a red full-suite check and preserves both results. Keep lint or other checks as separate entries.",
  "delivery-order-graph-missing": "the Delivery order section of the requirement document lists units, but the draft has no `deliveryGraph`; add one that names each listed unit by its id (U1, U2, …) as `units[].unit`",
  "delivery-order-unit-untasked": "the Delivery order section of the requirement document lists unit `{{1}}`, but no task has `unit: {{1}}`; give that unit at least one task",
  "delivery-order-unit-missing": "the Delivery order section of the requirement document lists unit `{{1}}`, but no `deliveryGraph` unit is named `{{1}}` or it has no task; name a unit `{{1}}` and give it at least one task",
  "delivery-order-missing": "the Delivery order section of the requirement document says `{{2}}` comes after `{{1}}`, but not every task of `{{2}}` waits (directly or through other tasks) for every task of `{{1}}`; add the missing task dependencies",
  "delivery-order-extra": "the Delivery order section of the requirement document says `{{1}}` and `{{2}}` run in parallel, but a task of one waits (directly or through other tasks) for a task of the other; remove that dependency",
  "delivery-order-serialized": "the Delivery order section of the requirement document says `{{1}}` and `{{2}}` run in parallel, but their tasks list overlapping target paths, so Orca must run them one after the other; separate their target paths, or, when both must change one file, move that change into a unit of its own after both",
};

const keyOf = (parts: readonly string[]): string => parts[0] === "expand" ? `expand:${parts.at(-1)}` : parts[0] === "import" ? `import:${parts[1]}` : parts[0]!;

export function explainSplitReason(reason: string, meanings: Readonly<Record<string, string>> = SPLIT_REASON_MEANINGS): string | null {
  const parts = reason.split(":"), key = keyOf(parts);
  if (!Object.hasOwn(meanings, key)) return null;
  return meanings[key]!.replace(/\{\{(\d)(\+?)\}\}/g, (_, index: string, rest: string) => rest === "+" ? parts.slice(Number(index)).join(":") : parts[Number(index)] ?? "?");
}
