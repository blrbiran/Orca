import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAdmissionGate } from "../../../src/control/admissionGate.js";
import type { AgentResolution, PartialSelection } from "../../../src/control/agentSelection.js";
import { canonicalBytes, sha256Canonical } from "../../../src/control/canonicalJson.js";
import { updateRevision } from "../../../src/control/commandLedger.js";
import { deliverSchedulerWakes } from "../../../src/control/dispatch.js";
import { ControlError } from "../../../src/control/errors.js";
import { createExecutionDriver } from "../../../src/control/executionDriver.js";
import { type ExecutionDriverDeps } from "../../../src/control/driverCore.js";
import type { AgentModelsView, ExecutionPort, ExecutionReport, StartEnvelope } from "../../../src/control/executionPort.js";
import { estimatorSlotFor } from "../../../src/control/planImport.js";
import { createExecutionProfileRouter, resolveProfile } from "../../../src/control/profiles.js";
import { classifyClarifyOutput } from "../../../src/control/requirementClarify.js";
import {
  insertClarifyingGroup, newDraft, newRound, queueRequirementCall, readRequirementGroup, readRound, saveRequirementGroup, writeDraft, writeRound,
} from "../../../src/control/requirementRecords.js";
import { REQUIREMENT_LIMIT_DEFAULT } from "../../../src/control/requirementSchemas.js";
import type { Amount, ArtifactRef, Candidate } from "../../../src/control/types.js";
import { createWebWakeHandlers } from "../../../src/control/webDispatch.js";
import { WebControlService, readWebGroup } from "../../../src/control/webService.js";
import { controlWorkspaceRoots } from "../../../src/control/workspace.js";
import { readSingleCallRecovery } from "../../../src/panel/controlViews.js";
import { FIXTURE_AGENT_ID, fixtureResolveAgent, seedPanelOperator, seedPreferences } from "./agents.js";
import { clarifyingInput } from "./requirement.js";
import { CLASSIFICATION, ROUND_TWO } from "./requirementOutputs.js";
import { openTestStore } from "./store.js";
import { fixtureGit, seedBaseRepo } from "./gitTemplate.js";
import { profileSnapshot } from "./web.js";

/** A Web fixture uses the selected method witness from the detail, not a fabricated acknowledgement. */
export function requirementQuote(store: Awaited<ReturnType<typeof requirementHarness>>["store"], runId: string, acknowledge?: string): { quoteWitness?: string } {
  if (acknowledge === undefined) return {};
  const recovery = readSingleCallRecovery(store, "r", runId).decision;
  if (recovery?.kind !== "accounting" || recovery.runId !== runId) return {};
  const option = acknowledge === "charge-observed-floor" ? recovery.floor : recovery.grant;
  return option === null ? {} : { quoteWitness: option.witness };
}

