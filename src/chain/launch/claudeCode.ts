import { spawn, spawnSync } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProcessReading, ProcessReadingExecutor } from "../../service/processInfo.js";
import type { SessionOutcome } from "../decide.js";
import { withNodeOnPath } from "../nodePath.js";

/**
 * D-launch spec §2.2-5 (review I4): CLAUDE_CODE_SIMPLE and CLAUDE_CODE_SAFE_MODE can switch hooks off; with
 * CMUX_SURFACE_ID set, the cmux shim on this machine's PATH injects --settings.
 */
export const STRIPPED_ENV = ["CLAUDE_CODE_SIMPLE", "CLAUDE_CODE_SAFE_MODE", "CLAUDECODE"] as const;
/** Plan PC-21 (review I5): whole families — the parent session's identity and messaging, and everything cmux reads. */
export const STRIPPED_ENV_PREFIXES = ["CLAUDE_CODE_SESSION_", "CLAUDE_CODE_MESSAGING_", "CMUX_"] as const;
/** Spec §4.2: SIGTERM to the whole group, SIGKILL 10 s later. */
export const KILL_GRACE_MS = 10_000;

export interface LaunchRequest {
  repo: string;
  prompt: string;
  sessionId: string;
  model: string;
  budgetUsd: number;
  timeoutMs: number;
  logDir: string;
  n: number;
  chainId: string;
  /**
   * CLI v2 spec §15.3 (review M1, session b37f7ce9): the session's ORCA_PERSON_DIR -- an empty per-chain directory, so the
   * CLI the session runs finds no person token. Created 0700 when absent; an existing one keeps its mode (Rule 17).
   */
  personDir: string;
  claudeBin?: string;
  baseEnv?: NodeJS.ProcessEnv;
  graceMs?: number;
  signal?: AbortSignal;
  pollMs?: number;
  onPoll?: () => Promise<void> | void;
  /** #592: the `ps -A -o pid=,pgid=` call, injectable so a test can make it unavailable. */
  psExecute?: ProcessReadingExecutor;
}
export interface SessionResult {
  outcome: SessionOutcome;
  costUsd: number | null;
  subtype: string | null;
  /** #592: null when the process table could not be read (never guessed as 0); the reason is beside it. */
  leftoverProcesses: number | null;
  leftoverProcessesUnavailable?: "ENOENT" | "EPERM" | "EACCES" | "OTHER";
  stdoutPath: string;
  stderrPath: string;
}

/** Floors to 1/10000 USD so the flag never exceeds what is left of the chain's budget. */
export function formatBudget(usd: number): string {
  return (Math.floor(usd * 10_000) / 10_000).toString();
}

/** Spec §2.2-4: the whole argv, item for item — a whitelist, so no flag that widens permissions can ride along. */
export function claudeArgv(r: { prompt: string; model: string; sessionId: string; budgetUsd: number }): string[] {
  return ["-p", r.prompt, "--output-format", "json", "--permission-mode", "auto", "--model", r.model, "--session-id", r.sessionId, "--max-budget-usd", formatBudget(r.budgetUsd)];
}

export function childEnv(base: NodeJS.ProcessEnv, chainId: string, sessionId: string, personDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    if ((STRIPPED_ENV as readonly string[]).includes(key) || STRIPPED_ENV_PREFIXES.some((p) => key.startsWith(p))) delete env[key];
  }
  env.ORCA_CHAIN_ID = chainId;
  env.ORCA_CHAIN_SESSION = sessionId;
  // CLI v2 spec §15.4: a chain session is a run Orca dispatched; the chain names it (over any inherited marker).
  env.ORCA_DISPATCHED_RUN = chainId;
  // §15.3: and its empty person directory, over any inherited one.
  env.ORCA_PERSON_DIR = personDir;
  // Tester #590: the gate hook's bare `node` resolves even when the inherited PATH has none.
  env.PATH = withNodeOnPath(env.PATH);
  return env;
}

/** The `{"type":"result", …}` object from `--output-format json`; a missing or negative cost is null, never 0 (Rule 14). */
export function parseResult(stdout: string): { costUsd: number | null; subtype: string | null } {
  const text = stdout.trim();
  for (const candidate of [text, ...text.split("\n").reverse()]) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (typeof value !== "object" || value === null || (value as { type?: unknown }).type !== "result") continue;
    const v = value as { total_cost_usd?: unknown; subtype?: unknown };
    const cost = typeof v.total_cost_usd === "number" && Number.isFinite(v.total_cost_usd) && v.total_cost_usd >= 0 ? v.total_cost_usd : null;
    return { costUsd: cost, subtype: typeof v.subtype === "string" ? v.subtype : null };
  }
  return { costUsd: null, subtype: null };
}

const psTable: ProcessReadingExecutor = () => spawnSync("ps", ["-A", "-o", "pid=,pgid="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });

/**
 * Live members of process group `pgid` (the group outlives its leader). #592 slice 4: a `ps` that cannot be asked is
 * `unavailable` with its errno, never an empty group (that would read as "nothing leaked").
 */
