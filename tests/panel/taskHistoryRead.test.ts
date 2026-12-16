import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { recordProjectionChange } from "../../src/control/projectionJournal.js";
import { writeCanonicalRecord } from "../../src/control/snapshot.js";
import { canonicalBytes, sha256Canonical } from "../../src/control/canonicalJson.js";
import { bindControlSocket, buildControlSocketApp, type ControlSocketHandle } from "../../src/panel/controlSocket.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { command, createHarness, get, GROUP, type Panel } from "./fixtures/controlPanel.js";
import { overSocket } from "./fixtures/socketPanel.js";

const h = createHarness();
const { panelFixture, seedZeroQuestion } = createOverviewFixtures(h);
const sockets: ControlSocketHandle[] = [];
const route = "/api/control/task-history";
const archived = "kind=archived&repoId=repo";
const legacy = "/api/control/group-history?kind=archived&surface=";
const next = (query: string, cursor: string) => `${query}&cursor=${cursor}`;
const exact = (query: string, ...ids: string[]) => `${query}&ids=${ids.join(",")}`;
afterEach(async () => { while (sockets.length > 0) await sockets.pop()!.close(); });
afterAll(() => h.dispose());

type History = {
  schema: string; epoch: string; generation: number; changeSeq: number;
  kind: string; repoId: string | null; resetRequired: boolean; nextCursor: string | null;
  cards: Array<{ groupId: string }>; unreadable: Array<{ groupId: string; repoId: string | null }>;
};

async function listen(panel: Panel, epoch = panel.epoch) {
  const socket = await bindControlSocket(buildControlSocketApp({ store: panel.store, epoch,
    config: { readView: async () => { throw new Error("fixture has no socket config read"); } },
  }), join(panel.root, `h${sockets.length}.sock`));
  if (!("path" in socket)) throw new Error(socket.detail);
  sockets.push(socket);
  return socket.path;
}

async function read(socket: string, path: string) {
  const response = await overSocket(socket, "GET", path);
  expect(response.status, response.text).toBe(200);
  return JSON.parse(response.text);
}

async function history(socket: string, query: string): Promise<History> {
  return read(socket, `${route}?${query}`);
}

function putBody(panel: Panel, id: string, body: string) {
  panel.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(body, id);
}

function groupBody(panel: Panel, id: string) {
  return JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body));
}

function patchBody(panel: Panel, id: string, patch: object) {
  putBody(panel, id, JSON.stringify({ ...groupBody(panel, id), ...patch }));
}

const archiveMark = { at: 1, actor: "human" };
const closedMark = { ...archiveMark, kind: "closed" };
function seedRequirement(panel: Panel, id: string, repoId = "repo", mark = archiveMark) {
  seedZeroQuestion(panel, id);
  const { requirement } = groupBody(panel, id);
  patchBody(panel, id, { archived: mark, requirement: { ...requirement, repoId } });
}

async function importPlan(panel: Panel, id: string) {
  const result = await command(panel, "/api/control/groups/import-plan", { commandId: `import-${id}`, expectedRevision: 0,
    payload: { groupId: id, repoId: "repo", planId: "plan" } });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
}

function appendTask(panel: Panel) {
  const { db } = panel.store;
  const { planHash } = groupBody(panel, GROUP);
  const plan = JSON.parse(String(db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(planHash)!.body));
  const contract = JSON.parse(plan.tasks[0].originalContractCanonicalJson);
  contract.objective.taskId = "b";
  const hash = sha256Canonical(contract), bytes = canonicalBytes(contract).toString("utf8");
  writeCanonicalRecord(panel.store, GROUP, hash, bytes);
  patchBody(panel, GROUP, { appendedTasks: [{ taskId: "b", dependencyTaskIds: [], targetVersion: 1,
    originalContractHash: hash, originalContractCanonicalJson: bytes }] });
  const work = JSON.parse(String(db.prepare("SELECT body FROM work_items WHERE group_id=? AND id='a'").get(GROUP)!.body));
  db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,'b',1,?)")
    .run(GROUP, JSON.stringify({ ...work, workItemId: "b", taskId: "b", status: "completed" }));
  db.prepare("UPDATE work_items SET body=json_set(body,'$.status','done') WHERE group_id=? AND id='a'").run(GROUP);
}

