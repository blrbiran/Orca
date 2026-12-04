#!/usr/bin/env node
// Architecture consolidation spec 2026-12-04 §2 and plan Task 3: the dependency gate.
//
//   node scripts/check-imports.mjs            # compare against imports-baseline.json (exit 1 on failure)
//   node scripts/check-imports.mjs --write    # regenerate the baseline; review the diff before committing
//   node scripts/check-imports.mjs --json     # the same report, machine-readable
//
// The gate is on *cyclic edges*, not component counts. A component count rises when a big cycle splits, which is a
// refactor going right; an edge count inside the cycle says only whether a new coupling was written. The graph comes
// from the TypeScript compiler (a regex cannot see `import type`, re-exports, `export * as ns`, or a literal dynamic
// import, and misses both sides of an aliased one), and modules resolve the way NodeNext resolves this repo: relative
// specifiers only, `.js` meaning the `.ts` beside it, a directory meaning its `index.ts`. Type-only edges count: a
// reader must follow them too. Specifiers the baseline records are matched as exact (from, to) pairs, so a cycle can
// shrink, split or disappear freely, and every edge that was not already there has to be justified by regenerating the
// baseline in a diff someone reviews.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ts = createRequire(import.meta.url)("typescript");
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(repoRoot, "src");
const baselinePath = join(repoRoot, "imports-baseline.json");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

/** Resolve a relative specifier to an existing source file; null for a package or an unreadable path. */
function resolveSpecifier(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(from), specifier).replace(/\.js$/, "");
  for (const candidate of [`${base}.ts`, join(base, "index.ts")]) if (existsSync(candidate)) return candidate;
  return null;
}

/** Every module specifier a file writes: static imports, type imports, re-exports, import-equals and literal imports. */
function specifiers(file) {
  const source = readFileSync(file, "utf8");
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found = [];
  const literal = (node) => {
    const text = node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
    if (text !== null) found.push(text);
  };
  for (const statement of parsed.statements) {
    if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) literal(statement.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference)) literal(statement.moduleReference.expression);
  }
  const visit = (node) => {
    // `import("x")` and `typeof import("x")`; a computed argument is not a dependency this gate can claim.
    if (ts.isImportTypeNode(node) && node.argument !== undefined && ts.isLiteralTypeNode(node.argument)) literal(node.argument.literal);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) literal(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

const files = walk(srcRoot);
const graph = new Map(files.map((file) => [file, new Set()]));
for (const file of files) for (const specifier of specifiers(file)) {
  const resolved = resolveSpecifier(file, specifier);
  if (resolved !== null && graph.has(resolved)) graph.get(file).add(resolved);
}

/** Tarjan's SCC over the real graph; a single file importing itself is a cycle of its own. */
function componentsOf() {
  let index = 0;
  const indices = new Map(), low = new Map(), stack = [], onStack = new Set(), components = [];
  const strong = (node) => {
    indices.set(node, index); low.set(node, index); index += 1; stack.push(node); onStack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!indices.has(next)) { strong(next); low.set(node, Math.min(low.get(node), low.get(next))); }
      else if (onStack.has(next)) low.set(node, Math.min(low.get(node), indices.get(next)));
    }
    if (low.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do { member = stack.pop(); onStack.delete(member); component.push(member); } while (member !== node);
      if (component.length > 1 || (graph.get(node) ?? new Set()).has(node)) components.push(component);
    }
  };
  for (const file of files) if (!indices.has(file)) strong(file);
  return components.map((component) => component.map((file) => relative(repoRoot, file).split(sep).join("/")).sort())
    .sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

const components = componentsOf();
const idOf = new Map(components.flatMap((component, i) => component.map((file) => [file, i])));
/** Every edge whose two ends sit in the same cyclic component, as `from -> to`. */
const cyclicEdges = new Set();
for (const component of components) for (const from of component) {
  for (const to of graph.get(join(repoRoot, from)) ?? []) {
    const target = relative(repoRoot, to).split(sep).join("/");
    if (idOf.get(target) === idOf.get(from)) cyclicEdges.add(`${from} -> ${target}`);
  }
}
const sorted = [...cyclicEdges].sort();
const current = { cycles: components.length, filesInCycles: components.reduce((sum, c) => sum + c.length, 0), largest: components[0]?.length ?? 0, edges: sorted };

function main() {
  if (process.argv.includes("--write")) {
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    process.stdout.write(`imports baseline written: ${current.cycles} cycles, ${current.filesInCycles} files, ${current.edges.length} cyclic edges\n`);
    return;
  }
  const baseline = existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, "utf8"))
    : { cycles: 0, filesInCycles: 0, largest: 0, edges: [] };
  const known = new Set(baseline.edges ?? []);
  const added = sorted.filter((edge) => !known.has(edge));
  const report = { ok: added.length === 0, baseline: { cycles: baseline.cycles, filesInCycles: baseline.filesInCycles, largest: baseline.largest, edges: known.size }, current: { ...current, edges: undefined, edgeCount: sorted.length }, addedEdges: added };
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`import cycles: ${current.cycles} (baseline ${baseline.cycles}), ${current.filesInCycles} files (baseline ${baseline.filesInCycles}), largest ${current.largest} (baseline ${baseline.largest}), ${sorted.length} cyclic edges (baseline ${known.size})\n`);
    for (const edge of added) process.stdout.write(`  NEW CYCLIC EDGE: ${edge}\n`);
    if (added.length === 0) process.stdout.write("ok: no cyclic edge added\n");
    else process.stdout.write("a new cyclic edge is a call to check the boundary; if it belongs, run --write and review the diff\n");
  }
  if (added.length > 0) process.exitCode = 1;
}

main();