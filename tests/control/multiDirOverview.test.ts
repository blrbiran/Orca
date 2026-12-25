/**
 * Multi-directory projects spec §6.3-§6.4, criterion M5: a clarifying group on a multi-dir project builds one overview per
 * member, in registered order (a `repo` member from its HEAD, a `dir` member from its import commit), composes them into
 * `orca-project-overview-v1` and keeps `commits` per member key on the call's run. The clarify and split prompts of a
 * multi group use the multi instructions and the `project-overview` fence; a single-repository group's bytes are the
 * ones the code wrote before this work (pinned here, and by the C7 golden).
 *
 * Rule 17: HOME, ORCA_VAULT_DIR, ORCA_CONTROL_DIR and ORCA_PROJECTS_FILE are under the harness's temporary root.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { buildRepositoryOverview, dividedOverviewLimits, OVERVIEW_LIMITS, type ProjectOverview } from "../../src/control/requirementOverview.js";
import { buildClarifyPrompt, CLARIFY_INSTRUCTION_V3 } from "../../src/control/requirementClarify.js";
import { buildSplitPrompt, SPLIT_INSTRUCTION_MULTI_V7, SPLIT_INSTRUCTION_V6, SPLIT_JSON_SCHEMA, SPLIT_JSON_SCHEMA_V9, SPLIT_JSON_SCHEMA_MULTI, SPLIT_JSON_SCHEMA_MULTI_V7 } from "../../src/control/requirementSplit.js";
import { multiSplitOutputSchema } from "../../src/control/requirementSchemas.js";
import { readRequirementGroup } from "../../src/control/requirementRecords.js";
import { vaultKeyOf } from "../../src/flow/vault/paths.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { writeTree } from "./fixtures/dirRequirement.js";
import { multiHarness } from "./fixtures/multiRequirement.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE } from "./fixtures/requirementOutputs.js";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
/** The bytes of the single-repository prompts and schemas at commit 2d707b29, before this task. */
const PINNED = {
  // Ruling: 「这次批准改写所有必要的判据」 (human, Orca session 2026-11-18): #341 L1 adds one rule paragraph and head version 4 to the clarify instruction; only the clarify pins below change.
  clarifyInstructionV3: "cdab7affb3aacb5470a07282c9a56c6416af3fbfc7fdac9788423260830c8ae6",
  clarifyPrompt: "b8c5aab40c437f0666bd7fb749e0aa08c5ba86be233ee0a45e3f38cacfe7e452",
  // Split instruction version 2 (the requirement document and Orca's files are in the repository): the pin moves with it.
  // Ruling: human approved rewriting all necessary criteria, Orca session 7753e97d, 2026-10-27
  // Ruling: 「这次批准改写所有必要的判据」 (human, tester feedback round 2026-10-28, controller a9f9d6de): split instruction version 2 -> 3 (#107); the pin is version 3's bytes (with revision mode, same ruling and round) and still encodes: a single-repository prompt is built by the single instruction only.
  // Ruling: 2026-11-04 session af2ceee1, human 「授权改写」: the split prompt gains the setup lines and the schema the setup property (spec §6.3).
  // Ruling: 2026-11-04 session af2ceee1, controller ruling on the C2 review (fix round 1), under the human's 「授权改写」: the answer template gains `"setup": optional,` after `"checks": [ ],`; version stays 3.
  // Ruling: 2026-11-04 session af2ceee1, human 「这次批准改写所有必要的判据」 (controller ruling, Part C final review): the setup and check lines reworded (null allowed, the repository's own scripts, install at the workspace root, checks that are not package scripts are fine).
  // Ruling: 「这个session允许改写必要的判据」 (human, session 3cfc2e73, 2026-11-05): issues #130 and #135 add the no-lockfile setup rule and the check-source rule to the single instruction; version stays 3.
  // Ruling: 「D1-D8其余都同意。」 (human, session 3cfc2e73, 2026-11-05, on the controller's proposals): issue #136 adds the no-verify-only rule to the single instruction; version stays 3.
  // Ruling: 2026-11-08, human 「这次批准改写所有必要的判据」: #168 changes the instruction to version 5 so document-only tasks cannot inherit unfixable repository checks; only this split-prompt hash changes.
  // Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据」 -- #280 adds REGRESSION_CRITERIA_RULE (repository-wide regression criteria are group acceptance's); version stays 5; only this split-prompt hash changes.
  // Ruling (2026-11-12, tester follow-up H): #284 adds the partition-first rule (PARALLEL_RULE) to the split instruction; version stays 5; only this split-prompt hash changes (recomputed over both #280 and #284).
  // Ruling (2026-11-13, tester follow-up I): 「这次批准改写所有必要的判据」 -- #265 adds IMPLIED_PATH_RULE (give a task every file its successCondition requires it to change) to the split instruction; version stays 5; only this split-prompt hash changes.
  // Ruling (session 2026-11-18, tester #351): 「这次批准改写所有必要的判据」 -- PATH_SHAPES and the bugfix rule allow a new file or `<directory>/**` under directories that do not exist yet (never through an existing file); version stays 5; only this split-prompt hash changes.
  splitPrompt: "9a943f1a0bf51ff2b46dff2d009819de02b49eab7ade004a0d1f4c1f5b045643",
  splitSchema: "257941d5d9103ffb4f6a1d31c79fa186f042832b8a99008f3a59a88a5de6349c",
  // #351 addendum: SPLIT_INSTRUCTION_V6 as on main at 6f597477 (branch base 5411cc2b), before version 7; V7 is built
  // from V6 by .replace, so no shared constant may change under V6.
  splitInstructionV6: "9b3e21f41d6a71150077d8780cf5f2a3057a44ae73bce67255ef7be775d79eeb",
} as const;
const FIXED_OVERVIEW = { canonicalJson: "{}", hash: "a".repeat(64) };

