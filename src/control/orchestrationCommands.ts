import { isDeepStrictEqual } from "node:util";
import type { AdmissionGate } from "./admissionGate.js";
import { applyWebCommand } from "./commandLedger.js";
import { ControlError } from "./errors.js";
import { readOrchestrationSettings, writeOrchestrationSettings, type OrchestrationSettings } from "./orchestration.js";
import type { ControlStore } from "./store.js";
import type { CommandErrorBodyV1, CommandSuccessV1, RawAuthorityCommandV1 } from "./webProtocol.js";

export type SetOrchestrationSettingsCommand = Extract<RawAuthorityCommandV1, { verb: "set-orchestration-settings" }>;

type Payload = SetOrchestrationSettingsCommand["payload"];
const unique = (values: readonly string[]): string[] => [...new Set(values)];

/**
 * The stored form of each setting (#787): a value that means "nothing set" -- null, no waiting installation, no reclaim
 * age and no hold -- is stored as absent, so a setting never set and one that was cleared hold the same bytes and
 * `orchestration show` names both under `unset`. An empty `failoverOrder` is a value: it turns failover off.
 */
function settled(settings: OrchestrationSettings): OrchestrationSettings {
  const { agentTopUpCap, quotaWait, orphanReclaim, ...rest } = settings;
  const reclaim = { ...(orphanReclaim?.ttlDays === undefined ? {} : { ttlDays: orphanReclaim.ttlDays }), ...((orphanReclaim?.hold ?? []).length === 0 ? {} : { hold: orphanReclaim!.hold }) };
  return { ...rest, ...(agentTopUpCap == null ? {} : { agentTopUpCap }), ...((quotaWait ?? []).length === 0 ? {} : { quotaWait }), ...(Object.keys(reclaim).length === 0 ? {} : { orphanReclaim: reclaim }) };
}

/** What a payload changes. A field it does not carry keeps the stored value; the check and flow settings are not this verb's. */
function changesOf(payload: Payload, current: OrchestrationSettings): Partial<OrchestrationSettings> {
  const { quotaWait, failoverOrder, orphanReclaimTtl, orphanHoldAdd, orphanHoldRemove, ...plain } = payload;
  const removed = new Set(orphanHoldRemove ?? []);
  return {
    ...Object.fromEntries(Object.entries(plain).filter(([, value]) => value !== undefined)),
    // Sorted, so equal sets compare equal; the failover order is kept as given, because its order is the meaning.
    ...(quotaWait === undefined ? {} : { quotaWait: unique(quotaWait).sort() }),
    ...(failoverOrder === undefined ? {} : { failoverOrder: unique(failoverOrder) }),
    orphanReclaim: {
      ttlDays: orphanReclaimTtl ?? current.orphanReclaim?.ttlDays,
      hold: unique([...(current.orphanReclaim?.hold ?? []), ...(orphanHoldAdd ?? [])]).filter((id) => !removed.has(id)).sort(),
    },
  };
}

/**
 * Kanban spec 2026-10-20 §3.2: the running-group cap, under the orchestration scope's own revision. It moves no group
 * revision and no projection (as the spend settings, spendCommands.ts); the command ledger records who set it.
 */
export function applySetOrchestrationSettings(deps: { store: ControlStore; admissionGate?: AdmissionGate }, command: SetOrchestrationSettingsCommand): CommandSuccessV1 | CommandErrorBodyV1 {
  const release = deps.admissionGate?.enter();
  try {
    return applyWebCommand<CommandSuccessV1 | CommandErrorBodyV1>(deps.store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      authorityChanged: false,
      projectionGroupIds: [],
      apply: (context) => {
        const raw = context.rawCommand as SetOrchestrationSettingsCommand;
        if (raw.target.kind !== "orchestration") throw new ControlError("control-target-not-allowed");
        const current = settled(readOrchestrationSettings(deps.store));
        const next = settled({ ...current, ...changesOf(raw.payload, current) });
        if (isDeepStrictEqual(next, current)) throw new ControlError("no-op-command");
        writeOrchestrationSettings(deps.store, next, context.nextCommandRevision);
        return { status: 200, body: {
          schema: "orca-command-success-v1", commandId: raw.commandId, actorId: raw.actorId,
          verb: raw.verb, target: raw.target, commandRevision: context.nextCommandRevision, projectionSeq: null,
          effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash,
          result: { kind: "orchestration-settings-set", maxRunningGroups: next.maxRunningGroups, revision: context.nextCommandRevision },
        } };
      },
    }).body;
  } finally { release?.(); }
}
