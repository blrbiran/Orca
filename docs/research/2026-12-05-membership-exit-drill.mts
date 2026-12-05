// #646 rollback rehearsal. Both build roots must contain an already compiled dist/cli.js.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import type { ControlStore } from "../../src/control/store.js";

const [, , rollbackRoot, candidateRoot] = process.argv;
assert.ok(rollbackRoot && candidateRoot, "usage: <compiled rollback root> <compiled candidate root>");
const old = resolve(rollbackRoot, "dist");
const next = resolve(candidateRoot, "dist");
const load = (path: string) => import(pathToFileURL(join(old, path)).href);
const { openControlStore } = await load("control/store.js") as typeof import("../../src/control/store.js");
const { dryRunArtifactsAt } = await load("control/artifactReclaim.js") as typeof import("../../src/control/artifactReclaim.js");
const { createGroup } = await load("control/commands.js") as typeof import("../../src/control/commands.js");
const { createPanelServer, parsePanelArgs } = await load("panel/server.js") as typeof import("../../src/panel/server.js");
const exec = promisify(execFile);
const root = await realpath(await mkdtemp(join(tmpdir(), "omx-")));
const aged = Date.now() - 90 * 86_400_000;
const emit = (arm: string, details: object) => console.log(JSON.stringify({ arm, ...details }));
const query = "group-history?kind=archived&surface=tasks&limit=1";
const digest = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

function authority(store: ControlStore) {
  const tables = store.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'derived_group_membership*' ORDER BY name").all();
  return digest(JSON.stringify(tables.map(({ name }) => [name, store.db.prepare(`SELECT * FROM "${String(name).replaceAll('"', '""')}" ORDER BY rowid`).all()])));
}

