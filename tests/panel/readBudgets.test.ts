// Deterministic read budgets (#644 P0.5; #646/#716 product reads). Wall-clock thresholds flake under load; what a test
// can pin is the shape of the work -- how many SQL statements a read issues and how many group bodies it parses, and
// whether that grows with tasks or with archived history. Each workload builds a real control store with the
// repository's own fixture and reads it through the same code the panel serves (the HTTP routes for the product reads).
//
// Replaces scripts/check-read-budgets.mts, which ran only under `npm run gate` and pinned `/summary` -- a full-state read
// no product path uses since session 63ee0d51. Here the budgets run in `npm test` whenever a read they cover changes.
import type { AddressInfo } from "node:net";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { acceptanceCommands } from "../../src/control/groupAcceptance.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { readControlGroup, readOpenGroupSummary, readRunEntry, readSingleCallRecovery } from "../../src/panel/controlViews.js";
import { reviewWorld } from "../control/fixtures/reviewWorld.js";
import { readQueueHealth, readStoreHealth } from "../../src/panel/panelHealth.js";
import { buildControlPollFixture, type ControlPollFixture } from "../control/fixtures/controlPollPerformance.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { loadScaledMs } from "../helpers/loadScale.js";

interface Cost { sql: number; parses: number; groupParses: number }
const sum = (values: Iterable<number>): number => [...values].reduce((a, b) => a + b, 0);

let root = "";
let workload = 0;
async function fixtureOf(options: Parameters<typeof buildControlPollFixture>[0]): Promise<ControlPollFixture> {
  // Each workload gets its own fixture root: the same shape measured twice must not share an existing store.
  process.env.ORCA_PERFORMANCE_ROOT = join(root, `f-${++workload}`);
  return buildControlPollFixture(options);
}

/** Count one synchronous read against a fixture's store. */
function measure(fixture: ControlPollFixture, read: () => void): Cost {
  const counter = installControlReadCounters(fixture.store);
  try {
    read();
    const s = counter.snapshot();
    return { sql: s.executions.length, parses: sum(s.parses.values()), groupParses: sum(s.groupParses.values()) };
  } finally { counter.restore(); }
}

/**
 * The product reads, served the way the panel serves them: the read routes over the fixture's store, with the membership
 * index built and read as production reads it (`verified-membership-snapshot`, the default since #644 A0').
 */
interface Served { fixture: ControlPollFixture; read(path: string): Promise<Cost & { status: number; executions: readonly { sql: string }[]; body: unknown }>; close(): Promise<void> }
async function serve(fixture: ControlPollFixture): Promise<Served> {
  for (let turn = 0; ; turn++) {
    const step = advanceGroupMembership(fixture.store);
    if (step.kind === "ready") break;
    if (step.kind === "refused" || turn > 1_000) throw new Error(`membership backfill: ${JSON.stringify(step)}`);
  }
  const app = express();
  registerControlReadRoutes(app, { store: fixture.store, epoch: "budget", config: { readView: async () => { throw new Error("unused"); } },
    service: fixture.service, openMembershipRead: "verified-membership-snapshot" }, "socket");
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    fixture,
    async read(path) {
      const counter = installControlReadCounters(fixture.store);
      try {
        const response = await fetch(`http://127.0.0.1:${port}${path}`);
        const text = Buffer.from(await response.arrayBuffer()).toString("utf8");
        const s = counter.snapshot();
        let body: unknown = null;
        try { body = JSON.parse(text); } catch { /* not JSON: the status says why */ }
        return { status: response.status, sql: s.executions.length, parses: sum(s.parses.values()), groupParses: sum(s.groupParses.values()), executions: s.executions, body };
      } finally { counter.restore(); }
    },
    async close() { await new Promise<void>((resolve) => server.close(() => resolve())); await fixture.dispose(); },
  };
}

