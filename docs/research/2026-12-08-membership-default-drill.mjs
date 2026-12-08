// #644 A0' (master spec §9.9): the rollback drill that qualifies turning the membership index ON by default.
//
//   <node> docs/research/2026-12-08-membership-default-drill.mjs <compiled rollback root> <compiled candidate root>
//
// Plain JavaScript on purpose: it imports only the two compiled `dist/` trees, so the same file runs on macOS and inside a
// Linux VM with nothing but that VM's own `node` (no tsx, no native build tools). Exit 0 = every assertion held.
//
// What it proves, per arm (a fresh temporary state directory; never a real store -- Rule 17):
//  1. The candidate, with NO settings row, reads the setting as on, installs the projection through the pump's own turn
//     and reaches ready; the indexed open, recovery and overview reads equal the live ones.
//  2. The rollback build (the deployed release) opens that store writable, passes integrity_check, creates a group
//     through its compiled command, archives another through its real panel socket, inserts work with a malformed run
//     body (the candidate's partial read-path indexes must not refuse it), and its GC still reclaims an aged archived
//     group's artifact -- the derived objects hold nothing. The rollback build never reads the setting as on.
//  3. The candidate reopens the store the rollback build wrote: the triggers recorded every write as dirty, the pump
//     repairs them to ready, and the indexed reads again equal the live ones -- including the rollback build's writes.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const [, , rollbackRoot, candidateRoot] = process.argv;
assert.ok(rollbackRoot && candidateRoot, "usage: <compiled rollback root> <compiled candidate root>");
const old = resolve(rollbackRoot, "dist"), next = resolve(candidateRoot, "dist");
const from = (dist) => (path) => import(pathToFileURL(join(dist, path)).href);
const O = from(old), N = from(next);
const oldStore = await O("control/store.js"), oldCommands = await O("control/commands.js"), oldGc = await O("control/artifactReclaim.js");
const oldServer = await O("panel/server.js"), oldAssembly = await O("panel/controlAssembly.js");
const store = await N("control/store.js"), assembly = await N("panel/controlAssembly.js"), pump = await N("panel/orchestrationPump.js");
const commands = await N("control/commands.js"), views = await N("panel/controlViews.js"), overview = await N("panel/controlOverview.js"), health = await N("panel/panelHealth.js");
const exec = promisify(execFile);
const MODE = "verified-membership-snapshot";
const aged = Date.now() - 90 * 86_400_000;
const digest = (text) => createHash("sha256").update(text).digest("hex");
const emit = (step, details) => console.log(JSON.stringify({ step, ...details }));

const root = await realpath(await mkdtemp(join(tmpdir(), "omd-")));
const stateDir = join(root, "s"), repo = join(root, "repo");
await mkdir(repo, { mode: 0o700 });
const env = { HOME: root, PATH: process.env.PATH, TMPDIR: root, ORCA_CONTROL_DIR: join(root, "control"), ORCA_CORRECTIONS_DIR: join(root, "corrections") };
const withStore = async (open, fn) => { const s = await open({ stateDir }); try { return await fn(s); } finally { s.close(); } };
const groupSpec = (groupId, goal) => ({ groupId, projectKey: "fixture", goal, successConditions: ["passes"], budgetMode: "strict",
  limit: { tokens: 100, activeMs: 100, attempts: 1, sessions: 1 }, reviewReserve: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, deadlineAt: null });

/** Drives the candidate pump's own membership turn, with the candidate's own reading of the setting, to ready. */
function drain(s) {
  const seen = [];
  for (let i = 0; i < 64; i++) {
    const kind = pump.membershipStep(s, assembly.membershipIndexSetting(s)).kind;
    seen.push(kind);
    if (kind === "ready") return seen;
  }
  throw new Error(`membership never ready: ${seen.slice(-4).join(",")}`);
}

/** The indexed reads must equal the live reads, byte for byte, in one snapshot each. */
function parity(s, label) {
  const read = (mode) => store.readOnlySnapshot(s, () => ({
    open: views.readOpenGroupSummary(s, "e", null, new Map(), mode),
    recovery: views.readControlRecovery(s, "e", { membership: mode }),
    overview: overview.readControlOverview(s, "e", null, undefined, null, undefined, mode),
  }));
  const live = read(undefined), indexed = read(MODE);
  assert.deepEqual(indexed.open.groupIds, live.open.groupIds, `${label}: open ids`);
  assert.deepEqual(indexed.recovery, live.recovery, `${label}: recovery`);
  assert.deepEqual(indexed.overview, live.overview, `${label}: overview`);
  return live.open.groupIds;
}

