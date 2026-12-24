import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { insertPendingDecisions, listPendingDecisions, readPendingDecision } from "../../src/control/pendingDecisions.js";
import { pendingIdOf, type PendingEntry } from "../../src/control/runLedger.js";

const entry = (ledgerRun: string, entryIndex: number, reason = "first"): PendingEntry => ({
  pendingId: pendingIdOf(ledgerRun, entryIndex), ledgerRun, entryIndex, entry: { kind: "x", n: entryIndex }, reason, at: "2026-10-18T00:00:00.000Z", evidence: ["run r1"],
});

describe("pending decisions store", () => {
  let root: string, store: ControlStore;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pd-"));
    store = await openControlStore({ stateDir: join(root, "s") });
    store.transaction(() => {
      store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g',1,1,'{}')").run();
      store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('r1','g','a',1,0,'{}'),('r2','g','b',1,0,'{}')").run();
    });
  });
  afterEach(async () => { store.close(); await rm(root, { recursive: true, force: true }); });

  it("settles each row as it is inserted (#785), and keeps the first body when the same ids are inserted again", () => {
    store.transaction(() => insertPendingDecisions(store, "g", "r1", [entry("r1", 0), entry("r1", 1)], 5));
    store.transaction(() => insertPendingDecisions(store, "g", "r1", [entry("r1", 0, "second"), entry("r1", 1, "second")], 5));
    const rows = listPendingDecisions(store, "g");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.entry!.reason)).toEqual(["first", "first"]);
    expect(rows[0]).toMatchObject({ pendingId: "pending-r1-0", groupId: "g", runId: "r1", state: "allowed", approvedId: null, correctionId: null, allowed: { by: "orca", via: "landing", at: 5, commandId: null, allowanceId: null } });
  });

  it("orders by run, ledger run, then entry index", () => {
    store.transaction(() => insertPendingDecisions(store, "g", "r2", [entry("r2", 0)], 5));
    store.transaction(() => insertPendingDecisions(store, "g", "r1", [entry("reconcile-r1", 0), entry("r1", 10), entry("r1", 2)], 5));
    expect(listPendingDecisions(store, "g").map((r) => r.pendingId)).toEqual(["pending-r1-2", "pending-r1-10", "pending-reconcile-r1-0", "pending-r2-0"]);
  });

  // Ruling (human, 2026-12-24, "旧审批流：自动结清旧行并整块删除"; landed-undo spec 2026-12-23, Correction 1): nothing answers a row any more; answers given before
  // that stay readable.
  it("reads a person's approve, reject and allow from before", () => {
    store.transaction(() => insertPendingDecisions(store, "g", "r1", [entry("r1", 0), entry("r1", 1), entry("r1", 2)], 5));
    const answered = (id: string, state: string, extra: object) => store.db.prepare("UPDATE pending_decisions SET state=?,body=? WHERE id=?").run(state, JSON.stringify({ ...entry("r1", 0), ...extra }), id);
    answered("pending-r1-0", "approved", { approvedId: "r1/agent-0" });
    answered("pending-r1-1", "rejected", { correctionId: "c-1" });
    answered("pending-r1-2", "approved", { allowed: { by: "ana", via: "web", at: 7, commandId: "c", allowanceId: null } });
    expect(readPendingDecision(store, "pending-r1-0")).toMatchObject({ state: "approved", approvedId: "r1/agent-0", correctionId: null, allowed: null });
    expect(readPendingDecision(store, "pending-r1-1")).toMatchObject({ state: "rejected", approvedId: null, correctionId: "c-1" });
    expect(readPendingDecision(store, "pending-r1-2")).toMatchObject({ state: "allowed", allowed: { by: "ana", at: 7 } });
    expect(readPendingDecision(store, "pending-r1-0")!.entry).toEqual(entry("r1", 0));
  });

  it("returns null for an unknown id", () => {
    expect(readPendingDecision(store, "nope")).toBeNull();
  });

  it("refuses a duplicate (ledger_run, entry_index) under a different id", () => {
    store.transaction(() => insertPendingDecisions(store, "g", "r1", [entry("r1", 0)], 5));
    expect(() => store.db.prepare("INSERT INTO pending_decisions(id,group_id,run_id,ledger_run,entry_index,state,body) VALUES ('other','g','r1','r1',0,'approved','{}')").run()).toThrow();
  });
});
