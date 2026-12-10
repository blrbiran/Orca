#!/usr/bin/env node
// Architecture consolidation spec 2026-12-04 §2 and plan Task 3: the dependency gate.
//
//   node scripts/check-imports.mjs            # compare against imports-baseline.json (exit 1 on failure)
//   node scripts/check-imports.mjs --write    # regenerate the baseline; review the diff before committing
//   node scripts/check-imports.mjs --json     # the same report, machine-readable
//
// The gate is on *cyclic edges*, not component counts. A component count rises when a big cycle splits, which is a
// refactor going right; an edge count inside the cycle says only whether a new coupling was written. The graph comes
// from the TypeScript AST and uses its module resolver with the repository's tsconfig. Only edges between source
// files under src/ count; a package or alias resolving back into src/ is an internal edge. Type-only edges count: a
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
    else if (/\.[cm]?tsx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name)) out.push(path);
  }
  return out;
}

const configPath = join(repoRoot, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
const parsedConfig = config.error ? null : ts.parseJsonConfigFileContent(config.config, ts.sys, repoRoot, undefined, configPath);
const diagnostics = config.error ? [config.error] : parsedConfig.errors;
if (diagnostics.length !== 0) throw new Error(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
const options = parsedConfig.options;
const resolutionCache = ts.createModuleResolutionCache(repoRoot, file => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(), options);

/**
 * Every module specifier a file writes, split by how it is used. `value` edges are what a bundler must execute;
 * `type` edges (an `import type`, a type-only re-export, `typeof import`) vanish at build time. Both are real
 * dependencies for a reader and both count in the cycle graph; only `value` edges cross the browser boundary.
 */
function dependencies(file, compiledOptions = options, cache = resolutionCache) {
  const parsed = ts.createSourceFile(file, readFileSync(file, "utf8"), compiledOptions.target ?? ts.ScriptTarget.Latest, true);
  parsed.impliedNodeFormat = ts.getImpliedNodeFormatForFile(file, cache.getPackageJsonInfoCache(), ts.sys, compiledOptions);
  const found = new Set();
  const value = new Set();
  const typeOnly = new Set();
  const literal = (node, kind) => {
    if (node === undefined || !ts.isStringLiteralLike(node)) return;
    const mode = ts.getModeForUsageLocation(parsed, node, compiledOptions);
    const result = ts.resolveModuleName(node.text, file, compiledOptions, ts.sys, cache, undefined, mode).resolvedModule;
    if (result === undefined) {
      // `node:*` and package imports do not resolve to a repository file; a browser value import of one is a
      // violation the boundary check must still see, so it is recorded as its own literal target.
      if (kind === "value" && (node.text.startsWith("node:") || node.text.startsWith(".") === false)) value.add(`external:${node.text}`);
      return;
    }
    found.add(result.resolvedFileName);
    if (kind === "value") value.add(result.resolvedFileName);
    else typeOnly.add(result.resolvedFileName);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnlyClause = clause !== undefined && clause.isTypeOnly === true;
      literal(node.moduleSpecifier, typeOnlyClause || node.isTypeOnly === true ? "type" : "value");
    }
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) literal(node.moduleReference.expression, node.isTypeOnly === true ? "type" : "value");
    // `import("x")` and `typeof import("x")`; a computed argument is not a dependency this gate can claim.
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) literal(node.argument.literal, "type");
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) literal(node.arguments[0], "value");
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return { all: found, value, typeOnly };
}

const files = walk(srcRoot);
const tracked = new Set(files);
const graph = new Map(files.map(file => [file, new Set([...dependencies(file).all].filter(target => tracked.has(target)))]));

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