beforeAll(async () => { root = await realpath(await mkdtemp(join(tmpdir(), "orca-read-budget-"))); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

describe("read budgets: one group's reads are linear in its tasks", () => {
  it("a group detail read: 50 tasks never cost what 1,250 would (the old O(N^2) did)", async () => {
    const small = await fixtureOf({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: 15, now: 1791518400000 });
    const detail15 = measure(small, () => readControlGroup(small.store, "gate", small.liveGroupIds[0]!));
    const accept15 = measure(small, () => acceptanceCommands(small.store, small.liveGroupIds[0]!, "all"));
    await small.dispose();
    const large = await fixtureOf({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: 60, now: 1791518400000 });
    const detail60 = measure(large, () => readControlGroup(large.store, "gate", large.liveGroupIds[0]!));
    const accept60 = measure(large, () => acceptanceCommands(large.store, large.liveGroupIds[0]!, "all"));
    await large.dispose();
    expect(detail15.sql).toBeLessThanOrEqual(300);
    expect(detail60.sql).toBeLessThanOrEqual(4 * detail15.sql);
    // The acceptance union is one group validation per read (#644).
    expect(accept15.sql).toBeLessThanOrEqual(200);
    expect(accept60.sql).toBeLessThanOrEqual(4 * accept15.sql);
    expect(accept60.parses).toBeLessThanOrEqual(4 * accept15.parses);
  }, loadScaledMs(120_000));
});

describe("single-call quotes reuse the group's existing run read", () => {
  it("adds no SQL or row JSON parses to detail or polling, and stays out of generic run and list DTOs", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }, { taskId: "b" }],
      answer: () => ({ outcome: "failed", errorCode: "codex-exit-error", tokens: null }) });
    const { store } = w.t.h;
    let counter: ReturnType<typeof installControlReadCounters> | undefined;
    try {
      await w.runAll();
      const row = () => store.db.prepare("SELECT id,body FROM runs WHERE group_id='g' AND json_extract(body,'$.purpose')='requirement-review'").get();
      await w.t.until(w.driver, () => JSON.parse(String(row()?.body ?? "null"))?.state === "blocked", 120);
      const before = row()!, runId = String(before.id);
      const reads = counter = installControlReadCounters(store);
      const capture = <T>(fn: () => T) => {
        reads.reset();
        const value = fn(), counters = reads.snapshot();
        return { value, sql: counters.executions.map(({ sql }) => sql), parses: counters.parses };
      };
      const detail = () => capture(() => readControlGroup(store, "epoch", "g", "web"));
      const poll = () => capture(() => readOpenGroupSummary(store, "epoch", null, new Map()).summary);
      // Prime the existing per-store statement caches and one-time index verification with the counter installed.
      detail();
      poll();
      const charged = detail(), listed = poll();
      expect(charged.value.runs.length).toBeGreaterThan(1);
      expect(charged.value.singleCallRecoveries).toEqual({ [runId]: { kind: "accounting", runId } });
      const selected = capture(() => readSingleCallRecovery(store, "g", runId));
      expect(selected.sql).toHaveLength(1);
      expect(selected.value.decision).toMatchObject({ kind: "accounting", grant: { witness: expect.stringMatching(/^[a-f0-9]{64}$/) } });
      expect(readRunEntry(store, "epoch", runId).run).not.toHaveProperty("singleCallRecovery");
      expect(listed.value.groups.length).toBeGreaterThan(0);
      expect(listed.value.groups[0]).not.toHaveProperty("singleCallRecoveries");
      expect(poll()).toEqual(listed);
      // Same group/load, but no quote. Extra keyed or per-run SQL, or decoding JSON again to quote, changes one of these costs.
      store.db.prepare("UPDATE runs SET body=json_set(body,'$.drive.blockedReason','single-call-record-invalid','$.unknown.work',json('false'),'$.unknown.handoff',json('false')) WHERE id=?").run(runId);
      const unquoted = detail(), ordinaryList = poll();
      expect(unquoted.value.singleCallRecoveries?.[runId]).toEqual({ kind: "retry", runId });
      expect(charged.parses).toEqual(unquoted.parses);
      const pending = store.db.prepare("INSERT INTO usage_events(run_id,seq,payload_hash,body) VALUES (?,?,?,?)");
      const { highWater } = JSON.parse(String(before.body));
      store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(before.body, runId);
      pending.run(runId, highWater + 1, "f".repeat(64), JSON.stringify({ source: { artifactId: "pending-usage", hash: "a".repeat(64) } }));
      const pendingDetail = detail();
      expect(pendingDetail.value.singleCallRecoveries?.[runId]).toEqual({ kind: "accounting", runId });
      expect(readSingleCallRecovery(store, "g", runId).decision).toEqual({ kind: "unavailable", runId, refusal: "run-usage-pending" });
      expect(pendingDetail.sql).toEqual(charged.sql);
      expect(pendingDetail.parses).toEqual(charged.parses);
      const ordinaryLegacy = capture(() => readControlGroup(store, "epoch", "g", "legacy"));
      expect(pendingDetail.sql).not.toContainEqual(expect.stringContaining("AS usage_pending"));
      expect(ordinaryLegacy.sql).not.toContainEqual(expect.stringContaining("AS usage_pending"));
      expect(listed.sql).toEqual(ordinaryList.sql);
      expect(listed.parses).toEqual(ordinaryList.parses);
    } finally { counter?.restore(); await w.t.h.dispose(); }
  }, loadScaledMs(240_000));
});