/** N1 plan Task 6: one queued model answer per single call, in order; `purpose` is checked against the prompt's first line. */
/** `output` may be a function of the prompt. */
export interface QueuedAnswer {
  purpose: "clarify" | "split"; output: unknown; outcome?: "complete" | "failed" | "aborted"; tokens?: number | null; errorCode?: string | null;
  /** Spec 2026-10-27 single-call unknown usage C2/O1: keys added to ccloop's record as given (the lower bound, or a key it never writes). */
  recordExtra?: Record<string, unknown>;
  /** The record artifact's bytes, in place of the record: one that is not JSON. */
  recordRaw?: string;
  /** Spec 2026-10-15 §6.2: the usage event's per-model breakdown (absent: none). */
  byModel?: Array<{ model: string; input: number; output: number; cacheRead: number; cacheWrite: number }>;
}
// A multi-dir group's split prompt has the multi instruction's head; a single-repository group's has V1's (M5).
// Ruling: 「这次批准改写所有必要的判据」 (human, Orca session 2026-11-18): #341 L1 added a rule to the clarify instruction, so its head is version 4 (was 3).
// human 2026-12-01 session eea3b4cf: 这次批准改写所有必要的判据 -- tester #548 (review A8): a single-directory requirement
// round is sent clarify v5 and a new split v10; v4 (multi-directory rounds) and split v5-v9 stay known.
// Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
const HEADS = { clarify: ["Orca requirement clarification, instruction version 4.", "Orca requirement clarification, instruction version 5.", "Orca requirement clarification, instruction version 6.", "Orca requirement clarification, instruction version 7."],
  // Ruling: human approved rewriting all necessary criteria, Orca session 7753e97d, 2026-10-27 (split version 1 -> 2)
  // Ruling: 「这次批准改写所有必要的判据」 (human, tester feedback round 2026-10-28, controller a9f9d6de): split instruction version 2 -> 3 (#107); the fake still tells a split prompt by its head.
  // Ruling: 2026-11-17 #328, human approved necessary criterion rewrites; new single-repository calls use V6 for explicit Git history.
  // Ruling: human 「这次批准改写所有必要的判据」 (Orca session ca534c51, 2026-11-18) — the #351 addendum adds single-repository split v7; v5, v6 and multi v5 stay known.
  // Ruling: human 「这次批准改写所有必要的判据」 (Orca session 3ba26002, 2026-11-19): dogfood finding (3) and tester #362 add single-repository split v8; v5, v6, v7 and multi v5 stay known.
  // Ruling: human 「这次批准改写所有必要的判据」 (Orca session 3ba26002, 2026-11-19): multi-directory requirementConflicts (human 「同意」) add multi split v6; multi v5 stays known.
  // Ruling: human 「这次批准改写所有必要的判据」 (Orca session, 2026-11-23): split instruction v9 (tester #385) adds the
  // optional deliveryGraph; v5-v8 and multi v5/v6 stay known.
  // human 2026-12-02 (controller, session b1bc857e), spec 2026-12-02-multi-dir-delivery-order-design.md Revision 1 R1.2: multi split v7 (a task's `unit`); multi v5/v6 stay known.
  split: ["Orca requirement split, instruction version 5.", "Orca requirement split, instruction version 6.", "Orca requirement split, instruction version 7.", "Orca requirement split, instruction version 8.", "Orca requirement split, instruction version 9.", "Orca requirement split, instruction version 10.", "Orca requirement split, instruction version 11.", "Orca requirement split (several directories), instruction version 5.", "Orca requirement split (several directories), instruction version 6.", "Orca requirement split (several directories), instruction version 7."] } as const;
