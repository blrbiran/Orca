import { createHash } from "node:crypto";
import { join } from "node:path";
import { canonicalBytes, sha256Canonical } from "../../../src/control/canonicalJson.js";
import { ControlError } from "../../../src/control/errors.js";
import { createExecutionDriver } from "../../../src/control/executionDriver.js";
import { type ExecutionDriverDeps } from "../../../src/control/driverCore.js";
import type { ExecutionPort, ExecutionReport, StartEnvelope } from "../../../src/control/executionPort.js";
import { createExecutionProfileRouter, resolveProfile } from "../../../src/control/profiles.js";
import { readArchivedPlan, readEstimateRecord } from "../../../src/control/queries.js";
import { readEstimateContract } from "../../../src/control/estimator.js";
import { NEWEST_ESTIMATE_INSTRUCTION } from "../../../src/control/estimateInstructionAge.js";
import { writeCanonicalRecord } from "../../../src/control/snapshot.js";
import type { ControlStore } from "../../../src/control/store.js";
import { WebControlService } from "../../../src/control/webService.js";
import { createWebWakeHandlers } from "../../../src/control/webDispatch.js";
import { deliverSchedulerWakes } from "../../../src/control/dispatch.js";
import { controlWorkspaceRoots } from "../../../src/control/workspace.js";
import type { ArtifactRef, Candidate } from "../../../src/control/types.js";
import type { ExecutionProfileSnapshotV1 } from "../../../src/control/webProtocol.js";
import { profileSnapshot, webFixture, type WebFixtureTask } from "./web.js";

// Single-call estimate spec §6.1-§6.4: an estimate run is the driver's, runs as one ccloop single call, and settles
// into its estimate. The synthetic ccloop below answers only single calls (a loop envelope is a test failure).
const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
type Outcome = "complete" | "failed" | "aborted";
export interface SingleCallOptions {
  outcome?: Outcome; tokens?: number | null; output?: (planHash: string) => unknown;
  /** "prompt": the record names another prompt; "record": the record is not a ccloop single-call record at all. */
  tamper?: "prompt" | "record";
  /** Until a handoff request arrives, collect reports usage but no candidate (the call is still running). */
  stoppable?: boolean;
  /** Runs inside the first collect that has a candidate to give, before it answers. */
  duringCollect?: () => Promise<void>;
  /** ccloop error codes spec §4.5: the failed call's record errorCode (absent: single-call-output-invalid, as before). */
  errorCode?: string | null;
  /** Spec 2026-10-27 single-call unknown usage C2/O1: keys added to ccloop's record as given (the lower bound). */
  recordExtra?: Record<string, unknown>;
  /** Spec 2026-10-15 §6.2: the event's per-model breakdown (absent: none, as before). */
  byModel?: Array<{ model: string; input: number; output: number; cacheRead: number; cacheWrite: number }>;
  /** Tester round 2 §4.2.5 (review M4): the event's non-token cumulative (absent: activeMs 5, attempts 1, sessions 1, as before). */
  usage?: { activeMs?: number; attempts?: number; sessions?: number };
}
const AMOUNT = { tokens: 100, activeMs: 100, attempts: 1, sessions: 1 };
export const estimateOutput = (planHash: string) => ({ schema: "budget-estimate-v1", planHash,
  tasks: [{ taskId: "a", complexity: "M", confidence: "high", work: AMOUNT, handoff: { tokens: 0, activeMs: 100, attempts: 0, sessions: 0 }, rationale: "small", assumptions: ["clean tree"] }],
  goalReviewReserve: AMOUNT, groupRationale: "small" });

