import { dependencyReady } from "./dependencyReady.js";
import { expectationModelApplies, groupTaskExpectations, hardCapOf, previewCostReference, tokenIntentOf } from "./expectationModel.js";
import { costReferenceOf } from "./estimateHistory.js";
import { FORECAST_FINISHED, forecastNeed, NO_USE, type ForecastReference, type ForecastTask, type GroupForecast, type TaskUse } from "./costForecast.js";
import { endedRunActive, reconcileWaitTokens } from "./liveCeiling.js";
import {readCanonicalRecord} from "./snapshot.js";
import {savedRecoverySchema,savedResultAdmissionSchema,recoveryPolicyAuthoritySchema} from "./savedResultProtocol.js";
import {lineageWorkUsage,settlementArtifact,settlementSame} from "./usageSettlement.js";
import {sha256Canonical} from "./canonicalJson.js";
import { archivedMarkOf } from "./archivedMark.js";
import { readArtifact } from "./archive.js";
import { packetSchema } from "./handoff.js";
import type { Candidate } from "./types.js";
import type { StartEnvelope } from "./executionPort.js";
import { canonicalBytes } from "./canonicalJson.js";
import { add, groupUsageUnknown, hasObservedUsage, isTerminalRunState, runGroupCommitment, type RunRecord } from "./budget.js";
import { committedCheckpoint } from "./committedCheckpoint.js";
import { groupWorkAttempts, groupWorkCommitment, PROJECTED_ATTEMPTS, projectedPredecessor, type RunAttemptAccounting } from "./runAttemptAccounting.js";
import { zero } from "./commands.js";
import { ControlError } from "./errors.js";
import { continuableRun } from "./driveRecord.js";
import { allWork, readBudgetProposal, readGroup, readWork } from "./queries.js";
import { amountSchema, budgetAmountSchema, safeInteger, grantSchema, tokenPolicySchema } from "./schema.js";
import { capStatusReader, type CapStatus } from "./spendCaps.js";
import type { ControlStore } from "./store.js";
import { remainingBudget, type BudgetAmount, type TokenPolicy } from "./tokenPolicy.js";
import { multiDirOf } from "./multiGroup.js";
import type { Amount, Grant } from "./types.js";
import { groupRepoIdOf } from "./usageLedger.js";
import { topUpSum, withTopUp } from "./workTopUp.js";
import { membershipIds, membershipReadOf } from "./groupMembershipProjection.js";
import { memoized } from "./readScope.js";

export interface FundedAllowance extends TokenPolicy { grant: Grant }
export interface ClaimAllowance extends FundedAllowance { runAccounting?: RunAttemptAccounting; legacyNoStartHoldRunId?: string }
export function saveTokenPolicy(store:ControlStore,groupId:string,workItemId:string,tokens:number|null,mode:"finite-legacy"|"optional-v1"="optional-v1"):void {
  if(tokens!==null)safeInteger.parse(tokens);
  store.db.prepare("INSERT INTO token_policies VALUES (?,?,?,?) ON CONFLICT(group_id,work_item_id) DO UPDATE SET mode=excluded.mode,tokens=excluded.tokens").run(groupId,workItemId,mode,tokens);
}
export function hasTokenPolicy(store:ControlStore,groupId:string):boolean {
 const policy=store.db.prepare("SELECT mode,tokens FROM token_policies WHERE group_id=? AND work_item_id=''").get(groupId);
 const group=readGroup(store,groupId),ceiling=(group as {limit?:{tokens:number|null}}).limit?.tokens;
 if((ceiling===null&&(!policy||policy.tokens!==null))||(policy?.mode==="optional-v1"&&policy.tokens!==ceiling))throw new ControlError("recovery-blocked","token-policy-identity");
 return policy?.mode==="optional-v1";
}
/** The groups whose tasks parked at the group cap are re-decided by funding: only there can a parked task continue by itself. */
export function usesParkedFunding(store: ControlStore, groupId: string, group: unknown): boolean {
 return expectationModelApplies(group) && hasTokenPolicy(store, groupId);
}
/** Task accounting is recorded separately from its group's current authored ceiling. */
export function hasOptionalTaskPolicy(store:ControlStore,groupId:string,workItemId:string):boolean {
 const row=store.db.prepare("SELECT mode FROM token_policies WHERE group_id=? AND work_item_id=?").get(groupId,workItemId);
 return row===undefined?hasTokenPolicy(store,groupId):row.mode==="optional-v1";
}
/**
 * #478 goal 2 (spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.1 "Attempts"): a live-ceiling stop whose checkpoint
 * carries ccloop's continuation records here (executionDriver.ts settleCeilingStop) the phase it resumes at and whether
 * its continuation resumes the attempt it stopped in -- every stop but the boundary before a new attempt (ccloop's reader,
 * `readAllowanceContinuation`, counts the same way).
 */
export interface CeilingContinuationMark { nextPhase:"plan"|"execute"|"verify"; resumesAttempt:boolean }
export function ceilingContinuationOf(run:unknown):CeilingContinuationMark|null {
 const mark=(run as {ceilingContinuation?:CeilingContinuationMark}|null)?.ceilingContinuation;
 return mark===undefined||mark===null?null:mark;
}
type LineageRun = Omit<RunRecord, "state"> & RunAttemptAccounting & { state: string; failureCode?: string; usageSettlement?: unknown; liveCeilingStop?: { cause: string } };

function allowanceSourceId(work: unknown): string | undefined {
 const source = work as { status?: string; allowancePredecessorRunId?: string; continuation?: { predecessorRunId?: string } };
 return source.status === "continuing" ? source.continuation?.predecessorRunId : source.allowancePredecessorRunId;
}

/** Old funded allowances include an overlap even when the continuation never started. Keep their original validator. */
function legacyResumedAttempts(runs: readonly unknown[]): number {
 let resumed = 0;
 for (let i = 1; i < runs.length; i++) {
  const previous = runs[i - 1] as LineageRun, current = runs[i] as LineageRun;
  if (current.resumesAttemptOf !== undefined && current.resumesAttemptOf === previous.runId && ceilingContinuationOf(previous)?.resumesAttempt === true) resumed++;
 }
 return resumed;
}

/** A settlement may conservatively book unobserved attempts. It cannot prove that the provider started an attempt. */
function observedAttempts(run: LineageRun): number {
 const settlement = run.usageSettlement as { charged?: { work: { attempts: number } } } | undefined;
 return Math.max(0, run.cumulative.work.attempts - (settlement?.charged?.work.attempts ?? 0));
}

function isOverlapSource(run: LineageRun): boolean {
 return ceilingContinuationOf(run)?.resumesAttempt === true && !run.unknown.work && !run.unknown.handoff && observedAttempts(run) > 0;
}

function provedNoStart(run: LineageRun): boolean {
 return run.executionId === null && run.highWater === 0 && !run.unknown.work && !run.unknown.handoff
  && ((run.state === "failed-before-provider" && run.failureCode === "request-bound-proof-invalid") || run.state === "settled-restartable");
}

function actualLineage(runs: readonly LineageRun[], inherited: Amount): { usage: Amount; latest: LineageRun | null } {
 let overlapCount = 0, latest: LineageRun | null = null;
 for (const run of runs) {
  const overlaps = latest !== null && run.resumesAttemptOf === latest.runId && isOverlapSource(latest);
  if (overlaps && provedNoStart(run)) continue;
  if (overlaps && observedAttempts(run) > 0 && lineageWorkUsage(run).attempts > 0) overlapCount++;
  latest = run;
 }
 return { usage: { ...inherited, attempts: inherited.attempts - overlapCount }, latest };
}

function providerInheritance(usage: Amount, overlaps: boolean): Amount {
 return overlaps ? { ...usage, attempts: usage.attempts - 1 } : usage;
}

