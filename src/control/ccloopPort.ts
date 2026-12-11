import { savedResultCollectionSchema,savedResultSourceEligibilitySchema,savedResultEligibilitySchema,savedResultSettlementSchema } from "./savedResultProtocol.js";
import { taskResultCollectionSchema,TaskResultUnsupportedError,TASK_RESULT_RPC_TIMEOUT_MS,MAX_TASK_RESULT_EVIDENCE_BYTES } from './taskResultProtocol.js';
import { execFile } from "node:child_process";
import { DISPATCHED_RUN_ENV } from "./commandClient.js";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { ControlFeatures, AgentsView, AgentModelsView, ExecutionPort, ExecutionReport, ExecutionStatus, StartEnvelope } from "./executionPort.js";
import type { ArtifactRef, HandoffAck } from "./types.js";
import type { AgentResolution, PartialSelection } from "./agentSelection.js";
import { ControlError, type NonDurableControlErrorCode } from "./errors.js";
import { EVIDENCE_READER_OPEN_BYTES, startEvidenceReaderSession, type EvidenceReaderSession } from "./evidenceReaderClient.js";
import type { AdmissionGate } from "./admissionGate.js";
import { agentSelectionSchema, artifactSchema, candidateSchema, contextWindowSchema, idSchema, runProgressSchema, safeInteger, transcriptEntrySchema } from "./schema.js";
import { capabilityViewSchema } from "./webProtocol.js";
import { byModelSchema } from "./usageLedger.js";
import { boundFailureCause, boundLastFailure, boundStopReason, runFailureCauseSchema } from "./driveRecord.js";
import { exactObservedPath, pathPolicyMissesSchema } from "./pathPolicyMisses.js";
import { toolRulesReportSchema } from "./toolRules.js";
import { agentObservationSchema, agentPreviewSchema, agentReceiptSchema } from "./agentInstallationProtocol.js";
import { recordObservedVersions } from "../agents/versionRefresh.js";
import { attemptRecordSchema } from "./attemptRecord.js";
import { reportEvidenceRefs } from "./reportEvidence.js";

const MAX_OUTPUT=24*1024*1024;
const UNSUPPORTED_EVIDENCE_READER = Symbol("unsupported evidence reader");
const executionStatusSchema=z.discriminatedUnion("kind",[
 // Tester follow-up J (#308): `launch` is optional and additive (ccloop 9c83b38 accept.ts); an older ccloop never sends it.
 z.object({kind:z.literal("absent")}).strict(),z.object({kind:z.literal("unknown"),launch:z.literal("never-claimed").optional()}).strict(),
 z.object({kind:z.literal("accepted"),executionId:z.string().min(1),configHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 z.object({kind:z.literal("stopped"),proof:z.object({executionId:z.string().min(1),generation:safeInteger.positive(),isolated:z.literal(true),source:artifactSchema}).strict()}).strict(),
]);
const handoffAckSchema=z.discriminatedUnion("kind",[
 z.object({kind:z.literal("latched"),requestId:z.string().min(1)}).strict(),
 z.object({kind:z.literal("complete"),requestId:z.string().min(1),checkpointId:z.string().min(1)}).strict(),
 z.object({kind:z.literal("unknown"),requestId:z.string().min(1)}).strict(),
]);
const amountSchema=z.object({tokens:safeInteger,activeMs:safeInteger,attempts:safeInteger,sessions:safeInteger}).strict();
// Accounts spec §14 / D7: `byModel` is optional so this Orca reads a ccloop that emits it and one that does not (the
// re-pin must not make every collect fail); its entries are strict, sorted and unique, so a malformed one refuses the answer.
const eventSchema=z.object({runId:z.string().min(1),generation:safeInteger.positive(),eventSeq:safeInteger.positive(),bucket:z.enum(["work","handoff"]),cumulative:amountSchema.nullable(),source:artifactSchema,byModel:byModelSchema.nullable().optional(),phase:z.enum(["plan","execute","verify","setup"]).optional()}).strict();
const terminalSchema=z.object({status:z.enum(["succeeded","blocked_waiting_human","exhausted","cancelled","failed"]),currentAttempt:safeInteger,attemptsUsed:safeInteger,lastTransitionAt:z.string(),waitingOnHuman:z.boolean(),stopReason:z.string().nullable(),budgetSnapshot:z.object({attemptsRemaining:safeInteger,timeRemainingMs:safeInteger,tokenBudgetRemaining:safeInteger.nullable()}).strict(),recentFailures:z.array(z.object({rejectCategory:z.string(),primaryTargetPaths:z.array(z.string()),failingCommand:z.string().nullable()}).strict())}).strict();
// Labels and progress spec §3.2 (§8 R4, R5): progress is optional, so an Orca landed before ccloop emits it still reads
// every answer (push Orca first); its shape is strict, so a wrong one refuses the whole answer.
// Reported-decisions spec 2026-10-20 §6: `decisions` and `debug` are what the candidate's execute phase reported, optional
// (an older ccloop omits them) and opaque here -- reportedDecisions.ts and runLedger.ts validate them, never this parser.
// Failure-cause spec 2026-10-21 §3 (ccloop failure-causes spec §5): `failureCause` sits at the top level, present only
// for a terminal run that has one; optional, so a ccloop from before it still parses.
// ccloop per-contract tool rules spec 2026-10-22 §5: `toolRules` is the run's tool-rule report, top level by the same rule,
// present only for a contract with rules; strict, so a report of the wrong shape refuses the answer.
// Live transcript spec 2026-10-23 §10.2.4 (ccloop f4de340): `transcripts` lists the run's agent calls at the top level, present
// iff there is at least one, on protocols 3 and 4; optional so an older ccloop still parses. Handed on as given (§10, §12).
// Tester round 3 spec §3: the floor of a loop call that ended without a usage report; optional so an older ccloop still parses.
// Multi-directory projects spec §7.2 / §11.6: one entry per extra repository, present iff the contract has additionalRepos.
const collectedDirSchema=z.object({key:z.string().min(1),resultRepo:z.string().min(1),changedPaths:z.array(z.string()),attemptSha:z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).nullable()}).strict();
// Memory in runs spec 2026-11-20 §3: ccloop's echo of the bundle it actually dispatched, present iff the envelope
// carried `work.memory` and never null. Strict, so a wrong shape refuses the collect like every other report field.
const memoryReportSchema=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/),ids:z.array(safeInteger.positive()).min(1).max(64),tokens:safeInteger.positive()}).strict();
// Worker-lost recovery spec 2026-11-12 §5 (ccloop d79f846): `worker` only for a claimed loop run with neither a candidate nor a
const workerSchema=z.object({state:z.enum(["lost","undetermined"]),reason:z.string()}).strict();
// Tester follow-up G §10.2 / Part 5 (ccloop C4, mirrored from its command.ts): `handoffFiles` iff the envelope had
// work.handoff, `liveNotes` iff ccloop acknowledged a note. `liveCeilingStop` (ccloop, part 2 of the same round) is only
// accepted here so a repin cannot refuse a collect; part B consumes it.
const handoffFileSchema=z.object({present:z.boolean(),bytes:safeInteger.nullable()}).strict();
const handoffFilesSchema=z.object({handoff:handoffFileSchema,summary:handoffFileSchema}).strict();
const liveNotesReportSchema=z.object({delivered:z.array(z.object({id:z.string().min(1),phase:z.enum(["plan","execute","verify"]),attempt:safeInteger.positive(),at:z.string().datetime({offset:true})}).strict()).max(256)}).strict();
const liveCeilingStopSchema=z.object({revision:safeInteger.positive(),tokens:safeInteger,cause:z.enum(["group","pause-line","task-cap"]),observedTokens:safeInteger,phase:z.enum(["plan","execute","verify"]),at:z.enum(["mid-call","boundary"])}).strict();
export const liveUsageSchema=z.object({schema:z.literal("ccloop-live-usage-v1"),runId:idSchema,attempt:safeInteger.positive(),phase:z.enum(["plan","execute","verify"]),callId:z.string().regex(/^call-[^/]+$/),threadId:z.string().uuid(),tokens:safeInteger.positive(),observedAt:z.string().datetime(),revision:safeInteger.positive()}).strict();
// Tester #349: the run's Codex sessions ccloop could not delete (a newer ccloop's optional collect key; absent otherwise).
export const sessionCleanupSchema=z.array(z.object({threadId:z.string().uuid(),home:z.string().min(1),state:z.enum(["failed","retry-failed"]),detail:z.string(),command:z.array(z.string().min(1)).min(1).max(256).optional(),userHome:z.string().min(1).optional()}).strict()).min(1);
// #644 round eight (spec 2026-12-09 §4 finding 13): `contextUsage` is advisory and parsed loosely here; the driver
// safeParses it (executionDriver.ts contextUsageSchema), so a malformed reading is ignored and never fails collect.
const collectionSchema=z.object({events:z.array(eventSchema),candidate:candidateSchema.nullable(),terminal:terminalSchema.nullable(),progress:runProgressSchema.nullable().optional(),decisions:z.unknown().optional(),debug:z.unknown().optional(),flow:z.unknown().optional(),failureCause:runFailureCauseSchema.optional(),pathPolicyMisses:pathPolicyMissesSchema.optional(),toolRules:toolRulesReportSchema.optional(),transcripts:z.array(transcriptEntrySchema).min(1).optional(),usageLowerBound:z.object({tokens:safeInteger.positive()}).strict().optional(),dirs:z.array(collectedDirSchema).optional(),handoffFiles:handoffFilesSchema.optional(),liveNotes:liveNotesReportSchema.optional(),liveCeilingStop:liveCeilingStopSchema.optional(),liveUsage:liveUsageSchema.optional(),contextUsage:z.unknown().optional(),worker:workerSchema.optional(),sessionCleanup:sessionCleanupSchema.optional(),attempt:attemptRecordSchema.optional(),memory:memoryReportSchema.optional()}).strict();
const collectionV4Schema=collectionSchema.extend({terminal:terminalSchema.extend({waitingCause:z.literal("token-allowance").optional(),allowanceNextPhase:z.enum(["plan","execute","verify"]).optional(),budgetSnapshot:z.object({attemptsRemaining:safeInteger,timeRemainingMs:safeInteger,tokenBudgetRemaining:safeInteger.nullable(),tokenRemainingStatus:z.enum(["known","unlimited","unknown"])}).strict()}).nullable()});

