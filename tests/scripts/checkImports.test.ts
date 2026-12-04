import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Architecture consolidation spec 2026-12-04 §2 and plan Task 3: the dependency gate. The start of the refactor held an
 * import cycle of 197 files, so any change forced a reader (and a bundler) across half the tree. The gate reads the real
 * TypeScript AST, resolves modules the way the compiler does, and fails on a *new cyclic edge* -- not on component
 * counts, which rise when a big cycle splits and fall for reasons that say nothing about new coupling.
 *
 * Every criterion runs the real script in a throwaway tree; the script itself is linked through the real `typescript`
 * package so its resolver and the compiler's agree.
 */
const script = resolve("scripts/check-imports.mjs");
const typescript = resolve("node_modules/typescript");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "imports-gate-"));
  roots.push(root);
  return root;
}
function write(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
function run(root: string, ...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [join(root, "scripts", "check-imports.mjs"), ...args], { cwd: root, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** A tree shaped like this repository: the script under scripts/, sources under src/, node_modules/typescript linked. */
function tree(files: Record<string, string>, edges?: string[]): string {
  const root = tempRoot();
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(typescript, join(root, "node_modules", "typescript"), "dir");
  writeFileSync(join(root, "scripts", "check-imports.mjs"), readFileSync(script, "utf8"));
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  if (edges !== undefined) writeFileSync(join(root, "imports-baseline.json"), `${JSON.stringify({ cycles: 1, filesInCycles: 0, largest: 0, edges }, null, 2)}\n`);
  return root;
}
const importOf = (spec: string) => `import "${spec}";\n`;
const t = (rel: string) => `src/${rel}.ts`;

describe("the dependency gate reads the compiler's module graph", () => {
  it("fails on a new back edge inside an existing cycle and names both files", () => {
    // a <-> b is the committed cycle. c imports a; a importing c closes a second cycle a -> c -> a that did not exist.
    const root = tree({
      [t("a")]: importOf("./b.js"),
      [t("b")]: importOf("./a.js"),
      [t("c")]: importOf("./a.js"),
    }, [`${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("a")}`]);
    const before = run(root);
    expect(before.status, before.stderr).toBe(0);
    write(root, t("a"), `${importOf("./b.js")}${importOf("./c.js")}`);
    const after = run(root);
    expect(after.status).toBe(1);
    expect(after.stdout).toContain("NEW CYCLIC EDGE");
    expect(after.stdout).toContain(`${t("a")} -> ${t("c")}`);
  });

  it("fails when a big component splits into smaller ones but keeps a new edge inside one", () => {
    // a -> b -> c -> a. The baseline names every edge of the whole component. A self-loop on b is a cycle of its own:
    // the component count rises, which proves nothing, and the new edge is what has to fail the gate.
    const root = tree({
      [t("a")]: importOf("./b.js"),
      [t("b")]: importOf("./c.js"),
      [t("c")]: importOf("./a.js"),
    }, [`${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("c")}`, `${t("c")} -> ${t("a")}`]);
    expect(run(root).status).toBe(0);
    write(root, t("b"), `${importOf("./c.js")}${importOf("./b.js")}`);
    const after = run(root);
    expect(after.status).toBe(1);
    expect(after.stdout).toContain(`${t("b")} -> ${t("b")}`);
  });

  it("accepts a big component split into smaller cycles that reuse only baseline edges", () => {
    const root = tree({
      [t("a")]: importOf("./b.js"),
      [t("b")]: importOf("./a.js") + importOf("./c.js"),
      [t("c")]: importOf("./b.js"),
    }, [`${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("a")}`, `${t("b")} -> ${t("c")}`, `${t("c")} -> ${t("b")}`]);
    expect(run(root).status).toBe(0);
    write(root, t("b"), importOf("./a.js"));
    const after = run(root);
    expect(after.status, after.stdout + after.stderr).toBe(0);
    expect((JSON.parse(run(root, "--json").stdout) as { current: { cycles: number } }).current.cycles).toBe(1);
  });

  it("attributes type-only, re-export and literal dynamic imports to the file that writes them", () => {
    const root = tree({
      [t("a")]: "",
      [t("b")]: `export type { X } from "./a.js";\nimport type { Y } from "./a.js";\nvoid (0 as unknown as X);\nvoid (0 as unknown as Y);\n`,
      [t("c")]: `export * from "./d.js";\n`,
      [t("d")]: "",
    }, []);
    write(root, t("a"), importOf("./b.js") + importOf("./d.js"));
    write(root, t("d"), importOf("./c.js"));
    const after = run(root, "--json");
    expect(after.status).toBe(1);
    // Only edges inside a cycle are the gate's business: a -> d leaves the a/b cycle for the c/d one.
    const report = JSON.parse(after.stdout) as { addedEdges: string[] };
    expect(report.addedEdges).toEqual(expect.arrayContaining([
      `${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("a")}`, `${t("d")} -> ${t("c")}`, `${t("c")} -> ${t("d")}`,
    ]));
    expect(report.addedEdges).not.toContain(`${t("a")} -> ${t("d")}`);
    expect(run(tree({ [t("x")]: 'import("./y.js");\n', [t("y")]: 'import("./x.js");\n' })).status).toBe(1);
  });

  it("ignores comments, ordinary string literals and package imports", () => {
    const root = tree({
      [t("a")]: `// import "./b.js";\n/* import "./b.js"; */\nconst text = 'import "./b.js"';\nimport { z } from "zod";\nvoid text; void z;\n`,
      [t("b")]: "",
      [t("c")]: importOf("./d.js"),
      [t("d")]: "",
    }, []);
    expect(run(root).status, run(root).stdout).toBe(0);
  });

  it("writes the baseline only when asked, and the default run never edits it", () => {
    const root = tree({ [t("a")]: importOf("./b.js"), [t("b")]: importOf("./a.js") });
    expect(run(root).status).toBe(1);
    expect(() => readFileSync(join(root, "imports-baseline.json"), "utf8")).toThrow();
    const written = run(root, "--write");
    expect(written.status).toBe(0);
    expect(written.stdout).toContain("1 cycles, 2 files");
    expect(run(root).status).toBe(0);
  });
});