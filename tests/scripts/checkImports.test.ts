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
function tree(files: Record<string, string>, edges?: string[], options: { web?: Record<string, string>; boundaries?: string[] } = {}): string {
  const root = tempRoot();
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(typescript, join(root, "node_modules", "typescript"), "dir");
  writeFileSync(join(root, "scripts", "check-imports.mjs"), readFileSync(script, "utf8"));
  write(root, "package.json", '{"type":"module"}');
  write(root, "tsconfig.json", '{"compilerOptions":{"module":"NodeNext"},"include":["src"]}');
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  if (options.web !== undefined) {
    // web's own resolution (Bundler, extensionless) is not the root's, so a boundary criterion that reuses the root
    // options cannot resolve these imports and would pass without seeing them.
    write(root, "web/tsconfig.json", '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noEmit":true,"lib":["ES2022","DOM"]},"include":["src"]}');
    for (const [rel, text] of Object.entries(options.web)) write(root, rel, text);
  }
  if (edges !== undefined) writeFileSync(join(root, "imports-baseline.json"), `${JSON.stringify({ cycles: 1, filesInCycles: 0, largest: 0, edges, boundaries: options.boundaries ?? [] }, null, 2)}\n`);
  return root;
}
const importOf = (spec: string) => `import "${spec}";\n`;
const t = (rel: string) => `src/${rel}.ts`;

