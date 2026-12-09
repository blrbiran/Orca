// Preload: count child-process spawns by executable and their wall time; append one JSON line per process at exit.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const out = process.env.SPAWNPROBE_OUT;
const stats = new Map();
const add = (cmd, ms) => { const k = String(cmd).split('/').pop(); if (out) fs.appendFileSync(out, JSON.stringify({ pid: process.pid, k, ms }) + '\n'); };
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
  const orig = cp[name];
  cp[name] = function (cmd, ...rest) { const t = performance.now(); try { return orig.call(this, cmd, ...rest); } finally { add(name === 'execSync' ? String(cmd).split(' ')[0] : cmd, performance.now() - t); } };
}
for (const name of ['spawn', 'execFile']) {
  const orig = cp[name];
  cp[name] = function (cmd, ...rest) { const t = performance.now(); const c = orig.call(this, cmd, ...rest); c.once('close', () => add(cmd, performance.now() - t)); return c; };
}
const origExec = cp.exec;
cp.exec = function (cmd, ...rest) { const t = performance.now(); const c = origExec.call(this, cmd, ...rest); c.once('close', () => add(String(cmd).split(' ')[0], performance.now() - t)); return c; };
syncBuiltinESMExports();
process.on('exit', () => { if (out && stats.size) fs.appendFileSync(out, JSON.stringify({ pid: process.pid, argv: process.argv.slice(1, 3).join(' ').slice(-80), stats: Object.fromEntries(stats) }) + '\n'); });
