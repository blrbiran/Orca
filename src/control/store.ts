import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ControlError } from "./errors.js";
import { assertRegular, privateDirectory, syncDirectory } from "./paths.js";
import { pruneOwnBackups } from "./backupRetention.js";
import { initialSchema, migrateSchema, schemaVersion } from "./migrations.js";
import { beginProjectionTransaction, finishProjectionTransaction } from "./projectionJournal.js";
import { invalidateReadScope } from "./readScope.js";
import { sweepStaging, type StagingSweep } from "./stagingSweep.js";

interface Owner { nonce:string; pid:number; started:string|null; host:string; path:string; startTimeUnreadable?:string }
function machineIdentity(): string {
  let raw: string;
  if (process.platform === "darwin") {
    raw = execFileSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {encoding:"utf8"}).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] ?? "";
  } else if (process.platform === "linux") raw = readFileSync("/etc/machine-id", "utf8").trim();
  else throw new ControlError("control-host-identity-unavailable");
  if (!/^[a-fA-F0-9-]{32,36}$/.test(raw)) throw new ControlError("control-host-identity-unavailable");
  return createHash("sha256").update(raw).digest("hex");
}
function readOwner(path: string): Owner {
  assertRegular(path);
  const owner = JSON.parse(readFileSync(path,"utf8")) as Owner;
  // #592: `started` may be null when ps could not be asked; the error text says how. An owner written before this
  // change always has a string.
  if (!owner.nonce || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || owner.started === undefined || !owner.host || !owner.path) throw new ControlError("control-owner-invalid");
  return owner;
}
function definitelyDead(pid: number): boolean {
  try { process.kill(pid,0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}
function privateIO<T>(fn:()=>T):T {
  const old = process.umask(0o077);
  try { return fn(); } finally { process.umask(old); }
}
export interface ControlStore {
  readonly stateDir:string;
  readonly db:DatabaseSync;
  dispatchBlocked:boolean;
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
    const value = read();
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

export async function openControlStore(options:{stateDir:string;recovery?:boolean;maintenance?:"inspect"|"write";now?:()=>number;convertAutoVacuum?:(db:DatabaseSync)=>void;startTimeOf?:(pid:number)=>Promise<{kind:"known";value:string}|{kind:"absent"}|{kind:"unavailable";errno:string;detail:string}>}):Promise<ControlStore> {
  const [major,minor,patch] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && (minor < 13 || (minor === 13 && patch < 1)))) throw new ControlError("control-node-unsupported");
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const stateDir = privateDirectory(options.stateDir, options.maintenance === undefined);
  const host = machineIdentity();
  const lock = join(stateDir,"service-lock");
  const ownerFile = join(lock,"owner.json");
  // #592 criterion 1: an unreadable ps must not keep the store from opening. The owner then carries `started: null`
  // plus the errno; recovery compares the nonce (it already re-reads the owner), which #592 spec §4.2 accepts.
  const startReading = options.startTimeOf === undefined
    ? (() => { try { return Promise.resolve({ kind: "known" as const, value: execFileSync("ps",["-p",String(process.pid),"-o","lstart="],{encoding:"utf8"}).trim() }); }
               catch (error) { const code = (error as NodeJS.ErrnoException).code; return Promise.resolve({ kind: "unavailable" as const, errno: typeof code === "string" ? code : "OTHER", detail: (error as Error).message }); } })()
    : options.startTimeOf(process.pid);
  const startState = await startReading;
  const owner:Owner = startState.kind === "known"
    ? {nonce:randomUUID(),pid:process.pid,started:startState.value,host,path:stateDir}
    : {nonce:randomUUID(),pid:process.pid,started:null,host,path:stateDir,startTimeUnreadable:startState.kind === "unavailable" ? startState.errno : "absent"};
  let recovered = false;
  try { mkdirSync(lock,{mode:0o700}); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!options.recovery || options.maintenance !== undefined) throw new ControlError("control-writer-active");
    const recoveryLock = join(stateDir,"recovery-lock");
    try { mkdirSync(recoveryLock,{mode:0o700}); } catch { throw new ControlError("control-recovery-busy"); }
    try {
      const old = readOwner(ownerFile);
      if (old.host !== host || old.path !== stateDir) throw new ControlError("control-host-mismatch");
      if (!definitelyDead(old.pid)) throw new ControlError("control-writer-active");
      if (readOwner(ownerFile).nonce !== old.nonce) throw new ControlError("control-owner-changed");
      renameSync(lock,join(stateDir,"retired-lock-"+randomUUID()));
      mkdirSync(lock,{mode:0o700});
      recovered = true;
    } finally { rmSync(recoveryLock,{recursive:true}); }
  }
  let db:DatabaseSync|undefined;
  const release = () => {
    if (existsSync(ownerFile) && readOwner(ownerFile).nonce === owner.nonce) { rmSync(lock,{recursive:true}); syncDirectory(stateDir); }
  };
  try {
    const fd = openSync(ownerFile,"wx",0o600);
    try { writeFileSync(fd,JSON.stringify(owner)); fsyncSync(fd); } finally { closeSync(fd); }
    syncDirectory(lock); syncDirectory(stateDir);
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
        if (version !== schemaVersion && version !== "1" && version !== "2" && version !== "3" && version !== "4" && version !== "5" && version !== "6" && version !== "7" && version !== "8" && version !== "9" && version !== "10" && version !== "11" && version !== "12" && version !== "13" && version !== "14" && version !== "15" && version !== "16" && version !== "17" && version !== "18" && version !== "19" && version !== "20" && version !== "21" && version !== "22" && version !== "23" && version !== "24" && version !== "25" && version !== "26") throw new ControlError("control-schema-unsupported");
        const identity = probe.prepare("SELECT value FROM meta WHERE key='identity'").get()?.value;
        if (identity !== JSON.stringify({host,path:stateDir})) throw new ControlError("control-host-mismatch");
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
          // Gaps spec §12 "one control-DB backup precedes it, as every step" (registered in spec §21): a consistent copy
          // beside the database, taken before the migration transaction opens. A taken name is never reused or skipped:
          // a numeric suffix finds a free one, so a backup ALWAYS precedes the step. A failed copy throws; nothing migrates.
          const base = join(stateDir, `control.sqlite.pre-v${version}-${(options.now ?? Date.now)()}`);
          let backup = base;
          for (let n = 1; existsSync(backup); n++) backup = `${base}-${n}`;
          connection.exec(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
          chmodSync(backup, 0o600);
          connection.exec("BEGIN IMMEDIATE");
          try { migrateSchema(connection,version,options.now ?? Date.now); connection.exec("COMMIT"); }
          catch(error) { connection.exec("ROLLBACK"); throw error; }
          // Tester #560: once the migration committed, keep the newest three pre-migration copies Orca wrote. A copy that
          // cannot be removed stays (the person sees it in `orca status --disk`); it never fails the open.
          pruneOwnBackups(stateDir, "migration");
          // R1.5: an existing NONE store converts once, here -- after COMMIT and after the old copies were rotated away. A
          // failure is not the open's: SQLite rolls the VACUUM back, the store stays NONE (status --disk says so) and the
          // next migration tries again.
          if (Number(connection.prepare("PRAGMA auto_vacuum").get()?.auto_vacuum) === 0) {
            try { (options.convertAutoVacuum ?? convertToIncrementalVacuum)(connection); }
            catch (error) { process.stderr.write(`orca-control: auto_vacuum conversion failed: ${(error as Error).message}\n`); }
          }
        }
      }
    });
    // Tester #364 (b): the service lock is this process's and the database opened, so nothing can be archiving into
    // staging (stagingSweep.ts): what is there was left by a killed process.
    const stagingSweep = options.maintenance === undefined ? sweepStaging(stateDir) : undefined;
    let closed = false;
    let inTransaction = false;
    let operationActive = false;
    const assertOwner=()=>{if(closed || readOwner(ownerFile).nonce!==owner.nonce) throw new ControlError("control-owner-changed");};
    const store:ControlStore = {
      stateDir, db:connection, ...(stagingSweep === undefined ? {} : { stagingSweep }), dispatchBlocked:recovered || !!connection.prepare("SELECT id FROM runs WHERE active=1 LIMIT 1").get(),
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
