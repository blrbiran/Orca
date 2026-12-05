import { afterEach, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import { openTestStore } from "./fixtures/store.js";

const stores: Array<Awaited<ReturnType<typeof openTestStore>>> = [];
afterEach(async () => {
  for (const entry of stores.splice(0)) await entry.dispose();
});

async function fixture() {
  const entry = await openTestStore();
  stores.push(entry);
  return entry.store;
}

const terminal = JSON.stringify({ archived: { at: 1, actor: "fixture" } });
const facts = "SELECT id,membership FROM derived_group_membership ORDER BY id COLLATE BINARY";
const state = "SELECT after_id,complete FROM derived_group_membership_state WHERE singleton=1";
const dirty = "SELECT id FROM derived_group_membership_dirty ORDER BY id COLLATE BINARY";

it("limits each committed turn and advances backfill under an occupied dirty lane", async () => {
  const store = await fixture();
  const insert = store.db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?,0,1,?)");
  for (let i = 0; i < 140; i++) insert.run(`m-${String(i).padStart(3, "0")}`, terminal);
  expect(advanceGroupMembership(store)).toEqual({ kind: "pending", visited: 0 });
  expect(store.db.prepare(state).get()).toEqual({ after_id: null, complete: 0 });
  expect(advanceGroupMembership(store)).toEqual({ kind: "pending", visited: 128 });
  expect(store.db.prepare(state).get()).toEqual({ after_id: "m-127", complete: 0 });
  for (let i = 0; i < 65; i++) insert.run(`a-${String(i).padStart(3, "0")}`, "{}");
  expect(advanceGroupMembership(store)).toEqual({ kind: "pending", visited: 76 });
  expect(store.db.prepare(state).get()).toEqual({ after_id: "m-139", complete: 1 });
  expect(store.db.prepare(dirty).all()).toEqual([{ id: "a-064" }]);
  expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 1 });
  expect(store.db.prepare(facts).all()).toHaveLength(205);
  expect(store.db.prepare("SELECT membership FROM derived_group_membership WHERE id='a-064'").get()).toEqual({ membership: "open" });
});

it("keeps the shared classification and restores both lanes after an interrupted transaction", async () => {
  const store = await fixture();
  const insert = store.db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?,0,1,?)");
  insert.run("z", terminal);
  expect(advanceGroupMembership(store).kind).toBe("pending");
  insert.run("A", '{"flow":{"role":false}}');
  insert.run("a", '{"archived":null}');
  insert.run("b", '{"archived":{"at":1,"actor":"fixture","kind":"closed"}}');
  const prepare = store.db.prepare.bind(store.db);
  const inject = vi.spyOn(store.db, "prepare").mockImplementation((sql) => {
    if (sql.startsWith("UPDATE derived_group_membership_state SET after_id")) throw new Error("interrupted before checkpoint");
    return prepare(sql);
  });
  try { expect(() => advanceGroupMembership(store)).toThrow("interrupted before checkpoint"); }
  finally { inject.mockRestore(); }
  expect(store.db.prepare(facts).all()).toEqual([]);
  expect(store.db.prepare(state).get()).toEqual({ after_id: null, complete: 0 });
  expect(store.db.prepare(dirty).all()).toEqual([{ id: "A" }, { id: "a" }, { id: "b" }]);
  expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 4 });
  expect(store.db.prepare(facts).all()).toEqual([
    { id: "A", membership: "not-a-card" }, { id: "a", membership: "diagnostic" },
    { id: "b", membership: "closed" }, { id: "z", membership: "archived" },
  ]);
  expect(store.db.prepare(dirty).all()).toEqual([]);
});

it("cannot advance a malformed group key or overwrite an unrelated schema definition", async () => {
  const store = await fixture();
  store.db.exec(groupMembershipObjects[0].sql);
  const inventory = "SELECT sql FROM sqlite_schema WHERE name GLOB 'derived_group_membership*' ORDER BY name";
  const partial = store.db.prepare(inventory).all();
  expect(advanceGroupMembership(store)).toMatchObject({ kind: "refused", reason: "membership-exit-schema" });
  expect(store.db.prepare(inventory).all()).toEqual(partial);
  store.db.exec("DROP TABLE derived_group_membership; CREATE VIEW outside_reader AS SELECT id FROM derived_group_membership");
  expect(advanceGroupMembership(store)).toMatchObject({ kind: "refused", reason: "membership-exit-dependency" });
  expect(store.db.prepare(inventory).all()).toEqual([]);
  store.db.exec("DROP VIEW outside_reader");
  expect(advanceGroupMembership(store).kind).toBe("pending");
  store.db.exec("INSERT INTO groups(id, revision, graph_version, body) VALUES ('valid',0,1,'{}'),(CAST(x'7aff' AS TEXT),0,1,'{}')");
  expect(advanceGroupMembership(store)).toMatchObject({ kind: "refused", reason: "membership-key-invalid" });
  expect(store.db.prepare(state).get()).toEqual({ after_id: null, complete: 0 });
  expect(store.db.prepare(facts).all()).toEqual([]);
  expect(store.db.prepare("SELECT hex(id) AS key FROM derived_group_membership_dirty ORDER BY id").all()).toEqual([
    { key: "76616C6964" }, { key: "7AFF" },
  ]);
});