export function singleCallPort(options: SingleCallOptions, planHash: () => string) {
  const evidence = new Map<string, Buffer>();
  const calls = { accept: [] as StartEnvelope[], collect: 0, handoff: 0 };
  let requested = false, hookRan = false;
  const put = (artifactId: string, bytes: Buffer): ArtifactRef => { const ref = { artifactId, hash: sha(bytes) }; evidence.set(`${artifactId}:${ref.hash}`, bytes); return ref; };
  const accepted = (envelope: StartEnvelope) => ({ kind: "accepted" as const, executionId: `exec-${envelope.claim.runId}`, configHash: envelope.claim.configHash });
  const port: ExecutionPort = {
    resolveAgent: async () => { throw new ControlError("control-protocol-unavailable"); },
    listAgents: async () => ({ installations: [] }),
    async accept(envelope) { calls.accept.push(structuredClone(envelope)); return accepted(envelope); },
    async inspect(envelope) { return accepted(envelope); },
    async requestHandoff(_envelope, request) { calls.handoff += 1; requested = true; return { kind: "latched", requestId: request.requestId }; },
    async collect(envelope): Promise<ExecutionReport> {
      calls.collect += 1;
      const { claim, work } = envelope;
      if (work.kind !== "single-call") throw new Error("singleCallPort: single calls only");
      const outcome: Outcome = options.stoppable && requested ? "aborted" : options.outcome ?? "complete";
      const tokens = options.tokens === undefined ? 777 : options.tokens;
      const events = [{ runId: claim.runId, generation: claim.generation, eventSeq: 1, bucket: "work" as const,
        cumulative: tokens === null ? null : { tokens, activeMs: options.usage?.activeMs ?? 5, attempts: options.usage?.attempts ?? 1, sessions: options.usage?.sessions ?? 1 }, source: put(`usage-${claim.runId}-1`, Buffer.from(`usage ${claim.runId}`)),
        ...(options.byModel === undefined ? {} : { byModel: options.byModel }) }];
      if (options.stoppable && !requested) return { events, candidate: null, terminal: null };
      if (!hookRan && options.duringCollect) { hookRan = true; await options.duringCollect(); }
      const outputRef = outcome === "complete" ? put(`output-${claim.runId}`, canonicalBytes((options.output ?? estimateOutput)(planHash()))) : null;
      const record = {
        schema: "ccloop-single-call-record-v1",
        promptSha256: sha(Buffer.from(options.tamper === "prompt" ? `${work.prompt} ` : work.prompt, "utf8")),
        responseSchemaSha256: sha256Canonical(work.responseSchema),
        outcome, outputRef, errorCode: outcome === "failed" ? (options.errorCode === undefined ? "single-call-output-invalid" : options.errorCode) : null,
        ...options.recordExtra,
      };
      const executionId = `exec-${claim.runId}`;
      const candidate: Candidate = {
        groupId: claim.groupId, workItemId: claim.workItemId, taskId: claim.taskId, runId: claim.runId, generation: claim.generation,
        graphVersion: claim.graphVersion, targetVersion: claim.targetVersion, checkpointId: `candidate-${claim.runId}`, usageHighWater: 1,
        result: outcome === "complete" ? "complete" : outcome === "aborted" ? "partial" : "failed",
        artifacts: outputRef === null ? [] : [outputRef], snapshot: null, missing: [], unresolvedRequestIds: [],
        stopProof: { executionId, generation: claim.generation, isolated: true, source: put(`stop-${claim.runId}`, Buffer.from(`stop ${executionId}`)) },
        terminalOutcome: `single-call-${outcome}`,
        handoff: put(`call-${claim.runId}`, canonicalBytes(options.tamper === "record" ? { ...record, schema: "ccloop-single-call-record-v0" } : record)),
      };
      return { events, candidate, terminal: null };
    },
    async readEvidence(ref) {
      const bytes = evidence.get(`${ref.artifactId}:${ref.hash}`);
      if (!bytes) throw new ControlError("control-evidence-context-missing");
      return bytes;
    },
  };
  return { port, calls };
}

/**
 * #381 (session 3ba26002): rewrites a queued estimate's recorded request and contract to an older instruction, as an
 * estimate queued before Orca decided the instruction would have them -- before the claim, which checks the contract
 * against the request and freezes the contract's hash into the run.
 */
export function recordEstimateUnderInstruction(store: ControlStore, groupId: string, estimateId: string, instructionVersion: string): void {
  const row = store.db.prepare("SELECT body FROM estimates WHERE group_id=? AND id=?").get(groupId, estimateId)!;
  const estimate = JSON.parse(String(row.body)) as Record<string, unknown> & { request: Record<string, unknown> };
  const request = { ...estimate.request, instructionVersion }, requestHash = sha256Canonical(request);
  const contract = { ...readEstimateContract(store, groupId, estimateId), requestHash, instructionVersion }, contractHash = sha256Canonical(contract);
  writeCanonicalRecord(store, groupId, requestHash, canonicalBytes(request).toString("utf8"));
  writeCanonicalRecord(store, groupId, contractHash, canonicalBytes(contract).toString("utf8"));
  store.db.prepare("UPDATE estimates SET body=? WHERE group_id=? AND id=?").run(canonicalBytes({ ...estimate, request, requestHash }).toString("utf8"), groupId, estimateId);
  store.db.prepare("UPDATE outbox SET body=? WHERE id=?").run(canonicalBytes({ groupId, estimateId, requestHash, contractHash }).toString("utf8"), `estimate-contract:${groupId}:${estimateId}`);
}

