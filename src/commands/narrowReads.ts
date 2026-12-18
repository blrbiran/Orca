/**
 * Issue #646: the CLI's bounded panel reads -- every group's id, one group's command revision, one run's group -- each
 * answered from one table row (or one id column) rather than from the full `/summary`, which derives every group (about
 * 1 MB and most of a second at 200 archived groups) to answer one number or one name. A panel older than a route answers
 * `route-not-found`; only then is the old, unbounded source read, so the compatibility cost stays on old panels.
 */
import { EntryRejection } from "../entry/envelope.js";

type Read = (path: string) => Promise<unknown>;

/** The refusal code of a read that failed (the panel's answer, or a refusal made here). */
export function readFailureCode(error: unknown): string {
  const e = error as { response?: { body?: { error?: { code?: unknown } } }; code?: unknown };
  const code = e?.response?.body?.error?.code ?? e?.code;
  return typeof code === "string" ? code : "unreadable";
}

const summaryGroups = async (read: Read) => (await read("summary") as { groups: Array<{ groupId: string; commandRevision?: number }> }).groups;

/** Tester #497: every group's id (the groups table's id column), for prefix resolution and id scans. */
export async function readGroupIds(read: Read): Promise<string[]> {
  try { return (await read("group-ids") as { groupIds: string[] }).groupIds; }
  catch (error) {
    if (readFailureCode(error) !== "route-not-found") throw error;
    return (await summaryGroups(read)).map((group) => group.groupId);
  }
}

const revisionOf = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) ? value : 0);

/** CLI v2 spec §6.1: the counter the panel checks a group-scoped `expectedRevision` against. A group not yet created is 0. */
export async function readGroupRevision(read: Read, groupId: string): Promise<number> {
  try { return revisionOf((await read(`groups/${encodeURIComponent(groupId)}/revision`) as { commandRevision?: unknown }).commandRevision); }
  catch (error) {
    const code = readFailureCode(error);
    if (code === "group-not-found") return 0;
    if (code !== "route-not-found") throw error;
    return revisionOf((await summaryGroups(read)).find((group) => group.groupId === groupId)?.commandRevision);
  }
}

/**
 * Spec §14 R6: the group holding a run, from the run's own row. An older panel has no such route: the recovery list's
 * blocked runs and calls (a requirement group's call has no ordinary group view), then each group's view, in id order.
 */
export async function readRunGroup(read: Read, runId: string): Promise<string> {
  try { return (await read(`runs/${encodeURIComponent(runId)}/group`) as { groupId: string }).groupId; }
  catch (error) {
    const code = readFailureCode(error);
    if (code === "run-not-found") throw new EntryRejection("run-not-found", `no group lists run ${JSON.stringify(runId)}`);
    if (code !== "route-not-found") throw error;
  }
  const recovery = await read("recovery") as { blockers?: Array<{ groupId: string; runId: string | null }>; blockedCalls?: Array<{ groupId: string; runId: string }> };
  const blocked = [...(recovery.blockers ?? []), ...(recovery.blockedCalls ?? [])].find((row) => row.runId === runId);
  if (blocked !== undefined) return blocked.groupId;
  for (const groupId of await readGroupIds(read)) {
    let view: { runs?: Array<{ runId: string }> };
    try { view = await read(`groups/${encodeURIComponent(groupId)}`) as typeof view; } catch { continue; }
    if ((view.runs ?? []).some((run) => run.runId === runId)) return groupId;
  }
  throw new EntryRejection("run-not-found", `no group lists run ${JSON.stringify(runId)}`);
}
