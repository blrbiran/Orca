import { chmod, copyFile, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createCcloopExecutionPort, peerErrorCode } from "../../src/control/ccloopPort.js";
import { ControlError } from "../../src/control/errors.js";
import { createExecutionProfileRouter, intersectCapabilities, resolveProfile } from "../../src/control/profiles.js";
import type { ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";

async function fixture(mode = "ok", extra:Record<string,unknown> = {}) {
  const root=await realpath(await mkdtemp(join(tmpdir(),"orca-ccloop-port-")));
  const binary=join(root,"fake;ccloop");
  await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"),binary);await chmod(binary,0o700);
  // Agent selection spec §6.6: the port is given a binary and an agents table. The stand-in reads its own knobs from
  // the file passed as the table, so this is not a real table.
  const record=join(root,"record.json"),table=join(root,"agents.json");
  await writeFile(table,JSON.stringify({mode,record,...extra}),{mode:0o600});
  const port=createCcloopExecutionPort({binary,agentsTablePath:table,timeoutMs:10_000});
  // Human ruling S6 (2026-09-27, session f341f05f): protocol 3, work tagged as a loop (single-call estimate spec §4.1).
  const envelope:StartEnvelope={protocol:3,claim:{groupId:"g",workItemId:"w",taskId:"t",runId:"r",generation:1,graphVersion:1,targetVersion:1,commandId:"c",configHash:"a".repeat(64),agent:{agent:"codex",model:"fixture-model",contextWindow:"agent-default"},grant:{work:{tokens:1,activeMs:1,attempts:1,sessions:1},handoff:{tokens:1,activeMs:1,attempts:0,sessions:0}},ownerToken:"owner"},contractHash:"b".repeat(64),inputCheckpoint:null,work:{kind:"loop",contract:{objective:"ship",scope:{allowedPaths:["src/**"]},acceptance:{commands:["true"]}},targetRepo:root,base:"HEAD",sourceDir:root}};
  return {root,binary,table,record,port,envelope};
}

const hx=(v:string)=>v.repeat(64);
/** Declares everything, so that anything the probe reports as missing is the port's answer. */
// Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): profile v2 (spec §6.5) -- no adapter identity
// fields; it still declares everything.
const probeSnapshot=():ExecutionProfileSnapshotV1=>({schema:"orca-execution-profile-snapshot-v2",
 profile:{profileId:"worker",allowedWorkKinds:["task"],
  contextTokenizer:{tokenizerId:"tok",tokenizerVersion:"1"},workMaxOutputTokens:4096,
  capabilities:{usageObservation:"realtime",budgetEnforcement:"bounded",contextObservation:"realtime",handoffControl:"durable",
   handoffExecution:"mechanical-in-run-v1",contextWindowTokens:100_000,
   requestBoundProof:{scheme:"adapter-request-bound-v1",version:"1",workDimensions:["tokens"],handoffDimensions:["activeMs"],evidenceKind:"request-bound-v1"}},
  estimatorPreflight:null},
 resolved:{proofDocumentContentHashes:[hx("c")],tokenizerArtifactHashes:[{purpose:"context",contentHash:hx("e")}],
  secretValueHashes:[{name:"/adapter/token",valueHash:hx("f")}]}});

describe("production ccloop execution port",()=>{
  it("answers a profile probe through the router instead of being reported as a failed probe",async()=>{
    // Assembly plan Task 3. Reading `typeof port.probeProfileCapabilities` would pass while the
    // method stayed unreachable, so this drives the real router: what matters is that the answer
    // arrives from the port and `probeFailureCode` stays null.
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): a probe is of one
    // selection now (spec §6.4); the answer still has to arrive from the port with probeFailureCode null.
    const h=await fixture();
    const router=createExecutionProfileRouter([resolveProfile(probeSnapshot(),h.port)]);
    const observation=await router.probe(router.list()[0]!,{agent:"codex",model:"fixture-model",contextWindow:"agent-default"});
    expect(observation.probeFailureCode).toBe(null);
    expect(observation.probeFailureCode).not.toBe("control-capability-probe-failed");
  });
  // Human authorization 2026-09-24, G1 seam A Task 4: ccloop's `control capabilities` now answers
  // the eight-field v2 shape (protocol tag plus the seven capability fields), so the port no
  // longer has anything left to translate or invent -- it passes the peer's own answer through
  // verbatim, stripped only of the `protocol` tag. This test is rewritten, not weakened: it pins
  // both that the pass-through is faithful (Step 1's original assertion, still exercised against
  // the v2 default) AND that it is a genuine pass-through rather than a hardcode that happens to
  // match the default -- the second `fixture` call overrides one field and asserts the override
  // survives, which a hardcoded `"durable"` could never do.
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the view now arrives inside
  // one selection's capabilities-v3 resolution; it is still the peer's own answer, passed through whole.
  it("passes the peer's own capabilities-v3 view through, substituting nothing",async()=>{
    const h=await fixture();
    expect((await h.port.resolveAgent({agent:"codex"})).capabilities).toEqual({
      usageObservation:"phase-end",
      budgetEnforcement:"soft",
      contextObservation:"unavailable",
      handoffControl:"durable",
      handoffExecution:"mechanical-in-run-v1",
      contextWindowTokens:null,
      requestBoundProof:null,
    });
  });
  it("does not invent a substitute source for a peer's observation -- an overridden field passes through unchanged",async()=>{
    // Human authorization 2026-09-24, G1 seam A Task 4. If this method still hardcoded a field
    // instead of reading the peer's answer, a peer that states something other than the default
    // would be silently overridden. Answering "phase-end" here and asserting "phase-end" back --
    // not "durable" -- is what tells a pass-through apart from a hardcode that merely matches the
    // default by coincidence.
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the override is the view
    // inside the resolution (capabilities protocol 3); the same field must come back as the peer stated it.
    const h=await fixture("ok",{capabilities:{
      usageObservation:"phase-end",budgetEnforcement:"soft",contextObservation:"unavailable",
      handoffControl:"phase-end",handoffExecution:"mechanical-in-run-v1",contextWindowTokens:null,requestBoundProof:null,
    }});
    expect((await h.port.resolveAgent({agent:"codex"})).capabilities).toMatchObject({handoffControl:"phase-end"});
  });
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): "v2 default" became the
  // default view of a capabilities-v3 resolution; the intersection it pins is unchanged.
  it("therefore, with a peer answering the default view, keeps handoffControl durable and handoffExecution non-null through intersectCapabilities",async()=>{
    // Human authorization 2026-09-24, G1 seam A Task 4. Renamed from its pre-G1 form, which
    // recorded that a claim closed on capabilities failed because the port could not observe
    // `handoffControl`/`handoffExecution` at all. That gap is closed now that ccloop's `capabilities`
    // states both fields: this test is now an observation of the real port, through the fake
    // binary, producing an intersection that keeps what the declared profile and the peer agree on
    // -- it is not a claim that Web dispatch to real ccloop is fully wired (that is Tasks 5/6).
    const h=await fixture();
    const declared=probeSnapshot().profile.capabilities;
    const observed=intersectCapabilities(declared,(await h.port.resolveAgent({agent:"codex"})).capabilities);
    expect(observed.handoffControl).toBe("durable");
    expect(observed.handoffExecution).toBe("mechanical-in-run-v1");
  });
  it("uses direct argv plus stdin JSON and validates successful responses",async()=>{
    // Human authorization 2026-09-24, G1 seam A Task 4: only the `protocol` expectation changes,
    // from v1 to the v2 wire vocabulary the fake binary now answers with.
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): capabilities answer protocol 3
    // (the tag is stripped, the resolution kept), the argv is `--agents <table>` and the envelope is protocol 2.
    const h=await fixture();expect(await h.port.resolveAgent({agent:"codex"})).toMatchObject({configHash:"d".repeat(64),capabilities:{budgetEnforcement:"soft"}});
    expect(await h.port.accept(h.envelope)).toEqual({kind:"accepted",executionId:"execution-1",configHash:"a".repeat(64)});
    const recorded=JSON.parse(await readFile(h.record,"utf8"));expect(recorded.argv).toEqual(["control","accept","--agents",h.table]);expect(JSON.parse(recorded.stdin)).toEqual(h.envelope);
  });
  it("accepts the optional per-call Codex observation separately from usage events (#285)",async()=>{
    const liveUsage={schema:"ccloop-live-usage-v1",runId:"r",attempt:1,phase:"execute",callId:"call-1",threadId:"01a1da57-817e-7450-907a-f3a3f0371154",tokens:125,observedAt:"2026-11-14T22:00:00.000Z",revision:1};
    const h=await fixture("ok",{collectExtra:{liveUsage}});
    const report=await h.port.collect(h.envelope,0);
    expect((report as unknown as {liveUsage?:unknown}).liveUsage).toEqual(liveUsage);
    expect(report.events).toEqual([]);
  });
  // Tester #349: ccloop's optional list of Codex sessions it could not delete; today's pin never sends it (every test above).
  it("accepts the optional sessionCleanup list and refuses an entry of another shape (#349)",async()=>{
    const sessionCleanup=[{threadId:"01a1e8f9-d197-7e41-83ee-d32888151bda",home:"/c/codex-home",state:"retry-failed",detail:"exit 1: Error: failed to delete session",
      command:["/opt/codex","delete","--force","01a1e8f9-d197-7e41-83ee-d32888151bda"],userHome:"/c/home"}];
    const h=await fixture("ok",{collectExtra:{sessionCleanup}});
    expect((await h.port.collect(h.envelope,0)).sessionCleanup).toEqual(sessionCleanup);
    const bad=await fixture("ok",{collectExtra:{sessionCleanup:[{...sessionCleanup[0],state:"pending"}]}});
    await expect(bad.port.collect(bad.envelope,0)).rejects.toBeTruthy();
  });
  it("propagates exit 2 stably and refuses malformed or oversized stdout",async()=>{
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the same three refusals,
    // reached through resolveAgent, the only capabilities call left.
    await expect((await fixture("exit2")).port.resolveAgent({agent:"codex"})).rejects.toMatchObject({
      name: "ControlError", code: "control-peer-exit", detail: "2:remote-refusal", message: "control-peer-exit:2:remote-refusal",
    });
    await expect((await fixture("bad-json")).port.resolveAgent({agent:"codex"})).rejects.toThrow("control-response-invalid");
    await expect((await fixture("oversized")).port.resolveAgent({agent:"codex"})).rejects.toThrow("control-response-too-large");
  });
  it("validates evidence identity, base64 and hash",async()=>{
    const ref={artifactId:"evidence-proof",hash:createHash("sha256").update("proof").digest("hex")},h=await fixture("ok",{evidence:"proof",collectRef:ref});
    const reader=await h.port.collectWithEvidence!(h.envelope,0,false);
    expect((await reader.readEvidence(ref)).toString()).toBe("proof");
    const bad=await fixture("ok",{evidence:"proof",badHash:true,collectRef:ref});
    const badReader=await bad.port.collectWithEvidence!(bad.envelope,0,false);
    await expect(badReader.readEvidence(ref)).rejects.toThrow("artifact-hash-mismatch");
  });
  it("observes evidence refs with plain collect but never authorizes a standalone read", async () => {
    const ref = { artifactId: "evidence-proof", hash: createHash("sha256").update("proof").digest("hex") };
    const h = await fixture("ok", { evidence: "proof", collectRef: ref, recordAll: true });
    expect((await h.port.collect(h.envelope, 0)).events.map(({ source }) => source)).toEqual([ref]);
    await expect(h.port.readEvidence(ref)).rejects.toMatchObject({ code: "control-evidence-context-missing" });
    const observed = (await readFile(h.record, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(observed.map(({ argv }) => argv[1])).toEqual(["collect"]);
  });
  it("keeps the requested evidence identity until the read returns", async () => {
    const ref = { artifactId: "evidence-proof", hash: createHash("sha256").update("proof").digest("hex") };
    const h = await fixture("ok", { evidence: "proof", collectRef: ref });
    const scope = await h.port.collectWithEvidence!(h.envelope, 0);
    const requested = { ...ref };
    const read = scope.readEvidence(requested);
    requested.artifactId = "evidence-replacement";
    requested.hash = hx("0");
    await expect(read).resolves.toEqual(Buffer.from("proof"));
  });
  it("reads each report's members with its own envelope when another report names the same ref", async () => {
    const ref = { artifactId: "evidence-proof", hash: createHash("sha256").update("proof").digest("hex") };
    const h = await fixture("ok", { evidence: "proof", collectRef: ref, recordAll: true });
    const port = resolveProfile(probeSnapshot(), h.port).port;
    const original = structuredClone(h.envelope);
    const otherRoot = await realpath(await mkdtemp(join(h.root, "other-")));
    const other: StartEnvelope = { ...h.envelope, claim: { ...h.envelope.claim, runId: "other", ownerToken: "other-owner" },
      work: { ...h.envelope.work, sourceDir: otherRoot } };
    const collect = async (envelope: StartEnvelope) => port.collectWithEvidence?.(envelope, 0) ?? {
      report: await port.collect(envelope, 0), readEvidence: port.readEvidence.bind(port),
    };
    const pending = collect(h.envelope);
    h.envelope.work.sourceDir = otherRoot;
    h.envelope.claim.ownerToken = "mutated-owner";
    const first = await pending;
    const second = await collect(other);
    const replacement = { ...ref, artifactId: "evidence-unlisted" };
    first.report.events[0]!.source = replacement;
    for (const reader of [first, second, first]) expect((await reader.readEvidence(ref)).toString()).toBe("proof");
    for (const denied of [replacement, { ...ref, hash: hx("0") }])
      await expect(first.readEvidence(denied)).rejects.toMatchObject({ code: "control-evidence-context-missing" });
    const observed = (await readFile(h.record, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(observed.map(({ argv, stdin }) => ({ argv, input: JSON.parse(stdin) }))).toEqual([
      ...[original, other].map((input) => ({ argv: ["control", "collect", "--agents", h.table], input: { input, afterSeq: 0 } })),
      ...[original, other, original].map((input) => ({ argv: ["control", "read-evidence", "--agents", h.table], input: { input, ref } })),
    ]);
  });
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the agents table takes the
  // adapter config's place and its own refusal code (spec §6.6); the symlink is still refused.
  it("requires absolute canonical regular binary and agents table files",async()=>{
    const h=await fixture();expect(()=>createCcloopExecutionPort({binary:"relative",agentsTablePath:h.table,timeoutMs:1})).toThrow("control-binary-invalid");
    const link=join(h.root,"table-link");await symlink(h.table,link);expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:link,timeoutMs:1})).toThrow("control-agents-table-invalid");
  });
  // Wave-2 review I-1 (2026-09-26): a deleted agents table must not keep the port from being built -- the panel builds
  // it once, and without it no run already in flight can be inspected, collected or handed off (ccloop T5 fix I-1).
  // Only the path's shape is Orca's to check; nothing at the path is ccloop's to refuse, at capabilities and accept.
  // The real-peer half (inspect and collect of an accepted run, capabilities refused) is ccloopPortMissingTable.test.ts.
  it("builds on an absolute agents table path with nothing at it, and still refuses a path of the wrong shape",async()=>{
    const h=await fixture(),missing=join(h.root,"deleted-agents.json");
    expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:missing,timeoutMs:1})).not.toThrow();
    expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:"deleted-agents.json",timeoutMs:1})).toThrow("control-agents-table-invalid");
    const dangling=join(h.root,"dangling-link");await symlink(join(h.root,"nowhere.json"),dangling);
    expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:dangling,timeoutMs:1})).toThrow("control-agents-table-invalid");
    expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:h.root,timeoutMs:1})).toThrow("control-agents-table-invalid");
    const linkedDir=join(h.root,"linked-dir");await symlink(h.root,linkedDir);
    expect(()=>createCcloopExecutionPort({binary:h.binary,agentsTablePath:join(linkedDir,"agents.json"),timeoutMs:1})).toThrow("control-agents-table-invalid");
  });
  // Dogfood run 3 F14 (session 86352010): the refusal stays, but it names the path, why, and the real path to pass --
  // an operator who met a bare `control-agents-table-invalid` could not tell which check refused or what to do instead.
  it("names the path, the reason and the real path when it refuses an agents table behind a symlink",async()=>{
    const h=await fixture(),link=join(h.root,"table-link");await symlink(h.table,link);
    const linkedDir=join(h.root,"linked-dir");await symlink(h.root,linkedDir);
    const message=(path:string)=>{try{createCcloopExecutionPort({binary:h.binary,agentsTablePath:path,timeoutMs:1});}catch(error){return (error as Error).message;}return "built";};
    // mutation: agentsTablePath throws its ControlError with no detail -> the bare code, red
    expect(message(link)).toBe(`control-agents-table-invalid:${link} is a symlink; pass the real path ${h.table}`);
    expect(message(join(linkedDir,"agents.json"))).toBe(`control-agents-table-invalid:${join(linkedDir,"agents.json")} is under a symlink; pass the real path ${h.table}`);
    expect(message("deleted-agents.json")).toBe("control-agents-table-invalid:deleted-agents.json is not an absolute path");
    expect(message(h.root)).toBe(`control-agents-table-invalid:${h.root} is not a regular file`);
  });
  // Wave-2 review m-1 (2026-09-26): real ccloop refuses a partial selection with no agent as agent-unselected, exit 2
  // (measured against the ccloop build); it is a refusal of the selection, so it comes back under its own name rather
  // than as a transient control-peer-exit.
  it("rethrows ccloop's agent-unselected refusal under its own name",async()=>{
    await expect((await fixture("ok",{refuse:"agent-unselected"})).port.resolveAgent({})).rejects.toMatchObject({name:"ControlError",code:"agent-unselected"});
    await expect((await fixture("ok",{refuse:"agent-unselected"})).port.listAgents()).rejects.toMatchObject({name:"ControlError",code:"agent-unselected"});
  });
  it("asks capabilities about exactly the given selection and returns ccloop's resolution without the protocol tag",async()=>{
    const h=await fixture();
    const resolution=await h.port.resolveAgent({agent:"codex",model:"gpt-6-sol"});
    expect(JSON.parse(JSON.parse(await readFile(h.record,"utf8")).stdin)).toEqual({agent:{agent:"codex",model:"gpt-6-sol"}});
    // Human ruling S6 (2026-09-27, session f341f05f): the stand-in's default answer for singleCallExecution -- null,
    // the real ccloop's answer for codex -- now travels beside the seven-key view (single-call estimate spec §4.4).
    expect(resolution).toEqual({selection:{agent:"codex",model:"gpt-6-sol",contextWindow:"agent-default"},configHash:"d".repeat(64),timeoutMs:120000,killGraceMs:5000,
      capabilities:{usageObservation:"phase-end",budgetEnforcement:"soft",contextObservation:"unavailable",handoffControl:"durable",handoffExecution:"mechanical-in-run-v1",contextWindowTokens:null,requestBoundProof:null},singleCallExecution:null});
  });
  it("lists the installations by asking capabilities with agent null",async()=>{
    const h=await fixture();
    expect(await h.port.listAgents()).toEqual({installations:[{id:"codex",kind:"codex",defaults:{model:"fixture-model",contextWindow:"agent-default"},contextOptions:["agent-default"],version:"0.0.0-fixture"}]});
    expect(JSON.parse(JSON.parse(await readFile(h.record,"utf8")).stdin)).toEqual({agent:null});
  });
  it("refuses a resolution that does not echo a field the request gave (spec M5)",async()=>{
    const h=await fixture("rewrite-model");
    await expect(h.port.resolveAgent({agent:"codex",model:"claude-opus-5-5"})).rejects.toMatchObject({code:"control-response-invalid",detail:"selection-not-echoed:model"});
    // A field the request left to the descriptor may come back as anything the descriptor says.
    expect((await h.port.resolveAgent({agent:"codex"})).selection.model).toBe("rewritten-model");
  });
  // Task 13 review Minor, promoted by the Task 14 ruling (Orca session a852f96a, 2026-10-16): a models answer about
  // another installation is not this request's answer -- shown under the requested id, it would offer one agent's
  // models for another's selection -- so it is refused as resolveAgent refuses an unechoed selection field.
  it("refuses a models answer that does not echo the requested installation",async()=>{
    expect((await (await fixture()).port.listModels!("codex",false)).installation).toBe("codex");
    await expect((await fixture("ok",{modelsInstallation:"omp"})).port.listModels!("codex",false)).rejects.toMatchObject({code:"control-response-invalid",detail:"installation-not-echoed"});
  });
  it("refuses a capabilities answer in the retired protocol-2 shape",async()=>{
    await expect((await fixture("protocol-2")).port.resolveAgent({agent:"codex"})).rejects.toThrow("control-response-invalid");
    await expect((await fixture("protocol-2")).port.listAgents()).rejects.toThrow("control-response-invalid");
  });
  it("rethrows ccloop's named refusals of a selection or table under their own names, and any other exit as a peer exit (agent selection spec §7)",async()=>{
    // Tester #773: the code once, and never `<exit>:<code>` inside the detail. mutation: pass the raw detail on -> red
    for(const code of ["agent-installation-missing","agent-context-unsupported","agent-selection-invalid","agent-version-drift","agents-table-invalid"]){
      await expect((await fixture("ok",{refuse:`${code}: detail`})).port.resolveAgent({agent:"codex"})).rejects.toMatchObject({name:"ControlError",code,detail:"detail",message:`${code}:detail`});
    }
    await expect((await fixture("ok",{refuse:"agents-table-invalid"})).port.listAgents()).rejects.toMatchObject({code:"agents-table-invalid",message:"agents-table-invalid"});
    // Plan P15 (real ccloop T5): a named refusal that is not about the selection or table (exit 2) and an unnamed
    // failure (exit 1) both stay peer exits, carrying ccloop's exit code and stderr.
    await expect((await fixture("ok",{refuse:"control-protocol-unsupported"})).port.resolveAgent({agent:"codex"})).rejects.toMatchObject({code:"control-peer-exit",detail:"2:control-protocol-unsupported"});
    await expect((await fixture("ok",{fail:"control-json-invalid"})).port.resolveAgent({agent:"codex"})).rejects.toMatchObject({code:"control-peer-exit",detail:"1:control-json-invalid"});
  });
  it("reads ccloop's error code out of a peer exit, and nothing out of any other failure",async()=>{
    const refused=await (await fixture("exit2")).port.resolveAgent({agent:"codex"}).catch((error:unknown)=>error);
    expect(peerErrorCode(refused)).toBe("remote-refusal");
    // Plan P15: the literal real ccloop produces -- exit 2, stderr `<code>: <detail>`.
    expect(peerErrorCode(new ControlError("control-peer-exit","2:agent-version-drift: table says 2.1.0"))).toBe("agent-version-drift");
    expect(peerErrorCode(new ControlError("control-response-invalid"))).toBe(null);
    expect(peerErrorCode(new Error("control-peer-exit:2:agent-version-drift"))).toBe(null);
  });
});

