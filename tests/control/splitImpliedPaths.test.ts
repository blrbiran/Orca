import { describe, expect, it } from "vitest";
import { buildSplitPrompt } from "../../src/control/requirementSplit.js";
import { readDraft } from "../../src/control/requirementRecords.js";
import { readWork } from "../../src/control/queries.js";
import { impliedPathsOutsideTargets, requirementUnitProblems } from "../../src/control/splitImpliedPaths.js";
import { readRequirementView } from "../../src/panel/controlViews.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

// Tester #265: the split gave README.md only to a later docs task while the CLI task's success condition asked it to
// document its new commands; the CLI run wrote README.md, stopped on `allowlist miss` and cost 8.9M tokens. Code now lists,
// as a hint that never refuses a draft, each task whose success condition names a file only another task lists, and the
// instruction tells the model to give a task every file its success condition requires it to change.
const base = VALID_SPLIT.tasks[0]!;
const task = (taskId: string, targetPaths: string[], successCondition: string, dependsOn: string[] = []) =>
  ({ ...base, taskId, title: taskId, targetPaths, successCondition, checks: ["true"], dependsOn, traces: ["AC1", "AC2"] });
const README_SPLIT = { tasks: [
  task("cli", ["src/cli.js"], "src/cli.js prints the history; README.md documents the history command."),
  task("docs", ["README.md"], "README.md documents every command.", ["cli"]),
], notes: "" };

