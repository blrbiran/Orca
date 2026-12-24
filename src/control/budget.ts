import { allocateFundedAllowance, hasOptionalTaskPolicy, persistFundedAllowance } from "./fundedAllowance.js";
import { tokenProofCovers, type BudgetAmount } from "./tokenPolicy.js";
import { controlGraph } from "./graph.js";
import { randomUUID } from "node:crypto";
import { hasValidUsageSettlement } from "./usageSettlement.js";
import type { ControlStore } from "./store.js";
import type { Amount, BudgetMode, Claim, ClaimInput, StopProof, WorkInput } from "./types.js";
import { ControlError } from "./errors.js";
import { amountSchema, safeInteger, workSchema } from "./schema.js";
import { capabilityViewSchema, type CapabilityViewV1 } from "./webProtocol.js";
import { applyCommand, dimensions, fits, zero } from "./commands.js";
import { readGroup, readWork, saveGroup, saveWork, allWork, readBudgetProposal, type BudgetProposalRecord, type GroupRecord } from "./queries.js";
import { canonicalBytes } from "./canonicalJson.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { noteRunWrite } from "./activity.js";
import { writeGroupBody } from "./groupWrites.js";
import { clarifyingLedger } from "./requirementRecords.js";
// readRun and RunRecord live in the leaf runRecord.ts (#644); re-exported so callers keep importing them from here.
import { readRun, type RunRecord } from "./runRecord.js";
import { groupWorkCommitment, projectedPredecessor } from "./runAttemptAccounting.js";
export { readRun, type RunRecord };
export function saveRun(store:ControlStore,run:RunRecord):void {
  // Issue-fixes spec §5.2: a state change writes its activity row (and endedAt) in this same transaction.
  noteRunWrite(store,run);
  const body=JSON.stringify(run);
  const changed=store.db.prepare("UPDATE runs SET body=? WHERE id=? AND body<>?").run(body,run.runId,body).changes;
  if(changed===0) {
    if(!store.db.prepare("SELECT id FROM runs WHERE id=?").get(run.runId))throw new ControlError("run-not-found");
    return;
  }
  recordProjectionChange(store,[run.groupId]);
}
export function add(a:Amount,b:Amount):Amount {
  amountSchema.parse(a);amountSchema.parse(b);
  const result={...a};for(const k of dimensions) {
    const value=BigInt(a[k])+BigInt(b[k]);
    if(value>BigInt(Number.MAX_SAFE_INTEGER))throw new ControlError("budget-overflow");
    result[k]=Number(value);
  }
  return result;
}
// Moved to the leaf budgetBalance.ts (survey 2026-11-17 item 11; subtract with migration 29, which releases a grant
// before any ControlStore exists); re-exported so callers keep importing them from here.
import { budgetBalance, setCommitted, subtract } from "./budgetBalance.js";
export { budgetBalance, subtract };
export function isTerminalRunState(state:string):boolean {
  return state==="settled" || ["failed-before-provider","settled-recoverable","settled-restartable","settled-unrecoverable","settled-failed"].includes(state);
}
/** Synchronize Web projections inside the existing usage transaction. */
/** `currentRun` is the run whose usage is being booked, null for run-less usage (integration spec §7). */
export function syncWebBudget(store:ControlStore,group:GroupRecord,currentRun:RunRecord|null):void {
  // N1 spec §4.1 (DR18, plan F3): a clarifying group keeps the Web ledger mirror without a proposal.
  if((group as {status?:string}).status==="clarifying"){syncRequirementLedger(store,group,currentRun);return;}
  if(!("planHash" in group))return;
  const proposal=readBudgetProposal(store,group.groupId),{reserve,deficit}=budgetBalance(group.limit,group.used,group.reserved);
  const usageUnknown=groupUsageUnknown(store,group.groupId,currentRun);
  Object.assign(group,{ledger:{groupLimit:group.limit,used:group.used,committedRemaining:group.reserved,explicitUnallocatedReserve:reserve,budgetDeficit:deficit,usageUnknown}});
  proposal.explicitUnallocatedReserve=reserve;
  const allocation=proposal.allocations.find(a=>a.ownerKind==="reserve");
  if(!allocation)throw new ControlError("recovery-blocked");allocation.amount=reserve;
  store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(canonicalBytes(proposal).toString("utf8"),group.groupId);
}
/** Any run of the group with unknown or not-yet-applied usage makes the group's usage unknown. */
export function groupUsageUnknown(store:ControlStore,groupId:string,currentRun:RunRecord|null = null):boolean {
  let usageUnknown=false;
  for(const row of store.db.prepare("SELECT id,body FROM runs WHERE group_id=?").all(groupId)){
    const run=currentRun!==null&&String(row.id)===currentRun.runId?currentRun:JSON.parse(String(row.body)) as RunRecord;
    if(!run.unknown||run.unknown.work||run.unknown.handoff||store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(run.runId,run.highWater))usageUnknown=true;
  }
  return usageUnknown;
}
/** N1 spec §4.1 (DR18): the clarifying group's ledger mirror after a usage booking (PR-I5: clarifyingLedger computes it). */
export function syncRequirementLedger(store:ControlStore,group:GroupRecord,currentRun:RunRecord|null):void {
  Object.assign(group,{ledger:clarifyingLedger(group.limit,group.used,group.reserved,groupUsageUnknown(store,group.groupId,currentRun))});
}
export function componentMin(a:Amount,b:Amount):Amount {
  return {tokens:Math.min(a.tokens,b.tokens),activeMs:Math.min(a.activeMs,b.activeMs),attempts:Math.min(a.attempts,b.attempts),sessions:Math.min(a.sessions,b.sessions)};
}
export function assertCapabilities(mode:BudgetMode,c:CapabilityViewV1,actualWorkTokens:number|null=0):void {
  if(!capabilityViewSchema.safeParse(c).success) throw new ControlError("control-capability-unsupported");
  if(c.usageObservation==="unavailable" || c.budgetEnforcement==="unavailable" || c.handoffControl!=="durable" || c.handoffExecution===null) throw new ControlError("control-capability-unsupported");
  // Backlog #11(a) (Orca handoff §9.1): strict needs the proof to bound tokens, as probeBlocksDispatch, profiledCapabilities and the estimator's gate already require.
  if(mode==="strict" && (c.budgetEnforcement!=="bounded" || !tokenProofCovers(c,actualWorkTokens))) throw new ControlError("control-capability-unsupported");
}
export function claimWork(store:ControlStore,input:ClaimInput, preparedWork?:WorkInput):Claim {
  const {groupId,workItemId,graphVersion,targetVersion,capabilities,executionProfile,handoffProfile,...meta}=input;
  safeInteger.parse(graphVersion);safeInteger.parse(targetVersion);
  return applyCommand(store,groupId,meta,{verb:"claim",workItemId,graphVersion,targetVersion,capabilities,executionProfile:executionProfile??null,handoffProfile:handoffProfile??null,...(preparedWork?{preparedWork}: {})},()=>{
    if(store.dispatchBlocked) throw new ControlError("control-recovery-required");
    const group=readGroup(store,groupId);
    if("planHash" in group && group.status!=="running")throw new ControlError("group-state-invalid");
    if(preparedWork) {
      workSchema.parse(preparedWork);
      if(preparedWork.kind!=="reconcile" || preparedWork.workItemId!==workItemId || targetVersion!==1) throw new ControlError("reconcile-registration-invalid");
      controlGraph([...allWork(store,groupId),preparedWork]);
      store.db.prepare("INSERT INTO work_items VALUES (?,?,?,?)").run(groupId,workItemId,1,JSON.stringify({...preparedWork,targetVersion:1,status:"ready"}));
    }
    const work=readWork(store,groupId,workItemId);
    if(group.graphVersion!==graphVersion) throw new ControlError("graph-version-conflict");
    if(work.targetVersion!==targetVersion) throw new ControlError("target-version-conflict");
    const allocation=work.kind==="task"&&hasOptionalTaskPolicy(store,groupId,workItemId)?allocateFundedAllowance(store,groupId,workItemId,store.now()):undefined;
    assertCapabilities(group.budgetMode??"strict",capabilities,allocation?allocation.grant.work.tokens:0);
    if(work.kind==="handoff") {
      const parent=readRun(store,work.parentRunId);
      if(parent.groupId!==groupId || parent.taskId!==work.taskId || parent.state==="settled" || parent.configHash!==work.configHash || parent.handoffWorkItemId) throw new ControlError("handoff-parent-invalid");
      if(!fits(work.grant.handoff,zero(),parent.remaining.handoff) || dimensions.some(k=>work.grant.work[k]!==0)) throw new ControlError("handoff-budget-unavailable");
      parent.handoffWorkItemId=workItemId;saveRun(store,parent);
      return {groupId:parent.groupId,workItemId:parent.workItemId,taskId:parent.taskId,runId:parent.runId,generation:parent.generation,graphVersion:parent.graphVersion,targetVersion:parent.targetVersion,commandId:parent.commandId,configHash:parent.configHash,agent:parent.agent,grant:parent.grant,ownerToken:parent.ownerToken};
    }
    if(group.stopped) throw new ControlError("group-stopped");
    if(group.deadlineAt && Date.now()>=Date.parse(group.deadlineAt)) throw new ControlError("group-deadline-expired");
    if(work.status==="done") throw new ControlError("work-already-done");
    for(const id of work.dependsOn) if(readWork(store,groupId,id).status!=="done") throw new ControlError("dependency-not-done");
    if(store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(groupId,workItemId)) throw new ControlError("work-already-active");
    if(allocation===null)throw new ControlError("group-budget-unavailable","funded-allowance");
    const grant=allocation?.grant??work.grant;
    const accounting = allocation?.runAccounting;
    // The caller-driven bridge lets its caller supply the start envelope; unlike Web A2 it cannot bind a projected claim
    // to the predecessor's committed checkpoint. It may claim fresh work, but cannot spend that predecessor's slot.
    if (accounting?.resumesAttemptOf !== undefined) throw new ControlError("recovery-blocked", "resume-attempt-requires-web-dispatch");
    const total=add(groupWorkCommitment(grant.work, 0, false),grant.handoff);
    if(work.kind==="goal-review") {
      if(!fits(group.used,group.reserved,group.limit)) throw new ControlError("group-budget-unavailable");
      if(!fits(total,zero(),group.reviewRemaining)) throw new ControlError("group-review-budget-unavailable");
      group.reviewRemaining=subtract(group.reviewRemaining,total);
    } else {
      const reserved=add(group.reserved,total);
      if(!fits(group.used,reserved,group.limit)) throw new ControlError("group-budget-unavailable");
      group.reserved=reserved;
    }
    const claim:Claim={groupId,workItemId,taskId:work.taskId,runId:"run-"+randomUUID(),generation:1,graphVersion,targetVersion,commandId:meta.commandId,configHash:work.configHash,agent:work.agent,grant,ownerToken:randomUUID()};
    const run:RunRecord={...claim,...accounting,...(executionProfile?{executionProfile}:{}),...(handoffProfile?{handoffProfile}:{}),executionId:null,state:"claimed",checkpointId:null,recoverable:false,remaining:structuredClone(grant),cumulative:{work:zero(),handoff:zero()},unknown:{work:true,handoff:true},highWater:0,breaches:[],handoffWorkItemId:null};
    store.db.prepare("INSERT INTO runs VALUES (?,?,?,?,1,?)").run(claim.runId,groupId,workItemId,1,JSON.stringify(run));
    if(allocation)persistFundedAllowance(store,claim.runId,groupId,workItemId,allocation);
    work.status="running";saveWork(store,groupId,work);
    group.status="running";group.budgetVersion++;saveGroup(store,group);return claim;
  });
}
/** Numeric counters begin at zero, but zero consumption must be observed. */
export function hasObservedUsage(store:ControlStore,run:Pick<RunRecord,"runId"|"highWater"|"unknown"> & {usageSettlement?:unknown}):boolean {
 if(run.usageSettlement!==undefined) return hasValidUsageSettlement(store,run as never);
 if(run.unknown.work||run.unknown.handoff) return false;
 const observed=new Set<string>();
 for(const row of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq<=?").all(run.runId,run.highWater)) {
  const event=JSON.parse(String(row.body));if(event.cumulative!==null)observed.add(event.bucket);
 }
 return observed.has("work") && observed.has("handoff");
}
/** Only call inside the candidate commit transaction, after artifact validation. */
export function releaseRunReserve(store:ControlStore,id:string,proof:StopProof):void {
  const run=readRun(store,id);
  if(run.state==="settled") return;
  if(!proof || proof.isolated!==true || proof.executionId!==run.executionId || proof.generation!==run.generation || run.unknown.work || run.unknown.handoff || !hasObservedUsage(store,run)) throw new ControlError("run-stop-unconfirmed");
  if(store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(id,run.highWater)) throw new ControlError("usage-gap");
  const group=readGroup(store,run.groupId);
  if("planHash" in group){
    // Execution driver deviation D2 (measured): a Web run keeps `remaining == max(grant-cumulative,0)`,
    // which the read model checks on every run, so its unspent grant is released through the Web
    // ledger's own path -- allocation terminal, reserve given back with every mirror in step -- the
    // same one `terminaliseRun` (stopIntent.ts) uses.
    run.state="settled";saveRun(store,run);store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(id);
    setAllocationStates(store,run.groupId,run.workItemId,"terminal");
    releaseCommitment(store,run.groupId,runGroupCommitment(run));
    return;
  }
  group.reserved=subtract(group.reserved,runGroupCommitment(run));
  group.budgetVersion++;run.remaining={work:zero(),handoff:zero()};run.state="settled";
  saveGroup(store,group);saveRun(store,run);store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(id);
}
export type GroupBody = {
  groupId: string;
  status: string;
  stopped: boolean;
  used: Amount;
  reserved: Amount;
  limit: BudgetAmount;
  ledger: {
    groupLimit: BudgetAmount;
    used: Amount;
    committedRemaining: Amount;
    explicitUnallocatedReserve: BudgetAmount;
    budgetDeficit: Amount;
    usageUnknown: boolean;
  };
  [key: string]: unknown;
};

