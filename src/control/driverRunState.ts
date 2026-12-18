import { lowerAbandonedCeiling } from "./abandonRun.js";
import { groupRepoId } from "./dirGroup.js";
import { readDriverRun, saveDriverRun, write, type DriverRun, type ExecutionDriverDeps } from "./driverCore.js";
import type { DriveRecord } from "./driveRecord.js";
import { ControlError } from "./errors.js";
import type { ExecutionStatus, StartEnvelope } from "./executionPort.js";
import { readCanonicalRecord } from "./snapshot.js";
import type { ControlStore } from "./store.js";
import { sourceDirOf, workspacePathOf, type WorkspaceRoots } from "./workspace.js";
import type { WorkspaceMode } from "./repositorySettingsRecord.js";

/** spec §2.2 B': consecutive unknown inspections before the run is blocked. A controller choice (spec §9). */
export const INSPECT_UNKNOWN_LIMIT = 10;

export function readStartEnvelope(store: ControlStore, run: DriverRun): StartEnvelope {
  if (run.drive?.envelopeHash == null) throw new ControlError("recovery-blocked", `envelope-missing:${run.runId}`);
  return JSON.parse(readCanonicalRecord(store, run.drive.envelopeHash)) as StartEnvelope;
}

export function newDrive(roots: WorkspaceRoots, runId: string, workspaceMode: WorkspaceMode, workspace: boolean): DriveRecord {
  return {
    workspaceMode, sourceDir: sourceDirOf(roots, runId), workspacePath: workspace ? workspacePathOf(roots, runId) : null, targetRepo: null,
    prepared: false, base: null, envelopeHash: null, inspectUnknown: 0, outcome: null, attemptSha: null, landedCommit: null, noChange: null,
    landingPlan: null, landedDirs: null,
    reconcile: null, blockedAt: null, blockedReason: null, cleanedUp: false, cleanupError: null, publishError: null, skills: null,
    stagedPending: [], ledgerCommit: null, debugRepro: null, stagedDebugClosing: null, stagedCriteriaFlag: null, criteriaBase: null,
  };
}

/** §7.2: the target a v2 snapshot is verified in; v1 snapshots never ask. */
export function runRepository(deps: ExecutionDriverDeps, run: DriverRun): () => string {
  return () => run.drive?.targetRepo ?? deps.resolveRepository(groupRepoId(deps.store, run.groupId));
}

/** spec §2.2 B and B': one place turns a port answer into a run state. Answers whether the state changed. */
export function persistStatus(deps: ExecutionDriverDeps, runId: string, status: ExecutionStatus, step: "B" | "B'"): boolean {
  const { store } = deps;
  return write(deps, () => {
    const run = readDriverRun(store, runId);
    const was = run.state;
    const drive = run.drive!;
    const block = (reason: string, patch: Partial<DriveRecord> = {}): boolean => {
      run.state = "blocked";
      run.drive = { ...drive, ...patch, blockedAt: step, blockedReason: reason };
      saveDriverRun(store, run);
      return true;
    };
    if (status.kind === "accepted" || status.kind === "stopped") {
      // Controller ruling P5 (2026-09-25): the two branches converge on the same reset, merged here
      // rather than duplicated.
      if (status.kind === "accepted") {
        if (status.configHash !== run.configHash) return block("config-hash-mismatch");
        run.executionId = status.executionId;
      } else {
        // Deviation D4: ccloop answers `stopped` for an execution that ran to its end with a proved stop;
        // what is left is to collect it.
        if (status.proof.generation !== run.generation) return block("stop-proof-generation");
        run.executionId = status.proof.executionId;
      }
      run.state = "accepted";
      run.drive = { ...drive, inspectUnknown: 0 };
    } else if (status.kind === "absent") {
      run.state = "start-pending";
      run.drive = { ...drive, inspectUnknown: 0 };
    } else if (step === "B") {
      run.state = "unknown";
    } else {
      const inspectUnknown = drive.inspectUnknown + 1;
      if (inspectUnknown >= INSPECT_UNKNOWN_LIMIT) return block("inspect-unknown", { inspectUnknown });
      run.drive = { ...drive, inspectUnknown };
      saveDriverRun(store, run);
      return false;
    }
    saveDriverRun(store, run);
    // Correction 3 (review 2026-11-18, finding 2): a run abandoned while it was not started that ccloop accepted after all.
    if (run.state === "accepted" && was !== "accepted") lowerAbandonedCeiling(store, runId);
    return true;
  });
}

/** How a blocked run's reason records a later error: the reason it was blocked for, then only the newest error. */
export const LATER_ERROR = " | then: ";
export function laterError(reason: string | null, error: string): string {
  const original = reason === null ? "" : reason.split(LATER_ERROR)[0]!;
  return original === "" ? error : `${original}${LATER_ERROR}${error}`;
}