const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function queuedPort(answers: QueuedAnswer[], stoppable: boolean) {
  const evidence = new Map<string, Buffer>();
  const calls = { accept: [] as StartEnvelope[], collect: 0 };
  const byRun = new Map<string, QueuedAnswer>();
  let requested = false;
  const put = (artifactId: string, bytes: Buffer): ArtifactRef => { const ref = { artifactId, hash: sha(bytes) }; evidence.set(`${artifactId}:${ref.hash}`, bytes); return ref; };
  const accepted = (envelope: StartEnvelope) => ({ kind: "accepted" as const, executionId: `exec-${envelope.claim.runId}`, configHash: envelope.claim.configHash });
  const resolveAgent = fixtureResolveAgent(() => profileSnapshot().profile.capabilities);
  let resolveOverride: ((partial: PartialSelection) => Promise<AgentResolution>) | null = null;
  // Issue 91 review fix: a criterion can make a handoff delivery fail (the router keeps its own copy of the port's methods).
  let handoffFailure: Error | null = null;
  // Issue #236: ccloop's catalog view a criterion sets; null (the default) is a catalog that cannot be read.
  let models: AgentModelsView | null = null;
  // Issue #236: a criterion can make accept refuse as ccloop does before it writes anything (exit 2).
  let acceptRefusal: ControlError | null = null;
  // Tester follow-up J (#308): the next n accepts launch a worker that never claims (ccloop's `launch:"never-claimed"`).
  let neverClaimLaunches = 0;
  const unclaimed = new Set<string>();
  const port: ExecutionPort = {
    resolveAgent: async (partial) => (resolveOverride ?? resolveAgent)(partial),
    listModels: async () => { if (models === null) throw new Error("queuedPort: no catalog"); return structuredClone(models); },
    listAgents: async () => ({ installations: [{ id: "codex", kind: "codex", defaults: { model: "fixture-model", contextWindow: "agent-default" as const }, contextOptions: ["agent-default" as const], version: "0.0.0-fixture" }] }),
    async accept(envelope) {
      calls.accept.push(structuredClone(envelope)); if (acceptRefusal !== null) throw acceptRefusal;
      if (neverClaimLaunches > 0) { neverClaimLaunches -= 1; unclaimed.add(envelope.claim.runId); return { kind: "unknown", launch: "never-claimed" }; }
      unclaimed.delete(envelope.claim.runId); return accepted(envelope);
    },
    async inspect(envelope) { return unclaimed.has(envelope.claim.runId) ? { kind: "unknown", launch: "never-claimed" } : accepted(envelope); },
    async requestHandoff(_envelope, request) { if (handoffFailure !== null) throw handoffFailure; requested = true; return { kind: "latched", requestId: request.requestId }; },
    async collect(envelope): Promise<ExecutionReport> {
      calls.collect += 1;
      const { claim, work } = envelope;
      if (work.kind !== "single-call") throw new Error("queuedPort: single calls only");
      let answer = byRun.get(claim.runId);
      if (answer === undefined) {
        answer = answers[byRun.size];
        if (answer === undefined) throw new Error(`queuedPort: no answer left for call ${byRun.size + 1}`);
        if (!HEADS[answer.purpose].some((head) => work.prompt.startsWith(head))) throw new Error(`queuedPort: call ${byRun.size + 1} is not a ${answer.purpose} prompt`);
        byRun.set(claim.runId, answer);
      }
      const outcome = stoppable && requested ? "aborted" : answer.outcome ?? "complete";
      const tokens = answer.tokens === undefined ? 777 : answer.tokens;
      const events = [{ runId: claim.runId, generation: claim.generation, eventSeq: 1, bucket: "work" as const,
        cumulative: tokens === null ? null : { tokens, activeMs: 5, attempts: 1, sessions: 1 }, source: put(`usage-${claim.runId}-1`, Buffer.from(`usage ${claim.runId}`)),
        ...(answer.byModel === undefined ? {} : { byModel: answer.byModel }) }];
      if (stoppable && !requested) return { events, candidate: null, terminal: null };
      const output = typeof answer.output === "function" ? (answer.output as (prompt: string) => unknown)(work.prompt) : answer.output;
      const outputRef = outcome === "complete" ? put(`output-${claim.runId}`, canonicalBytes(output)) : null;
      const record = { schema: "ccloop-single-call-record-v1", promptSha256: sha(Buffer.from(work.prompt, "utf8")), responseSchemaSha256: sha256Canonical(work.responseSchema),
        outcome, outputRef, errorCode: outcome === "failed" ? (answer.errorCode === undefined ? "single-call-output-invalid" : answer.errorCode) : null, ...answer.recordExtra };
      const executionId = `exec-${claim.runId}`;
      const candidate: Candidate = {
        groupId: claim.groupId, workItemId: claim.workItemId, taskId: claim.taskId, runId: claim.runId, generation: claim.generation,
        graphVersion: claim.graphVersion, targetVersion: claim.targetVersion, checkpointId: `candidate-${claim.runId}`, usageHighWater: 1,
        result: outcome === "complete" ? "complete" : outcome === "aborted" ? "partial" : "failed", artifacts: outputRef === null ? [] : [outputRef], snapshot: null,
        missing: [], unresolvedRequestIds: [], stopProof: { executionId, generation: claim.generation, isolated: true, source: put(`stop-${claim.runId}`, Buffer.from(`stop ${executionId}`)) },
        terminalOutcome: `single-call-${outcome}`, handoff: put(`call-${claim.runId}`, answer.recordRaw === undefined ? canonicalBytes(record) : Buffer.from(answer.recordRaw)),
      };
      return { events, candidate, terminal: null };
    },
    async readEvidence(ref) { const bytes = evidence.get(`${ref.artifactId}:${ref.hash}`); if (!bytes) throw new ControlError("control-evidence-context-missing"); return bytes; },
  };
  return { port, calls, baseResolveAgent: resolveAgent, setResolveAgent: (fn: ((partial: PartialSelection) => Promise<AgentResolution>) | null) => { resolveOverride = fn; },
    failHandoff: (error: Error | null) => { handoffFailure = error; },
    setModels: (view: AgentModelsView | null) => { models = view; }, refuseAccept: (error: ControlError | null) => { acceptRefusal = error; },
    neverClaim: (launches: number) => { neverClaimLaunches = launches; } };
}

