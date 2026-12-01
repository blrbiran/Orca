import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { chainLockDir, chainStateDir } from "./paths.js";
import { ChainRejection } from "./rejection.js";

export interface LockHolder {
  chainId: string;
  pid: number;
  startedAt: string;
}
export type LockState =
  | { kind: "free" }
  | { kind: "held"; holder: LockHolder }
  | { kind: "unverified"; holder: LockHolder; errno: string }
  | { kind: "stale"; holder: LockHolder | null; why: string };

/**
 * #592 / spec 2026-11-29-process-reading-tri-state-design.md §4.2: a caller may inject the reader, so a test pins the
 * "ps refused" branch without a sandbox. The default reads the real process table.
 */
export type LockStartTimeReader = (pid: number) => Promise<
  { kind: "known"; value: string } | { kind: "absent" } | { kind: "unavailable"; errno: string; detail: string }
>;
export interface LockOptions { startTimeOf?: LockStartTimeReader }

/**
 * `ps -o lstart=` in the C locale and in UTC; null when there is no such process. The pid alone can be reused (review 8).
 * UTC (final review Minor-3): lstart is local time, so a reader under another TZ would see a live holder as a reused pid.
 * This reader collapses the tri-state: `null` means "no such process OR could not ask". #592: a caller that must tell
 * them apart passes its own reader to `lockState`/`acquireChainLock`.
 */
export async function processStartTime(pid: number): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    const text = stdout.trim();
    return text === "" ? null : text;
  } catch {
    return null;
  }
}

/** The tri-state reading the lock actually uses, from the injected reader or the real process table. */
const readStart = async (pid: number, options: LockOptions | undefined) => {
  if (options?.startTimeOf !== undefined) return options.startTimeOf(pid);
  try {
    const { stdout } = await promisify(execFile)("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    const text = stdout.trim();
    return text === "" ? { kind: "absent" as const } : { kind: "known" as const, value: text };
  } catch (error) {
    // execFile reports "ps ran and failed" as a numeric exit code, not an errno string. That is ps saying "no such
    // process" (absent); a string code (ENOENT/EPERM/EACCES) is the OS refusing to run ps at all (unavailable).
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "number") return { kind: "absent" as const };
    return { kind: "unavailable" as const, errno: code ?? "OTHER", detail: (error as Error).message };
  }
};

export async function lockState(repo: string, options?: LockOptions): Promise<LockState> {
  const dir = await chainLockDir(repo);
  let text: string;
  try {
    text = await readFile(join(dir, "holder.json"), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return (await readFile(dir).then(() => true, (e: NodeJS.ErrnoException) => e.code === "EISDIR"))
      ? { kind: "stale", holder: null, why: `${dir} exists without holder.json` }
      : { kind: "free" };
  }
  let holder: LockHolder;
  try {
    const raw = JSON.parse(text) as Partial<LockHolder>;
    if (typeof raw.chainId !== "string" || typeof raw.pid !== "number" || typeof raw.startedAt !== "string") throw new Error("wrong shape");
    holder = { chainId: raw.chainId, pid: raw.pid, startedAt: raw.startedAt };
  } catch (err) {
    return { kind: "stale", holder: null, why: `holder.json cannot be read: ${(err as Error).message}` };
  }
  // #592: "I could not ask" is not "it is not there". A holder whose start time cannot be read is HELD but unverified:
  // refusing to steal a lock is the safe direction, and the errno makes it visible.
  const reading = await readStart(holder.pid, options);
  if (reading.kind === "unavailable") return { kind: "unverified", holder, errno: reading.errno };
  if (reading.kind === "absent") return { kind: "stale", holder, why: `pid ${holder.pid} is not running` };
  if (reading.value !== holder.startedAt) return { kind: "stale", holder, why: `pid ${holder.pid} started at ${reading.value}, not ${holder.startedAt}: the pid was reused` };
  return { kind: "held", holder };
}

/**
 * D-launch spec §5.1-2: a lock whose holder is gone is refused by name and never cleaned up here — a person confirms
 * and runs `orca dev chain unlock`. Shared by the preflight (§5.1) and by acquireChainLock.
 */
export async function assertLockFree(repo: string, options?: LockOptions): Promise<void> {
  const state = await lockState(repo, options);
  // #592: a holder we cannot check occupies the lock. Refusing to start is the safe set -- the alternative (treat it as
  // stale) lets two chains share one worktree.
  if (state.kind === "unverified") {
    throw new ChainRejection("chain-lock-unverified", `a chain lock is left in ${repo} and its holder cannot be checked (ps: ${state.errno}); check it, then run \`orca dev chain unlock --repo ${repo}\``);
  }
  if (state.kind === "held") throw new ChainRejection("chain-running", `chain ${state.holder.chainId} is running in ${repo} (pid ${state.holder.pid})`);
  if (state.kind === "stale") {
    throw new ChainRejection("chain-lock-stale", `a chain lock is left in ${repo} and its holder is gone (${state.why}); check, then run \`orca dev chain unlock --repo ${repo}\``);
  }
}

/** D-launch spec §5.1-2: one chain per worktree. `mkdir` is the atomic step, as in src/scheduler/repoLock.ts. */
export async function acquireChainLock(repo: string, chainId: string, options?: LockOptions): Promise<{ release(): Promise<void> }> {
  await assertLockFree(repo, options);
  // #592 criterion 2: a chain that cannot prove its own identity must not start, and says why in one line.
  const own = await readStart(process.pid, options);
  if (own.kind === "unavailable") {
    throw new ChainRejection("chain-start-time-unreadable", `cannot read this chain's own start time (pid ${process.pid}, ps: ${own.errno}); a chain lock needs it to prove its identity`);
  }
  if (own.kind === "absent") throw new ChainRejection("chain-start-time-unreadable", `this process (pid ${process.pid}) is not visible to ps, so a chain lock cannot prove its identity`);
  const startedAt = own.value;
  await mkdir(await chainStateDir(repo), { recursive: true, mode: 0o700 });
  const dir = await chainLockDir(repo);
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new ChainRejection("chain-running", `another chain took the lock in ${repo} just now`);
    throw err;
  }
  await writeFile(join(dir, "holder.json"), `${JSON.stringify({ chainId, pid: process.pid, startedAt })}\n`, { mode: 0o600 });
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export async function removeChainLock(repo: string): Promise<void> {
  await rm(await chainLockDir(repo), { recursive: true, force: true });
}