describe("read budgets: what the panel and the CLI poll never grows with archived history (#646, #716)", () => {
  let few: Served, many: Served;
  beforeAll(async () => {
    // `few` has a page's worth of this repository's archived groups; `many` has three times that, and another
    // repository's archived groups whose ids sort before all of them -- history pages walk groups in id order, so a "repo"
    // page passes those first (#716).
    few = await serve(await fixtureOf({ liveGroups: 2, archivedGroups: 12, tasksPerGroup: 5, now: 1791518400000 }));
    many = await serve(await fixtureOf({ liveGroups: 2, archivedGroups: 36, otherRepoArchivedGroups: 24, tasksPerGroup: 5, now: 1791518400000 }));
  }, loadScaledMs(120_000));
  afterAll(async () => { await few?.close(); await many?.close(); });

  it.each([
    ["the Web's open-groups poll", "/api/control/open-groups"],
    ["the Web's overview poll", "/api/control/overview"],
    ["the CLI's status read", "/api/control/work-health-v3"],
  ])("%s costs the same with 12 archived groups as with 60", async (_name, path) => {
    const a = await few.read(path), b = await many.read(path);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect({ sql: b.sql, groupParses: b.groupParses }).toEqual({ sql: a.sql, groupParses: a.groupParses });
  });

  it.each(["/api/control/open-groups", "/api/control/overview"])("%s skips joint funding for ready tasks without predecessors", async (path) => {
    const read = await many.read(path);
    expect(read.status).toBe(200);
    // Joint funding reads the cap definitions even when there are no configured spend caps.
    expect(read.executions.filter(({ sql }) => /\bFROM spend_caps\b/i.test(sql))).toEqual([]);
  });

  it("the open-groups poll parses each open group's body once (#644 S4), and no archived one", async () => {
    expect((await many.read("/api/control/open-groups")).groupParses).toBe(2);
  });

  it.each([
    ["Board/Requirements group history", "/api/control/group-history?kind=archived&surface=tasks&repoId=repo&limit=10"],
    ["Tasks history", "/api/control/task-history?kind=archived&repoId=repo&limit=10"],
  ])("a %s page costs one page: the same SQL with 12 or 36 of its groups, another project's 24 skipped before derivation", async (_name, path) => {
    const a = await few.read(path), b = await many.read(path);
    expect([a.status, b.status]).toEqual([200, 200]);
    // Every group the page derives costs SQL; another project's group is only classified (one parse, no SQL), so the
    // page that walked past 24 of them issues exactly the SQL of the page that met none.
    expect(b.sql).toBe(a.sql);
    expect(b.groupParses - a.groupParses).toBeLessThanOrEqual(24);
  });
});

