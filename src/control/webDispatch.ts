import { dependencyReady } from "./dependencyReady.js";
import {hasSavedOrdinaryRetryAuthorization} from "./savedResultNoDispatch.js";
import { groupRepoIdOf } from "./usageLedger.js";
import { queueStartForSlot, readGroupOrchestration, recordStarted } from "./orchestration.js";
import { allocateFundedAllowance, decideFundedAllowance, freshClaimWaitsForParked, hasTokenPolicy, persistFundedAllowance, verifyAttemptPredecessor, readVerifiedLegacyNoStartHold, type ClaimAllowance, type FundedAllowance } from "./fundedAllowance.js";
import { tokenProofCovers } from "./tokenPolicy.js";
import { add, releaseCommitment, runGroupCommitment, setAllocationStates, subtract, syncWebBudget } from "./budget.js";
import { validateRetryGrantSource } from "./retryGrant.js";
import { createHash, randomUUID } from "node:crypto";
import { applyWebCommand, preflightWebCommand, type WebCommandContext } from "./commandLedger.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { readBudgetProposal, readGroup, saveGroup, allWork, readWork, saveWork } from "./queries.js";
import { readCanonicalRecord, writeCanonicalRecord } from "./snapshot.js";
import { ControlError } from "./errors.js";
import { refuseUnnamedDebugChecks } from "./debugChecks.js";
import { modelReviewAdmissionExpired, readSystemDebugMark } from "./systemDebugMark.js";
import { zero } from "./commands.js";
import { dispatchEnvelopeSchema, executionSnapshotSchema, type CapabilityViewV1, type CommandErrorBodyV1, type CommandSuccessV1, type DispatchEnvelopeV1, type ExecutionSnapshotV1, type NoProviderStartProofV1, type ProfileBindingV1, type ProviderStartMarkerV1, type ProofAcceptedRecordV1, type RawAuthorityCommandV1 } from "./webProtocol.js";
import type { ExecutionProfileRouter, FrozenProfile, ObservedProfile } from "./profiles.js";
import type { AdmissionGate } from "./admissionGate.js";
import type { WakeHandler, WakeHandlers } from "./dispatch.js";
import type { ControlStore } from "./store.js";
import type { AgentSelection } from "./agentSelection.js";
import { frozenWorkAgent } from "./agentFreeze.js";
import { agentSwitchesOf } from "./agentSwitch.js";
import { claimableContinuations, continuationAlreadyClaimed, continuationWakeBody, type RegisteredContinuation } from "./continuation.js";
import { singleCallClaimRowOf } from "./singleCall.js";
import { claimRequirementCall } from "./requirementCalls.js";
import { hasRequirementBlock, readRequirementGroup } from "./requirementRecords.js";
import { archivedMarkOf, isGroupArchived } from "./archivedMark.js";
import { claimCapBlocking, gateClaim, clearSpendCapBlock, recordCapBlock, capStatuses } from "./spendCaps.js";
import { noteRunWrite, recordActivity } from "./activity.js";
import { groupExecutionPendingInStore } from "./executionPending.js";
import type { OperatorNote } from "./schema.js";
import type { Amount, Grant } from "./types.js";
import { expectationModelApplies } from "./expectationModel.js";
import { claimCeiling, freshCeilingReserve, syncCeilingReserve, WATCH_ONLY_CEILING_TOKENS, type LiveCeilingCause } from "./liveCeiling.js";

export type Phase = "work" | "handoff" | "single-call";
export type StartCommand = Extract<RawAuthorityCommandV1, { verb: "start" }>;
/** `now` dates the spend caps' periods at a claim (accounts spec §6.3.1); the service's clock type, the wall clock unless given. */
/**
 * `waitingPrerequisites` (groupEdges.ts) is handed in rather than imported: a static import of groupEdges here changes
 * the evaluation order of the control modules' import cycle and leaves module-level values undefined elsewhere (session
 * 3cfc2e73: zod schemas read `_parse` of undefined in the multi landing). webService.ts, which already imports it, passes it.
 */
export interface WebDispatchDeps { store: ControlStore; profileRouter: ExecutionProfileRouter; admissionGate?: AdmissionGate; now?: () => Date; waitingPrerequisites?: (store: ControlStore, groupId: string) => string[] }
export interface AttemptTuple { runId: string; generation: number; phase: Phase; providerAttemptOrdinal: number }
export interface DispatchRun {
  runId: string; groupId: string; workItemId: string; taskId: string | null; generation: number;
  graphVersion: number; targetVersion: number; commandId: string; configHash: string; agent: AgentSelection;
  grant: { work: unknown; handoff: unknown }; ownerToken: string; state: string; phase: Phase;
  claimOrdinal: number | null; providerAttemptOrdinal: number; remaining: Grant;
  cumulative: { work: Amount; handoff: Amount }; unknown: { work: boolean; handoff: boolean }; highWater: number; breaches: unknown[];
  executionProfile: unknown; handoffProfile: unknown;
  failureCode: string | null;
  /** Live transcript spec §10.5.2: the operator note a flow continuation carries into its start envelope (A2). */
  operatorNote?: OperatorNote;
  [key: string]: unknown;
}
type CommandResult = CommandSuccessV1 | CommandErrorBodyV1;

function groupTarget(command: RawAuthorityCommandV1): string {
  if (command.target.kind !== "group") throw new ControlError("control-target-not-allowed");
  return command.target.groupId;
}

function readDispatchRun(store: ControlStore, runId: string): DispatchRun {
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  if (!row) throw new ControlError("run-not-found");
  return JSON.parse(String(row.body)) as DispatchRun;
}

function saveDispatchRun(store: ControlStore, run: DispatchRun): void {
  // Issue-fixes spec §5.2: a state change writes its activity row (and endedAt) in this same transaction.
  noteRunWrite(store, run);
  store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), run.runId);
}

export function readFrozenSnapshot(store: ControlStore, groupId: string): ExecutionSnapshotV1 {
  const proposal = readBudgetProposal(store, groupId);
  if (proposal.state !== "confirmed" || proposal.executionSnapshotHash === null) throw new ControlError("group-state-invalid");
  return executionSnapshotSchema.parse(JSON.parse(readCanonicalRecord(store, proposal.executionSnapshotHash)));
}

/** A degraded required probe blocks dispatch; it is never silently downgraded. */
export function probeBlocksDispatch(observation: ObservedProfile, mode: "strict" | "soft",actualTokens:number|null=0,bucket:"work"|"handoff"="work"): boolean {
  if (observation.probeFailureCode !== null) return true;
  const cap = observation.observed as CapabilityViewV1;
  return cap.usageObservation === "unavailable"
    || cap.budgetEnforcement === "unavailable"
    || cap.handoffControl !== "durable"
    || cap.handoffExecution === null
    || (mode === "strict" && (cap.budgetEnforcement !== "bounded" || !tokenProofCovers(cap,actualTokens,bucket)));
}

