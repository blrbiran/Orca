/**
 * Tester #560 and #591 criterion 3 (spec docs/superpowers/specs/2026-12-02-control-db-retention-remainder-design.md §3.1,
 * Revision 1 R1.11 T1-T4): `orca gc --include-records` lists every table of the control store with its rows, bytes and
 * retention class, and the page facts; `status --disk` says the page facts, the auto_vacuum mode and the suite baselines.
 * Both read only. Rule 17: every store is a temp directory; nothing reads or writes the real ~/.orca.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { diskCheck } from "../../src/commands/status.js";
import { databaseReadout } from "../../src/control/databaseReadout.js";
import { dryRunRecordPrune } from "../../src/control/recordPrune.js";
import { formatRecords } from "../../src/commands/local/gc.js";
import { openTestStore } from "./fixtures/store.js";
import { cli } from "../commands/fixtures/fakePanel.js";

const pragma = (db: { prepare(sql: string): { get(): unknown } }, name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as object)[0]);

async function world() {
  const h = await openTestStore();
  const insert = h.store.db.prepare("INSERT INTO acceptance_suite_baselines(repo_id,base,command,setup_digest,reporter,state,tests,exit,source,observed_at) VALUES (?,?,?,?,'node-test-tap-v1','counted',?,'0','base-suite',1)");
  for (const base of ["a", "b", "c"]) insert.run("repo", base.repeat(40), "npm test", "d".repeat(64), 10);
  // Free pages: a large row written and deleted. The store is born incremental, so nothing returns them until a prune batch.
  h.store.db.prepare("INSERT INTO meta(key,value) VALUES ('filler',?)").run("x".repeat(200_000));
  h.store.db.exec("DELETE FROM meta WHERE key='filler'");
  return h;
}

const snapshot = (dir: string) => readdirSync(dir).sort().map((name) => {
  try { return `${name}:${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}`; } catch { return `${name}:dir`; }
});

describe("the database readout (retention remainder §3.1)", () => {
  it("gc --include-records --json lists every table with rows, bytes and class, and the page facts as PRAGMA reads them (T1)", async () => {
    // Why: #591 criterion 3 asks the suite baselines' policy to be visible in gc; the tester's next #560 decision needs bytes
    // per table. mutation (omit acceptance_suite_baselines from the readout) -> red.
    const h = await world();
    try {
      const s = h.store;
      const out = await cli(["gc", "--include-records", "--json"], s.stateDir);
      expect(out.code).toBe(0);
      const database = out.json().body.records.database;
      const tables = (s.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);
      expect(database.tables.map((t: { table: string }) => t.table).sort()).toEqual(tables);
      expect(database.tables.find((t: { table: string }) => t.table === "acceptance_suite_baselines")).toMatchObject({ rows: 3, retention: "kept", bytes: expect.any(Number) });
      expect(database.tables.find((t: { table: string }) => t.table === "activity").retention).toBe("capped");
      for (const t of database.tables) expect(t.bytes).toBeGreaterThan(0);
      expect(database).toMatchObject({ pageSize: pragma(s.db, "page_size"), pageCount: pragma(s.db, "page_count"), freePages: pragma(s.db, "freelist_count"), autoVacuum: "incremental" });
      expect(database.freeBytes).toBe(database.freePages * database.pageSize);
      const text = await cli(["gc", "--include-records"], s.stateDir);
      expect(text.stdout).toMatch(/\n    acceptance_suite_baselines 3 \S+ kept\n/);
    } finally { await h.dispose(); }
  });

  it("status --disk prints the free page count and bytes, the auto_vacuum mode and the suite baselines (T2)", async () => {
    // mutation (print page_count as the free count) -> red.
    const h = await world();
    try {
      const s = h.store;
      const free = pragma(s.db, "freelist_count");
      expect(free).toBeGreaterThan(10);
      const fact = (await diskCheck({ env: {}, stateDirFlag: s.stateDir, checkout: s.stateDir })).fact;
      expect(fact).toContain(`database pages ${pragma(s.db, "page_count")} of 4.0K, free ${free} (${(free * 4096 / 1024).toFixed(1)}K), auto_vacuum incremental, suite baselines 3 (kept)`);
    } finally { await h.dispose(); }
  });

  it("neither command changes a byte of the control directory (T3)", async () => {
    // mutation (open the readout's connection writable and run ANALYZE in it) -> red: sqlite_stat1 is written.
    const h = await world();
    try {
      const s = h.store;
      const before = snapshot(s.stateDir);
      expect((await cli(["gc", "--include-records", "--json"], s.stateDir)).code).toBe(0);
      await diskCheck({ env: {}, stateDirFlag: s.stateDir, checkout: s.stateDir });
      expect(snapshot(s.stateDir)).toEqual(before);
    } finally { await h.dispose(); }
  });

  it("without dbstat the bytes are unavailable (null), never 0 (T4)", async () => {
    // Why: a 0 reads as "this table is empty" (11-29 Correction). mutation (default bytes to 0) -> red.
    const h = await world();
    try {
      const db = h.store.db;
      const stub = { prepare: (sql: string) => { if (sql.includes("dbstat")) throw new Error("no such table: dbstat"); return db.prepare(sql); } };
      const readout = databaseReadout(stub);
      expect(readout.tables.length).toBeGreaterThan(50);
      for (const t of readout.tables) expect(t.bytes).toBeNull();
      expect(readout.tables.find((t) => t.table === "acceptance_suite_baselines")).toMatchObject({ rows: 3, retention: "kept" });
      const lines = formatRecords({ ...dryRunRecordPrune(db, Date.now()), database: readout });
      expect(lines).toContain("    acceptance_suite_baselines 3 bytes unavailable kept");
    } finally { await h.dispose(); }
  });
});
