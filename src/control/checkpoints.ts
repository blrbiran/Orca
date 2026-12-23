import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { existsSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { ControlStore } from "./store.js";
import type { Candidate, ArtifactRef } from "./types.js";
import { ControlError } from "./errors.js";
import { readArtifact } from "./archive.js";
import { verifyAnySnapshot } from "./snapshotV2.js";
import { readRun, releaseRunReserve, saveRun, hasObservedUsage } from "./budget.js";
import { readGroup, readWork, saveGroup, saveWork } from "./queries.js";
import { privateDirectory, syncDirectory, assertRegular } from "./paths.js";
import { candidateSchema } from "./schema.js";
import { hashPayload } from "./commands.js";
import { canonicalBytes } from "./canonicalJson.js";
import { committedCheckpoint } from "./committedCheckpoint.js";
export interface CommitDependencies {
 afterArchive?:()=>Promise<void>;
 afterTransaction?:()=>Promise<void>;
 /** Optional atomic settlement transition; invoked only after known usage and stop proof. */
 onSettled?:(store:ControlStore,candidate:Candidate)=>void;
 admit?<T>(operation:()=>Promise<T>):Promise<T>;
 /** Change-sized runs §7.2 (P2): the target a v2 snapshot is verified in. */
 resolveRepository?:()=>string;
}
function assertIdentity(store:ControlStore,c:Candidate):void {
 const r=readRun(store,c.runId),g=readGroup(store,c.groupId),w=readWork(store,c.groupId,c.workItemId);
 if(r.groupId!==c.groupId || r.workItemId!==c.workItemId || r.taskId!==c.taskId || r.generation!==c.generation || r.graphVersion!==c.graphVersion || g.graphVersion!==c.graphVersion || r.targetVersion!==c.targetVersion || w.targetVersion!==c.targetVersion) throw new ControlError("checkpoint-identity-conflict");
 if(c.usageHighWater!==r.highWater) throw new ControlError("checkpoint-usage-high-water");
}
// Change-sized runs spec 2026-11-19 §7.2 (P2): a v2 snapshot is verified in its target when the caller passes a handle on it
// (the driver's commits), and at the artifact level when it does not (recovery.ts, cleanup.ts, readCommittedCheckpoint).
export async function verifyCandidateArtifacts(store:ControlStore,c:Candidate,resolveRepository?:()=>string):Promise<void> {
 for(const ref of c.artifacts) await readArtifact(store,ref);
 await readArtifact(store,c.handoff);
 if(c.snapshot){await readArtifact(store,c.snapshot);if(c.result==="complete") await verifyAnySnapshot(store,c.snapshot,resolveRepository);}
 else if(c.result==="complete") throw new ControlError("snapshot-required");
 for(const row of store.db.prepare("SELECT body FROM usage_events WHERE run_id=? AND seq<=?").all(c.runId,c.usageHighWater)) {
  const event=JSON.parse(String(row.body));await readArtifact(store,event.source);
 }
 if(c.stopProof){
  const raw=JSON.parse((await readArtifact(store,c.stopProof.source)).toString());const r=readRun(store,c.runId);
  if(raw.isolated!==true || raw.executionId!==c.stopProof.executionId || raw.generation!==c.stopProof.generation || r.executionId!==raw.executionId || r.generation!==raw.generation) throw new ControlError("run-stop-unconfirmed");
 }
}
export async function acceptanceEvidence(store:ControlStore,runId:string):Promise<boolean> {
 const row=store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='acceptance'").get("acceptance:"+runId);
 if(!row) return false;const record=JSON.parse(String(row.body));
 const proof=JSON.parse((await readArtifact(store,record.source as ArtifactRef)).toString());
 if(!(record.runId===runId && record.accepted===true && proof.runId===runId && proof.checksPassed===true)) return false;
 if(proof.landing==="landed") return true;
 // No-change completion (2026-11-08): the acceptance must carry the same proof C measured and recorded on this run.
 // The comparison is over the canonical bytes of the whole proof, so it binds the attempt, both trees, the frozen
 // contract hash and the check list together; anything a caller invents fails it. An invented landing, a foreign
 // attempt, or a proof the run does not hold is not acceptance.
 if(proof.landing!=="no-change" || typeof proof.noChange!=="object" || proof.noChange===null) return false;
 const body=store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
 if(!body) return false;
 const drive=(JSON.parse(String(body.body)) as {drive?:{noChange?:unknown}|null}).drive;
 if(drive===undefined || drive===null || drive.noChange===undefined || drive.noChange===null) return false;
 return canonicalBytes(drive.noChange).toString()===canonicalBytes(proof.noChange).toString();
}
/** The atomic staging write of persistCheckpoint: a fsynced private temp file, renamed into place by the caller. */
async function writeCheckpointStaging(dir:string,bytes:Buffer):Promise<string> {
 const temp=join(dir,".staging-"+randomUUID());
 const file=await open(temp,"wx",0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
 return temp;
}
/**
 * Tester #717: the one checkpoint writer (commitCandidate's, and the handoff settle's in driverHandoff.ts). Its file is
 * the immutable identity of the checkpoint: the row's body is these bytes and its hash is their sha256, which every
 * reader checks through committedCheckpoint. Idempotent on an equal candidate: an existing file holding the same
 * candidate -- in this writer's form, or the canonicalBytes form the handoff settle wrote before 2026-12-19 -- is
 * the checkpoint, its own bytes kept; a different valid candidate under the id is checkpoint-id-conflict.
 */
export async function persistCheckpoint(store:ControlStore,candidate:Candidate):Promise<{checkpointId:string;hash:string;body:string}> {
 const c=candidateSchema.parse(candidate);
 const dir=privateDirectory(join(store.stateDir,"checkpoints",c.runId)),path=join(dir,c.checkpointId+".json");
 const bytes=Buffer.from(JSON.stringify(c));
 const stored=(file:Buffer)=>({checkpointId:c.checkpointId,hash:createHash("sha256").update(file).digest("hex"),body:file.toString("utf8")});
 const temp=await writeCheckpointStaging(dir,bytes);
 let published=false;
 try {
  // The service owns this directory. Keep the final existence check and rename in
  // one synchronous section so concurrent commits cannot replace immutable IDs.
  store.assertOwner();
  if(existsSync(path)) {
   assertRegular(path);const previous=readFileSync(path);
   if(previous.equals(bytes)) return stored(bytes);
   let parsed:unknown,valid=false;try{parsed=JSON.parse(previous.toString());valid=true;}catch{}
   if(valid&&hashPayload(parsed)===hashPayload(c)) return stored(previous);
   if(store.db.prepare("SELECT id FROM checkpoints WHERE id=?").get(c.checkpointId)) throw new ControlError("checkpoint-id-conflict");
   if(valid) throw new ControlError("checkpoint-id-conflict");
   // Retain evidence from pre-atomic writers without treating a torn file as a
   // committed checkpoint or allowing replacement of a different valid object.
   renameSync(path,join(dir,".interrupted-"+randomUUID()));
  }
  renameSync(temp,path);published=true;syncDirectory(dir);
  return stored(bytes);
 } finally {
  if(!published){try{unlinkSync(temp);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}}
 }
}
export async function commitCandidate(store:ControlStore,c:Candidate,deps:CommitDependencies={}):Promise<{checkpointId:string;hash:string}> {
 c=candidateSchema.parse(c);
 await verifyCandidateArtifacts(store,c,deps.resolveRepository);
 const accepted=await acceptanceEvidence(store,c.runId);
 const commit=async()=>{
 const {body,...reference}=await persistCheckpoint(store,c);await deps.afterArchive?.();
 return store.transaction(()=>{
  const previous=store.db.prepare("SELECT hash,body FROM checkpoints WHERE id=?").get(c.checkpointId);
  if(previous){if(previous.hash!==reference.hash || hashPayload(JSON.parse(String(previous.body)))!==hashPayload(c)) throw new ControlError("checkpoint-id-conflict");return reference;}
  assertIdentity(store,c);let run=readRun(store,c.runId);
  if(run.state==="settled") throw new ControlError("checkpoint-run-settled");
  const pending=store.db.prepare("SELECT seq FROM usage_events WHERE run_id=? AND seq>?").get(c.runId,run.highWater);
  const settled=!!c.stopProof && c.unresolvedRequestIds.length===0 && !pending && !run.unknown.work && !run.unknown.handoff && hasObservedUsage(store,run);
  store.db.prepare("INSERT INTO checkpoints VALUES (?,?,?,?)").run(c.checkpointId,c.runId,reference.hash,body);
  if(settled) releaseRunReserve(store,c.runId,c.stopProof!);
  run=readRun(store,c.runId);run.checkpointId=c.checkpointId;
  // Ruling (2026-09-22, §6.3 correction): `recoverable` answers one question -- can this
  // checkpoint be continued from -- and a settled run whose dirty snapshot arrived complete can,
  // even when the task stopped before finishing. Whether the task *finished* is `completed`.
  // The two were one boolean, which made §6.3's continuation unreachable by construction: only a
  // finished task could be `recoverable`, and a finished task is never the predecessor to continue.
  const continuable=settled && c.missing.length===0 && !!c.snapshot;
  // Group dead ends spec 2026-12-23 D9: evidence the snapshot could not hold (a submodule, an unresolved LFS pointer) makes
  // it uncontinuable, not unfinished: `accepted` below is the proof that this run's checks passed and its change landed.
  const completed=settled && (continuable ? c.result==="complete" : c.missing.length>0 && c.terminalOutcome==="succeeded");
  run.recoverable=continuable;saveRun(store,run);
  const work=readWork(store,c.groupId,c.workItemId);work.status=completed && accepted ? "done":"blocked";
  saveWork(store,c.groupId,work);
  // Final review I1 (controller ruling, 2026-09-25): a Web group blocked by a budget breach (usage.ts) stays
  // blocked through a settle; `review` would re-open it to dispatch, and that block is its only brake.
  const group=readGroup(store,c.groupId);if(!("planHash" in group && group.status==="blocked"))group.status="review";saveGroup(store,group);
  if(settled)deps.onSettled?.(store,c);
  store.db.prepare("INSERT INTO outbox VALUES (?, 'projection', ?, 0)").run("projection:"+c.checkpointId,JSON.stringify({runId:c.runId,...reference}));
  const taskCheckpointRefs=[] as Array<{taskId:string;checkpointId:string;checkpointHash:string}>;const seen=new Set<string>();
  for(const row of store.db.prepare("SELECT body FROM runs WHERE group_id=? ORDER BY rowid DESC").all(c.groupId)){const value=JSON.parse(String(row.body));if(!value.taskId||!value.checkpointId||seen.has(value.taskId))continue;seen.add(value.taskId);const checkpoint=store.db.prepare("SELECT hash FROM checkpoints WHERE id=? AND run_id=?").get(value.checkpointId,value.runId);if(checkpoint)taskCheckpointRefs.push({taskId:value.taskId,checkpointId:value.checkpointId,checkpointHash:String(checkpoint.hash)});}
  taskCheckpointRefs.sort((a,b)=>a.taskId.localeCompare(b.taskId));
  if(c.taskId)store.db.prepare("INSERT INTO outbox VALUES (?, 'task-handoff', ?, 0)").run(`task-handoff:${c.groupId}:${c.taskId}:${c.checkpointId}`,JSON.stringify({groupId:c.groupId,taskId:c.taskId,runId:c.runId,checkpointId:c.checkpointId,checkpointHash:reference.hash}));
  const groupCheckpointId=hashPayload({groupId:c.groupId,revision:group.revision,budgetVersion:group.budgetVersion,taskCheckpointRefs});
  store.db.prepare("INSERT INTO outbox VALUES (?, 'group-handoff', ?, 0) ON CONFLICT(id) DO NOTHING").run(`group-handoff:${c.groupId}:${groupCheckpointId}`,JSON.stringify({groupId:c.groupId,groupCheckpointId,revision:group.revision,budgetVersion:group.budgetVersion,taskCheckpointRefs}));
  return reference;
 });};
 const result=await (deps.admit?deps.admit(commit):commit());
 await deps.afterTransaction?.();return result;
}
// A file fsynced before a crash but not yet entered in the DB is evidence, not a committed checkpoint.
// Its exact bytes may finish the original transaction after the candidate and its artifacts are checked again.
export function readUncommittedCheckpoint(store:ControlStore,runId:string,checkpointId:string):Candidate|null {
 if(store.db.prepare("SELECT id FROM checkpoints WHERE id=? AND run_id=?").get(checkpointId,runId))return null;
 const path=join(store.stateDir,"checkpoints",runId,checkpointId+".json");
 if(!existsSync(path))return null;
 assertRegular(path);
 let candidate:Candidate;
 try{candidate=candidateSchema.parse(JSON.parse(readFileSync(path,"utf8")));}
 catch{throw new ControlError("checkpoint-id-conflict","uncommitted-ceiling-invalid");}
 if(candidate.runId!==runId||candidate.checkpointId!==checkpointId)throw new ControlError("checkpoint-identity-conflict","uncommitted-ceiling");
 return candidate;
}
// Recovery retry owns a synchronous DB transaction; verify the committed file and row before repairing a stale ceiling block.
export function readCommittedCheckpointSync(store:ControlStore,runId:string):Candidate {
 const run=readRun(store,runId);
 if(!run.checkpointId)throw new ControlError("checkpoint-not-committed");
 return committedCheckpoint(store,runId,run.checkpointId).candidate;
}
export async function readCommittedCheckpoint(store:ControlStore,runId:string):Promise<Candidate> {
 return readCommittedCheckpointSync(store,runId);
}

/** Business acceptance can arrive after final accounting; never settle twice. */
export async function repairAcceptedWork(store:ControlStore,runId:string,deps:{admit?<T>(operation:()=>T):T}={}):Promise<void> {
 const run=readRun(store,runId);
 if(run.state!=="settled" || !run.recoverable) return;
 const c=await readCommittedCheckpoint(store,runId);await verifyCandidateArtifacts(store,c);
 // Acceptance completes a task; it does not finish an interrupted one. `recoverable` says the
 // checkpoint is continuable, which an unfinished task's checkpoint also is.
 if(c.result!=="complete") return;
 if(!await acceptanceEvidence(store,runId)) return;
 const repair=()=>store.transaction(()=>{
  const current=readRun(store,runId),work=readWork(store,run.groupId,run.workItemId),group=readGroup(store,run.groupId);
  if(current.checkpointId!==c.checkpointId || work.targetVersion!==run.targetVersion || group.graphVersion!==run.graphVersion || current.state!=="settled" || !current.recoverable) return;
  work.status="done";saveWork(store,run.groupId,work);
 });
 deps.admit?deps.admit(repair):repair();
}

/**
 * Reviewed acceptance (spec 2026-11-11 §7 item 4): the one writer that marks a task done from an owner's accepted attempt
 * (acceptAttemptDriver.ts), inside the write that records its landing. A failed run has no complete checkpoint, so
 * commitCandidate and repairAcceptedWork never mark it done; this does, only when every invariant holds -- the run is the
 * task's current, settled-failed run (its accounting already closed, and left as it is); its owner's acceptance is the one
 * being recorded, with the landing staged; the acceptance outbox row names that landing's proof; and the task is blocked
 * on this run at the run's target and graph versions. Anything else is `recovery-blocked`, and the write rolls back.
 */
export function completeAcceptedAttempt(store:ControlStore,runId:string):void {
 const row=store.db.prepare("SELECT active,body FROM runs WHERE id=?").get(runId);
 if(!row) throw new ControlError("run-not-found");
 const run=JSON.parse(String(row.body)) as {groupId:string;workItemId:string;taskId:string|null;state:string;targetVersion:number;graphVersion:number;operatorAcceptance?:{state?:string;landedCommit?:string|null;proof?:ArtifactRef|null}};
 const accepted=run.operatorAcceptance;
 const outbox=store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='acceptance'").get("acceptance:"+runId);
 const source=outbox===undefined?null:(JSON.parse(String(outbox.body)) as {runId?:unknown;accepted?:unknown;source?:ArtifactRef}).source;
 const work=readWork(store,run.groupId,run.workItemId) as unknown as {status:string;currentRunId?:string|null;targetVersion:number};
 const group=readGroup(store,run.groupId);
 if(Number(row.active)!==0 || run.state!=="settled-failed" || run.taskId===null || accepted?.state!=="landed" || !accepted.landedCommit || !accepted.proof
  || source==null || source.artifactId!==accepted.proof.artifactId || source.hash!==accepted.proof.hash
  || work.currentRunId!==runId || work.status!=="blocked" || work.targetVersion!==run.targetVersion || group.graphVersion!==run.graphVersion) throw new ControlError("recovery-blocked","accepted-attempt-invariant");
 work.status="done";
 // #478 §5.3: a landed acceptance ends whatever the task waited on -- a live-ceiling stop's group-cap or pause-line wait,
 // and the continuation its next claim would have resumed -- so nothing continues the accepted run afterwards.
 const waits=work as unknown as Record<string,unknown>;delete waits.groupCapStop;delete waits.usagePause;delete waits.allowancePredecessorRunId;
 saveWork(store,run.groupId,work as never);
}