it("scopes terminal cards before expensive reads", async () => {
  const { panel } = await panelFixture();
  const { db } = panel.store;
  const socket = await listen(panel);
  appendTask(panel);
  seedRequirement(panel, "pending");
  patchBody(panel, "pending", { requirement: { ...groupBody(panel, "pending").requirement, title: "Pending title", idea: "First sentence.\nFull tooltip." } });
  await importPlan(panel, "judge");
  patchBody(panel, "judge", { status: "done", archived: closedMark,
    requirement: { ...groupBody(panel, "pending").requirement, title: "Accepted title" }, systemDebug: {
    source: { kind: "criteria-review", groupId: GROUP, taskId: "a", runId: null }, stackOn: null, inputHash: "a".repeat(64),
    settled: { at: 1, detail: null, state: "justified" },
  } });
  patchBody(panel, GROUP, { archived: archiveMark, stopped: true });
  const { planHash } = groupBody(panel, GROUP);
  const plan = JSON.parse(String(db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(planHash)!.body));
  for (const id of ["foreign", "opposite"]) {
    await importPlan(panel, id);
    const body = groupBody(panel, id);
    const repoId = id === "foreign" ? "elsewhere" : "repo";
    const scopedPlan = { ...plan, repoId, goal: `${id} plan` };
    const hash = sha256Canonical(scopedPlan);
    writeCanonicalRecord(panel.store, id, hash, canonicalBytes(scopedPlan).toString("utf8"));
    patchBody(panel, id, { projectKey: "repo", planHash: hash,
      plan: { ...body.plan, repoId, goal: scopedPlan.goal, planHash: hash }, proposal: { ...body.proposal, planHash: hash },
      archived: id === "foreign" ? archiveMark : closedMark });
    db.prepare("UPDATE budget_proposals SET body='{}' WHERE group_id=?").run(id);
  }
  const insertRun = db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'a',1,?,?)");
  insertRun.run("active-block", GROUP, 1, JSON.stringify({ phase: "work", state: "blocked", drive: { blockedAt: "B'" } }));
  insertRun.run("ceiling-block", GROUP, 0, JSON.stringify({ runId: "ceiling-block", phase: "work", state: "blocked", checkpointId: "ceiling-ceiling-block",
    liveCeilingStop: {}, drive: { blockedAt: "C", blockedReason: "checkpoint-id-conflict", outcome: "exhausted" } }));
  insertRun.run("detail-only", GROUP, 0, "{");
  insertRun.run("pending-run", "pending", 1, JSON.stringify({ phase: "work", state: "blocked", drive: { blockedAt: "A" } }));
  db.prepare("INSERT INTO recovery_blockers VALUES ('block',?,'detail-only','run','test',?)").run(GROUP, '{"evidenceIds":[]}');
  db.prepare("INSERT INTO recovery_blockers VALUES ('pending-block','pending',NULL,'group','test',?)").run('{"evidenceIds":[]}');
  db.prepare("INSERT INTO stop_intents VALUES (?,'pause',1,?)").run(GROUP,
    canonicalBytes({ mode: "pause", state: "paused", frozenRunIds: ["detail-only"], acceptedAt: null, deadlineAt: null }).toString("utf8"));

  const legacyPaths = [legacy + "tasks", legacy + "requirements", "/api/control/summary"];
  db.prepare("INSERT INTO activity(group_id,at,kind,body) VALUES (?,?,'archived','{}'),(?,?,'archived','{}')")
    .run(GROUP, 418, "pending", 419);
  for (const [id, decoy] of [[GROUP, "elsewhere"], ["foreign", "repo"]] as const) {
    const { plan, ...body } = groupBody(panel, id);
    const { repoId, ...planFields } = plan;
    putBody(panel, id, `${JSON.stringify(body).slice(0, -1)},"plan":{"repoId":"${decoy}"},"plan":${JSON.stringify(planFields).slice(0, -1)},"repoId":"${decoy}","repoId":"${repoId}"}}`);
  }
  // Poison proposal hydration while keeping the group's plan authority and card facts intact.
  db.prepare("UPDATE budget_proposals SET body='{}' WHERE group_id=?").run(GROUP);
  const before = await Promise.all(legacyPaths.map(path => read(socket, path)));
  const counts = installControlReadCounters(panel.store);
  try {
    const result = await history(socket, archived);
    expect(result).toEqual({ schema: "orca-control-task-history-v1", epoch: panel.epoch, generation: 0,
      changeSeq: expect.any(Number), kind: "archived", repoId: "repo", resetRequired: false,
      cards: [
        { groupId: GROUP, repoId: "repo", kind: "archived", storedState: "draft", goal: "Ship a",
          completion: { done: 2, total: 2 }, branch: `orca/${GROUP}`, updatedAt: 418, stopMode: "pause", stopState: "paused", recoveryBlockerCount: 3, needsYou: false },
        { groupId: "pending", repoId: "repo", kind: "archived", storedState: "clarifying", goal: "First sentence.\nFull tooltip.", title: "Pending title",
          branch: "orca/pending", updatedAt: 419, stopMode: null, stopState: null, recoveryBlockerCount: 1, needsYou: false },
      ], unreadable: [], nextCursor: null });
    const observed = counts.snapshot();
    expect(observed.executions.filter(x => x.sql.includes("FROM execution_snapshots")).map(x => x.rows)).toEqual([1, 1, 1]);
    expect(observed.executions.filter(x => /(?:FROM|JOIN) work_items\b/.test(x.sql)).map(x => x.rows)).toEqual([2]);
    expect(observed.executions.filter(x => /SELECT .*\bbody\b.* FROM runs WHERE/i.test(x.sql)).map(x => x.rows)).toEqual([2]);
    expect(observed.executions.filter(x => /FROM (?:budget_proposals|allocations|estimates|requirement_rounds|requirement_drafts)\b/i.test(x.sql))).toEqual([]);
    expect([...observed.parses.keys()].sort()).toEqual([`runs:${GROUP}:active-block`, `runs:${GROUP}:ceiling-block`, `work_items:${GROUP}:a`, `work_items:${GROUP}:b`].sort());
    expect([...observed.groupParses.values()]).toEqual([1, 1, 1, 1, 1]);
  } finally { counts.restore(); }
  const judgeQuery = exact("kind=closed&repoId=repo", "judge");
  const judged = await history(socket, judgeQuery);
  expect(judged.cards).toMatchObject([{ groupId: "judge", storedState: "done", goal: "Ship a", title: "Accepted title", completion: { done: 1, total: 1 } }]);
  const http = await get(panel, `${route}?${judgeQuery}`);
  expect(http.status).toBe(200);
  expect(await http.json()).toEqual(judged);
  expect(await Promise.all(legacyPaths.map(path => read(socket, path)))).toEqual(before);
  expect(before[0].unreadable).toEqual(expect.arrayContaining([expect.objectContaining({ groupId: GROUP })]));
  const detail = await overSocket(socket, "GET", `/api/control/groups/${GROUP}`);
  expect(detail.status).toBe(423);
  expect(JSON.parse(detail.text)).toMatchObject({ error: { code: "recovery-blocked" } });
  expect((await overSocket(socket, "GET", "/api/control/groups/pending/requirement")).status).toBe(200);
  const pendingDetail = await overSocket(socket, "GET", "/api/control/groups/pending");
  expect(pendingDetail.status).toBe(422);
  expect(JSON.parse(pendingDetail.text)).toMatchObject({ error: { code: "requirement-not-split" } });
  const expectedRevision = Number(db.prepare("SELECT revision FROM groups WHERE id='judge'").get()!.revision);
  const convert = await command(panel, "/api/control/groups/judge/archive", { commandId: "convert-judge", expectedRevision, payload: {} });
  expect(convert).toMatchObject({ status: 200, body: { result: { kind: "archived" } } });
  const { requirement } = groupBody(panel, "judge");
  patchBody(panel, "judge", { requirement: { ...requirement, idea: null, priorAgentSlots: [null] } });
  expect((await history(socket, exact(archived, "judge"))).cards).toMatchObject([{ groupId: "judge", kind: "archived", goal: "Ship a", title: "Accepted title" }]);
  const acceptedDetail = await overSocket(socket, "GET", "/api/control/groups/judge/requirement");
  expect(acceptedDetail.status).toBe(423);
  expect(JSON.parse(acceptedDetail.text)).toMatchObject({ error: { code: "recovery-blocked", message: expect.stringContaining("requirement-block:idea") } });
  patchBody(panel, "pending", { requirement: { ...groupBody(panel, "pending").requirement, idea: null } });
  expect((await history(socket, exact(archived, "pending"))).unreadable).toEqual([
    { groupId: "pending", kind: "archived", repoId: "repo", reason: "requirement-block:idea", requirement: true },
  ]);
});

