import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openControlStore } from "../../../src/control/store.js";

// #644 R9-3 (master spec §9.14): a fresh control store costs ~200-340 ms (the 118-statement schema, fsyncs); this fixture
// opens ~1,600 of them across the suite. The first call in a test file creates one store the production way and keeps it
// as a template; every call clones its file (APFS clonefile where available) and rewrites the one row that names the
// directory. A freshly created store holds only `meta` (schemaVersion, identity) and the zeroed `projection_state`
// singleton, so the clone is the state a fresh open would leave. Criteria that test store creation itself call
// `openControlStore` directly and keep the fresh path.
let template: Promise<string> | undefined;
async function templateFile(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-control-template-")));
  const store = await openControlStore({ stateDir: join(root, "state") });
  store.close();
  return join(root, "state", "control.sqlite");
}
function seedFromTemplate(source: string, stateDir: string): void {
  mkdirSync(stateDir, { mode: 0o700 });
  const target = join(stateDir, "control.sqlite");
  copyFileSync(source, target, constants.COPYFILE_FICLONE);
  const db = new DatabaseSync(target);
  try {
    const { host } = JSON.parse(String(db.prepare("SELECT value FROM meta WHERE key='identity'").get()!.value)) as { host: string };
    db.prepare("UPDATE meta SET value=? WHERE key='identity'").run(JSON.stringify({ host, path: stateDir }));
  } finally { db.close(); }
}

/** Issue-fixes spec §5.2: `now` is the store's clock (ms); absent, the store reads Date.now. */
export async function openTestStore(options: { now?: () => number } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-control-")));
  const stateDir = join(root, "state");
  // A criterion may point TMPDIR at a directory of its own and remove it between cases, taking the template with it:
  // a template whose file is gone is built again.
  let source = await (template ??= templateFile());
  if (!existsSync(source)) source = await (template = templateFile());
  seedFromTemplate(source, stateDir);
  const store = await openControlStore({ stateDir, ...(options.now ? { now: options.now } : {}) });
  return { root, store, async dispose() { store.close(); await rm(root, { recursive: true, force: true }); } };
}

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createGroup, putWork } from "../../../src/control/commands.js";
import type { ControlStore } from "../../../src/control/store.js";
import type { ClaimInput, WorkInput } from "../../../src/control/types.js";
import type { AgentResolution, AgentSelection, PartialSelection } from "../../../src/control/agentSelection.js";
import type { AgentsView } from "../../../src/control/executionPort.js";
import type { CapabilityViewV1 } from "../../../src/control/webProtocol.js";
// Human authorization (2026-09-24, ruling-88): upgraded to the v2 wire vocabulary (G1 seam A
// Task 3) so callers exercise a strict-capable answer rather than the retired v1 shape.
// Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the view carries no protocol
// tag any more -- capabilities protocol 3 answers it inside one selection's resolution (spec §4.6).
export const caps:CapabilityViewV1={usageObservation:"realtime",budgetEnforcement:"bounded",contextObservation:"realtime",handoffControl:"durable",handoffExecution:"mechanical-in-run-v1",contextWindowTokens:200000,requestBoundProof:{scheme:"adapter-request-bound-v1",version:"1",workDimensions:["activeMs","tokens"],handoffDimensions:["activeMs","tokens"],evidenceKind:"offline-peer-v1"}};
/** Agent selection spec §3: the complete selection every legacy fixture work item is frozen with. */
export const fixtureAgent:AgentSelection={agent:"codex",model:"fixture-model",contextWindow:"agent-default"};
/** A capabilities-v3 answer for `partial`: the given fields echoed (spec M5), the fixture's defaults for the rest. */
export const resolvedAs=(capabilities:CapabilityViewV1,partial:PartialSelection={}):AgentResolution=>({selection:{...fixtureAgent,...partial},configHash:"config1",timeoutMs:120_000,killGraceMs:5_000,capabilities,singleCallExecution:"v1"});
export const agentsView:AgentsView={installations:[{id:"codex",kind:"codex",defaults:{model:"fixture-model",contextWindow:"agent-default"},contextOptions:["agent-default"],version:"0.0.0-fixture"}]};
export const amount=(tokens:number,activeMs=10000,attempts=10,sessions=10)=>({tokens,activeMs,attempts,sessions});
export function seedBudgetCase(store:ControlStore,mode:"strict"|"soft"="strict") {
  createGroup(store,{groupId:"g1",projectKey:"example/repo",goal:"Ship",successConditions:["checks pass"],budgetMode:mode,limit:amount(100,1000000,100,100),reviewReserve:amount(10,100,1,1),deadlineAt:null},{commandId:"create",expectedRevision:0,by:"human"});
  const w1:WorkInput={workItemId:"T1",taskId:"T1",kind:"task",dependsOn:[],contract:{scope:{allowedPaths:["one"]}},configHash:"config1",agent:fixtureAgent,grant:{work:amount(60,100000,2,2),handoff:amount(10,1000,0,0)}};
  const w2:WorkInput={...w1,workItemId:"T2",taskId:"T2",contract:{scope:{allowedPaths:["two"]}},grant:{work:amount(25,100000,2,2),handoff:amount(5,1000,0,0)}};
  putWork(store,"g1",w1,{commandId:"w1",expectedRevision:1,by:"human"});
  putWork(store,"g1",w2,{commandId:"w2",expectedRevision:2,by:"human"});
  const t1Claim:ClaimInput={groupId:"g1",workItemId:"T1",commandId:"claim1",expectedRevision:3,by:"service",graphVersion:3,targetVersion:1,capabilities:caps};
  const t2Claim:ClaimInput={...t1Claim,workItemId:"T2",commandId:"claim2"};
  const bytes=Buffer.from('{"source":"offline-peer","cumulative":40}');
  writeFileSync(join(store.stateDir,"usage-source.json"),bytes,{mode:0o600});
  const usageRef={artifactId:"usage-source",hash:createHash("sha256").update(bytes).digest("hex")};
  return {t1Claim,t2Claim,usageRef,w1,w2};
}
