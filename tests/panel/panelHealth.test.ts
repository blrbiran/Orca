import { describe, expect, it, vi } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildControlPollFixture } from "../control/fixtures/controlPollPerformance.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { openTestStore } from "../control/fixtures/store.js";
import { OUTBOX_PENDING_QUEUE_PREDICATE, OUTBOX_QUEUE_KINDS, OUTBOX_RECORD_KINDS } from "../../src/control/outboxKinds.js";
import { panelHealthSchema, readMembershipHealth, readQueueHealth, readStoreHealth } from "../../src/panel/panelHealth.js";
import * as stamp from "../../src/service/distStamp.js";
import { boot, overSocket, useSocketPanels, workspace } from "./fixtures/socketPanel.js";
import { createLoopLagSampler } from "../../src/panel/loopLag.js";

async function withFixture(live: number, archived: number, run: (fixture: Awaited<ReturnType<typeof buildControlPollFixture>>) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-health-")));
  const previous = process.env.ORCA_PERFORMANCE_ROOT;
  process.env.ORCA_PERFORMANCE_ROOT = join(root, "fixture");
  try {
    const fixture = await buildControlPollFixture({ liveGroups: live, archivedGroups: archived, tasksPerGroup: 5, now: 1791518400000 });
    try { await run(fixture); } finally { await fixture.dispose(); }
  } finally {
    if (previous === undefined) delete process.env.ORCA_PERFORMANCE_ROOT;
    else process.env.ORCA_PERFORMANCE_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * P0.3: the health answer must be cheap and bounded. The rule that matters is that its cost does not grow with
 * retained history -- a health check that reads every archived group is the thing it is meant to catch.
 */
describe("panel health is bounded and history-independent", () => {
  it("costs the same SQL regardless of how much archived history the store holds", async () => {
    const measure = async (archived: number): Promise<number> => {
      let count = 0;
      await withFixture(1, archived, async (fixture) => {
        const counter = installControlReadCounters(fixture.store);
        try {
          readQueueHealth(fixture.store);
          readStoreHealth(fixture.store, fixture.store.stateDir);
          count = counter.snapshot().executions.length;
        } finally { counter.restore(); }
      });
      return count;
    };
    const small = await measure(2), large = await measure(40);
    expect(large).toBe(small);
    expect(small).toBeLessThanOrEqual(20);
  });

  it("reads only counters and PRAGMAs, never a body or a history scan", async () => {
    await withFixture(2, 10, async (fixture) => {
      const counter = installControlReadCounters(fixture.store);
      try {
        readQueueHealth(fixture.store);
        readStoreHealth(fixture.store, fixture.store.stateDir);
        for (const execution of counter.snapshot().executions) {
          expect(execution.sql).not.toMatch(/SELECT\s+body\s+FROM/i);
          expect(execution.sql).not.toMatch(/FROM\s+groups\b/i);
          expect(execution.sql).not.toMatch(/FROM\s+runs\b/i);
          expect(execution.sql).not.toMatch(/FROM\s+work_items\b/i);
        }
      } finally { counter.restore(); }
    });
  });

  it("reads the derived membership projection in a fixed number of statements, and none when it is absent", async () => {
    // #644 / #646: the health answer is where an operator checks whether the opt-in index is safe to keep on, so its own
    // cost has to obey the same rule as the rest of this payload. Two arms: absent (no statement may touch the
    // projection at all) and present (a fixed count that does not grow with the number of facts).
    await withFixture(1, 4, async (fixture) => {
      const touching = (): { projection: number; sqliteMaster: number } => {
        const counter = installControlReadCounters(fixture.store);
        try {
          readMembershipHealth(fixture.store);
          const run = counter.snapshot().executions;
          return {
            projection: run.filter(({ sql }) => /derived_group_membership/.test(sql)).length,
            sqliteMaster: run.filter(({ sql }) => /sqlite_master/i.test(sql)).length,
          };
        } finally { counter.restore(); }
      };
      expect(readMembershipHealth(fixture.store)).toBeNull();
      // Only the `sqlite_master` name lookup runs; everything else is gated behind "an object exists". Counted by
      // EXECUTION, not by prepare: a still-cached statement is re-executed without preparing again.
      expect(touching()).toEqual({ projection: 0, sqliteMaster: 1 });
      const { advanceGroupMembership } = await import("../../src/control/groupMembershipBackfill.js");
      for (let i = 0; i < 20 && advanceGroupMembership(fixture.store).kind !== "ready";) { /* drain */ }
      const present = (): number => {
        const counter = installControlReadCounters(fixture.store);
        try { readMembershipHealth(fixture.store); return counter.snapshot().executions.filter(({ sql }) => /derived_group_membership/.test(sql)).length; } finally { counter.restore(); }
      };
      // The state row, the fact count and the dirty count: three statements, the same three whether the store holds one
      // fact or a thousand. (inspect()'s own schema sweep reads `sqlite_schema` and is not counted here.)
      expect(present()).toBe(3);
      expect(readMembershipHealth(fixture.store)).toMatchObject({ state: "ready", dirty: 0 });
    });
  });

  it("asks the query planner for an index on both undelivered-queue counts", async () => {
    // A constant statement count is not a bound: `count(*) WHERE delivered=0` on a table with no index on `delivered`
    // is one statement that scans every row ever delivered. Rows are never deleted, so that scan only grows — measured
    // 1,467 µs at 20,000 delivered rows and 13,243 µs at 200,000 before the partial indexes (schema 27 → 28), against
    // 31 µs and 95 µs after. The plan is the deterministic shape of that cost; wall-clock stays out of the routine gate.
    await withFixture(1, 1, async (fixture) => {
      const plan = (sql: string, params: readonly string[]): string =>
        (fixture.store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail?: unknown }>).map((row) => String(row.detail)).join(" | ");
      const outboxSql = `SELECT count(*) AS n FROM outbox WHERE ${OUTBOX_PENDING_QUEUE_PREDICATE}`;
      expect(plan(outboxSql, OUTBOX_QUEUE_KINDS)).toMatch(/USING (COVERING )?INDEX/);
      expect(plan("SELECT count(*) AS n FROM scheduler_wakes WHERE delivered=0", [])).toMatch(/USING (COVERING )?INDEX/);
    });
  });

  it("counts pending QUEUE rows only, excluding delivered queues, legacy records and unknown kinds", async () => {
    const { store, dispose } = await openTestStore();
    try {
      const insert = store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,?)");
      for (const kind of [...OUTBOX_QUEUE_KINDS, ...OUTBOX_RECORD_KINDS, "future-kind"]) {
        insert.run(`${kind}:pending-1`, kind, "{}", 0);
        insert.run(`${kind}:pending-2`, kind, "{}", 0);
        insert.run(`${kind}:delivered`, kind, "{}", 1);
      }
      store.db.prepare("INSERT INTO scheduler_wakes(id,kind,body,delivered) VALUES ('wake','start','{}',0)").run();
      expect(readQueueHealth(store)).toEqual({ outbox: OUTBOX_QUEUE_KINDS.length * 2, schedulerWakes: 1, recoveryBlockers: 0 });
    } finally { await dispose(); }
  });

  it("parses into the declared shape, with real store facts", async () => {
    await withFixture(1, 1, async (fixture) => {
      const store = readStoreHealth(fixture.store, fixture.store.stateDir);
      expect(store.schemaVersion).toBeGreaterThan(0);
      expect(store.journalMode.length).toBeGreaterThan(0);
      const body = panelHealthSchema.parse({
        schema: "orca-panel-health-v1",
        process: { pid: process.pid, uptimeMs: 1, rssBytes: 1, heapUsedBytes: 1, eventLoopLagMs: { p50: 0, p95: 0, max: 0 } },
        build: { commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "sha256:x", builtAt: "2026-12-07T00:00:00.000Z", files: 601 },
        store, queues: readQueueHealth(fixture.store),
      });
      expect(body.store.schemaVersion).toBe(store.schemaVersion);
    });
  });

  it("samples event-loop lag without requiring a running loop", async () => {
    const sampler = createLoopLagSampler();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const lag = sampler.sample();
    expect(lag.p50).toBeGreaterThanOrEqual(0);
    expect(lag.p95).toBeGreaterThanOrEqual(lag.p50);
    expect(lag.max).toBeGreaterThanOrEqual(lag.p95);
  });
});
useSocketPanels();
it("health names the loaded backend without inferring it from a Web asset path", async () => {
  const checkout = resolve(import.meta.dirname, "../..");
  const stampValue: stamp.BuildInfo = { schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "sha256:backend", files: 1, builtAt: "", node: process.version };
  vi.spyOn(stamp, "readBuildInfo").mockImplementation(root => root === checkout ? stampValue : null);
  const w = await workspace();
  const panel = await boot(w);
  const health = await overSocket(panel.socketPath!, "GET", "/api/control/health");
  expect(health.status).toBe(200);
  expect(JSON.parse(health.text).build).toMatchObject({ commit: stampValue.commit, treeSha256: stampValue.treeSha256 });
});
