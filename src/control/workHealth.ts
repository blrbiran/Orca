import { z } from "zod";
import { idSchema, safeInteger } from "./schema.js";

export const AWAITING_CONFIRM_CODES = ["limited", "delivery-scheme", "defaults-missing", "proposal-not-editable", "already-attempted", "correction-debug", "full-suite-unset"] as const;

export const workHealthSchema = z.object({
  schema: z.literal("orca-control-work-health-v1"),
  totalGroups: safeInteger,
  openGroups: safeInteger,
  blocked: safeInteger,
  stopped: safeInteger,
  refused: safeInteger,
  blockers: safeInteger,
  needsYou: safeInteger,
  dispatchBlocked: z.boolean(),
  confirming: z.array(z.object({ groupId: idSchema, reason: z.enum(AWAITING_CONFIRM_CODES) }).strict()),
}).strict().refine(({ confirming }) => confirming.every((wait, index) => index === 0 || confirming[index - 1]!.groupId < wait.groupId), {
  path: ["confirming"], message: "group ids must be sorted and unique",
});

interface HealthGroup {
  groupId?: string;
  archived?: boolean;
  counts?: { blocked?: number };
  stopState?: string | null;
  orchestration?: { refusal?: { persistent?: boolean } | null };
  groupProblem?: unknown;
  needsYou?: boolean;
  awaitingConfirm?: string;
}

export interface HealthSummary { groups?: HealthGroup[]; dispatchBlocked?: boolean }
export interface HealthRecovery { blockers?: Array<{ groupId?: string | null }> }
export type WorkHealthFacts = Omit<z.infer<typeof workHealthSchema>, "schema" | "confirming"> & {
  confirming: Array<{ groupId?: string; reason: string }>;
};

/** Fold the decorated legacy summary and validated recovery view in summary order. */
export function workHealthFacts(summary: HealthSummary, recovery: HealthRecovery): WorkHealthFacts {
  const groups = summary.groups ?? [];
  const archived = new Set(groups.filter((group) => group.archived === true && group.groupId !== undefined).map((group) => group.groupId));
  const open = groups.filter((group) => group.archived !== true);
  return {
    totalGroups: groups.length,
    openGroups: open.length,
    blocked: open.reduce((sum, group) => sum + (group.counts?.blocked ?? 0), 0),
    stopped: open.filter((group) => group.stopState !== null && group.stopState !== undefined).length,
    refused: open.filter((group) => group.orchestration?.refusal?.persistent === true).length,
    // A blocker for a group the summary could not list still needs attention.
    blockers: (recovery.blockers ?? []).filter(({ groupId }) => groupId == null || !archived.has(groupId)).length,
    // #359: a group-level problem stands in only when the overview could not supply its needs-you flag.
    needsYou: open.filter((group) => group.needsYou ?? (group.groupProblem !== undefined && group.groupProblem !== null)).length,
    dispatchBlocked: summary.dispatchBlocked === true,
    confirming: open.flatMap((group) => group.awaitingConfirm === undefined ? [] : [{ groupId: group.groupId, reason: group.awaitingConfirm }]),
  };
}
