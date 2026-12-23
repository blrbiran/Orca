import { endLeftBehindGroupCalls } from "./groupCallEnd.js";
import type { ControlStore } from "./store.js";
import type { ExecutionPort } from "./executionPort.js";
import { reconcileStart, deliverSchedulerWakes, type WakeHandlers } from "./dispatch.js";
import { isSingleCallRun, isWebWorkRun } from "./webDispatch.js";
import { isTerminalRunState, readGroupBody, readRun, type RunRecord } from "./budget.js";
import { retiredEstimateIdentity } from "./singleCall.js";
import { readCommittedCheckpoint,verifyCandidateArtifacts,repairAcceptedWork } from "./checkpoints.js";
import { pendingPublicationsSql, publishPending } from "./projection.js";
import { cleanupCommittedRun } from "./cleanup.js";
import { ControlService } from "./service.js";
import { collectControlled,disposeControlled,confirmLanding } from "./schedulerBridge.js";
import { acquireRepoLock } from "../scheduler/repoLock.js";
import { saveGroupBody } from "./stopIntent.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { recordActivity } from "./activity.js";
import { idSchema, type DispatchObligation } from "./schema.js";

/**
 * Issue-fixes spec §3.2 (2), invariant S1: a `shutdown` stop intent whose frozen set is empty froze nothing; it is the dead
 * end an older Orca left on idle groups. Each is deleted and its group un-stopped, in one transaction of its own. The
 * command revision is not advanced (recovery changes projection state, not command revision); the projection advances
 * once per healed group and one `stop-cleared` activity row records why. An empty frozen set has no requests or
 * outboxes, so crash-after-commit redelivery of a real shutdown is unaffected.
 */
function healEmptyShutdownIntents(store:ControlStore):void {
 store.transaction(()=>{
  for(const row of store.db.prepare("SELECT group_id,body FROM stop_intents WHERE mode='shutdown' ORDER BY group_id").all()) {
   const frozen=(JSON.parse(String(row.body)) as {frozenRunIds?:unknown[]}).frozenRunIds;
   if(!Array.isArray(frozen)||frozen.length!==0)continue;
   const groupId=String(row.group_id);
   store.db.prepare("DELETE FROM stop_intents WHERE group_id=?").run(groupId);
   const group=readGroupBody(store,groupId);group.stopped=false;saveGroupBody(store,group);
   recordProjectionChange(store,[groupId]);
   recordActivity(store,{groupId,kind:"stop-cleared",body:{reason:"empty-shutdown-intent"}});
  }
 });
}

