// Gate machinery shared by scripts/test-affected.mjs (Rule 18) and scripts/test-dedup/ (spec 2026-12-09 §5.1, review
// I7): the machine-wide gate lock, the `uptime` line, and vitest's recorded per-file durations. Moved here unchanged
// from test-affected.mjs; the messages keep the caller's prefix.
// The FIFO queue in front of the lock was added in round nine (spec §16.2 item 1).
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// A fixed per-user path, not os.tmpdir(): sessions run with different TMPDIRs and must still see one lock. The tests a
// gate runs get a nested lock of their own (nestedLockEnv): a test of a gate script spawns it again, and with the one
// path that nested run waited on its own parent forever (session 2026-11-17, a wide gate hung on testAffected.test.ts).
export const gateLockPath = (env = process.env) => env.ORCA_GATE_LOCK || join("/tmp", `orca-gate-${process.getuid?.() ?? "user"}.lock`);
export const nestedLockEnv = (lockPath, env = process.env) => ({ ...env, ORCA_GATE_LOCK: `${lockPath}.nested-${process.pid}` });

export function uptimeText() {
  const r = spawnSync("uptime", { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "uptime unavailable";
}

// One gate at a time on the machine: parallel gates multiplied the load flakes (docs/handoff/known-load-flakes.md).
// The lock is a file holding the owner's pid; a lock whose pid is dead is stale and taken over.
function lockHolder(lockPath) {
  try { return JSON.parse(readFileSync(lockPath, "utf8")); } catch { return null; }
}
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}
export function releaseGateLock(lockPath) {
  if (lockHolder(lockPath)?.pid === process.pid) rmSync(lockPath, { force: true });
}
// A FIFO queue in front of the lock (spec 2026-12-09-test-dedup-tool-design.md §16.2 item 1). Before, the lock was a
// race: a waiter polled every 2 s, and the test-dedup tool, which releases after every vitest call, took it again within
// milliseconds, so another agent's gate waited about an hour (§15.5). Now every acquirer first writes a ticket
// <lock>.queue/<ms, 15 digits>-<pid> and tries the lock only while its ticket is the oldest live one. A ticket is stale
// when its pid is not running or it was not rewritten for TICKET_STALE_MS (a waiter rewrites its own on every poll;
// this also covers a reused pid); whoever sees a stale ticket removes it.
const TICKET_STALE_MS = 60_000;
function oldestLiveTicket(queue) {
  let names;
  try { names = readdirSync(queue).sort(); } catch { return null; }
  for (const name of names) {
    const pid = Number(name.slice(name.indexOf("-") + 1));
    let age;
    try { age = Date.now() - statSync(join(queue, name)).mtimeMs; } catch { continue; } // removed meanwhile
    if (Number.isInteger(pid) && alive(pid) && age <= TICKET_STALE_MS) return name;
    rmSync(join(queue, name), { force: true });
  }
  return null;
}

/** Waits for its turn in the queue, then for and takes the lock. `fail(message)` must not return. */
export async function acquireGateLock({ lockPath, root, prefix, fail }) {
  const queue = `${lockPath}.queue`;
  const ticket = `${String(Date.now()).padStart(15, "0")}-${process.pid}`;
  const ticketPath = join(queue, ticket);
  const leave = () => {
    rmSync(ticketPath, { force: true });
    try { rmdirSync(queue); } catch { /* not empty: others are waiting */ }
  };
  const failOut = (message) => { leave(); fail(message); };
  // The queue sits in a shared directory (/tmp): it must be a real directory of this user that nobody else can write
  // (Rule 17), never a symlink or someone else's; otherwise fail rather than race.
  const ensureQueue = () => {
    try { mkdirSync(queue, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") failOut(`cannot create the gate queue ${queue}: ${error.message}`); }
    const st = lstatSync(queue);
    if (!st.isDirectory() || (process.getuid && st.uid !== process.getuid()) || (st.mode & 0o077) !== 0) failOut(`the gate queue ${queue} is not a 0700 directory of this user`);
  };
  // Touched on every poll: the heartbeat. A ticket removed as stale (a suspended machine) comes back under its original
  // name, i.e. at its original place.
  const writeTicket = () => {
    for (let i = 0; ; i++) {
      try { const now = new Date(); utimesSync(ticketPath, now, now); return; } catch (error) {
        if (error.code !== "ENOENT" || i > 3) failOut(`cannot touch the gate queue ticket ${ticketPath}: ${error.message}`);
      }
      ensureQueue(); // first use, or removed by a leaving process
      try { writeFileSync(ticketPath, `${process.pid}\n`, { flag: "wx", mode: 0o600 }); return; } catch (error) {
        if (!["EEXIST", "ENOENT"].includes(error.code)) failOut(`cannot write the gate queue ticket ${ticketPath}: ${error.message}`);
      }
    }
  };
  let announced = false;
  for (;;) {
    writeTicket();
    if (oldestLiveTicket(queue) === ticket) {
      try {
        writeFileSync(lockPath, JSON.stringify({ pid: process.pid, root, at: new Date().toISOString() }) + "\n", { flag: "wx", mode: 0o600 });
        break;
      } catch (error) {
        if (error.code !== "EEXIST") failOut(`cannot create the gate lock ${lockPath}: ${error.message}`);
      }
      const holder = lockHolder(lockPath);
      let age = 0;
      try { age = Date.now() - statSync(lockPath).mtimeMs; } catch { continue; } // released between the two calls
      // An unparsable lock younger than 5 s is one being written right now, not a stale one.
      if (holder === null ? age > 5000 : !Number.isInteger(holder.pid) || !alive(holder.pid)) {
        console.log(`${prefix}: removing a stale gate lock ${lockPath} (${holder === null ? "unreadable" : `pid ${holder.pid} is not running`})`);
        rmSync(lockPath, { force: true });
        continue;
      }
      if (!announced && holder !== null) {
        console.log(`${prefix}: waiting: another gate holds the machine-wide lock ${lockPath} (pid ${holder.pid}, ${holder.root}, since ${holder.at})`);
        announced = true;
      }
    } else if (!announced) {
      console.log(`${prefix}: waiting: queued for the machine-wide lock ${lockPath} behind earlier tickets in ${queue}`);
      announced = true;
    }
    await sleep(2000);
  }
  leave();
  if (announced) console.log(`${prefix}: the gate lock is free; running`);
}

// vitest's results cache (node_modules/.vite/vitest/<hash>/results.json: [["<project>:<path>", { duration }]]) is the
// only record of what a file costs. Returns null when a suite has none.
export function recordedDurations(root, suite) {
  const dir = join(root, ...(suite === "web" ? ["web"] : []), "node_modules", ".vite", "vitest");
  const durations = new Map();
  if (!existsSync(dir)) return null;
  for (const hash of readdirSync(dir)) {
    const file = join(dir, hash, "results.json");
    if (!existsSync(file)) continue;
    let results;
    try { results = JSON.parse(readFileSync(file, "utf8")).results ?? []; } catch { continue; }
    for (const [key, value] of Array.isArray(results) ? results : Object.entries(results)) {
      const path = (suite === "web" ? "web/" : "") + key.slice(key.indexOf(":") + 1);
      if (typeof value?.duration === "number") durations.set(path, Math.max(durations.get(path) ?? 0, value.duration));
    }
  }
  return durations.size ? durations : null;
}
