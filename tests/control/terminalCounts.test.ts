import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { inspectGroupMembership, groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { liveTerminalCounts, terminalCounts, type TerminalCount } from "../../src/control/terminalCounts.js";
import { inspectTerminalCounts, terminalCountObjects } from "../../src/control/terminalCountsSchema.js";
import { dryRunArtifactsAt } from "../../src/control/artifactReclaim.js";
import { readControlSummary } from "../../src/panel/controlViews.js";
import { createOverviewFixtures } from "../panel/controlOverviewFixtures.js";
import { command, createHarness, GROUP } from "../panel/fixtures/controlPanel.js";

/**
 * #644 #646e (spec docs/superpowers/specs/2026-12-08-terminal-counts-and-web-open-read-design.md §4, §7): the Web's
 * terminal chips need exact counts without walking history. The rows ride on the membership turn; the reader counts them
 * through a covering index and classifies dirty keys live. What would make these red:
 *  · a stale row counted (dirty not excluded, fact-kind join removed, orphan not swept, reclassified-open row kept);
 *  · the backfill lane declaring itself complete early;
 *  · a refused terminal set taking the membership index down with it;
 *  · the body key drifting from what the summary shows for a readable group.
 */
const MODE = "verified-membership-snapshot" as const;
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* closed */ } }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempStore(): Promise<{ store: ControlStore; stateDir: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-terminal-counts-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir });
  stores.push(store);
  return { store, stateDir };
}

const ARCHIVED = { at: 1, actor: "t" }, CLOSED = { at: 1, actor: "t", kind: "closed" };
function body(id: string, repo: number, mark: object | null, requirement: boolean, clarifying: boolean): string {
  return JSON.stringify({
    groupId: id, status: clarifying ? "clarifying" : "done",
    ...(clarifying ? {} : { plan: { repoId: `repo-${repo}` } }),
    ...(requirement ? { requirement: { repoId: `repo-${clarifying ? repo : repo}` } } : {}),
    ...(mark === null ? {} : { archived: mark }),
  });
}
function drain(store: ControlStore): void {
  for (let i = 0; i < 200; i++) if (advanceGroupMembership(store).kind === "ready" && laneComplete(store)) return;
  throw new Error("never ready");
}
const laneComplete = (store: ControlStore) => store.db.prepare("SELECT complete FROM derived_group_terminal_state").get()?.complete === 1;
const indexed = (store: ControlStore) => readOnlySnapshot(store, () => terminalCounts(store, MODE));
const live = (store: ControlStore) => readOnlySnapshot(store, () => liveTerminalCounts(store));
/** Whether the read below can be answered from the index at all -- so a parity claim is not vacuously the live path. */
const indexable = (store: ControlStore) => store.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('derived_group_membership_state','derived_group_terminal_state')").get()!.n === 2
  && store.db.prepare(`SELECT 1 FROM derived_group_membership_state m, derived_group_terminal_state t WHERE m.complete=1 AND t.complete=1`).get() !== undefined;