export const same = (left: unknown, right: unknown): boolean => canonicalBytes(left).compare(canonicalBytes(right)) === 0;

export function blocked(detail: string): never {
  throw new ControlError("recovery-blocked", detail);
}

export function readGroupBody(store: ControlStore, groupId: string): GroupBody {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (!row) throw new ControlError("group-not-found");
  const group = JSON.parse(String(row.body)) as GroupBody;
  if (group.groupId !== groupId || !same(group.used, group.ledger.used) || !same(group.reserved, group.ledger.committedRemaining)
    || !same(group.limit, group.ledger.groupLimit)) return blocked("group-ledger-mirror");
  return group;
}

export function setAllocationStates(
  store: ControlStore,
  groupId: string,
  ownerId: string,
  state: BudgetProposalRecord["allocations"][number]["state"],
  amounts?: { work: Amount; handoff: Amount },
): void {
  if (["held", "continuing", "terminal"].includes(state)) {
    const row = store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(groupId, ownerId);
    const work = row && JSON.parse(String(row.body)) as (ReturnType<typeof readWork> & { retryGrantSourceRunId?: string }) | undefined;
    if (work?.retryGrantSourceRunId !== undefined) { delete work.retryGrantSourceRunId; saveWork(store, groupId, work); }
  }
  const proposal = readBudgetProposal(store, groupId);
  let changed = false;
  for (const allocation of proposal.allocations) {
    if (allocation.ownerKind !== "task" || allocation.ownerId !== ownerId) continue;
    const amount = amounts?.[allocation.bucket as "work" | "handoff"];
    if (amount && dimensions.some(d => allocation.amount[d] !== amount[d])) { allocation.amount = { ...amount }; changed = true; }
    if (allocation.state !== state) { allocation.state = state; changed = true; }
  }
  if (!changed) return;
  store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(canonicalBytes(proposal).toString("utf8"), groupId);
  recordProjectionChange(store, [groupId]);
}

