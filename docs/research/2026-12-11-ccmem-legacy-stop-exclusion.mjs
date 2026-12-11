// #644/#656 ccmem legacy-stop exclusion witness. Runs one arm (`legacy` or `current`) against a private
// store and a mocked signal boundary; the parent runs both arms in separate processes. Only the unsupported
// unmanaged `admin daemon stop` path is exercised: no launchd, no wrapper, no real daemon, no user data.
//
//   node docs/research/2026-12-11-ccmem-legacy-stop-exclusion.mjs <legacy-tree> <current-tree> <private-root>
//
// A is a stale lock row (dead pid). Between stop's read and its ESRCH handling, B acquires the same store.
// Expected: the legacy arm deletes B's lock row (damage); the current arm refuses and leaves B untouched.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const [legacyTree, currentTree, privateRoot] = process.argv.slice(2);
if (!legacyTree || !currentTree || !privateRoot || !path.isAbsolute(privateRoot)) {
  console.error('usage: legacy-tree current-tree <absolute private root>');
  process.exit(64);
}
const real = path.resolve(privateRoot);
const base = path.resolve(process.env.CCMEM_EXCLUSION_BASE ?? real);
const under = (target, root = base) => { const at = path.resolve(target); return at === path.resolve(root) || at.startsWith(`${path.resolve(root)}${path.sep}`); };

if (!process.env.CCMEM_EXCLUSION_ARM) {
  for (const [arm, tree] of [['legacy', legacyTree], ['current', currentTree]]) {
    if (!under(tree) || !under(privateRoot, real)) { console.error('probe root or tree escapes the private base'); process.exit(64); }
    const root = mkdtempSync(path.join(real, `${arm}-`));
    const result = spawnSync(process.execPath, ['--no-warnings', process.argv[1], legacyTree, currentTree, root], {
      env: { ...process.env, CCMEM_EXCLUSION_ARM: arm, CCMEM_EXCLUSION_TREE: tree, CCMEM_EXCLUSION_BASE: real }, encoding: 'utf8', timeout: 60_000,
    });
    process.stdout.write(`${arm}: ${result.stdout.trim()}\n`);
    if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(result.status ?? 1); }
  }
  process.exit(0);
}

const arm = process.env.CCMEM_EXCLUSION_ARM;
const tree = process.env.CCMEM_EXCLUSION_TREE;
const root = path.resolve(privateRoot);
const launchAgents = path.join(root, 'LaunchAgents');
const bin = path.join(root, 'bin');
mkdirSync(launchAgents, { recursive: true, mode: 0o700 });
mkdirSync(bin, { recursive: true, mode: 0o700 });
writeFileSync(path.join(bin, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
writeFileSync(path.join(bin, 'launchctl'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
process.env.CCMEM_DATA_ROOT = root;
process.env.CCMEM_LAUNCHAGENT_DIR = launchAgents;
process.env.CCMEM_LAUNCHCTL_BIN = path.join(bin, 'launchctl');
process.env.CCMEM_TEST_MODE = '1';
process.env.PATH = `${bin}:${process.env.PATH}`;

const { DatabaseSync } = await import('node:sqlite');
const { getDbPath, openDb } = await import(path.join(tree, 'scripts/lib/db.mjs'));
const { cmdAdminDaemon } = await import(path.join(tree, 'scripts/lib/admin/daemon.mjs'));
const db = openDb({ migrate: true });
const successor = new DatabaseSync(getDbPath());
const now = Date.now();
const dead = 2_000_000 + (process.pid % 1000);
db.prepare('DELETE FROM daemon_lock').run();
db.prepare("DELETE FROM config_kv WHERE key = 'daemon_owner_epoch'").run();
db.prepare(`INSERT INTO daemon_lock (id, holder_pid, hostname, acquired_at, heartbeat_at, alive)
            VALUES (1, ?, ?, ?, ?, 1)`).run(dead, os.hostname(), now - 5_000, now - 100);
let tookOver = null;
const kill = process.kill;
process.kill = (pid, signal) => {
  if (pid !== dead) return kill(pid, signal);
  if (signal === 0) {
    successor.prepare(`UPDATE daemon_lock SET holder_pid=?, hostname=?, acquired_at=?, heartbeat_at=?, alive=1 WHERE id=1`)
      .run(process.pid, os.hostname(), now, now);
    const kvColumns = db.prepare('PRAGMA table_info(config_kv)').all().map((row) => String(row.name));
    const kvTime = kvColumns.includes('set_at') ? 'set_at' : 'updated_at';
    successor.prepare(`INSERT OR REPLACE INTO config_kv (key, value, ${kvTime}) VALUES ('daemon_owner_epoch', 'epoch-b', ?)`).run(now);
    tookOver = {
      lock: successor.prepare('SELECT * FROM daemon_lock WHERE id = 1').get(),
      epoch: successor.prepare("SELECT value FROM config_kv WHERE key = 'daemon_owner_epoch'").get(),
    };
    throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
  }
  if (signal !== 'SIGTERM') throw Object.assign(new Error('unexpected signal'), { code: 'EINVAL' });
  throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
};
let result;
try { result = await cmdAdminDaemon(db, { verb: 'stop' }); } finally { process.kill = kill; }
const after = {
  lock: successor.prepare('SELECT * FROM daemon_lock WHERE id = 1').get(),
  epoch: successor.prepare("SELECT value FROM config_kv WHERE key = 'daemon_owner_epoch'").get(),
};
successor.close();
db.close();
if (tookOver === null) { console.error('fixture: the successor never acquired'); process.exit(2); }
const lockSurvived = after.lock !== undefined && after.lock.holder_pid === process.pid;
const epochSurvived = after.epoch?.value === 'epoch-b';
console.log(JSON.stringify({ arm, status: result.status, lockSurvived, epochSurvived, afterLock: after.lock ?? null }));
if (arm === 'legacy') {
  if (lockSurvived || !epochSurvived) process.exit(1);
} else if (!lockSurvived || !epochSurvived || result.status !== 'refused') process.exit(1);