describe("a success condition naming a file only another task may write (#265)", () => {
  it("names the task, the file and its only writer -- the README case", () => {
    // mutation: drop the `mentions` test (warn on every other task's path) -> docs is also listed for src/cli.js, red
    // mutation: return [] -> red
    expect(impliedPathsOutsideTargets(README_SPLIT)).toEqual([{ taskId: "cli", path: "README.md", writers: ["docs"] }]);
  });

  it("a file the task itself lists, exactly or under a directory it lists, is not listed", () => {
    // mutation: drop the own-targets cover test -> cli listed for README.md / docs/guide.md, red
    expect(impliedPathsOutsideTargets({ tasks: [
      task("cli", ["src/cli.js", "README.md"], "README.md documents the history command."),
      task("docs", ["README.md"], "README.md documents every command.", ["cli"]),
    ], notes: "" })).toEqual([]);
    expect(impliedPathsOutsideTargets({ tasks: [
      task("cli", ["src/cli.js", "docs/"], "docs/guide.md explains the history command."),
      task("guide", ["docs/guide.md"], "docs/guide.md is complete.", ["cli"]),
    ], notes: "" })).toEqual([]);
  });

  it("a word that is not a path some task lists, or a longer path that contains one, is not listed", () => {
    // `docs` and `test` are bare words another task lists; config.yaml no task lists; README.md.bak and docs/README.md
    // contain README.md but are other paths.
    // mutation: drop pathLike (bare words count) -> cli listed for docs and test, red
    // mutation: drop the lookbehind / lookahead in `mentions` -> cli listed for README.md, red
    expect(impliedPathsOutsideTargets({ tasks: [
      task("cli", ["src/cli.js"], "The docs and test pass; config.yaml is read; README.md.bak and docs/README.md are untouched."),
      task("docs", ["README.md", "docs", "test"], "README.md documents every command.", ["cli"]),
    ], notes: "" })).toEqual([]);
  });

  it("tester follow-up K: a bare document name (README) counts when exactly one listed path has it", () => {
    // mutation: drop the bare-name test in impliedPathsOutsideTargets -> [], red
    expect(impliedPathsOutsideTargets({ tasks: [
      task("cli", ["src/cli.js"], "src/cli.js prints the history and the README documents it."),
      task("docs", ["README.md"], "README.md documents every command.", ["cli"]),
    ], notes: "" })).toEqual([{ taskId: "cli", path: "README.md", writers: ["docs"] }]);
    // Two listed paths share the name: ambiguous, not listed. A lower-case word (`cli`) is never taken for src/cli.js.
    // mutation: drop the one-path-only test -> cli listed for both READMEs, red
    expect(impliedPathsOutsideTargets({ tasks: [
      task("cli", ["src/cli.js"], "The README documents it."),
      task("docs", ["README.md", "docs/README.md"], "Both are complete.", ["cli"]),
      task("usage", ["USAGE.md"], "The cli is described.", ["cli"]),
    ], notes: "" })).toEqual([]);
  });

  // Ruling (2026-11-18 tester batch D): #353 (c), human ruling 「同意」 -- implied paths are a hint again (one-click
  // add-implied-path kept); the split adds nothing. The three criteria that pinned the #265 auto-add (the split adds the
  // path; the two writers are then serial; applyImpliedPaths, now removed) are rewritten to the hint.
  it("the split leaves the path as a hint, with the view's add command, and adds nothing", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "split", output: README_SPLIT }], startAt: "split" });
    try {
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      const draft = readDraft(x.store, "r", 1);
      expect(draft).toMatchObject({ state: "awaiting-review", reasons: [] });
      expect(draft.impliedPathsAdded ?? []).toEqual([]);
      const cli = (draft.output as { tasks: Array<{ taskId: string; targetPaths: string[] }> }).tasks.find((task) => task.taskId === "cli")!;
      expect(cli.targetPaths).toEqual(["src/cli.js"]);
      expect(readRequirementView(x.store, "e", "r").drafts[0]).toMatchObject({
        reasons: [], impliedPathsOutsideTargets: [{ taskId: "cli", path: "README.md", writers: ["docs"] }],
      });
      const accepted = await x.service.acceptRequirementDraft(x.command("requirement-draft-accept", { draftNo: 1, draftHash: draft.draftHash }));
      expect(accepted).not.toHaveProperty("error");
    } finally { await x.dispose(); }
  });

  it("two tasks whose only link is a path one's condition names stay parallel after acceptance", async () => {
    const parallel = { tasks: [
      task("cli", ["src/cli.js"], "README.md documents the history command."),
      task("docs", ["README.md"], "README.md documents every command."),
    ], notes: "" };
    const x = await requirementHarness({ answers: [{ purpose: "split", output: parallel }], startAt: "split" });
    try {
      await x.until(() => readDraft(x.store, "r", 1).state !== "drafting");
      const draft = readDraft(x.store, "r", 1);
      expect(draft.implicitEdges ?? []).toEqual([]);
      await x.service.acceptRequirementDraft(x.command("requirement-draft-accept", { draftNo: 1, draftHash: draft.draftHash! }));
      const dependsOn = (taskId: string) => (readWork(x.store, "r", taskId) as unknown as { dependsOn: string[] }).dependsOn;
      expect(dependsOn("cli").length + dependsOn("docs").length).toBe(0);
    } finally { await x.dispose(); }
  });

  it("orca requirement show prints one line per entry, and one for an added path", async () => {
    const { findCommand } = await import("../../src/commands/registry.js");
    const found = findCommand(["requirement", "show"]);
    if (!("def" in found)) throw new Error("no requirement show row");
    const out = found.def.format({ drafts: [{ draftNo: 2, layers: [["cli"], ["docs"]], impliedPathsOutsideTargets: [{ taskId: "cli", path: "README.md", writers: ["docs"] }] }] });
    // mutation: drop the line from requirementShow -> red
    expect(out).toContain("draft 2 implied-path-outside-targets: cli mentions README.md, which only docs may write");
    const added = found.def.format({ drafts: [{ draftNo: 3, layers: [["cli"], ["docs"]], impliedPathsAdded: [{ taskId: "cli", path: "README.md", writers: ["docs"] }] }] });
    expect(added).toContain("draft 3 implied-path-added: cli now writes README.md (its success condition names it; docs also writes it, so they run serially)");
  });

  it("the instruction tells the model to give a task every file its success condition requires, in both forms", () => {
    const overview = { canonicalJson: "{}", hash: "b".repeat(64) };
    const rule = "- Give a task every file its `successCondition` requires it to change in its target paths (a README or document it must update included); a task cannot write a file only another task lists.";
    // mutation: drop IMPLIED_PATH_RULE from either instruction -> red
    expect(buildSplitPrompt({ document: "D.", overview, earlierDrafts: [] })).toContain(rule);
    expect(buildSplitPrompt({ document: "D.", overview, earlierDrafts: [], multi: true })).toContain(rule);
  });
});

