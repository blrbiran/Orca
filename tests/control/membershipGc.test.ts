import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { applyArtifactReclaim, dryRunArtifactReclaim, dryRunArtifactsAt } from "../../src/control/artifactReclaim.js";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import type { ControlStore } from "../../src/control/store.js";
import { openTestStore } from "./fixtures/store.js";

vi.mock("node:fs", { spy: true });
const realLstat = (await vi.importActual<typeof fs>("node:fs")).lstatSync;

const now = Date.UTC(2026, 11, 5);
const retired = "acceptance-g-old";
const active = "acceptance-g-live";
const install = ({ db }: ControlStore) => { for (const object of groupMembershipObjects) db.exec(object.sql); };
const fact = "INSERT INTO derived_group_membership VALUES ('g-old','archived')";

async function fixture() {
  const h = await openTestStore();
  const { db, stateDir } = h.store;
  const data = (id: string) => join(stateDir, "artifacts", id, "data");
  for (const [groupId, id, mark] of [["g-old", retired, { at: now - 90 * 86_400_000, actor: "fixture" }], ["g-live", active, null]] as const) {
    db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)")
      .run(groupId, JSON.stringify({ status: "done", ...(mark === null ? {} : { archived: mark }) }));
    mkdirSync(join(data(id), ".."), { recursive: true, mode: 0o700 });
    writeFileSync(data(id), id, { mode: 0o600, flag: "wx" });
    db.prepare("INSERT INTO artifacts VALUES (?,?,?)").run(id, createHash("sha256").update(id).digest("hex"), JSON.stringify({ path: `artifacts/${id}/data` }));
  }
  return { ...h, data, plan: () => dryRunArtifactReclaim({ db, stateDir, now }) };
}

const carriers = [
  ["fact", fact],
  ["backfill cursor", "INSERT INTO derived_group_membership_state VALUES (1,1,'g-old',0)"],
  ["dirty key", "INSERT INTO derived_group_membership_dirty VALUES ('g-old')"],
] as const;

