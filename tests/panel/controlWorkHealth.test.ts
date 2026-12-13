import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { afterEach, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { projectionJournalRetention, readProjectionState, recordProjectionChange } from "../../src/control/projectionJournal.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { WebControlService } from "../../src/control/webService.js";
import { readControlSummary } from "../../src/panel/controlViews.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";
import { overSocket } from "./fixtures/socketPanel.js";

const exec = promisify(execFile);
const checkout = resolve(import.meta.dirname, "../..");
const base = "/api/control/";
const absent = { status: 404, body: { error: { code: "route-not-found" } } };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup({ epoch = "test-epoch", configured = true, indexed = false, trace = false } = {}) {
  const fixture = await webFixture(profileSnapshot(), [{ taskId: "a" }], { storeNow: () => 1_700_000_000_000 });
  cleanups.push(fixture.dispose);
  const { store, root } = fixture;
  const counters = trace ? installControlReadCounters(store) : undefined;
  if (counters) cleanups.push(async () => counters.restore());
  const requests: string[] = [];
  let override: { status: number; body: unknown } | "bad-json" | "timeout" | "drop" | "truncate" | undefined;
  const app = express();
  app.use((req, res, next) => {
    const path = req.path.slice(base.length);
    requests.push(path);
    if (path !== "work-health" || override === undefined) return next();
    if (override === "bad-json") { res.status(200).type("json").send("{"); return; }
    if (override === "timeout") return;
    if (override === "drop") { req.socket.destroy(); return; }
    if (override === "truncate") {
      res.writeHead(200, { "content-type": "application/json", "content-length": 500 });
      res.write("{", () => req.socket.end());
      return;
    }
    res.status(override.status).json(override.body);
  });
  const service = new WebControlService(fixture.deps);
  const deps = { store, epoch, config: { async readView(): Promise<never> { throw new Error("unexpected provider config read"); } },
    ...(configured ? { service } : {}), ...(indexed ? { openMembershipRead: "verified-membership-snapshot" as const } : {}) };
  app.use(buildControlSocketApp(deps));
  const socket = await bindControlSocket(app, controlSocketPath(store.stateDir));
  if (!("close" in socket)) throw new Error(JSON.stringify(socket));
  cleanups.push(socket.close);
  const env = { PATH: process.env.PATH, HOME: root, ORCA_PANEL_DIR: join(root, "panel"),
    ORCA_CONTROL_DIR: root, ORCA_PROJECTS_FILE: join(root, "projects.json"), ORCA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    XDG_CONFIG_HOME: join(root, ".config"), ORCA_AGENTS_TABLE: join(root, "agents.json") };
  async function cli(...args: string[]) {
    requests.length = 0;
    const result = await exec(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "tsx", "src/cli.ts", ...args,
      "--control-state-dir", store.stateDir], { cwd: checkout, env }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: Error & { code?: unknown; stdout: string; stderr: string }) => {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      });
    return { ...result, requests: [...requests] };
  }
  return { ...fixture, cli, deps, counters, get: (path: string) => overSocket(socket.path, "GET", base + path), setOverride: (answer: typeof override) => { override = answer; } };
}

const compactEmpty = { schema: "orca-control-work-health-v1", totalGroups: 0, openGroups: 0, blocked: 0,
  stopped: 0, refused: 0, blockers: 0, needsYou: 0, dispatchBlocked: false, confirming: [] };
const healthReads = (requests: string[]) => requests.filter((path) => ["summary", "recovery", "work-health"].includes(path));
const healthLines = (text: string) => text.split("\n").filter((line) => /^(ok|warn|fail) (work|panel):/.test(line));

async function parity(h: Awaited<ReturnType<typeof setup>>, args: string[], legacyReads = ["summary", "recovery"]) {
  h.setOverride(absent);
  const { requests: fallbackReads, ...legacy } = await h.cli(...args);
  h.setOverride(undefined);
  const { requests: compactReads, ...compact } = await h.cli(...args);
  expect(compact).toEqual(legacy);
  expect(healthReads(compactReads)).toEqual(["work-health"]);
  expect(healthReads(fallbackReads)).toEqual(["work-health", ...legacyReads]);
  return legacy;
}

