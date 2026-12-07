import { readFile, realpath } from "node:fs/promises";
import { describe,it,expect } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";
import { synthesizeReconcileContract,materialiseConflict } from "../../src/scheduler/reconcile.js";
import { makeSandbox,seedConflictingCopy,contractObject } from "../scheduler/sandbox.js";

describe("controlled reconciliation budget",()=>{
 for(const tokens of [7,0]) it(`uses the approved grant or refuses zero (${tokens})`,async()=>{
  const s=await makeSandbox();try{
   const f=await seedConflictingCopy(s);
   const conflict=await materialiseConflict(f.copyPath,f.wTip,f.incomingRef);
   const contracts=new Map<string,unknown>();
   for(const id of ["T1","T2"]) contracts.set(id,await contractObject(s,id,{goal:id,targetPaths:[f.path],requiredChecks:["true"]}));
   const result=await synthesizeReconcileContract({taskId:"T1",contract:"/outside/a",dependsOn:[]},{taskId:"T2",contract:"/outside/b",dependsOn:[]},contracts,s.runsDir,conflict,{maxAttempts:1,perAttemptTimeoutMs:500,totalRuntimeBudgetMs:500,tokenBudget:tokens});
   if(tokens===0){expect(result).toHaveProperty("escalate");return;}
   if("escalate" in result) throw new Error(result.escalate);
   const built=JSON.parse(await readFile(result.path,"utf8"));
   expect(built.executionPolicy.tokenBudget).toBe(7);
   expect(built.executionPolicy.totalRuntimeBudgetMs).toBe(500);
   expect(built.executionPolicy.maxAttempts).toBe(1);
  }finally{await s.cleanup();}
 });
});

it("reserves reconciliation once from remaining group budget and refuses stopped groups",async()=>{
 const {ControlService}=await import("../../src/control/service.js");
 // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
 const {openTestStore,seedBudgetCase,caps,amount,resolvedAs}=await import("./fixtures/store.js");
 const {claimWork}=await import("../../src/control/budget.js");
 const {getGroup}=await import("../../src/control/queries.js");
 const {setGroupStopped}=await import("../../src/control/commands.js");
 const h=await openTestStore();try{
  const seeded=seedBudgetCase(h.store);claimWork(h.store,seeded.t1Claim);
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  const service=new ControlService(h.store,{resolveAgent:async()=>resolvedAs(caps)} as never,{reconcileGrant:{work:amount(7,500,1,1),handoff:amount(2,50,0,0)}});
  const first=await service.reconcileBudget("g1","T1");
  expect(first.tokenBudget).toBe(7);expect(first.totalRuntimeBudgetMs).toBe(500);
  const reserved=getGroup(h.store,"g1").reserved;
  expect(await service.reconcileBudget("g1","T1")).toEqual(first);
  expect(getGroup(h.store,"g1").reserved).toEqual(reserved);
  expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(2);
  const g=getGroup(h.store,"g1");setGroupStopped(h.store,"g1",true,{commandId:"stop",expectedRevision:g.revision,by:"human"});
  await expect(service.reconcileBudget("g1","T2")).rejects.toThrow("group-stopped");
 }finally{await h.dispose();}
});
// Human authorization (2026-09-24, ruling-88): rewritten for the v2 wire vocabulary (G1 seam A
// Task 3) -- `durableAccept` is a retired field that no longer exists on `Capabilities`; the
// rewrite is a whole swap, not a weakening, and keeps the same "peer answers with a hard miss"
// shape this test pinned before.
it("gets capabilities from the peer before a service claim",async()=>{
 const {ControlService}=await import("../../src/control/service.js");
 // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
 const {openTestStore,seedBudgetCase,caps,resolvedAs}=await import("./fixtures/store.js");
 const h=await openTestStore();try{
  seedBudgetCase(h.store);
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  const service=new ControlService(h.store,{resolveAgent:async()=>resolvedAs({...caps,handoffExecution:null})} as never);
  await expect(service.claim("g1","T1")).rejects.toThrow("control-capability-unsupported");
  expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(0);
 }finally{await h.dispose();}
});
