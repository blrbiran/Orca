// Aggregate in-worker CPU profiles: self time by category and by function across all sampled files.
import fs from 'node:fs';
import path from 'node:path';
const root = process.argv[2];
const cat = (fn, url) => {
  if (fn === '(idle)') return 'idle (waiting: timers, child processes, IO)';
  if (fn === 'scryptSync' || fn === 'scrypt') return 'scrypt (password hashing)';
  if (fn === 'spawn' || /child_process/.test(url)) return 'spawn (child processes, sync part)';
  if (fn === 'fsync' || fn === 'fdatasync') return 'fsync';
  if (/vitest|vite\/|module-runner|node:vm/.test(url) || fn === 'Script' || fn === 'compileSourceTextModule') return 'vitest/module loading';
  if (fn === '(garbage collector)') return 'gc';
  if (/sqlite/i.test(url) || /\/control\/store\.ts|migrations/.test(url)) return 'sqlite/store';
  if (/\/Orca\/src\//.test(url)) return 'orca src (other)';
  if (/\/Orca\/tests\//.test(url)) return 'test code';
  return 'other: ' + fn;
};
const C = new Map(), F = new Map(); const perFile = [];
for (const d of fs.readdirSync(root)) {
  const dir = path.join(root, d); if (!fs.statSync(dir).isDirectory()) continue;
  let fileTotal = 0; const fileCat = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.cpuprofile'))) {
    const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const byId = new Map(p.nodes.map((n) => [n.id, n]));
    for (let i = 0; i < p.samples.length; i++) {
      const n = byId.get(p.samples[i]); const t = (p.timeDeltas[i] ?? 0) / 1000; const { functionName: fn, url } = n.callFrame;
      const c = cat(fn, url); C.set(c, (C.get(c) ?? 0) + t); fileCat.set(c, (fileCat.get(c) ?? 0) + t); fileTotal += t;
      const k = `${fn || '(anon)'} ${url.replace(/.*node_modules\//, 'nm/').replace(/.*\/Orca\//, '')}`; F.set(k, (F.get(k) ?? 0) + t);
    }
  }
  perFile.push([d, fileTotal, fileCat]);
}
const tot = [...C.values()].reduce((a, b) => a + b, 0);
console.log(`files ${perFile.length}, profiled ms ${tot.toFixed(0)}`);
for (const [k, v] of [...C].sort((a, b) => b[1] - a[1]).slice(0, 14)) console.log(`${(100 * v / tot).toFixed(1).padStart(5)}% ${v.toFixed(0).padStart(7)} ms  ${k}`);
console.log('--- top functions');
for (const [k, v] of [...F].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`${v.toFixed(0).padStart(7)} ${k}`);
console.log('--- files where scrypt > 20%');
for (const [d, t, fc] of perFile) { const s = fc.get('scrypt (password hashing)') ?? 0; if (s / t > 0.2) console.log(`  ${(100 * s / t).toFixed(0)}% of ${t.toFixed(0)} ms ${d}`); }
console.log('--- files where idle > 50%');
for (const [d, t, fc] of perFile) { const s = fc.get('idle (waiting: timers, child processes, IO)') ?? 0; if (s / t > 0.5) console.log(`  ${(100 * s / t).toFixed(0)}% of ${t.toFixed(0)} ms ${d}`); }
