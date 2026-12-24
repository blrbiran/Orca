import { z } from "zod";
import { readArtifact } from "./archive.js";
import { baseCheckEvidence } from "./baseCheckRecord.js";
import { isTerminallyFailedRun, NARRATION_ONLY_CAUSE, type DriveRecord } from "./driveRecord.js";
import { PRIOR_FAILURE_BOUNDS, priorFailureSchema, type PriorFailure } from "./schema.js";
import { readCanonicalRecord } from "./snapshot.js";
import { readTaskResultState } from "./taskResultStore.js";
import type { ControlStore } from "./store.js";

/**
 * ccloop priorFailures spec 2026-10-21 §3 (kanban spec §6 levels 1-2): what a fresh run of a task is told about the
 * earlier runs of that task that ended terminally failed -- built once, at A2, by code (Rule 5) from what Orca stored,
 * and frozen in the run's envelope. Evidence comes only from the collector's stored verification copy whose fingerprint
 * equals the run's last rejection; anything less certain is null, never a guess.
 */

/** ccloop's head rule (verifier spec §7.2): the first bytes, cut back to a code-point boundary, then the marker. */
export function headBytes(text: string, max: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= max) return text;
  // The marker's own length depends on the count it names; shrink until the whole fits.
  let keep = max;
  for (;;) {
    let end = Math.max(0, keep);
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
    const marker = `…[${bytes.length - end} bytes omitted]`;
    if (end + Buffer.byteLength(marker, "utf8") <= max) return bytes.subarray(0, end).toString("utf8") + marker;
    if (end === 0) return marker;
    keep = end - 1;
  }
}

/** A non-empty string cut to `max` UTF-8 bytes, or null when there is nothing to say. */
function bounded(text: string | null | undefined, max: number): string | null {
  return typeof text === "string" && text.length > 0 ? headBytes(text, max) : null;
}

const verificationSchema = z.object({
  approved: z.boolean(), rejectCategory: z.string(), primaryTargetPaths: z.array(z.string()), failingCommand: z.string().nullable(), evidence: z.array(z.string()),
}).passthrough();

/** The fingerprint test ccloop's readRejectionEvidence uses: category, target paths and command, all equal. */
function sameFingerprint(a: { rejectCategory: string; primaryTargetPaths: string[]; failingCommand: string | null }, b: { rejectCategory: string; primaryTargetPaths: string[]; failingCommand: string | null }): boolean {
  return a.rejectCategory === b.rejectCategory && a.failingCommand === b.failingCommand
    && a.primaryTargetPaths.length === b.primaryTargetPaths.length && a.primaryTargetPaths.every((path, index) => path === b.primaryTargetPaths[index]);
}

/**
 * The newest stored, completed, rejected verification of the run that `accept` takes, from the collector's own stored copy
 * (taskResultStore). Null unless the collector settled (`available`) for this run and such a copy reads. `onlyAttempt`:
 * only that attempt's copy is read.
 */
async function latestStoredRejection(store: ControlStore, runId: string, accept: (parsed: z.infer<typeof verificationSchema>) => boolean, onlyAttempt?: (state: { currentAttempt: number }) => number): Promise<z.infer<typeof verificationSchema> | null> {
  const state = readTaskResultState(store, runId);
  if (state === null || state.status !== "available" || state.identity?.runId !== runId) return null;
  const candidates = state.observations
    .filter((observation) => observation.manifest.stage === "verification" && observation.verification === "failed" && observation.manifest.verificationRef !== null)
    .filter((observation) => onlyAttempt === undefined || observation.manifest.attempt === onlyAttempt(state))
    .sort((a, b) => b.manifest.attempt - a.manifest.attempt);
  for (const observation of candidates) {
    let parsed: z.infer<typeof verificationSchema>;
    try {
      const value = verificationSchema.safeParse(JSON.parse((await readArtifact(store, observation.manifest.verificationRef!)).toString("utf8")));
      if (!value.success) continue;
      parsed = value.data;
    } catch { continue; }
    if (parsed.approved || !accept(parsed)) continue;
    return parsed;
  }
  return null;
}

/**
 * The failed run's last rejection, uncut, from the collector's own stored copy (taskResultStore). Null unless the collector
 * settled (`available`), the run's last rejection carried its full fingerprint, and a stored, completed, rejected
 * verification has that fingerprint (the latest attempt wins). Task setup and check retry spec 2026-11-04 §4.7 reads the
 * raw entries (ladderSkip.ts); priorFailures cuts them (storedEvidence).
 */