function resolveBindings(router: ExecutionProfileRouter, snapshot: ExecutionSnapshotV1): { worker: FrozenProfile; handoff: FrozenProfile } {
  return { worker: router.resolve("task", snapshot.profiles.worker.profileId, snapshot.profiles.worker.profileHash), handoff: router.resolve("handoff", snapshot.profiles.handoff.profileId, snapshot.profiles.handoff.profileHash) };
}

/**
 * Agent selection spec §6.4 last paragraph (W5-M12): the start gates run before a task is chosen, so they probe each
 * distinct selection the group's tasks were frozen with -- never the operator's current default. Any degraded one
 * blocks the group, as one degraded profile did.
 */
function frozenTaskSelections(store: ControlStore, groupId: string): AgentSelection[] {
  const seen = new Map<string, AgentSelection>();
  for (const row of store.db.prepare("SELECT body FROM work_items WHERE group_id=? ORDER BY id").all(groupId)) {
    const work = JSON.parse(String(row.body)) as { kind: string };
    if (work.kind !== "task") continue;
    const { agent } = frozenWorkAgent(work);
    seen.set(canonicalBytes(agent).toString("utf8"), agent);
  }
  return [...seen.values()];
}

interface ScopedObservation {observation:ObservedProfile;role:"work"|"handoff"}
function probeFrozen(router: ExecutionProfileRouter, bindings: { worker: FrozenProfile; handoff: FrozenProfile }, selections: AgentSelection[]): Promise<ScopedObservation[]> {
 return Promise.all(selections.flatMap(selection=>[
  router.probe(bindings.worker,selection).then(observation=>({observation,role:"work" as const})),
  router.probe(bindings.handoff,selection).then(observation=>({observation,role:"handoff" as const})),
 ]));
}
/** Re-read current binders after every asynchronous probe. No extra provider probe is needed. */
function scopedProbeBlocks(store:ControlStore,groupId:string,entry:ScopedObservation,mode:"strict"|"soft",at:number):boolean {
 if(!hasTokenPolicy(store,groupId))return probeBlocksDispatch(entry.observation,mode);
 const {observation,role}=entry;
 if(role==="handoff")return probeBlocksDispatch(observation,mode,observation.observed.handoffExecution==="mechanical-in-run-v1"?null:0,"handoff");
 const group=readGroup(store,groupId),selection=observation.resolution?.selection;
 const finiteBinder=group.limit.tokens!==null||capStatuses(store,groupRepoIdOf(group as unknown as Record<string,unknown>),at).length>0;
 const finiteDemand=allWork(store,groupId).some(work=>work.kind==="task"&&work.grant.work.tokens!==null&&(selection===undefined||canonicalBytes(work.agent).equals(canonicalBytes(selection))));
 return probeBlocksDispatch(observation,mode,finiteBinder||finiteDemand?0:null);
}

function success(context: WebCommandContext, result: CommandSuccessV1["result"], status = 200): { status: number; body: CommandSuccessV1 } {
  return { status, body: {
    schema: "orca-command-success-v1", commandId: context.rawCommand.commandId, actorId: context.rawCommand.actorId, verb: context.rawCommand.verb,
    target: context.rawCommand.target, commandRevision: context.nextCommandRevision, projectionSeq: context.nextProjectionSeq,
    effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash, result,
  } };
}

/** Start guard spec (2026-10-15) §3.2: a group with a plan whose execution is pending; a clarifying group is left to requirement-not-split. */
function startRefusedAsPending(store: ControlStore, groupId: string): boolean {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined || (JSON.parse(String(row.body)) as { status?: unknown }).status === "clarifying") return false;
  return groupExecutionPendingInStore(store, groupId);
}
function refuseStart(store: ControlStore, command: StartCommand): CommandResult {
  const refusal = new ControlError("group-execution-pending");
  return applyWebCommand<CommandResult>(store, { rawCommand: command, expand: () => { throw refusal; }, apply: () => { throw refusal; } }).body;
}
/** Commit the durable start wake only after the frozen profiles still probe clean. */
export async function scheduleStart(deps: WebDispatchDeps, command: StartCommand): Promise<CommandResult> {
  const { store, profileRouter, admissionGate } = deps;
  const replay = preflightWebCommand<CommandResult>(store, command);
  if (replay) return replay.body;
  const release = admissionGate?.enter();
  try {
    // Start guard spec §3.2: refused, ledgered, before the frozen profiles are probed -- a refused start asks no agent.
    if (startRefusedAsPending(store, groupTarget(command))) return refuseStart(store, command);
    let degraded = false;let observations:ScopedObservation[]=[];
    try {
      const snapshot = readFrozenSnapshot(store, groupTarget(command));
      const bindings = resolveBindings(profileRouter, snapshot);
      observations = await probeFrozen(profileRouter, bindings, frozenTaskSelections(store, groupTarget(command)));
      degraded = observations.some(entry=>scopedProbeBlocks(store,groupTarget(command),entry,snapshot.budgetMode,(deps.now?.()??new Date()).getTime()));
    } catch (error) {
      // profile-changed and the remaining precedence codes are decided by the synchronous walk below; so is
      // requirement-not-split (N1 spec §4.1, survey S7), so that a clarifying group's refusal is ledgered.
      if (!(error instanceof ControlError) || (error.code !== "profile-changed" && error.code !== "requirement-not-split")) throw error;
    }
    // Review-exit spec §3.4: the start that takes a queued group's slot names the explicit start that queued it.
    let activityFields: Record<string, unknown> = {};
    const outcome = applyWebCommand<CommandResult>(store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      activityFields: () => activityFields,
      apply: (context) => {
        const groupId = groupTarget(command);
        const group = readGroup(store, groupId);
        if ((group as { status: string }).status === "clarifying") throw new ControlError("requirement-not-split");
        // And again here: a wake inserted while the probe ran is still caught.
        if (groupExecutionPendingInStore(store, groupId)) throw new ControlError("group-execution-pending");
        if (group.status !== "ready") throw new ControlError("group-state-invalid");
        // Issue #133, kanban spec §3.1/§3.4: an explicit start honours the group's edges as the automatic start does,
        // with the same "done" (prerequisiteDone); otherwise the dependent runs on a base without its prerequisite's work.
        const unmet = deps.waitingPrerequisites?.(store, groupId) ?? [];
        if (unmet.length > 0) throw new ControlError("group-dependency-unmet", unmet.join(","));
        refuseUnnamedDebugChecks(store, groupId, group);
        // N1 spec §9.3: a requirement's group starts only on top of its exported document.
        if (hasRequirementBlock(group as { requirement?: unknown }) && readRequirementGroup(store, groupId).requirement.export.state !== "done") throw new ControlError("requirement-export-pending");
        const snapshot = readFrozenSnapshot(store, groupId);
        if (group.graphVersion !== snapshot.graphVersion) throw new ControlError("plan-version-conflict");
        if (store.dispatchBlocked || (group as unknown as { ledger?: { usageUnknown?: boolean } }).ledger?.usageUnknown) throw new ControlError("recovery-blocked");
        if (store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(groupId)) throw new ControlError("stop-mode-conflict");
        resolveBindings(profileRouter, snapshot);
        if (degraded||observations.some(entry=>scopedProbeBlocks(store,groupId,entry,snapshot.budgetMode,(deps.now?.()??new Date()).getTime()))) throw new ControlError("control-capability-unsupported");
        // Review-exit spec 2026-11-05 §3.4 (D4): the running-group cap, last -- a group that cannot start is refused above,
        // never queued. Every actor, orca-auto included (a pass start that lost the slot is queued and not refused).
        const now = (deps.now?.() ?? new Date()).getTime();
        if (modelReviewAdmissionExpired(readSystemDebugMark(group), store.now()) && (readGroupOrchestration(store, groupId)?.startedRevision ?? null) === null)
          throw new ControlError("group-state-invalid", "review-admission-expired");
        const ahead = queueStartForSlot(store, { groupId, revision: context.nextCommandRevision, actorId: command.actorId, commandId: command.commandId, now, prerequisites: deps.waitingPrerequisites ?? (() => []) });
        if (ahead !== null) return success(context, { kind: "queued-for-slot", operation: "start", ahead }, 202);
        const queued = readGroupOrchestration(store, groupId)?.queued;
        if (queued !== undefined) activityFields = { queuedCommandId: queued.commandId, queuedBy: queued.actorId };
        const wakeId = `scheduler-wake:${groupId}:${context.nextCommandRevision}`;
        store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,'start',?,0)")
          .run(wakeId, groupId, canonicalBytes({ groupId, startRevision: context.nextCommandRevision, executionSnapshotHash: sha256Canonical(snapshot) }).toString("utf8"));
        // Kanban spec 2026-10-20 §3.1: whoever started it (a person or orca-auto), nothing starts it again on its own.
        recordStarted(store, groupId, context.nextCommandRevision);
        return success(context, { kind: "scheduled", operation: "start", wakeId }, 202);
      },
    });
    return outcome.body;
  } finally { release?.(); }
}

