import { describe, expect, it, vi } from "vitest";
import * as membership from "../../src/control/groupMembershipSchema.js";
import { openTestStore } from "./fixtures/store.js";

async function fixture() {
  const h = await openTestStore();
  h.store.db.exec(`INSERT INTO groups(id,revision,graph_version,body) VALUES ('g1',2,1,'{"status":"done"}');
    CREATE TABLE derived_group_membership_archive(payload TEXT); INSERT INTO derived_group_membership_archive VALUES ('not owned by Orca');`);
  const rows = () => h.store.db.prepare("SELECT id,revision,graph_version,CAST(body AS BLOB) AS body FROM groups").all();
  return { ...h, rows, before: rows() };
}

function install(db: Awaited<ReturnType<typeof fixture>>["store"]["db"]) {
  for (const obj of membership.groupMembershipObjects) db.exec(obj.sql);
}

describe("membership exit owns only its exact projection", () => {
  it("removes the registered schema, leaves unrelated objects and authoritative bytes intact, and is repeatable", async () => {
    const h = await fixture();
    try {
      expect(typeof membership.removeGroupMembership).toBe("function");
      install(h.store.db);
      h.store.db.exec("UPDATE groups SET body=body WHERE id='g1'");
      expect(h.store.db.prepare("SELECT id FROM derived_group_membership_dirty").get()?.id).toBe("g1");
      const meta = h.store.db.prepare("SELECT key,value FROM meta ORDER BY key").all();
      expect(membership.removeGroupMembership(h.store)).toEqual(membership.groupMembershipObjects.map(o => o.name));
      expect(membership.removeGroupMembership(h.store)).toEqual([]);
      expect(h.rows()).toEqual(h.before);
      expect(h.store.db.prepare("SELECT payload FROM derived_group_membership_archive").get()?.payload).toBe("not owned by Orca");
      expect(h.store.db.prepare("SELECT key,value FROM meta ORDER BY key").all()).toEqual(meta);
      expect(h.store.db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'derived_group_membership*'").all()).toEqual([{ name: "derived_group_membership_archive" }]);
    } finally { await h.dispose(); }
  });

  it("refuses a different definition under an owned name before dropping anything", async () => {
    const h = await fixture();
    try {
      h.store.db.exec("CREATE TABLE derived_group_membership(payload TEXT); INSERT INTO derived_group_membership VALUES ('do not delete')");
      expect(() => membership.removeGroupMembership(h.store)).toThrow(/membership-exit-schema.*derived_group_membership/);
      expect(h.store.db.prepare("SELECT payload FROM derived_group_membership").get()?.payload).toBe("do not delete");
    } finally { await h.dispose(); }
  });

  it("rolls back a drop that already took effect if the next one fails", async () => {
    const h = await fixture();
    try {
      const db = h.store.db;
      install(db);
      db.exec("INSERT INTO derived_group_membership VALUES ('g1','open')");
      const exec = db.exec.bind(db);
      let count = 0;
      const seam = vi.spyOn(db, "exec").mockImplementation(sql => {
        if (sql.startsWith("DROP ") && ++count === 2) {
          expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='derived_group_membership_delete'").get()).toBeUndefined();
          throw new Error("injected second DROP failure");
        }
        exec(sql);
      });
      try { expect(() => membership.removeGroupMembership(h.store)).toThrow("injected second DROP failure"); }
      finally { seam.mockRestore(); }
      expect(count).toBe(2);
      expect(membership.inspectGroupMembership(db)).toEqual(membership.groupMembershipObjects.map(o => o.name));
      expect(db.prepare("SELECT membership FROM derived_group_membership").get()?.membership).toBe("open");
      expect(h.rows()).toEqual(h.before);
    } finally { await h.dispose(); }
  });

  it.each([
    ["foreign data", `CREATE TABLE user_records(id TEXT REFERENCES [DERIVED_GROUP_MEMBERSHIP] (id) ON DELETE CASCADE);
      INSERT INTO user_records VALUES ('g1')`, "user_records"],
    ["dependent view", `CREATE VIEW user_view AS SELECT * FROM [DERIVED_GROUP_MEMBERSHIP]`, "user_view"],
    ["dependent index", `CREATE INDEX user_index ON derived_group_membership(id)`, "user_index"],
  ])("refuses %s and leaves membership available", async (_case, ddl, name) => {
    const h = await fixture();
    try {
      install(h.store.db);
      h.store.db.exec(`INSERT INTO derived_group_membership VALUES ('g1','open'); ${ddl}`);
      expect(() => membership.removeGroupMembership(h.store)).toThrow(new RegExp(`membership-exit-dependency.*${name}`));
      expect(h.store.db.prepare("SELECT membership FROM derived_group_membership WHERE id='g1'").get()?.membership).toBe("open");
      expect(h.rows()).toEqual(h.before);
    } finally { await h.dispose(); }
  });
});
