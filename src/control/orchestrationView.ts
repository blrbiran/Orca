import { criteriaReviewDefault } from "./criteriaReview.js";
import { orchestrationRevision, readOrchestrationSettings, slotUse } from "./orchestration.js";
import { orphanSettingsOf } from "./orphanGc.js";
import { recordPruneEnabled } from "./recordPrune.js";
import type { ControlStore } from "./store.js";
import { criteriaReviewTokenBudget } from "./systemDebug.js";
import { readAgentTopUpCap } from "./workTopUp.js";
import type { OrchestrationViewV1 } from "./webProtocol.js";

const SETTABLE = ["criteriaReview", "criteriaReviewTokens", "quotaWait", "failoverOrder", "agentTopUpCap", "recordPrune", "membershipIndex", "orphanReclaimDays"] as const;

/**
 * GET /api/control/orchestration (kanban spec 2026-10-20 §3.2; tester #772): what `orca orchestration set` can change, as
 * it applies now. Each value comes from the reader its consumer uses, so the view cannot state another default; `unset`
 * names the ones with no stored value, never set or cleared again (orchestrationCommands.ts `settled`). The hold list is a count: this read is open to every member, and a held group may belong
 * to a project they do not see.
 */
export function orchestrationView(store: ControlStore): OrchestrationViewV1 {
  const { running, cap } = slotUse(store);
  const stored = readOrchestrationSettings(store);
  const orphan = orphanSettingsOf(store.db);
  const stands: Record<string, unknown> = { ...stored, orphanReclaimDays: stored.orphanReclaim?.ttlDays };
  return {
    schema: "orca-orchestration-v1", revision: orchestrationRevision(store), maxRunningGroups: cap, runningGroups: running,
    settings: {
      criteriaReview: criteriaReviewDefault(store),
      criteriaReviewTokens: criteriaReviewTokenBudget(store),
      quotaWait: stored.quotaWait ?? [],
      // null: the agents table's order.
      failoverOrder: stored.failoverOrder ?? null,
      // null: agents may not top up.
      agentTopUpCap: readAgentTopUpCap(store),
      recordPrune: recordPruneEnabled(store),
      membershipIndex: stored.membershipIndex !== false,
      orphanReclaimDays: orphan.ttlDays,
      orphanHolds: orphan.hold.size,
    },
    unset: SETTABLE.filter((name) => stands[name] == null),
  };
}