/** Recovery never creates a replacement run or executes a Git merge. */
export async function recoverControl(store:ControlStore,port:ExecutionPort,wakes?:{handlers:WakeHandlers},options:{driverOwnsWebRuns?:boolean}={}):Promise<{blockedRunIds:string[];replayedProjectionIds:string[];pendingWakeIds:string[]}> {
 const release=store.beginOperation();
 try {
 const before=store.dispatchObligations;
 store.assertOwner();
 const runtimeReasons=()=>store.dispatchObligations.filter(item=>item.reason==="attempt-evidence-unresolved");
 store.dispatchObligations=[...runtimeReasons(),{groupId:null,runId:null,reason:"recovery-checking"}];
 const blockerGroups=():Set<string>=>new Set(store.db.prepare("SELECT group_id FROM recovery_blockers WHERE group_id IS NOT NULL").all().map((row)=>String(row.group_id)));
 const groupsBefore=blockerGroups();
 for(const item of before) if(item.groupId!==null) groupsBefore.add(item.groupId);
 const service=new ControlService(store,port),blocked=new Set<string>();
 const reasons=new Map<string,DispatchObligation>();
 const runOwner=store.db.prepare("SELECT group_id FROM runs WHERE id=?");
 const groupExists=store.db.prepare("SELECT 1 FROM groups WHERE id=?");
 const safeId=(value:unknown):string|null=>{const id=idSchema.safeParse(value);return id.success?id.data:null;};
 const note=(reason:DispatchObligation["reason"],runId:string|null=null,groupId:unknown=null)=>{
  if(runId!==null) blocked.add(runId);
  const owner=safeId(runId===null?groupId:runOwner.get(runId)?.group_id);
  const item={reason,runId:safeId(runId),groupId:owner!==null&&groupExists.get(owner)!==undefined?owner:null};
  reasons.set(JSON.stringify(item),item);
 };
 const readRunRow=store.db.prepare("SELECT group_id,work_item_id,generation,active,body FROM runs WHERE id=?");
 const newerUsage=store.db.prepare("SELECT 1 FROM usage_events WHERE run_id=? AND seq>? LIMIT 1");
 for(const row of store.db.prepare("SELECT id,body FROM outbox WHERE kind='landing' AND delivered=0").all()) {
  let lock;
  let runIds:string[]=[];
  try {
   const intent=JSON.parse(String(row.body));
   if(Array.isArray(intent.runIds)) runIds=intent.runIds.filter((id:unknown):id is string=>typeof id==="string");
   lock=await acquireRepoLock(intent.repo);
   if(await confirmLanding(service,String(row.id),intent))continue;
  } catch { /* No landing was proved. */ } finally {await lock?.release();}
  if(runIds.length===0) note("landing-unresolved");
  else for(const id of runIds) note("landing-unresolved",id);
 }
 for(const row of store.db.prepare("SELECT id FROM runs ORDER BY rowid").all()) {
  const runId=String(row.id);
  try {
   const stored=readRunRow.get(runId);
   if(stored===undefined) {note("run-unreadable",runId);continue;}
   let run:RunRecord & {phase?:unknown};
   try {run=JSON.parse(String(stored.body));} catch {note("run-unreadable",runId);continue;}
   if(run===null||typeof run!=="object"||run.runId!==runId||run.groupId!==stored.group_id||run.workItemId!==stored.work_item_id||run.generation!==stored.generation) {
    note("run-unreadable",runId);continue;
   }
   if(run.phase==="estimate") {
    // Migration retired the provider path, not the history. A stale work claim cannot stand in for retirement proof.
    if(stored.active!==0||!retiredEstimateIdentity(run)||!isTerminalRunState(run.state)||run.unknown?.work!==false
      ||run.unknown?.handoff!==false||!Number.isSafeInteger(run.highWater)||run.highWater<0||newerUsage.get(runId,run.highWater)) note("retired-estimate-unproved",runId);
    continue;
   }
   // The configured driver still owns its ordinary work and single calls by claim evidence.
   if(options.driverOwnsWebRuns && (run.phase==="work"&&isWebWorkRun(store,runId)||run.phase==="single-call"&&isSingleCallRun(store,runId))) continue;
   if(run.checkpointId) await verifyCandidateArtifacts(store,await readCommittedCheckpoint(store,runId));
   if(run.state==="settled") {await repairAcceptedWork(store,runId);continue;}
   if(!store.db.prepare("SELECT id FROM outbox WHERE id=? AND kind='start'").get("start:"+runId)) {note("start-intent-missing",runId);continue;}
   await reconcileStart(store,port,runId);run=readRun(store,runId);
   if(run.state==="unknown") {note("execution-unresolved",runId);continue;}
   const report=await collectControlled(service,runId);
   if(!report.terminal) {note("execution-unresolved",runId);continue;}
   await disposeControlled(service,{runId,workdir:report.terminal.sourceDir,outcome:report.terminal.outcome,attemptSha:report.terminal.attemptSha},
    {keepBecause:"recovery preserves source unless cleanup was durably authorized"});
   if(readRun(store,runId).state!=="settled")note("execution-unresolved",runId);
  }catch(error){
   note("execution-unresolved",runId);
   store.transaction(()=>store.db.prepare("INSERT INTO outbox VALUES (?, 'recovery-error', ?, 0) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run("recovery-error:"+runId,JSON.stringify({runId,error:error instanceof Error?error.message:String(error)})));
  }
 }
 const pending=store.db.prepare(pendingPublicationsSql).all();
 const delivered=store.db.prepare("SELECT delivered FROM outbox WHERE id=?");
 try{await publishPending(store);}catch{
  for(const row of store.db.prepare(pendingPublicationsSql).all()) {
   let input:{groupId?:unknown;runId?:unknown}|null=null;
   try{input=JSON.parse(String(row.body));}catch{/* The publication still blocks without a readable owner. */}
   note("publication-unresolved",safeId(input?.runId),input?.groupId);
  }
  if(![...reasons.values()].some(item=>item.reason==="publication-unresolved"))note("publication-unresolved");
 }
 const replayedProjectionIds=pending.filter(row=>row.kind==="projection"&&delivered.get(String(row.id))?.delivered===1).map(row=>String(row.id));
 for(const row of store.db.prepare("SELECT body FROM outbox WHERE kind='cleanup' AND delivered=0").all()) {
  let input:{runId:string;sourceDir:string};
  try{input=JSON.parse(String(row.body));if(input===null||typeof input.runId!=="string"||typeof input.sourceDir!=="string")throw Error("cleanup-intent-invalid");}
  catch{note("cleanup-unresolved");continue;}
  if(blocked.has(input.runId))continue;
  try{await cleanupCommittedRun(store,input.runId,input.sourceDir);}catch{note("cleanup-unresolved",input.runId);}
 }
 healEmptyShutdownIntents(store);
 endLeftBehindGroupCalls(store);
 for(const item of runtimeReasons()){reasons.set(JSON.stringify(item),item);if(item.runId!==null)blocked.add(item.runId);}
 const after=[...reasons.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 // The overview's projection cursor must move with a recovered group obligation.
 const groupsAfter=blockerGroups();
 for(const item of after) if(item.groupId!==null)groupsAfter.add(item.groupId);
 if((before.length>0)!==(after.length>0)||[...groupsAfter].some((groupId)=>!groupsBefore.has(groupId))||[...groupsBefore].some(groupId=>!groupsAfter.has(groupId))) {
  const moved=[...new Set([...groupsBefore,...groupsAfter])].filter(id=>groupExists.get(id)!==undefined);
  if(moved.length>0)recordProjectionChange(store,moved);
 }
 store.dispatchObligations=after;
 // Pending wakes are the durable record of an intent the crashed scheduler never
 // carried out; they are drained only after this process owns the store and the
 // run walk has decided whether dispatch is safe.
 const delivery=wakes?await deliverSchedulerWakes(store,wakes.handlers):{deferred:[] as string[]};
 return {blockedRunIds:[...blocked].sort(),replayedProjectionIds,pendingWakeIds:delivery.deferred};
 } finally {release();}
}
