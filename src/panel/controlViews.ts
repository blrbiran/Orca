import { PROJECTED_ATTEMPTS } from "../control/runAttemptAccounting.js";
import { asPerson } from "../control/asPerson.js";
import { autoConfirmView } from "../control/autoConfirm.js";
import { acceptanceAnswers, acceptanceTestChangeAnswers, archivedPrerequisiteAnswers, deliveredAcceptanceAnswers, hasWorkFixable, leftToPerson, reviewAnswers, reviewRerunCommand } from "../control/groupProblemAnswers.js";
import {validSavedNoDispatch} from "../control/savedResultNoDispatch.js";
import { flowGroupOf, flowRoleSql } from "../flow/groups.js";
import {savedDispatchSchema,recoveryOfSchema,savedRecoverySchema,savedSourceSchema} from "../control/savedResultProtocol.js";
import { groupForecast, hasOptionalTaskPolicy, readFundedAllowance } from "../control/fundedAllowance.js";
import { groupTopUps, type TopUpRow } from "../control/workTopUp.js";
import { tokenPolicySchema, tokenRemainingStatus } from "../control/tokenPolicy.js";
import { budgetAmountSchema, operatorNoteSchema } from "../control/schema.js";
import { listFlagsInvolving } from "../control/flaggedDecisions.js";
import { readFinalRequiredCheck } from "../control/taskResultStore.js";
import { requiredCheckDisplay } from "../control/taskResultProtocol.js";
import { taskResultIdentitySchema } from "../control/taskResultProtocol.js";
import { readGroupSnapshot, type GroupReadSnapshot, type StoredJsonResult } from "./groupReadSnapshot.js";
import { planOrderTasks } from "../control/planOrder.js";
import { isTerminalRunState } from "../control/budget.js";
import { validateRetryGrantSource } from "../control/retryGrant.js";
import { memoized, parsedGroupBody, withReadScope } from "../control/readScope.js";
import { denySiblingClaims, derivedPhaseTimeoutMs, frozenAllocationShape, offPlanEntryOf, readConfirmedTaskExecution } from "../control/executionSnapshot.js";
import { frozenWorkAgent, resolveGroupSelections } from "../control/agentFreeze.js";
import { runAgentAgrees } from "../control/agentSwitch.js";
import { installationRests, type InstallationRest } from "../control/quotaRest.js";
import { INSTALLATION_CHANGED_NOTE, allowObservedPathsCommand, continueRestartsFresh, installationChangedBlock, isTerminallyFailedRun, MODEL_UNAVAILABLE_CAUSE, OUT_OF_BOUNDS_BLOCK, USAGE_PAUSE_FRESH_START, modelUnavailableCommand, recoveryRetryCommand, repairableCeilingBlock, requirementSetAgentCommand, resumableBlockedRun, retryAfterCommand } from "../control/driveRecord.js";
import { blockedOnRequirementAgent } from "../control/estimatorCompatibility.js";
import { descriptorProvenance, frozenSlotOf, resolveSelection, slotLayers } from "../control/agentSelection.js";
import { readAgentPreferences } from "../control/agentPreferences.js";
import { liveUsageSchema, peerCode, sessionCleanupSchema } from "../control/ccloopPort.js";
import { groupExecutionPending } from "../control/executionPending.js";
import { nextClaimableTask } from "../control/webDispatch.js";
import { CONTEXT_CONTINUATIONS_EXHAUSTED, contextLimitNote } from "../control/contextContinuation.js";
import { ceilingStopExits, groupCapAction, groupCapWait, personTaskRetry, type CeilingStopExits, type GroupCapWait } from "../control/usagePause.js";
import { dependencyReady } from "../control/dependencyReady.js";
import { readDebugMark } from "../control/debugGroup.js";
import { dirWorkspaceOf, groupRepoId, isDirGroup, readPlacement } from "../control/dirGroup.js";
import { isMultiGroup, multiDirOf } from "../control/multiGroup.js";
import { readMultiLanding } from "../control/multiLandingRecord.js";
import { escalationsOf } from "../control/systemDebug.js";
import { finishedGroup } from "../control/groupStatus.js";
import { criteriaJudgeSettlement, readSystemDebugMark } from "../control/systemDebugMark.js";
import { readerCanDecide, tipAcceptanceProblem } from "../control/testChangeApproval.js";
import { acceptanceOf, countLandedTasks, deliveredAcceptanceOf, deliveredAcceptanceProblem, fullSuiteWarning } from "../control/groupAcceptanceRecord.js";
import { landingWatchOf, watchHasNothingLeft } from "../control/landingWatchRecord.js";
import { allowancesOf } from "../control/groupAllowances.js";
import type { ExecutionPort } from "../control/executionPort.js";
import { z } from "zod";
import { isSingleCallPurpose, matchesSingleCallRecoveryRow, retiredEstimateIdentity, runRetryCommand, settleableSingleCallBlock, singleCallPurposeOf, singleCallRecoveryDecision, singleCallRecoveryHint, singleCallRetryAdvice, singleCallSettlementQuote, type SingleCallQuoteRun } from "../control/singleCall.js";
import { approximateCommandId } from "../control/softLoopSince.js";
import { hasValidUsageSettlement, runEvidenceMissing, settlementEvidence } from "../control/usageSettlement.js";
import { usageSettlementSchema, singleCallSettlementSchema, singleCallUsageLowerBoundSchema } from "../control/usageSettlementSchema.js";
import { workerLostFloor, settlementAcknowledgeFor, settlementAdmission, type SettleAcknowledge } from "../control/settleUnknownUsage.js";
import { resolveEvidence } from "../control/archive.js";
import { canonicalBytes, sha256Canonical } from "../control/canonicalJson.js";
import { dimensions } from "../control/commands.js";
import { driveRecordSchema, terminalClosureSchema, type DriveMemory, type DriveRecord } from "../control/driveRecord.js";
import type { RunMemoryView } from "../memory/memoryState.js";
import { terminalClosureEvidenceMissing, validTerminalClosure } from "../control/terminalRunClosure.js";
import { ControlError, nonDurableControlErrorClassifications } from "../control/errors.js";
import { groupStopState, unresolvedStopRetryable } from "../control/stopIntent.js";
import { unrecoverableStopReason } from "../control/handoffRequest.js";
import { readProjectionChanges, readProjectionState } from "../control/projectionJournal.js";
import { effectiveTaskLabels, readTaskLabelState } from "../control/labels.js";
import { choosePlanByLabels, loopPlanDefinition } from "../control/loopPlans.js";
import { recipeExpandsTo } from "../control/loopRecipeCheck.js";
import { operatorAcceptanceOf } from "../control/acceptAttempt.js";
import { effectivePlanTaskOf, readArchivedPlan, readBudgetProposal, readWork, type BudgetProposalRecord } from "../control/queries.js";
import { readCanonicalRecord } from "../control/snapshot.js";
import { sameProfileHash } from "../control/profiles.js";
import { compareIdeaCodeShapes } from "../control/ideaCodeShapes.js";
import { fullSuiteCommand } from "../control/fullSuite.js";
import { clarifyLimits, hasRequirementBlock, latestDraft, latestRound, readDrafts, readRequirementGroup, readRounds, refuseClarifying, requirementBlockSchema } from "../control/requirementRecords.js";
import { QUOTA_PROBE_MAX_OUTPUT_TOKENS, probeVerdictSchema, quotaProbeIdentitySchema } from "../control/quotaProbeCall.js";
import { isGroupCallPurpose, isGroupCallWorkItem, readGroupCallContract } from "../control/groupSingleCall.js";
import { reviewNote, reviewOf, reviewProblem, terminalExhaustedReviewFix } from "../control/requirementReviewRecord.js";
import { AGENT_QUOTA_REASON, CLARIFY_CAPS, QUOTA_CAUSE, type CallRecord, type RoundBody } from "../control/requirementSchemas.js";
import { renderRequirementDocument } from "../control/requirementDocument.js";
import { activeChain, chainRounds } from "../control/clarifyChain.js";
import { effectivePlanTask } from "../control/taskAmendments.js";
import type { ControlStore } from "../control/store.js";
import { agentSelectionSchema, amountSchema, artifactSchema, canonicalTimestampSchema, grantSchema, idSchema, runProgressSchema, safeInteger, transcriptListingSchema, type RunProgress } from "../control/schema.js";
import { taskContractSchema } from "../scheduler/planFile.js";
import { exportReasonOf } from "../control/requirementExport.js";
import { readSpendCapBlock } from "../control/spendCaps.js";
import { latestGroupActivityAt, readGroupActivity, readRunActivity, readLatestRunActivityByGroup } from "../control/activity.js";
import { readOffPlanWritesByRun, type OffPlanWriteBody } from "../control/offPlanWrites.js";
import { readRunDiagnosis, savedFormatFailureEvidence } from "./runDiagnosis.js";
import { attemptReviewOf, type AttemptReview } from "./attemptReview.js";
import { integrationChosen, readGroupIntegration } from "../control/integrationScheme.js";
import { workingTreeWaitingFor } from "../control/workingTreeDelivery.js";
import { historyAcceptanceRecordSchema, historySatisfied } from "../control/historyAcceptance.js";
import { readSchedule } from "../control/schedules/store.js";
import { archivedMarkOf, isGroupArchived, terminalKindOf, type TerminalKind } from "../control/archivedMark.js";
import { storedGroupStateSchema, taskHistoryCardSchema, type TaskHistoryCard } from "../contracts/taskHistoryProtocol.js";
import { terminalCountKey } from "../control/terminalCounts.js";
import { indexedOpenMembershipIds, membershipIds, openMembershipKind, openMembershipMarkSql, type MembershipRead } from "../control/groupMembershipProjection.js";
import { workItemCategory, type WorkItemCategory } from "../control/workItemCategory.js";
import { workBranchRef } from "../control/workspace.js";
import { orchestrationSummary } from "../control/orchestration.js";
import { liveNotesOf } from "../control/liveNotes.js";
import { readHandoffRecords, readStoredHandoff, type TaskHandoffRecord } from "../control/taskHandoffs.js";
import type { LiveNoteViewV1, SingleCallRecoveryQuoteV1, TaskHandoffViewV1 } from "../control/webProtocol.js";
import { expectationModelApplies, groupTaskExpectations, hardCapOf, previewCostReference, storedExpectationBase } from "../control/expectationModel.js";
import { costReferenceOf, repoTaskHistory, type CostReference } from "../control/estimateHistory.js";
import { NO_USE, type GroupForecast, type TaskUse } from "../control/costForecast.js";
import { boundingCeilingOf, groupHeadroom, liveCeilingRecordSchema } from "../control/liveCeiling.js";
import { abandonRequestSchema, abandonSettlementSchema } from "../control/abandonRun.js";
import { allTasksDone, prerequisiteDoneFrom, prerequisitesOf, waitingPrerequisites } from "../control/groupEdges.js";
import { overlapSerialized, parallelCandidates } from "../control/splitParallel.js";
import { goalPathsOutsideTargets, impliedPathsOutsideTargets, requirementUnitProblems, runtimeDataPaths } from "../control/splitImpliedPaths.js";
import { deliveryProblems } from "../control/requirementDelivery.js";
import { deliveryOrderInForce, feedbackAfterRedraft } from "../control/requirementSplit.js";
import { explainSplitReason } from "../shared/splitReasonMeaning.js";
import { requirementDraftHash } from "../control/requirementDraftHash.js";
import { runUsageDetail } from "../control/usageQuery.js";
import { usageBookedAt, usageBreakdownOf } from "../control/runUsageView.js";
import {
  agentSelectionPreviewSchema,
  allocationViewSchema,
  capabilityViewSchema,
  controlSummarySchema,
  controlPlanSchema,
  evidenceManifestSchema,
  executionSnapshotSchema,
  compareText,
  groupSummarySchema,
  groupViewSchema,
  recoveryViewSchema,
  requirementViewSchema,
  runActivitySchema,
  runViewSchema,
  selectionProvenanceSchema,
  type AgentSelectionPreviewV1,
  type AllocationViewV1,
  type CheckpointViewV1,
  type ControlSummaryV1,
  type EvidenceManifestV1,
  type ExecutionSnapshotV1,
  type GroupSummaryV1,
  type GroupViewV1,
  type HandoffRequestViewV1,
  type RecoveryViewV1,
  type RequirementSummaryV1,
  type RequirementViewV1,
  type RunActivityV1,
  type RunViewV1,
  type WorkItemProgressV1,
  type WorkItemViewV1,
} from "../control/webProtocol.js";

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const groupStateSchema = storedGroupStateSchema;
const workStatusSchema = z.enum(["draft", "ready", "running", "done", "blocked", "starting", "start-unknown", "active", "held", "continuing", "completed"]);
const groupBodySchema = z.object({
  groupId: idSchema,
  graphVersion: safeInteger.positive(),
  status: groupStateSchema,
  stopped: z.boolean(),
  // N1 spec §4.1: a clarifying group has no plan yet.
  planHash: hashSchema.optional(),
  ledger: z.object({
    groupLimit: budgetAmountSchema,
    used: amountSchema,
    committedRemaining: amountSchema,
    explicitUnallocatedReserve: budgetAmountSchema,
    budgetDeficit: amountSchema,
    usageUnknown: z.boolean(),
  }).strict(),
}).passthrough();

const workBodySchema = z.object({
  workItemId: idSchema,
  taskId: idSchema.nullable(),
  kind: z.string().min(1),
  dependsOn: z.array(idSchema),
  contract: z.unknown(),
  // Agent selection spec §6.2 / §12 I3: null on a draft; confirmation freezes ccloop's.
  configHash: hashSchema.nullable(),
  tokenPolicy:tokenPolicySchema.optional(),
  grant: grantSchema,
  targetVersion: safeInteger.positive(),
  status: workStatusSchema,
  originalContractHash: hashSchema,
  derivedContractHash: hashSchema.nullable(),
  retryGrantSourceRunId: idSchema.optional(),
  currentRunId: idSchema.nullable().optional(),
  pendingRunId: idSchema.nullable().optional(),
  lineageRunIds: z.array(idSchema).optional(),
  // Loop plans spec §5.1: a loop task's amendment and version; absent until its first set-task-loop.
  amendmentHash: hashSchema.nullable().optional(),
  loopVersion: safeInteger.optional(),
  // H12: set by the first set-task-loop that changed the task's contract, never cleared (webService.ts setTaskLoop).
  planChanged: z.literal(true).optional(),
  // Off-plan writes W4 (#346): the siblings `retry-task --after` appended to dependsOn beyond the archived plan's edges.
  afterDependsOn: z.array(idSchema).optional(),
}).passthrough();

const stopBodySchema = z.object({
  mode: z.enum(["pause", "shutdown", "handoff"]),
  state: z.enum(["paused", "handoff-pending", "handoff-partial", "handoff-unresolved", "handoff-complete"]),
  frozenRunIds: z.array(idSchema),
  acceptedAt: canonicalTimestampSchema.nullable(),
  deadlineAt: canonicalTimestampSchema.nullable(),
}).strict();

const blockerBodySchema = z.object({ evidenceIds: z.array(idSchema) }).strict();
const handoffBodySchema = z.object({
  requestId: idSchema,
  runId: idSchema,
  state: z.enum(["request-pending", "latched", "collecting", "settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed", "outcome-unknown"]),
  deadlineAt: canonicalTimestampSchema,
  phaseAttemptOrdinal: safeInteger.positive(),
  failureCode: z.string().min(1).nullable(),
  evidenceIds: z.array(idSchema),
}).strict();

const derivedContractRecordSchema = z.object({
  schema: z.literal("orca-derived-contract-record-v1"),
  originalContractHash: hashSchema,
  proposalVersion: safeInteger.positive(),
  confirmedGrant: grantSchema,
  derivationVersion: z.literal("orca-derived-contract-v1"),
  contractCanonicalJson: z.string().min(1),
}).strict();

const executionProfileAuthoritySchema = z.object({
  workKind: z.enum(["budget-estimate", "task", "handoff", "goal-review"]),
  profileId: idSchema,
  profileHash: hashSchema,
}).strict();

const persistedRunSchema = z.object({
  savedDispatch:savedDispatchSchema.optional(),savedNoDispatch:artifactSchema.optional(),savedNoDispatchConsumedBy:idSchema.optional(),savedOrdinaryRetryCommandId:idSchema.optional(),
  mode:z.literal("verify-saved-result").optional(),recoveryOf:recoveryOfSchema.optional(),savedRecovery:savedRecoverySchema.optional(),savedSource:savedSourceSchema.optional(),savedSourceUnavailable:z.string().min(1).max(256).optional(),savedSettlement:artifactSchema.optional(),savedInterruption:artifactSchema.optional(),
  groupId: idSchema,
  workItemId: idSchema,
  taskId: idSchema.nullable(),
  // Tester #282: a group single call (requirement review, goal judge) stored before the fix has no estimateId; read it as null.
  estimateId: idSchema.nullable().default(null),
  runId: idSchema,
  generation: safeInteger.positive(),
  graphVersion: safeInteger.positive(),
  targetVersion: safeInteger.positive(),
  commandId: idSchema,
  configHash: hashSchema,
  // Agent selection spec I1: a work run carries its work item's frozen selection (plan T11), an estimate run its
  // estimate's frozen estimator slot (plan T10) -- selection, provenance, timeouts and the capabilities it runs under.
  agent: agentSelectionSchema,
  agentProvenance: selectionProvenanceSchema,
  timeoutMs: safeInteger.positive(),
  killGraceMs: safeInteger,
  agentCapabilities: capabilityViewSchema,
  tokenPolicy:tokenPolicySchema.optional(),
  grant: grantSchema,
  ownerToken: idSchema,
  executionProfile: executionProfileAuthoritySchema,
  handoffProfile: executionProfileAuthoritySchema.nullable(),
  executionId: z.string().min(1).nullable(),
  state: z.enum([
    "claimed", "starting", "accepted", "unknown", "settled",
    "attempt-unknown", "attempt-proof-invalid", "failed-before-provider",
    // Issue fixes spec §4.2(2): a run ccloop ended failed, settled by retry-task (inactive, its task back to ready).
    "settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed",
    "start-pending", "collected", "landed", "reconciling", "blocked",
  ]),
  checkpointId: idSchema.nullable(),
  recoverable: z.boolean(),
  remaining: grantSchema,
  cumulative: z.object({work:amountSchema,handoff:amountSchema}).strict(),
  unknown: z.object({ work: z.boolean(), handoff: z.boolean() }).strict(),
  highWater: safeInteger,
  breaches: z.array(safeInteger.positive()),
  handoffWorkItemId: idSchema.nullable(),
  predecessorRunId: idSchema.optional(),
  phase: z.enum(["estimate", "work", "handoff", "single-call"]),
  // N1 DR1: a `single-call` run names its purpose, and the overview its prompt was built from once A2 stored it.
  purpose: z.enum(["clarify", "split", "quota-probe", "no-change-judge", "requirement-review"]).optional(),
  overview: z.object({ hash: hashSchema, commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/) }).strict().nullable().optional(),
  // Tester #282: the identities of the two follow-up G group calls (requirementReview.ts, noChangeJudge.ts), as written.
  // #337 §4.2 (§15 D3): a multi-directory group's call also names each member's tip.
  requirementReview: z.object({ roundNo: safeInteger.positive(), tip: z.string().min(1), tips: z.record(z.string(), z.string().min(1)).optional() }).strict().optional(),
  noChangeJudge: z.object({ taskId: idSchema, workRunId: idSchema }).strict().optional(),
  // ...and the verdict the goal judge's completion writes on its own run (noChangeJudge.ts completeInTransaction).
  judgeVerdict: z.object({ verdict: z.string().min(1), finding: z.string().nullable(), failure: z.string().nullable() }).strict().optional(),
  // Tester #348: a quota probe's identity (claimQuotaProbeInTransaction) and the verdict its completion or block writes
  // (quotaProbeCall.ts verdictFields), as written.
  quotaProbe: quotaProbeIdentitySchema.optional(),
  probeVerdict: probeVerdictSchema.optional(),
  claimOrdinal: safeInteger.positive().nullable(),
  // Quota failover spec 2026-11-03 §8: the task's switch count at this claim (agentSwitch.ts).
  agentEpoch: safeInteger.positive().optional(),
  continuationIntentId: idSchema.nullable().optional(),
  providerAttemptOrdinal: safeInteger,
  failureCode: z.string().min(1).nullable(),
  // Labels and progress spec §2.6 (§8 R1): ccloop's latest progress; a run written before it existed has no key and
  // reads as null. Never back-filled.
  progress: runProgressSchema.nullable().optional(),
  // Issue-fixes spec §5.2: wall-clock run times (ms); a run written before schema 9 has neither. Never back-filled.
  startedAt: safeInteger.optional(),
  endedAt: safeInteger.optional(),
  usageSettlement: usageSettlementSchema.optional(),
  // Spec 2026-10-27 single-call unknown usage §9 R4: a single call's lower bound (ccloop's record) and its settlement marker.
  singleCallUsageLowerBound: singleCallUsageLowerBoundSchema.optional(),
  // Tester round 3 spec §3: a loop run's floor, from collect. For display, like the single call's.
  usageLowerBound: singleCallUsageLowerBoundSchema.optional(),
  singleCallSettlement: singleCallSettlementSchema.optional(),
  // Spec 2026-11-03 soft-mode approximate usage §2: the floor booked for a run whose usage was not reported (approximateUsage.ts).
  usageApproximate: z.object({ floorTokens: safeInteger.nullable(), reason: z.string().min(1), at: safeInteger }).strict().optional(),
  drive: driveRecordSchema.optional(),
  // Terminal run closure #169: present once the failed run's unused reservation was released; absent on a live block.
  terminalClosure: terminalClosureSchema.optional(),
  // Live transcript spec §12.3 / plan D1: the last listing collect answered, kept beside the run.
  transcripts: transcriptListingSchema.optional(),
  // Codex's current call observation is provisional; it is never a booked usage event.
  liveUsage: liveUsageSchema.optional(),
  // Tester #349: the run's Codex sessions ccloop could not delete (executionDriver.ts keeps the latest collect's list).
  sessionCleanup: sessionCleanupSchema.optional(),
  // Tester follow-up G spec §2.1: a task run's live token ceiling (liveCeiling.ts), and the stop ccloop reported at it.
  liveCeiling: liveCeilingRecordSchema.optional(),
  liveCeilingStop: z.object({ revision: safeInteger.positive(), tokens: safeInteger, cause: z.enum(["group", "pause-line", "task-cap"]), observedTokens: safeInteger, phase: z.enum(["plan", "execute", "verify"]), at: z.enum(["mid-call", "boundary"]) }).strict().optional(),
  // #478: a ceiling stop whose checkpoint carries ccloop's continuation -- the phase it resumes at and whether the resumed
  // run continues its attempt (executionDriver.ts settleCeilingStop); and, on that continuation, the run whose attempt it
  // resumed (webDispatch.ts createStartingRun), so the lineage counts that attempt once (fundedAllowance.ts resumedAttempts).
  ceilingContinuation: z.object({ nextPhase: z.enum(["plan", "execute", "verify"]), resumesAttempt: z.boolean() }).strict().optional(),
  resumesAttemptOf: idSchema.optional(),
  attemptAccounting: z.literal(PROJECTED_ATTEMPTS).optional(),
  // Reviewed acceptance (spec 2026-11-11 §7, #227): an owner's accept-attempt intent and its outcome (acceptAttempt.ts
  // OperatorAcceptance). The fields the view shows are checked; the driver's own bookkeeping passes through untouched.
  // Tester #294 (follow-up J): the operator's note a claim copies onto the run (webDispatch.ts createStartingRun: a
  // continuation's, a reopen's, a usage-pause decision's), which A2 delivers in the start envelope (executionDriver.ts).
  operatorNote: operatorNoteSchema.optional(),
  operatorAcceptance: z.object({
    state: z.enum(["pending", "landed", "refused"]), note: z.string(), principal: z.string().min(1), at: safeInteger,
    reason: z.string().nullable(), landedCommit: z.string().nullable(),
  }).passthrough().optional(),
  // Spec 2026-11-16: the marker that an owner's acceptance admitted a completed-but-unsettled run.
  operatorSettlement: z.union([
    z.object({ kind: z.literal("completed-attempt"), outcome: z.string().min(1), at: safeInteger, principal: z.string().min(1) }).passthrough(),
    // Stuck-runs spec 2026-11-17 S2: a person abandoned the run; it settled failed when it stopped (abandonRun.ts).
    abandonSettlementSchema,
  ]).optional(),
  // Stuck-runs spec S2: a person's request to end this attempt now (abandonRun.ts), kept on the run once made.
  abandon: abandonRequestSchema.optional(),
}).strict();

/**
 * Tester #348: why a stored run body does not decode under the strict run read schema -- zod's first issue -- or null when
 * it does. The one decode every group read of a run goes through (runDecode below), and the guard test's check.
 */
export function persistedRunProblem(body: unknown): string | null {
  const parsed = persistedRunSchema.safeParse(body);
  return parsed.success ? null : parsed.error.issues[0]?.message ?? "invalid";
}

type PersistedRun = z.infer<typeof persistedRunSchema>;
export type UnreadableRun = { runId: string; workItemId: string; taskId: string | null; reason: string };

/**
 * Tester #348 containment: one run of the group, decoded for a group read. A body that is not JSON or that the strict
 * schema refuses is `unreadable` with the detail every read used to refuse the whole group with; the run's own task
 * names it and the group's other tasks read as before. A run id with no row is still an integrity refusal.
 */
function parsedRun(body: unknown) {
  let parsed = persistedRunSchema.safeParse(body);
  // A malformed optional observation does not invalidate a single call's identity or its other accounting facts (#822).
  if (!parsed.success && parsed.error.issues.some(issue => issue.path[0] === "singleCallUsageLowerBound")
    && typeof body === "object" && body !== null && "phase" in body && body.phase === "single-call" && "singleCallUsageLowerBound" in body) {
    const { singleCallUsageLowerBound: _ignored, ...projection } = body;
    parsed = persistedRunSchema.safeParse(projection);
  }
  return parsed;
}

function runDecode(snapshot: GroupReadSnapshot, runId: string): { run: PersistedRun } | { unreadable: string } {
  const result = snapshot.decodeRun(runId);
  if (result === undefined) return blocked(`run-invalid:${runId}`);
  if (!result.ok) return { unreadable: `run-invalid:${runId}` };
  const parsed = parsedRun(result.value);
  return parsed.success ? { run: parsed.data } : { unreadable: `run-invalid:${runId}:${parsed.error.issues[0]?.message ?? "invalid"}` };
}

function requireRunProjection(snapshot: GroupReadSnapshot, runId: string): PersistedRun {
  const result = snapshot.decodeRun(runId);
  if (result === undefined || !result.ok) return blocked(`run-invalid:${runId}`);
  const parsed = parsedRun(result.value);
  return parsed.success ? parsed.data : blocked(`run-invalid:${runId}:${parsed.error.issues[0]?.message ?? "invalid"}`);
}

/** One unreadable run: the work item it is on, its task when that item is one, and why. */
function unreadableRunOf(snapshot: GroupReadSnapshot, row: GroupReadSnapshot["runsByRowid"][number], reason: string): UnreadableRun {
  const workItemId = String(row.work_item_id);
  return { runId: String(row.id), workItemId, taskId: snapshot.workById.has(workItemId) ? workItemId : null, reason };
}

/**
 * `group brief` (controlApi.ts): the group's runs whose body does not decode, in id order, from the same snapshot decode
 * as the group view. Read-degrade spec 2026-12-19: the brief is the polled read and does not run every run's view checks;
 * a run that decodes but fails them is named by the group view, the task view and its run entry (runViews).
 */
export function readUnreadableRuns(store: ControlStore, groupId: string): UnreadableRun[] {
  const snapshot = readGroupSnapshot(store, groupId);
  return snapshot.runsByRowid.flatMap((row) => {
    const decoded = runDecode(snapshot, String(row.id));
    return "unreadable" in decoded ? [unreadableRunOf(snapshot, row, decoded.unreadable)] : [];
  }).sort((left, right) => compareText(left.runId, right.runId));
}

function blocked(detail: string): never {
  throw new ControlError("recovery-blocked", detail);
}

function parseJson(value: unknown, detail: string): unknown {
  try { return JSON.parse(String(value)); }
  catch { return blocked(detail); }
}

function parseStored<T>(schema: z.ZodType<T>, value: unknown, detail: string): T {
  const parsed = schema.safeParse(parseJson(value, detail));
  if (!parsed.success) return blocked(`${detail}:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

function decodedValue(result: StoredJsonResult | undefined): unknown {
  if (result === undefined) return undefined;
  if (!result.ok) throw result.error;
  return result.value;
}

/**
 * Off-plan writes W4 (#346, Task 6 fix round 1): the sibling a blocked run stopped on a parallel claim is retried after (the
 * first the driver stored), or null -- none stored, or that sibling already waits on this task, so `--after` would be
 * refused after-cycle. Read from the summary's own snapshot (no extra body scan).
 * Final fix wave (Important 1): only ccloop's stop (`blocked_waiting_human`) is retried so. Orca's own harvest bound blocks
 * with outcome `succeeded`, which retry-task refused (`task-not-retryable`) and the orca-auto pass never reads.
 * D5 (salvage narrow fix), review I5: retry-task now retries that run (isBoundStoppedRun), so a person is offered the same
 * `--after` the recovery list names (terminalRunRows); the orca-auto pass still reads ccloop's stop only.
 */
function retryAfterSibling(snapshot: GroupReadSnapshot, taskId: string, run: { state?: unknown; drive?: { outcome?: unknown; blockedAt?: unknown; blockedReason?: unknown; parallelClaim?: { siblingIds?: unknown } } } | null | undefined): string | null {
  const ids = run?.drive?.parallelClaim?.siblingIds;
  if (run?.state !== "blocked" || (run.drive?.outcome !== "blocked_waiting_human" && !boundStoppedBlock(run.drive)) || !Array.isArray(ids) || typeof ids[0] !== "string") return null;
  try {
    return siblingWaitsOn(decodedValue(snapshot.decodeWork(ids[0])), taskId) ? null : ids[0];
  } catch { return null; }
}

/** A blocked run's drive record as Orca's own harvest bound left it at C (driveRecord.ts isBoundStoppedRun, the blocked half). */
function boundStoppedBlock(drive: { outcome?: unknown; blockedAt?: unknown; blockedReason?: unknown } | undefined): boolean {
  return drive?.blockedAt === "C" && drive.outcome === "succeeded" && typeof drive.blockedReason === "string" && drive.blockedReason.startsWith(OUT_OF_BOUNDS_BLOCK);
}

/** Fix round 1 (minor 4): a sibling that already waits on the task would close a cycle (`--after` refused after-cycle). */
function siblingWaitsOn(sibling: unknown, taskId: string): boolean {
  const dependsOn = (sibling as { dependsOn?: unknown } | null | undefined)?.dependsOn;
  return Array.isArray(dependsOn) && dependsOn.includes(taskId);
}

function parseSnapshot<S extends z.ZodTypeAny>(schema: S, result: StoredJsonResult | undefined, detail: string): z.output<S> {
  if (result === undefined || !result.ok) return blocked(detail);
  const parsed = schema.safeParse(result.value);
  if (!parsed.success) return blocked(`${detail}:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText);
}