it("keeps scoped diagnostics and handles duplicate owner facts", async () => {
  const { panel } = await panelFixture();
  const { db } = panel.store;
  const socket = await listen(panel);
  const ids = ["bad-status", "body-id", "dup-in", "dup-out", "foreign-stale", "mark-invalid", "missing-owner", "round-only", "stop-bad"];
  for (const id of ids) seedRequirement(panel, id);
  const invalidStatus = JSON.stringify(groupBody(panel, "bad-status"));
  putBody(panel, "bad-status", `${invalidStatus.slice(0, -1)},"status":"archived"}`);
  patchBody(panel, "body-id", { groupId: "other-identity" });
  patchBody(panel, "missing-owner", { requirement: { ...groupBody(panel, "missing-owner").requirement, repoId: null } });
  const invalidMark = JSON.stringify(groupBody(panel, "mark-invalid"));
  putBody(panel, "mark-invalid", `${invalidMark.slice(0, -1)},"archived":42}`);
  patchBody(panel, "stop-bad", { stopped: true });
  db.prepare("UPDATE requirement_rounds SET body='{}' WHERE group_id='round-only'").run();
  const duplicate = (id: string, first: string, last: string) => {
    const { requirement, archived: _archived, status: _status, ...body } = groupBody(panel, id);
    const { repoId: _repoId, ...fields } = requirement;
    putBody(panel, id, `${JSON.stringify(body).slice(0, -1)},"status":"wrong","status":"clarifying","plan":{"repoId":"bogus"},"plan":null,`
      + `"archived":42,"archived":{"at":1,"actor":"human","kind":"invalid","kind":"closed"},`
      + `"requirement":{"repoId":"decoy"},"requirement":${JSON.stringify(fields).slice(0, -1)},"repoId":"${first}","repoId":"${last}"}}`);
  };
  duplicate("dup-in", "elsewhere", "repo");
  duplicate("dup-out", "repo", "elsewhere");
  for (let n = 0; n < 10 && advanceGroupMembership(panel.store).kind !== "ready"; n++) { /* bounded fixture backfill */ }
  patchBody(panel, "foreign-stale", { requirement: { ...groupBody(panel, "foreign-stale").requirement, repoId: "elsewhere" } });
  db.prepare("DELETE FROM derived_group_membership_dirty WHERE id='foreign-stale'").run();
  expect(db.prepare("SELECT repo_id FROM derived_group_terminal WHERE id='foreign-stale'").get()).toEqual({ repo_id: "repo" });
  const original = groupBody(panel, GROUP);
  await importPlan(panel, "canonical-missing");
  const absent = "b".repeat(64), missing = groupBody(panel, "canonical-missing");
  patchBody(panel, "canonical-missing", { archived: archiveMark, planHash: absent,
    plan: { ...missing.plan, planHash: absent }, proposal: { ...missing.proposal, planHash: absent } });
  await importPlan(panel, "recorded-conflict");
  patchBody(panel, "recorded-conflict", { archived: archiveMark, requirement: groupBody(panel, "foreign-stale").requirement });
  const canonical = JSON.parse(String(db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(original.planHash)!.body));
  const foreignPlan = { ...canonical, repoId: "elsewhere" }, foreignHash = sha256Canonical(foreignPlan);
  writeCanonicalRecord(panel.store, GROUP, foreignHash, canonicalBytes(foreignPlan).toString("utf8"));
  patchBody(panel, GROUP, { archived: archiveMark, planHash: foreignHash,
    plan: { ...original.plan, planHash: foreignHash }, proposal: { ...original.proposal, planHash: foreignHash } });
  const scoped = await history(socket, archived);
  expect(scoped.cards.map(c => c.groupId)).toEqual(["round-only"]);
  expect(scoped.unreadable).toEqual([
    { groupId: "canonical-missing", repoId: "repo", kind: "archived", reason: "recovery-blocked", requirement: false },
    { groupId: "stop-bad", repoId: "repo", kind: "archived", reason: "stop-intent-missing", requirement: true },
  ]);
  const all = await history(socket, "kind=archived");
  expect(all.cards.map(c => c.groupId)).toEqual(["foreign-stale", "round-only"]);
  expect(all.unreadable.filter(d => d.repoId === null).map(d => d.groupId))
    .toEqual(["bad-status", "body-id", GROUP, "missing-owner", "recorded-conflict"]);
  expect(all.unreadable).toEqual(expect.arrayContaining([
    { groupId: GROUP, repoId: null, kind: "archived", reason: "group-summary:repository-mismatch", requirement: false },
    { groupId: "body-id", repoId: null, kind: "archived", reason: "group-identity", requirement: true },
  ]));
  expect((await history(socket, "kind=closed&repoId=repo")).cards.map(c => c.groupId)).toEqual(["dup-in"]);
  expect((await history(socket, "kind=closed&repoId=elsewhere")).cards.map(c => c.groupId)).toEqual(["dup-out"]);
  expect((await history(socket, exact("kind=closed", "dup-out", "dup-in"))).cards.map(c => c.groupId).sort()).toEqual(["dup-in", "dup-out"]);
  expect((await history(socket, exact(archived, ...ids, GROUP, "canonical-missing", "recorded-conflict"))).unreadable).toEqual(scoped.unreadable);
  expect((await read(socket, legacy + "tasks&repoId=repo")).unreadable).toEqual(expect.arrayContaining([
    expect.objectContaining({ groupId: "body-id" }), expect.objectContaining({ groupId: "round-only" }),
  ]));
});