/**
 * Task 8 (`startAt: "split"`): round 1 answered with ROUND_TWO's statement and criteria (AC1, AC2, what VALID_SPLIT
 * traces) and the slug `markdown-export` (controller ruling PR-B2), consensus on round 1, and draft 1 queued -- what
 * requirement-consensus leaves behind.
 */
function seedConsensus(store: Awaited<ReturnType<typeof openTestStore>>["store"], override?: { statement: string; acceptanceCriteria: Array<{ id: string; text: string }> }): void {
  const group = readRequirementGroup(store, "r");
  const classified = classifyClarifyOutput({ ...ROUND_TWO, ...override, slug: "markdown-export", classification: CLASSIFICATION }, { roundNo: 1, requirementId: group.requirement.requirementId, earlierQuestionIds: [] });
  if (!classified.ok) throw new Error(`requirementHarness: ROUND_TWO did not classify: ${classified.reason}`);
  writeRound(store, "r", { ...newRound(1), state: "answered", result: classified.result, answers: [], glossaryDecisions: [], adrDecisions: [], answeredAt: "2026-10-02T08:05:00.000Z" });
  group.requirement.slug = classified.result.slug;
  group.requirement.consensus = { roundNo: 1, at: "2026-10-02T08:06:00.000Z", openBranches: [], openQuestions: [] };
  saveRequirementGroup(store, group);
  writeDraft(store, "r", newDraft(1, 0));
  queueRequirementCall(store, "r", "consensus");
}

/**
 * A clarifying group "r" on target repository `repo` (README.md, src/a.ts), round 1 queued as requirement-open leaves it
 * (or, with `startAt: "split"`, draft 1 queued after consensus; with `startAt: "none"`, no group), a driver over the
 * queued single-call port, the pump's real wake handlers, and the service for commands.
 */
