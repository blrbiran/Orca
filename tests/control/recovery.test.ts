import { describe,it,expect } from "vitest";
import { crashCase } from "./fixtures/crashCase.js";
import { claimWork, readRun } from "../../src/control/budget.js";
import { recoverControl } from "../../src/control/recovery.js";
import { publishPending } from "../../src/control/projection.js";
import { readControlRecovery } from "../../src/panel/controlViews.js";
import { openTestStore, seedBudgetCase } from "./fixtures/store.js";

it("names a real missing start intent without pretending it can retry it", async () => {
 const h=await openTestStore();try {
  const seeded=seedBudgetCase(h.store);
  const {runId}=claimWork(h.store,seeded.t1Claim);
  await recoverControl(h.store,{} as never);
  expect(readControlRecovery(h.store,"e")).toMatchObject({dispatchBlocked:true,dispatchObligations:[{groupId:"g1",runId,reason:"start-intent-missing"}]});
 }finally{await h.dispose();}
});

it("keeps dispatch closed for a group publication with no run id, then clears it on a successful recheck", async () => {
 const h=await openTestStore();try {
  const outbox=h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES ('broken','group-handoff','{',0)");
  outbox.run();
  await recoverControl(h.store,{} as never);
  expect(readControlRecovery(h.store,"e")).toMatchObject({dispatchBlocked:true,dispatchObligations:[{groupId:null,runId:null,reason:"publication-unresolved"}]});
  h.store.db.prepare("UPDATE outbox SET delivered=1 WHERE id='broken'").run();
  // The running panel's publication pass, not a second startup pass, must release the publication obligation.
  await publishPending(h.store);
  expect(readControlRecovery(h.store,"e").dispatchBlocked).toBe(false);
  expect(readControlRecovery(h.store,"e")).not.toHaveProperty("dispatchObligations");
 }finally{await h.dispose();}
});
it("names an active unreadable run without losing the recovery response", async () => {
 const h=await openTestStore();try {
  const {runId}=claimWork(h.store,seedBudgetCase(h.store).t1Claim);
  h.store.db.prepare("UPDATE runs SET body='{' WHERE id=?").run(runId);
  await recoverControl(h.store,{} as never);
  expect(readControlRecovery(h.store,"e")).toMatchObject({dispatchBlocked:true,dispatchObligations:[{groupId:"g1",runId,reason:"run-unreadable"}]});
 }finally{await h.dispose();}
});

it("reports a dangling publication without writing a cursor for a missing group", async () => {
 const h=await openTestStore();try {
  h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES ('orphan','group-handoff',?,0)").run(JSON.stringify({groupId:"gone"}));
  await recoverControl(h.store,{} as never);
  expect(readControlRecovery(h.store,"e")).toMatchObject({dispatchBlocked:true,dispatchObligations:[{groupId:null,runId:null,reason:"publication-unresolved"}]});
 }finally{await h.dispose();}
});

describe("crash recovery with real SIGKILL",()=>{
 for(const point of ["after-claim","after-accept","after-archive","after-transaction","before-projection","before-cleanup"]) it(point,async()=>{
  const sample=await crashCase(point);try{
   const first=await sample.recover(),second=await sample.recover();
   expect(second.used).toEqual(first.used);expect(second.launches).toBe(first.launches);
   expect(second.landingCount).toBe(first.landingCount);expect(second.referencedHashes).toEqual(first.referencedHashes);
   expect(first.launches).toBe(point==="after-claim"?0:1);
   expect(first.landingCount).toBe(["after-claim","after-accept"].includes(point)?0:1);
   if(point==="after-claim"){expect(first.blockedRunIds).toContain(sample.info.runId);expect(readRun(sample.store,sample.info.runId).state).toBe("claimed");}
   else {expect(first.used.tokens).toBe(1);expect(readRun(sample.store,sample.info.runId).state).toBe("settled");expect(first.referencedHashes.length).toBeGreaterThan(0);}
  }finally{await sample.dispose();}
 },30000);
});

// Tester #393 residual: a recovery that blocks dispatch changes what the overview reports (the global
// `dispatch-blocked` row), but it never moved the projection cursor, so an incremental poll answered the tiny empty
// shape and the row stayed invisible until some unrelated group moved.
it("a recovery that sets the dispatch latch moves the projection cursor (#393)",async()=>{
 const sample=await crashCase("after-claim");try{
  const {readProjectionChanges,readProjectionState}=await import("../../src/control/projectionJournal.js");
  const before=readProjectionState(sample.store).changeSeq;
  const result=await sample.recover();
  expect(result.blockedRunIds).toContain(sample.info.runId);
  expect(readProjectionChanges(sample.store,before).groups.map((group)=>group.groupId)).toContain("g1");
 }finally{await sample.dispose();}
},30000);

it("advances a partial checkpoint when later isolation evidence arrives",async()=>{
 const sample=await crashCase("after-accept");try{
  const {recoverControl}=await import("../../src/control/recovery.js");
  const {roundPeer}=await import("./fixtures/roundPeer.js");
  const {join}=await import("node:path");const peer=roundPeer(join(sample.root,"peer"));
  const partial={...peer,collect:async(...args:Parameters<typeof peer.collect>)=>{const report=await peer.collect(...args);return {...report,candidate:report.candidate?{...report.candidate,stopProof:null}:null};}};
  const first=await recoverControl(sample.store,partial);expect(first.blockedRunIds).toContain(sample.info.runId);
  const before=readRun(sample.store,sample.info.runId);expect(before.state).not.toBe("settled");expect(before.checkpointId).not.toBeNull();
  const second=await recoverControl(sample.store,peer);expect(second.blockedRunIds).toEqual([]);
  expect(readRun(sample.store,sample.info.runId).state).toBe("settled");
  expect(readRun(sample.store,sample.info.runId).checkpointId).not.toBe(before.checkpointId);
 }finally{await sample.dispose();}
},30000);