describe("collect's progress through the real port (labels and progress spec §3.2, criterion P2; §8 R4)",()=>{
  const progress={status:"executing",currentAttempt:1,attemptsUsed:1,attemptsRemaining:2,lastTransitionAt:"2026-09-29T00:00:00.000Z"};
  it("passes ccloop's progress through, and reads an answer without one as null",async()=>{
    const answered=await fixture("ok",{progress});
    expect((await answered.port.collect(answered.envelope,0)).progress).toEqual(progress);
    const older=await fixture();
    expect((await older.port.collect(older.envelope,0)).progress).toBeNull();
  });
  it("refuses the whole answer when progress has the wrong shape",async()=>{
    const unknownStatus=await fixture("ok",{progress:{...progress,status:"thinking"}});
    await expect(unknownStatus.port.collect(unknownStatus.envelope,0)).rejects.toThrow("control-response-invalid");
    const missingField=await fixture("ok",{progress:{status:"executing"}});
    await expect(missingField.port.collect(missingField.envelope,0)).rejects.toThrow("control-response-invalid");
  });
});

it("preserves a Codex skills failure reason from ccloop terminal state",async()=>{
 const h=await fixture("ok",{terminal:{status:"failed",currentAttempt:1,attemptsUsed:1,lastTransitionAt:"2026-10-05T00:00:00Z",waitingOnHuman:false,stopReason:"Error: codex-skills-cleanup-failed:EACCES: evidence",budgetSnapshot:{attemptsRemaining:0,timeRemainingMs:100,tokenBudgetRemaining:100},recentFailures:[]}});
 expect((await h.port.collect(h.envelope,0)).terminal).toMatchObject({outcome:"failed",stopReason:"Error: codex-skills-cleanup-failed:EACCES: evidence"});
});

