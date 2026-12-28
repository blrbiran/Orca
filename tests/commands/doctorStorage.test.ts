// #670 Slot A: `orca doctor --storage` runs only two read-only, panel-free checks. The default stays byte-identical.
// (the pinned DOCTOR_CHECKS list test in status.test.ts is untouched); `control-references` fails only on a real SQLite
// foreign-key violation and reports UNKNOWN -- never ok -- when the store cannot be read.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { runRegistered } from "../../src/commands/run.js";
import { openControlStore } from "../../src/control/store.js";
import { DOCTOR_CHECKS, STORAGE_CHECKS, controlReferencesCheck, orphanGroupsCheck, runDoctor } from "../../src/commands/doctor.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

const CHECKOUT = resolve(import.meta.dirname, "..", "..");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const gone = `gone.away-${createHash("sha256").update("gone.away").digest("hex").slice(0, 8)}`;

/** A temp control state dir with a real store and a projects file registering only `example.repo`. */
async function world(groups: Array<{ id: string; body: string }> = [], stateName = "state") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ds-")));
  roots.push(root);
  const stateDir = join(root, stateName);
  const store = await openControlStore({ stateDir });
  try {
    for (const group of groups) store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(group.id, 1, 1, group.body);
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "example.repo", name: "example", path: "/repos/example" }] }, null, 2)}\n`, { mode: 0o600 });
  const env = { HOME: root, ORCA_PANEL_DIR: join(root, "panel"), ORCA_CONTROL_DIR: join(root, "control"), ORCA_PROJECTS_FILE: projectsFile };
  return { root, stateDir, projectsFile, env };
}

const ctxFor = (stateDir: string, projectsFile: string) => ({ env: { ORCA_PROJECTS_FILE: projectsFile } as NodeJS.ProcessEnv, stateDirFlag: stateDir, checkout: CHECKOUT });
const orphan = (id: string, archived = false) => ({ id, body: JSON.stringify({ status: "done", plan: { repoId: gone }, ...(archived ? { archived: { at: 100, actor: "human" } } : {}) }) });

const args = (storage: boolean, controlStateDir: string): ParsedArgs => ({ positionals: {}, flags: storage ? { storage: true } : {}, global: { json: true, quiet: false, verbose: false, help: false, asPerson: false, controlStateDir }, raw: [] });
function ioFor(env: Record<string, string>): { io: CommandIo; out: string[] } {
  const out: string[] = [];
  return { io: { stdout: (text) => { out.push(text); }, stderr: (text) => { out.push(text); }, env, cwd: CHECKOUT, stdinIsTTY: false }, out };
}

describe("#670 Slot A: doctor --storage is opt-in", () => {
  it("leaves DOCTOR_CHECKS unchanged and defines exactly the two storage checks", () => {
    expect(DOCTOR_CHECKS.map((check) => check.name)).toEqual([
      "serviceCheck", "panelSocketCheck", "workHealthCheck", "panelHttpCheck", "webBuildCheck", "serviceCodeCheck", "schemaCheck", "agentsTableCheck", "ccloopPinCheck", "ccmemCheck", "skillCheck", "projectsCheck",
      "agentPathCheck", "orcaModesCheck", "staleSocketsCheck", "ccloopBinCheck", "agentWarningsCheck", "artifactIntegrityCheck",
    ]);
    expect(STORAGE_CHECKS.map((check) => check.name)).toEqual(["orphanGroupsCheck", "controlReferencesCheck"]);
  });

  // Mutation: append STORAGE_CHECKS unconditionally in runDoctor -> the default run below prints two extra lines, red.
  it("the default doctor prints none of the storage lines", async () => {
    const w = await world([orphan("g1")]);
    const run = ioFor(w.env);
    const pinned = async () => ({ level: "ok" as const, subject: "panel", fact: "answering" });
    expect(await printed(runDoctor, args(false, w.stateDir), run.io, [pinned])).toBe(0);
    expect(run.out.join("")).toBe('{"schema":"orca-cli-response-v1","status":200,"body":{"schema":"orca-doctor-v1","checks":[{"level":"ok","subject":"panel","fact":"answering"}]}}\n');
  });

  // Tester #670 residue: without --control-state-dir the storage checks read the store every local command resolves
  // (entry/stateDir.ts); an explicit flag still wins, and a resolution refusal is unknown, never ok. Every path here is
  // under the test's temp root (HOME, ORCA_PANEL_DIR, ORCA_CONTROL_DIR, ORCA_PROJECTS_FILE).
  // Mutation: storageScope answers unknown whenever ctx.stateDirFlag is absent (the old rule) -> the default run is
  // unknown instead of ok, red.
  it("--storage defaults to the resolved control state directory; the flag still wins; a refusal is unknown", async () => {
    const w = await world([orphan("g1")]);
    const clean = await world([]);
    writeFileSync(w.projectsFile, JSON.stringify({ version: 1, controlStateDir: w.stateDir, projects: [{ id: "example.repo", name: "example", path: "/repos/example" }] }));
    const byDefault = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--json"], byDefault.io)).toBe(0);
    const defaultChecks = (JSON.parse(byDefault.out.join("")) as { body: { checks: Array<{ level: string; subject: string; fact: string }> } }).body.checks;
    expect(defaultChecks.map(({ level, subject }) => ({ level, subject }))).toEqual([{ level: "warn", subject: "orphan-groups" }, { level: "ok", subject: "control-references" }]);
    expect(defaultChecks[0]!.fact).toContain(`1 orphan groups`);
    expect(defaultChecks[0]!.fact).toContain(`--control-state-dir ${w.stateDir}`);
    const scoped = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--control-state-dir", clean.stateDir, "--json"], scoped.io)).toBe(0);
    expect(JSON.parse(scoped.out.join(""))).toEqual({ schema: "orca-cli-response-v1", status: 200, body: {
      schema: "orca-doctor-v1", checks: [
        { level: "ok", subject: "orphan-groups", fact: "no orphan or unplaceable groups" },
        { level: "ok", subject: "control-references", fact: "0 violations of declared SQLite foreign keys" },
      ],
    } });
    mkdirSync(w.env.ORCA_PANEL_DIR, { mode: 0o700 });
    writeFileSync(join(w.env.ORCA_PANEL_DIR, "panel.json"), "{broken", { mode: 0o600 });
    const refused = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--json"], refused.io)).toBe(0);
    for (const check of (JSON.parse(refused.out.join("")) as { body: { checks: Array<{ level: string; fact: string }> } }).body.checks) {
      expect(check.level).toBe("warn");
      expect(check.fact).toMatch(/^unknown: cannot resolve the control state directory \(.*panel\.json.*\); pass --control-state-dir <dir>$/);
    }
  });
});

describe("#670 Slot A: orphan-groups check", () => {
  it("warns with the count and archived count when orphans exist, and never fails", async () => {
    const w = await world([orphan("g1"), orphan("g2", true)]);
    const check = await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(check).toMatchObject({ level: "warn", subject: "orphan-groups" });
    expect(check.fact).toContain("2 orphan groups");
    expect(check.fact).toContain("1 archived");
    expect(check.fact).toContain("orca group orphans --details");
  });

  // #670 (spec "not done" list): the automatic reclaim's first possible deletion date per seen orphan, so a person can
  // hold one in time. Mutation: drop the dates -> red.
  it("names when the automatic reclaim may first delete each orphan it has seen, and what holds the others", async () => {
    const w = await world([orphan("g1", true), orphan("g2")], "state with spaces");
    const { DatabaseSync } = await import("node:sqlite");
    const { ORPHAN_REGISTRY_META_KEY } = await import("../../src/control/orphanGc.js");
    const { emptyAutoState, writeAutoState } = await import("../../src/control/orphanMeta.js");
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      const state = emptyAutoState();
      state.seen = { g1: { firstSeenAt: Date.UTC(2026, 11, 18), passes: 1 }, g2: { firstSeenAt: Date.UTC(2026, 11, 18), passes: 1 } };
      writeAutoState(db, state);
      db.prepare("INSERT INTO meta(key,value) VALUES (?,?)").run(ORPHAN_REGISTRY_META_KEY, JSON.stringify({ mode: "file", path: w.projectsFile }));
    } finally { db.close(); }
    const check = await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(check.fact).toContain("automatic reclaim may delete g1 not before 2027-01-17");
    // #727: the hold command names the listed group, not a `<group>` placeholder. Mutation: print `--orphan-hold <group>` -> red.
    expect(check.fact).toContain("(keep one: orca orchestration set --orphan-hold g1)");
    // mutation: date every seen group -> g2, which the plan holds, gets a date, red.
    expect(check.fact).toContain("automatic reclaim keeps g2 (not-terminal)");
    expect(check.fact).toContain("lower bound, not a deletion forecast");
    expect(check.fact).toContain(`orca gc --orphans --control-state-dir '${w.stateDir}' --json`);
    const configured = join(w.root, "configured.json");
    writeFileSync(configured, JSON.stringify({ version: 1, projects: [{ id: "gone.away", name: "gone", path: "/repos/gone" }] }), { mode: 0o600 });
    // The configured list accounts for both groups, but the panel's recorded registry does not.
    expect(await orphanGroupsCheck(ctxFor(w.stateDir, configured))).toMatchObject({ level: "warn", fact: expect.stringContaining("recorded automatic reclaim") });
    expect(check.fact).not.toMatch(/<dir>|<group>|<groupId>/);
    // mutation: swallow the refusal -> the warning vanishes with no word, red.
    rmSync(w.projectsFile);
    expect(await orphanGroupsCheck(ctxFor(w.stateDir, configured))).toMatchObject({ level: "warn", fact: expect.stringContaining("automatic reclaim dates unknown") });
    writeFileSync(join(w.root, "other.json"), JSON.stringify({ version: 1, projects: [] }), { mode: 0o600 });
    expect((await orphanGroupsCheck(ctxFor(w.stateDir, join(w.root, "other.json")))).fact).toContain("automatic reclaim dates unknown (orphan-registry-unreadable)");
  });

  it("waits for a panel that is writing instead of calling the dates unknown", async () => {
    const w = await world([orphan("g1", true)]);
    const file = join(w.stateDir, "control.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const { ORPHAN_REGISTRY_META_KEY } = await import("../../src/control/orphanGc.js");
    const { emptyAutoState, writeAutoState } = await import("../../src/control/orphanMeta.js");
    const db = new DatabaseSync(file);
    writeAutoState(db, { ...emptyAutoState(), seen: { g1: { firstSeenAt: Date.UTC(2026, 11, 18), passes: 1 } } });
    db.prepare("INSERT INTO meta(key,value) VALUES (?,?)").run(ORPHAN_REGISTRY_META_KEY, JSON.stringify({ mode: "file", path: w.projectsFile }));
    db.close();
    // Another process holds the store about half of the time, as a panel that has just started does.
    const writer = spawn(process.execPath, ["--no-warnings", "-e", `
      const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(file)});
      const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      db.exec("PRAGMA busy_timeout=5000; PRAGMA locking_mode=NORMAL");
      process.stdout.write("ready");
      for (;;) { db.exec("BEGIN EXCLUSIVE"); nap(40); db.exec("COMMIT"); nap(40); }`], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      await once(writer.stdout, "data");
      // mutation: read without a busy timeout -> one of these lands on a held store and says "unknown", red.
      for (let i = 0; i < 12; i += 1) expect((await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile))).fact).toContain("may delete g1 not before 2027-01-17");
    } finally { writer.kill("SIGKILL"); await once(writer, "exit"); }
  });

  it("is ok without orphans, but unknown without a store", async () => {
    const w = await world([]);
    expect(await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile))).toMatchObject({ level: "ok", subject: "orphan-groups" });
    expect(await orphanGroupsCheck(ctxFor(join(w.root, "absent"), w.projectsFile))).toMatchObject({ level: "warn", subject: "orphan-groups", fact: expect.stringContaining("unknown") });
  });

  it("names the database from the explicit directory when it cannot be found", async () => {
    const w = await world([]);
    const root = join(w.root, "control-root");
    mkdirSync(root, { mode: 0o700 });
    const json = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--control-state-dir", root, "--json"], json.io)).toBe(0);
    const checks = JSON.parse(json.out.join("")).body.checks;
    expect(checks.map(({ level, subject }: { level: string; subject: string }) => [level, subject])).toEqual([
      ["warn", "orphan-groups"], ["warn", "control-references"],
    ]);
    for (const check of checks) {
      expect(check.fact).toContain(join(root, "control.sqlite"));
      expect(check.fact).toContain("no control store");
    }
  });

  it("reports a malformed projects registry with a fixed category in text and JSON", async () => {
    const w = await world([orphan("g1")]);
    writeFileSync(w.projectsFile, "synthetic label");
    const argv = ["doctor", "--storage", "--control-state-dir", w.stateDir];
    const text = ioFor(w.env);
    expect(await runRegistered(argv, text.io)).toBe(0);
    expect(text.out.join("")).toBe("warn orphan-groups: unknown: cannot classify orphans (projects registry missing or invalid)\nok control-references: 0 violations of declared SQLite foreign keys\n");
    const json = ioFor(w.env);
    expect(await runRegistered([...argv, "--json"], json.io)).toBe(0);
    expect(JSON.parse(json.out.join("")).body.checks[0]).toEqual({
      level: "warn", subject: "orphan-groups", fact: "unknown: cannot classify orphans (projects registry missing or invalid)",
    });
  });

  it("renders confirmed orphan examples on one line", async () => {
    const w = await world([orphan("group\nlabel")]);
    const text = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--control-state-dir", w.stateDir], text.io)).toBe(0);
    expect(text.out.join("")).toContain('1 orphan groups (0 archived), 0 group diagnostics, e.g. "group\\nlabel";');
    expect(text.out.join("").split("\n")).toHaveLength(3);
  });

  it("does not crash on a null group body", async () => {
    const w = await world([{ id: "g-null", body: "null" }]);
    expect(await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile))).toMatchObject({ level: "warn", subject: "orphan-groups", fact: expect.stringContaining("1 group diagnostics") });
  });
});

describe("#670 Slot A: control-references check", () => {
  it("is ok with no violation, and names the row when a real FK is broken", async () => {
    const w = await world([orphan("g1")]);
    expect(await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile))).toMatchObject({ level: "ok", subject: "control-references" });
    // Inject a violation the way an external writer would: FK enforcement off for the one insert.
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      db.exec("PRAGMA foreign_keys=OFF");
      db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,?,?)").run("no-such-group", "T9", 1, "{}");
    } finally { db.close(); }
    const check = await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(check).toMatchObject({ level: "fail", subject: "control-references" });
    // `PRAGMA foreign_key_check` names the child table and its rowid, not the parent's value; the rowid is what a person
    // can inspect (`SELECT * FROM work_items WHERE rowid=?`).
    expect(check.fact).toContain("work_items#1 -> groups");
  });

  // Spec 2026-12-18-orphan-gc-design.md R4.6: usage events whose run is gone are removed at the panel's next open, so the
  // fix says so; any other violation keeps "inspect". Mutation: always answer "inspect" -> red.
  it("names the panel restart when every violation is a usage event whose run is gone", async () => {
    const w = await world([]);
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      db.exec("PRAGMA foreign_keys=OFF");
      db.prepare("INSERT INTO usage_events(run_id, seq, payload_hash, body) VALUES ('gone', 1, 'h', '{}')").run();
    } finally { db.close(); }
    expect(await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile))).toMatchObject({ level: "fail",
      fix: "the panel removes usage events whose run is gone when it next opens the store (orca panel restart)" });
    const again = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      again.exec("PRAGMA foreign_keys=OFF");
      again.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,?,?)").run("no-such-group", "T9", 1, "{}");
    } finally { again.close(); }
    expect((await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile))).fix).toBe("inspect the named rows and verify available backups; do not delete rows by hand");
  });

  it("renders the declared FK child and parent table names on one line", async () => {
    const w = await world([]);
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      db.exec(`PRAGMA foreign_keys=OFF;
        CREATE TABLE "parent\nlabel" (id INTEGER PRIMARY KEY);
        CREATE TABLE "child\nlabel" (pid INTEGER REFERENCES "parent\nlabel"(id));
        INSERT INTO "child\nlabel" VALUES (123)`);
    } finally { db.close(); }
    const text = ioFor(w.env);
    expect(await runRegistered(["doctor", "--storage", "--control-state-dir", w.stateDir], text.io)).toBe(1);
    expect(text.out.join("")).toContain('"child\\nlabel"#1 -> "parent\\nlabel" (FK 0)');
    expect(text.out.join("").split("\n")).toHaveLength(4);
  });

  // Mutation 1: return `ok` when the foreign_key_check throws -> the corrupt-store case below is red.
  // Mutation 2: move the catch so a non-SQLite open is not treated as unknown -> the directory case below is red.
  it("reports UNKNOWN (warn), never ok, when the store cannot be read", async () => {
    const w = await world([]);
    // A file that exists (so the "no store yet" arm is not taken) but is not a SQLite database: the open succeeds and
    // foreign_key_check throws, and that must read as unknown.
    writeFileSync(join(w.stateDir, "control.sqlite"), "not a sqlite database");
    const corrupt = await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(corrupt.level).toBe("warn");
    expect(corrupt.fact).toContain("unknown");
    // A path that exists but is a directory cannot be opened by SQLite at all: the open catch must also be unknown.
    const dirState = join(w.root, "dir-state");
    mkdirSync(join(dirState, "control.sqlite"), { recursive: true });
    const notAFile = await controlReferencesCheck(ctxFor(dirState, w.projectsFile));
    expect(notAFile.level).toBe("warn");
    expect(notAFile.fact).toContain("unknown");
    expect(await controlReferencesCheck(ctxFor(join(w.root, "absent"), w.projectsFile))).toMatchObject({ level: "warn", subject: "control-references", fact: expect.stringContaining("unknown") });
  });

  it("returns warn unknown when SQLite raises a deterministic FK mismatch", async () => {
    const w = await world([]);
    // An FK to a non-unique parent column is malformed even when both tables are empty.
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try { db.exec("CREATE TABLE mismatch_parent(value TEXT); CREATE TABLE mismatch_child(value TEXT REFERENCES mismatch_parent(value))"); }
    finally { db.close(); }
    const argv = ["doctor", "--storage", "--control-state-dir", w.stateDir];
    const text = ioFor(w.env);
    expect(await runRegistered(argv, text.io)).toBe(0);
    const expected = `unknown: cannot check declared foreign keys (${join(w.stateDir, "control.sqlite")}: SQLite read failed)`;
    expect(text.out.join("")).toBe(`ok orphan-groups: no orphan or unplaceable groups\nwarn control-references: ${expected}\n`);
    const json = ioFor(w.env);
    expect(await runRegistered([...argv, "--json"], json.io)).toBe(0);
    expect(JSON.parse(json.out.join("")).body.checks[1]).toEqual({
      level: "warn", subject: "control-references", fact: expected,
    });
  });

  it("does not count a dangling association in an undeclared FK column", async () => {
    const w = await world([]);
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      db.prepare("INSERT INTO usage_ledger(applied_at,group_id,source,tokens,quality) VALUES (?,?,?,?,?)").run(100, "absent-group", "pre-ledger", 1, "reported");
    } finally { db.close(); }
    expect(await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile))).toEqual({ level: "ok", subject: "control-references", fact: "0 violations of declared SQLite foreign keys" });
  });

  it("does not mistake an empty SQLite database or discovery refusal for zero violations", async () => {
    const w = await world([]);
    const blank = join(w.root, "blank");
    mkdirSync(blank, { mode: 0o700 });
    new DatabaseSync(join(blank, "control.sqlite")).close();
    expect(await controlReferencesCheck(ctxFor(blank, w.projectsFile))).toEqual({
      level: "warn", subject: "control-references", fact: `unknown: cannot check declared foreign keys (${join(blank, "control.sqlite")}: no such table: groups)`,
    });
    expect(await controlReferencesCheck(ctxFor("", w.projectsFile))).toMatchObject({ level: "warn", fact: expect.stringContaining("unknown") });
  });

  it("is read-only: the store bytes are identical afterwards", async () => {
    const w = await world([orphan("g1")]);
    const before = readFileSync(join(w.stateDir, "control.sqlite"));
    const projectsBefore = readFileSync(w.projectsFile);
    await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile));
    await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(readFileSync(join(w.stateDir, "control.sqlite")).equals(before)).toBe(true);
    expect(readFileSync(w.projectsFile).equals(projectsBefore)).toBe(true);
  });
});
