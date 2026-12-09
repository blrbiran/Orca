// Preload (NODE_OPTIONS=--import): append one JSON line per child-process spawn and per fsync to $SPAWNPROBE_OUT.
// Deterministic counts (review finding 13 of master spec §9.14): what a file asks the OS for, independent of load.
// Lines: {"pid":..,"k":"<executable basename>"|"fsync","ms":..}. Writes nothing else; never records environment values.
// Written per event, not at exit: vitest kills its workers, so an exit handler never runs there.
// Every wrapper keeps the original's util.promisify.custom: `promisify(execFile)` must still resolve {stdout, stderr}
// (a probe without it turned stdout into undefined in the criteria that promisify; the same trap the test-dedup child
// probe hit in round eight).
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
const keepCustom = (wrapper, orig) => { if (orig[promisify.custom]) Object.defineProperty(wrapper, promisify.custom, { value: orig[promisify.custom] }); return wrapper; };
const out = process.env.SPAWNPROBE_OUT;
const add = (k, ms) => { if (out) fs.appendFileSync(out, JSON.stringify({ pid: process.pid, k: String(k).split('/').pop(), ms }) + '\n'); };
const first = (cmd) => String(cmd).trim().split(/\s+/)[0];
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
  const orig = cp[name];
  cp[name] = keepCustom(function (cmd, ...rest) { const t = performance.now(); try { return orig.call(this, cmd, ...rest); } finally { add(name === 'execSync' ? first(cmd) : cmd, performance.now() - t); } }, orig);
}
for (const name of ['spawn', 'execFile']) {
  const orig = cp[name];
  cp[name] = keepCustom(function (cmd, ...rest) { const t = performance.now(); const c = orig.call(this, cmd, ...rest); c.once('close', () => add(cmd, performance.now() - t)); return c; }, orig);
}
const origExec = cp.exec;
cp.exec = keepCustom(function (cmd, ...rest) { const t = performance.now(); const c = origExec.call(this, cmd, ...rest); c.once('close', () => add(first(cmd), performance.now() - t)); return c; }, origExec);
const origFsync = fs.fsyncSync;
fs.fsyncSync = function (fd) { const t = performance.now(); try { return origFsync.call(this, fd); } finally { add('fsync', performance.now() - t); } };
syncBuiltinESMExports();
