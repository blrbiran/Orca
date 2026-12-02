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
      "check-script-changed:scripts/check-tests.mjs", "test-config-changed:vitest.config.ts", "workflow-changed:.github/workflows/ci.yml",
    ]));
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
