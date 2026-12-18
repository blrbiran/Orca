// #670 orphan GC, Slice B (spec §5, R2.9, R2.11, R3.3, R3.5): the automatic pass's guards, driven directly with an
// injected clock. Temp directories only (Rule 17).
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { orphanAutoBatch, orphanAutoInFlight, orphanAutoTick, ORPHAN_AUTO_BATCH, type OrphanAutoDeps } from "../../src/control/orphanAuto.js";
import { readAutoState, registryDigest, writeAutoState } from "../../src/control/orphanMeta.js";
import { registryKeysOf, type OrphanRegistry } from "../../src/control/orphanGc.js";

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 18);
const OLD = START - 90 * DAY;
const GONE = "gone-12345678";
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* closed */ } }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function world(groups: number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-orphan-auto-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  stores.push(store);
  const projects = join(root, "projects.json");
  writeFileSync(projects, JSON.stringify({ version: 1, projects: [{ id: "live.repo", name: "live", path: join(root, "repo") }] }));
  for (let g = 0; g < groups; g++) {
    store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(`g-${String(g).padStart(2, "0")}`, 1, 1, JSON.stringify({ status: "done", plan: { repoId: GONE }, archived: { at: OLD, actor: "human" } }));
  }
  let now = START;
  let registry: OrphanRegistry = registryKeysOf(projects);
  let stopped = false;
  const lines: string[] = [];
  const deps: OrphanAutoDeps = {
    store, registry: () => registry, gate: (fn) => fn(), serialize: (fn) => fn(), pinned: () => new Set(), now: () => now, stopped: () => stopped, log: (line) => lines.push(line),
  };
  const left = () => Number((store.db.prepare("SELECT count(*) AS n FROM groups").get() as { n: number }).n);
  return {
    store, deps, left, lines, projects,
    setNow: (at: number) => { now = at; }, setRegistry: (next: OrphanRegistry) => { registry = next; }, setStopped: (value: boolean) => { stopped = value; },
    /** Skip the registry and grace waits: the state a store reaches after weeks of passes. */
    trusted: () => {
      const state = readAutoState(store.db);
      state.registry = { accepted: registryDigest(registry.keys), pending: null, pendingPasses: 0 };
      for (let g = 0; g < groups; g++) state.seen[`g-${String(g).padStart(2, "0")}`] = { firstSeenAt: START - 40 * DAY, passes: 40 };
      store.transaction(() => writeAutoState(store.db, state));
    },
  };
}

