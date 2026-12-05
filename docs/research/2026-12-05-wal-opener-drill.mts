// #653 qualification of the current Orca opener, not a production journal switch.
// Run: TMPDIR=/tmp node --import tsx docs/research/2026-12-05-wal-opener-drill.mts
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openControlStore } from "../../src/control/store.js";

const stateDir = await realpath(await mkdtemp(join(tmpdir(), "orca-wal-opener-")));
const initial = await openControlStore({ stateDir });
initial.close();
const dbPath = join(stateDir, "control.sqlite");
const writer = new DatabaseSync(dbPath);
const reader = new DatabaseSync(dbPath);
const marker = "wal-opener-drill-only";
let refusal: string | undefined;
try {
  writer.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0");
  assert.equal(writer.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
  reader.exec("BEGIN");
  assert.equal(reader.prepare("SELECT value FROM meta WHERE key=?").get(marker), undefined);
  writer.prepare("INSERT INTO meta VALUES (?,?)").run(marker, "committed");
  await assert.rejects(openControlStore({ stateDir }), (error: unknown) => {
    refusal = error instanceof Error ? error.message : String(error);
    return /locked/i.test(refusal);
  });
  assert.equal(writer.prepare("SELECT value FROM meta WHERE key=?").get(marker)?.value, "committed");
} finally {
  reader.close();
  writer.close();
}

// The failed open must release its service lock. After the other connections are closed, the current
// opener can select DELETE and re-open the same data without dropping the last committed marker.
const reopened = await openControlStore({ stateDir });
try {
  assert.equal(reopened.db.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
  assert.equal(reopened.db.prepare("PRAGMA synchronous").get()?.synchronous, 2);
  assert.equal(reopened.db.prepare("SELECT value FROM meta WHERE key=?").get(marker)?.value, "committed");
  assert.equal(reopened.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  console.log(JSON.stringify({ stateDir, node: process.version, platform: process.platform, refusal, quiescent: "DELETE+FULL; marker retained" }));
} finally { reopened.close(); }