const PROMPT_OF = (envelope: { work: { kind: string; prompt?: string } }): string => envelope.work.prompt!;
const FENCE_OF = (prompt: string, name: string): unknown => {
  const match = new RegExp(`<<<ORCA-DATA ${name} ([0-9a-f]{16})\\n([\\s\\S]*?)\\nORCA-DATA ${name} \\1>>>`).exec(prompt);
  expect(match, `the ${name} fence is in the prompt`).not.toBeNull();
  return JSON.parse(match![2]!);
};

describe("the overview across directories (M5, §6.3)", () => {
  it("builds one entry per member in registered order, each from its own commit, and keeps commits per key", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      expect(await x.open()).toMatchObject({ result: { kind: "requirement-opened", groupId: "r" } });
      await x.until(() => x.round(1).state !== "drafting");
      expect(x.round(1).state).toBe("awaiting-answers");
      const run = x.runs()[0]!;
      const overview = run.overview as { hash: string; commits: Record<string, string> };
      expect(Object.keys(overview.commits)).toEqual(["posts", "alpha"]);
      expect(overview.commits.alpha).toBe(x.alphaHead);
      expect(overview.commits.posts).toBe(x.importCommit());
      const composed = FENCE_OF(x.promptOf(0), "project-overview") as ProjectOverview;
      expect(overview.hash).toBe(sha256Canonical(composed));
      expect(composed.schema).toBe("orca-project-overview-v1");
      expect(composed.dirs.map((dir) => [dir.key, dir.name, dir.kind, dir.primary, dir.overview.commit])).toEqual([
        ["posts", "Posts notes", "dir", true, x.importCommit()],
        ["alpha", "Alpha service", "repo", false, x.alphaHead],
      ]);
      // Each member's tree, read from its own target: the folder's committed files and the repository's.
      expect(composed.dirs[0]!.overview.files.listed).toEqual(["README.md", "notes/p1.md"]);
      expect(composed.dirs[1]!.overview.files.listed).toEqual(["README.md", "src/a.ts"]);
      expect(composed.dirs[0]!.overview.docs.entries[0]!.text).toContain("the posts folder.");
      expect(composed.dirs[1]!.overview.docs.entries[0]!.text).toContain("The alpha service.");
      // Each cached under its own dir target id and commit, in the entry of the divided limits it was built with:
      // the default-limits path is never written by a multi run (review fix: the caps key the cache).
      const root = `${x.store.stateDir}.overview`;
      const limitsDir = `limits-${sha256Canonical({ ...OVERVIEW_LIMITS, ...dividedOverviewLimits(2) }).slice(0, 16)}`;
      const postsRepoId = `flow-vault-${vaultKeyOf(realpathSync(x.posts).normalize("NFC"))}`;
      expect(existsSync(join(root, postsRepoId, x.importCommit(), limitsDir, "overview.json"))).toBe(true);
      expect(existsSync(join(root, controlRepoKey("alpha"), x.alphaHead, limitsDir, "overview.json"))).toBe(true);
      expect(existsSync(join(root, postsRepoId, x.importCommit(), "overview.json"))).toBe(false);
      expect(existsSync(join(root, controlRepoKey("alpha"), x.alphaHead, "overview.json"))).toBe(false);
      // The composed prompt: the multi instruction and the fenced project overview, both members inside.
      const prompt = x.promptOf(0);
      // Ruling: 「这次批准改写所有必要的判据」 (human, Orca session 2026-11-18): #341 L1 added a rule to the clarify instruction, so its head is version 4 (was 3).
      // human 2026-12-02 (controller, session b1bc857e), spec 2026-12-02-multi-dir-delivery-order-design.md Revision 1 R1.2:
      // a multi round now states the delivery order (clarify multi v2, whose head is v5's); it still encodes: a multi
      // group gets the several-directories instruction and the project overview.
      // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
      // Ruling: 「这一轮批准改写所有必要的判据」 (human, Orca session c0a392e9, 2026-12-25): #806 makes a new round clarify v7.
      expect(prompt.startsWith("Orca requirement clarification, instruction version 7.")).toBe(true);
      expect(prompt).toContain("for a project made of several directories (repositories or folders), listed in order; the first is the primary");
      expect(prompt).toContain("<<<ORCA-DATA project-overview ");
      expect(prompt).not.toContain("<<<ORCA-DATA repository-overview ");
      expect(prompt).toContain("the posts folder.");
      expect(prompt).toContain("The alpha service.");
      expect(readRequirementGroup(x.store, "r").requirement.repoId).toBe("repo");
    } finally { await x.dispose(); }
  });

  it("builds every member under the limits divided by the member count, so the composed prompt stays one repository's size", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }], alphaFileCount: 2_001 });
    try {
      expect(await x.open()).toMatchObject({ result: { kind: "requirement-opened", groupId: "r" } });
      await x.until(() => x.round(1).state !== "drafting");
      expect(x.round(1).state).toBe("awaiting-answers");
      const composed = FENCE_OF(x.promptOf(0), "project-overview") as ProjectOverview;
      // Two members divide 4,000 paths into 2,000 each: alpha's 2,002 paths are cut, the handful member's are whole.
      const alphaFiles = composed.dirs[1]!.overview.files;
      expect(alphaFiles.listed).toHaveLength(2_000);
      expect(alphaFiles.listed[0]).toBe("README.md");
      expect(alphaFiles).toMatchObject({ total: 2_002, cut: true });
      expect(alphaFiles.directories).toEqual([{ directory: ".", files: 1 }, { directory: "big", files: 2_001 }]);
      expect(composed.dirs[0]!.overview.files).toMatchObject({ listed: ["README.md", "notes/p1.md"], cut: false, directories: null });
      expect(x.runs()[0]!.overview).toMatchObject({ commits: { posts: x.importCommit(), alpha: x.alphaHead } });
    } finally { await x.dispose(); }
  });

  it("divides the count limits by the member count, floor and at least 1; byte limits are unchanged", () => {
    expect(dividedOverviewLimits(1)).toEqual({ maxPaths: OVERVIEW_LIMITS.maxPaths });
    expect(dividedOverviewLimits(2)).toEqual({ maxPaths: Math.floor(OVERVIEW_LIMITS.maxPaths / 2) });
    expect(dividedOverviewLimits(3)).toEqual({ maxPaths: 1_333 });
    expect(dividedOverviewLimits(8)).toEqual({ maxPaths: 500 });
    expect(dividedOverviewLimits(OVERVIEW_LIMITS.maxPaths + 1)).toEqual({ maxPaths: 1 });
    expect(dividedOverviewLimits(4)).not.toHaveProperty("maxListBytes");
    expect(dividedOverviewLimits(4)).not.toHaveProperty("maxDocBytes");
  });
});