export function readGroupMembers(pgid: number, execute: ProcessReadingExecutor = psTable): ProcessReading<number[]> {
  let result: ReturnType<ProcessReadingExecutor>;
  try { result = execute(); } catch (error) { return { kind: "unavailable", errno: errnoOf(error as NodeJS.ErrnoException), detail: (error as Error).message }; }
  if (result.error !== undefined) return { kind: "unavailable", errno: errnoOf(result.error), detail: result.error.message };
  if (result.status !== 0) return { kind: "unavailable", errno: "OTHER", detail: `ps exited ${result.status}: ${String(result.stderr ?? "").trim()}` };
  const members: number[] = [];
  for (const line of String(result.stdout ?? "").split("\n")) {
    const [pid, group] = line.trim().split(/\s+/).map(Number);
    if (group === pgid && Number.isInteger(pid)) members.push(pid);
  }
  return { kind: "known", value: members };
}

function errnoOf(error: NodeJS.ErrnoException): "ENOENT" | "EPERM" | "EACCES" | "OTHER" {
  return error.code === "ENOENT" || error.code === "EPERM" || error.code === "EACCES" ? error.code : "OTHER";
}

/** Live members of process group `pgid`; throws when the process table cannot be read (callers that must not throw read `readGroupMembers`). */
export async function groupMembers(pgid: number, execute: ProcessReadingExecutor = psTable): Promise<number[]> {
  const reading = readGroupMembers(pgid, execute);
  if (reading.kind === "unavailable") throw new Error(`ps-unavailable:${reading.errno}: ${reading.detail}`);
  return reading.kind === "known" ? reading.value : [];
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // The group is gone.
  }
}

async function waitForEmptyGroup(pgid: number, ms: number, execute: ProcessReadingExecutor = psTable): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const reading = readGroupMembers(pgid, execute);
    if (reading.kind !== "known" || reading.value.length === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * D-launch spec §2.1: the launch adapter. It starts one session in a process group of its own, stops that group at the
 * timeout or on abort, counts and ends whatever the session left in the group, and reads the result JSON.
 * It judges nothing: that is decide.ts.
 */
export async function launchClaudeCode(req: LaunchRequest): Promise<SessionResult> {
  await mkdir(req.logDir, { recursive: true });
  await mkdir(req.personDir, { recursive: true, mode: 0o700 });
  const stdoutPath = join(req.logDir, `${req.n}.stdout.json`);
  const stderrPath = join(req.logDir, `${req.n}.stderr.txt`);
  const out = await open(stdoutPath, "w");
  const err = await open(stderrPath, "w");
  const graceMs = req.graceMs ?? KILL_GRACE_MS;
  let pid: number | undefined;
  let graceTimer: NodeJS.Timeout | undefined;
  const outcome = await new Promise<SessionOutcome>((resolve) => {
    let child;
    try {
      child = spawn(req.claudeBin ?? "claude", claudeArgv(req), {
        cwd: req.repo,
        env: childEnv(req.baseEnv ?? process.env, req.chainId, req.sessionId, req.personDir),
        stdio: ["ignore", out.fd, err.fd],
        detached: true,
      });
    } catch (e) {
      resolve({ kind: "launch-failed", reason: (e as Error).message });
      return;
    }
    pid = child.pid;
    let timedOut = false;
    let settled = false;
    const terminate = (): void => {
      if (pid === undefined) return;
      signalGroup(pid, "SIGTERM");
      graceTimer ??= setTimeout(() => signalGroup(pid as number, "SIGKILL"), graceMs);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, req.timeoutMs);
    const poll = setInterval(() => void req.onPoll?.(), req.pollMs ?? 5_000);
    const onAbort = (): void => terminate();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    if (req.signal?.aborted) terminate();
    const finish = (o: SessionOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      req.signal?.removeEventListener("abort", onAbort);
      resolve(o);
    };
    child.once("error", (e) => finish({ kind: "launch-failed", reason: e.message }));
    child.once("exit", (code) => finish(timedOut ? { kind: "timeout" } : { kind: "exited", exitCode: code }));
  });
  if (graceTimer !== undefined) clearTimeout(graceTimer);
  await out.close();
  await err.close();
  // Review M8: after every session, not only a timed-out one.
  // #592 slice 4: an unreadable process table records null and its errno; the group is still sent SIGKILL (harmless if
  // empty), because "could not ask" is not "nothing is there".
  let leftoverProcesses: number | null = 0;
  let leftoverProcessesUnavailable: SessionResult["leftoverProcessesUnavailable"];
  if (outcome.kind !== "launch-failed" && pid !== undefined) {
    const reading = readGroupMembers(pid, req.psExecute);
    if (reading.kind === "unavailable") {
      leftoverProcesses = null;
      leftoverProcessesUnavailable = reading.errno;
      signalGroup(pid, "SIGKILL");
    } else {
      leftoverProcesses = reading.kind === "known" ? reading.value.length : 0;
      if (leftoverProcesses > 0) {
        signalGroup(pid, "SIGKILL");
        await waitForEmptyGroup(pid, 2_000, req.psExecute);
      }
    }
  }
  // Plan PC-22 (review M1): a session that deleted its own log has no result JSON; that is rule 4, not a crash.
  const stdoutText =
    outcome.kind === "exited"
      ? await readFile(stdoutPath, "utf8").catch((e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return "";
          throw e;
        })
      : "";
  const parsed = parseResult(stdoutText);
  return { outcome, ...parsed, leftoverProcesses, ...(leftoverProcessesUnavailable === undefined ? {} : { leftoverProcessesUnavailable }), stdoutPath, stderrPath };
}
