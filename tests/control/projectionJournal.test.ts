import { describe, expect, it } from "vitest";
import { createGroup, hashPayload } from "../../src/control/commands.js";
import { claimWork } from "../../src/control/budget.js";
import { startClaim } from "../../src/control/dispatch.js";
import { recordActivity } from "../../src/control/activity.js";
import { updateRevision } from "../../src/control/commandLedger.js";
import { saveAcceptance } from "../../src/control/groupAcceptance.js";
import { insertGroupInTransaction, writeGroupBodyInTransaction } from "../../src/control/groupWrites.js";
import {
  projectionJournalRetention,
  readProjectionChanges,
  readProjectionState,
  noteRemovedGroups,
  recordProjectionChange,
  recordProjectionRemoval,
} from "../../src/control/projectionJournal.js";
import { getRun, readGroup, readVersions, saveGroup } from "../../src/control/queries.js";
import type { GroupInput } from "../../src/control/types.js";
import { openTestStore, seedBudgetCase } from "./fixtures/store.js";
import { fakePeer } from "./fixtures/peer.js";

const group: GroupInput = {groupId:"g1",projectKey:"example/repo",goal:"Ship",successConditions:["checks pass"],limit:{tokens:100,activeMs:10000,attempts:10,sessions:10},reviewReserve:{tokens:10,activeMs:1000,attempts:1,sessions:1},deadlineAt:null};