it("keeps a valid card beside an unencodable plan in the same page or exact read", async () => {
  const { panel } = await panelFixture();
  const socket = await listen(panel);
  const { db } = panel.store;
  seedRequirement(panel, "good-archive");
  const body = groupBody(panel, GROUP);
  const plan = JSON.parse(String(db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(body.planHash)!.body));
  // This damaged record has the claimed hash and a schema-shaped plan, but cannot prove a different live owner.
  const bad = JSON.stringify({ ...plan, repoId: "elsewhere", goal: "invalid-\ud800" });
  const hash = createHash("sha256").update(bad).digest("hex");
  db.prepare("INSERT INTO execution_snapshots(hash,group_id,body) VALUES (?,?,?)").run(hash, GROUP, bad);
  patchBody(panel, GROUP, { archived: archiveMark, planHash: hash,
    plan: { ...body.plan, planHash: hash }, proposal: { ...body.proposal, planHash: hash } });
  for (const query of [archived, exact(archived, GROUP, "good-archive")]) {
    const answer = await history(socket, query);
    expect(answer.cards.map(card => card.groupId)).toEqual(["good-archive"]);
    expect(answer.unreadable).toEqual([{ groupId: GROUP, repoId: "repo", kind: "archived", reason: "recovery-blocked", requirement: false }]);
  }
});

