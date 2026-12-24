import { describe,expect,it,vi } from "vitest";
import { putWork } from "../../src/control/commands.js";
import { claimWork } from "../../src/control/budget.js";
import { getGroup,getRun,readWork } from "../../src/control/queries.js";
import { ControlService } from "../../src/control/service.js";
import { startClaim } from "../../src/control/dispatch.js";
import { hashPayload } from "../../src/control/commands.js";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { candidateCase } from "./fixtures/candidate.js";
import { readArtifact } from "../../src/control/archive.js";
import { fakePeer } from "./fixtures/peer.js";
import { openTestStore,seedBudgetCase,amount } from "./fixtures/store.js";
import { loadScaledMs } from "../helpers/loadScale.js";

describe("handoff transaction",{timeout:loadScaledMs(30000)},()=>{
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  // Human ruling S6 (2026-09-27, session f341f05f): envelopes are protocol 3, work tagged as a loop (single-call estimate spec §4.1); what the criterion encodes is unchanged.
  async function started(h:Awaited<ReturnType<typeof openTestStore>>,s:ReturnType<typeof seedBudgetCase>,parent:ReturnType<typeof claimWork>,peer:ReturnType<typeof fakePeer>){const sourceDir=join(h.root,"runs",parent.runId);await mkdir(sourceDir,{recursive:true});await startClaim(h.store,peer,{protocol:3,claim:parent,contractHash:hashPayload(s.w1.contract),inputCheckpoint:null,work:{kind:"loop",contract:s.w1.contract,targetRepo:h.root,base:"HEAD",sourceDir}});}
  it("persists one immutable request intent before RPC and retries the same request",async()=>{
    const h=await openTestStore();try{const s=seedBudgetCase(h.store),parent=claimWork(h.store,s.t1Claim);
      const basePeer=fakePeer(join(h.root,"peer"));await started(h,s,parent,basePeer);
      putWork(h.store,"g1",{...s.w1,workItemId:"handoff-T1",kind:"handoff",parentRunId:parent.runId,grant:{work:amount(0,0,0,0),handoff:s.w1.grant.handoff}},{commandId:"register-handoff",expectedRevision:3,by:"service"});
      let calls=0;const peer={...basePeer,requestHandoff:vi.fn(async()=>{calls++;if(calls===1)throw new Error("lost-response");return {kind:"latched" as const,requestId:"request-1"};})};
      const service=new ControlService(h.store,peer);const input={requestId:"request-1",reason:"context" as const,deadlineAt:"2030-01-01T00:00:00Z"};
      await expect(service.requestHandoff("g1",parent.runId,input)).rejects.toThrow("handoff-outcome-unknown");
      expect(h.store.db.prepare("SELECT body FROM outbox WHERE id=?").get("handoff-request:"+parent.runId)).toBeTruthy();expect(getGroup(h.store,"g1").reserved.tokens).toBe(80);
      await expect(service.requestHandoff("g1",parent.runId,input)).resolves.toMatchObject({runId:parent.runId});expect(peer.requestHandoff).toHaveBeenCalledTimes(2);
      await expect(service.requestHandoff("g1",parent.runId,{...input,reason:"shutdown"})).rejects.toThrow("handoff-request-conflict");
    }finally{await h.dispose();}}
  );
  it("keeps both reservations and ownership when no quiet proof is available",async()=>{
    const h=await openTestStore();try{const s=seedBudgetCase(h.store),parent=claimWork(h.store,s.t1Claim);
      const basePeer=fakePeer(join(h.root,"peer"));await started(h,s,parent,basePeer);
      putWork(h.store,"g1",{...s.w1,workItemId:"handoff-T1",kind:"handoff",parentRunId:parent.runId,grant:{work:amount(0,0,0,0),handoff:s.w1.grant.handoff}},{commandId:"register-handoff",expectedRevision:3,by:"service"});
      const before=getGroup(h.store,"g1").reserved,handoffBytes=Buffer.from(JSON.stringify({unfinished:["next"],pendingDecisions:[],awaitingHuman:["approval"]})),handoff={artifactId:"handoff-candidate",hash:createHash("sha256").update(handoffBytes).digest("hex")};
      const candidate={groupId:"g1",workItemId:"T1",taskId:"T1",runId:parent.runId,generation:1,graphVersion:3,targetVersion:1,checkpointId:"pending-proof",usageHighWater:0,result:"partial" as const,artifacts:[handoff],snapshot:null,missing:[],unresolvedRequestIds:["r"],stopProof:null,terminalOutcome:"cancelled",handoff};
      const peer={...basePeer,requestHandoff:async()=>({kind:"latched" as const,requestId:"r"}),collect:async()=>({events:[],candidate,terminal:null}),readEvidence:async()=>handoffBytes};
      await new ControlService(h.store,peer).requestHandoff("g1",parent.runId,{requestId:"r",reason:"human",deadlineAt:"2030-01-01T00:00:00Z"});
      expect(getGroup(h.store,"g1").reserved).toEqual(before);expect(getRun(h.store,parent.runId).state).not.toBe("settled");expect(h.store.db.prepare("SELECT active FROM runs WHERE id=?").get(parent.runId)?.active).toBe(1);
    }finally{await h.dispose();}}
  );
  it("archives and commits a proven candidate before releasing the parent reserve",async()=>{
    const h=await candidateCase();try{
      const parentWork=readWork(h.store,"g1","T1"),{targetVersion:_targetVersion,status:_status,...workInput}=parentWork;putWork(h.store,"g1",{...workInput,workItemId:"handoff-T1",kind:"handoff",parentRunId:h.claim.runId,grant:{work:amount(0,0,0,0),handoff:parentWork.grant.handoff}},{commandId:"register-proven-handoff",expectedRevision:3,by:"service"});
      const before=getGroup(h.store,"g1").reserved.tokens,raw={...h.candidate,snapshot:null};
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
      const bytes=Buffer.from("handoff note"), extra={artifactId:"bound-handoff-note",hash:createHash("sha256").update(bytes).digest("hex")};
      raw.artifacts=[...raw.artifacts,extra];
      const report={events:[],candidate:raw,terminal:{outcome:"succeeded" as const,attemptSha:null,sourceDir:h.sourceDir,repoDir:h.repoDir}};
      const reads:string[]=[];
      let unreadable=true, closes=0;
      // Bypassing the report reader would miss its refusal and could archive without permission.
      const port={...fakePeer(join(h.root,"peer")),resolveAgent:async()=>{const fixtures=await import("./fixtures/store.js");return fixtures.resolvedAs(fixtures.caps);},requestHandoff:async()=>({kind:"complete" as const,requestId:"proven",checkpointId:raw.checkpointId}),collect:async()=>report,readEvidence:async()=>{throw new Error("unexpected standalone read");},
        collectWithEvidence:async(_input:unknown,_after:number,allowScoped?:boolean)=>{
          expect(allowScoped).toBe(false);
          return {report,readEvidence:async(ref:typeof raw.handoff)=>{
            if(unreadable)throw new Error("bound evidence unreadable");
            reads.push(ref.artifactId);return ref.artifactId===extra.artifactId?bytes:readArtifact(h.store,ref);
          },close:async()=>{closes++;}};
        }};
      const service=new ControlService(h.store,port), request={requestId:"proven",reason:"context" as const,deadlineAt:"2030-01-01T00:00:00Z"};
      await expect(service.requestHandoff("g1",h.claim.runId,request)).rejects.toThrow("bound evidence unreadable");
      expect(getRun(h.store,h.claim.runId).state).not.toBe("settled");
      expect(h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get("handoff-request:"+h.claim.runId)?.delivered).toBe(0);
      unreadable=false;
      await service.requestHandoff("g1",h.claim.runId,request);
      expect(reads).toEqual([...raw.artifacts,raw.handoff,raw.stopProof!.source].map(ref=>ref.artifactId));
      expect(closes).toBe(2);
      expect(await readArtifact(h.store,extra)).toEqual(bytes);
      expect(getRun(h.store,h.claim.runId)).toMatchObject({state:"settled",checkpointId:"cp1",recoverable:true});expect(getGroup(h.store,"g1").reserved.tokens).toBeLessThan(before);expect(h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get("handoff-request:"+h.claim.runId)?.delivered).toBe(1);
    }finally{await h.dispose();}
  });
});