export function runGroupCommitment(run: {
  remaining: { work: BudgetAmount; handoff: Amount };
  cumulative: { work: { attempts: number } };
}): Amount {
  return add(groupWorkCommitment(run.remaining.work, run.cumulative.work.attempts, projectedPredecessor(run) !== null), run.remaining.handoff);
}

/** Give the group reserve back for a commitment that has ended, keeping every ledger mirror in sync. */
export function releaseCommitment(store: ControlStore, groupId: string, released: Amount): void {
  moveCommitment(store, groupId, (reserved) => subtract(reserved, released));
}

/**
 * Issue fixes spec §4.2(2): commit part of the group reserve again -- retry-task re-reserves the task's grant after
 * releasing its failed run's remainder -- keeping every ledger mirror in sync. The caller has checked the reserve covers it.
 */
export function reserveCommitment(store: ControlStore, groupId: string, reserved: Amount): void {
  moveCommitment(store, groupId, (current) => add(current, reserved));
}

/**
 * Spec 2026-12-24-review-spends-its-reserve N1: the reserve keeps the tasks from using the review's tokens; once a review is
 * claimed every task is done, so all of it goes back to the group's rest, which funds the call. No write when it is empty.
 */
export function releaseReviewReserve(store: ControlStore, groupId: string): void {
  const kept = reviewRemainingOf(readGroupBody(store, groupId));
  if (dimensions.every((d) => kept[d] === 0)) return;
  moveCommitment(store, groupId, (reserved) => subtract(reserved, kept), zero());
}