interface ClaimedWake { id: string; body: { groupId: string; startRevision: number; executionSnapshotHash?: string } }

/** Both start wakes open a claim: the original start command and a no-start re-arm of it. */
function pendingStartWake(store: ControlStore, groupId: string): ClaimedWake | null {
  const row = store.db.prepare("SELECT id,body FROM scheduler_wakes WHERE group_id=? AND kind IN ('start','no-start') AND delivered=0 ORDER BY rowid").get(groupId);
  if (!row) return null;
  const body = JSON.parse(String(row.body)) as ClaimedWake["body"];
  return { id: String(row.id), body };
}

/**
 * A registered continuation batch outranks ordinary dispatch: it must be retried on the
 * same claim identity it was registered under, not replaced by a fresh ready-work claim.
 */
function pendingResumeWake(store: ControlStore, groupId: string): { id: string; resumeRevision: number; continuations: RegisteredContinuation[] } | null {
  const body = continuationWakeBody(store, groupId);
  if (!body) return null;
  const row = store.db.prepare("SELECT id FROM scheduler_wakes WHERE group_id=? AND kind='resume' AND delivered=0 ORDER BY rowid").get(groupId);
  if (!row) return null;
  return { id: String(row.id), resumeRevision: body.resumeRevision, continuations: body.continuations };
}

function stopIsPending(store: ControlStore, groupId: string): boolean {
  return store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(groupId) !== undefined;
}

function activeWorkRun(store: ControlStore, groupId: string): { kind: "claimed"; runId: string } | null {
  for (const row of store.db.prepare("SELECT id,body FROM runs WHERE group_id=? AND active=1").all(groupId)) {
    if (JSON.parse(String(row.body)).phase === "work") return { kind: "claimed", runId: String(row.id) };
  }
  return null;
}

/**
 * The scheduler delivers the wake: it re-probes, then in one transaction either
 * creates exactly one `starting` run or records a group-local blocker.
 */