function groupBody(store: ControlStore, groupId: string): z.infer<typeof groupBodySchema> {
  // One request reads the same group body from the summary, the overview and the versions read; memoize the decoded
  // and validated body for the request so the row is read and parsed once. A refusal throws, so it is never cached.
  return memoized(store, "groups", groupId, () => {
    const raw = memoized(store, "groupBodies", groupId, () => {
      const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
      if (!row) throw new ControlError("group-not-found");
      return String(row.body);
    });
    // One parse per group per read, shared with the authority reader (#644 S4): the same bytes, two schemas.
    const decoded = parsedGroupBody(store, groupId, () => parseJson(raw, "group-body-invalid"));
    const parsed = groupBodySchema.safeParse(decoded);
    if (!parsed.success) return blocked(`group-body-invalid:${parsed.error.issues[0]?.message ?? "invalid"}`);
    const body = parsed.data;
    if (body.groupId !== groupId) return blocked("group-identity");
    return body;
  });
}

type RecoveryBlockerRow = Readonly<Record<string,unknown>>;
type RecoveryBlockerFact<Owner> = {scope:"global"|"group"|"run"; groupId:Owner; runId:string|null; code:string; evidenceIds:string[]};
/** Owned readers keep their run-owner check; global ownerless rows validate identity without inferring ownership. */
export function decodeRecoveryBlockerRow(row: RecoveryBlockerRow, mode?: "owned"): RecoveryBlockerFact<string>;
export function decodeRecoveryBlockerRow(row: RecoveryBlockerRow, mode: "ownerless-global"): RecoveryBlockerFact<null>;
export function decodeRecoveryBlockerRow(row: RecoveryBlockerRow, mode: "owned"|"ownerless-global" = "owned"): RecoveryBlockerFact<string|null> {
  const scope = String(row.scope);
  const owner = row.group_id === null ? "" : String(row.group_id);
  const runId = row.run_id === null ? null : String(row.run_id);
  const code = String(row.code);
  const bodyJson = String(row.body);
  const body = parseStored(blockerBodySchema, bodyJson, "recovery-blocker-invalid");
  if (!["global", "group", "run"].includes(scope) || (mode === "owned" ? !idSchema.safeParse(owner).success : scope !== "global" || row.group_id !== null)
    || (runId !== null && !idSchema.safeParse(runId).success) || code.length === 0
    || canonicalBytes(body).toString("utf8") !== bodyJson
    || sortedUnique(body.evidenceIds).join("\0") !== body.evidenceIds.join("\0")
    || (scope === "run" && runId === null) || (scope === "group" && runId !== null)) return blocked("recovery-blocker-identity");
  return {scope:scope as "global"|"group"|"run", groupId: mode === "owned" ? owner : null, runId, code, evidenceIds:sortedUnique(body.evidenceIds)};
}

function ownedRecoveryBlocker(store: ControlStore, row: RecoveryBlockerRow, snapshot?: GroupReadSnapshot): RecoveryBlockerFact<string> {
  const decoded = decodeRecoveryBlockerRow(row);
  if (decoded.runId !== null) {
    const run = snapshot === undefined ? store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(decoded.runId) : snapshot.runById.get(decoded.runId);
    if (!run || String(run.group_id) !== decoded.groupId) return blocked("recovery-blocker-run-owner");
  }
  return decoded;
}

function blockerRows(store: ControlStore, groupId?: string, snapshot?: GroupReadSnapshot): Array<RecoveryBlockerFact<string>> {
  const rows = groupId === undefined
    ? store.db.prepare("SELECT group_id,run_id,scope,code,body FROM recovery_blockers").all()
    : store.db.prepare("SELECT group_id,run_id,scope,code,body FROM recovery_blockers WHERE group_id=?").all(groupId);
  return rows.map(row => ownedRecoveryBlocker(store, row, snapshot))
    .sort((left, right) => compareText(`${left.scope}\0${left.groupId}\0${left.runId ?? ""}\0${left.code}`, `${right.scope}\0${right.groupId}\0${right.runId ?? ""}\0${right.code}`));
}

/** Count only known blockers; archive suppression requires the same readable summary that V1 would have built. */
export function readCurrentWorkBlockers(store: ControlStore, groupIds: readonly string[]): { blockers: number; blockersIncomplete: boolean } {
  const current = new Set(groupIds);
  const archived = new Map<string, boolean>();
  let blockers = 0, blockersIncomplete = false;
  try {
    for (const row of store.db.prepare("SELECT group_id,run_id,scope,code,body FROM recovery_blockers").iterate()) {
      let owner: string | null;
      try {
        if (row.group_id === null) {
          const global = decodeRecoveryBlockerRow(row, "ownerless-global");
          if (global.runId !== null) blocked("recovery-blocker-run-owner");
          owner = null;
        } else owner = ownedRecoveryBlocker(store, row).groupId;
      } catch { blockersIncomplete = true; continue; }
      if (owner !== null && !current.has(owner)) {
        if (!archived.has(owner)) {
          let exclude = false;
          try {
            const candidate = store.db.prepare(`SELECT ${openMembershipMarkSql} AS mark FROM main.groups g WHERE g.id=? AND ${flowRoleSql("g")} IS NULL`).get(owner);
            if (candidate !== undefined && openMembershipKind(candidate.mark, () => groupBody(store, owner)) !== "open") {
              exclude = readGroupSummary(store, owner).archived === true;
            }
          } catch { blockersIncomplete = true; }
          archived.set(owner, exclude);
        }
        if (archived.get(owner)) continue;
      }
      blockers++;
    }
  } catch { blockersIncomplete = true; }
  return { blockers, blockersIncomplete };
}

function stopView(store: ControlStore, groupId: string, legacyStopped: boolean, snapshot?: GroupReadSnapshot): GroupViewV1["stop"] {
  const row = store.db.prepare("SELECT mode,revision,body FROM stop_intents WHERE group_id=?").get(groupId);
  if (!row) {
    if (legacyStopped) return blocked("stop-intent-missing");
    return null;
  }
  if (!legacyStopped) return blocked("stop-intent-without-stop");
  const body = String(row.body);
  const stop = parseStored(stopBodySchema, body, "stop-intent-invalid");
  const groupRevision = Number(store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision);
  if (canonicalBytes(stop).toString("utf8") !== body
    || String(row.mode) !== stop.mode
    || !Number.isSafeInteger(Number(row.revision)) || Number(row.revision) <= 0 || Number(row.revision) > groupRevision
    || sortedUnique(stop.frozenRunIds).join("\0") !== stop.frozenRunIds.join("\0")) {
    return blocked("stop-intent-identity");
  }
  if (stop.mode === "pause") {
    if (stop.state !== "paused" || stop.acceptedAt !== null || stop.deadlineAt !== null) return blocked("stop-intent-pause");
  } else if (stop.state === "paused" || stop.acceptedAt === null || stop.deadlineAt === null) {
    return blocked("stop-intent-deadline");
  }
  for (const runId of stop.frozenRunIds) {
    const run = snapshot === undefined ? store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId) : snapshot.runById.get(runId);
    if (!run || String(run.group_id) !== groupId) return blocked("stop-intent-frozen-run");
  }
  return stop;
}

/**
 * Issue-fixes spec §6.1: one work item's category -- its stored status, whether its current run (currentRunId) is stored
 * `blocked`, and whether every dependency's stored status is `done`. The group view and the summary counts both call it.
 */
function categoryOf(snapshot: GroupReadSnapshot, work: { status?: unknown; currentRunId?: unknown; dependsOn?: unknown }): WorkItemCategory {
  const run = typeof work.currentRunId === "string" ? decodedValue(snapshot.decodeRun(work.currentRunId)) : undefined;
  const currentRunBlocked = run !== undefined && (run as { state?: unknown }).state === "blocked";
  const dependenciesDone = (Array.isArray(work.dependsOn) ? work.dependsOn : []).every((id) => {
    const work = decodedValue(snapshot.decodeWork(String(id)));
    return work !== undefined && (work as { status?: unknown }).status === "done";
  });
  return workItemCategory({ status: String(work.status), currentRunBlocked, dependenciesDone });
}

function completedTask(work: { status?: unknown } | null | undefined): boolean {
  return work?.status === "done" || work?.status === "completed";
}

const completionOf = (done: number, total: number, verdictGroup: boolean) => ({ done: verdictGroup ? total : done, total });

/**
 * Labels and progress spec §4.1 (§8 R14): `done` is the plan tasks whose work item the view shows as `completed` (stored
 * `done`, or already `completed`); `total` is the archived plan's task count, never the work_items rows (a handoff has
 * one too). Issue-fixes spec §6.2: the same loop counts each task under its §6.1 category. Lenient on purpose (plan
 * finding F5): a work item this cannot read counts as not done and is in no category, and the group view's workViews
 * names it exactly as before; a summary list must not go dark over one bad row.
 */
function taskCompletion(snapshot: GroupReadSnapshot, plan: ReturnType<typeof readArchivedPlan>["plan"]): {
  completion: { done: number; total: number }; counts: Record<WorkItemCategory, number> & { settling?: number };
  /** Tester #547: every idle or waiting task waits (through its prerequisites, transitively) on a blocked task. */
  allPendingBehindBlocked: boolean;
} {
  let done = 0;
  const counts: Record<WorkItemCategory, number> & { settling?: number } = { idle: 0, running: 0, waiting: 0, blocked: 0, done: 0 };
  const categories = new Map<string, WorkItemCategory>();
  const prerequisites = new Map<string, string[]>();
  for (const task of plan.tasks) {
    type StoredWork = { status?: unknown; currentRunId?: unknown; dependsOn?: unknown };
    let work: StoredWork | null = null;
    try { work = decodedValue(snapshot.decodeWork(task.taskId)) as StoredWork ?? null; } catch { work = null; }
    if (completedTask(work)) done += 1;
    if (work !== null) {
      try {
        const category = categoryOf(snapshot, work);
        categories.set(task.taskId, category);
        prerequisites.set(task.taskId, Array.isArray(work.dependsOn) ? work.dependsOn.map(String) : []);
        // Tester #376: a running task whose current run landed (or settled before its commit marked the task done) waits for
        // its settle; it is counted as settling, not running. A count only, not a §6.1 category; present when non-zero.
        if (category === "running" && settlingRun(snapshot, work)) counts.settling = (counts.settling ?? 0) + 1;
        else counts[category] += 1;
      } catch { /* in no count: the view names it */ }
    }
  }
  const behindBlocked = (taskId: string, seen: Set<string>): boolean => {
    if (seen.has(taskId)) return false;
    seen.add(taskId);
    return (prerequisites.get(taskId) ?? []).some((id) => categories.get(id) === "blocked" || behindBlocked(id, seen));
  };
  const allPendingBehindBlocked = [...categories].every(([taskId, category]) =>
    (category !== "idle" && category !== "waiting") || behindBlocked(taskId, new Set()));
  return { completion: { done, total: plan.tasks.length }, counts, allPendingBehindBlocked };
}

const repositoryMismatch = "group-summary:repository-mismatch";
const requirementAgreesWithPlan = (planRepo: string, requirementRepo: string | null) => requirementRepo === null || requirementRepo === planRepo;

/** Live state/owner contradictions are not attributable to either project. */
export class TaskHistoryOwnerError extends ControlError {
  constructor(reason: string) { super("recovery-blocked", reason); }
}

interface TaskHistoryOwner { repoId: string; storedState: z.infer<typeof groupStateSchema> }

/** No downstream reads here: an excluded row must not open canonical or auxiliary records to find a different owner. */
export function taskHistoryOwner(groupId: string, body: Record<string, unknown>): TaskHistoryOwner {
  if (body.groupId !== groupId) throw new TaskHistoryOwnerError("group-identity");
  const status = groupStateSchema.safeParse(body.status);
  if (!status.success) throw new TaskHistoryOwnerError(`group-body-invalid:${status.error.issues[0]?.message ?? "invalid"}`);
  const { repoId, requirement } = terminalCountKey(body);
  if (!idSchema.safeParse(repoId).success || repoId === null) {
    throw new TaskHistoryOwnerError(status.data === "clarifying" ? "requirement-block:repoId" : "group-plan-owner-invalid");
  }
  if (status.data !== "clarifying" && requirement) {
    const recorded = idSchema.safeParse((body.requirement as { repoId?: unknown } | null)?.repoId);
    if (!recorded.success) throw new TaskHistoryOwnerError("requirement-block:repoId");
    if (!requirementAgreesWithPlan(repoId, recorded.data)) throw new TaskHistoryOwnerError(repositoryMismatch);
  }
  return { repoId, storedState: status.data };
}

function readTaskHistoryPlan(store: ControlStore, groupId: string, body: Record<string, unknown>, repoId: string) {
  try { return readArchivedPlan(store, groupId); }
  catch (error) {
    if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
    const hash = hashSchema.safeParse(body.planHash);
    if (!hash.success) throw error;
    // The canonical reader owns admission. Its generic refusal covers both an unavailable fact and an owner conflict.
    // Only on that path, inspect the hash-verified plan for positive evidence of a conflicting repository. Do not turn
    // a missing/pruned/damaged snapshot or an unrelated bad contract into an owner verdict.
    const recorded = body.plan as { planHash?: unknown };
    if (recorded.planHash !== hash.data) throw error;
    let bytes: string;
    try { bytes = readCanonicalRecord(store, hash.data); }
    catch (recordError) {
      if (recordError instanceof ControlError && recordError.code === "recovery-blocked") throw error;
      throw recordError;
    }
    let decoded: unknown;
    try { decoded = JSON.parse(bytes); }
    catch (parseError) { if (parseError instanceof SyntaxError) throw error; throw parseError; }
    const plan = controlPlanSchema.safeParse(decoded);
    if (plan.success && plan.data.repoId !== repoId) {
      let canonical: Buffer;
      try { canonical = canonicalBytes(plan.data); }
      catch (encodeError) {
        if (encodeError instanceof ControlError && encodeError.code === "control-non-canonical-json") throw error;
        throw encodeError;
      }
      if (canonical.toString("utf8") === bytes) throw new TaskHistoryOwnerError(repositoryMismatch);
    }
    throw error;
  }
}

const checkpointConflictMarker = '"blockedReason":"checkpoint-id-conflict"';
function countableBlockedRun(active: number, decode: () => unknown): boolean {
  try {
    const run = decode() as { runId?: unknown; phase?: unknown; state?: unknown; checkpointId?: unknown; liveCeilingStop?: unknown;
      drive?: { blockedAt?: unknown; blockedReason?: unknown; outcome?: unknown } } | null | undefined;
    return run?.phase === "work" && ((active === 1 && resumableBlockedRun(run)) || repairableCeilingBlock(run, active));
  } catch (error) {
    if (error instanceof SyntaxError) return false; // The full detail owns unreadable run bodies.
    throw error;
  }
}

const taskHistoryRequirementTitle = requirementBlockSchema.pick({ title: true }).strip();
const taskHistoryRequirementIdea = taskHistoryRequirementTitle.extend({ idea: requirementBlockSchema.shape.idea });

/** A Tasks card is list evidence, not a full summary, detail authorization, or a command revision. */
export function readTaskHistoryCard(store: ControlStore, groupId: string, kind: TerminalKind, rawBody: string,
  body: Record<string, unknown>, { repoId, storedState }: TaskHistoryOwner): TaskHistoryCard {
  return withReadScope(store, () => {
    memoized(store, "groupBodies", groupId, () => rawBody);
    parsedGroupBody(store, groupId, () => body);
    const archived = storedState === "clarifying" ? null : readTaskHistoryPlan(store, groupId, body, repoId);
    const requirementSchema = archived === null ? taskHistoryRequirementIdea : taskHistoryRequirementTitle;
    const requirement = hasRequirementBlock(body) ? requirementSchema.safeParse(body.requirement) : null;
    if (requirement !== null && !requirement.success) return blocked(`requirement-block:${requirement.error.issues[0]?.path.join(".") ?? "invalid"}`);
    const stopped = groupBodySchema.shape.stopped.safeParse(body.stopped);
    if (!stopped.success) return blocked(`group-body-invalid:${stopped.error.issues[0]?.message ?? "invalid"}`);
    const stop = stopView(store, groupId, stopped.data);
    const blockers = blockerRows(store, groupId);
    let completion: TaskHistoryCard["completion"];
    let recoveryBlockerCount = blockers.length;
    if (archived !== null) {
      const verdict = criteriaJudgeSettlement(readSystemDebugMark(body)) === "verdict";
      const tasks = archived.plan.tasks;
      let done = 0;
      if (!verdict) {
        const rows = store.db.prepare(`SELECT w.body FROM json_each(?) tasks CROSS JOIN work_items w ON w.group_id=? AND w.id=tasks.value`)
          .all(JSON.stringify(tasks.map(task => task.taskId)), groupId);
        for (const row of rows) {
          try { if (completedTask(JSON.parse(String(row.body)))) done++; }
          catch (error) { if (!(error instanceof SyntaxError)) throw error; } // Same lenient tally as the summary.
        }
      }
      completion = completionOf(done, tasks.length, verdict);
      const runs = store.db.prepare("SELECT active,body FROM runs WHERE group_id=? AND (active=1 OR instr(body,?)>0)")
        .all(groupId, checkpointConflictMarker);
      for (const row of runs) if (countableBlockedRun(Number(row.active), () => JSON.parse(String(row.body)))) recoveryBlockerCount++;
    }
    return parseStoredCard({ groupId, repoId, kind, storedState,
      ...(requirement?.data.title === undefined ? {} : { title: requirement.data.title }),
      goal: archived?.plan.goal ?? (requirement !== null && "idea" in requirement.data ? requirement.data.idea : undefined),
      ...(completion === undefined ? {} : { completion }),
      branch: workBranchRef(groupId).slice("refs/heads/".length), updatedAt: latestGroupActivityAt(store, groupId),
      stopMode: stop?.mode ?? null, stopState: stop?.state ?? null, recoveryBlockerCount, needsYou: false });
  });
}

function parseStoredCard(card: unknown): TaskHistoryCard {
  const parsed = taskHistoryCardSchema.safeParse(card);
  return parsed.success ? parsed.data : blocked(`task-history-card:${parsed.error.issues[0]?.message ?? "invalid"}`);
}

const SETTLING_RUN_STATES: ReadonlySet<string> = new Set(["landed", "settled"]);
function settlingRun(snapshot: GroupReadSnapshot, work: { currentRunId?: unknown }): boolean {
  if (typeof work.currentRunId !== "string") return false;
  const run = decodedValue(snapshot.decodeRun(work.currentRunId)) as { state?: unknown } | undefined;
  return typeof run?.state === "string" && SETTLING_RUN_STATES.has(run.state);
}

export { BUSY_WORK } from "../control/executionPending.js";

/**
 * Final review finding 4: the requirement's own call (a clarify or split run, never a work run of the group it became)
 * that the driver blocked, with its reason; null when there is none.
 */
