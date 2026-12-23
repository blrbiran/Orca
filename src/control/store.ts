import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { ControlError } from "./errors.js";
import { assertRegular, privateDirectory, syncDirectory } from "./paths.js";
import { controlMay, pruneStoreCopies } from "./ownedStorage.js";
import { snapshotStore } from "./storeSnapshot.js";
import { assertEstimateMigrationClear } from "./estimateMigration.js";
import { initialSchema, migrateSchema, orphanUsageEventRepair, readPathIndexes, schemaVersion, settledHandoffOutboxRepair, supportsControlSchema } from "./migrations.js";
import { beginProjectionTransaction, finishProjectionTransaction } from "./projectionJournal.js";
import { invalidateReadScope, withReadSnapshot } from "./readScope.js";
import { sweepStaging, type StagingSweep } from "./stagingSweep.js";
import { acquireServiceLock, machineIdentity } from "../service/serviceLock.js";
import type { DispatchObligation } from "./schema.js";

function privateIO<T>(fn:()=>T):T {
  const old = process.umask(0o077);
  try { return fn(); } finally { process.umask(old); }
}
export interface ControlStore {
  readonly stateDir:string;
  readonly db:DatabaseSync;
  dispatchBlocked:boolean;
  dispatchObligations: readonly DispatchObligation[];
  /** Issue-fixes spec §5.2: the store's clock, ms since the epoch; injected at open (tests), Date.now otherwise. */
  now():number;
  transaction<T>(fn:()=>T):T;
  assertOwner():void;
  /** Tester #364 (b): what opening the store removed from `<stateDir>/staging` (stagingSweep.ts). */
  stagingSweep?:StagingSweep;
  beginOperation():()=>void;
  close():void;
}
/** Execute a synchronous read-only snapshot without entering the store's write transaction. */
export function readOnlySnapshot<T>(store: ControlStore, read: () => T): T {
  const wasQueryOnly = Number(store.db.prepare("PRAGMA query_only").get()?.query_only ?? 0) !== 0;
  if (!wasQueryOnly) store.db.exec("PRAGMA query_only=ON");
  let begun = false;
  try {
    store.db.exec("BEGIN"); begun = true;
    const value = withReadSnapshot(store, read);
    if (value !== null && typeof value === "object" && typeof (value as { then?: unknown }).then === "function") throw new ControlError("control-async-transaction");
    store.db.exec("COMMIT"); begun = false;
    return value;
  } catch (error) {
    if (begun) { try { store.db.exec("ROLLBACK"); } catch { /* SQLite may already have rolled back. */ } }
    throw error;
  } finally {
    if (!wasQueryOnly) store.db.exec("PRAGMA query_only=OFF");
  }
}

/**
 * Spec 2026-12-02-control-db-retention-remainder-design.md, Revision 1 R1.5: an existing store (auto_vacuum NONE) becomes
 * INCREMENTAL. A full in-place rewrite (up to about twice the file in temporary disk), so it runs only right after a schema
 * migration committed -- the panel is down and holds the service lock -- and never inside a transaction: there `VACUUM`
 * fails and the pragma does not persist.
 */
export function convertToIncrementalVacuum(db: DatabaseSync): void {
  db.exec("PRAGMA auto_vacuum=INCREMENTAL; VACUUM;");
}

