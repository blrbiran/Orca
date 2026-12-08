import { afterAll, describe, expect, it, vi } from "vitest";
import { applyArchiveGroup, applyUnarchiveGroup } from "../../src/control/archiveGroup.js";
import { projectionJournalRetention, recordProjectionChange } from "../../src/control/projectionJournal.js";
import { readVersions } from "../../src/control/queries.js";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness, get, GROUP, type Panel } from "./fixtures/controlPanel.js";

const h = createHarness();
afterAll(() => h.dispose());
const { panelFixture, seedZeroQuestion } = createOverviewFixtures(h);
const path = "/api/control/open-groups";

type Result = { epoch: string; changeSeq: number; dispatchBlocked: boolean; resetRequired: boolean; groups: Array<{groupId: string}>; unreadable?: Array<{groupId: string; reason: string}>; removedGroupIds: string[] };
async function read(panel: Panel, url = path): Promise<Result> {
  const response = await get(panel, url);
  expect(response.status, url).toBe(200);
  return await response.json() as Result;
}

function archiveCommand(panel: Panel, verb: "archive-group" | "unarchive-group") {
  return { schema: "orca-raw-command-v1", actorId: "human", commandId: `${verb}-test`, expectedRevision: readVersions(panel.store, GROUP).commandRevision, target: { kind: "group", groupId: GROUP }, verb, payload: {} } as const;
}

