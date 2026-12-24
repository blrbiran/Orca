import { readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { budgetBalance } from "../../src/control/budgetBalance.js";
import { ControlError } from "../../src/control/errors.js";
import { schemaVersion } from "../../src/control/migrations.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import { recoverControl } from "../../src/control/recovery.js";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { assertKnownConservation, WebControlService } from "../../src/control/webService.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readWebGroup } from "../../src/control/webGroup.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import type { Amount } from "../../src/control/types.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D3 and F3: migration 28 -> 29 refuses while an estimate is
 * running (its spend is booked only when the driver collects it), releases every queued estimate's grant with the
 * commitment-release arithmetic, delivers the `budget-estimate` wakes, deletes the estimate spend-cap blocks and drops the
 * `estimates` table. A v28 store is made from a fresh one by putting back the table (the legacy DDL) and the rows an
 * older Orca would have left, then setting the marker to 28.
 */
const ESTIMATES_DDL = "CREATE TABLE estimates(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, estimate_version INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id), UNIQUE(group_id,estimate_version)) STRICT";
const ZERO: Amount = { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 };
const DIMENSIONS = ["tokens", "activeMs", "attempts", "sessions"] as const;
const plus = (a: Amount, b: Amount): Amount => ({ tokens: a.tokens + b.tokens, activeMs: a.activeMs + b.activeMs, attempts: a.attempts + b.attempts, sessions: a.sessions + b.sessions });

type Fixture = Awaited<ReturnType<typeof webFixture>>;
const stateDir = (h: Fixture): string => join(h.root, "state");
const tableExists = (db: DatabaseSync | ControlStore["db"]): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='estimates'").get() !== undefined;
const version = (db: DatabaseSync | ControlStore["db"]): string => String(db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()!.value);

/** Close the fixture's store and rewrite it as an older Orca's v28 store; `write` adds that Orca's rows. */
function downgradeTo28(h: Fixture, write: (db: DatabaseSync) => void): void {
  h.store.close();
  const db = new DatabaseSync(join(stateDir(h), "control.sqlite"));
  try {
    db.exec("BEGIN");
    db.exec(ESTIMATES_DDL);
    write(db);
    db.prepare("UPDATE meta SET value='28' WHERE key='schemaVersion'").run();
    db.exec("COMMIT");
  } finally { db.close(); }
}

/**
 * A queued estimate as the retired step left it: its row, and its grant inside the group's committed amount with every
 * ledger mirror moved as `reserveCommitment` moved them (group reserved and ledger, the proposal's reserve row and its
 * explicitUnallocatedReserve). The grant is what the group's reserve can hold, at most 1000 per dimension.
 */
function queueEstimate(db: DatabaseSync, groupId: string): Amount {
  const group = JSON.parse(String(db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body));
  const proposal = JSON.parse(String(db.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId)!.body));
  const grant = { ...ZERO };
  for (const d of DIMENSIONS) grant[d] = Math.min(1000, Number(proposal.explicitUnallocatedReserve[d]));
  if (grant.tokens <= 0) throw new Error("the fixture's reserve holds no tokens to queue an estimate with");
  group.reserved = plus(group.reserved, grant);
  const balance = budgetBalance(group.limit, group.used, group.reserved);
  group.ledger = { ...group.ledger, committedRemaining: group.reserved, explicitUnallocatedReserve: balance.reserve, budgetDeficit: balance.deficit };
  proposal.explicitUnallocatedReserve = balance.reserve;
  proposal.allocations.find((a: { ownerKind: string }) => a.ownerKind === "reserve").amount = balance.reserve;
  db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify(group), groupId);
  db.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(JSON.stringify(proposal), groupId);
  db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES (?,?,?,?,?)")
    .run(groupId, "estimate-q", 2, "queued", JSON.stringify({ estimateId: "estimate-q", estimateVersion: 2, state: "queued", grant }));
  return grant;
}

/** What the conservation check and the ledger read: the group's committed amount and every mirror of it. */
function ledgerOf(store: ControlStore, groupId: string) {
  const group = readWebGroup(store, groupId);
  const proposal = readBudgetProposal(store, groupId);
  return {
    reserved: group.reserved, committed: group.ledger.committedRemaining, groupReserve: group.ledger.explicitUnallocatedReserve,
    deficit: group.ledger.budgetDeficit, proposalReserve: proposal.explicitUnallocatedReserve,
    reserveRow: proposal.allocations.find((a) => a.ownerKind === "reserve")!.amount,
  };
}

