/**
 * #670 orphan GC, Slice A (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §4, R2.1, R3.1): `orca gc --orphans`
 * end to end -- the dry run in the CLI, `--apply` through a panel PROCESS in file mode (spawned, as an installed panel
 * runs). Rule 17: the store, the projects file, HOME and the socket are this criterion's temp root, never ~/.orca.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { cli } from "./fixtures/fakePanel.js";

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
  store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run("run-gone", "g-gone", "T1", 1, 0, JSON.stringify({ state: "settled", endedAt: OLD, drive: { cleanedUp: true }, highWater: 0 }));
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

describe("orca gc --orphans (#670)", { timeout: 180_000 }, () => {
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
    const out = await run(w, ["gc", "--orphans", "--apply", "--json"]);
    expect(out.code).toBe(1);
    expect(out.json().body.error.code).toBe("panel-not-running");
    expect(w.groups()).toEqual(["g-gone"]);
    expect(existsSync(w.runDir)).toBe(true);
  });

  // Mutations: delete in the CLI (no panel needed) / skip the export -> red on their own lines.
  it("--apply through a running file-mode panel deletes the group, its run tree, and exports the rows; a second apply is empty", async () => {
    const w = await world(false);
    await spawnPanel(w); // R3.1: the panel's boot records its projects file
    const dry = await run(w, ["gc", "--orphans", "--json"]);
    expect(dry.code, dry.stderr + dry.stdout).toBe(0);
    const out = await run(w, ["gc", "--orphans", "--apply", "--json"]);
    expect(out.code, out.stderr + out.stdout).toBe(0);
    const body = out.json().body;
    expect(body.dryRun).toBe(false);
    expect(body.groups.map((g: { groupId: string }) => g.groupId)).toEqual(dry.json().body.groups.map((g: { groupId: string }) => g.groupId));
    expect(w.groups()).toEqual([]);
    expect(existsSync(w.runDir)).toBe(false);
    expect(readdirSync(join(w.state, "orphan-reclaim")).filter((name) => name.endsWith(".sqlite"))).toHaveLength(1);
    const again = await run(w, ["gc", "--orphans", "--apply", "--json"]);
    expect(again.json().body.groups).toEqual([]);
  });
});