export async function deliverScheduledStart(deps: WebDispatchDeps, groupId: string): Promise<{ kind: "claimed"; runId: string } | { kind: "blocked"; reason: string } | { kind: "idle" }> {
  const { store, profileRouter, admissionGate } = deps;
  const release = admissionGate?.enter();
  try {
    const wake = pendingResumeWake(store, groupId) ?? pendingStartWake(store, groupId);
    if (!wake) return activeWorkRun(store, groupId) ?? { kind: "idle" };
    if (stopIsPending(store, groupId)) return { kind: "blocked", reason: "group-stopped" };
    // Issue-fixes spec §6.3: an archived group is not probed (no agent child per pump pass for a group that takes no claim);
    // the check in the transaction below stays for a group archived while the probe ran.
    if (isGroupArchived(store, groupId)) return { kind: "blocked", reason: "group-archived" };
    const snapshot = readFrozenSnapshot(store, groupId);
    const at = (deps.now?.() ?? new Date()).getTime();
    // A capped claim is not probed (the agent is asked nothing while the group only waits on a cap). Read-only: the gate
    // in the transaction below decides; with no probe there is no await in between, so it reads what this read did.
    const optionalPolicy=hasTokenPolicy(store,groupId);
    const first=optionalPolicy?decideFundedAllowance(store,groupId,null,at):undefined;
    // Nor is a fresh claim that waits for the group's parked work.
    const precapped = first!==undefined?first.allowance===null||freshClaimWaitsForParked(store,groupId,first.workItemId!,at):claimCapBlocking(store, groupId, claimGrantTokens(store, groupId, wake), at) !== null;
    const features=optionalPolicy&&!precapped?await profileRouter.resolve("task",snapshot.profiles.worker.profileId,snapshot.profiles.worker.profileHash).port.readFeatures?.():undefined;
    let blocked = false;let observations:ScopedObservation[]=[];
    if (!precapped) try {
      const bindings = resolveBindings(profileRouter, snapshot);
      observations = await probeFrozen(profileRouter, bindings, frozenTaskSelections(store, groupId));
      blocked = observations.some(entry=>scopedProbeBlocks(store,groupId,entry,snapshot.budgetMode,at));
    } catch (error) {
      if (!(error instanceof ControlError) || error.code !== "profile-changed") throw error;
      blocked = true;
    }
    return store.transaction(() => {
      const claimAt = (deps.now?.() ?? new Date()).getTime();
      const still = pendingResumeWake(store, groupId) ?? pendingStartWake(store, groupId);
      if (!still) return activeWorkRun(store, groupId) ?? { kind: "idle" as const };
      // Issue-fixes spec §6.3: an archived group takes no claim; its start and resume wakes stay pending (blocked keeps them).
      // The unarchive pauses a group they would start (correction 2026-11-18, #370: unarchiving never starts a group), so
      // they are delivered after a person's resume. deliverContinuationWake is reached only past this line.
      if (isGroupArchived(store, groupId)) return { kind: "blocked" as const, reason: "group-archived" };
      // `scheduleStart` refuses to arm a wake while usage is unknown; the wake outlives that
      // check, so delivery re-reads the ledger rather than claiming on an unknowable budget.
      const ledgerGroup = readGroup(store, groupId) as unknown as { ledger?: { usageUnknown?: boolean } };
      if (ledgerGroup.ledger?.usageUnknown) return { kind: "blocked" as const, reason: "usage-unknown" };
      const capabilityRefusal=()=>{
        store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES (?,?,NULL,'group','claim-capability-unavailable',?) ON CONFLICT(id) DO NOTHING")
          .run(`claim-blocked:${groupId}:${still.id}`, groupId, canonicalBytes({ evidenceIds: [] }).toString("utf8"));
        return { kind: "blocked" as const, reason: "claim-capability-unavailable" };
      };
      if(blocked||observations.some(entry=>scopedProbeBlocks(store,groupId,entry,snapshot.budgetMode,claimAt)))return capabilityRefusal();
      // Accounts spec §6.3.1, D9: in this transaction, so no other claim lands between the headroom read and this one.
      // A capped claim answers `blocked`: the handler leaves the wake pending, and the next wake re-checks.
      if (!optionalPolicy && !gateClaim(store, groupId, claimGrantTokens(store, groupId, still), claimAt, "start")) return { kind: "blocked" as const, reason: "spend-cap-reached" };
      const startRevision = "resumeRevision" in still ? still.resumeRevision : still.body.startRevision;
      if ("resumeRevision" in still) {
        const continuation = deliverContinuationWake(store, groupId, still, snapshot,features?.tokenPolicy==="optional-v1",claimAt);
        if (continuation !== null) return continuation;
      }
      const work = nextClaimableTask(store, groupId);
      if (!work) {
        store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE id=?").run(still.id);
        return { kind: "idle" as const };
      }
      const decision=optionalPolicy?decideFundedAllowance(store,groupId,null,claimAt):undefined;
      const allowance=decision?.allowance;
      if(decision&&allowance===null){
        if(decision.cap)recordCapBlock(store,groupId,decision.cap,decision.minimumTokens!,"start");
        else clearSpendCapBlock(store,groupId,"start");
        return {kind:"blocked" as const,reason:decision.reason};
      }
      if(decision?.workItemId)work.workItemId=decision.workItemId;
      if(decision&&freshClaimWaitsForParked(store,groupId,work.workItemId,claimAt))return {kind:"blocked" as const,reason:"parked-work-first"};
      if(optionalPolicy)clearSpendCapBlock(store,groupId,"start");
      if(allowance){const selection=frozenWorkAgent(readWork(store,groupId,work.workItemId)).agent;
        if(observations.some(({observation,role})=>observation.resolution&&canonicalBytes(observation.resolution.selection).equals(canonicalBytes(selection))&&probeBlocksDispatch(observation,snapshot.budgetMode,role==="work"?allowance.grant.work.tokens:observation.observed.handoffExecution==="mechanical-in-run-v1"?null:allowance.grant.handoff.tokens,role)))return capabilityRefusal();
      }
      if(allowance&&needsTokenPolicy(allowance,readWork(store,groupId,work.workItemId))&&features?.tokenPolicy!=="optional-v1")return {kind:"blocked" as const,reason:"control-token-policy-unsupported"};
      const run = createStartingRun(store, groupId, work, snapshot, startRevision,undefined,allowance??undefined);
      store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE id=?").run(still.id);
      return { kind: "claimed" as const, runId: run.runId };
    });
  } finally { release?.(); }
}

/**
 * The tokens this delivery would promise (D4: work + handoff grant): the actionable continuations of a resume wake when
 * there are any (deliverContinuationWake claims them all), otherwise the next claimable task; 0 when nothing is claimed
 * (gateClaim then clears a block nothing waits on any more).
 */
function claimGrantTokens(store: ControlStore, groupId: string, wake: ClaimedWake | { continuations: RegisteredContinuation[] }): number {
  const grantTokens = (workItemId: string): number => {
    const { grant } = readWork(store, groupId, workItemId) as unknown as { grant: { work: { tokens: number }; handoff: { tokens: number } } };
    return grant.work.tokens + grant.handoff.tokens;
  };
  if ("continuations" in wake && wake.continuations.length > 0) {
    const actionable = claimableContinuations(store, groupId, wake.continuations);
    if (actionable.length > 0) return actionable.reduce((sum, registered) => sum + grantTokens(registered.taskId), 0);
    // An exhausted batch whose runs were claimed answers that claim and claims nothing more.
    if (wake.continuations.some((registered) => continuationAlreadyClaimed(store, registered))) return 0;
  }
  const work = nextClaimableTask(store, groupId);
  return work === null ? 0 : grantTokens(work.workItemId);
}

type WakeOutcome = { kind: "claimed"; runId: string } | { kind: "idle" } | {kind:"blocked";reason:string};

/**
 * Claim the registered continuations of a resume wake in request order. Returns null once the
 * batch is exhausted so the same delivery can fall through to ordinary ready work.
 */