describe("terminal counts through the index equal the live classification (#646e)", () => {
  it("over a random history of canonical-shaped and raw writes interleaved with partial turns", async () => {
    const { store } = await tempStore();
    let seed = 0x6467;
    const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
    let next = 0;
    const ids: string[] = [];
    let compared = 0;
    for (let step = 0; step < 900; step++) {
      const op = rand(12), id = ids.length === 0 ? null : ids[rand(ids.length)]!;
      if (op <= 2 || id === null) {
        const fresh = `g-${String(next++).padStart(4, "0")}`;
        const kind = rand(3);
        store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)")
          .run(fresh, rand(9) === 0 ? "{" : body(fresh, rand(4), kind === 0 ? null : kind === 1 ? ARCHIVED : CLOSED, rand(2) === 0, rand(3) === 0));
        ids.push(fresh);
      } else if (op === 3) store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=? AND json_valid(body)").run(JSON.stringify(ARCHIVED), id);
      else if (op === 4) store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=? AND json_valid(body)").run(JSON.stringify(CLOSED), id);
      else if (op === 5) store.db.prepare("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id=? AND json_valid(body)").run(id);
      else if (op === 6) store.db.prepare("UPDATE groups SET body=json_set(body,'$.plan.repoId',?) WHERE id=? AND json_valid(body)").run(`repo-${rand(4)}`, id);
      else if (op === 7) { store.db.prepare("DELETE FROM groups WHERE id=?").run(id); ids.splice(ids.indexOf(id), 1); }
      else if (op === 8) {
        // Same-id replacement (recursive triggers off): the old fact survives beside a dirty key.
        store.db.exec("PRAGMA foreign_keys=OFF");
        store.db.prepare("INSERT OR REPLACE INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)").run(id, body(id, rand(4), rand(2) === 0 ? ARCHIVED : null, rand(2) === 0, false));
        store.db.exec("PRAGMA foreign_keys=ON");
      } else if (op === 9) {
        const renamed = `${id}-r`;
        store.db.prepare("UPDATE groups SET id=? WHERE id=?").run(renamed, id);
        ids.splice(ids.indexOf(id), 1, renamed);
      } else advanceGroupMembership(store);
      if (indexable(store)) { compared += 1; expect(indexed(store), `step ${step}`).toEqual(live(store)); }
    }
    drain(store);
    expect(indexed(store)).toEqual(live(store));
    expect(compared).toBeGreaterThan(300);
    expect(live(store).length).toBeGreaterThan(4);
    // Orphans (DELETE, UPDATE of id) are swept, not only excluded: the table holds terminal live groups and nothing else.
    for (let i = 0; i < 20; i++) advanceGroupMembership(store);
    expect(store.db.prepare("SELECT count(*) AS n FROM derived_group_terminal t WHERE NOT EXISTS (SELECT 1 FROM groups g WHERE g.id=t.id)").get()!.n).toBe(0);
    expect(store.db.prepare("SELECT count(*) AS n FROM derived_group_terminal t JOIN derived_group_membership m ON m.id=t.id AND m.membership<>t.kind").get()!.n).toBe(0);
  });

  it("a build that clears a dirty key without knowing the table cannot surface its stale row", async () => {
    const { store } = await tempStore();
    store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g-a',0,1,?)").run(body("g-a", 1, ARCHIVED, false, false));
    drain(store);
    expect(indexed(store)).toEqual([{ repoId: "repo-1", kind: "archived", requirement: false, n: 1 }]);
    store.db.prepare("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='g-a'").run();
    // The rollback build's own turn: it writes the fact and clears the key, leaving this build's row as it was.
    store.db.exec("INSERT INTO derived_group_membership VALUES ('g-a','open'); DELETE FROM derived_group_membership_dirty");
    expect(indexed(store)).toEqual([]);
    expect(live(store)).toEqual([]);
  });

  it("a store already ready when the set arrives backfills it over several turns, answering live until then", async () => {
    const { store } = await tempStore();
    const insert = store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
    for (let i = 0; i < 300; i++) insert.run(`g-${String(i).padStart(3, "0")}`, body(`g-${i}`, i % 3, i % 2 === 0 ? ARCHIVED : CLOSED, i % 5 === 0, false));
    drain(store);
    for (const o of [...terminalCountObjects].reverse()) store.db.exec(`DROP ${o.kind} ${o.name}`);
    const expected = live(store);
    expect(advanceGroupMembership(store).kind).toBe("ready");
    expect(laneComplete(store)).toBe(false);
    expect(indexed(store)).toEqual(expected);
    const turns: boolean[] = [];
    for (let i = 0; i < 10 && !laneComplete(store); i++) { advanceGroupMembership(store); turns.push(laneComplete(store)); }
    expect(turns.length).toBeGreaterThan(1); // 300 terminal facts, 128 per turn
    expect(laneComplete(store)).toBe(true);
    expect(store.db.prepare("SELECT count(*) AS n FROM derived_group_terminal").get()!.n).toBe(300);
    expect(indexed(store)).toEqual(expected);
  });

  it("a drifted terminal set is refused alone: the membership index and its GC classification stay", async () => {
    const { store, stateDir } = await tempStore();
    store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g-a',0,1,?)").run(body("g-a", 1, CLOSED, true, false));
    drain(store);
    expect(inspectTerminalCounts(store.db)).toEqual(terminalCountObjects.map((o) => o.name));
    const gc = await dryRunArtifactsAt(stateDir, {});
    expect(gc.scan.unclassified).toEqual([]);
    // Any foreign object on the set (here an index the set never declares) is a drift: refused alone.
    store.db.exec("CREATE INDEX derived_group_terminal_by_kind ON derived_group_terminal(kind)");
    expect(inspectGroupMembership(store.db)).toEqual(groupMembershipObjects.map((o) => o.name));
    expect(advanceGroupMembership(store).kind).toBe("ready");
    expect(indexed(store)).toEqual([{ repoId: "repo-1", kind: "closed", requirement: true, n: 1 }]);
  });

  it("plans the indexed read by primary keys, never a scan of groups", async () => {
    const { store } = await tempStore();
    const insert = store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
    for (let i = 0; i < 50; i++) insert.run(`g-${i}`, body(`g-${i}`, i % 2, ARCHIVED, false, false));
    drain(store);
    const plans: string[] = [];
    const all = StatementSync.prototype.all;
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      if (!this.sourceSQL.startsWith("EXPLAIN")) for (const row of store.db.prepare(`EXPLAIN QUERY PLAN ${this.sourceSQL}`).all()) plans.push(String(row.detail));
      return all.apply(this, args as never);
    } as never);
    indexed(store);
    vi.restoreAllMocks();
    expect(plans.some((detail) => /derived_group_terminal|\bt\b/.test(detail))).toBe(true);
    expect(plans.filter((detail) => /^SCAN (groups|g)\b/.test(detail))).toEqual([]);
  });
});

