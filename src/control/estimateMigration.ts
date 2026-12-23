// A leaf: every `orca` start loads service/release.ts, which asks this rule, and must not load the migrations with it.
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "./errors.js";
import { amountSchema } from "./schema.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D3 (review S1, S2, M5): what keeps a store from migrating
 * 28 -> 29, read-only. An estimate run still active (its spend is booked only when the driver collects it) or an estimates
 * row still running or start-unknown; and a queued estimate whose grant cannot be returned to its group's reserve (the
 * group, its proposal or the proposal's reserve row is missing, or the row's grant does not parse). Empty for a store with
 * no estimates table. The one rule: the open's pre-snapshot probe (store.ts), `orca release use`'s preflight
 * (service/release.ts) and the migration itself (migrate28To29) all ask this.
 */
export interface EstimateMigrationBlocker { groupId: string; runId: string | null; reason: string }
export function estimateMigrationBlockers(db: DatabaseSync): EstimateMigrationBlocker[] {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='estimates'").get() === undefined) return [];
  const blockers: EstimateMigrationBlocker[] = [];
  const runGroups = new Set<string>();
  for (const row of db.prepare(`SELECT group_id, id, CASE WHEN json_valid(body) THEN json_extract(body,'$.drive.blockedReason') END AS blocked
    FROM runs WHERE active=1 AND json_valid(body) AND json_extract(body,'$.phase')='estimate' ORDER BY group_id, id`).all()) {
    runGroups.add(String(row.group_id));
    blockers.push({ groupId: String(row.group_id), runId: String(row.id), reason: typeof row.blocked === "string" && row.blocked.length > 0 ? `blocked: ${row.blocked}` : "active" });
  }
  for (const row of db.prepare("SELECT group_id, id, state FROM estimates WHERE state IN ('running','start-unknown') ORDER BY group_id, id").all()) {
    // Its run, when it has one, is already named above.
    if (!runGroups.has(String(row.group_id))) blockers.push({ groupId: String(row.group_id), runId: null, reason: `estimate ${String(row.id)} ${String(row.state)}` });
  }
  for (const row of db.prepare(`SELECT e.group_id, e.id, e.body, g.body AS group_body, p.body AS proposal_body FROM estimates e
    LEFT JOIN groups g ON g.id=e.group_id LEFT JOIN budget_proposals p ON p.group_id=e.group_id WHERE e.state='queued' ORDER BY e.group_id, e.estimate_version`).all()) {
    const groupId = String(row.group_id), queued = `queued estimate ${String(row.id)}`;
    const parse = (text: unknown): unknown => { try { return JSON.parse(String(text)); } catch { return undefined; } };
    const grant = amountSchema.safeParse((parse(row.body) as { grant?: unknown } | undefined)?.grant);
    const proposal = row.proposal_body === null ? null : parse(row.proposal_body) as { allocations?: unknown } | undefined;
    const reason = !grant.success ? "its grant does not parse"
      : row.group_body === null || parse(row.group_body) === undefined ? "its group is missing or unreadable"
      : proposal === null ? "its group has no budget proposal"
      : proposal === undefined || !Array.isArray(proposal.allocations) ? "its group's budget proposal is unreadable"
      : !proposal.allocations.some((a: { ownerKind?: unknown } | null) => a?.ownerKind === "reserve") ? "its group's budget proposal has no reserve allocation"
      : null;
    if (reason !== null) blockers.push({ groupId, runId: null, reason: `${queued}: ${reason}` });
  }
  return blockers;
}

/**
 * The refusal the blockers above give, one message wherever it is raised: which estimate holds which group, and what to do
 * on the release that still has the estimate step (it knows how to finish, settle or stop one; this one does not).
 */
export function estimateMigrationRefusal(blockers: readonly EstimateMigrationBlocker[]): ControlError {
  const named = blockers.map((b) => `group ${b.groupId}: ${b.runId === null ? b.reason : `estimate run ${b.runId} (${b.reason})`}`).join("; ");
  return new ControlError("control-migration-refused", `28 -> 29: an estimate is still in progress or cannot be released -- ${named}. `
    + "On the current release (schema 28), let it finish, settle a blocked one (orca recovery retry --run <run> --acknowledge charge-remaining-grant) "
    + "or stop the group (orca group stop-handoff <group>), then deploy again; the store stays at 28 and the previous release still opens it. "
    + "If the panel already runs the new release, roll back first: orca release use --artifact previous");
}

/** Throws the refusal when anything blocks 28 -> 29 (estimateMigrationBlockers). */
export function assertEstimateMigrationClear(db: DatabaseSync): void {
  const blockers = estimateMigrationBlockers(db);
  if (blockers.length > 0) throw estimateMigrationRefusal(blockers);
}
