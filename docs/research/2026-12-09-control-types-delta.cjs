// #644 round eight spine spec (2026-12-09): classify every type export of web/src/controlTypes.ts against src/ types.
// Usage: node docs/research/2026-12-09-control-types-delta.cjs "$PWD" > out.json   (TypeScript compiler API; ~12 s)
// Classes: equal-name (same name, mutually assignable), wider-name (server assignable to web only), incompatible-name,
// equal-structural (another server name, mutually assignable; a CANDIDATE, each to be confirmed), none, generic.
// Server types that are any/unknown (e.g. Record<string, any> also matches; see `#Body`) are false positives to drop.
const path = require("path");
const root = process.argv[2];
const ts = require(path.join(root, "node_modules/typescript"));
const fs = require("fs");
function walk(d, out) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (p.endsWith(".ts") && !p.endsWith(".d.ts")) out.push(p); } return out; }
const srcFiles = walk(path.join(root, "src"), []);
const webTypes = path.join(root, "web/src/controlTypes.ts");
const program = ts.createProgram([webTypes, ...srcFiles], { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, noEmit: true });
const checker = program.getTypeChecker();
function exportsOf(file) { const sf = program.getSourceFile(file); const sym = checker.getSymbolAtLocation(sf); return sym ? checker.getExportsOfModule(sym) : []; }
const server = [];
const seen = new Set();
for (const f of srcFiles) for (const s of exportsOf(f)) { const t = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s; if (seen.has(t)) continue; seen.add(t); if (t.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface)) { const d = t.declarations?.[0]; if (d && d.typeParameters?.length) continue; { const ty = checker.getDeclaredTypeOfSymbol(t); if (!(ty.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))) server.push({ name: s.name, file: path.relative(root, f), type: ty }); } } }
const rows = [];
let lines = { total: 0 };
for (const s of exportsOf(webTypes)) {
  if (!(s.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface))) continue;
  const decl = s.declarations[0];
  const n = decl.getText().split("\n").length;
  if (decl.typeParameters?.length) { rows.push({ name: s.name, cls: "generic", n }); continue; }
  const wt = checker.getDeclaredTypeOfSymbol(s);
  const same = server.find(x => x.name === s.name);
  let cls = "none", match = null;
  if (same) { const ab = checker.isTypeAssignableTo(wt, same.type), ba = checker.isTypeAssignableTo(same.type, wt); cls = ab && ba ? "equal-name" : ba ? "wider-name" : ab ? "narrower-name" : "incompatible-name"; match = same.file + "#" + same.name; }
  else {
    for (const x of server) { if (checker.isTypeAssignableTo(wt, x.type) && checker.isTypeAssignableTo(x.type, wt)) { cls = "equal-structural"; match = x.file + "#" + x.name; break; } }
    if (cls === "none") for (const x of server) { if (checker.isTypeAssignableTo(x.type, wt) && x.file === "src/control/webProtocol.ts") { cls = "wider-structural"; match = x.file + "#" + x.name; break; } }
  }
  rows.push({ name: s.name, cls, match, n });
}
const sum = {};
for (const r of rows) { sum[r.cls] = sum[r.cls] ?? { types: 0, lines: 0 }; sum[r.cls].types++; sum[r.cls].lines += r.n; }
console.log(JSON.stringify({ serverTypes: server.length, sum, rows }, null, 1));
