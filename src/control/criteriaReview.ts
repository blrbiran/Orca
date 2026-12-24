import type { AdmissionGate } from "./admissionGate.js";
import { applyWebCommand } from "./commandLedger.js";
import { ControlError } from "./errors.js";
import { readOrchestrationSettings } from "./orchestration.js";
import type { ControlStore } from "./store.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";
import { readRepositorySettingsBody, writeRepositorySettingsBody } from "./repositorySettingsRecord.js";

/**
 * Protect-acceptance-criteria spec 2026-10-21 §5 (human: "同意加这个逻辑，但是这个逻辑也要能被关闭"): the switch of the review
 * round that reads a group's test changes before a person does (spec 2026-12-24, testChangeReading.ts).
 */

/** §5: on unless switched off -- the repository's own setting, else the global default, else on. */
export function criteriaReviewEnabled(store: ControlStore, repoId: string): boolean {
  return readRepositorySettingsBody(store, repoId)?.criteriaReview ?? criteriaReviewDefault(store);
}

/** The global default: on unless `orca orchestration set --criteria-review off`. */
export function criteriaReviewDefault(store: ControlStore): boolean {
  return readOrchestrationSettings(store).criteriaReview ?? true;
}

export type SetCriteriaReviewCommand = Extract<RawAuthorityCommandV1, { verb: "set-criteria-review" }>;

/** §5's per-repository switch, under the repository settings body's revision (as set-workspace-mode). */
export function applySetCriteriaReview(
  deps: { store: ControlStore; admissionGate?: AdmissionGate; knownRepository(repoId: string): boolean },
  command: SetCriteriaReviewCommand,
): CommandSuccessV1 | CommandErrorBodyV1 {
  const release = deps.admissionGate?.enter();
  try {
    return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      authorityChanged: false,
      projectionGroupIds: [],
      apply: (context) => {
        const target = context.rawCommand.target;
        if (target.kind !== "repository" || !deps.knownRepository(target.repoId)) throw new ControlError("control-target-not-allowed");
        const { enabled } = context.effectiveCommand.payload as { enabled: boolean };
        const current = readRepositorySettingsBody(deps.store, target.repoId);
        if (current?.criteriaReview === enabled) throw new ControlError("no-op-command");
        writeRepositorySettingsBody(deps.store, target.repoId, { ...(current ?? { workspaceMode: "worktree" }), revision: context.nextCommandRevision, criteriaReview: enabled });
        return { status: 200, body: {
          schema: "orca-command-success-v1", commandId: context.rawCommand.commandId, actorId: context.rawCommand.actorId,
          verb: context.rawCommand.verb, target: context.rawCommand.target, commandRevision: context.nextCommandRevision, projectionSeq: null,
          effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash,
          result: { kind: "criteria-review-set", repoId: target.repoId, enabled },
        } };
      },
    }).body;
  } finally { release?.(); }
}
