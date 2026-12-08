import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { readControlRecovery, readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { readProjectionState, recordProjectionChange } from "../../src/control/projectionJournal.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness } from "./fixtures/controlPanel.js";

/**
 * #644 §9.5 A0: recovery (polled every 2 s by the Web, no cursor) and the cold overview read only the groups that may
 * carry no terminal mark. Measured before: 384 ms per recovery poll at 20,000 archived groups, from three full scans of
 * `groups` that JSON.parse every body to skip it, two `json_extract` scans of `work_items` and a `runs` read with no
 * index. The criteria below are what would turn red if any of that came back:
 *  · output parity between the live path and the projection path, including a dirty key (the overlay);
 *  · no statement of the indexed recovery plans a SCAN of `groups`, `work_items` or `runs` (row work, not statement
 *    counts: a SQL-side json_extract scan keeps statement counts equal at any history size);
 *  · a same-id INSERT OR REPLACE leaves a stale fact AND a dirty key; the dirty verdict must win.
 */
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* closed */ } }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempStore(): Promise<ControlStore> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-recovery-scope-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  stores.push(store);
  return store;
}

const { seedZeroQuestion } = createOverviewFixtures(createHarness());
const MODE = "verified-membership-snapshot" as const;
const ARCHIVED = JSON.stringify({ at: 1, actor: "fixture" });
const BLOCKED = JSON.stringify({ ...newGroupIntegration({ delivery: "local", target: "main", method: "merge", trigger: "group" })!, frozen: true, state: "blocked", reason: "conflict in a.ts" });

function blockIntegration(store: ControlStore, groupId: string): void {
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.integration',json(?)) WHERE id=?").run(BLOCKED, groupId);
}
function archive(store: ControlStore, groupId: string): void {
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?").run(ARCHIVED, groupId);
}
function ready(store: ControlStore): void {
  for (let i = 0; i < 64; i++) if (advanceGroupMembership(store).kind === "ready") return;
  throw new Error("membership never ready");
}
const recovery = (store: ControlStore, mode?: typeof MODE) => readOnlySnapshot(store, () => readControlRecovery(store, "e", { membership: mode }));
const overview = (store: ControlStore, mode?: typeof MODE) => readOnlySnapshot(store, () => readControlOverview(store, "e", null, undefined, null, undefined, mode));

/** Seeds open groups whose id order differs from their rowid order (integration rows are listed by id), archived ones
 *  that would be listed if they were read, and `archived` extra archived groups with a work item and an inactive run. */
function seed(store: ControlStore, archived: number): void {
  for (const id of ["z-open", "a-open", "m-archived"]) { seedZeroQuestion({ store }, id); blockIntegration(store, id); }
  archive(store, "m-archived");
  for (let i = 0; i < archived; i++) {
    const id = `old-${String(i).padStart(4, "0")}`;
    seedZeroQuestion({ store }, id);
    blockIntegration(store, id);
    archive(store, id);
    store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,1,?)").run(id, "t", JSON.stringify({ status: "held", kind: "task", taskId: "t", currentRunId: `run-${id}` }));
    store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)").run(`run-${id}`, id, "t", JSON.stringify({ drive: { blockedReason: "other" } }));
  }
}

describe("recovery and the cold overview read only unmarked groups (#644 §9.5 A0)", () => {
  it("lists the same rows, in the same order, live and through the projection -- a dirty key included", async () => {
    const store = await tempStore();
    seed(store, 3);
    const live = recovery(store);
    // Integration rows are ordered by id; seeding order put z-open first, so a rowid sort would differ.
    expect(live.integrationBlocked?.map((row) => row.groupId)).toEqual(["a-open", "z-open"]);
    ready(store);
    expect(recovery(store, MODE)).toEqual(live);
    expect(overview(store, MODE)).toEqual(overview(store));
    // A raw unarchive the pump has not seen: the key is dirty and its fact is gone. The overlay must find it.
    store.db.prepare("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='m-archived'").run();
    const unarchived = recovery(store);
    expect(unarchived.integrationBlocked?.map((row) => row.groupId)).toEqual(["a-open", "m-archived", "z-open"]);
    expect(recovery(store, MODE)).toEqual(unarchived);
    expect(overview(store, MODE)).toEqual(overview(store));
  });

  it("plans no scan of groups, work_items or runs on the indexed path", async () => {
    const store = await tempStore();
    seed(store, 40);
    ready(store);
    const plans: string[] = [];
    const all = StatementSync.prototype.all, get = StatementSync.prototype.get;
    const record = function (this: StatementSync) {
      const sql = this.sourceSQL;
      if (!sql.startsWith("EXPLAIN")) for (const row of store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(sql.includes("?") ? [JSON.stringify([])].concat(Array(Math.max(0, sql.split("?").length - 2)).fill("x")) : []))) plans.push(String(row.detail));
    };
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) { record.call(this); return all.apply(this, args as never); } as never);
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args: unknown[]) { record.call(this); return get.apply(this, args as never); } as never);
    recovery(store, MODE);
    vi.restoreAllMocks();
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.filter((detail) => /^SCAN (groups|work_items|runs)\b|^SCAN g\b/.test(detail))).toEqual([]);
  });

  it("a same-id INSERT OR REPLACE leaves a stale fact beside a dirty key; the dirty verdict wins", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    seedZeroQuestion({ store }, "g-replaced");
    ready(store);
    const body = JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id='g-replaced'").get()!.body));
    store.db.exec("PRAGMA foreign_keys=OFF");
    store.db.prepare("INSERT OR REPLACE INTO groups(id,revision,graph_version,body) VALUES ('g-replaced',2,1,?)").run(JSON.stringify({ ...body, archived: { at: 1, actor: "fixture" } }));
    store.db.exec("PRAGMA foreign_keys=ON");
    expect(store.db.prepare("SELECT membership FROM derived_group_membership WHERE id='g-replaced'").get()?.membership).toBe("open");
    expect(store.db.prepare("SELECT 1 FROM derived_group_membership_dirty WHERE id='g-replaced'").get()).toBeDefined();
    const read = readOnlySnapshot(store, () => readOpenGroupSummary(store, "e", null, new Map(), MODE));
    expect(read.groupIds).toEqual(["g-open"]);
  });

  // #644 §9.6 (#646e prerequisite): the indexed open read always resets, and used to say nothing about what left the
  // open set -- so a client holding archived groups could never learn that one just turned terminal.
  it("names what left the open set since the cursor in both modes, and never a flow group", async () => {
    const store = await tempStore();
    for (const id of ["g-a", "g-b"]) seedZeroQuestion({ store }, id);
    seedZeroQuestion({ store }, "g-flow");
    store.db.prepare("UPDATE groups SET body=json_set(body,'$.flow',json('{\"role\":\"child\",\"flowRunId\":\"f1\"}')) WHERE id='g-flow'").run();
    ready(store);
    const since = readProjectionState(store).changeSeq;
    archive(store, "g-b");
    recordProjectionChange(store, ["g-b", "g-flow"]);
    for (const mode of [undefined, MODE] as const) {
      const read = readOnlySnapshot(store, () => readOpenGroupSummary(store, "e", since, new Map(), mode));
      expect({ mode: mode ?? "live", removed: read.removedGroupIds, ids: read.groupIds }).toEqual({ mode: mode ?? "live", removed: ["g-b"], ids: mode === undefined ? [] : ["g-a"] });
    }
  });
});
