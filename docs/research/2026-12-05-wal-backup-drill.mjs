// #653 primitive qualification. Use only a fresh synthetic store; this is not a control-store migration test.
// Run: node docs/research/2026-12-05-wal-backup-drill.mjs
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = mkdtempSync(join(tmpdir(), "orca-wal-backup-drill-"));
const live = join(root, "live.sqlite");
const backup = join(root, "snapshot.sqlite");
const bare = join(root, "bare.sqlite");

function inspect(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    return db.prepare("SELECT id FROM receipt ORDER BY id").all().map(row => row.id);
  } finally { db.close(); }
}

const writer = new DatabaseSync(live);
try {
  writer.exec(`PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    PRAGMA foreign_keys=ON;
    CREATE TABLE intent(id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE receipt(id TEXT PRIMARY KEY REFERENCES intent(id)) STRICT;
    INSERT INTO intent VALUES ('before'), ('after');
    PRAGMA wal_checkpoint(TRUNCATE);`);
  assert.equal(writer.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(writer.prepare("PRAGMA synchronous").get().synchronous, 2);
  const holder = new DatabaseSync(live, { readOnly: true });
  try {
    holder.exec("BEGIN");
    assert.equal(holder.prepare("SELECT count(*) AS n FROM receipt").get().n, 0);
    writer.exec("INSERT INTO receipt VALUES ('before');");
    assert.ok(statSync(`${live}-wal`).size > 0);
    // This is the primitive Orca currently uses for its pre-migration copy, not a file copy or a production restore.
    writer.prepare("VACUUM INTO ?").run(backup);
    copyFileSync(live, bare);
    writer.exec("INSERT INTO receipt VALUES ('after');");
    const bareReceipts = inspect(bare);
    const restoredReceipts = inspect(backup);
    const liveReceipts = inspect(live);
    assert.deepEqual(bareReceipts, []);
    assert.deepEqual(restoredReceipts, ["before"]);
    assert.deepEqual(liveReceipts, ["after", "before"]);
    console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, root,
      bareReceipts, restoredReceipts, liveReceipts }));
  } finally { holder.close(); }
} finally { writer.close(); }
