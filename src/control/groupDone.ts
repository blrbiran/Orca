import { doneCandidateSql } from "./migrations.js";
import { unmarkedFilter } from "./groupMembershipProjection.js";
import { recordActivity } from "./activity.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { isGroupArchived } from "./archivedMark.js";
import { prerequisiteDone } from "./groupEdges.js";
import { historySatisfied } from "./historyAcceptance.js";
import { criteriaJudgeSettlement, readSystemDebugMark } from "./systemDebugMark.js";
import type { ControlStore } from "./store.js";

/**
 * Review-exit spec 2026-11-05 §3.1 (D1, human ruling 「组里所有任务都完成并落地后，组自动变成 `done`，不再占槽位」): a pass by
 * code (Rule 5), run every driver round after the integration, landing and placement passes. A non-archived Web group (it
 * has a plan) in `review` or `running`, with no active run of any phase and no stop intent, becomes `done` when
 * - its work is delivered: `prerequisiteDone` (groupEdges.ts) -- every task done, plus by delivery: local integrated with
 *   nothing pending, a dir group's placement caught up, a multi group's landing `landed`; or
 * - it is a system verdict group (controller decision, spec §3.1): a criteria-review judge, a model review or a ladder group whose verdict is
 *   recorded (`systemDebug.settled`, written by the settle pass, webService.ts). A judge's justified verdict is a
 *   D14-blocked task (protect-acceptance-criteria spec §5: "settled by its run"), which never meets the first rule.
 * Tester follow-up E §5 (#241) overrides D1: `delivered` also needs the group accepted on its final tip (prerequisiteDone
 * reads groupAcceptance.ts's record: passed, not-needed, not-run or waived); a failed or not-yet-run acceptance keeps it
 * out of done.
 * A `ready` group is moved only by a recorded verdict (tester #476: groups settled before the #467 settle-time move).
 * A `blocked` group is never touched (Final review I1: the block is its brake). The status change and its activity row are
 * one savepoint per group, so one group's failure is its own. Answers the groups it moved.
 */
export function markGroupsDone(store: ControlStore): string[] {
  const moved: string[] = [];
  // #644: keep the status partial index even without the membership read. A verified membership read also excludes
  // retained terminal groups that kept an unfinished stored status (#674); the body check remains authoritative.
  const unmarked = unmarkedFilter(store, "groups");
  for (const row of store.db.prepare(`SELECT id, body FROM groups INDEXED BY groups_done_candidates WHERE ${doneCandidateSql}${unmarked.sql} ORDER BY rowid`).all(...unmarked.params)) {
    const groupId = String(row.id);
    let body: Record<string, unknown>;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; } catch { continue; } // its own reads name it
    if (body.planHash === undefined) continue;
    // Tester #476: a ladder or judge settled before #467 (bae697fa) kept `ready`, and a settle never replays; a recorded
    // verdict closes it from `ready` too. A `ready` group without one is work not yet started and is not touched.
    const settled = systemCompletion(body);
    if (body.status !== "review" && body.status !== "running" && !(body.status === "ready" && settled !== null)) continue;
    let open = true;
    store.db.exec("SAVEPOINT group_done");
    try {
      if (isGroupArchived(store, groupId)) continue;
      // A system verdict never substitutes for a literal target-parent history proof.
      if (!historySatisfied(store, groupId)) continue;
      if (store.db.prepare("SELECT 1 FROM stop_intents WHERE group_id=?").get(groupId) !== undefined) continue;
      // A blocked run keeps its active row for a retry nobody will make once the system group's end is recorded.
      if (store.db.prepare(`SELECT 1 FROM runs WHERE group_id=? AND active=1${settled === null ? "" : " AND COALESCE(json_extract(body,'$.state'),'')<>'blocked'"}`).get(groupId) !== undefined) continue;
      const cause = settled ?? (prerequisiteDone(store, groupId) ? "delivered" : null);
      if (cause === null) continue;
      writeGroupBodyInTransaction(store, groupId, JSON.stringify({ ...body, status: "done" }));
      recordActivity(store, { groupId, kind: "group-done", body: { from: body.status, cause } });
      moved.push(groupId);
    } catch (error) {
      open = false;
      try { store.db.exec("ROLLBACK TO group_done"); store.db.exec("RELEASE group_done"); } catch { throw error; }
      process.stderr.write(`orca-driver: group ${groupId}: done pass: ${error instanceof Error ? error.message : String(error)}\n`);
    } finally {
      if (open) store.db.exec("RELEASE group_done");
    }
  }
  return moved;
}

function systemCompletion(body: Record<string, unknown>): "verdict" | "system-settled" | null {
  const mark = body.systemDebug as { source?: { kind?: unknown }; settled?: unknown } | undefined;
  if (mark === undefined || mark === null || typeof mark !== "object") return null;
  if (mark.source?.kind === "ladder") return typeof mark.settled === "object" && mark.settled !== null ? "verdict" : null;
  // #760, live run 2026-12-25: a review that ended without its findings (its budget spent, its run failed) lands nothing, so
  // only this closes it; left open it stayed in "needs you" for an answer nothing waits on. The check's record has the end.
  if (mark.source?.kind === "model-review") {
    const settled = mark.settled as { state?: unknown } | null | undefined;
    return settled == null ? null : settled.state === "completed" ? "verdict" : "system-settled";
  }
  if (mark.source?.kind !== "criteria-review") return null;
  try {
    const result = criteriaJudgeSettlement(readSystemDebugMark(body));
    return result === "verdict" ? "verdict" : result === "no-verdict" ? "system-settled" : null;
  } catch { return null; } // This group's read side reports the malformed mark.
}