/**
 * Browser and layer boundaries (four-repository master design §5.1, #651/#652). A cycle is about a reader; this is
 * about what a bundler and a browser must be able to run:
 *
 *   browser-value-import  web/src reaches src/** by a value import (types vanish at build time, values do not), and the
 *                         target is outside src/shared/ and src/contracts/.
 *   browser-node-reach     the value graph reachable from a web/src import of src/** reaches a `node:*` module.
 *   contract-back-edge    a module under src/contracts/ reaches control, panel, scheduler, service or flow by a value
 *                         edge: a contract may not depend on storage or business assembly.
 *   browser-type-import   web/src reaches src/** outside src/shared/ and src/contracts/ by a type-only edge from any
 *                         file but web/src/controlTypes.ts (#644 round eight, spine-remainder spec §2 / R8-1): server wire
 *                         types reach the browser through that one facade. Conservative: a mixed `import { a, type B }`
 *                         counts as a value edge (see `visit` above), so it is a browser-value-import, never this.
 *
 * And one cap, same ratchet: `webTypeGraph.srcFiles`, how many src/** files the Web program (web/tsconfig.json over
 * web/src) reaches through those type edges. Types vanish from the bundle, but a re-export from a module that drags the
 * whole server (measured: src/flow/views.ts reaches 345 src files) would make the Web typecheck load it; a count above
 * the baseline fails. Lowering it is free; raising it is a --write with the reason in the commit.
 *
 * Same ratchet as cyclic edges: the baseline records today's set, a new one fails, removing one is free.
 */
const webRoot = join(repoRoot, "web");
const webSourceFiles = existsSync(join(webRoot, "src")) ? walk(join(webRoot, "src"), []) : [];
const webConfigPath = join(webRoot, "tsconfig.json");
const webOptions = (() => {
  if (!existsSync(webConfigPath)) return options;
  const config = ts.readConfigFile(webConfigPath, ts.sys.readFile);
  if (config.error) return options;
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, webRoot, undefined, webConfigPath);
  return parsed.errors.length === 0 ? { ...parsed.options, baseUrl: parsed.options.baseUrl ?? repoRoot } : options;
})();
const webCache = ts.createModuleResolutionCache(repoRoot, file => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(), webOptions);
const rel = (file) => relative(repoRoot, file).split(sep).join("/");
const BROWSER_ALLOWED = ["src/shared/", "src/contracts/"];
const CONTRACT_FORBIDDEN = ["src/control/", "src/panel/", "src/scheduler/", "src/service/", "src/flow/"];

/** Value-import closure inside src/ from one entry, so a violation two hops down is still seen. */
function valueReach(start, optionsFor, cache) {
  const seen = new Set();
  const externals = [];
  const stack = [start];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file) || !tracked.has(file)) continue;
    seen.add(file);
    const deps = dependencies(file, optionsFor, cache);
    for (const target of deps.value) {
      if (target.startsWith("external:")) externals.push({ file, module: target.slice("external:".length) });
      else stack.push(target);
    }
  }
  return { seen, externals };
}

const boundaryViolations = new Set();
for (const file of webSourceFiles) {
  const deps = dependencies(file, webOptions, webCache);
  for (const target of deps.value) {
    if (target.startsWith("external:")) {
      const module = target.slice("external:".length);
      // A browser bundle may not reach a Node built-in at all (the shared boundary is where platform-free values live).
      if (module.startsWith("node:")) boundaryViolations.add(`browser-node-reach ${rel(file)} -> ${module}`);
      continue;
    }
    if (!tracked.has(target)) continue;
    if (!BROWSER_ALLOWED.some((prefix) => rel(target).startsWith(prefix))) {
      boundaryViolations.add(`browser-value-import ${rel(file)} -> ${rel(target)}`);
    }
    for (const reached of valueReach(target, options, resolutionCache).externals) {
      if (reached.module.startsWith("node:")) boundaryViolations.add(`browser-node-reach ${rel(file)} -> ${rel(reached.file)} -> ${reached.module}`);
    }
  }
}
const TYPE_FACADE = "web/src/controlTypes.ts";
for (const file of webSourceFiles) {
  if (rel(file) === TYPE_FACADE) continue;
  for (const target of dependencies(file, webOptions, webCache).typeOnly) {
    if (!tracked.has(target) || !rel(target).startsWith("src/")) continue;
    if (!BROWSER_ALLOWED.some((prefix) => rel(target).startsWith(prefix))) boundaryViolations.add(`browser-type-import ${rel(file)} -> ${rel(target)}`);
  }
}
const webProgram = ts.createProgram(webSourceFiles.filter((file) => /\.tsx?$/.test(file)), { ...webOptions, noEmit: true });
current.webTypeGraph = { srcFiles: webProgram.getSourceFiles().filter((source) => rel(source.fileName).startsWith("src/")).length };
for (const file of files) {
  if (!rel(file).startsWith("src/contracts/")) continue;
  for (const target of dependencies(file).value) {
    if (target.startsWith("external:") || !tracked.has(target)) continue;
    if (CONTRACT_FORBIDDEN.some((prefix) => rel(target).startsWith(prefix))) boundaryViolations.add(`contract-back-edge ${rel(file)} -> ${rel(target)}`);
  }
}

