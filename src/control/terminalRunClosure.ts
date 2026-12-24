import { recordActivity } from "./activity.js";
import { hasObservedUsage, releaseCommitment, runGroupCommitment, setAllocationStates } from "./budget.js";
import { applyWebCommand } from "./commandLedger.js";
import { isBoundStoppedRun, isTerminallyFailedRun, recoveryRetryCommand, resumableBlockedRun, terminalClosureSchema, type DriveRecord } from "./driveRecord.js";
import { ControlError } from "./errors.js";
import { readWork, saveWork } from "./queries.js";
import { ADOPTABLE_STATES, commandSuccess, groupCommandTarget, readRunBody, saveRunBody, type RunBody } from "./stopIntent.js";
import { latestRequestForRun } from "./handoffRequest.js";
import type { ControlStore } from "./store.js";
import { hasValidUsageSettlement, runEvidenceMissing, settlementArtifact, settlementProof, settlementSame, type SettlementRun } from "./usageSettlement.js";
import { isWebWorkRun } from "./webDispatch.js";
import type { AdmissionGate } from "./admissionGate.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

type TerminalClosure = import("./driveRecord.js").TerminalClosure;
export type TerminalRun = RunBody & {
  executionId: string | null; commandId: string; configHash: string; highWater: number;
  drive?: DriveRecord; mode?: string; recoveryOf?: unknown; terminalClosure?: unknown;
};
type WorkBody = { kind: string; currentRunId?: string | null; pendingRunId?: string | null; status: string };
export type CloseRunCommand = Extract<RawAuthorityCommandV1, { verb: "close-run" }>;
export interface CloseRunDeps { store: ControlStore; admissionGate?: AdmissionGate; beforeCommit?: () => void }

function sealedProof(store: ControlStore, run: TerminalRun): { report: TerminalClosure["report"]; stopProof: TerminalClosure["stopProof"] } | null {
  try {
    const settlement = run as unknown as SettlementRun;
    if (!hasObservedUsage(store, settlement as unknown as Parameters<typeof hasObservedUsage>[1]) || (run.usageSettlement !== undefined && !hasValidUsageSettlement(store, settlement))) return null;
    const proof = settlementProof(store, settlement);
    const bytes = JSON.parse(settlementArtifact(store, proof.stopProof.source).toString()) as Record<string, unknown>;
    if (bytes.ownerLeaseReleased !== true || bytes.workerSealed !== true) return null;
    return { report: proof.report, stopProof: proof.stopProof.source };
  } catch { return null; }
}

/** The command that closed the run: `close-run`, or an `accept-attempt` that ended a blocked run itself (spec 2026-12-25 C6). */
function closureReceipt(store: ControlStore, run: TerminalRun, closeCommandId: string): boolean {
  const row = store.db.prepare("SELECT verb, body_json FROM commands WHERE group_id=? AND id=?").get(run.groupId, closeCommandId) as { verb?: string; body_json?: string } | undefined;
  const receipt = row === undefined ? null : (JSON.parse(String(row.body_json)) as { result?: { kind?: unknown; runId?: unknown } }).result;
  return receipt?.runId === run.runId && ((row?.verb === "close-run" && receipt.kind === "run-closed") || (row?.verb === "accept-attempt" && receipt.kind === "attempt-accept-requested"));
}

/** Check stored evidence every time it grants an inactive run authority; a marker by itself grants nothing. */
export function validTerminalClosure(store: ControlStore, run: TerminalRun): boolean {
  try {
    if (run.state !== "settled-failed" || Number(store.db.prepare("SELECT active FROM runs WHERE id=?").get(run.runId)?.active) !== 0
      || !isWebWorkRun(store, run.runId) || run.drive?.outcome === null || (run.drive?.outcome === "succeeded" && !isBoundStoppedRun(run)) || run.drive?.blockedAt !== "C") return false;
    const marker = terminalClosureSchema.parse(run.terminalClosure), proof = sealedProof(store, run);
    return proof !== null && closureReceipt(store, run, marker.closeCommandId)
      && marker.runId === run.runId && marker.generation === run.generation && marker.executionId === run.executionId
      && marker.highWater === run.highWater && marker.outcome === run.drive.outcome && marker.commandId === run.commandId
      && marker.ownerToken === run.ownerToken && settlementSame(marker.report, proof.report) && settlementSame(marker.stopProof, proof.stopProof);
  } catch { return false; }
}

/**
 * Tester #469 (spec 2026-11-24-artifact-integrity-design.md, revision): a view's third closure state. The marker agrees
 * with the run and its close-run receipt, and the proof could not be checked only because evidence behind it is gone from
 * disk: the ids missing. [] for a valid closure and for one invalid for any other reason. Decisions keep
 * validTerminalClosure, which stays false for such a run.
 */
export function terminalClosureEvidenceMissing(store: ControlStore, run: TerminalRun): string[] {
  try {
    const marker = terminalClosureSchema.parse(run.terminalClosure);
    if (marker.runId !== run.runId || marker.generation !== run.generation || marker.executionId !== run.executionId || marker.highWater !== run.highWater
      || marker.commandId !== run.commandId || marker.ownerToken !== run.ownerToken || marker.outcome !== run.drive?.outcome) return [];
    if (!closureReceipt(store, run, marker.closeCommandId)) return [];
    return runEvidenceMissing(store, run as unknown as SettlementRun);
  } catch { return []; }
}

