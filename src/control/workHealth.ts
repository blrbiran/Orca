import { z } from "zod";
import { idSchema, safeInteger } from "./schema.js";

export const AWAITING_CONFIRM_CODES = ["limited", "delivery-scheme", "defaults-missing", "proposal-not-editable", "already-attempted", "correction-debug", "full-suite-unset"] as const;

const workHealthFields = {
  openGroups: safeInteger,
  blocked: safeInteger,
  stopped: safeInteger,
  refused: safeInteger,
  blockers: safeInteger,
  /** The groups waiting on a person, each once: why, and the command that answers it. Their number is this list's length. */
  needsYou: z.array(z.discriminatedUnion("kind", [
    // A draft whose automatic confirm waits for a person; the command follows from the code (commands/confirmWait.ts).
    z.object({ kind: z.literal("confirm"), groupId: idSchema, reason: z.enum(AWAITING_CONFIRM_CODES) }).strict(),
    z.object({ kind: z.literal("problem"), groupId: idSchema, reason: z.string().min(1), next: z.string().min(1) }).strict(),
  ])),
  dispatchBlocked: z.boolean(),
};
function orderedNeeds({ needsYou }: { needsYou: ReadonlyArray<{ groupId: string }> }): boolean {
  return needsYou.every((need, index) => index === 0 || needsYou[index - 1]!.groupId < need.groupId);
}

export const workHealthV3Schema = z.object({
  schema: z.literal("orca-control-work-health-v3"),
  ...workHealthFields,
  unreadableGroups: safeInteger,
  blockersIncomplete: z.boolean(),
}).strict().refine(orderedNeeds, { path: ["needsYou"], message: "group ids must be sorted and unique" });
export type WorkHealthV3 = z.infer<typeof workHealthV3Schema>;
export type NeedsYouItem = WorkHealthV3["needsYou"][number];

interface HealthGroup {
  groupId: string;
  state?: string;
  archived?: boolean;
  counts?: { blocked?: number };
  stopState?: string | null;
  orchestration?: { refusal?: { persistent?: boolean } | null };
  /** The overview's problem row that set `needsYou` (controlOverview.ts), and the two places a row's answer is derived. */
  needsYou?: boolean;
  needsYouStep?: { kind: string; reason: string };
  groupProblems?: ReadonlyArray<{ code: string; next: readonly string[] }>;
  card?: { firstFailure?: { next?: string } | null };
  awaitingConfirm?: (typeof AWAITING_CONFIRM_CODES)[number];
}

interface HealthSummary { groups?: HealthGroup[]; dispatchBlocked?: boolean }
/** The current-work facts `work-health-v3` carries besides its own completeness fields (one-build spec D4'). */
export type CurrentWorkFacts = Omit<WorkHealthV3, "schema" | "unreadableGroups" | "blockersIncomplete">;

/**
 * Why a group waits on a person and what answers it: the overview's own row for the reason; for the command, the group
 * problem of that code, else -- for a task row -- the card's first failure, else the brief, which explains the rest.
 */
function needOf(group: HealthGroup): NeedsYouItem | null {
  if (group.needsYou !== true) return null;
  const { groupId } = group;
  if (group.awaitingConfirm !== undefined) return { kind: "confirm", groupId, reason: group.awaitingConfirm };
  const step = group.needsYouStep;
  const problem = group.groupProblems?.find((entry) => entry.code === step?.reason);
  const next = problem?.next[0] ?? (step?.kind === "task-attention" ? group.card?.firstFailure?.next : undefined);
  return { kind: "problem", groupId, reason: step?.reason ?? "unreadable", next: next ?? `orca group brief ${groupId}` };
}

export function currentWorkFacts(summary: HealthSummary, blockers: number): CurrentWorkFacts {
  const open = (summary.groups ?? []).filter((group) => group.archived !== true);
  return {
    openGroups: open.length,
    // A finished group's task that ended blocked (a system debug task) is history (groupStatus.ts).
    blocked: open.reduce((sum, group) => sum + (group.state === "done" ? 0 : group.counts?.blocked ?? 0), 0),
    stopped: open.filter((group) => group.stopState !== null && group.stopState !== undefined).length,
    refused: open.filter((group) => group.orchestration?.refusal?.persistent === true).length,
    blockers,
    needsYou: open.flatMap((group) => needOf(group) ?? []).sort((a, b) => (a.groupId < b.groupId ? -1 : 1)),
    dispatchBlocked: summary.dispatchBlocked === true,
  };
}