it("sends one compact read and keeps complete text and JSON across ordered waits and terminal groups", async () => {
  const h = await setup();
  for (const id of ["z-limited", "archived", "closed", "hidden", "unreadable"]) h.importDeferred(id);
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',1000000) WHERE id IN ('g','z-limited')").run();
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?").run('{"at":100,"actor":"human"}', "archived");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done','$.archived',json(?)) WHERE id=?").run('{"at":100,"actor":"human","kind":"closed"}', "closed");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.flow',json(?)) WHERE id='hidden'").run('{"role":"child","flowRunId":"flow"}');
  h.store.db.prepare("UPDATE groups SET body='{}' WHERE id='unreadable'").run();
  const blocker = h.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES (?,?,NULL,'group','fixture','{\"evidenceIds\":[]}')");
  for (const id of ["archived", "closed", "hidden", "unreadable"]) blocker.run(id, id);
  const summary = await h.get("summary");
  const recovery = await h.get("recovery");
  expect(summary.status).toBe(200);
  expect(recovery.status).toBe(200);
  expect(JSON.parse(summary.text).groups.map(({ groupId }: { groupId: string }) => groupId)).toEqual(["archived", "closed", "g", "z-limited"]);
  expect(JSON.parse(recovery.text).blockers).toHaveLength(4);

  const text = await parity(h, ["status"]);
  expect(text.code).toBe(0);
  expect(healthLines(text.stdout)).toEqual([
    `ok panel: answering on ${controlSocketPath(h.store.stateDir)} (4 groups)`,
    "warn work: 2 groups, 0 blocked tasks, 0 stopped, 0 refused persistently, 2 recovery blockers, 2 needing you (g has a token limit, so Orca does not confirm it: confirm to start: orca group confirm g; z-limited has a token limit, so Orca does not confirm it: confirm to start: orca group confirm z-limited): work is waiting on a person -- read: orca recovery list, orca group list",
  ]);
  const json = await parity(h, ["status", "--json"]);
  expect(json.stdout.trim().split("\n")).toHaveLength(1);
  const compact = await h.get("work-health");
  expect(compact.status).toBe(200);
  expect(JSON.parse(compact.text)).toEqual({ ...compactEmpty, totalGroups: 4, openGroups: 2, blockers: 2, needsYou: 2,
    confirming: [{ groupId: "g", reason: "limited" }, { groupId: "z-limited", reason: "limited" }] });
  expect(Buffer.byteLength(compact.text)).toBeLessThan(Buffer.byteLength(summary.text) + Buffer.byteLength(recovery.text));
});

const modes = [{ mode: "live", indexed: false }, { mode: "verified membership", indexed: true }];
function installMembership(store: Awaited<ReturnType<typeof setup>>["store"]) {
  expect(advanceGroupMembership(store)).toEqual({ kind: "pending", visited: 0 });
  expect(advanceGroupMembership(store).kind).toBe("ready");
}
const archive = (h: Awaited<ReturnType<typeof setup>>, id: string) => h.store.db.prepare(
  "UPDATE groups SET body=json_set(body,'$.archived',json('{\"at\":100,\"actor\":\"human\"}')) WHERE id=?",
).run(id);
const membershipQueries = (counters: NonNullable<Awaited<ReturnType<typeof setup>>["counters"]>) =>
  counters.snapshot().executions.flatMap(({ sql, method }) => {
    if (method !== "all") return [];
    if (sql.includes("FROM main.derived_group_membership AS m")) return ["indexed"];
    if (sql.includes("AS mark") && sql.includes("FROM main.groups g ORDER BY")) return ["live"];
    return [];
  });

