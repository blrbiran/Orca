import { recordActivity } from "./activity.js";
import { terminalKindOf } from "./archivedMark.js";
import { updateRevision } from "./commandLedger.js";
import { clearPendingDispatchWakes } from "./archiveGroup.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { ORCHESTRATION_ACTOR } from "./orchestration.js";
import { readSystemDebugMark } from "./systemDebugMark.js";
import type { ControlStore } from "./store.js";

export const JUDGE_RETIRED = "judge-retired";

/**
 * Spec 2026-12-24 (one reader for every group): Orca opens no criteria-review judge any more, and nothing reads the verdict
 * of one an earlier version left open. Each is archived, whatever its status, once no run of it is active; its records stay.
 * Inside the caller's transaction. Answers the groups it archived.
 */
export function retireCriteriaJudges(store: ControlStore): string[] {
  const retired: string[] = [];
  for (const row of store.db.prepare(`SELECT id, revision, body FROM groups WHERE id GLOB 'sysdebug-criteria-review-*'
    AND NOT EXISTS (SELECT 1 FROM runs WHERE runs.group_id=groups.id AND runs.active=1) ORDER BY rowid`).all()) {
    const groupId = String(row.id);
    let body: Record<string, unknown>, mark: ReturnType<typeof readSystemDebugMark>;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; mark = readSystemDebugMark(body); } catch { continue; } // its own reads name it
    if (mark?.source.kind !== "criteria-review" || body.status === "done" || terminalKindOf(body) !== null) continue;
    // The archive mark is strict: the reason lives beside it, in the passthrough body.
    const note = { parentGroupId: mark.source.groupId, reason: JUDGE_RETIRED };
    writeGroupBodyInTransaction(store, groupId, JSON.stringify({ ...body, archived: { at: store.now(), actor: ORCHESTRATION_ACTOR }, derivedArchive: note }));
    clearPendingDispatchWakes(store, groupId);
    recordActivity(store, { groupId, kind: "archived", body: note });
    updateRevision(store, groupId, Number(row.revision) + 1);
    retired.push(groupId);
  }
  return retired;
}
