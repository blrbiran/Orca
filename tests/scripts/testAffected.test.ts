import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * scripts/test-affected.mjs (spec 2026-10-20 §4.1, human ruling session f3a75a90): `npm test` runs the tests a change
 * touches, chosen by code, so an agent's default test command stops being the whole suite. A selection that misses a
 * row ships untested code; one that silently selects nothing looks green. Every criterion runs the real script in a
 * throwaway git repository shaped like Orca. Selection criteria use the real vitest (its argument parser) through a
 * node_modules link; running criteria use a stub vitest and stub typecheck that record what they were given.
 */
const script = resolve("scripts/test-affected.mjs");
const realModules = resolve("node_modules");
const roots: string[] = [];
// Cleanup only, not a criterion: ~40 throwaway repos, which took over the 10 s hook default beside pinCcloop under `npm test`.
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); }, loadScaledMs(120_000));

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "affected-")));
  roots.push(root);
  return root;
}

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function write(repo: string, rel: string, text: string): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

const T = (body: string) => `import { expect, it } from "vitest";\n${body}\nit("t", () => expect(1).toBe(1));\n`;

// The module graph the rows are measured against. tests/b/user.test.ts reaches src/a/util.ts only through
// src/b/user.ts (an importer outside the mirror directory); tests/panel/parity.test.ts imports web/src by value.
const GRAPH: Record<string, string> = {
  "vitest.config.ts": `export default { test: { include: ["tests/**/*.test.ts"] } };\n`,
  "tsconfig.json": "{}\n",
  "src/a/util.ts": "export const a = 1;\n",
  "src/b/user.ts": `import { a } from "../a/util.js";\nexport const b = a + 1;\n`,
  "src/main.ts": "export const m = 1;\n",
  "src/control/webProtocol.ts": "export const p = 1;\n",
  "scripts/tool.mjs": "export const t = 1;\n",
  "tests/a/util.test.ts": T(`import { a } from "../../src/a/util.js";\nvoid a;`),
  "tests/a/other.test.ts": T(""),
  "tests/b/user.test.ts": T(`import { b } from "../../src/b/user.js";\nvoid b;`),
  "tests/c/plain.test.ts": T(""),
  "tests/c/usesHelper.test.ts": T(`import { h } from "../helpers/h.js";\nvoid h;`),
  "tests/helpers/h.ts": "export const h = 1;\n",
  "tests/entry/cli.test.ts": T(""),
  "tests/scripts/s.test.ts": T(""),
  "tests/ledger/validateFile.test.ts": T(""),
  "tests/flow/kernel.test.ts": T(""),
  "tests/panel/parity.test.ts": T(`import { w } from "../../web/src/w.js";\nvoid w;`),
  "tests/setup/env.ts": "export {};\n",
  ".decisions/d1.json": "{}\n",
  "skills/x/SKILL.md": "# x\n",
  "flows/builtin/x/template.yaml": "format: orca-flow-v1\n",
  "docs/readme.md": "# readme\n",
  "web/package.json": `{ "type": "module" }\n`,
  "web/vite.config.ts": `export default { test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"], setupFiles: ["tests/setup.ts"] } };\n`,
  "web/tsconfig.json": "{}\n",
  "web/src/w.ts": "export const w = 1;\n",
  "web/src/lone.ts": "export const l = 1;\n",
  "web/tests/w.test.ts": T(`import { w } from "../src/w.js";\nvoid w;`),
  "web/tests/other.test.tsx": T(`const data = "fixtures/data.json";\nconst css = ["..", "src", "look.css"].join("/");\nvoid data; void css;`),
  "web/tests/setup.ts": "export {};\n",
  "web/tests/fixtures/data.json": "{}\n",
  // A stylesheet under web/src that tests read as text (styles.css is read by name, never imported by a test).
  "web/src/look.css": "a { color: red; }\n",
  // Data read as text: named by a test (its basename in a path built from segments), by a helper, by nothing; a decoy
  // whose name merely ends in the same basename must not be selected.
  "tests/fixtures/m/golden.json": "{}\n",
  "tests/m/cli.test.ts": T(`const golden = ["..", "fixtures", "m", "golden.json"].join("/");\nvoid golden;`),
  "tests/n/decoy.test.ts": T(`const other = "fixtures/hook-golden.json";\nvoid other;`),
  "tests/fixtures/p/rows.jsonl": "{}\n",
  "tests/helpers/fixtureReader.ts": `export const rows = "rows.jsonl";\n`,
  "tests/p/viaHelper.test.ts": T(`import { rows } from "../helpers/fixtureReader.js";\nvoid rows;`),
  "tests/fixtures/orphan.txt": "x\n",
  // #591: the two guard tests read the *output* of these files, never importing them.
  "src/control/errors.ts": "export const code = 0;\n",
  "src/control/migrations.ts": "export const schema = 0;\n",
  "tests/commands/drift.test.ts": T(""),
  "tests/control/artifactReclaim.test.ts": T(""),
  // #707: web inputs already route to this guard. Supply the file rather than exercising the old silent skip.
  "tests/panel/scanPanelText.test.ts": T(""),
};
const ALL_ROOT = Object.keys(GRAPH).filter((p) => /^tests\/.+\.test\.ts$/.test(p)).map((p) => `root ${p}`).sort();

