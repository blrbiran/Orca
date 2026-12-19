import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync, fsyncSync } from "node:fs";
import { join } from "node:path";
import { ControlError } from "../control/errors.js";
import { assertRegular, privateDirectory, syncDirectory } from "../control/paths.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: ownership of a control state directory, extracted from `openControlStore`
 * so a restore can take it without opening SQLite.
 *
 * `openControlStore` acquires this lock before it opens the database and releases it on close. `orca store restore`
 * replaces the database file and therefore needs the same ownership, but it must not open (and thereby create or
 * migrate) the store it is about to replace. The two callers now share one primitive: one owner at a time, a nonce that
 * identifies the acquisition, recovery only for an owner that is provably dead, and a release that never removes
 * another acquisition's lock.
 *
 * Nothing here imports SQLite. `openControlStore` keeps its own umask handling and database work.
 */

export interface LockOwner {
  nonce: string;
  pid: number;
  started: string | null;
  host: string;
  path: string;
  startTimeUnreadable?: string;
}

export interface HeldLock {
  /** This acquisition's identity. Every later assertion on this lock names it. */
  readonly nonce: string;
  /** True when the acquisition displaced a dead owner's lock rather than creating a fresh one. */
  readonly recovered: boolean;
  /** Assert that the lock is still this acquisition's (the holder's fast path: no path re-walk). */
  assert(): void;
  /** Remove the lock only if it is still this acquisition's. Idempotent. */
  release(): void;
}

export interface AcquireOptions {
  /** Take over the lock of an owner that is provably dead. Never a live one. */
  recovery?: boolean;
  /** A seam for the criteria: how the owner's start time is read (default `ps -p <pid> -o lstart=`). */
  startTimeOf?: (pid: number, stateDir: string) => Promise<{ kind: "known"; value: string } | { kind: "absent" } | { kind: "unavailable"; errno: string; detail: string }>;
}

// #644 R9-2 (master spec §9.14): the host identity cannot change within a process, and reading it on macOS spawns
// `ioreg` (17-28 ms), twice per store open. Only a successful read is kept; a failure is re-read next time.
let cachedMachineIdentity: string | undefined;

export function machineIdentity(): string {
  return cachedMachineIdentity ??= readMachineIdentity();
}

function readMachineIdentity(): string {
  let raw: string;
  if (process.platform === "darwin") {
    raw = execFileSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8" }).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] ?? "";
  } else if (process.platform === "linux") raw = readFileSync("/etc/machine-id", "utf8").trim();
  else throw new ControlError("control-host-identity-unavailable");
  if (!/^[a-fA-F0-9-]{32,36}$/.test(raw)) throw new ControlError("control-host-identity-unavailable");
  return createHash("sha256").update(raw).digest("hex");
}

function readOwner(path: string): LockOwner {
  assertRegular(path);
  const owner = JSON.parse(readFileSync(path, "utf8")) as LockOwner;
  // #592: `started` may be null when ps could not be asked; the error text says how. An owner written before this
  // change always has a string.
  if (!owner.nonce || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || owner.started === undefined || !owner.host || !owner.path) throw new ControlError("control-owner-invalid");
  return owner;
}

/** True only for ESRCH. A pid the caller may not signal (EPERM) is alive, not dead. */
function definitelyDead(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

// #644 R9-2: this process's own start time is fixed, so its `ps` answer is kept per TZ (lstart is printed in local time,
// and the owner record is compared verbatim). Another pid, or an unreadable answer, is asked every time.
const ownStartTime = new Map<string, string>();

const defaultStartTimeOf: NonNullable<AcquireOptions["startTimeOf"]> = async (pid) => {
  const own = pid === process.pid ? ownStartTime.get(process.env.TZ ?? "") : undefined;
  if (own !== undefined) return { kind: "known", value: own };
  try {
    const value = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).trim();
    if (pid === process.pid) ownStartTime.set(process.env.TZ ?? "", value);
    return { kind: "known", value };
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { kind: "unavailable", errno: typeof code === "string" ? code : "OTHER", detail: (error as Error).message };
  }
};

const RETIRED_LOCK = /^retired-lock-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * #658: recovery retires a dead owner's lock by an atomic rename, which is the invalidation; the retired directory has
 * no further use. Called by every acquisition once it holds the lock -- a normal one as well as a recovery, since most
 * starts are normal and a retired lock left by an earlier recovery would otherwise wait for the next one. Only the
 * holder sweeps, and a recovery renames only a lock whose owner is dead -- never the live one this process now holds.
 * Removes each `retired-lock-<uuid>` directory that holds exactly the regular `owner.json` this module writes, file
 * first, then an rmdir that fails rather than delete anything else. Anything else is left; never throws.
 */
