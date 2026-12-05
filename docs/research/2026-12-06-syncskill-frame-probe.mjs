// #659 throwaway local spool/frame experiment. No real SSH, credentials, receiver or configured files.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'ss-batch-frame-'));
const normal = join(root, 'normal'), login = join(root, 'login');
mkdirSync(normal, { mode: 0o700 }); mkdirSync(login, { mode: 0o700 });
const quote = s => `'${s.replaceAll("'", "'\\''")}'`;
const shell = '#!/bin/sh\n';
const tool = (path, source) => writeFileSync(path, shell + source + '\n', { mode: 0o700 });
const digest = 'af'.repeat(16);
tool(join(normal, 'node'), `if [ "$1" = --version ]; then printf 'v22.1.0\\n'; else exec ${quote(process.execPath)} "$@"; fi`);
tool(join(login, 'node'), "printf 'v19.1.0\\n'");
tool(join(normal, 'md5sum'), `printf '%s  %s\\n' ${digest} "$1"`);
// Fixture login shell switches PATH observably; the local fake does not read a real profile.
tool(join(normal, 'sh'), `if [ "$1" = -lc ]; then export PATH=${quote(`${login}:/usr/bin:/bin`)}; exec /bin/sh -c "$2"; fi\nexec /bin/sh "$@"`);
const env = { HOME: root, PATH: `${normal}:/usr/bin:/bin` };
const manifest = join(root, "manifest q' file.json");
const bound = 1024;
const helper = String.raw`
const { spawnSync } = require('node:child_process');
function get(file, args, maxBuffer) {
  const r = spawnSync(file, args, { maxBuffer, timeout: 2000 });
  if (r.error || r.status !== 0 || r.stdout.length > maxBuffer) throw Error('probe incomplete');
  return r.stdout;
}
try {
  const version = get('node',['--version'],128).toString('utf8').trim();
  const [digest] = get('md5sum',[process.argv[1]],256).toString('utf8').trim().split(/\s+/);
  const manifest = get('sh',['-lc',process.argv[2]],1024);
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version) || !/^[a-f0-9]{32}$/.test(digest)) throw Error('probe metadata');
  process.stdout.write(Buffer.concat([Buffer.from(version+'\0'+digest+'\t'+manifest.length+'\0'),manifest]));
} catch { process.exitCode = 3; }`;
const run = (file, args) => spawnSync(file, args, { env, maxBuffer: 2048, timeout: 4000, cwd: root });
const command = `if [ -f ${quote(manifest)} ]; then cat ${quote(manifest)}; else printf __SYNCSKILL_NO_MANIFEST__; fi`;
const batch = manifestRead => run('/bin/sh', ['-c', `node -e ${quote(helper)} -- ${quote(manifest)} ${quote(manifestRead)}`]);
function decode(stdout) {
  const first = stdout.indexOf(0), sep = stdout.indexOf(0, first + 1);
  if (first < 1 || first > 32 || sep < 0 || sep - first > 40) throw Error('frame metadata bounds');
  const version = stdout.subarray(0, first).toString('utf8');
  const fields = /^([a-f0-9]{32})\t(0|[1-9][0-9]{0,3})$/.exec(stdout.subarray(first + 1, sep).toString('utf8'));
  const bytes = stdout.subarray(sep + 1);
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version) || !fields || Number(fields[2]) !== bytes.length || bytes.length > bound) throw Error('frame invalid');
  return { version, digest: fields[1], bytes };
}
assert.equal(run('sh', ['-lc', 'node --version']).stdout.toString().trim(), 'v19.1.0');
assert.equal(run('node', ['--version']).stdout.toString().trim(), 'v22.1.0');
assert.deepEqual(decode(batch(command).stdout).bytes, run('sh', ['-lc', command]).stdout);
const special = Buffer.from('{"version":1,"name":"空格 tab\\t\\u0000"}\n');
writeFileSync(manifest, special, { mode: 0o600 });
const complete = batch(command);
assert.equal(complete.status, 0);
const decoded = decode(complete.stdout);
assert.deepEqual(decoded, { version: 'v22.1.0', digest, bytes: special });
assert.deepEqual(decoded.bytes, run('sh', ['-lc', command]).stdout);
assert.throws(() => decode(complete.stdout.subarray(0,-1)));
assert.throws(() => decode(Buffer.concat([complete.stdout, Buffer.of(1)])));
assert.throws(() => decode(Buffer.concat([Buffer.from('noise\n'), complete.stdout])));
const failed = batch('printf valid-prefix; exit 2');
assert.equal(failed.status, 3); assert.equal(failed.stdout.length, 0);
writeFileSync(manifest, Buffer.alloc(bound + 1, 65));
const oversized = batch(command);
assert.equal(oversized.status, 3); assert.equal(oversized.stdout.length, 0);
console.log(JSON.stringify({ runtime: process.version, normalVersion: decoded.version, loginVersion: 'v19.1.0', cap: bound,
  evidence: ['non-login selection', 'absent parity', 'multibyte and quoted path parity', 'truncated/extra/noisy refusals', 'no frame on read failure or overflow'],
  notVerified: ['real SyncSkill SSH invocation count', 'existing diagnostics fallback', 'platform shell matrix', 'RTT and startup tradeoff'] }));