it.each(modes)("keeps blockers for unreadable archives in $mode mode despite terminal membership", async ({ indexed }) => {
  const h = await setup({ indexed, trace: true });
  const { db } = h.store;
  const counters = h.counters!;
  h.importDeferred("archive-plan", "plan-repo");
  h.importDeferred("archive-proposal", "proposal-repo");
  const insertBlocker = db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES (?,?,'group','fixture','{\"evidenceIds\":[]}')");
  for (const id of ["archive-plan", "archive-proposal"]) {
    archive(h, id);
    insertBlocker.run(id, id);
  }
  if (indexed) installMembership(h.store);
  async function witness(archived: string[], unreadable: Array<{ groupId: string; reason: string; requirement: boolean }>, totalGroups: number, blockers: number) {
    const summary = await h.get("summary");
    expect(summary.status).toBe(200);
    const view = JSON.parse(summary.text);
    expect(view.groups.map(({ groupId }: { groupId: string }) => groupId)).toEqual([...archived, "g"]);
    expect(view.groups.filter(({ archived }: { archived?: boolean }) => archived).map(({ groupId }: { groupId: string }) => groupId)).toEqual(archived);
    expect(view.unreadable ?? []).toEqual(unreadable);
    const recovery = await h.get("recovery");
    expect(recovery.status).toBe(200);
    expect(JSON.parse(recovery.text).blockers.map(({ groupId, scope }: { groupId: string; scope: string }) => [groupId, scope]))
      .toEqual([["archive-plan", "group"], ["archive-proposal", "group"]]);
    counters.reset();
    const compact = await h.get("work-health");
    expect(membershipQueries(counters)).toEqual(indexed ? ["indexed", "indexed"] : ["live", "live"]);
    expect(compact.status).toBe(200);
    expect(JSON.parse(compact.text)).toEqual({ ...compactEmpty, totalGroups, openGroups: 1, blockers, needsYou: 1,
      confirming: [{ groupId: "g", reason: "limited" }] });
    if (indexed) expect(db.prepare("SELECT id,membership FROM derived_group_membership ORDER BY id").all()).toEqual([
      { id: "archive-plan", membership: "archived" }, { id: "archive-proposal", membership: "archived" }, { id: "g", membership: "open" },
    ]);
    const status = await parity(h, ["status", "--json"]);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout).body.checks).toEqual(expect.arrayContaining([
      { level: "ok", subject: "panel", fact: `answering on ${controlSocketPath(h.store.stateDir)} (${totalGroups} groups)` },
      { level: "warn", subject: "work", fact: expect.stringContaining(`, ${blockers} recovery blocker${blockers === 1 ? "" : "s"}, 1 needing you`) },
    ]));
    // Independently prove whose blocker survived: deleting the unreadable group's blocker leaves the readable archive's.
    for (const { groupId } of unreadable) {
      expect(db.prepare("DELETE FROM recovery_blockers WHERE id=?").run(groupId).changes).toBe(1);
      const withoutUnreadableBlocker = await h.get("work-health");
      expect(withoutUnreadableBlocker.status).toBe(200);
      expect(JSON.parse(withoutUnreadableBlocker.text)).toEqual({ ...JSON.parse(compact.text), blockers: 0 });
      insertBlocker.run(groupId, groupId);
    }
  }
  await witness(["archive-plan", "archive-proposal"], [], 3, 0);
  const plan = db.prepare(`SELECT hash,group_id,body FROM execution_snapshots
    WHERE hash=(SELECT json_extract(body,'$.planHash') FROM groups WHERE id='archive-plan')`).get()!;
  expect(db.prepare("DELETE FROM execution_snapshots WHERE hash=?").run(plan.hash!).changes).toBe(1);
  await witness(["archive-proposal"], [{ groupId: "archive-plan", reason: "recovery-blocked", requirement: false }], 2, 1);
  db.prepare("INSERT INTO execution_snapshots(hash,group_id,body) VALUES (?,?,?)").run(plan.hash!, plan.group_id!, plan.body!);
  expect(db.prepare("UPDATE budget_proposals SET body=' '||body WHERE group_id='archive-proposal'").run().changes).toBe(1);
  await witness(["archive-plan"], [{ groupId: "archive-proposal", reason: "proposal-noncanonical", requirement: false }], 2, 1);
});

