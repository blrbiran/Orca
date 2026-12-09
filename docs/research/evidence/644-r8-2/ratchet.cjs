// R8-2 ratchet: import declarations under tests/ that take a name driverCore.ts declares from executionDriver.js.
const ts = require(require.resolve("typescript", { paths: [process.cwd()] }));
const fs = require("fs"), path = require("path");
const core = ts.createSourceFile("c.ts", fs.readFileSync("src/control/driverCore.ts", "utf8"), ts.ScriptTarget.Latest, true);
const moved = new Set();
for (const s of core.statements) if (s.name && s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) moved.add(s.name.text);
for (const s of core.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) moved.add(d.name.text);
const files = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p); } })(process.argv[2] || "tests");
let decls = 0, names = 0; const hit = new Set();
for (const f of files) {
  const sf = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true);
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !/executionDriver\.js$/.test(s.moduleSpecifier.text)) continue;
    const b = s.importClause?.namedBindings; if (!b || !ts.isNamedImports(b)) continue;
    const n = b.elements.filter(e => moved.has((e.propertyName ?? e.name).text)).length;
    if (n > 0) { decls++; names += n; hit.add(f); }
  }
}
console.log(`moved names: ${moved.size} (${[...moved].sort().join(", ")})`);
console.log(`test import declarations of moved names from executionDriver.js: ${decls} in ${hit.size} files, ${names} names`);
