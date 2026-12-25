import { createHash } from "node:crypto";
import { constants, openSync, closeSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { artifactSchema, candidateSchema } from "./schema.js";
import { canonicalBytes } from "./canonicalJson.js";
import { ControlError } from "./errors.js";
import { evidenceRowState } from "./archive.js";
import { committedCheckpoint } from "./committedCheckpoint.js";
import { isBoundStoppedRun } from "./driveRecord.js";
import type { ControlStore } from "./store.js";
import type { Amount, ArtifactRef, Candidate, Grant } from "./types.js";
import { unmeteredChargeSchema, usageSettlementSchema, type SettlementDisposition, type UsageSettlement } from "./usageSettlementSchema.js";
export interface SettlementRun {
  runId: string; groupId: string; taskId: string | null; workItemId: string; generation: number; highWater: number;
  graphVersion: number; targetVersion: number; executionId: string | null; grant: Grant; remaining: Grant; cumulative: {work:Amount;handoff:Amount};
  unknown: { work: boolean; handoff: boolean }; usageSettlement?: unknown; checkpointId?: string | null;
  drive?: { outcome: string | null; sourceDir: string; blockedAt?: string | null; failureCause?: { usageKnownZero?: true } }; [key: string]: unknown;
}
const ds = ["tokens", "activeMs", "attempts", "sessions"] as const;
export const settlementSame = (a: unknown, b: unknown) => canonicalBytes(a).equals(canonicalBytes(b));

/** Content-addressed immutable evidence, also used by synchronous readers (never a cached UI assertion). */
export function settlementArtifact(store: ControlStore, ref: ArtifactRef): Buffer {
  artifactSchema.parse(ref);
  const row = store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(ref.artifactId);
  // Tester #724 (spec 2026-12-19-artifact-row-repair-design.md R2.4): an absent row is missing evidence, as absent bytes are
  // (the panel's daily repair removes rows whose bytes are gone), so the refusal keeps naming the id.
  if (row === undefined) throw new ControlError("artifact-data-missing", ref.artifactId);
  if (row.hash !== ref.hash) throw new Error("artifact-identity");
  const root = join(store.stateDir, "artifacts"), dir = join(root, ref.artifactId), path = join(dir, "data");
  // Tester #469: the row is present and the directory or its `data` file is gone -- named, as readArtifact names it.
  let fd: number;
  try {
    for (const p of [root, dir]) if (!lstatSync(p).isDirectory() || lstatSync(p).isSymbolicLink()) throw new Error("artifact-path");
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) throw new Error("artifact-path");
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ControlError("artifact-data-missing", ref.artifactId);
    throw error;
  }
  let bytes: Buffer; try { bytes = readFileSync(fd); } finally { closeSync(fd); }
  if (createHash("sha256").update(bytes).digest("hex") !== ref.hash) throw new Error("artifact-hash");
  return bytes;
}
function candidateIdentity(c: Candidate, run: SettlementRun): void {
  if (c.runId !== run.runId || c.groupId !== run.groupId || c.taskId !== run.taskId || c.workItemId !== run.workItemId
    || c.generation !== run.generation || c.graphVersion !== run.graphVersion || c.targetVersion !== run.targetVersion
    || c.usageHighWater !== run.highWater) throw new Error("candidate-identity");
}
export function settlementProof(store: ControlStore, run: SettlementRun): { report: ArtifactRef; stopProof: UsageSettlement["stopProof"] } {
  // Spec 2026-10-14-handoff-stop-unknown-usage-design.md §3.2: a run the handoff stopped while working has no terminal report.
  if (run.drive?.outcome === null) return stoppedProof(store, run);
  return proved(() => {
    const row = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='report'").get(`report:${run.runId}`);
    if (!row) throw new Error("report-missing");
    const source = artifactSchema.parse(JSON.parse(String(row.body)).source);
    const report = JSON.parse(settlementArtifact(store, source).toString());
    const c = candidateSchema.parse(report.candidate);
    candidateIdentity(c, run);
    // D5 (salvage narrow fix): a success Orca's own bound refused is closed as a failure is, on the same proof.
    if (!report.terminal || (report.terminal.outcome === "succeeded" && !isBoundStoppedRun(run as never)) || report.terminal.outcome !== run.drive?.outcome
      || report.terminal.sourceDir !== run.drive?.sourceDir || c.terminalOutcome !== report.terminal.outcome || !c.stopProof) throw new Error("report-terminal");
    validateStopProof(store, run, c);
    return { report: source, stopProof: c.stopProof };
  });
}
/** A stopped run's own proof: its handoff checkpoint carries the stop proof, and its handoff packet stands in as the marker's report. */
function stoppedProof(store: ControlStore, run: SettlementRun): { report: ArtifactRef; stopProof: UsageSettlement["stopProof"] } {
  return proved(() => {
    const c = storedCheckpoint(store, run).c;
    if (c.result !== "partial" || !c.stopProof) throw new Error("checkpoint-not-partial");
    validateStopProof(store, run, c);
    return { report: c.handoff, stopProof: c.stopProof };
  });
}
function proved<T>(read: () => T): T {
  try { return read(); } catch (error) {
    // Tester #469: a proof that is gone from disk is still required; the refusal names which artifact is missing.
    throw new ControlError("run-stop-proof-required", error instanceof ControlError && error.code === "artifact-data-missing" ? `artifact-data-missing:${error.detail}` : undefined);
  }
}
/**
 * Tester #469 (spec 2026-11-24-artifact-integrity-design.md, revision): the ids of the evidence behind a run's settlement
 * and closure -- its outbox report, the closure and settlement markers' report and stop proof, its usage events' sources --
 * that resolve as missing (archive.ts evidenceRowState: row or bytes gone). A view asks only after a stricter check failed, to tell "evidence
 * missing" (shown, the view renders) from "evidence invalid" (refused as before). Decisions never use it.
 */