it.each(modes)("falls back to the review problem when overview rejects work ownership in $mode mode", async ({ indexed }) => {
  const h = await setup({ indexed, trace: true });
  const { db } = h.store;
  const review = { state: "not-passed", why: "unfunded", autoFixRounds: 1,
    rounds: [{ roundNo: 1, tip: "a".repeat(40), runId: null, at: 1, result: "unfunded", criteria: [], summary: "no budget for the fix" }] };
  db.prepare("UPDATE groups SET body=json_set(body,'$.status','review','$.requirementReview',json(?)) WHERE id='g'").run(JSON.stringify(review));
  db.prepare("UPDATE work_items SET body=json_set(body,'$.status','done') WHERE group_id='g' AND id='a'").run();
  if (indexed) installMembership(h.store);
  const before = await h.get("overview");
  expect(before.status).toBe(200);
  expect(JSON.parse(before.text).groups).toContainEqual(expect.objectContaining({ groupId: "g", needsYou: true }));
  expect(db.prepare("UPDATE work_items SET body=json_set(body,'$.workItemId','wrong-owner') WHERE group_id='g' AND id='a'").run().changes).toBe(1);
  const overview = await h.get("overview");
  expect(overview.status).toBe(200);
  expect(JSON.parse(overview.text).issues).toEqual([{ groupId: "g", repoId: null, reason: "work-item-authority:a" }]);
  const summary = await h.get("summary");
  expect(summary.status).toBe(200);
  const view = JSON.parse(summary.text);
  expect(view.unreadable ?? []).toEqual([]);
  expect(view.groups).toHaveLength(1);
  expect(view.groups[0]).toMatchObject({ groupId: "g", groupProblem: { code: "requirement-review-not-passed:unfunded", why: "unfunded" } });
  expect(view.groups[0]).not.toHaveProperty("needsYou");
  h.counters!.reset();
  const compact = await h.get("work-health");
  expect(membershipQueries(h.counters!)).toEqual(indexed ? ["indexed", "indexed"] : ["live", "live"]);
  expect(compact.status).toBe(200);
  expect(JSON.parse(compact.text)).toEqual({ ...compactEmpty, totalGroups: 1, openGroups: 1, needsYou: 1 });
  const status = await parity(h, ["status"]);
  expect(status.code).toBe(0);
  expect(healthLines(status.stdout)[1]).toMatch(/^warn work: 1 group, .*0 recovery blockers, 1 needing you/);
});

it.each(modes)("refuses before starting recovery if an archive has malformed pending decision bytes in $mode mode", async ({ indexed }) => {
  const h = await setup({ indexed, trace: true });
  const { db } = h.store;
  const counters = h.counters!;
  h.importDeferred("archive", "archive-repo");
  archive(h, "archive");
  db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('past','archive','a',1,0,'{}')").run();
  db.prepare(`INSERT INTO pending_decisions(id,group_id,run_id,ledger_run,entry_index,state,body)
    VALUES ('pending','archive','past','ledger',0,'pending','{}')`).run();
  if (indexed) installMembership(h.store);
  const baseline = await h.get("summary");
  expect(baseline.status).toBe(200);
  expect(JSON.parse(baseline.text).groups).toContainEqual(expect.objectContaining({ groupId: "archive", archived: true }));
  const recoveryStarted = () => counters.snapshot().executions.some(({ sql }) =>
    sql === "SELECT group_id,kind FROM scheduler_wakes WHERE delivered=0 ORDER BY rowid");
  counters.reset();
  expect((await h.get("work-health")).status).toBe(200);
  expect(membershipQueries(counters)).toEqual(indexed ? ["indexed", "indexed"] : ["live", "live"]);
  expect(recoveryStarted()).toBe(true);
  expect(db.prepare("UPDATE pending_decisions SET body='{' WHERE id='pending'").run().changes).toBe(1);
  const summary = await h.get("summary");
  expect(summary.status).toBe(400);
  expect(JSON.parse(summary.text).error).toMatchObject({ code: "control-non-json-payload", message: "The command body is not valid V1 JSON." });
  counters.reset();
  expect(await h.get("work-health")).toEqual(summary);
  expect(membershipQueries(counters)).toEqual([]);
  expect(recoveryStarted()).toBe(false);
  const status = await parity(h, ["status"], ["summary"]);
  expect(status.code).toBe(1);
  expect(healthLines(status.stdout)).toEqual([
    `fail panel: ${controlSocketPath(h.store.stateDir)} answered 400`,
    "warn work: unknown: the panel answered summary 400",
  ]);
});