// Issue fixes spec §4.2(1) (issue 15): the port kept ccloop's reason only for a codex-skills failure, so
// codex-result-invalid never reached the store. Every terminal's reason is kept now, its first 500 UTF-16 units.
const FAILED_TERMINAL = { status: "failed", currentAttempt: 1, attemptsUsed: 1, lastTransitionAt: "2026-10-08T00:00:00Z", waitingOnHuman: false, stopReason: null as string | null,
  budgetSnapshot: { attemptsRemaining: 0, timeRemainingMs: 100, tokenBudgetRemaining: 100 }, recentFailures: [] };
it("keeps ccloop's stop reason for any terminal, not only a skills failure", async () => {
  const reason = "Error: codex-result-invalid: /runs/r/attempt-1/execute-result.json";
  const h = await fixture("ok", { terminal: { ...FAILED_TERMINAL, stopReason: reason } });
  expect((await h.port.collect(h.envelope, 0)).terminal).toMatchObject({ outcome: "failed", stopReason: reason });
});
it("keeps only the first 500 UTF-16 units of a longer stop reason", async () => {
  const h = await fixture("ok", { terminal: { ...FAILED_TERMINAL, stopReason: `${"x".repeat(499)}中文 and the rest` } });
  expect((await h.port.collect(h.envelope, 0)).terminal!.stopReason).toBe(`${"x".repeat(499)}中`);
});
it("states no stop reason when ccloop gave none", async () => {
  const h = await fixture("ok", { terminal: { ...FAILED_TERMINAL, stopReason: null } });
  expect("stopReason" in (await h.port.collect(h.envelope, 0)).terminal!).toBe(false);
});