export async function readStoredRejection(store: ControlStore, runId: string, last: NonNullable<DriveRecord["lastFailure"]>): Promise<{ failingCommand: string | null; evidence: string[] } | null> {
  if (last.primaryTargetPaths === undefined) return null;
  const fingerprint = { rejectCategory: last.rejectCategory, primaryTargetPaths: last.primaryTargetPaths, failingCommand: last.failingCommand };
  const parsed = await latestStoredRejection(store, runId, (candidate) => sameFingerprint(candidate, fingerprint));
  return parsed === null ? null : { failingCommand: parsed.failingCommand, evidence: parsed.evidence };
}

/**
 * Tester #321 C1 (plan 2026-11-18 batch D, D2): the rejection that ended the run on its final attempt. ccloop keeps a
 * rejection in `recentFailures` (Orca's `lastFailure`) only when it retries after it (runLoop: the `retryable` branch), so
 * the final attempt's rejection is never there: a one-attempt run has no `lastFailure`, and in a longer run `lastFailure` is
 * an earlier attempt's. ccloop still stored the final attempt's verification. Review of D2 (I1): only a stored rejection
 * of the attempt the run ended on is that one; read as readStoredRejection reads, without a fingerprint to match. Null
 * when none reads.
 * Ruling (2026-11-18 tester batch D review 3, I-B): the attempt the run ended on is ccloop's terminal `currentAttempt`,
 * kept on the drive record at step C (`finalAttempt`). The collector page's own `currentAttempt` lags when a collect is
 * missed, and then names an earlier attempt whose rejection is not the one that ended the run. A drive record from before
 * `finalAttempt` falls back to the page's.
 */
export async function finalRejectionOf(store: ControlStore, runId: string, finalAttempt?: number): Promise<{ rejectCategory: string; failingCommand: string | null; evidence: string[] } | null> {
  const parsed = await latestStoredRejection(store, runId, () => true, (state) => finalAttempt ?? state.currentAttempt);
  return parsed === null ? null : { rejectCategory: parsed.rejectCategory, failingCommand: parsed.failingCommand, evidence: parsed.evidence };
}

/** ccloop's run-level causes for a verification rejection (ccloop runLoop `rejectionCause`). */
export function endedOnVerificationRejection(cause: DriveRecord["failureCause"]): boolean {
  return cause?.phase === "verify" && (cause.cause === "required-check-failed" || cause.cause === "verifier-rejected");
}

/** Each evidence entry cut to its bound, within the entry count; null when nothing is left. */
function cutEvidence(entries: string[]): string[] | null {
  const evidence = entries.flatMap((entry) => { const cut = bounded(entry, PRIOR_FAILURE_BOUNDS.evidenceEntry); return cut === null ? [] : [cut]; })
    .slice(0, PRIOR_FAILURE_BOUNDS.evidenceEntries);
  return evidence.length === 0 ? null : evidence;
}

/** The stored rejection's evidence (readStoredRejection), each entry cut to its bound; null when there is none. */
async function storedEvidence(store: ControlStore, runId: string, last: NonNullable<DriveRecord["lastFailure"]>): Promise<string[] | null> {
  const stored = await readStoredRejection(store, runId, last);
  return stored === null ? null : cutEvidence(stored.evidence);
}

/**
 * The rejection a failed run is remembered by: when the run ended on a verification rejection, its final attempt's stored
 * one (finalRejectionOf; review of D2, I1: it wins over `lastFailure`, which is then an earlier attempt's); otherwise, or
 * when that cannot be read, `lastFailure` with its stored evidence. Undefined when there is neither. Uncut, but evidence.
 * Ruling (2026-11-18 tester batch D review 3, I-B): a run known to have ended on attempt 2 or later whose final rejection
 * is not stored is not told by `lastFailure` either -- that is an earlier attempt's rejection, not what ended the run --
 * so it is undefined and the run is remembered by its run-failed line.
 */
export async function rejectionOf(store: ControlStore, runId: string, drive: DriveRecord | undefined): Promise<{ rejectCategory: string; failingCommand: string | null; evidence: string[] | null } | undefined> {
  if (endedOnVerificationRejection(drive?.failureCause)) {
    const final = await finalRejectionOf(store, runId, drive?.finalAttempt).catch(() => null);
    if (final !== null) return { rejectCategory: final.rejectCategory, failingCommand: final.failingCommand, evidence: cutEvidence(final.evidence) };
    if (drive?.finalAttempt !== undefined && drive.finalAttempt > 1) return undefined;
  }
  const last = drive?.lastFailure;
  return last === undefined ? undefined : { rejectCategory: last.rejectCategory, failingCommand: last.failingCommand, evidence: await storedEvidence(store, runId, last) };
}

