// #644 R8-5 (g): every import declaration under the given dirs that takes a driverCore.ts name from executionDriver.js
// takes it from driverCore.js instead; names executionDriver.ts itself declares stay. Run from the repository root.
const ts = require(require.resolve("typescript", { paths: [process.cwd()] }));
const fs = require("fs"), path = require("path");
const core = ts.createSourceFile("c.ts", fs.readFileSync("src/control/driverCore.ts", "utf8"), ts.ScriptTarget.Latest, true);
const moved = new Set();
for (const s of core.statements) if (s.name && s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) moved.add(s.name.text);
for (const s of core.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) moved.add(d.name.text);
const files = [];
for (const root of process.argv.slice(2)) (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } })(root);
let changedFiles = 0, decls = 0;
for (const f of files) {
  let text = fs.readFileSync(f, "utf8");
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  const edits = [];
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !/executionDriver\.js$/.test(s.moduleSpecifier.text)) continue;
    const b = s.importClause?.namedBindings; if (!b || !ts.isNamedImports(b)) continue;
    const take = b.elements.filter(e => moved.has((e.propertyName ?? e.name).text));
    if (take.length === 0) continue;
    if (s.importClause.name) throw new Error(`${f}: default import beside moved names`);
    const keep = b.elements.filter(e => !take.includes(e));
    const typeOnly = s.importClause.isTypeOnly ? "type " : "";
    const spec = s.moduleSpecifier.text.replace(/executionDriver\.js$/, "driverCore.js");
    const q = s.moduleSpecifier.getText()[0];
    const names = (els) => els.map(e => e.getText()).join(", ");
    let repl = "";
    if (keep.length) repl += `import ${typeOnly}{ ${names(keep)} } from ${q}${s.moduleSpecifier.text}${q};\n`;
    repl += `import ${typeOnly}{ ${names(take)} } from ${q}${spec}${q};`;
    edits.push([s.getStart(), s.getEnd(), repl]);
    decls++;
  }
  if (!edits.length) continue;
  for (const [a, e, r] of edits.sort((x, y) => y[0] - x[0])) text = text.slice(0, a) + r + text.slice(e);
  fs.writeFileSync(f, text); changedFiles++;
}
console.log(`rewrote ${decls} import declarations in ${changedFiles} files`);
