import { execFileSync } from "node:child_process";
import type { LastFailure, RunFailureCause } from "../../../src/control/driveRecord.js";
import type { PathPolicyMissV1 } from "../../../src/control/pathPolicyMisses.js";
import type { ToolRulesReport } from "../../../src/control/toolRules.js";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ControlError } from "../../../src/control/errors.js";
import { canonicalBytes } from "../../../src/control/canonicalJson.js";
import type { ExecutionPort, ExecutionReport, StartEnvelope } from "../../../src/control/executionPort.js";
import type { ArtifactRef, Candidate, HandoffRequest, UsageEvent } from "../../../src/control/types.js";
import type { CapabilityViewV1 } from "../../../src/control/webProtocol.js";

/**
 * A synthetic ccloop for the execution driver's unit criteria. It does what the real control protocol
 * does at the level the driver can observe: `accept` is idempotent per run, `collect` materialises
 * `<sourceDir>/repo` from the rewritten contract's repoPath at its HEAD, writes the task's files there
 * uncommitted, and reports two usage events (work, handoff), a candidate with a stop proof and a
 * terminal. Evidence bytes are served back by reference.
 */
// Issue fixes spec §4.4: `failed` ends the run failed, as ccloop does when a phase fails.
export type FakeBehaviour = "succeed" | "unknown" | "forget-first-accept" | "lost-accept" | "refuse" | "wrong-config" | "exhausted" | "failed"
  // Checks spec 2026-10-22 §6.1: ccloop's terminal `blocked_waiting_human`.
  | "blocked-waiting-human"
  // Handoff delivery (Task 4): runs until a handoff request arrives, then stops at a boundary with a candidate and
  // no terminal; `-silent` latches the request but never produces anything; `orphan-candidate` reports a proved
  // stop with no terminal and no request at all (criterion X1); `stoppable-usage-unknown` stops like `stoppable`
  // but its work phase was aborted before any usage was observed (cumulative null, handoff spec §13.1 C-3).
  | "stoppable" | "stoppable-silent" | "orphan-candidate" | "stoppable-usage-unknown"
  // Terminal-closure spec 2026-11-07: a failed terminal whose work usage was never observed, so closure must await the owner's settlement.
  | "failed-usage-unknown"
  // Tester follow-up J (#308): ccloop's `launch:"never-claimed"` unknown -- every launch (`never-claimed`), or only the
  // first, so a re-issued accept starts it (`never-claimed-once`).
  | "never-claimed" | "never-claimed-once"
  // Tester follow-up I (seat K): a failed terminal whose work usage was observed, then a work observation with an unknown
  // total -- what ccloop's settle-lost-worker leaves for a worker killed mid-call (the plan's usage known, the killed call's not).
  | "failed-after-observed-usage-unknown"
  // Task 4 fix round 1: stoppable runs whose candidate fails exactly one of Web spec §6.2's hard conditions --
  // an open request id, a missing piece of evidence, a usage event past a gap (seq 3 never arrives), a handoff
  // usage that turned unknown after it was observed -- and one whose ccloop acknowledges some other request id.
  | "stoppable-unresolved" | "stoppable-missing" | "stoppable-usage-gap" | "stoppable-handoff-usage-unknown" | "stoppable-wrong-ack";

/** Task 4 fix round 1: the behaviours above that stop like `stoppable` once a request arrives. */
const STOPPABLE_VARIANTS: ReadonlySet<FakeBehaviour> = new Set<FakeBehaviour>(["stoppable-unresolved", "stoppable-missing", "stoppable-usage-gap", "stoppable-handoff-usage-unknown", "stoppable-wrong-ack"]);