it("negotiates optional token policy separately and never sends v4 to an old peer",async()=>{
 const old=await fixture("ok",{featuresUnsupported:true});
 expect(await old.port.readFeatures?.()).toEqual({protocol:1});
 const input={...old.envelope,protocol:4,tokenPolicy:{authoredTokenCeiling:null,bindingCauses:[],inheritedUsage:{tokens:0,activeMs:0,attempts:0,sessions:0}}} as StartEnvelope;
 await expect(old.port.accept(input)).rejects.toThrow("control-token-policy-unsupported");
 expect(JSON.parse(await readFile(old.record,"utf8")).argv[1]).toBe("features");
 expect(await old.port.accept(old.envelope)).toMatchObject({kind:"accepted"});
 const modern=await fixture("ok",{features:{protocol:1,tokenPolicy:"optional-v1"}});
 expect(await modern.port.readFeatures?.()).toEqual({protocol:1,tokenPolicy:"optional-v1"});
 expect(await modern.port.accept({...input,claim:modern.envelope.claim,work:modern.envelope.work})).toMatchObject({kind:"accepted"});
});

it("distinguishes v4 unlimited and unknown snapshots and preserves allowance waiting",async()=>{
 for(const status of ["unlimited","unknown"] as const){
 const h=await fixture("ok",{features:{protocol:1,tokenPolicy:"optional-v1"},terminal:{...FAILED_TERMINAL,status:"blocked_waiting_human",waitingCause:"token-allowance",allowanceNextPhase:"verify",budgetSnapshot:{attemptsRemaining:1,timeRemainingMs:100,tokenBudgetRemaining:null,tokenRemainingStatus:status}}});
 expect((await h.port.collect({...h.envelope,protocol:4},0)).terminal).toMatchObject({tokenRemainingStatus:status,waitingCause:"token-allowance",allowanceNextPhase:"verify"});
 }
 const old=await fixture("ok",{terminal:{...FAILED_TERMINAL,budgetSnapshot:{attemptsRemaining:1,timeRemainingMs:100,tokenBudgetRemaining:null}}});
 expect((await old.port.collect(old.envelope,0)).terminal?.outcome).toBe("failed");
});

