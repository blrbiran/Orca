// Execute two retained receiver files against one synthetic root. This does not exercise SSH deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const [aPath, bPath] = process.argv.slice(2);
assert.ok(aPath && bPath, 'usage: node <this script> <retained receiver A> <retained receiver B>');
const a = readFileSync(aPath), b = readFileSync(bPath);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.notEqual(hash(a), hash(b));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'syncskill-644-rollback-')));
const home = join(root, 'home'), live = join(root, 'sync_receiver.mjs');
mkdirSync(home, { mode: 0o700 });
mkdirSync(join(root, 'skills'), { mode: 0o700 });
mkdirSync(join(root, 'skills/example'), { mode: 0o700 });
const skill = join(root, 'skills/example/SKILL.md');
writeFileSync(skill, '# Synthetic rollback witness\n', { mode: 0o600, flag: 'wx' });
const run = (command, input) => spawnSync(process.execPath, [live, command], {
  cwd: root, env: { HOME: home, PATH: process.env.PATH, SYNCSKILL_ROOT: root }, encoding: 'utf8', input, timeout: 10000,
});
const read = command => {
  const result = run(command);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const activate = (name, bytes) => {
  const stage = join(root, `release-${name}.mjs`);
  writeFileSync(stage, bytes, { mode: 0o600, flag: 'wx' });
  renameSync(stage, live);
  assert.equal(hash(readFileSync(live)), hash(bytes));
};
// The scan embeds a manifest whose clock and contents need not match across releases.
const scanFacts = ({ remote_hashes, manifest_version, unreadable }) => ({ remote_hashes, manifest_version, unreadable });
activate('A', a);
const scan = scanFacts(read('scan-skills'));
assert.match(JSON.stringify(scan), /example/);
assert.deepEqual(Object.keys(read('manifest').skills), []);
activate('B', b);
assert.deepEqual(scanFacts(read('scan-skills')), scan);
const write = run('write-manifest', JSON.stringify({ version: 1, skills: { example: { remote_hash: 'b'.repeat(32), local_hash: null, recorded_hash: null } } }));
assert.equal(write.status, 0, write.stderr);
assert.equal(read('manifest').skills.example.remote_hash, 'b'.repeat(32));
const published = readFileSync(join(root, 'manifest.json'));
activate('A-restored', a);
assert.deepEqual(scanFacts(read('scan-skills')), scan);
assert.equal(read('manifest').skills.example.remote_hash, 'b'.repeat(32));
assert.deepEqual(readFileSync(join(root, 'manifest.json')), published);
assert.equal(readFileSync(skill, 'utf8'), '# Synthetic rollback witness\n');
console.log(JSON.stringify({ node: process.version, fixture: root, A: hash(a), B: hash(b), restored: hash(readFileSync(live)), manifestPreserved: true, skillPreserved: true }));
