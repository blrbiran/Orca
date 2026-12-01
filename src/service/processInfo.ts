import { spawnSync } from "node:child_process";

/**
 * #592 / spec docs/superpowers/specs/2026-11-29-process-reading-tri-state-design.md §4.1: what an attempt to read a pid
 * ended in. The three states are not interchangeable: `absent` is evidence ("ps answered, there is no such process"),
 * `unavailable` is the lack of evidence ("I could not ask"), and treating the second as the first is the defect the
 * spec exists to close.
 */
export type ProcessReading<T> =
  | { kind: "known"; value: T }
  | { kind: "absent" }
  | { kind: "unavailable"; errno: "ENOENT" | "EPERM" | "EACCES" | "OTHER"; detail: string };

/** The exact shape `spawnSync("ps", …)` answers with, so a test can inject a fake without a process. */
export interface ProcessReadingResult {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  error?: NodeJS.ErrnoException;
}
export type ProcessReadingExecutor = () => ProcessReadingResult;

// The environment is the original one: `LC_ALL=C` only. Do NOT add TZ here. `servicePanel.ts` stores this string and a
// later reader compares it verbatim; the chain lock sets TZ=UTC for its own reader (utc lstart under another TZ would see
// a live holder as a reused pid), but the panel's stored value was written under the local zone and changing this reader's
// zone makes every live panel look like a different process (tests/service/detached.test.ts caught it).
const psStartTime = (pid: number): ProcessReadingResult =>
  spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });

function errnoOf(error: NodeJS.ErrnoException): "ENOENT" | "EPERM" | "EACCES" | "OTHER" {
  return error.code === "ENOENT" || error.code === "EPERM" || error.code === "EACCES" ? error.code : "OTHER";
}

/** The kernel's start time of a pid, with "I could not ask" kept apart from "it is not there". */
export async function readProcessStartTime(pid: number, execute: ProcessReadingExecutor = () => psStartTime(pid)): Promise<ProcessReading<string>> {
  let result: ProcessReadingResult;
  try {
    result = execute();
  } catch (error) {
    const errno = errnoOf(error as NodeJS.ErrnoException);
    return { kind: "unavailable", errno, detail: (error as Error).message };
  }
  if (result.error !== undefined) {
    const errno = errnoOf(result.error);
    return { kind: "unavailable", errno, detail: result.error.message };
  }
  const text = String(result.stdout ?? "").trim();
  // `ps` says "no such process" with a non-zero exit and (on macOS) a stderr sentence; a zero exit with text is the
  // answer. A non-zero exit that somehow carried text is still `absent` — ps has no other non-zero meaning here.
  if (result.status !== 0) return { kind: "absent" };
  return text.length === 0 ? { kind: "absent" } : { kind: "known", value: text };
}

/**
 * Plan D9's original shape, kept for the callers that only need `string | null`: when `ps` cannot be asked, this answers
 * `null`, i.e. it collapses "unavailable" into "absent". Callers that must tell the two apart use `readProcessStartTime`.
 * The service manager's `startTimeOf` hook and the panel's own start-time read are the remaining callers.
 */
export function processStartTime(pid: number): string | null {
  const result = psStartTime(pid);
  const text = String(result.stdout ?? "").trim();
  return result.status === 0 && text.length > 0 ? text : null;
}

export function isProcessAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}