// Tester #385: the requirement's own delivery units. The splitter read the goal as prose and merged two "independent"
// units while dropping one unit's dependency; only a person's feedback restored the graph. Code now warns, per asked-for
// unit, when the draft has no task that is it, or when the unit's clause names a file its own task does not list --
// a hint that never refuses a draft (memo .superpowers/sdd/plan/brainstorm-369-385.md).
describe("the requirement's own delivery units against the draft (#385)", () => {
  const DOCUMENT = [
    "Delivery follows T1 model, independent T2 matcher and actions, T3 engine, independent T4 CLI and render, T5 README examples, and T6 integration test.",
    "T1 contains src/lock-store.js.",
  ].join("\n");
  const unit = (taskId: string, targetPaths: string[]) => task(taskId, targetPaths, `${taskId} done.`);

  it("names a unit with no task, and a file the unit's clause gives it that its own tasks do not list", () => {
    const merged = { tasks: [unit("T1", ["src/lock-model.js"]), unit("T2", ["src/lock-store.js", "src/cli.js"]), unit("T3", ["src/lock-engine.js"]), unit("T4", ["src/lock-render.js"]), unit("T5", ["README.md"])], notes: "" };
    // mutation: drop the missing-unit branch -> T6 absent, red; drop the own-targets comparison -> T1 absent, red
    expect(requirementUnitProblems(DOCUMENT, merged)).toEqual([
      { unit: "T1", problem: "path", path: "src/lock-store.js" },
      { unit: "T6", problem: "missing" },
    ]);
    const correct = { ...merged, tasks: [unit("T1", ["src/lock-model.js", "src/lock-store.js"]), unit("T2", ["src/cli.js"]), unit("T3", ["src/lock-engine.js"]), unit("T4", ["src/lock-render.js"]), unit("T5", ["README.md"]), unit("T6", ["test/lock-integration.test.js"])] };
    expect(requirementUnitProblems(DOCUMENT, correct)).toEqual([]);
  });

  // Tester #739 (a): a paragraph listing several units gave every unit every path on the line (51 false positives on
  // views-dogfood-20261218-1). A label opens its own clause only where a clause starts; a label mentioned inside another
  // unit's clause ("depends on T1") is a reference. Mutation: go back to whole lines -> T1 gets src/b.js, red.
  it("splits a line into clauses at the unit labels that start one (#739)", () => {
    const out = { tasks: [unit("T1", ["src/a.js", "test/a.test.js"]), unit("T2", ["src/b.js"]), unit("T3", ["src/c.js"])], notes: "" };
    expect(requirementUnitProblems("T1 builds src/a.js and test/a.test.js; T2 builds src/b.js, and T3 builds src/c.js.", out)).toEqual([]);
    expect(requirementUnitProblems("- T1 builds src/a.js\n- T2 depends on T1 and builds src/b.js\nT3: src/c.js", out)).toEqual([]);
    // a single-unit line still owns a path written before its label, and a real miss is still named
    expect(requirementUnitProblems("src/d.js belongs to T1.", out)).toEqual([{ unit: "T1", problem: "path", path: "src/d.js" }]);
    expect(requirementUnitProblems("T1 builds src/a.js; T2 builds src/c.js", out)).toEqual([{ unit: "T2", problem: "path", path: "src/c.js" }]);
  });

  it("a unit label may be carried by its lettered tasks (T2a/T2b), and a multi-directory draft has none", () => {
    const lettered = { tasks: [unit("T1", ["src/lock-model.js", "src/lock-store.js"]), unit("T2a", ["src/matcher.js"]), unit("T2b", ["src/actions.js"]), unit("T3", ["src/lock-engine.js"]), unit("T4", ["src/lock-render.js"]), unit("T5", ["README.md"]), unit("T6", ["test/lock-integration.test.js"])], notes: "" };
    expect(requirementUnitProblems(DOCUMENT, lettered)).toEqual([]);
    const multi = { primary: "m", tasks: [{ ...unit("T1", []), writes: [{ dir: "a", targetPaths: ["src/lock-model.js"] }] }], notes: "" };
    expect(requirementUnitProblems(DOCUMENT, multi as never)).toEqual([]);
  });

  it("orca requirement show prints one line per problem", async () => {
    const { findCommand } = await import("../../src/commands/registry.js");
    const found = findCommand(["requirement", "show"]);
    if (!("def" in found)) throw new Error("no requirement show row");
    const out = found.def.format({ drafts: [{ draftNo: 1, layers: [["T1"], ["T2"]], requirementUnits: [{ unit: "T1", problem: "path", path: "src/lock-store.js" }, { unit: "T6", problem: "missing" }] }] });
    // mutation: drop the lines from requirementShow -> red
    expect(out).toContain("draft 1 requirement-unit-path: the requirement gives src/lock-store.js to T1, which does not list it");
    expect(out).toContain("draft 1 requirement-unit-missing: the requirement names T6, and no task is that unit");
  });
});