const evidenceSchema=z.object({artifactId:z.string().min(1),hash:z.string().regex(/^[a-f0-9]{64}$/),base64:z.string()}).strict();
// Agent selection spec §4.6: capabilities protocol 3. Two shapes, chosen by the request: `agent: null` answers the
// table view, a partial selection answers that selection's resolution (its seven-key capability view carries no protocol tag).
const agentsViewSchema=z.object({protocol:z.literal(3),installations:z.array(z.object({id:idSchema,kind:z.string().min(1),defaults:z.object({model:z.string().min(1),contextWindow:contextWindowSchema}).strict(),contextOptions:z.array(contextWindowSchema).min(1),version:z.string().min(1)}).strict())}).strict();
// Single-call estimate spec §4.4: a selection's resolution also answers singleCallExecution, beside the view, never in it.
// Accounts D8: `usageBreakdown` is accepted beside it when ccloop states it; Orca consumes no behavior from it.
// OMP single call (spec 2026-10-14 §4): `singleCallOutputCap`, when ccloop states it, is the cap the agent's call runs
// under; optional (an older ccloop omits it), nullable, never frozen (frozenSlotOf copies field by field).
// Spec 2026-10-15 §6.2: "v1-soft" (codex) -- a single call whose output bound is checked after the fact.
// ccloop declared-context-window spec 2026-10-21 §2.3 (#70): `contextWindowSource` is present only when the window is the
// installation's declared value, never the catalog's; frozen (frozenSlotOf), so stored records can show it.
const agentResolutionSchema=z.object({protocol:z.literal(3),selection:agentSelectionSchema,configHash:z.string().regex(/^[a-f0-9]{64}$/),timeoutMs:safeInteger.positive().max(2_147_483_647),killGraceMs:safeInteger.max(60_000),capabilities:capabilityViewSchema,singleCallExecution:z.enum(["v1","v1-soft"]).nullable(),singleCallOutputCap:safeInteger.positive().nullable().optional(),usageBreakdown:z.enum(["per-model","unavailable"]).optional(),contextWindowSource:z.literal("installation-declared").optional()}).strict();
// Spec 2026-10-15 §3, §5: ccloop's `control models` answer (ccloop-models-v1), strict, so a wrong one refuses the answer.
const agentModelsSchema=z.object({schema:z.literal("ccloop-models-v1"),installation:idSchema,kind:z.string().min(1),source:z.enum(["cache","probe","none"]),observedAt:z.string().datetime().nullable(),
 models:z.array(z.object({model:z.string().min(1).max(200),contextWindowTokens:safeInteger.positive().nullable(),maxOutputTokens:safeInteger.positive().nullable(),singleCallExecution:z.enum(["v1","v1-soft"]).nullable()}).strict())}).strict();
