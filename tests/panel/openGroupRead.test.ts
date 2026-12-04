import { afterAll, describe, expect, it } from "vitest";
import { applyArchiveGroup, applyUnarchiveGroup } from "../../src/control/archiveGroup.js";
import { projectionJournalRetention, recordProjectionChange } from "../../src/control/projectionJournal.js";
import { readVersions } from "../../src/control/queries.js";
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