/**
 * An imported group whose estimate is claimed (a `starting` estimate run), a driver over a synthetic single-call
 * ccloop, and an estimator-only profile -- so a driver that resolves the run's port as a task profile is refused.
 */
export async function estimateHarness(options: SingleCallOptions = {}, tasks?: readonly WebFixtureTask[], instructionVersion: "1" | "4" = "1") {
  const snapshot: ExecutionProfileSnapshotV1 = profileSnapshot();
  snapshot.profile.allowedWorkKinds = ["budget-estimate"];
  snapshot.profile.workMaxOutputTokens = null;
  const h = await webFixture(snapshot, tasks);
  // Ruling (session 3ba26002, human #381): the import's estimate is made with Orca's newest instruction whatever the
  // profile names, so instruction "1" (this harness's default, which the criteria using it were written under) is now
  // an estimate queued before #381 under that instruction: its recorded request and contract say "1", and the claim,
  // the call, the settlement, repair and retry read it from there. (Was: the profile's instructionVersion chose it.)
  if (instructionVersion !== String(NEWEST_ESTIMATE_INSTRUCTION)) recordEstimateUnderInstruction(h.store, "g", h.estimateId, instructionVersion);
  const service = new WebControlService(h.deps);
  const run = await service.claimEstimate("g", h.estimateId);
  if (run === null) throw new Error("the estimate was not claimed");
  const runId = String((run as { runId: string }).runId);
  const fake = singleCallPort(options, () => readArchivedPlan(h.store, "g").planHash);
  const deps: ExecutionDriverDeps = {
    store: h.store, router: createExecutionProfileRouter([resolveProfile(snapshot, fake.port)]), admissionGate: h.deps.admissionGate,
    roots: controlWorkspaceRoots(h.store.stateDir), resolveRepository: () => join(h.root, "repo"),
    ccloopBin: "/bin/false", agentsTablePath: join(h.root, "agents.json"),
  };
  const body = () => JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!.body));
  const active = () => Number(h.store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)!.active);
  const estimate = () => readEstimateRecord(h.store, "g", h.estimateId);
  const driver = createExecutionDriver(deps);
  const rounds = async (predicate: () => boolean, limit = 30): Promise<void> => {
    for (let i = 0; i < limit && !predicate(); i += 1) await driver.round();
    if (!predicate()) throw new Error(`the driver did not get there: run ${JSON.stringify(body().state)} ${JSON.stringify(body().drive?.blockedReason ?? null)}, estimate ${estimate().state}`);
  };
  return { h, service, runId, fake, deps, body, active, estimate, driver, rounds };
}

/**
 * Estimate usable-answer spec, correction of 2026-10-20: an imported group whose queued estimate is NOT claimed yet, so
 * a criterion can change the group first and then claim through the `budget-estimate` wake, as the scheduler does. The
 * synthetic ccloop's `accept` count is the paid call: an estimate the claim withdraws must leave it at zero.
 */
export async function queuedEstimateHarness(options: SingleCallOptions = {}) {
  const snapshot: ExecutionProfileSnapshotV1 = profileSnapshot();
  const h = await webFixture(snapshot);
  const service = new WebControlService(h.deps);
  const fake = singleCallPort(options, () => readArchivedPlan(h.store, "g").planHash);
  const deps: ExecutionDriverDeps = {
    store: h.store, router: createExecutionProfileRouter([resolveProfile(snapshot, fake.port)]), admissionGate: h.deps.admissionGate,
    roots: controlWorkspaceRoots(h.store.stateDir), resolveRepository: () => join(h.root, "repo"),
    ccloopBin: "/bin/false", agentsTablePath: join(h.root, "agents.json"),
  };
  const driver = createExecutionDriver(deps);
  /** One scheduler pump over the estimate wakes only (a start wake stays pending, as a start not yet delivered). */
  const pump = () => deliverSchedulerWakes(h.store, { "budget-estimate": createWebWakeHandlers({ store: h.store, profileRouter: h.deps.profileRouter, admissionGate: h.deps.admissionGate, service })["budget-estimate"] });
  const rounds = async (n = 10): Promise<void> => { for (let i = 0; i < n; i += 1) await driver.round(); };
  return { h, service, fake, driver, pump, rounds };
}
