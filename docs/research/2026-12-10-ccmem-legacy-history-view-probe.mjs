// Private #644/#656 qualification; not a migration. Run with two exact ccmem checkouts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [oldArg, currentArg] = process.argv.slice(2);
assert.ok(oldArg && currentArg, 'usage: node <this script> <legacy ccmem clone> <current ccmem checkout>');
const legacy = realpathSync(oldArg);
const current = realpathSync(currentArg);
const tmp = realpathSync(tmpdir());
const positiveProbe = new URL('./2026-12-05-ccmem-legacy-history-probe.mjs', import.meta.url);
// The existing probe creates its own synthetic data root, disables embedding, and selects fake/unused launchd paths.
const positive = spawnSync(process.execPath, ['--no-warnings', positiveProbe.pathname, legacy, current], {
  encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: tmp }, timeout: 30000,
});
assert.equal(positive.status, 0, positive.stderr);
const { root: rawRoot, legacyHistoryRows, ownerEpochUnchanged } = JSON.parse(positive.stdout);
const root = realpathSync(rawRoot);
assert.equal(dirname(root), tmp);
assert.ok(root.startsWith(join(tmp, 'ccmem-656-mixed-')));
assert.equal(legacyHistoryRows, 1);
assert.equal(ownerEpochUnchanged, true);
const data = join(root, 'store');
const env = {
  HOME: join(root, 'home'), PATH: process.env.PATH, TMPDIR: root, CCMEM_CONFIG_PATH: join(data, 'config.json'),
  CCMEM_DATA_ROOT: data, CCMEM_TEST_MODE: '1', CCMEM_LAUNCHAGENT_DIR: join(root, 'unused-agents'),
  CCMEM_LAUNCHCTL_BIN: join(root, 'unused-launchctl'),
};
const a = new DatabaseSync(join(data, 'global.db'));
const b = new DatabaseSync(join(data, 'global.db'));
const tables = ['context_write_log', 'context_snapshots'];
const read = db => tables.map(name => db.prepare(`SELECT * FROM ${name}`).all());
try {
  const original = read(a);
  assert.deepEqual(original.map(rows => rows.length), [1, 1]);
  const deletes = tables.map(name => a.prepare(`DELETE FROM ${name}`));
  a.exec('BEGIN IMMEDIATE');
  assert.throws(() => b.exec('BEGIN IMMEDIATE'), /locked/);
  a.exec('ROLLBACK');
  b.exec(`BEGIN IMMEDIATE;
    ALTER TABLE context_write_log RENAME TO history_v2_log;
    ALTER TABLE context_snapshots RENAME TO history_v2_snapshots;
    CREATE VIEW context_write_log AS SELECT * FROM history_v2_log;
    CREATE VIEW context_snapshots AS SELECT * FROM history_v2_snapshots;
    COMMIT;`);
  for (const statement of deletes) assert.throws(() => statement.run(), /may not be modified|cannot modify/);
  const fixture = { session_id: '8c73e5d0-bac8-4d57-8cf0-a4ee3203a2a7', cwd: join(root, 'project') };
  const hook = () => spawnSync(process.execPath, ['--no-warnings', join(legacy, 'scripts/hook.mjs'), 'session-start'], {
    cwd: fixture.cwd, env, input: JSON.stringify(fixture), encoding: 'utf8', timeout: 10000,
  });
  const fenced = hook();
  assert.equal(fenced.status, 0, fenced.stderr);
  assert.match(JSON.parse(fenced.stdout).hookSpecificOutput.additionalContext, /ccmem context/);
  assert.match(fenced.stderr, /context history write failed.*view/);
  assert.deepEqual(read(b), original);
  b.exec(`BEGIN IMMEDIATE;
    DROP VIEW context_write_log;
    DROP VIEW context_snapshots;
    ALTER TABLE history_v2_log RENAME TO context_write_log;
    ALTER TABLE history_v2_snapshots RENAME TO context_snapshots;
    COMMIT;`);
  const restored = hook();
  assert.equal(restored.status, 0, restored.stderr);
  assert.doesNotMatch(restored.stderr, /context history write failed/);
  assert.deepEqual(read(b).map(rows => rows.length), [2, 1]);
  console.log(JSON.stringify({
    node: process.version, fixture: root, legacyHistoryRows, heldWriteRefusedFence: true,
    oldPreparedDeletesRefused: deletes.length, legacyInjectionSurvivesFence: true,
    fencedHistoryUnchanged: true, restoredHistoryRows: 2,
  }));
} finally {
  b.close();
  a.close();
}
