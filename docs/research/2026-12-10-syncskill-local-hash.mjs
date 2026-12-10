import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const [sourcePath, scratchPath] = process.argv.slice(2);
const source = await realpath(sourcePath);
const scratch = await realpath(scratchPath);
if (!scratch.startsWith('/private/tmp/') && !scratch.startsWith('/tmp/')) throw new Error('expected a disposable scratch root');
const home = await mkdtemp(join(scratch, 'ss-localhash-'));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, 'xdg');
const syncDir = join(home, '.syncskill');
const skills = join(syncDir, 'skills');
const { setSyncDirOverride } = await import(pathToFileURL(join(source, 'src/config/config.ts')).href);
setSyncDirOverride(syncDir);
const { saveServersConfig, writeLocalSkill } = await import(pathToFileURL(join(source, 'tests/helpers/sync-fixtures.ts')).href);
const spied = createRequire(import.meta.url)('node:fs/promises');
const read = spied.readFile;
let reads = 0, bytes = 0;
spied.readFile = async function (file, ...args) {
  const result = await read(file, ...args);
  if (typeof file === 'string' && file.startsWith(`${skills}${sep}`)) {
    reads++;
    bytes += Buffer.byteLength(result);
  }
  return result;
};
syncBuiltinESMExports();
const { pushToServers } = await import(pathToFileURL(join(source, 'src/core/sync_engine.ts')).href);
const names = Array.from({ length: 12 }, (_, i) => `server-${i}`);
await saveServersConfig(home, names);
for (let i = 0; i < 12; i++) {
  const dir = await writeLocalSkill(home, `example-${i}`, '# Synthetic skill\n');
  await mkdir(join(dir, 'references'));
  await writeFile(join(dir, 'references', 'example.txt'), Buffer.alloc(65536, 65 + i));
}
const runtime = { exec() { throw new Error('the probe must never try any command'); } };
for (const count of [1, 4, 12]) {
  reads = bytes = 0;
  const start = performance.now();
  const results = await pushToServers(home, names.slice(0, count), { dryRun: true, runtime, now: '2026-12-10T00:00:00.000Z' });
  const ms = performance.now() - start;
  assert.equal(results.length, count);
  assert.equal(reads, 24 * count);
  assert.equal(bytes, (65536 + Buffer.byteLength('# Synthetic skill\n')) * 12 * count);
  console.log(JSON.stringify({ count, reads, bytes, ms }));
}