let template = "";
beforeAll(() => {
  template = join(tempRoot(), "repo");
  mkdirSync(template);
  write(template, "package.json", JSON.stringify({ name: "orca-like", type: "module", scripts: { typecheck: "node -e 0" } }) + "\n");
  write(template, ".gitignore", "node_modules\n");
  for (const [rel, text] of Object.entries(GRAPH)) write(template, rel, text);
  git(template, "init", "-q", "-b", "main");
  git(template, "add", "-A");
  git(template, "commit", "-q", "-m", "base");
  // The real packages, but not the real vitest results cache (node_modules/.vite): it records how long this checkout's
  // own tests took, and a fixture path that is also a real test path (tests/control/artifactReclaim.test.ts) was
  // deferred as slow whenever a loaded machine had recorded it over 30 s -- seven rows red on main on 2026-12-20.
  const modules = join(tempRoot(), "node_modules");
  mkdirSync(modules);
  for (const entry of readdirSync(realModules)) if (entry !== ".vite") symlinkSync(join(realModules, entry), join(modules, entry));
  symlinkSync(modules, join(template, "node_modules"));
});

// A fresh copy of the template on a work branch; the change under test is committed there, and main is the base.
function graphRepo(): string {
  const repo = join(tempRoot(), "repo");
  cpSync(template, repo, { recursive: true, verbatimSymlinks: true });
  git(repo, "checkout", "-q", "-b", "work");
  return repo;
}
const commit = (repo: string) => { git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "change"); };

function affected(repo: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
}

// "  root tests/a/x.test.ts <- reason; reason" => "root tests/a/x.test.ts"
const selected = (out: string) => out.split("\n").filter((l) => /^ {2}(root|web) \S+ <- /.test(l)).map((l) => l.trim().split(" <- ")[0]).sort();

// The rows below are `npm test`'s (human ruling 2026-11-24: the changed part, per patch set and per merge; the wide tier
// and its transitive `related` selection are gone). The template links the real packages without their vitest results
// cache, so nothing here is deferred by duration; the deferral rows are in testAffectedTiers.test.ts.
function dry(repo: string, args: string[] = ["--base", "main"]) {
  const r = affected(repo, ["--dry-run", ...args]);
  expect(r.code, r.out).toBe(0);
  return { ...r, files: selected(r.out) };
}
const deferredRows = (out: string) => out.split("\n").filter((l) => /^ {2}deferred (root|web) \S+: /.test(l)).map((l) => l.trim().replace(/^deferred /, "").split(": ")[0]).sort();