// Reported-decisions spec 2026-10-20 §6 (criterion 12): ccloop answers what the candidate's execute phase reported beside
// the four keys; Orca's strict parser accepts both, the mapper hands them on as given, and validation stays downstream.
describe("collect's reported decisions and debug through the real port",()=>{
  const decisions=[{question:"q",chose:"c",importance:"minor"},"not-an-object"];
  const debug={choseInstead:"x",reproTests:["tests/a.test.ts"]};
  it("passes both values through as ccloop answered them, on protocol 3 and 4",async()=>{
    const v3=await fixture("ok",{decisions,debug});
    const r3=await v3.port.collect(v3.envelope,0);
    expect([r3.decisions,r3.debug]).toEqual([decisions,debug]);
    const v4=await fixture("ok",{decisions:"x",debug:null,features:{protocol:1,tokenPolicy:"optional-v1"}});
    const r4=await v4.port.collect({...v4.envelope,protocol:4},0);
    expect([r4.decisions,r4.debug]).toEqual(["x",null]);
  });
  // The two keys are opaque, but the answer around them stays strict: an unknown top-level key refuses it on both protocols.
  it("refuses an answer with an unknown top-level key, on protocol 3 and 4",async()=>{
    const v3=await fixture("ok",{decisions,collectExtra:{extra:1}});
    await expect(v3.port.collect(v3.envelope,0)).rejects.toThrow("control-response-invalid");
    const v4=await fixture("ok",{decisions,collectExtra:{extra:1},features:{protocol:1,tokenPolicy:"optional-v1"}});
    await expect(v4.port.collect({...v4.envelope,protocol:4},0)).rejects.toThrow("control-response-invalid");
  });
  it("leaves both keys absent for an answer without them",async()=>{
    const h=await fixture();
    const report=await h.port.collect(h.envelope,0);
    expect(["decisions" in report,"debug" in report]).toEqual([false,false]);
  });
});