function deliverContinuationWake(
  store: ControlStore,
  groupId: string,
  wake: { id: string; resumeRevision: number; continuations: RegisteredContinuation[] },
  snapshot: ExecutionSnapshotV1,
  optionalSupported:boolean,at:number,
): WakeOutcome | null {
  if (wake.continuations.length === 0) {
    store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE id=?").run(wake.id);
    return null;
  }
  const actionable = claimableContinuations(store, groupId, wake.continuations);
  const consumed = wake.continuations.filter(registered => continuationAlreadyClaimed(store, registered));
  if (actionable.length === 0) {
    store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE id=?").run(wake.id);
    const last = consumed.at(-1);
    return last ? { kind: "claimed", runId: last.pendingRunId } : null;
  }
  // One delivery finishes the batch: the scheduler acks any wake whose handler reported a
  // claim, so claiming only the first would leave the rest `continuing` with no wake to run them.
  let first: DispatchRun | null = null;
  for (const registered of actionable) {
    const allowance=hasTokenPolicy(store,groupId)?allocateFundedAllowance(store,groupId,registered.taskId,at):undefined;
    if(allowance===null)return {kind:"blocked",reason:"funded-allowance-unavailable"};
    if(allowance&&needsTokenPolicy(allowance,readWork(store,groupId,registered.taskId))&&!optionalSupported)return {kind:"blocked",reason:"control-token-policy-unsupported"};
    const run = createStartingRun(store, groupId, { workItemId: registered.taskId }, snapshot, wake.resumeRevision, registered,allowance);
    first ??= run;
  }
  store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE id=?").run(wake.id);
  return { kind: "claimed", runId: first!.runId };
}

interface ClaimableTask { workItemId: string }

/** groupBody, when supplied, is this group's raw body from the caller's current synchronous read. */
export function nextClaimableTask(store: ControlStore, groupId: string, groupBody?: unknown): ClaimableTask | null {
  // Issue-fixes spec §6.3: nothing in an archived group is claimable; replenishStartWakes arms a wake only for a group
  // this answers a task for.
  if (groupBody === undefined ? isGroupArchived(store, groupId) : archivedMarkOf(groupBody) !== null) return null;
  const rows = store.db.prepare("SELECT id,body FROM work_items WHERE group_id=? ORDER BY id").all(groupId);
  for (const row of rows) {
    const work = JSON.parse(String(row.body)) as { workItemId: string; kind: string; status: string; dependsOn?: string[] };
    if (work.kind !== "task" || work.status !== "ready") continue;
    const currentId=(work as {currentRunId?:string}).currentRunId;
    if(currentId){const current=readDispatchRun(store,currentId);if((current.mode==="verify-saved-result"||current.recoveryOf!==undefined)&&!hasSavedOrdinaryRetryAuthorization(store,current))continue;}
    if (store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(groupId, work.workItemId)) continue;
    // Tester follow-up G §6.1 (#192): a dependency that landed releases its dependent before its own settle.
    const ready = (work.dependsOn ?? []).every((id) => dependencyReady(store, groupId, id));
    if (!ready) continue;
    return { workItemId: work.workItemId };
  }
  return null;
}