export const ccloopCollectionSchema=collectionSchema;
export const ccloopResolutionSchema=agentResolutionSchema;

/** Spec 2026-10-15 ccloop error codes §4.1: the most of a peer's stderr Orca keeps or shows, in UTF-16 code units. */
export const PEER_DETAIL_MAX = 512;
/**
 * ccloop's leading code: `<exit>:<code>` followed by the end, whitespace, `: ` or a final `:` -- so `1:file:///x` names
 * no code (plan correction K1: a bare `:` after the code is a URL's, not ccloop's `<code>: <detail>`).
 */
const PEER_CODE = /^[^:]*:([a-z][a-z0-9-]{0,63})(?=$|\s|:\s|:$)/;
/** C0 and C1 control characters, written as \u escapes in this source (never as raw bytes). */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u0080-\u009f]/g;
export interface PeerFailure { readonly exit: string; readonly code: string | null; readonly detail: string }

function cutDetail(text: string): string {
  const flat = text.trim().replace(CONTROL_CHARACTERS, " ").trim();
  if (flat.length <= PEER_DETAIL_MAX) return flat;
  let end = PEER_DETAIL_MAX - 1;
  const last = flat.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${flat.slice(0, end)}…`;
}

/**
 * A `control-peer-exit` (ccloop exited non-zero; its detail is `<exit>:<stderr>`) taken apart: the exit, ccloop's leading
 * code when it printed one, and the rest of its stderr cut for storage and display. Null for any other failure.
 */
export function peerFailure(error: unknown): PeerFailure | null {
  if (!(error instanceof ControlError) || error.code !== "control-peer-exit") return null;
  const raw = error.detail ?? "";
  const colon = raw.indexOf(":");
  const exit = colon === -1 ? raw : raw.slice(0, colon), stderr = colon === -1 ? "" : raw.slice(colon + 1);
  const code = PEER_CODE.exec(raw)?.[1] ?? null;
  return { exit, code, detail: cutDetail(code === null ? stderr : stderr.slice(code.length).replace(/^:/, "")) };
}

/**
 * The ccloop error code inside a `control-peer-exit` (ccloop prints `<code>[: detail]` on stderr and exits non-zero),
 * or null for any other failure. Agent selection spec §7: `agent-selection-rejected:<taskId|slot>:<ccloop code>`
 * names the code, so it is read here, where the peer's output is parsed, and nowhere else.
 */
export function peerErrorCode(error: unknown): string | null {
  return peerFailure(error)?.code ?? null;
}

/** §4.3: the code Orca stores for a failure -- ccloop's own for a peer exit (else `control-peer-exit`), another ControlError's code. */
export function peerCode(error: ControlError): string {
  if (error.code !== "control-peer-exit") return error.code;
  return peerFailure(error)?.code ?? "control-peer-exit";
}

/** §4.4: a peer exit after its reason prefix -- `<exit>[:<code>][: <detail>]`, the detail cut. */
export function peerExitText(failure: PeerFailure): string {
  const body = failure.code === null ? failure.detail : failure.detail === "" ? failure.code : `${failure.code}: ${failure.detail}`;
  return body === "" ? failure.exit : `${failure.exit}:${body}`;
}

/** §4.2: the message of a `ccloop-failed` answer. */
export function ccloopFailedMessage(failure: PeerFailure): string {
  return `ccloop-failed:${failure.code ?? "unknown"}${failure.detail === "" ? "" : `: ${failure.detail}`}`;
}

/** §4.9: the stderr line for a peer failure a path leaves as "unknown"; null for any other failure. */
export function peerFailureLogLine(runId: string, error: unknown): string | null {
  const failure = peerFailure(error);
  if (failure === null) return null;
  return `orca-driver: ${runId}: ccloop ${failure.code ?? "unknown"}${failure.detail === "" ? "" : `: ${failure.detail}`}\n`;
}
/** Agent selection spec §7: ccloop's refusals of a selection or table, which a caller must be able to tell apart. */
// Wave-2 review m-1 (2026-09-26): agent-unselected too -- ccloop refuses a partial selection with no agent by that name
// (exit 2), and it is a selection refusal like the others, not a transient peer exit.
const NAMED_REFUSALS=new Set(["agent-installation-missing","agent-context-unsupported","agent-selection-invalid","agent-version-drift","agents-table-invalid","agent-unselected"] as const);
type NamedRefusal=typeof NAMED_REFUSALS extends Set<infer T>?T:never;
/** A capabilities call's failure: one of ccloop's named refusals is rethrown under its own name, anything else as it was. */
function named(error:unknown):unknown {
 const code=peerErrorCode(error);
 return code!==null&&NAMED_REFUSALS.has(code as NamedRefusal)?new ControlError(code as NamedRefusal,(error as ControlError).detail):error;
}

function regularAbsolute(path:string,code:NonDurableControlErrorCode,executable=false):string {
 try {const stat=lstatSync(path);if(!isAbsolute(path)||realpathSync(path)!==path||!stat.isFile()||stat.isSymbolicLink()||(executable&&(stat.mode&0o111)===0))throw new Error();return path;}
 catch{throw new ControlError(code);}
}
/**
 * Wave-2 review I-1 (2026-09-26): the agents table's path is checked for its shape only, as ccloop's own
 * assertAgentsTablePath does -- absolute, and if anything is there, a canonical regular file (a symlink, dangling or
 * not, is refused). A path with nothing at it passes: a deleted table must not keep the port from being built, or no
 * run already in flight could be inspected, collected or handed off (ccloop T5 fix I-1, spec §12 I4). Whether the
 * table exists and holds is ccloop's to say, at capabilities and accept (agents-table-invalid).
 *
 * Exported for final review I-1 (2026-09-26): `createTrustedControlConfig` (src/panel/controlConfig.ts) has its own,
 * separate existence check on this same path at assembly, which the port-level fix above never reached. It reuses
 * this same shape check rather than a second copy of it, so the two checks cannot drift again.
 */
export function agentsTablePath(path:string):string {
 // Dogfood run 3 F14 (session 86352010): each refusal names the path, why, and (behind a link) the real path to pass.
 const invalid=(why:string)=>new ControlError("control-agents-table-invalid",`${path} ${why}`);
 if(!isAbsolute(path))throw invalid("is not an absolute path");
 let stat;
 try{stat=lstatSync(path);}catch(error){const code=(error as NodeJS.ErrnoException).code;if(code==="ENOENT")return path;throw invalid(`cannot be read (${String(code)})`);}
 const real=()=>{try{return realpathSync(path);}catch{return null;}};
 if(stat.isSymbolicLink()){const target=real();throw invalid(target===null?"is a symlink whose target does not exist":`is a symlink; pass the real path ${target}`);}
 if(!stat.isFile())throw invalid("is not a regular file");
 const target=real();
 if(target!==path)throw invalid(target===null?"cannot be resolved":`is under a symlink; pass the real path ${target}`);
 return path;
}
/** ccloop's drift detail (src/agents/materialize.ts): `<installation>: table <recorded>, observed <installed>`. */
const DRIFT_DETAIL=/^(\S+): table (\S+), observed \S+$/;
/**
 * CLI v2 spec §15.4: the run a control call is about -- `claim.runId` of the start envelope, sent bare (accept, inspect)
 * or as `input` (collect, handoff, evidence reads) -- or null for a call about no run (features, agents, models).
 */
export function dispatchedRunOf(payload:unknown):string|null{
 const claimOf=(value:unknown)=>typeof value==="object"&&value!==null?(value as {claim?:{runId?:unknown}}).claim:undefined;
 const runId=claimOf(payload)?.runId??claimOf((payload as {input?:unknown}|null)?.input)?.runId;
 return typeof runId==="string"&&runId!==""?runId:null;
}
/**
 * `dispatchedPersonDir` (CLI v2 spec §15.3-§15.4): read per call (the panel knows it once its store is open), the empty directory a dispatched run's ORCA_PERSON_DIR names, so the
 * person's token store is not where its CLI looks. Every call about a run starts its ccloop with ORCA_DISPATCHED_RUN set
 * to that run, and every process ccloop starts for the run (the worker, each agent) inherits it.
 *
 * Tester #439: every call also starts its ccloop with CCLOOP_WORKER_RECEIPT_TIMEOUT_MS (ccloop dc8f8cd; unset there means
 * 2000 ms, which a loaded machine misses and the run blocks `launch-never-claimed`). A non-empty value in the panel's own
 * environment (`env`, default process.env, read per call) is the person's and passes through; otherwise 10000.
 */
export const WORKER_RECEIPT_TIMEOUT_ENV="CCLOOP_WORKER_RECEIPT_TIMEOUT_MS";
const ORCA_WORKER_RECEIPT_TIMEOUT_MS="10000";
/**
 * #644 S14-2: opt-in knobs for the report-scoped evidence reader. Absent means the unary reader, byte for byte.
 * Assembly supplies the exact commit from the verified release artifact when the operator opts in.
 */
export interface EvidenceReaderOptions {
  /** Exact 40-hex commit verified at the release boundary or supplied by a private paired fixture. */
  verifiedCommit: string;
  /** Most concurrent reader children this port owns. */
  maxSessions?: number;
  /** Test/qualification bound for a close or reap; production uses the transport default. */
  closeTimeoutMs?: number;
}
const DEFAULT_EVIDENCE_READERS = 4;
const EVIDENCE_CHUNK_MAX = 8;

export function createCcloopExecutionPort(options:{binary:string;agentsTablePath:string;timeoutMs:number;log?:(line:string)=>void;dispatchedPersonDir?:()=>string|undefined;env?:NodeJS.ProcessEnv;admissionGate?:AdmissionGate;evidenceReader?:EvidenceReaderOptions}):ExecutionPort {
 const binary=regularAbsolute(options.binary,"control-binary-invalid",true),table=agentsTablePath(options.agentsTablePath);
 if(!Number.isSafeInteger(options.timeoutMs)||options.timeoutMs<=0)throw new ControlError("control-port-options-invalid");
 const evidenceContext=new Map<string,StartEnvelope>(),key=(ref:ArtifactRef)=>`${ref.artifactId}:${ref.hash}`;
 /** The env every child this port starts inherits: the panel's, the receipt timeout and a dispatched run's isolation. */
 const callEnv=(run:string|null,personDir:string|undefined)=>{
   const panelEnv=options.env??process.env,receipt=panelEnv[WORKER_RECEIPT_TIMEOUT_ENV];
   return {...panelEnv,[WORKER_RECEIPT_TIMEOUT_ENV]:receipt===undefined||receipt===""?ORCA_WORKER_RECEIPT_TIMEOUT_MS:receipt,
    ...(run===null?{}:{[DISPATCHED_RUN_ENV]:run,...(personDir===undefined?{}:{ORCA_PERSON_DIR:personDir})})};
 };
 const peer=(method:string,payload:unknown,timeoutMs=options.timeoutMs)=>new Promise<unknown>((resolve,reject)=>{
   const run=dispatchedRunOf(payload);
   const personDir=run===null?undefined:options.dispatchedPersonDir?.();
   const env=callEnv(run,personDir);
   const capability = method === "evidence-reader-capability";
   const maxBuffer = capability ? 1024 : MAX_OUTPUT;
   const child=execFile(binary,["control",method,"--agents",table],{encoding:"utf8",maxBuffer,timeout:timeoutMs,env},(error,stdout,stderr)=>{
    if (capability && (error as { code?: unknown } | null)?.code === 1 && stderr === "control-command-invalid\n" && stdout === "") return resolve(UNSUPPORTED_EVIDENCE_READER);
    if(error){const e=error as Error&{code?:number|string;killed?:boolean};if(e.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER"||/maxBuffer/i.test(e.message))return reject(new ControlError("control-response-too-large"));if(e.killed)return reject(new ControlError("control-peer-timeout"));const suffix=String(stderr).trim();
    // Tester follow-up I: ccloop never started (an errno, not an exit: its file gone mid-install, say) -- name the path,
    // which leads with "/" so peerFailure never reads it as a ccloop code. Was the bare `control-peer-exit:ENOENT`.
    if(typeof e.code==="string"&&suffix==="")return reject(new ControlError("control-peer-exit",`${e.code}:${binary}: ccloop could not be started (${e.code})`));
    return reject(new ControlError("control-peer-exit",`${String(e.code)}${suffix?":"+suffix:""}`));}
    if(Buffer.byteLength(stdout)>maxBuffer||Buffer.byteLength(stderr)>maxBuffer)return reject(new ControlError("control-response-too-large"));
    if (capability && (!stdout.endsWith("\n") || stdout.indexOf("\n") !== stdout.length - 1)) return reject(new ControlError("control-response-invalid"));
    try{resolve(JSON.parse(stdout));}catch{reject(new ControlError("control-response-invalid"));}
   });
   child.stdin?.end(JSON.stringify(payload));
 });
 const log=options.log??((line:string)=>{process.stderr.write(line);});
 /**
  * Agent version auto-refresh spec 2026-10-20 §3.2 (human ruling, session 308b874c: 「组跑到一半遇到 agent 升级 =>
  * 直接用新版本继续」): every control call comes through here, so a drift refusal is answered here and nowhere else.
  * The installation ccloop named is re-probed by ccloop itself; when the table then records a version other than the
  * one ccloop refused, the same call is asked once more. Anything else -- no observation, the same version, a peer
  * without installation updates, a failed write -- leaves the original refusal standing.
  */
 const raw=async(method:string,payload:unknown,timeoutMs=options.timeoutMs):Promise<unknown>=>{
  try{return await peer(method,payload,timeoutMs);}
  catch(error){
   if(peerErrorCode(error)!=="agent-version-drift")throw error;
   const drift=DRIFT_DETAIL.exec(peerFailure(error)!.detail);
   if(drift===null)throw error;
   const [,id,refused]=drift as unknown as [string,string,string];
   let row;
   try{row=(await refreshVersions(id)).rows.find(candidate=>candidate.id===id);}catch{throw error;}
   if(row===undefined||row.observed===null||row.observed===refused)throw error;
   if(row.outcome==="updated")log(`orca: agent ${id} ${row.recorded} -> ${row.observed} recorded in ${table}\n`);
   return await peer(method,payload,timeoutMs);
  }
 };
 const parse=<T>(schema:z.ZodType<T>,value:unknown):T=>{const parsed=schema.safeParse(value);if(!parsed.success)throw new ControlError("control-response-invalid");return parsed.data;};
 let unsupportedIdentity:string|null=null;
 const optionalIdentity=()=>{regularAbsolute(binary,'control-binary-invalid',true);const stat=lstatSync(binary,{bigint:true});return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');};
 const optionalRaw=async(method:string,payload:unknown)=>{
  const identity=optionalIdentity();if(identity===unsupportedIdentity)throw new TaskResultUnsupportedError();
  try{return await raw(method,payload,Math.min(options.timeoutMs,TASK_RESULT_RPC_TIMEOUT_MS));}
  catch(error){if(peerErrorCode(error)==='control-command-invalid'&&optionalIdentity()===identity){unsupportedIdentity=identity;throw new TaskResultUnsupportedError();}throw error;}
 };
 /**
  * #644 S14-2: the exact build commit beside the selected executable. This is the same `dist/build-info.json` fact
  * `orca status` verifies. Assembly checks the artifact once. This read matches its registered commit against
  * the selected executable's current metadata without rehashing the release.
  */
 const buildCommitBeside=():string|null=>{
  try{const value=JSON.parse(readFileSync(join(dirname(binary),"build-info.json"),"utf8")) as {commit?:unknown};
   return typeof value.commit==="string"&&/^[a-f0-9]{40}$/.test(value.commit)?value.commit:null;}catch{return null;}
 };
 type ReaderCapability={supported:false}|{supported:true;commit:string;identity:string};
 let readerCapabilityProbe: Promise<ReaderCapability> | undefined;
 /**
  * One capability probe per verified executable identity, never per report and never per item. The in-flight promise is
  * cached, so concurrent reports share one probe. Only a peer exit of exactly 1 carrying `control-command-invalid` is a
  * confirmed old peer; that downgrade is cached after the executable identity is re-checked. Any other probe failure is
  * unexpected and refuses the collect rather than silently widening the fallback.
  */
 const probeReaderCapability=async(identity:string,expected:string):Promise<ReaderCapability>=>{
  const response = await peer("evidence-reader-capability", {});
  if (optionalIdentity() !== identity || buildCommitBeside() !== expected) throw new ControlError("control-binary-invalid", "changed-during-evidence-reader-probe");
  if (response === UNSUPPORTED_EVIDENCE_READER) return { supported: false };
  const answer = parse(z.object({ protocol: z.literal(1), commit: z.string().regex(/^[a-f0-9]{40}$/) }).strict(), response);
  if (answer.commit !== expected) throw new ControlError("control-binary-invalid", "evidence-reader-identity-mismatch");
  return { supported: true, commit: answer.commit, identity };
 };
 const registeredCommit = options.evidenceReader?.verifiedCommit;
 const registeredIdentity = registeredCommit === undefined ? null : optionalIdentity();
 const readerCapability=async():Promise<ReaderCapability>=>{
  if (registeredCommit === undefined || registeredIdentity === null) return { supported: false };
  const identity = optionalIdentity();
  const expected = registeredCommit;
  if (identity !== registeredIdentity || buildCommitBeside() !== expected)
   throw new ControlError("control-binary-invalid", "changed-before-evidence-reader-probe");
  // An unexpected failure is not a fact about this release; drop it so a later report may probe again.
  return readerCapabilityProbe ??= probeReaderCapability(identity, expected).catch((error) => { readerCapabilityProbe = undefined; throw error; });
 };
 const activeReaders = new Set<EvidenceReaderSession>();
 // A slot covers the awaited probe as well as the lifetime of the child it may start.
 let readerSlots = 0;
 let readersClosing = false;
 const readerLimit = options.evidenceReader?.maxSessions ?? DEFAULT_EVIDENCE_READERS;
 /** Drains the port's owned reader children; safe with none. Closing admission is synchronous, so no later session opens. */
 const closeEvidenceReaders=async():Promise<void>=>{
  readersClosing=true;
  await Promise.allSettled([...activeReaders].map((session)=>session.abort()));
 };
 const featuresSchema=z.object({protocol:z.literal(1),tokenPolicy:z.literal("optional-v1").optional(),savedResultRecovery:z.literal("v1").optional(),agentInstallationUpdate:z.literal("v1").optional(),transcripts:z.literal("v1").optional(),attemptRef:z.literal("v1").optional(),memory:z.literal("v1").optional()}).strict();
 let featuresCache:{identity:string;value:ControlFeatures}|null=null;
 const readFeatures=async():Promise<ControlFeatures>=>{
  const identity=optionalIdentity();if(featuresCache?.identity===identity)return {...featuresCache.value};
  let value:ControlFeatures;
  try{value=parse(featuresSchema,await raw("features",{}));}
  catch(error){if(peerErrorCode(error)!=="control-command-invalid")throw error;value={protocol:1};}
  if(optionalIdentity()!==identity)throw new ControlError("control-binary-invalid","changed-during-feature-probe");
  featuresCache={identity,value};return {...value};
 };
 const requireRecovery=async()=>{if((await readFeatures()).savedResultRecovery!=="v1")throw new ControlError("control-saved-result-unsupported");};
 const requireAgentUpdates=async()=>{if((await readFeatures()).agentInstallationUpdate!=="v1")throw new ControlError("control-agent-update-unsupported");};
 const observe=async()=>{await requireAgentUpdates();return parse(agentObservationSchema,await peer("agent-installation-observe",{}));};
 /** Spec §3.1: one observation (one probe per installation, by ccloop), recorded for `only` or for every installation. */
 const refreshVersions=async(only?:string)=>recordObservedVersions(table,await observe(),only);
 const requireFeatures=async(input:StartEnvelope)=>{if(input.mode==="verify-saved-result")await requireRecovery();if(input.protocol===4&&(input.mode===undefined||input.tokenPolicy!==undefined)&&(await readFeatures()).tokenPolicy!=="optional-v1")throw new ControlError("control-token-policy-unsupported");};
 const privateRead=async(method:string,payload:unknown,ref:ArtifactRef)=>{await requireRecovery();const value=parse(evidenceSchema,await raw(method,payload));const bytes=Buffer.from(value.base64,"base64");if(value.artifactId!==ref.artifactId||value.hash!==ref.hash||bytes.toString("base64").replace(/=+$/," ").trim()!==value.base64.replace(/=+$/," ").trim()||createHash("sha256").update(bytes).digest("hex")!==ref.hash)throw new ControlError("artifact-hash-mismatch");return bytes;};
 const evidenceBytesOf = (value: unknown, ref: ArtifactRef): Buffer => {
  const parsed = parse(evidenceSchema, value);
  if (parsed.artifactId !== ref.artifactId || parsed.hash !== ref.hash) throw new ControlError("artifact-hash-mismatch");
  const bytes = Buffer.from(parsed.base64, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== parsed.base64.replace(/=+$/, "") || createHash("sha256").update(bytes).digest("hex") !== ref.hash)
   throw new ControlError("artifact-hash-mismatch");
  return bytes;
 };
 const readEvidenceWith = async (input: StartEnvelope, ref: ArtifactRef): Promise<Buffer> => evidenceBytesOf(await raw("read-evidence", { input, ref }), ref);
 const port: ExecutionPort & { collect(input: StartEnvelope, afterSeq: number, rememberEvidence?: boolean): Promise<ExecutionReport> } = {
  readFeatures,
  async observeAgentInstallations(){return observe();},
  refreshAgentVersions:refreshVersions,
  // Handoff §4.0 item 5 (seat G1): a first-use machine has no table to preview against, so the owner's detection seeds an
  // empty one (src/agents/command.ts seedEmptyAgentsTable, never over an existing table); the additions come from ccloop.
  async previewAgentInstallations(){await requireAgentUpdates();await (await import("../agents/command.js")).seedEmptyAgentsTable(table);return parse(agentPreviewSchema,await raw("agent-installation-preview",{}));},
  agentsTableAbsent(){try{lstatSync(table);return false;}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return true;throw error;}},
  async applyAgentInstallations(request){await requireAgentUpdates();try{return parse(agentReceiptSchema,await raw("agent-installation-apply",request));}catch(error){
    const code=peerErrorCode(error);
    if(code==="agent-installation-update-stale"||code==="agent-installation-update-conflict"||code==="agent-installation-update-invalid")throw new ControlError(code);
    throw error;
  }},
  async savedResultSourceEligibility(input){await requireRecovery();return parse(savedResultSourceEligibilitySchema,await raw("saved-result-source-eligibility",{input}));},
  async savedResultEligibility(input){await requireRecovery();return parse(savedResultEligibilitySchema,await raw("saved-result-eligibility",{input}));},
  async collectSavedResultEvidence(input){await requireRecovery();return parse(savedResultCollectionSchema,await raw("saved-result-evidence",{input}));},
  async readSavedResultEvidence(input,capsuleRef,ref){return privateRead("read-saved-result-evidence",{input,capsuleRef,ref},ref);},
  async settleSavedResult(input){await requireRecovery();return parse(z.object({ref:artifactSchema,settlement:savedResultSettlementSchema}).strict(),await raw("settle-saved-result",{input}));},
  // Worker-lost recovery spec §5: no feature flag (ccloop advertises capabilities, not methods); an older ccloop refuses the method.
  async settleLostWorker(input){return parse(z.object({candidate:candidateSchema}).strict(),await raw("settle-lost-worker",{input}));},
  async readSavedResultSettlement(input,settlementRef,ref){return privateRead("read-saved-result-settlement",{input,settlementRef,ref},ref);},
  async collectTaskResults(input,afterRevision){return parse(taskResultCollectionSchema,await optionalRaw('task-results',{input,afterRevision}));},
  async readTaskResultEvidence(input,manifestRef,ref){
   const value=parse(evidenceSchema,await optionalRaw('read-task-result-evidence',{input,manifestRef,ref}));
   const bytes=Buffer.from(value.base64,'base64');
   if(value.artifactId!==ref.artifactId||value.hash!==ref.hash||bytes.length>MAX_TASK_RESULT_EVIDENCE_BYTES||bytes.toString('base64').replace(/=+$/,'')!==value.base64.replace(/=+$/,'')||createHash('sha256').update(bytes).digest('hex')!==ref.hash)throw new ControlError('artifact-hash-mismatch');return bytes;
  },
  /**
   * Agent selection spec §4.6. The request's own fields come back verbatim (spec M5: an alias is not
   * normalised), which is what lets a caller tell a layer's value from a descriptor default; an answer that
   * changed one is not this selection's answer, so it is refused rather than passed on.
   *
   * The standing rule of the retired `probeProfileCapabilities` still holds: Orca does not invent a substitute
   * for a field ccloop did not state -- the view is the peer's, unaltered (criterion in ccloopPort.test.ts).
   */
  async resolveAgent(partial:PartialSelection):Promise<AgentResolution>{
   let answer:unknown;
   try{answer=await raw("capabilities",{agent:partial});}catch(error){throw named(error);}
   const {protocol:_protocol,usageBreakdown:_usageBreakdown,...resolution}=parse(agentResolutionSchema,answer);
   for(const key of ["agent","model","contextWindow"] as const){
    if(partial[key]!==undefined&&resolution.selection[key]!==partial[key])throw new ControlError("control-response-invalid",`selection-not-echoed:${key}`);
   }
   return resolution;
  },
  async listAgents():Promise<AgentsView>{
   let answer:unknown;
   try{answer=await raw("capabilities",{agent:null});}catch(error){throw named(error);}
   const {protocol:_protocol,...view}=parse(agentsViewSchema,answer);return view;
  },
  async listModels(installation:string,refresh:boolean):Promise<AgentModelsView>{
   let answer:unknown;
   try{answer=await raw("models",{installation,refresh});}catch(error){throw named(error);}
   const {schema:_schema,...view}=parse(agentModelsSchema,answer);
   // As resolveAgent's selection echo: a list about another installation is not this request's answer.
   if(view.installation!==installation)throw new ControlError("control-response-invalid","installation-not-echoed");
   return view;
  },
  async accept(input){await requireFeatures(input);return parse(executionStatusSchema,await raw("accept",input)) as ExecutionStatus;},
  async inspect(input){await requireFeatures(input);return parse(executionStatusSchema,await raw("inspect",input)) as ExecutionStatus;},
  async requestHandoff(input,request){await requireFeatures(input);return parse(handoffAckSchema,await raw("handoff",{input,request})) as HandoffAck;},
  // Tester follow-up G spec §2.1: ccloop's `live-ceiling` method; a refusal (stale, not accepted, ...) is the peer's exit, read by peerErrorCode.
  async setLiveCeiling(input,ceiling){await requireFeatures(input);return parse(z.object({revision:safeInteger.positive(),tokens:safeInteger}).strict(),await raw("live-ceiling",{input,ceiling}));},
  async collect(input,afterSeq,rememberEvidence = true){
   await requireFeatures(input);const response=parse(input.protocol===4?collectionV4Schema:collectionSchema,await raw("collect",{input,afterSeq}));
   // Multi-directory projects spec §7.2: the answer's directories are exactly the envelope's extras, in its order; a
   // single-repository envelope never has any. Each one's result repository is `repos/<key>` (§11.6): C reads it there
   // by that name rather than from this answer, so an answer naming another place is refused, not dropped.
   const extraKeys=input.work.kind==="loop"?input.work.additionalRepos?.map(repo=>repo.key):undefined;
   if(response.pathPolicyMisses!==undefined){
     const reason=response.terminal?.stopReason;
     const expected=reason?.startsWith("allowlist miss: ")?reason.slice("allowlist miss: ".length):null;
     const keys=new Set(extraKeys??[]),seen=new Set<string>();
     if(input.work.kind!=="loop"||response.terminal?.status!=="blocked_waiting_human"||expected===null||!response.pathPolicyMisses.some(({repoKey,path})=>(repoKey===null?path:`${repoKey}:${path}`)===expected)
       ||response.pathPolicyMisses.some(({repoKey,path})=>{const id=`${repoKey??""}\0${path}`;if(!exactObservedPath(path)||(repoKey!==null&&!keys.has(repoKey))||seen.has(id))return true;seen.add(id);return false;}))throw new ControlError("control-response-invalid");
   }
   if(extraKeys===undefined){if(response.dirs!==undefined)throw new ControlError("control-response-invalid");}
   else if(response.dirs===undefined||response.dirs.map(dir=>dir.key).join("\0")!==extraKeys.join("\0"))throw new ControlError("control-response-invalid");
   else if(response.dirs.some(dir=>dir.resultRepo!==`repos/${dir.key}`))throw new ControlError("control-response-invalid","result-repo-unexpected");
   // Change-sized runs spec 2026-11-19 §6.1 (P2): ccloop answers `attempt` iff the envelope carried work.attemptDelivery
   // (and there is a candidate). One without the key is an answer to some other envelope, refused rather than dropped.
   const keyed=input.work.kind==="loop"&&input.work.attemptDelivery==="ref-v1";
   if(response.attempt!==undefined&&!keyed)throw new ControlError("control-response-invalid","attempt-without-delivery");
   // P2 review: dirs[] reaches step C only for a keyed run (its extras' attempts); an un-keyed report stays as it was before P2.
   if (rememberEvidence) for (const ref of reportEvidenceRefs(response)) evidenceContext.set(key(ref), input);
   return {events:response.events,candidate:response.candidate,terminal:response.terminal?{outcome:response.terminal.status,...(input.protocol===4?{tokenRemainingStatus:(response.terminal.budgetSnapshot as {tokenRemainingStatus?:string}).tokenRemainingStatus,...("waitingCause" in response.terminal?{waitingCause:response.terminal.waitingCause,allowanceNextPhase:(response.terminal as {allowanceNextPhase?:string}).allowanceNextPhase}:{})}:{}),attemptSha:null,sourceDir:input.work.sourceDir,repoDir:keyed?null:join(input.work.sourceDir,"repo"),...(response.terminal.stopReason?{stopReason:boundStopReason(response.terminal.stopReason)}:{}),...(response.failureCause!==undefined?{failureCause:boundFailureCause(response.failureCause)}:{}),...(response.terminal.recentFailures.length>0?{lastFailure:boundLastFailure(response.terminal.recentFailures.at(-1)!)}:{}),currentAttempt:response.terminal.currentAttempt,budgetSnapshot:{attemptsRemaining:response.terminal.budgetSnapshot.attemptsRemaining,timeRemainingMs:response.terminal.budgetSnapshot.timeRemainingMs,tokenBudgetRemaining:response.terminal.budgetSnapshot.tokenBudgetRemaining}}:null,progress:response.progress??null,...(response.decisions!==undefined?{decisions:response.decisions}:{}),...(response.debug!==undefined?{debug:response.debug}:{}),...(response.flow!==undefined?{flow:response.flow}:{}),...(response.toolRules!==undefined?{toolRules:response.toolRules}:{}),...(response.transcripts!==undefined?{transcripts:response.transcripts}:{}),...(response.usageLowerBound!==undefined?{usageLowerBound:response.usageLowerBound}:{}),...(response.pathPolicyMisses!==undefined?{pathPolicyMisses:response.pathPolicyMisses}:{}),...(response.handoffFiles!==undefined?{handoffFiles:response.handoffFiles}:{}),...(response.liveNotes!==undefined?{liveNotes:response.liveNotes}:{}),...(response.worker!==undefined?{worker:response.worker}:{}),...(response.liveCeilingStop!==undefined?{liveCeilingStop:response.liveCeilingStop}:{}),...(response.liveUsage!==undefined?{liveUsage:response.liveUsage}:{}),...(response.contextUsage!==undefined?{contextUsage:response.contextUsage}:{}),...(response.sessionCleanup!==undefined?{sessionCleanup:response.sessionCleanup}:{}),...(response.attempt!==undefined?{attempt:response.attempt}:{}),...(keyed&&response.dirs!==undefined?{dirs:response.dirs}:{}),...(response.memory!==undefined?{memory:response.memory}:{})} as ExecutionReport;},
  async collectWithEvidence(input, afterSeq, allowScoped = false) {
   // Spec §9 / defect 9: only the ordinary collection step asks for scoped reads. Step H and saved-result recovery keep
   // Task 1's per-report envelope binding but never open a session.
   const scopedAllowed = allowScoped === true && options.evidenceReader !== undefined;
   const envelope = structuredClone(input);
   const report = await port.collect(envelope, afterSeq, false);
   // Copies of the exact ordered refs: repeats stay, later mutation of the report cannot move an authorization.
   const ordered = reportEvidenceRefs(report).map(({ artifactId, hash }) => ({ artifactId, hash }));
   const members = new Set(ordered.map(key));
   let position = 0, current: EvidenceReaderSession | null = null;
   let failed = false, sessionsDisabled = false, busy = false;
   let openedPersonDir: string | undefined;
   let deferredClose: unknown;
   const run = dispatchedRunOf(envelope);
   const dispatchedDir = () => run === null ? undefined : options.dispatchedPersonDir?.();
   /** A chunk-end close that fails is remembered for the report's close() and logged; the accepted item stays the outcome. */
   const retire = async () => {
    const session = current; current = null;
    if (session === null) return;
    try { await session.close(); }
    catch (error) { deferredClose ??= error; }
   };
   // Only called at ordinal zero. Capacity and open size can choose unary before any item is requested.
   const openFor = async (refs: ArtifactRef[]): Promise<void> => {
    if (readersClosing || options.admissionGate?.draining) throw new ControlError("panel-draining");
    if (sessionsDisabled || readerSlots >= readerLimit) return;
    if (Buffer.byteLength(JSON.stringify({ type: "open", protocol: 1, input: envelope, refs })) + 1 > EVIDENCE_READER_OPEN_BYTES) {
     sessionsDisabled = true;
     return;
    }
    readerSlots += 1;
    let release: (() => void) | undefined;
    let tracked: EvidenceReaderSession | undefined;
    try {
     const capability = await readerCapability();
     // Closure can begin while the probe is awaited; admission is checked again before anything is spawned.
     if (readersClosing || options.admissionGate?.draining) throw new ControlError("panel-draining");
     if (!capability.supported) { sessionsDisabled = true; return; }
     release = options.admissionGate?.enter();
     const env = callEnv(run, dispatchedDir());
     // Every throw below runs the catch, so the admission permit and any child are always released or aborted.
     if (optionalIdentity() !== capability.identity) throw new ControlError("control-binary-invalid", "changed-before-evidence-reader");
     const started = startEvidenceReaderSession({
      binary, agentsTablePath: table, env, timeoutMs: options.timeoutMs,
      ...(options.evidenceReader?.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: options.evidenceReader.closeTimeoutMs }),
      expectedCommit: capability.commit, open: { input: envelope, refs },
     });
     const session = started.session;
     const finished = () => {
      if (activeReaders.delete(owned)) { readerSlots -= 1; release?.(); }
     };
     const owned: EvidenceReaderSession = {
      read: (ordinal) => session.read(ordinal),
      async close() { try { await session.close(); } finally { finished(); } },
      async abort() { try { await session.abort(); } finally { finished(); } },
     };
     // Register from spawn, before the handshake, so a lifecycle abort always owns this child.
     activeReaders.add(owned);
     tracked = owned;
     await started.ready();
     if (readersClosing || options.admissionGate?.draining) throw new ControlError("panel-draining");
     // The executable identity verified before spawn is the same one that just answered `ready`; a replacement during
     // spawn/handshake fails closed rather than trusting a process the capability probe never saw.
     if (optionalIdentity() !== capability.identity) throw new ControlError("control-binary-invalid", "changed-during-evidence-reader-open");
     current = tracked; openedPersonDir = env.ORCA_PERSON_DIR;
    } catch (error) {
     if (tracked !== undefined) await tracked.abort();
     throw error;
    } finally {
     if (tracked === undefined) { readerSlots -= 1; release?.(); }
    }
   };
   return {
    report,
    async readEvidence({ artifactId, hash }) {
     const ref = { artifactId, hash };
     if (!members.has(key(ref)) || failed) throw new ControlError("control-evidence-context-missing");
     if (!scopedAllowed || ordered.length < 2) return readEvidenceWith(envelope, ref);
     if (busy) throw new ControlError("control-operation-in-progress");
     const checkDrain = () => { if (readersClosing || options.admissionGate?.draining) throw new ControlError("panel-draining"); };
     busy = true;
     try {
      checkDrain();
      const expected = ordered[position];
      if (expected === undefined || key(expected) !== key(ref)) {
       // A caller that leaves the order still has Task 1's authorization for the report's members.
       await retire();
       sessionsDisabled = true;
       const bytes = await readEvidenceWith(envelope, ref);
       checkDrain();
       return bytes;
      }
      const ordinal = position % EVIDENCE_CHUNK_MAX;
      if (ordinal === 0 && ordered.length - position >= 2)
       await openFor(ordered.slice(position, position + EVIDENCE_CHUNK_MAX));
      if (current !== null && openedPersonDir !== (dispatchedDir() ?? (options.env ?? process.env).ORCA_PERSON_DIR)) {
       await retire();
       sessionsDisabled = true;
      }
      checkDrain();
      // Only ordinal zero may open a child. A chunk that starts unary stays unary through its last member.
      const bytes = current === null ? await readEvidenceWith(envelope, ref) : evidenceBytesOf(await current.read(ordinal), ref);
      position += 1;
      if (position % EVIDENCE_CHUNK_MAX === 0 && position < ordered.length) await retire();
      checkDrain();
      return bytes;
     } catch (error) { failed = true; throw error; }
     finally { busy = false; }
    },
    async close() {
     if (current !== null) await retire();
     // A close or a transport that failed after accepting the report is surfaced here, so collectInto logs it while the
     // report stays the outcome (spec Independent review 3).
     if (deferredClose !== undefined) throw deferredClose;
    },
   };
  },
  async closeEvidenceReaders() { await closeEvidenceReaders(); },
  async readEvidence(ref: ArtifactRef) {
   const input = evidenceContext.get(key(ref));
   if (!input) throw new ControlError("control-evidence-context-missing");
   return readEvidenceWith(input, ref);
  },
 };
 return port;
}