describe("the dependency gate reads the compiler's module graph", () => {
  it("fails on a new back edge inside an existing cycle and names both files", () => {
    // Adding a -> c does not add any member to the preexisting a -> b -> c -> a cycle.
    const root = tree({
      [t("a")]: importOf("./b.js"),
      [t("b")]: importOf("./c.js"),
      [t("c")]: importOf("./a.js"),
    }, [`${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("c")}`, `${t("c")} -> ${t("a")}`]);
    const before = run(root);
    expect(before.status, before.stderr).toBe(0);
    write(root, t("a"), `${importOf("./b.js")}${importOf("./c.js")}`);
    const after = run(root);
    expect(after.status).toBe(1);
    expect(after.stdout).toContain("NEW CYCLIC EDGE");
    expect(after.stdout).toContain(`${t("a")} -> ${t("c")}`);
  });

  it("rejects a new self-import even if its component has only one member", () => {
    const root = tree({ [t("a")]: "" }, []);
    expect(run(root).status).toBe(0);
    write(root, t("a"), importOf("./a.js"));
    const after = run(root, "--json");
    expect(after.status, after.stderr).toBe(1);
    expect(JSON.parse(after.stdout).addedEdges).toEqual([`${t("a")} -> ${t("a")}`]);
  });

  it("accepts a big component split into smaller cycles that reuse only baseline edges", () => {
    const edge = (from: string, to: string) => `${t(from)} -> ${t(to)}`;
    const root = tree({
      [t("a")]: importOf("./b.js"),
      [t("b")]: importOf("./a.js") + importOf("./c.js"),
      [t("c")]: importOf("./d.js"),
      [t("d")]: importOf("./c.js") + importOf("./a.js"),
    }, [edge("a", "b"), edge("b", "a"), edge("b", "c"), edge("c", "d"), edge("d", "c"), edge("d", "a")]);
    expect(run(root).status).toBe(0);
    write(root, t("b"), importOf("./a.js"));
    const after = run(root, "--json");
    expect(after.status, after.stdout + after.stderr).toBe(0);
    expect(JSON.parse(after.stdout).current).toMatchObject({ cycles: 2, largest: 2, edgeCount: 4 });
  });

  it("uses configured path aliases and NodeNext extension resolution", () => {
    const root = tree({
      "tsconfig.json": '{"compilerOptions":{"module":"NodeNext","paths":{"#local/*":["./src/*.mts"]}},"include":["src"]}',
      [t("a")]: importOf("#local/b"),
      "src/b.mts": 'export * from "./a.js";\n',
    }, []);
    const after = run(root, "--json");
    expect(after.status, after.stderr).toBe(1);
    expect(JSON.parse(after.stdout).addedEdges).toEqual(["src/a.ts -> src/b.mts", "src/b.mts -> src/a.ts"]);
  });

  it("attributes type-only, re-export and literal dynamic imports to the file that writes them", () => {
    const root = tree({
      [t("a")]: "",
      [t("b")]: 'import type { X } from "./a.js";\n',
      [t("c")]: 'export type { X } from "./d.js";\n',
      [t("d")]: "",
      [t("e")]: 'type E = import("./f.js").X;\n',
      [t("f")]: importOf("./e.js"),
      [t("g")]: 'import h = require("./h.js");\n',
      [t("h")]: importOf("./g.js"),
    }, []);
    write(root, t("a"), importOf("./b.js") + importOf("./d.js"));
    write(root, t("d"), importOf("./c.js"));
    const after = run(root, "--json");
    expect(after.status, after.stderr).toBe(1);
    // Each syntax is the only path back in its own pair. The edge leaving a/b for c/d is not cyclic.
    const report = JSON.parse(after.stdout) as { addedEdges: string[] };
    expect(report.addedEdges).toEqual([
      `${t("a")} -> ${t("b")}`, `${t("b")} -> ${t("a")}`, `${t("c")} -> ${t("d")}`, `${t("d")} -> ${t("c")}`,
      `${t("e")} -> ${t("f")}`, `${t("f")} -> ${t("e")}`, `${t("g")} -> ${t("h")}`, `${t("h")} -> ${t("g")}`,
    ]);
    const dynamic = run(tree({ [t("x")]: 'import("./y.js");\n', [t("y")]: 'import("./x.js");\n' }), "--json");
    expect(dynamic.status, dynamic.stderr).toBe(1);
    expect(JSON.parse(dynamic.stdout).addedEdges).toEqual([`${t("x")} -> ${t("y")}`, `${t("y")} -> ${t("x")}`]);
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

/**
 * Four-repository master design §5.1 (#651/#652): the browser and layer boundaries. Each criterion below is the shape
 * a real refactor takes -- a value import into a server module, a node built-in two hops inside a shared-looking module,
 * a contract reaching into storage -- not a direct violation written into the fixture, so an implementation that only
 * checks direct edges fails.
 */
describe("the browser and layer boundaries", () => {
  const web = (rel: string) => `web/src/${rel}.ts`;
  const shared = (rel: string) => `src/shared/${rel}.ts`;
  const contract = (rel: string) => `src/contracts/${rel}.ts`;

  it("passes a browser value import of a pure shared module, and fails the same import of a control module", () => {
    const root = tree({ [shared("cost")]: "export const one = 1;\n", [t("serverOnly")]: "export const two = 2;\n" }, [], {
      web: { [web("a")]: 'import { one } from "../../src/shared/cost.js";\nvoid one;\n', [web("b")]: 'import { two } from "../../src/serverOnly.js";\nvoid two;\n' },
    });
    writeFileSync(join(root, "imports-baseline.json"), `${JSON.stringify({ cycles: 0, filesInCycles: 0, largest: 0, edges: [], boundaries: ["browser-value-import web/src/b.ts -> src/serverOnly.ts"] }, null, 2)}\n`);
    expect(run(root).status, run(root).stdout).toBe(0);
    write(root, web("b"), 'import { two } from "../../src/control/store.js";\nvoid two;\n');
    write(root, t("control/store"), "export const two = 2;\n");
    const after = run(root, "--json");
    expect(after.status, after.stdout).toBe(1);
    expect(JSON.parse(after.stdout).addedBoundaries).toEqual(["browser-value-import web/src/b.ts -> src/control/store.ts"]);
  });

  it("fails when a shared-looking module reaches a node built-in two hops down, and accepts a type-only import", () => {
    const root = tree({
      [shared("a")]: 'export { x } from "./b.js";\n',
      [shared("b")]: 'import { readFileSync } from "node:fs";\nexport const x = readFileSync;\n',
      [shared("c")]: "export type Y = { y: 1 };\n",
    }, [], { web: { [web("a")]: 'import { x } from "../../src/shared/a.js";\nvoid x;\n', [web("b")]: 'import type { Y } from "../../src/shared/c.js";\nexport type Z = Y;\n' } });
    const report = run(root, "--json");
    expect(report.status, report.stdout).toBe(1);
    expect(JSON.parse(report.stdout).addedBoundaries).toEqual(["browser-node-reach web/src/a.ts -> src/shared/b.ts -> node:fs"]);
  });

  it("fails a contract that reaches into control by a value edge, and accepts contract-to-contract", () => {
    const root = tree({
      [contract("a")]: 'export { b } from "./b.js";\n',
      [contract("b")]: "export const b = 1;\n",
      [contract("c")]: 'import type { rev } from "../control/queries.js";\nexport type C = typeof rev;\n',
      [t("control/queries")]: "export const rev = 1;\n",
    }, []);
    expect(run(root).status).toBe(0);
    write(root, contract("a"), 'export { b } from "./b.js";\nexport { rev } from "../control/queries.js";\n');
    const after = run(root, "--json");
    expect(after.status, after.stdout).toBe(1);
    expect(JSON.parse(after.stdout).addedBoundaries).toEqual(["contract-back-edge src/contracts/a.ts -> src/control/queries.ts"]);
  });

  it("fails a control module that imports panel by value, and accepts the same path as a type-only import", () => {
    // Round eleven §9.16: panel assembles control, never the reverse. The value edge is red; the type edge is exempt
    // because it vanishes at build time and couples nothing at load.
    const root = tree({
      [t("control/store")]: "export const one = 1;\n",
      [t("panel/server")]: "export const two = 2; export type T = { t: 1 };\n",
    }, []);
    expect(run(root).status).toBe(0);
    write(root, t("control/store"), 'export const one = 1;\nimport type { T } from "../panel/server.js";\nexport type S = T;\nvoid one;\n');
    expect(run(root).status, run(root).stdout).toBe(0);
    write(root, t("control/store"), 'export const one = 1;\nimport { two } from "../panel/server.js";\nvoid one; void two;\n');
    const after = run(root, "--json");
    expect(after.status, after.stdout).toBe(1);
    expect(JSON.parse(after.stdout).addedBoundaries).toEqual(["control-imports-panel src/control/store.ts -> src/panel/server.ts"]);
  });

  it("keeps concrete kind assembly out of the flow kernel even without an import cycle", () => {
    const kernel = t("flow/kernelBase");
    const assembly = t("flow/kinds/assembly");
    const root = tree({
      [kernel]: 'import type { Kind } from "./kinds/assembly.js";\nexport type Spec = Kind;\n',
      [assembly]: 'export type Kind = "work";\nexport const builtin = "work";\n',
    }, []);
    const before = run(root);
    expect(before.status, before.stdout + before.stderr).toBe(0);
    write(root, kernel, 'export { builtin } from "./kinds/assembly.js";\n');
    const after = run(root, "--json");
    expect(after.status, after.stdout + after.stderr).toBe(1);
    expect(JSON.parse(after.stdout)).toMatchObject({
      addedEdges: [],
      addedBoundaries: ["flow-kernel-imports-assembly src/flow/kernelBase.ts -> src/flow/kinds/assembly.ts"],
    });
  });

  it("fails a shared module that reaches a business layer by value, and accepts a shared-to-shared import", () => {
    const root = tree({
      [shared("cost")]: 'export { one } from "./more.js";\n',
      [shared("more")]: "export const one = 1;\n",
      [t("control/store")]: "export const three = 3;\n",
    }, []);
    expect(run(root).status).toBe(0);
    write(root, shared("more"), 'import { three } from "../control/store.js";\nexport const one = 1; void three;\n');
    const after = run(root, "--json");
    expect(after.status, after.stdout).toBe(1);
    expect(JSON.parse(after.stdout).addedBoundaries).toEqual(["shared-not-a-leaf src/shared/more.ts -> src/control/store.ts"]);
  });
});