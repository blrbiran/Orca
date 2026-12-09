// Usage: node compare.mjs <before dir> <after dir> [minDropPercent=50]
// Sums spawn counts (by executable) and fsync counts over the files present in both runs. Exit 0 only when every file
// passed in both runs and spawns + fsyncs fell by at least minDropPercent; 1 otherwise (CLAUDE.md Rule 4).
import fs from 'node:fs';
import path from 'node:path';
const [before, after, minRaw] = process.argv.slice(2);
const min = Number(minRaw ?? 50);
const read = (dir) => {
  const m = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
    const by = {};
    for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean)) { const { k, ms } = JSON.parse(l); by[k] ??= { n: 0, ms: 0 }; by[k].n++; by[k].ms += ms; }
    m.set(f, by);
  }
  return m;
};
const passed = (dir) => new Set(fs.readFileSync(path.join(dir, 'run.log'), 'utf8').split('\n').filter((l) => /exit=0/.test(l)).map((l) => l.split(' ')[0].replaceAll('/', '_') + '.jsonl'));
const B = read(before), A = read(after), pb = passed(before), pa = passed(after);
const files = [...B.keys()].filter((f) => A.has(f));
const total = (m) => { const t = {}; for (const f of files) for (const [k, v] of Object.entries(m.get(f))) { t[k] ??= { n: 0, ms: 0 }; t[k].n += v.n; t[k].ms += v.ms; } return t; };
const tb = total(B), ta = total(A);
const keys = [...new Set([...Object.keys(tb), ...Object.keys(ta)])].sort((x, y) => (tb[y]?.n ?? 0) - (tb[x]?.n ?? 0));
console.log(`files compared: ${files.length}`);
console.log('what'.padEnd(14), 'before n', 'after n', ' before ms', ' after ms');
for (const k of keys) console.log(k.padEnd(14), String(tb[k]?.n ?? 0).padStart(8), String(ta[k]?.n ?? 0).padStart(7), (tb[k]?.ms ?? 0).toFixed(0).padStart(10), (ta[k]?.ms ?? 0).toFixed(0).padStart(9));
const sum = (t) => Object.values(t).reduce((a, v) => a + v.n, 0);
const drop = 100 * (1 - sum(ta) / Math.max(1, sum(tb)));
const failing = files.filter((f) => !pb.has(f) || !pa.has(f));
console.log(`spawns+fsyncs: ${sum(tb)} -> ${sum(ta)} (${drop.toFixed(1)}% fewer); files not green in both runs: ${failing.length ? failing.join(', ') : 'none'}`);
process.exit(drop >= min && failing.length === 0 ? 0 : 1);