export function runEvidenceMissing(store: ControlStore, run: { runId: string; highWater: number; usageSettlement?: unknown; terminalClosure?: unknown }): string[] {
  const refs: unknown[] = [];
  const parsed = (text: unknown): Record<string, unknown> | undefined => { try { return JSON.parse(String(text)) as Record<string, unknown>; } catch { return undefined; } };
  const report = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='report'").get(`report:${run.runId}`);
  if (report) refs.push(parsed(report.body)?.source);
  const closure = run.terminalClosure as { report?: unknown; stopProof?: unknown } | undefined;
  const settled = run.usageSettlement as { report?: unknown; stopProof?: { source?: unknown } } | undefined;
  refs.push(closure?.report, closure?.stopProof, settled?.report, settled?.stopProof?.source);
  for (const event of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq<=?").all(run.runId, run.highWater)) refs.push(parsed(event.body)?.source);
  return [...new Set(refs.flatMap((ref) => {
    const r = artifactSchema.safeParse(ref);
    return r.success && evidenceRowState(store, r.data.artifactId, r.data.hash).state === "missing" ? [r.data.artifactId] : [];
  }))].sort();
}
function validateStopProof(store: ControlStore, run: SettlementRun, c: Candidate): void {
  if (!c.stopProof || c.stopProof.isolated !== true || c.stopProof.executionId !== run.executionId || c.stopProof.generation !== run.generation) throw new Error("stop-proof-identity");
  const proof = JSON.parse(settlementArtifact(store, c.stopProof.source).toString());
  if (proof.isolated !== true || proof.executionId !== run.executionId || proof.generation !== run.generation) throw new Error("stop-proof-content");
}
function storedCheckpoint(store: ControlStore, run: SettlementRun): { c: Candidate; hash: string } {
  if (!run.checkpointId) throw new Error("checkpoint-missing");
  // Tester #717: verified by its stored bytes, through the one helper every checkpoint reader uses.
  const { candidate, hash } = committedCheckpoint(store, run.runId, run.checkpointId), c = candidateSchema.parse(candidate);
  candidateIdentity(c, run);
  if (c.checkpointId !== run.checkpointId) throw new Error("checkpoint-identity");
  return { c, hash };
}

export const USAGE_UNSETTLED = "usage-unsettled";
/**
 * Web spec §6.2's hard conditions: why this checkpoint cannot be continued from, each named so the panel shows why; empty when
 * it can. The one writer of a stop's failure code (driverHandoff.ts) and the settlement of its usage both read them here.
 */
export function checkpointStopReasons(checkpoint: { unresolvedRequestIds: readonly string[]; missing: readonly string[]; snapshot: unknown }, usageUnsettled: boolean): string[] {
  return [
    ...(checkpoint.unresolvedRequestIds.length > 0 ? ["unresolved-requests"] : []),
    ...(usageUnsettled ? [USAGE_UNSETTLED] : []),
    ...(checkpoint.missing.length > 0 ? [`missing:${checkpoint.missing.join(",")}`] : []),
    ...(checkpoint.snapshot === null ? ["snapshot-missing"] : []),
  ];
}

/** Recompute every non-usage handoff condition, rather than trusting the failureCode string. */
export function releasedSettlementCheckpoint(store: ControlStore, run: SettlementRun): { checkpointId: string; checkpointHash: string } {
  if (run.drive?.outcome === "succeeded") throw new ControlError("run-stop-proof-required", "handoff-checkpoint");
  return wholeStopCheckpoint(store, run);
}
/** The checkpoint of a stopped run that can be continued from, whatever the run's outcome was. */
export function wholeStopCheckpoint(store: ControlStore, run: SettlementRun): { checkpointId: string; checkpointHash: string } {
  const { reasons, terminalOutcome: _outcome, ...checkpoint } = stoppedCheckpoint(store, run);
  if (reasons.length > 0) throw new ControlError("run-stop-proof-required", "handoff-checkpoint");
  return checkpoint;
}
/** A stopped run's checkpoint, every artifact it names present, and what keeps the run from being continued from it. */
function stoppedCheckpoint(store: ControlStore, run: SettlementRun): { checkpointId: string; checkpointHash: string; terminalOutcome: string | null; reasons: string[] } {
  try {
    const { c, hash } = storedCheckpoint(store, run);
    // A failed run's checkpoint names its failure; a run stopped while working (no outcome) has a partial one (2026-10-14 §3.1).
    if (run.drive?.outcome === null ? c.result !== "partial" : c.terminalOutcome !== run.drive?.outcome) throw new Error("checkpoint-outcome");
    validateStopProof(store, run, c);
    for (const ref of [...c.artifacts, c.handoff, ...(c.snapshot === null ? [] : [c.snapshot])]) settlementArtifact(store, ref);
    for (const event of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq<=?").all(run.runId, run.highWater)) settlementArtifact(store, JSON.parse(String(event.body)).source);
    return { checkpointId: c.checkpointId, checkpointHash: hash, terminalOutcome: c.terminalOutcome ?? null, reasons: checkpointStopReasons(c, false) };
  } catch { throw new ControlError("run-stop-proof-required", "handoff-checkpoint"); }
}
/** Why a stop whose usage is settled still cannot be continued from: its failure code from then on. */
export const remainingStopReason = (store: ControlStore, run: SettlementRun): string => stoppedCheckpoint(store, run).reasons.join(";");

export interface SettlementEvidence { proof: ReturnType<typeof settlementProof>; checkpoint: { checkpointId: string; checkpointHash: string } | null }
/**
 * What a settlement rests on, by its disposition: a failure's terminal report (`committed`, `released`), or the stop's own
 * checkpoint, whatever the run's outcome was -- whole for `recovered`, and for `unrecoverable` with what it lacks.
 */
export function settlementEvidence(store: ControlStore, run: SettlementRun, disposition: SettlementDisposition): SettlementEvidence {
  if (disposition === "committed") return { proof: settlementProof(store, run), checkpoint: null };
  if (disposition === "released") return { proof: settlementProof(store, run), checkpoint: releasedSettlementCheckpoint(store, run) };
  const { reasons, terminalOutcome: _outcome, ...checkpoint } = stoppedCheckpoint(store, run);
  if ((reasons.length > 0) !== (disposition === "unrecoverable")) throw new ControlError("run-stop-proof-required", "handoff-checkpoint");
  return { proof: stoppedProof(store, run), checkpoint };
}

/**
 * A run's work usage as the task's authored budget sees it (human ruling 2026-10-13, session 7f37d261): the group books the
 * conservative charge of an unmetered release, but the task lineage inherits only what the provider observed, so a released
 * task stays retryable. Every lineage sum uses this one function; a remaining-grant settlement keeps its charge in the lineage.
 */
export function lineageWorkUsage(run: { cumulative: { work: Amount }; usageSettlement?: unknown }): Amount {
  const m = run.usageSettlement as UsageSettlement | undefined, work = run.cumulative.work;
  // A run settled back to recoverable (spec 2026-10-14-handoff-stop-unknown-usage-design.md §3.2) is continued, and an
  // unrecoverable one retried (2026-12-25 R4), so the same ruling holds for their remaining-grant charge: otherwise the
  // charge exhausts the authored budget the next run needs.
  // Spec 2026-11-06 §3.2: an approximate floor is provider-observed usage, so it stays in the lineage, recovered or not.
  // Tester follow-up F §2: so does an observed floor a person or agent booked explicitly.
  if (m === undefined || m.method === "approximate-floor" || m.method === "observed-floor" || (m.method !== "owner-acknowledged-unmetered" && m.reservationDisposition !== "recovered" && m.reservationDisposition !== "unrecoverable")) return work;
  const c = m.charged.work;
  return { tokens: c.tokens === null ? work.tokens : work.tokens - c.tokens, activeMs: work.activeMs - c.activeMs, attempts: work.attempts - c.attempts, sessions: work.sessions - c.sessions };
}

/**
 * Spec 2026-11-06 §3.2 (finding 1): ccloop's floor counts only the calls that ended without a report and the baseline only
 * the reported ones, so the floor itself is booked: `charged.work.tokens = floorTokens ?? 0`, every other charge 0, and
 * the run's work token remainder is `max(grant - cumulative, 0)` (null when unlimited). The marker matches the run's
 * `usageApproximate`. Whether the group's limit is still null is never asked: a later set-limit leaves the marker valid.
 */
function approximateFloorBooked(run: SettlementRun, m: Extract<UsageSettlement, { method: "approximate-floor" | "observed-floor" }>, baseline: {work:Amount;handoff:Amount}): boolean {
  const floor = m.floorTokens ?? 0;
  if (!settlementSame(run.usageApproximate, { floorTokens: m.floorTokens, reason: m.reason, at: m.at })) return false;
  for (const b of ["work", "handoff"] as const) for (const d of ds) {
    const charge = b === "work" && d === "tokens" ? floor : 0;
    if (m.charged[b][d] !== charge || run.cumulative[b][d] !== baseline[b][d] + charge) return false;
  }
  const grant = run.grant.work.tokens;
  return run.remaining.work.tokens === (grant === null ? null : Math.max(grant - run.cumulative.work.tokens, 0));
}

/**
 * Worker-lost recovery spec 2026-11-12 §5 (driveRecord.ts WORKER_LOST_CAUSE, written here to keep this module's imports
 * light): a run ccloop settled because its worker died. Its usage before the death was observed; the killed call's is unknown.
 */
export const workerLostRun = (run: { drive?: unknown }): boolean =>
  (run.drive as { failureCause?: { cause?: unknown } } | undefined)?.failureCause?.cause === "worker-lost";

/** Issue #215 (human ruling 2026-11-09, option A): a terminal whose failure cause proves nothing was spent. */
export const knownZeroProved = (run: Pick<SettlementRun, "drive" | "cumulative">): boolean =>
  (run.drive?.failureCause as { usageKnownZero?: unknown } | undefined)?.usageKnownZero === true
  && run.cumulative.work.tokens === 0 && run.cumulative.handoff.tokens === 0;

/** A persisted marker must be backed by the authority receipt, unchanged provider highWater and immutable proof. */
export function hasValidUsageSettlement(store: ControlStore, subject: unknown): boolean {
  try {
    const run = subject as SettlementRun;
    const m = usageSettlementSchema.parse(run.usageSettlement);
    if (m.runId !== run.runId || m.groupId !== run.groupId || m.taskId !== run.taskId || m.workItemId !== run.workItemId
      || m.generation !== run.generation || m.highWater !== run.highWater || run.unknown.work || run.unknown.handoff
      || store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(run.runId, run.highWater)) return false;
    const baseline: {work:Amount;handoff:Amount} = { work: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, handoff: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 } };
    let unknown = false;
    for (const row of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq<=? ORDER BY seq").all(run.runId, run.highWater)) {
      const e = JSON.parse(String(row.body)); if (e.cumulative === null) unknown = true; else baseline[e.bucket as keyof Grant] = e.cumulative;
    }
    if (!unknown) return false;
    // Tester follow-up F §2: an observed floor is booked by the same arithmetic as Orca's approximate floor.
    if (m.method === "approximate-floor" || m.method === "observed-floor") {
      // Tester follow-up I (seat K): an observed floor of 0 is only a worker-lost run's that observed some usage (workerLostFloor).
      if (m.method === "observed-floor" && m.floorTokens === 0 && (!workerLostRun(run) || baseline.work.tokens === 0)) return false;
      if (!approximateFloorBooked(run, m, baseline)) return false;
    } else if (m.method === "known-zero") {
      if (!knownZeroProved(run)) return false;
      for (const b of ["work", "handoff"] as const) for (const d of ds) {
        if (m.charged[b][d] !== 0 || run.cumulative[b][d] !== baseline[b][d]) return false;
      }
      // Tester follow-up I (seat K): a run with no work token grant keeps no work token remainder (null; 0 as stored before).
      if ((run.remaining.work.tokens !== 0 && !(run.remaining.work.tokens === null && run.grant.work.tokens === null)) || run.remaining.handoff.tokens !== 0 || run.remaining.work.activeMs !== 0
        || run.remaining.work.attempts !== 0 || run.remaining.work.sessions !== 0) return false;
    } else for (const b of ["work", "handoff"] as const) for (const d of ds) {
      if (m.method === "owner-acknowledged-unmetered" && b === "work" && d === "tokens") {
        // m.charged.work.tokens is null by unmeteredChargeSchema (parsed above), so it is not checked again here.
        if (run.grant.work.tokens !== null || run.remaining.work.tokens !== null || run.cumulative.work.tokens !== baseline.work.tokens) return false;
        continue;
      }
      // Tester follow-up I (seat K): an expectation-model run has no work token grant; its remaining-grant charge is the unused
      // part of its live ceiling (G spec §14.1), so the booking is checked against the ceiling -- which only ever rises -- and
      // its remainder stays null (0 as the writer before this fix stored it: same booking, so read the same).
      // Stuck-runs spec S2: a watch-only ceiling bounds nothing, so it is no charge bound either.
      const ceiling = (run as { liveCeiling?: { tokens?: unknown; watchOnly?: unknown } }).liveCeiling?.watchOnly === true ? undefined : (run as { liveCeiling?: { tokens?: unknown } }).liveCeiling?.tokens;
      if (b === "work" && d === "tokens" && run.grant.work.tokens === null && typeof ceiling === "number") {
        if ((run.remaining.work.tokens !== null && run.remaining.work.tokens !== 0) || (m.charged.work.tokens ?? 0) > Math.max(ceiling - baseline.work.tokens, 0)
          || run.cumulative.work.tokens !== baseline.work.tokens + (m.charged.work.tokens ?? 0)) return false;
        continue;
      }
      // Tester follow-up I (seat K): a worker-lost run is charged what it observed in every dimension but tokens -- its
      // remainder there was never spent (workerLostCharge) -- so it keeps that remainder.
      if (d !== "tokens" && workerLostRun(run) && m.charged[b][d] === 0) {
        if (run.grant[b][d] === null || run.cumulative[b][d] !== baseline[b][d] || run.remaining[b][d] !== Math.max(run.grant[b][d]! - baseline[b][d], 0)) return false;
        continue;
      }
      if (run.grant[b][d]===null || run.remaining[b][d] !== 0 || m.charged[b][d] !== Math.max(run.grant[b][d]! - baseline[b][d], 0)
        || run.cumulative[b][d] !== baseline[b][d] + m.charged[b][d]) return false;
    }
    const { proof, checkpoint } = settlementEvidence(store, run, m.reservationDisposition);
    if (!settlementSame(proof.report, m.report) || !settlementSame(proof.stopProof, m.stopProof)) return false;
    const row = store.db.prepare("SELECT principal,client,person_principal,verb,body_json FROM commands WHERE group_id=? AND id=?").get(run.groupId, m.commandId);
    if (!row) return false;
    // Spec 2026-11-06 §2 (d): Orca's row backs only Orca's method, and a person's row only a person's, so neither verb can
    // stand in for the other.
    if (m.method === "approximate-floor") { if (row.verb !== "settle-approximate-usage" || row.principal !== "orca-auto") return false; }
    // A Web owner's row names the account as its principal; a socket row (spec 2026-10-29 §2) names it as person_principal.
    // Tester follow-up E §8: an agent's settlement is backed by a socket row whose principal is that agent and which
    // names no person.
    else if (row.verb !== "settle-unknown-usage" || (row.client === "web" ? row.principal !== m.principal
      : m.principal.startsWith("agent:") ? row.person_principal !== null || row.principal !== m.principal
      : row.person_principal !== m.principal)) return false;
    const receipt = JSON.parse(String(row.body_json)).result;
    if (receipt?.kind !== "usage-settled" || receipt.runId !== run.runId || receipt.taskId !== run.taskId || receipt.generation !== run.generation
      || receipt.method !== m.method || receipt.at !== m.at || !settlementSame(receipt.charged, m.charged)) return false;
    if (m.handoffResolution) {
      const h = m.handoffResolution;
      if (checkpoint?.checkpointId !== h.checkpointId || checkpoint.checkpointHash !== h.checkpointHash) return false;
      const r = store.db.prepare("SELECT state,body FROM handoff_requests WHERE group_id=? AND id=? AND run_id=?").get(run.groupId, h.requestId, run.runId);
      // A recovered run's request settled recoverable with no failure (spec 2026-10-14-handoff-stop-unknown-usage-design.md
      // §3.2); an unrecoverable one's keeps its state and the reasons its checkpoint still gives.
      const [state, failureCode] = m.reservationDisposition === "recovered" ? ["settled-recoverable", null]
        : m.reservationDisposition === "unrecoverable" ? ["settled-unrecoverable", remainingStopReason(store, run)] : ["settled-failed", h.previousFailureCode];
      if (!r || r.state !== state) return false;
      const body = JSON.parse(String(r.body));
      if (body.requestId !== h.requestId || body.runId !== run.runId || body.state !== state || body.failureCode !== failureCode) return false;
    }
    return true;
  } catch { return false; }
}