describe("opt-in open group reads", () => {
  it("removes a newly archived group and upserts a restored group through the same journal cursor", async () => {
    const { panel } = await panelFixture();
    seedZeroQuestion(panel, "other-open");
    const initial = await read(panel);
    expect(initial).toMatchObject({ schema: "orca-control-open-groups-v1", resetRequired: true, groups: [{ groupId: GROUP }, { groupId: "other-open" }], removedGroupIds: [] });
    expect(applyArchiveGroup({ store: panel.store }, { ...archiveCommand(panel, "archive-group"), verb: "archive-group" })).toMatchObject({ result: { kind: "archived" } });
    const archived = await read(panel, `${path}?sinceChangeSeq=${initial.changeSeq}`);
    expect(archived).toMatchObject({ resetRequired: false, changeSeq: initial.changeSeq + 1, groups: [], removedGroupIds: [GROUP] });
    expect(await read(panel, "/api/control/groups")).toMatchObject({ schema: "orca-control-summary-v1", groups: [{ groupId: GROUP, archived: true }, { groupId: "other-open" }] });
    expect(applyUnarchiveGroup({ store: panel.store }, { ...archiveCommand(panel, "unarchive-group"), verb: "unarchive-group" })).toMatchObject({ result: { kind: "unarchived" } });
    const restored = await read(panel, `${path}?sinceChangeSeq=${archived.changeSeq}`);
    expect(restored).toMatchObject({ resetRequired: false, changeSeq: archived.changeSeq + 1, groups: [{ groupId: GROUP, archived: false }], removedGroupIds: [] });
    panel.store.dispatchBlocked = true;
    expect(await read(panel, `${path}?sinceChangeSeq=${restored.changeSeq}`)).toMatchObject({ changeSeq: restored.changeSeq, dispatchBlocked: true, groups: [], removedGroupIds: [] });
  });

  it("certified snapshot mode resets the same cursor before, during and after dirty repair", async () => {
    const { panel } = await panelFixture();
    seedZeroQuestion(panel, "terminal-other");
    const { store } = panel;
    store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?").run('{"at":1,"actor":"fixture"}', "terminal-other");
    const compare = (since: number | null, mode?: "verified-membership-snapshot") =>
      readOnlySnapshot(store, () => readOpenGroupSummary(store, "overview-epoch", since, new Map(), mode));
    const initial = compare(null);
    expect(initial.groupIds).toEqual([GROUP]);
    const cursor = initial.summary.changeSeq;
    const mode = "verified-membership-snapshot";
    expect(compare(cursor, mode)).toEqual(initial);
    for (const object of groupMembershipObjects) store.db.exec(object.sql);
    store.db.prepare("INSERT INTO derived_group_membership VALUES ('terminal-other','archived')").run();
    expect(compare(cursor, mode)).toEqual(initial);
    store.db.exec("INSERT INTO derived_group_membership_state VALUES (1,1,NULL,0)");
    expect(compare(cursor, mode)).toEqual(initial);
    store.db.prepare("INSERT INTO derived_group_membership VALUES (?,'open')").run(GROUP);
    store.db.exec("UPDATE derived_group_membership_state SET after_id='terminal-other', complete=1");
    const prepare = vi.spyOn(store.db, "prepare");
    const usedIndex = () => prepare.mock.calls.some(([sql]) => /FROM\s+(?:main\.)?derived_group_membership\s+(?:AS\s+)?m\b/i.test(sql));
    try {
      expect(compare(cursor, mode)).toEqual(initial);
      expect(usedIndex()).toBe(true);
      expect(compare(cursor)).toMatchObject({ summary: { resetRequired: false }, groupIds: [] });
      prepare.mockClear();
      store.db.exec("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='terminal-other'");
      const updated = compare(null);
      expect(updated.summary.changeSeq).toBe(cursor);
      expect(updated.groupIds).toEqual([GROUP, "terminal-other"]);
      // #644 §9.5 A0: the dirty key is classified live beside the index; the index is still the read (ruling 2026-12-08).
      expect(compare(cursor, mode)).toEqual(updated);
      expect(usedIndex()).toBe(true);
      store.db.exec("INSERT INTO derived_group_membership VALUES ('terminal-other','open'); DELETE FROM derived_group_membership_dirty WHERE id='terminal-other'");
      expect(compare(cursor, mode)).toEqual(updated);
      expect(usedIndex()).toBe(true);
      prepare.mockClear();
      store.db.exec("DROP INDEX derived_group_membership_by_kind");
      expect(compare(cursor, mode)).toEqual(updated);
      expect(usedIndex()).toBe(false);
    } finally { prepare.mockRestore(); }
  });

  it("keeps legacy candidate membership for nested marks, deep JSON and non-null flow roles", async () => {
    const { panel } = await panelFixture();
    const { store } = panel;
    const cases = {
      "duplicate-mark-field": '"archived":{"at":"bad","at":1,"actor":"fixture"}',
      "deep-body": `"archived":{"at":1,"actor":"fixture"},"opaque":${"[".repeat(1100)}0${"]".repeat(1100)}`,
      "flow-false": '"flow":{"role":false}',
      "flow-zero": '"flow":{"role":0}',
      "flow-structured": '"flow":{"role":{}}',
      "flow-null": '"flow":{"role":null}',
    };
    const bodyFor = store.db.prepare("SELECT body FROM groups WHERE id=?");
    const update = store.db.prepare("UPDATE groups SET body=? WHERE id=?");
    for (const [id, fields] of Object.entries(cases)) {
      seedZeroQuestion(panel, id);
      const original = String(bodyFor.get(id)?.body);
      update.run(`${original.slice(0, -1)},${fields}}`, id);
    }
    expect(store.db.prepare("SELECT json_valid(body) AS valid FROM groups WHERE id='deep-body'").get()?.valid).toBe(0);
    const result = readOnlySnapshot(store, () => readOpenGroupSummary(store, "overview-epoch", null, new Map()));
    expect(result.groupIds).toEqual(["deep-body", "flow-null", GROUP]);
  });

  it("preserves unreadable marks and skips archived group snapshots on cursor reset", async () => {
    const { panel } = await panelFixture();
    for (const id of ["old-archive", "old-closed", "broken-mark", "broken-json"]) seedZeroQuestion(panel, id);
    const write = panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?");
    write.run('{"at":1,"actor":"human"}', "old-archive");
    write.run('{"at":1,"actor":"human","kind":"closed"}', "old-closed");
    write.run('{"at":"invalid","actor":"human"}', "broken-mark");
    panel.store.db.prepare("UPDATE groups SET body='{' WHERE id='broken-json'").run();
    const v1 = await read(panel, "/api/control/summary");
    expect(v1.groups.map(g => g.groupId)).toEqual([GROUP, "old-archive", "old-closed"]);
    expect(v1.unreadable?.map(g => g.groupId)).toEqual(["broken-json", "broken-mark"]);
    for (let i = 0; i <= projectionJournalRetention; i++) recordProjectionChange(panel.store, [GROUP]);
    // Open-deltas spec §4: the terminal counts are built once per process and generation (live mode: every body, the
    // oracle), then advanced over the journal. Warm them here, so what is measured below is the open reset itself.
    expect((await read(panel, path)).resetRequired).toBe(true);
    const counter = installControlReadCounters(panel.store);
    try {
      for (const since of [0, Number.MAX_SAFE_INTEGER]) {
        counter.reset();
        const scoped = await read(panel, `${path}?sinceChangeSeq=${since}`);
        expect(scoped).toMatchObject({ resetRequired: true, groups: [{ groupId: GROUP }], removedGroupIds: [], unreadable: v1.unreadable });
        expect(scoped.groups.map(g => g.groupId)).toEqual([GROUP]);
        const parsedGroups = [...counter.snapshot().groupParses.keys()];
        expect(parsedGroups.some(key => key.includes(GROUP))).toBe(true);
        expect(parsedGroups.some(key => key.includes("old-archive") || key.includes("old-closed"))).toBe(false);
      }
    } finally { counter.restore(); }
    expect((await get(panel, path, "none")).status).toBe(401);
    expect((await get(panel, `${path}?since=1`)).status).toBe(400);
  });
});
