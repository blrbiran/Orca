import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { readGroupSnapshot } from "../../src/panel/groupReadSnapshot.js";
import { openControlStore, type ControlStore } from "../../src/control/store.js";

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-run-index-")));
  return join(root, "control");
}

function seed(store: ControlStore) {
  const { db } = store;
  const group = db.prepare("INSERT INTO groups(id,revision,graph_version,projection_seq,body) VALUES (?,0,1,0,'{}')");
  const insert = db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'task',?,?,?)");
  store.transaction(() => {
    group.run("target");
    group.run("other");
    insert.run("z-historical", "target", 1, 0, '{"tag":"history"}');
    insert.run("other-group", "other", 1, 0, '{}');
    insert.run("a-active", "target", 2, 1, '{}');
    insert.run("m-corrupt", "target", 1, 0, '{');
  });
}

it("seeks by group for the actual snapshot without excluding inactive runs or sorting their history", async () => {
  const store = await openControlStore({ stateDir: await fixture() });
  try {
    seed(store);
    const plans: string[] = [];
    const all = StatementSync.prototype.all;
    const spy = vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      if (this.sourceSQL.startsWith("SELECT ") && this.sourceSQL.includes(" FROM runs WHERE ")) {
        const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${this.sourceSQL}`);
        plans.push(...all.apply(plan, args as never).map(row => String(row.detail)));
      }
      return all.apply(this, args as never);
    } as never);
    let snapshot;
    try { snapshot = readGroupSnapshot(store, "target"); } finally { spy.mockRestore(); }
    expect(snapshot.runsByRowid.map(row => [row.id, row.group_id, row.active, row.body])).toEqual([
      ["z-historical", "target", 0, '{"tag":"history"}'], ["a-active", "target", 1, '{}'], ["m-corrupt", "target", 0, "{"],
    ]);
    expect(snapshot.decodeRun("m-corrupt")).toEqual({ ok: false, error: expect.any(SyntaxError) });
    expect(snapshot.decodeRun("other-group")).toBeUndefined();
    expect(plans.some(detail => /SEARCH runs USING INDEX runs_by_group \(group_id=\?\)/.test(detail)), plans.join("\n")).toBe(true);
    expect(plans.filter(detail => /SCAN runs\b|TEMP B-TREE/.test(detail))).toEqual([]);
  } finally { store.close(); }
});

it("reinstates the derived index only on writable reopen without migrating the store", async () => {
  const stateDir = await fixture();
  const first = await openControlStore({ stateDir });
  const versionOf = ({ db }: ControlStore) => db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()?.value;
  const indexOf = ({ db }: ControlStore) => db.prepare("SELECT rootpage FROM sqlite_master WHERE type='index' AND name='runs_by_group'").get()?.rootpage;
  const version = versionOf(first);
  try {
    seed(first);
    // Model a compatible store written before the derived index existed.
    first.db.exec("DROP INDEX IF EXISTS runs_by_group");
  } finally { first.close(); }
  const inspect = await openControlStore({ stateDir, maintenance: "inspect" });
  try {
    expect(indexOf(inspect)).toBeUndefined();
    expect(readGroupSnapshot(inspect, "target").runsByRowid.map(row => row.id)).toEqual(["z-historical", "a-active", "m-corrupt"]);
  } finally { inspect.close(); }
  let page;
  for (const alreadyIndexed of [false, true]) {
    const store = await openControlStore({ stateDir });
    try {
      expect(versionOf(store)).toBe(version);
      expect(readGroupSnapshot(store, "target").runsByRowid.map(row => row.id)).toEqual(["z-historical", "a-active", "m-corrupt"]);
      expect(indexOf(store)).toEqual(expect.any(Number));
      if (alreadyIndexed) expect(indexOf(store)).toBe(page);
      else page = indexOf(store);
    } finally { store.close(); }
  }
});