export function createStartingRun(
  store: ControlStore,
  groupId: string,
  target: { workItemId: string },
  snapshot: ExecutionSnapshotV1,
  startRevision: number,
  continuation?: RegisteredContinuation,
  allowance?:ClaimAllowance,
  recovery?:{commandId:string;grant:import("./types.js").Grant;initialize(run:DispatchRun):void},
): DispatchRun {
  const work = readWork(store, groupId, target.workItemId);
  validateRetryGrantSource(store, groupId, work);
  const frozen = frozenWorkAgent(work);
  const claimOrdinal = continuation ? continuation.claimOrdinal : ((work as unknown as { claimOrdinal?: number }).claimOrdinal ?? 0) + 1;
  const claimIdentity = continuation
    ? `${continuation.desiredIntentId}:attempt:${claimOrdinal}`
    : `task:${groupId}:${startRevision}:${work.taskId}:attempt:${claimOrdinal}`;
  const grant = structuredClone(recovery?.grant??allowance?.grant??work.grant);
  const accounting = recovery === undefined ? allowance?.runAccounting : undefined;
  const predecessor = accounting?.resumesAttemptOf;
  const oldHoldRunId = allowance?.legacyNoStartHoldRunId;
  const oldHold = oldHoldRunId !== undefined && predecessor !== undefined
    ? readVerifiedLegacyNoStartHold(store, groupId, work.workItemId, oldHoldRunId, predecessor, work) : null;
  if (oldHoldRunId !== undefined && oldHold === null) throw new ControlError("recovery-blocked", "resume-attempt-legacy-hold");
  if (predecessor !== undefined) {
    const source = work as { status: string; allowancePredecessorRunId?: string };
    const expected = continuation?.predecessorRunId ?? source.allowancePredecessorRunId;
    if (predecessor !== expected || (source.status === "continuing" && continuation === undefined))
      throw new ControlError("recovery-blocked", "resume-attempt-registration");
    verifyAttemptPredecessor(store, groupId, work.workItemId, predecessor);
  }
  // Tester follow-up G spec §2.1 (plan Part B, O2): a task run of an expectation-model group has no token grant -- ccloop
  // neither parks it nor applies its 1.2 threshold -- and a live ceiling instead: the group slice the allowance computed,
  // the task's pause line or a person's hard cap, whichever binds. Its outstanding part is reserved below.
  let ceiling: { tokens: number; cause: LiveCeilingCause } | null = null;
  if (!recovery && allowance && work.kind === "task" && expectationModelApplies(readGroup(store, groupId))) {
    ceiling = claimCeiling(store, groupId, work, grant.work.tokens, allowance.inheritedUsage.tokens);
    grant.work.tokens = null;
    allowance = { ...allowance, grant: { ...allowance.grant, work: { ...allowance.grant.work, tokens: null } } };
  }
  // Stuck-runs spec 2026-11-17 S2: ccloop watches a ceiling only if the start envelope carried one, so a task run with no
  // token number and no bound (an unlimited group) gets a watch-only ceiling: it stops nothing until `run abandon` lowers
  // it, and it is never reserved (liveCeiling.ts boundingCeilingOf). A protocol-4 claim only (a token policy), as ccloop
  // admits a ceiling on no other; a saved-result recovery carries none.
  const tokenPolicy = allowance !== undefined && needsTokenPolicy(allowance, work);
  const watchOnly = ceiling === null && !recovery && tokenPolicy && work.kind === "task" && grant.work.tokens === null;
  // Tester follow-up G spec §2.5: the note a pause decision left for the task's next run (usagePause.ts).
  const pendingNote = (work as { pendingOperatorNote?: OperatorNote }).pendingOperatorNote;
  const runId = continuation ? continuation.pendingRunId : `run-${randomUUID()}`;
  const ownerToken = randomUUID();
  const binding = (slot: ProfileBindingV1): { profileId: string; profileHash: string } => ({ profileId: slot.profileId, profileHash: slot.profileHash });
  const envelope = dispatchEnvelopeSchema.parse({
    schema: "orca-dispatch-envelope-v1", phase: "work", groupId, workItemId: work.workItemId, runId, generation: 1,
    claimIdentity,
    ownerTokenHash: createHash("sha256").update(ownerToken).digest("hex"),
    continuationIntentId: continuation?.continuationIntentId ?? null, claimOrdinal,
    derivedContractHash: (work as unknown as { derivedContractHash: string }).derivedContractHash, grants: grant,
    profiles: { estimator: null, worker: binding(snapshot.profiles.worker), handoff: binding(snapshot.profiles.handoff) },
  });
  const envelopeHash = sha256Canonical(envelope);
  writeCanonicalRecord(store, groupId, envelopeHash, canonicalBytes(envelope).toString("utf8"));
  const run: DispatchRun = {
    runId, groupId, workItemId: work.workItemId, taskId: work.taskId, estimateId: null, generation: 1,
    graphVersion: snapshot.graphVersion, targetVersion: work.targetVersion,
    commandId: recovery?.commandId ?? (continuation ? `continue-${groupId}-${continuation.resumeRevision}-${work.workItemId}` : `start-${groupId}-${startRevision}-${work.workItemId}`),
    // Agent selection spec §6.4 / §3 I1: a run (and a continuation of it) carries its work item's frozen selection unchanged.
    configHash: frozen.configHash, agent: frozen.agent, agentProvenance: frozen.agentProvenance, timeoutMs: frozen.timeoutMs,
    killGraceMs: frozen.killGraceMs, agentCapabilities: frozen.agentCapabilities,
    // Quota failover spec 2026-11-03 §8: the switches the task had had at this claim (agentSwitch.ts runAgentAgrees).
    ...(agentSwitchesOf(work).length > 0 ? { agentEpoch: agentSwitchesOf(work).length } : {}),
    ...(allowance&&tokenPolicy?{tokenPolicy:{authoredTokenCeiling:allowance.authoredTokenCeiling,bindingCauses:allowance.bindingCauses,inheritedUsage:allowance.inheritedUsage}}:{}),
    grant, ownerToken, executionId: null, state: "starting", checkpointId: null, recoverable: false,
    remaining: structuredClone(grant), cumulative: { work: zero(), handoff: zero() }, unknown: { work: false, handoff: false },
    highWater: 0, breaches: [], handoffWorkItemId: null, phase: "work", claimOrdinal, providerAttemptOrdinal: 0, failureCode: null,
    ...(continuation?.operatorNote !== undefined ? { operatorNote: continuation.operatorNote }
      // Tester follow-up G spec §1.4: a reopened task's note reaches its next run as the operator note (reopenTask.ts).
      : (work as { reopenNote?: OperatorNote }).reopenNote !== undefined ? { operatorNote: (work as { reopenNote?: OperatorNote }).reopenNote }
      : pendingNote !== undefined ? { operatorNote: pendingNote } : {}),
    continuationIntentId: continuation?.continuationIntentId ?? null,
    ...accounting,
    executionProfile: { workKind: "task", ...binding(snapshot.profiles.worker) }, handoffProfile: { workKind: "handoff", ...binding(snapshot.profiles.handoff) },
    ...(ceiling === null ? {} : { liveCeiling: { revision: 1, tokens: ceiling.tokens, cause: ceiling.cause, deliveredRevision: 0 } }),
    ...(watchOnly ? { liveCeiling: { revision: 1, tokens: WATCH_ONLY_CEILING_TOKENS, cause: "group" as const, deliveredRevision: 0, watchOnly: true as const } } : {}),
  };
  recovery?.initialize(run);
  store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,1,?)").run(runId, groupId, work.workItemId, JSON.stringify(run));
  if(allowance){
    persistFundedAllowance(store,runId,groupId,work.workItemId,allowance);
    const group = readGroup(store, groupId);
    const renewed = (work as { fundingReleased?: boolean }).fundingReleased === true || oldHold !== null;
    const commitment = runGroupCommitment(run);
    if (oldHold !== null) group.reserved = subtract(group.reserved, oldHold);
    else if (predecessor !== undefined && !renewed) throw new ControlError("recovery-blocked", "resume-attempt-commitment");
    if (renewed && continuation === undefined) setAllocationStates(store, groupId, work.workItemId, "confirmed");
    group.reserved = add(group.reserved, renewed ? commitment : { tokens: commitment.tokens, activeMs: 0, attempts: 0, sessions: 0 });
    if(ceiling!==null)syncCeilingReserve(store,group);
    syncWebBudget(store,group,null);saveGroup(store,group);
  }
  store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'work-claim',?,0)")
    .run(`work:${groupId}:${runId}`, canonicalBytes({ groupId, workItemId: work.workItemId, runId, envelopeHash, sessionReservation: 1, attemptReservation: 0 }).toString("utf8"));
  const record = readWork(store, groupId, target.workItemId) as unknown as { status: string; currentRunId: string | null; pendingRunId: string | null; claimOrdinal: number; lineageRunIds?: string[] };
  delete (record as {fundingReleased?:boolean}).fundingReleased;
  delete (record as {reopenNote?:OperatorNote}).reopenNote;
  delete (record as {pendingOperatorNote?:unknown}).pendingOperatorNote;
  record.status = "running"; record.currentRunId = runId; record.pendingRunId = null; record.claimOrdinal = claimOrdinal;
  record.lineageRunIds = [...new Set([...(record.lineageRunIds ?? []), runId])].sort();
  saveWork(store, groupId, record as never);
  // Issue-fixes spec §5.2: a claim that creates a run.
  recordActivity(store, { groupId, taskId: work.taskId, runId, kind: "run-claimed", body: { claimOrdinal } });
  return run;
}

/**
 * A synchronously invalid first-attempt proof is proved not to have started: the run
 * settles `failed-before-provider` with zero provider calls and re-arms the task.
 */
