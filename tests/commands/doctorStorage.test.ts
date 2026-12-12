// #670 Slot A: `orca doctor --storage` adds two read-only, panel-free checks. The default doctor must stay byte-identical
// (the pinned DOCTOR_CHECKS list test in status.test.ts is untouched); `control-references` fails only on a real SQLite
// foreign-key violation and reports UNKNOWN -- never ok -- when the store cannot be read.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { openControlStore } from "../../src/control/store.js";
import { DOCTOR_CHECKS, STORAGE_CHECKS, controlReferencesCheck, orphanGroupsCheck, runDoctor } from "../../src/commands/doctor.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";

const CHECKOUT = resolve(import.meta.dirname, "..", "..");
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const gone = `gone-${createHash("sha256").update("gone.away").digest("hex").slice(0, 8)}`;

/** A temp control state dir with a real store and a projects file registering only `example.repo`. */
async function world(groups: Array<{ id: string; body: string }> = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ds-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir });
  try {
    for (const group of groups) store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(group.id, 1, 1, group.body);
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "example.repo", name: "example", path: "/repos/example" }] }, null, 2)}\n`, { mode: 0o600 });
  return { root, stateDir, projectsFile };
}

const ctxFor = (stateDir: string, projectsFile: string) => ({ env: { ORCA_PROJECTS_FILE: projectsFile } as NodeJS.ProcessEnv, stateDirFlag: stateDir, checkout: CHECKOUT });
const orphan = (id: string, archived = false) => ({ id, body: JSON.stringify({ status: "done", plan: { repoId: gone }, ...(archived ? { archived: { at: 100, actor: "human" } } : {}) }) });

const args = (storage: boolean, controlStateDir: string): ParsedArgs => ({ positionals: {}, flags: storage ? { storage: true } : {}, global: { json: true, quiet: false, verbose: false, help: false, asPerson: false, controlStateDir }, raw: [] });
function ioFor(env: Record<string, string>): { io: CommandIo; out: string[] } {
  const out: string[] = [];
  return { io: { stdout: (text) => { out.push(text); }, stderr: (text) => { out.push(text); }, env, cwd: CHECKOUT, stdinIsTTY: false }, out };
}

describe("#670 Slot A: doctor --storage is opt-in", () => {
  it("leaves the default DOCTOR_CHECKS list exactly as it was and appends exactly the storage checks", () => {
    expect(DOCTOR_CHECKS.map((check) => check.name)).toEqual([
      "serviceCheck", "panelSocketCheck", "workHealthCheck", "panelHttpCheck", "webBuildCheck", "serviceCodeCheck", "schemaCheck", "agentsTableCheck", "ccloopPinCheck", "ccmemCheck", "skillCheck", "projectsCheck",
      "agentPathCheck", "orcaModesCheck", "staleSocketsCheck", "ccloopBinCheck", "agentWarningsCheck", "artifactIntegrityCheck",
    ]);
    expect(STORAGE_CHECKS.map((check) => check.name)).toEqual(["orphanGroupsCheck", "controlReferencesCheck"]);
  });

  // Mutation: append STORAGE_CHECKS unconditionally in runDoctor -> the default run below prints two extra lines, red.
  it("the default doctor prints none of the storage lines", async () => {
    const w = await world([orphan("g1")]);
    const run = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    const pinned = async () => ({ level: "ok" as const, subject: "panel", fact: "answering" });
    expect(await runDoctor(args(false, w.stateDir), run.io, [pinned])).toBe(0);
    expect(run.out.join("")).not.toMatch(/orphan-groups|control-references/);

    const stored = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    expect(await runDoctor(args(true, w.stateDir), stored.io, [pinned])).toBe(0);
    expect(stored.out.join("")).toMatch(/orphan-groups/);
    expect(stored.out.join("")).toMatch(/control-references/);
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

  it("is ok without orphans, but unknown without a store", async () => {
    const w = await world([]);
    expect(await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile))).toMatchObject({ level: "ok", subject: "orphan-groups" });
    expect(await orphanGroupsCheck(ctxFor(join(w.root, "absent"), w.projectsFile))).toMatchObject({ level: "warn", subject: "orphan-groups", fact: expect.stringContaining("unknown") });
  });

  // Mutation: return `ok`/an empty orphan list on a broken projects file -> the fact would not say "cannot classify", red.
  it("reports a broken projects file as cannot-classify, never as every group being an orphan", async () => {
    const w = await world([orphan("g1")]);
    writeFileSync(w.projectsFile, "{not json");
    const check = await orphanGroupsCheck(ctxFor(w.stateDir, w.projectsFile));
    expect(check).toMatchObject({ level: "warn", subject: "orphan-groups" });
    expect(check.fact).toContain("cannot classify orphans");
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

  it("reports a failing foreign_key_check (not a failed open) as unknown too", async () => {
    const w = await world([]);
    // A table whose definition SQLite cannot resolve makes `PRAGMA foreign_key_check` throw while the open succeeds.
    const db = new DatabaseSync(join(w.stateDir, "control.sqlite"));
    try {
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec("CREATE TABLE dangling_ref(id TEXT PRIMARY KEY, parent TEXT REFERENCES absent_parent(id))");
      db.exec("INSERT INTO dangling_ref VALUES ('r1','nope')");
    } finally { db.close(); }
    const check = await controlReferencesCheck(ctxFor(w.stateDir, w.projectsFile));
    // SQLite resolves an absent parent table as its own failure shape; either a named row (fail) or unknown (warn) is
    // honest, but `ok` is not.
    expect(check.level).not.toBe("ok");
  });

  it("does not mistake an empty SQLite database or discovery refusal for zero violations", async () => {
    const w = await world([]);
    const blank = join(w.root, "blank");
    mkdirSync(blank, { mode: 0o700 });
    new DatabaseSync(join(blank, "control.sqlite")).close();
    expect(await controlReferencesCheck(ctxFor(blank, w.projectsFile))).toMatchObject({ level: "warn", fact: expect.stringContaining("unknown") });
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