// Layer direction (four-repository master design §5.1, round eleven §9.16): a lower layer may not import the layer that
// assembles it. Only *value* edges count — a type-only import vanishes at build time and couples nothing at load, so the
// few shared protocol types are exempt. The baseline records today's violations (they may only shrink): a new
// control→panel or shared→business value edge is red, and an existing one leaving shrinks the set on the next --write.
const LAYER_RULES = [
  // panel above control: control may not reach up into the HTTP/assembly layer.
  { name: "control-imports-panel", from: "src/control/", into: "src/panel/" },
  // The panel assembles concrete kinds. The kernel only consumes the registry supplied to it.
  { name: "flow-kernel-imports-assembly", from: "src/flow/kernelBase.ts", into: "src/flow/kinds/assembly.ts" },
  // shared is a leaf of pure values both sides need; it may not reach into any business layer.
  { name: "shared-not-a-leaf", from: "src/shared/", into: ["src/control/", "src/panel/", "src/scheduler/", "src/service/", "src/flow/", "src/commands/"] },
];
for (const file of files) {
  const from = rel(file);
  for (const { name, from: prefix, into } of LAYER_RULES) {
    if (!from.startsWith(prefix)) continue;
    const targets = Array.isArray(into) ? into : [into];
    for (const target of dependencies(file).value) {
      if (target.startsWith("external:") || !tracked.has(target)) continue;
      const to = rel(target);
      if (targets.some((p) => to.startsWith(p))) boundaryViolations.add(`${name} ${from} -> ${to}`);
    }
  }
}
const sortedBoundaries = [...boundaryViolations].sort();
current.boundaries = sortedBoundaries;

function main() {
  if (process.argv.includes("--write")) {
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    process.stdout.write(`imports baseline written: ${current.cycles} cycles, ${current.filesInCycles} files, ${current.edges.length} cyclic edges\n`);
    return;
  }
  const baseline = existsSync(baselinePath)
    ? JSON.parse(readFileSync(baselinePath, "utf8"))
    : { cycles: 0, filesInCycles: 0, largest: 0, edges: [], boundaries: [] };
  const known = new Set(baseline.edges ?? []);
  const added = sorted.filter((edge) => !known.has(edge));
  const knownBoundaries = new Set(baseline.boundaries ?? []);
  const addedBoundaries = sortedBoundaries.filter((violation) => !knownBoundaries.has(violation));
  const webCap = baseline.webTypeGraph?.srcFiles;
  const webOver = webCap !== undefined && current.webTypeGraph.srcFiles > webCap;
  const report = {
    ok: added.length === 0 && addedBoundaries.length === 0 && !webOver,
    baseline: { cycles: baseline.cycles, filesInCycles: baseline.filesInCycles, largest: baseline.largest, edges: known.size, boundaries: knownBoundaries.size },
    current: { ...current, edges: undefined, boundaryCount: sortedBoundaries.length, edgeCount: sorted.length },
    addedEdges: added,
    addedBoundaries,
  };
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`import cycles: ${current.cycles} (baseline ${baseline.cycles}), ${current.filesInCycles} files (baseline ${baseline.filesInCycles}), largest ${current.largest} (baseline ${baseline.largest}), ${sorted.length} cyclic edges (baseline ${known.size})\n`);
    process.stdout.write(`boundary violations: ${sortedBoundaries.length} (baseline ${knownBoundaries.size})\n`);
    process.stdout.write(`web type graph: ${current.webTypeGraph.srcFiles} src files (cap ${webCap ?? "none"})\n`);
    if (webOver) process.stdout.write(`  WEB TYPE GRAPH OVER CAP: the Web program reaches ${current.webTypeGraph.srcFiles} src files, cap ${webCap}\n`);
    for (const edge of added) process.stdout.write(`  NEW CYCLIC EDGE: ${edge}\n`);
    for (const violation of addedBoundaries) process.stdout.write(`  NEW BOUNDARY VIOLATION: ${violation}\n`);
    if (report.ok) process.stdout.write("ok: no cyclic edge or boundary violation added\n");
    else process.stdout.write("a new cyclic edge or boundary violation is a call to check the boundary; if it belongs, run --write and review the diff\n");
  }
  if (!report.ok) process.exitCode = 1;
}

main();