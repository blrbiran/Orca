// Disposable #644 qualification preload. Log only counts, argv method, bytes and elapsed time from the exact peer.
// No launch arguments, run identity, output content, stdin, environment or credentials are recorded.
const { appendFileSync, realpathSync } = require('node:fs');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { isAbsolute } = require('node:path');
const original = cp.execFile;
const trace = process.env.R13_CONTROL_TRACE;
const pinned = process.env.ORCA_CCLOOP_BIN;
if (!isAbsolute(trace ?? '') || !isAbsolute(pinned ?? '') || realpathSync(pinned) !== pinned) {
  throw new Error('control trace needs a private absolute trace path and a canonical ccloop build path');
}
const most = /^(accept|inspect|collect|read-evidence|read-task-result-evidence|task-results|features|capabilities|handoff|models|settle-lost-worker)$/;
cp.execFile = function (file, args, options, callback) {
  if (file !== pinned || args?.[0] !== 'control' || typeof callback !== 'function') {
    return original.apply(this, arguments);
  }
  const start = process.hrtime.bigint();
  const method = most.test(args[1]) ? args[1] : 'other-control';
  return original.call(this, file, args, options, function (error, stdout, stderr) {
    appendFileSync(trace, JSON.stringify({ method, ok: error === null,
      ms: Number(process.hrtime.bigint() - start) / 1e6,
      stdoutBytes: Buffer.byteLength(stdout ?? '') }) + '\n', { mode: 0o600 });
    return callback.call(this, error, stdout, stderr);
  });
};
const custom = require('node:util').promisify.custom;
Object.defineProperty(cp.execFile, custom, Object.getOwnPropertyDescriptor(original, custom));
syncBuiltinESMExports();
