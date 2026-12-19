import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { afterEach, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { systemDebugGroupId, terminallyFailedRun } from "../../src/control/systemDebug.js";
import { recordCapBlock } from "../../src/control/spendCaps.js";
import { driverHarness } from "../control/fixtures/driverHarness.js";
import { projectionJournalRetention, readProjectionState, recordProjectionChange } from "../../src/control/projectionJournal.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { WebControlService } from "../../src/control/webService.js";
import { readControlSummary } from "../../src/panel/controlViews.js";
import { groupNeedsYou, readControlOverview } from "../../src/panel/controlOverview.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { updateRevision } from "../../src/control/commandLedger.js";
import { insertClarifyingGroup } from "../../src/control/requirementRecords.js";
import { clarifyingInput } from "../control/fixtures/requirement.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";
import { overSocket } from "./fixtures/socketPanel.js";

const exec = promisify(execFile);
const checkout = resolve(import.meta.dirname, "../..");
const base = "/api/control/";
const absent = { status: 404, body: { error: { code: "route-not-found" } } };
const canonicalAbsent = { status: 404, body: { error: { code: "route-not-found", message: "old peer", commandRevision: null, evidenceIds: [], retryable: false } } };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup({ epoch = "test-epoch", configured = true, indexed = false, trace = false, current = false } = {}, existing?: Awaited<ReturnType<typeof webFixture>>) {
  const fixture = existing ?? await webFixture(profileSnapshot(), [{ taskId: "a" }], { storeNow: () => 1_700_000_000_000 });
  cleanups.push(fixture.dispose);
  const { store, root } = fixture;
  const counters = trace ? installControlReadCounters(store) : undefined;
  if (counters) cleanups.push(async () => counters.restore());
  const requests: string[] = [];
  let override: { status: number; body: unknown } | "bad-json" | "timeout" | "drop" | "truncate" | undefined;
  const app = express();
  let currentOverride: typeof override;
  app.use((req, res, next) => {
    const path = req.path.slice(base.length);
    requests.push(path);
    const answer = path === "work-health-v2" ? current ? currentOverride : canonicalAbsent : path === "work-health" ? override : undefined;
    if (answer === undefined) return next();
    if (answer === "bad-json") { res.status(200).type("json").send("{"); return; }
    if (answer === "timeout") return;
    if (answer === "drop") { req.socket.destroy(); return; }
    if (answer === "truncate") {
      res.writeHead(200, { "content-type": "application/json", "content-length": 500 });
      res.write("{", () => req.socket.end());
      return;
    }
    res.status(answer.status).json(answer.body);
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
  return { ...fixture, cli, deps, counters, get: (path: string) => overSocket(socket.path, "GET", base + path),
    setOverride: (answer: typeof override) => { override = answer; }, setCurrentOverride: (answer: typeof currentOverride) => { currentOverride = answer; } };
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

const confirmEstimateQuery = "SELECT 1 FROM estimates WHERE group_id=? AND state IN ('running','start-unknown') LIMIT 1";

async function confirmationDraft(trace = false) {
  const h = await setup({ trace });
  h.importDeferred("draft");
  archive(h, "g");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',NULL,'$.createdByPerson',json('true')) WHERE id='draft'").run();
  return h;
}

const draftOf = (body: { groups: Array<{ groupId: string }> }) => body.groups.find(group => group.groupId === "draft");

it.each([false, true])("uses one confirmation observation per decorated V1 response (defaults missing: %s)", async missing => {
  const h = await confirmationDraft(true);
  const counters = h.counters!;
  const defaults = h.deps.service!.deps.defaults();
  h.deps.service!.deps.defaults = () => missing ? null : defaults;
  for (const route of ["summary", "groups", "group-list?fields=awaitingConfirm,needsYou", "open-groups", "work-health"]) {
    counters.reset();
    const result = await h.get(route);
    expect(result.status, route).toBe(200);
    const body = JSON.parse(result.text);
    if (route === "work-health") {
      expect(body).toMatchObject({ needsYou: missing ? 1 : 0, confirming: missing ? [{ groupId: "draft", reason: "defaults-missing" }] : [] });
    } else {
      const draft = draftOf(body);
      expect(draft, route).toMatchObject({ groupId: "draft", needsYou: missing });
      if (missing) expect(draft, route).toHaveProperty("awaitingConfirm", "defaults-missing");
      else expect(draft, route).not.toHaveProperty("awaitingConfirm");
    }
    expect.soft(counters.snapshot().executions.filter(read => read.sql === confirmEstimateQuery), route).toHaveLength(1);
  }
});

it("keeps independent confirmation observations when the defaults changed", async () => {
  const h = await confirmationDraft(true);
  const defaults = h.deps.service!.deps.defaults();
  let observations = 0;
  h.deps.service!.deps.defaults = () => ++observations === 1 ? null : defaults;
  const result = await h.get("summary");
  expect(result.status).toBe(200);
  const draft = draftOf(JSON.parse(result.text));
  expect(draft).toMatchObject({ needsYou: true });
  expect(draft).not.toHaveProperty("awaitingConfirm");
  expect(h.counters!.snapshot().executions.filter(read => read.sql === confirmEstimateQuery)).toHaveLength(2);
});

it("discards a confirmation observation if overview fails after evaluating it", async () => {
  const h = await confirmationDraft();
  h.deps.service!.deps.defaults = () => null;
  let evaluated = 0, lateFailures = 0;
  const db = h.store.db;
  const original = db.prepare;
  db.prepare = function(sql) {
    const statement = original.call(db, sql);
    if (sql === confirmEstimateQuery) evaluated++;
    if (sql === "SELECT kind FROM scheduler_wakes WHERE group_id=? AND delivered=0" && evaluated === 1) {
      const execute = statement.all.bind(statement);
      Object.defineProperty(statement, "all", { value: (id: string) => {
        if (id === "draft") { lateFailures++; throw new Error("fixture: wake read after confirmation"); }
        return execute(id);
      } });
    }
    return statement;
  };
  try {
    const result = await h.get("summary");
    expect(lateFailures).toBe(1);
    expect(result.status).toBe(200);
    const draft = draftOf(JSON.parse(result.text));
    expect(draft).toMatchObject({ awaitingConfirm: "defaults-missing" });
    expect(draft).toHaveProperty("needsYou", true); // #668: an unreadable group is an Overview issue, so it needs the person
    expect(evaluated).toBe(2);
  } finally { db.prepare = original; }
});

it("keeps earlier and global attention when a later draft fails after emitting a step", async () => {
  const h = await setup();
  const { store } = h;
  h.importDeferred("late", "late-repo");
  h.importDeferred("history", "history-repo");
  archive(h, "history");
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',1000000) WHERE id='late'").run();
  const insert = store.db.prepare(`INSERT INTO recovery_blockers(id,group_id,scope,code,body)
    VALUES (?,?,?,'fixture','{"evidenceIds":[]}')`);
  insert.run("healthy", "g", "group");
  insert.run("late", "late", "group");
  insert.run("global", null, "global");
  const defaults = h.deps.service!.deps.defaults();
  const before = await h.get("overview");
  expect(before.status).toBe(200);
  const initial = JSON.parse(before.text) as ReturnType<typeof readControlOverview>;
  expect(initial.steps).toContainEqual(expect.objectContaining({ groupId: "late", kind: "recovery-review", reason: "fixture" }));
  expect(initial.steps).toContainEqual(expect.objectContaining({ groupId: "g", kind: "recovery-review", reason: "fixture" }));
  expect(initial.steps).toContainEqual(expect.objectContaining({ groupId: null, kind: "recovery-review", reason: "fixture" }));
  expect(initial.groups).toContainEqual(expect.objectContaining({ groupId: "late", needsYou: true }));
  expect(groupNeedsYou(store, "late", undefined, defaults)).toBe(true);
  expect(groupNeedsYou(store, "history", undefined, defaults)).toBe(false);
  expect((await h.get("work-health")).status).toBe(200);

  expect(store.db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES ('late','{')").run().changes).toBe(1);
  const after = await h.get("overview");
  expect(after.status).toBe(200);
  const overview = JSON.parse(after.text) as ReturnType<typeof readControlOverview>;
  expect(overview.issues).toEqual([{ groupId: "late", repoId: "late-repo", reason: "stored-group-invalid" }]);
  expect(overview.groups).not.toContainEqual(expect.objectContaining({ groupId: "late" }));
  expect(overview.steps).toEqual(initial.steps.filter(step => step.groupId !== "late"));
  expect(groupNeedsYou(store, "late", undefined, defaults)).toBeUndefined();
  const summary = await h.get("summary");
  expect(summary.status).toBe(200);
  const late = JSON.parse(summary.text).groups.find((row: { groupId: string }) => row.groupId === "late");
  expect(late).toMatchObject({ groupId: "late", awaitingConfirm: "limited" });
  expect(late).toHaveProperty("needsYou", true); // #668
});

it("leaves final attention schema refusal outside the per-group recovery boundary", async () => {
  const h = await setup();
  const { store } = h;
  const integration = newGroupIntegration({ delivery: "local", target: "main", method: "merge", trigger: "group" })!;
  const set = store.db.prepare("UPDATE groups SET body=json_set(body,'$.integration',json(?)) WHERE id='g'");
  const block = (reason: string) => set.run(JSON.stringify({ ...integration, state: "blocked", reason }));
  block("repair the target");
  const before = await h.get("overview");
  expect(before.status).toBe(200);
  expect(JSON.parse(before.text).steps).toContainEqual(expect.objectContaining({ kind: "integration-review", reason: "repair the target", groupId: "g" }));
  expect(JSON.parse((await h.get("work-health")).text)).toMatchObject({ needsYou: 1 });
  block("");
  expect(groupNeedsYou(store, "g")).toBe(true);
  const overview = await h.get("overview");
  const health = await h.get("work-health");
  expect(overview.status).not.toBe(200);
  expect(health).toEqual(overview);
});

/** Observe visits to actual overview recovery step values/entries during the synchronous reader, excluding sorting. */
function observeStepVisits(run: () => ReturnType<typeof readControlOverview>) {
  const values = Object.getOwnPropertyDescriptor(Map.prototype, "values")!;
  const entries = Object.getOwnPropertyDescriptor(Map.prototype, Symbol.iterator)!;
  const visits = { values: 0, entries: 0 };
  const count = (row: unknown, path: keyof typeof visits) => {
    if (typeof row === "object" && row !== null && "reason" in row && row.reason === "visit-probe" && "kind" in row && row.kind === "recovery-review") visits[path]++;
  };
  try {
    Object.defineProperty(Map.prototype, "values", { ...values, value: function* (this: Map<unknown, unknown>) {
      for (const row of values.value.call(this)) { count(row, "values"); yield row; }
    } });
    Object.defineProperty(Map.prototype, Symbol.iterator, { ...entries, value: function* (this: Map<unknown, unknown>) {
      for (const row of entries.value.call(this)) { count(row[1], "entries"); yield row; }
    } });
    return { ...run(), visits };
  } finally {
    Object.defineProperty(Map.prototype, "values", values);
    Object.defineProperty(Map.prototype, Symbol.iterator, entries);
  }
}

it("bounds attention classification visits to the rows of the group currently being evaluated", async () => {
  const h = await setup();
  const { store } = h;
  const insert = store.db.prepare(`INSERT INTO recovery_blockers(id,group_id,scope,code,body)
    VALUES (?,?,'group','visit-probe','{"evidenceIds":[]}')`);
  const groups = ["attention-0", "attention-1", "attention-2", "attention-3", "attention-4", "attention-5", "attention-6", "attention-7"];
  for (const id of [...groups, "late"]) { h.importDeferred(id, "repo"); insert.run(id, id); }
  store.db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES ('late','{')").run();
  // Real, unmocked reader; the fixture has eight valid groups and a ninth that throws after emitting its blocker.
  const result = observeStepVisits(() => readControlOverview(store, "visits"));
  const recovery = result.steps.filter(row => row.reason === "visit-probe");
  expect(recovery.map(row => [row.groupId, row.key])).toEqual(groups.map(id => [id, JSON.stringify(["recovery-review", id, JSON.stringify(["group", id, null, "visit-probe"])])]));
  expect(result.groups.filter(row => row.needsYou).map(row => row.groupId)).toEqual(groups);
  expect(result.groups).toContainEqual(expect.objectContaining({ groupId: "g", needsYou: false }));
  expect(result.issues).toEqual([{ groupId: "late", repoId: "repo", reason: "stored-group-invalid" }]);
  expect.soft(result.visits.values).toBeLessThanOrEqual(16);
  expect.soft(result.visits.entries).toBeLessThanOrEqual(1);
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
  expect(view.groups[0]).toHaveProperty("needsYou", true); // #668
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
  const scoped = await overSocket(webSocket.path, "GET", base + "work-health-v2");
  expect(scoped.status).toBe(404);
  expect(JSON.parse(scoped.text).error.code).toBe("route-not-found");
});

it("keeps doctor and all-field JSON group list on their legacy reads", async () => {
  const h = await setup();
  const doctor = await h.cli("doctor");
  expect(healthReads(doctor.requests)).toEqual(["summary", "recovery"]);
  // #646: the old all-field view remains the oracle for explicit full JSON.
  const groups = await h.cli("group", "list", "--json", "--full");
  expect(groups.code).toBe(0);
  expect(healthReads(groups.requests)).toEqual(["summary"]);
  expect(JSON.parse((await h.get("summary")).text)).toEqual(JSON.parse(groups.stdout).body);
});

it.each(modes)("scopes current-work blockers and keeps uncertainty in $mode mode", async ({ indexed }) => {
  const h = await setup({ current: true, indexed, trace: true });
  const { db } = h.store;
  for (const id of ["closed", "bad-plan", "bad-proposal", "cold", "flow", "unknown"]) {
    h.importDeferred(id, `${id}-repo`);
    if (id !== "unknown") archive(h, id);
  }
  db.prepare("UPDATE groups SET body=json_set(body,'$.archived.kind','closed','$.status','done') WHERE id='closed'").run();
  db.prepare("UPDATE groups SET body=json_set(body,'$.flow',json(?)) WHERE id='flow'").run('{"role":"child","flowRunId":"f"}');
  const removed = db.prepare("DELETE FROM execution_snapshots WHERE hash=(SELECT json_extract(body,'$.planHash') FROM groups WHERE id='bad-plan')").run();
  expect(removed.changes).toBe(1);
  db.prepare("UPDATE budget_proposals SET body=' '||body WHERE group_id='bad-proposal'").run();
  db.prepare("UPDATE groups SET body='{' WHERE id='unknown'").run();
  const add = db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES (?,?,?,?, 'fixture', ?)");
  for (const id of ["closed", "bad-plan", "bad-proposal", "flow", "missing"]) add.run(id, id, null, "group", '{"evidenceIds":[]}');
  add.run("global", null, null, "global", '{"evidenceIds":[]}');
  add.run("bad-global", null, "unknown-run", "global", '{"evidenceIds":[]}');
  add.run("bad-owned", "closed", "unknown-run", "run", '{"evidenceIds":[]}');
  add.run("malformed", "closed", null, "group", "{");
  // Malformed rows on an otherwise valid archive would themselves invalidate its legacy summary.
  db.prepare("UPDATE recovery_blockers SET group_id='missing' WHERE id IN ('malformed','bad-owned')").run();
  db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',1000000) WHERE id='g'").run();
  if (indexed) installMembership(h.store);
  const result = await h.get("work-health-v2");
  expect(result.status).toBe(200);
  expect(JSON.parse(result.text)).toMatchObject({ schema: "orca-control-work-health-v2", openGroups: 1,
    blockers: 5, blockersIncomplete: true, unreadableGroups: 1, confirming: [{ groupId: "g", reason: "limited" }] });
  expect(JSON.parse(result.text)).not.toHaveProperty("totalGroups");
  const reads = h.counters!.snapshot().executions;
  expect(reads.some(({ sql, method }) => method === "all" && (indexed ? sql.includes("FROM main.derived_group_membership AS m")
    : sql.includes("AS mark") && sql.includes("FROM groups g WHERE") && sql.includes("ORDER BY g.id")))).toBe(true);
  const status = await h.cli("status");
  expect(status.code).toBe(0);
  expect(status.requests.filter(path => path.startsWith("work-health") || path === "recovery" || path === "summary")).toEqual(["work-health-v2"]);
  expect(healthLines(status.stdout)).toEqual([expect.stringContaining("1 current group"), expect.stringMatching(/warn work:.*confirm.*incomplete/i)]);
  for (const id of ["bad-plan", "bad-proposal", "flow", "missing", "global"]) {
    db.prepare("DELETE FROM recovery_blockers WHERE id=?").run(id);
    const after = await h.get("work-health-v2");
    expect(JSON.parse(after.text).blockers, id).toBe(4);
    add.run(id, id === "global" ? null : id, null, id === "global" ? "global" : "group", '{"evidenceIds":[]}');
  }
});

it("negotiates only the complete V2 absence envelope before the old V1 and legacy reads", async () => {
  const h = await setup({ current: true });
  const paths = (result: { requests: string[] }) => result.requests.filter(path => path.startsWith("work-health") || path === "recovery" || path === "summary");
  h.setCurrentOverride(canonicalAbsent);
  expect(paths(await h.cli("status"))).toEqual(["work-health-v2", "work-health"]);
  h.setOverride(absent);
  expect(paths(await h.cli("status"))).toEqual(["work-health-v2", "work-health", "summary", "recovery"]);
  for (const refusal of [absent, { status: 403, body: canonicalAbsent.body }, "truncate"] as const) {
    h.setCurrentOverride(refusal);
    const status = await h.cli("status");
    expect(status.code).toBe(1);
    expect(paths(status)).toEqual(["work-health-v2"]);
  }
});

it("observes defaults only once in scoped health, even when another read would differ", async () => {
  const h = await setup({ current: true });
  h.importDeferred("draft");
  archive(h, "g");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',NULL,'$.createdByPerson',json('true')) WHERE id='draft'").run();
  const value = h.deps.service!.deps.defaults();
  let calls = 0;
  h.deps.service!.deps.defaults = () => ++calls === 1 ? null : value;
  const result = await h.get("work-health-v2");
  expect(result.status).toBe(200);
  expect(JSON.parse(result.text).confirming).toEqual([{ groupId: "draft", reason: "defaults-missing" }]);
  expect(calls).toBe(1);
});

it.each([
  ["active escalation", "1 blocked task"],
  ["requested pause", "1 stopped"],
  ["completed handoff", "1 stopped"],
] as const)("current-work action or merely observed state: %s", async (state, fact) => {
  const driven = state === "active escalation" ? await driverHarness([{ taskId: "a" }], { behaviour: () => "failed" }) : undefined;
  const h = await setup({ current: true, configured: false }, driven?.h);
  const db = h.store.db;
  if (driven !== undefined) {
    const runId = await driven.claim();
    await driven.until(driven.driver(), () => driven.body(runId).state === "blocked");
    expect(terminallyFailedRun(h.store, "g", "a")?.runId).toBe(runId);
    const source = { kind: "ladder", groupId: "g", taskId: "a", runId } as const;
    const debugId = systemDebugGroupId(source);
    h.importDeferred(debugId);
    db.prepare("UPDATE groups SET body=json_set(body,'$.systemDebug',json(?)) WHERE id=?")
      .run(JSON.stringify({ source, stackOn: null, inputHash: "a".repeat(64), settled: null }), debugId);
  } else {
    const mode = state === "requested pause" ? "pause" : "handoff";
    db.prepare("UPDATE groups SET body=json_set(body,'$.stopped',json('true')) WHERE id='g'").run();
    db.prepare("INSERT INTO stop_intents(group_id,mode,revision,body) VALUES ('g',?,1,?)").run(mode, canonicalBytes({
      mode, state: mode === "pause" ? "paused" : "handoff-complete", frozenRunIds: [],
      acceptedAt: mode === "pause" ? null : "2026-10-10T00:00:00.000Z",
      deadlineAt: mode === "pause" ? null : "2026-10-10T00:01:00.000Z",
    }).toString());
  }
  const line = healthLines((await h.cli("status")).stdout)[1];
  expect(line).toContain(fact);
  expect(line).toContain("0 needing you");
  expect(line).toMatch(/^ok work:/);
  expect(line).not.toContain("waiting on a person");
});

it("warns about only the dispatch latch without asserting a person is needed on V2", async () => {
  const h = await setup({ current: true, configured: false });
  h.store.dispatchBlocked = true;
  const current = healthLines((await h.cli("status")).stdout)[1];
  expect(current).toMatch(/^warn work:.*0 needing you \(dispatch blocked\)$/);
  h.setCurrentOverride(canonicalAbsent);
  const compatible = healthLines((await h.cli("status")).stdout)[1];
  expect(compatible).toMatch(/^warn work:.*\(dispatch blocked\).*waiting on a person/);
  h.setOverride(canonicalAbsent);
  expect(healthLines((await h.cli("status")).stdout)[1]).toBe(compatible);
});

it.each(["spend cap", "ownerless blocker", "confirmation"] as const)("independent current-work action: %s", async (action) => {
  const h = await setup({ current: true, configured: false });
  const db = h.store.db;
  if (action === "spend cap") {
    h.store.transaction(() => recordCapBlock(h.store, "g", { scope: "all", period: "total", tokens: 20,
      used: 20, committed: 0, headroom: 0, from: null, to: null, updatedAt: h.store.now(), updatedBy: "human" }, 1, "start"));
  } else if (action === "ownerless blocker") {
    archive(h, "g");
    const add = db.prepare("INSERT INTO recovery_blockers(id,scope,code,body) VALUES (?,'global','fixture',?)");
    add.run("global-known", '{"evidenceIds":[]}');
    add.run("global-unreadable", "{");
  } else {
    h.setCurrentOverride({ status: 200, body: { schema: "orca-control-work-health-v2", openGroups: 1, blocked: 0,
      stopped: 0, refused: 0, blockers: 0, needsYou: 0, dispatchBlocked: false,
      confirming: [{ groupId: "g", reason: "limited" }], unreadableGroups: 1, blockersIncomplete: false } });
  }
  const result = await h.cli("status", "--json");
  const work = JSON.parse(result.stdout).body.checks.find((check: { subject: string }) => check.subject === "work");
  expect(work).toMatchObject({ level: "warn", fact: expect.stringMatching(/waiting on a person.*Overview/) });
  if (action === "spend cap") expect(work.fact).toContain("0 recovery blockers, 1 needing you");
  if (action === "ownerless blocker") {
    expect(work.fact).toContain("1 recovery blocker, 0 needing you");
    expect(work.fact).toContain("inspection incomplete");
  }
  if (action === "confirmation") expect(work.fact).toContain("0 recovery blockers, 0 needing you (g has a token limit");
});

it("does not mistake an unavailable blocker scan for a healthy empty scope", async () => {
  const h = await setup({ current: true });
  archive(h, "g");
  const empty = await h.get("work-health-v2");
  expect(JSON.parse(empty.text)).toMatchObject({ openGroups: 0, unreadableGroups: 0, blockers: 0, blockersIncomplete: false });
  expect(healthLines((await h.cli("status")).stdout)[1]).toMatch(/^ok work:/);
  h.store.db.prepare("INSERT INTO recovery_blockers(id,scope,code,body) VALUES ('g00','global','fixture','{\"evidenceIds\":[]}')").run();
  expect(JSON.parse((await h.get("work-health-v2")).text)).toMatchObject({ openGroups: 0, blockers: 1, blockersIncomplete: false });
  h.store.db.exec("ALTER TABLE recovery_blockers RENAME TO unavailable_blockers");
  const incomplete = await h.get("work-health-v2");
  expect(incomplete.status).toBe(200);
  expect(JSON.parse(incomplete.text)).toMatchObject({ openGroups: 0, blockers: 0, blockersIncomplete: true });
  const line = healthLines((await h.cli("status")).stdout)[1];
  expect(line).toMatch(/^warn work:.*inspection incomplete/);
  expect(line).not.toContain("waiting on a person");
});

it("excludes a readable archived clarification without requiring a plan or proposal", async () => {
  const h = await setup({ current: true });
  h.store.transaction(() => {
    insertClarifyingGroup(h.store, clarifyingInput("archived-clarification"));
    updateRevision(h.store, "archived-clarification", 1);
    archive(h, "archived-clarification");
    h.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('clarifying','archived-clarification','group','fixture','{\"evidenceIds\":[]}')").run();
  });
  const result = await h.get("work-health-v2");
  expect(result.status).toBe(200);
  expect(JSON.parse(result.text)).toMatchObject({ openGroups: 1, blockers: 0, blockersIncomplete: false });
  expect(h.store.db.prepare("SELECT 1 FROM budget_proposals WHERE group_id='archived-clarification'").get()).toBeUndefined();
});

it("cold secondary corruption does not refuse the scoped read, but cannot hide a blocker", async () => {
  const h = await setup({ current: true });
  h.importDeferred("archive", "archive-repo");
  archive(h, "archive");
  const { db } = h.store;
  db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('past','archive','a',1,0,'{}')").run();
  db.prepare("INSERT INTO pending_decisions(id,group_id,run_id,ledger_run,entry_index,state,body) VALUES ('pending','archive','past','ledger',0,'pending','{')").run();
  expect((await h.get("work-health")).status).toBe(400);
  const cold = await h.get("work-health-v2");
  expect(cold.status).toBe(200);
  expect(JSON.parse(cold.text)).toMatchObject({ blockers: 0, blockersIncomplete: false });
  db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('archived','archive','group','fixture','{\"evidenceIds\":[]}')").run();
  const withBlocker = await h.get("work-health-v2");
  expect(withBlocker.status).toBe(200);
  expect(JSON.parse(withBlocker.text)).toMatchObject({ blockers: 1, blockersIncomplete: true });
});

it("keeps a whole selected scope refusal distinct from incomplete blocker facts", async () => {
  const h = await setup({ current: true, epoch: "" });
  expect((await h.get("work-health-v2")).status).toBe(423);
  const cli = await h.cli("status");
  expect(cli.code).toBe(1);
  expect(cli.requests.filter(path => path.startsWith("work-health") || path === "summary" || path === "recovery")).toEqual(["work-health-v2"]);
});