export function settleProviderAttempt(deps: WebDispatchDeps, input: { runId: string; phase: Phase; firstAttemptProof: "invalid" }): { run: DispatchRun; providerCalls: number; wakeId: string | null } {
  const { store } = deps;
  return store.transaction(() => {
    const run = readDispatchRun(store, input.runId);
    const wakeIdFor = (ordinal: number) => run.continuationIntentId ? null : `scheduler-wake:${run.groupId}:no-start:${run.runId}:${ordinal}`;
    if (run.phase !== input.phase) throw new ControlError("start-state-conflict", "no-start-phase");
    if (run.state === "failed-before-provider" && run.failureCode === "request-bound-proof-invalid")
      return { run, providerCalls: 0, wakeId: wakeIdFor(run.providerAttemptOrdinal) };
    if (!["starting", "start-pending"].includes(run.state) || run.executionId !== null || run.highWater !== 0
      || store.db.prepare("SELECT seq FROM usage_events WHERE run_id=?").get(run.runId))
      throw new ControlError("start-state-conflict", "no-start-state");
    validateRetryGrantSource(store, run.groupId, readWork(store, run.groupId, run.workItemId));
    const ordinal = run.providerAttemptOrdinal + 1;
    run.providerAttemptOrdinal = ordinal;
    run.state = "failed-before-provider";
    run.failureCode = "request-bound-proof-invalid";
    run.unknown = { work: false, handoff: false };
    // `remaining` stays at the unspent grant: with no provider call the ledger invariant
    // `remaining == max(grant - cumulative, 0)` keeps the whole grant booked to the work item.
    saveDispatchRun(store, run);
    store.db.prepare("UPDATE runs SET active=0 WHERE id=?").run(run.runId);
    const work = readWork(store, run.groupId, run.workItemId) as unknown as { status: string };
    // `currentRunId` names the most recent run for the work item, not an active one,
    // so the failed run keeps it until a re-armed claim replaces it.
    if(hasTokenPolicy(store,run.groupId)){
      releaseCommitment(store, run.groupId, runGroupCommitment(run));
      Object.assign(work, { fundingReleased: true });
      freshCeilingReserve(store, run.groupId);
    }
    work.status = run.continuationIntentId ? "continuing" : "ready";
    saveWork(store, run.groupId, work as never);
    if (run.continuationIntentId) {
      // A registered continuation is retried only through `recovery-retry`, which re-arms
      // the same intent with a fresh claim ordinal.
      return { run, providerCalls: 0, wakeId: null };
    }
    const wakeId = wakeIdFor(ordinal)!;
    const startRevision = claimStartRevision(readWorkClaimEnvelope(store, run.groupId, run.runId).claimIdentity, run.groupId);
    store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,'no-start',?,0) ON CONFLICT(id) DO NOTHING")
      .run(wakeId, run.groupId, canonicalBytes({ groupId: run.groupId, runId: run.runId, phase: input.phase, providerAttemptOrdinal: ordinal, startRevision }).toString("utf8"));
    return { run, providerCalls: 0, wakeId };
  });
}

/** The start command revision a claim was made under, read back from its durable identity. */
function claimStartRevision(claimIdentity: string, groupId: string): number {
  const parts = claimIdentity.split(":");
  const revision = Number(parts[2]);
  if (parts.length !== 6 || parts[0] !== "task" || parts[1] !== groupId || !Number.isSafeInteger(revision) || revision <= 0) throw new ControlError("recovery-blocked");
  return revision;
}

export function readWorkClaimEnvelope(store: ControlStore, groupId: string, runId: string): DispatchEnvelopeV1 {
  const row = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='work-claim'").get(`work:${groupId}:${runId}`);
  if (!row) throw new ControlError("start-intent-missing");
  const { envelopeHash } = JSON.parse(String(row.body)) as { envelopeHash: string };
  return dispatchEnvelopeSchema.parse(JSON.parse(readCanonicalRecord(store, envelopeHash)));
}


/** N1 spec §5.1: the dispatch envelope the claim froze for this single-call run, whatever its purpose (DR4). */
export function readSingleCallClaimEnvelope(store: ControlStore, groupId: string, runId: string): DispatchEnvelopeV1 {
  const run = readDispatchRun(store, runId);
  if (run.phase !== "single-call") throw new ControlError("start-intent-missing");
  const claimRow = singleCallClaimRowOf(groupId, run.workItemId, runId);
  const row = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind=?").get(claimRow.id, claimRow.kind);
  if (!row) throw new ControlError("start-intent-missing");
  const { runId: claimed, envelopeHash } = JSON.parse(String(row.body)) as { runId: string; envelopeHash: string };
  if (claimed !== runId) throw new ControlError("start-intent-missing");
  return dispatchEnvelopeSchema.parse(JSON.parse(readCanonicalRecord(store, envelopeHash)));
}

/**
 * N1 spec §5.1: a run a single-call claim made, whatever its purpose -- its claim row (singleCallClaimRowOf) names this
 * very run. The purpose is not validated here, only the claim row: a `phase: "single-call"` run is listed exactly when a
 * `single-call:<group>:<item>:<run>` row of kind `single-call-claim` names it (one row per attempt, so every attempt of
 * a round or draft stays a single call -- final review finding 1). A listed run whose purpose is unknown is refused by
 * name in `advance` (DR3).
 */
export function isSingleCallRun(store: ControlStore, runId: string): boolean {
  const row = store.db.prepare("SELECT group_id,work_item_id,body FROM runs WHERE id=?").get(runId);
  if (!row) return false;
  const phase = (JSON.parse(String(row.body)) as { phase?: string }).phase;
  if (phase !== "single-call") return false;
  const claimRow = singleCallClaimRowOf(String(row.group_id), String(row.work_item_id), runId);
  const claim = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind=?").get(claimRow.id, claimRow.kind);
  return claim !== undefined && (JSON.parse(String(claim.body)) as { runId?: string }).runId === runId;
}

export type AttemptReservation =
  | { kind: "reserved"; providerAttemptOrdinal: number; envelope: DispatchEnvelopeV1 }
  | { kind: "suppressed"; requestId: string | null };

/**
 * The transaction body of `beginProviderAttempt`, for a caller that must reserve the attempt in the
 * same transaction as its own writes (execution driver step A1). It moves no amount: the read model
 * requires `remaining == max(grant - cumulative, 0)` on every run.
 */
export function reserveProviderAttemptInTransaction(store: ControlStore, runId: string, phase: Phase): AttemptReservation {
  const run = readDispatchRun(store, runId);
  if (phase === "work") {
    const latch = store.db.prepare("SELECT request_id FROM context_latches WHERE run_id=? AND generation=?").get(runId, run.generation);
    if (latch) return { kind: "suppressed", requestId: latch.request_id == null ? null : String(latch.request_id) };
    const held = store.db.prepare("SELECT id FROM handoff_requests WHERE run_id=? AND state IN ('latched','collecting') ORDER BY rowid")
      .get(runId);
    if (held) return { kind: "suppressed", requestId: String(held.id) };
  }
  run.providerAttemptOrdinal += 1;
  // Issue-fixes spec §5.2: the run started when its first provider attempt was reserved; later attempts keep that time.
  if (run.startedAt === undefined) run.startedAt = store.now();
  saveDispatchRun(store, run);
  recordActivity(store, { groupId: run.groupId, taskId: run.taskId, runId, kind: "run-started", body: { providerAttemptOrdinal: run.providerAttemptOrdinal } });
  return { kind: "reserved", providerAttemptOrdinal: run.providerAttemptOrdinal, envelope: phase === "single-call" ? readSingleCallClaimEnvelope(store, run.groupId, runId) : readWorkClaimEnvelope(store, run.groupId, runId) };
}

