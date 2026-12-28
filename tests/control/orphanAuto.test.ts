// #670 orphan GC, Slice B (spec §5, R2.9, R2.11, R3.5, R5): the automatic pass's guards, driven directly with an
// injected clock. Temp directories only (Rule 17).
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { formatOrphanGc } from "../../src/commands/local/gc.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { orphanAutoBatch, orphanAutoInFlight, orphanAutoTick, ORPHAN_AUTO_BATCH, type OrphanAutoDeps } from "../../src/control/orphanAuto.js";
import { ORPHAN_AUTO_META_KEY, readAutoState, writeAutoState } from "../../src/control/orphanMeta.js";
import { dryRunOrphansAt, recordRegistry, registryKeysOf, type OrphanRegistry } from "../../src/control/orphanGc.js";
import { writeArtifact } from "../../src/control/archive.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { loadScaledMs } from "../helpers/loadScale.js";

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
    /** Skip the grace wait: the state a store reaches after weeks of passes. */
    trusted: () => {
      const state = readAutoState(store.db);
      for (let g = 0; g < groups; g++) state.seen[`g-${String(g).padStart(2, "0")}`] = { firstSeenAt: START - 40 * DAY, passes: 40 };
      store.transaction(() => writeAutoState(store.db, state));
    },
  };
}

function note(store: ControlStore, id: string, text: string): void {
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.note',?) WHERE id=?").run(text, id);
}

