import { z } from "zod";
import { idSchema, safeInteger } from "./schema.js";

export const AWAITING_CONFIRM_CODES = ["limited", "delivery-scheme", "defaults-missing", "proposal-not-editable", "already-attempted", "correction-debug", "full-suite-unset"] as const;

const workHealthFields = {
  openGroups: safeInteger,
  blocked: safeInteger,
  stopped: safeInteger,
  refused: safeInteger,
  blockers: safeInteger,
  needsYou: safeInteger,
  dispatchBlocked: z.boolean(),
  confirming: z.array(z.object({ groupId: idSchema, reason: z.enum(AWAITING_CONFIRM_CODES) }).strict()),
};
function orderedConfirmations({ confirming }: { confirming: ReadonlyArray<{ groupId: string }> }): boolean {
  return confirming.every((wait, index) => index === 0 || confirming[index - 1]!.groupId < wait.groupId);
}
const confirmationOrder = { path: ["confirming"], message: "group ids must be sorted and unique" };

export const workHealthV2Schema = z.object({
  schema: z.literal("orca-control-work-health-v2"),
  ...workHealthFields,
  unreadableGroups: safeInteger,
  blockersIncomplete: z.boolean(),
}).strict().refine(orderedConfirmations, confirmationOrder);
export type WorkHealthV2 = z.infer<typeof workHealthV2Schema>;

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

interface HealthSummary { groups?: HealthGroup[]; dispatchBlocked?: boolean }
/** The current-work facts `work-health-v2` carries besides its own completeness fields (one-build spec D4'). */
export type CurrentWorkFacts = Omit<WorkHealthV2, "schema" | "confirming" | "unreadableGroups" | "blockersIncomplete"> & {
  confirming: Array<{ groupId?: string; reason: string }>;
};

export function currentWorkFacts(summary: HealthSummary, blockers: number): CurrentWorkFacts {
  const open = (summary.groups ?? []).filter((group) => group.archived !== true);
  return {
    openGroups: open.length,
    blocked: open.reduce((sum, group) => sum + (group.counts?.blocked ?? 0), 0),
    stopped: open.filter((group) => group.stopState !== null && group.stopState !== undefined).length,
    refused: open.filter((group) => group.orchestration?.refusal?.persistent === true).length,
    blockers,
    // #359: a group-level problem stands in only when the overview could not supply its needs-you flag.
    needsYou: open.filter((group) => group.needsYou ?? (group.groupProblem !== undefined && group.groupProblem !== null)).length,
    dispatchBlocked: summary.dispatchBlocked === true,
    confirming: open.flatMap((group) => group.awaitingConfirm === undefined ? [] : [{ groupId: group.groupId, reason: group.awaitingConfirm }]),
  };
}
