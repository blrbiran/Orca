// #644 round eight R8-3/R8-4 (spec 2026-12-09-spine-remainder-design.md §3): one batch of web/src/controlTypes.ts
// declarations becomes type-only re-exports of the server's own wire types, and the frozen oracle grows by generation.
//
//   node docs/research/2026-12-09-r8-3-move.cjs '{"WebName":"src/path.ts#ServerName", ...}'
//
// For each name: the declaration (with its leading comments) leaves controlTypes.ts; the name joins the
// `import type {…} from "<module>"; export type {…};` pair for its module (created when absent; `Server as Web` when the
// names differ); tests/panel/controlTypesFrozen.typecheck.ts gains Mutual, NoAny, Exact and Json lines for it. An Exact
// line that is red is waived by hand with the reason, as R8-1 did. Run from the repository root.
const path = require("path"), fs = require("fs");
const ts = require(path.resolve("node_modules/typescript"));
const spec = JSON.parse(process.argv[2]);
const file = "web/src/controlTypes.ts";
let text = fs.readFileSync(file, "utf8");

// 1. Remove the declarations.
let sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
const found = new Set();
const cuts = [];
for (const st of sf.statements) {
  if ((ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) && spec[st.name.text]) {
    found.add(st.name.text);
    cuts.push([st.getFullStart(), st.getEnd()]);
  }
}
const missing = Object.keys(spec).filter((n) => !found.has(n));
if (missing.length) throw new Error(`not declared in ${file}: ${missing.join(", ")}`);
for (const [s, e] of cuts.sort((a, b) => b[0] - a[0])) text = text.slice(0, s) + text.slice(e);

// 2. Merge each name into its module's import/export pair.
const byModule = {};
for (const [web, where] of Object.entries(spec)) {
  const [mod, server] = where.split("#");
  (byModule["../../" + mod.replace(/\.tsx?$/, ".js")] ??= []).push(server === web ? web : `${server} as ${web}`);
}
const sortKey = (s) => s.split(" as ").pop().toLowerCase();
const fmt = (names) => {
  const one = `{ ${names.join(", ")} }`;
  if (one.length <= 100) return one;
  const lines = [];
  let line = " ";
  for (const n of names) { if ((line + " " + n + ",").length > 118) { lines.push(line); line = " "; } line += " " + n + ","; }
  lines.push(line);
  return `{\n${lines.join("\n")}\n}`;
};
for (const [rel, names] of Object.entries(byModule)) {
  sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const imp = sf.statements.find((st) => ts.isImportDeclaration(st) && st.importClause?.isTypeOnly && st.moduleSpecifier.text === rel);
  if (imp) {
    const exp = sf.statements[sf.statements.indexOf(imp) + 1];
    if (!exp || !ts.isExportDeclaration(exp) || exp.moduleSpecifier) throw new Error(`no export pair after the import of ${rel}`);
    const old = imp.importClause.namedBindings.elements.map((e) => e.propertyName ? `${e.propertyName.text} as ${e.name.text}` : e.name.text);
    const all = [...new Set([...old, ...names])].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const local = all.map((n) => n.split(" as ").pop());
    const repl = `import type ${fmt(all)} from "${rel}";\nexport type ${fmt(local)};`;
    text = text.slice(0, imp.getStart()) + repl + text.slice(exp.getEnd());
  } else {
    const all = [...names].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const local = all.map((n) => n.split(" as ").pop());
    const lastImportPair = [...sf.statements].filter((st) => ts.isExportDeclaration(st) && !st.moduleSpecifier && st.isTypeOnly).pop();
    const at = lastImportPair.getEnd();
    text = text.slice(0, at) + `\nimport type ${fmt(all)} from "${rel}";\nexport type ${fmt(local)};` + text.slice(at);
  }
}
fs.writeFileSync(file, text);

// 3. The oracle grows by generation.
const oracle = "tests/panel/controlTypesFrozen.typecheck.ts";
let o = fs.readFileSync(oracle, "utf8");
if (!o.includes("type Json<")) {
  const anchor = "type NoAny<T> = [AnyFree<T>] extends [true] ? true : false;\n";
  if (!o.includes(anchor)) throw new Error("oracle anchor missing");
  o = o.replace(anchor, anchor + [
    "// R8-3 (spec §3, review finding 9): a re-exported wire type may hold nothing JSON cannot carry.",
    "type JsonFree<T, D extends unknown[] = []> = D[\"length\"] extends 10 ? true : IsAny<T> extends true ? true",
    "  : T extends bigint | Date | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown> | ((...args: never[]) => unknown) ? false",
    "  : T extends readonly (infer U)[] ? JsonFree<U, [...D, 0]>",
    "  : T extends object ? (false extends { [K in keyof T]-?: JsonFree<T[K], [...D, 0]> }[keyof T] ? false : true) : true;",
    "type Json<T> = [JsonFree<T>] extends [true] ? true : false;",
    "",
  ].join("\n"));
}
const lines = [];
for (const web of Object.keys(spec)) {
  lines.push(`export const ${web}_mutual: Mutual<F.${web}, W.${web}> = true;`);
  lines.push(`export const ${web}_noAny: NoAny<W.${web}> = true;`);
  lines.push(`export const ${web}_exact: Exact<F.${web}, W.${web}> = true;`);
  lines.push(`export const ${web}_json: Json<W.${web}> = true;`);
}
fs.writeFileSync(oracle, o.replace(/\n*$/, "\n") + lines.join("\n") + "\n");
console.log(`moved ${Object.keys(spec).length}: ${Object.keys(spec).join(", ")}`);
