import fs from 'node:fs'; import path from 'node:path';
const [root, target] = process.argv.slice(2);
const agg = new Map(); const cmdAgg = new Map();
for (const d of fs.readdirSync(root)) { const dir = path.join(root, d); if (!fs.statSync(dir).isDirectory()) continue;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.cpuprofile'))) {
    const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const byId = new Map(p.nodes.map(n => [n.id, n])); const parent = new Map();
    for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
    for (let i = 0; i < p.samples.length; i++) { const n = byId.get(p.samples[i]); if (n.callFrame.functionName !== target) continue; const t = (p.timeDeltas[i] ?? 0) / 1000;
      let cur = parent.get(n.id); const chain = [];
      while (cur !== undefined && chain.length < 3) { const cf = byId.get(cur).callFrame; if (/\/Orca\/(src|tests)\//.test(cf.url)) chain.push(`${cf.functionName || '(anon)'}@${cf.url.replace(/.*\/Orca\//, '')}:${cf.lineNumber + 1}`); cur = parent.get(cur); }
      const k = chain.join(' <- ') || '(no orca frame)'; agg.set(k, (agg.get(k) ?? 0) + t); } } }
const tot = [...agg.values()].reduce((a, b) => a + b, 0); console.log(target, 'total ms', tot.toFixed(0));
for (const [k, v] of [...agg].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(v.toFixed(0).padStart(7), k);