it("continues bounded pages and converges with exact scoped reads", async () => {
  const { panel } = await panelFixture();
  const { db } = panel.store;
  const socket = await listen(panel);
  const insert = db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
  seedRequirement(panel, "a000");
  patchBody(panel, "a000", { flow: { role: 9007199254740992 } });
  for (let n = 1; n < 126; n++) insert.run(`a${String(n).padStart(3, "0")}`, '{"flow":{"role":"child"}}');
  insert.run("a-raw", "{");
  const badKey = `a~${"x".repeat(201)}`;
  insert.run(badKey, '{}');
  seedRequirement(panel, "zz-card");
  seedRequirement(panel, "zz-diagnostic");
  patchBody(panel, "zz-diagnostic", { stopped: true });
  seedRequirement(panel, "zz-foreign", "elsewhere");
  seedRequirement(panel, "zz-closed", "repo", closedMark);
  const query = `${archived}&limit=1`;
  const counter = installControlReadCounters(panel.store);
  let first: History;
  try {
    first = await history(socket, query);
    expect(first).toMatchObject({ cards: [], unreadable: [], resetRequired: false, nextCursor: expect.any(String) });
    expect(counter.snapshot().executions.filter(x => x.sql.includes("FROM (SELECT id, body, rowid FROM groups")).map(x => x.rows)).toEqual([129]);
  } finally { counter.restore(); }
  expect((await overSocket(socket, "GET", `${route}?${archived}`, {})).status).toBe(400);
  expect((await overSocket(socket, "GET", `${route}?${archived}`, { "x-orca-client": "cli", "x-orca-person-token": "invalid" })).status).toBe(401);
  expect((await get(panel, `${route}?${archived}`, "none")).status).toBe(401);
  for (const bad of ["", "kind=terminal", `${archived}&kind=closed`, `${archived}&repoId=repo`, `${archived}&repoId=`,
    `${archived}&limit=01`, `${archived}&limit=101`, `${archived}&cursor=broken`, `${archived}&unknown=1`, `${archived}&ids=`,
    exact(archived, "zz-card", "zz-card"), exact(archived, "bad/id"), exact(`${archived}&limit=40`, "zz-card"),
    exact(archived, ...Array.from({ length: 33 }, (_, n) => `id-${n}`)), `${archived}&ids=zz-card&ids=zz-closed`]) {
    const response = await overSocket(socket, "GET", `${route}?${bad}`);
    expect(response.status, bad).toBe(400);
    expect(JSON.parse(response.text)).toMatchObject({ error: { code: "query-invalid" } });
  }
  const legacyFirst = await read(socket, legacy + "tasks&limit=1");
  expect(legacyFirst.nextCursor).toEqual(expect.any(String));
  for (const refusal of [next("kind=archived", first.nextCursor!), next("kind=closed&repoId=repo", first.nextCursor!),
    next(query, legacyFirst.nextCursor), next(exact(archived, "zz-card"), first.nextCursor!)]) {
    expect((await overSocket(socket, "GET", `${route}?${refusal}`)).status, refusal).toBe(400);
  }
  expect((await overSocket(socket, "GET", next(legacy + "tasks", first.nextCursor!))).status).toBe(400);
  const continuation = next(query, first.nextCursor!);
  recordProjectionChange(panel.store, ["a000", "zz-card"]);
  const delta = await read(socket, `/api/control/open-groups?sinceChangeSeq=${first.changeSeq}&generation=${first.generation}`);
  expect(delta).toMatchObject({ resetRequired: false, removedGroupIds: ["zz-card"] });
  const second = await history(socket, continuation);
  expect(second).toMatchObject({ generation: first.generation, changeSeq: first.changeSeq + 1, resetRequired: false,
    cards: [{ groupId: "zz-card" }], unreadable: [], nextCursor: expect.any(String) });
  const third = await history(socket, next(query, second.nextCursor!));
  expect(third).toMatchObject({ resetRequired: false, cards: [], unreadable: [{ groupId: "zz-diagnostic" }], nextCursor: expect.any(String) });
  expect(await history(socket, next(query, third.nextCursor!))).toMatchObject({ resetRequired: false, cards: [], unreadable: [], nextCursor: null });
  const check = await history(socket, exact(archived, "absent", "a000", "zz-card", "zz-closed", "zz-diagnostic", "zz-foreign"));
  expect(check).toEqual({ ...second, unreadable: third.unreadable, nextCursor: null });
  const reset = { resetRequired: true, cards: [], unreadable: [], nextCursor: null };
  expect(await history(await listen(panel, "next-epoch"), continuation)).toMatchObject({ ...reset, epoch: "next-epoch" });
  db.prepare("UPDATE groups SET id='zz-reused' WHERE id=?").run(badKey);
  expect(await history(socket, continuation)).toMatchObject({ ...reset, generation: first.generation });
  db.prepare("DELETE FROM groups WHERE id='zz-reused'").run();
  expect(await history(socket, continuation)).toMatchObject({ ...reset, generation: first.generation });
  expect(await history(socket, exact(archived, ...Array.from({ length: 32 }, (_, n) => `absent-${n}`)))).toMatchObject({
    resetRequired: false, nextCursor: null, cards: [], unreadable: [],
  });
  const afterCard = next(query, second.nextCursor!);
  const foreign = new DatabaseSync(join(panel.store.stateDir, "control.sqlite"));
  try { foreign.prepare("UPDATE groups SET body=? WHERE id='zz-foreign'").run('{"flow":{"role":"child"}}'); }
  finally { foreign.close(); }
  expect(await history(socket, afterCard)).toMatchObject({ ...reset, generation: first.generation + 1 });
  expect((await history(socket, exact(archived, "absent"))).cards).toEqual([]);
});