/**
 * Review fix: the cache entry is keyed by the effective limits. One repository reached by one group's default build and
 * another group's divided build shares the same control repo key, so a warm single-repo entry must never answer a
 * divided build (its `files` would not be cut) nor the other way round (its `files` would stay truncated).
 */
describe("the overview cache is keyed by the effective limits", () => {
  it("keeps a divided build and a default build on one repository apart, in either order", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-overview-limits-")));
    try {
      const repo = join(root, "repo");
      writeTree(repo, { "README.md": "# Notes\n", "notes/p1.md": "first post\n", "src/a.ts": "export const a = 1;\n" });
      const git = (...args: string[]): string => execFileSync("git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8" }).trim();
      git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-qm", "base");
      const stateDir = join(root, "control", "repo");
      const build = (limits?: { maxPaths: number }) => buildRepositoryOverview({ repo, repoId: "repo", stateDir, runId: "run-1", astGrepBin: null,
        ...(limits === undefined ? {} : { limits }) });
      const whole = { listed: ["README.md", "notes/p1.md", "src/a.ts"], total: 3, cut: false };
      const cut = { listed: ["README.md"], total: 3, cut: true };
      const first = await build();
      expect(first.overview.files).toMatchObject(whole);
      expect((await build({ maxPaths: 1 })).overview.files).toMatchObject(cut);
      expect((await build()).overview.files).toMatchObject(whole);
      expect((await build({ maxPaths: 1 })).overview.files).toMatchObject(cut);
      // The default limits keep today's path; the divided ones live under their digest beside it.
      const commitDir = join(`${stateDir}.overview`, "repo", first.overview.commit);
      expect(existsSync(join(commitDir, "overview.json"))).toBe(true);
      expect(existsSync(join(commitDir, `limits-${sha256Canonical({ ...OVERVIEW_LIMITS, maxPaths: 1 }).slice(0, 16)}`, "overview.json"))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("the split prompt across directories (M5, §6.4)", () => {
  it("uses the multi instruction, the writes schema and the project-overview fence", async () => {
    const x = await multiHarness({ answers: [{ purpose: "split", output: null, outcome: "failed" }], startAt: "split" });
    try {
      await x.until(() => x.fake.calls.accept.length > 0);
      const envelope = x.fake.calls.accept[0]! as { work: { kind: string; prompt: string; responseSchema: unknown } };
      // Ruling: human 「这次批准改写所有必要的判据」 (Orca session 3ba26002, 2026-11-19): multi-directory requirementConflicts (human 「同意」) make a new multi split call send multi instruction version 6 and its schema (the multi writes schema plus requirementConflicts); it still encodes: a multi group gets the multi instruction and the writes schema.
      // human 2026-12-02 (controller, session b1bc857e), spec 2026-12-02-multi-dir-delivery-order-design.md Revision 1 R1.2: a new multi split call sends multi v7 (v6 plus a task's `unit`) and its schema; it still encodes: a multi group gets the multi instruction and the writes schema.
      expect(envelope.work.responseSchema).toEqual(SPLIT_JSON_SCHEMA_MULTI_V7);
      const prompt = envelope.work.prompt;
      // Ruling: human approved rewriting all necessary criteria, Orca session 7753e97d, 2026-10-27 (version 1 -> 2)
      // Ruling: 「这次批准改写所有必要的判据」 (human, tester feedback round 2026-10-28, controller a9f9d6de): split instruction version 2 -> 3 (#107); it still encodes: a multi group gets the multi instruction.
      expect(prompt.startsWith("Orca requirement split (several directories), instruction version 7.")).toBe(true);
      expect(prompt).toContain(SPLIT_INSTRUCTION_MULTI_V7.split("\n", 1)[0]!);
      expect(prompt).toContain("`writes[].targetPaths` are paths relative to that directory's root");
      expect(prompt).toContain("`writes[].checks` are shell commands, run in that directory");
      expect(prompt).toContain("`dir` is a directory's `key`");
      expect(prompt).toContain("the first entry is the task's primary directory and its `checks` must not be empty");
      expect(prompt).toContain("Name only the directories the task changes");
      expect(prompt).toContain("<<<ORCA-DATA project-overview ");
      expect(prompt).not.toContain("<<<ORCA-DATA repository-overview ");
      const composed = FENCE_OF(prompt, "project-overview") as ProjectOverview;
      expect(composed.dirs.map((dir) => [dir.key, dir.kind, dir.primary])).toEqual([["posts", "dir", true], ["alpha", "repo", false]]);
      // The response schema's tasks carry writes (dir, targetPaths, checks) instead of targetPaths/checks.
      const tasks = ((SPLIT_JSON_SCHEMA_MULTI as { properties: { tasks: { items: { properties: Record<string, unknown>; required: string[] } } } }).properties.tasks.items);
      expect(tasks.required).toContain("writes");
      expect(tasks.properties).not.toHaveProperty("targetPaths");
      expect(tasks.properties).not.toHaveProperty("checks");
      const writes = (tasks.properties.writes as { items: { required: string[]; properties: Record<string, unknown> } }).items;
      expect(writes.required).toEqual(["dir", "targetPaths", "checks"]);
      // The zod variant for the wire output: writes entries, checks may be empty for a non-primary directory.
      expect(multiSplitOutputSchema.safeParse({ notes: "", tasks: [{ taskId: "t1", title: "T", labels: [], goal: "G", successCondition: "S",
        writes: [{ dir: "alpha", targetPaths: ["src/a.ts"], checks: [] }], dependsOn: [], traces: ["AC1"] }] }).success).toBe(true);
      expect(multiSplitOutputSchema.safeParse({ notes: "", tasks: [{ taskId: "t1", title: "T", labels: [], goal: "G", successCondition: "S",
        targetPaths: ["src/a.ts"], checks: ["true"], dependsOn: [], traces: ["AC1"] }] }).success).toBe(false);
    } finally { await x.dispose(); }
  });
});

describe("a member that cannot be read", () => {
  it("names members by their keys when the multi project is no longer registered", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      expect(await x.open()).toMatchObject({ result: { kind: "requirement-opened", groupId: "r" } });
      x.deps.multiDirProjectOf = () => null;
      await x.until(() => x.round(1).state !== "drafting");
      expect(x.round(1).state).toBe("awaiting-answers");
      const composed = FENCE_OF(x.promptOf(0), "project-overview") as ProjectOverview;
      expect(composed.dirs.map((dir) => dir.name)).toEqual(["posts", "alpha"]);
    } finally { await x.dispose(); }
  });

  it("blocks the run with repository-path when a repository member's folder is gone", async () => {
    const x = await multiHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      expect(await x.open()).toMatchObject({ result: { kind: "requirement-opened", groupId: "r" } });
      rmSync(x.alpha, { recursive: true, force: true });
      await x.until(() => x.runs().some((run) => run.state === "blocked"));
      expect(x.runs()[0]!.drive).toMatchObject({ blockedAt: "A2", blockedReason: "repository-path" });
    } finally { await x.dispose(); }
  });
});

describe("a single-repository group's prompts are byte-equal to today's (M5, §6.4)", () => {
  it("pins the instruction, both builders' bytes and the split schema", () => {
    expect(sha(CLARIFY_INSTRUCTION_V3)).toBe(PINNED.clarifyInstructionV3);
    expect(sha(buildClarifyPrompt({
      idea: "A fixed idea.", contentLanguage: "en", overview: FIXED_OVERVIEW, earlier: [], retryReason: null,
      limits: { roundNo: 1, classification: null, roundCap: 3 },
    }))).toBe(PINNED.clarifyPrompt);
    // Ruling: 2026-11-17 #328, the pinned V5 prompt stays byte-identical; new calls opt into V6 for named history.
    expect(sha(buildSplitPrompt({ document: "A fixed requirement document.", overview: FIXED_OVERVIEW, earlierDrafts: [], instructionVersion: 5 }))).toBe(PINNED.splitPrompt);
    expect(sha256Canonical(SPLIT_JSON_SCHEMA)).toBe(PINNED.splitSchema);
    // mutation: add the #351 conflicts sentence to the shared REVISION_RULE -> red
    expect(sha(SPLIT_INSTRUCTION_V6)).toBe(PINNED.splitInstructionV6);
  });

  it("sends the single-repository clarify and split prompts, unframed", async () => {
    const clarify = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      await clarify.until(() => clarify.round(1).state !== "drafting");
      const prompt = PROMPT_OF(clarify.fake.calls.accept[0]!);
      // Ruling: 「这次批准改写所有必要的判据」 (human, Orca session 2026-11-18): #341 L1 added a rule to the clarify instruction, so its head is version 4 (was 3).
      // human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548: a single-directory round is sent clarify v5 (v4 plus the
      // delivery order); this still encodes that a single-repository group is sent the single instruction, newest version.
      // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
      // Ruling: 「这一轮批准改写所有必要的判据」 (human, Orca session c0a392e9, 2026-12-25): #806 makes a new round clarify v7.
      expect(prompt.startsWith("Orca requirement clarification, instruction version 7.")).toBe(true);
      expect(prompt).toContain("for one software repository");
      expect(prompt).toContain("<<<ORCA-DATA repository-overview ");
      expect(prompt).not.toContain("project-overview");
      expect(prompt).not.toContain("several directories");
      // The run names exactly one commit: `{hash, commit}`, never a per-member `commits`.
      const clarifyRun = clarify.runs()[0]!;
      expect(Object.keys(clarifyRun.overview as object).sort()).toEqual(["commit", "hash"]);
      expect(clarifyRun.overview).toMatchObject({ commit: clarify.head() });
    } finally { await clarify.dispose(); }
    const split = await requirementHarness({ answers: [{ purpose: "split", output: null, outcome: "failed" }], startAt: "split" });
    try {
      await split.until(() => split.fake.calls.accept.length > 0);
      const envelope = split.fake.calls.accept[0]! as { work: { kind: string; prompt: string; responseSchema: unknown } };
      // Ruling: human 「这次批准改写所有必要的判据」 (Orca session, 2026-11-23) — tester #385 makes new single-repository calls
      // send split instruction v9 and its schema (V7 plus the optional deliveryGraph).
      expect(envelope.work.responseSchema).toEqual(SPLIT_JSON_SCHEMA_V9);
      // Ruling: human approved rewriting all necessary criteria, Orca session 7753e97d, 2026-10-27 (version 1 -> 2)
      // Ruling: 「这次批准改写所有必要的判据」 (human, tester feedback round 2026-10-28, controller a9f9d6de): split instruction version 2 -> 3 (#107); it still encodes: a single-repository group is sent the single instruction.
      // Ruling: 2026-11-17 #328, new single-repository calls advertise the structured history proposal.
      // Ruling: human 「这次批准改写所有必要的判据」 (Orca session ca534c51, 2026-11-18) — the #351 addendum makes the single-repository split instruction version 7.
      // Ruling: human 「这次批准改写所有必要的判据」 (Orca session, 2026-11-23): tester #385 makes a new single-directory split
      // call send instruction version 9 (this criterion still encodes: a single-repository group is sent the single
      // instruction, at the newest version).
      // human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548: a new single-directory split call sends instruction v10
      // (v9 plus the delivery-order rule; the schema is v9's, unchanged).
      expect(envelope.work.prompt.startsWith("Orca requirement split, instruction version 11.")).toBe(true);
      expect(envelope.work.prompt).toContain("for one software repository");
      expect(envelope.work.prompt).toContain("<<<ORCA-DATA repository-overview ");
      expect(envelope.work.prompt).not.toContain("project-overview");
      expect(envelope.work.prompt).not.toContain("several directories");
      expect(envelope.work.prompt).not.toContain("\"writes\"");
      expect(Object.keys(split.runs()[0]!.overview as object).sort()).toEqual(["commit", "hash"]);
    } finally { await split.dispose(); }
  });
});
