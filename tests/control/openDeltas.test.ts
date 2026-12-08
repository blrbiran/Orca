import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { insertGroupInTransaction, writeGroupBody } from "../../src/control/groupWrites.js";
import { observeForeignCommits } from "../../src/control/openCursor.js";
import { readProjectionState } from "../../src/control/projectionJournal.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { currentTerminalCounts, liveTerminalCounts, terminalCounts } from "../../src/control/terminalCounts.js";

/**
 * #644 #646e open deltas (spec docs/superpowers/specs/2026-12-08-open-group-deltas-design.md §2.4, §4; criteria 2, 4, 6).
 * Why this matters: the Web's 2 s tick becomes a delta from a (generation, changeSeq) cursor, and the terminal chips'
 * counts are advanced over the journal instead of recounted. Either is only safe if (a) every write the journal cannot
 * see moves the generation, and (b) a count advanced id by id over the journal equals a recount. Red if:
 *  · a foreign connection's commit (raw UPDATE / DELETE / rowid REPLACE / unrelated table) leaves the generation alone;
 *  · the observer reads outside a snapshot;
 *  · the advance keeps an id's old bucket, or a rebuild drops dirty keys, a live-group check, or the fact-kind join.
 */
const MODE = "verified-membership-snapshot" as const;
const roots: string[] = [];
const closers: Array<{ close(): void }> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of closers.splice(0)) { try { c.close(); } catch { /* closed */ } }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempStore(): Promise<{ store: ControlStore; foreign: DatabaseSync }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-open-deltas-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir });
  closers.push(store);
  // As a raw sqlite3 session would be: foreign keys are off unless asked for (node:sqlite turns them on by default).
  const foreign = new DatabaseSync(join(stateDir, "control.sqlite"), { enableForeignKeyConstraints: false });
  closers.push(foreign);
  return { store, foreign };
}

const ARCHIVED = { at: 1, actor: "t" }, CLOSED = { at: 1, actor: "t", kind: "closed" };
function body(id: string, repo: number, mark: object | null, requirement: boolean, clarifying: boolean): string {
  return JSON.stringify({
    groupId: id, status: clarifying ? "clarifying" : "done",
    ...(clarifying ? {} : { plan: { repoId: `repo-${repo}` } }),
    ...(requirement ? { requirement: { repoId: `repo-${repo}` } } : {}),
    ...(mark === null ? {} : { archived: mark }),
  });
}
/** The generation a read snapshot observes (its first statement establishes the snapshot). */
const generation = (store: ControlStore) => readOnlySnapshot(store, () => { readProjectionState(store); return observeForeignCommits(store); });
const current = (store: ControlStore, mode = MODE) => readOnlySnapshot(store, () => { readProjectionState(store); return currentTerminalCounts(store, mode, observeForeignCommits(store)); });
const live = (store: ControlStore) => readOnlySnapshot(store, () => liveTerminalCounts(store));

describe("the generation counts commits the journal cannot see (criterion 2)", () => {
  it("moves once per foreign commit of any kind, never for this connection's own journaled writes", async () => {
    const { store, foreign } = await tempStore();
    store.transaction(() => {
      insertGroupInTransaction(store, "g-a", body("g-a", 1, null, false, false), { revision: 0, graphVersion: 1 });
      insertGroupInTransaction(store, "g-b", body("g-b", 1, null, false, false), { revision: 0, graphVersion: 1 });
    });
    const g0 = generation(store);
    writeGroupBody(store, "g-a", body("g-a", 1, ARCHIVED, false, false));
    advanceGroupMembership(store);
    expect(generation(store)).toBe(g0);
    const foreignWrites = [
      "UPDATE groups SET body=json_set(body,'$.archived',json('{\"at\":2,\"actor\":\"raw\"}')) WHERE id='g-b'",
      "INSERT OR REPLACE INTO groups(rowid,id,revision,graph_version,body) SELECT rowid,'g-c',0,1,body FROM groups WHERE id='g-b'",
      "DELETE FROM groups WHERE id='g-c'",
      "INSERT INTO meta(key,value) VALUES ('open-deltas-unrelated','1')",
    ];
    let expected = g0;
    for (const sql of foreignWrites) {
      foreign.exec(sql);
      expected += 1;
      expect(generation(store), sql).toBe(expected);
      expect(generation(store), `${sql} (stable once seen)`).toBe(expected);
    }
  });

  it("refuses to observe outside a transaction, where a commit could land between it and the reads", async () => {
    const { store } = await tempStore();
    expect(() => observeForeignCommits(store)).toThrow(/control-projection-transaction-missing/);
  });
});