export interface FakeCcloop {
  port: ExecutionPort;
  calls: { accept: StartEnvelope[]; inspect: number; collect: number; handoff: HandoffRequest[] };
}

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function fakeCcloopPort(input: {
  capabilities: CapabilityViewV1;
  behaviour(workItemId: string): FakeBehaviour;
  files(workItemId: string): Record<string, string | null>;
  delayAccept?: () => Promise<void>;
  /** Final review I1: the work tokens the run reports (10 unless said otherwise), so a criterion can overspend a grant. */
  workTokens?: (workItemId: string) => number;
  /** Tester follow-up B T2 (#234): the work attempts the run reports (1 unless said otherwise). */
  workAttempts?: (workItemId: string) => number;
  /** Handoff delivery (Task 4): runs inside every `collect` that found an execution, before it answers. */
  duringCollect?: () => Promise<void>;
  /** Audit 2026-09-26 (seat B): what `accept` answers as the execution's configHash; absent, the claim's is echoed. */
  acceptedConfigHash?: (envelope: StartEnvelope) => string;
  /** Terminal-closure spec 2026-11-07: the stop proof states the owner lease released and the worker sealed. */
  sealedOwnerProof?: boolean;
  /** Issue fixes spec §4.4: ccloop's terminal `stopReason` for this work item's run; null or absent = none stated. */
  stopReason?: (workItemId: string) => string | null;
  /** Failure-cause spec 2026-10-21 §3: the cause and last rejection the port maps onto the terminal; undefined = neither. */
  // Tester #321 C1 review 3 (I-B): `currentAttempt` is ccloop's terminal attempt, as ccloopPort maps it.
  failure?: (workItemId: string) => { failureCause?: RunFailureCause; lastFailure?: LastFailure; currentAttempt?: number } | undefined;
  pathPolicyMisses?: (workItemId: string) => PathPolicyMissV1[] | undefined;
  /** Control run decisions: what the run reports as `decisions` on its terminal report; undefined = the field is absent. */
  decisions?: (workItemId: string) => unknown;
  /** Debug task plan Task 8: what the run reports as `debug` on its terminal report; undefined = the field is absent. */
  debug?: (workItemId: string) => unknown;
  /** Checks spec 2026-10-22 §6.1: the terminal's budgetSnapshot (ccloop's remaining attempts, time and tokens); undefined = none. */
  budgetSnapshot?: (workItemId: string) => { attemptsRemaining: number; timeRemainingMs: number; tokenBudgetRemaining: number | null } | undefined;
  /** ccloop per-contract tool rules spec §5: the run's tool-rule report collect answers at the top level; undefined = absent. */
  toolRules?: (workItemId: string) => ToolRulesReport | undefined;
  /** Tester follow-up G spec §2.1: the stop ccloop reports when it stopped the run at its live ceiling; undefined = absent. */
  liveCeilingStop?: (workItemId: string, envelope: StartEnvelope) => ExecutionReport["liveCeilingStop"];
  /** Tester follow-up I (seat L): the evidence a terminal candidate names missing (ccloop's `missing`), e.g. a run stopped mid-execute. */
  candidateMissing?: (workItemId: string) => string[];
  /** What a succeeded run's candidate says of itself; `complete` by default. */
  candidateResult?: (workItemId: string) => "complete" | "partial";
  /**
   * #478 (Orca spec 2026-11-25-ceiling-stop-keeps-work-design.md §5.1; ccloop handoff.ts buildHandoffPacket): a terminal
   * that also reports `liveCeilingStop` carries ccloop's continuation of a resumable stop in its handoff packet --
   * `allowanceContinuation {nextPhase, plan, execution, verification, state, usage}`, `acceptedContract`, `contractHash`,
   * `tokenPolicy` -- with the saved state ccloop's reader takes (no waitingCause, `exhausted`, the stop, the real token
   * remainder). `savedStop` replaces the saved state's stop (a forged continuation). Undefined = no continuation.
   */
  ceilingContinuation?: (workItemId: string, envelope: StartEnvelope) => { nextPhase: "plan" | "execute" | "verify"; currentAttempt?: number; attemptsRemaining?: number; savedStop?: unknown } | undefined;
  /**
   * Change-sized runs spec 2026-11-19 §11.1 "fixture change, not a criterion" (P2): advertise features.attemptRef "v1", as
   * ccloop P1 does. A run whose envelope then carries work.attemptDelivery gets ccloop P1's shape: the attempt committed in a
   * worktree of repoPath, both attempt refs set, the worktree removed, collect's `attempt` record, and no <sourceDir>/repo.
   * Off (the default), the port has no readFeatures and every run keeps today's result copy.
   */
  attemptRef?: boolean;
  /** Memory in runs spec §3: advertise features.memory "v1" and echo the envelope's bundle (the dispatch proof). */
  memory?: boolean;
  /**
   * Change-sized runs §5.7 (P2): what a keyed run writes into each extra directory (contract.context.additionalRepos), by
   * key. Under the key the port records each extra as ccloop P1's recordExtras does -- a commit in a worktree of that
   * directory's repoPath, refs/ccloop/run/attempts/1 and refs/ccloop/<runId>/attempts/1 set there, the worktree removed --
   * and collect answers `dirs[]` with the sha. Without the key nothing changes (no `dirs`, as before).
   */
  extraFiles?: (workItemId: string, key: string) => Record<string, string>;
}): FakeCcloop {
  const calls = { accept: [] as StartEnvelope[], inspect: 0, collect: 0, handoff: [] as HandoffRequest[] };
  const handoffs = new Map<string, HandoffRequest>();
  const executions = new Map<string, string>();
  const forgotten = new Set<string>();
  const unclaimed = new Set<string>();
  const evidence = new Map<string, Buffer>();
  const reports = new Map<string, ExecutionReport>();
  const put = (artifactId: string, bytes: Buffer): ArtifactRef => {
    const ref = { artifactId, hash: sha(bytes) };
    evidence.set(`${ref.artifactId}:${ref.hash}`, bytes);
    return ref;
  };
  const stopSource = (runId: string, executionId: string, generation: number) =>
    put(`stop-${runId}`, Buffer.from(JSON.stringify({ isolated: true, executionId, generation, ...(input.sealedOwnerProof === true ? { ownerLeaseReleased: true, workerSealed: true } : {}) })));

  const execute = (envelope: StartEnvelope, executionId: string, stop: { request: HandoffRequest | null; terminal: boolean } = { request: null, terminal: true }): ExecutionReport => {
    const { claim, work } = envelope;
    if (work.kind !== "loop") throw new Error("driverPort: loop work only");
    const workspace = (work.contract as { context: { repoPath: string } }).context.repoPath;
    const keyed = work.attemptDelivery === "ref-v1";
    const repo = keyed ? join(work.sourceDir, "run", "worktrees", "attempt-1") : join(work.sourceDir, "repo");
    const head = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (keyed) {
      mkdirSync(dirname(repo), { recursive: true });
      execFileSync("git", ["-C", workspace, "worktree", "add", "-q", "--detach", repo, head]);
    } else {
      execFileSync("git", ["clone", "-q", "--no-checkout", workspace, repo]);
      execFileSync("git", ["-C", repo, "checkout", "-q", "--detach", head]);
    }
    for (const [path, content] of Object.entries(input.files(claim.workItemId))) {
      // Reviewed acceptance (spec 2026-11-11 §7): null deletes the path, so an attempt can carry a deletion.
      if (content === null) { rmSync(join(repo, path), { force: true }); continue; }
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    // ccloop P1 (attemptRecord.ts): a published attempt at a terminal, a live capture (head = its parent) at a boundary.
    let attempt: ExecutionReport["attempt"];
    if (keyed) {
      const g = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=ccloop", "-c", "user.email=ccloop@example.invalid", ...args], { encoding: "utf8" }).trim();
      g("add", "-A");
      const tree = g("write-tree");
      const sha = g("commit-tree", tree, "-p", head, "-m", `ccloop attempt ${claim.runId}`);
      const ref = `refs/ccloop/${claim.runId}/attempts/1`;
      g("update-ref", ref, sha); g("update-ref", "refs/ccloop/run/attempts/1", sha);
      execFileSync("git", ["-C", workspace, "worktree", "remove", "--force", repo]);
      attempt = { attempt: 1, sha, base: head, tree, ref, head: stop.terminal ? sha : head, capture: stop.terminal ? "published" : "live", worktree: "removed" };
    }
    let dirs: ExecutionReport["dirs"];
    const extras = (work.contract as { context: { additionalRepos?: Array<{ key: string; repoPath: string }> } }).context.additionalRepos;
    if (keyed && extras !== undefined) {
      dirs = [];
      for (const extra of extras) {
        const wt = join(work.sourceDir, "run", "dirs", "attempt-1", extra.key);
        const x = (...args: string[]) => execFileSync("git", ["-C", wt, "-c", "user.name=ccloop", "-c", "user.email=ccloop@example.invalid", ...args], { encoding: "utf8" }).trim();
        const extraHead = execFileSync("git", ["-C", extra.repoPath, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
        mkdirSync(dirname(wt), { recursive: true });
        execFileSync("git", ["-C", extra.repoPath, "worktree", "add", "-q", "--detach", wt, extraHead]);
        const written = input.extraFiles?.(claim.workItemId, extra.key) ?? {};
        for (const [path, content] of Object.entries(written)) { mkdirSync(dirname(join(wt, path)), { recursive: true }); writeFileSync(join(wt, path), content); }
        x("add", "-A");
        const extraSha = x("commit-tree", x("write-tree"), "-p", extraHead, "-m", `ccloop attempt ${claim.runId} ${extra.key}`);
        x("update-ref", "refs/ccloop/run/attempts/1", extraSha); x("update-ref", `refs/ccloop/${claim.runId}/attempts/1`, extraSha);
        execFileSync("git", ["-C", extra.repoPath, "worktree", "remove", "--force", wt]);
        dirs.push({ key: extra.key, resultRepo: `repos/${extra.key}`, changedPaths: Object.keys(written), attemptSha: extraSha });
      }
    }
    const variant = input.behaviour(claim.workItemId);
    const events: UsageEvent[] = [
      { runId: claim.runId, generation: claim.generation, eventSeq: 1, bucket: "work", cumulative: variant === "stoppable-usage-unknown" || variant === "failed-usage-unknown" ? null : { tokens: input.workTokens?.(claim.workItemId) ?? 10, activeMs: 5, attempts: input.workAttempts?.(claim.workItemId) ?? 1, sessions: 1 }, source: put(`usage-${claim.runId}-1`, Buffer.from(`work usage ${claim.runId}`)) },
      { runId: claim.runId, generation: claim.generation, eventSeq: 2, bucket: "handoff", cumulative: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, source: put(`usage-${claim.runId}-2`, Buffer.from(`handoff usage ${claim.runId}`)) },
    ];
    if (variant === "stoppable-usage-gap") events.push({ runId: claim.runId, generation: claim.generation, eventSeq: 4, bucket: "handoff", cumulative: { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 }, source: put(`usage-${claim.runId}-4`, Buffer.from(`handoff usage ${claim.runId} 4`)) });
    if (variant === "failed-after-observed-usage-unknown") events.push({ runId: claim.runId, generation: claim.generation, eventSeq: 3, bucket: "work", cumulative: null, source: put(`usage-${claim.runId}-3`, Buffer.from(`work usage ${claim.runId} 3`)) });
    if (variant === "stoppable-handoff-usage-unknown") events.push({ runId: claim.runId, generation: claim.generation, eventSeq: 3, bucket: "handoff", cumulative: null, source: put(`usage-${claim.runId}-3`, Buffer.from(`handoff usage ${claim.runId} 3`)) });
    const unresolvedRequestIds = variant === "stoppable-unresolved" ? ["open-question-1"] : [];
    const outcome = variant === "exhausted" ? "exhausted" : variant === "failed" || variant === "failed-usage-unknown" || variant === "failed-after-observed-usage-unknown" ? "failed" : variant === "blocked-waiting-human" ? "blocked_waiting_human" : "succeeded";
    const stopReason = input.stopReason?.(claim.workItemId) ?? null;
    // Fix round 1 (review Important 1): a `protocol:1` packet handoff.ts's `packetSchema` (and its
    // identity/usageHighWater check against the committed candidate) actually accepts -- the driver's
    // `stepE` carries this bytes-for-bytes into the committed candidate's own `handoff` field.
    const usageHighWater = variant === "stoppable-handoff-usage-unknown" || variant === "failed-after-observed-usage-unknown" ? 3 : 2;
    const ceilingStop = stop.terminal ? input.liveCeilingStop?.(claim.workItemId, envelope) : undefined;
    const resumable = ceilingStop === undefined ? undefined : input.ceilingContinuation?.(claim.workItemId, envelope);
    let continuation: Record<string, unknown> = {};
    const continuationRefs: ArtifactRef[] = [];
    if (resumable !== undefined && ceilingStop !== undefined) {
      const attempt = resumable.currentAttempt ?? 1;
      const workUsage = events[0]!.cumulative!;
      const saved = { status: "exhausted", currentAttempt: attempt, attemptsUsed: attempt, lastTransitionAt: "2026-11-25T00:00:00.000Z",
        budgetSnapshot: { attemptsRemaining: resumable.attemptsRemaining ?? 0, timeRemainingMs: 60_000, tokenBudgetRemaining: null, tokenRemainingStatus: "unlimited" },
        recentFailures: [], allowanceNextPhase: resumable.nextPhase, liveCeilingStop: resumable.savedStop ?? ceilingStop };
      const ref = (name: string, value: unknown): ArtifactRef => { const r = put(`${name}-${claim.runId}`, Buffer.from(JSON.stringify(value))); continuationRefs.push(r); return r; };
      const acceptedContract = put(`accepted-contract-${claim.runId}`, canonicalBytes(work.contract));
      continuationRefs.push(acceptedContract);
      const state = ref("saved-state", saved);
      const usage = ref("allowance-usage", { protocol: 1, nextSeq: usageHighWater, events: [events[0]], totals: { work: workUsage } });
      const plan = resumable.nextPhase === "plan" ? null : ref("plan", { summary: "the paid plan" });
      const execution = resumable.nextPhase === "verify" ? ref("execution", { changedFiles: Object.keys(input.files(claim.workItemId)) }) : null;
      const verification = resumable.nextPhase === "plan" && attempt > 1 ? ref("verify", { approved: false }) : null;
      continuation = { runState: saved, contractHash: envelope.contractHash, acceptedContract, tokenPolicy: envelope.tokenPolicy,
        allowanceContinuation: { nextPhase: resumable.nextPhase, plan, execution, verification, state, usage } };
    }
    const handoffPacket = {
      protocol: 1 as const,
      identity: {
        groupId: claim.groupId, workItemId: claim.workItemId, taskId: claim.taskId, runId: claim.runId,
        generation: claim.generation, graphVersion: claim.graphVersion, targetVersion: claim.targetVersion,
      },
      request: stop.request, runState: { status: stop.terminal ? outcome : "executing" },
      completed: [] as string[], unfinished: [] as string[], pendingDecisions: [] as string[],
      awaitingHuman: [] as string[], validationCommands: [] as string[], rawLogs: [] as unknown[],
      usageHighWater, unresolvedRequestIds, artifacts: continuationRefs as unknown[],
      ...continuation,
    };
    const candidate: Candidate = {
      groupId: claim.groupId, workItemId: claim.workItemId, taskId: claim.taskId, runId: claim.runId, generation: claim.generation,
      graphVersion: claim.graphVersion, targetVersion: claim.targetVersion, checkpointId: `candidate-${claim.runId}`, usageHighWater,
      result: outcome === "succeeded" ? input.candidateResult?.(claim.workItemId) ?? "complete" : "partial", artifacts: [...continuationRefs], snapshot: null, missing: variant === "stoppable-missing" ? ["evidence-lost"] : stop.terminal ? input.candidateMissing?.(claim.workItemId) ?? [] : [], unresolvedRequestIds,
      stopProof: { executionId, generation: claim.generation, isolated: true, source: stopSource(claim.runId, executionId, claim.generation) },
      terminalOutcome: stop.terminal ? outcome : "executing", handoff: put(`handoff-${claim.runId}`, Buffer.from(JSON.stringify(handoffPacket))),
    };
    const decisions = stop.terminal ? input.decisions?.(claim.workItemId) : undefined;
    const debug = stop.terminal ? input.debug?.(claim.workItemId) : undefined;
    const failure = stop.terminal ? input.failure?.(claim.workItemId) : undefined;
    const budgetSnapshot = stop.terminal ? input.budgetSnapshot?.(claim.workItemId) : undefined;
    const toolRules = input.toolRules?.(claim.workItemId);
    const pathPolicyMisses = stop.terminal ? input.pathPolicyMisses?.(claim.workItemId) : undefined;
    const liveCeilingStop = ceilingStop;
    // Memory in runs spec §3: the echo ccloop answers when the envelope carried `work.memory` (the dispatch proof).
    const memory = work.memory === undefined ? undefined : { sha256: work.memory.sha256, ids: work.memory.ids, tokens: work.memory.tokens };
    return { events, candidate, ...(attempt === undefined ? {} : { attempt }), ...(dirs === undefined ? {} : { dirs }), ...(memory === undefined ? {} : { memory }), terminal: stop.terminal ? { outcome, attemptSha: null, sourceDir: work.sourceDir, repoDir: keyed ? null : repo, ...(stopReason === null ? {} : { stopReason }), ...(failure ?? {}), ...(budgetSnapshot === undefined ? {} : { budgetSnapshot }) } : null, ...(decisions === undefined ? {} : { decisions }), ...(debug === undefined ? {} : { debug }), ...(toolRules === undefined ? {} : { toolRules }), ...(pathPolicyMisses === undefined ? {} : { pathPolicyMisses }), ...(liveCeilingStop === undefined ? {} : { liveCeilingStop }) };
  };

  const port: ExecutionPort = {
    ...(input.attemptRef === true || input.memory === true ? { readFeatures: async () => ({ protocol: 1 as const, ...(input.attemptRef === true ? { attemptRef: "v1" as const } : {}), ...(input.memory === true ? { memory: "v1" as const } : {}) }) } : {}),
    // Agent selection spec §4.6: capabilities protocol 3 -- the selection asked about, echoed and filled.
    resolveAgent: async (partial) => ({ selection: { agent: "codex", model: "fixture-model", contextWindow: "agent-default", ...partial }, configHash: "c".repeat(64), timeoutMs: 120_000, killGraceMs: 0, capabilities: input.capabilities, singleCallExecution: "v1" }),
    listAgents: async () => ({ installations: [] }),
    async accept(envelope) {
      calls.accept.push(structuredClone(envelope));
      await input.delayAccept?.();
      const { runId, workItemId, configHash } = envelope.claim;
      const behaviour = input.behaviour(workItemId);
      if (behaviour === "refuse") throw new ControlError("control-peer-exit", "2:control-config-hash-mismatch");
      if (behaviour === "unknown") return { kind: "unknown" };
      if (behaviour === "never-claimed" || (behaviour === "never-claimed-once" && !unclaimed.has(runId))) { unclaimed.add(runId); return { kind: "unknown", launch: "never-claimed" }; }
      if (behaviour === "forget-first-accept" && !forgotten.has(runId)) { forgotten.add(runId); return { kind: "unknown" }; }
      const executionId = executions.get(runId) ?? `execution-${runId}`;
      executions.set(runId, executionId);
      if (behaviour === "lost-accept") return { kind: "unknown" };
      return { kind: "accepted", executionId, configHash: behaviour === "wrong-config" ? "f".repeat(64) : input.acceptedConfigHash?.(envelope) ?? configHash };
    },
    async inspect(envelope) {
      calls.inspect += 1;
      const { runId, workItemId, configHash, generation } = envelope.claim;
      const behaviour = input.behaviour(workItemId);
      if (behaviour === "unknown") return { kind: "unknown" };
      const executionId = executions.get(runId);
      if ((behaviour === "never-claimed" || behaviour === "never-claimed-once") && unclaimed.has(runId) && executionId === undefined) return { kind: "unknown", launch: "never-claimed" };
      if (executionId === undefined) return { kind: "absent" };
      if (behaviour === "lost-accept") return { kind: "stopped", proof: { executionId, generation, isolated: true, source: stopSource(runId, executionId, generation) } };
      return { kind: "accepted", executionId, configHash };
    },
    async collect(envelope, afterSeq) {
      calls.collect += 1;
      const executionId = executions.get(envelope.claim.runId);
      if (executionId === undefined) return { events: [], candidate: null, terminal: null };
      let report = reports.get(envelope.claim.runId);
      const behaviour = input.behaviour(envelope.claim.workItemId);
      if (report === undefined && (behaviour === "stoppable" || behaviour === "stoppable-silent" || behaviour === "stoppable-usage-unknown" || STOPPABLE_VARIANTS.has(behaviour))) {
        const request = handoffs.get(envelope.claim.runId);
        if (request === undefined || behaviour === "stoppable-silent") return { events: [], candidate: null, terminal: null };
        report = execute(envelope, executionId, { request, terminal: false });
        reports.set(envelope.claim.runId, report);
      }
      if (report === undefined && behaviour === "orphan-candidate") { report = execute(envelope, executionId, { request: null, terminal: false }); reports.set(envelope.claim.runId, report); }
      if (report === undefined) { report = execute(envelope, executionId); reports.set(envelope.claim.runId, report); }
      await input.duringCollect?.();
      return { ...report, events: report.events.filter((event) => event.eventSeq > afterSeq) };
    },
    async readEvidence(ref) {
      const bytes = evidence.get(`${ref.artifactId}:${ref.hash}`);
      if (bytes === undefined) throw new ControlError("control-evidence-context-missing");
      return bytes;
    },
    // ccloop's control handoff (ccloop src/control/handoff.ts): an accepted execution latches the request, a replay
    // of the same request is answered again (`complete` once a candidate exists), a different one is a conflict.
    async requestHandoff(envelope, request) {
      calls.handoff.push(structuredClone(request));
      const runId = envelope.claim.runId;
      if (!executions.has(runId)) throw new ControlError("control-peer-exit", "2:control-handoff-not-accepted");
      const existing = handoffs.get(runId);
      if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(request)) throw new ControlError("control-peer-exit", "2:control-handoff-conflict");
      handoffs.set(runId, request);
      if (input.behaviour(envelope.claim.workItemId) === "stoppable-wrong-ack") return { kind: "latched", requestId: `not-${request.requestId}` };
      return reports.has(runId) ? { kind: "complete", requestId: request.requestId, checkpointId: `candidate-${runId}` } : { kind: "latched", requestId: request.requestId };
    },
  };
  return { port, calls };
}
