/**
 * Tester #560, spec docs/superpowers/specs/2026-12-02-control-db-retention-remainder-design.md, Revision 1 R1.5: a new
 * control store is born auto_vacuum=INCREMENTAL; an existing NONE store converts once, right after a schema migration
 * committed and outside any transaction, and a failed conversion never fails the open. Rule 17: temp stores only.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { schemaVersion } from "../../src/control/migrations.js";
import { openControlStore } from "../../src/control/store.js";
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

const pragma = (db: { prepare(sql: string): { get(): unknown } }, name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0]);

async function temp() {
  const root = await mkdtemp(join(tmpdir(), "orca-autovacuum-"));
  return { root, dir: join(root, "state"), db: join(root, "state", "control.sqlite") };
}

/** A store as every store before R1.5 is: auto_vacuum NONE, with free pages, at schema `version`. */
async function noneStore(version: string) {
  const t = await temp();
  (await openControlStore({ stateDir: t.dir })).close();
  const raw = new DatabaseSync(t.db);
  try {
    raw.exec("PRAGMA auto_vacuum=NONE; VACUUM;");
    raw.prepare("INSERT INTO meta(key,value) VALUES ('filler',?)").run("x".repeat(200_000));
    raw.exec("DELETE FROM meta WHERE key='filler'");
    raw.prepare("UPDATE meta SET value=? WHERE key='schemaVersion'").run(version);
    expect(pragma(raw, "auto_vacuum")).toBe(0);
    expect(pragma(raw, "freelist_count")).toBeGreaterThan(10);
  } finally { raw.close(); }
  return t;
}

function readBack(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return { mode: pragma(db, "auto_vacuum"), free: pragma(db, "freelist_count"), version: String((db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value: unknown }).value) }; }
  finally { db.close(); }
}

describe("auto_vacuum (retention remainder R1.5)", () => {
  it("a new store is born incremental, so the record prune can return its pages without a rewrite", async () => {
    // mutation (drop the pragma before initialSchema) -> red: mode 0.
    const t = await temp();
    try {
      (await openControlStore({ stateDir: t.dir })).close();
      expect(readBack(t.db).mode).toBe(2);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("a NONE store converts at its migrating open, after COMMIT: incremental, no free pages, migrated", async () => {
    // mutation (run the conversion inside the migration transaction, or not at all) -> red: VACUUM inside a transaction
    // fails (caught: mode stays 0), and without it the mode is 0 too.
    const t = await noneStore("26");
    try {
      (await openControlStore({ stateDir: t.dir })).close();
      expect(readBack(t.db)).toEqual({ mode: 2, free: 0, version: schemaVersion });
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });

  it("a conversion that fails leaves the store open and migrated, still NONE, and says so on stderr", async () => {
    // Why: the conversion is housekeeping; a full disk must not keep the panel from starting.
    // mutation (remove the try around the conversion) -> red: the open rejects.
    const t = await noneStore("26");
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { writes.push(String(chunk)); return true; });
    try {
      const store = await openControlStore({ stateDir: t.dir, convertAutoVacuum: () => { throw new Error("database or disk is full"); } });
      try { expect(pragma(store.db, "auto_vacuum")).toBe(0); } finally { store.close(); }
      expect(readBack(t.db)).toMatchObject({ mode: 0, version: schemaVersion });
      expect(writes).toContain("orca-control: auto_vacuum conversion failed: database or disk is full\n");
    } finally { spy.mockRestore(); await rm(t.root, { recursive: true, force: true }); }
  });

  it("a NONE store already at the current version is not rewritten at open (no VACUUM at an arbitrary start)", async () => {
    // mutation (convert at every open) -> red: the bytes change and the mode is 2.
    const t = await noneStore(schemaVersion);
    try {
      const before = createHash("sha256").update(await readFile(t.db)).digest("hex");
      (await openControlStore({ stateDir: t.dir })).close();
      expect(createHash("sha256").update(await readFile(t.db)).digest("hex")).toBe(before);
      expect(readBack(t.db).mode).toBe(0);
    } finally { await rm(t.root, { recursive: true, force: true }); }
  });
});