it("enumerates the complete summary universe once, only for full, forced and reset scopes", async () => {
  const h = await setup({ trace: true });
  const { store } = h;
  h.importDeferred("history", "history-repo");
  archive(h, "history");
  h.importDeferred("flow", "flow-repo");
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.flow',json('{\"role\":\"child\",\"flowRunId\":\"run\"}')) WHERE id='flow'").run();
  const stale = readProjectionState(store).changeSeq;
  for (let i = 0; i < projectionJournalRetention; i++) recordProjectionChange(store, ["g"]);
  const covered = recordProjectionChange(store, ["g"]);
  const changeSeq = recordProjectionChange(store, ["g", "flow"]);
  const cases = [
    ["full", null, false, true, ["g", "history"]],
    ["forced", covered, true, true, ["g", "history"]],
    ["delta", covered, false, false, ["g"]],
    ["reset", stale, false, true, ["g", "history"]],
  ] as const;
  const counts = Object.fromEntries(cases.map(([name, cursor, force, resetRequired, groupIds]) => {
    h.counters!.reset();
    const result = readOnlySnapshot(store, () => readControlSummary(store, "fixed-epoch", cursor, force));
    expect(result).toMatchObject({ changeSeq, resetRequired });
    expect(result.groups.map(({ groupId }) => groupId)).toEqual(groupIds);
    expect(result.unreadable ?? []).toEqual([]);
    const rowsFor = (matches: (sql: string) => boolean) => h.counters!.snapshot().executions
      .filter(({ sql, method }) => method === "all" && matches(sql)).map(({ rows }) => rows);
    return [name, {
      allGroupIds: rowsFor(sql => sql.startsWith("SELECT g.id AS id FROM groups g WHERE")),
      flowFilter: rowsFor(sql => sql.startsWith("SELECT g.id AS id FROM json_each(?) ids JOIN groups g")),
      journalDelta: rowsFor(sql => sql.includes("FROM projection_journal WHERE change_seq>?")),
      journalReset: rowsFor(sql => sql === "SELECT id AS group_id,projection_seq FROM groups ORDER BY id"),
    }];
  }));
  expect(counts).toEqual({
    full: { allGroupIds: [2], flowFilter: [], journalDelta: [], journalReset: [] },
    forced: { allGroupIds: [2], flowFilter: [], journalDelta: [], journalReset: [] },
    delta: { allGroupIds: [], flowFilter: [1], journalDelta: [2], journalReset: [] },
    reset: { allGroupIds: [2], flowFilter: [], journalDelta: [], journalReset: [3] },
  });
});

it.each(["ownerless global blocker", "corrupt deferred wake"])("keeps the successful panel line when legacy recovery refuses a %s", async (failure) => {
  const h = await setup({ configured: false });
  const db = h.store.db;
  db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('owned','g','group','fixture','{\"evidenceIds\":[]}')").run();
  if (failure === "ownerless global blocker") {
    db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('ownerless',NULL,'global','fixture','{\"evidenceIds\":[]}')").run();
    expect(JSON.parse((await h.get("overview")).text).steps).toContainEqual(expect.objectContaining({ groupId: null, reason: "fixture" }));
  } else {
    h.importDeferred("corrupt");
    db.prepare("UPDATE groups SET body='{' WHERE id='corrupt'").run();
    db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('broken-wake','corrupt','resume','{}',0)").run();
  }
  h.store.dispatchBlocked = true;
  expect((await h.get("recovery")).status).toBe(failure === "ownerless global blocker" ? 423 : 400);
  const legacy = await parity(h, ["status"]);
  expect(legacy.code).toBe(0);
  expect(healthLines(legacy.stdout)).toEqual([
    `ok panel: answering on ${controlSocketPath(h.store.stateDir)} (1 group)`,
    "warn work: 1 group, 0 blocked tasks, 0 stopped, 0 refused persistently, 0 recovery blockers, 1 needing you (dispatch blocked): work is waiting on a person -- read: orca recovery list, orca group list",
  ]);
  expect(JSON.parse((await h.get("work-health")).text)).toEqual({ ...compactEmpty, totalGroups: 1, openGroups: 1, needsYou: 1, dispatchBlocked: true });
});