async function reopen(h: Fixture): Promise<ControlStore> {
  return openControlStore({ stateDir: stateDir(h) });
}

describe("schema 29 (spec 2026-12-21 D3)", () => {
  it("a fresh store has no estimates table", async () => {
    const h = await webFixture(profileSnapshot());
    try {
      expect(version(h.store.db)).toBe(schemaVersion);
      expect(tableExists(h.store.db)).toBe(false);
    } finally { await h.dispose(); }
  });

  it("bumps a schema-29 store before new projected writes without changing existing group, proposal or run bytes", async () => {
    const h = await webFixture(profileSnapshot());
    const service = new WebControlService(h.deps);
    await service.confirm(h.command("confirm", await h.confirmPayload()));
    await service.start(h.command("start", {}));
    const claimed = await deliverScheduledStart(h.deps, "g");
    expect(claimed.kind).toBe("claimed");
    const bodies = (db: ControlStore["db"]) => ["groups", "budget_proposals", "runs"].map((table) => db.prepare(`SELECT body FROM ${table} ORDER BY rowid`).all());
    const before = bodies(h.store.db);
    h.store.db.prepare("UPDATE meta SET value='29' WHERE key='schemaVersion'").run();
    h.store.close();
    const store = await reopen(h);
    try {
      expect(version(store.db)).toBe(schemaVersion);
      expect(bodies(store.db)).toEqual(before);
      expect(tableExists(store.db)).toBe(false);
    } finally { store.close(); await rm(h.root, { recursive: true, force: true }); }
  });

  // mutation: drop the release of a queued estimate's grant -> the group's committed amount keeps it, conservation throws -> red
  it("releases a queued estimate's grant in a draft group, so the ledger conserves with no estimate term", async () => {
    const h = await webFixture(profileSnapshot());
    const before = ledgerOf(h.store, "g");
    let grant = ZERO;
    downgradeTo28(h, (db) => { grant = queueEstimate(db, "g"); });
    const store = await reopen(h);
    try {
      expect(grant.tokens).toBeGreaterThan(0);
      expect(version(store.db)).toBe(schemaVersion);
      expect(tableExists(store.db)).toBe(false);
      expect(ledgerOf(store, "g")).toEqual(before);
      expect(() => assertKnownConservation(store, readWebGroup(store, "g"), readBudgetProposal(store, "g"))).not.toThrow();
    } finally { store.close(); await rm(h.root, { recursive: true, force: true }); }
  });

  // mutation: leave the budget-estimate wakes undelivered -> red; leave the estimate spend-cap block -> red;
  // mutation: delete every spend-cap block (not only the estimate claim's) -> g2's block is gone -> red
  it("delivers the estimate wakes, deletes the estimate spend-cap blocks, and keeps a finished estimate run readable", async () => {
    const h = await webFixture(profileSnapshot());
    const service = new WebControlService(h.deps);
    await service.confirm(h.command("confirm", await h.confirmPayload()));
    await service.start(h.command("start", {}));
    const claimed = await deliverScheduledStart({ store: h.store, profileRouter: h.deps.profileRouter, admissionGate: h.deps.admissionGate }, "g");
    if (claimed.kind !== "claimed") throw new Error(JSON.stringify(claimed));
    const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(claimed.runId)!.body));
    // An older Orca's finished estimate run, as tests/panel/estimateRunIdentity.test.ts builds it from a claimed work run.
    const estimateRun = { ...work, runId: "run-estimate-old", phase: "estimate", taskId: null, estimateId: "estimate-1", workItemId: "estimate-1", claimOrdinal: null, handoffProfile: null,
      executionProfile: { ...work.executionProfile, workKind: "budget-estimate" }, grant: { ...work.grant, handoff: ZERO }, remaining: { ...work.remaining, handoff: ZERO }, state: "settled-restartable" };
    const before = ledgerOf(h.store, "g");
    downgradeTo28(h, (db) => {
      db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g',?,1,0,?)").run(estimateRun.runId, estimateRun.workItemId, JSON.stringify(estimateRun));
      db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES ('g','estimate-1',1,'ready',?)").run(JSON.stringify({ estimateId: "estimate-1", estimateVersion: 1, state: "ready" }));
      queueEstimate(db, "g");
      db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('wake-estimate','g','budget-estimate','{}',0)").run();
      db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('wake-other','g','not-an-estimate','{}',0)").run();
      db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g2',1,1,'{\"groupId\":\"g2\"}')").run();
      db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES ('g',?)").run(JSON.stringify({ code: "spend-cap-reached", scope: "all", period: "day", capTokens: 1, grantTokens: 5, claim: "estimate" }));
      db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES ('g2',?)").run(JSON.stringify({ code: "spend-cap-reached", scope: "all", period: "day", capTokens: 1, grantTokens: 5, claim: "task" }));
    });
    const store = await reopen(h);
    try {
      expect(version(store.db)).toBe(schemaVersion);
      expect(tableExists(store.db)).toBe(false);
      expect(ledgerOf(store, "g")).toEqual(before);
      expect(store.db.prepare("SELECT id, delivered FROM scheduler_wakes WHERE id IN ('wake-estimate','wake-other') ORDER BY id").all().map((row) => ({ ...row })))
        .toEqual([{ id: "wake-estimate", delivered: 1 }, { id: "wake-other", delivered: 0 }]);
      expect(store.db.prepare("SELECT group_id FROM spend_cap_blocks ORDER BY group_id").all().map((row) => row.group_id)).toEqual(["g2"]);
      const view = readControlGroup(store, "epoch", "g");
      expect(view.unreadableRuns ?? []).toEqual([]);
      expect(view.runs.find((run) => run.runId === "run-estimate-old")).toMatchObject({ phase: "estimate", estimateId: "estimate-1" });
      // Removing the historical exclusion mistakes the retired run's absent start intent for a global dispatch block.
      expect((await recoverControl(store, {} as never, undefined, { driverOwnsWebRuns: true })).blockedRunIds).toEqual([]);
      expect(store.dispatchBlocked).toBe(false);
      expect(ledgerOf(store, "g")).toEqual(before);
      expect(store.db.prepare("SELECT body FROM runs WHERE id=?").get(estimateRun.runId)?.body).toBe(JSON.stringify(estimateRun));
      const update = store.db.prepare("UPDATE runs SET generation=?, active=?, body=? WHERE id=?");
      store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'work-claim','{}',1)").run(`work:g:${estimateRun.runId}`);
      const unsafe = [
        { label: "active estimate", generation: 1, active: 1, body: estimateRun },
        { label: "generation mismatch", generation: 2, active: 0, body: estimateRun },
        { label: "not a self-identifying estimate", generation: 1, active: 0, body: { ...estimateRun, estimateId: "other" } },
        { label: "unresolved usage", generation: 1, active: 0, body: { ...estimateRun, unknown: { work: true, handoff: false } } },
      ];
      for (const row of unsafe) {
        update.run(row.generation, row.active, JSON.stringify(row.body), estimateRun.runId);
        expect((await recoverControl(store, {} as never, undefined, { driverOwnsWebRuns: true })).blockedRunIds, row.label).toEqual([estimateRun.runId]);
        expect(store.dispatchBlocked, row.label).toBe(true);
      }
    } finally { store.close(); await rm(h.root, { recursive: true, force: true }); }
  });

  // mutation: drop the refusal -> the store opens at 29 and the running estimate's row is gone -> red
  // Review S1: refused by the read-only probe before the migration snapshot, so a service restarting a refused panel every
  // 10 s leaves no store copy per attempt. mutation: drop the probe's check (the migration still refuses) -> the snapshot
  // seam is called and a copy lands in the state directory -> red
  // Review S2: a blocked run is named with its blockedReason. mutation: drop the reason from the detail -> red
  it.each([
    ["an active estimate run", (db: DatabaseSync) => {
      db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES ('g','estimate-1',1,'ready','{}')").run();
      db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('run-est','g','estimate-1',1,1,?)").run(JSON.stringify({ runId: "run-est", phase: "estimate", estimateId: "estimate-1" }));
    }, /group g: estimate run run-est \(active\)/],
    ["a blocked estimate run", (db: DatabaseSync) => {
      db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES ('g','estimate-1',1,'running','{}')").run();
      db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('run-est','g','estimate-1',1,1,?)").run(JSON.stringify({ runId: "run-est", phase: "estimate", estimateId: "estimate-1", state: "blocked", drive: { blockedAt: "C", blockedReason: "estimate-usage-unknown:omp-stalled" } }));
    }, /group g: estimate run run-est \(blocked: estimate-usage-unknown:omp-stalled\)/],
    ["a running estimate", (db: DatabaseSync) => { db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES ('g','estimate-1',1,'running','{}')").run(); }, /group g: estimate estimate-1 running/],
    ["an estimate whose start is unknown", (db: DatabaseSync) => { db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES ('g','estimate-1',1,'start-unknown','{}')").run(); }, /group g: estimate estimate-1 start-unknown/],
  ] as const)("refuses to migrate a store with %s, naming it, before any snapshot, and leaves it at 28", async (_label, write, named) => {
    const h = await webFixture(profileSnapshot());
    downgradeTo28(h, write);
    try {
      const before = readdirSync(stateDir(h)).sort();
      let snapshots = 0;
      const refused = await openControlStore({ stateDir: stateDir(h), snapshotStore: (() => { snapshots++; throw new Error("no snapshot expected"); }) as never })
        .then((store) => { store.close(); return null; }, (error: unknown) => error);
      expect(refused).toBeInstanceOf(ControlError);
      expect((refused as ControlError).code).toBe("control-migration-refused");
      expect((refused as ControlError).detail).toMatch(named);
      expect((refused as ControlError).detail).toMatch(/let it finish, settle a blocked one \(orca recovery retry --run <run> --acknowledge charge-remaining-grant\) or stop the group \(orca group stop-handoff <group>\), then deploy again/);
      expect((refused as ControlError).detail).toMatch(/roll back first: orca release use --artifact previous/);
      expect(snapshots).toBe(0);
      expect(readdirSync(stateDir(h)).sort()).toEqual(before);
      // And through the default snapshot: still no copy in the state directory.
      await expect(reopen(h)).rejects.toMatchObject({ code: "control-migration-refused" });
      expect(readdirSync(stateDir(h)).sort()).toEqual(before);
      const db = new DatabaseSync(join(stateDir(h), "control.sqlite"), { readOnly: true });
      try {
        expect(version(db)).toBe("28");
        expect(tableExists(db)).toBe(true);
        expect(db.prepare("SELECT count(*) AS n FROM estimates").get()!.n).toBe(1);
      } finally { db.close(); }
    } finally { await rm(h.root, { recursive: true, force: true }); }
  });

  // Review M5: a queued estimate whose grant cannot go back to its group's reserve is a named refusal (consistent with S1),
  // not a TypeError or an anonymous recovery-blocked out of the middle of the migration.
  // mutation: drop the queued-row checks from estimateMigrationBlockers -> TypeError / recovery-blocked, red
  it.each([
    ["its group has no budget proposal", (db: DatabaseSync) => { queueEstimate(db, "g"); db.prepare("DELETE FROM budget_proposals WHERE group_id='g'").run(); }, /group g: queued estimate estimate-q: its group has no budget proposal/],
    ["its proposal has no reserve allocation", (db: DatabaseSync) => {
      queueEstimate(db, "g");
      const proposal = JSON.parse(String(db.prepare("SELECT body FROM budget_proposals WHERE group_id='g'").get()!.body));
      proposal.allocations = proposal.allocations.filter((a: { ownerKind: string }) => a.ownerKind !== "reserve");
      db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'").run(JSON.stringify(proposal));
    }, /group g: queued estimate estimate-q: its group's budget proposal has no reserve allocation/],
    // (A missing group the store's foreign keys rule out; a body that does not parse is the same refusal.)
    ["group body does not parse", (db: DatabaseSync) => { queueEstimate(db, "g"); db.prepare("UPDATE groups SET body='{' WHERE id='g'").run(); }, /group g: queued estimate estimate-q: its group is missing or unreadable/],
  ] as const)("refuses a queued estimate whose %s, naming the group, and leaves the store at 28", async (_label, write, named) => {
    const h = await webFixture(profileSnapshot());
    downgradeTo28(h, write);
    try {
      const refused = await reopen(h).then((store) => { store.close(); return null; }, (error: unknown) => error);
      expect(refused).toBeInstanceOf(ControlError);
      expect((refused as ControlError).code).toBe("control-migration-refused");
      expect((refused as ControlError).detail).toMatch(named);
      const db = new DatabaseSync(join(stateDir(h), "control.sqlite"), { readOnly: true });
      try { expect(version(db)).toBe("28"); } finally { db.close(); }
    } finally { await rm(h.root, { recursive: true, force: true }); }
  });
});