/**
 * Tester #347: the evidence entry an earlier run that ended as ccloop's `narration-only` contributes. ccloop renders
 * priorFailures' evidence into the plan and execute prompts as data, not instructions, so this is one factual sentence
 * about what that attempt did -- no imperative. The byte count comes from ccloop's own fixed detail (failureCause.ts
 * executeAnswerCause: `... after a <N>-byte final message ...` or `... without a final answer ...`); a detail in neither
 * form gives the sentence without a count. Orca's words, never the agent's; within PRIOR_FAILURE_BOUNDS.evidenceEntry.
 */
export function narrationOnlyEvidence(detail: string | null | undefined): string {
  const observed = "and no tool use, command or file change was observed.";
  const bytes = typeof detail === "string" ? /\bafter a (\d+)-byte final message\b/.exec(detail)?.[1] : undefined;
  if (bytes !== undefined) return `The previous attempt ended its turn after a ${bytes}-byte message that was not the answer, ${observed}`;
  if (typeof detail === "string" && /\bwithout a final answer\b/.test(detail)) return `The previous attempt ended its turn without a final message, ${observed}`;
  return `The previous attempt ended its turn after a message that was not the answer, ${observed}`;
}

/**
 * One earlier failed run, as ccloop's PriorFailureV1 (§2.1), pre-cut to its bounds. With the run's group known, a
 * `required-check-failed` whose command was red at the group's base (pre-existing failures spec L3, baseCheckRecord.ts)
 * carries that as its first evidence line.
 */
export async function priorFailureOf(store: ControlStore, run: { runId: string; groupId?: string; drive?: DriveRecord }): Promise<PriorFailure> {
  const drive = run.drive;
  const cause = bounded(drive?.failureCause?.cause, PRIOR_FAILURE_BOUNDS.failureCause);
  // #321 C1: a run that ended on a verification rejection is told by its final attempt's stored rejection (rejectionOf).
  const rejection = await rejectionOf(store, run.runId, drive);
  const entry: PriorFailure = rejection === undefined
    // A run that failed without a rejection (§3), or whose final rejection cannot be read: its cause stands in for the category.
    ? { runId: run.runId, rejectCategory: headBytes(`run-failed:${cause ?? "unknown"}`, PRIOR_FAILURE_BOUNDS.rejectCategory), failingCommand: null, evidence: null }
    : {
      runId: run.runId,
      rejectCategory: bounded(rejection.rejectCategory, PRIOR_FAILURE_BOUNDS.rejectCategory) ?? "unknown",
      failingCommand: bounded(rejection.failingCommand, PRIOR_FAILURE_BOUNDS.failingCommand),
      evidence: rejection.evidence,
    };
  if (cause !== null) entry.failureCause = cause;
  // Tester #347: the hint goes first; any stored evidence follows, within the entry count.
  if (cause === NARRATION_ONLY_CAUSE) entry.evidence = [narrationOnlyEvidence(drive?.failureCause?.detail), ...(entry.evidence ?? [])].slice(0, PRIOR_FAILURE_BOUNDS.evidenceEntries);
  // Spec L3 (#341): red at the base goes first, so the entry bound never drops it.
  const atBase = rejection?.rejectCategory === "required-check-failed" && typeof rejection.failingCommand === "string" && typeof run.groupId === "string"
    ? baseCheckEvidence(store, run.groupId, rejection.failingCommand, PRIOR_FAILURE_BOUNDS.evidenceEntry) : null;
  if (atBase !== null) entry.evidence = [atBase, ...(entry.evidence ?? [])].slice(0, PRIOR_FAILURE_BOUNDS.evidenceEntries);
  return priorFailureSchema.parse(entry);
}

/**
 * A run of the task that ended on a ccloop terminal other than `succeeded`: still blocked at C, or since settled by a
 * retry (`settled-failed`, which keeps the drive record). A saved result never dispatched (`not-started`) is not one.
 */