it("keeps an unknown accepted run active with its reserved budget",async()=>{
 const sample=await crashCase("after-accept");try{
  const {recoverControl}=await import("../../src/control/recovery.js");const {roundPeer}=await import("./fixtures/roundPeer.js");const {join}=await import("node:path");
  const before=readRun(sample.store,sample.info.runId).remaining;
  const peer={...roundPeer(join(sample.root,"peer")),inspect:async()=>({kind:"unknown" as const})};
  for(let n=0;n<2;n++){expect((await recoverControl(sample.store,peer)).blockedRunIds).toContain(sample.info.runId);expect(readRun(sample.store,sample.info.runId).remaining).toEqual(before);}
  expect(sample.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(1);expect(readRun(sample.store,sample.info.runId).state).toBe("unknown");
 }finally{await sample.dispose();}
},30000);

it("a driver-enabled restart keeps a legacy accepted run until it has stop proof, then settles that run once (#649)", async () => {
  const sample = await crashCase("after-accept");
  const { assembleControlRuntime } = await import("../../src/panel/controlAssembly.js");
  const { controlDisabled } = await import("../../src/panel/controlOptions.js");
  const { getGroup } = await import("../../src/control/queries.js");
  const { roundPeer } = await import("./fixtures/roundPeer.js");
  const { join } = await import("node:path");
  const { readFile, writeFile } = await import("node:fs/promises");
  const { runId } = sample.info as { runId: string };
  const peerRoot = join(sample.root, "peer");
  const peer = roundPeer(peerRoot);
  const scope = join(sample.root, "state");
  const agents = join(sample.root, "agents.json");
  const sourceLog = join(sample.root, "runs", runId, "stdout.log");
  const launches = () => readFile(join(peerRoot, runId, "launches"), "utf8");
  const boots = async (epoch: string, withProof: boolean) => {
    let removedProofs = 0;
    const runtime = await assembleControlRuntime({
      control: { ...controlDisabled(), enabled: true, stateDir: scope, executionPort: "configured" },
      repos: [], epoch, env: { ORCA_CONTROL_DIR: scope, ORCA_CCLOOP_BIN: process.execPath, ORCA_AGENTS_TABLE: agents },
      wrapPort: () => ({ ...peer, readEvidence: async () => { throw new Error("unexpected standalone read"); },
        collectWithEvidence: async (input, afterSeq, allowScoped) => {
          expect(allowScoped).toBe(false);
          let report = await peer.collect(input, afterSeq);
          if (!withProof && report.candidate?.stopProof) {
            removedProofs++;
            report = { ...report, candidate: { ...report.candidate, stopProof: null } };
          }
          return { report, readEvidence: peer.readEvidence };
        } }),
    });
    if (runtime?.driver == null) throw new Error("the production driver must be enabled");
    try {
      await runtime.recover();
      await runtime.driver.stop();
      const run = readRun(runtime.store, runId);
      return { state: run.state, checkpoint: run.checkpointId, used: getGroup(runtime.store, "g1").used,
        reserved: getGroup(runtime.store, "g1").reserved, active: runtime.store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)?.active,
        runs: runtime.store.db.prepare("SELECT id FROM runs ORDER BY id").all(), blocked: runtime.store.dispatchBlocked, removedProofs };
    } finally { await runtime.driver.stop(); await runtime.close(); }
  };
  try {
    const beforeGroup = getGroup(sample.store, "g1");
    const beforeRun = readRun(sample.store, runId);
    const initialGrant = (beforeRun.remaining.work.tokens ?? 0) + beforeRun.remaining.handoff.tokens;
    expect(initialGrant).toBeGreaterThan(1);
    sample.store.close();
    await writeFile(agents, "{}", { mode: 0o600 });
    const before = await launches();
    expect(Number(before)).toBe(1);
    const partial = await boots("no-proof", false);
    expect(partial).toMatchObject({ active: 1, blocked: true, removedProofs: 1, runs: [{ id: runId }] });
    expect(partial.state).not.toBe("settled");
    expect(partial.checkpoint).not.toBeNull();
    expect(await readFile(sourceLog, "utf8")).toBe("raw peer output\n");
    expect(await boots("still-no-proof", false)).toEqual(partial);
    const settled = await boots("with-proof", true);
    expect(settled).toMatchObject({ state: "settled", active: 0, used: { tokens: 1 }, blocked: false, runs: [{ id: runId }] });
    expect(settled.checkpoint).not.toBe(partial.checkpoint);
    expect(partial.reserved.tokens).toBe(beforeGroup.reserved.tokens - 1); // Only the one observed token was booked.
    expect(settled.reserved.tokens).toBe(beforeGroup.reserved.tokens - initialGrant);
    expect(await boots("with-proof-again", true)).toEqual(settled);
    expect(await launches()).toBe(before);
    expect(await readFile(sourceLog, "utf8")).toBe("raw peer output\n");
  } finally { await sample.dispose(); }
}, 30_000);