function removeRetiredLocks(stateDir: string): void {
  let names: string[];
  try { names = readdirSync(stateDir); } catch { return; }
  for (const name of names) {
    if (!RETIRED_LOCK.test(name)) continue;
    const dir = join(stateDir, name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      const entries = readdirSync(dir);
      if (entries.length !== 1 || entries[0] !== "owner.json" || !lstatSync(join(dir, "owner.json")).isFile()) continue;
      unlinkSync(join(dir, "owner.json"));
      rmdirSync(dir);
    } catch { /* Best effort: a directory that changed under us stays. */ }
  }
}

/**
 * Take the state directory's service lock. Throws `control-writer-active` while a live owner holds it; with
 * `recovery`, displaces a lock whose owner is provably dead (the owner's host and path must match this directory, and
 * the nonce is re-read so a racing recovery cannot take over a lock that changed hands).
 */
export async function acquireServiceLock(stateDirInput: string, options: AcquireOptions = {}): Promise<HeldLock> {
  const stateDir = privateDirectory(stateDirInput, true);
  const host = machineIdentity();
  const lock = join(stateDir, "service-lock");
  const ownerFile = join(lock, "owner.json");
  const startState = await (options.startTimeOf ?? defaultStartTimeOf)(process.pid, stateDir);
  const owner: LockOwner = startState.kind === "known"
    ? { nonce: randomUUID(), pid: process.pid, started: startState.value, host, path: stateDir }
    : { nonce: randomUUID(), pid: process.pid, started: null, host, path: stateDir, startTimeUnreadable: startState.kind === "unavailable" ? startState.errno : "absent" };
  let recovered = false;
  try { mkdirSync(lock, { mode: 0o700 }); chmodSync(lock, 0o700); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!options.recovery) throw new ControlError("control-writer-active");
    const recoveryLock = join(stateDir, "recovery-lock");
    try { mkdirSync(recoveryLock, { mode: 0o700 }); } catch { throw new ControlError("control-recovery-busy"); }
    try {
      const old = readOwner(ownerFile);
      if (old.host !== host || old.path !== stateDir) throw new ControlError("control-host-mismatch");
      if (!definitelyDead(old.pid)) throw new ControlError("control-writer-active");
      if (readOwner(ownerFile).nonce !== old.nonce) throw new ControlError("control-owner-changed");
      renameSync(lock, join(stateDir, "retired-lock-" + randomUUID()));
      mkdirSync(lock, { mode: 0o700 }); chmodSync(lock, 0o700);
      recovered = true;
    } finally { rmSync(recoveryLock, { recursive: true }); }
  }
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try { if (existsSync(ownerFile) && readOwner(ownerFile).nonce === owner.nonce) { rmSync(lock, { recursive: true }); syncDirectory(stateDir); } }
    catch { /* A lock we can no longer read is not ours to remove. */ }
  };
  const assert = (): void => {
    let current: LockOwner;
    try { current = readOwner(ownerFile); }
    catch (error) { throw error instanceof ControlError && error.code === "control-owner-invalid" ? error : new ControlError("control-owner-changed"); }
    if (current.nonce !== owner.nonce) throw new ControlError("control-owner-changed");
  };
  try {
    const fd = openSync(ownerFile, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify(owner)); fsyncSync(fd); } finally { closeSync(fd); }
    chmodSync(ownerFile, 0o600);
    syncDirectory(lock); syncDirectory(stateDir);
  } catch (error) { release(); throw error; }
  removeRetiredLocks(stateDir);
  return { nonce: owner.nonce, recovered, assert, release };
}

/** Assert that the lock belongs to the named acquisition. Throws `control-owner-changed` otherwise. */
export function assertServiceLock(stateDirInput: string, nonce: string): void {
  const stateDir = privateDirectory(stateDirInput, false);
  const ownerFile = join(stateDir, "service-lock", "owner.json");
  let owner: LockOwner;
  try { owner = readOwner(ownerFile); }
  catch (error) { throw error instanceof ControlError && error.code === "control-owner-invalid" ? error : new ControlError("control-owner-changed"); }
  if (owner.nonce !== nonce) throw new ControlError("control-owner-changed");
}