export async function requirementHarness(options: { answers: QueuedAnswer[]; stoppable?: boolean; limit?: Amount; startAt?: "round" | "split" | "none"; consensus?: { statement: string; acceptanceCriteria: Array<{ id: string; text: string }> } } = { answers: [] }) {
  const h = await openTestStore();
  const repo = join(h.root, "repo");
  const g = (...args: string[]) => fixtureGit(repo, ...args);
  seedBaseRepo(repo, { "README.md": "# Notes\nA note-taking tool.\n", "src/a.ts": "export const a = 1;\n" });
  const snapshot = profileSnapshot();
  const fake = queuedPort(options.answers, options.stoppable ?? false);
  const supplied = resolveProfile(snapshot, fake.port), router = createExecutionProfileRouter([supplied]);
  const profile = router.resolve("budget-estimate", "all", supplied.profileHash);
  seedPreferences(h.store, "human", { defaultAgent: FIXTURE_AGENT_ID, perAgent: {} });
  seedPanelOperator(h.store, { defaultAgent: FIXTURE_AGENT_ID, perAgent: {} });
  const slot = await estimatorSlotFor({ store: h.store, profileRouter: router }, "human", {}, profile);
  if (slot.outcome.kind !== "frozen") throw new Error("requirementHarness: the fixture agent did not resolve");
  const frozenSlot = slot.outcome.slot;
  // Controller ruling PR-B1: what requirement-open leaves behind -- the group at revision 1 and projection_seq 1, round 1
  // drafting and its call queued -- in one transaction.
  // Task 9 (`startAt: "none"`): no group at all, for criteria that make one through requirement-open.
  if (options.startAt !== "none") h.store.transaction(() => {
    insertClarifyingGroup(h.store, clarifyingInput("r", { limit: options.limit ?? { ...REQUIREMENT_LIMIT_DEFAULT, tokens:10_000_000 }, profile: { profileId: "all", profileHash: profile.profileHash }, agentSlot: frozenSlot, maxOutputTokens: 64_000 }));
    // Pre-seeded criteria reproduce the historical finite clarifying authority; open-from-none uses real new defaults.
    h.store.db.prepare("UPDATE token_policies SET mode='finite-legacy' WHERE group_id='r'").run();
    updateRevision(h.store, "r", 1);
    h.store.db.prepare("UPDATE groups SET projection_seq=1 WHERE id='r'").run();
    if (options.startAt === "split") seedConsensus(h.store, options.consensus);
    else { writeRound(h.store, "r", newRound(1)); queueRequirementCall(h.store, "r", "open"); }
  });
  const admissionGate = createAdmissionGate();
  const service = new WebControlService({ store: h.store, port: fake.port, admissionGate, profileRouter: router,
    trustedConfig: { resolveTarget: () => { throw new ControlError("control-plan-rejected", "no-plan-files"); } },
    knownRepository: (id: string) => id === "repo",
    defaults: () => ({ estimatorProfileId: "all", estimatorProfileHash: profile.profileHash, estimateMode: "soft" as const }) });
  const deps: ExecutionDriverDeps = { store: h.store, router, admissionGate, roots: controlWorkspaceRoots(h.store.stateDir), resolveRepository: () => repo,
    ccloopBin: "/bin/false", agentsTablePath: join(h.root, "agents.json"), astGrepBin: null };
  const handlers = createWebWakeHandlers({ store: h.store, profileRouter: router, admissionGate, service });
  const driver = createExecutionDriver(deps);
  const runs = () => h.store.db.prepare("SELECT id,active,body FROM runs WHERE group_id='r' ORDER BY rowid").all().map((row) => ({ runId: String(row.id), active: Number(row.active), ...JSON.parse(String(row.body)) }));
  // A round or draft the predicate names may not exist yet (a split's retry writes the next draft): that is "not there".
  const holds = (predicate: () => boolean): boolean => {
    try { return predicate(); } catch (error) { if (error instanceof ControlError && error.code === "work-not-found") return false; throw error; }
  };
  const until = async (predicate: () => boolean, limit = 40): Promise<void> => {
    for (let i = 0; i < limit && !holds(predicate); i += 1) { await deliverSchedulerWakes(h.store, handlers); await driver.round(); }
    if (!holds(predicate)) throw new Error(`requirementHarness: not there; runs ${JSON.stringify(runs().map((r) => [r.workItemId, r.state, r.drive?.blockedReason ?? null]))}`);
  };
  const revision = () => Number(h.store.db.prepare("SELECT revision FROM groups WHERE id='r'").get()!.revision);
  let sequence = 0;
  const command = (verb: string, payload: unknown, target: unknown = { kind: "group", groupId: "r" }) =>
    ({ schema: "orca-raw-command-v1", commandId: `c-${++sequence}`, actorId: "human", expectedRevision: revision(), verb, target, payload }) as never;
  return {
    store: h.store, root: h.root, repo, service, deps, driver, fake, until, runs, command, profile,
    /** One pump pass over the durable wakes, with the real handlers (no driver round). */
    deliver: () => deliverSchedulerWakes(h.store, handlers),
    round: (n: number) => readRound(h.store, "r", n), group: () => readWebGroup(h.store, "r"), head: () => g("rev-parse", "HEAD"), git: g,
    dispose: async () => { await driver.stop(); await h.dispose(); },
  };
}
