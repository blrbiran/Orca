// #644 round eight spine spec: an ESTIMATE of the import-cycle gate after every inbound cyclic edge into one file is gone
// (what moving that file's shared primitives into a leaf would do if the leaf added no cyclic edge of its own).
// Usage: node docs/research/2026-12-09-cycle-estimate.cjs <file> [<importer kept>...]   (reads imports-baseline.json)
// Importers named after <file> keep their edge (they import behaviour, not a primitive a leaf could hold).
// The real number is whatever `node scripts/check-imports.mjs` prints after the move.
const path = require("path");
const b = require(path.resolve("imports-baseline.json"));
const [D, ...kept] = process.argv.slice(2);
const edges = b.edges.map((x) => x.split(" -> ")).filter(([from, to]) => to !== D || kept.includes(from));
const g = {};
for (const [a, c] of edges) { (g[a] = g[a] || []).push(c); g[c] = g[c] || []; }
let idx = 0; const st = [], on = {}, ix = {}, lo = {}, out = [];
function sc(v) {
  ix[v] = lo[v] = idx++; st.push(v); on[v] = 1;
  for (const w of g[v]) { if (ix[w] === undefined) { sc(w); lo[v] = Math.min(lo[v], lo[w]); } else if (on[w]) lo[v] = Math.min(lo[v], ix[w]); }
  if (lo[v] === ix[v]) { const c = []; let w; do { w = st.pop(); on[w] = 0; c.push(w); } while (w !== v); if (c.length > 1) out.push(c); }
}
for (const v in g) if (ix[v] === undefined) sc(v);
const cyclic = edges.filter(([a, c]) => out.some((k) => k.includes(a) && k.includes(c))).length;
console.log(`baseline: cycles ${b.cycles}, files ${b.filesInCycles}, largest ${b.largest}, cyclic edges ${b.edges.length}`);
console.log(`estimate: cycles ${out.length}, files ${out.reduce((s, c) => s + c.length, 0)}, largest ${Math.max(...out.map((c) => c.length))}, cyclic edges ${cyclic}`);
