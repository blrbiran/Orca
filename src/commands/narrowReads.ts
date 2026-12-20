/**
 * Issue #646: the CLI's bounded panel reads -- every group's id, one group's command revision, one run's group -- each
 * answered from one table row (or one id column) rather than from the full `/summary`, which derives every group (about
 * 1 MB and most of a second at 200 archived groups) to answer one number or one name. One-build spec 2026-12-20 D4':
 * there is no fallback to that source for an older panel; the session read names the build mismatch instead.
 */
import { EntryRejection } from "../entry/envelope.js";

type Read = (path: string) => Promise<unknown>;

/** The refusal code of a read that failed (the panel's answer, or a refusal made here). */
export function readFailureCode(error: unknown): string {
  const e = error as { response?: { body?: { error?: { code?: unknown } } }; code?: unknown };
  const code = e?.response?.body?.error?.code ?? e?.code;
  return typeof code === "string" ? code : "unreadable";
}

/** Tester #497: every group's id (the groups table's id column), for prefix resolution and id scans. */
export async function readGroupIds(read: Read): Promise<string[]> {
  return (await read("group-ids") as { groupIds: string[] }).groupIds;
}

/**
 * Panel id resolution spec 2026-12-19 (#732): the CLI's one way to turn a typed group id -- and, given one, a task id of
 * that group -- into stored ids. The panel resolves them (`GET resolve-ids`); its miss is the kind's 404 and an ambiguous
 * prefix its 409, both thrown as the panel's answer (exit 2).
 */
export async function resolvePanelIds(read: Read, given: { group: string; task?: string }): Promise<{ groupId: string; taskId?: string }> {
  const query = new URLSearchParams(given.task === undefined ? { group: given.group } : { group: given.group, task: given.task });
  const resolved = await read(`resolve-ids?${query}`) as { groupId: string; taskId?: string };
  return given.task === undefined ? { groupId: resolved.groupId } : { groupId: resolved.groupId, taskId: resolved.taskId! };
}

/** resolvePanelIds for a group alone. */
export const resolveGroupId = async (read: Read, given: string): Promise<string> => (await resolvePanelIds(read, { group: given })).groupId;
/** resolvePanelIds for a task of a group already resolved (its exact id is the first lookup the panel makes). */
export const resolveTaskId = async (read: Read, groupId: string, given: string): Promise<string> => (await resolvePanelIds(read, { group: groupId, task: given })).taskId!;

const revisionOf = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) ? value : 0);

/** CLI v2 spec §6.1: the counter the panel checks a group-scoped `expectedRevision` against. A group not yet created is 0. */
export async function readGroupRevision(read: Read, groupId: string): Promise<number> {
  try { return revisionOf((await read(`groups/${encodeURIComponent(groupId)}/revision`) as { commandRevision?: unknown }).commandRevision); }
  catch (error) {
    const code = readFailureCode(error);
    if (code === "group-not-found") return 0;
    throw error;
  }
}

/** Spec §14 R6: the group holding a run, from the run's own row. */
export async function readRunGroup(read: Read, runId: string): Promise<string> {
  try { return (await read(`runs/${encodeURIComponent(runId)}/group`) as { groupId: string }).groupId; }
  catch (error) {
    if (readFailureCode(error) === "run-not-found") throw new EntryRejection("run-not-found", `no group lists run ${JSON.stringify(runId)}`);
    throw error;
  }
}