describe("projection journal", () => {
  it("increments authority and projection independently and only once per transaction", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      expect(readVersions(h.store, "g1")).toEqual({ commandRevision: 1, projectionSeq: 1 });
      expect(readProjectionState(h.store)).toEqual({ changeSeq: 1, oldestRetainedSeq: 1 });

      h.store.transaction(() => {
        const record = readGroup(h.store, "g1");
        record.status = "blocked";
        saveGroup(h.store, record);
        saveGroup(h.store, record);
        recordProjectionChange(h.store, ["g1", "g1"]);
      });

      expect(readVersions(h.store, "g1")).toEqual({ commandRevision: 1, projectionSeq: 2 });
      expect(readProjectionState(h.store).changeSeq).toBe(2);
      expect(readProjectionChanges(h.store, 1)).toEqual({ deletedGroupIds: [],
        changeSeq: 2,
        resetRequired: false,
        groups: [{ groupId: "g1", projectionSeq: 2 }],
      });
    } finally {
      await h.dispose();
    }
  });

  it("increments global change once for a multi-group transaction", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      createGroup(h.store, { ...group, groupId: "g2" }, { commandId: "create", expectedRevision: 0, by: "human" });
      const before = readProjectionState(h.store).changeSeq;
      h.store.transaction(() => recordProjectionChange(h.store, ["g2", "g1", "g2"]));
      expect(readProjectionState(h.store).changeSeq).toBe(before + 1);
      expect(readProjectionChanges(h.store, before).groups).toEqual([
        { groupId: "g1", projectionSeq: 2 },
        { groupId: "g2", projectionSeq: 2 },
      ]);
    } finally {
      await h.dispose();
    }
  });

  it("re-records a group after the savepoint that first marked it rolls back", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      const { store } = h;
      store.transaction(() => {
        store.db.exec("SAVEPOINT abandoned_change");
        recordProjectionChange(store, ["g1"]);
        store.db.exec("ROLLBACK TO abandoned_change; RELEASE abandoned_change");
        recordProjectionChange(store, ["g1"]);
      });
      expect(readProjectionChanges(store, 1)).toEqual({ deletedGroupIds: [],
        changeSeq: 2, resetRequired: false, groups: [{ groupId: "g1", projectionSeq: 2 }],
      });
      expect(readVersions(store, "g1")).toEqual({ commandRevision: 1, projectionSeq: 2 });
    } finally {
      await h.dispose();
    }
  });

  it("keeps the earlier mark when a later group mark rolls back", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      createGroup(h.store, { ...group, groupId: "g2" }, { commandId: "create", expectedRevision: 0, by: "human" });
      const { store } = h;
      store.transaction(() => {
        recordProjectionChange(store, ["g1"]);
        store.db.exec("SAVEPOINT abandoned_group");
        recordProjectionChange(store, ["g2"]);
        store.db.exec("ROLLBACK TO abandoned_group; RELEASE abandoned_group");
        recordProjectionChange(store, ["g2", "g1"]);
      });
      expect(readProjectionChanges(store, 2)).toEqual({ deletedGroupIds: [],
        changeSeq: 3, resetRequired: false, groups: [{ groupId: "g1", projectionSeq: 2 }, { groupId: "g2", projectionSeq: 2 }],
      });
    } finally {
      await h.dispose();
    }
  });

  it("rolls back a row update and insertion with their marks, then publishes distinct committed writes once", async () => {
    const h = await openTestStore();
    try {
      const { store } = h;
      createGroup(store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      createGroup(store, { ...group, groupId: "g2" }, { commandId: "create", expectedRevision: 0, by: "human" });
      const readRow = (id: string) => store.db.prepare("SELECT revision, graph_version, body FROM groups WHERE id=?").get(id);
      const before = readRow("g1")!;
      const encoded = ' { "status" : "review" } \n';
      store.transaction(() => {
        store.db.exec("SAVEPOINT abandoned_body");
        writeGroupBodyInTransaction(store, "g1", "discarded", { revision: 99, graphVersion: 99 });
        insertGroupInTransaction(store, "discarded", "discarded", { revision: 1, graphVersion: 1 });
        store.db.exec("ROLLBACK TO abandoned_body; RELEASE abandoned_body");
        recordActivity(store, { groupId: "g1", kind: "group-done", body: {} });
        writeGroupBodyInTransaction(store, "g1", encoded, { graphVersion: 3 });
        writeGroupBodyInTransaction(store, "g2", encoded, { revision: 5 });
      });
      expect(readRow("g1")).toEqual({ ...before, graph_version: 3, body: encoded });
      expect(readRow("g2")).toEqual({ revision: 5, graph_version: 1, body: encoded });
      expect(readRow("discarded")).toBeUndefined();
      expect(readProjectionChanges(store, 2)).toEqual({ deletedGroupIds: [],
        changeSeq: 3, resetRequired: false, groups: [{ groupId: "g1", projectionSeq: 2 }, { groupId: "g2", projectionSeq: 2 }],
      });
    } finally { await h.dispose(); }
  });

  it("publishes a standalone revision write without re-encoding the legacy fallback", async () => {
    const h = await openTestStore();
    try {
      const { store } = h;
      const legacyBody = ' [ "legacy", 1 ] \n';
      store.transaction(() => insertGroupInTransaction(store, "legacy", legacyBody, { revision: 2, graphVersion: 4 }));
      updateRevision(store, "legacy", 3);
      expect(store.db.prepare("SELECT revision, graph_version, body FROM groups WHERE id='legacy'").get())
        .toEqual({ revision: 3, graph_version: 4, body: legacyBody });
      expect(readProjectionChanges(store, 1)).toEqual({ deletedGroupIds: [],
        changeSeq: 2, resetRequired: false, groups: [{ groupId: "legacy", projectionSeq: 2 }],
      });
    } finally { await h.dispose(); }
  });

  it("retains a bounded invalidation window and reports old sequence gaps", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      for (let index = 0; index <= projectionJournalRetention; index += 1) recordProjectionChange(h.store, ["g1"]);
      const state = readProjectionState(h.store);
      expect(state.oldestRetainedSeq).toBeGreaterThan(1);
      expect(readProjectionChanges(h.store, 0).resetRequired).toBe(true);
      expect(readProjectionChanges(h.store, state.oldestRetainedSeq - 1).resetRequired).toBe(false);
      expect(readProjectionChanges(h.store, state.changeSeq + 1).resetRequired).toBe(true);
    } finally {
      await h.dispose();
    }
  });

  it("rolls back global and group sequence overflow", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      h.store.db.prepare("UPDATE projection_state SET change_seq=? WHERE singleton=1").run(Number.MAX_SAFE_INTEGER);
      expect(() => recordProjectionChange(h.store, ["g1"])).toThrow("control-sequence-overflow");
      expect(readVersions(h.store, "g1").projectionSeq).toBe(1);
      expect(readProjectionState(h.store).changeSeq).toBe(Number.MAX_SAFE_INTEGER);

      h.store.db.prepare("UPDATE projection_state SET change_seq=1 WHERE singleton=1").run();
      h.store.db.prepare("UPDATE groups SET projection_seq=? WHERE id='g1'").run(Number.MAX_SAFE_INTEGER);
      expect(() => recordProjectionChange(h.store, ["g1"])).toThrow("control-sequence-overflow");
      expect(readProjectionState(h.store).changeSeq).toBe(1);
    } finally {
      await h.dispose();
    }
  });

  it("rolls back a standalone acceptance body write that cannot publish its projection", async () => {
    const h = await openTestStore();
    try {
      const { store } = h;
      createGroup(store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      const readBody = () => store.db.prepare("SELECT body FROM groups WHERE id='g1'").get()!.body;
      const before = readBody();
      const record = { tip: null, result: "not-run", why: "work-branch-missing", commands: [], at: 42 } as const;
      store.db.prepare("UPDATE projection_state SET change_seq=? WHERE singleton=1").run(Number.MAX_SAFE_INTEGER);
      expect(() => saveAcceptance(store, "g1", { ...record, commands: [] })).toThrow("control-sequence-overflow");
      expect(readBody()).toBe(before);
      expect(readVersions(store, "g1")).toEqual({ commandRevision: 1, projectionSeq: 1 });

      store.db.exec("UPDATE projection_state SET change_seq=1 WHERE singleton=1");
      saveAcceptance(store, "g1", { ...record, commands: [] });
      expect(JSON.parse(String(readBody())).acceptance).toEqual(record);
      expect(readProjectionChanges(store, 1)).toEqual({ deletedGroupIds: [],
        changeSeq: 2, resetRequired: false, groups: [{ groupId: "g1", projectionSeq: 2 }],
      });
    } finally {
      await h.dispose();
    }
  });

  it("projects claim, starting, and accepted run/work transitions once per transaction", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      const beforeClaim = readVersions(h.store, "g1");
      const claim = claimWork(h.store, seeded.t1Claim);
      expect(readVersions(h.store, "g1")).toEqual({ commandRevision: beforeClaim.commandRevision, projectionSeq: beforeClaim.projectionSeq + 1 });

      const beforeStart = readVersions(h.store, "g1");
      await startClaim(h.store, fakePeer(`${h.root}/accepted-peer`), {
        // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
        // Human ruling S6 (2026-09-27, session f341f05f): envelopes are protocol 3, work tagged as a loop (single-call estimate spec §4.1); what the criterion encodes is unchanged.
        protocol: 3,
        claim,
        contractHash: hashPayload(seeded.w1.contract),
        inputCheckpoint: null,
        work: { kind: "loop", contract: seeded.w1.contract, targetRepo: h.root, base: "HEAD", sourceDir: h.root },
      });
      expect(getRun(h.store, claim.runId).state).toBe("accepted");
      expect(readVersions(h.store, "g1")).toEqual({ commandRevision: beforeStart.commandRevision, projectionSeq: beforeStart.projectionSeq + 2 });
    } finally {
      await h.dispose();
    }
  });

  it("projects starting and unknown run transitions without changing authority", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      const claim = claimWork(h.store, seeded.t1Claim);
      const before = readVersions(h.store, "g1");
      await expect(startClaim(h.store, fakePeer(`${h.root}/unknown-peer`, "drop"), {
        // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
        // Human ruling S6 (2026-09-27, session f341f05f): envelopes are protocol 3, work tagged as a loop (single-call estimate spec §4.1); what the criterion encodes is unchanged.
        protocol: 3,
        claim,
        contractHash: hashPayload(seeded.w1.contract),
        inputCheckpoint: null,
        work: { kind: "loop", contract: seeded.w1.contract, targetRepo: h.root, base: "HEAD", sourceDir: h.root },
      })).rejects.toThrow("start-outcome-unknown");
      expect(getRun(h.store, claim.runId).state).toBe("unknown");
      expect(readVersions(h.store, "g1")).toEqual({ commandRevision: before.commandRevision, projectionSeq: before.projectionSeq + 2 });
    } finally {
      await h.dispose();
    }
  });

  // #670 orphan GC spec R2.13 / R3.7: a deletion advances change_seq with no journal row; a delta names the deleted ids.
  it("names deleted groups to a covered delta, and resets a cursor older than the removed list's window", async () => {
    const h = await openTestStore();
    try {
      createGroup(h.store, group, { commandId: "create", expectedRevision: 0, by: "human" });
      const before = readProjectionState(h.store).changeSeq;
      const changeSeq = h.store.transaction(() => recordProjectionRemoval(h.store, ["gone-1"]));
      noteRemovedGroups(h.store, changeSeq, ["gone-1"]);
      expect(changeSeq).toBe(before + 1);
      expect(readProjectionChanges(h.store, before)).toEqual({ changeSeq, resetRequired: false, groups: [], deletedGroupIds: ["gone-1"] });
      expect(readProjectionChanges(h.store, changeSeq).deletedGroupIds).toEqual([]);
      // More removals than the window, and no other write: the first cursor can no longer be told what left -> reset.
      for (let index = 0; index <= projectionJournalRetention; index += 1) {
        const seq = h.store.transaction(() => recordProjectionRemoval(h.store, [`gone-x${index}`]));
        noteRemovedGroups(h.store, seq, [`gone-x${index}`]);
      }
      expect(readProjectionChanges(h.store, before).resetRequired).toBe(true);
      const now = readProjectionState(h.store).changeSeq;
      expect(readProjectionChanges(h.store, now - 1)).toMatchObject({ resetRequired: false, deletedGroupIds: [`gone-x${projectionJournalRetention}`] });
    } finally {
      await h.dispose();
    }
  });
});