describe("counts advanced over the journal equal a recount and the live oracle (criteria 4, 6)", () => {
  it("over a random history of journaled writes, membership turns and foreign writes", async () => {
    const { store, foreign } = await tempStore();
    let seed = 0x0de1;
    const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
    const ids: string[] = [];
    let next = 0, advanced = 0, compared = 0;
    const prepare = vi.spyOn(store.db, "prepare");
    const rebuilds = () => prepare.mock.calls.filter(([sql]) => /FROM main\.derived_group_terminal AS t|FROM main\.groups g`?$|FROM main\.groups g\b(?!.*WHERE)/s.test(String(sql)) && !/json_each/.test(String(sql))).length;
    for (let step = 0; step < 700; step++) {
      const op = rand(14), id = ids.length === 0 ? null : ids[rand(ids.length)]!;
      const mark = () => [null, ARCHIVED, CLOSED][rand(3)]!;
      if (op <= 2 || id === null) {
        const fresh = `g-${String(next++).padStart(4, "0")}`;
        store.transaction(() => insertGroupInTransaction(store, fresh, rand(12) === 0 ? "{" : body(fresh, rand(4), mark(), rand(2) === 0, rand(3) === 0), { revision: 0, graphVersion: 1 }));
        ids.push(fresh);
      } else if (op <= 6) writeGroupBody(store, id, body(id, rand(4), mark(), rand(2) === 0, rand(4) === 0));
      else if (op === 7) writeGroupBody(store, id, rand(2) === 0 ? "{" : body(id, rand(4), mark(), false, false));
      else if (op === 8 && rand(4) === 0) {
        // Foreign writes the journal never sees: they must move the generation, so the next read rebuilds.
        const kind = rand(3);
        if (kind === 0) foreign.prepare("UPDATE groups SET body=? WHERE id=?").run(body(id, rand(4), mark(), false, false), id);
        else if (kind === 1) { foreign.prepare("DELETE FROM groups WHERE id=?").run(id); ids.splice(ids.indexOf(id), 1); }
        else {
          // Onto another row's rowid: with recursive triggers off no delete trigger fires, so the replaced id's fact
          // and terminal row survive, not dirty -- only the live-group join keeps them out of a rebuild.
          const fresh = `g-${String(next++).padStart(4, "0")}`;
          foreign.prepare("INSERT OR REPLACE INTO groups(rowid,id,revision,graph_version,body) SELECT rowid,?,0,1,? FROM groups WHERE id=?")
            .run(fresh, body(fresh, rand(4), ARCHIVED, false, false), id);
          ids.splice(ids.indexOf(id), 1, fresh);
        }
      } else advanceGroupMembership(store);
      if (rand(3) !== 0) {
        const before = rebuilds();
        const counts = current(store);
        if (rebuilds() === before) advanced += 1;
        compared += 1;
        expect(counts, `step ${step}`).toEqual(live(store));
      }
    }
    for (let i = 0; i < 300; i++) advanceGroupMembership(store);
    expect(current(store)).toEqual(live(store));
    expect(readOnlySnapshot(store, () => terminalCounts(store, MODE))).toEqual(live(store));
    expect(compared).toBeGreaterThan(300);
    expect(advanced, "most reads advance rather than rebuild").toBeGreaterThan(compared / 2);
    expect(live(store).length).toBeGreaterThan(4);
  });

  it("a rebuild never counts a row an unaware build left stale: fact open, or fact of another kind", async () => {
    const { store, foreign } = await tempStore();
    store.transaction(() => {
      insertGroupInTransaction(store, "g-a", body("g-a", 1, ARCHIVED, false, false), { revision: 0, graphVersion: 1 });
      insertGroupInTransaction(store, "g-b", body("g-b", 2, CLOSED, true, false), { revision: 0, graphVersion: 1 });
    });
    for (let i = 0; i < 20; i++) advanceGroupMembership(store);
    expect(current(store)).toEqual(live(store));
    expect(live(store).reduce((n, c) => n + c.n, 0)).toBe(2);
    // The unaware build: it rewrites the bodies, classifies them itself and clears the dirty keys, leaving our rows.
    foreign.exec(`UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='g-a';
      UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"t"}')) WHERE id='g-b';
      INSERT OR REPLACE INTO derived_group_membership VALUES ('g-a','open'),('g-b','archived');
      DELETE FROM derived_group_membership_dirty;`);
    expect(store.db.prepare("SELECT id, kind FROM derived_group_terminal ORDER BY id").all().map(r => [r.id, r.kind]))
      .toEqual([["g-a", "archived"], ["g-b", "closed"]]);
    expect(current(store)).toEqual(live(store));
    expect(current(store)).toEqual([{ repoId: "repo-2", kind: "archived", requirement: true, n: 1 }]);
  });
});
