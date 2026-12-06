import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildControlPollFixture } from "./fixtures/controlPollPerformance.js";
import { installControlReadCounters } from "./fixtures/controlReadCounters.js";
import { acceptanceCommands, acceptanceCommandViews } from "../../src/control/groupAcceptance.js";

/**
 * #644: the acceptance union maps `readConfirmedTaskExecution` over every task, and that reader re-reads the group's
 * proposal and archived plan and re-validates every work item's retry source on each call (docs/research/
 * 2026-12-06-acceptance-union-read-cost.md: 331 / 4,891 / 32,731 SQL at 5 / 15 / 30 tasks, work/run parses N²).
 *
 * The slice makes one synchronous read validate the group once and index it by task, so cost follows what the read
 * returns. It must not relax the whole-group corruption contract: a bad sibling, or a bad historical retry, still
 * refuses the union even when the named task is fine.
 */
describe("group acceptance union read cost (#644)", () => {
  const root = () => process.env.ORCA_PERFORMANCE_ROOT;
  async function fixture(tasksPerGroup: number) {
    const base = await realpath(await mkdtemp(join(tmpdir(), "orca-accept-union-")));
    process.env.ORCA_PERFORMANCE_ROOT = join(base, `f-${tasksPerGroup}`);
    const created = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup, now: 1791518400000 });
    return { created, dispose: async () => { await created.dispose(); await rm(base, { recursive: true, force: true }); } };
  }

  it("a 30-task group's `all` union is bounded and grows far below task-count squared", async () => {
    const measured: Array<{ tasks: number; sql: number; parses: number }> = [];
    try {
      for (const tasks of [5, 15, 30]) {
        const { created, dispose } = await fixture(tasks);
        const counter = installControlReadCounters(created.store);
        try {
          counter.reset();
          const result = acceptanceCommands(created.store, created.liveGroupIds[0]!, "all");
          const counts = counter.snapshot();
          measured.push({ tasks, sql: counts.executions.length, parses: [...counts.parses.values()].reduce((a, b) => a + b, 0) });
          expect(result.checks.length).toBe(1);
        } finally { counter.restore(); await dispose(); }
      }
    } finally { if (root() === undefined) delete process.env.ORCA_PERFORMANCE_ROOT; }
    const at30 = measured.find((row) => row.tasks === 30)!;
    // Before this slice the same probe measured 32,731 SQL executions at 30 tasks. The union reads one group per task
    // body, so a bounded implementation is a small multiple of the task count, never quadratic.
    expect(at30.sql).toBeLessThan(400);
    const at15 = measured.find((row) => row.tasks === 15)!;
    expect(at30.sql / at15.sql).toBeLessThan(4);
    expect(at30.parses / at15.parses).toBeLessThan(4);
  }, 120_000);

  it("the landed and all views of one group come from a single validation", async () => {
    const { created, dispose } = await fixture(10);
    try {
      const counter = installControlReadCounters(created.store);
      try {
        counter.reset();
        const landedTask = String(created.store.db.prepare("SELECT id FROM work_items WHERE group_id=? AND id='t00'").get(created.liveGroupIds[0]!)!.id);
        const views = acceptanceCommandViews(created.store, created.liveGroupIds[0]!, [landedTask], "all");
        const counts = counter.snapshot();
        expect(views.landed.checks.length).toBe(1);
        expect(views.all.checks.length).toBe(1);
        // One group validation, not one per view: the two views reuse the same derived contracts.
        expect(counts.executions.filter((execution) => execution.sql.includes("budget_proposals")).length).toBeLessThanOrEqual(2);
      } finally { counter.restore(); }
    } finally { await dispose(); }
  }, 120_000);
});
describe("the union still refuses a corrupt group (#644)", () => {
  async function small() {
    const base = await realpath(await mkdtemp(join(tmpdir(), "orca-accept-bad-")));
    process.env.ORCA_PERFORMANCE_ROOT = join(base, "f");
    const created = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: 12, now: 1791518400000 });
    return { created, dispose: async () => { await created.dispose(); await rm(base, { recursive: true, force: true }); } };
  }

  it("a bad sibling's work body refuses every task's union, not just its own", async () => {
    const { created, dispose } = await small();
    try {
      const groupId = created.liveGroupIds[0]!;
      // One unselected sibling names a retry source that no allocation backs: a work body the group reader refuses.
      // The whole-group validation must refuse, as it did per task before the slice.
      const sibling = String(created.store.db.prepare("SELECT id FROM work_items WHERE group_id=? AND id='t05'").get(groupId)!.id);
      created.store.transaction(() => {
        const row = created.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(groupId, sibling)!;
        const work = JSON.parse(String(row.body)) as Record<string, unknown>;
        created.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify({ ...work, status: "ready", retryGrantSourceRunId: "not-a-run" }), groupId, sibling);
      });
      expect(() => acceptanceCommands(created.store, groupId, "all")).toThrow();
      // Name a healthy task explicitly: the corrupt sibling still refuses it.
      expect(() => acceptanceCommands(created.store, groupId, ["t00"])).toThrow();
    } finally { await dispose(); }
  }, 120_000);
});