describe("#670 automatic orphan reclaim", () => {
  // Mutations: count grace in passes only (no wall clock) -> deleted around day 5; in wall clock only -> deleted before the
  // registry is accepted; accept a new registry at once -> deleted from day 30 -> each red.
  it("deletes nothing until the registry was seen on three passes and the group was seen for the TTL and three passes", async () => {
    const w = await world(1);
    let deletedOn: number | null = null;
    for (let day = 0; day <= 40 && deletedOn === null; day++) {
      w.setNow(START + day * DAY);
      await orphanAutoBatch(w.deps);
      if (w.left() === 0) deletedOn = day;
    }
    // Days 0-1: the registry is pending (1/3, 2/3); day 2 accepts it and first sees the group; 30 days later it goes.
    expect(deletedOn).toBe(32);
    expect(readAutoState(w.store.db).lastPass?.deleted).toBe(1);
  });

  // Mutation: grace in wall-clock only -> a group seen for 40 days but on two passes is deleted -> red.
  it("a group seen long ago but on fewer than three passes is not eligible", async () => {
    const w = await world(1);
    w.trusted();
    const state = readAutoState(w.store.db);
    state.seen["g-00"] = { firstSeenAt: START - 40 * DAY, passes: 1 }; // this pass makes it 2
    w.store.transaction(() => writeAutoState(w.store.db, state));
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(1);
  });

  // Mutation: no hold seeding in the batch choice -> the held group takes a batch slot -> 9 deleted, not 10 -> red.
  it("a held group never takes a batch slot", async () => {
    const w = await world(11);
    w.trusted();
    w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)").run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { hold: ["g-00"] } }));
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(1);
  });

  it("a pass opens at most once a day, and `off` never opens one", async () => {
    const w = await world(1);
    w.trusted();
    w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)").run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { ttlDays: "off" } }));
    expect(orphanAutoTick(w.deps)).toBe(false);
    expect(w.left()).toBe(1);
    w.store.db.prepare("UPDATE orchestration_settings SET body=?").run(JSON.stringify({ maxRunningGroups: 3 }));
    const state = readAutoState(w.store.db);
    state.lastCompletedAt = START - 3_600_000; // an hour ago
    w.store.transaction(() => writeAutoState(w.store.db, state));
    expect(orphanAutoTick(w.deps)).toBe(false);
    w.setNow(START + DAY);
    expect(orphanAutoTick(w.deps)).toBe(true);
    // Detached: the round got control back at once; a second tick while it runs starts nothing.
    expect(orphanAutoTick(w.deps)).toBe(false);
    await orphanAutoInFlight(w.store);
    expect(w.left()).toBe(0);
  });

  // Mutation: one unbounded batch -> 25 deleted by the first call -> red.
  it("deletes at most one batch per round and closes the pass when nothing is left", async () => {
    const w = await world(25);
    w.trusted();
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(25 - ORPHAN_AUTO_BATCH);
    expect(readAutoState(w.store.db).open).not.toBeNull();
    await orphanAutoBatch(w.deps);
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(0);
    const state = readAutoState(w.store.db);
    expect([state.open, state.lastPass?.deleted]).toEqual([null, 25]);
  });

  // Mutation: advance `seen` on a changed registry -> a removed-then-restored project's groups age while untrusted -> red.
  it("a changed registry stops deletion and freezes `seen` until it is stable for three passes", async () => {
    const w = await world(1);
    w.trusted();
    const before = readAutoState(w.store.db).seen["g-00"];
    w.setRegistry({ ...registryKeysOf(w.projects), keys: new Set(["other-11111111"]) });
    await orphanAutoBatch(w.deps);
    const state = readAutoState(w.store.db);
    expect(w.left()).toBe(1);
    expect(state.lastPass?.note).toBe("registry-changed (1/3)");
    expect(state.seen["g-00"]).toEqual(before);
  });

  // Review S1 (R3.3 "consecutive"). Mutation: keep `pending`/`pendingPasses` when the accepted registry comes back -> the
  // second change counts as 2/3 -> red.
  it("the accepted registry coming back resets a pending change, so acceptance needs three consecutive passes", async () => {
    const w = await world(1);
    const state = readAutoState(w.store.db);
    state.registry = { accepted: registryDigest(registryKeysOf(w.projects).keys), pending: null, pendingPasses: 0 };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    const shrunk = { ...registryKeysOf(w.projects), keys: new Set(["other-11111111"]) };
    w.setRegistry(shrunk);
    w.setNow(START);
    await orphanAutoBatch(w.deps);
    expect(readAutoState(w.store.db).lastPass?.note).toBe("registry-changed (1/3)");
    w.setRegistry(registryKeysOf(w.projects));
    w.setNow(START + DAY);
    await orphanAutoBatch(w.deps);
    expect(readAutoState(w.store.db).registry).toMatchObject({ pending: null, pendingPasses: 0 });
    w.setRegistry(shrunk);
    w.setNow(START + 2 * DAY);
    await orphanAutoBatch(w.deps);
    expect(readAutoState(w.store.db).lastPass?.note).toBe("registry-changed (1/3)");
    expect(w.left()).toBe(1);
  });

  it("a hold keeps a group, and an unreadable registry records a failure and changes nothing", async () => {
    const w = await world(2);
    w.trusted();
    w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)").run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { hold: ["g-00"] } }));
    await orphanAutoBatch(w.deps);
    expect((w.store.db.prepare("SELECT id FROM groups").all() as Array<{ id: string }>).map((r) => r.id)).toEqual(["g-00"]);
    // A new day, the registry cannot be read: the tick's promise resolves, the failure is recorded, `seen` is untouched.
    w.setNow(START + 2 * DAY);
    const seen = readAutoState(w.store.db).seen;
    w.deps.registry = () => { throw Object.assign(new Error("projects file invalid"), { code: "orphan-registry-unreadable" }); };
    expect(orphanAutoTick(w.deps)).toBe(true);
    await orphanAutoInFlight(w.store);
    const state = readAutoState(w.store.db);
    expect(state.failure).toMatchObject({ code: "orphan-registry-unreadable" });
    expect(state.seen).toEqual(seen);
    expect(w.lines.at(-1)).toContain("orphan reclaim failed: orphan-registry-unreadable");
  });

  // Mutation: record a stop as a failure (closing the pass) -> the pass is closed and the group waits a day -> red.
  it("a stop between steps leaves the pass open and is not a failure; the next start completes it", async () => {
    const w = await world(1);
    w.trusted();
    let calls = 0;
    w.deps.stopped = () => ++calls > 2; // stops after the pass opened and the plan was made
    expect(orphanAutoTick(w.deps)).toBe(true);
    await orphanAutoInFlight(w.store);
    expect(w.left()).toBe(1);
    const state = readAutoState(w.store.db);
    expect([state.open === null, state.failure]).toEqual([false, null]);
    w.deps.stopped = () => false;
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(0);
  });

  // Mutation: record the apply's own stop as a failure -> the pass closes and a failure is recorded -> red.
  it("a stop inside the apply (before its file step) is not a failure either", async () => {
    const w = await world(1);
    w.trusted();
    let calls = 0;
    w.deps.stopped = () => ++calls > 3; // tick, after open, before apply: running; the apply's first check: stopped
    expect(orphanAutoTick(w.deps)).toBe(true);
    await orphanAutoInFlight(w.store);
    const state = readAutoState(w.store.db);
    expect([w.left(), state.open === null, state.failure]).toEqual([1, false, null]);
  });
});

describe("#670 Slice B wiring: the driver round starts the pass", () => {
  // Mutation: drop the driver's orphanReclaim call -> the round never starts a batch -> the group stays -> red.
  it("a round of a driver given orphanReclaim deletes an eligible orphan, detached", { timeout: 120_000 }, async () => {
    const { driverHarness } = await import("./fixtures/driverHarness.js");
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const store = t.h.store;
      const projects = join(t.h.root, "orphan-projects.json");
      writeFileSync(projects, JSON.stringify({ version: 1, projects: [] }));
      const registry = registryKeysOf(projects);
      const old = Date.now() - 90 * DAY;
      store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g-orphan", 1, 1, JSON.stringify({ status: "done", plan: { repoId: GONE }, archived: { at: old, actor: "human" } }));
      const state = readAutoState(store.db);
      state.registry = { accepted: registryDigest(registry.keys), pending: null, pendingPasses: 0 };
      state.seen["g-orphan"] = { firstSeenAt: old, passes: 40 };
      store.transaction(() => writeAutoState(store.db, state));
      t.deps.orphanReclaim = { registry: () => registry, serialize: (fn) => fn(), pinned: () => new Set() };
      const driver = t.driver();
      await driver.round();
      await orphanAutoInFlight(store);
      expect(store.db.prepare("SELECT id FROM groups WHERE id='g-orphan'").get()).toBeUndefined();
      expect(store.db.prepare("SELECT id FROM groups WHERE id='g'").get()).toBeDefined();
    } finally { await t.h.dispose(); }
  });
});