/** Tester #469: a refusal's detail naming the run's missing evidence, or undefined when none of it is missing. */
function missingEvidenceDetail(store: ControlStore, run: TerminalRun): string | undefined {
  const missing = runEvidenceMissing(store, run as unknown as SettlementRun);
  return missing.length === 0 ? undefined : `artifact-data-missing:${missing.join(",")}`;
}

/** What `close-run` checks and does, inside a caller's transaction; `closeCommandId` is the command the closure names as its receipt. */
export function closeTerminalRun(store: ControlStore, run: TerminalRun, closeCommandId: string): void {
  const { groupId, runId } = run;
  if (Number(store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)?.active) !== 1) throw new ControlError("run-closure-not-terminal");
  // Tester #267: a run blocked before ccloop stated an outcome is not closed; recovery-retry resumes it, so the refusal names it.
  if (run.phase === "work" && run.mode === undefined && run.recoveryOf === undefined && resumableBlockedRun(run)) throw new ControlError("run-closure-not-terminal", recoveryRetryCommand(runId));
  // D5 (salvage narrow fix): a run Orca's own bound stopped (outcome succeeded at C) is closed as a failed one is.
  if (run.phase !== "work" || run.mode !== undefined || run.recoveryOf !== undefined || (!isTerminallyFailedRun(run) && !isBoundStoppedRun(run))) throw new ControlError("run-closure-not-terminal");
  const work = readWork(store, groupId, run.workItemId) as unknown as WorkBody;
  if (work.kind !== "task" || work.currentRunId !== runId || work.status !== "running" || work.pendingRunId != null
    || store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, run.workItemId)?.id !== runId) throw new ControlError("run-closure-not-current");
  const request = latestRequestForRun(store, groupId, runId);
  if (request && ADOPTABLE_STATES.includes(request.state)) throw new ControlError("run-closure-request-open", request.requestId);
  if (run.unknown.work || run.unknown.handoff) throw new ControlError("run-closure-evidence", "usage-unknown");
  // Tester #469: an owner statement that cannot be read because its bytes are gone is missing evidence, not a live process.
  if (!workspaceOwnerGone(store, run)) {
    const missing = missingEvidenceDetail(store, run);
    throw missing === undefined ? new ControlError("run-closure-process-live") : new ControlError("run-closure-evidence", missing);
  }
  const proof = sealedProof(store, run);
  if (proof === null) throw new ControlError("run-closure-evidence", missingEvidenceDetail(store, run));
  if (run.executionId === null || run.drive?.outcome === null || run.drive?.outcome === undefined) throw new ControlError("run-closure-evidence");
  run.terminalClosure = terminalClosureSchema.parse({ runId, generation: run.generation, executionId: run.executionId, highWater: run.highWater,
    outcome: run.drive.outcome, commandId: run.commandId, closeCommandId: closeCommandId, ownerToken: run.ownerToken, ...proof, at: store.now() });
  run.state = "settled-failed";
  (run as unknown as { recoverable: boolean }).recoverable = false;
  saveRunBody(store, run, false);
  releaseCommitment(store, groupId, runGroupCommitment(run));
  setAllocationStates(store, groupId, run.workItemId, "terminal");
  work.status = "blocked";
  saveWork(store, groupId, work as never);
  recordActivity(store, { groupId, taskId: run.taskId, runId, kind: "run-blocked", body: { reason: "terminal-accounting-closed" } });
}

/**
 * `close-run` (#169): a person or agent ends a proved terminal failure's accounting. It does not accept the work, does not
 * charge unspent tokens and does not retry; it releases the unused reservation so the task can be retried later or its
 * paused group archived. Anonymous, unknown-usage or unsealed runs refuse by name and stay retryable as before.
 */
export function applyCloseRun(deps: CloseRunDeps, command: CloseRunCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  const release = deps.admissionGate?.enter();
  try {
    return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: context => {
        const groupId = groupCommandTarget(command), runId = command.payload.runId;
        const run = readRunBody(deps.store, runId) as TerminalRun;
        if (run.groupId !== groupId) throw new ControlError("run-not-found");
        if (run.terminalClosure !== undefined) {
          if (!validTerminalClosure(deps.store, run)) throw new ControlError("run-closure-invalid", missingEvidenceDetail(deps.store, run));
          return commandSuccess(context, { kind: "run-closed", runId, taskId: String(run.taskId), alreadyClosed: true });
        }
        closeTerminalRun(deps.store, run, context.rawCommand.commandId);
        deps.beforeCommit?.();
        return commandSuccess(context, { kind: "run-closed", runId, taskId: String(run.taskId), alreadyClosed: false });
      },
    }).body;
  } finally { release?.(); }
}

/**
 * A process may still hold the run's workspace during cleanup, but it must not own the provider attempt. The terminal
 * stop proof is the durable owner statement; a live workspace directory alone is not proof that a provider is running.
 */
function workspaceOwnerGone(store: ControlStore, run: TerminalRun): boolean {
  try {
    const proof = settlementProof(store, run as unknown as SettlementRun);
    const bytes = JSON.parse(settlementArtifact(store, proof.stopProof.source).toString()) as Record<string, unknown>;
    return bytes.ownerLeaseReleased === true && bytes.workerSealed === true;
  } catch { return false; }
}