export async function openControlStore(options:{stateDir:string;recovery?:boolean;maintenance?:"inspect"|"write";now?:()=>number;convertAutoVacuum?:(db:DatabaseSync)=>void;snapshotStore?:typeof snapshotStore;startTimeOf?:(pid:number)=>Promise<{kind:"known";value:string}|{kind:"absent"}|{kind:"unavailable";errno:string;detail:string}>}):Promise<ControlStore> {
  const [major,minor,patch] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && (minor < 13 || (minor === 13 && patch < 1)))) throw new ControlError("control-node-unsupported");
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const stateDir = privateDirectory(options.stateDir, options.maintenance === undefined);
  const host = machineIdentity();
  // #592 criterion 1: an unreadable ps must not keep the store from opening. The owner then carries `started: null`
  // plus the errno; recovery compares the nonce (it already re-reads the owner), which #592 spec §4.2 accepts.
  // Open must never recover: a CLI read or the panel that finds another owner is refused (maintenance too).
  const held = await acquireServiceLock(stateDir, {
    recovery: options.recovery === true && options.maintenance === undefined,
    ...(options.startTimeOf === undefined ? {} : { startTimeOf: options.startTimeOf }),
  });
  const released = { value: false };
  const release = () => { if (released.value) return; released.value = true; held.release(); };
  const recovered = held.recovered;
  let db:DatabaseSync|undefined;
  try {
    const dbPath = join(stateDir,"control.sqlite");
    if (existsSync(dbPath)) {
      assertRegular(dbPath);
      if (options.maintenance !== undefined) {
        // A read-only SQLite WAL open can create sidecars; a writable close can checkpoint. Neither is part of this
        // exit. SQLite header bytes 18/19 are the write/read format versions (1 = rollback journal, 2 = WAL).
        const versionBytes = Buffer.alloc(2);
        const fd = openSync(dbPath, "r");
        try {
          if (readSync(fd, versionBytes, 0, 2, 18) !== 2 || versionBytes[0] !== 1 || versionBytes[1] !== 1) {
            throw new ControlError("control-schema-unsupported", "offline maintenance requires an existing rollback-journal database");
          }
        } finally { closeSync(fd); }
      }
      // Read-only validation leaves unknown schemas byte-for-byte unchanged.
      const probe = new DatabaseSync(dbPath,{readOnly:true});
      try {
        const version = probe.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()?.value;
        if (options.maintenance !== undefined && version !== schemaVersion) throw new ControlError("control-schema-unsupported", `offline maintenance requires schema ${schemaVersion}`);
        if (!supportsControlSchema(version)) throw new ControlError("control-schema-unsupported");
        const identity = probe.prepare("SELECT value FROM meta WHERE key='identity'").get()?.value;
        if (identity !== JSON.stringify({host,path:stateDir})) throw new ControlError("control-host-mismatch");
        // Review S1: a store migration 29 would refuse is refused here, read-only, before the migration snapshot below --
        // the service restarts a failed panel every 10 s, and each refused open would otherwise leave a full store copy.
        if (Number(version) < 29) assertEstimateMigrationClear(probe);
      } finally { probe.close(); }
    } else {
      if (options.maintenance !== undefined) throw Object.assign(new Error("Control store does not exist"), { code: "ENOENT" });
      const fd = openSync(dbPath,"wx",0o600); closeSync(fd); syncDirectory(stateDir);
    }
    db = new DatabaseSync(dbPath, { readOnly: options.maintenance === "inspect" });
    const connection = db;
    privateIO(() => {
      connection.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
      if (options.maintenance !== undefined) return;
      connection.exec("PRAGMA journal_mode=DELETE;");
      if (!connection.prepare("SELECT name FROM sqlite_master WHERE name='meta'").get()) {
        // R1.5: a new store is born INCREMENTAL (only possible before its first table), so its free pages can be returned
        // by `PRAGMA incremental_vacuum` (the record prune's batches) without a rewrite.
        connection.exec("PRAGMA auto_vacuum=INCREMENTAL");
        connection.exec("BEGIN IMMEDIATE");
        try {
          connection.exec(initialSchema);
          connection.prepare("INSERT INTO meta VALUES ('schemaVersion',?)").run(schemaVersion);
          connection.prepare("INSERT INTO meta VALUES ('identity',?)").run(JSON.stringify({host,path:stateDir}));
          connection.exec("COMMIT");
        } catch(error) { connection.exec("ROLLBACK"); throw error; }
      } else {
        const version = String(connection.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()?.value ?? "");
        if (version !== schemaVersion) {
          // Gaps spec §12 "one control-DB backup precedes it, as every step" (registered in spec §21). Store-copies spec
          // 2026-12-20 R1: the copy is a snapshot (verified, manifest, 0600, restorable by `orca store restore`) taken
          // before the migration transaction opens -- this connection holds no transaction (snapshotStore's R4
          // invariant). A failed snapshot throws; nothing migrates. The name is always free (R3).
          const at = (options.now ?? Date.now)();
          (options.snapshotStore ?? snapshotStore)(stateDir, stateDir, { reason: "migration", now: () => new Date(at) });
          connection.exec("BEGIN IMMEDIATE");
          try { migrateSchema(connection,version,options.now ?? Date.now); connection.exec("COMMIT"); }
          catch(error) { connection.exec("ROLLBACK"); throw error; }
          // R6: once the migration committed, the one retention rule; this layer removes only migration, carry-over and
          // legacy copies (it does not know which switch snapshot a rollback names). A copy that cannot be removed stays
          // (the person sees it in `orca status --disk`); it never fails the open.
          pruneStoreCopies(stateDir, { may: controlMay });
          // R1.5: an existing NONE store converts once, here -- after COMMIT and after the old copies were rotated away. A
          // failure is not the open's: SQLite rolls the VACUUM back, the store stays NONE (status --disk says so) and the
          // next migration tries again.
          if (Number(connection.prepare("PRAGMA auto_vacuum").get()?.auto_vacuum) === 0) {
            try { (options.convertAutoVacuum ?? convertToIncrementalVacuum)(connection); }
            catch (error) { process.stderr.write(`orca-control: auto_vacuum conversion failed: ${(error as Error).message}\n`); }
          }
        }
      }
      connection.exec(readPathIndexes);
      connection.exec(settledHandoffOutboxRepair);
      const removed = Number(connection.prepare(orphanUsageEventRepair).run().changes);
      if (removed > 0) process.stderr.write(`orca-control: removed ${removed} usage event${removed === 1 ? "" : "s"} whose run is gone (#670)\n`);
    });
    // Tester #364 (b): the service lock is this process's and the database opened, so nothing can be archiving into
    // staging (stagingSweep.ts): what is there was left by a killed process.
    const stagingSweep = options.maintenance === undefined ? sweepStaging(stateDir) : undefined;
    let closed = false;
    let inTransaction = false;
    let operationActive = false;
    const assertOwner=()=>{if(closed) throw new ControlError("control-owner-changed");held.assert();};
    const pendingRecovery = (): readonly DispatchObligation[] => [{groupId:null,runId:null,reason:"recovery-checking"}];
    const store:ControlStore = {
      stateDir, db:connection, ...(stagingSweep === undefined ? {} : { stagingSweep }),
      dispatchObligations: recovered || connection.prepare("SELECT id FROM runs WHERE active=1 LIMIT 1").get() !== undefined ? pendingRecovery() : [],
      // Group dead-ends spec 2026-12-23 D1: an unwritten publication is derived output nothing dispatches from. It stays
      // listed and is retried by the pump, but only the other obligations close the gate.
      get dispatchBlocked() { return this.dispatchObligations.some((item) => item.reason !== "publication-unresolved"); },
      // Older callers use a bare latch; it never replaces the reason of an already closed gate.
      set dispatchBlocked(blocked) { if (!blocked) this.dispatchObligations=[]; else if (!this.dispatchBlocked) this.dispatchObligations=[...this.dispatchObligations, ...pendingRecovery()]; },
      now:options.now ?? Date.now,
      assertOwner,
      beginOperation() {
        assertOwner();if(operationActive) throw new ControlError("control-operation-in-progress");
        operationActive=true;let released=false;
        return ()=>{if(!released){released=true;operationActive=false;}};
      },
      transaction<T>(fn:()=>T):T {
        if (closed) throw new ControlError("control-store-closed");
        if (inTransaction) throw new ControlError("control-nested-transaction");
        // A write inside a scoped read drops that read's memo before it begins, so no entry can hide the write.
        invalidateReadScope(store);
        return privateIO(() => {
          connection.exec("BEGIN IMMEDIATE"); inTransaction = true; beginProjectionTransaction(store);
          try {
            const result = fn();
            if (result && typeof (result as {then?:unknown}).then === "function") throw new ControlError("control-async-transaction");
            connection.exec("COMMIT"); return result;
          } catch (error) {
            // SQLITE_FULL, IOERR and NOMEM can end the transaction themselves; ROLLBACK then fails with "no transaction
            // is active" and would hide the error that did it (plan B final review, 2026-09-29). The cause is thrown.
            try { connection.exec("ROLLBACK"); } catch { /* already rolled back by SQLite */ }
            throw error;
          }
          finally { finishProjectionTransaction(store); inTransaction = false; }
        });
      },
      close() { if (closed) return; connection.close(); closed = true; release(); },
    };
    return store;
  } catch(error) { db?.close(); release(); throw error; }
}
