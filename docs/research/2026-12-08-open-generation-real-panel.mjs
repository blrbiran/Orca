// #644 #646e open deltas, criterion 7 (spec docs/superpowers/specs/2026-12-08-open-group-deltas-design.md §6): on the
// compiled panel, the open-groups generation (a count of commits by OTHER connections) must stay put while the panel idles
// and while canonical commands arrive over its socket, and move exactly once for one raw sqlite3 write. Otherwise every
// Web tick would reset (the 30-70x cost the deltas exist to remove).
//
//   <node> docs/research/2026-12-08-open-generation-real-panel.mjs <compiled candidate root> <web dist dir> [idle seconds, default 300]
// (the Web assets only have to exist; this check never loads a page)
//
// A fresh temporary state directory (Rule 17); reads and commands go through the compiled CLI over the panel's socket.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";

const [, , candidateRoot, webDist, idleArg] = process.argv;
assert.ok(candidateRoot && webDist, "usage: <compiled candidate root> <web dist dir> [idle seconds]");
const idleSeconds = Number(idleArg ?? 300);
const dist = resolve(candidateRoot, "dist");
const N = (path) => import(pathToFileURL(join(dist, path)).href);
const store = await N("control/store.js"), commands = await N("control/commands.js"), server = await N("panel/server.js");
const exec = promisify(execFile);
const emit = (step, details) => console.log(JSON.stringify({ step, at: new Date().toISOString(), ...details }));

const root = await realpath(await mkdtemp(join(tmpdir(), "ogp-")));
const stateDir = join(root, "s"), repo = join(root, "repo");
await mkdir(repo, { mode: 0o700 });
const env = { HOME: root, PATH: process.env.PATH, TMPDIR: root, ORCA_CONTROL_DIR: join(root, "control"), ORCA_CORRECTIONS_DIR: join(root, "corrections") };
const spec = (groupId) => ({ groupId, projectKey: "fixture", goal: `generation ${groupId}`, successConditions: ["passes"], budgetMode: "strict",
  limit: { tokens: 100, activeMs: 100, attempts: 1, sessions: 1 }, reviewReserve: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, deadlineAt: null });
{
  const s = await store.openControlStore({ stateDir });
  try { for (const id of ["g-a", "g-b"]) assert.ok(await commands.createGroup(s, spec(id), { commandId: `create-${id}`, expectedRevision: 0, by: "fixture" })); }
  finally { s.close(); }
}
const cli = async (...argv) => {
  try { return JSON.parse((await exec(process.execPath, [join(dist, "cli.js"), ...argv, "--control-state-dir", stateDir], { cwd: root, env, timeout: 15_000 })).stdout); }
  catch (error) { throw new Error(`${argv.join(" ")}: ${error.stdout} ${error.stderr}`, { cause: error }); }
};
const body = (answer) => answer.body ?? answer;
const panel = await server.createPanelServer(server.parsePanelArgs(["--by", "generation-check", "--repo", `fixture=${repo}`, "--control-state-dir", stateDir, "--dist", resolve(webDist)], env), env);
try {
  const read = async () => body(await cli("control", "get", "open-groups"));
  const first = await read();
  emit("cold", { generation: first.generation, changeSeq: first.changeSeq, open: first.groups.map((g) => g.groupId) });
  const seen = new Set([first.generation]);
  const until = Date.now() + idleSeconds * 1000;
  let polls = 0;
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, 10_000));
    seen.add((await read()).generation); polls += 1;
  }
  emit("idle", { seconds: idleSeconds, polls, generations: [...seen] });
  assert.deepEqual([...seen], [first.generation], "idle: the generation never moved");

  for (let i = 0; i < 3; i++) for (const verb of ["archive", "unarchive"]) {
    // The fixture groups are summary-unreadable (a bare createGroup); their revision is read through a read-only
    // connection, which never commits and so cannot move the generation itself.
    const peek = new DatabaseSync(join(stateDir, "control.sqlite"), { readOnly: true });
    let revision;
    try { revision = Number(peek.prepare("SELECT revision FROM groups WHERE id='g-a'").get().revision); } finally { peek.close(); }
    const answer = await cli("control", "send", `groups/g-a/${verb}`, "--expected-revision", String(revision), "--command-id", `${verb}-${i}`, "--payload", "{}");
    assert.equal(answer.status, 200, JSON.stringify(answer));
  }
  const afterCommands = await read();
  emit("commands", { sent: 6, generation: afterCommands.generation, changeSeq: afterCommands.changeSeq });
  assert.equal(afterCommands.generation, first.generation, "canonical commands through the socket never move it");

  await exec("sqlite3", [join(stateDir, "control.sqlite"), "INSERT INTO meta(key,value) VALUES ('generation-check','raw')"], { timeout: 15_000 });
  const raw = await read(), again = await read();
  emit("raw-write", { generation: raw.generation, again: again.generation });
  assert.equal(raw.generation, first.generation + 1, "one raw sqlite3 write moves it once");
  assert.equal(again.generation, raw.generation, "and only once");
} finally { await panel.close(); }
emit("done", { node: process.version, platform: process.platform, arch: process.arch });
await rm(root, { recursive: true, force: true }); // only on success
