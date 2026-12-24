import { commandAttributionFor } from "./commandClient.js";
import { applyWebCommand } from "./commandLedger.js";
import { ControlError } from "./errors.js";
import { ratifyFlag } from "./flaggedDecisions.js";
import type { ControlStore } from "./store.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

/** Kanban spec 2026-10-20 §9a: a person ratifies a landed decision Orca flagged. Only the flag changes; the line stays. */
export type RatifyFlaggedDecisionCommand = Extract<RawAuthorityCommandV1, { verb: "ratify-flagged-decision" }>;

export function applyRatifyFlaggedDecision(deps: { store: ControlStore }, command: RatifyFlaggedDecisionCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
    rawCommand: command,
    expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const groupId = command.target.groupId;
      const { decisionId, note } = command.payload;
      if (!deps.store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(groupId)) throw new ControlError("group-not-found");
      const { by, via } = commandAttributionFor(context.rawCommand.commandId, context.rawCommand.actorId);
      ratifyFlag(deps.store, groupId, decisionId, { actorId: by, via, commandId: context.rawCommand.commandId, at: new Date(deps.store.now()).toISOString(), ...(note === undefined ? {} : { note }) });
      return { status: 200, body: {
        schema: "orca-command-success-v1", commandId: context.rawCommand.commandId, actorId: context.rawCommand.actorId,
        verb: context.rawCommand.verb, target: context.rawCommand.target, commandRevision: context.nextCommandRevision, projectionSeq: context.nextProjectionSeq,
        effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash,
        result: { kind: "flagged-decision-ratified", decisionId },
      } };
    },
  }).body;
}