async function rehearse(kind: "fresh" | "upgraded") {
  const cwd = join(root, kind);
  const stateDir = join(cwd, "s");
  await mkdir(cwd, { mode: 0o700 });
  const repo = join(cwd, "repo");
  await mkdir(repo, { mode: 0o700 });
  const env = { HOME: cwd, PATH: process.env.PATH, TMPDIR: cwd, ORCA_CONTROL_DIR: join(cwd, "control"), ORCA_CORRECTIONS_DIR: join(cwd, "corrections") };
  const cli = async (dist: string, ...argv: string[]) => {
    try {
      const { stdout } = await exec(process.execPath, [join(dist, "cli.js"), ...argv, "--control-state-dir", stateDir], { cwd, env, timeout: 15_000 });
      return JSON.parse(stdout);
    } catch (error) {
      throw new Error(`${argv.join(" ")}: ${String((error as { stdout?: string }).stdout)} ${String((error as { stderr?: string }).stderr)}`, { cause: error });
    }
  };
  const withOld = async <T,>(fn: (store: ControlStore) => T | Promise<T>, recovery = false) => {
    const store = await openControlStore({ stateDir, recovery });
    try { return await fn(store); } finally { store.close(); }
  };
  const panel = () => createPanelServer(parsePanelArgs(["--by", "rollback-drill", "--repo", `fixture=${repo}`, "--control-state-dir", stateDir], env), env);
  const plan = async () => {
    const { planned, skipped, scan } = await dryRunArtifactsAt(stateDir, {});
    return { planned, skipped, unclassified: scan.unclassified };
  };
  if (kind === "upgraded") await withOld(store => store.transaction(() => store.db.exec(`DROP TABLE acceptance_suite_baselines;
    UPDATE meta SET value='26' WHERE key='schemaVersion'`)));

  await withOld(async store => {
    const insert = store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
    for (const [id, archived] of [["g-retired", true], ["g-history", true], ["g-live", false]] as const) {
      insert.run(id, JSON.stringify({ groupId: id, status: "done", ...(archived ? { archived: { at: aged, actor: "fixture" } } : {}) }));
    }
    for (const id of ["g-retired", "g-live"]) {
      const artifactId = `acceptance-${id}`;
      const directory = join(stateDir, "artifacts", artifactId);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, "data"), id, { mode: 0o600, flag: "wx" });
      store.db.prepare("INSERT INTO artifacts VALUES (?,?,?)").run(artifactId, digest(id), JSON.stringify({ path: `artifacts/${artifactId}/data` }));
    }
  });
  if (kind === "upgraded") assert.ok((await import("node:fs/promises").then(fs => fs.readdir(stateDir))).some(name => name.startsWith("control.sqlite.pre-v26-")));
  const baseline = await plan();
  assert.deepEqual(baseline.planned.map(row => row.artifactId), ["acceptance-g-retired"]);
  assert.ok(baseline.skipped.some(row => row.artifactId === "acceptance-g-live" && row.reason === "group-not-archived"));
  await withOld(store => store.transaction(() => {
    for (const obj of groupMembershipObjects) store.db.exec(obj.sql);
    store.db.exec(`INSERT INTO derived_group_membership VALUES ('g-retired','archived');
      INSERT INTO derived_group_membership_state VALUES (1,1,'g-retired',0);`);
  }));
  const present = await plan();
  assert.equal(present.skipped.find(row => row.artifactId === "acceptance-g-retired")?.reason, "held-by:derived_group_membership");
  const watched = () => withOld(store => ({
    group: store.db.prepare("SELECT revision,body FROM groups WHERE id='g-command'").get(),
    dirty: store.db.prepare("SELECT id FROM derived_group_membership_dirty WHERE id='g-command'").get(),
  }));
  const create = await withOld(store => createGroup(store, {
    groupId: "g-command", projectKey: "fixture", goal: "untouched rollback proof", successConditions: ["passes"], budgetMode: "strict",
    limit: { tokens: 100, activeMs: 100, attempts: 1, sessions: 1 }, reviewReserve: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, deadlineAt: null,
  }, { commandId: "create-after-install", expectedRevision: 0, by: "fixture" }));
  assert.ok(create);
  assert.equal((await watched()).dirty?.id, "g-command", "old create enters the durable dirty set");

  const toggle = async (verb: "archive" | "unarchive", archived: boolean) => {
    const revision = await withOld(store => {
      store.db.exec("DELETE FROM derived_group_membership_dirty WHERE id='g-command'");
      return String(store.db.prepare("SELECT revision FROM groups WHERE id='g-command'").get()?.revision);
    });
    const running = await panel();
    try {
      assert.ok(running.socketPath);
      const answer = await cli(old, "control", "send", `groups/g-command/${verb}`, "--expected-revision", revision, "--command-id", `old-${verb}`, "--payload", "{}");
      assert.equal(answer.status, 200, JSON.stringify(answer));
      const refused = spawnSync(process.execPath, [join(next, "cli.js"), "control", "membership-exit", "--apply", "--control-state-dir", stateDir], { cwd, env, encoding: "utf8", timeout: 5000 });
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /control-writer-active/);
    } finally { await running.close(); }
    const after = await watched();
    assert.equal(after.dirty?.id, "g-command", `old ${verb} enters the durable dirty set`);
    assert.equal(Object.hasOwn(JSON.parse(String(after.group?.body)), "archived"), archived);
  };
  await toggle("archive", true);
  await toggle("unarchive", false);
  await withOld(store => store.transaction(() => {
    store.db.exec(`DELETE FROM derived_group_membership_dirty WHERE id='g-command';
      UPDATE groups SET body=json_set(body,'$.rollbackFixture','raw-update') WHERE id='g-command';
      INSERT INTO groups(id,revision,graph_version,body) VALUES ('g-raw',0,1,'{}');`);
    assert.deepEqual(store.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all().map(row => row.id), ["g-command", "g-raw"]);
  }));

  const interrupted = spawnSync(process.execPath, ["--input-type=module", "-e", `
    const { openControlStore } = await import(process.argv[1]);
    const store = await openControlStore({stateDir:process.argv[2]});
    store.transaction(() => store.db.exec("UPDATE derived_group_membership_state SET after_id='g-live'; INSERT INTO derived_group_membership VALUES ('g-live','open');"));
    store.db.exec("BEGIN IMMEDIATE; UPDATE derived_group_membership_state SET after_id='g-raw'; INSERT INTO derived_group_membership VALUES ('g-raw','open');");
    process.kill(process.pid,'SIGKILL');
  `, pathToFileURL(join(old, "control/store.js")).href, stateDir], { cwd, env, encoding: "utf8", timeout: 15_000 });
  assert.equal(interrupted.signal, "SIGKILL", interrupted.stderr);
  await withOld(store => {
    assert.equal(store.dispatchBlocked, true, "old recovery actually took over the dead owner");
    assert.equal(store.db.prepare("SELECT after_id FROM derived_group_membership_state").get()?.after_id, "g-live");
    assert.equal(store.db.prepare("SELECT membership FROM derived_group_membership WHERE id='g-live'").get()?.membership, "open");
    assert.equal(store.db.prepare("SELECT membership FROM derived_group_membership WHERE id='g-raw'").get(), undefined);
  }, true);

  const running = await panel();
  let first, continuation;
  try {
    assert.ok(running.socketPath);
    first = (await cli(old, "control", "get", query)).body;
    assert.equal(typeof first.nextCursor, "string");
    continuation = `${query}&cursor=${encodeURIComponent(first.nextCursor)}`;
    const sameEpoch = (await cli(old, "control", "get", continuation)).body;
    assert.equal(sameEpoch.resetRequired, false);
    assert.equal(sameEpoch.unreadable.length + sameEpoch.groups.length, 1, "the real old cursor advances before rollback");
  } finally { await running.close(); }
  const beforeExit = await withOld(authority);
  const preview = await cli(next, "control", "membership-exit", "--json");
  assert.deepEqual(preview.body.objects, groupMembershipObjects.map(o => o.name));
  const applied = await cli(next, "control", "membership-exit", "--apply", "--json");
  assert.deepEqual(applied.body, { ...preview.body, dryRun: false });
  await withOld(store => {
    assert.equal(authority(store), beforeExit, "all authority rows, including old command receipts, survive exit");
    assert.equal(store.db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    assert.equal(store.db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name GLOB 'derived_group_membership*'").get()?.n, 0);
  });
  assert.deepEqual(await plan(), baseline);
  for (const id of ["g-retired", "g-live"]) assert.equal(await readFile(join(stateDir, "artifacts", `acceptance-${id}`, "data"), "utf8"), id);
  const reopened = await panel();
  try {
    assert.ok(reopened.socketPath);
    const stale = (await cli(old, "control", "get", continuation)).body;
    assert.notEqual(stale.epoch, first.epoch);
    assert.equal(stale.changeSeq, first.changeSeq, "sequence stayed unchanged so epoch is what invalidates the cursor");
    assert.deepEqual(stale, { ...stale, groups: [], unreadable: [], resetRequired: true, nextCursor: null });
    const fresh = (await cli(old, "control", "get", query)).body;
    assert.deepEqual(fresh.unreadable, first.unreadable);
    assert.equal(typeof fresh.nextCursor, "string");
  } finally { await reopened.close(); }
  emit(kind, { baseline, present, schema: 27, authoritySha256: beforeExit, commands: ["create-group", "archive", "unarchive"], crashSignal: interrupted.signal, cursorReset: true });
}

emit("builds", { old, next, node: process.version, platform: process.platform, root });
await rehearse("fresh");
await rehearse("upgraded");