export function workLineage(store: ControlStore, groupId: string, workItemId: string, predecessor?: string, throughRunId?: string) {
 let inherited = zero();
 const runs: LineageRun[] = [];
 const rows = throughRunId === undefined
  ? store.db.prepare("SELECT id,body,active FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid").all(groupId, workItemId)
  : store.db.prepare("SELECT id,body,active FROM runs WHERE group_id=? AND work_item_id=? AND rowid<=(SELECT rowid FROM runs WHERE id=?) ORDER BY rowid").all(groupId, workItemId, throughRunId);
 for (const row of rows) {
  const run = JSON.parse(String(row.body)) as LineageRun;
  if (run.runId !== row.id || run.groupId !== groupId || run.workItemId !== workItemId) return null;
  if ((run.runId !== throughRunId && (row.active === 1 || !isTerminalRunState(run.state))) || run.unknown.work || run.unknown.handoff) return null;
  if (store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(run.runId, run.highWater)) return null;
  inherited = add(inherited, amountSchema.parse(lineageWorkUsage(run)));
  runs.push(run);
 }
 const last = runs.at(-1);
 if (throughRunId !== undefined && last?.runId !== throughRunId) return null;
 const { usage, latest } = actualLineage(runs, inherited);
 const resumesAttemptOf = latest !== null && latest.runId === predecessor && latest.groupId === groupId && latest.workItemId === workItemId
  && continuableRun(latest) && isOverlapSource(latest) && usage.attempts > 0 ? latest.runId : undefined;
 return { usage: providerInheritance(usage, resumesAttemptOf !== undefined), resumesAttemptOf, last,
  groupCeiling: latest !== null && latest.runId === predecessor && latest.liveCeilingStop?.cause === "group" };
}

/** Schema 29 released only the tokens of a restartable allowance run, even when its task allocations said terminal. */
function legacyNoStartHold(run: LineageRun | undefined, predecessor: string, work: unknown): Amount | null {
 const owner = work as { currentRunId?: string; status?: string; fundingReleased?: boolean; continuation?: { predecessorRunId?: string } };
 if (run === undefined || owner.fundingReleased || run.attemptAccounting !== undefined || run.resumesAttemptOf !== predecessor
  || run.state !== "settled-restartable" || !provedNoStart(run) || !settlementSame(run.remaining, run.grant)) return null;
 if (owner.currentRunId !== run.runId && !(owner.status === "continuing" && owner.currentRunId === predecessor
  && owner.continuation?.predecessorRunId === predecessor)) return null;
 return { ...runGroupCommitment(run), tokens: 0 };
}