/**
 * Reserve exactly one provider attempt for one invocation. A run whose context
 * watermark is latched, or whose handoff stop is being collected, can no longer
 * reserve a work-phase attempt at all.
 */
export function beginProviderAttempt(deps: WebDispatchDeps, runId: string, phase: Phase): AttemptReservation {
  const { store, admissionGate } = deps;
  const release = admissionGate?.enter();
  try {
    return store.transaction(() => reserveProviderAttemptInTransaction(store, runId, phase));
  } finally { release?.(); }
}

function evidenceKind(schema: string): "proof-accepted" | "provider-start" | "no-start" | "adapter-terminal-observation" | "adapter-stop-proof" {  switch (schema) {
    case "orca-proof-accepted-v1": return "proof-accepted";
    case "orca-provider-start-v1": return "provider-start";
    case "orca-no-provider-start-v1": return "no-start";
    case "orca-adapter-terminal-observation-v1": return "adapter-terminal-observation";
    case "orca-adapter-stop-proof-v1": return "adapter-stop-proof";
    default: throw new ControlError("control-evidence-unavailable");
  }
}

type ProofRecord = ProofAcceptedRecordV1 | ProviderStartMarkerV1 | NoProviderStartProofV1;

/** Durably record one proof; a byte-identical repeat is idempotent and never re-charges. */
export function recordProofAck(deps: { store: ControlStore }, input: { runId: string; phase: Phase; providerAttemptOrdinal: number; record: ProofRecord }): { consumed: boolean } {
  const { store } = deps;
  const kind = evidenceKind(input.record.schema);
  const body = canonicalBytes(input.record).toString("utf8");
  return store.transaction(() => {
    const existing = store.db.prepare("SELECT body FROM attempt_evidence WHERE run_id=? AND generation=? AND phase=? AND provider_attempt_ordinal=? AND kind=?")
      .get(input.runId, input.record.generation, input.phase, input.providerAttemptOrdinal, kind);
    if (existing && String(existing.body) !== body) throw new ControlError("recovery-blocked");
    if (!existing) store.db.prepare("INSERT INTO attempt_evidence VALUES (?,?,?,?,?,?)").run(input.runId, input.record.generation, input.phase, input.providerAttemptOrdinal, kind, body);
    return { consumed: false };
  });
}

/**
 * Evaluate one attempt tuple against the durable evidence precedence. Contradictory
 * records leave the run unknown and globally dispatch-blocked; nothing is inferred.
 */
export function recoverAttempt(deps: { store: ControlStore }, tuple: AttemptTuple): { result: "unknown" | "started" | "no-start" | "start-unknown" } {
  const { store } = deps;
  const rows = store.db.prepare("SELECT kind FROM attempt_evidence WHERE run_id=? AND generation=? AND phase=? AND provider_attempt_ordinal=?")
    .all(tuple.runId, tuple.generation, tuple.phase, tuple.providerAttemptOrdinal);
  const kinds = new Set(rows.map((row) => String(row.kind)));
  const startMarker = kinds.has("provider-start");
  const noStart = kinds.has("no-start");
  if ((startMarker && noStart) || (!startMarker && !noStart && !kinds.has("proof-accepted"))) {
    if (!store.dispatchObligations.some(reason => reason.runId === tuple.runId && reason.reason === "attempt-evidence-unresolved")) {
      const groupId = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(tuple.runId)?.group_id;
      store.dispatchObligations = [...store.dispatchObligations, { groupId: typeof groupId === "string" ? groupId : null,
        runId: tuple.runId, reason: "attempt-evidence-unresolved" }];
    }
    return { result: "unknown" };
  }
  if (startMarker) return { result: "started" };
  if (noStart) return { result: "no-start" };
  return { result: "start-unknown" };
}

/**
 * `routeBeforeClaim` (quota failover spec §3 Route, session 3cfc2e73): asked before every start delivery, so the task it
 * would claim can leave a resting installation first (webService.ts); it never throws.
 */
export interface StartRouteAuthority { routeBeforeClaim?(groupId: string): Promise<void> }
export interface WebWakeDeps extends WebDispatchDeps { service: StartRouteAuthority }

/** Bind each durable wake kind to the control authority that can settle it. */
export function createWebWakeHandlers(deps: WebWakeDeps): WakeHandlers {
  const { store } = deps;
  // A `blocked` answer (a capability blocker, unknown usage, a spend cap) leaves the wake pending.
  const start: WakeHandler = async (wake) => {
    await deps.service.routeBeforeClaim?.(wake.groupId);
    return (await deliverScheduledStart(deps, wake.groupId)).kind !== "blocked";
  };
  return {
    start,
    "no-start": start,
    resume: start,
    // N1 DR14: a requirement's call is claimed here; a held (stopped) group keeps its wake pending.
    "requirement-call": async (wake) => claimRequirementCall({ store, admissionGate: deps.admissionGate }, wake.groupId),
  };
}

/** N1 DR17: a clarify or split run -- a single call stored as phase "single-call" that its claim row names. */
export function isRequirementCallRun(store: ControlStore, runId: string): boolean {
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  return row !== undefined && (JSON.parse(String(row.body)) as { phase?: string }).phase === "single-call" && isSingleCallRun(store, runId);
}

/**
 * Execution driver spec §4: a run the Web ledger claimed for work carries the `work:<group>:<run>`
 * claim row. Legacy runs carry a `start:<run>` row instead and are never this.
 */
export function isWebWorkRun(store: ControlStore, runId: string): boolean {
  const row = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
  if (!row) return false;
  return store.db.prepare("SELECT id FROM outbox WHERE id=? AND kind='work-claim'").get(`work:${String(row.group_id)}:${runId}`) !== undefined;
}

function needsTokenPolicy(allowance:FundedAllowance,work:object):boolean {
 return typeof (work as {allowancePredecessorRunId?:unknown}).allowancePredecessorRunId==="string"||allowance.authoredTokenCeiling===null||allowance.grant.work.tokens!==Math.max(0,allowance.authoredTokenCeiling-allowance.inheritedUsage.tokens);
}
