import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildControlPollFixture } from "./fixtures/controlPollPerformance.js";
import { installControlReadCounters } from "./fixtures/controlReadCounters.js";
import { acceptanceCommands, acceptanceCommandViews } from "../../src/control/groupAcceptance.js";
import { readConfirmedTaskExecution } from "../../src/control/executionSnapshot.js";
import { ControlError } from "../../src/control/errors.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { createHash } from "node:crypto";
import { loadScaledMs } from "../helpers/loadScale.js";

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
  }, loadScaledMs(120_000));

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
  }, loadScaledMs(120_000));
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
  }, loadScaledMs(120_000));
});

/**
 * The group reader addresses work rows by row `id`, as the per-task reader it replaced did (`workBodyOf`: `WHERE id=?`).
 * It used to key them by `body.taskId`, and a handoff work item (`workItemId:"handoff-T1"`, `taskId:"T1"`) then stood in
 * for the task it hands off from: which body a task's contract derivation saw depended on the row scan order. A handoff
 * row that sorts after the task id wins the map and the task's read refuses a group that is intact.
 */
describe("the group reader keys work rows by id, so a handoff row does not stand in for its task (#644)", () => {
  async function small() {
    const base = await realpath(await mkdtemp(join(tmpdir(), "orca-accept-shadow-")));
    process.env.ORCA_PERFORMANCE_ROOT = join(base, "f");
    const created = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: 6, now: 1791518400000 });
    return { created, dispose: async () => { await created.dispose(); await rm(base, { recursive: true, force: true }); } };
  }

  it("a handoff row naming a task, sorted after it, leaves that task's derivation unchanged", async () => {
    const { created, dispose } = await small();
    try {
      const groupId = created.liveGroupIds[0]!;
      const before = readConfirmedTaskExecution(created.store, groupId, "t00").contractCanonicalJson;
      const template = JSON.parse(String(created.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id='t00'").get(groupId)!.body)) as Record<string, unknown>;
      // "zz-handoff" sorts after "t00", so a `body.taskId` key makes it the value the map ends on. A handoff claim's own
      // body carries amendment fields the task body does not, so it is not interchangeable with it.
      created.store.transaction(() => {
        created.store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,?,?)")
          .run(groupId, "zz-handoff", 1, JSON.stringify({ ...template, workItemId: "zz-handoff", taskId: "t00", kind: "handoff", parentRunId: "r0", amendmentHash: "f".repeat(64) }));
      });
      expect(readConfirmedTaskExecution(created.store, groupId, "t00").contractCanonicalJson).toBe(before);
    } finally { await dispose(); }
  }, loadScaledMs(120_000));
});

describe("a schema drift in the stored wrapper is recovery-blocked, not a bare ZodError (#644)", () => {
  async function small() {
    const base = await realpath(await mkdtemp(join(tmpdir(), "orca-accept-drift-")));
    process.env.ORCA_PERFORMANCE_ROOT = join(base, "f");
    const created = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: 5, now: 1791518400000 });
    return { created, dispose: async () => { await created.dispose(); await rm(base, { recursive: true, force: true }); } };
  }

  it("the reader answers recovery-blocked when the execution snapshot does not parse", async () => {
    const { created, dispose } = await small();
    try {
      const groupId = created.liveGroupIds[0]!;
      const proposal = created.store.db.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId)!;
      const body = JSON.parse(String(proposal.body)) as { executionSnapshotHash?: string };
      expect(typeof body.executionSnapshotHash).toBe("string");
      // Replace the record with a *hash-consistent* body that parses as JSON but is not a snapshot: the canonical
      // store's own reader accepts it (bytes hash to the id), so the failure the caller sees is the schema parse's.
      const forged = canonicalBytes({ schema: "not-a-snapshot" }).toString("utf8");
      const forgedHash = createHash("sha256").update(forged).digest("hex");
      created.store.transaction(() => {
        created.store.db.prepare("INSERT OR REPLACE INTO execution_snapshots(group_id,hash,body) VALUES (?,?,?)").run(groupId, forgedHash, forged);
        // The proposal's hash is cross-checked against the group body's own copy, so both must name the forged record;
        // otherwise an earlier consistency check refuses and the parse is never reached.
        const current = JSON.parse(String(created.store.db.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId)!.body)) as Record<string, unknown>;
        created.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(canonicalBytes({ ...current, executionSnapshotHash: forgedHash }).toString("utf8"), groupId);
        const groupRow = created.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!;
        const group = JSON.parse(String(groupRow.body)) as { proposal?: Record<string, unknown> };
        created.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(canonicalBytes({ ...group, proposal: { ...group.proposal, executionSnapshotHash: forgedHash } }).toString("utf8"), groupId);
      });
      expect(() => readConfirmedTaskExecution(created.store, groupId, "t00")).toThrow(ControlError);
      expect(() => readConfirmedTaskExecution(created.store, groupId, "t00")).toThrow(/recovery-blocked/);
    } finally { await dispose(); }
  }, loadScaledMs(120_000));
});