describe("membership GC qualification (#646)", () => {
  it.each(carriers)("a verified %s is not a holder of the artifact named by the group ID", async (_carrier, sql) => {
    const h = await fixture();
    try {
      const baseline = h.plan();
      expect(baseline.planned.map(row => row.artifactId)).toEqual([retired]);
      expect(baseline.skipped).toMatchObject([{ artifactId: active, reason: "group-not-archived" }]);
      install(h.store);
      h.store.db.exec(sql);
      expect(await dryRunArtifactsAt(h.store.stateDir, { now })).toEqual(baseline);
      expect(readFileSync(h.data(retired), "utf8")).toBe(retired);
      expect(readFileSync(h.data(active), "utf8")).toBe(active);
    } finally { await h.dispose(); }
  });

  it.each([
    { name: "partial inventory", setup: (s: ControlStore) => { install(s); s.db.exec(`DROP TRIGGER derived_group_membership_delete; ${fact}`); }, holder: "derived_group_membership" },
    { name: "complete inventory with an altered BLOB column", setup: (s: ControlStore) => { install(s); s.db.exec("ALTER TABLE derived_group_membership ADD COLUMN payload BLOB; INSERT INTO derived_group_membership VALUES ('unrelated','archived',CAST('g-old' AS BLOB))"); }, holder: "derived_group_membership" },
    { name: "external dependency", setup: (s: ControlStore) => { install(s); s.db.exec(`${fact}; CREATE VIEW old_reader AS SELECT id FROM derived_group_membership`); }, holder: "derived_group_membership" },
  ])("continues to scan a $name as a conservative holder", async ({ setup, holder }) => {
    const h = await fixture();
    try {
      setup(h.store);
      const plan = h.plan();
      expect(plan.planned).toEqual([]);
      expect(plan.skipped.find(row => row.artifactId === retired)?.reason).toBe(`held-by:${holder}`);
      expect(plan.scan.unclassified).toContain(holder);
    } finally { await h.dispose(); }
  });

  it("keeps the unknown holder without misclassifying the valid projection as a dependency", async () => {
    const h = await fixture();
    try {
      install(h.store);
      h.store.db.exec(`${fact}; CREATE TABLE derived_group_membership_extra(id BLOB); INSERT INTO derived_group_membership_extra VALUES (CAST('g-old' AS BLOB))`);
      const plan = h.plan();
      expect(plan.planned).toEqual([]);
      expect(plan.skipped.find(row => row.artifactId === retired)?.reason).toBe("held-by:derived_group_membership_extra");
      expect(plan.scan.unclassified).toEqual(["derived_group_membership_extra"]);
    } finally { await h.dispose(); }
  });

  it.each([false, true])("apply replans with the derived schema (new authoritative holder: %s)", async newHolder => {
    const h = await fixture();
    try {
      install(h.store);
      h.store.db.exec(fact);
      expect(h.plan().planned.map(row => row.artifactId)).toEqual([retired]);
      if (newHolder) h.store.db.prepare("UPDATE groups SET body=? WHERE id='g-live'").run(JSON.stringify({ attachment: retired }));
      const applied = applyArtifactReclaim(h.store, { now });
      expect(applied.removed.map(row => row.artifactId)).toEqual(newHolder ? [] : [retired]);
      expect(Boolean(h.store.db.prepare("SELECT 1 FROM artifacts WHERE id=?").get(retired))).toBe(newHolder);
      if (newHolder) expect(readFileSync(h.data(retired), "utf8")).toBe(retired);
      else expect(() => readFileSync(h.data(retired))).toThrow(/ENOENT/);
      expect(readFileSync(h.data(active), "utf8")).toBe(active);
    } finally { await h.dispose(); }
  });

  it("releases the preview's SQLite snapshot before reading artifact files", async () => {
    const h = await fixture();
    try {
      install(h.store);
      h.store.db.exec("PRAGMA busy_timeout=0");
      let attempted = false;
      let writeError: unknown;
      const spy = vi.spyOn(fs, "lstatSync").mockImplementation((...args: Parameters<typeof realLstat>) => {
        if (!attempted && (args[0] === h.data(active) || args[0] === h.data(retired))) {
          attempted = true;
          try { h.store.db.exec("CREATE TABLE committed_during_disk_scan(id TEXT)"); }
          catch (error) { writeError = error; }
        }
        return realLstat(...args);
      });
      try { expect((await dryRunArtifactsAt(h.store.stateDir, { now })).planned.map(row => row.artifactId)).toEqual([retired]); }
      finally { spy.mockRestore(); }
      expect(attempted).toBe(true);
      expect(writeError).toBeUndefined();
      expect(h.store.db.prepare("SELECT name FROM sqlite_schema WHERE name='committed_during_disk_scan'").get()?.name).toBe("committed_during_disk_scan");
    } finally { await h.dispose(); }
  });

  it("pins the schema before scanning holders in a standalone dry run", async () => {
    const h = await fixture();
    const prepare = DatabaseSync.prototype.prepare;
    let attempted = false;
    try {
      install(h.store);
      h.store.db.exec("PRAGMA busy_timeout=0");
      const seam = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
        if (!attempted && /^SELECT \* FROM (?:main\.)?"/.test(sql) && this !== h.store.db) {
          attempted = true;
          expect(() => h.store.db.exec("CREATE TABLE concurrent_schema(id TEXT)")).toThrow(/database is locked/);
        }
        return prepare.call(this, sql);
      });
      try { expect((await dryRunArtifactsAt(h.store.stateDir, { now })).planned.map(row => row.artifactId)).toEqual([retired]); }
      finally { seam.mockRestore(); }
      expect(attempted).toBe(true);
      h.store.db.exec("CREATE TABLE after_preview(id TEXT)");
    } finally { await h.dispose(); }
  });
});
