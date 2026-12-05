import { expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { command, createHarness, GROUP } from "./fixtures/controlPanel.js";

const judge = "sysdebug-criteria-review-membership";
const source = { kind: "criteria-review", groupId: GROUP, taskId: "a", runId: "run-flagged" };
const epoch = "debug-membership";
const facts = (store: ControlStore) => store.db.prepare("SELECT id,membership FROM derived_group_membership ORDER BY id").all();
const dirty = (store: ControlStore) => store.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all();
const group = (store: ControlStore, id: string) => store.db.prepare("SELECT id,revision,projection_seq,body FROM groups WHERE id=?").get(id)!;

it("unarchives a criteria-review judge and refreshes its source without dirtying source membership", async () => {
  const harness = createHarness();
  try {
    const paths = await harness.workspace();
    const panel = await harness.boot(epoch, paths);
    const { stateDir } = panel.store;
    for (const groupId of [GROUP, judge]) {
      const imported = await command(panel, "/api/control/groups/import-plan", {
        commandId: `seed-${groupId}`, expectedRevision: 0, payload: { groupId, repoId: "repo", planId: "plan" },
      });
      expect(imported).toMatchObject({ status: 201, body: { result: { kind: "imported", groupId } } });
    }
    // Stage an existing judge and its archive mark. Only the authenticated route removes the mark.
    const mark = { source, stackOn: GROUP, inputHash: "a".repeat(64), settled: null };
    panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.systemDebug',json(?),'$.archived',json(?)) WHERE id=?")
      .run(JSON.stringify(mark), JSON.stringify({ at: 1, actor: "fixture" }), judge);
    expect(advanceGroupMembership(panel.store).kind).toBe("pending");
    expect(advanceGroupMembership(panel.store)).toEqual({ kind: "ready", visited: 2 });
    expect(facts(panel.store)).toEqual([{ id: GROUP, membership: "open" }, { id: judge, membership: "archived" }]);
    expect(dirty(panel.store)).toEqual([]);
    const before = readOnlySnapshot(panel.store, () => readOpenGroupSummary(panel.store, epoch, null, new Map()));
    expect(before.summary.groups).toMatchObject([{ groupId: GROUP, criteriaReviews: [
      { taskId: "a", debugGroupId: judge, state: "failed", reason: "derived-archived" },
    ] }]);
    const sourceBefore = group(panel.store, GROUP);
    const judgeBefore = group(panel.store, judge);
    const path = `/api/control/groups/${judge}/unarchive`;
    const envelope = { commandId: "reopen-judge", expectedRevision: Number(judgeBefore.revision), payload: {} };
    const reply = await command(panel, path, envelope);
    expect(reply).toMatchObject({ status: 200, body: {
      commandId: envelope.commandId, target: { kind: "group", groupId: judge }, result: { kind: "unarchived", groupId: judge },
    } });
    await panel.close();

    const owner = await openControlStore({ stateDir });
    try {
      const child = group(owner, judge);
      expect(child).toMatchObject({ id: judge, revision: envelope.expectedRevision + 1, projection_seq: reply.body.projectionSeq });
      const childBody = JSON.parse(String(child.body));
      expect(childBody.systemDebug).toEqual(mark);
      expect(childBody).not.toHaveProperty("archived");
      const receipt = () => owner.db.prepare("SELECT original_status,body_json FROM commands WHERE group_id=? AND id=?").get(judge, envelope.commandId)!;
      const booked = receipt();
      expect(booked.original_status).toBe(200);
      expect(JSON.parse(String(booked.body_json))).toEqual(reply.body);
      // Both child body updates (including the command revision write) must leave this exact committed dirty set.
      expect(dirty(owner), "only the judge's membership must be enqueued").toEqual([{ id: judge }]);
      expect(facts(owner)).toEqual([{ id: GROUP, membership: "open" }]);
      expect(group(owner, GROUP), "source projection must advance for the changed criteria-review summary").toEqual({
        ...sourceBefore, projection_seq: Number(sourceBefore.projection_seq) + 1,
      });
      expect(advanceGroupMembership(owner)).toEqual({ kind: "ready", visited: 1 });
      const repaired = [{ id: GROUP, membership: "open" }, { id: judge, membership: "open" }];
      expect(facts(owner)).toEqual(repaired);
      expect(dirty(owner)).toEqual([]);
      expect(group(owner, judge)).toEqual(child);
      expect(receipt()).toEqual(booked);

      const prepare = owner.db.prepare.bind(owner.db);
      const indexedRead = vi.fn();
      const queries = vi.spyOn(owner.db, "prepare").mockImplementation(sql => {
        const statement = prepare(sql);
        if (sql.includes("FROM main.derived_group_membership AS m")) {
          const all = statement.all.bind(statement);
          vi.spyOn(statement, "all").mockImplementation((...params) => {
            indexedRead();
            return Reflect.apply(all, statement, params);
          });
        }
        return statement;
      });
      try {
        readOnlySnapshot(owner, () => {
          const legacy = readOpenGroupSummary(owner, epoch, null, new Map());
          expect(indexedRead).not.toHaveBeenCalled();
          const indexed = readOpenGroupSummary(owner, epoch, null, new Map(), "verified-membership-snapshot");
          expect(indexedRead).toHaveBeenCalledTimes(1);
          expect(indexed).toEqual(legacy);
          expect(indexed.groupIds).toEqual([GROUP, judge]);
          expect(indexed.summary.unreadable).toBeUndefined();
          expect(indexed.summary.groups).toMatchObject([
            { groupId: GROUP, criteriaReviews: [{ taskId: "a", debugGroupId: judge, state: "debugging", reason: null }] },
            { groupId: judge, archived: false },
          ]);
        });
      } finally { queries.mockRestore(); }
    } finally { owner.close(); }

    const replay = await harness.boot(epoch, paths);
    expect(await command(replay, path, envelope)).toEqual(reply);
    expect(dirty(replay.store)).toEqual([]);
    expect(facts(replay.store)).toEqual([{ id: GROUP, membership: "open" }, { id: judge, membership: "open" }]);
  } finally { await harness.dispose(); }
});
