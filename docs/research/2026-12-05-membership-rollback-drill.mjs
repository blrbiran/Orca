// #646 destructive-schema rehearsal on a new, private synthetic store only.
// Run: node docs/research/2026-12-05-membership-rollback-drill.mjs <baseline-dist-directory>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [, , baseline, mode] = process.argv;
assert.ok(baseline && (mode === undefined || mode === "--require-present-parity"), "pass baseline dist directory [--require-present-parity]");
const load = name => import(pathToFileURL(resolve(baseline, "control", `${name}.js`)).href);
const { openControlStore } = await load("store");
const { dryRunArtifactReclaim } = await load("artifactReclaim");
const { writeGroupBody, insertGroupInTransaction } = await load("groupWrites");
const stateDir = await realpath(await mkdtemp(join(tmpdir(), "orca-membership-rollback-")));
const now = Date.UTC(2026, 11, 5);
const old = now - 90 * 86_400_000;
const groupId = "g-retired";
const artifactId = `acceptance-${groupId}`;
const body = JSON.stringify({ groupId, status: "done", archived: { at: old, actor: "human" } });
const updated = JSON.stringify({ ...JSON.parse(body), rollbackDrill: "accepted-after-install" });
const artifactDir = join(stateDir, "artifacts", artifactId);
const bytes = "retired proof\n";
const ref = { artifactId, hash: createHash("sha256").update(bytes).digest("hex") };
const open = () => openControlStore({ stateDir, now: () => now });
async function withStore(fn) {
  const store = await open();
  try { return await fn(store); } finally { store.close(); }
}
const plan = store => {
  const value = dryRunArtifactReclaim({ db: store.db, stateDir, now });
  return { planned: value.planned, skipped: value.skipped };
};
const version = store => store.db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()?.value;
const emit = (arm, result) => console.log(JSON.stringify({ arm, ...result }));
let initialVersion;
const before = await withStore(async store => {
  await mkdir(artifactDir, { recursive: true, mode: 0o700 });
  await writeFile(join(artifactDir, "data"), bytes, { mode: 0o600, flag: "wx" });
  store.transaction(() => {
    insertGroupInTransaction(store, groupId, body, { revision: 1, graphVersion: 1 });
    store.db.prepare("INSERT INTO artifacts(id,hash,body) VALUES (?,?,?)").run(artifactId, ref.hash, JSON.stringify({ path: `artifacts/${artifactId}/data` }));
    store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)")
      .run("run-retired", groupId, "T1", 1, 0, JSON.stringify({ state: "settled", endedAt: old, artifacts: [ref] }));
  });
  initialVersion = version(store);
  const result = plan(store);
  emit("baseline", { ...result, schema: initialVersion, node: process.version, platform: process.platform, sqlite: store.db.prepare("SELECT sqlite_version() AS version").get()?.version });
  assert.deepEqual(result.planned, [{ artifactId, bytes: Buffer.byteLength(bytes) }], "retired ownership alone must allow reclaim of the existing file");
  store.transaction(() => {
    store.db.exec(`CREATE TABLE drill_group_membership(group_key ANY PRIMARY KEY, membership INTEGER NOT NULL) STRICT;
      CREATE TABLE drill_group_membership_dirty(group_key TEXT PRIMARY KEY) STRICT;
      CREATE TRIGGER drill_group_body_dirty AFTER UPDATE OF body ON groups BEGIN
        INSERT INTO drill_group_membership_dirty VALUES (NEW.id) ON CONFLICT DO NOTHING;
      END;`);
    store.db.prepare("INSERT INTO drill_group_membership VALUES (?,1)").run(groupId);
  });
  return result;
});
await withStore(store => {
  assert.equal(version(store), initialVersion);
  writeGroupBody(store, groupId, updated);
  const dirty = store.db.prepare("SELECT group_key FROM drill_group_membership_dirty").all().map(row => row.group_key);
  assert.deepEqual(dirty, [groupId], "canonical previous writer must be captured");
  // Isolate the fact row as the only new holder before testing encoding. No more old writes in this arm.
  store.transaction(() => store.db.exec("DELETE FROM drill_group_membership_dirty"));
  const textKey = plan(store);
  emit("present-text-key", { ...textKey, dirty });
  if (mode === "--require-present-parity") assert.deepEqual(textKey, before, "plain key changes old GC disposition");
  assert.equal(textKey.skipped.find(row => row.artifactId === artifactId)?.reason, "held-by:drill_group_membership");
  store.transaction(() => store.db.prepare("UPDATE drill_group_membership SET group_key=?").run(Buffer.from(groupId)));
  const key = store.db.prepare("SELECT typeof(group_key) AS storage, group_key FROM drill_group_membership").get();
  assert.equal(key?.storage, "blob", "BLOB arm must actually store a BLOB");
  assert.deepEqual(Buffer.from(key.group_key), Buffer.from(groupId), "BLOB arm must store the original key bytes");
  const blobKey = plan(store);
  emit("present-blob-key", { ...blobKey, storage: key.storage });
  assert.equal(blobKey.skipped.find(row => row.artifactId === artifactId)?.reason, "held-by:drill_group_membership");
  store.transaction(() => store.db.exec(`DROP TRIGGER drill_group_body_dirty;
    DROP TABLE drill_group_membership_dirty; DROP TABLE drill_group_membership;`));
});
await withStore(async store => {
  assert.equal(version(store), initialVersion);
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  assert.equal(row?.body, updated, "rollback must retain the authoritative post-install write");
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name GLOB 'drill_group_*'").get()?.n, 0);
  assert.equal(store.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  const removed = plan(store);
  assert.deepEqual(removed, before, "removing only the experimental schema restores old GC parity");
  assert.equal(await readFile(join(artifactDir, "data"), "utf8"), bytes, "rollback must retain the exact artifact bytes");
  emit("removed", { ...removed, retainedWrite: true, retainedArtifact: true, schema: initialVersion });
});
