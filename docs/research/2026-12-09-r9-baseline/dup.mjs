// Duplicate-block census: normalized non-trivial lines, windows of W lines hashed;
// a line counts as duplicated if any window covering it occurs at >=2 places.
// Usage: node dup.mjs <repoRoot> <fileList> [W=8]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const [root, list, Wraw] = process.argv.slice(2);
const W = Number(Wraw ?? 8);
const files = fs.readFileSync(list, 'utf8').split('\n').filter(Boolean);
const norm = (s) => s.replace(/\/\/.*$/, '').replace(/\s+/g, ' ').trim();
const trivial = (s) => s.length < 4 || /^[{}()\[\];,]*$/.test(s) || /^(import|export \{|\} from|\*|\/\*)/.test(s);
const occ = new Map();
const perFile = [];
for (const f of files) {
  let txt; try { txt = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
  const lines = txt.split('\n').map(norm).map((s, i) => [s, i]).filter(([s]) => !trivial(s));
  perFile.push([f, lines]);
  for (let i = 0; i + W <= lines.length; i++) {
    const h = crypto.createHash('sha1').update(lines.slice(i, i + W).map((x) => x[0]).join('\n')).digest('hex');
    let a = occ.get(h); if (!a) occ.set(h, (a = [])); a.push([f, i]);
  }
}
let total = 0, dup = 0; const byFile = new Map(); const pairs = new Map();
for (const [f, lines] of perFile) {
  const mark = new Uint8Array(lines.length);
  for (let i = 0; i + W <= lines.length; i++) {
    const h = crypto.createHash('sha1').update(lines.slice(i, i + W).map((x) => x[0]).join('\n')).digest('hex');
    const a = occ.get(h);
    if (a.length > 1) {
      for (let k = i; k < i + W; k++) mark[k] = 1;
      for (const [g] of a) if (g !== f) { const key = [f, g].sort().join(' <> '); pairs.set(key, (pairs.get(key) ?? 0) + 1); }
    }
  }
  const d = mark.reduce((x, y) => x + y, 0);
  total += lines.length; dup += d; if (d) byFile.set(f, [d, lines.length]);
}
console.log(`W=${W} files=${perFile.length} nontrivial=${total} duplicated=${dup} (${(100 * dup / total).toFixed(1)}%)`);
console.log('top files:');
for (const [f, [d, n]] of [...byFile].sort((a, b) => b[1][0] - a[1][0]).slice(0, 15)) console.log(`  ${d}/${n} ${f}`);
console.log('top pairs (windows):');
for (const [k, n] of [...pairs].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${n} ${k}`);