describe("selection rows (dry run against the real module graph)", () => {
  it("a changed test file selects that file", () => {
    const repo = graphRepo();
    write(repo, "tests/c/plain.test.ts", T("// changed"));
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/c/plain.test.ts"]);
  });

  // Ruling 2026-11-24 (「同意你的建议」): the row used to select every transitive importer (vitest `related`), which made
  // tests/b/user.test.ts a row here and the whole suite a row for any hub module. Rewritten: direct importers only.
  // Ruling: human chose closing this blind spot, session 3cfef477, 2026-12-24: a test that scans all of src/ is a row of
  // every src change (guardTests.mjs TREE_SCANS). The fixture holds one of them.
  const SCAN = "root tests/control/artifactReclaim.test.ts";

  it("a src module selects its direct importers anywhere plus every test in its mirror directory, not transitive ones", () => {
    const repo = graphRepo();
    write(repo, "src/a/util.ts", "export const a = 2;\n");
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/a/other.test.ts", "root tests/a/util.test.ts", SCAN]);
  });

  it("a top-level src file mirrors to tests/entry, a script to tests/scripts", () => {
    const repo = graphRepo();
    write(repo, "src/main.ts", "export const m = 2;\n");
    write(repo, "scripts/tool.mjs", "export const t = 2;\n");
    commit(repo);
    expect(dry(repo).files).toEqual([SCAN, "root tests/entry/cli.test.ts", "root tests/scripts/s.test.ts"]);
  });

  it("a non-test file under tests/ (a helper) selects the tests that import it", () => {
    const repo = graphRepo();
    write(repo, "tests/helpers/h.ts", "export const h = 2;\n");
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/c/usesHelper.test.ts"]);
  });

  it("a non-test file under tests/<dir>/ that nothing imports selects its mirror directory", () => {
    const repo = graphRepo();
    write(repo, "tests/c/worker.mjs", "export const w = 1;\n");
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/c/plain.test.ts", "root tests/c/usesHelper.test.ts"]);
  });

  it("a deleted module selects its mirror directory, which still holds the tests that imported it", () => {
    const repo = graphRepo();
    unlinkSync(join(repo, "src/b/user.ts"));
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/b/user.test.ts", SCAN]);
  });

  it("a renamed test file: the path renamed away selects its mirror directory only, the new path selects itself", () => {
    const repo = graphRepo();
    mkdirSync(join(repo, "tests/d"));
    renameSync(join(repo, "tests/c/plain.test.ts"), join(repo, "tests/d/plain.test.ts"));
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/c/usesHelper.test.ts", "root tests/d/plain.test.ts"]);
  });

  it("a web file selects the web suite's dependants and the root tests that import it, and adds the web typecheck", () => {
    const repo = graphRepo();
    write(repo, "web/src/w.ts", "export const w = 2;\n");
    commit(repo);
    const r = dry(repo);
    // Ruling: session 125039 authorized necessary criterion changes. Keep both original dependants and require the registered web guard too.
    expect(r.files).toEqual(["root tests/panel/parity.test.ts", "root tests/panel/scanPanelText.test.ts", "web web/tests/w.test.ts"]);
    expect(r.out).toContain("typecheck: npm run typecheck ; node_modules/.bin/tsc --noEmit -p web/tsconfig.json\n");
  });

  it("a changed web test selects itself; src/control/webProtocol.ts also adds the web typecheck, a plain src file does not", () => {
    const web = graphRepo();
    write(web, "web/tests/other.test.tsx", T("// changed"));
    commit(web);
    expect(dry(web).files).toEqual(["web web/tests/other.test.tsx"]);
    const protocol = graphRepo();
    write(protocol, "src/control/webProtocol.ts", "export const p = 2;\n");
    commit(protocol);
    expect(dry(protocol).out).toContain("web/tsconfig.json");
    const plain = graphRepo();
    write(plain, "src/b/user.ts", "export const b = 3;\n");
    commit(plain);
    const r = dry(plain);
    expect(r.files).toEqual(["root tests/b/user.test.ts", SCAN]);
    expect(r.out).toContain("typecheck: npm run typecheck\n");
  });

  it("text read by tests: skills/** selects tests/entry, .decisions/** selects the ledger file validator, flows/** the flow tests", () => {
    const skills = graphRepo();
    write(skills, "skills/x/SKILL.md", "# changed\n");
    commit(skills);
    expect(dry(skills).files).toEqual(["root tests/entry/cli.test.ts"]);
    const ledger = graphRepo();
    write(ledger, ".decisions/d2.json", "{}\n");
    commit(ledger);
    expect(dry(ledger).files).toEqual(["root tests/ledger/validateFile.test.ts"]);
    // Flow engine plan Task 14: a built-in template or prompt (flows/**) is read as text by the flow tests.
    const flows = graphRepo();
    write(flows, "flows/builtin/x/prompts/p.md", "Write.\n");
    commit(flows);
    expect(dry(flows).files).toEqual(["root tests/flow/kernel.test.ts"]);
  });

  it("a web/src stylesheet selects the web tests that name it (they read it as text; nothing imports it)", () => {
    // Session b999cc81: a CSS-only change to web/src/styles.css selected no test, though styles/shellReflow/contrast
    // criteria read it by name; a whole-suite run (a lockfile change) had hidden the gap.
    const repo = graphRepo();
    write(repo, "web/src/look.css", "a { color: blue; }\n");
    commit(repo);
    const r = dry(repo);
    expect(r.out).toContain("  web web/tests/other.test.tsx <- web/src/look.css (named by web/tests/other.test.tsx)\n");
  });

  it("selects the read-budget test for only gate:perf and retains the whole suite for dependency or unclassified edits", () => {
    const repo = graphRepo();
    const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const guard = "tests/panel/readBudgets.test.ts";
    write(repo, guard, T(""));
    manifest.scripts["gate:perf"] = `vitest run ${guard}`;
    write(repo, "package.json", JSON.stringify(manifest));
    commit(repo);
    // The guard itself is already in the base, so the change to package.json must select it.
    const base = git(repo, "rev-parse", "HEAD").trim();
    const row = (path: string) => `root ${path}`;
    const all = [...ALL_ROOT, row(guard)].sort();
    write(repo, "package.json", JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, "gate:perf": `vitest run ${guard} --reporter=dot` } }));
    // Mutation: treat every manifest change as global -> an unrelated root test is selected.
    expect(dry(repo, ["--base", base]).files).toEqual([row(guard)]);
    write(repo, "package.json", JSON.stringify({ ...manifest, dependencies: { zod: "4.0.0" } }));
    // Mutation: treat every manifest change as narrow -> dependencies no longer cover the whole suite.
    expect(dry(repo, ["--base", base]).files).toEqual(all);
    write(repo, "package.json", JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, "gate:perf": `vitest run ${guard} --reporter=dot`, pretest: "node hook.js" } }));
    expect(dry(repo, ["--base", base]).files).toEqual(all);
    // The index is also a candidate input: a staged dependency edit cannot hide behind a narrow worktree edit.
    write(repo, "package.json", JSON.stringify({ ...manifest, dependencies: { zod: "4.0.0" } }));
    git(repo, "add", "package.json");
    write(repo, "package.json", JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, "gate:perf": `vitest run ${guard} --reporter=dot` } }));
    expect(dry(repo, ["--base", base]).files).toEqual(all);
  });

  it("a config file selects the whole suite explicitly: root config the root suite, web config the web suite", () => {
    const root = graphRepo();
    write(root, "package.json", JSON.stringify({ name: "orca-like", type: "module", version: "2.0.0", scripts: { typecheck: "node -e 0" } }) + "\n");
    commit(root);
    expect(dry(root).files).toEqual(ALL_ROOT);
    const setup = graphRepo();
    write(setup, "tests/setup/env.ts", "export const changed = 1;\n");
    commit(setup);
    expect(dry(setup).files).toEqual(ALL_ROOT);
    const web = graphRepo();
    write(web, "web/vite.config.ts", GRAPH["web/vite.config.ts"] + "// changed\n");
    commit(web);
    expect(dry(web).files).toEqual(["web web/tests/other.test.tsx", "web web/tests/w.test.ts"]);
  });

  it("web/tests/setup.ts runs before every web test, so it selects the whole web suite like the web config", () => {
    const repo = graphRepo();
    write(repo, "web/tests/setup.ts", "export const changed = 1;\n");
    commit(repo);
    // The reason is the measure: a config row is never left to the import scan (spec §4.1 rules table), so it must be
    // the config row that selected it.
    const r = dry(repo);
    expect(r.files).toEqual(["web web/tests/other.test.tsx", "web web/tests/w.test.ts"]);
    expect(r.out).toContain("  web web/tests/w.test.ts <- web/tests/setup.ts (config: whole web suite)\n");
  });

  // #591: errors.ts and migrations.ts are read by guard tests that never import them (drift reads the generated docs and
  // the registry; artifactReclaim reads ARTIFACT_HOLDER_TABLES), so a direct-importer selection missed both and two red
  // guards shipped on main. These rows are the exception table, not a graph edge.
  it("a change to the error registry or the schema selects the guard test that reads its output", () => {
    const errors = graphRepo();
    write(errors, "src/control/errors.ts", "export const code = 1;\n");
    commit(errors);
    expect(dry(errors).files).toContain("root tests/commands/drift.test.ts");
    const schema = graphRepo();
    write(schema, "src/control/migrations.ts", "export const schema = 1;\n");
    commit(schema);
    expect(dry(schema).files).toContain("root tests/control/artifactReclaim.test.ts");
  });

  it("a data file under tests/ selects the tests that name it, not one whose file name merely ends the same way", () => {
    const repo = graphRepo();
    write(repo, "tests/fixtures/m/golden.json", `{ "changed": 1 }\n`);
    commit(repo);
    const r = dry(repo);
    expect(r.files).toEqual(["root tests/m/cli.test.ts"]);
    expect(r.out).toContain("  root tests/m/cli.test.ts <- tests/fixtures/m/golden.json (named by tests/m/cli.test.ts)\n");
  });

  it("a data file named only by a helper selects the tests that import that helper", () => {
    const repo = graphRepo();
    write(repo, "tests/fixtures/p/rows.jsonl", "{}\n{}\n");
    commit(repo);
    expect(dry(repo).files).toEqual(["root tests/p/viaHelper.test.ts"]);
  });

  it("a data file under web/tests/ selects the web tests that name it", () => {
    const repo = graphRepo();
    write(repo, "web/tests/fixtures/data.json", `{ "changed": 1 }\n`);
    commit(repo);
    expect(dry(repo).files).toEqual(["web web/tests/other.test.tsx"]);
  });

  it("a data file under tests/ that no test or helper names selects the whole suite, loudly, never nothing", () => {
    const repo = graphRepo();
    write(repo, "tests/fixtures/orphan.txt", "changed\n");
    commit(repo);
    const r = dry(repo);
    expect(r.files).toEqual(ALL_ROOT);
    expect(r.out).toContain("test-affected: no test names tests/fixtures/orphan.txt; selecting the whole root suite\n");
  });

  it("a docs-only change selects nothing and says zero, byte for byte", () => {
    const repo = graphRepo();
    write(repo, "docs/readme.md", "# changed\n");
    write(repo, "CHANGELOG.md", "x\n");
    commit(repo);
    const r = dry(repo);
    expect(r.files).toEqual([]);
    expect(r.out).toContain("\ntest-affected: 0 test files selected (no changes against main select any)\n");
    expect(r.out).toContain("changed paths that select no test: CHANGELOG.md, docs/readme.md\n");
  });
});

