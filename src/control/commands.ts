import { assertNoActiveUnbounded } from "./spendCaps.js";
import { hasTokenPolicy, saveTokenPolicy } from "./fundedAllowance.js";
import { budgetFits, budgetShortfall, budgetShortfallDetail, type BudgetAmount } from "./tokenPolicy.js";
import { createHash } from "node:crypto";
import type { ControlStore } from "./store.js";
import type { Amount, CommandMeta, GroupInput, GroupView, WorkInput } from "./types.js";
import { ControlError } from "./errors.js";
import { budgetAmountSchema, amountSchema, commandSchema, groupSchema, idSchema, workSchema } from "./schema.js";
import { allWork, getGroup, readGroup, saveGroup, type GroupRecord } from "./queries.js";
import { controlGraph } from "./graph.js";
import { insertGroupInTransaction } from "./groupWrites.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { dimensions, zero } from "./budgetBalance.js";
// Defined in the leaf budgetBalance.ts (survey 2026-11-17 item 11); re-exported for the existing callers.
export { dimensions, zero };
export function canonical(value:unknown):string {
  if(value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if(typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if(Array.isArray(value)) return "["+value.map(canonical).join(",")+"]";
  if(typeof value === "object" && Object.getPrototypeOf(value)===Object.prototype) return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonical((value as Record<string,unknown>)[k])).join(",")+"}";
  throw new ControlError("control-non-json-payload");
}
export function hashPayload(value:unknown):string {return createHash("sha256").update(canonical(value)).digest("hex");}
export function fits(used:Amount,reserved:Amount,limit:BudgetAmount):boolean {
  const total={...used};for(const k of dimensions)total[k]+=reserved[k];
  return budgetFits(total,limit);
}
export function applyCommand<T>(store:ControlStore,groupId:string,meta:CommandMeta,payload:unknown,mutate:()=>T):T {
  idSchema.parse(groupId);commandSchema.parse(meta);
  const hash=hashPayload({groupId,...meta,payload});
  return store.transaction(()=>{
    const previous=store.db.prepare("SELECT payload_hash,result FROM commands WHERE group_id=? AND id=?").get(groupId,meta.commandId);
    if(previous){
      if(previous.payload_hash!==hash) throw new ControlError("command-id-conflict");
      return JSON.parse(String(previous.result)) as T;
    }
    const revision=store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision ?? 0;
    if(revision!==meta.expectedRevision) throw new ControlError("revision-conflict");
    const result=mutate();
    store.db.prepare("INSERT INTO commands(group_id,id,payload_hash,result) VALUES (?,?,?,?)").run(groupId,meta.commandId,hash,JSON.stringify(result));
    recordProjectionChange(store,[groupId]);
    return result;
  });
}
export function createGroup(store:ControlStore,input:GroupInput,meta:CommandMeta):GroupView {
  const data=groupSchema.parse(input);
  return applyCommand(store,data.groupId,meta,{verb:"create",body:data},()=>{
    if(store.db.prepare("SELECT id FROM groups WHERE id=?").get(data.groupId)) throw new ControlError("group-already-exists");
    if(!fits(zero(),data.reviewReserve,data.limit)) throw new ControlError("group-budget-unavailable");
    const group:GroupRecord={...data,revision:1,graphVersion:1,stopped:false,status:"draft",used:zero(),reserved:{...data.reviewReserve},reviewRemaining:{...data.reviewReserve},budgetVersion:1};
    insertGroupInTransaction(store,group.groupId,JSON.stringify(group),{revision:group.revision,graphVersion:group.graphVersion});
    saveTokenPolicy(store,group.groupId,"",data.limit.tokens,data.limit.tokens===null?"optional-v1":"finite-legacy");
    return getGroup(store,group.groupId);
  });
}
export function putWork(store:ControlStore,groupId:string,input:WorkInput,meta:CommandMeta):GroupView {
  const work=workSchema.parse(input) as WorkInput;
  const result=applyCommand(store,groupId,meta,{verb:"put-work",body:work},()=>{
    const group=readGroup(store,groupId);
    const existing=allWork(store,groupId);const old=existing.find(w=>w.workItemId===work.workItemId);
    controlGraph([...existing.filter(w=>w.workItemId!==work.workItemId),work]);
    const active=store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").get(groupId);
    const auxiliaryAppend = !old && work.kind !== "task";
    if((active && !auxiliaryAppend) || group.proposal){
      group.proposal={work,commandId:meta.commandId};group.stopped=true;group.revision++;saveGroup(store,group);
      return {view:getGroup(store,groupId),rejected:true};
    }
    const record={...work,targetVersion:(old?.targetVersion??0)+1,status:"ready"};
    store.db.prepare("INSERT INTO work_items VALUES (?,?,?,?) ON CONFLICT(group_id,id) DO UPDATE SET target_version=excluded.target_version,body=excluded.body").run(groupId,work.workItemId,record.targetVersion,JSON.stringify(record));
    if(work.grant.work.tokens===null)saveTokenPolicy(store,groupId,"",group.limit.tokens);
    saveTokenPolicy(store,groupId,work.workItemId,work.grant.work.tokens,hasTokenPolicy(store,groupId)?"optional-v1":"finite-legacy");
    group.revision++;if(!active || !auxiliaryAppend) group.graphVersion++;group.status="ready";saveGroup(store,group);
    return {view:getGroup(store,groupId),rejected:false};
  });
  if(result.rejected) throw new ControlError("graph-change-needs-handoff");return result.view;
}
export function setGroupStopped(store:ControlStore,groupId:string,stopped:boolean,meta:CommandMeta):GroupView {
  if(typeof stopped!=="boolean") throw new ControlError("control-invalid-stop");
  return applyCommand(store,groupId,meta,{verb:"stop",body:stopped},()=>{
    const group=readGroup(store,groupId);
    if(!stopped && group.proposal) throw new ControlError("graph-change-needs-handoff");
    group.stopped=stopped;group.revision++;saveGroup(store,group);store.db.prepare("INSERT INTO outbox VALUES (?, 'group-handoff', ?, 0) ON CONFLICT(id) DO NOTHING").run(`group-handoff:${groupId}:state:${group.revision}:${group.budgetVersion}`,JSON.stringify({groupId,revision:group.revision,budgetVersion:group.budgetVersion}));return getGroup(store,groupId);
  });
}
export function setGroupLimit(store:ControlStore,groupId:string,limit:BudgetAmount,meta:CommandMeta):GroupView {
  budgetAmountSchema.parse(limit);
  return applyCommand(store,groupId,meta,{verb:"limit",body:limit},()=>{
    const group=readGroup(store,groupId);
    if(limit.tokens!==null)assertNoActiveUnbounded(store,"all",groupId);
    // Tester #499: the refusal names each dimension used+reserved does not fit, with have/need, so a person can raise it.
    const shortfall=budgetShortfall(group.used,group.reserved,limit);
    if(Object.keys(shortfall).length>0)throw new ControlError("group-budget-unavailable",budgetShortfallDetail(shortfall),{shortfall});
    group.limit=limit;saveTokenPolicy(store,groupId,"",limit.tokens,String(store.db.prepare("SELECT mode FROM token_policies WHERE group_id=? AND work_item_id=''").get(groupId)?.mode)==="optional-v1"?"optional-v1":"finite-legacy");group.revision++;saveGroup(store,group);store.db.prepare("INSERT INTO outbox VALUES (?, 'group-handoff', ?, 0) ON CONFLICT(id) DO NOTHING").run(`group-handoff:${groupId}:state:${group.revision}:${group.budgetVersion}`,JSON.stringify({groupId,revision:group.revision,budgetVersion:group.budgetVersion}));return getGroup(store,groupId);
  });
}