function endedFailed(run: { state: string; drive?: DriveRecord }): boolean {
  if (isTerminallyFailedRun(run)) return true;
  const drive = run.drive;
  return run.state === "settled-failed" && drive !== undefined && drive.blockedAt === "C" && drive.outcome !== null && drive.outcome !== "succeeded" && drive.outcome !== "not-started";
}

type FailedRun = { runId: string; groupId: string; mode?: unknown; recoveryOf?: unknown; drive?: DriveRecord };

/** The task's earlier runs in the group (not `runId`) that ended failed (endedFailed), oldest first. */
function failedRunsOf(store: ControlStore, groupId: string, taskId: string, runId: string): FailedRun[] {
  const failed: FailedRun[] = [];
  for (const row of store.db.prepare("SELECT id, body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId)) {
    if (String(row.id) === runId) continue;
    let body: { runId: string; taskId?: unknown; state: string; mode?: unknown; recoveryOf?: unknown; drive?: DriveRecord };
    try { body = JSON.parse(String(row.body)); } catch { continue; }
    if (body.taskId === taskId && endedFailed(body)) failed.push({ ...body, groupId });
  }
  return failed;
}

/**
 * Tester #321 C1, review of D2 (I2): the newest earlier failed run of the task and the rejection it is remembered by
 * (rejectionOf), for the base check a fresh run's A2 asks for where it builds its prior failures. Step C does not wait for
 * the collector to store the final attempt's verification; by the next run's A2 it normally has. Null when there is no
 * failed run or no rejection.
 * Ruling (2026-11-18 tester batch D review 3, M4): a saved-result verification or a recovery run never asks
 * (requestBaseCheck), so a newest failed run of that kind hid an older original run's rejection; the newest original
 * failed run is taken.
 */
export async function latestPriorRejection(store: ControlStore, groupId: string, taskId: string, runId: string): Promise<{ run: FailedRun; rejection: { rejectCategory: string; failingCommand: string | null } } | null> {
  const run = failedRunsOf(store, groupId, taskId, runId).filter((failed) => failed.mode === undefined && failed.recoveryOf === undefined).at(-1);
  if (run === undefined) return null;
  const rejection = await rejectionOf(store, run.runId, run.drive);
  return rejection === undefined ? null : { run, rejection: { rejectCategory: rejection.rejectCategory, failingCommand: rejection.failingCommand } };
}

/**
 * §3 "which runs": a fresh run of a task carries the earlier runs of that task in the same group that ended terminally
 * failed (the ladder's level-1 re-dispatch, level 2's rerun, a person's retry alike), the latest PRIOR_FAILURE_BOUNDS
 * .entries of them, oldest first. Undefined when there are none, so the envelope keeps its bytes.
 */
export async function buildPriorFailures(store: ControlStore, groupId: string, taskId: string, runId: string): Promise<PriorFailure[] | undefined> {
  const failed = failedRunsOf(store, groupId, taskId, runId);
  if (failed.length === 0) return undefined;
  const entries: PriorFailure[] = [];
  for (const run of failed.slice(-PRIOR_FAILURE_BOUNDS.entries)) entries.push(await priorFailureOf(store, run));
  return entries;
}

/** §3 freezing: a continuation (handoff or allowance successor) copies its predecessor's frozen entries, byte for byte. */
export function predecessorPriorFailures(store: ControlStore, predecessorRunId: string): PriorFailure[] | undefined {
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(predecessorRunId);
  if (row === undefined) return undefined;
  const envelopeHash = (JSON.parse(String(row.body)) as { drive?: DriveRecord }).drive?.envelopeHash;
  if (typeof envelopeHash !== "string") return undefined;
  const work = (JSON.parse(readCanonicalRecord(store, envelopeHash)) as { work?: { priorFailures?: PriorFailure[] } }).work;
  return work?.priorFailures;
}

/**
 * §3 at A2: what a run being prepared carries. A saved-result recovery carries none (ccloop refuses them with
 * `verify-saved-result`); a continuation (handoff or allowance successor) copies its predecessor's frozen entries; a fresh
 * run builds them from the task's earlier failed runs.
 */
export async function priorFailuresAtPrepare(store: ControlStore, run: { groupId: string; taskId: string; runId: string }, source: { recovery: boolean; predecessorRunId: string | null }): Promise<PriorFailure[] | undefined> {
  if (source.recovery) return undefined;
  if (source.predecessorRunId !== null) return predecessorPriorFailures(store, source.predecessorRunId);
  return buildPriorFailures(store, run.groupId, run.taskId, run.runId);
}