const h = createHarness();
afterAll(() => h.dispose());
const { seedZeroQuestion } = createOverviewFixtures(h);

describe("the body key is what the summary shows for a readable group (#646e §7.1)", () => {
  it("repoId, kind and the requirement bit agree with /summary for terminal plan and requirement groups", async () => {
    const panel = await h.boot("terminal-key", await h.workspace(), {});
    const imported = await command(panel, "/api/control/groups/import-plan", { commandId: "import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    expect(imported.status).toBeLessThan(300);
    for (const id of ["r-archived", "r-closed", "r-open"]) seedZeroQuestion({ store: panel.store }, id);
    const mark = panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?");
    mark.run(JSON.stringify(ARCHIVED), GROUP);
    mark.run(JSON.stringify(ARCHIVED), "r-archived");
    mark.run(JSON.stringify(CLOSED), "r-closed");
    const summary = readControlSummary(panel.store, "e", null);
    expect(summary.unreadable ?? []).toEqual([]);
    const fromSummary = new Map<string, TerminalCount>();
    for (const group of summary.groups) {
      if (group.archived !== true) continue;
      const count = { repoId: group.repoId, kind: group.archiveKind ?? "archived", requirement: group.requirement !== undefined, n: 1 } as TerminalCount;
      const key = JSON.stringify([count.repoId, count.kind, count.requirement]);
      const prior = fromSummary.get(key);
      if (prior === undefined) fromSummary.set(key, count); else prior.n += 1;
    }
    expect(fromSummary.size).toBeGreaterThanOrEqual(2);
    const sortKey = (c: TerminalCount) => JSON.stringify([c.repoId, c.kind, c.requirement]);
    expect(liveTerminalCounts(panel.store).map(sortKey).sort()).toEqual([...fromSummary.values()].map(sortKey).sort());
    expect(liveTerminalCounts(panel.store).reduce((n, c) => n + c.n, 0)).toBe(3);
  });
});
