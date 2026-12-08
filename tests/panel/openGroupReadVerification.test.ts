import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { applySetOrchestrationSettings } from "../../src/control/orchestrationCommands.js";
import { openControlStore } from "../../src/control/store.js";
import { createPanelServer, parsePanelArgs } from "../../src/panel/server.js";
import { sessionFor } from "./fixtures/auth.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { command, createHarness, get, GROUP, revision } from "./fixtures/controlPanel.js";
import { boot, overSocket, trackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

const harness = createHarness();
const { panelFixture, seedZeroQuestion } = createOverviewFixtures(harness);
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
  expect(JSON.parse(open.text)).toEqual({ ...expected, schema: "orca-control-open-groups-v1", removedGroupIds: [], generation: 0, since: null, terminalCounts: [] });
});

it("qualifies full replacement over authenticated HTTP and the actual socket on one store", async () => {
  const w = await workspace();
  const store = await openControlStore({ stateDir: w.state });
  try {
    for (const groupId of ["open", "terminal"]) seedZeroQuestion({ store }, groupId);
    store.db.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"tester"}')) WHERE id='terminal'`);
    expect(advanceGroupMembership(store).kind).toBe("pending");
    expect(advanceGroupMembership(store).kind).toBe("ready");
  } finally { store.close(); }

  const opts = parsePanelArgs(["--by", "tester", "--repo", `proj=${w.repo}`, "--control-state-dir", w.state], w.env);
  const mode = { service: false, openMembershipRead: "verified-membership-snapshot" } as const;
  const panel = trackSocketPanel(await createPanelServer(opts, w.env, mode));
  const session = await sessionFor(panel, w.env);
  const socket = panel.socketPath!;
  const readPair = async (path: string) => {
    const http = await session.fetch(path);
    const local = await overSocket(socket, "GET", path);
    expect([http.status, local.status]).toEqual([200, 200]);
    const raw = await http.text();
    expect(local.text).toBe(raw);
    return JSON.parse(raw);
  };
  expect((await fetch(`${panel.url}${route}`)).status).toBe(401);
  expect((await overSocket(socket, "GET", route, {})).status).toBe(400);
  const initial = await readPair(route);
  expect(initial).toMatchObject({ resetRequired: true, groups: [{ groupId: "open" }], removedGroupIds: [] });
  const cursor = `${route}?sinceChangeSeq=${initial.changeSeq}`;
  // A v1 cursor (no generation) in the indexed mode is still replacement-only; only the echo differs.
  expect(await readPair(cursor)).toEqual({ ...initial, since: { changeSeq: initial.changeSeq, generation: null } });

  const other = new DatabaseSync(join(w.state, "control.sqlite"));
  try { other.exec("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='terminal'"); }
  finally { other.close(); }
  expect(await readPair(cursor)).toMatchObject({
    changeSeq: initial.changeSeq, resetRequired: true, groups: [{ groupId: "open" }, { groupId: "terminal" }], removedGroupIds: [],
  });
});

it("keeps the legacy route when the setting is off, even over a ready index (#644 A0': absent is on)", async () => {
  const w = await workspace();
  const store = await openControlStore({ stateDir: w.state });
  try {
    for (const groupId of ["open", "terminal"]) seedZeroQuestion({ store }, groupId);
    store.db.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"tester"}')) WHERE id='terminal'`);
    expect(advanceGroupMembership(store).kind).toBe("pending");
    expect(advanceGroupMembership(store).kind).toBe("ready");
    applySetOrchestrationSettings({ store }, {
      schema: "orca-raw-command-v1", commandId: "membership-off", actorId: "human", expectedRevision: 0,
      verb: "set-orchestration-settings", target: { kind: "orchestration" }, payload: { maxRunningGroups: 3, membershipIndex: false },
    } as never);
  } finally { store.close(); }

  // No third argument: the shape both `orca panel` and the service panel use.
  const opts = parsePanelArgs(["--by", "tester", "--repo", `proj=${w.repo}`, "--control-state-dir", w.state], w.env);
  const panel = trackSocketPanel(await createPanelServer(opts, w.env));
  const session = await sessionFor(panel, w.env);
  const read = async (path: string) => {
    const response = await session.fetch(path);
    expect(response.status).toBe(200);
    return await response.json();
  };
  const initial = await read(route);
  expect(initial).toMatchObject({ resetRequired: true, groups: [{ groupId: "open" }] });
  const other = new DatabaseSync(join(w.state, "control.sqlite"));
  try { other.exec("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='terminal'"); }
  finally { other.close(); }
  // The certified-index answer would list both groups; the default wire keeps today's empty increment.
  expect(await read(`${route}?sinceChangeSeq=${initial.changeSeq}`)).toMatchObject({
    changeSeq: initial.changeSeq, resetRequired: false, groups: [], removedGroupIds: [],
  });
});
