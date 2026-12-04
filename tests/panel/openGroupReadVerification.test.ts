import { afterAll, expect, it } from "vitest";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { command, createHarness, get, GROUP, revision } from "./fixtures/controlPanel.js";
import { boot, overSocket, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

const harness = createHarness();
const { panelFixture } = createOverviewFixtures(harness);
const route = "/api/control/open-groups";
afterAll(() => harness.dispose());
useSocketPanels();

it("publishes close and unclose as membership changes through authenticated HTTP", async () => {
  const { panel } = await panelFixture();
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done') WHERE id=?").run(GROUP);
  for (const row of panel.store.db.prepare("SELECT id,body FROM work_items WHERE group_id=?").all(GROUP)) {
    if (JSON.parse(String(row.body)).kind === "task") {
      panel.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.status','done') WHERE group_id=? AND id=?").run(GROUP, row.id);
    }
  }
  const read = async (path: string) => {
    const response = await get(panel, path);
    expect(response.status).toBe(200);
    return await response.json();
  };
  const initial = await read(route);
  expect(initial).toMatchObject({ groups: [{ groupId: GROUP }], removedGroupIds: [] });
  const closed = await command(panel, `/api/control/groups/${GROUP}/close`, { commandId: "verify-close", expectedRevision: await revision(panel), payload: {} });
  expect(closed).toMatchObject({ status: 200, body: { result: { kind: "closed" } } });
  const delta = await read(`${route}?sinceChangeSeq=${initial.changeSeq}`);
  expect(delta).toMatchObject({ resetRequired: false, groups: [], removedGroupIds: [GROUP] });
  expect(await read("/api/control/summary")).toMatchObject({ groups: [{ groupId: GROUP, archived: true, archiveKind: "closed" }] });
  const reopened = await command(panel, `/api/control/groups/${GROUP}/unclose`, { commandId: "verify-unclose", expectedRevision: await revision(panel), payload: {} });
  expect(reopened).toMatchObject({ status: 200, body: { result: { kind: "unclosed" } } });
  expect(await read(`${route}?sinceChangeSeq=${delta.changeSeq}`)).toMatchObject({ resetRequired: false, groups: [{ groupId: GROUP, archived: false }], removedGroupIds: [] });
});

it("serves open groups on a real Unix socket with the existing header and token rules", async () => {
  const panel = await boot(await workspace());
  expect(panel.socketPath).toBeTruthy();
  const socket = panel.socketPath!;
  expect((await overSocket(socket, "GET", route, {})).status).toBe(400);
  expect((await overSocket(socket, "GET", route, { "x-orca-client": "cli", "x-orca-person-token": "invalid" })).status).toBe(401);
  const [open, legacy] = await Promise.all([
    overSocket(socket, "GET", route),
    overSocket(socket, "GET", "/api/control/summary"),
  ]);
  expect([open.status, legacy.status]).toEqual([200, 200]);
  const expected = JSON.parse(legacy.text);
  expect(JSON.parse(open.text)).toEqual({ ...expected, schema: "orca-control-open-groups-v1", removedGroupIds: [] });
});
