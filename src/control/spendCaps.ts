import { asPerson } from "./asPerson.js";
import { boundingCeilingOf, ceilingOutstanding } from "./liveCeiling.js";
import { ControlError } from "./errors.js";
import { recordProjectionChange } from "./projectionJournal.js";
import type { ControlStore } from "./store.js";
import { periodBounds, readUsageCalendar } from "./usageCalendar.js";
import { groupRepoIdOf } from "./usageLedger.js";
import { usedTokens, type UsageScope } from "./usageQuery.js";
import { compareText } from "./webProtocol.js";
import { inactiveCommitmentCandidate, unknownUsageOf } from "./migrations.js";

const rowsSql = "SELECT r.group_id,r.body,g.body AS gbody FROM runs r JOIN groups g ON g.id=r.group_id";
const spendCommitmentRowsSql = `${rowsSql} WHERE r.active=1
  UNION ALL ${rowsSql} WHERE r.active=0 AND (${inactiveCommitmentCandidate("r.body")})
    AND CASE WHEN ${unknownUsageOf("r.body")} THEN EXISTS(SELECT 1 FROM funded_allowances f WHERE f.run_id=r.id)
      ELSE 0 END`;

export type SpendPeriod = "total" | "week" | "month";
/** Accounts spec §6.1: one row of spend_caps. */
export interface SpendCap { scope: UsageScope; period: SpendPeriod; tokens: number; updatedAt: number; updatedBy: string }
/** Spec §6.2: a cap at an instant -- what its period used, what active runs still hold, and what is left. */
export interface CapStatus extends SpendCap { used: number; committed: number; headroom: number; from: number | null; to: number | null }

export function readCaps(store: ControlStore): SpendCap[] {
  return store.db.prepare("SELECT scope,period,tokens,updated_at,updated_by FROM spend_caps ORDER BY scope,period").all().map((row) => ({
    scope: String(row.scope) as UsageScope, period: String(row.period) as SpendPeriod, tokens: Number(row.tokens),
    updatedAt: Number(row.updated_at), updatedBy: String(row.updated_by),
  }));
}

/**
 * D4: tokens already promised to claimed runs -- the remaining work and handoff grant of every active run whose group is
 * in scope. `excludeGroupId` leaves one group's own runs out (the agent ceiling judges a group against the others).
 */
export function committedTokens(store: ControlStore, scope: UsageScope, excludeGroupId: string | null): number {
  return commitmentReader(store, excludeGroupId)(scope);
}

function commitmentRows(store: ControlStore) {
  return store.db.prepare(spendCommitmentRowsSql).all();
}

type CommitmentRow = ReturnType<typeof commitmentRows>[number];

function remainingTokens(row: CommitmentRow): number {
  const run = JSON.parse(String(row.body)) as { remaining?: { work?: { tokens?: unknown }; handoff?: { tokens?: unknown } }; liveCeiling?: unknown; cumulative?: { work: { tokens: number } } };
  const remaining = run.remaining;
  // Tester follow-up H: an expectation-model run has no work grant; what it is promised is its live ceiling's unused part.
  // Stuck-runs spec S2: a watch-only ceiling promises nothing, so such a run reads as an unbounded one did before it.
  const work = remaining?.work?.tokens === null && boundingCeilingOf(run) !== null && run.cumulative !== undefined
    ? ceilingOutstanding(run as Parameters<typeof ceilingOutstanding>[0]) : remaining?.work?.tokens;
  const handoff = remaining?.handoff?.tokens;
  // A NaN here would open every gate it reaches, so an unreadable run stops the reading instead.
  if (!Number.isSafeInteger(work) || !Number.isSafeInteger(handoff)) throw new ControlError("recovery-blocked", "run-remaining-invalid");
  return (work as number) + (handoff as number);
}

function commitmentReader(store: ControlStore, excludeGroupId: string | null): (scope: UsageScope) => number {
  let rows: CommitmentRow[] | undefined;
  let byRepo: Map<string | null, CommitmentRow[]> | undefined;
  const remaining = new Map<CommitmentRow, number>();
  return (scope) => {
    rows ??= commitmentRows(store).filter(row => row.group_id !== excludeGroupId);
    if (scope !== "all" && byRepo === undefined) {
      const scoped = new Map<string | null, CommitmentRow[]>(), repos = new Map<unknown, string | null>();
      for (const row of rows) {
        let repo = repos.get(row.group_id);
        if (repo === undefined) {
          repo = groupRepoIdOf(JSON.parse(String(row.gbody)) as Record<string, unknown>);
          repos.set(row.group_id, repo);
        }
        const group = scoped.get(repo);
        if (group === undefined) scoped.set(repo, [row]);
        else group.push(row);
      }
      byRepo = scoped;
    }
    const selected = scope === "all" ? rows : byRepo!.get(scope.slice(5)) ?? [];
    let total = 0;
    for (const row of selected) {
      let tokens = remaining.get(row);
      if (tokens === undefined) { tokens = remainingTokens(row); remaining.set(row, tokens); }
      total += tokens;
    }
    return total;
  };
}