function blockedRequirementRun(store: ControlStore, groupId: string, clarifying: boolean, snapshot?: GroupReadSnapshot): Pick<RequirementSummaryV1, "blockedRun" | "blockedRunCharge"> {
  const rows = snapshot === undefined
    ? store.db.prepare("SELECT id,active,body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId)
    : snapshot.runsByRowid;
  type Row = Parameters<typeof singleCallSettlementQuote>[0] & { drive?: { blockedAt?: string | null; blockedReason?: string | null; failureCause?: { cause?: unknown } } };
  const decode = (row: (typeof rows)[number]): { runId: string; run: Row } => ({ runId: String(row.id),
    run: (snapshot === undefined ? JSON.parse(String(row.body)) : decodedValue(snapshot.decodeRun(String(row.id)))) as Row });
  // Re-review m-a: an inactive run whose body does not decode is not this search's to refuse (the group view judges every
  // run); it is skipped here, as the history reader skips one.
  const decodeOrNull = (row: (typeof rows)[number]): { runId: string; run: Row } | null => { try { return decode(row); } catch { return null; } };
  // The driver's block on an active call; else, while the requirement is still clarifying (code review S1), a requirement
  // call a stop closed with its usage still unknown, whose stale block reason names what is left to do -- charge its grant.
  // A converted requirement's runs are not read here (its runs are judged by the group view), as before.
  const pick = rows.filter(row => Number(row.active) === 1).map(decode).find(({ run }) => run.phase === "single-call" && run.state === "blocked")
    ?? (!clarifying ? undefined : rows.filter(row => Number(row.active) !== 1).map(decodeOrNull)
      .find((entry) => entry !== null && entry.run.phase === "single-call" && isSingleCallPurpose(entry.run.purpose) && settleableSingleCallBlock(entry.run as never)?.closed === true) ?? undefined);
  if (pick === undefined) return { blockedRun: null };
  const { runId, run } = pick;
  // Spec 2026-10-27 single-call unknown usage §9 R1, R6: a call blocked on unknown usage is retried by charging its
  // remaining grant; the view names that amount and ccloop's lower bound before the person confirms.
  const quote = isSingleCallPurpose(run.purpose) ? singleCallSettlementQuote(run) : null;
  const grant = quote?.grant.charge;
  const charge = grant == null ? {} : { blockedRunCharge: { tokens: grant.work.tokens, usageLowerBound: quote?.evidence?.tokens ?? null } };
  // Plan follow-up B, T10: a call blocked on its agent names the verb that re-selects it (the brief, requirement show).
  // Tester follow-up J (#308): a call blocked at B' (a launch no worker claimed, an inspection that stayed unknown) is
  // resumed by recovery-retry, which the view names; other blocks keep what they said before.
  // Tester follow-up J (#299): so does a call whose model the provider does not serve.
  const next = run.state === "blocked" && (blockedOnRequirementAgent(run.drive?.blockedAt, run.drive?.blockedReason) || run.drive?.failureCause?.cause === MODEL_UNAVAILABLE_CAUSE) ? { next: requirementSetAgentCommand(groupId) }
    : run.state === "blocked" && run.drive?.blockedAt === "B'" ? { next: recoveryRetryCommand(runId) } : {};
  return { blockedRun: { runId, reason: run.drive?.blockedReason ?? quote?.block.reason ?? null, ...next }, ...charge };
}

/** N1 spec §11.2: a requirement's state in one line (the summary); null round/draft fields before the first of each. */
export function requirementSummaryOf(store: ControlStore, groupId: string): RequirementSummaryV1 {
  return requirementSummaryFromSnapshot(store, groupId);
}

function requirementSummaryFromSnapshot(store: ControlStore, groupId: string, snapshot?: GroupReadSnapshot): RequirementSummaryV1 {
  const group = readRequirementGroup(store, groupId);
  const round = latestRound(store, groupId), draft = latestDraft(store, groupId);
  const agreed = draft?.state === "awaiting-review" ? chainRounds(readRounds(store, groupId)).filter((entry) => entry.result !== null).at(-1)?.result : null;
  const ideaShapes = agreed == null ? [] : compareIdeaCodeShapes(group.requirement.idea, agreed);
  const openQuestions = round !== null && round.state === "awaiting-answers" && round.result !== null ? round.result.questions.length : 0;
  // Tester #515 (form C): a round may ask no question and still carry glossary entries or ADRs. An empty `answer --finish`
  // accepts them all by default (verbs.ts filledAnswer), so "the round asked nothing" is NOT the same as "nothing waits on
  // you" -- the summary says how many such decisions are still open.
  const openProposals = round !== null && round.state === "awaiting-answers" && round.result !== null
    ? round.result.glossary.length - (round.glossaryDecisions?.length ?? 0) + round.result.adrs.length - (round.adrDecisions?.length ?? 0) : 0;
  return {
    roundNo: round?.roundNo ?? null, roundState: round?.state ?? null, openQuestions, openProposals,
    draftNo: draft?.draftNo ?? null, draftState: draft?.state ?? null,
    waiting: (group.requirement.consensus === null ? round?.waiting : draft?.waiting) ?? null,
    reasonCode: (group.requirement.consensus === null ? round?.reasonCode : draft?.reasonCode) ?? (group.requirement.export.state === "conflict" ? exportReasonOf(group.requirement.export.detail) : null),
    exportState: group.requirement.export.state,
    used: group.used, reserved: group.reserved, limit: group.limit, usageUnknown: group.ledger.usageUnknown,
    ...blockedRequirementRun(store, groupId, group.status === "clarifying", snapshot),
    slug: group.requirement.slug,
    ...(group.requirement.title === undefined ? {} : { title: group.requirement.title }),
    // Issue 91 review fix: only on a handoff-unresolved stop -- whether recovery-retry can act on it.
    ...(groupStopState(store, groupId) === "handoff-unresolved" ? { stopRetryable: unresolvedStopRetryable(store, groupId) } : {}),
    ...agentQuotaOf(groupId, group.requirement.consensus === null ? round : draft),
    ...(ideaShapes.length === 0 ? {} : { ideaShapes }),
    ...(group.requirement.acceptedIdeaShapes === undefined ? {} : { acceptedIdeaShapes: group.requirement.acceptedIdeaShapes }),
    // #557: the conflicts the person accepted with the plan, so a brief or card shows them without the draft history.
    ...(group.requirement.acceptedConflicts === undefined ? {} : { acceptedConflicts: group.requirement.acceptedConflicts }),
    // #542: a person's amendments of accepted criteria, so a brief or card shows both texts.
    ...(group.requirement.criterionAmendments === undefined ? {} : { criterionAmendments: group.requirement.criterionAmendments }),
    ...closingOf(store, groupId, group.requirement.consensus === null, round),
    ...deliveryOrderDroppedOf(store, groupId),
  };
}

/**
 * Tester #548 §6 (Rule 12): the latest chain round with a result states no order (`null`) while an earlier chain round
 * stated one -- the split will be free, which the person should see. Chain positions; a superseded round never counts.
 */
function deliveryOrderDroppedOf(store: ControlStore, groupId: string): Pick<RequirementSummaryV1, "deliveryOrderDropped"> {
  const chain = chainRounds(readRounds(store, groupId));
  const valid = chain.filter((round) => round.result !== null);
  const latest = valid.at(-1);
  if (latest === undefined || latest.result!.deliveryOrder !== null) return {};
  const stated = valid.filter((round) => round.result!.deliveryOrder !== null && round.result!.deliveryOrder !== undefined).at(-1);
  return stated === undefined ? {} : { deliveryOrderDropped: { stated: chain.indexOf(stated) + 1, latest: chain.indexOf(latest) + 1 } };
}

/**
 * Tester #542 (design 2026-12-01, review of revision 2, item 5): while clarification is open, whether the latest round is
 * a closing round, and -- when it failed -- the answered round it follows, whose criteria still predate its answers.
 */
function closingOf(store: ControlStore, groupId: string, clarifying: boolean, round: RoundBody | null): Pick<RequirementSummaryV1, "closing" | "closingAfter"> {
  if (!clarifying || round === null || round.closing !== true) return {};
  if (round.state !== "failed") return { closing: true };
  const before = chainRounds(readRounds(store, groupId)).filter((r) => r.result !== null && r.roundNo !== round.roundNo).at(-1);
  return { closing: true, ...(before === undefined ? {} : { closingAfter: before.roundNo }) };
}

/**
 * Dogfood finding (1) (session 3ba26002): a round or draft that ended on an exhausted quota names its call's provider text,
 * the reset that text named when the call was recorded, and the next step -- another agent now, or a retry after the reset.
 */
function agentQuotaOf(groupId: string, step: { reasonCode: string | null; calls: CallRecord[] } | null): Pick<RequirementSummaryV1, "agentQuota"> {
  if (step === null || step.reasonCode !== AGENT_QUOTA_REASON) return {};
  const call = [...step.calls].reverse().find((entry) => entry.cause === QUOTA_CAUSE);
  const resetAt = call?.resetAt ?? null, retry = `orca recovery retry --group ${groupId}`;
  return { agentQuota: { detail: call?.detail ?? null, resetAt,
    next: `the agent's usage quota ran out${resetAt === null ? "" : ` (it resets at ${new Date(resetAt).toISOString()})`}: switch the requirement's agent with ${requirementSetAgentCommand(groupId)}, then ${retry}; or wait for the reset and run ${retry}` } };
}

export function readGroupSummary(store: ControlStore, groupId: string, sampledAt?: number): GroupSummaryV1 {
  return readGroupSummaryFromSnapshot(store, groupId, undefined, undefined, sampledAt);
}

/**
 * Kanban spec §9a, checks spec 2026-10-22 §6.6 (P5): the flags of a group that wait for a person, for its card -- a minor
 * flag (a model-review finding graded minor) is listed in the group's decisions, never counted here.
 */
export function groupCardFlaggedCount(store: ControlStore, groupId: string): number {
  return Number(store.db.prepare("SELECT count(*) AS n FROM flagged_decisions WHERE group_id=? AND state='flagged' AND (json_valid(body)=0 OR json_extract(body,'$.severity') IS NOT 'minor')").get(groupId)!.n);
}

/**
 * Kanban spec 2026-10-20 §4: the three facts a board card shows. Budget in tokens (limit null = unlimited); decisions
 * waiting for a person (flags not ratified -- a flag a correction answered still counts here,
 * the corrections store is not read for a summary); the first task, in plan order, whose current run failed and why.
 */
/**
 * Session 3cfc2e73 D2 (spec 2026-11-05 §3.2): a group that is not blocked yet has a non-estimate run over its grant -- a
 * group with no token limit, where a breach is recorded on the run only. Over the summary's own snapshot; only a body
 * with a non-empty `breaches` array is decoded.
 */
function overGrantUnblocked(status: unknown, snapshot: GroupReadSnapshot): boolean {
  if (status === "blocked") return false;
  return snapshot.runsByRowid.some((row) => {
    if (!/"breaches":\[[^\]]/.test(row.body)) return false;
    try { return (decodedValue(snapshot.decodeRun(row.id)) as { phase?: unknown } | undefined)?.phase !== "estimate"; } catch { return false; }
  });
}

/** A failure command belongs to the run's terminal verify attempt, never to its retry history. */
function finalCheckForCard(store: ControlStore, groupId: string, taskId: string, runId: string, raw: unknown): ReturnType<typeof readFinalRequiredCheck> {
  const run = raw as { groupId?: unknown; workItemId?: unknown; taskId?: unknown; runId?: unknown; generation?: unknown;
    graphVersion?: unknown; targetVersion?: unknown; executionId?: unknown;
    drive?: { blockedAt?: unknown; finalAttempt?: number; failureCause?: { cause?: unknown; phase?: unknown }; envelopeHash?: unknown } };
  const drive = run.drive, attempt = drive?.finalAttempt;
  if (drive?.blockedAt !== "C" || drive.failureCause?.cause !== "required-check-failed" || drive.failureCause.phase !== "verify"
    || !Number.isSafeInteger(attempt) || attempt! <= 0 || run.groupId !== groupId || run.taskId !== taskId || run.runId !== runId) return undefined;
  const identity = taskResultIdentitySchema.safeParse({ groupId, taskId, runId, workItemId: run.workItemId, generation: run.generation,
    graphVersion: run.graphVersion, targetVersion: run.targetVersion, executionId: run.executionId, envelopeHash: drive.envelopeHash });
  return identity.success ? readFinalRequiredCheck(store, identity.data, attempt!) : undefined;
}

function cardFacts(store: ControlStore, groupId: string, body: Record<string, unknown>, taskIds: readonly string[], snapshot: GroupReadSnapshot, proposal: BudgetProposalRecord, finished: boolean) {
  const tokens = (value: unknown): number | null => {
    const n = (value as { tokens?: unknown } | undefined)?.tokens;
    return typeof n === "number" ? n : null;
  };
  /** Tester #499: one of the finite dimensions a budget carries beside tokens (only tokens may be unbounded). */
  const figure = (value: unknown, dimension: "activeMs" | "attempts" | "sessions"): number => {
    const n = (value as Record<string, unknown> | undefined)?.[dimension];
    return typeof n === "number" ? n : 0;
  };
  const flagged = groupCardFlaggedCount(store, groupId);
  let firstFailure: NonNullable<GroupSummaryV1["card"]>["firstFailure"] = null;
  for (const taskId of taskIds) {
    // Over the summary's own snapshot: each body is decoded once, shared with the counts (controlPollPerformance).
    type CardRunDrive = { blockedAt?: unknown; blockedReason?: unknown; outcome?: unknown; failureCause?: { cause?: unknown }; pathPolicyMisses?: unknown; parallelClaim?: { siblingIds?: unknown }; lastFailure?: { rejectCategory?: unknown; failingCommand?: unknown } };
    let runId: unknown, run: { state?: unknown; phase?: unknown; failureCode?: unknown; drive?: CardRunDrive } | undefined, work: { currentRunId?: unknown; status?: unknown } | undefined;
    try {
      work = decodedValue(snapshot.decodeWork(taskId)) as typeof work;
      runId = work?.currentRunId;
      run = typeof runId === "string" ? decodedValue(snapshot.decodeRun(runId)) as typeof run : undefined;
    } catch { continue; }
    // A done task's last run is history too: its attempt was accepted, or a later write finished the task (tester #808).
    if (finished || completedTask(work)) {
      if (typeof runId === "string" && run != null && repairableCeilingBlock(run, Number(snapshot.runById.get(runId)?.active))) {
        firstFailure = { taskId, cause: "checkpoint-id-conflict", next: recoveryRetryCommand(runId) };
        break;
      }
      continue;
    }
    // Failure-cause spec 2026-10-21 §5: ccloop's typed cause first, when it stated one.
    const runCause = run === undefined || run === null ? null : typeof run.drive?.failureCause?.cause === "string" ? run.drive.failureCause.cause : typeof run.failureCode === "string" ? run.failureCode : typeof run.drive?.blockedReason === "string" ? run.drive.blockedReason : null;
    // Issue #153: a blocked task whose run names no cause still shows (the overview's own `task-blocked`), not nothing.
    // Tester follow-up G spec §2.1/§2.5: a task waiting at its pause line or at the group cap says so, with what answers it.
    // Tester follow-up G spec §2.1/§2.5, #432, #478: a task waiting on a budget decision says so, with what answers it --
    // the same commands as the task's budgetState.next (#668: budgetWaitOf is the one derivation).
    const wait = budgetWaitOf(store, groupId, taskId, work as Record<string, unknown> | undefined);
    // #717/#718: a group-cap wait that budget can still answer by itself is not the group's failure (nor is its run's stop).
    if (wait?.cause === "group-cap-waiting") continue;
    if (wait !== null) {
      const note = wait.cause === "usage-paused" && continueRestartsFresh(store, work as never) ? USAGE_PAUSE_FRESH_START : wait.detail;
      firstFailure = { taskId, cause: wait.cause, ...(wait.next.length > 0 ? { next: wait.next[0]! } : {}),
        ...(wait.next.length > 1 ? { alternatives: wait.next.slice(1) } : {}), ...(note === undefined ? {} : { note }),
        ...(wait.fundingWait === undefined ? {} : { fundingWait: wait.fundingWait }) };
      break;
    }
    // Stuck-runs spec 2026-11-17 S4: a task held behind a run a handoff stopped, once the stop is lifted, is the person's;
    // it names the command that moves it (recovery list's heldTasks row has both).
    const heldRow = typeof runId === "string" ? snapshot.runById.get(runId) : undefined;
    const held = work?.status === "held" && body.stopped !== true && heldRow !== undefined && run !== undefined && run !== null
      ? heldTaskOf(groupId, taskId, run as never, Number(heldRow.active)) : null;
    if (held !== null) {
      const limit = contextLimitNote(work);
      firstFailure = { taskId, cause: limit === null ? "task-held" : CONTEXT_CONTINUATIONS_EXHAUSTED, next: held.next[0]!,
        ...(limit === null ? {} : { ...(held.next.length > 1 ? { alternatives: held.next.slice(1) } : {}), note: limit }) };
      break;
    }
    // Group dead ends spec 2026-12-23 D4: so does a task whose run a handoff stop left with nothing to continue from.
    const stoppedTask = work?.status === "blocked" && body.stopped !== true && heldRow !== undefined && run !== undefined && run !== null
      ? stoppedTaskOf(store, groupId, taskId, run as never, Number(heldRow.active)) : null;
    if (stoppedTask !== null) { firstFailure = { taskId, cause: stoppedTask.reason.slice(0, 200), next: stoppedTask.next[0]! }; break; }
    const cause = runCause ?? (work?.status === "blocked" ? "task-blocked" : null);
    // Tester #229 (plan 2026-11-10 follow-up B, T1): a run blocked at a step other than C is not a ccloop failure (task
    // retry refuses it); recovery-retry resumes it in place, so the failure names that command.
    // Tester #267: so is a run blocked at C before ccloop stated an outcome (driveRecord.ts resumableBlockedRun).
    const resumable = typeof runId === "string" && run !== undefined && run !== null && resumableBlockedRun(run);
    // Tester #265: a run ccloop stopped on paths outside its allowlist names the retry that allows only those paths.
    const pathPolicy = run?.state === "blocked" && Array.isArray(run.drive?.pathPolicyMisses) && run.drive.pathPolicyMisses.length > 0;
    // Tester follow-up J (#299): a model the provider does not serve is retried on another agent or model, by a person.
    const modelUnavailable = run?.drive?.failureCause?.cause === MODEL_UNAVAILABLE_CAUSE;
    // Off-plan writes W4 (#346): a stop on a parallel sibling's claim (stored at block time) is retried after that sibling.
    const sibling = retryAfterSibling(snapshot, taskId, run);
    // Tester #605: a required check that ended the run has two exits when the run is settled (retry, or accept the last
    // attempt after Orca re-runs the checks). The trigger is the RUN, not the work item: the driver blocks the run and leaves
    // the work item `running` (blockRun; the work-item view below says so). `accept-attempt` refuses a dir or multi-dir group,
    // so it is offered only where it would be taken.
    // Spec 2026-12-25 C9: accept-attempt closes a blocked failure itself, so it is offered for one too; while an acceptance is
    // carried out neither exit is taken.
    const acceptance = operatorAcceptanceOf(run ?? {}), accepting = acceptance?.state === "pending";
    const checkExit: { next: string; alternatives?: string[] } | null = cause === "required-check-failed" && !accepting && typeof runId === "string" && run !== undefined && run !== null
      ? { next: `orca task retry ${groupId} ${taskId}`, ...(acceptAttemptEligible(store, body, run, runId) ? { alternatives: [acceptAttemptCommand(groupId, taskId, runId)] } : {}) } : null;
    // A refused acceptance judged the attempt last, perhaps by a corrected list: the check it found red is the one to name.
    const finalCheck = checkExit !== null && typeof runId === "string" ? finalCheckForCard(store, groupId, taskId, runId, run) : undefined;
    const failingCommand = checkExit === null ? undefined : acceptance?.failure?.command ?? finalCheck?.command;
    // #539 Revision 4: beside accept-attempt, its --accept-red form for the check the final verify failed on.
    if (checkExit?.alternatives !== undefined && failingCommand !== undefined) {
      let required: readonly string[] = [];
      try { required = readConfirmedTaskExecution(store, groupId, taskId).contract.verification.requiredChecks; } catch { /* no contract: no hint */ }
      const red = acceptRedAlternative(groupId, taskId, runId as string, failingCommand, required);
      if (red !== undefined) checkExit.alternatives.push(red);
      const corrected = correctChecksAlternative(store, groupId, taskId, runId as string, failingCommand);
      if (corrected !== undefined) checkExit.alternatives.push(corrected);
    }
    // The run goes on after a failed setup (spec 2026-12-24 S4), so the check that was red then names the cause (tester #809).
    const setupExit = !accepting && (cause === "setup-failed" || finalCheck?.setupFailed === true) ? correctSetupCommand(store, groupId, taskId) : null;
    if (checkExit !== null && setupExit !== null) checkExit.alternatives = [setupExit, ...(checkExit.alternatives ?? [])];
    if (cause !== null) { firstFailure = { taskId, cause: cause.slice(0, 200), ...(failingCommand === undefined ? {} : { failingCommand }), ...(resumable ? { next: recoveryRetryCommand(runId as string), ...(installationChangedBlock(cause) ? { note: INSTALLATION_CHANGED_NOTE } : {}) } : checkExit ?? (sibling !== null ? { next: retryAfterCommand(groupId, taskId, sibling) } : pathPolicy ? { next: allowObservedPathsCommand(groupId, taskId) } : modelUnavailable ? { next: modelUnavailableCommand(groupId, taskId) } : setupExit !== null ? { next: setupExit } : {})) }; break; }
  }
  const findings = listFlagsInvolving(store, groupId).filter((row) => row.state === "flagged");
  const major = findings.filter((row) => row.severity === "major").length;
  // Budget defaults spec 2026-11-11 §7 item 4: only an expectation-model group's card has one (spec 2026-12-21 D1: a
  // legacy group's estimate-derived one left with the estimate), so every other card keeps its bytes.
  const model = expectationModelApplies(body);
  // Review M3: each task's use, one pass over the snapshot's runs, shared by the expectation and the forecast.
  const uses = model ? taskUses(snapshot, taskIds) : null;
  const expectation = uses !== null && expectationModelApplies(body) ? modelCardExpectation(store, groupId, taskIds, snapshot, uses, storedExpectationBase(body, () => proposal.state)) : null;
  // Tester follow-up G spec §2.4/§2.5: how many tasks are over their expectation, wait for a decision, or wait at the cap.
  const alerts = model && !finished ? budgetAlerts(snapshot, taskIds) : null;
  const headroomTokens = groupHeadroom(body as unknown as Parameters<typeof groupHeadroom>[0]);
  // Tester #479: with no headroom, the ready tasks whose dependencies are met and that no run holds wait for budget.
  const waitingForBudget = headroomTokens !== null && headroomTokens <= 0 ? readyUnclaimedTasks(store, groupId) : 0;
  return {
    // Tester #438: used/limit alone read as "55% left" while the headroom a claim sees was 0, because the in-flight runs'
    // live ceilings hold group.reserved. reservedTokens and headroomTokens come from the same groupHeadroom() the stop
    // uses (liveCeiling.ts), so the card and the decision cannot disagree.
    budget: { usedTokens: tokens(body.used) ?? 0, limitTokens: tokens(body.limit), reservedTokens: tokens(body.reserved) ?? 0,
      headroomTokens,
      // Tester #499: the three finite dimensions beside tokens, used and limit, so a card never reduces a budget to tokens.
      usedActiveMs: figure(body.used, "activeMs"), limitActiveMs: figure(body.limit, "activeMs"),
      usedAttempts: figure(body.used, "attempts"), limitAttempts: figure(body.limit, "attempts"),
      usedSessions: figure(body.used, "sessions"), limitSessions: figure(body.limit, "sessions"),
      ...(waitingForBudget === 0 ? {} : { waitingForBudget }) }, pendingDecisions: flagged, firstFailure,
    ...(findings.length === 0 ? {} : { reviewFindings: { major, minor: findings.length - major } }),
    ...(expectation === null ? {} : { expectation }),
    // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S7): the polled card reads the frozen reference
    // only (no history walk), so a group not yet confirmed has none to price its tasks with unless persons set amounts.
    // Absent when there is no forecast, so such a card keeps its bytes. Review M3: a finished group (done, or archived or
    // closed) has none -- every task's cost is final, so "expected to cost" would only repeat its used figure; its card shows
    // used/limit. The proposal is the one the summary already read, so the forecast adds no query.
    ...((forecast) => forecast === null ? {} : { forecast })(uses !== null && body.status !== "done" && !Object.hasOwn(body, "archived")
      ? snapshotForecast(store, groupId, body, costReferenceOf(body), taskIds, snapshot, uses, proposal) : null),
    ...(alerts === null ? {} : { budgetAlerts: alerts }),
  };
}

/** A group-level problem: its code, why, and the commands that answer it, first one first. */
export type GroupProblem = { code: string; why: string; next: string[] };

/**
 * Tester #359: the group's own problems -- each with its code, why, and the commands that answer it (groupProblemAnswers.ts).
 * #359 review (I2): a failed group acceptance, then a failed delivered acceptance, then a requirement review that did not
 * pass (or whose fix stopped) -- the same records the overview's needs-you rule reads (controlOverview.ts). #668: this
 * is the one derivation; the summary's `groupProblem` is the first entry, `groupProblems` all of them, and the CLI
 * (`group show`, `group brief`) only renders them. A review folded into a test-change answer is not listed twice.
 * The store is read only for a stopped review fix and for what the group waits for; `groupProblemsFrom` is the rest, from
 * the group body alone. Group dead ends spec 2026-12-23 D6: `waitingFor` is the unmet prerequisites of a group waiting to
 * start (empty otherwise, so no other group reads anything more); an archived one takes no new work, so it is never met.
 * Orca does not drop the edge by itself: it cannot know whether the missing work is needed.
 */
function groupProblemsOf(store: ControlStore, groupId: string, body: unknown, waitingFor: readonly string[]): GroupProblem[] {
  return [...groupProblemsFrom(groupId, body, terminalExhaustedReviewFix(store, groupId, reviewOf(body))),
    ...waitingFor.filter((prerequisite) => isGroupArchived(store, prerequisite)).map((prerequisite) => ({ code: `group-prerequisite-archived:${prerequisite}`,
      why: "group-prerequisite-archived", next: archivedPrerequisiteAnswers(groupId, prerequisite) }))];
}

export function groupProblemsFrom(groupId: string, body: unknown, exhaustedFix: ReturnType<typeof terminalExhaustedReviewFix>): GroupProblem[] {
  const problems: GroupProblem[] = [];
  const review = reviewOf(body);
  const acceptanceProblemCode = tipAcceptanceProblem(body);
  const reviewOnlyTestChange = review?.why === "test-change-only" && review.scope === undefined;
  let reviewFolded = false;
  // A test-change approval on either tip also answers a review that failed only on those test changes.
  const testChange = (tip: string | null | undefined, digest: string | undefined): GroupProblem["next"] => {
    const next = acceptanceTestChangeAnswers(groupId, tip, digest);
    if (reviewOnlyTestChange) { next.push(...reviewAnswers(groupId, review!.why, leftToPerson(review!.rounds.at(-1)))); reviewFolded = true; }
    return next;
  };
  // A test-change scan that could not finish is inspected before anything reruns it (the record keeps the scan's error).
  const doctorFirst = (record: { testChanges?: { error?: string } } | null, answers: string[]): string[] =>
    record?.testChanges?.error === undefined ? answers : ["orca doctor", ...answers];
  if (acceptanceProblemCode !== null) {
    const acceptance = acceptanceOf(body);
    problems.push(acceptance?.result === "test-change-pending"
      ? { code: acceptanceProblemCode, why: reviewOnlyTestChange ? "test-change-review" : "test-change-pending", next: [...testChange(acceptance.tip, acceptance.testChanges?.digest),
        // Spec 2026-12-24 rule 5: a round that ended without a verdict may be asked again.
        ...(review?.scope === "test-changes" && review.state === "noted" && readerCanDecide(acceptance) ? [reviewRerunCommand(groupId)] : [])] }
      : { code: acceptanceProblemCode, why: "group-acceptance-failed", next: doctorFirst(acceptance, acceptanceAnswers(groupId, acceptance?.evidence?.shortfall !== undefined)) });
  }
  const delivered = deliveredAcceptanceProblem(body);
  if (delivered !== null) {
    const checked = deliveredAcceptanceOf(body);
    problems.push(delivered === "test-change-pending"
      ? { code: delivered, why: reviewOnlyTestChange ? "test-change-review" : "test-change-pending", next: testChange(checked?.commit, checked?.testChanges?.digest) }
      : { code: delivered, why: "delivered-acceptance-failed", next: doctorFirst(checked, deliveredAcceptanceAnswers(groupId, checked?.evidence?.shortfall !== undefined)) });
  }
  if (exhaustedFix !== null) {
    const why = exhaustedFix.acceptanceRefusal === null ? "terminal:exhausted" : `attempt-accept-refused:${exhaustedFix.acceptanceRefusal}`;
    problems.push({ code: "requirement-review-fix-exhausted", why, next: [exhaustedFix.next] });
  }
  const code = reviewProblem(review);
  if (code !== null && !reviewFolded) {
    const last = review!.rounds.at(-1);
    problems.push({ code, why: review!.why ?? "?", next: reviewAnswers(groupId, review!.why, leftToPerson(last), { workFixable: hasWorkFixable(last) }) });
  }
  return problems;
}

/** Tester #605: the owner's second exit from a settled required-check failure (the first is the retry beside it). */
function acceptAttemptCommand(groupId: string, taskId: string, runId: string): string {
  return asPerson(`orca task accept-attempt ${groupId} ${taskId} --run ${runId} --note '<why its last attempt is acceptable>'`);
}

const shellQuote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;

/**
 * #539 Revision 4 (review A4): the per-run exit for a known flaky check -- accept-attempt naming the check with
 * --accept-red. Offered only when the final verify's failed command (as displayed) is exactly one of the task's
 * required checks; the command is the required check itself, shell-quoted. Undefined otherwise.
 */
export function acceptRedAlternative(groupId: string, taskId: string, runId: string, failingCommand: string | undefined, requiredChecks: readonly string[]): string | undefined {
  if (failingCommand === undefined) return undefined;
  const check = requiredChecks.find((candidate) => candidate === failingCommand || requiredCheckDisplay(candidate) === failingCommand);
  return check === undefined ? undefined
    : asPerson(`orca task accept-attempt ${groupId} ${taskId} --run ${runId} --note '<why this check is known flaky>' --accept-red ${shellQuote(check)}`);
}

/** The lists a person wrote for a task: a loop task's recipe inputs (its plan adds checks of its own), else the contract's. */
function authoredCommands(store: ControlStore, groupId: string, taskId: string): { checks: readonly string[]; setup: readonly string[] } | null {
  try {
    const task = effectivePlanTaskOf(store, groupId, taskId);
    if (task === undefined) return null;
    if (task.loop !== undefined) return { checks: task.loop.inputs.checks, setup: task.loop.inputs.setup ?? [] };
    const contract = taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson));
    return { checks: contract.verification.requiredChecks, setup: contract.context.setupCommands ?? [] };
  } catch { return null; }
}

/**
 * Spec 2026-12-25 C9: accept-attempt with the task's check list filled in, for a person to edit the wrong one (sent as it is,
 * it is refused as unchanged). Undefined when the failed check is not one a person wrote.
 */
function correctChecksAlternative(store: ControlStore, groupId: string, taskId: string, runId: string, failingCommand: string): string | undefined {
  const checks = authoredCommands(store, groupId, taskId)?.checks ?? [];
  if (!checks.some((check) => check === failingCommand || requiredCheckDisplay(check) === failingCommand)) return undefined;
  return asPerson(`orca task accept-attempt ${groupId} ${taskId} --run ${runId} --note '<which check was wrong, and why>' ${checks.map((check) => `--check ${shellQuote(check)}`).join(" ")}`);
}

/** The retry a failed setup needs, its commands filled in to edit; null for a task whose commands a retry cannot correct. */
function correctSetupCommand(store: ControlStore, groupId: string, taskId: string): string | null {
  if (isDirGroup(store, groupId) || isMultiGroup(store, groupId)) return null;
  const setup = authoredCommands(store, groupId, taskId)?.setup ?? [];
  return setup.length === 0 ? null : `orca task retry ${groupId} ${taskId} ${setup.map((command) => `--setup ${shellQuote(command)}`).join(" ")}`;
}

/**
 * Tester #605: whether `accept-attempt` would be taken for this run, read from acceptAttempt.ts's own gate rather than
 * guessed: a failure still blocked with known usage (the command closes it) or a settled one (`settled-failed`, or a
 * ceiling/exhausted one), not a recovery run, not a dir or multi-dir group, not an abandoned run, and a run that is the
 * task's newest. Any other active run is refused (`accept-attempt-run-not-settled`), as is a succeeded outcome
 * (`accept-attempt-run-succeeded`).
 */
function acceptAttemptEligible(store: ControlStore, body: Record<string, unknown>, run: { state?: unknown; phase?: unknown; mode?: unknown; recoveryOf?: unknown; abandon?: unknown; unknown?: { work?: unknown; handoff?: unknown }; drive?: { outcome?: unknown } }, runId: string): boolean {
  if (run.phase !== "work" || run.mode !== undefined || run.recoveryOf !== undefined) return false;
  if (run.abandon !== undefined) return false;
  const outcome = run.drive?.outcome ?? null;
  if (outcome === "succeeded") return false;
  try {
    if (multiDirOf(body) !== null || dirWorkspaceOf(body) !== null) return false;
  } catch { return false; }
  const active = Number(store.db.prepare("SELECT active FROM runs WHERE id=?").get(runId)?.active ?? 0) === 1;
  if (active && run.state === "blocked") return isTerminallyFailedRun(run as never) && run.unknown?.work === false && run.unknown.handoff === false;
  const settled = (run.state === "settled-failed" && outcome !== null) || (run.state === "settled-recoverable" && outcome === "exhausted");
  return settled && !active;
}

/** Absent when no task of the group has any of the three, so a quiet card keeps its bytes. */
function budgetAlerts(snapshot: GroupReadSnapshot, taskIds: readonly string[]): { overExpectation: number; waitingDecision: number; groupCapReached: number } | null {
  const alerts = { overExpectation: 0, waitingDecision: 0, groupCapReached: 0 };
  for (const taskId of taskIds) {
    let work: { status?: unknown; overExpectation?: unknown; usagePause?: unknown; groupCapStop?: unknown } | undefined;
    try { work = decodedValue(snapshot.decodeWork(taskId)) as typeof work; } catch { continue; }
    if (work?.overExpectation !== undefined) alerts.overExpectation++;
    if (work?.status === "blocked" && work.usagePause !== undefined) alerts.waitingDecision++;
    if (work?.status === "blocked" && work.groupCapStop !== undefined) alerts.groupCapReached++;
  }
  return alerts.overExpectation + alerts.waitingDecision + alerts.groupCapReached === 0 ? null : alerts;
}

/** Scheduled flows and groups spec 2026-10-24 §13.3: a group's schedule origin plus its fire's waiting reason. */
function scheduleStartOf(store: ControlStore, groupId: string, body: Record<string, unknown>) {
  const origin = body.origin as { kind?: unknown; scheduleId?: unknown; slot?: unknown } | undefined;
  if (origin?.kind !== "schedule" || typeof origin.scheduleId !== "string" || typeof origin.slot !== "number") return null;
  // A corrupt or empty schedule row must not block the group's summary: a blank read name falls back to the id.
  let name = origin.scheduleId;
  try { name = readSchedule(store, origin.scheduleId)?.body.name.trim() || name; } catch { /* name stays the id */ }
  const fire = store.db.prepare("SELECT reason FROM schedule_fires WHERE schedule_id=? AND slot=? AND group_id=? AND outcome='waiting'")
    .get(origin.scheduleId, origin.slot, groupId);
  return { scheduleId: origin.scheduleId, name, slot: origin.slot,
    waitingReason: fire === undefined || fire.reason === null ? null : String(fire.reason) };
}

export function readGroupSummaryFromSnapshot(store: ControlStore, groupId: string, snapshot?: GroupReadSnapshot, canonicalRecords?: ReadonlyMap<string, string>, sampledAt?: number): GroupSummaryV1 {
  return withReadScope(store, () => readGroupSummaryScoped(store, groupId, snapshot, canonicalRecords, sampledAt));
}

