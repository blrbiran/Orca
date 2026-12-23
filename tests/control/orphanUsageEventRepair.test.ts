import { schemaVersion } from "../../src/control/migrations.js";
// Spec 2026-12-18-orphan-gc-design.md R4 (#670): a usage event whose run is gone can never be applied and the current
// code cannot create one (foreign keys are on), so every writable open removes them; nothing else is touched.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fkViolations } from "../../src/control/orphanReclaim.js";
import { openControlStore } from "../../src/control/store.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });

/** A store with: run `kept` (whose group is missing: a non-usage violation), an event of `kept`, and an event of `gone`. */
async function seeded(): Promise<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-usage-repair-")));
  roots.push(root);
  const stateDir = join(root, "state");
  (await openControlStore({ stateDir })).close();
  const db = new DatabaseSync(join(stateDir, "control.sqlite"));
  try {
    db.exec("PRAGMA foreign_keys=OFF");
    db.prepare("INSERT INTO runs(id, group_id, work_item_id, generation, active, body) VALUES ('kept', 'no-such-group', 'T1', 1, 0, '{}')").run();
    const event = db.prepare("INSERT INTO usage_events(run_id, seq, payload_hash, body) VALUES (?, ?, 'h', '{}')");
    event.run("kept", 1);
    event.run("gone", 1);
    event.run("gone", 2);
  } finally { db.close(); }
  return stateDir;
}

const events = (db: DatabaseSync) => db.prepare("SELECT run_id, seq FROM usage_events ORDER BY run_id, seq").all().map((r) => `${r.run_id}#${r.seq}`);
const violations = (db: DatabaseSync) => db.prepare("PRAGMA foreign_key_check").all().map((r) => `${r.table}->${r.parent}`);

describe("usage events whose run is gone (#670 R4)", () => {
  // T-C1 + T-C3. Mutations: skip the statement at open -> gone#1/#2 survive, red; widen it to every violating table ->
  // the run `kept` (or its event) goes, red.
  it("a writable open removes them, leaves events of existing runs and other violations, and says so once", async () => {
    const stateDir = await seeded();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const store = await openControlStore({ stateDir });
    try {
      expect(events(store.db)).toEqual(["kept#1"]);
      expect(violations(store.db)).toEqual(["runs->groups"]);
      // gc --orphans still reports the other violation, never repairs it (I-C3).
      expect(fkViolations(store.db).map((row) => `${row.table}->${row.parent}`)).toEqual(["runs->groups"]);
    } finally { store.close(); }
    const lines = stderr.mock.calls.map(([chunk]) => String(chunk)).filter((line) => line.includes("#670"));
    expect(lines).toEqual(["orca-control: removed 2 usage events whose run is gone (#670)\n"]);
    stderr.mockClear();
    (await openControlStore({ stateDir })).close();
    expect(stderr.mock.calls.map(([chunk]) => String(chunk)).filter((line) => line.includes("#670"))).toEqual([]);
  });

  // T-C5. Mutation: run the DELETE before the maintenance return -> the read-only open throws, red.
  it("an inspect open succeeds and leaves the rows", async () => {
    const stateDir = await seeded();
    const store = await openControlStore({ stateDir, maintenance: "inspect" });
    try { expect(events(store.db)).toEqual(["gone#1", "gone#2", "kept#1"]); } finally { store.close(); }
  });

  // T-C6. Mutation: run the repair only on the no-migration branch -> the migrated store keeps gone#1/#2, red.
  it("a migration open ends repaired too", async () => {
    const stateDir = await seeded();
    const db = new DatabaseSync(join(stateDir, "control.sqlite"));
    try {
      // One version behind: the 27->28 step is IF NOT EXISTS, so it re-runs cleanly on this store.
      expect((db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value: string }).value).toBe(schemaVersion);
      db.prepare("UPDATE meta SET value='27' WHERE key='schemaVersion'").run();
    } finally { db.close(); }
    const store = await openControlStore({ stateDir });
    try {
      expect(events(store.db)).toEqual(["kept#1"]);
      expect((store.db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value: string }).value).toBe(schemaVersion);
    } finally { store.close(); }
  });
});