// Failure-cause spec 2026-10-21 §3 (ccloop failure-causes spec §5) and ccloop priorFailures spec §3: ccloop e43f2a3 answers
// `failureCause` at collect's top level for a terminal run. Orca's parse is strict, so without this key every collect of a
// failed run would be refused; the port keeps the cause (detail bounded) and the terminal's last rejection.
describe("collect's failure cause and last rejection through the real port",()=>{
  const cause={cause:"rate-limited",phase:"execute",retries:3,detail:"stream error: last status: 429"};
  const failures=[{rejectCategory:"verifier-rejected",primaryTargetPaths:["a.js"],failingCommand:null},{rejectCategory:"required-check-failed",primaryTargetPaths:["b.js"],failingCommand:"npm test"}];
  it("accepts and keeps the top-level cause on protocol 3 and 4, and the terminal's last rejection",async()=>{
    const v3=await fixture("ok",{terminal:{...FAILED_TERMINAL,recentFailures:failures},collectExtra:{failureCause:cause}});
    expect((await v3.port.collect(v3.envelope,0)).terminal).toMatchObject({outcome:"failed",failureCause:cause,lastFailure:{rejectCategory:"required-check-failed",failingCommand:"npm test"}});
    const v4=await fixture("ok",{terminal:{...FAILED_TERMINAL,budgetSnapshot:{...FAILED_TERMINAL.budgetSnapshot,tokenRemainingStatus:"known"}},collectExtra:{failureCause:cause},features:{protocol:1,tokenPolicy:"optional-v1"}});
    expect((await v4.port.collect({...v4.envelope,protocol:4},0)).terminal).toMatchObject({failureCause:cause});
  });
  it("reads a cause a newer ccloop adds as itself, and keeps only the first 512 units of its detail",async()=>{
    const h=await fixture("ok",{terminal:FAILED_TERMINAL,collectExtra:{failureCause:{...cause,cause:"some-new-cause",detail:"d".repeat(600)}}});
    const terminal=(await h.port.collect(h.envelope,0)).terminal!;
    expect([terminal.failureCause?.cause,terminal.failureCause?.detail?.length]).toEqual(["some-new-cause",512]);
  });
  it("a setup-failed cause in phase setup parses in collect and the drive record",async()=>{
    const setup={cause:"setup-failed",phase:"setup",retries:0,detail:"npm ci exit=1"};
    const h=await fixture("ok",{terminal:FAILED_TERMINAL,collectExtra:{failureCause:setup}});
    expect((await h.port.collect(h.envelope,0)).terminal).toMatchObject({failureCause:setup});
  });
  it("still refuses a cause of the wrong shape",async()=>{
    const h=await fixture("ok",{terminal:FAILED_TERMINAL,collectExtra:{failureCause:{...cause,extra:1}}});
    await expect(h.port.collect(h.envelope,0)).rejects.toThrow("control-response-invalid");
  });
  it("states neither when ccloop gave no cause and no rejection",async()=>{
    const h=await fixture("ok",{terminal:FAILED_TERMINAL});
    const terminal=(await h.port.collect(h.envelope,0)).terminal!;
    expect(["failureCause" in terminal,"lastFailure" in terminal]).toEqual([false,false]);
  });
});

