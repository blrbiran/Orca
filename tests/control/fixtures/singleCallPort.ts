import { createHash } from "node:crypto";
import { canonicalBytes, sha256Canonical } from "../../../src/control/canonicalJson.js";
import { ControlError } from "../../../src/control/errors.js";
import type { ExecutionPort, ExecutionReport, StartEnvelope } from "../../../src/control/executionPort.js";
import type { ArtifactRef, Candidate } from "../../../src/control/types.js";

// A synthetic ccloop that answers single calls only (a loop envelope is a test failure): what a requirement, flow or
// group call's criteria drive. Moved verbatim from the retired estimateHarness.ts (spec
// 2026-12-21-retire-estimate-history-forecast-design.md D1); its default output is now an empty object, not an estimate's.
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
      const outputRef = outcome === "complete" ? put(`output-${claim.runId}`, canonicalBytes((options.output ?? (() => ({})))(planHash()))) : null;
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