/** A single synchronous, read-only evaluation. Recreate after each decision, even inside the same write transaction. */
export function capStatusReader(store: ControlStore, at: number, excludeGroupId: string | null = null): (repoId: string | null) => CapStatus[] {
  let definitions: { calendar: ReturnType<typeof readUsageCalendar>; byScope: Map<UsageScope, SpendCap[]> } | undefined;
  const statuses = new Map<UsageScope, CapStatus[]>();
  const readCommitments = commitmentReader(store, excludeGroupId);
  const readScope = (scope: UsageScope): CapStatus[] => {
    const observed = statuses.get(scope);
    if (observed !== undefined) return observed;
    if (definitions === undefined) {
      const calendar = readUsageCalendar(store);
      const byScope = new Map<UsageScope, SpendCap[]>();
      for (const cap of readCaps(store)) {
        const entries = byScope.get(cap.scope);
        if (entries === undefined) byScope.set(cap.scope, [cap]); else entries.push(cap);
      }
      definitions = { calendar, byScope };
    }
    const { calendar, byScope } = definitions;
    let held: number | undefined;
    const result = (byScope.get(scope) ?? []).map(cap => {
      const { from, to } = cap.period === "total" ? { from: null, to: null } : periodBounds(cap.period, at, calendar);
      const used = usedTokens(store, scope, from, to);
      held ??= readCommitments(scope);
      return { ...cap, used, committed: held, headroom: cap.tokens - used - held, from, to };
    });
    statuses.set(scope, result);
    return result;
  };
  return repoId => [...readScope("all"), ...(repoId === null ? [] : readScope(`repo:${repoId}`))]
    .sort((a, b) => a.headroom - b.headroom || compareText(a.scope, b.scope) || compareText(a.period, b.period));
}

/**
 * Spec §6.2: every cap that applies to a group of `repoId` (the `all` caps and that repository's), at `at`, the binding
 * one (least headroom) first. `repoId` null: the `all` caps only. Headroom is not clamped.
 */
export function capStatuses(store: ControlStore, repoId: string | null, at: number, excludeGroupId: string | null = null): CapStatus[] {
  return capStatusReader(store, at, excludeGroupId)(repoId);
}

/** Spec §6.3: the binding cap a grant of `grantTokens` does not fit into, or null when it fits (or no cap applies). */
export function spendCapBlocking(store: ControlStore, repoId: string | null, grantTokens: number, at: number, excludeGroupId: string | null = null): CapStatus | null {
  const binding = capStatuses(store, repoId, at, excludeGroupId)[0];
  return binding !== undefined && grantTokens > binding.headroom ? binding : null;
}

/**
 * Which claim a block belongs to: one group can wait on different claims at different times. (A retired estimate's
 * `estimate` block is deleted by migration 29, spec 2026-12-21 D3.)
 */
export type SpendClaim = "start" | "requirement-call";

/** Spec §6.3: the binding cap a group's claim of `grantTokens` does not fit into, or null. Read-only; 0 always fits. */
export function claimCapBlocking(store: ControlStore, groupId: string, grantTokens: number, at: number): CapStatus | null {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (!row) throw new ControlError("group-not-found");
  return grantTokens > 0 ? spendCapBlocking(store, groupRepoIdOf(JSON.parse(String(row.body)) as Record<string, unknown>), grantTokens, at) : null;
}

/**
 * Spec §6.3.1, D9: called inside the claim's own transaction, so the headroom read and the claim cannot be split by
 * another writer. False = do not claim: the caller leaves its wake pending, and a block is a deferred wake, re-checked on
 * every wake (a raised cap or a new period resumes it without a command). The block is written to spend_cap_blocks (the
 * group's and requirement's `spendCapBlock`), tagged with its claim kind, and cleared once a claim of that kind fits (or
 * clearSpendCapBlock); a projection change only when the row changes. A grant of 0 claims nothing and never blocks.
 * D19: the legacy scheduler's claimWork (budget.ts) does not call this -- a known gap of this round, not a gated path.
 */