it("keeps the legacy summary failure status and never reads recovery after it", async () => {
  const h = await setup({ epoch: "" });
  const summary = await h.get("summary");
  expect(summary.status).toBe(423);
  const result = await parity(h, ["status"], ["summary"]);
  expect(result.code).toBe(1);
  expect(healthLines(result.stdout)).toEqual([
    `fail panel: ${controlSocketPath(h.store.stateDir)} answered 423`,
    "warn work: unknown: the panel answered summary 423",
  ]);
  expect(await h.get("work-health")).toEqual(summary);
});

it.each([
  { name: "denied with the fallback code", answer: { status: 403, body: absent.body }, panel: "answered 403" },
  { name: "404 with a different code", answer: { status: 404, body: { error: { code: "group-not-found" } } }, panel: "answered 404" },
  { name: "404 with no code", answer: { status: 404, body: {} }, panel: "answered 404" },
  { name: "a forged success from another schema", answer: { status: 200, body: { ...compactEmpty, schema: "orca-control-summary-v1" } }, panel: "control-cli-response-invalid" },
  { name: "an unsafe count", answer: { status: 200, body: { ...compactEmpty, blocked: Number.MAX_SAFE_INTEGER + 1 } }, panel: "control-cli-response-invalid" },
  { name: "extra fields", answer: { status: 200, body: { ...compactEmpty, groups: [] } }, panel: "control-cli-response-invalid" },
  { name: "a malformed JSON answer", answer: "bad-json" as const, panel: "control-cli-response-invalid" },
  { name: "a dropped connection", answer: "drop" as const, panel: "control-socket-error" },
  { name: "a response truncated after its headers", answer: "truncate" as const, panel: "control-socket-error" },
  { name: "a timeout", answer: "timeout" as const, panel: "control-socket-timeout" },
])("reports $name with work unknown and no fallback", async ({ answer, panel }) => {
  const h = await setup();
  h.setOverride(answer);
  const result = await h.cli("status", "--json");
  expect(result.code).toBe(1);
  expect(healthReads(result.requests)).toEqual(["work-health"]);
  expect(JSON.parse(result.stdout).body.checks).toEqual(expect.arrayContaining([
    { level: "fail", subject: "panel", fact: expect.stringContaining(panel) },
    { level: "warn", subject: "work", fact: expect.stringMatching(/^unknown[: (]/) },
  ]));
});

it("does not expose the compact route on the web channel", async () => {
  const h = await setup();
  const app = express();
  registerControlReadRoutes(app, h.deps, "web");
  const webSocket = await bindControlSocket(app, join(h.store.stateDir, "web-test.sock"));
  if (!("close" in webSocket)) throw new Error(JSON.stringify(webSocket));
  cleanups.push(webSocket.close);
  const summary = await overSocket(webSocket.path, "GET", base + "summary");
  expect(summary.status).toBe(200);
  const compact = await overSocket(webSocket.path, "GET", base + "work-health");
  expect(compact.status).toBe(404);
  expect(JSON.parse(compact.text).error.code).toBe("route-not-found");
});

it("keeps doctor and all-field JSON group list on their legacy reads", async () => {
  const h = await setup();
  const doctor = await h.cli("doctor");
  expect(healthReads(doctor.requests)).toEqual(["summary", "recovery"]);
  const groups = await h.cli("group", "list", "--json");
  expect(groups.code).toBe(0);
  expect(healthReads(groups.requests)).toEqual(["summary"]);
  expect(JSON.parse(groups.stdout).body).toEqual(JSON.parse((await h.get("summary")).text));
});