describe("change sources", () => {
  // No commit on the branch: whatever is selected came from the source under test alone.
  it("a staged-only change is selected", () => {
    const repo = graphRepo();
    write(repo, "tests/c/plain.test.ts", T("// staged"));
    git(repo, "add", "tests/c/plain.test.ts");
    expect(dry(repo).files).toEqual(["root tests/c/plain.test.ts"]);
  });

  it("an unstaged-only change is selected", () => {
    const repo = graphRepo();
    write(repo, "tests/c/plain.test.ts", T("// unstaged"));
    expect(dry(repo).files).toEqual(["root tests/c/plain.test.ts"]);
  });

  it("an untracked-only file is selected", () => {
    const repo = graphRepo();
    write(repo, "tests/c/fresh.test.ts", T(""));
    expect(dry(repo).files).toEqual(["root tests/c/fresh.test.ts"]);
  });
});

describe("base argument", () => {
  it("--base=<ref> is the base, the same as --base <ref>", () => {
    const repo = graphRepo();
    write(repo, "tests/c/plain.test.ts", T("// first"));
    commit(repo);
    write(repo, "tests/a/other.test.ts", T("// second"));
    commit(repo);
    for (const args of [["--base=HEAD~1"], ["--base", "HEAD~1"]]) {
      const r = dry(repo, args);
      expect(r.out).toContain("against HEAD~1 ");
      expect(r.files).toEqual(["root tests/a/other.test.ts"]);
    }
  });

  it("--base= with no ref is refused", () => {
    const r = affected(graphRepo(), ["--dry-run", "--base="]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("--base needs a ref");
  });
});

describe("base default", () => {
  it("compares against origin/main when it exists, so commits only on local main (unpushed) are still changed", () => {
    const repo = join(tempRoot(), "repo");
    cpSync(template, repo, { recursive: true, verbatimSymlinks: true });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(repo, "tests/c/late.test.ts", T(""));
    commit(repo); // on local main, ahead of origin/main
    const r = dry(repo, []);
    expect(r.out).toContain("against origin/main");
    expect(r.files).toEqual(["root tests/c/late.test.ts"]);
  });

  it("on a branch compares against local main, so an unpushed main commit is not the branch's change", () => {
    const repo = join(tempRoot(), "repo");
    cpSync(template, repo, { recursive: true, verbatimSymlinks: true });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(repo, "tests/c/onMain.test.ts", T(""));
    commit(repo); // on local main, ahead of origin/main
    git(repo, "checkout", "-q", "-b", "work");
    write(repo, "tests/c/onBranch.test.ts", T(""));
    commit(repo);
    const r = dry(repo, []);
    expect(r.out).toContain("against main ");
    expect(r.files).toEqual(["root tests/c/onBranch.test.ts"]);
  });
});

// Records argv and cwd, writes the JSON result FAKE_VITEST_JSON describes (or none), exits FAKE_VITEST_EXIT.
const FAKE_VITEST = String.raw`#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: "vitest", argv: process.argv.slice(2), cwd: process.cwd() }) + "\n");
const out = process.argv.find((a) => a.startsWith("--outputFile.json="));
// Default: every test file named on the command line is reported (tester #612: a selected file vitest never reports
// is a worker that never started, and fails the run).
const named = () => ({ testResults: process.argv.slice(2).filter((a) => /\.test\.tsx?$/.test(a)).map((a) => ({ name: require("path").resolve(a), status: "passed", assertionResults: [] })) });
if (out && !process.env.FAKE_VITEST_NOJSON) fs.writeFileSync(out.slice("--outputFile.json=".length), process.env.FAKE_VITEST_JSON || JSON.stringify(named()));
process.exit(Number(process.env.FAKE_VITEST_EXIT || 0));
`;
const FAKE_TOOL = (name: string, exitVar: string) => String.raw`#!/usr/bin/env node
require("fs").appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: "${name}", argv: process.argv.slice(2) }) + "\n");
process.exit(Number(process.env.${exitVar} || 0));
`;

type Call = { tool: string; argv: string[]; cwd?: string };
function runRepo(): { repo: string; log: string; calls: () => Call[] } {
  const repo = join(tempRoot(), "repo");
  mkdirSync(join(repo, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(repo, "node_modules", ".bin", "vitest"), FAKE_VITEST, { mode: 0o755 });
  // The real package, for vitest's own argument parser (vitest/node parseCLI); the binary stays the stub.
  symlinkSync(join(realModules, "vitest"), join(repo, "node_modules", "vitest"));
  writeFileSync(join(repo, "node_modules", ".bin", "tsc"), FAKE_TOOL("tsc", "FAKE_TSC_EXIT"), { mode: 0o755 });
  write(repo, "typecheck.js", FAKE_TOOL("typecheck", "FAKE_TYPECHECK_EXIT").replace("#!/usr/bin/env node\n", ""));
  write(repo, "package.json", JSON.stringify({ name: "orca-like", type: "commonjs", scripts: { typecheck: "node typecheck.js" } }) + "\n");
  write(repo, ".gitignore", "node_modules\n");
  for (const rel of ["tests/c/plain.test.ts", "web/tests/other.test.tsx", "docs/readme.md"]) write(repo, rel, GRAPH[rel]);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  const log = join(repo, "..", "calls.log");
  return { repo, log, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []) };
}

describe("pass-through", () => {
  it("a path argument runs exactly vitest run <path>, selecting nothing itself", () => {
    const { repo, log, calls } = runRepo();
    write(repo, "docs/readme.md", "# changed\n");
    const r = affected(repo, ["tests/c/plain.test.ts"], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    expect(calls()).toEqual([{ tool: "vitest", argv: ["run", "tests/c/plain.test.ts"], cwd: repo }]);
  });

  it("flag-only arguments, a flag's separate value included, are forwarded to the selection's run instead", () => {
    const { repo, log, calls } = runRepo();
    write(repo, "tests/c/plain.test.ts", T("// changed"));
    const r = affected(repo, ["--base", "main", "--", "--run", "--reporter", "dot"], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    const vitest = calls().filter((c) => c.tool === "vitest");
    expect(vitest.length).toBe(1);
    expect(vitest[0].argv.slice(0, 5)).toEqual(["run", "tests/c/plain.test.ts", "--run", "--reporter", "dot"]);
  });

  it("every vitest option that takes a value keeps its value, so flag-only arguments never fall to pass-through", () => {
    const { repo, log, calls } = runRepo();
    write(repo, "tests/c/plain.test.ts", T("// changed"));
    const flags = ["--maxConcurrency", "3", "--silent", "passed-only", "--coverage.reportsDirectory", "out", "--tagsFilter", "fast", "--outputFile.junit=j.xml"];
    const r = affected(repo, ["--base", "main", "--", ...flags], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("arguments name a path or filter");
    const vitest = calls().filter((c) => c.tool === "vitest");
    expect(vitest.length).toBe(1);
    expect(vitest[0].argv.slice(0, 2 + flags.length)).toEqual(["run", "tests/c/plain.test.ts", ...flags]);
  });

  it("a positional after a flag that takes no value is still a path: pass-through", () => {
    const { repo, log, calls } = runRepo();
    const r = affected(repo, ["--", "--run", "tests/c/plain.test.ts"], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    expect(calls()).toEqual([{ tool: "vitest", argv: ["run", "--run", "tests/c/plain.test.ts"], cwd: repo }]);
  });
});

describe("running and exit", () => {
  const changeTest = (repo: string) => write(repo, "tests/c/plain.test.ts", T("// changed"));

  it("a failing typecheck fails the run even when vitest passes", () => {
    const { repo, log, calls } = runRepo();
    changeTest(repo);
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_TYPECHECK_EXIT: "1" });
    expect(r.code).not.toBe(0);
    expect(calls().map((c) => c.tool)).toEqual(["typecheck", "vitest"]);
  });

  it("a failing vitest fails the run even when the typecheck passes", () => {
    const { repo, log } = runRepo();
    changeTest(repo);
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_VITEST_EXIT: "1" });
    expect(r.code).not.toBe(0);
  });

  it("a vitest that leaves no JSON result does not count as green: its skips are unknown", () => {
    const { repo, log } = runRepo();
    changeTest(repo);
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_VITEST_NOJSON: "1" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("vitest wrote no JSON result");
  });

  // Tester #612: a full gate selected 293 web files and vitest reported 268; the 25 whose worker never started were in
  // neither failed nor passed, only an "Errors 25" count. A selected file the report never names is listed and fails
  // the run, even when vitest itself exits 0.
  it("a selected file vitest never reports is named as never ran and fails the run", () => {
    const { repo, log } = runRepo();
    changeTest(repo);
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_VITEST_JSON: JSON.stringify({ testResults: [] }) });
    // mutation: no reconciliation of selected against reported -> exit 0 and no line, red
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain("test-affected: never ran: 1 root file(s) selected but absent from vitest's report");
    expect(r.out).toContain("  never ran root tests/c/plain.test.ts");
  });

  it("a run that reports every selected file prints no never-ran line", () => {
    const { repo, log } = runRepo();
    changeTest(repo);
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("never ran");
  });

  it("an empty selection never invokes vitest, prints the zero line, and still runs the typecheck", () => {
    const { repo, log, calls } = runRepo();
    write(repo, "docs/readme.md", "# changed\n");
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_TYPECHECK_EXIT: "1" });
    expect(r.out).toContain("\ntest-affected: 0 test files selected (no changes against main select any)\n");
    expect(calls().map((c) => c.tool)).toEqual(["typecheck"]);
    expect(r.code).not.toBe(0);
  });

  it("web tests run from the web workspace with web-relative paths, after the root and web typechecks", () => {
    const { repo, log, calls } = runRepo();
    write(repo, "web/tests/other.test.tsx", T("// changed"));
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log });
    expect(r.code, r.out).toBe(0);
    const seen = calls();
    expect(seen.map((c) => c.tool)).toEqual(["typecheck", "tsc", "vitest"]);
    expect(seen[1].argv).toEqual(["--noEmit", "-p", "web/tsconfig.json"]);
    expect(seen[2].cwd).toBe(join(repo, "web"));
    expect(seen[2].argv[1]).toBe("tests/other.test.tsx");
  });
});