describe("read budgets: an expectation-model card's forecast adds no query (review M3)", () => {
  it("uses the 1M default only for groups confirmed before references were stored, with no extra query (#756)", async () => {
    const fixture = await fixtureOf({ liveGroups: 2, archivedGroups: 0, tasksPerGroup: 1, now: 1791518400000 });
    const [legacy, noHistory] = fixture.liveGroupIds;
    fixture.store.db.prepare("UPDATE groups SET body=json_remove(json_set(body,'$.modelVersion','followup-g'),'$.costReference','$.expectationFloorTokens') WHERE id=?").run(legacy!);
    fixture.store.db.prepare("UPDATE groups SET body=json_set(body,'$.modelVersion','followup-g','$.costReference',NULL) WHERE id=?").run(noHistory!);
    const served = await serve(fixture);
    try {
      const read = await served.read("/api/control/open-groups");
      expect(read.status).toBe(200);
      const cards = new Map((read.body as { groups: Array<{ groupId: string; card: { expectation?: { expectedTokens: number } } }> }).groups.map(({ groupId, card }) => [groupId, card]));
      expect([...cards.keys()].sort()).toEqual([legacy, noHistory].sort());
      // Mutations: discard the missing-field fallback, or treat explicit null as also absent.
      expect(cards.get(legacy!)?.expectation).toMatchObject({ expectedTokens: 1_000_000 });
      expect(cards.get(noHistory!)?.expectation).toBeUndefined();
      expect(read.executions.filter((e) => /\bFROM budget_proposals\b/i.test(e.sql))).toHaveLength(2);
    } finally { await served.close(); }
  });
  // Spec 2026-12-21 D4: the card prices its forecast from the proposal the summary already read and the snapshot it holds,
  // so each open group's proposal is read once. The fixture's groups are made expectation-model groups with a frozen
  // reference (what confirm writes for one), so their cards carry a forecast.
  it("the open-groups poll reads each open group's proposal once, its forecast included", async () => {
    const fixture = await fixtureOf({ liveGroups: 2, archivedGroups: 0, tasksPerGroup: 5, now: 1791518400000 });
    const reference = JSON.stringify({ tokens: 2_000_000, activeMs: 0, n: 5, meanTokens: 4_000_000 });
    for (const groupId of fixture.liveGroupIds) {
      fixture.store.db.prepare("UPDATE groups SET body=json_set(body,'$.modelVersion','followup-g','$.costReference',json(?)) WHERE id=?").run(reference, groupId);
    }
    const served = await serve(fixture);
    try {
      const read = await served.read("/api/control/open-groups");
      expect(read.status).toBe(200);
      const forecasts = (read.body as { groups: Array<{ card?: { forecast?: unknown } }> }).groups.filter((group) => group.card?.forecast !== undefined);
      expect(forecasts.length).toBe(fixture.liveGroupIds.length);
      // mutation: groupForecast reads its own budget_proposals row (no `proposal` passed) -> 4, red
      expect(read.executions.filter((e) => /\bFROM budget_proposals\b/i.test(e.sql)).length).toBe(fixture.liveGroupIds.length);
    } finally { await served.close(); }
  }, loadScaledMs(120_000));
});

describe("read budgets: health is bounded", () => {
  it("the health read costs the same with 40 archived groups as with 2", async () => {
    const small = await fixtureOf({ liveGroups: 1, archivedGroups: 2, tasksPerGroup: 5, now: 1791518400000 });
    const a = measure(small, () => { readQueueHealth(small.store); readStoreHealth(small.store, small.store.stateDir); });
    await small.dispose();
    const large = await fixtureOf({ liveGroups: 1, archivedGroups: 40, tasksPerGroup: 5, now: 1791518400000 });
    const b = measure(large, () => { readQueueHealth(large.store); readStoreHealth(large.store, large.store.stateDir); });
    await large.dispose();
    expect(a.sql).toBeLessThanOrEqual(20);
    expect(b.sql).toBe(a.sql);
  }, loadScaledMs(120_000));
});