export function gateClaim(store: ControlStore, groupId: string, grantTokens: number, at: number, claim: SpendClaim): boolean {
  const blocking = claimCapBlocking(store, groupId, grantTokens, at);
  if (blocking === null) { clearSpendCapBlock(store, groupId, claim); return true; }
  recordCapBlock(store,groupId,blocking,grantTokens,claim);
  return false;
}

/** Record the concrete finite binder for either a fixed claim or a joint funded allocation. */
export function recordCapBlock(store:ControlStore,groupId:string,blocking:CapStatus,grantTokens:number,claim:SpendClaim):void {
  const prior = store.db.prepare("SELECT body FROM spend_cap_blocks WHERE group_id=?").get(groupId);
  const body = JSON.stringify({ code: "spend-cap-reached", scope: blocking.scope, period: blocking.period, capTokens: blocking.tokens, grantTokens, claim });
  if (!prior || String(prior.body) !== body) {
    store.db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES (?,?) ON CONFLICT(group_id) DO UPDATE SET body=excluded.body").run(groupId, body);
    recordProjectionChange(store, [groupId]);
  }
}

/**
 * Drop a group's block: of one claim kind (that claim fits, or left the queue another way), or of any kind (`null`: the
 * group was stopped). Another kind's block stays -- an idle start delivery says nothing about another kind's claim.
 */
export function clearSpendCapBlock(store: ControlStore, groupId: string, claim: SpendClaim | null): void {
  const prior = store.db.prepare("SELECT body FROM spend_cap_blocks WHERE group_id=?").get(groupId);
  if (!prior || (claim !== null && (JSON.parse(String(prior.body)) as { claim?: unknown }).claim !== claim)) return;
  store.db.prepare("DELETE FROM spend_cap_blocks WHERE group_id=?").run(groupId);
  recordProjectionChange(store, [groupId]);
}

/** The block gateClaim recorded for a group, as its view's `spendCapBlock` (without the claim kind), or null. */
export function readSpendCapBlock(store: ControlStore, groupId: string): unknown {
  const row = store.db.prepare("SELECT body FROM spend_cap_blocks WHERE group_id=?").get(groupId);
  if (!row) return null;
  const { claim: _claim, ...block } = JSON.parse(String(row.body)) as Record<string, unknown>;
  return block;
}

/**
 * D10: an agent's import whose group limit exceeds the binding headroom. Deliberately not a ControlError: thrown inside
 * the command transaction it rolls back and books nothing, and the route answers 403 control-limit-over-cap-headroom.
 */
export class AgentCeilingRefusal extends Error {
  constructor(readonly cap: CapStatus, readonly limitTokens: number) {
    super(`The group limit (${limitTokens} tokens) exceeds the ${cap.scope} ${cap.period} spend cap's headroom (${cap.headroom} tokens).`);
    this.name = "AgentCeilingRefusal";
  }
}

/** A finite ceiling cannot constrain a provider that already received an unbounded grant. */
export function assertNoActiveUnbounded(store:ControlStore,scope:string,groupId:string|null=null):void {
 for(const row of commitmentRows(store)) {
  if(groupId!==null&&row.group_id!==groupId)continue;
  if(scope!=="all"&&groupRepoIdOf(JSON.parse(String(row.gbody)))!==scope.slice(5))continue;
  const run=JSON.parse(String(row.body));
  // Tester follow-up G spec §2.1: a run of a finite group bounded by a live ceiling is bounded, so a new limit or cap may be installed.
  if(run.grant?.work?.tokens===null&&!(boundingCeilingOf(run)!==null&&JSON.parse(String(row.gbody)).limit?.tokens!==null))throw new ControlError("active-unbounded-budget-conflict",
    // Tester #389: the refusal names the run and the exact ways out, then the retry; a bare "stop and reconcile" left an
    // operator trying commands. The limit cannot bind a provider grant that was already unbounded.
    `${run.runId}: this run holds an unbounded grant, so a finite limit cannot bound it; close its accounting (orca group close-run ${String(row.group_id)} --run ${run.runId}) or, while it is running, have a person end the attempt (${asPerson(`orca run abandon ${String(row.group_id)} --run ${run.runId} --note <why>`)}), then run this command again`);
 }
}