// --- 1. candidate, default on -------------------------------------------------------------------------------------
const first = await withStore(store.openControlStore, async (s) => {
  assert.equal(s.db.prepare("SELECT 1 FROM orchestration_settings WHERE singleton=1").get(), undefined, "no settings row: the default is what is tested");
  assert.equal(assembly.membershipIndexSetting(s), true, "absent setting reads as on");
  const insert = s.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
  for (let i = 0; i < 40; i++) insert.run(`g-old-${String(i).padStart(2, "0")}`, JSON.stringify({ groupId: `g-old-${i}`, status: "done", archived: { at: aged, actor: "fixture" } }));
  insert.run("g-retired", JSON.stringify({ groupId: "g-retired", status: "done", archived: { at: aged, actor: "fixture" } }));
  insert.run("g-flow", JSON.stringify({ groupId: "g-flow", status: "draft", flow: { role: "child", flowRunId: "f1" } }));
  insert.run("g-raw", "{}");
  for (const id of ["g-live", "g-to-archive"]) assert.ok(await commands.createGroup(s, groupSpec(id, `drill ${id}`), { commandId: `create-${id}`, expectedRevision: 0, by: "fixture" }));
  for (const id of ["g-retired", "g-live"]) {
    const artifactId = `acceptance-${id}`, directory = join(stateDir, "artifacts", artifactId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "data"), id, { mode: 0o600, flag: "wx" });
    s.db.prepare("INSERT INTO artifacts VALUES (?,?,?)").run(artifactId, digest(id), JSON.stringify({ path: `artifacts/${artifactId}/data` }));
  }
  const turns = drain(s);
  assert.equal(turns[0], "pending", "the first turn installs");
  assert.equal(health.readMembershipHealth(s).state, "ready");
  assert.equal(health.readMembershipHealth(s).dirty, 0);
  const indexes = s.db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND sql LIKE '%json_valid%' ORDER BY name").all().map((row) => row.name);
  assert.ok(indexes.includes("runs_streak") && indexes.includes("groups_done_candidates"), `read-path indexes present: ${indexes}`);
  return { turns: turns.length, open: parity(s, "candidate"), indexes };
});
assert.deepEqual(first.open, ["g-live", "g-raw", "g-to-archive"]);
emit("candidate-installed", first);

// --- 2. the rollback build writes the same store -------------------------------------------------------------------
const cli = async (...argv) => {
  try { return JSON.parse((await exec(process.execPath, [join(old, "cli.js"), ...argv, "--control-state-dir", stateDir], { cwd: root, env, timeout: 15_000 })).stdout); }
  catch (error) { throw new Error(`${argv.join(" ")}: ${error.stdout} ${error.stderr}`, { cause: error }); }
};
const before = await withStore(oldStore.openControlStore, async (s) => {
  assert.equal(s.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  // The deployed release predates the setting (and the pump turn) altogether; a newer rollback build reads absent as off.
  if (typeof oldAssembly.membershipIndexSetting === "function") assert.equal(oldAssembly.membershipIndexSetting(s), false, "the rollback build reads the absent setting as off");
  assert.ok(await oldCommands.createGroup(s, groupSpec("g-from-rollback", "written by the rollback build"), { commandId: "create-rollback", expectedRevision: 0, by: "fixture" }));
  s.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES ('g-live','t',1,?)").run(JSON.stringify({ status: "held", kind: "task", taskId: "t" }));
  s.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('r-bad','g-live','t',1,0,'not json')").run();
  s.db.prepare("UPDATE runs SET body='{\"endedAt\":\"x\",\"drive\":{\"outcome\":\"succeeded\"}}' WHERE id='r-bad'").run();
  return { revision: String(s.db.prepare("SELECT revision FROM groups WHERE id='g-to-archive'").get().revision) };
});
const running = await oldServer.createPanelServer(oldServer.parsePanelArgs(["--by", "rollback-drill", "--repo", `fixture=${repo}`, "--control-state-dir", stateDir], env), env);
try {
  assert.ok(running.socketPath);
  const answer = await cli("control", "send", "groups/g-to-archive/archive", "--expected-revision", before.revision, "--command-id", "rollback-archive", "--payload", "{}");
  assert.equal(answer.status, 200, JSON.stringify(answer));
} finally { await running.close(); }
const gc = await oldGc.dryRunArtifactsAt(stateDir, {});
assert.deepEqual(gc.scan.unclassified, [], "the rollback GC classifies every table, derived ones included");
assert.deepEqual(gc.planned.map((row) => row.artifactId), ["acceptance-g-retired"], "the rollback GC still reclaims an aged archived group's artifact");
assert.ok(gc.skipped.some((row) => row.artifactId === "acceptance-g-live" && row.reason === "group-not-archived"));
const rolled = await withStore(oldStore.openControlStore, (s) => ({
  integrity: s.db.prepare("PRAGMA integrity_check").get().integrity_check,
  dirty: s.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all().map((row) => row.id),
}));
assert.equal(rolled.integrity, "ok");
for (const id of ["g-from-rollback", "g-to-archive"]) assert.ok(rolled.dirty.includes(id), `the rollback build's write to ${id} is dirty: ${rolled.dirty}`);
emit("rollback-wrote", { rollbackKnowsSetting: typeof oldAssembly.membershipIndexSetting === "function", dirty: rolled.dirty, gcPlanned: gc.planned.map((row) => row.artifactId) });

// --- 3. the candidate repairs what the rollback build wrote --------------------------------------------------------
const after = await withStore(store.openControlStore, (s) => {
  assert.equal(s.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  const turns = drain(s);
  assert.equal(health.readMembershipHealth(s).dirty, 0);
  return { turns: turns.length, open: parity(s, "after rollback") };
});
assert.deepEqual(after.open, ["g-from-rollback", "g-live", "g-raw"]);
emit("candidate-repaired", { ...after, node: process.version, platform: process.platform, arch: process.arch });
await rm(root, { recursive: true, force: true }); // only on success: a failing arm keeps its state for inspection
