// #644 round eight spine spec: EXPERIMENT ONLY, run in a `git clone --local` copy. Replaces the named type declarations in
// web/src/controlTypes.ts with `import("…").Name` re-exports, so `tsc -p web/tsconfig.json` shows what a move would break.
// Usage: node docs/research/2026-12-09-control-types-replace.cjs "$PWD" '{"Name":"src/path.ts#ServerName"}'
const path = require("path"), fs = require("fs");
const [root, spec] = [process.argv[2], JSON.parse(process.argv[3])]; // spec: {Name: "src/path.ts#ServerName"}
const ts = require(path.join(root, "node_modules/typescript"));
const file = path.join(root, "web/src/controlTypes.ts");
let text = fs.readFileSync(file, "utf8");
const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
const edits = [];
for (const st of sf.statements) {
  if ((ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) && spec[st.name.text]) {
    const [mod, name] = spec[st.name.text].split("#");
    const rel = "../../" + mod.replace(/\.ts$/, ".js");
    edits.push([st.getFullStart(), st.getEnd(), `\nexport type ${st.name.text} = import("${rel}").${name};`]);
  }
}
edits.sort((a, b) => b[0] - a[0]);
for (const [s, e, r] of edits) text = text.slice(0, s) + r + text.slice(e);
fs.writeFileSync(file, text);
console.log("replaced", edits.length);
