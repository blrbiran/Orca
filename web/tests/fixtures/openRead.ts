/**
 * #646e spec §3 (the Web's open-only tick): the two reads the Web now polls instead of `/api/control/summary`, answered
 * from a criterion's own `/summary` fixture as the server would answer them at that state. Every `/open-groups` answer is
 * a reset (generation 0) -- a valid server answer at any cursor -- so a criterion written against complete summaries sees
 * the same open groups each tick; terminal (archived or closed) groups leave the open set and are counted by
 * `terminalCounts`, and `/group-history` lists them in one page.
 */
import { taskHistoryCardSchema, type TaskHistoryV1 } from "../../../src/contracts/taskHistoryProtocol.js";
import type { ControlSummaryV1, GroupHistoryV1, OpenGroupsV1, TerminalCountV1 } from "../../src/controlTypes.js";

export const isOpenRead = (url: string): boolean => url.startsWith("/api/control/open-groups") || url.startsWith("/api/control/group-history") || url.startsWith("/api/control/task-history");

export function terminalCountsOf(groups: ControlSummaryV1["groups"]): TerminalCountV1[] {
  const counts = new Map<string, TerminalCountV1>();
  for (const group of groups) {
    if (group.archived !== true) continue;
    const kind = group.archiveKind === "closed" ? "closed" : "archived", requirement = group.requirement !== undefined;
    const key = JSON.stringify([group.repoId, kind, requirement]);
    const row = counts.get(key) ?? { repoId: group.repoId, kind, requirement, n: 0 };
    counts.set(key, { ...row, n: row.n + 1 });
  }
  return [...counts.values()];
}

export function openReadAnswer(url: string, summary: ControlSummaryV1): OpenGroupsV1 | GroupHistoryV1 | TaskHistoryV1 {
  if (url.startsWith("/api/control/task-history")) {
    const query = new URL(url, "http://panel").searchParams;
    const kind = query.get("kind"), repoId = query.get("repoId"), ids = query.get("ids")?.split(",");
    if (kind !== "archived" && kind !== "closed") throw new Error("fixture received invalid task history kind");
    const cards = summary.groups.filter(group => group.archived === true && (group.archiveKind ?? "archived") === kind
      && (repoId === null || group.repoId === repoId) && (ids === undefined || ids.includes(group.groupId))).map(group => taskHistoryCardSchema.parse({
      groupId: group.groupId, kind, repoId: group.repoId, goal: group.goal ?? group.groupId, branch: group.branch ?? group.groupId,
      storedState: group.storedState ?? group.state, title: group.requirement?.title, completion: group.completion,
      updatedAt: group.updatedAt ?? null, stopMode: group.stopMode, stopState: group.stopState, needsYou: false, recoveryBlockerCount: group.recoveryBlockerCount,
    }));
    return { schema: "orca-control-task-history-v1", epoch: summary.epoch, generation: 0, changeSeq: summary.changeSeq, kind, repoId,
      resetRequired: false, nextCursor: null, unreadable: [], cards };
  }
  if (url.startsWith("/api/control/group-history")) {
    const repoId = new URL(url, "http://panel").searchParams.get("repoId");
    return { schema: "orca-control-group-history-v1", epoch: summary.epoch, changeSeq: summary.changeSeq, resetRequired: false,
      groups: summary.groups.filter((group) => group.archived === true && (repoId === null || group.repoId === repoId)), unreadable: [], nextCursor: null };
  }
  const query = new URL(url, "http://panel").searchParams;
  const since = query.has("sinceChangeSeq") ? { changeSeq: Number(query.get("sinceChangeSeq")), generation: query.has("generation") ? Number(query.get("generation")) : null } : null;
  const { schema: _schema, ...rest } = summary;
  return { ...rest, schema: "orca-control-open-groups-v1", resetRequired: true, groups: summary.groups.filter((group) => group.archived !== true),
    removedGroupIds: [], generation: 0, since, terminalCounts: terminalCountsOf(summary.groups) };
}