/**
 * N2: a fix task competes with the review that follows it, so the reserve is kept again up to its allocation -- in tokens at
 * most half of the rest, so that it never starves the fix it waits for; nothing while the rest is not known.
 */
export function keepReviewReserve(store: ControlStore, groupId: string): void {
  const group = readGroupBody(store, groupId), kept = reviewRemainingOf(group);
  if (group.ledger.usageUnknown) return;
  const allocation = readBudgetProposal(store, groupId).allocations.find((a) => a.ownerKind === "goal-review");
  if (allocation === undefined) return;
  const rest = group.ledger.explicitUnallocatedReserve, more = zero();
  for (const d of dimensions) {
    const free = rest[d] === null ? Number.MAX_SAFE_INTEGER : d === "tokens" ? Math.floor(rest[d] / 2) : rest[d];
    more[d] = Math.max(0, Math.min((allocation.amount[d] ?? 0) - kept[d], free));
  }
  if (dimensions.every((d) => more[d] === 0)) return;
  moveCommitment(store, groupId, (reserved) => add(reserved, more), add(kept, more));
}
const reviewRemainingOf = (group: GroupBody): Amount => (group.reviewRemaining as Amount | undefined) ?? zero();

/**
 * The one ledger write all of these share: the group's committed amount (and, when it is what moved, the review reserve),
 * then every mirror recomputed from it.
 */
function moveCommitment(store: ControlStore, groupId: string, next: (reserved: Amount) => Amount, reviewRemaining?: Amount): void {
  const group = readGroupBody(store, groupId);
  if (reviewRemaining !== undefined) group.reviewRemaining = reviewRemaining;
  const proposal = readBudgetProposal(store, groupId);
  if (!setCommitted(group, proposal, next(group.reserved))) return blocked("reserve-allocation-missing");
  writeGroupBody(store, groupId, JSON.stringify(group));
  store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(canonicalBytes(proposal).toString("utf8"), groupId);
  recordProjectionChange(store, [groupId]);
}
