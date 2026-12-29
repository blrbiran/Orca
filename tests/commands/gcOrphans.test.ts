/**
 * #670 orphan GC, Slice A (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §4, R2.1, R3.1): `orca gc --orphans`
 * end to end -- the dry run in the CLI, `--apply` through a panel PROCESS in file mode (spawned, as an installed panel
 * runs). Rule 17: the store, the projects file, HOME and the socket are this criterion's temp root, never ~/.orca.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { cli } from "./fixtures/fakePanel.js";
import { parseShell } from "../../src/gate/shell.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const DAY = 86_400_000;
const OLD = Date.now() - 90 * DAY;
const GONE = "gone-12345678";
const roots: string[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null) continue;
    const closed = new Promise((resolve) => child.once("close", resolve));
    child.kill("SIGTERM");
    await closed;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world(recorded: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gco-")));
  roots.push(root);
  const state = join(root, "s");
  const home = join(root, "home");
  mkdirSync(join(home, ".orca"), { recursive: true });
  const projects = join(home, "projects.json");
  writeFileSync(projects, JSON.stringify({ version: 1, projects: [] }));
  const store = await openControlStore({ stateDir: state });
  store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g-gone", 1, 1, JSON.stringify({ status: "done", plan: { repoId: GONE }, archived: { at: OLD, actor: "human" } }));
  store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run("run-gone", "g-gone", "T1", 1, 0, JSON.stringify({ state: "settled", endedAt: OLD, drive: { cleanedUp: true, publishError: null }, highWater: 0 }));
  if (recorded) store.db.prepare("INSERT INTO meta(key,value) VALUES (?,?)").run("orphanReclaimRegistry", JSON.stringify({ mode: "file", path: projects }));
  store.close();
  const runDir = join(`${state}.runs`, "run-gone");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "f"), "x");
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ORCA_CONTROL_DIR: join(root, "control"), ORCA_CORRECTIONS_DIR: join(root, "corrections"), ORCA_PROJECTS_FILE: projects, ORCA_AGENTS_TABLE: join(home, ".orca", "agents.json"), ORCA_CCLOOP_BIN: "" };
  delete env.ORCA_DISPATCHED_RUN;
  const groups = () => {
    const db = new DatabaseSync(join(state, "control.sqlite"), { readOnly: true });
    try { db.exec("PRAGMA busy_timeout=5000"); return db.prepare("SELECT id FROM groups ORDER BY id").all().map((row) => String(row.id)); }
    finally { db.close(); }
  };
  return { root, state, env, projects, runDir, groups };
}

async function spawnPanel(w: Awaited<ReturnType<typeof world>>): Promise<ChildProcess> {
  const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
  const dist = join(w.root, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>orca</title>");
  const child = spawn(tsx, ["src/cli.ts", "panel", "--by", "tester", "--port", "0", "--dist", dist, "--control-state-dir", w.state, "--projects-file", w.projects], { cwd: process.cwd(), env: w.env });
  children.push(child);
  let stderr = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no socket line: ${stderr}`)), 90_000);
    child.stderr!.on("data", (chunk) => { stderr += chunk; if (/orca-panel: control socket .*control\.sock\n/.test(stderr)) { clearTimeout(timer); resolve(); } });
    child.once("close", (code) => { clearTimeout(timer); reject(new Error(`panel exited ${code}: ${stderr}`)); });
  });
  return child;
}

const run = (w: Awaited<ReturnType<typeof world>>, argv: string[], env: NodeJS.ProcessEnv = w.env) => cli(argv, w.state, { env });

describe("orca gc --orphans (#670)", { timeout: loadScaledMs(180_000) }, () => {
  it("the dry run names the orphan, its run tree and the registry it used, and touches nothing", async () => {
    const w = await world(true);
    const out = await run(w, ["gc", "--orphans", "--json"]);
    expect(out.code, out.stderr + out.stdout).toBe(0);
    const body = out.json().body;
    expect(body.schema).toBe("orca-gc-orphans-v1");
    expect(body.dryRun).toBe(true);
    expect(body.registry).toEqual({ mode: "file", path: w.projects, keys: 0 });
    expect(body.groups.map((g: { groupId: string }) => g.groupId)).toEqual(["g-gone"]);
    expect(body.files.items.map((item: { runId: string }) => item.runId)).toEqual(["run-gone"]);
    expect(w.groups()).toEqual(["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
    expect(body.auto).toMatchObject({ ttlDays: 30, lastPass: null, open: false });
    const text = await run(w, ["gc", "--orphans"]);
    expect(text.stdout).toContain("would delete group g-gone");
    expect(text.stdout).toContain("automatic reclaim: on, 30 days; last pass: never");
  });

  it("a dry run that plans nothing says what would plan it and when the automatic pass may first delete", async () => {
    const w = await world(true);
    const db = new DatabaseSync(join(w.state, "control.sqlite"));
    try {
      db.prepare("INSERT INTO meta(key,value) VALUES ('orphanReclaimAuto',?)").run(JSON.stringify({ seen: {
        "g-later": { firstSeenAt: Date.parse("2026-12-25T00:00:00Z"), passes: 1 }, "g-gone": { firstSeenAt: Date.parse("2026-12-20T12:00:00Z"), passes: 1 } } }));
    } finally { db.close(); }
    const out = await run(w, ["gc", "--orphans", "--older-than", "3650"]);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("kept by reason: too-recent 1");
    // mutation: print next only when a group is planned -> red
    expect(out.stdout).toContain("next: the too-recent groups are newer than --older-than; a smaller --older-than plans them");
    // mutation: take the first seen entry instead of the soonest -> g-later, red
    expect(out.stdout).toContain("earliest: group g-gone, not before 2027-01-19;");
    // The advice holds: with a smaller age the same store plans the group.
    expect((await run(w, ["gc", "--orphans", "--older-than", "0"])).stdout).toContain("would delete group g-gone");
  });

  // Mutation (fall back to the CLI's own projects file) -> the dry run plans against ORCA_PROJECTS_FILE, red.
  it("refuses a dry run when no file-mode panel recorded its registry", async () => {
    const w = await world(false);
    const out = await run(w, ["gc", "--orphans", "--json"]);
    expect(out.code).toBe(1);
    expect(out.json().body.error.code).toBe("registry-source-unknown");
  });

  it("--apply refuses a dispatched run, and with no panel running removes nothing", async () => {
    const w = await world(true);
    const dispatched = await run(w, ["gc", "--orphans", "--apply", "--json"], { ...w.env, ORCA_DISPATCHED_RUN: "run-x" });
    expect(dispatched.json().body.error.code).toBe("control-dispatched-run-refused");
    const dry = await run(w, ["gc", "--orphans", "--json"]);
    const out = await run(w, ["gc", "--orphans", "--apply", "--if-plan", dry.json().body.ifPlan, "--json"]);
    expect(out.code).toBe(1);
    expect(out.json().body.error.code).toBe("panel-not-running");
    expect(w.groups()).toEqual(["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
  });

  function changeSelection(w: Awaited<ReturnType<typeof world>>, change: "new-group" | "revision"): void {
    const db = new DatabaseSync(join(w.state, "control.sqlite"));
    try {
      if (change === "revision") db.prepare("UPDATE groups SET revision=2 WHERE id='g-gone'").run();
      else db.prepare("INSERT INTO groups(id,revision,graph_version,body) SELECT 'g-another',revision,graph_version,body FROM groups WHERE id='g-gone'").run();
    } finally { db.close(); }
  }

  it.each(["new-group", "revision"] as const)("refuses a previously printed plan after %s without removing anything", async change => {
    const w = await world(false);
    await spawnPanel(w);
    const dry = await run(w, ["gc", "--orphans", "--json"]);
    expect(dry.json().body.groups.map((g: { groupId: string }) => g.groupId)).toEqual(["g-gone"]);
    const token = dry.json().body.ifPlan;
    expect(token).toMatch(/^orphan-v1-[0-9a-f]{64}$/);
    changeSelection(w, change);
    const out = await run(w, ["gc", "--orphans", "--apply", "--if-plan", token, "--json"]);
    expect(out.json().body.error.code).toBe("orphan-plan-changed");
    expect(w.groups()).toEqual(change === "new-group" ? ["g-another", "g-gone"] : ["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
    expect(existsSync(join(w.state, "orphan-reclaim"))).toBe(false);
  });

  it("does not carry a preview across replaced store bytes, even at the same state path", async () => {
    const w = await world(true);
    const dry = await run(w, ["gc", "--orphans", "--json"]);
    const path = join(w.state, "control.sqlite"), previous = join(w.root, "previous.sqlite");
    renameSync(path, previous);
    copyFileSync(previous, path, constants.COPYFILE_EXCL);
    await spawnPanel(w);
    const out = await run(w, ["gc", "--orphans", "--apply", "--if-plan", dry.json().body.ifPlan, "--json"]);
    expect(out.json().body.error.code).toBe("orphan-plan-changed");
    expect(w.groups()).toEqual(["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
  });

  it("binds the scope even when the two previews would select the same group", async () => {
    const w = await world(false);
    await spawnPanel(w);
    const dry = await run(w, ["gc", "--orphans", "--group", "g-gone", "--json"]);
    const out = await run(w, ["gc", "--orphans", "--apply", "--if-plan", dry.json().body.ifPlan, "--json"]);
    expect(out.json().body.error.code).toBe("orphan-plan-changed");
    expect(w.groups()).toEqual(["g-gone"]);
  });

  it("does not recommend apply after truncating the displayed list", async () => {
    const w = await world(true);
    const db = new DatabaseSync(join(w.state, "control.sqlite"));
    try {
      const add = db.prepare("INSERT INTO groups(id,revision,graph_version,body) SELECT ?,revision,graph_version,body FROM groups WHERE id='g-gone'");
      for (let i = 0; i < 50; i++) add.run(`g-extra-${i}`);
    } finally { db.close(); }
    const dry = await run(w, ["gc", "--orphans"]);
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).toContain("and 1 more");
    expect(dry.stdout).not.toContain("--apply");
    expect(dry.stdout).toContain("--json");
  });

  it("refuses a bare apply instead of silently choosing new groups", async () => {
    const w = await world(false);
    await spawnPanel(w);
    const out = await run(w, ["gc", "--orphans", "--apply", "--json"]);
    expect(out.json().body.error?.code).toBe("orphan-plan-required");
    expect(w.groups()).toEqual(["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
  });

  it("carries the scoped preview to the panel and keeps the other eligible group", async () => {
    const w = await world(false);
    changeSelection(w, "new-group");
    await spawnPanel(w);
    const flags = ["--group", "g-gone", "--older-than", "20"];
    const dry = await run(w, ["gc", "--orphans", ...flags]);
    const next = dry.stdout.split("\n").find(line => line.trimStart().startsWith("next:"));
    const parsed = parseShell(next?.trimStart().slice("next:".length).trim() ?? "");
    expect(parsed.problem).toBeNull();
    expect(parsed.commands).toHaveLength(1);
    const [program, ...argv] = parsed.commands[0]!.words.map(word => word.text);
    expect(program).toBe("orca");
    expect(argv).toEqual(["gc", "--orphans", "--control-state-dir", w.state, "--older-than", "20", "--group", "g-gone",
      "--apply", "--if-plan", expect.stringMatching(/^orphan-v1-[0-9a-f]{64}$/)]);
    argv.splice(2, 2); // The CLI fixture adds the same --control-state-dir at the end.
    const out = await run(w, [...argv, "--json"]);
    expect(out.json().body.groups.map((g: { groupId: string }) => g.groupId)).toEqual(["g-gone"]);
    expect(w.groups()).toEqual(["g-another"]);
    expect(existsSync(w.runDir)).toBe(false);
  });

  // Mutations: delete in the CLI (no panel needed) / skip the export -> red on their own lines.
  it("applies the preview through the panel, exports it, and will not replay the consumed plan", async () => {
    const w = await world(false);
    const text = "exclusive panel fixture bytes";
    const hash = createHash("sha256").update(text).digest("hex");
    const id = `sha256-${hash}`;
    const artifactDir = join(w.state, "artifacts", id);
    mkdirSync(artifactDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(artifactDir, "data"), text, { mode: 0o600 });
    const db = new DatabaseSync(join(w.state, "control.sqlite"));
    try {
      db.prepare("INSERT INTO artifacts(id,hash,body) VALUES (?,?,?)").run(id, hash, "{}");
      db.prepare("UPDATE runs SET body=json_set(body, '$.artifacts', json_array(?)) WHERE id='run-gone'").run(id);
    } finally { db.close(); }
    await spawnPanel(w); // R3.1: the panel's boot records its projects file
    const dry = await run(w, ["gc", "--orphans", "--json"]);
    expect(dry.code, dry.stderr + dry.stdout).toBe(0);
    const apply = ["gc", "--orphans", "--apply", "--if-plan", dry.json().body.ifPlan ?? "missing", "--json"];
    const out = await run(w, apply);
    expect(out.code, out.stderr + out.stdout).toBe(0);
    const body = out.json().body;
    expect(body.dryRun).toBe(false);
    expect(body.groups.map((g: { groupId: string }) => g.groupId)).toEqual(dry.json().body.groups.map((g: { groupId: string }) => g.groupId));
    const plannedArtifacts = { items: [{ artifactId: id, bytes: Buffer.byteLength(text) }], bytes: Buffer.byteLength(text) };
    expect(dry.json().body.artifacts).toEqual(plannedArtifacts);
    expect(body.artifacts).toEqual(plannedArtifacts);
    expect(w.groups()).toEqual([]);
    expect(existsSync(w.runDir)).toBe(false);
    expect(existsSync(artifactDir)).toBe(false);
    const applied = new DatabaseSync(join(w.state, "control.sqlite"), { readOnly: true });
    try { expect(applied.prepare("SELECT id FROM artifacts WHERE id=?").get(id)).toBeUndefined(); }
    finally { applied.close(); }
    expect(readdirSync(join(w.state, "orphan-reclaim")).filter((name) => name.endsWith(".sqlite"))).toHaveLength(1);
    const again = await run(w, apply);
    expect(again.json().body.error.code).toBe("orphan-plan-changed");
    const empty = await run(w, ["gc", "--orphans", "--json"]);
    expect(empty.json().body.groups).toEqual([]);
  });
});
