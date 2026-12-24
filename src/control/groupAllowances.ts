import { recordActivity } from "./activity.js";
import { listFlaggedDecisions, ratifyFlag, type FlaggedDecisionRow } from "./flaggedDecisions.js";
import type { PathPolicyMissV1 } from "./pathPolicyMisses.js";
import type { ControlStore } from "./store.js";

/**
 * Tester follow-up G §6.3 (#189, human 「本组里同类请示都自动放行」): a person or an orchestrating agent lets one request
 * through, or every request of the same kind in this group. The group body keeps the list (`allowances`), each with who,
 * how, when and from which request; a revoked one applies to nothing after it was revoked (what it let through stays).
 * Group-scoped only: nothing reads another group's list, nothing copies it (no project default).
 *
 * "Same kind" (§10.4): a path request grants exactly the paths the request named (equality on repoKey and path, never a
 * derived parent or pattern); a decision request's kind is the tuple below, equal on every field (a null matches only null).
 */
export type AllowanceRequest =
  | { type: "path"; paths: Array<{ repoKey: string | null; path: string }> }
  /** Only in lists stored before 2026-12-24: refused decisions no longer wait, so it matches nothing. */
  | { type: "pending-decision"; kind: string | null; scope: string | null }
  | { type: "flagged-decision"; source: string; kind: string | null; scope: string | null };

export interface GroupAllowance {
  allowanceId: string;
  request: AllowanceRequest;
  from: { runId: string } | { pendingId: string } | { decisionId: string };
  by: string; via: string; principal: string | null; commandId: string; at: number;
  revoked?: { by: string; via: string; commandId: string; at: number };
}

export function allowancesOf(body: unknown): GroupAllowance[] {
  const value = (body as { allowances?: unknown } | null)?.allowances;
  return Array.isArray(value) ? value as GroupAllowance[] : [];
}

/** The allowances in force at `at`: not revoked, or revoked later than `at`. */
export function activeAllowances(body: unknown, at: number): GroupAllowance[] {
  return allowancesOf(body).filter((allowance) => allowance.revoked === undefined || allowance.revoked.at > at);
}

export function flaggedRequestKey(row: FlaggedDecisionRow): Extract<AllowanceRequest, { type: "flagged-decision" }> {
  return { type: "flagged-decision", source: row.source, kind: row.kind, scope: row.scope };
}

export function sameDecisionKind(a: AllowanceRequest, b: AllowanceRequest): boolean {
  return a.type === "flagged-decision" && b.type === "flagged-decision" && a.source === b.source && a.kind === b.kind && a.scope === b.scope;
}

/** The path allowances that together cover every miss (exact repoKey and path), or null when any miss is uncovered. */
export function pathsCovered(allowances: readonly GroupAllowance[], misses: readonly PathPolicyMissV1[]): GroupAllowance[] | null {
  if (misses.length === 0) return null;
  const covering = new Set<GroupAllowance>();
  for (const miss of misses) {
    const found = allowances.find((allowance) => allowance.request.type === "path"
      && allowance.request.paths.some((path) => path.repoKey === miss.repoKey && path.path === miss.path));
    if (found === undefined) return null;
    covering.add(found);
  }
  return [...covering];
}

/**
 * Inside the caller's transaction: every open flag of this group that an active decision allowance covers is ratified by the
 * allowance, with one `allowance` activity row each.
 */
export function applyDecisionAllowances(store: ControlStore, groupId: string): Array<{ allowanceId: string; decisionId: string }> {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) return [];
  const now = store.now();
  const allowances = activeAllowances(JSON.parse(String(row.body)), now).filter((allowance) => allowance.request.type === "flagged-decision");
  if (allowances.length === 0) return [];
  const applied: Array<{ allowanceId: string; decisionId: string }> = [];
  for (const flag of listFlaggedDecisions(store, groupId)) {
    if (flag.state !== "flagged") continue;
    const allowance = allowances.find((candidate) => sameDecisionKind(candidate.request, flaggedRequestKey(flag)));
    if (allowance === undefined) continue;
    ratifyFlag(store, groupId, flag.decisionId, { actorId: `allowance:${allowance.allowanceId}`, via: "panel", commandId: allowance.commandId, at: new Date(now).toISOString(), note: `allowed by ${allowance.allowanceId}` });
    recordActivity(store, { groupId, runId: flag.runId, kind: "allowance", body: { action: "applied", allowanceId: allowance.allowanceId, decisionId: flag.decisionId } });
    applied.push({ allowanceId: allowance.allowanceId, decisionId: flag.decisionId });
  }
  return applied;
}
