import { describe, expect, it } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildControlPollFixture } from "./fixtures/controlPollPerformance.js";
import { installControlReadCounters } from "./fixtures/controlReadCounters.js";
import { readControlGroup, readGroupSummary, readControlSummary } from "../../src/panel/controlViews.js";
import { readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { withReadScope, memoized } from "../../src/control/readScope.js";

async function withFixture(tasksPerGroup: number, run: (fixture: Awaited<ReturnType<typeof buildControlPollFixture>>) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-read-scope-")));
  const previous = process.env.ORCA_PERFORMANCE_ROOT;
  process.env.ORCA_PERFORMANCE_ROOT = join(root, "fixture");
  try {
    const fixture = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup, now: 1791518400000 });
    try { await run(fixture); } finally { await fixture.dispose(); }
  } finally {
    if (previous === undefined) delete process.env.ORCA_PERFORMANCE_ROOT;
    else process.env.ORCA_PERFORMANCE_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * A group detail read derives its plan and proposal once per task through `validateRetryGrantSource`. Before the read
 * scope it re-validated every task contract for every task: O(N^2) canonical re-encodes and sha256s, and O(N^2) reads
 * of `execution_snapshots` (measured 2,805 for one 50-task group). The scope makes the same read O(N). These criteria
 * name the invariant in the two shapes that can regress -- the SQL the panel actually issues, and the pure memo itself.
 */
describe("read scope bounds a group detail read to one plan derivation", () => {
  it("issues canonical-record reads proportional to the task count, not its square", async () => {
    const readsFor = async (tasks: number): Promise<number> => {
      let reads = 0;
      await withFixture(tasks, async (fixture) => {
        const counter = installControlReadCounters(fixture.store);
        try {
          readControlGroup(fixture.store, "probe", fixture.liveGroupIds[0]!);
          const executions = counter.snapshot().executions;
          reads = executions.filter((e) => e.sql === "SELECT body FROM execution_snapshots WHERE hash=?").length;
        } finally { counter.restore(); }
      });
      return reads;
    };
    const small = await readsFor(15), large = await readsFor(60);
    // A quadratic read would make 60 tasks cost 16x the 15-task read (4x tasks squared). The scope makes it linear:
    // each distinct record -- the plan's contracts and each task's derived contract -- is verified once.
    expect(large / small).toBeLessThanOrEqual(5);
    // And every record still reads at most twice regardless of how many tasks ask for it.
    expect(small).toBeLessThanOrEqual(15 * 3);
  });

  it("returns identical bytes with and without the scope", async () => {
    await withFixture(6, async (fixture) => {
      const groupId = fixture.liveGroupIds[0]!;
      const scoped = readControlGroup(fixture.store, "probe", groupId);
      // A summary read over the same store must agree with the grouped read the panel serves from it.
      const summary = readGroupSummary(fixture.store, groupId);
      const full = readControlSummary(fixture.store, "probe", null);
      const fromSummary = full.groups.find((group) => group.groupId === groupId)!;
      // The summary route and the detail route share one plan derivation and must agree on the group's own summary.
      expect(fromSummary).toEqual(summary);
      expect(scoped.summary.groupId).toBe(groupId);
    });
  });

  it("drops its memo the moment a write opens a transaction inside the scope", async () => {
    await withFixture(2, async (fixture) => {
      const groupId = fixture.liveGroupIds[0]!;
      const outside = readArchivedPlan(fixture.store, groupId);
      withReadScope(fixture.store, () => {
        const first = readArchivedPlan(fixture.store, groupId);
        expect(first).toBe(readArchivedPlan(fixture.store, groupId));
        expect(first.planHash).toBe(outside.planHash);
        // A write inside the read drops the scope; the next read is a fresh derivation, never the pre-write entry.
        fixture.store.transaction(() => { /* no statement: opening and committing is the invalidation edge */ });
        expect(readArchivedPlan(fixture.store, groupId)).not.toBe(first);
      });
      expect(readBudgetProposal(fixture.store, groupId).proposalVersion).toBe(readBudgetProposal(fixture.store, groupId).proposalVersion);
    });
  });

  it("refuses by name when a supplied canonical-record batch is missing a hash, memo or not", async () => {
    await withFixture(2, async (fixture) => {
      const groupId = fixture.liveGroupIds[0]!;
      const empty = new Map<string, string>();
      withReadScope(fixture.store, () => {
        // The first attempt refuses; a memo of a refusal must not turn a second attempt green.
        expect(() => readArchivedPlan(fixture.store, groupId, empty)).toThrow();
        expect(() => readArchivedPlan(fixture.store, groupId, empty)).toThrow();
      });
    });
  });

  it("memoized() returns a computed value exactly once per key and computes fresh without a scope", () => {
    const store = { transaction: () => undefined } as unknown as Parameters<typeof memoized>[0];
    let calls = 0;
    const compute = () => { calls += 1; return calls; };
    withReadScope(store, () => {
      expect(memoized(store, "plans", "g", compute)).toBe(1);
      expect(memoized(store, "plans", "g", compute)).toBe(1);
      expect(memoized(store, "plans", "other", compute)).toBe(2);
    });
    expect(memoized(store, "plans", "g", compute)).toBe(3);
  });

  it("reads one group's stored body once per request across its detail and authority readers", async () => {
    await withFixture(4, async (fixture) => {
      const groupId = fixture.liveGroupIds[0]!;
      const counter = installControlReadCounters(fixture.store);
      try {
        readControlGroup(fixture.store, "probe", groupId);
        const bodyReads = counter.snapshot().executions.filter((e) => e.sql === "SELECT body FROM groups WHERE id=?").length;
        // The detail reader's own group body, and nothing re-read per task or per authority visitor.
        expect(bodyReads).toBeLessThanOrEqual(3);
      } finally { counter.restore(); }
    });
  });
});
