import { finiteCommitment, remainingBudget } from "./tokenPolicy.js";
import { z } from "zod";
import type { ControlStore } from "./store.js";
import type { UsageEvent } from "./types.js";
import { ControlError } from "./errors.js";
import { amountSchema, idSchema, safeInteger } from "./schema.js";
import { dimensions, hashPayload } from "./commands.js";
import { add, componentMin, isTerminalRunState, readRun, saveRun, subtract, syncWebBudget } from "./budget.js";
import { readGroup, saveGroup } from "./queries.js";
import { bookUsageDelta, byModelSchema } from "./usageLedger.js";
import { growForEstimateOverrun } from "./estimateOverrun.js";
import { boundingCeilingOf, syncCeilingReserve } from "./liveCeiling.js";
import { noteOverExpectation } from "./overExpectation.js";
const eventSchema=z.object({runId:idSchema,generation:safeInteger.positive(),eventSeq:safeInteger.positive(),bucket:z.enum(["work","handoff"]),cumulative:amountSchema.nullable(),source:z.object({artifactId:idSchema,hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),byModel:byModelSchema.nullable().optional(),phase:z.enum(["plan","execute","verify","setup"]).optional()}).strict();
/** Accounts spec §5.1: `appliedAt` (ms) stamps the usage-ledger rows this call books; callers with a clock pass it. */
export function recordUsage(store:ControlStore,event:UsageEvent,appliedAt:number=Date.now()):{applied:boolean;highWater:number} {
  eventSchema.parse(event);const hash=hashPayload(event);
  return store.transaction(()=>{
    const run=readRun(store,event.runId);
    if(event.generation!==run.generation) throw new ControlError("run-generation-conflict");
    const prior=store.db.prepare("SELECT payload_hash FROM usage_events WHERE run_id=? AND seq=?").get(event.runId,event.eventSeq);
    if(prior){
      if(prior.payload_hash!==hash) throw new ControlError("usage-event-conflict");
      return {applied:false,highWater:run.highWater};
    }
    if((run as {usageSettlement?:unknown}).usageSettlement!==undefined) throw new ControlError("run-usage-settled");
    if(isTerminalRunState(run.state)) throw new ControlError("run-already-settled");
    store.db.prepare("INSERT INTO usage_events VALUES (?,?,?,?)").run(event.runId,event.eventSeq,hash,JSON.stringify(event));
    const group=readGroup(store,run.groupId);
    for(;;){
      const row=store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq=?").get(event.runId,run.highWater+1);
      if(!row) break;
      const next=JSON.parse(String(row.body)) as UsageEvent;
      if(next.cumulative===null) run.unknown[next.bucket]=true;
      else {
        const delta=subtract(next.cumulative,run.cumulative[next.bucket]);
        bookUsageDelta(store,{run:run as typeof run&{phase?:string;purpose?:string},groupBody:group as unknown as Record<string,unknown>,event:next,deltaTokens:delta.tokens,appliedAt});
        const released=componentMin(delta,finiteCommitment(run.remaining[next.bucket]));
        group.used=add(group.used,delta);group.reserved=subtract(group.reserved,released);
        if(next.bucket==="work")run.remaining.work=remainingBudget(run.grant.work,next.cumulative);
        else run.remaining.handoff=subtract(run.remaining.handoff,released);
        run.cumulative[next.bucket]=next.cumulative;run.unknown[next.bucket]=false;
        if(dimensions.some(k=>run.grant[next.bucket][k]!==null && next.cumulative![k]>run.grant[next.bucket][k]!)) {
          run.breaches.push(next.eventSeq);
          // N1 DR18: on a clarifying group the claim-time fit is the cap; a breach is recorded on the run only.
          // Tester round 2 spec §4.2.1 (ruling H1): an estimate run's breach is recorded on the run only, too -- it is
          // advice, and never changes the group's status. §4.2.5 (N3): its non-token excess grows the group's limit.
          const estimateRun=(run as {phase?:string}).phase==="estimate";
          // Quota rest probe spec 2026-11-06 §2 "No over-grant block": a probe's breach is recorded on the run only.
          const probeRun=(run as {phase?:string;purpose?:string}).phase==="single-call"&&(run as {purpose?:string}).purpose==="quota-probe";
          if(estimateRun)growForEstimateOverrun(store,group as never,run,next.eventSeq,appliedAt);
          // Session 3cfc2e73 D2 (spec 2026-11-05 §3.2): a Web group with no token limit is not blocked by any dimension's
          // breach -- the breach stays recorded on the run (RunViewV1.overGrant). A limited group still blocks.
          const unlimitedWeb="planHash" in group&&(group as {limit?:{tokens?:number|null}}).limit?.tokens===null;
          if((group as {status?:string}).status!=="clarifying"&&!estimateRun&&!probeRun&&!unlimitedWeb){if("planHash" in group)group.status="blocked";else group.stopped=true;}
        }
      }
      run.highWater=next.eventSeq;
    }
    // Tester follow-up G spec §2.1 (plan O2): booked work releases the part of the run's live ceiling it used.
    if(boundingCeilingOf(run)!==null)syncCeilingReserve(store,group,run);
    syncWebBudget(store,group,run);
    if(group.budgetVersion===Number.MAX_SAFE_INTEGER)throw new ControlError("numeric-overflow");
    group.budgetVersion=Number(BigInt(group.budgetVersion)+1n);saveGroup(store,group);saveRun(store,run);
    // Tester follow-up G spec §2.4 (plan O6), spec 2026-12-21 D3: the first booking over the task's expectation is recorded
    // once -- after the run is saved, since the rule reads the group's stored runs.
    noteOverExpectation(store,group,run,appliedAt);
    store.db.prepare("INSERT INTO outbox VALUES (?, 'group-handoff', ?, 0) ON CONFLICT(id) DO NOTHING").run(`group-handoff:${group.groupId}:budget:${group.revision}:${group.budgetVersion}`,JSON.stringify({groupId:group.groupId,revision:group.revision,budgetVersion:group.budgetVersion}));
    return {applied:true,highWater:run.highWater};
  });
}