describe("#670 automatic orphan reclaim", () => {
  // T-R5.1. Mutations: reinstate a registry wait before `seen` starts (deleted on day 32) -> red; count grace in passes
  // only (deleted around day 2) -> red; drop the wall-clock term -> red (still present on day 29 fails).
  it("from an empty state the first pass starts the clock, and the group goes exactly one TTL later", async () => {
    const w = await world(1);
    let deletedOn: number | null = null;
    for (let day = 0; day <= 40 && deletedOn === null; day++) {
      w.setNow(START + day * DAY);
      await orphanAutoBatch(w.deps);
      if (day === 0) expect(readAutoState(w.store.db).seen["g-00"]).toEqual({ firstSeenAt: START, passes: 1 });
      if (day === 29) expect(w.left()).toBe(1);
      if (w.left() === 0) deletedOn = day;
    }
    expect(deletedOn).toBe(30);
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

  // Mutation: slice group IDs before computing shared ownership -> both batches refuse, leaving all 11 groups.
  it("reclaims eleven linked orphans in one export without cutting a shared row", async () => {
    const w = await world(11);
    w.trusted();
    const edge = w.store.db.prepare("INSERT INTO group_edges(from_group,to_group,body) VALUES (?,?,'{}')");
    for (const [a, b] of [["00", "01"], ["01", "02"], ["02", "03"], ["03", "04"], ["04", "05"],
      ["05", "06"], ["06", "07"], ["07", "08"], ["08", "09"], ["09", "10"]]) edge.run(`g-${a}`, `g-${b}`);
    const result = await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(0);
    expect(result?.rows).toMatchObject({ groups: 11, group_edges: 10 });
    expect(w.store.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const db = new DatabaseSync(result!.exportPath!, { readOnly: true });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM group_edges").get()).toEqual({ n: 10 });
      expect(db.prepare("SELECT count(*) AS n FROM groups").get()).toEqual({ n: 11 });
    } finally { db.close(); }
  });

  // Mutation: treat a directional dependency like a co-owner or sort before dependencies -> no singleton can lead this chain.
  it("reclaims one-way references holder-first, across batches", async () => {
    const w = await world(12);
    w.trusted();
    for (let i = 1; i < 12; i++) {
      const id = `g-${String(i).padStart(2, "0")}`, target = `g-${String(i - 1).padStart(2, "0")}`;
      w.store.db.prepare("UPDATE groups SET body=json_set(body,'$.note',?) WHERE id=?").run(`See ${target}`, id);
    }
    const batches: string[][] = [];
    for (let i = 0; i < 12; i++) {
      const result = await orphanAutoBatch(w.deps);
      batches.push((result?.groups ?? []).map(g => g.groupId));
    }
    expect(batches).toEqual([["g-11"], ["g-10"], ["g-09"], ["g-08"], ["g-07"], ["g-06"],
      ["g-05"], ["g-04"], ["g-03"], ["g-02"], ["g-01"], ["g-00"]]);
    expect(w.left()).toBe(0);
  });

  // Mutation: stop on the first unit that cannot fit an empty pass -> the unrelated group never goes.
  it("leaves an oversized shared unit intact without trying its members before unrelated work", async () => {
    const w = await world(202);
    w.trusted();
    const ids = (w.store.db.prepare("SELECT id FROM groups ORDER BY id").all() as { id: string }[]).map(row => row.id);
    const edge = w.store.db.prepare("INSERT INTO group_edges(from_group,to_group,body) VALUES (?,?,'{}')");
    for (let i = 1; i < 201; i++) edge.run(ids[i - 1]!, ids[i]!);
    const result = await orphanAutoBatch(w.deps);
    expect(result?.groups.map(g => g.groupId)).toEqual(["g-99"]);
    expect(w.left()).toBe(201);
    expect(result?.skipped.some(skip => skip.reason === "auto-unit-too-large" && skip.detail === "groups 201 > 200")).toBe(true);
  });

  it("clears one-way artifact references holder-first, rather than packing the target with the holder", async () => {
    const w = await world(2);
    w.trusted();
    note(w.store, "g-01", "fixture-holder-artifact");
    await writeArtifact(w.store, "fixture-holder-artifact", Buffer.from("names g-00"));
    expect((await orphanAutoBatch(w.deps))?.groups.map(g => g.groupId)).toEqual(["g-01"]);
    expect((await orphanAutoBatch(w.deps))?.groups.map(g => g.groupId)).toEqual(["g-00"]);
  });

  // Mutation: schedule from rows alone -> a cycle in artifacts straddles the ten-group batch.
  it("reclaims a transitive artifact cycle together and leaves unrelated work for the next batch", async () => {
    const w = await world(12);
    w.trusted();
    note(w.store, "g-00", "fixture-left-artifact");
    note(w.store, "g-11", "fixture-right-artifact");
    await writeArtifact(w.store, "fixture-left-artifact", Buffer.from("links fixture-middle-artifact"));
    await writeArtifact(w.store, "fixture-middle-artifact", Buffer.from("names g-11"));
    await writeArtifact(w.store, "fixture-right-artifact", Buffer.from("names g-00"));
    const first = await orphanAutoBatch(w.deps);
    expect(first?.groups.map(g => g.groupId)).toEqual(["g-00", "g-01", "g-02", "g-03", "g-04", "g-05", "g-06", "g-07", "g-08", "g-11"]);
    expect(first?.artifacts.items.map(item => item.artifactId).sort()).toEqual(["fixture-left-artifact", "fixture-middle-artifact", "fixture-right-artifact"]);
    expect(w.left()).toBe(2);
  });

  it("keeps a target named by an externally retained artifact and still reclaims independent groups", async () => {
    const w = await world(3);
    w.trusted();
    w.store.db.prepare("UPDATE groups SET body=json_set(body,'$.plan.repoId',?) WHERE id='g-02'").run(controlRepoKey("live.repo"));
    note(w.store, "g-02", "fixture-live-artifact");
    await writeArtifact(w.store, "fixture-live-artifact", Buffer.from("names g-00"));
    expect((await orphanAutoBatch(w.deps))?.groups.map(g => g.groupId)).toEqual(["g-01"]);
    expect(w.store.db.prepare("SELECT id FROM groups ORDER BY id").all()).toEqual([{ id: "g-00" }, { id: "g-02" }]);
    expect(w.store.db.prepare("SELECT id FROM artifacts").all()).toEqual([{ id: "fixture-live-artifact" }]);
  });

  // Mutation: omit the surviving receipt's reverse dependency -> a now-unknown root leaves the other group held for good.
  it("does not turn a retiring outbox root into an unknown holder of a shared artifact", async () => {
    const w = await world(11);
    w.trusted();
    for (const id of ["g-00", "g-10"]) {
      w.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'T1',1,0,?)")
        .run(`run-${id}`, id, JSON.stringify({ state: "settled", endedAt: OLD, drive: { cleanedUp: true, publishError: null }, artifacts: ["fixture-shared-artifact"] }));
      w.store.db.prepare("INSERT INTO outbox(id,kind,body) VALUES (?,'report',?)").run(`report:${id}`, JSON.stringify({ groupId: id, artifact: "fixture-shared-artifact" }));
    }
    await writeArtifact(w.store, "fixture-shared-artifact", Buffer.from("no group references in these bytes"));
    const result = await orphanAutoBatch(w.deps);
    expect(result?.groups.map(g => g.groupId), JSON.stringify(result?.skipped)).toContain("g-10");
    expect(w.store.db.prepare("SELECT id FROM artifacts").all()).toEqual([]);
    expect(await orphanAutoBatch(w.deps)).not.toBeNull();
    expect(w.left()).toBe(0);
    expect(w.store.db.prepare("SELECT count(*) AS n FROM outbox").get()).toEqual({ n: 2 });
  });

  it("diagnoses row-heavy automatic deferral without removing the group from manual preview", async () => {
    const w = await world(2);
    w.trusted();
    recordRegistry(w.store, w.projects);
    w.store.db.prepare("WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<20000) INSERT INTO activity(group_id,at,kind,body) SELECT 'g-00',?,'fixture','{}' FROM nums").run(OLD);
    const preview = await dryRunOrphansAt(w.store.stateDir, { now: START, olderThanDays: 30 });
    expect(preview.groups.map(g => g.groupId)).toEqual(["g-00", "g-01"]);
    expect(preview.auto?.outlook.find(item => item.groupId === "g-00")).toEqual({ groupId: "g-00", held: "auto-unit-too-large: rows 20001 > 20000" });
    const text = formatOrphanGc(preview, { stateDir: w.store.stateDir, options: { olderThanDays: 30 } });
    // Mutation: hide the detailed planner's observed hold behind a link to doctor (which cannot know it).
    expect(text).toContain("g-00 (auto-unit-too-large: rows 20001 > 20000)");
    expect(text).not.toContain("held whatever the age");
    expect((await orphanAutoBatch(w.deps))?.groups.map(g => g.groupId)).toEqual(["g-01"]);
    expect(w.left()).toBe(1);
  });

  it("reports the shared snapshot found inside a retained artifact", async () => {
    const w = await world(2);
    w.trusted();
    recordRegistry(w.store, w.projects);
    w.store.db.prepare("UPDATE groups SET body=json_set(body,'$.plan.repoId',?) WHERE id='g-01'").run(controlRepoKey("live.repo"));
    const hash = "a".repeat(64);
    w.store.db.prepare("INSERT INTO execution_snapshots(hash,group_id,body) VALUES (?,'g-00','{}')").run(hash);
    note(w.store, "g-01", "fixture-live-artifact");
    await writeArtifact(w.store, "fixture-live-artifact", Buffer.from(`snapshot ${hash}`));
    const preview = await dryRunOrphansAt(w.store.stateDir, { now: START, olderThanDays: 30 });
    expect(preview.auto?.outlook.find(item => item.groupId === "g-00")).toEqual({ groupId: "g-00", held: "shared-snapshot: fixture-live-artifact" });
  });

  it("reports an incomplete automatic artifact observation instead of an age-only estimate", async () => {
    const w = await world(2);
    w.trusted();
    recordRegistry(w.store, w.projects);
    w.store.db.prepare("UPDATE groups SET body=json_set(body,'$.plan.repoId',?) WHERE id='g-01'").run(controlRepoKey("live.repo"));
    note(w.store, "g-01", "fixture-live-artifact");
    await writeArtifact(w.store, "fixture-live-artifact", Buffer.from("names a group"));
    const artifact = join(w.store.stateDir, "artifacts", "fixture-live-artifact", "data");
    const replacement = join(w.store.stateDir, "other");
    writeFileSync(replacement, "not admissible as the published artifact", { mode: 0o600 });
    rmSync(artifact);
    symlinkSync(replacement, artifact);
    const preview = await dryRunOrphansAt(w.store.stateDir, { now: START, olderThanDays: 30 });
    expect(preview.auto?.outlook.find(item => item.groupId === "g-00")).toEqual({ groupId: "g-00", held: "artifact-scan-incomplete: fixture-live-artifact (data-symlink)" });
  });

  it("does not use a stale TTL after an automatic file observation yields", async () => {
    const w = await world(1);
    w.trusted();
    const run = "run-file-with-resolver";
    w.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g-00','T1',1,0,?)")
      .run(run, JSON.stringify({ state: "settled", endedAt: OLD, drive: { cleanedUp: true, publishError: null } }));
    const { mkdirSync, existsSync } = await import("node:fs");
    const dir = join(`${w.store.stateDir}.workspaces`, run);
    mkdirSync(dir, { recursive: true });
    let changed = false;
    const result = await orphanAutoBatch({ ...w.deps, repoResolver: () => {
      if (!changed) {
        changed = true;
        w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)")
          .run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { ttlDays: "off" } }));
      }
      return null;
    } });
    expect(changed).toBe(true);
    expect(result?.groups ?? []).toEqual([]);
    expect(w.left()).toBe(1);
    expect(existsSync(dir)).toBe(true);
  });

  it("closes a long retained artifact and group chain without blocking independent reclaim", async () => {
    const w = await world(12);
    w.trusted();
    w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)")
      .run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { hold: ["g-00"] } }));
    for (let i = 0; i < 10; i++) {
      const holder = `g-${String(i).padStart(2, "0")}`, target = `g-${String(i + 1).padStart(2, "0")}`;
      const artifact = `fixture-chain-artifact-${i}`;
      note(w.store, holder, artifact);
      await writeArtifact(w.store, artifact, Buffer.from(`names ${target}`));
    }
    expect((await orphanAutoBatch(w.deps))?.groups.map(group => group.groupId)).toEqual(["g-11"]);
    expect(w.left()).toBe(11);
  });

  it("waits for a younger co-holder before removing a group whose outbox will survive", async () => {
    const w = await world(2);
    w.trusted();
    const state = readAutoState(w.store.db);
    state.seen["g-01"] = { firstSeenAt: START - 2 * DAY, passes: 2 };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    const artifact = "fixture-later-shared-artifact";
    note(w.store, "g-01", artifact);
    w.store.db.prepare("INSERT INTO outbox(id,kind,body) VALUES ('report:g-00','report',?)")
      .run(JSON.stringify({ groupId: "g-00", artifact }));
    await writeArtifact(w.store, artifact, Buffer.from("shared"));
    const first = await orphanAutoBatch(w.deps);
    expect(first?.groups ?? []).toEqual([]);
    expect(w.left()).toBe(2);
    w.setNow(START + 29 * DAY);
    const second = await orphanAutoBatch(w.deps);
    expect(second?.groups.map(group => group.groupId)).toEqual(["g-01"]);
    expect((await orphanAutoBatch(w.deps))?.groups.map(group => group.groupId)).toEqual(["g-00"]);
    expect(w.left()).toBe(0);
  });

  it("uses a nearly full pass for unrelated work and takes a deferred unit intact on the next day", async () => {
    const w = await world(15);
    w.trusted();
    const state = readAutoState(w.store.db);
    state.open = { startedAt: START, batches: 19, deleted: 194, tried: [] };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    const edge = w.store.db.prepare("INSERT INTO group_edges(from_group,to_group,body) VALUES (?,?,'{}')");
    for (let i = 0; i < 10; i++) edge.run(`g-${String(i).padStart(2, "0")}`, `g-${String(i + 1).padStart(2, "0")}`);
    expect((await orphanAutoBatch(w.deps))?.groups.map(group => group.groupId)).toEqual(["g-11", "g-12", "g-13", "g-14"]);
    expect(await orphanAutoBatch(w.deps)).toBeNull();
    expect(readAutoState(w.store.db).lastPass?.deleted).toBe(198);
    w.setNow(START + DAY);
    expect((await orphanAutoBatch(w.deps))?.rows).toMatchObject({ groups: 11, group_edges: 10 });
    expect(w.left()).toBe(0);
  });

  it("does not spend the same daily capacity again after interruption at the row commit", async () => {
    const w = await world(12);
    w.trusted();
    const state = readAutoState(w.store.db);
    state.open = { startedAt: START, batches: 19, deleted: 190, tried: [] };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    const gate: typeof w.deps.gate = fn => {
      const before = w.left();
      const value = fn();
      if (w.left() < before) throw new Error("interrupted after commit");
      return value;
    };
    await expect(orphanAutoBatch({ ...w.deps, gate })).rejects.toThrow("interrupted after commit");
    expect(w.left()).toBe(2);
    expect(readAutoState(w.store.db).open?.deleted).toBe(200);
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(2);
    expect(readAutoState(w.store.db).lastPass?.deleted).toBe(200);
  });

  // T-R5.2 (R5 review S5). Mutation: carry `seen` entries over for groups no longer orphaned -> the group keeps its old
  // clock and goes on the re-removing pass -> red.
  it("a project that comes back for one pass restarts its groups' clock", async () => {
    const w = await world(1);
    w.trusted(); // seen for 40 passes: eligible
    const gone = registryKeysOf(w.projects);
    w.setRegistry({ ...gone, keys: new Set([...gone.keys, GONE]) }); // the project is back
    w.setNow(START);
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(1);
    expect(readAutoState(w.store.db).seen["g-00"]).toBeUndefined();
    w.setRegistry(gone); // removed again
    w.setNow(START + DAY);
    await orphanAutoBatch(w.deps);
    expect(w.left()).toBe(1);
    expect(readAutoState(w.store.db).seen["g-00"]).toEqual({ firstSeenAt: START + DAY, passes: 1 });
    for (let day = 2; day <= 31; day++) { w.setNow(START + day * DAY); await orphanAutoBatch(w.deps); if (day === 30) expect(w.left()).toBe(1); }
    expect(w.left()).toBe(0);
  });

  // T-R5.3. Mutation: spread the stored object unchanged in readAutoState -> the retired field survives the write -> red.
  it("a state stored before R5 loses its registry field at the next write", async () => {
    const w = await world(0);
    w.store.db.prepare("INSERT INTO meta(key,value) VALUES (?,?)").run(ORPHAN_AUTO_META_KEY, JSON.stringify({ seen: {}, registry: { accepted: "x", pending: "y", pendingPasses: 2 }, lastCompletedAt: null, open: null, lastPass: null, failure: null }));
    await orphanAutoBatch(w.deps);
    const stored = JSON.parse(String((w.store.db.prepare("SELECT value FROM meta WHERE key=?").get(ORPHAN_AUTO_META_KEY) as { value: unknown }).value)) as Record<string, unknown>;
    expect("registry" in stored).toBe(false);
    expect(stored.lastPass).not.toBeNull();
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
  it("a round of a driver given orphanReclaim deletes an eligible orphan, detached", { timeout: loadScaledMs(120_000) }, async () => {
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