/** Read the specific historical owner and check its original allowance before counting or moving its commitment. */
export function readVerifiedLegacyNoStartHold(store: ControlStore, groupId: string, workItemId: string, runId: string, predecessor: string, work: unknown): Amount | null {
 const row = store.db.prepare("SELECT id,active,body FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, workItemId);
 if (row === undefined || row.id !== runId || row.active !== 0) return null;
 const run = JSON.parse(String(row.body)) as LineageRun;
 const held = legacyNoStartHold(run, predecessor, work);
 if (run.runId !== runId || run.groupId !== groupId || run.workItemId !== workItemId || held === null || readFundedAllowance(store, run) === null
  || store.db.prepare("SELECT 1 FROM usage_events WHERE run_id=?").get(runId)) return null;
 return held;
}

/** Without a proposed predecessor this is the task's actual inherited usage. */
export function inheritedWorkUsage(store: ControlStore, groupId: string, workItemId: string, predecessor?: string): Amount | null {
 return workLineage(store, groupId, workItemId, predecessor)?.usage ?? null;
}

/** Verify the frozen source once in the claim transaction. Polling only reads the lineage it already needs. */
export function verifyAttemptPredecessor(store: ControlStore, groupId: string, workItemId: string, predecessor: string): void {
 const row = store.db.prepare("SELECT body FROM runs WHERE id=? AND group_id=? AND work_item_id=? AND active=0").get(predecessor, groupId, workItemId);
 if (!row) throw new ControlError("recovery-blocked", "resume-attempt-predecessor");
 const run = JSON.parse(String(row.body)) as LineageRun;
 if (run.runId !== predecessor || run.groupId !== groupId || run.workItemId !== workItemId || !run.checkpointId
  || !continuableRun(run) || !isOverlapSource(run) || !hasObservedUsage(store, run)) throw new ControlError("recovery-blocked", "resume-attempt-predecessor");
 const { candidate } = committedCheckpoint(store, predecessor, run.checkpointId);
 if (candidate.runId !== predecessor || candidate.groupId !== groupId || candidate.workItemId !== workItemId || candidate.taskId !== run.taskId
  || candidate.checkpointId !== run.checkpointId || candidate.usageHighWater !== run.highWater || candidate.result !== "partial" || candidate.snapshot === null || candidate.missing.length !== 0)
  throw new ControlError("recovery-blocked", "resume-attempt-checkpoint");
}

/** Provider inheritance excludes a pending slot. Restore it when calculating the lineage after that run. */
export function fundedUsageAfterRun(inherited: Amount, source: { cumulative: { work: Amount }; usageSettlement?: unknown }): Amount {
 const run = source as LineageRun;
 const used = lineageWorkUsage(run);
 if (projectedPredecessor(run) === null) return add(inherited, used);
 const newAttempts = groupWorkAttempts(used.attempts, observedAttempts(run) > 0);
 return add(inherited, { ...used, attempts: 1 + newAttempts });
}

interface Binder { cause: "group" | "spend-cap"; remaining: number; candidates: number; cap?: CapStatus }
interface FundingCandidate {
 workId: string; allowance: ClaimAllowance; minimum: number; fixed: boolean; groupCredit: number; renewal: Amount | null;
}
interface FundingGroup {
 id: string; limit: BudgetAmount; held: Amount; caps: CapStatus[]; candidates: FundingCandidate[];
 skipped: Map<string, FundingSkip>; previewing: boolean; hasParked: boolean;
}
interface Demand { groupId: string; candidate: FundingCandidate; binders: Binder[] }
/**
 * Token policy §6.1: use inside the claim transaction. This computes the joint prospective
 * allocation; the caller persists ONLY its own claim. No speculative reservations are written.
 */
export function allocateFundedAllowance(store:ControlStore,groupId:string,workId:string,at:number):ClaimAllowance|null {
 return decideFundedAllowance(store,groupId,workId,at).allowance;
}
export interface FundedDecision {allowance:ClaimAllowance|null;workItemId:string|null;reason:string;cap?:CapStatus;minimumTokens?:number;
 /** Remaining spend headroom after earlier candidates' minimum commitments. */
 availableTokens?: number;
 /** Group dimensions in which this candidate does not fit. */
 dimensions?: Dimension[]}
export interface FundedDecisionOptions {
 /** A display-only preview of an unconfirmed group: relax that group's status/proposal gates. */
 previewGroupId?: string;
 /**
  * #717/#718 (spec 2026-12-18-funding-derived-cap-wait-design.md D2): also evaluate tasks parked at the group cap
  * (`blocked` with `groupCapStop`, no active run) exactly as ready ones, to learn which of them the decision would fund.
  */
 includeParked?: boolean;
 /** Test one complete proposed limit against the same authorities and candidate order without persisting it. */
 groupLimitOverride?: { groupId: string; limit: BudgetAmount };
 /** View reads use live membership and retain the inputs for a read-only group-limit trial. */
 forRead?: true;
}
/**
 * #717 (spec D1): the least a claim that continues a run stopped at a live ceiling is worth -- below it the continuation
 * would reload its context and stop again at once, a paid stop that buys nothing.
 */
export const CONTINUATION_MIN_TOKENS = 1_000_000;
/** The group stop to resume. The task points at its newest run, which may be a proved no-start of the stopped attempt. */
export function groupCeilingPredecessor(store: ControlStore, groupId: string, work: unknown): string | null {
 const predecessor = allowanceSourceId(work);
 const { workItemId, currentRunId, status, groupCapStop, usagePause, usageStopped } = work as {
  workItemId?: string; currentRunId?: string; status?: string; groupCapStop?: { runId?: string }; usagePause?: unknown; usageStopped?: unknown;
 };
 if (typeof predecessor !== "string" || typeof workItemId !== "string") return null;
 if (status === "blocked" && (groupCapStop?.runId !== predecessor || usagePause !== undefined || usageStopped !== undefined)) return null;
 const newest = store.db.prepare("SELECT id,active,body FROM runs WHERE group_id=? AND work_item_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, workItemId);
 if (newest === undefined || newest.id !== currentRunId || newest.active !== 0) return null;
 const latest = JSON.parse(String(newest.body)) as LineageRun;
 if (latest.runId !== currentRunId || latest.groupId !== groupId || latest.workItemId !== workItemId) return null;
 if (latest.runId === predecessor) return latest.state === "settled-recoverable" && latest.liveCeilingStop?.cause === "group" ? predecessor : null;
 if (latest.resumesAttemptOf !== predecessor || !provedNoStart(latest)) return null;
 const lineage = workLineage(store, groupId, workItemId, predecessor);
 return lineage?.groupCeiling === true && lineage.resumesAttemptOf === predecessor ? predecessor : null;
}
/** Null workId chooses the first jointly funded ready task, so an unfit earlier task cannot stall its group. */
export function decideFundedAllowance(store:ControlStore,groupId:string,workId:string|null,at:number,options:FundedDecisionOptions = {}):FundedDecision {
 const result=jointFunding(store,at,options),{funded,refused}=result.of(groupId),fallback=result.fallback;
 if(workId!==null)return funded.get(workId)??refused.get(workId)??{allowance:null,workItemId:workId,reason:fallback};
 return funded.values().next().value??[...refused.values()].at(-1)??{allowance:null,workItemId:null,reason:fallback};
}

/**
 * Invariant: budget a sibling returns goes to the group's parked continuations before any fresh task. A run gives back its
 * unused ceiling when its execution ends but its handoff reserve only when it settles, so a fresh claim between the two (or
 * between the settle and the driver pass that revives the parked task) would take the budget and a person would be asked.
 * True while the group has parked work and either an ended run still has to settle or the funding covers a parked task now
 * (the next pass revives it). It cannot last: an ended run settles, or is `blocked` and then no longer counts as ended;
 * once none is left, parked work that the returned budget does not fund holds nothing. Continuations are never held.
 * Parked work the calculation does not evaluate or skips is not revived by returned budget, so it holds nothing either.
 */
export function freshClaimWaitsForParked(store: ControlStore, groupId: string, workItemId: string, at: number): boolean {
 if ((readWork(store, groupId, workItemId) as { allowancePredecessorRunId?: string }).allowancePredecessorRunId !== undefined) return false;
 const parked = allWork(store, groupId).filter(work => work.kind === "task" && work.status === "blocked" && (work as { groupCapStop?: unknown }).groupCapStop !== undefined);
 if (parked.length === 0) return false;
 const { funded, refused } = jointFunding(store, at, { includeParked: true }).of(groupId);
 return parked.some(work => funded.has(work.workItemId))
  || parked.some(work => refused.has(work.workItemId)) && endedRunActive(store, groupId);
}

type Dimension = keyof BudgetAmount;
const NON_TOKEN_DIMENSIONS = ["activeMs", "attempts", "sessions"] as const;
export function exhaustedDimensions(remaining: BudgetAmount): Dimension[] {
 return (["tokens", ...NON_TOKEN_DIMENSIONS] as const).filter(dim => remaining[dim] === 0);
}
/** Why a task was ineligible before its funding was considered. */
export type FundingSkip = "dependencies-pending" | "usage-unknown" | "grant-exhausted" | "continuation-unverified" | "multi-dir-continuation-unsupported";
/** One group's part of the joint calculation. */
export interface GroupFunding {
 funded: Map<string, FundedDecision>; refused: Map<string, FundedDecision>; skipped: ReadonlyMap<string, FundingSkip>;
 /** What the group already holds plus the commitments of all eligible candidates, before considering spend caps. */
 requiredLimit: BudgetAmount;
}
interface FundingFeasibility { funded: ReadonlySet<string>; refused: ReadonlyMap<string, FundedDecision> }
export interface JointFunding {
 evaluated: ReadonlySet<string>; fallback: string; hasParked: boolean; of(groupId: string): GroupFunding;
 dryGroupLimit(proposal: NonNullable<FundedDecisionOptions["groupLimitOverride"]>): FundingFeasibility;
}

function fundingGroups(store: ControlStore, at: number, options: FundedDecisionOptions): FundingGroup[] {
 const groups: FundingGroup[] = [], readCapStatuses = capStatusReader(store, at);
 const ids = options.forRead
  ? memoized(store, "funding", "group-ids", () => membershipIds(store, "unmarked", membershipReadOf(store)))
  : store.db.prepare("SELECT id FROM groups ORDER BY id").all().map(row => String(row.id));
 for (const id of ids) {
  const group = readGroup(store, id), previewing = options.previewGroupId === id;
  if (options.forRead && (group === null || typeof group !== "object" || Array.isArray(group))) {
   throw new ControlError("recovery-blocked", `funding-group-invalid:${id}`);
  }
  if (group.stopped || archivedMarkOf(group) !== null || (!previewing && !["ready", "running", "review", "blocked"].includes(group.status))) continue;
  if (!previewing && "proposal" in group && (group.proposal as { state?: string })?.state !== "confirmed") continue;
  if (store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(id) || store.db.prepare("SELECT id FROM recovery_blockers WHERE group_id=?").get(id) || groupUsageUnknown(store, id)) continue;
  const held = add(group.used, group.reserved);
  // A reconciliation waiting for live reservations has priority over any new claim.
  if (expectationModelApplies(group)) held.tokens += reconcileWaitTokens(store, id);
  const caps = readCapStatuses(groupRepoIdOf(group as unknown as Record<string, unknown>));
  const candidates: FundingCandidate[] = [], skipped = new Map<string, FundingSkip>();
  const fundingGroup: FundingGroup = { id, limit: budgetAmountSchema.parse(group.limit), held, caps, candidates, skipped, previewing, hasParked: false };
  groups.push(fundingGroup);
  const works = allWork(store, id).sort((a, b) => a.workItemId < b.workItemId ? -1 : a.workItemId > b.workItemId ? 1 : 0);
  // The preview can show proposed tasks before they become ready at confirm (#291).
  const eligible = previewing ? ["draft", "pending", "ready", "continuing"] : ["ready", "continuing"];
  for (const work of works) {
   const state = work as { groupCapStop?: { runId: string }; allowancePredecessorRunId?: string };
   const parked = work.kind === "task" && work.status === "blocked" && state.groupCapStop !== undefined;
   if (parked) fundingGroup.hasParked = true;
   if (work.kind !== "task" || (!eligible.includes(work.status) && !(options.includeParked === true && parked)) || store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(id, work.workItemId)) continue;
   if (parked && (!usesParkedFunding(store, id, group) || groupCeilingPredecessor(store, id, work) === null)) {
    skipped.set(work.workItemId, "continuation-unverified");
    continue;
   }
   if ((parked || state.allowancePredecessorRunId !== undefined) && multiDirOf(group) !== null && (parked || groupCeilingPredecessor(store, id, work) !== null)) {
    skipped.set(work.workItemId, "multi-dir-continuation-unsupported");
    continue;
   }
   if (work.dependsOn.some(dep => !dependencyReady(store, id, dep))) { skipped.set(work.workItemId, "dependencies-pending"); continue; }
   const fixed = !hasOptionalTaskPolicy(store, id, work.workItemId);
   const lineage = workLineage(store, id, work.workItemId, fixed ? undefined : allowanceSourceId(work));
   if (lineage === null) { skipped.set(work.workItemId, "usage-unknown"); continue; }
   const { last, resumesAttemptOf } = lineage;
   let retained = resumesAttemptOf === undefined ? null : legacyNoStartHold(last, resumesAttemptOf, work);
   if (parked && retained !== null) {
    // Do not revive or suggest a raise on the strength of a hold the next claim cannot transfer.
    try { retained = readVerifiedLegacyNoStartHold(store, id, work.workItemId, last!.runId, resumesAttemptOf!, work); }
    catch (error) {
     if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
     retained = null;
    }
    if (retained === null) { skipped.set(work.workItemId, "continuation-unverified"); continue; }
   }
   const inheritedUsage = fixed ? zero() : lineage.usage;
   const authored = fixed ? budgetAmountSchema.parse(work.grant.work) : withTopUp(work.grant.work, topUpSum(store, id, work.workItemId, null));
   const remaining = fixed ? amountSchema.parse(authored) : remainingBudget(authored, inheritedUsage);
   if (exhaustedDimensions(remaining).length > 0) { skipped.set(work.workItemId, "grant-exhausted"); continue; }
   const handoff = amountSchema.parse(work.grant.handoff);
   // A continuation cannot use more than a person's hard cap leaves the task (claimCeiling), so it does not wait for more.
   const hardCap = expectationModelApplies(group) ? hardCapOf(work) : null;
   const useful = Math.min(CONTINUATION_MIN_TOKENS, remaining.tokens ?? CONTINUATION_MIN_TOKENS, hardCap === null ? CONTINUATION_MIN_TOKENS : Math.max(1, hardCap - inheritedUsage.tokens));
   const minimum = fixed ? remaining.tokens! : lineage.groupCeiling ? useful : 1;
   // Historical confirmed Web allocations already hold their token grant on the group ledger.
   const groupCredit = fixed && "planHash" in group ? handoff.tokens + minimum : 0;
   let renewal: Amount | null = null;
   if ((work as { fundingReleased?: boolean }).fundingReleased || retained !== null) {
    const workCommitment = groupWorkCommitment(remaining, 0, lineage.resumesAttemptOf !== undefined);
    renewal = { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 };
    for (const dim of NON_TOKEN_DIMENSIONS) renewal[dim] = workCommitment[dim] + handoff[dim] - (retained?.[dim] ?? 0);
   }
   candidates.push({ workId: work.workItemId, minimum, fixed, groupCredit, renewal,
    allowance: { authoredTokenCeiling: authored.tokens, bindingCauses: authored.tokens === null ? [] : ["task"], inheritedUsage, grant: { work: remaining, handoff },
     ...(fixed ? {} : { runAccounting: { attemptAccounting: PROJECTED_ATTEMPTS, resumesAttemptOf: lineage.resumesAttemptOf },
      ...(retained === null ? {} : { legacyNoStartHoldRunId: lineage.last!.runId }) }) } });
  }
 }
 return groups;
}

/** The minimum-reservation pass is the only stage that can admit or refuse a candidate. */
function admitFundingGroup(group: FundingGroup, limit: BudgetAmount, spend: Binder[]) {
 const { id, held, skipped } = group;
 const required: BudgetAmount = { ...held, tokens: limit.tokens === null ? null : held.tokens };
 const groupBinder: Binder | null = limit.tokens === null ? null : { cause: "group", remaining: limit.tokens - held.tokens, candidates: 0 };
 const binders = groupBinder === null ? spend : [groupBinder, ...spend];
 const refused = new Map<string, FundedDecision>(), ready: Demand[] = [];
 if (group.previewing) for (const [workItemId, reason] of skipped) {
  if (reason === "dependencies-pending") refused.set(workItemId, { allowance: null, workItemId, reason });
 }
 const nonTokenHeld = { ...held };
 for (const candidate of group.candidates) {
  const { workId, minimum, fixed, groupCredit, renewal } = candidate;
  const tokens = minimum + candidate.allowance.grant.handoff.tokens;
  if (required.tokens !== null) required.tokens += tokens - groupCredit;
  const short: Dimension[] = [];
  if (groupBinder !== null && groupBinder.remaining + groupCredit < tokens) short.push("tokens");
  if (renewal !== null) for (const dim of NON_TOKEN_DIMENSIONS) {
   required[dim] += renewal[dim];
   if (nonTokenHeld[dim] + renewal[dim] > limit[dim]) short.push(dim);
  }
  const spend = binders.find(b => b.cause === "spend-cap" && b.remaining < tokens);
  if (short.length > 0 || spend !== undefined) {
   refused.set(workId, { allowance: null, workItemId: workId, reason: short.length > 0 ? "group-budget-unavailable" : "spend-cap-reached",
    ...(short.length === 0 ? {} : { dimensions: short }),
    ...(spend === undefined ? {} : { cap: spend.cap!, minimumTokens: tokens, availableTokens: spend.remaining }) });
   continue;
  }
  if (renewal !== null) for (const dim of NON_TOKEN_DIMENSIONS) nonTokenHeld[dim] += renewal[dim];
  for (const b of binders) {
   b.remaining += (b.cause === "group" ? groupCredit : 0) - tokens;
   if (!fixed) b.candidates++;
  }
  ready.push({ groupId: id, candidate, binders });
 }
 return { required, refused, ready };
}

/** One ordered allocation across shared caps, followed by the residual-share pass. */
export function jointFunding(store: ControlStore, at: number, options: FundedDecisionOptions = {}): JointFunding {
 const parts = new Map<string, GroupFunding>(), evaluated = new Set<string>();
 const prefixes = new Map<string, { group: FundingGroup; spend: Binder[] }>();
 let hasParked = false;
 const result = (fallback: string): JointFunding => ({
  evaluated, fallback, hasParked,
  of: id => parts.get(id) ?? { funded: new Map(), refused: new Map(), skipped: new Map(), requiredLimit: { ...zero(), tokens: null } },
  dryGroupLimit: ({ groupId, limit }) => {
   const prefix = prefixes.get(groupId);
   if (prefix === undefined) return { funded: new Set(), refused: new Map() };
   // A later group cannot affect an earlier group's admissions. Its residual share can affect grant size only.
   const trial = admitFundingGroup(prefix.group, limit, prefix.spend.map(b => ({ ...b })));
   return { funded: new Set(trial.ready.map(d => d.candidate.workId)), refused: trial.refused };
  },
 });
 if (store.dispatchBlocked) return result("control-recovery-required");
 const spendBinders = new Map<string, Binder>(), ready: Demand[] = [];
 for (const group of fundingGroups(store, at, options)) {
  const { id, skipped } = group;
  hasParked ||= group.hasParked;
  const limit = options.groupLimitOverride?.groupId === id ? options.groupLimitOverride.limit : group.limit;
  evaluated.add(id);
  const spend = group.caps.map(cap => {
   const key = `${cap.scope}:${cap.period}`;
   let binder = spendBinders.get(key);
   if (binder === undefined) {
    binder = { cause: "spend-cap", remaining: cap.headroom, candidates: 0, cap };
    spendBinders.set(key, binder);
   }
   return binder;
  });
  if (options.includeParked === true || options.forRead && group.candidates.length > 0) {
   prefixes.set(id, { group, spend: spend.map(b => ({ ...b })) });
  }
  const admitted = admitFundingGroup(group, limit, spend);
  parts.set(id, { funded: new Map(), refused: admitted.refused, skipped, requiredLimit: admitted.required });
  for (const demand of admitted.ready) ready.push(demand);
 }
 for (const { groupId, candidate, binders } of ready) {
  const { allowance, minimum, fixed, workId } = candidate;
  let tokens = allowance.grant.work.tokens;
  if (!fixed) {
   let extra = tokens === null ? null : Math.max(0, tokens - minimum);
   for (const b of binders) {
    const share = Math.floor(Math.max(0, b.remaining) / b.candidates);
    extra = extra === null ? share : Math.min(extra, share);
   }
   tokens = extra === null ? null : minimum + extra;
   for (const b of binders) { b.remaining -= extra!; b.candidates--; }
  }
  parts.get(groupId)!.funded.set(workId, { workItemId: workId, reason: "funded", allowance: {
   ...allowance, bindingCauses: [...allowance.bindingCauses, ...new Set(binders.map(b => b.cause))],
   grant: { ...allowance.grant, work: { ...allowance.grant.work, tokens } },
  } });
 }
 return result("task-budget-unavailable");
}
/** Display-only: what a claim would fund each task at the current group limit. */
export interface FundingPreviewRow { taskId:string; authoredTokens:number|null; fundableTokens:number|null; reason:string|null; minimumTokens?:number; expectation?:boolean; taskCapTokens?:number; warning?:"budget-slice-zero" }
/**
 * Issue #212: the authored work allocation is a request, not a grant. The group's stored reservation holds the goal-review
 * allocation from the draft on (planImport.ts writes it, and every proposal edit keeps it), so this is the claim-time calculation
 * before confirmation too.
 */
export function fundingPreview(store:ControlStore,groupId:string,at:number):FundingPreviewRow[] {
 // Tester #291 (follow-up J): decideFundedAllowance answers task-budget-unavailable for every task or group it skips, so a
 // running group's preview said "funds nothing" for tasks that were running. The preview names the reason first -- display
 // only (ruling #212); the claim's own semantics are unchanged.
 const group=readGroup(store,groupId);
 const groupReason=group.stopped||store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(groupId)?"group-stopped"
  :store.db.prepare("SELECT id FROM recovery_blockers WHERE group_id=?").get(groupId)?"recovery-blocked":null;
 const taskReason=(work:{workItemId:string;status:string}):string|null=>groupReason??(["done","completed"].includes(work.status)?"task-done"
  :store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(groupId,work.workItemId)||work.status==="active"?"task-active":null);
 let solution: ReturnType<typeof jointFunding> | undefined;
 return allWork(store,groupId).sort((a,b)=>a.workItemId<b.workItemId?-1:a.workItemId>b.workItemId?1:0).flatMap(work=>{
  if(work.kind!=="task"||work.taskId===null)return [];
  const authored=budgetAmountSchema.parse(work.grant.work);
  // #291: an expectation-model task without a person's hard cap has no per-task token ceiling, including a
  // finite authored amount on a stripped/imported optional-policy task. Claim-time shares are display data.
  const model=expectationModelApplies(group),taskCapTokens=model?hardCapOf(work):null;
  const expectation=expectationModelApplies(group)&&taskCapTokens===null;
  const cap=taskCapTokens===null?{}:{taskCapTokens};
  const named=taskReason(work);
  if(named!==null)return [{taskId:work.taskId,authoredTokens:authored.tokens,fundableTokens:null,reason:named,...(expectation?{expectation}:{}),...cap}];
  solution??=jointFunding(store,at,{previewGroupId:groupId});
  const { funded, refused }=solution.of(groupId),fallback=solution.fallback;
  const decision:FundedDecision=funded.get(work.workItemId)??refused.get(work.workItemId)??{allowance:null,workItemId:work.workItemId,reason:fallback};
  // The claim's generic skip reason still names the task's real state where the preview can see it (#291).
  const reason=decision.allowance===null&&decision.reason==="task-budget-unavailable"?previewSkipReason(store,groupId,work):decision.allowance===null?decision.reason:null;
  const fundable=decision.allowance?.grant.work.tokens??null;
  // Tester #479: a candidate the group's headroom leaves nothing for -- refused for group budget, or funded only its
  // 1-token minimum (no share) -- is named, as a dependency wait is; only-add, the reason is unchanged.
  const sliceZero=reason==="group-budget-unavailable"||(reason===null&&fundable!==null&&fundable<=1&&hasOptionalTaskPolicy(store,groupId,work.workItemId));
  return [{taskId:work.taskId,authoredTokens:authored.tokens,fundableTokens:fundable,reason,...(expectation?{expectation}:{}),...cap,...(decision.minimumTokens===undefined?{}:{minimumTokens:decision.minimumTokens}),...(sliceZero?{warning:"budget-slice-zero" as const}:{})}];
 });
}

/**
 * Tester #479 (controller decision; reopens ruling #212 only for this): the group limit pays the goal-review allocation and
 * every task's handoff allocation first; what is left is split evenly across the concurrent candidates (the split above is
 * unchanged). Σ of those authored allocations above a finite limit is a pure arithmetic contradiction: `group confirm`
 * refuses it as `limit-below-allocations` unless a person accepts the shortfall. Null: no finite limit, so nothing to check.
 * Equal is not above.
 */
export function authoredAllocationTokens(proposal:{allocations:ReadonlyArray<{ownerKind:string;bucket:string;amount:{tokens:number|null}}>}):{goalReviewTokens:number;handoffTokens:number;allocationTokens:number} {
 let goalReviewTokens=0,handoffTokens=0;
 for(const a of proposal.allocations){
  if(typeof a.amount.tokens!=="number")continue;
  if(a.ownerKind==="goal-review")goalReviewTokens+=a.amount.tokens;
  else if(a.ownerKind==="task"&&a.bucket==="handoff")handoffTokens+=a.amount.tokens;
 }
 return {goalReviewTokens,handoffTokens,allocationTokens:goalReviewTokens+handoffTokens};
}
export interface LimitWarning { code:"limit-below-allocations"|"lane-below-expected"|"limit-below-forecast"; message:string }
export interface LimitCheck { limitTokens:number; goalReviewTokens:number; handoffTokens:number; allocationTokens:number; lanes:number; laneTokens:number|null; largestExpected:{taskId:string;tokens:number}|null;
 /** Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: what the group's work is expected to cost (costForecast.ts); null when unknown. */
 forecast:GroupForecast|null; warnings:LimitWarning[] }
const thousands=(n:number):string=>n.toLocaleString("en-US");
/**
 * Tester #479: the arithmetic `proposal show` and `group confirm` (CLI and Web) print beside the funding preview -- (a) the
 * authored allocations above the limit, (b) an expectation above that task's currently offered share. The largest share
 * and largest expectation are independent descriptive facts. Display only, like the preview (ruling #212).
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S4): before confirm the expectations and the
 * forecast read the preview reference (what confirm would freeze now), so the check says something before it matters;
 * (c) a finite limit below the group's forecast is `limit-below-forecast` -- still display only.
 */
export function limitCheck(store:ControlStore,groupId:string,rows:readonly FundingPreviewRow[]):LimitCheck|null {
 const group=readGroup(store,groupId);
 const limitTokens=(group.limit as {tokens:number|null}).tokens;
 if(limitTokens===null||!store.db.prepare("SELECT group_id FROM budget_proposals WHERE group_id=?").get(groupId))return null;
 const proposal=readBudgetProposal(store,groupId);
 const sums=authoredAllocationTokens(proposal);
 const preview=previewCostReference(store,groupId,group,proposal.state);
 const funded=new Map<string,number>();
 let laneTokens:number|null=null;
 for(const row of rows)if(row.reason===null&&row.fundableTokens!==null){
  funded.set(row.taskId,row.fundableTokens);
  laneTokens=laneTokens===null?row.fundableTokens:Math.max(laneTokens,row.fundableTokens);
 }
 let largestExpected:{taskId:string;tokens:number}|null=null;
 let underfunded:{taskId:string;tokens:number;offer:number}|null=null;
 const works=allWork(store,groupId);
 const expectations=expectationModelApplies(group)?groupTaskExpectations(store,groupId,works,preview===undefined?undefined:{reference:preview,legacyDefault:false}):null;
 for(const work of works){
  if(work.kind!=="task"||work.taskId===null||["done","completed"].includes(work.status))continue;
  const expected=expectations?.get(work)?.tokens;
  if(expected===undefined)continue;
  if(largestExpected===null||expected>largestExpected.tokens)largestExpected={taskId:work.taskId,tokens:expected};
  const offer=funded.get(work.taskId);
  if(offer!==undefined&&expected>offer&&(underfunded===null||expected>underfunded.tokens))underfunded={taskId:work.taskId,tokens:expected,offer};
 }
 const first=`the limit ${thousands(limitTokens)} pays goal-review (${thousands(sums.goalReviewTokens)}) and handoffs (${thousands(sums.handoffTokens)}) first; current offers also account for existing reservations and applicable caps`;
 const lane=laneTokens===null?"no lane can be funded now":`largest share now: ${thousands(laneTokens)} (${funded.size} concurrent candidate${funded.size===1?"":"s"})`;
 const warnings:LimitWarning[]=[];
 if(sums.allocationTokens>limitTokens)warnings.push({code:"limit-below-allocations",message:`allocations ${thousands(sums.allocationTokens)} > limit ${thousands(limitTokens)}; ${first}; ${lane}`});
 if(underfunded!==null)warnings.push({code:"lane-below-expected",message:`task ${underfunded.taskId} expects ${thousands(underfunded.tokens)} tokens > the ${thousands(underfunded.offer)} a claim gets now; ${first}; ${lane}`});
 const forecast=groupForecast(store,groupId,preview===undefined?costReferenceOf(group):preview,{group:group as never,works:works as never});
 if(forecast!==null&&limitTokens<forecast.tokens)warnings.push({code:"limit-below-forecast",message:`limit ${thousands(limitTokens)} < the ${thousands(forecast.tokens)} this group is expected to need (${forecastBasisText(forecast.basis)}); tasks will park at the cap before the work is done`});
 return {limitTokens,...sums,lanes:funded.size,laneTokens,largestExpected,forecast,warnings};
}

/** What a forecast was priced from, in a warning's words. */
export const forecastBasisText=(basis:GroupForecast["basis"]):string=>basis==="peers"?"the mean of this group's finished tasks":basis==="history"?"this repository's finished tasks":"the amounts persons set";
/** #291 display-only: the reason a ready task's claim would still be skipped, named from the same facts the claim reads. */
function previewSkipReason(store:ControlStore,groupId:string,work:{workItemId:string;status:string;dependsOn:string[];grant:{work:unknown};fundingReleased?:boolean}):string {
 if(groupUsageUnknown(store,groupId))return "usage-unknown";
 if(work.dependsOn.some((dep)=>!dependencyReady(store,groupId,dep)))return "dependencies-pending";
 if(!["ready","continuing","draft","pending"].includes(work.status))return "not-ready";
 const fixed=!hasOptionalTaskPolicy(store,groupId,work.workItemId),authored=budgetAmountSchema.parse(work.grant.work);
 const observed=inheritedWorkUsage(store,groupId,work.workItemId,allowanceSourceId(work));
 if(observed===null)return "usage-unknown";
 const remaining=fixed?authored:remainingBudget(withTopUp(authored,topUpSum(store,groupId,work.workItemId,null)),observed);
 if(remaining.tokens===0||remaining.activeMs===0||remaining.attempts===0||remaining.sessions===0)return "no-remaining-grant";
 if(work.fundingReleased===true)return "no-group-headroom";
 return "task-budget-unavailable";
}
/** Null commitments have their own record; never encode them as a finite sentinel. */
export function persistFundedAllowance(store:ControlStore,runId:string,groupId:string,workId:string,allowance:ClaimAllowance):void {
 const { runAccounting: _accounting, legacyNoStartHoldRunId: _oldHold, ...policy } = allowance;
 store.db.prepare("INSERT INTO funded_allowances VALUES (?,?,?,?)").run(runId,groupId,workId,JSON.stringify(policy));
}

/**
 * `preRead` (poll bench bound, session 86352010): the run's work item body and the bodies of the work item's earlier runs
 * (rowid order) when the caller already holds them (the group view's read snapshot), so a view of N runs does no per-run
 * work_items or runs read; absent, they are read here. Same checks either way.
 */
export function readFundedAllowance(store:ControlStore,run:{runId:string;groupId:string;workItemId:string;grant:unknown;tokenPolicy?:unknown;savedRecovery?:unknown;mode?:unknown;recoveryOf?:unknown;generation?:number;configHash?:string;commandId?:string;ownerToken?:string} & RunAttemptAccounting,preRead?:{work:{taskId:string|null;grant:{work:unknown}};earlierRuns:readonly unknown[]}):FundedAllowance|null {
 if(run.savedRecovery!==undefined){
  const record=savedRecoverySchema.parse(run.savedRecovery),admission=savedResultAdmissionSchema.parse(JSON.parse(settlementArtifact(store,record.admission).toString())),funding=record.funding;
  const policy=recoveryPolicyAuthoritySchema.parse(JSON.parse(settlementArtifact(store,funding.historicalPolicy.authority).toString()));
  const source=store.db.prepare("SELECT body FROM runs WHERE id=?").get(record.recoveryOf.sourceRunId);if(!source)throw new ControlError("recovery-blocked","saved-result-funding-source");
  const frozen=JSON.parse(readCanonicalRecord(store,admission.contractHash));if(frozen.schema!=="orca-derived-contract-record-v1"||sha256Canonical(frozen)!==admission.contractHash)throw new ControlError("recovery-blocked","saved-result-frozen-policy");
  const old=JSON.parse(String(source.body));const work=preRead?.work??readWork(store,run.groupId,run.workItemId);
  if(run.mode!=="verify-saved-result"||!settlementSame(run.recoveryOf,record.recoveryOf)||!settlementSame(admission.funding,funding)||!settlementSame(admission.recoveryOf,record.recoveryOf)||!settlementSame(admission.claim,{runId:run.runId,generation:run.generation,commandId:run.commandId,ownerToken:run.ownerToken,configHash:run.configHash})||admission.revision!==record.revision
   ||funding.reservation.runId!==run.runId||funding.reservation.revision!==record.revision||!settlementSame(funding.freshGrant,run.grant)||policy.sourceRunId!==old.runId||policy.groupId!==run.groupId||policy.workItemId!==run.workItemId||policy.contractHash!==admission.contractHash
   ||policy.accountingMode!==funding.historicalPolicy.accountingMode||!settlementSame(policy.authoredWork,funding.historicalPolicy.authoredWork)||!settlementSame(policy.authoredWork,funding.kind==="optional-cumulative-v1"?withTopUp(frozen.confirmedGrant.work,topUpSum(store,run.groupId,run.workItemId,run.runId)):frozen.confirmedGrant.work)
   ||hasOptionalTaskPolicy(store,run.groupId,run.workItemId)!==(funding.kind==="optional-cumulative-v1"))throw new ControlError("recovery-blocked","saved-result-funding-identity");
  for(const bucket of ["work","handoff"] as const){const expected=`allocation-${sha256Canonical({runId:run.runId,revision:record.revision,groupId:run.groupId,taskId:work.taskId,bucket,grant:funding.freshGrant[bucket]})}`;
   if(funding.reservation[bucket==="work"?"workAllocationId":"handoffAllocationId"]!==expected)throw new ControlError("recovery-blocked","saved-result-reservation-identity");}
  for(const d of ["tokens","activeMs","attempts","sessions"] as const){const fresh=funding.freshGrant.work[d],total=fresh===null?null:funding.inheritedUsage[d]+fresh;if(total!==null&&!Number.isSafeInteger(total)||funding.fundedTotal[d]!==total)throw new ControlError("recovery-blocked","saved-result-funded-total");}
  return {grant:funding.freshGrant,authoredTokenCeiling:funding.historicalPolicy.authoredWork.tokens,inheritedUsage:funding.inheritedUsage,bindingCauses:run.tokenPolicy?(run.tokenPolicy as TokenPolicy).bindingCauses:["task"]};
 }

 const row=store.db.prepare("SELECT group_id,work_item_id,body FROM funded_allowances WHERE run_id=?").get(run.runId);
 if(!row){if(run.tokenPolicy!==undefined)throw new ControlError("recovery-blocked","funded-allowance-missing");return null;}
 const parsed=tokenPolicySchema.extend({grant:grantSchema}).safeParse(JSON.parse(String(row.body)));
 if(!parsed.success||row.group_id!==run.groupId||row.work_item_id!==run.workItemId||!canonicalBytes(parsed.data.grant).equals(canonicalBytes(run.grant)))throw new ControlError("recovery-blocked","funded-allowance-identity");
 // Retry work top-up spec 2026-11-06 §2 "Ordering": only the top-ups retried from a run before this one apply to it.
 const work=preRead?.work??readWork(store,run.groupId,run.workItemId),authored=withTopUp(budgetAmountSchema.parse(work.grant.work),topUpSum(store,run.groupId,run.workItemId,run.runId));
 if(parsed.data.authoredTokenCeiling!==authored.tokens)throw new ControlError("recovery-blocked","funded-authored-policy");
 let inherited=zero();
 const earlier=preRead?.earlierRuns??store.db.prepare("SELECT body FROM runs WHERE group_id=? AND work_item_id=? AND rowid<(SELECT rowid FROM runs WHERE id=?) ORDER BY rowid").all(run.groupId,run.workItemId,run.runId).map(row=>JSON.parse(String(row.body)));
 for(const previous of earlier){
  const source=previous as {unknown:{work:boolean;handoff:boolean};cumulative:{work:Amount};usageSettlement?:unknown};if(source.unknown.work||source.unknown.handoff)throw new ControlError("recovery-blocked","funded-unknown-lineage");
  inherited=add(inherited,amountSchema.parse(lineageWorkUsage(source)));
 }
 if (run.attemptAccounting === PROJECTED_ATTEMPTS) {
  const { usage, latest } = actualLineage(earlier as LineageRun[], inherited);
  const predecessor = projectedPredecessor(run);
  if (predecessor !== null && (latest === null || latest.runId !== predecessor || latest.groupId !== run.groupId
    || latest.workItemId !== run.workItemId || !isOverlapSource(latest) || usage.attempts === 0))
   throw new ControlError("recovery-blocked", "funded-resume-attempt-predecessor");
  inherited = providerInheritance(usage, predecessor !== null);
 } else {
  inherited = { ...inherited, attempts: inherited.attempts - legacyResumedAttempts([...earlier, run]) };
 }
 if(!canonicalBytes(inherited).equals(canonicalBytes(parsed.data.inheritedUsage)))throw new ControlError("recovery-blocked","funded-lineage");
 const remaining=remainingBudget(authored,inherited),actual=parsed.data.grant.work;
 // Tester #307 (follow-up J): an expectation-model group's task run has no work-token grant whatever its authored ceiling --
 // its live ceiling bounds it (webDispatch.ts createStartingRun nulls both the grant and this allowance's). Null there is
 // that claim's shape, not an over-grant.
 // Read only on that combination (a finite authored ceiling, a null grant), so no other run pays for the group read.
 const overGranted=remaining.tokens!==null&&(actual.tokens===null?!expectationModelApplies(readGroup(store,run.groupId)):actual.tokens>remaining.tokens);
 if(overGranted||["activeMs","attempts","sessions"].some(d=>actual[d as keyof Amount]!==remaining[d as keyof Amount]))throw new ControlError("recovery-blocked","funded-grant-authority");
 const {grant,...policy}=parsed.data;
 if(run.tokenPolicy!==undefined&&!canonicalBytes(policy).equals(canonicalBytes(run.tokenPolicy)))throw new ControlError("recovery-blocked","funded-policy-identity");
 return parsed.data;
}

/**
 * Validate complete saved lineage before releasing a stopped allowance for automatic renewal.
 * `ceiling` (#478, spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.1 "Saved-state rules", §5.2): the live-ceiling stop
 * whose terminal candidate carries the continuation. Its saved state mirrors ccloop's reader (`savedCeilingStateSchema`):
 * no waitingCause, `exhausted`, the same stop (cause group or pause-line), the real token remainder (an integer or null,
 * known or unlimited), any attempts remaining, and a plan with no rejection to carry only for attempt 1's plan cut mid-call.
 */
export async function validateAllowanceCheckpoint(store:ControlStore,candidate:Candidate,envelope:StartEnvelope,ceiling?:{cause:string;phase:string;at:string}):Promise<void> {
 const bad=()=>{throw new ControlError("resume-handoff-invalid","allowance-evidence");};
 if(envelope.protocol!==4||!envelope.tokenPolicy||candidate.result!=="partial"||candidate.missing.length||candidate.unresolvedRequestIds.length)bad();
 const packet=packetSchema.parse(JSON.parse((await readArtifact(store,candidate.handoff)).toString()));
 for(const key of ["groupId","workItemId","taskId","runId","generation","graphVersion","targetVersion"] as const)if(packet.identity[key]!==envelope.claim[key])bad();
 const continuation=packet.allowanceContinuation;
 if(!continuation||!packet.acceptedContract||packet.contractHash!==envelope.contractHash||packet.usageHighWater!==candidate.usageHighWater)bad();
 const refs=[packet.acceptedContract!,continuation!.state,continuation!.usage,...[continuation!.plan,continuation!.execution,continuation!.verification].filter(r=>r!==null)];
 for(const ref of refs){if(!packet.artifacts.some(r=>r.artifactId===ref.artifactId&&r.hash===ref.hash)||!candidate.artifacts.some(r=>r.artifactId===ref.artifactId&&r.hash===ref.hash))bad();await readArtifact(store,ref);}
 if(envelope.work.kind!=="loop"||!canonicalBytes(JSON.parse((await readArtifact(store,packet.acceptedContract!)).toString())).equals(canonicalBytes(envelope.work.contract)))bad();
 const saved=JSON.parse((await readArtifact(store,continuation!.state)).toString());
 if(saved.allowanceNextPhase!==continuation!.nextPhase)bad();
 let planWithoutRejection=false;
 if(ceiling===undefined){
  if(saved.waitingCause!=="token-allowance"||saved.budgetSnapshot?.tokenRemainingStatus!=="known"||saved.budgetSnapshot?.tokenBudgetRemaining!==0)bad();
 }else{
  const remaining=saved.budgetSnapshot?.tokenBudgetRemaining,stop=saved.liveCeilingStop;
  if(saved.waitingCause!==undefined||saved.status!=="exhausted"||!["group","pause-line"].includes(ceiling.cause)||stop?.cause!==ceiling.cause||stop?.phase!==ceiling.phase||stop?.at!==ceiling.at
   ||!["known","unlimited"].includes(saved.budgetSnapshot?.tokenRemainingStatus)||!(remaining===null||Number.isSafeInteger(remaining)&&remaining>=0)
   ||!(Number.isSafeInteger(saved.budgetSnapshot?.attemptsRemaining)&&saved.budgetSnapshot.attemptsRemaining>=0))bad();
  planWithoutRejection=stop.phase==="plan"&&stop.at==="mid-call"&&saved.currentAttempt===1;
 }
 if(continuation!.nextPhase==="execute"&&!continuation!.plan||continuation!.nextPhase==="verify"&&(!continuation!.plan||!continuation!.execution)||continuation!.nextPhase==="plan"&&!continuation!.verification&&!planWithoutRejection)bad();
 const ledger=JSON.parse((await readArtifact(store,continuation!.usage)).toString());
 if(ledger.protocol!==1||ledger.nextSeq!==candidate.usageHighWater||!Array.isArray(ledger.events)||ledger.events.length!==ledger.nextSeq-1)bad();
 let last:Amount|null=null;
 for(const [index,event] of ledger.events.entries()){
  if(event.runId!==candidate.runId||event.generation!==candidate.generation||event.eventSeq!==index+1)bad();
  if(event.bucket==="work"){if(event.cumulative===null)bad();last=amountSchema.parse(event.cumulative);}
 }
 const row=store.db.prepare("SELECT body FROM runs WHERE id=?").get(candidate.runId);if(!row)bad();
 const run=JSON.parse(String(row!.body));
 if(last===null||!canonicalBytes(last).equals(canonicalBytes(run.cumulative.work))||!canonicalBytes(last).equals(canonicalBytes(ledger.totals.work)))bad();
}

/** An explicit nullable task edit may switch unstarted mutable bookkeeping; paid historical work is never reinterpreted. */
export function enableOptionalTokenPolicy(store:ControlStore,groupId:string):void {
 if(hasTokenPolicy(store,groupId))return;
 if(store.db.prepare("SELECT r.id FROM runs r JOIN work_items w ON w.group_id=r.group_id AND w.id=r.work_item_id WHERE r.group_id=? AND json_extract(w.body,'$.kind')='task' LIMIT 1").get(groupId))throw new ControlError("grant-amendment-unsupported","historical-task-policy-already-started");
 const group=readGroup(store,groupId);saveTokenPolicy(store,groupId,"",group.limit.tokens);
 for(const work of allWork(store,groupId))if(work.kind==="task")saveTokenPolicy(store,groupId,work.workItemId,work.grant.work.tokens);
}

// Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: costForecast.ts's store adapter (here, beside limitCheck,
// because this module already reads the group, its work items and its proposal).
/** A person's token amount on a task's stored body (forecast reads hard caps too); a body that does not validate gives none. */
function intentTokensOf(work: unknown): number | null {
  try {
    const intent = tokenIntentOf(work);
    return intent !== null && (intent.provenance === "human" || intent.provenance === "system") ? intent.tokens : null;
  } catch { return null; }
}

/** What a caller already holds, so the adapter reads nothing twice (the views pass their read snapshot's facts). */
export interface ForecastReads {
  /** The group's stored body (used, reviewRemaining). */
  group?: { used?: { tokens?: unknown }; reviewRemaining?: { tokens?: unknown } };
  /** The group's task work bodies (kind, status, taskId, tokenIntent). */
  works?: ReadonlyArray<{ kind?: unknown; status?: unknown; taskId?: unknown; workItemId?: unknown }>;
  /** A task's known work tokens and whether any of its runs' usage is unknown. */
  usedOf?: (workItemId: string) => TaskUse;
  /** The group's budget proposal body, when the caller already read it (state, allocations). */
  proposal?: { state?: unknown; allocations?: unknown };
}

/**
 * The store adapter: the group's forecast under `reference` (its frozen one, or before confirm the preview). Reads the
 * group, its work items, its proposal's allocations and its runs once each, unless the caller passes them. Null when a task
 * is unpriced, or when the group has no proposal yet (a requirement still clarifying).
 */
export function groupForecast(store: ControlStore, groupId: string, reference: ForecastReference | null, reads: ForecastReads = {}): GroupForecast | null {
  // One row, read leniently (no plan or contract reads: the polled card calls this): a proposal that does not parse prices
  // nothing; its own reads name it.
  // Review M3: a caller that already read the proposal passes it, so this reads no row.
  let proposal: { state?: unknown; allocations?: Array<{ ownerKind?: unknown; ownerId?: unknown; bucket?: unknown; amount?: { tokens?: unknown } }> };
  if (reads.proposal !== undefined) proposal = reads.proposal as typeof proposal;
  else {
    const row = store.db.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId);
    if (row === undefined) return null;
    try { proposal = JSON.parse(String(row.body)); } catch { return null; }
  }
  if (!Array.isArray(proposal?.allocations)) return null;
  const group = reads.group ?? readGroup(store, groupId) as unknown as NonNullable<ForecastReads["group"]>;
  const works = reads.works ?? allWork(store, groupId) as unknown as NonNullable<ForecastReads["works"]>;
  const usedOf = reads.usedOf ?? storedWorkUsed(store, groupId);
  const handoff = new Map<string, number>();
  let reviewAllocation = 0;
  for (const a of proposal.allocations) {
    const tokens = numberOr0(a.amount?.tokens);
    if (a.ownerKind === "task" && a.bucket === "handoff" && typeof a.ownerId === "string") handoff.set(a.ownerId, tokens);
    else if (a.ownerKind === "goal-review") reviewAllocation += tokens;
  }
  // Before confirm the allocation is what review will get; after, the group's own remainder (spent as review claims).
  const reviewRemaining = proposal.state === "confirmed" ? numberOr0(group.reviewRemaining?.tokens) : reviewAllocation;
  const tasks: ForecastTask[] = [];
  for (const work of works) {
    if (work.kind !== "task" || typeof work.taskId !== "string") continue;
    const id = typeof work.workItemId === "string" ? work.workItemId : work.taskId;
    const use = usedOf(id);
    tasks.push({ finished: FORECAST_FINISHED.has(String(work.status)), intentTokens: intentTokensOf(work), workUsed: use.tokens, useUnknown: use.unknown, handoffTokens: handoff.get(work.taskId) ?? 0 });
  }
  return forecastNeed({ tasks, usedTokens: numberOr0(group.used?.tokens), reviewRemainingTokens: reviewRemaining, reference });
}
const numberOr0 = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;

/**
 * Each work item's use from its stored runs, one query: the known runs' work tokens, and `unknown` when any run's usage is
 * unknown, only approximate, or its body does not parse (review M2: the known part still counts, as a lower bound).
 */
function storedWorkUsed(store: ControlStore, groupId: string): (workItemId: string) => TaskUse {
  const used = new Map<string, TaskUse>();
  for (const row of store.db.prepare("SELECT work_item_id, body FROM runs WHERE group_id=?").all(groupId)) {
    const id = String(row.work_item_id);
    let run: { unknown?: { work?: boolean }; usageApproximate?: unknown; cumulative?: { work?: { tokens?: number } } } | null;
    try { run = JSON.parse(String(row.body)); } catch { run = null; }
    const prior = used.get(id) ?? NO_USE;
    used.set(id, run === null || run.unknown?.work === true || run.usageApproximate !== undefined
      ? { tokens: prior.tokens, unknown: true }
      : { tokens: prior.tokens + (run.cumulative?.work?.tokens ?? 0), unknown: prior.unknown });
  }
  return (workItemId) => used.get(workItemId) ?? NO_USE;
}