describe("collect's observed allowlist misses through the real port", () => {
  const terminal = { ...FAILED_TERMINAL, status: "blocked_waiting_human", waitingOnHuman: true, stopReason: "allowlist miss: tests/a.test.ts" };
  const misses = [{ repoKey: null, path: "tests/a.test.ts" }, { repoKey: null, path: "tests/b.test.ts" }];
  it("accepts concrete misses on protocol 3 and 4 while an older peer leaves them absent", async () => {
    const v3 = await fixture("ok", { terminal, collectExtra: { pathPolicyMisses: misses } });
    expect((await v3.port.collect(v3.envelope, 0)).pathPolicyMisses).toEqual(misses);
    const v4 = await fixture("ok", { terminal: { ...terminal, budgetSnapshot: { ...terminal.budgetSnapshot, tokenRemainingStatus: "known" } },
      collectExtra: { pathPolicyMisses: misses }, features: { protocol: 1, tokenPolicy: "optional-v1" } });
    expect((await v4.port.collect({ ...v4.envelope, protocol: 4 }, 0)).pathPolicyMisses).toEqual(misses);
    const old = await fixture("ok", { terminal });
    expect((await old.port.collect(old.envelope, 0)).pathPolicyMisses).toBeUndefined();
  });

  it("refuses task-path evidence on a single-call work item", async () => {
    const h = await fixture("ok", { terminal, collectExtra: { pathPolicyMisses: misses } });
    const single = { ...h.envelope, work: { kind: "single-call", prompt: "p", responseSchema: {}, maxOutputTokens: 1, sourceDir: h.root } } as StartEnvelope;
    await expect(h.port.collect(single, 0)).rejects.toThrow("control-response-invalid");
  });

  it("refuses duplicate, non-relative, unknown-repository and wrong-terminal evidence", async () => {
    for (const [reported, status, reason] of [
      [[misses[0], misses[0]], "blocked_waiting_human", terminal.stopReason],
      [[{ repoKey: null, path: "../outside" }], "blocked_waiting_human", terminal.stopReason],
      [[{ repoKey: "ghost", path: "tests/a.test.ts" }], "blocked_waiting_human", terminal.stopReason],
      [misses, "failed", terminal.stopReason],
      [misses, "blocked_waiting_human", "denylist match: tests/a.test.ts"],
    ] as const) {
      const h = await fixture("ok", { terminal: { ...terminal, status, stopReason: reason }, collectExtra: { pathPolicyMisses: reported } });
      await expect(h.port.collect(h.envelope, 0)).rejects.toThrow("control-response-invalid");
    }
  });
});

// ccloop declared-context-window spec 2026-10-21 §2.3 (#70): a resolution whose window is the installation's declared value
// says so; Orca's strict parse accepts the marker and returns it, so frozenSlotOf can keep it.
it("accepts and returns a resolution's installation-declared window marker",async()=>{
  const h=await fixture("ok",{resolutionExtra:{contextWindowSource:"installation-declared"}});
  expect((await h.port.resolveAgent({agent:"codex"})).contextWindowSource).toBe("installation-declared");
  const wrong=await fixture("ok",{resolutionExtra:{contextWindowSource:"catalog"}});
  await expect(wrong.port.resolveAgent({agent:"codex"})).rejects.toThrow("control-response-invalid");
});