function readGroupSummaryScoped(store: ControlStore, groupId: string, snapshot?: GroupReadSnapshot, canonicalRecords?: ReadonlyMap<string, string>, sampledAt?: number): GroupSummaryV1 {
  const body = groupBody(store, groupId);
  // N1 spec §4.1, §11.2: a clarifying group is summarised without a plan or a proposal, and without a completion.
  const clarifying = body.status === "clarifying";
  const archived = clarifying ? null : readArchivedPlan(store, groupId, canonicalRecords);
  const proposal = clarifying ? null : readBudgetProposal(store, groupId, canonicalRecords);
  const versions = store.db.prepare("SELECT revision,projection_seq FROM groups WHERE id=?").get(groupId);
  if (!versions) throw new ControlError("group-not-found");
  const stop = stopView(store, groupId, body.stopped, snapshot);
  const blockers = blockerRows(store, groupId, snapshot);
  const requirementBlock = hasRequirementBlock(body as { requirement?: unknown });
  // Project filtering spec §4: the group's repository, from its archived plan, or from its requirement while it
  // is still clarifying. An accepted requirement group must agree with its plan; a disagreement is never guessed.
  const requirementRepoId = requirementBlock ? readRequirementGroup(store, groupId).requirement.repoId : null;
  if (archived !== null && !requirementAgreesWithPlan(archived.plan.repoId, requirementRepoId)) {
    return blocked(repositoryMismatch);
  }
  const repoId = archived !== null ? archived.plan.repoId : readRequirementGroup(store, groupId).requirement.repoId;
  const readSnapshot = snapshot ?? (archived === null ? undefined : readGroupSnapshot(store, groupId));
  const tally = archived === null ? null : taskCompletion(readSnapshot!, archived.plan);
  const debugMark = readDebugMark(body);
  const executing = archived === null ? undefined : groupExecutionPending(store, groupId, archived.plan.tasks.map((task) => task.taskId), readSnapshot!);
  const orchestration = orchestrationSummary(store, { id: groupId, status: String(body.status) }, sampledAt ?? store.now(), waitingPrerequisites, executing);
  const dependsOn = prerequisitesOf(store, groupId);
  // Tester #327: whether a dependent would stop waiting for this group -- prerequisiteDone's own rule (prerequisiteDoneFrom),
  // decided from this summary's body and snapshot so a done group reads no group, work or run body twice (review of #327).
  // Asked only once the tally has every task done: an unfinished group decodes nothing more. A run body without a landed
  // commit cannot count, so only those that name one are decoded.
  const landed = tally !== null && tally.completion.total > 0 && tally.completion.done === tally.completion.total
    && prerequisiteDoneFrom(store, groupId, {
      body: body as Record<string, unknown>,
      tasksAllDone: () => allTasksDone([...readSnapshot!.workById.keys()].flatMap((id) => { const r = readSnapshot!.decodeWork(id); return r?.ok === true ? [r.value] : []; })),
      landedTasks: () => countLandedTasks(readSnapshot!.runsByRowid.filter((row) => row.body.includes("\"landedCommit\""))
        .flatMap((row) => { const r = readSnapshot!.decodeRun(row.id); return r?.ok === true ? [r.value] : []; })),
    });
  const systemDebugMark = readSystemDebugMark(body);
  // Tester #179: a judge that reached its verdict is a success, not a blocked task. The review group is done by its
  // verdict (groupDone.ts), so its completion must say so too instead of the D14-blocked judge task's `done 0/1`.
  const verdictGroup = criteriaJudgeSettlement(systemDebugMark) === "verdict";
  const finished = finishedGroup(body.status, () => readSnapshot?.runsByRowid.some(row => {
    if (row.active !== 1) return false;
    const run = readSnapshot.decodeRun(row.id);
    return !(run?.ok === true && (run.value as { state?: unknown }).state === "blocked");
  }) === true);
  const completion = tally === null ? undefined : completionOf(tally.completion.done, tally.completion.total, verdictGroup);
  const counts: (Record<WorkItemCategory, number> & { settling?: number }) | undefined = verdictGroup && archived !== null
    ? { idle: 0, running: 0, waiting: 0, blocked: 0, done: archived.plan.tasks.length }
    : tally?.counts;
  const escalation = archived === null ? [] : escalationsOf(store, groupId);
  // Tester follow-up E §5 (#241): the group's acceptance on its tip; a failed one is a problem named by its command.
  const acceptance = acceptanceOf(body);
  const acceptanceProblemCode = tipAcceptanceProblem(body);
  // Full suite spec 2026-11-12 §5 (#279): no suite set, or a flaky one -- a warning beside the record, never a problem.
  const acceptanceWarning = fullSuiteWarning(acceptance);
  // Tester follow-up G §6.2 (#269): the landing watch's last record; each regression is a problem named by its command.
  const landingWatch = landingWatchOf(body);
  // Dir-requirements spec §9.4: a dir group's placement record, without the journal's `from/to` (not the panel's business).
  const placement = dirWorkspaceOf(body) === null ? null : readPlacement((body as { placement?: unknown }).placement);
  // Multi-directory projects spec §12: a multi group's directories and landing, as its integration region shows them. The
  // per-directory state is derived here, so the page never has to agree a second time on what "landed" means.
  const multi = multiDirOf(body);
  const multiLanding = multi === null ? null : readMultiLanding(multi.landing);
  // What this landing has done, not what accept seeded: `lastLanded` starts at every export base, so it cannot say a
  // directory has this group's latest work. Completed all carried directories count; while running or stopped, only the
  // keys it recorded. A `keep` directory is never carried (§9.4), so nothing lands there.
  const carried = (key: string): boolean =>
    (multiLanding?.delivery.find((entry) => entry.key === key)?.scheme.delivery ?? "keep") !== "keep";
  const landedNow = (key: string): boolean =>
    multiLanding !== null && carried(key) && (multiLanding.state === "landed" || (multiLanding.pending?.landed.includes(key) ?? false));
  const multiSummary = multi === null ? null : {
    project: multi.project,
    dirs: multi.dirs.map((dir, index) => {
      const memberPlacement = multiLanding?.placement?.[dir.key];
      return {
        key: dir.key, kind: dir.kind, primary: index === 0,
        delivery: multiLanding?.delivery.find((entry) => entry.key === dir.key)?.scheme.delivery ?? null,
        lastLanded: multiLanding?.lastLanded[dir.key] ?? null,
        landed: landedNow(dir.key),
        // An `idle` landing that names a key is trying it again by itself.
        failed: multiLanding?.failedKey === dir.key && multiLanding.state !== "idle",
        ...(memberPlacement === undefined ? {} : { placement: {
          state: memberPlacement.state, detail: memberPlacement.detail,
          changedTotal: memberPlacement.changedTotal, unwritableTotal: memberPlacement.unwritableTotal,
        } }),
      };
    }),
    landing: multiLanding === null ? null : {
      state: multiLanding.state, landedKeys: multiLanding.pending?.landed ?? [],
      reason: multiLanding.reason, detail: multiLanding.detail, failedKey: multiLanding.failedKey,
      movedBeforeAny: multiLanding.movedBeforeAny, resolution: multiLanding.resolution, at: multiLanding.at,
    },
  };
  const scheduleStart = scheduleStartOf(store, groupId, body as Record<string, unknown>);
  // Tester #547: a stored `running`/`review` word can outlive all work; a blocked task with no running or settling tasks,
  // whose idle and waiting tasks all wait (transitively) on a blocked one, is the group's current state. This is a
  // projection only: guards continue to read the stored status.
  const escalating = escalation.filter((entry) => entry.state !== "exhausted").length;
  const blockedOnly = (counts?.blocked ?? 0) > escalating && (counts?.running ?? 0) === 0 && (counts?.settling ?? 0) === 0
    && tally?.allPendingBehindBlocked === true;
  const terminal = terminalKindOf(body as Record<string, unknown>);
  const settledDraft = body.status === "draft" && systemDebugMark?.settled != null;
  const shownState = terminal ?? (settledDraft || finished ? "done" : blockedOnly ? "blocked" : (body.status === "ready" || body.status === "review") && ((counts?.running ?? 0) > 0 || (counts?.settling ?? 0) > 0)
    ? "running" : body.status);
  const summary = {
    groupId,
    repoId,
    state: shownState,
    ...(shownState === body.status ? {} : { storedState: body.status }),
    commandRevision: Number(versions.revision),
    projectionSeq: Number(versions.projection_seq),
    stopMode: stop?.mode ?? null,
    stopState: stop?.state ?? null,
    claimBlocked: blockers.length > 0,
    // Tester follow-up I (seat L): a blocked run that recovery retry resumes is something a person must act on too
    // (blockedRunRows); it does not hold the group's other claims, so claimBlocked stays the blocker rows' alone.
    recoveryBlockerCount: blockers.length + (readSnapshot === undefined ? 0 : readSnapshot.runsByRowid.filter(row =>
      (Number(row.active) === 1 || row.body.includes(checkpointConflictMarker)) &&
      countableBlockedRun(Number(row.active), () => decodedValue(readSnapshot.decodeRun(row.id)))).length),
    ...(completion === undefined || counts === undefined ? {} : { completion, counts }),
    goal: archived !== null ? archived.plan.goal : readRequirementGroup(store, groupId).requirement.idea,
    branch: workBranchRef(groupId).slice("refs/heads/".length),
    updatedAt: latestGroupActivityAt(store, groupId),
    archived: archivedMarkOf(body) !== null,
    // Tester #355: the mark's kind beside it (absent `kind` on the stored mark is archived).
    ...((kind) => kind === null ? {} : { archiveKind: kind })(terminalKindOf(body)),
    ...(executing === undefined ? {} : { executionPending: executing }),
    ...(archived !== null && overGrantUnblocked(body.status, readSnapshot!) ? { overGrant: true } : {}),
    ...(requirementBlock ? { requirement: requirementSummaryFromSnapshot(store, groupId, readSnapshot) } : {}),
    ...(dependsOn.length === 0 ? {} : { dependsOn }),
    ...(landed ? { landed: true as const } : {}),
    ...(archived === null ? {} : { card: cardFacts(store, groupId, body as Record<string, unknown>, planOrderTasks(archived.plan.tasks).map((task) => task.taskId), readSnapshot!, proposal!, finished) }),
    ...(orchestration === null ? {} : { orchestration }),
    ...(systemDebugMark === null ? {} : { systemDebug: { source: systemDebugMark.source, stackOn: systemDebugMark.stackOn, settled: systemDebugMark.settled } }),
    ...(escalation.length === 0 ? {} : { escalation }),
    ...(acceptance === null ? {} : { acceptance: { ...acceptance, ...(acceptanceProblemCode === null ? {} : { problem: acceptanceProblemCode }),
      ...(acceptanceWarning === null ? {} : { warning: acceptanceWarning }),
      // Tester follow-up K, item 2 (human ruling ①): a pass with no adopted full suite is its own label, beside `passed`.
      ...(acceptance.result === "passed" && acceptanceWarning === "full-suite-not-set" ? { passedWithoutFullSuite: true as const } : {}) } }),
    // Delivery tail spec D3: the acceptance on the delivered commit, when the current delivery has one.
    ...((record, problem) => record === null ? {} : { deliveredAcceptance: { ...record, ...(problem === null ? {} : { problem }) } })(deliveredAcceptanceOf(body), deliveredAcceptanceProblem(body)),
    // Tester follow-up G spec §3.3: the requirement review; a review that did not pass is a problem named by why.
    ...(reviewOf(body) === null ? {} : { requirementReview: { ...reviewOf(body)!, ...(reviewProblem(reviewOf(body)) === null ? {} : { problem: reviewProblem(reviewOf(body))! }),
      // #337 §5.5: a noted review's note; groupProblemOf does not read it, so the group has no problem for it.
      ...(reviewNote(reviewOf(body)) === null ? {} : { note: reviewNote(reviewOf(body))! }) } }),
    // Tester #359 (#377 layer 4): the same problem as a group-level fact beside the card's firstFailure (which stays the
    // tasks' own), so the brief, the card and `orca status` see a review that did not pass on a group whose tasks are done.
    // #668: every group problem, in the order a person answers them; `groupProblem` stays the first for older readers.
    ...((problems) => problems.length === 0 ? {} : { groupProblem: problems[0]!, groupProblems: problems })(groupProblemsOf(store, groupId, body, orchestration?.waitingFor ?? [])),
    // Tester follow-up G §6.3 (#189): what this group lets through, with who, how, when and from which request.
    ...(allowancesOf(body).length === 0 ? {} : { allowances: allowancesOf(body) }),
    ...(landingWatch === null ? {} : { landingWatch: {
      tip: landingWatch.tip, at: landingWatch.at, commands: landingWatch.commands,
      // Tester #603: the commands that did not run are counted here, not carried as outcomes; absent when none.
      ...(typeof landingWatch.notRun === "number" ? { notRun: landingWatch.notRun } : {}),
      regressions: landingWatch.regressions.map((regression) => ({ ...regression, problem: `landing-regression:${regression.command}` })),
      // Tester #371: once nothing is left to land the group acceptance decides the final tip (follow-up G §6.2 A5) and the
      // watch runs no more; its last record's regressions are then no longer the group's problems. #371 review (I5): the
      // watch's own stop rule, not the acceptance record (deleted while an acceptance reruns; kept when a task is appended).
      ...(watchHasNothingLeft(store, groupId) ? { supersededBy: "acceptance" as const } : {}),
    } }),
    ...(scheduleStart === null ? {} : { scheduleStart }),
    ...(multiSummary === null ? {} : { multiDir: multiSummary }),
    ...(debugMark === null ? {} : { debug: {
      correctionId: debugMark.correctionId, ordinal: debugMark.ordinal, missing: debugMark.missing,
      agentFallback: debugMark.agentFallback === null ? null : { reason: debugMark.agentFallback.reason },
      checks: debugMark.checks, closing: debugMark.closing,
    } }),
    ...(placement === null ? {} : { placement: {
      workspaceKind: "dir" as const,
      state: placement.state, tip: placement.tip, landedTip: placement.landedTip,
      pending: placement.pending === null ? null : {
        tip: placement.pending.tip, tmp: placement.pending.tmp, aside: placement.pending.aside, dirs: placement.pending.dirs,
      },
      changed: placement.changed, changedTotal: placement.changedTotal,
      unwritable: placement.unwritable, unwritableTotal: placement.unwritableTotal,
      withheld: placement.withheld, watch: placement.watch, detail: placement.detail,
      resolution: placement.resolution, at: placement.at,
    } }),
  };
  const parsed = groupSummarySchema.safeParse(summary);
  if (!parsed.success) return blocked(`group-summary:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * Tester #393(b): the per-group source one request reads, keyed by group id. `/api/control/summary` needs each group
 * twice -- for the summary it answers and for the needs-you flag the overview computes -- so the route hands both
 * readers the same map and each stored group, work and run body is decoded once. Null is an archived group (the
 * overview skips it); a group that refuses by name is never cached, so both readers raise it themselves.
 */
export interface GroupSourceV1 {
  body: ReturnType<typeof groupBody>;
  summary: GroupSummaryV1;
  proposal: BudgetProposalRecord | null;
  workItems: Array<z.infer<typeof workBodySchema>>;
  runs: Array<z.infer<typeof persistedRunSchema> & { active: boolean }>;
  blockers: ReturnType<typeof blockerRows>;
}
export type GroupSourceCache = Map<string, GroupSourceV1 | null>;

/** Stored overview facts share one lazy row snapshot; detail still owns proof/profile admission. */
export function readOverviewGroupSource(store: ControlStore, groupId: string, cache?: GroupSourceCache): GroupSourceV1 | null {
  if (cache !== undefined) { const hit = cache.get(groupId); if (hit !== undefined) return hit; }
  const body = groupBody(store, groupId);
  if (archivedMarkOf(body) !== null) { cache?.set(groupId, null); return null; }
  const snapshot = readGroupSnapshot(store, groupId);
  let canonicalRecords: ReadonlyMap<string, string> | undefined;
  if (body.status !== "clarifying") {
    if (body.planHash === undefined) return blocked("group-plan-missing");
    // Validate-shaped references only; the existing authority reader below still checks every canonical byte/hash.
    const references = controlPlanSchema.parse(JSON.parse(readCanonicalRecord(store, body.planHash)));
    // Tester #442: a task appended after confirm (groupTaskAppend.ts) lives in `body.appendedTasks`, and
    // queries.ts's authority reader checks its contract record too. Missing from this pre-fetch, that hash made
    // readCanonicalRecord refuse the whole group (recovery-blocked) and `needsYou` vanished from the overview.
    const appended = (body as { appendedTasks?: Array<{ originalContractHash?: unknown }> }).appendedTasks ?? [];
    const hashes = sortedUnique([
      body.planHash,
      ...references.tasks.map(task => task.originalContractHash),
      ...appended.flatMap(task => typeof task.originalContractHash === "string" ? [task.originalContractHash] : []),
    ]);
    canonicalRecords = new Map(store.db.prepare("SELECT hash,body FROM execution_snapshots WHERE hash IN (SELECT value FROM json_each(?))").all(JSON.stringify(hashes)).map(row => [String(row.hash), String(row.body)]));
  }
  const summary = readGroupSummaryFromSnapshot(store, groupId, snapshot, canonicalRecords);
  const archived = body.status === "clarifying" ? null : readArchivedPlan(store, groupId, canonicalRecords);
  const plan = archived?.plan ?? null;
  const proposal = plan === null ? null : readBudgetProposal(store, groupId, canonicalRecords);
  const workItems = (plan?.tasks ?? []).map(task => {
    const work = parseSnapshot(workBodySchema, snapshot.decodeWork(task.taskId), `work-item-invalid:${task.taskId}`);
    if (work.workItemId !== task.taskId || work.taskId !== task.taskId || work.kind !== "task") return blocked(`work-item-authority:${task.taskId}`);
    return work;
  });
  const runs = snapshot.runsByRowid.map(row => {
    const run = requireRunProjection(snapshot, row.id);
    if (run.runId !== row.id || run.groupId !== groupId || run.workItemId !== row.work_item_id || run.generation !== row.generation) return blocked(`run-identity:${row.id}`);
    return { ...run, active: row.active === 1 };
  });
  const runById = new Map(runs.map(run => [run.runId, run]));
  for (const work of workItems) {
    if (work.currentRunId == null) continue;
    const run = runById.get(work.currentRunId);
    if (run === undefined) return blocked(`run-missing:${work.currentRunId}`);
    if (run.workItemId !== work.workItemId || run.taskId !== work.taskId || run.phase !== "work") return blocked(`run-work-identity:${run.runId}`);
  }
  const source = { body, summary, proposal, workItems, runs, blockers: blockerRows(store, groupId, snapshot) };
  cache?.set(groupId, source);
  return source;
}

/**
 * Flow engine spec §6.2: a flow run's groups are not cards -- its `work` children are hidden (shown inside the run page),
 * and its parent row is shown by the run page too (Task 16), not as a plan group.
 */
function allGroupIds(store: ControlStore): string[] {
  return store.db.prepare(`SELECT g.id AS id FROM groups g WHERE ${flowRoleSql("g")} IS NULL ORDER BY g.id`).all().map(row => String(row.id));
}
/**
 * Issue 94 review fix: whether an unreadable group's stored body holds a requirement, so the Requirements page can list
 * it. Read from the body, never the id (a CLI-opened requirement is g-<uuid>); null when the body is not even JSON.
 */
function storedRequirementBlock(store: ControlStore, groupId: string): boolean | null {
  try {
    const parsed = JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)?.body)) as unknown;
    return parsed !== null && typeof parsed === "object" && hasRequirementBlock(parsed as { requirement?: unknown });
  } catch { return null; }
}

/** #644 §9.5: the flow role of the named groups only -- a delta must not scan every group to learn which are flow. */
export function withoutFlowGroups(store: ControlStore, groupIds: readonly string[]): string[] {
  if (groupIds.length === 0) return [];
  const flow = new Set(store.db.prepare(`SELECT g.id AS id FROM json_each(?) ids JOIN groups g ON g.id=ids.value WHERE ${flowRoleSql("g")} IS NOT NULL`)
    .all(JSON.stringify(groupIds)).map(row => String(row.id)));
  return groupIds.filter(groupId => !flow.has(groupId));
}

function readGroupOwnedCanonicalRecord(store: ControlStore, groupId: string, hash: string): string {
  const row = store.db.prepare("SELECT group_id FROM execution_snapshots WHERE hash=?").get(hash);
  if (!row || String(row.group_id) !== groupId) return blocked("canonical-record-owner");
  return readCanonicalRecord(store, hash);
}

export function readControlSummary(
  store: ControlStore,
  epoch: string,
  sinceChangeSeq: number | null,
  forceComplete = false,
  cache?: GroupSourceCache,
): ControlSummaryV1 {
  return withReadScope(store, () => readControlSummaryScoped(store, epoch, sinceChangeSeq, forceComplete, cache));
}

function readControlSummaryScoped(
  store: ControlStore,
  epoch: string,
  sinceChangeSeq: number | null,
  forceComplete: boolean,
  cache?: GroupSourceCache,
): ControlSummaryV1 {
  const state = readProjectionState(store);
  if (forceComplete || sinceChangeSeq === null) {
    return summarizeGroups(store, epoch, allGroupIds(store), state.changeSeq, true, cache);
  }
  const changes = readProjectionChanges(store, sinceChangeSeq);
  const groupIds = changes.resetRequired ? allGroupIds(store) : withoutFlowGroups(store, changes.groups.map(group => group.groupId));
  // #670 spec R2.13: a delta names the groups orphan GC deleted since the cursor (they have no row left to list).
  return summarizeGroups(store, epoch, groupIds, changes.changeSeq, changes.resetRequired, cache, changes.deletedGroupIds);
}

/** Open membership is derived from the same archive mark as V1, without loading historical group snapshots. */
/**
 * `continuation`: the caller has proven the cursor's generation is current (openCursor.ts), so no write since `since`
 * escaped the journal -- the indexed mode may then answer a delta too (open-deltas spec §3). Without it, as before.
 */
export function readOpenGroupSummary(store: ControlStore, epoch: string, since: number | null, cache: GroupSourceCache, mode?: "verified-membership-snapshot", continuation = false) {
  return withReadScope(store, () => readOpenGroupSummaryScoped(store, epoch, since, cache, mode, continuation));
}

function readOpenGroupSummaryScoped(store: ControlStore, epoch: string, since: number | null, cache: GroupSourceCache, mode: "verified-membership-snapshot" | undefined, continuation: boolean) {
  const { changeSeq } = readProjectionState(store);
  // #670 spec R3.7: the journal's own answer decides coverage, so a cursor older than the removed list's window resets.
  const changes = since === null ? null : readProjectionChanges(store, since);
  const covered = changes !== null && !changes.resetRequired;
  // The journal's changed ids since the cursor, flow groups left out (they are never cards, so never "removed").
  const changed = covered ? withoutFlowGroups(store, changes.groups.map(group => group.groupId)) : null;
  // Numeric v1 cursors cannot prove continuity after unjournaled repair. The opt-in reader is replacement-only: it always
  // answers the whole open set (reset), but still names what the journal says left it since the cursor (#644 §9.6), so a
  // client holding terminal groups can tell something turned terminal.
  // A continuation classifies each changed id live, so it never needs the index; the index serves resets only.
  const indexedMode = mode === "verified-membership-snapshot";
  const reset = (indexedMode && !continuation) || !covered;
  const indexed = indexedMode && reset ? indexedOpenMembershipIds(store) : null;
  const groupIds = indexed ?? liveOpenGroupIds(store, reset ? null : changed);
  const members = new Set(groupIds);
  return {
    summary: summarizeGroups(store, epoch, groupIds, changeSeq, reset, cache),
    groupIds,
    removedGroupIds: changed?.filter(groupId => !members.has(groupId)) ?? [],
    /** #670 spec R2.13: groups orphan GC deleted since a covered cursor; a client drops them from every map. */
    deletedGroupIds: covered ? changes!.deletedGroupIds : [],
  };
}

function liveOpenGroupIds(store: ControlStore, changed: readonly string[] | null): string[] {
  const rows = changed === null
    ? store.db.prepare(`SELECT g.id, ${openMembershipMarkSql} AS mark
        FROM groups g WHERE ${flowRoleSql("g")} IS NULL ORDER BY g.id`).all()
    : store.db.prepare(`SELECT g.id, ${openMembershipMarkSql} AS mark
        FROM json_each(?) ids JOIN groups g ON g.id=ids.value WHERE ${flowRoleSql("g")} IS NULL`).all(JSON.stringify(changed));
  const groupIds: string[] = [];
  for (const row of rows) {
    const id = String(row.id);
    const membership = openMembershipKind(row.mark, () => JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)?.body)));
    if (membership === "open" || membership === "diagnostic") groupIds.push(id);
  }
  return groupIds;
}

function summarizeGroups(store: ControlStore, epoch: string, groupIds: readonly string[], changeSeq: number, resetRequired: boolean, cache?: GroupSourceCache, deletedGroupIds: readonly string[] = []): ControlSummaryV1 {
  // Issue 94: a group whose stored body does not parse is listed by id and parse error instead of failing every
  // group's summary. Tester #298 (follow-up J): so is a group any other stored fact of which refuses while it is read
  // (a run's body, run-invalid:<run>:..., a proposal), with the refusal's detail verbatim. Anything else -- an error that
  // is not a recovery-blocked refusal, or the summary's own schema below -- still refuses the whole read.
  const groups: GroupSummaryV1[] = [], unreadable: Array<{ groupId: string; reason: string; requirement: boolean | null }> = [];
  for (const groupId of sortedUnique(groupIds)) {
    try {
      // Tester #393(b): with a request-scoped cache, the group the overview will also read is read here once. An
      // archived group (null) is not read by the overview, so its summary comes from the ordinary reader. The
      // overview's source reader checks identities the summary does not (a run or work item whose stored owner
      // disagrees); a group it refuses is still the summary's to answer, so a refusal falls back to the ordinary
      // reader rather than turning a readable group into `unreadable` -- the overview keeps its own stricter answer.
      let shared: GroupSourceV1 | null | undefined;
      if (cache !== undefined) {
        try { shared = readOverviewGroupSource(store, groupId, cache); }
        catch (error) { if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error; }
      }
      groups.push(shared === undefined || shared === null ? readGroupSummary(store, groupId) : shared.summary);
    }
    catch (error) {
      if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
      unreadable.push({ groupId, reason: error.detail ?? error.code, requirement: storedRequirementBlock(store, groupId) });
    }
  }
  const view = {
    schema: "orca-control-summary-v1" as const,
    epoch,
    changeSeq,
    resetRequired,
    dispatchBlocked: store.dispatchBlocked,
    groups,
    ...(unreadable.length === 0 ? {} : { unreadable }),
    ...(deletedGroupIds.length === 0 ? {} : { deletedGroupIds: [...deletedGroupIds] }),
  };
  const parsed = controlSummarySchema.safeParse(view);
  if (!parsed.success) return blocked(`control-summary:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

function validateExecutionSnapshot(
  store: ControlStore,
  groupId: string,
  graphVersion: number,
  proposal: ReturnType<typeof readBudgetProposal>,
  plan: ReturnType<typeof readArchivedPlan>["plan"],
): ExecutionSnapshotV1 | null {
  if (proposal.state !== "confirmed") return null;
  if (!proposal.executionSnapshotHash || !proposal.profiles || !proposal.budgetMode) return blocked("confirmed-proposal-incomplete");
  const canonicalJson = readGroupOwnedCanonicalRecord(store, groupId, proposal.executionSnapshotHash);
  const parsed = executionSnapshotSchema.safeParse(parseJson(canonicalJson, "execution-snapshot-invalid"));
  // Handoff delivery plan deviation D-SNAP: a settled task allocation's amount is the ledger's, not a drift.
  const settledShape = frozenAllocationShape(proposal.allocations);
  const proposalAllocations = proposal.allocations.map(({ state: _state, ...allocation }) => settledShape(allocation));
  if (!parsed.success || canonicalBytes(parsed.data).toString("utf8") !== canonicalJson
    || sha256Canonical(parsed.data) !== proposal.executionSnapshotHash
    || parsed.data.groupId !== groupId || parsed.data.planHash !== proposal.planHash
    || parsed.data.graphVersion !== graphVersion || parsed.data.proposalVersion !== proposal.proposalVersion
    || parsed.data.budgetMode !== proposal.budgetMode
    || canonicalBytes(parsed.data.contextPolicy).compare(canonicalBytes(proposal.contextPolicy)) !== 0
    || canonicalBytes(parsed.data.profiles).compare(canonicalBytes(proposal.profiles)) !== 0
    || canonicalBytes(parsed.data.allocations.filter(a => a.ownerKind !== "reserve").map(settledShape)).compare(canonicalBytes(proposalAllocations.filter(a => a.ownerKind !== "reserve"))) !== 0) {
    return blocked("execution-snapshot-identity");
  }
  // Agent selection spec §6.4 step 4: the group's reconcile slot is the snapshot's.
  const storedReconcile = (groupBody(store, groupId) as { reconcileSlot?: unknown }).reconcileSlot ?? null;
  if (canonicalBytes(storedReconcile).compare(canonicalBytes(parsed.data.agents.reconcile)) !== 0) return blocked("execution-snapshot-agents");
  // Limits and residual reserve may change after confirmation. Frozen grants
  // remain exact above; mutable accounting must independently conserve capacity.
  const live = groupBody(store, groupId).ledger;
  if (canonicalBytes(live.explicitUnallocatedReserve).compare(canonicalBytes(proposal.explicitUnallocatedReserve)) !== 0) return blocked("live-reserve-identity");
  if (!live.usageUnknown) for (const dimension of ["tokens", "activeMs", "attempts", "sessions"] as const) {
    if(dimension==="tokens"&&live.groupLimit.tokens===null){if(live.explicitUnallocatedReserve.tokens!==null||live.budgetDeficit.tokens!==0)return blocked("live-ledger-conservation");continue;}
    const occupied = BigInt(live.used[dimension]) + BigInt(live.committedRemaining[dimension]);
    const ceiling = BigInt(live.groupLimit[dimension]!);
    const reserve = occupied < ceiling ? ceiling - occupied : 0n;
    const deficit = occupied > ceiling ? occupied - ceiling : 0n;
    if (BigInt(live.explicitUnallocatedReserve[dimension]!) !== reserve || BigInt(live.budgetDeficit[dimension]) !== deficit) return blocked("live-ledger-conservation");
  }
  const tasks = new Map(plan.tasks.map(task => [task.taskId, task]));
  for (const ref of parsed.data.derivedContracts) {
    const task = tasks.get(ref.taskId);
    if (!task) return blocked("derived-contract-task");
    const recordJson = readCanonicalRecord(store, ref.derivedContractHash);
    const record = derivedContractRecordSchema.safeParse(parseJson(recordJson, "derived-contract-invalid"));
    if (!record.success || canonicalBytes(record.data).toString("utf8") !== recordJson
      || record.data.originalContractHash !== task.originalContractHash
      || record.data.proposalVersion !== proposal.proposalVersion) return blocked("derived-contract-identity");
    const contract = taskContractSchema.safeParse(parseJson(record.data.contractCanonicalJson, "derived-contract-payload-invalid"));
    const original = taskContractSchema.safeParse(parseJson(task.originalContractCanonicalJson, "original-contract-invalid"));
    const work = parsed.data.allocations.find(row => row.ownerKind === "task" && row.ownerId === ref.taskId && row.bucket === "work");
    const handoff = parsed.data.allocations.find(row => row.ownerKind === "task" && row.ownerId === ref.taskId && row.bucket === "handoff");
    if (!contract.success || !original.success || canonicalBytes(contract.data).toString("utf8") !== record.data.contractCanonicalJson
      || contract.data.objective.taskId !== ref.taskId || !work || !handoff
      || canonicalBytes(record.data.confirmedGrant.work).compare(canonicalBytes(work.amount)) !== 0
      || canonicalBytes(record.data.confirmedGrant.handoff).compare(canonicalBytes(handoff.amount)) !== 0) {
      return blocked("derived-contract-cross-record");
    }
    // Off-plan writes spec W2: a v4 task's frozen siblings are denied in its contract, as deriveContract denies them.
    let expectedContract: z.infer<typeof taskContractSchema>;
    // A frozen claim the contract cannot hold (a repository it has no entry for) is a forged derivation here.
    try { expectedContract = denySiblingClaims(structuredClone(original.data), offPlanEntryOf(parsed.data, ref.taskId)); }
    catch { return blocked("derived-contract-forged"); }
    expectedContract.executionPolicy = {
      ...expectedContract.executionPolicy,
      tokenBudget: work.amount.tokens,
      totalRuntimeBudgetMs: work.amount.activeMs,
      maxAttempts: work.amount.attempts,
      perAttemptTimeoutMs: derivedPhaseTimeoutMs(expectedContract.executionPolicy.perAttemptTimeoutMs, work.amount.activeMs),
      partialOutcomeRecoveryWindowMs: Math.min(expectedContract.executionPolicy.partialOutcomeRecoveryWindowMs, handoff.amount.activeMs),
    };
    if (canonicalBytes(contract.data).compare(canonicalBytes(expectedContract)) !== 0) return blocked("derived-contract-forged");
  }
  return parsed.data;
}

/** The six frozen fields of `record` are byte-for-byte `entry`'s (its taskId aside). */
function sameFrozen(record: unknown, entry: { taskId: string } & Record<string, unknown>): boolean {
  const { taskId: _taskId, ...expected } = entry;
  try { return canonicalBytes(frozenWorkAgent(record)).equals(canonicalBytes(expected)); }
  catch { return false; }
}


/** Labels and progress spec §4.1 (§8 R18): ccloop's status as the step the panel shows. */
const STEP_OF = {
  queued: "queued", planning: "plan", executing: "execute", verifying: "verify",
  succeeded: "succeeded", blocked_waiting_human: "blocked_waiting_human", exhausted: "exhausted", cancelled: "cancelled", failed: "failed",
} as const satisfies Record<RunProgress["status"], NonNullable<WorkItemProgressV1["step"]>>;

/**
 * Labels and progress spec §4.1 (§8 R11, R18): one run's progress as its work item shows it. The attempt's two numbers
 * come from ccloop's one snapshot and are never mixed with Orca's grant. Tokens are judged per run, in the run's own
 * bucket: null when that bucket's usage is unknown or the run overran; before the first usage event they are 0 of the
 * grant, a real 0 -- ccloop reports usage at phase end (the UI says so).
 */
export function progressOfRun(
  run: Pick<z.infer<typeof persistedRunSchema>, "runId" | "phase" | "grant" | "cumulative" | "unknown" | "breaches" | "progress">,
): WorkItemProgressV1 {
  const bucket = run.phase === "handoff" ? "handoff" : "work";
  const reported = run.progress ?? null;
  return {
    runId: run.runId,
    step: reported === null ? null : STEP_OF[reported.status],
    attempt: reported === null ? null : { current: reported.currentAttempt, max: reported.attemptsUsed + reported.attemptsRemaining },
    tokens: run.unknown[bucket] || run.breaches.length > 0 ? null : { used: run.cumulative[bucket].tokens, grant: run.grant[bucket].tokens },
    lastTransitionAt: reported?.lastTransitionAt ?? null,
  };
}

/**
 * §8 R10: the current run is the work item's currentRunId -- the view has already proved it is the task's newest run by
 * rowid -- or none. No "last of lineageRunIds" fallback: lineage is sorted by id, not by age.
 */
function currentProgress(snapshot: GroupReadSnapshot, currentRunId: string | null): WorkItemProgressV1 | null {
  if (currentRunId === null) return null;
  const row = snapshot.runById.get(currentRunId);
  if (!row) return blocked(`work-item-current-run:${currentRunId}`);
  // Tester #348: a current run the schema refuses has no progress to show; its task names it (unreadableRuns). One that is
  // not even JSON still refuses the group, as before: its state is unreadable to categoryOf too (and to the summary).
  const decoded = runDecode(snapshot, currentRunId);
  if ("run" in decoded) return progressOfRun(decoded.run);
  return snapshot.decodeRun(currentRunId)?.ok === false ? blocked(decoded.unreadable) : null;
}

/**
 * Loop plans spec §3.3, §4.1; panel i18n spec §3.1: the fields the task's card is built from. The recipe must re-expand
 * to the contract bytes the task carries (repoPath excepted: it is the stored contract's own, Drafter finding F9). A
 * registry that no longer does -- a plan's text edited instead of versioned, spec §2.2 -- blocks the task by name rather
 * than showing a plan that is not the one that runs.
 */
function taskPlanView(
  task: ReturnType<typeof readArchivedPlan>["plan"]["tasks"][number],
  body: { loopVersion?: number; planChanged?: true; observedPathsVersion?: number },
  importedContractHash: string | undefined,
  frozenSkillNames: string[] | undefined,
): { loopPlan: WorkItemViewV1["loopPlan"]; objective: WorkItemViewV1["objective"] } {
  const contract = parseStored(taskContractSchema, task.originalContractCanonicalJson, `original-contract-invalid:${task.taskId}`);
  const objective = { goal: contract.objective.goal, successCondition: contract.objective.successCondition };
  if (task.loop === undefined) return { loopPlan: null, objective };
  // effectivePlanTask already proved a path overlay against the original recipe and its observed run evidence.
  if (!recipeExpandsTo(task.taskId, contract.context.repoPath, task.loop, task.originalContractCanonicalJson)
    && !(body.observedPathsVersion !== undefined && body.observedPathsVersion > 0)) return blocked(`loop-plan-recipe-mismatch:${task.taskId}`);
  // The recipe re-expanded, so its plan version exists. Panel i18n spec §3.1: the contract's own file cap, and whether the
  // version has a discipline line; the words are the panel's.
  const plan = loopPlanDefinition(task.loop.planId, task.loop.planVersion)!;
  return {
    objective,
    loopPlan: {
      planId: task.loop.planId, planVersion: task.loop.planVersion, chosenBy: task.loop.chosenBy,
      chosenByLabel: task.loop.chosenBy === "labels" ? choosePlanByLabels(task.labels ?? []).label : null,
      // "Changed" means the contract was changed at some point (H12: it stays so after a change back to the imported one),
      // or is not the imported one (an amendment written without the flag). A budget-only change writes the same bytes.
      amended: body.planChanged === true || task.originalContractHash !== importedContractHash, loopVersion: body.loopVersion ?? 0,
      inputs: task.loop.inputs, maxFiles: contract.safetyPolicy.maxFilesTouched, hasDiscipline: plan.discipline !== null,
      documentChecks: plan.documentChecks,
      // Syncskill integration spec §10.4: omitted when the recipe has none, so a view without skills keeps its bytes.
      ...(task.loop.skills === undefined ? {} : { skills: task.loop.skills }),
      // §4.6: once the group is confirmed, the names the task's skill set froze to (a profile's members at that moment).
      ...(frozenSkillNames === undefined ? {} : { frozenSkillNames }),
    },
  };
}

function workViews(
  store: ControlStore,
  groupId: string,
  plan: ReturnType<typeof readArchivedPlan>["plan"],
  snapshot: ExecutionSnapshotV1 | null,
  imported: ReturnType<typeof readArchivedPlan>["plan"],
  readSnapshot: GroupReadSnapshot,
  unreadable: readonly UnreadableRun[],
): WorkItemViewV1[] {
  const runs = readSnapshot.runsByRowid;
  // Retry work top-up spec 2026-11-06 §2 "The board": one read of the group's top-ups, oldest first.
  const topUps = groupTopUps(store, groupId);
  const derivedByTask = new Map(snapshot?.derivedContracts.map(contract => [contract.taskId, contract.derivedContractHash]) ?? []);
  if (snapshot && (derivedByTask.size !== plan.tasks.length || plan.tasks.some(task => !derivedByTask.has(task.taskId)))) {
    return blocked("execution-snapshot-task-set");
  }
  // #296: the view's workItems stay in the canonical taskId order this schema (`set-not-canonically-sorted`) pins. The Web
  // table already orders them by the dependency layout (`ebaae764`); semantic consumers (estimate, review fix) use
  // planOrder.ts instead of this serialization order.
  return plan.tasks.map(task => {
    const row = readSnapshot.workById.get(task.taskId);
    if (!row) return blocked(`work-item-missing:${task.taskId}`);
    const body = parseSnapshot(workBodySchema, readSnapshot.decodeWork(task.taskId), `work-item-invalid:${task.taskId}`);
    validateRetryGrantSource(store, groupId, body, { store, groupId, runsByRowid: readSnapshot.runsByRowid, decodeRun: id => decodedValue(readSnapshot.decodeRun(id)) });
    const contract = body.contract as { contentAddressedHash?: unknown };
    // Agent selection spec §6.4 step 4 (§12 I3): a draft has no configHash; a confirmed work item carries exactly the snapshot's selection.
    const frozenEntry = snapshot?.agents.tasks.find(entry => entry.taskId === task.taskId) ?? null;
    // Off-plan writes W4 (#346, Task 6 fix round 1): an `--after` edge only as retry-task writes it -- another task of the
    // group, not already a plan edge, and no longer in the task's frozen entry (the retry dropped its claims).
    const after = body.afterDependsOn ?? [];
    const afterValid = after.every(id => id !== task.taskId && plan.tasks.some(other => other.taskId === id) && !task.dependencyTaskIds.includes(id)
      && snapshot !== null && !offPlanEntryOf(snapshot, task.taskId).some(sibling => sibling.siblingId === id));
    if (snapshot === null ? body.configHash !== null : frozenEntry === null || !sameFrozen(body, frozenEntry)) return blocked(`work-item-agent:${task.taskId}`);
    if (body.workItemId !== task.taskId || body.taskId !== task.taskId
      || body.targetVersion !== task.targetVersion
      || body.originalContractHash !== task.originalContractHash
      || contract?.contentAddressedHash !== task.originalContractHash
      || (snapshot !== null && body.derivedContractHash !== derivedByTask.get(task.taskId))
      || !afterValid || sortedUnique(body.dependsOn).join("\0") !== sortedUnique([...task.dependencyTaskIds, ...after]).join("\0")) return blocked(`work-item-authority:${task.taskId}`);
    const taskRuns = runs.filter(run => String(run.work_item_id) === task.taskId);
    const persistedRunIds = taskRuns.map(run => String(run.id));
    if (taskRuns.length > 0) {
      if (!body.lineageRunIds || body.currentRunId === undefined || body.currentRunId === null
        || new Set(body.lineageRunIds).size !== body.lineageRunIds.length
        || sortedUnique(body.lineageRunIds).join("\0") !== sortedUnique(persistedRunIds).join("\0")
        || body.currentRunId !== persistedRunIds.at(-1)) return blocked(`work-item-run-lineage:${task.taskId}`);
      const activeRunIds = taskRuns.filter(run => Number(run.active) === 1).map(run => String(run.id));
      if (activeRunIds.length > 1 || (activeRunIds.length === 1 && body.currentRunId !== activeRunIds[0])) {
        return blocked(`work-item-active-run:${task.taskId}`);
      }
    } else if (body.currentRunId !== undefined && body.currentRunId !== null || (body.lineageRunIds?.length ?? 0) > 0) {
      return blocked(`work-item-run-without-row:${task.taskId}`);
    }
    if (body.pendingRunId && persistedRunIds.includes(body.pendingRunId)) return blocked(`work-item-pending-run:${task.taskId}`);
    const lineage = body.lineageRunIds ?? [];
    const status: WorkItemViewV1["status"] = body.status === "running" ? "active" : body.status === "done" ? "completed" : body.status;
    // Spec §2.5: the one computation of a task's labels (labels.ts), from the work item's layer and the archived plan.
    const labelState = readTaskLabelState(body);
    const effective = effectiveTaskLabels(labelState, task.labels);
    const view: WorkItemViewV1 = {
      tokenAccountingMode: hasOptionalTaskPolicy(store, groupId, task.taskId) ? "optional-v1" : "finite-legacy",
      taskId: task.taskId, status, dependencyTaskIds: [...task.dependencyTaskIds], targetVersion: task.targetVersion,
      configHash: body.configHash, agent: frozenEntry?.agent ?? null, agentProvenance: frozenEntry?.agentProvenance ?? null,
      originalContractHash: task.originalContractHash,
      derivedContractHash: body.derivedContractHash,
      currentRunId: body.currentRunId ?? null, pendingRunId: body.pendingRunId ?? null,
      lineageRunIds: sortedUnique(lineage),
      labels: effective.labels, labelsProvenance: effective.provenance, labelsVersion: labelState.version,
      progress: currentProgress(readSnapshot, body.currentRunId ?? null),
      category: categoryOf(readSnapshot, body),
      ...taskPlanView(task, body, imported.tasks.find(entry => entry.taskId === task.taskId)?.originalContractHash, snapshot?.skills?.find(entry => entry.taskId === task.taskId)?.names),
      ...topUpsView(topUps, task.taskId),
      // Tester follow-up G spec §1.2: the task's no-change record (who decided, the ordinal); omitted when it has none.
      ...noChangeView((body as { noChangeCompletion?: unknown }).noChangeCompletion),
      ...budgetStateView(store, groupId, body),
      // Tester #348 / read-degrade spec D2: this task's unreadable runs (runViews' verdict), and why; absent when every one reads.
      ...((mine) => mine.length === 0 ? {} : { unreadableRuns: mine.map(({ runId, reason }) => ({ runId, reason })) })(unreadable.filter(entry => entry.taskId === task.taskId)),
    };
    // Tester #230: the driver blocks the run alone and leaves the stored work item `running` (scheduling, close-run and
    // recovery read that), so a person reads the task as blocked when its current run is -- the brief's count and the
    // Board's word (web runFacts `shownWorkStatus`, #117) already say so. Only the view's word moves, in place and after
    // every read that may refuse (a refusal and the key order stay as they were); the store does not.
    if (view.status === "active" && view.category === "blocked") view.status = "blocked";
    return view;
  });
}

/** Tester #479: ready tasks of the group whose dependencies are met and that no active run holds (claimable but for budget). */
function readyUnclaimedTasks(store: ControlStore, groupId: string): number {
  let count = 0;
  for (const row of store.db.prepare("SELECT id,body FROM work_items WHERE group_id=?").all(groupId)) {
    const work = JSON.parse(String(row.body)) as { kind?: string; status?: string; dependsOn?: string[] };
    if (work.kind !== "task" || work.status !== "ready") continue;
    if (store.db.prepare("SELECT 1 FROM runs WHERE group_id=? AND work_item_id=? AND active=1").get(groupId, String(row.id)) !== undefined) continue;
    if ((work.dependsOn ?? []).every((id) => dependencyReady(store, groupId, id))) count++;
  }
  return count;
}

const noChangeCompletionSchema = z.object({ runId: idSchema, ordinal: safeInteger.positive(), decidedBy: z.string().min(1), at: safeInteger, why: z.string().nullable() }).strict();
function noChangeView(value: unknown): { noChangeCompletion?: z.infer<typeof noChangeCompletionSchema> } {
  if (value === undefined) return {};
  const parsed = noChangeCompletionSchema.safeParse(value);
  return parsed.success ? { noChangeCompletion: parsed.data } : blocked("work-item-no-change-invalid");
}

/** Tester follow-up G spec §2.3-§2.5: the task's budget state; absent when the work item has none of it. */
function budgetStateView(store: ControlStore, groupId: string, body: Record<string, unknown>): { budgetState?: NonNullable<WorkItemViewV1["budgetState"]> } {
  const keys = ["tokenIntent", "overExpectation", "usagePause", "usageStopped", "groupCapStop"];
  const hasBudgetState = keys.some(key => body[key] !== undefined);
  if (!hasBudgetState && typeof body.allowancePredecessorRunId !== "string") return {};
  const exits = ceilingStopExits(store, groupId, body);
  const wait = budgetWaitOf(store, groupId, String(body.taskId ?? ""), body, exits);
  if (!hasBudgetState && wait === null) return {};
  return { budgetState: {
    hardCapTokens: hardCapOf(body),
    overExpectation: (body.overExpectation ?? null) as never,
    // Tester #295 residue (follow-up K): `restartsFresh` when continue would start the task afresh; absent otherwise.
    usagePause: (body.usagePause === undefined ? null : continueRestartsFresh(store, body) ? { ...(body.usagePause as object), restartsFresh: true } : body.usagePause) as never,
    usageStopped: (body.usageStopped ?? null) as never, groupCapStop: (body.groupCapStop ?? null) as never,
    // Tester #432: whether any task of the group is claimable now (the driver's own test), beside a stop only -- the stop's
    // "continue the group's ready tasks" exit is named only when there is one.
    ...(body.usageStopped === undefined ? {} : { groupHasClaimableTask: nextClaimableTask(store, groupId) !== null }),
    ...(exits === null ? {} : { ceilingStop: { runId: exits.runId, next: exits.next } }),
    ...(wait === null || wait.next.length === 0 ? {} : { next: wait.next }),
    ...(wait?.alternatives === undefined ? {} : { alternatives: wait.alternatives }),
    ...(wait?.raiseScope === undefined ? {} : { raiseScope: wait.raiseScope }),
    ...(wait?.detail === undefined ? {} : { budgetWaitDetail: wait.detail }),
    ...(wait?.fundingWait === undefined ? {} : { fundingWait: wait.fundingWait }),
  } };
}

/** The next actions for group show, group brief and the board. */
export function budgetWaitOf(store: ControlStore, groupId: string, taskId: string, work: Record<string, unknown> | undefined, exits?: CeilingStopExits | null):
  { cause: BudgetWaitCause; next: string[]; alternatives?: string[]; detail?: string; raiseScope?: "parked-tasks" | "group-forecast"; fundingWait?: NonNullable<WorkItemViewV1["budgetState"]>["fundingWait"] } | null {
  if (work?.status === "ready" && typeof work.allowancePredecessorRunId === "string") {
    const stopped = exits === undefined ? ceilingStopExits(store, groupId, work) : exits;
    return stopped === null ? null : { cause: stopped.readyFunding?.cause ?? "grant-exhausted", next: stopped.next,
      ...(stopped.alternatives === undefined ? {} : { alternatives: stopped.alternatives }),
      ...(stopped.detail === undefined ? {} : { detail: stopped.detail }),
      ...(stopped.readyFunding?.fundingWait === undefined ? {} : { fundingWait: stopped.readyFunding.fundingWait }) };
  }
  const capWait = () => groupCapWait(store, groupId);
  const cause = budgetWaitCause(work, capWait);
  if (cause === null) return null;
  if (cause === "usage-stopped") return { cause, next: [personTaskRetry(groupId, taskId)] };
  if (exits === undefined) exits = ceilingStopExits(store, groupId, work!);
  const accept = exits?.accept == null ? [] : [exits.accept];
  if (cause === "usage-paused") return { cause, next: [`orca task decide-usage ${groupId} ${taskId} --decision continue`,
    `orca task decide-usage ${groupId} ${taskId} --decision stop`, ...accept] };
  const wait = capWait();
  const action = groupCapAction(wait);
  return { cause, ...(cause === "group-cap-waiting" ? { next: [], ...(accept.length === 0 ? {} : { alternatives: accept }) } : { next: action === null ? accept : [action, ...accept] }),
    ...(wait?.detail === undefined ? {} : { detail: wait.detail }),
    ...(wait?.raiseScope == null ? {} : { raiseScope: wait.raiseScope }) };
}

type BudgetWaitCause = "usage-paused" | "usage-stopped" | "group-cap-reached" | "group-cap-waiting" | "spend-cap-reached" | "group-cap-unverified" | "grant-exhausted";

/** Live reservations and already funded tasks recheck automatically. */
function budgetWaitCause(work: { status?: unknown; usagePause?: unknown; usageStopped?: unknown; groupCapStop?: unknown } | undefined,
  capWait: () => GroupCapWait | null): BudgetWaitCause | null {
  if (work?.status !== "blocked") return null;
  if (work.usagePause !== undefined) return "usage-paused";
  if (work.usageStopped !== undefined) return "usage-stopped";
  if (work.groupCapStop === undefined) return null;
  switch (capWait()?.state) {
    case "releasable":
    case "continues": return "group-cap-waiting";
    case "limit": return "group-cap-reached";
    case "spend-cap": return "spend-cap-reached";
    default: return "group-cap-unverified";
  }
}

/** The task's top-up lines (spec §2 "The board"); absent when it has none, so a view without one is as it was. */
function topUpsView(rows: readonly TopUpRow[], taskId: string): { topUps?: NonNullable<WorkItemViewV1["topUps"]> } {
  // Tester follow-up E §8: a fresh-start credit is not work anyone added (the task-retried activity records it).
  const mine = rows.filter(row => row.workItemId === taskId && row.kind !== "fresh-start").map(row => ({ amount: row.amount, by: row.by, at: row.at, fromRunId: row.fromRunId }));
  return mine.length === 0 ? {} : { topUps: mine };
}

function runArtifactEvidenceIds(store: ControlStore, runId: string, run: PersistedRun): string[] {
  const row = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
  if (!row) return blocked("run-row-missing");
  return evidenceRefs(store, runId, String(row.group_id), run).map(ref => ref.evidenceId);
}

/** Tester D19: the installation and model the run was frozen with; omitted when it carries no frozen selection. */
function runAgentView(run: unknown): Pick<RunViewV1, "agent"> {
  const agent = (run as { agent?: { agent?: unknown; model?: unknown } | null }).agent;
  if (agent == null || typeof agent.agent !== "string") return {};
  return { agent: { installation: agent.agent, model: typeof agent.model === "string" && agent.model !== "" ? agent.model : null } };
}

function profileView(binding: z.infer<typeof executionProfileAuthoritySchema>): RunViewV1["profile"] {
  return { profileId: binding.profileId, profileHash: binding.profileHash };
}

function sameBinding(binding: z.infer<typeof executionProfileAuthoritySchema>, expected: RunViewV1["profile"], workKind: z.infer<typeof executionProfileAuthoritySchema>["workKind"]): boolean {
  // #381 ruling 7: the one comparison. Both sides are frozen records written from one another, so no alias is needed here.
  return binding.workKind === workKind && binding.profileId === expected.profileId && sameProfileHash(binding.profileHash, expected.profileHash);
}

function validAccounting(run: z.infer<typeof persistedRunSchema>): boolean {
  for (const bucket of ["work", "handoff"] as const) {
    for (const dimension of ["tokens", "activeMs", "attempts", "sessions"] as const) {
      // Tester follow-up I (seat K; the dogfood run's 423 on g-28d9b560): before the fix, settling an expectation-model run's
      // unknown usage by charge-remaining-grant stored its work token remainder as 0 beside its null grant.
      // That one shape is read: it comes only from that writer, its settlement marker -- checked next, against the ceiling,
      // the usage events and the ledger receipt (hasValidUsageSettlement) -- states the booking, and the remainder carries no
      // meaning of its own once the usage is settled. Anything else (no marker, another method, no ceiling) still refuses.
      if (bucket === "work" && dimension === "tokens" && run.grant.work.tokens === null && run.remaining.work.tokens === 0 && boundingCeilingOf(run) !== null
        && run.usageSettlement?.method === "remaining-grant") continue;
      // Same class (found by seat K, tester follow-up I): a proved-zero settlement (#215) charges nothing and gives the whole
      // reservation back, so it empties the remainder by design -- the shape hasValidUsageSettlement requires of it -- while
      // the run's cumulative stays what was observed. Read as stored, every dimension 0.
      if (run.usageSettlement?.method === "known-zero" && run.remaining[bucket][dimension] === 0) continue;
      if (run.remaining[bucket][dimension] !== (run.grant[bucket][dimension]===null?null:Math.max(run.grant[bucket][dimension]! - run.cumulative[bucket][dimension], 0))) return false;
    }
  }
  return true;
}

/**
 * Tester #512: a run the driver settled normally used to display as `settled-recoverable` whenever it carried a
 * recoverable checkpoint, the same string as a handoff/ceiling stop that really is continuable. The state column then
 * said nothing (8 of 9 runs in one group read identically while only one needed work), and `run show` printed it beside
 * `run-settled {"outcome":"succeeded"}`. A persisted `settled` is a normal success and says so; `recoverable` stays a
 * separate field.
 */
function displayRunState(run: z.infer<typeof persistedRunSchema>): RunViewV1["state"] {
  switch (run.state) {
    case "claimed": case "starting": return "starting";
    case "accepted": return "running";
    case "unknown": case "attempt-unknown": case "attempt-proof-invalid": case "failed-before-provider":
    case "settled-recoverable": case "settled-restartable": case "settled-unrecoverable": case "settled-failed": return run.state;
    case "settled": return "settled-succeeded";
    case "start-pending": return "starting";
    case "collected": case "landed": case "reconciling": case "blocked": return run.state;
  }
}

/**
 * Handoff delivery spec §13.1 C-4, §13.2 I-5 (controller ruling 2026-09-25): a run the person may
 * continue from is one a handoff stopped -- persisted `settled-recoverable` with a committed
 * checkpoint whose result is `partial` -- and whose remaining work grant still has something left
 * in every dimension. `registerContinuation` (continuation.ts:169) refuses the whole batch with
 * `budget-overrun` the moment one selected predecessor has an exhausted dimension, so offering it
 * here would be a dead end. A run the driver settled normally (persisted `settled`, recoverable,
 * checkpoint `complete`) displays as `settled-succeeded` and its task is done; it must never be
 * offered for continuation.
 *
 * Final fix wave (FR-C1, controller ruling 2026-09-25): and it must still be the task's parked run -- the
 * work item's `currentRunId` and `status: "held"`, the two conditions `assertPredecessor`
 * (continuation.ts) requires. A predecessor that was already continued keeps its persisted
 * `settled-recoverable` and `partial` checkpoint forever, so without these it would be offered again
 * after any later handoff-stop, and the panel's batch would be refused whole.
 */
function continuableRun(store: ControlStore, run: z.infer<typeof persistedRunSchema>, snapshot: GroupReadSnapshot): boolean {
  if(run.mode!==undefined||run.recoveryOf!==undefined)return false;
  if (run.state !== "settled-recoverable") return false;
  const workRow = snapshot.workById.get(run.workItemId);
  if (workRow === undefined) return false;
  const work = parseSnapshot(workBodySchema, snapshot.decodeWork(run.workItemId), `run-work-invalid:${run.runId}`);
  if (work.currentRunId !== run.runId || work.status !== "held") return false;
  if (dimensions.some((dimension) => run.remaining.work[dimension] !== null && run.remaining.work[dimension]! <= 0)) return false;
  const row = store.db.prepare("SELECT body FROM checkpoints WHERE id=? AND run_id=?").get(run.checkpointId, run.runId);
  return row !== undefined && (parseJson(row.body, `checkpoint-invalid:${run.checkpointId}`) as { result?: unknown }).result === "partial";
}

/**
 * Spec 2026-10-15 §6.2 and plan issue 11: every single call's output bound; computed from the stored usage event. A retired
 * estimate's run (phase `estimate`, spec 2026-12-21 D2) shows none: its contract is read by nothing any more.
 */
function outputBoundView(store: ControlStore, groupId: string, run: { runId: string; phase: string }): { outputBound?: number; outputBoundExceededBy?: number } {
  if (run.phase !== "single-call") return {};
  // A requirement's group was already read above.
  let bound: number;
  if ((run as { purpose?: string }).purpose === "quota-probe") bound = QUOTA_PROBE_MAX_OUTPUT_TOKENS;
  else if (isGroupCallPurpose((run as { purpose?: string }).purpose)) {
    // Tester follow-up G: a group's own call states its output cap in its frozen contract (groupSingleCall.ts).
    const cap = readGroupCallContract(store, groupId, (run as { workItemId?: string }).workItemId ?? "")?.maxOutputTokens;
    if (typeof cap !== "number") return blocked(`run-group-call-contract:${run.runId}`);
    bound = cap;
  }
  else bound = readRequirementGroup(store, groupId).requirement.maxOutputTokens;
  // Task 12 review fix 2: byModel is cumulative, so only the newest work event counts; without a breakdown there is no
  // observed output to compare (never an older event's breakdown).
  const event = store.db.prepare("SELECT body FROM usage_events WHERE run_id=? ORDER BY seq DESC").all(run.runId)
    .map((row) => JSON.parse(String(row.body)) as { bucket: string; byModel?: Array<{ output: number }> | null })
    .find((candidate) => candidate.bucket === "work");
  const output = Array.isArray(event?.byModel) ? event.byModel.reduce((sum, entry) => sum + entry.output, 0) : 0;
  return output > bound ? { outputBound: bound, outputBoundExceededBy: output - bound } : { outputBound: bound };
}

/** The task view's run line and `task show` / `run show` read a run's off-plan record here; omitted when it has none. */
function offPlanWritesView(record: OffPlanWriteBody | undefined): { offPlanWrites?: { paths: string[]; count: number } } {
  return record === undefined ? {} : { offPlanWrites: { paths: record.paths, count: record.count } };
}

/**
 * Read-degrade spec 2026-12-19 D1: the group's runs as a read shows them -- each run's view, or the run named unreadable
 * with why. A run is unreadable when its body does not decode (#348, runDecode) or when building its view fails one of
 * its own identity or consistency checks (a `recovery-blocked` refusal: its detail is the reason). The one per-run verdict
 * the group view, the task view, the run entry and the evidence read share; decisions never read it. `only` builds and
 * checks that run alone (a run entry, its evidence), so one run's record never refuses another's read.
 */
function runViews(store: ControlStore, groupId: string, graphVersion: number, proposal: ReturnType<typeof readBudgetProposal> | null,
  snapshot: GroupReadSnapshot, only?: string): { runs: RunViewV1[]; unreadable: UnreadableRun[] } {
  const runs: RunViewV1[] = [], unreadable: UnreadableRun[] = [];
  const rows = only === undefined ? [...snapshot.runsByRowid].sort((left, right) => compareText(left.id, right.id)) : snapshot.runsByRowid.filter((row) => String(row.id) === only);
  const view = runViewBuilder(store, groupId, graphVersion, proposal, snapshot);
  for (const row of rows) {
    const decoded = runDecode(snapshot, String(row.id));
    let reason: string;
    if ("run" in decoded) {
      try { runs.push(view(row, decoded.run)); continue; }
      catch (error) {
        if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
        reason = error.detail ?? error.code;
      }
    } else reason = decoded.unreadable;
    unreadable.push(unreadableRunOf(snapshot, row, reason));
  }
  return { runs, unreadable };
}

function runViewBuilder(store: ControlStore, groupId: string, graphVersion: number, proposal: ReturnType<typeof readBudgetProposal> | null,
  snapshot: GroupReadSnapshot) {
  const activity = readLatestRunActivityByGroup(store, groupId);
  // Off-plan writes spec W3 (#346): the landed runs' records, one read for the group.
  const offPlan = readOffPlanWritesByRun(store, groupId);
  // Feedback #59: the set stays in id order (the wire's canonical order); each run also carries its creation position,
  // the 1-based place of its row in the snapshot's rowid order -- total, and stable because runs are never deleted.
  const createdOrdinal = new Map(snapshot.runsByRowid.map((row, index) => [String(row.id), index + 1]));
  // Read once, and only when a run needs it (quotaRest below).
  let rests: Map<string, InstallationRest> | undefined;
  // N1 DR26: a requirement call's slot and profile, read once for the group (only when a run needs them).
  let requirementGroup: ReturnType<typeof readRequirementGroup> | undefined;
  return (row: GroupReadSnapshot["runsByRowid"][number], run: PersistedRun): RunViewV1 => {
    const runId = String(row.id);
    if (run.runId !== runId || run.groupId !== groupId || String(row.group_id) !== groupId
      || run.workItemId !== String(row.work_item_id) || run.generation !== Number(row.generation)
      || !validAccounting(run)) return blocked(`run-identity:${runId}`);

    // Tester #469 (spec 2026-11-24 revision): a settlement or closure whose proof cannot be checked only because evidence
    // is gone from disk renders, naming the missing ids (evidenceMissing; closure "evidence-missing"). Anything else that
    // fails the check is refused as before. Decisions re-check the stored evidence and stay strict.
    const missingEvidence = new Set<string>();
    if (run.usageSettlement !== undefined && !hasValidUsageSettlement(store, run)) {
      const missing = runEvidenceMissing(store, run);
      if (missing.length === 0) return blocked(`run-usage-settlement:${runId}`);
      for (const id of missing) missingEvidence.add(id);
    }
    const state = displayRunState(run);
    const terminal = ["failed-before-provider", "settled-recoverable", "settled-restartable", "settled-unrecoverable", "settled-failed", "settled-succeeded"].includes(state);
    if ((Number(row.active) === 1) === terminal
      || (Number(row.active) === 1 && run.graphVersion !== graphVersion)
      || ((run.state === "accepted" || run.state === "settled") && run.providerAttemptOrdinal === 0)) {
      return blocked(`run-state:${runId}`);
    }

    let profile: RunViewV1["profile"];
    let quotaRest: RunViewV1["quotaRest"];
    let attemptReview: AttemptReview | undefined;
    if (run.phase === "single-call" && run.purpose === "quota-probe") {
      // Quota rest probe spec 2026-11-06 §2: a probe runs on the failed task's own agent and profile, on its own work item.
      if (run.taskId !== null || run.estimateId !== null || run.claimOrdinal !== null || run.handoffProfile !== null
        || !run.workItemId.startsWith("quota-probe-") || run.executionProfile.workKind !== "budget-estimate") return blocked(`run-quota-probe-identity:${runId}`);
      profile = profileView(run.executionProfile);
    } else if (run.phase === "single-call" && isGroupCallPurpose(run.purpose)) {
      // Tester follow-up G: a group's own call (goal judge, requirement review) runs on a work item named by its purpose.
      if (run.taskId !== null || run.estimateId !== null || run.claimOrdinal !== null || run.handoffProfile !== null
        || !isGroupCallWorkItem(run.purpose, run.workItemId) || run.executionProfile.workKind !== "budget-estimate") return blocked(`run-group-call-identity:${runId}`);
      profile = profileView(run.executionProfile);
    } else if (run.phase === "single-call") {
      // N1 DR26: a clarify or split call of the requirement this group was, frozen with the requirement's profile and agent.
      const requirement = (requirementGroup ??= readRequirementGroup(store, groupId)).requirement;
      if (run.taskId !== null || run.estimateId !== null || run.claimOrdinal !== null || run.handoffProfile !== null || run.purpose === undefined
        || !/^(round|draft)-[1-9]\d*$/.test(run.workItemId) || run.executionProfile.workKind !== "budget-estimate") return blocked(`run-requirement-identity:${runId}`);
      // Tester #604, #766: `requirement set-agent` re-freezes the slot for later calls, so only an active call must hold the
      // current one. A call that ended names the agent it was frozen with; the group keeps no second list to check it by.
      const onSlot = run.configHash === requirement.agentSlot.configHash
        && canonicalBytes(run.agent).compare(canonicalBytes(requirement.agentSlot.selection)) === 0;
      if (!sameBinding(run.executionProfile, requirement.profile, "budget-estimate") || (Number(row.active) === 1 && !onSlot)) return blocked(`run-requirement-agent:${runId}`);
      profile = profileView(run.executionProfile);
    } else if (run.phase === "estimate") {
      // Spec 2026-12-21-retire-estimate-history-forecast-design.md D2 (review B3): a retired estimate's run is checked by
      // what it carries -- its work item is its estimate, it runs as a single call (budget-estimate, no task, no claim
      // ordinal, no handoff profile) with a zero handoff grant -- never by the estimate's row, which migration 29 drops.
      if (!retiredEstimateIdentity(run)) return blocked(`run-estimate-identity:${runId}`);
      profile = profileView(run.executionProfile);
    } else {
      // Tester #374 (c): a clarifying group's entry read (readRunEntry) has no proposal; a task run there is not its own.
      if (!proposal?.profiles) return blocked(`run-profile-missing:${runId}`);
      if (run.taskId === null || run.estimateId !== null || run.claimOrdinal === null || run.handoffProfile === null) return blocked(`run-task-identity:${runId}`);
      const workRow = snapshot.workById.get(run.workItemId);
      if (!workRow) return blocked(`run-work-missing:${runId}`);
      const work = parseSnapshot(workBodySchema, snapshot.decodeWork(run.workItemId), `run-work-invalid:${runId}`);
      // Handoff delivery plan deviation D-VIEW (2026-09-25): Web spec §5.1.1 parks a recoverable predecessor's
      // remainder as the task's grant, the grant its continuation is claimed with. So the task's grant is its
      // current run's claim grant -- or, while that run is the parked predecessor, its remaining -- and an older
      // run of the task's lineage keeps the grant it was claimed with.
      const current = work.currentRunId === runId;
      // #227 residual: the checks Orca will run and the attempt's diff, for a run the server could accept.
      attemptReview = attemptReviewOf(store, run as never, work);
      // Poll bench bound: the work body and earlier runs this view already holds, not per-run reads (fundedAllowance.ts preRead).
      const position = createdOrdinal.get(runId)! - 1;
      const earlierRuns = snapshot.runsByRowid.slice(0, position).filter(entry => String(entry.work_item_id) === run.workItemId).map(entry => decodedValue(snapshot.decodeRun(String(entry.id))));
      const funded=readFundedAllowance(store,run,{ work: work as never, earlierRuns });
      const claimed = current && run.state === "settled-recoverable" ? run.remaining : run.grant;
      // Agent selection spec §6.4 / §3 I1: the run carries its work item's frozen selection, byte for byte -- after a
      // switch (quota failover spec 2026-11-03 §8), the selection frozen when the run was claimed.
      if (work.workItemId !== run.workItemId || work.taskId !== run.taskId || !runAgentAgrees(work, run)
        || work.targetVersion !== run.targetVersion
        || (current && funded===null && canonicalBytes(work.grant).compare(canonicalBytes(claimed)) !== 0)
        || !sameBinding(run.executionProfile, proposal.profiles.worker, "task")
        || !sameBinding(run.handoffProfile, proposal.profiles.handoff, "handoff")) return blocked(`run-work-identity:${runId}`);
      if (run.phase === "handoff") {
        const requests = store.db.prepare("SELECT body FROM handoff_requests WHERE group_id=? AND run_id=?").all(groupId, runId);
        if (!requests.some(request => {
          const body = handoffBodySchema.safeParse(parseJson(request.body, `run-handoff-invalid:${runId}`));
          return body.success && body.data.phaseAttemptOrdinal === run.providerAttemptOrdinal;
        })) return blocked(`run-handoff-request:${runId}`);
        profile = profileView(run.handoffProfile);
      } else {
        profile = profileView(run.executionProfile);
      }
      // Quota failover spec 2026-11-03 §3 "Nothing to switch to" (session 3cfc2e73, batch FB): the task's current run
      // failed with quota and was not switched (a switch retries the task, which settles this run): the rest its
      // installation is on, so the panel can say until when.
      const installation = (run as { agent?: { agent?: unknown } }).agent?.agent;
      if (current && isTerminallyFailedRun(run) && run.drive?.failureCause?.cause === "quota" && typeof installation === "string") {
        rests ??= installationRests(store, store.now());
        const rest = rests.get(installation);
        if (rest !== undefined) quotaRest = { installation, until: rest.until, source: rest.source };
      }
    }
    // Terminal run closure #169: a closed failure whose evidence still verifies; a shape-only marker is refused here.
    let closureView: Pick<RunViewV1, "terminalClosed" | "closure"> = {};
    if (run.terminalClosure !== undefined) {
      if (validTerminalClosure(store, run as never)) closureView = { terminalClosed: true };
      else {
        const missing = terminalClosureEvidenceMissing(store, run as never);
        if (missing.length === 0) return blocked(`run-closure-invalid:${run.runId}`);
        for (const id of missing) missingEvidence.add(id);
        closureView = { closure: "evidence-missing" };
      }
    }
    const bucket = run.phase === "handoff" ? "handoff" : "work";
    const evidenceIds = runArtifactEvidenceIds(store, runId, run);
    return {
      runId,...(run.recoveryOf?{recoveryOf:run.recoveryOf,savedResultOrdinaryRetry:validSavedNoDispatch(store,run)}:{}), taskId: run.taskId, estimateId: run.estimateId, generation: run.generation, state, phase: run.phase,
      ...(run.purpose === undefined ? {} : { purpose: run.purpose }),
      // Tester #348: a quota probe's verdict, for `run show`; omitted for every other run (and a probe not yet answered).
      ...(run.probeVerdict === undefined ? {} : { probeVerdict: run.probeVerdict }),
      claimOrdinal: run.claimOrdinal, providerAttemptOrdinal: run.providerAttemptOrdinal,
      // Tester #483: the checkpoint the run records, which `task continue` (checkpointOf) resumes from; null when none.
      checkpointId: run.checkpointId, profile, ...runAgentView(run),
      ...(run.tokenPolicy?{tokenRemainingStatus:tokenRemainingStatus(run.grant[bucket].tokens,run.unknown[bucket])}:{}),
      used: run.cumulative[bucket], remaining: run.remaining[bucket], failureCode: run.failureCode,
      // Tester round 2 spec §4.2.2: the dimensions over the grant (an unlimited grant is never over).
      overGrant: (["tokens", "activeMs", "attempts", "sessions"] as const).filter(d => run.grant[bucket][d] !== null && run.cumulative[bucket][d] > run.grant[bucket][d]!),
      grant: run.grant[bucket],
      diagnosis: readRunDiagnosis(store, run),
      blockedReason: run.drive?.blockedReason ?? null,
      // Terminal run closure #169 (closureView above); tester #469: the evidence gone from disk, by id.
      ...closureView,
      ...(missingEvidence.size === 0 ? {} : { evidenceMissing: [...missingEvidence].sort(compareText) }),
      ...((run.singleCallUsageLowerBound ?? run.usageLowerBound) === undefined ? {} : { usageLowerBound: (run.singleCallUsageLowerBound ?? run.usageLowerBound)!.tokens }),
      ...(run.usageApproximate === undefined ? {} : { usageApproximate: { floorTokens: run.usageApproximate.floorTokens } }),
      // Tester #349: a standing notice, also after the run settled -- the private rollout stays until someone deletes it.
      ...(run.sessionCleanup === undefined ? {} : { sessionCleanup: run.sessionCleanup }),
      // Issue fixes spec §4.2(1), (5): ccloop's reason, and the outcome the Retry-task button keys on.
      stopReason: run.drive?.stopReason ?? null,
      // #748: the memory the run got, or why none; omitted for a record an older Orca prepared and for single-call runs.
      ...(run.drive?.memory === undefined ? {} : { memory: runMemoryView(run.drive.memory, run.drive.memoryReport, isTerminalRunState(run.state)) }),
      ...(run.drive?.pathPolicyMisses === undefined ? {} : { pathPolicyMisses: run.drive.pathPolicyMisses }),
      ...(() => { const after = run.taskId === null ? null : retryAfterSibling(snapshot, run.taskId, run as never); return after === null ? {} : { retryAfter: after }; })(),
      ...offPlanWritesView(offPlan.get(runId)),
      // Failure-cause spec 2026-10-21 §5: ccloop's run-level cause, for the next-step line; null when it stated none.
      failureCause: run.drive?.failureCause ?? null,
      ...(quotaRest === undefined ? {} : { quotaRest }),
      // Issue #209: the catalog miss the driver kept with a rate-limited failure, named only while the run used no tokens.
      ...(run.drive?.catalogMiss === undefined || run.cumulative[bucket].tokens !== 0 ? {} : { catalogMiss: run.drive.catalogMiss }),
      // Tester #263 (follow-up I): an exhausted run whose execute had completed -- the driver kept ccloop's
      // execution-complete-before-verification capsule for it -- stopped before verification, not mid-work; its saved
      // result can be verified instead of re-run. Omitted for every other run (a plain exhausted run included).
      ...(run.drive?.outcome === "exhausted" && run.savedSource?.authorityKind === "execution-complete-before-verification-v1"
        ? { executionCompleteBeforeVerification: { sourceKind: run.savedSource.authorityKind, attempt: run.savedSource.attempt } } : {}),
      ...(attemptReview === undefined ? {} : { attemptReview }),
      // Reviewed acceptance (#227): what the Web needs to say where an owner's acceptance stands; omitted when none.
      ...(run.operatorAcceptance === undefined ? {} : { operatorAcceptance: { state: run.operatorAcceptance.state, note: run.operatorAcceptance.note,
        principal: run.operatorAcceptance.principal, at: run.operatorAcceptance.at, reason: run.operatorAcceptance.reason, landedCommit: run.operatorAcceptance.landedCommit } }),
      // Tester follow-up E §4 (#245): the post-merge check's record, as the drive holds it; omitted when there is none.
      ...(run.drive?.postMergeCheck === undefined ? {} : { postMergeCheck: run.drive.postMergeCheck }),
      // Tester follow-up G spec §10.1: the goal judge of a no-change run; omitted for every other run.
      ...(run.drive?.noChangeJudge === undefined ? {} : { noChangeJudge: run.drive.noChangeJudge }),
      // Tester #290 (follow-up J): the live ceiling and its stop, as stored; absent on a run without them. Stuck-runs spec S2:
      // a watch-only ceiling bounds nothing and is not shown, so the view of such a run is what it was before it had one.
      ...(run.liveCeiling === undefined || run.liveCeiling.watchOnly === true ? {} : { liveCeiling: (({ watchOnly: _watch, ...shown }) => shown)(run.liveCeiling) }),
      // Stuck-runs spec S2: a person's abandon request on this run; omitted when none was made.
      ...(run.abandon === undefined ? {} : { abandon: run.abandon }),
      ...(run.liveCeilingStop === undefined ? {} : { liveCeilingStop: run.liveCeilingStop }),
      ...(run.ceilingContinuation === undefined ? {} : { ceilingContinuation: run.ceilingContinuation }),
      outcome: run.drive?.outcome ?? null,
      ...settlementPreview(store, run, snapshot),
      continuable: continuableRun(store, run, snapshot),
      evidenceIds,
      git: run.drive === undefined ? null : { workspaceMode: run.drive.workspaceMode, base: run.drive.base, landedCommit: run.drive.landedCommit },
      // §4.6: the lock A2 recorded. `dir` is a local path of this machine and stays out of the view; omitted for a run without skills.
      ...(run.drive?.skills == null ? {} : { skills: { profile: run.drive.skills.profile, lock: run.drive.skills.lock } }),
      // Issue-fixes spec §5.2: the run's times; null for a run written before schema 9.
      startedAt: run.startedAt ?? null,
      endedAt: run.endedAt ?? null,
      lastActivityAt: activity.get(runId)?.at ?? null,
      // Tester #285: how the run's agent observes usage, when its figure was last booked, and its split by kind.
      usageObservation: run.agentCapabilities.usageObservation,
      // A stalled call may retain its final provisional reading for display when its worker supplied no floor.
      ...(run.liveUsage !== undefined && ((run.endedAt == null && !isTerminalRunState(state) && state !== "blocked")
        || ((run.drive?.outcome === "failed" || run.drive?.outcome === "exhausted") && run.drive.failureCause?.cause === "stalled"
          && run.drive.failureCause.phase === run.liveUsage.phase && run.drive.finalAttempt === run.liveUsage.attempt
          && run.usageLowerBound === undefined))
        ? { liveUsage: { attempt: run.liveUsage.attempt, phase: run.liveUsage.phase, tokens: run.liveUsage.tokens, observedAt: run.liveUsage.observedAt, revision: run.liveUsage.revision } } : {}),
      ...((at) => at === null ? {} : { usageAt: at })(usageBookedAt(store, runId)),
      // Tester #321 part C (review ruling 2026-11-18): unknown usage is not 0; the cost notice leaves such a run out of medians.
      ...(run.unknown[bucket] ? { usageUnknown: true as const } : {}),
      ...((split) => split === null ? {} : { usageBreakdown: split })(usageBreakdownOf(store, runId, bucket)),
      ...((detail) => detail.length === 0 ? {} : { usageDetail: detail })(runUsageDetail(store, runId)),
      createdOrdinal: createdOrdinal.get(runId)!,
      ...outputBoundView(store, groupId, run),
      // Debug task plan Task 13: what the panel shows of the reproduce-first check; the restore facts stay in the body.
      // The criteria base-version re-run uses the same marker (spec 2026-10-21 §7a.1) and is not a reproduce-first check.
      ...(run.drive?.debugRepro == null || (run.drive.debugRepro.state === "checking" && run.drive.debugRepro.check !== undefined) ? {} : {
        debugRepro: run.drive.debugRepro.state === "checking" ? { state: "checking" as const } : { state: "skipped" as const, reason: run.drive.debugRepro.reason },
      }),
    };
  };
}

function checkpointViews(store: ControlStore, groupId: string, readSnapshot: GroupReadSnapshot): CheckpointViewV1[] {
  return store.db.prepare("SELECT checkpoints.id,checkpoints.run_id,checkpoints.body FROM checkpoints JOIN runs ON runs.id=checkpoints.run_id WHERE runs.group_id=? ORDER BY checkpoints.id").all(groupId).map(row => {
    const raw = parseJson(row.body, `checkpoint-invalid:${String(row.id)}`) as Record<string, unknown>;
    if (raw.checkpointId !== String(row.id) || raw.runId !== String(row.run_id) || typeof raw.taskId !== "string") return blocked("checkpoint-identity");
    const snapshot = artifactSchema.safeParse(raw.snapshot).success ? artifactSchema.parse(raw.snapshot) : null;
    const missing = Array.isArray(raw.missing) ? raw.missing : [];
    const state: CheckpointViewV1["state"] = raw.result === "complete" && snapshot && missing.length === 0 ? "complete" : raw.result === "partial" || raw.result === "failed" ? "partial" : "unknown";
    const runId = String(row.run_id);
    // Tester #348: a checkpoint's evidence is its run's; a run that does not decode is named in unreadableRuns instead.
    const decoded = runDecode(readSnapshot, runId);
    if (!("run" in decoded)) return [];
    return [{ checkpointId: String(row.id), taskId: raw.taskId, runId, state, snapshotHash: snapshot?.hash ?? null, evidenceIds: runArtifactEvidenceIds(store, runId, decoded.run) }];
  }).flat();
}

function handoffViews(store: ControlStore, groupId: string, snapshot: GroupReadSnapshot, unreadable: readonly UnreadableRun[]): HandoffRequestViewV1[] {
  const unreadableIds = new Set(unreadable.map((entry) => entry.runId));
  return store.db.prepare("SELECT id,run_id,state,body FROM handoff_requests WHERE group_id=? ORDER BY id").all(groupId).map(row => {
    const bodyJson = String(row.body);
    const body = parseStored(handoffBodySchema, bodyJson, `handoff-request-invalid:${String(row.id)}`);
    const run = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(String(row.run_id));
    if (body.requestId !== String(row.id) || body.runId !== String(row.run_id) || body.state !== String(row.state)
      || canonicalBytes(body).toString("utf8") !== bodyJson || !run || String(run.group_id) !== groupId
      || sortedUnique(body.evidenceIds).join("\0") !== body.evidenceIds.join("\0")) return blocked("handoff-request-identity");
    // Read-degrade spec D2: a run named unreadable already carries its own reason (its settlement's included); its request
    // is listed by its own identity checks, and its settlement is not judged here a second time.
    if (body.state === "settled-failed" && !unreadableIds.has(body.runId)) {
      const row = snapshot.runById.get(body.runId);
      const run = row ? decodedValue(snapshot.decodeRun(body.runId)) as Record<string, any> : null;
      if (!run || run.usageSettlement?.reservationDisposition !== "released" || run.usageSettlement?.handoffResolution?.requestId !== body.requestId || !hasValidUsageSettlement(store, run)) return blocked("handoff-manual-settlement-invalid");
    }
    return body;
  });
}

export function integrationView(store: ControlStore, groupId: string, body: unknown): { integration?: NonNullable<GroupViewV1["integration"]> } {
  const integration = readGroupIntegration(body);
  if (integration === null) return {};
  const { scheme, schemeHash, frozen, state, reason, lastIntegrated, integratedCommit, pr } = integration;
  // Delivery tail spec D5 (#333): a backoff in progress is shown -- when it is retried and what failed.
  const backoff = integration.retryAfter === null ? {} : { retryAfter: integration.retryAfter, transient: integration.transient, transientReason: integration.transientReason ?? null };
  // Working-tree delivery spec §4.4 step 1, §4.6: the stacked prerequisite this group's delivery waits for (absent: none).
  const waitingFor = scheme.delivery === "working-tree" ? workingTreeWaitingFor(store, groupId, body) : null;
  if (scheme.delivery !== "local" || !scheme.historyExpectation)
    return { integration: { scheme, schemeHash, frozen, state, reason, lastIntegrated, integratedCommit, pr, ...backoff, ...(waitingFor === null ? {} : { waitingFor }) } };
  const accepted = historySatisfied(store, groupId);
  const proof = historyAcceptanceRecordSchema.safeParse((body as { historyAcceptance?: unknown }).historyAcceptance);
  const historyState: "pending" | "verified" | "blocked" = state === "blocked" ? "blocked" : accepted ? "verified" : "pending";
  const sourceRefs = scheme.historyExpectation.sourceRefs.map(({ taskId, ref }) => {
    const binding = integration.historyBindings?.find(entry => entry.taskId === taskId && entry.sourceRef === ref);
    const merge = integration.historyPublished?.merges.find(entry => entry.taskId === taskId && entry.sourceSha === binding?.sourceSha);
    return { taskId, ref, sourceSha: binding?.sourceSha ?? null, mergeSha: merge?.commit ?? null };
  });
  return { integration: { scheme, schemeHash, frozen, state, reason, lastIntegrated, integratedCommit, pr, ...backoff,
    history: { state: historyState, targetTip: integration.historyReconciledTargetTip ?? integration.historyPublished?.targetTip ?? null,
      evidenceHash: accepted && proof.success ? proof.data.hash : null, reason, sourceRefs } } };
}

/**
 * Working-tree delivery spec §4.2, §5: `projectDeliveryChosen: false` only where the first-use question is asked -- a done
 * group kept on its branch (no record, or `keep`), in a single-repository project (not dir, not multi) where no person
 * ever stored a delivery. Absent otherwise (absent reads as chosen), so every other brief and view keeps its bytes.
 */
export function deliveryQuestionView(store: ControlStore, groupId: string, body: unknown, state: string): { projectDeliveryChosen?: false } {
  if (state !== "done" || dirWorkspaceOf(body) !== null || multiDirOf(body) !== null) return {};
  try {
    if ((readGroupIntegration(body)?.scheme.delivery ?? "keep") !== "keep") return {};
    return integrationChosen(store, groupRepoId(store, groupId, body)) ? {} : { projectDeliveryChosen: false };
  } catch { return {}; }
}

type RecoveryDetailMode = "legacy" | "web";

export function readControlGroup(store: ControlStore, epoch: string, groupId: string, mode: RecoveryDetailMode = "legacy"): GroupViewV1 {
  return withReadScope(store, () => readControlGroupScoped(store, epoch, groupId, mode));
}

function readControlGroupScoped(store: ControlStore, epoch: string, groupId: string, mode: RecoveryDetailMode): GroupViewV1 {
  // N1 spec §4.1 (DR25): the group view reads a plan; a clarifying group has its own view (requirement view).
  refuseClarifying(store, groupId);
  const body = groupBody(store, groupId);
  const archived = readArchivedPlan(store, groupId);
  const proposal = readBudgetProposal(store, groupId);
  // Loop plans spec §5.1 (C5): the projection's identity checks and task view read every task as amended.
  const readSnapshot = readGroupSnapshot(store, groupId);
  const plan = { ...archived.plan, tasks: archived.plan.tasks.map(task => {
    const result = readSnapshot.decodeWork(task.taskId);
    return effectivePlanTask(store, groupId, task, result?.ok ? result.value : null);
  }) };
  const snapshot = validateExecutionSnapshot(store, groupId, archived.graphVersion, proposal, plan);
  const summary = readGroupSummaryFromSnapshot(store, groupId, readSnapshot);
  const blockers = blockerRows(store, groupId).map(({ groupId: _groupId, ...blocker }) => blocker);
  const commandIds = store.db.prepare("SELECT id FROM commands WHERE group_id=? AND original_status IS NOT NULL ORDER BY rowid DESC LIMIT 20").all(groupId).map(row => String(row.id));
  // Read-degrade spec D2: one per-run verdict for the runs, the group's unreadableRuns and each task's.
  const runRead = runViews(store, groupId, archived.graphVersion, proposal, readSnapshot);
  const stop = stopView(store, groupId, body.stopped);
  const singleCallRecoveries: NonNullable<GroupViewV1["singleCallRecoveries"]> = Object.create(null);
  if (mode === "web") for (const run of runRead.runs) {
    if (run.phase !== "single-call" || (run.state !== "blocked" && !run.state.startsWith("settled-"))) continue;
    // The run view already validated the identity. No executable quote is built here.
    const decoded = decodedValue(readSnapshot.decodeRun(run.runId)) as SingleCallQuoteRun;
    const decision = singleCallRecoveryHint(decoded);
    if (decision !== null) singleCallRecoveries[run.runId] = decision;
  }
  const allocations = [...proposal.allocations]
    .sort((left, right) => compareText(`${left.ownerKind}\0${left.ownerId}\0${left.bucket}`, `${right.ownerKind}\0${right.ownerId}\0${right.bucket}`));
  // Before confirm: this repository's history, walked once for the preview reference.
  const history = proposal.state === "editable" ? repoTaskHistory(store, groupId) : null;
  const preview = previewCostReference(store, groupId, body, proposal.state, history ?? undefined);
  const view = {
    schema: "orca-control-group-v1" as const,
    epoch,
    changeSeq: readProjectionState(store).changeSeq,
    summary,
    graphVersion: archived.graphVersion,
    plan: { repoId: archived.plan.repoId, planId: archived.plan.planId, planHash: archived.planHash, goal: archived.plan.goal, successConditions: [...archived.plan.successConditions] },
    proposal: {
      state: proposal.state, proposalVersion: proposal.proposalVersion, planHash: proposal.planHash,
      budgetMode: proposal.budgetMode, contextPolicy: proposal.contextPolicy, profiles: proposal.profiles,
      executionSnapshotHash: proposal.executionSnapshotHash,
    },
    // Spec 2026-10-13-unmetered-usage-settlement-design.md §A.4: derived from the run views below (the read snapshot's one
    // batched run read; no extra query), never persisted; > 0 means the totals are a lower bound.
    ledger: { ...body.ledger, unmeteredRuns: 0 },
    allocations,
    workItems: workViews(store, groupId, plan, snapshot, archived.plan, readSnapshot, runRead.unreadable),
    // validateExecutionSnapshot has already proved the group record's reconcile slot equals the snapshot's.
    agents: { reconcile: snapshot?.agents.reconcile ?? null },
    runs: runRead.runs,
    ...(Object.keys(singleCallRecoveries).length === 0 ? {} : { singleCallRecoveries }),
    checkpoints: checkpointViews(store, groupId, readSnapshot),
    handoffRequests: handoffViews(store, groupId, readSnapshot, runRead.unreadable),
    stop,
    recoveryBlockers: blockers,
    recentCommandIds: sortedUnique(commandIds),
    // Accounts spec §6.3.1, D9: a claim waiting on a spend cap (schema-checked with the rest of the view).
    spendCapBlock: readSpendCapBlock(store, groupId),
    // Issue-fixes spec §5.2 Reads: the newest 50 rows of the group.
    activity: readGroupActivity(store, groupId, 50),
    // Integration spec §4: only for a non-keep scheme, so a keep group's view is what it was.
    ...integrationView(store, groupId, body),
    // Working-tree delivery spec §4.2: only where the first-use question is asked. #419: the stored status, not the
    // shown terminal word, decides these reads (an archived done group still has a delivery story).
    ...deliveryQuestionView(store, groupId, body, summary.storedState ?? summary.state),
    // Tester round 2 spec §7.3: one indexed read of the current version's automatic-confirm row.
    autoConfirm: autoConfirmView(store, body as unknown as Record<string, unknown>, proposal.proposalVersion),
    // Tester follow-up G Parts 4.7, 5: each key only when non-empty, so every other group's view is unchanged.
    ...handoffsView(store, groupId),
    ...liveNotesView(body),
    // Tester follow-up G spec §2.2: only for an expectation-model group, so every other view is what it was.
    ...(expectationModelApplies(body) ? { expectationModel: true as const } : {}),
    // Spec 2026-12-21-task-cost-reference-design.md D4: the frozen history reference the cost rule compares a group's
    // first tasks with, so the panel's client-side taskCosts and `task show` apply the one rule; absent when none.
    // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S4): while the proposal is editable, the preview
    // -- what confirm would freeze now, from the one bounded walk this read takes.
    ...((reference) => reference === null ? {} : { costReference: reference })(preview === undefined ? costReferenceOf(body) : preview),
    // Tester #348: the group's runs that do not decode -- left out of `runs` and `checkpoints`, each named here with its
    // work item, its task (null when the item is not a task: a probe, a retired estimate, a requirement call) and why. Read-degrade
    // spec D2: a run that fails its own view checks is left out of `runs` and named here too. Absent when none.
    ...(runRead.unreadable.length === 0 ? {} : { unreadableRuns: runRead.unreadable }),
  };
  // Tester #348 review: counted from the stored rows, so a run left out of `runs` as unreadable still counts; a readable
  // run's marker was already checked above (runViews refuses an invalid settlement). A body that is not JSON cannot say.
  view.ledger.unmeteredRuns = readSnapshot.runsByRowid.filter(row => {
    const result = readSnapshot.decodeRun(String(row.id));
    return result?.ok === true && (result.value as { usageSettlement?: { method?: unknown } } | null)?.usageSettlement?.method === "owner-acknowledged-unmetered";
  }).length;
  // Review M3: each task's use, one pass over the snapshot's runs, shared by the expectations and the forecast.
  const uses = expectationModelApplies(body) ? taskUses(readSnapshot, plan.tasks.map((task) => task.taskId)) : null;
  if (uses !== null && expectationModelApplies(body)) deriveExpectations(store, groupId, view, readSnapshot, preview, uses);
  // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S7): what the group's work is expected to cost,
  // from the reference above and the snapshot this read holds (no history scan after confirm, I3).
  const forecast = uses !== null ? { forecast: snapshotForecast(store, groupId, body, view.costReference ?? null, plan.tasks.map((task) => task.taskId), readSnapshot, uses, proposal) } : {};
  const parsed = groupViewSchema.safeParse({ ...view, ...forecast });
  if (!parsed.success) return blocked(`group-view:${parsed.error.issues[0]?.path.join(".")}:${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

/**
 * Tester #374 (c): one run's entry, read by its id alone (GET runs/:runId; `orca run show`). For a split group it is the
 * entry the group view lists, built by the same run view; a group still clarifying has no group view (N1 DR25), so its
 * requirement calls' entries are built against the requirement's graph version. Read-degrade spec 2026-12-19 D2: only this
 * run is built and checked, and a run that is unreadable (#348) or fails its own checks is answered as such, named with
 * its reason -- never refused, and never refused for another run of its group.
 */
export type RunEntryV1 = { schema: "orca-run-entry-v1"; groupId: string } & ({ run: RunViewV1; unreadable?: never } | { unreadable: UnreadableRun; run?: never });
export function readRunEntry(store: ControlStore, epoch: string, runId: string): RunEntryV1 {
  const row = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
  if (!row) throw new ControlError("run-not-found");
  const groupId = String(row.group_id);
  const { runs: [run], unreadable: [unreadable] } = withReadScope(store, () => groupRunRead(store, groupId, readGroupSnapshot(store, groupId), runId));
  if (unreadable !== undefined) return { schema: "orca-run-entry-v1", groupId, unreadable };
  // The group view validated its runs as part of the whole view; one entry is validated by the same run schema.
  const parsed = runViewSchema.safeParse(run);
  if (!parsed.success) return blocked(`run-view:${parsed.error.issues[0]?.path.join(".")}:${parsed.error.issues[0]?.message}`);
  return { schema: "orca-run-entry-v1", groupId, run: parsed.data };
}
/**
 * One run of a group, as the run view builds it: a clarifying group (split or never split, archived or not) has no plan or
 * proposal (N1 DR25) and its runs are its requirement calls, checked against the requirement's graph version; any other
 * group's against its archived plan and budget proposal. The one rule readRunEntry and readRunEvidence share (found
 * 2026-12-19: run show's evidence read refused such a group with requirement-not-split).
 */
function groupRunRead(store: ControlStore, groupId: string, snapshot: GroupReadSnapshot, runId: string): ReturnType<typeof runViews> {
  return groupStatusOf(store, groupId) === "clarifying"
    ? runViews(store, groupId, Number(readRequirementGroup(store, groupId).graphVersion), null, snapshot, runId)
    : runViews(store, groupId, readArchivedPlan(store, groupId).graphVersion, readBudgetProposal(store, groupId), snapshot, runId);
}
function groupStatusOf(store: ControlStore, groupId: string): unknown {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (!row) throw new ControlError("group-not-found");
  return (parseJson(row.body, "group-invalid") as { status?: unknown } | null)?.status;
}

/**
 * Tester follow-up G spec §2.2 / tester #740: an expectation-model group's tasks carry their expectation (taskExpectation's,
 * the alerts' own) and beside it the work tokens their runs have used -- null when any of them has unknown or only
 * approximate usage. Derived from rows the view already read, never stored. Every other group gets none (spec 2026-12-21
 * D1: a legacy group's estimate-derived expectation left with the estimate; it never funded anything).
 */
function deriveExpectations(store: ControlStore, groupId: string, view: Pick<GroupViewV1, "workItems">, snapshot: GroupReadSnapshot, preview: CostReference | null | undefined, uses: ReadonlyMap<string, TaskUse>): void {
  const works = view.workItems.map((item) => ({ item, work: { ...(decodedValue(snapshot.decodeWork(item.taskId)) as Record<string, unknown> | null ?? {}), taskId: item.taskId } }));
  // Review S1: before confirm nothing is frozen yet; an editable proposal's view previews the reference confirm would
  // freeze (previewCostReference, the walk the view already took), so it does not say "no expectation" falsely.
  const expectations = groupTaskExpectations(store, groupId, works.map(({ work }) => work), preview === undefined ? undefined : { reference: preview, legacyDefault: false });
  for (const { item, work } of works) {
    const expectation = expectations.get(work);
    // Spec 2026-12-21-task-cost-reference-design.md D4: an expectation here is a person's amount or the group's frozen
    // history reference, never an estimate, so it has no estimate id and is never stale.
    if (expectation !== null && expectation !== undefined) item.expected = { tokens: expectation.tokens, source: expectation.source, estimateId: null, stale: false, usedTokens: knownUse(uses, item.taskId) };
  }
}
/**
 * Each plan task's use, one pass over the snapshot's runs (review M3: not one pass per task): the known runs' work tokens,
 * and `unknown` when any run's usage is unknown or only approximate -- or (tester #348) the run does not decode. Only the
 * named tasks' runs are decoded: a summary never decodes a run no task owns (an unreferenced legacy run, a converted
 * requirement's history run), so one broken body there cannot cost the card its read.
 */
function taskUses(snapshot: GroupReadSnapshot, taskIds: readonly string[]): ReadonlyMap<string, TaskUse> {
  const uses = new Map<string, TaskUse>(), tasks = new Set(taskIds);
  for (const row of snapshot.runsByRowid) {
    const id = String(row.work_item_id);
    if (!tasks.has(id)) continue;
    const prior = uses.get(id) ?? NO_USE;
    const decoded = runDecode(snapshot, String(row.id));
    const run = "run" in decoded ? decoded.run : null;
    uses.set(id, run === null || run.unknown.work || run.usageApproximate !== undefined
      ? { tokens: prior.tokens, unknown: true }
      : { tokens: prior.tokens + run.cumulative.work.tokens, unknown: prior.unknown });
  }
  return uses;
}
/** The work tokens a task's runs have used, or null when any of them is not known (the view's and the card's `usedTokens`). */
function knownUse(uses: ReadonlyMap<string, TaskUse>, taskId: string): number | null {
  const use = uses.get(taskId) ?? NO_USE;
  return use.unknown ? null : use.tokens;
}
/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: the group's forecast (costForecast.ts) from the facts a read
 * snapshot holds -- the work bodies and each task's used work tokens -- so the view and the card add only the proposal's
 * allocations to what they read. A view stays lenient: an unreadable proposal gives no forecast rather than no view.
 */
function snapshotForecast(store: ControlStore, groupId: string, body: unknown, reference: CostReference | null, taskIds: readonly string[], snapshot: GroupReadSnapshot,
  uses: ReadonlyMap<string, TaskUse>, proposal: { state?: unknown; allocations?: unknown }): GroupForecast | null {
  // The plan's tasks only (the bodies the read already decodes); a body that does not decode is a task with no amount.
  const works = taskIds.map((taskId) => { const decoded = snapshot.decodeWork(taskId); return { ...(decoded?.ok === true && decoded.value !== null && typeof decoded.value === "object" ? decoded.value as Record<string, unknown> : {}), kind: "task", taskId, workItemId: taskId }; });
  try { return groupForecast(store, groupId, reference, { group: body as never, works, proposal, usedOf: (id) => uses.get(id) ?? NO_USE }); } catch { return null; }
}

/** Tester #740: an expectation-model group's card sums the tasks' own expectations (taskExpectation's rule). */
function modelCardExpectation(store: ControlStore, groupId: string, taskIds: readonly string[], snapshot: GroupReadSnapshot, uses: ReadonlyMap<string, TaskUse>, base: ReturnType<typeof storedExpectationBase>): { expectedTokens: number; usedTokens: number | null } | null {
  // The snapshot already holds every work body (no read per task); a body that does not parse gives no intent.
  const works = taskIds.map((taskId) => { const decoded = snapshot.decodeWork(taskId); return { ...(decoded?.ok === true && decoded.value !== null && typeof decoded.value === "object" ? decoded.value as Record<string, unknown> : {}), taskId }; });
  // A view stays lenient: an intent that does not validate gives the card no expectation rather than refusing the summary.
  let expectations: ReturnType<typeof groupTaskExpectations<(typeof works)[number]>>;
  try { expectations = groupTaskExpectations(store, groupId, works, base); } catch { return null; }
  let expectedTokens = 0, usedTokens: number | null = 0, any = false;
  for (const work of works) {
    const expectation = expectations.get(work);
    if (expectation === null || expectation === undefined) continue;
    any = true;
    expectedTokens += expectation.tokens;
    const used = knownUse(uses, work.taskId);
    usedTokens = usedTokens === null || used === null ? null : usedTokens + used;
  }
  return any ? { expectedTokens, usedTokens } : null;
}

/** Clarify caps spec 2026-10-21 §3.6: the commands that start a drafting step (a round or a draft); retries are the same wait. */
// Tester #379: requirement-resplit books its row on the new group too (requirementResplit.ts).
const DRAFTING_VERBS = ["requirement-open", "requirement-answer", "requirement-clarify-more", "requirement-consensus", "requirement-draft-feedback", "recovery-retry", "requirement-revise", "requirement-set-agent", "requirement-resplit"];
function draftingSince(store: ControlStore, groupId: string): number | null {
  const row = store.db.prepare(`SELECT at FROM activity WHERE group_id=? AND kind='command' AND json_extract(body,'$.verb') IN (${DRAFTING_VERBS.map(() => "?").join(",")}) ORDER BY seq DESC LIMIT 1`)
    .get(groupId, ...DRAFTING_VERBS);
  return row ? Number(row.at) : null;
}

type BlockedCallProjection = Pick<RequirementViewV1, "blockedCallSettlement" | "blockedCallRecovery">;

const unavailableCall = (runId: string) => ({ kind: "unavailable", runId, refusal: "run-detail-unavailable" } as const);
const singleCallRecoveryIdentity = persistedRunSchema.pick({ runId: true, groupId: true, workItemId: true, generation: true,
  providerAttemptOrdinal: true, highWater: true, phase: true, purpose: true, state: true, unknown: true, drive: true, endedAt: true }).passthrough();

type QuoteRunRow = { body: unknown; active: unknown; generation: unknown; work_item_id: unknown };
function quoteRunOf(row: QuoteRunRow, groupId: string, runId: string): SingleCallQuoteRun | null {
  let body: unknown;
  try { body = JSON.parse(String(row.body)); } catch { return null; }
  const identity = singleCallRecoveryIdentity.safeParse(body);
  if (!identity.success || !matchesSingleCallRecoveryRow(identity.data, row, groupId, runId)) return null;
  return identity.data;
}

export function readSingleCallRecovery(store: ControlStore, groupId: string, runId: string): SingleCallRecoveryQuoteV1 {
  const row = store.db.prepare(`SELECT r.body,r.active,r.generation,r.work_item_id,g.revision,
    CASE WHEN json_valid(g.body) THEN json_extract(g.body,'$.stopped') END AS stopped,
    EXISTS (SELECT 1 FROM stop_intents s WHERE s.group_id=g.id) AS stop_intent,
    CASE WHEN json_valid(r.body) THEN EXISTS (SELECT 1 FROM usage_events e WHERE e.run_id=r.id AND e.seq>json_extract(r.body,'$.highWater')) ELSE 0 END AS usage_pending
    FROM runs r JOIN groups g ON g.id=r.group_id WHERE r.id=? AND r.group_id=?`).get(runId, groupId);
  if (row === undefined) throw new ControlError("run-not-found");
  const run = quoteRunOf(row as QuoteRunRow, groupId, runId);
  const decision = run === null || (row.stopped !== 0 && row.stopped !== 1) ? unavailableCall(runId)
    : singleCallRecoveryDecision(run, row.stopped === 1 || row.stop_intent === 1, row.usage_pending === 1) ?? unavailableCall(runId);
  return { groupId, runId, commandRevision: Number(row.revision), decision };
}

function blockedCallDetails(store: ControlStore, groupId: string, runId: string, mode: RecoveryDetailMode): BlockedCallProjection {
  if (mode === "web") {
    const row = store.db.prepare("SELECT body,active,generation,work_item_id FROM runs WHERE id=? AND group_id=?").get(runId, groupId);
    const run = row === undefined ? null : quoteRunOf(row as QuoteRunRow, groupId, runId);
    return { blockedCallRecovery: (run === null ? null : singleCallRecoveryHint(run)) ?? unavailableCall(runId) };
  }
  const row = store.db.prepare("SELECT body FROM runs WHERE id=? AND group_id=?").get(runId, groupId);
  const quote = row === undefined ? null : singleCallSettlementQuote(JSON.parse(String(row.body)));
  return quote === null ? {} : { blockedCallSettlement: { grantTokens: quote.grant.charge?.work.tokens ?? null, floor: quote.floor.charge } };
}

/** N1 spec §11.2: one requirement in full; the live document until accept, the frozen one after. */
export function readRequirementView(store: ControlStore, epoch: string, groupId: string, mode: RecoveryDetailMode = "legacy"): RequirementViewV1 {
  const group = readRequirementGroup(store, groupId);
  const rounds = readRounds(store, groupId), drafts = readDrafts(store, groupId);
  const requirement = group.requirement;
  const limits = clarifyLimits(store, group), latest = rounds.at(-1) ?? null;
  const step = requirement.consensus === null ? latest : drafts.at(-1) ?? null;
  const document = requirement.document !== null
    ? (JSON.parse(readCanonicalRecord(store, requirement.document.recordHash)) as { text: string }).text
    : renderRequirementDocument({ groupId, requirement, rounds: chainRounds(rounds), acceptedSplit: null });
  // Flow engine spec §10.3: the active chain (superseded rounds are the rest); the cap counts its positions.
  const { chain } = activeChain(rounds);
  const summary = readGroupSummary(store, groupId);
  const blockedCall = summary.requirement?.blockedRun;
  const view = {
    schema: "orca-requirement-view-v1" as const, epoch, changeSeq: readProjectionState(store).changeSeq, summary,
    ...(blockedCall == null ? {} : blockedCallDetails(store, groupId, blockedCall.runId, mode)),
    requirement: { requirementId: requirement.requirementId, repoId: requirement.repoId, slug: requirement.slug, contentLanguage: requirement.contentLanguage,
      createdOn: requirement.createdOn, idea: requirement.idea, consensus: requirement.consensus, acceptedDraftNo: requirement.acceptedDraftNo,
      document: requirement.document === null ? null : { sha256: requirement.document.sha256, frozenAt: requirement.document.frozenAt }, export: requirement.export,
      // Tester #379: the link both ways between a requirement and the group it was re-split as.
      ...(requirement.resplitOf === undefined ? {} : { resplitOf: requirement.resplitOf }), ...(requirement.resplitAs === undefined ? {} : { resplitAs: requirement.resplitAs }),
      ...(summary.requirement?.ideaShapes === undefined ? {} : { ideaShapes: summary.requirement.ideaShapes }),
      ...(requirement.acceptedIdeaShapes === undefined ? {} : { acceptedIdeaShapes: requirement.acceptedIdeaShapes }),
      // #557: the conflicts the person accepted with the plan.
      ...(requirement.acceptedConflicts === undefined ? {} : { acceptedConflicts: requirement.acceptedConflicts }),
      // #542: a person's amendments of accepted criteria (the document keeps the accepted text).
      ...(requirement.criterionAmendments === undefined ? {} : { criterionAmendments: requirement.criterionAmendments }) },
    // Spec 2026-11-03 soft-mode approximate usage: how many of the group's runs count a booked floor, not a reported figure.
    ledger: { limit: group.limit, used: group.used, reserved: group.reserved, usageUnknown: group.ledger.usageUnknown,
      approximateRuns: Number(store.db.prepare("SELECT count(*) AS n FROM runs WHERE group_id=? AND json_extract(body,'$.usageApproximate') IS NOT NULL").get(groupId)!.n) },
    rounds, document,
    // Tester #284: a draft code accepted (it has layers) carries the declared edges code sees no reason for -- a hint only.
    // Tester #265: and each task whose success condition names a file only another task may write -- a hint only.
    // Tester #345: and each path a task's goal names that no task may write and the split did not add -- a hint only.
    drafts: drafts.map(({ plan, ...rest }) => {
      const order = deliveryOrderInForce(rounds);
      // A previously stored multi-directory draft may carry the old plan-only hash. Present the new review hash, but
      // leave the record untouched: a command still carrying the old hash is rejected and the person reviews this view.
      const shown = plan !== null && rest.output !== null && multiDirOf(group) !== null && rest.draftHash === sha256Canonical(plan)
        ? { ...rest, draftHash: requirementDraftHash(plan, rest.output) } : rest;
      // #784: what each hand-back code means, for a reader of the JSON; a code that carries its own message has no entry.
      const meanings = Object.fromEntries(shown.reasons.flatMap((reason) => { const words = explainSplitReason(reason); return words === null ? [] : [[reason, words]]; }));
      const explained = Object.keys(meanings).length === 0 ? shown : { ...shown, reasonMeanings: meanings };
      // Tester #362: and each data file under a dot-directory the requirement names -- a hint only.
      // Dogfood finding (3): and, when Orca re-drafted after the person's feedback, that nothing reports on it.
      // Review M3: both only on the draft awaiting review (the one the person decides on); review M1: not across a revision.
      const reviewing = shown.output !== null && shown.layers !== null && shown.state === "awaiting-review";
      const delivery = shown.output !== null && shown.layers !== null ? deliveryProblems(document, shown.output) : [];
      const namedSuite = reviewing && shown.draftNo === drafts.at(-1)?.draftNo ? delivery.find(({ problem }) => problem === "missing-full-suite")?.command : undefined;
      const fullSuiteUnset = namedSuite !== undefined && fullSuiteCommand(store, requirement.repoId) === null ? namedSuite : undefined;
      const carry = reviewing ? feedbackAfterRedraft(drafts, shown.draftNo, requirement.consensusWithdrawn?.lastDraftNo ?? null) : null;
      // Handoff open item (session f2558b8e): an edge the stated Delivery order or the draft's unit graph needs is no candidate.
      return shown.output !== null && shown.layers !== null ? { ...explained, parallelCandidates: parallelCandidates(shown.output, order), impliedPathsOutsideTargets: impliedPathsOutsideTargets(shown.output),
        goalPathsOutsideTargets: goalPathsOutsideTargets(shown.output), overlapSerialized: overlapSerialized(shown.output),
        requirementUnits: requirementUnitProblems(document, shown.output),
        // Tester #385 (second shape): the requirement asked for a full suite no task runs -- a hint only.
        requirementDelivery: delivery,
        ...(fullSuiteUnset === undefined ? {} : { fullSuiteUnset }),
        ...(reviewing ? { runtimeDataPaths: runtimeDataPaths(shown.output!, document) } : {}),
        ...(carry === null ? {} : { feedbackAfterRedraft: carry }) } : explained;
    }), spendCapBlock: readSpendCapBlock(store, groupId),
    clarify: { classification: limits.classification, override: limits.override, tier: limits.tier, roundCap: limits.roundCap,
      ...(({ rounds: _rounds, ...perRound }) => perRound)(CLARIFY_CAPS[limits.tier]),
      // §3.3: stopped at the cap, not at an empty frontier (requirementCommands.ts applyRequirementAnswer).
      stoppedAtCap: latest !== null && requirement.consensus === null && latest.state === "answered" && !latest.closedByConsensus
        && latest.result !== null && !latest.result.frontierEmpty && chain.length >= limits.roundCap, chain },
    draftingSince: step?.state === "drafting" ? draftingSince(store, groupId) : null,
  };
  const parsed = requirementViewSchema.safeParse(view);
  if (!parsed.success) return blocked(`requirement-view:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/* #170: delivered=0 describes the outbox row. A stop/context row is set delivered when its request settles (spec
 * 2026-12-09 §1.2), so one still at 0 has an open request; a settled one is an invariant breach and reads `unknown`.
 * A service row is a record rather than a delivery queue. */
function undeliveredHandoffRows(store: ControlStore): Array<{ outboxId: string; requestId: string | null; requestState: string | null; delivery: "open-request" | "in-progress" | "finished" | "service-record" | "unknown" }> {
  const rows = store.db.prepare("SELECT id,body FROM outbox WHERE kind='handoff-request' AND delivered=0 ORDER BY rowid").all();
  return rows.map((row) => {
    let body: unknown;
    try { body = JSON.parse(String(row.body)); } catch { body = null; }
    const data = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    const serviceRequest = data.request !== null && typeof data.request === "object" ? data.request as Record<string, unknown> : null;
    const serviceRecord = serviceRequest !== null;
    const candidate = serviceRecord ? serviceRequest.requestId : data.requestId;
    const requestId = typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    const record = requestId === null ? undefined : store.db.prepare("SELECT state FROM handoff_requests WHERE id=?").get(requestId);
    const requestState = typeof record?.state === "string" ? record.state : null;
    // Tester #170 (read side only): a run's own request is marked delivered only when that run ends settled; once the run
    // has ended any other way (no longer active), its row has nothing left to deliver.
    const serviceRunId = serviceRecord ? serviceRequest.runId : undefined;
    const serviceRunEnded = typeof serviceRunId === "string" && Number(store.db.prepare("SELECT active FROM runs WHERE id=?").get(serviceRunId)?.active ?? 1) === 0;
    const delivery = serviceRunEnded ? "finished"
      : serviceRecord ? "service-record"
      : requestState === "request-pending" ? "open-request"
      : requestState === "latched" || requestState === "collecting" || requestState === "outcome-unknown" ? "in-progress" : "unknown";
    return { outboxId: String(row.id), requestId, requestState, delivery };
  });
}

/**
 * Tester #372 (human ruling: a read-side filter only, #170 stays open): by default the handoff outbox lists only rows whose
 * request is not finished, and `finishedHidden` counts the finished ones left out; `all` lists every row. No row is written.
 */
/** #644 §9.5 A0: the groups that may carry no terminal mark, read once per recovery request (flow groups included; every
 *  helper still applies its own body test, so the set only has to be a superset of what each would have kept). */
interface UnmarkedGroups {
  ids: string;
  /** Those still open: what a blocked or held task of a finished group says is history (groupStatus.ts, tester #811). */
  openIds: string;
  rows(order: "rowid" | "id"): Array<{ id: string; body: string }>;
}
function unmarkedGroups(store: ControlStore, mode?: MembershipRead): UnmarkedGroups {
  const ids = JSON.stringify(membershipIds(store, "unmarked", mode));
  let rows: Array<{ rowid: number; id: string; body: string }> | undefined;
  // finishedGroup, as one query: done, and every active run it has is blocked.
  const openIds = JSON.stringify(store.db.prepare("SELECT g.id FROM json_each(?) ids JOIN groups g ON g.id=ids.value WHERE CASE WHEN json_valid(g.body) THEN COALESCE(json_extract(g.body,'$.status'),'') ELSE '' END<>'done'"
    + " OR EXISTS (SELECT 1 FROM runs r WHERE r.group_id=g.id AND r.active=1 AND CASE WHEN json_valid(r.body) THEN COALESCE(json_extract(r.body,'$.state'),'') ELSE '' END<>'blocked')").all(ids).map(row => String(row.id)));
  return {
    ids, openIds,
    rows(order) {
      rows ??= store.db.prepare("SELECT g.rowid AS rowid, g.id AS id, g.body AS body FROM json_each(?) ids JOIN groups g ON g.id=ids.value")
        .all(ids).map(row => ({ rowid: Number(row.rowid), id: String(row.id), body: String(row.body) }));
      return [...rows].sort(order === "rowid" ? (a, b) => a.rowid - b.rowid : (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    },
  };
}

export function readControlRecovery(store: ControlStore, epoch: string, options: { all?: boolean; membership?: MembershipRead } = {}): RecoveryViewV1 {
  // One snapshot for the candidate set and every body read from it (cursor-safety design §15).
  return withReadScope(store, () => readControlRecoveryScoped(store, epoch, options));
}

function readControlRecoveryScoped(store: ControlStore, epoch: string, options: { all?: boolean; membership?: MembershipRead }): RecoveryViewV1 {
  const unmarked = unmarkedGroups(store, options.membership);
  const unreadable = new Set(store.dispatchObligations.flatMap(row => row.reason === "run-unreadable" && row.runId !== null ? [row.runId] : []));
  const terminalRuns = terminalRunRows(store, unreadable);
  const reviewFixStops = reviewFixStopRows(store, unmarked);
  const deferredWakes = deferredWakeRows(store);
  const blockedRuns = blockedRunRows(store, unreadable);
  const blockedCalls = blockedCallRows(store, unreadable, unmarked);
  const capBlocked = capBlockedRows(store);
  const outboxRows = undeliveredHandoffRows(store);
  const handoffOutbox = options.all === true ? outboxRows : outboxRows.filter((row) => row.delivery !== "finished");
  const finishedHidden = outboxRows.length - handoffOutbox.length;
  const heldTasks = heldTaskRows(store, unmarked);
  const stoppedTasks = stoppedTaskRows(store, unmarked);
  const ceilingStops = ceilingStopRows(store, unmarked);
  const unresolvedRuns = unresolvedRunRows(store, unreadable);
  const integrationBlocked = integrationBlockedRows(store, unmarked);
  const failedRounds = failedRoundRows(store, unmarked);
  const dispatchObligations = store.dispatchObligations.length === 0 ? {} : { dispatchObligations: store.dispatchObligations };
  const view = { schema: "orca-control-recovery-v1" as const, epoch, dispatchBlocked: store.dispatchBlocked, ...dispatchObligations, blockers: blockerRows(store), ...(terminalRuns.length === 0 ? {} : { terminalRuns }), ...(reviewFixStops.length === 0 ? {} : { reviewFixStops }), ...(deferredWakes.length === 0 ? {} : { deferredWakes }), ...(blockedRuns.length === 0 ? {} : { blockedRuns }), ...(blockedCalls.length === 0 ? {} : { blockedCalls }), ...(capBlocked.length === 0 ? {} : { capBlocked }), ...(handoffOutbox.length === 0 ? {} : { handoffOutbox }), ...(finishedHidden === 0 ? {} : { finishedHidden }), ...(heldTasks.length === 0 ? {} : { heldTasks }), ...(stoppedTasks.length === 0 ? {} : { stoppedTasks }), ...(ceilingStops.length === 0 ? {} : { ceilingStops }), ...(unresolvedRuns.length === 0 ? {} : { unresolvedRuns }), ...(integrationBlocked.length === 0 ? {} : { integrationBlocked }), ...(failedRounds.length === 0 ? {} : { failedRounds }) };
  const parsed = recoveryViewSchema.safeParse(view);
  if (!parsed.success) return blocked(`recovery-view:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * Tester #171: the start-family wakes `deliverSchedulerWakes` keeps deferring, with the same precedence it applies --
 * global dispatch block, then a group blocker. An archived group's wake is not one: archiving retires it, and the pump one
 * from before that (dispatch.ts). A wake with no handler in this caller's table is the one condition this read cannot see;
 * it is not guessed at. `scheduler_wakes` has no timestamp, so there is no age here: adding one is a migration, not a read.
 */
function deferredWakeRows(store: ControlStore): NonNullable<RecoveryViewV1["deferredWakes"]> {
  const out: NonNullable<RecoveryViewV1["deferredWakes"]> = [];
  for (const row of store.db.prepare("SELECT group_id,kind FROM scheduler_wakes WHERE delivered=0 AND kind IN ('start','no-start','resume','continuation') ORDER BY rowid").all()) {
    const groupId = String(row.group_id), kind = String(row.kind);
    const group = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    if (group !== undefined && terminalKindOf(JSON.parse(String(group.body))) !== null) continue;
    if (store.dispatchBlocked) out.push({ groupId, kind, reason: "dispatch-blocked" });
    else if (store.db.prepare("SELECT id FROM recovery_blockers WHERE group_id=? AND scope='group'").get(groupId) !== undefined) out.push({ groupId, kind, reason: "group-blocker" });
  }
  return out;
}

/**
 * Tester follow-up I (seat L; dogfood g-28d9b560): every current work run the driver blocked anywhere but at a ccloop
 * failure (driveRecord.ts resumableBlockedRun) -- a run blocked at A2 before any provider call included -- with the
 * command that resumes it. Such a run has no recovery blocker row, so `recovery list` said nothing while its task sat
 * blocked (half an hour in the dogfood run); the group summary counts the same runs in recoveryBlockerCount.
 */
function blockedRunRows(store: ControlStore, unreadable: ReadonlySet<string>): Array<{ groupId: string; taskId: string; runId: string; blockedAt: string; reason: string | null; next: string; note?: string }> {
  const out: ReturnType<typeof blockedRunRows> = [];
  // Two indexed arms merged in rowid order (#644 §9.5): one OR across both made SQLite scan every run ever written.
  const rows = [
    ...store.db.prepare("SELECT rowid AS seq,id,body,active FROM runs WHERE active=1").all(),
    ...store.db.prepare("SELECT rowid AS seq,id,body,active FROM runs WHERE active=0 AND json_valid(body) AND json_extract(body,'$.drive.blockedReason')='checkpoint-id-conflict'").all(),
  ].sort((a, b) => Number(a.seq) - Number(b.seq));
  for (const row of rows) {
    if (unreadable.has(String(row.id))) continue;
    const run = parseJson(row.body, `run-invalid:${String(row.id)}`) as { runId?: unknown; groupId?: unknown; taskId?: unknown; phase?: unknown; state?: unknown; checkpointId?: unknown; liveCeilingStop?: unknown; drive?: { blockedAt?: unknown; blockedReason?: unknown; outcome?: unknown } };
    if (run.phase !== "work" || typeof run.runId !== "string" || run.runId !== String(row.id) || typeof run.groupId !== "string" || typeof run.taskId !== "string") continue;
    if (!(Number(row.active) === 1 && resumableBlockedRun(run)) && !repairableCeilingBlock(run, Number(row.active))) continue;
    out.push({ groupId: run.groupId, taskId: run.taskId, runId: run.runId, blockedAt: String(run.drive!.blockedAt),
      reason: typeof run.drive?.blockedReason === "string" ? run.drive.blockedReason.slice(0, 200) : null, next: recoveryRetryCommand(run.runId),
      ...(installationChangedBlock(run.drive?.blockedReason) ? { note: INSTALLATION_CHANGED_NOTE } : {}) });
  }
  return out;
}

/**
 * Tester follow-up J (#308): every current single call (a requirement's clarify, split or review, a flow call)
 * the driver blocked where recovery-retry resumes it, with that command -- a split whose worker never started sat blocked
 * while `recovery list` was empty. A call blocked on unknown usage is settled, not resumed, so its command names the
 * acknowledgement; its charge is shown where the requirement is (requirement show). So is one a stop closed with its usage
 * unknown (spec 2026-12-23 D3): inactive, but it holds its group's dispatch. Those are read only in the unarchived groups
 * whose ledger says so.
 */
function blockedCallRows(store: ControlStore, unreadable: ReadonlySet<string>, unmarked: UnmarkedGroups): Array<{ groupId: string; runId: string; purpose: string; blockedAt: string; reason: string | null; next: string; note?: string }> {
  const out: ReturnType<typeof blockedCallRows> = [];
  const held = unmarked.rows("rowid").filter(({ body }) => {
    try { const group = JSON.parse(body) as { ledger?: { usageUnknown?: unknown } }; return group.ledger?.usageUnknown === true && terminalKindOf(group) === null; } catch { return false; }
  }).map(({ id }) => id);
  const rows = [...store.db.prepare("SELECT id,active,body FROM runs WHERE active=1 ORDER BY rowid").all(),
    ...(held.length === 0 ? [] : store.db.prepare("SELECT id,active,body FROM runs WHERE active=0 AND group_id IN (SELECT value FROM json_each(?)) AND json_valid(body) AND json_extract(body,'$.phase')='single-call' ORDER BY rowid").all(JSON.stringify(held)))];
  for (const row of rows) {
    if (unreadable.has(String(row.id))) continue;
    const run = parseJson(row.body, `run-invalid:${String(row.id)}`) as { runId?: unknown; groupId?: unknown; phase?: unknown; purpose?: unknown; state?: unknown; drive?: { blockedAt?: unknown; blockedReason?: unknown; outcome?: unknown } };
    if (run.phase !== "single-call" || typeof run.runId !== "string" || run.runId !== String(row.id) || typeof run.groupId !== "string") continue;
    const active = Number(row.active) === 1;
    if (active && !resumableBlockedRun(run)) continue;
    // A purpose this Orca does not know is the run view's to refuse; this list skips it rather than fail every row.
    let purpose: string, block: ReturnType<typeof settleableSingleCallBlock>;
    try { purpose = singleCallPurposeOf(run)!; block = settleableSingleCallBlock(run as never); } catch { continue; }
    if (!active && block === null) continue;
    const advice = singleCallRetryAdvice(run as never, run.runId);
    const note = advice.note ?? (installationChangedBlock(run.drive?.blockedReason) ? INSTALLATION_CHANGED_NOTE : undefined);
    out.push({ groupId: run.groupId, runId: run.runId, purpose, blockedAt: typeof run.drive?.blockedAt === "string" ? run.drive.blockedAt : "stopped",
      reason: typeof run.drive?.blockedReason === "string" ? run.drive.blockedReason.slice(0, 200) : block?.reason ?? null,
      next: advice.next, ...(note === undefined ? {} : { note }) });
  }
  return out;
}

/**
 * Tester #604: a clarification round whose calls all failed ends `failed` with no draft and no blocked run, so no other
 * row names it while `orca status` sends the person here. `recovery retry --group` re-drafts it in place (stopIntent.ts
 * retryRequirementInTransaction); the same condition as the status line (reads.ts): no consensus, the latest round
 * failed, and no draft but a rejected one.
 */
function failedRoundRows(store: ControlStore, unmarked: UnmarkedGroups): Array<{ groupId: string; roundNo: number; reason: string | null; next: string }> {
  const out: Array<{ groupId: string; roundNo: number; reason: string | null; next: string }> = [];
  for (const row of unmarked.rows("rowid")) {
    const groupId = String(row.id);
    let body: Record<string, unknown>;
    try { body = JSON.parse(String(row.body)) as Record<string, unknown>; } catch { continue; }
    if (!hasRequirementBlock(body as { requirement?: unknown }) || terminalKindOf(body) !== null) continue;
    try {
      if (readRequirementGroup(store, groupId).requirement.consensus !== null) continue;
      const round = latestRound(store, groupId), draft = latestDraft(store, groupId);
      if (round === null || round.state !== "failed" || (draft !== null && draft.state !== "rejected")) continue;
      out.push({ groupId, roundNo: round.roundNo, reason: round.reasonCode ?? null, next: `orca recovery retry --group ${groupId}` });
    } catch { continue; }
  }
  return out;
}

/**
 * Tester follow-up K: every group whose claim a spend cap stopped (the block gateClaim recorded), with the command that
 * raises that cap. Only the Overview read the block, so `recovery list` was empty while the group waited for a top-up.
 */
function capBlockedRows(store: ControlStore): Array<{ groupId: string; scope: string; period: string; capTokens: number; grantTokens: number | null; next: string }> {
  const out: Array<{ groupId: string; scope: string; period: string; capTokens: number; grantTokens: number | null; next: string }> = [];
  for (const row of store.db.prepare("SELECT group_id FROM spend_cap_blocks ORDER BY group_id").all()) {
    const groupId = String(row.group_id);
    const block = readSpendCapBlock(store, groupId) as { scope?: unknown; period?: unknown; capTokens?: unknown; grantTokens?: unknown } | null;
    if (block === null || typeof block.scope !== "string" || typeof block.period !== "string" || typeof block.capTokens !== "number") continue;
    out.push({ groupId, scope: block.scope, period: block.period, capTokens: block.capTokens, grantTokens: typeof block.grantTokens === "number" ? block.grantTokens : null,
      next: asPerson(`orca usage set-cap --scope ${block.scope} --period ${block.period} --tokens <more than ${block.capTokens}>`) });
  }
  return out;
}

/**
 * Tester #434: a delivery the integration RECORD says was refused — a `working-tree` write the checkout would not take
 * (paths the person had edited), a working-tree prerequisite not written yet, a busy checkout — holds files the person
 * asked for while every other surface reads the group as done. `recovery list` names it with the command that retries it.
 * Only a blocking record is a row: `conflict`/`resolving` are already integration-review steps with their own copy, and an
 * idle or delivered record owes nothing.
 */
function integrationBlockedRows(_store: ControlStore, unmarked: UnmarkedGroups): Array<{ groupId: string; delivery: string; reason: string; next: string }> {
  const out: Array<{ groupId: string; delivery: string; reason: string; next: string }> = [];
  for (const row of unmarked.rows("id")) {
    let group: Record<string, unknown>;
    try { group = JSON.parse(String(row.body)) as Record<string, unknown>; } catch { continue; }
    if (archivedMarkOf(group) !== null) continue;
    const integration = readGroupIntegration(group);
    if (integration === null || integration.state !== "blocked" || typeof integration.reason !== "string") continue;
    out.push({ groupId: String(row.id), delivery: integration.scheme.delivery, reason: integration.reason.slice(0, 300),
      next: `orca group retry-integration ${String(row.id)}` });
  }
  return out;
}

/**
 * Stuck-runs spec 2026-11-17 S4 (#344 supplement): a task `held` behind a run a handoff stopped (inactive,
 * `settled-recoverable`) waits for a person, yet only `counts.blocked` said so. Each row names the run, whether it can be
 * continued from its checkpoint, and the commands that move it. A group still under a stop is left out: both commands
 * are refused there (stop-mode-conflict) and the stop's own state says what is next. So is an archived group.
 */
export function heldTaskOf(groupId: string, taskId: string, run: { state?: unknown; recoverable?: unknown; checkpointId?: unknown }, active: number): { continuable: boolean; next: string[] } | null {
  if (active !== 0 || run.state !== "settled-recoverable") return null;
  const continuable = run.recoverable === true && typeof run.checkpointId === "string";
  return { continuable, next: [...(continuable ? [`orca task continue ${groupId} ${taskId}`] : []), `orca task retry ${groupId} ${taskId}`] };
}

/**
 * Group dead ends spec 2026-12-23 D4: a task blocked behind a run a handoff stop settled unrecoverable, and the one command
 * that moves it. `task retry` starts it again once its usage is known; unknown usage is settled first; where `settle-usage`
 * can never take the run (a usage event past a gap, evidence that is gone), only archiving the group ends it. The admission itself
 * decides, so a refusal that passes (a stop being placed, a reserve to raise) keeps the settlement as the advice. Another ended
 * run's unknown usage holds the whole group, so its command is the advice for every such task.
 */
function stoppedTaskOf(store: ControlStore, groupId: string, taskId: string, run: z.infer<typeof persistedRunSchema>, active: number): { reason: string; next: string[] } | null {
  if (active !== 0 || run.state !== "settled-unrecoverable") return null;
  const reason = unrecoverableStopReason(store, groupId, run.runId);
  if (reason === null) return null;
  const pending = store.db.prepare("SELECT 1 FROM usage_events WHERE run_id=? AND seq>?").get(run.runId, run.highWater) !== undefined;
  if (!pending && !run.unknown.work && !run.unknown.handoff) return { reason, next: usageHolderNext(store, groupId) ?? [`orca task retry ${groupId} ${taskId}`] };
  let settleable = true;
  try { settlementEvidence(store, run as never, settlementAdmission(store, run as never)); } catch (error) {
    if (!(error instanceof ControlError)) throw error;
    settleable = !["run-usage-not-settleable", "run-usage-pending", "run-stop-proof-required"].includes(error.code);
  }
  if (!settleable) return { reason, next: [`orca group archive ${groupId}`] };
  const acknowledge = settlementAcknowledgeFor(run as never), command = `orca task settle-usage ${groupId} ${taskId} --acknowledge ${acknowledge}`;
  return { reason, next: [acknowledge === "release-unmetered" ? asPerson(command) : command] };
}

/**
 * The command that ends the unknown usage of an ended run of this group, null when none has any: while one does, the group
 * claims nothing and `task retry` is refused, so it comes first, whichever task is asked about.
 */
function usageHolderNext(store: ControlStore, groupId: string): string[] | null {
  const row = store.db.prepare("SELECT id,body FROM runs WHERE group_id=? AND active=0 AND json_valid(body) AND (json_extract(body,'$.unknown.work')=1 OR json_extract(body,'$.unknown.handoff')=1) ORDER BY rowid LIMIT 1").get(groupId);
  if (row === undefined) return null;
  const holder = parseJson(row.body, `run-invalid:${String(row.id)}`) as z.infer<typeof persistedRunSchema>;
  if (settleableSingleCallBlock(holder as never) !== null) return [runRetryCommand(holder as never, holder.runId)];
  return typeof holder.taskId === "string" ? stoppedTaskOf(store, groupId, holder.taskId, holder, 0)?.next ?? null : null;
}

function stoppedTaskRows(store: ControlStore, unmarked: UnmarkedGroups): NonNullable<RecoveryViewV1["stoppedTasks"]> {
  const out: NonNullable<RecoveryViewV1["stoppedTasks"]> = [];
  const rows = store.db.prepare("SELECT w.group_id,w.id,w.body,r.id AS run_id,r.body AS run_body,r.active FROM work_items w JOIN runs r ON r.id=json_extract(w.body,'$.currentRunId')"
    + " WHERE w.group_id IN (SELECT value FROM json_each(?)) AND json_valid(w.body) AND json_extract(w.body,'$.status')='blocked' AND r.active=0 AND json_valid(r.body)"
    + " AND json_extract(r.body,'$.state')='settled-unrecoverable' AND NOT EXISTS (SELECT 1 FROM stop_intents s WHERE s.group_id=w.group_id) ORDER BY w.group_id,w.id").all(unmarked.openIds);
  for (const row of rows) {
    const groupId = String(row.group_id), runId = String(row.run_id);
    const work = parseJson(row.body, `work-invalid:${String(row.id)}`) as { kind?: unknown; taskId?: unknown };
    if (work.kind !== "task" || typeof work.taskId !== "string") continue;
    const stopped = stoppedTaskOf(store, groupId, work.taskId, parseJson(row.run_body, `run-invalid:${runId}`) as never, Number(row.active));
    if (stopped !== null) out.push({ groupId, taskId: work.taskId, runId, ...stopped });
  }
  return out;
}

/**
 * #478 §5.4: every task waiting after a live-ceiling stop -- at the group cap or at its pause line -- with every way on
 * (usagePause.ts ceilingStopExits), outside an archived group. Such a run is settled, so no other row of the list names it.
 * Tester #513: an auto-continued stop whose own grant the overshoot emptied is `ready` (not waiting), and is listed too --
 * its wait is the task's own budget, whose only exits are the top-up retry and accept-attempt.
 */
function ceilingStopRows(store: ControlStore, unmarked: UnmarkedGroups): NonNullable<RecoveryViewV1["ceilingStops"]> {
  const out: NonNullable<RecoveryViewV1["ceilingStops"]> = [];
  const rows = store.db.prepare("SELECT group_id,id,body FROM work_items WHERE group_id IN (SELECT value FROM json_each(?)) AND json_valid(body) AND ("
    + "(json_extract(body,'$.status')='blocked' AND (json_extract(body,'$.groupCapStop') IS NOT NULL OR json_extract(body,'$.usagePause') IS NOT NULL))"
    + " OR (json_extract(body,'$.status')='ready' AND json_extract(body,'$.allowancePredecessorRunId') IS NOT NULL)) ORDER BY group_id,id").all(unmarked.openIds);
  for (const row of rows) {
    const groupId = String(row.group_id);
    const group = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    if (group === undefined || archivedMarkOf(JSON.parse(String(group.body))) !== null) continue;
    const work = parseJson(row.body, `work-invalid:${String(row.id)}`) as Record<string, unknown>;
    const exits = ceilingStopExits(store, groupId, work);
    if (exits !== null) {
      const { runId, cause, next, alternatives, detail, readyFunding } = exits;
      out.push({ groupId, taskId: String(work.taskId), runId, cause, next, ...(alternatives === undefined ? {} : { alternatives }), ...(detail === undefined ? {} : { detail }),
        ...(readyFunding?.fundingWait === undefined ? {} : { fundingWait: readyFunding.fundingWait }) });
    }
  }
  return out;
}

function heldTaskRows(store: ControlStore, unmarked: UnmarkedGroups): Array<{ groupId: string; taskId: string; runId: string; continuable: boolean; next: string[] }> {
  const out: Array<{ groupId: string; taskId: string; runId: string; continuable: boolean; next: string[] }> = [];
  const rows = store.db.prepare("SELECT group_id,id,body FROM work_items WHERE group_id IN (SELECT value FROM json_each(?)) AND json_valid(body) AND json_extract(body,'$.status')='held' ORDER BY group_id,id").all(unmarked.openIds);
  for (const row of rows) {
    const groupId = String(row.group_id);
    const work = parseJson(row.body, `work-invalid:${String(row.id)}`) as { kind?: unknown; taskId?: unknown; currentRunId?: unknown };
    if (work.kind !== "task" || typeof work.taskId !== "string" || typeof work.currentRunId !== "string") continue;
    const group = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    if (group === undefined) continue;
    const groupBody = JSON.parse(String(group.body)) as { stopped?: unknown };
    if (groupBody.stopped === true || archivedMarkOf(groupBody) !== null
      || store.db.prepare("SELECT 1 FROM stop_intents WHERE group_id=?").get(groupId) !== undefined) continue;
    const runRow = store.db.prepare("SELECT body,active FROM runs WHERE id=?").get(work.currentRunId);
    if (runRow === undefined) continue;
    const held = heldTaskOf(groupId, work.taskId, parseJson(runRow.body, `run-invalid:${work.currentRunId}`) as never, Number(runRow.active));
    if (held !== null) out.push({ groupId, taskId: work.taskId, runId: work.currentRunId, ...held });
  }
  return out;
}

/**
 * Stuck-runs spec 2026-11-17 S4 (third bullet), S2: an active work run a stop could not end, with the commands that move
 * it. `handoff-unresolved`: its newest handoff request's outcome is unknown (the deadline and grace passed, the run is
 * still collected) -- abandon it, or ask for the handoff again. `abandon-unresolved`: a person abandoned it and ccloop did
 * not stop it within the handoff grace (driverHandoff.ts noteAbandonUnresolved) -- a handoff stop is the other way out.
 * Orca never kills a process; either row also clears when the run reports its terminal.
 *
 * Correction 3 (review 2026-11-18, finding 8): a row offers no step that would be refused. A run already abandoned is not
 * offered `run abandon` (run-abandon-pending) -- it waits for ccloop to stop it at its lowered ceiling, so watching it comes
 * first. A group that already has a handoff or shutdown stop is not offered `stop-handoff` (stop-already-active /
 * stop-mode-conflict); an outcome-unknown request is asked for again by `recovery retry` instead.
 */
function unresolvedRunRows(store: ControlStore, unreadable: ReadonlySet<string>): Array<{ groupId: string; taskId: string; runId: string; code: "handoff-unresolved" | "abandon-unresolved"; next: string[] }> {
  const out: Array<{ groupId: string; taskId: string; runId: string; code: "handoff-unresolved" | "abandon-unresolved"; next: string[] }> = [];
  for (const row of store.db.prepare("SELECT id,body FROM runs WHERE active=1 ORDER BY rowid").all()) {
    if (unreadable.has(String(row.id))) continue;
    const run = parseJson(row.body, `run-invalid:${String(row.id)}`) as { runId?: unknown; groupId?: unknown; taskId?: unknown; phase?: unknown; state?: unknown; abandon?: { unresolvedAt?: unknown } };
    if (run.phase !== "work" || typeof run.runId !== "string" || run.runId !== String(row.id) || typeof run.groupId !== "string" || typeof run.taskId !== "string") continue;
    const { groupId, taskId, runId } = { groupId: run.groupId, taskId: run.taskId, runId: run.runId };
    const request = store.db.prepare("SELECT state FROM handoff_requests WHERE group_id=? AND run_id=? ORDER BY rowid DESC LIMIT 1").get(groupId, runId);
    if (run.state === "accepted" && typeof run.abandon?.unresolvedAt === "number") {
      const stopMode = store.db.prepare("SELECT mode FROM stop_intents WHERE group_id=?").get(groupId)?.mode;
      const stopStep = stopMode === "handoff" || stopMode === "shutdown"
        ? request?.state === "outcome-unknown" ? [recoveryRetryCommand(runId)] : []
        : [`orca group stop-handoff ${groupId}`];
      out.push({ groupId, taskId, runId, code: "abandon-unresolved", next: [...stopStep, `orca run show ${runId}`] });
      continue;
    }
    if (request?.state === "outcome-unknown") out.push({ groupId, taskId, runId, code: "handoff-unresolved",
      next: run.abandon === undefined ? [asPerson(`orca run abandon ${groupId} --run ${runId} --note <why>`), recoveryRetryCommand(runId)] : [`orca run show ${runId}`, recoveryRetryCommand(runId)] });
  }
  return out;
}

type ReviewFixStopRow = { groupId: string; taskId: string; runId: string; reason: string; next: string[] };

/** An exhausted review fix remains visible after close-run, when the generic terminal-run row disappears. */
function reviewFixStopRows(store: ControlStore, unmarked: UnmarkedGroups): ReviewFixStopRow[] {
  const out: ReviewFixStopRow[] = [];
  for (const row of unmarked.rows("rowid")) {
    const groupId = String(row.id);
    try {
      const body = JSON.parse(String(row.body));
      if (archivedMarkOf(body) !== null) continue;
      const stop = terminalExhaustedReviewFix(store, groupId, reviewOf(body));
      if (stop === null) continue;
      const reason = stop.acceptanceRefusal === null ? "terminal:exhausted" : `terminal:exhausted; attempt-accept-refused:${stop.acceptanceRefusal}`;
      out.push({ groupId, taskId: stop.taskId, runId: stop.runId, reason, next: [stop.next] });
    } catch { continue; } // The individual group read reports unreadable records.
  }
  return out;
}

type TerminalRunRow = { groupId: string; taskId: string; runId: string; outcome: string; next: "settle-usage" | "close-run"; outOfBounds?: string[]; retryAfter?: string };

/**
 * Terminal runs whose accounting a person or agent still has to end, with the one command each needs (#169).
 * D5 (salvage narrow fix): a run Orca's own bound stopped (outcome succeeded, `out-of-bounds:<paths>`) is listed too, with the
 * paths and, when they are a parallel sibling's frozen claim, the sibling a retry should wait for (`task retry --after`).
 */
/**
 * The paths of an `out-of-bounds:` reason (executionDriver.ts step C): `a,b` for one repository; for a multi-directory run
 * `key:a,b;key2:c`, each path kept with its directory as `key:a`.
 */
function outOfBoundsPaths(listed: string, multi: boolean): string[] {
  if (!multi) return listed.split(",").filter((path) => path !== "");
  return listed.split(";").flatMap((entry) => {
    const colon = entry.indexOf(":");
    if (colon <= 0) return entry === "" ? [] : [entry];
    const key = entry.slice(0, colon);
    return entry.slice(colon + 1).split(",").filter((path) => path !== "").map((path) => `${key}:${path}`);
  });
}

function terminalRunRows(store: ControlStore, unreadable: ReadonlySet<string>): TerminalRunRow[] {
  const out: TerminalRunRow[] = [];
  for (const row of store.db.prepare("SELECT id,body FROM runs WHERE active=1 ORDER BY rowid").all()) {
    if (unreadable.has(String(row.id))) continue;
    const run = parseJson(row.body, `run-invalid:${String(row.id)}`) as { runId?: unknown; groupId?: unknown; taskId?: unknown; phase?: unknown; state?: unknown; unknown?: { work?: unknown; handoff?: unknown };
      drive?: { blockedAt?: unknown; outcome?: unknown; blockedReason?: unknown; dirs?: unknown; parallelClaim?: { siblingIds?: unknown } } };
    if (run.phase !== "work" || typeof run.runId !== "string" || run.runId !== String(row.id) || typeof run.groupId !== "string" || typeof run.taskId !== "string") continue;
    if (run.drive?.blockedAt !== "C" || typeof run.drive.outcome !== "string") continue;
    const bound = run.state === "blocked" && boundStoppedBlock(run.drive);
    if (run.drive.outcome === "succeeded" && !bound) continue;
    const next = run.unknown?.work === true || run.unknown?.handoff === true ? "settle-usage" : "close-run";
    if (!bound) { out.push({ groupId: run.groupId, taskId: run.taskId, runId: run.runId, outcome: run.drive.outcome, next }); continue; }
    const paths = outOfBoundsPaths((run.drive.blockedReason as string).slice(OUT_OF_BOUNDS_BLOCK.length), Array.isArray(run.drive.dirs));
    // Review I5: the sibling the run view and the card name too (retryAfterSibling's rule, read from the store here).
    const ids = run.drive.parallelClaim?.siblingIds;
    let sibling = Array.isArray(ids) && typeof ids[0] === "string" ? ids[0] : null;
    if (sibling !== null) { try { if (siblingWaitsOn(readWork(store, run.groupId, sibling), run.taskId)) sibling = null; } catch { sibling = null; } }
    out.push({ groupId: run.groupId, taskId: run.taskId, runId: run.runId, outcome: run.drive.outcome, next, outOfBounds: paths, ...(sibling === null ? {} : { retryAfter: sibling }) });
  }
  return out;
}

/** A reference the run holds; `sha256` null when it names only an id (resolveEvidence takes the row's hash, tester #723). */
type EvidenceRef = { evidenceId: string; kind: string; sha256: string | null };

function artifactById(evidenceId: string, kind: string): EvidenceRef {
  if (!idSchema.safeParse(evidenceId).success) return blocked("evidence-id-invalid");
  return { evidenceId, kind, sha256: null };
}

function evidenceRefs(store: ControlStore, runId: string, groupId: string, run: PersistedRun): EvidenceRef[] {
  const refs = new Map<string, EvidenceRef>();
  const remember = (ref: EvidenceRef): void => {
    const prior = refs.get(ref.evidenceId);
    if (prior && prior.sha256 !== null && ref.sha256 !== null && prior.sha256 !== ref.sha256) return blocked("evidence-reference-conflict");
    // An id-only reference adds nothing to one that names the hash; the hash, once named, is the one checked.
    if (!prior || (prior.sha256 === null && ref.sha256 !== null)) refs.set(ref.evidenceId, ref);
  };
  const add = (value: unknown, kind: string, required = false): void => {
    if (value === null || value === undefined) {
      if (required) return blocked("evidence-reference-missing");
      return;
    }
    const parsed = artifactSchema.safeParse(value);
    if (!parsed.success) return blocked("evidence-reference-invalid");
    remember({ evidenceId: parsed.data.artifactId, kind, sha256: parsed.data.hash });
  };
  if (run.runId !== runId || run.groupId !== groupId) return blocked("run-evidence-owner");
  for (const { kind, ref } of savedFormatFailureEvidence(store, run)?.refs ?? []) add(ref, kind, true);
  for (const row of store.db.prepare("SELECT body,seq FROM usage_events WHERE run_id=? ORDER BY seq").all(runId)) {
    add((parseJson(row.body, "usage-event-invalid") as { source?: unknown }).source, "usage", true);
  }
  for (const row of store.db.prepare("SELECT body FROM checkpoints WHERE run_id=? ORDER BY id").all(runId)) {
    const body = parseJson(row.body, "checkpoint-invalid") as { artifacts?: unknown[]; snapshot?: unknown; handoff?: unknown; stopProof?: unknown };
    if (!Array.isArray(body.artifacts)) return blocked("checkpoint-artifacts-invalid");
    for (const ref of body.artifacts ?? []) add(ref, "artifact", true);
    add(body.snapshot, "snapshot"); add(body.handoff, "handoff", true);
    if (body.stopProof !== null && body.stopProof !== undefined) {
      if (typeof body.stopProof !== "object" || !("source" in body.stopProof)) return blocked("checkpoint-stop-proof-invalid");
      add((body.stopProof as { source: unknown }).source, "stop-proof", true);
    }
  }
  for (const row of store.db.prepare("SELECT kind,body FROM outbox ORDER BY id").all()) {
    const body = parseJson(row.body, "outbox-evidence-invalid") as Record<string, unknown>;
    if (body.runId !== runId) continue;
    if (body.artifacts !== undefined && !Array.isArray(body.artifacts)) return blocked("outbox-artifacts-invalid");
    for (const ref of body.artifacts ?? [] as unknown[]) add(ref, String(row.kind), true);
    add(body.snapshot, String(row.kind)); add(body.source, String(row.kind));
  }
  for (const row of store.db.prepare("SELECT id,group_id,state,body FROM handoff_requests WHERE run_id=? ORDER BY id").all(runId)) {
    if (String(row.group_id) !== groupId) return blocked("handoff-evidence-owner");
    const bodyJson = String(row.body);
    const body = parseStored(handoffBodySchema, bodyJson, "handoff-evidence-invalid");
    if (body.requestId !== String(row.id) || body.runId !== runId || body.state !== String(row.state)
      || canonicalBytes(body).toString("utf8") !== bodyJson
      || sortedUnique(body.evidenceIds).join("\0") !== body.evidenceIds.join("\0")) return blocked("handoff-evidence-identity");
    for (const evidenceId of body.evidenceIds) remember(artifactById(evidenceId, "handoff-request"));
  }
  for (const row of store.db.prepare("SELECT group_id,scope,body FROM recovery_blockers WHERE run_id=? ORDER BY id").all(runId)) {
    if (String(row.group_id) !== groupId || !["run", "global"].includes(String(row.scope))) return blocked("recovery-evidence-owner");
    const bodyJson = String(row.body);
    const body = parseStored(blockerBodySchema, bodyJson, "recovery-evidence-invalid");
    if (canonicalBytes(body).toString("utf8") !== bodyJson
      || sortedUnique(body.evidenceIds).join("\0") !== body.evidenceIds.join("\0")) return blocked("recovery-evidence-identity");
    for (const evidenceId of body.evidenceIds) remember(artifactById(evidenceId, "recovery-blocker"));
  }
  return [...refs.values()].sort((left, right) => compareText(left.evidenceId, right.evidenceId));
}

export async function readRunEvidence(store: ControlStore, runId: string): Promise<EvidenceManifestV1> {
  const row = idSchema.safeParse(runId).success
    ? store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId)
    : undefined;
  if (!row) throw new ControlError("run-not-found");
  const groupId = String(row.group_id);
  const snapshot = readGroupSnapshot(store, groupId);
  // Read-degrade spec D2: only this run is checked; its own failed check still refuses its manifest, named by its reason.
  const [unreadable] = groupRunRead(store, groupId, snapshot, runId).unreadable;
  if (unreadable !== undefined) return blocked(unreadable.reason);
  const run = requireRunProjection(snapshot, runId);
  const entries = await Promise.all(evidenceRefs(store, runId, groupId, run).map(async ref => {
    const downloadUrl = `/api/control/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(ref.evidenceId)}`;
    const resolved = await resolveEvidence(store, ref.evidenceId, ref.sha256);
    if (resolved.state === "invalid") return blocked("evidence-artifact-invalid");
    // Tester #469/#723: evidence reclaimed or lost (row or bytes gone) is one entry marked missing; the rest is listed.
    if (resolved.state === "missing") return { ...ref, byteLength: null, missing: true as const, downloadUrl };
    return { ...ref, sha256: resolved.hash, byteLength: resolved.bytes.byteLength, downloadUrl };
  }));
  const parsed = evidenceManifestSchema.safeParse({ schema: "orca-run-evidence-v1", runId, entries });
  if (!parsed.success) return blocked(`evidence-manifest:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * Issue-fixes spec §5.2 Reads: GET /api/control/runs/:runId/activity. The evidence route's scope checks: an id that is
 * not an id, or a run this store does not hold (another project's), is run-not-found.
 */
export function readRunActivityView(store: ControlStore, runId: string): RunActivityV1 {
  const row = idSchema.safeParse(runId).success ? store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId) : undefined;
  if (!row) throw new ControlError("run-not-found");
  const parsed = runActivitySchema.safeParse({ schema: "orca-run-activity-v1", runId, entries: readRunActivity(store, runId, 200) });
  if (!parsed.success) return blocked(`run-activity:${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data;
}

/**
 * Agent selection spec §6.8 (plan T14): the preview the panel binds its confirm to. It is the confirm's own
 * resolution (W6-1), not a second implementation -- a hash computed two ways would refuse every confirm as
 * agent-selection-changed, or accept one it should not. An unknown group is `group-not-found`, from the resolution.
 */
export async function readSelectionPreview(
  store: ControlStore,
  port: Pick<ExecutionPort, "resolveAgent">,
  operatorId: string,
  groupId: string,
): Promise<AgentSelectionPreviewV1> {
  const resolved = await resolveGroupSelections({ store, port }, groupId, operatorId, "preview");
  const prefs = readAgentPreferences(store, operatorId).preferences;
  const rolePreview = async (slot: "worker" | "estimator") => {
    try {
      const { partial, provenance } = resolveSelection(slotLayers(slot, prefs, resolved.groupOverrides, undefined, { group: resolved.planLayers.group.worker }), prefs.perAgent);
      const answer = await port.resolveAgent(partial);
      return { kind: "resolved" as const, frozen: frozenSlotOf(answer, partial, descriptorProvenance(partial, answer.selection, provenance)) };
    } catch (error) {
      if (!(error instanceof ControlError)) throw error;
      return (nonDurableControlErrorClassifications as Record<string, string>)[error.code] === "transient"
        ? { kind: "unavailable" as const, code: peerCode(error) }
        : { kind: "rejected" as const, code: error.code };
    }
  };
  const rolePreviews = { worker: await rolePreview("worker"), estimator: await rolePreview("estimator") };
  const slots = resolved.slots.map(({ key, slot, taskId, outcome, warning }) => ({
    key, slot, taskId, outcome, ...(warning === undefined ? {} : { warning }),
  }));
  const parsed = agentSelectionPreviewSchema.safeParse({ schema: "orca-agent-selection-preview-v1", groupId, ...resolved, slots, rolePreviews });
  if (!parsed.success) return blocked(`agent-preview:${parsed.error.issues[0]?.path.join(".")}:${parsed.error.issues[0]?.message}`);
  return parsed.data;
}

function settlementPreview(store: ControlStore, run: z.infer<typeof persistedRunSchema>, snapshot: GroupReadSnapshot): Pick<RunViewV1, "unknownUsageSettlement"> {
  if (run.usageSettlement === undefined && !run.unknown.work && !run.unknown.handoff) return {};
  const refusalFor = (acknowledge?: SettleAcknowledge): string | null => {
    try { const disposition = settlementAdmission(store, run, { store, groupId: snapshot.groupId, readWork: id => {
      const result = snapshot.decodeWork(id);
      if (result === undefined) throw new ControlError("work-not-found");
      return decodedValue(result);
    } }, acknowledge); settlementEvidence(store, run, disposition); } catch (error) { return error instanceof ControlError ? error.code : "run-usage-not-settleable"; }
    return null;
  };
  const refusalReason = refusalFor();
  // Tester follow-up F §2 (#116): the observed-floor form, offered while unsettled with a finite remainder and a known floor.
  // Tester follow-up I (seat K): a worker-lost run with none of ccloop's has the floor 0 beyond what it observed (workerLostFloor).
  const floor = workerLostFloor(run as never);
  // Tester follow-up I (G spec §16): or an expectation-model run's live ceiling in place of a finite remainder.
  const observedFloor = run.usageSettlement === undefined && (run.remaining.work.tokens !== null || boundingCeilingOf(run) !== null) && floor !== null
    ? (reason => ({ observedFloor: { tokens: floor, allowed: reason === null, refusalReason: reason } }))(refusalFor("charge-observed-floor")) : {};
  // Spec 2026-11-06 §3.3 (finding 6): Orca's refused attempt is named on the run; the person's path stays offered.
  const auto = store.db.prepare("SELECT original_status,body_json FROM commands WHERE group_id=? AND id=?").get(run.groupId, approximateCommandId(run.runId, run.generation));
  const approximateRefusal: unknown = auto !== undefined && Number(auto.original_status) >= 400 ? JSON.parse(String(auto.body_json))?.error?.code : undefined;
  return { unknownUsageSettlement: { generation: run.generation, highWater: run.highWater, remaining: run.remaining, allowed: refusalReason === null, refusalReason, acknowledge: settlementAcknowledgeFor(run),
    ...(run.usageSettlement === undefined ? {} : { settlement: run.usageSettlement }), ...(typeof approximateRefusal === "string" && approximateRefusal !== "" ? { approximateRefusal } : {}), ...observedFloor } };
}

/** Tester follow-up G Part 4.7: one stored record as the group view lists it (the summary inline, the handoff on request). */
export function taskHandoffView(stateDir: string, record: TaskHandoffRecord): TaskHandoffViewV1 {
  const stored = readStoredHandoff(stateDir, record.groupId, record.taskId, record.runId);
  return {
    taskId: record.taskId, runId: record.runId, outcome: record.outcome, handoff: record.handoff, summary: record.summary,
    summaryText: stored?.summary ?? null, recordedAt: record.recordedAt, notesMerged: record.notesMerged.length,
  };
}

function handoffsView(store: ControlStore, groupId: string): { handoffs?: TaskHandoffViewV1[] } {
  const records = readHandoffRecords(store.stateDir, groupId);
  if (records.length === 0) return {};
  const byTask = [...records].sort((left, right) => (left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0));
  return { handoffs: byTask.map((record) => taskHandoffView(store.stateDir, record)) };
}

function liveNotesView(body: unknown): { liveNotes?: LiveNoteViewV1[] } {
  const notes = liveNotesOf(body);
  if (notes.length === 0) return {};
  return { liveNotes: notes.map((note) => ({ noteId: note.noteId, taskId: note.taskId, text: note.text, at: note.at, by: note.by, state: note.state, delivered: note.delivered ?? null })) };
}

/** #748 rev2 R2.5: a run's memory record as the run view states it -- ccloop's echo of the same bundle confirms it. */
function runMemoryView(memory: DriveMemory, report: DriveRecord["memoryReport"], terminal: boolean): RunMemoryView {
  if (!("sha256" in memory)) return memory;
  const confirmed = report !== undefined && report.sha256 === memory.sha256;
  return { attached: { ids: memory.ids, tokens: memory.tokens }, confirmation: confirmed ? "confirmed" : terminal ? "not-confirmed" : "pending" };
}
