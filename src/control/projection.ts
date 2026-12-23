import { randomUUID } from "node:crypto";
import { open, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ControlStore } from "./store.js";
import { ControlError } from "./errors.js";
import { privateDirectory, syncDirectory } from "./paths.js";
import { readRun } from "./runRecord.js";
import { readCommittedCheckpoint } from "./checkpoints.js";
import { buildGroupHandoff,buildTaskHandoff } from "./handoff.js";
import { recordProjectionChange } from "./projectionJournal.js";
async function writeProjection(path:string,bytes:Buffer):Promise<void> {
 const dir=privateDirectory(dirname(path)),temp=join(dir,randomUUID()+".tmp");const file=await open(temp,"wx",0o600);
 try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}
 await rename(temp,path);syncDirectory(dir);
}
export type ProjectionDependencies={writeProjection?:(path:string,bytes:Buffer)=>Promise<void>;admit?<T>(operation:()=>Promise<T>):Promise<T>};
const publications=new WeakMap<ControlStore,Promise<void>>();
export function publishPending(store:ControlStore,deps:ProjectionDependencies={}):Promise<void> {
 const previous=publications.get(store)??Promise.resolve();
 const result=previous.catch(()=>{}).then(()=>drainPending(store,deps));
 publications.set(store,result);return result;
}
export const pendingPublicationsSql = "SELECT id,kind,body FROM outbox WHERE kind IN ('projection','task-handoff','group-handoff') AND delivered=0 ORDER BY rowid";

/**
 * What a pass could not write, by group: null when the row names no readable owner. Its message is the first failure's.
 * A run records only its own group's failure (`of`), so one group's bad row never marks another group's runs.
 */
export class PublicationError extends Error {
 constructor(readonly failures:ReadonlyArray<{groupId:string|null;error:unknown}>) {
  const first=failures[0]!.error;super(first instanceof Error?first.message:String(first),{cause:first});
 }
 of(groupId:string):unknown {return this.failures.find(item=>item.groupId===groupId)?.error;}
}
function ownerOf(store:ControlStore,row:Record<string,unknown>):string|null {
 try{
  const reference=JSON.parse(String(row.body)) as {groupId?:unknown;runId?:unknown}|null;
  if(typeof reference?.groupId==="string")return reference.groupId;
  const run=typeof reference?.runId==="string"?store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(reference.runId):undefined;
  return run===undefined?null:String(run.group_id);
 }catch{return null;}
}

/** Writes one row's files and marks it delivered; a row a later checkpoint superseded is marked with nothing written. */
async function publishRow(store:ControlStore,deps:ProjectionDependencies,row:Record<string,unknown>):Promise<void> {
  const reference=JSON.parse(String(row.body));
  let publish:undefined|(()=>Promise<void>);
  if(row.kind==="projection") {const run=readRun(store,reference.runId);if(run.checkpointId===reference.checkpointId) {
   const c=await readCommittedCheckpoint(store,run.runId);
   if(c.checkpointId!==reference.checkpointId) return;
   publish=async()=>{await (deps.writeProjection??writeProjection)(join(store.stateDir,"projections",run.runId,"latest.json"),Buffer.from(JSON.stringify({...c,hash:reference.hash})));};
  }} else if(row.kind==="task-handoff") {
   const built=await buildTaskHandoff(store,reference.groupId,reference.taskId),data=JSON.parse(built.json.toString());
   if(data.runId===reference.runId&&data.checkpointId===reference.checkpointId&&data.checkpointHash===reference.checkpointHash){const root=join(store.stateDir,"exports","groups",reference.groupId,"tasks",reference.taskId);publish=async()=>{await (deps.writeProjection??writeProjection)(join(root,"checkpoints",reference.checkpointId+".json"),built.json);await (deps.writeProjection??writeProjection)(join(root,"handoff.md"),built.markdown);};}
  } else if(row.kind==="group-handoff") {
   const built=await buildGroupHandoff(store,reference.groupId),data=JSON.parse(built.json.toString());
   if((reference.groupCheckpointId&&data.groupCheckpointId===reference.groupCheckpointId)||(!reference.groupCheckpointId&&data.revision===reference.revision&&data.budgetVersion===reference.budgetVersion)){const root=join(store.stateDir,"exports","groups",reference.groupId);publish=async()=>{await (deps.writeProjection??writeProjection)(join(root,"checkpoints",data.groupCheckpointId+".json"),built.json);await (deps.writeProjection??writeProjection)(join(root,"handoff.md"),built.markdown);};}
  }
  const commit=async()=>{await publish?.();store.transaction(()=>store.db.prepare("UPDATE outbox SET delivered=1 WHERE id=?").run(String(row.id)));};
  await (deps.admit?deps.admit(commit):commit());
}

async function drainPending(store:ControlStore,deps:ProjectionDependencies):Promise<void> {
 // Group dead-ends spec 2026-12-23 D1: every row is tried, so one group's unwritable file does not hold back the rows
 // behind it. The failures are thrown together at the end, for the caller to log or record.
 const failures:Array<{groupId:string|null;error:unknown}>=[];
 for(const row of store.db.prepare(pendingPublicationsSql).all()) {
  try{await publishRow(store,deps,row);}
  catch(error){
   if(error instanceof ControlError&&error.code==="panel-draining")throw error;
   failures.push({groupId:ownerOf(store,row),error});
  }
 }
 const blocked=store.dispatchObligations.filter(item=>item.reason==="publication-unresolved");
 if(blocked.length>0&&!store.db.prepare(`${pendingPublicationsSql} LIMIT 1`).get()) {
  const clear=async()=>{
   const groupExists=store.db.prepare("SELECT 1 FROM groups WHERE id=?");
   const groups=[...new Set(blocked.flatMap(item=>item.groupId===null?[]:[item.groupId]))].filter(id=>groupExists.get(id)!==undefined);
   if(groups.length>0)recordProjectionChange(store,groups);
   store.dispatchObligations=store.dispatchObligations.filter(item=>!blocked.includes(item));
  };
  await (deps.admit?deps.admit(clear):clear());
 }
 if(failures.length>0)throw new PublicationError(failures);
}
