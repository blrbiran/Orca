import { afterAll, expect, it } from "vitest";
import { recordProjectionChange } from "../../src/control/projectionJournal.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { command, createHarness, get, GROUP, revision, type Panel } from "./fixtures/controlPanel.js";
import { boot, overSocket, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

const h = createHarness();
const { panelFixture, seedZeroQuestion } = createOverviewFixtures(h);
const route = "/api/control/group-history";
afterAll(() => h.dispose());
useSocketPanels();

type History = { groups: { groupId: string; repoId: string }[]; unreadable: unknown[]; nextCursor: string | null; resetRequired: boolean };
async function history(panel: Panel, query: string): Promise<History> {
  const response = await get(panel, `${route}?${query}`);
  expect(response.status).toBe(200);
  return await response.json() as History;
}
function mark(panel: Panel, id: string, kind: "archived" | "closed") {
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?")
    .run(JSON.stringify({ at: 1, actor: "human", ...(kind === "closed" ? { kind } : {}) }), id);
}
const after = (query: string, cursor: string) => `${query}&cursor=${encodeURIComponent(cursor)}`;

it("lists the requested terminal kind and canonical repository and keeps terminal diagnostics", async () => {
  const { panel } = await panelFixture();
  mark(panel, GROUP, "archived");
  for (const id of ["other-repo", "req-archived", "req-closed", "req-broken", "invalid-mark"]) seedZeroQuestion(panel, id);
  for (const id of ["other-repo", "req-archived", "req-broken"]) mark(panel, id, "archived");
  mark(panel, "req-closed", "closed");
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.requirement.repoId','elsewhere') WHERE id='other-repo'").run();
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.groupId','wrong-owner') WHERE id='req-broken'").run();
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',42) WHERE id='invalid-mark'").run();
  const legacyBefore = await (await get(panel, "/api/control/summary")).json();
  const archived = await history(panel, "kind=archived&surface=requirements&repoId=repo");
  expect(archived).toMatchObject({ schema: "orca-control-group-history-v1", resetRequired: false,
    groups: [{ groupId: "req-archived", repoId: "repo" }], unreadable: [{ groupId: "req-broken", reason: "group-identity", requirement: true }], nextCursor: null });
  expect((await history(panel, "kind=closed&surface=tasks")).groups).toMatchObject([{ groupId: "req-closed" }]);
  expect((await history(panel, "kind=terminal&surface=tasks")).groups.map(g => g.groupId)).toEqual([GROUP, "other-repo", "req-archived", "req-closed"]);
  expect(await (await get(panel, "/api/control/summary")).json()).toEqual(legacyBefore);
  expect((await get(panel, `${route}?kind=terminal&surface=tasks`, "none")).status).toBe(401);
  for (const query of ["kind=finished&surface=tasks", "kind=archived&surface=tasks&limit=01", "kind=archived&surface=tasks&limit=101", "kind=archived&surface=tasks&typo=1", "kind=closed&kind=archived&surface=tasks", "kind=archived&surface=tasks&cursor=broken"]) {
    expect((await get(panel, `${route}?${query}`)).status, query).toBe(400);
  }
});

it.each([
  ["oversized raw key", `a~${"x".repeat(2049)}`, "{}"],
  ["out-of-range stored flow role", "a~", '{"flow":{"role":9007199254740992}}'],
])("continues a bounded empty page past an %s", async (_name, key, body) => {
  const { panel } = await panelFixture();
  const insert = panel.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
  for (let n = 0; n < 127; n++) insert.run(`a${String(n).padStart(3, "0")}`, '{"flow":{"role":"child"}}');
  insert.run(key, body);
  mark(panel, GROUP, "archived");
  seedZeroQuestion(panel, "zz-last");
  mark(panel, "zz-last", "archived");
  const counter = installControlReadCounters(panel.store);
  try {
    const first = await history(panel, "kind=archived&surface=tasks");
    expect(first).toMatchObject({ groups: [], unreadable: [], nextCursor: expect.any(String) });
    const candidateReads = counter.snapshot().executions.filter(row => row.sql.includes("FROM (SELECT id, body, rowid FROM groups"));
    expect(candidateReads.map(row => row.rows)).toEqual([129]);
    const continuation = after("kind=archived&surface=tasks", first.nextCursor!);
    expect(await history(panel, continuation)).toMatchObject({ groups: [{ groupId: GROUP }, { groupId: "zz-last" }], unreadable: [], nextCursor: null });
    // An out-of-band replacement is not journaled. Its reused rowid must not advance a cursor past a different key.
    panel.store.db.prepare("UPDATE groups SET id='zz-replaced' WHERE id=?").run(key);
    expect(await history(panel, continuation)).toMatchObject({ resetRequired: true, groups: [], unreadable: [], nextCursor: null });
  } finally { counter.restore(); }
});

// #644 §9.6 (#646d), ruling 2026-12-08 third round (「这次批准改写所有必要的判据」): a v2 cursor is a keyset bound to the
// epoch only. A real archive elsewhere no longer resets the walk -- under steady work a v1 walk never finished.
// #716 -- mutant "owner judged after derivation": drop controlHistory.ts's body-owner skip -> another project's group is
// summarised (its body parsed again by the derivation) and its derivation failure lands in this project's diagnostics -> red
it("skips another project's terminal group before deriving it, so neither its work nor its diagnostic reaches this project", async () => {
  const { panel } = await panelFixture();
  mark(panel, GROUP, "archived");
  for (const id of ["other-repo", "other-broken"]) { seedZeroQuestion(panel, id); mark(panel, id, "archived"); }
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.requirement.repoId','elsewhere') WHERE id IN ('other-repo','other-broken')").run();
  panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.groupId','wrong-owner') WHERE id='other-broken'").run();
  expect((await history(panel, "kind=archived&surface=tasks")).unreadable).toMatchObject([{ groupId: "other-broken" }]);
  const counter = installControlReadCounters(panel.store);
  try {
    const mine = await history(panel, "kind=archived&surface=tasks&repoId=repo");
    expect(mine).toMatchObject({ groups: [{ groupId: GROUP, repoId: "repo" }], unreadable: [], nextCursor: null });
    const parses = counter.snapshot().groupParses;
    expect([parses.get("groups:other-repo"), parses.get("groups:other-broken")]).toEqual([1, 1]);
  } finally { counter.restore(); }
});

it("continues a page after a real archive elsewhere and rejects cross-scope continuation", async () => {
  const { panel } = await panelFixture();
  for (const id of ["hist-a", "hist-b"]) { seedZeroQuestion(panel, id); mark(panel, id, "archived"); }
  const query = "kind=archived&surface=tasks&limit=1";
  const first = await history(panel, query);
  expect(first).toMatchObject({ groups: [{ groupId: "hist-a" }], nextCursor: expect.any(String) });
  expect(await history(panel, after(query, first.nextCursor!))).toMatchObject({ groups: [{ groupId: "hist-b" }], nextCursor: null });
  expect((await get(panel, `${route}?${after("kind=closed&surface=tasks", first.nextCursor!)}`)).status).toBe(400);
  const archived = await command(panel, `/api/control/groups/${GROUP}/archive`, { commandId: "history-archive", expectedRevision: await revision(panel), payload: {} });
  expect(archived).toMatchObject({ status: 200, body: { result: { kind: "archived" } } });
  // grp-1 sorts before the anchor (hist-a), so the continuing walk does not see it; hist-b is still next.
  expect(await history(panel, after(query, first.nextCursor!))).toMatchObject({ resetRequired: false, groups: [{ groupId: "hist-b" }], nextCursor: null });
});

it("walks every terminal group exactly once while writes move the change sequence between pages", async () => {
  const { panel } = await panelFixture();
  const ids = Array.from({ length: 30 }, (_, n) => `storm-${String(n).padStart(2, "0")}`);
  for (const id of ids) { seedZeroQuestion(panel, id); mark(panel, id, "archived"); }
  const query = "kind=archived&surface=tasks&limit=4";
  const seen: string[] = [];
  let page = await history(panel, query);
  for (let n = 0; n < 40; n++) {
    expect(page.resetRequired).toBe(false);
    seen.push(...page.groups.map((group) => group.groupId));
    if (page.nextCursor === null) break;
    // A write between every two pages: the journal moves, as it does under a running group.
    recordProjectionChange(panel.store, [GROUP]);
    page = await history(panel, after(query, page.nextCursor));
  }
  expect(page.nextCursor).toBeNull();
  expect(seen).toEqual(ids);
  expect(page.groups.every((group) => (group as { needsYou?: boolean }).needsYou === false)).toBe(true);
});

it("keeps v1 cursor bytes on their v1 meaning: a change anywhere resets them", async () => {
  const { panel } = await panelFixture();
  for (const id of ["v1-a", "v1-b"]) { seedZeroQuestion(panel, id); mark(panel, id, "archived"); }
  const query = "kind=archived&surface=tasks&limit=1";
  const first = await history(panel, query) as History & { changeSeq?: number };
  const v2 = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString("utf8")) as unknown[];
  expect(v2[0]).toBe(2);
  const { changeSeq } = await (await get(panel, route + "?" + query)).json() as { changeSeq: number };
  const v1 = Buffer.from(JSON.stringify([1, v2[1], changeSeq, ...v2.slice(2)])).toString("base64url");
  expect(await history(panel, after(query, v1))).toMatchObject({ resetRequired: false, groups: [{ groupId: "v1-b" }] });
  recordProjectionChange(panel.store, [GROUP]);
  expect(await history(panel, after(query, v1))).toMatchObject({ resetRequired: true, groups: [], nextCursor: null });
});

it("uses the existing request attribution rule on a real Unix socket", async () => {
  const panel = await boot(await workspace());
  expect(panel.socketPath).toBeTruthy();
  const target = `${route}?kind=terminal&surface=tasks`;
  expect((await overSocket(panel.socketPath!, "GET", target, {})).status).toBe(400);
  const response = await overSocket(panel.socketPath!, "GET", target);
  expect(response.status).toBe(200);
  expect(JSON.parse(response.text)).toMatchObject({ schema: "orca-control-group-history-v1", groups: [], unreadable: [], nextCursor: null });
});