describe("skip report", () => {
  it("a selected file that skips tests is named with its count", () => {
    const { repo, log } = runRepo();
    write(repo, "tests/c/plain.test.ts", T("// changed"));
    const json = JSON.stringify({
      testResults: [{ name: join(repo, "tests/c/plain.test.ts"), assertionResults: [{ status: "passed" }, { status: "skipped" }, { status: "skipped" }, { status: "todo" }] }],
    });
    const r = affected(repo, ["--base", "main"], { FAKE_LOG: log, FAKE_VITEST_JSON: json });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("test-affected: 3 skipped tests\n  tests/c/plain.test.ts: 3 skipped\n");
  });
});

/**
 * A ccloop repin (plan 2026-11-10-tester-followup-b T9, human ruling R6, session after 9179cdad: "repin 为什么每次都跑这么久
 * => 同意，按你的建议走"). package.json and package-lock.json are whole-suite config, so every repin ran ~945 files. When the
 * only difference is the ccloop pin (the shape scripts/pin-ccloop.mjs checks), they select the tests that reach ccloop:
 * those naming it and those importing a helper that names it. Any other difference in either file keeps the whole suite.
 */
describe("a repin that changes only ccloop", () => {
  const PIN = (sha: string) => `github:o/ccloop#${sha}`;
  const pkg = (sha: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ name: "orca-like", type: "module", scripts: { typecheck: "node -e 0" }, dependencies: { ccloop: PIN(sha) }, ...extra }) + "\n";
  const lock = (sha: string, extraPackages: Record<string, unknown> = {}) => JSON.stringify({
    name: "orca-like", lockfileVersion: 3, requires: true,
    packages: {
      "": { name: "orca-like", dependencies: { ccloop: PIN(sha) } },
      "node_modules/ccloop": { version: "0.1.0", resolved: `git+ssh://git@github.com/o/ccloop.git#${sha}` },
      "node_modules/ccloop/node_modules/inner": { version: "1.0.0" },
      ...extraPackages,
    },
  }, null, 2) + "\n";
  // The tests that run the real ccloop, and every q fixture test (the whole suite is ALL_ROOT plus Q_TESTS).
  const CCLOOP_TESTS = ["root tests/q/spawnsCcloop.test.ts", "root tests/q/viaWorld.test.ts"];
  const Q_TESTS = [...CCLOOP_TESTS, "root tests/q/deepVia.test.ts", "root tests/q/fakeCcloop.test.ts", "root tests/q/setsFake.test.ts"].sort();
  // A whole-suite selection (a pin file changed in any other way) defers the test that imports a ccloop world to
  // test:full, like any other real-ccloop E2E (ruling 2026-11-24); only the pin-only rule keeps it (the next block).
  const WHOLE = [...ALL_ROOT, ...Q_TESTS].filter((f) => f !== "root tests/q/viaWorld.test.ts").sort();
  const expectWhole = (out: string, files: string[]) => {
    expect(files).toEqual(WHOLE);
    expect(deferredRows(out)).toEqual(["root tests/q/viaWorld.test.ts"]);
  };

  // main gets the old pin and tests around the real binary: one reads ORCA_CCLOOP_BIN, one imports a helper that reads
  // it; and three that name ccloop without running it -- a fake `ccloopBin` field through a helper, an assignment, a
  // delete and a fake env value, and a helper that only re-exports the reading helper.
  function pinnedRepo(): string {
    const repo = graphRepo();
    git(repo, "checkout", "-q", "main");
    write(repo, "package.json", pkg("a".repeat(40)));
    write(repo, "package-lock.json", lock("a".repeat(40)));
    write(repo, "tests/q/spawnsCcloop.test.ts", T(`if (process.env.ORCA_CCLOOP_BIN === undefined) void 0;`));
    write(repo, "tests/helpers/ccloopWorld.ts", `export const realBinary = process.env.ORCA_CCLOOP_BIN;\n`);
    write(repo, "tests/q/viaWorld.test.ts", T(`import { realBinary } from "../helpers/ccloopWorld.js";\nvoid realBinary;`));
    write(repo, "tests/helpers/fakePlan.ts", `export const plan = { ccloopBin: "/bin/true", note: "ccloop" };\n`);
    write(repo, "tests/q/fakeCcloop.test.ts", T(`import { plan } from "../helpers/fakePlan.js";\nvoid plan;`));
    write(repo, "tests/q/setsFake.test.ts", T(
      `process.env.ORCA_CCLOOP_BIN = "/fake/cli.js";\ndelete process.env.ORCA_CCLOOP_BIN;\nconst env = { ORCA_CCLOOP_BIN: "/fake" };\nvoid env;`));
    write(repo, "tests/helpers/harness.ts", `export { realBinary as reExported } from "./ccloopWorld.js";\n`);
    write(repo, "tests/q/deepVia.test.ts", T(`import { reExported } from "../helpers/harness.js";\nvoid reExported;`));
    commit(repo);
    git(repo, "checkout", "-q", "-B", "work", "main");
    return repo;
  }

  // Ruling (2026-11-13, tester follow-up I): the human approved narrowing a pin-only repin to the tests that run the real
  // ccloop (「点头改」, and this round's 「这次批准改写所有必要的判据」). The old row selected every file naming ccloop and
  // every transitive importer of a helper naming it -- 503 files on the 26b3127 repin, because shared fixtures carry a fake
  // `ccloopBin`. Rewritten whole: a read of ORCA_CCLOOP_BIN, or a direct import of a helper that reads it, is selected;
  // naming ccloop, assigning or deleting the variable, and reaching the reader only through another helper are not.
  it("selects only the tests that read ORCA_CCLOOP_BIN or directly import a helper reading it, each with its reason", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40)));
    write(repo, "package-lock.json", lock("b".repeat(40), { "node_modules/ccloop/node_modules/inner": { version: "1.1.0" } }));
    commit(repo);
    const r = dry(repo);
    expect(r.files).toEqual(CCLOOP_TESTS);
    // Ruling 2026-11-24, question 1: a pin change still runs the real-ccloop E2E in npm test. mutation: let the deferral
    // take a file the pin rule selected -> viaWorld (it imports a ccloop world) becomes a deferred row.
    expect(deferredRows(r.out)).toEqual([]);
    expect(r.out).toContain("root tests/q/spawnsCcloop.test.ts <- package-lock.json (ccloop pin only: reads ORCA_CCLOOP_BIN)");
    expect(r.out).toContain(
      "root tests/q/viaWorld.test.ts <- package-lock.json (ccloop pin only: imports tests/helpers/ccloopWorld.ts, which reads ORCA_CCLOOP_BIN)");
    expect(r.out).toContain(
      "test-affected: package.json and package-lock.json differ only in the ccloop pin: they select only the tests that run the real ccloop");
  });

  it("a lock entry outside ccloop keeps the whole suite", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40)));
    write(repo, "package-lock.json", lock("b".repeat(40), { "node_modules/left-pad": { version: "1.0.0" } }));
    commit(repo);
    const r = dry(repo);
    expectWhole(r.out, r.files);
  });

  it("a package.json change beside the pin keeps the whole suite", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40), { version: "2.0.0" }));
    write(repo, "package-lock.json", lock("b".repeat(40)));
    commit(repo);
    const r = dry(repo);
    expectWhole(r.out, r.files);
  });

  it("another root dependency changed in the lock's root entry keeps the whole suite", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40)));
    const changedRoot = JSON.parse(lock("b".repeat(40)));
    changedRoot.packages[""].dependencies["left-pad"] = "^1.0.0";
    write(repo, "package-lock.json", JSON.stringify(changedRoot, null, 2) + "\n");
    commit(repo);
    const r = dry(repo);
    expectWhole(r.out, r.files);
  });

  // Tester follow-up I: the narrowing applies to the two pin files only. A repin is often committed with other work; the
  // other paths keep their own rows, and anything else in the pin files keeps the whole suite.
  it("a pin plus a src change selects the src module's rows and the real-ccloop tests, nothing else", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40)));
    write(repo, "package-lock.json", lock("b".repeat(40)));
    write(repo, "src/a/util.ts", "export const a = 2;\n");
    commit(repo);
    const r = dry(repo);
    expect(r.files).toEqual(["root tests/a/other.test.ts", "root tests/a/util.test.ts", "root tests/control/artifactReclaim.test.ts", ...CCLOOP_TESTS].sort());
  });

  // Tester #608: #601 put `package.json` in guardTests.mjs's table (a version bump stales the generated references), so a
  // pin-only repin selected tests/commands/drift.test.ts on top of the real-ccloop rows and contradicted both rows above.
  // A pin-only `package.json` is not a version change: the guard must not fire for it. mutation: let guardTestsFor see the
  // pin's package.json -> both rows above gain `root tests/commands/drift.test.ts`.
  it("a pin-only package.json does not select the generated-reference guard (tester #608)", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40)));
    write(repo, "package-lock.json", lock("b".repeat(40)));
    commit(repo);
    const r = dry(repo);
    expect(r.out).not.toContain("tests/commands/drift.test.ts");
    expect(r.files).toEqual(CCLOOP_TESTS);
  });

  it("a second dependency added beside the pin keeps the whole suite", () => {
    const repo = pinnedRepo();
    write(repo, "package.json", pkg("b".repeat(40), { dependencies: { ccloop: PIN("b".repeat(40)), "left-pad": "^1.0.0" } }));
    const both = JSON.parse(lock("b".repeat(40), { "node_modules/left-pad": { version: "1.0.0" } }));
    both.packages[""].dependencies["left-pad"] = "^1.0.0";
    write(repo, "package-lock.json", JSON.stringify(both, null, 2) + "\n");
    commit(repo);
    const r = dry(repo);
    expectWhole(r.out, r.files);
    expect(r.out).not.toContain("ccloop pin only");
  });

  it("a lockfile change outside ccloop with the pin unchanged keeps the whole suite", () => {
    const repo = pinnedRepo();
    write(repo, "package-lock.json", lock("a".repeat(40), { "node_modules/left-pad": { version: "1.0.0" } }));
    commit(repo);
    const r = dry(repo);
    expectWhole(r.out, r.files);
    expect(r.out).toContain("package-lock.json (config: whole suite)");
  });
});
