import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { existingTestChanges } from "../../src/control/acceptanceTestChanges.js";

const roots: string[] = [];
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function repository(baseFiles: Record<string, string>): Promise<{ root: string; base: string; tip(changes: Record<string, string | null>): Promise<string> }> {
  const root = await mkdtemp(join(tmpdir(), "orca-test-change-diff-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(baseFiles)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const base = git(root, "rev-parse", "HEAD");
  return {
    root, base,
    async tip(changes) {
      for (const [path, text] of Object.entries(changes)) {
        if (text === null) git(root, "rm", "-q", path);
        else { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
      }
      git(root, "add", "-A");
      git(root, "commit", "-qm", "tip", "--allow-empty");
      return git(root, "rev-parse", "HEAD");
    },
  };
}

const TEST = "import { expect, it } from 'vitest';\nit('one', () => { expect(1).toBe(1); });\n";

describe("existing acceptance test changes", () => {
  it("requires disposition for any changed or deleted test that existed at the base", async () => {
    const repo = await repository({ "tests/a.test.ts": TEST });
    const edited = await repo.tip({ "tests/a.test.ts": `${TEST}it('two', () => { expect(2).toBe(2); });\n` });
    const deletedRepo = await repository({ "tests/a.test.ts": TEST });
    const deleted = await deletedRepo.tip({ "tests/a.test.ts": null });

    expect(await existingTestChanges(repo.root, repo.base, edited)).toMatchObject({ paths: ["tests/a.test.ts"], weakeningSignals: [] });
    expect(await existingTestChanges(deletedRepo.root, deletedRepo.base, deleted)).toMatchObject({ paths: ["tests/a.test.ts"], weakeningSignals: ["deleted:tests/a.test.ts"] });
  });

  it("does not gate a new test unless it adds a focus, skip, or todo signal", async () => {
    const repo = await repository({ "src/add.ts": "export const add = (a: number, b: number) => a + b;\n" });
    const additive = await repo.tip({ "tests/new.test.ts": "it('new', () => { expect(1).toBe(1); });\n" });
    expect(await existingTestChanges(repo.root, repo.base, additive)).toMatchObject({ paths: [], weakeningSignals: [] });

    const focusedRepo = await repository({ "src/add.ts": "export const add = (a: number, b: number) => a + b;\n" });
    const focused = await focusedRepo.tip({ "tests/new.test.ts": "it.only('new', () => { expect(1).toBe(1); });\n" });
    expect(await existingTestChanges(focusedRepo.root, focusedRepo.base, focused)).toMatchObject({ paths: ["tests/new.test.ts"], weakeningSignals: ["skip-added:tests/new.test.ts"] });

    // node:test's option form is a skip too; it must not slip in as an additive new test.
    const optionRepo = await repository({ "src/add.ts": "export const add = (a: number, b: number) => a + b;\n" });
    const option = await optionRepo.tip({ "tests/new.test.ts": "import { test } from 'node:test';\ntest('new', { skip: true }, () => {});\n" });
    expect(await existingTestChanges(optionRepo.root, optionRepo.base, option)).toMatchObject({ paths: ["tests/new.test.ts"], weakeningSignals: ["skip-added:tests/new.test.ts"] });
  });

  it("detects a removed test declaration even when the assertion count is unchanged", async () => {
    const before = "it('one', () => { expect(1).toBe(1); });\nit('two', () => { expect(2).toBe(2); });\n";
    const after = "it('one', () => { expect(1).toBe(1); });\nexpect(2).toBe(2);\n";
    const repo = await repository({ "tests/a.test.ts": before });
    const tip = await repo.tip({ "tests/a.test.ts": after });
    expect(await existingTestChanges(repo.root, repo.base, tip)).toMatchObject({
      paths: ["tests/a.test.ts"], weakeningSignals: ["test-declaration-removed:tests/a.test.ts:2->1"],
    });
  });

  it("gates edits to existing package test scripts but not a newly added script", async () => {
    const repo = await repository({ "package.json": JSON.stringify({ scripts: { test: "node --test", docs: "node docs.js" } }) });
    const narrowed = await repo.tip({ "package.json": JSON.stringify({ scripts: { test: "node --test --test-name-pattern=no-match", docs: "node docs.js" } }) });
    expect(await existingTestChanges(repo.root, repo.base, narrowed, { checks: ["npm test"], setupCommands: [] })).toMatchObject({
      paths: ["package.json"], weakeningSignals: ["script-changed:package.json#test"],
    });

    const additiveRepo = await repository({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) });
    const addedScript = await additiveRepo.tip({ "package.json": JSON.stringify({ scripts: { test: "node --test", lint: "eslint ." } }) });
    expect(await existingTestChanges(additiveRepo.root, additiveRepo.base, addedScript, { checks: ["npm test"], setupCommands: [] }))
      .toMatchObject({ paths: [], weakeningSignals: [] });
  });

  it("gates test-discovery config, existing workflows, and scripts invoked by acceptance checks", async () => {
    const repo = await repository({
      "vitest.config.ts": "export default { test: { include: ['tests/**/*.test.ts'] } };\n",
      ".github/workflows/ci.yml": "name: CI\n",
      "scripts/check-tests.mjs": "console.log('tests');\n",
    });
    const tip = await repo.tip({
      "vitest.config.ts": "export default { test: { include: [] } };\n",
      ".github/workflows/ci.yml": "name: CI\n# changed\n",
      "scripts/check-tests.mjs": "console.log('less tests');\n",
    });
    const changes = await existingTestChanges(repo.root, repo.base, tip, { checks: ["node scripts/check-tests.mjs"], setupCommands: [] });
    expect(changes.paths).toEqual([".github/workflows/ci.yml", "scripts/check-tests.mjs", "vitest.config.ts"]);
    expect(changes.weakeningSignals).toEqual(expect.arrayContaining([
      "test-config-changed:vitest.config.ts", "workflow-changed:.github/workflows/ci.yml",
    ]));
    // Spec 2026-12-23 (one reader) rule 5: a check program that lost nothing countable is listed, and is the reviewer's to read.
    expect(changes.weakeningSignals.filter((signal) => signal.includes("check-tests"))).toEqual([]);
  });

  it("reads a changed check program as it reads a changed test, and its configuration as configuration (#764)", async () => {
    const PROGRAM = "scripts/check.mjs", SHELL = "scripts/check.sh";
    const inputs = { checks: [`node ${PROGRAM}`, `sh ${SHELL}`, "npx vitest run --config vite.config.ts", "npx tsc -p tsconfig.build.json", "node --import ./hook.mjs run.mjs"], setupCommands: [] };
    const body = "assert.equal(run(), 1);\nif (bad) process.exit(1);\nif (worse) process.exit( code );\nprocess.exit( 0 );\n";
    const repo = await repository({ [PROGRAM]: body, [SHELL]: "npm run one\nexit 1\n", "vite.config.ts": "export default {};\n", "tsconfig.build.json": "{}\n", "hook.mjs": "a;\n", "run.mjs": "a;\n" });
    const signals = async (changes: Record<string, string | null>) => {
      git(repo.root, "checkout", "-q", "--detach", repo.base);
      const found = await existingTestChanges(repo.root, repo.base, await repo.tip(changes), inputs);
      return [found.paths, found.weakeningSignals];
    };
    // mutation: keep `check-script-changed` -> a signal here
    expect(await signals({ [PROGRAM]: `${body}// a new form\n` })).toEqual([[PROGRAM], []]);
    // mutation: drop the content signals of a check program -> no signal in the next four
    expect(await signals({ [PROGRAM]: body.replace("assert.equal(run(), 1);\n", "") })).toEqual([[PROGRAM], [`fewer-assertions:${PROGRAM}:1->0`]]);
    expect(await signals({ [PROGRAM]: body.replace("process.exit( code )", "process.exit( 0 )") })).toEqual([[PROGRAM], [`fewer-failing-exits:${PROGRAM}:2->1`]]);
    expect(await signals({ [SHELL]: "npm run one || true\nexit 1\n" })).toEqual([[SHELL], [`failure-ignored:${SHELL}`]]);
    expect(await signals({ [SHELL]: "npm run one\nexit 0\n" })).toEqual([[SHELL], [`fewer-failing-exits:${SHELL}:1->0`]]);
    expect(await signals({ [PROGRAM]: null })).toEqual([[PROGRAM], [`check-script-deleted:${PROGRAM}`]]);
    // mutation: drop any one of the places that record a configuration input -> no signal for it
    for (const path of ["vite.config.ts", "tsconfig.build.json", "hook.mjs"]) expect(await signals({ [path]: "changed;\n" })).toEqual([[path], [`test-config-changed:${path}`]]);
    expect(await signals({ "run.mjs": "b;\n" })).toEqual([["run.mjs"], []]);
  });

  describe("a flagged landing is also compared with the tree before it (spec 2026-12-23 rule 3)", () => {
    const TEN = `import { expect, it } from 'vitest';\n${Array.from({ length: 10 }, (_, n) => `it('t${n}', () => { expect(f(${n})).toBe(${n}); });\n`).join("")}`;
    const TWO = TEN.split("\n").slice(0, 3).join("\n") + "\n";
    const NEW = "tests/new.test.ts";
    const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });
    const scan = (repo: { root: string; base: string }, tip: string, landed: string) =>
      existingTestChanges(repo.root, repo.base, tip, { checks: ["npm test"], setupCommands: [] }, [{ decisionId: "r2/orca-criteria", landed }]);

    it("sees a later task weaken what the group itself added", async () => {
      const repo = await repository({ "package.json": pkg({}) });
      const first = await repo.tip({ [NEW]: TEN, "package.json": pkg({ test: "vitest run" }) });
      const second = await repo.tip({ [NEW]: TWO, "package.json": pkg({ test: "exit 0" }) });
      expect(await existingTestChanges(repo.root, repo.base, second)).toMatchObject({ paths: [], weakeningSignals: [] }); // the gap
      // mutation: drop the landing comparison -> paths []
      expect(await scan(repo, second, second)).toMatchObject({ paths: [NEW, "package.json"].sort(), flags: ["r2/orca-criteria"], since: { [NEW]: first, "package.json": first },
        weakeningSignals: [`fewer-assertions:${NEW}:10->2`, "script-no-op:package.json#test"] });
    });

    it("lists a rewritten expectation without a signal, and nothing once a later task restored it", async () => {
      const repo = await repository({ a: "a\n" });
      const first = await repo.tip({ [NEW]: TEN });
      const second = await repo.tip({ [NEW]: TEN.replace("toBe(9)", "toBe(10)"), "tests/added.test.ts": TEN });
      // The test file the same landing only added is not listed. mutation: take `files` instead of `lost` -> it is
      expect(await scan(repo, second, second)).toMatchObject({ paths: [NEW], weakeningSignals: [], since: { [NEW]: first } });
      const third = await repo.tip({ [NEW]: `${TEN}it('more', () => { expect(1).toBe(1); });\n` });
      expect(await scan(repo, third, second)).toMatchObject({ paths: [], weakeningSignals: [], flags: ["r2/orca-criteria"], since: {} });
    });

    it("does not list a flag whose landing it cannot read, or whose change it does not see", async () => {
      const repo = await repository({ a: "a\n", [NEW]: TEN });
      const tip = await repo.tip({ a: "b\n" });
      expect(await scan(repo, tip, "f".repeat(40))).toMatchObject({ paths: [], flags: [] });
      expect(await scan(repo, tip, tip)).toMatchObject({ paths: [], flags: [] });
    });
  });

  // #562: test configuration inside a larger file -- package.json's jest/vitest fields, pytest's sections of pyproject.toml
  // and setup.cfg, a vite config's test block. Mutations (each seen red): drop the jest/vitest field comparison -> package.json
  // not gated; drop the sectioned branch -> the counter-examples are gated; drop the sectioned paths from definesChecks ->
  // pyproject.toml, setup.cfg and vite.config.ts are not gated.
  it("gates test configuration inside package.json, pyproject.toml, setup.cfg and a vite config, and nothing else in them", async () => {
    const pkg = (extra: Record<string, unknown>) => JSON.stringify({ name: "x", version: "1.0.0", scripts: { test: "jest" }, jest: { testMatch: ["**/*.test.js"] }, ...extra });
    const pyproject = "[project]\nversion = \"1.0.0\"\n\n[tool.pytest.ini_options]\ntestpaths = [\"tests\"]\n";
    const setupCfg = "[metadata]\nname = x\n\n[tool:pytest]\ntestpaths = tests\n";
    const vite = "export default { build: { outDir: 'dist' }, test: { include: ['tests/**'] } };\n";
    const viteNoTest = "export default { build: { outDir: 'dist' } };\n";
    const files = { "package.json": pkg({}), "pyproject.toml": pyproject, "setup.cfg": setupCfg, "vite.config.ts": vite, "web/vite.config.mjs": viteNoTest };

    const narrowedRepo = await repository(files);
    const narrowed = await narrowedRepo.tip({
      "package.json": pkg({ jest: { testMatch: ["none"] }, vitest: { include: [] } }),
      "pyproject.toml": pyproject.replace("[\"tests\"]", "[\"none\"]"),
      "setup.cfg": setupCfg.replace("testpaths = tests", "testpaths = none"),
      "vite.config.ts": vite.replace("tests/**", "none"),
    });
    expect(await existingTestChanges(narrowedRepo.root, narrowedRepo.base, narrowed, { checks: ["npm test"], setupCommands: [] })).toMatchObject({
      paths: ["package.json", "pyproject.toml", "setup.cfg", "vite.config.ts"],
      weakeningSignals: ["test-config-added:package.json#vitest", "test-config-changed:package.json#jest", "test-config-changed:pyproject.toml",
        "test-config-changed:setup.cfg", "test-config-changed:vite.config.ts"],
    });

    const otherRepo = await repository(files);
    const other = await otherRepo.tip({
      "package.json": pkg({ version: "2.0.0" }),
      "pyproject.toml": pyproject.replace("1.0.0", "2.0.0"),
      "setup.cfg": setupCfg.replace("name = x", "name = y"),
      "web/vite.config.mjs": viteNoTest.replace("dist", "out"),
    });
    expect(await existingTestChanges(otherRepo.root, otherRepo.base, other, { checks: ["npm test"], setupCommands: [] })).toMatchObject({ paths: [], weakeningSignals: [] });
  });

  it("gates a newly added auto-discovered test config but not a new ordinary test file", async () => {
    const repo = await repository({ "src/add.ts": "export const add = 1;\n" });
    const tip = await repo.tip({ "playwright.config.ts": "export default { testDir: './none' };\n" });
    expect(await existingTestChanges(repo.root, repo.base, tip)).toMatchObject({
      paths: ["playwright.config.ts"], weakeningSignals: ["test-config-added:playwright.config.ts"],
    });
  });

  it("sorts affected paths before hashing them and binds the digest to the checked tip", async () => {
    const repo = await repository({ "tests/a.test.ts": TEST, "tests/b.test.ts": TEST });
    const tip = await repo.tip({ "tests/b.test.ts": `${TEST}it('two', () => { expect(2).toBe(2); });\n`, "tests/a.test.ts": `${TEST}it('two', () => { expect(2).toBe(2); });\n` });
    const changes = await existingTestChanges(repo.root, repo.base, tip);
    expect(changes.paths).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(changes.digest).toMatch(/^[a-f0-9]{64}$/);
  });
});
