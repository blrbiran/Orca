import { join } from "node:path";
import { autoConfirmCandidates, integrationConflictCandidates } from "./groupScans.js";
import { applyFlowCommand, type FlowCommand } from "../flow/flowCommands.js";
import { applyPlanLibraryCommand, type PlanLibraryCommand } from "./planLibrary/commands.js";
import { applyScheduleCommand, type ScheduleCommand } from "./schedules/commands.js";
import { schedulesPass, type SchedulePassDeps } from "./schedules/pass.js";
import type { FlowDeps } from "../flow/kernel.js";
import { peerCode, peerErrorCode, peerFailure } from "./ccloopPort.js";
import {portFor,readStartEnvelope,retainSavedInterruption,readDriverRun,describeError,groupStopped} from "./executionDriver.js";
import { readSavedResultEligibility,applyVerifySavedResult,type VerifySavedResultCommand } from "./savedResultRecovery.js";
import { allocationCommitment, finiteCommitment, budgetFits, budgetShortfall, budgetShortfallDetail, type BudgetAmount } from "./tokenPolicy.js";
import { appliedWorkAttempts } from "../shared/budgetSuggestions.js";
import { EXPECTATION_FLOOR_TOKENS, expectationModelApplies, writeTokenIntent } from "./expectationModel.js";
import { repoTaskHistory } from "./estimateHistory.js";
import { applyUsagePauseDecide, continueGroupCapStops, type UsagePauseDecideCommand } from "./usagePause.js";
import { hasTokenPolicy, enableOptionalTokenPolicy } from "./fundedAllowance.js";
import { budgetAmountSchema, safeInteger } from "./schema.js";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { applyWebCommand, lookupWebCommandReplay, preflightWebCommand, type WebCommandContext } from "./commandLedger.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { dimensions, zero } from "./commands.js";
import { ControlError, type KnownControlErrorCode } from "./errors.js";
import { buildBudgetEstimateRequest, ESTIMATE_GRANT, estimateGrantFor, withEstimateGrant, GOAL_REVIEW, TASK_HANDOFF, TASK_WORK, provenance, residual, safeNumber, sumAmounts, persistEstimateArtifacts, estimateCapabilityDegradationReasons, singleCallOutputBound } from "./estimator.js";
import { deriveContract, offPlanEntryOf, prepareExecutionSnapshot, readConfirmedTaskExecution, replaceTaskInSnapshot } from "./executionSnapshot.js";
import { ownWritesDenied } from "./parallelClaims.js";
import { answeredPartials, currentPartials, readGroupAgentOverrides, RECONCILE_SLOT_KEY, resolveGroupSelections, taskSlotKey, type GroupSelectionResolution } from "./agentFreeze.js";
import type { ExecutionPort } from "./executionPort.js";
import { isDirGroup, type DirProjectOf } from "./dirGroup.js";
import type { MultiDirProjectOf } from "./multiGroup.js";
import { isMultiGroup } from "./multiGroup.js";
import { estimatorSlotFor, importControlPlanAsync, rejectedEstimatorRequest, type AsyncImportDeps, type ImportCommand, type ImportDefaults, type ImportOrigin } from "./planImport.js";
import { readAgentPreferences } from "./agentPreferences.js";
import { applyAgentSwitch, AUTO_AGENT, resolveAgentSwitch, unlockedAgent } from "./agentSwitch.js";
import { frozenWorkAgent } from "./agentFreeze.js";
import { failoverTargets, installationRests, installationStreaks } from "./quotaRest.js";
import { intersectCapabilities, sameProfileHash, type ExecutionProfileRouter } from "./profiles.js";
import { estimatorLayerAuthority, type FrozenSlot } from "./agentSelection.js";
import { estimatorSettings } from "./estimatorCompatibility.js";
import { allWork, effectivePlanCanonicalJson, estimateIsStale, readArchivedPlan, readBudgetProposal, readEstimateRecord, readWork, type BudgetProposalRecord, type EstimateRecord, type EstimateWithdrawnReason } from "./queries.js";
import { groupExecutionPendingInStore } from "./executionPending.js";
import { agentSelectionSchema, amountSchema } from "./schema.js";
import { writeCanonicalRecord, readCanonicalRecord } from "./snapshot.js";
import { estimateExecutionContractSchema, executionSnapshotSchema } from "./webProtocol.js";
import { parkEstimate } from "./estimateParking.js";
import { nextClaimableTask, scheduleStart, type StartCommand } from "./webDispatch.js";
import { settleSingleCallUsageInTransaction } from "./singleCallSettlement.js";
import { settleableSingleCallBlock } from "./singleCall.js";
import { singleCallHandler } from "./singleCallPurposes.js";
import type { SingleCallPrepareDeps, SingleCallRunRow } from "./singleCallPurposes.js";
import { applyHandoffStop, applyPauseDispatch, applyRecoveryRetry, applyResumeDispatch, readStopIntent, type HandoffStopCommand, type PauseCommand, type RecoveryRetryCommand, type ResumeDispatchCommand, type StopDeps } from "./stopIntent.js";
import { applyContinueTask, applyResumeFromHandoff, type ContinueTaskCommand, type ResumeFromHandoffCommand } from "./continuation.js";
import { applyAddLiveNote, writeRunLiveNotes, type AddLiveNoteCommand } from "./liveNotes.js";
import { applySettleUnknownUsage, type SettleUnknownUsageCommand } from "./settleUnknownUsage.js";
import { applyAcceptAttempt, prepareAcceptAttempt, type AcceptAttemptCommand } from "./acceptAttempt.js";
import { applyAbandonRun, type AbandonRunCommand } from "./abandonRun.js";
import { applyAnswerPreexistingFailure, type AnswerPreexistingFailureCommand } from "./preexistingFailure.js";
import { applyRetryTask, autoRetryFundingRefusal, workerLostFundingRefusal, type RetryTaskCommand } from "./retryTask.js";
import { overGrantBlockRuns, unblockedStatus } from "./overGrantBlock.js";
import { applySetWorkspaceMode, type SetWorkspaceModeCommand } from "./workspaceSettings.js";
import { prepareResolution } from "./integrationResolve.js";
import { controlWorkspaceRoots } from "./workspace.js";
import { applyRecheckAcceptance, applyWaiveAcceptance, applyAcceptTestChanges, type AcceptTestChangesCommand, type RecheckAcceptanceCommand, type WaiveAcceptanceCommand } from "./groupAcceptanceCommands.js";
import { applyReopenTask, type ReopenTaskCommand } from "./reopenTask.js";
import { applyRequirementAmendCriterion, applyReviewAccept, applyReviewFix, applyReviewRerun, type RequirementAmendCriterionCommand, type ReviewAcceptCommand, type ReviewFixCommand, type ReviewRerunCommand } from "./requirementReviewCommands.js";
import { applyAcceptNoChange, writeAcceptNoChangeProof, type AcceptNoChangeCommand } from "./acceptNoChange.js";
import { applyAllowRequest, applyRevokeAllowance, type AllowRequestCommand, type RevokeAllowanceCommand } from "./allowanceCommands.js";
import { activeAllowances, applyDecisionAllowances, pathsCovered, type GroupAllowance } from "./groupAllowances.js";
import { applyIntegrateNow, type IntegrateNowCommand } from "./integrationCommands.js";
import { applyResolveIntegrationConflict, applyRetryIntegration, applySetGroupIntegration, applySetIntegrationScheme, type ResolveIntegrationConflictCommand, type RetryIntegrationCommand, type SetGroupIntegrationCommand, type SetIntegrationSchemeCommand } from "./integrationCommands.js";
import { applyResolveFolderChange, type ResolveFolderChangeCommand } from "./folderChangeCommands.js";
import { applyMultiDirLanding, type MultiDirLandingCommand } from "./multiLanding.js";
import { applyRequirementResplit, type RequirementResplitCommand } from "./requirementResplit.js";
import { applyArchiveGroup, applyCloseGroup, applyUnarchiveGroup, applyUncloseGroup, type ArchiveGroupCommand, type CloseGroupCommand, type UnarchiveGroupCommand, type UncloseGroupCommand } from "./archiveGroup.js";
import { applyCloseRun, type CloseRunCommand } from "./terminalRunClosure.js";
import { refuseUnnamedDebugChecks } from "./debugChecks.js";
import { readCorrectionList, type CorrectionListItemV1 } from "./correctionState.js";
import { applyCorrectionDebugOpen, archiveUnstartedDebugGroups, debugGroupIdFor, type CorrectionDebugOpenCommand } from "./debugGroup.js";
import { DEBUG_SETTLE_FAILED, readSystemDebugMark, stuckDebugRun, writeSystemDebugSettled, type SystemDebugMark } from "./systemDebug.js";
import { ladderDecisionOf, type LadderSkip } from "./ladderSkip.js";
import { claimQuotaProbeInTransaction, probeStateOf, quotaProbeWorkItemId } from "./quotaProbeCall.js";
import { allTasksDone, anyTaskFailed, applySystemDebugOpen, terminallyFailedRun, quotaProbeCandidates, ladderCandidates, ladderLevelOneCommandId, ladderFacts, quotaWaitCandidates, failoverCandidates, failoverCommandId, isFailoverGroup, SWITCHABLE_AGENT_SOURCES, settleSystemDebug, systemDebugGroupId, systemDebugGroups, type SystemDebugOpenCommand, isGroupSource, workerLostCandidates, parallelClaimCandidates, workerLostCommandId, WORKER_LOST_RESTARTS } from "./systemDebug.js";
import { QUIET_GIT, revParse, workBranchRef } from "./workspace.js";
import { git } from "../scheduler/gitExec.js";

import { applySetCriteriaReview, criteriaDecisionIdOf, criteriaReviewCandidates, criteriaReviewFacts, criteriaReviewVerdict, type SetCriteriaReviewCommand } from "./criteriaReview.js";
import { flagDecision, ratifyFlag, readFlaggedDecision } from "./flaggedDecisions.js";
import { join as joinPath } from "node:path";
import { authoredAllocationTokens, decideFundedAllowance } from "./fundedAllowance.js";
import { failedRunDetail, groupWorkerAgent, MODEL_REVIEW_ADMIT_MS, newestConfirmedGroup, rangeDenylist, reviewAgentOf, reviewInputsOf, reviewPathDenied, type ReviewRunFacts } from "./modelReview/run.js";
import { writeReviewInputs } from "./modelReview/inputs.js";
import { FINDINGS_PATH, validatorCommand } from "./modelReview/plan.js";
import { parseFindings, validateFindings, type Finding } from "./modelReview/findings.js";
import { cutRange, rangeOf } from "./checks/range.js";
import { landedGroups } from "./integrationCheck.js";
import { groupStopState } from "./stopIntent.js";
import { readGroupOrchestration } from "./orchestration.js";
import type { PartialSelection } from "./agentSelection.js";
import { integrationCheckFacts, runIntegrationCheck } from "./integrationCheck.js";
import { unionSetup } from "./setupUnion.js";
import { applyResumeCheck, applyRunCheckNow, applySetCheckLocks, applySetCheckSettings, applySetScheduledCheck, type CheckCommand } from "./checks/commands.js";
import { migrateIntegrationMeta } from "./checks/migrate.js";
import { applyCheckEnded, asked, consumeStarters, dueStarters, initialiseSlots, prepareRange, projectTargets, rangeFacts, recordCheckEnded, recordCheckSkipped, recordCheckStarted, type CheckEnd, type Starters } from "./checks/pass.js";
import type { CheckRange, RangeGroup } from "./checks/range.js";
import type { CheckKind } from "./checks/settingsSchema.js";
import { readUsageCalendar } from "./usageCalendar.js";
import { effectiveChecks } from "./checks/settings.js";
import { applySetFlowLocks, applySetFlowSettings, type FlowSettingsCommand } from "../flow/settingsCommands.js";
import { readCheckState, type CheckState } from "./checks/state.js";
import { evaluateTrigger } from "./checks/trigger.js";
import { gitChild } from "./integrationGit.js";
import { applyCorrectionClose, applyCorrectionRecord, applyCorrectionWithdraw, type CorrectionCloseCommand, type CorrectionRecordCommand, type CorrectionWithdrawCommand, type PanelCorrections } from "./correctionCommands.js";
import { recordActivity } from "./activity.js";
import { DISPATCHED_PERSON_DIRNAME, commandClientFor, commandContextFor, commandPrincipalFor, withCommandContext } from "./commandClient.js";
import { applyApprovePendingDecision, applyRatifyFlaggedDecision, applyRejectPendingDecision, prepareApproval, prepareRejection, type ApprovePendingDecisionCommand, type ApprovePrepared, type RatifyFlaggedDecisionCommand, type RejectPendingDecisionCommand, type RejectPrepared } from "./decisionCommands.js";
import { readCorrections } from "../corrections/store.js";
import { autoConfirmBlocker, autoConfirmCommandId, selectionOperatorOf, workingTreeDefaultCopy } from "./autoConfirm.js";
import { unsetNamedSuite } from "./fullSuite.js";
import { autoStartPass, ORCHESTRATION_ACTOR, readOrchestrationSettings, recordConfirmed, type PrerequisiteReader } from "./orchestration.js";
import { applySetOrchestrationSettings, type SetOrchestrationSettingsCommand } from "./orchestrationCommands.js";
import { applyAddGroupDependency, applyRemoveGroupDependency, prerequisiteDone, waitingPrerequisites, type AddGroupDependencyCommand, type RemoveGroupDependencyCommand } from "./groupEdges.js";
import { readWithdrawals, withdrawnIds } from "../corrections/withdrawals.js";
import { isGroupArchived } from "./archivedMark.js";
import { checkScheme, preflightScheme, readGroupIntegration, targetFailureDetail, validateHistoryTasks, REPOSITORY_CHECK, suggestedTarget, type GroupIntegration, type IntegrationScheme } from "./integrationScheme.js";
import { applySpendCommand, type SpendCommand } from "./spendCommands.js";
import { applySetAgentPreferences, type SetAgentPreferencesCommand } from "./agentPreferences.js";
import { applyAgentUpdate, hasPendingAgentUpdate, pendingAgentUpdateCommand, readAgentUpdateRevision, reconcilePendingAgentUpdates, type ApplyAgentUpdateCommand } from "./agentUpdates.js";
import type { AgentObservation, AgentPreview } from "./agentInstallationProtocol.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { capStatuses, claimCapBlocking, clearSpendCapBlock, gateClaim } from "./spendCaps.js";
import { groupRepoIdOf } from "./usageLedger.js";
import { effectiveTaskLabels, normalizeInputLabels, readTaskLabelState } from "./labels.js";
import { TASK_AMENDMENT_SCHEMA, appendObservedPaths, effectivePlanTask, mirrorObservedWrites, observedPathAmendmentSchema, observedPathOverlaps, readObservedPathChain, validateObservedPathScopes, workBodyOf, writeTaskAmendment } from "./taskAmendments.js";
import { expandLoopPlan, expandRecipe, normalizeLoopSkills, type LoopRecipe, type LoopSkills, type LoopTaskExpansion } from "./loopPlans.js";
import { taskContractSchema } from "../scheduler/planFile.js";
import { profileMembers, SyncskillError, type SyncskillOptions } from "../skills/syncskill.js";
import type { Amount } from "./types.js";
import type { ControlStore } from "./store.js";
import type { PathPolicyMissV1 } from "./pathPolicyMisses.js";
import type { CommandLookupV1, CommandSuccessV1, EffectiveProposalEditPayload, RawAuthorityCommandV1, ProfileBindingV1 } from "./webProtocol.js";
import type { AdmissionGate } from "./admissionGate.js";
import { budgetBalance, isTerminalRunState } from "./budget.js";
import { reopenProposalBodies, type Body } from "./proposalReopen.js";
import { isTerminallyFailedRun, recoveryRetryCommand, type DriveRecord } from "./driveRecord.js";
import { hasRequirementBlock, latestDraft, latestRound, readRequirementGroup, refuseClarifying, setRequirementLimit } from "./requirementRecords.js";
import { insertSingleCallRun } from "./singleCallLedger.js";
import { applyRequirementDraftEdit, type RequirementDraftEditCommand } from "./requirementDraftEdit.js";
import {
  applyRequirementAnswer, applyRequirementClarifyMore, applyRequirementRevise, applyRequirementClassify, applyRequirementSetAgent, applyRequirementConsensus, applyRequirementDraftAccept, applyRequirementDraftFeedback, applyRequirementOpen,
  type RequirementAnswerCommand, type RequirementClarifyMoreCommand, type RequirementReviseCommand, type RequirementClassifyCommand, type RequirementSetAgentCommand, type RequirementConsensusCommand, type RequirementDraftAcceptCommand, type RequirementDraftFeedbackCommand, type RequirementOpenCommand,
} from "./requirementCommands.js";

/** Task 4 review I-1: the confirm step's one HEAD read is bounded (a hung git never holds the read). */
const TARGET_HEAD_TIMEOUT_MS = 10_000;

export type ProposalEditCommand = Extract<RawAuthorityCommandV1, { verb: "proposal-edit" }>;
export type ReestimateCommand = Extract<RawAuthorityCommandV1, { verb: "estimate" }>;
export type ConfirmCommand = Extract<RawAuthorityCommandV1, { verb: "confirm" }>;
export type SetLimitCommand = Extract<RawAuthorityCommandV1, { verb: "set-limit" }>;
export type ProposalSetAgentCommand = Extract<RawAuthorityCommandV1, { verb: "proposal-set-agent" }>;
export type SetTaskLabelsCommand = Extract<RawAuthorityCommandV1, { verb: "set-task-labels" }>;
export type SetTaskLoopCommand = Extract<RawAuthorityCommandV1, { verb: "set-task-loop" }>;
export type WebCommandResult = CommandLookupV1["body"];
export interface WebServiceDeps extends AsyncImportDeps {
  admissionGate?: AdmissionGate; now?: () => Date; knownRepository?: (repoId: string) => boolean;
  /** Integration spec §3.3: a known repository's path, for the git checks that run before a setter's transaction. */
  resolveRepository?: (repoId: string) => string;
  /** Agent selection spec §6.4 (W6-19): the same port the panel's profiles use; confirm resolves selections through it. */
  port: Pick<ExecutionPort, "resolveAgent" | "listAgents" | "readFeatures" | "observeAgentInstallations" | "previewAgentInstallations" | "applyAgentInstallations">;
  /** Syncskill integration spec §10.5: confirm looks up each declared profile through it. Absent means not configured. */
  syncskill?: SyncskillOptions;
  /**
   * Control run decisions plan Task 10: where reject-pending-decision records its correction (the panel's
   * correctionsDir, Rule 17), and as whom: the panel's resolved identity `/api/corrections` stamps (cross-plan
   * resolution 1). Either absent, reject is refused corrections-store-unconfigured.
   */
  correctionsDir?: string;
  correctionsBy?: string;
  /**
   * Task setup and check retry spec §4.7 (final-review fix wave, I1): collects a run's task results again (the driver's
   * collector). The ladder pass calls it for a run it holds; absent (no driver), nothing is collected again.
   */
  scheduleTaskResults?: (runId: string) => void;
  /** Flow engine spec §14.2: the flow kernel's production ports (a panel with an execution driver); null: none. */
  flowDeps?: () => FlowDeps | null;
  /** Review finding I4: the registered `dir` projects a flow may start on (their settings key and folder); absent: none. */
  flowProjects?: () => ReadonlyArray<{ repoId: string; path: string }>;
  /**
   * Dir-requirements spec §5.1-§5.2: the registered `dir` project a repo id names (the panel builds it from the same
   * projects-file entries as flowProjects); absent, every project is a repository. Read by requirement-open (the frozen
   * dir workspace), import-plan and the debug opens (refused), and the route's dispatched-run payload check.
   */
  dirProjectOf?: DirProjectOf;
  /**
   * Multi-directory projects spec §4.3, §5.2: a multi-dir repo id has no single path (the settings setters refuse it) and
   * its members are what requirement-open freezes. Absent, no id is a multi id.
   */
  multiDirRepoId?: (repoId: string) => boolean;
  multiDirProjectOf?: MultiDirProjectOf;
  /** Debug task plan Task 11: what correction-record/-withdraw need from the panel (correctionCommands.ts). Absent, both refuse corrections-store-unconfigured. */
  panelCorrections?: PanelCorrections;
  /**
   * Debug task plan Task 6: every configured repository with its trusted path, for correction-debug-open's lookup of the
   * repository whose projectKey a correction names. Absent, no repository matches (correction-repository-unknown).
   */
  listRepositories?: () => Array<{ repoId: string; path: string }>;
  /** Debug task plan Task 6 (fix round 1): the repoId the panel gives a project key (controlRepoKey); absent, only remote-derived keys match. */
  repoIdOfProjectKey?: (projectKey: string) => string;
  /** Test seams into approve's and reject's git/store steps (decisionCommands.ts), passed through unchanged. */
  decisionSeams?: { beforeCas?: () => Promise<void>; beforeRecord?: () => Promise<void>; beforeOpen?: () => Promise<void> };
}
interface EstimateRun { runId: string; groupId: string; workItemId: string; phase: string; state: string; claimOrdinal: null; providerAttemptOrdinal: number; remaining: { work: Amount; handoff: Amount }; cumulative: { work: Amount; handoff: Amount }; unknown: { work: boolean; handoff: boolean }; [key: string]: unknown }

import { completeEstimateInStore, completeEstimateInTransaction, readWebGroup, same, saveWebAuthority, setReserve, type EstimateFailure, type Group } from "./estimateSettlement.js";
export { completeEstimateInStore, completeEstimateInTransaction, readWebGroup, saveWebAuthority, setReserve, type EstimateFailure };
/**
 * Spec §10.5: what confirm's profile lookups answered, decided inside the transaction like a slot failure. `kinds` maps
 * each agents-table installation id to its kind, asked of ccloop only when the read before the transaction saw a task
 * that needs it; null when it was not asked.
 */
type SkillLookup = { members: Map<string, string[]>; kinds: Map<string, string> | null } | { failure: unknown };
const UNCONFIGURED_SYNCSKILL: SyncskillOptions = { bin: null, env: {} };
const SYNCSKILL_REFUSALS = ["skills-profile-empty", "skills-shape", "syncskill-missing", "syncskill-output-invalid", "syncskill-output-too-large", "syncskill-timeout", "syncskill-unconfigured"] as const satisfies readonly KnownControlErrorCode[];
/** One `profile ls` per distinct profile the tasks' effective recipes declare, in name order, one at a time. */
async function lookupSkillProfiles(store: ControlStore, groupId: string, syncskill: SyncskillOptions, port: Pick<ExecutionPort, "listAgents">): Promise<SkillLookup> {
  const profiles = new Set<string>();
  let declared = false;
  try {
    for (const archived of readArchivedPlan(store, groupId).plan.tasks) {
      const skills = effectivePlanTask(store, groupId, archived, workBodyOf(store, groupId, archived.taskId)).loop?.skills;
      if (skills !== undefined) declared = true;
      if (skills !== undefined && "profile" in skills) profiles.add(skills.profile);
    }
  } catch { return { members: new Map(), kinds: null }; } // the transaction's own checks name what could not be read
  // Spec §4.2 / §10.5: any declared skills, names included, need syncskill at run start, so confirm refuses without it.
  if (declared && syncskill.bin === null) return { failure: new ControlError("syncskill-unconfigured") };
  const members = new Map<string, string[]>();
  for (const profile of [...profiles].sort()) {
    try { members.set(profile, await profileMembers(syncskill, profile)); } catch (error) { return { failure: syncskillRefusal(error) }; }
  }
  const kinds = await agentKinds(port, declared);
  return "failure" in kinds ? kinds : { members, kinds: kinds.kinds };
}
/**
 * Human ruling 2026-10-03 (session 9d95e6c8): a task with skills on an agent other than claude is refused when it is
 * confirmed or changed, not first at run start, where it could only be ended by stopping its group. The kind comes from
 * ccloop's own table view (listAgents). ccloop's acceptStart still refuses it at run start, for a table changed since.
 */
/** H6 approved design (2026-10-05): Claude and Codex support frozen skills, and OMP since 2026-10-13 (spec 2026-10-13-omp-skill-injection-design.md); ccloop's table supplies the kind. */
async function agentKinds(port: Pick<ExecutionPort, "listAgents">, needed: boolean): Promise<{ kinds: Map<string, string> | null } | { failure: unknown }> {
  if (!needed) return { kinds: null };
  try { return { kinds: new Map((await port.listAgents()).installations.map(installation => [installation.id, installation.kind])) }; } catch (failure) { return { failure }; }
}
function assertSkillsAgent(kinds: Map<string, string> | null, taskId: string, agentId: string): void {
  // Not asked: the read before the transaction saw no such task (a draft then, or no skills), so the state moved since.
  if (kinds === null) throw new ControlError("proposal-version-conflict");
  const kind = kinds.get(agentId);
  if (kind !== "claude" && kind !== "codex" && kind !== "omp") throw new ControlError("skills-unsupported-agent", `${taskId}:${agentId}:${kind ?? "not-in-table"}`);
}
/**
 * Spec §10.5, H3: the profile set-task-loop must look up, or null. Only a confirmed task whose payload declares a profile
 * other than its recipe's needs one: a draft task is frozen later by confirm, and an unchanged declaration keeps the
 * frozen entry as it is. Read before the transaction; the transaction re-checks (a confirm in between is refused).
 */
function profileToLookUp(store: ControlStore, groupId: string, taskId: string, skills: LoopSkills | undefined): string | null {
  if (skills === undefined || !("profile" in skills)) return null;
  try {
    if (readBudgetProposal(store, groupId).state === "editable") return null;
    const archived = readArchivedPlan(store, groupId).plan.tasks.find(task => task.taskId === taskId);
    if (archived === undefined) return null;
    const current = effectivePlanTask(store, groupId, archived, workBodyOf(store, groupId, taskId)).loop?.skills;
    return current !== undefined && "profile" in current && current.profile === skills.profile ? null : skills.profile;
  } catch { return null; } // the transaction's own checks name what could not be read
}
async function lookupProfile(profile: string | null, syncskill: SyncskillOptions, port: Pick<ExecutionPort, "listAgents">, needKinds: boolean): Promise<SkillLookup> {
  let members = new Map<string, string[]>();
  // profileMembers refuses an unset ORCA_SYNCSKILL_BIN itself (syncskill-unconfigured).
  if (profile !== null) {
    try { members = new Map([[profile, await profileMembers(syncskill, profile)]]); } catch (error) { return { failure: syncskillRefusal(error) }; }
  }
  const kinds = await agentKinds(port, needKinds);
  return "failure" in kinds ? kinds : { members, kinds: kinds.kinds };
}
/** A confirmed group's task whose payload declares skills: its frozen agent's kind is checked (a draft task's, at confirm). */
function confirmedWithSkills(store: ControlStore, groupId: string, skills: LoopSkills | undefined): boolean {
  if (skills === undefined) return false;
  try { return readBudgetProposal(store, groupId).state !== "editable"; } catch { return false; } // the transaction's own checks name what could not be read
}
function syncskillRefusal(error: unknown): unknown {
  if (!(error instanceof SyncskillError)) return error;
  if (error.code.startsWith("syncskill-failed:")) return new ControlError("syncskill-failed", error.code.slice("syncskill-failed:".length));
  const known = SYNCSKILL_REFUSALS.find(code => code === error.code);
  return known === undefined ? error : new ControlError(known);
}
/**
 * Issue #147 (session 3cfc2e73): an estimate's answer is a suggestion applied to an editable proposal, and the claim
 * withdraws any estimate whose proposal is confirmed (withdrawalReason). Booking one on a confirmed proposal left a dead
 * row and an `estimate-created` answer, so createEstimate refuses before it reserves or inserts anything.
 */
function refuseConfirmedProposal(proposal: BudgetProposalRecord): void {
  if (proposal.state === "confirmed") throw new ControlError("proposal-confirmed");
}
function prestart(group: Group): void {
  // Tester #368a (batch D C1): the detail says why; the next step is the CLI's (task retry --agent), not a proposal change.
  if (group.status === "running" || group.status === "review" || group.status === "done") throw new ControlError("grant-amendment-unsupported", "group-started");
  if (group.status !== "draft" && group.status !== "ready") throw new ControlError("group-state-invalid");
}

/** An observed path extension is written only inside the retry command's transaction. */
export function applyObservedPathAmendment(store: ControlStore, groupId: string, taskId: string, sourceRunId: string,
  misses: readonly PathPolicyMissV1[], commandId: string, actor: string):
  { originalContractHash: string; derivedContractHash: string; executionSnapshotHash: string } {
  const proposal = readBudgetProposal(store, groupId), archived = readArchivedPlan(store, groupId).plan.tasks.find(task => task.taskId === taskId);
  const work = workBodyOf(store, groupId, taskId) as Record<string, any> | null;
  const row = store.db.prepare("SELECT active,body FROM runs WHERE id=?").get(sourceRunId);
  if (proposal.state !== "confirmed" || proposal.executionSnapshotHash === null || archived === undefined || work === null
    || work.currentRunId !== sourceRunId || work.status !== "ready" || row === undefined || Number(row.active) !== 0)
    throw new ControlError("recovery-blocked", "observed-path-source-state");
  const run = JSON.parse(String(row.body)) as { runId: string; groupId: string; taskId: string; state: string;
    drive?: { outcome?: string; pathPolicyMisses?: PathPolicyMissV1[] } };
  if (run.runId !== sourceRunId || run.groupId !== groupId || run.taskId !== taskId || run.state !== "settled-failed"
    || run.drive?.outcome !== "blocked_waiting_human" || !canonicalBytes(run.drive.pathPolicyMisses).equals(canonicalBytes(misses)))
    throw new ControlError("recovery-blocked", "observed-path-source-evidence");
  const earlier = readObservedPathChain(store, groupId, taskId, work);
  if (earlier.some(record => record.sourceRunId === sourceRunId)) throw new ControlError("recovery-blocked", "observed-path-source-reused");
  const beforeTask = effectivePlanTask(store, groupId, archived, work);
  const before = readConfirmedTaskExecution(store, groupId, taskId);
  if (work.originalContractHash !== beforeTask.originalContractHash || work.contract?.contentAddressedHash !== beforeTask.originalContractHash
    || work.derivedContractHash !== before.derivedContractHash) throw new ControlError("recovery-blocked", "observed-path-work-identity");
  const original = taskContractSchema.parse(JSON.parse(beforeTask.originalContractCanonicalJson));
  let changed: ReturnType<typeof appendObservedPaths>, scopes: ReturnType<typeof validateObservedPathScopes>;
  try { changed = appendObservedPaths(original, misses); scopes = validateObservedPathScopes(original, misses); }
  catch (error) { throw new ControlError("observed-paths-invalid", error instanceof Error ? error.message : "path-invalid"); }
  const groupTasks = readArchivedPlan(store, groupId).plan.tasks;
  const byTask = new Map(groupTasks.map((task) => [task.taskId, workBodyOf(store, groupId, task.taskId) as { status?: string; dependsOn?: string[] } | null]));
  const ordered = (later: string, earlier: string, seen = new Set<string>()): boolean => {
    if (seen.has(later)) return false;
    seen.add(later);
    return (byTask.get(later)?.dependsOn ?? []).some((dependency) => dependency === earlier || ordered(dependency, earlier, seen));
  };
  for (const other of groupTasks) {
    if (other.taskId === taskId || ["done", "completed"].includes(byTask.get(other.taskId)?.status ?? "")) continue;
    const contract = taskContractSchema.parse(JSON.parse(effectivePlanTask(store, groupId, other, workBodyOf(store, groupId, other.taskId)).originalContractCanonicalJson));
    for (const scope of scopes) {
      let overlap: boolean;
      try { overlap = observedPathOverlaps(original, scope, contract); }
      catch { throw new ControlError("observed-paths-conflict", `unreadable:${other.taskId}`); }
      if (overlap && !ordered(other.taskId, taskId) && !ordered(taskId, other.taskId))
        throw new ControlError("observed-paths-conflict", `${other.taskId}:${scope.path}`);
    }
  }
  for (const row of store.db.prepare("SELECT group_id,body FROM runs WHERE active=1 AND group_id<>?").all(groupId)) {
    const otherRun = JSON.parse(String(row.body)) as { phase?: unknown; state?: unknown; taskId?: unknown };
    if (otherRun.phase !== "work" || otherRun.state === "blocked" || typeof otherRun.taskId !== "string") continue;
    const otherGroupId = String(row.group_id);
    let contract: z.infer<typeof taskContractSchema>;
    try { contract = readConfirmedTaskExecution(store, otherGroupId, otherRun.taskId).contract; }
    catch { throw new ControlError("observed-paths-conflict", `unreadable:${otherGroupId}:${otherRun.taskId}`); }
    for (const scope of scopes) {
      let overlap: boolean;
      try { overlap = observedPathOverlaps(original, scope, contract); }
      catch { throw new ControlError("observed-paths-conflict", `unreadable:${otherGroupId}:${otherRun.taskId}`); }
      if (overlap) throw new ControlError("observed-paths-conflict", `${otherGroupId}:${otherRun.taskId}:${scope.path}`);
    }
  }
  const originalJson = canonicalBytes(changed).toString("utf8"), originalHash = sha256Canonical(changed);
  const snapshot = executionSnapshotSchema.parse(JSON.parse(readCanonicalRecord(store, proposal.executionSnapshotHash)));
  const workAllocation = snapshot.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "work");
  const handoffAllocation = snapshot.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "handoff");
  if (workAllocation === undefined || handoffAllocation === undefined) throw new ControlError("recovery-blocked", "observed-path-allocations");
  // Off-plan writes spec W2: the task keeps its frozen siblings (replaceTaskInSnapshot below copies its entry as it is).
  const derived = deriveContract({ ...beforeTask, originalContractHash: originalHash, originalContractCanonicalJson: originalJson,
    work: workAllocation.amount, handoff: amountSchema.parse(handoffAllocation.amount) }, proposal.proposalVersion, offPlanEntryOf(snapshot, taskId));
  const frozenSkill = snapshot.skills?.find(entry => entry.taskId === taskId);
  const rebuilt = replaceTaskInSnapshot(snapshot, taskId, derived.derivedContractHash,
    { work: workAllocation, handoff: handoffAllocation }, frozenSkill === undefined ? null : { profile: frozenSkill.profile, names: [...frozenSkill.names] });
  const version = (work.observedPathsVersion ?? 0) + 1;
  if (!Number.isSafeInteger(version)) throw new ControlError("numeric-overflow");
  const record = observedPathAmendmentSchema.parse({ schema: "orca-observed-path-amendment-v1", groupId, taskId, version,
    previousAmendmentHash: work.observedPathAmendmentHash ?? null, sourceRunId, misses: [...misses],
    previousOriginalContractHash: beforeTask.originalContractHash, nextOriginalContractHash: originalHash,
    previousDerivedContractHash: before.derivedContractHash, nextDerivedContractHash: derived.derivedContractHash, commandId, actor });
  const recordHash = sha256Canonical(record);
  writeCanonicalRecord(store, groupId, originalHash, originalJson);
  writeCanonicalRecord(store, groupId, derived.derivedContractHash, derived.canonicalJson);
  writeCanonicalRecord(store, groupId, recordHash, canonicalBytes(record).toString("utf8"));
  writeCanonicalRecord(store, groupId, rebuilt.snapshotHash, rebuilt.canonicalJson);
  try {
    const writes = mirrorObservedWrites(work.writes, original, misses);
    if (writes !== undefined) work.writes = writes;
  } catch { throw new ControlError("recovery-blocked", "observed-path-writes"); }
  Object.assign(work, { originalContractHash: originalHash, contract: { ...work.contract, contentAddressedHash: originalHash },
    derivedContractHash: derived.derivedContractHash, observedPathsVersion: version, observedPathAmendmentHash: recordHash, planChanged: true });
  store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), groupId, taskId);
  proposal.executionSnapshotHash = rebuilt.snapshotHash;
  saveWebAuthority(store, readWebGroup(store, groupId), proposal);
  recordProjectionChange(store, [groupId]);
  readConfirmedTaskExecution(store, groupId, taskId);
  return { originalContractHash: originalHash, derivedContractHash: derived.derivedContractHash, executionSnapshotHash: rebuilt.snapshotHash };
}
/**
 * For the commands that reopen the proposal or reset task state (edit, set-agent, confirm). Nothing on the Web path
 * moves the group past `ready`, so a claimed task is seen only on its own work item; reopening then would return a
 * running task to draft while its run continues. Estimates do not reset task state and keep prestart alone.
 */
function refuseAfterTaskStarted(store: ControlStore, id: string): void {
  for (const row of store.db.prepare("SELECT body FROM work_items WHERE group_id=?").all(id)) {
    const work = JSON.parse(String(row.body));
    if (work.kind === "task" && work.status !== "draft" && work.status !== "ready") throw new ControlError("grant-amendment-unsupported", "task-started");
  }
}
export function estimateCommitments(store: ControlStore, groupId: string): Array<{ ownerKind: "estimate"; ownerId: string; bucket: "work"; amount: Amount; fieldProvenance: ReturnType<typeof provenance> }> {
  return store.db.prepare("SELECT id FROM estimates WHERE group_id=? ORDER BY id").all(groupId).flatMap(row => {
    const estimate = readEstimateRecord(store, groupId, String(row.id));
    if (!["queued", "running", "start-unknown"].includes(estimate.state)) return [];
    let amount = estimate.grant;
    if (estimate.state !== "queued") {
      const runs = store.db.prepare("SELECT body FROM runs WHERE group_id=? AND work_item_id=? AND active=1").all(groupId, estimate.estimateId);
      if (runs.length !== 1) throw new ControlError("recovery-blocked");
      amount = amountSchema.parse(JSON.parse(String(runs[0].body)).remaining.work);
    }
    return [{ ownerKind: "estimate" as const, ownerId: estimate.estimateId, bucket: "work" as const, amount, fieldProvenance: provenance("system") }];
  });
}
/**
 * Estimate usable-answer spec, correction of 2026-10-20: why a queued estimate's answer could no longer be used, decided by
 * code at claim time for every queued estimate (a person's, an import's, a draft's or an automatic retry). The group has
 * started -- past pre-start, or its execution pending by the start guard's predicate (a Web start keeps the stored status
 * `ready` through the first run) -- the proposal is confirmed, or a newer estimate exists. The first that holds names it.
 */
function withdrawalReason(store: ControlStore, groupId: string, group: Group, proposal: BudgetProposalRecord, estimate: EstimateRecord): EstimateWithdrawnReason | null {
  if (group.status === "running" || group.status === "review" || group.status === "done" || groupExecutionPendingInStore(store, groupId)) return "group-started";
  if (proposal.state === "confirmed") return "proposal-confirmed";
  const newest = Number(store.db.prepare("SELECT MAX(estimate_version) AS n FROM estimates WHERE group_id=?").get(groupId)?.n ?? 0);
  if (newest > estimate.estimateVersion) return "superseded";
  return null;
}
/** The terminal `withdrawn` state: no run, no settlement, no retry; the grant leaves `committedRemaining` as a settlement's does. */
function withdrawEstimate(store: ControlStore, groupId: string, group: Group, proposal: BudgetProposalRecord, estimate: EstimateRecord, reason: EstimateWithdrawnReason): void {
  estimate.state = "withdrawn"; estimate.reasonCode = `estimate-withdrawn:${reason}`;
  group.ledger.committedRemaining = residual(group.reserved, zero(), estimate.grant);
  const balance = budgetBalance(group.limit, group.used, group.ledger.committedRemaining);
  group.ledger.budgetDeficit = balance.deficit;
  setReserve(proposal, balance.reserve);
  store.db.prepare("UPDATE estimates SET state=?,body=? WHERE group_id=? AND id=?").run(estimate.state, canonicalBytes(estimate).toString("utf8"), groupId, estimate.estimateId);
  clearSpendCapBlock(store, groupId, "estimate");
  saveWebAuthority(store, group, proposal); recordProjectionChange(store, [groupId]);
}
/**
 * `proposedLimit` (tester round 2 spec §4.2.5, review C1 / round 2 N2): a proposal-edit that raises the limit is checked
 * against that limit -- its deficit by `budgetBalance`, which never throws -- in place of the two checks against the
 * stored limit, and before any other use of it, so a deficit an estimate overrun left cannot refuse the raise that cures it.
 */
/**
 * Tester round 2 spec §5.2.2-§5.2.4: a queued estimate's grant in `group`, read now -- the group's remaining tokens
 * (`limit - used - committedRemaining`, before this grant is reserved) and the binding spend cap's headroom. A limited group
 * with no token left refuses with group-budget-unavailable (writer's decision D3).
 */
export function estimateGrantInStore(store: ControlStore, group: { limit: BudgetAmount; used: Amount; reserved: Amount } & Record<string, unknown>, requiredRequestTokens: number, at: number): Amount {
  const remainingTokens = group.limit.tokens === null ? null : group.limit.tokens - group.used.tokens - group.reserved.tokens;
  if (remainingTokens !== null && remainingTokens <= 0) throw new ControlError("group-budget-unavailable");
  const capHeadroom = capStatuses(store, groupRepoIdOf(group), at)[0]?.headroom ?? null;
  return estimateGrantFor({ limitTokens: group.limit.tokens, remainingTokens, capHeadroom, requiredRequestTokens });
}
export function assertKnownConservation(store: ControlStore, group: Group, proposal: BudgetProposalRecord, proposedLimit?: BudgetAmount): void {
  if (store.dispatchBlocked || group.ledger.usageUnknown) throw new ControlError("recovery-blocked");
  for (const row of store.db.prepare("SELECT body FROM runs WHERE group_id=?").all(group.groupId)) {
    const run = JSON.parse(String(row.body));
    if (!run.unknown || run.unknown.work || run.unknown.handoff) throw new ControlError("recovery-blocked");
  }
  if (proposedLimit !== undefined) {
    const { deficit } = budgetBalance(proposedLimit, group.used, group.reserved);
    if (dimensions.some(d => deficit[d] !== 0) || !same(group.ledger.explicitUnallocatedReserve, proposal.explicitUnallocatedReserve)) throw new ControlError("recovery-blocked");
  } else if (!same(group.ledger.explicitUnallocatedReserve, proposal.explicitUnallocatedReserve)
    || !same(residual(group.limit, group.used, group.reserved), proposal.explicitUnallocatedReserve)
    || dimensions.some(d => group.ledger.budgetDeficit[d] !== 0)) throw new ControlError("recovery-blocked");
  const commitments = proposal.allocations.filter(a => a.ownerKind !== "reserve").map(allocation => {
    if (allocation.ownerKind === "goal-review") {
      const remaining = amountSchema.safeParse(group.reviewRemaining);
      if (!remaining.success || !budgetFits(finiteCommitment(remaining.data),allocation.amount)) throw new ControlError("recovery-blocked");
      return remaining.data;
    }
    const row = store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(group.groupId, allocation.ownerId);
    if (!row) throw new ControlError("recovery-blocked");
    const work = JSON.parse(String(row.body));
    if(hasTokenPolicy(store,group.groupId)&&work.fundingReleased===true){
      const prior=store.db.prepare("SELECT active,body FROM runs WHERE id=? AND group_id=? AND work_item_id=?").get(work.currentRunId,group.groupId,work.workItemId);
      if(!prior||prior.active!==0||JSON.parse(String(prior.body)).unknown.work||JSON.parse(String(prior.body)).unknown.handoff)throw new ControlError("recovery-blocked","released-funding-invalid");
      return zero();
    }
    // Tester #437: one rule, shared with the writer (allocationCommitment) -- the two sides drifted and every budget
    // command answered 423 for a group with an appended fix task.
    if (["draft", "ready"].includes(work.status) || allocation.state === "terminal")
      return allocationCommitment(allocation.amount, { status: work.status, terminal: allocation.state === "terminal", tokenPolicy: hasTokenPolicy(store,group.groupId) });
    const current = typeof work.currentRunId === "string" ? store.db.prepare("SELECT body FROM runs WHERE group_id=? AND id=? AND work_item_id=?").get(group.groupId, work.currentRunId, allocation.ownerId) : undefined;
    if (!current) throw new ControlError("recovery-blocked");
    const run = JSON.parse(String(current.body));
    const remaining = budgetAmountSchema.safeParse(run.remaining?.[allocation.bucket]);
    if (!remaining.success || !budgetFits(finiteCommitment(remaining.data),allocation.amount)) throw new ControlError("recovery-blocked");
    return finiteCommitment(remaining.data);
  });
  // Tester follow-up G spec §2.1 (liveCeiling.ts): the active runs' outstanding live ceilings are a part of the reserve.
  const ceilings = (group as { liveCeilingReserved?: number }).liveCeilingReserved ?? 0;
  const expected = sumAmounts([...commitments, ...estimateCommitments(store, group.groupId).map(a => a.amount), { tokens: ceilings, activeMs: 0, attempts: 0, sessions: 0 }]);
  if (!same(expected, group.reserved)) throw new ControlError("recovery-blocked");
}
function success(context: WebCommandContext, result: CommandSuccessV1["result"], status = 200) {
  return { status, body: { schema: "orca-command-success-v1" as const, commandId: context.rawCommand.commandId, actorId: context.rawCommand.actorId,
    verb: context.rawCommand.verb, target: context.rawCommand.target, commandRevision: context.nextCommandRevision, projectionSeq: context.nextProjectionSeq,
    effectivePayloadHash: context.effectivePayloadHash, authorityCommandHash: context.authorityCommandHash, result } };
}
function groupId(command: RawAuthorityCommandV1): string {
  // Agent selection spec §12 I10 (plan-review P7): positively exclude the settings-scoped targets
  // (repository, operator) instead of assuming everything else carries a groupId.
  if (command.target.kind !== "group" && command.target.kind !== "task" && command.target.kind !== "run") throw new ControlError("group-not-found");
  return command.target.groupId;
}
function allocationFor(proposal: BudgetProposalRecord, target: EffectiveProposalEditPayload["operations"][number]["target"]) {
  const row = proposal.allocations.find(a => target.scope === "task" ? a.ownerKind === "task" && a.ownerId === target.taskId && a.bucket === target.allocation : a.ownerKind === "goal-review");
  if (!row) throw new ControlError("work-not-found");
  return row;
}
/**
 * Tester follow-up F §4 (#162): a task's work attempts is applied as appliedWorkAttempts of the estimate's (at least 2).
 * `appliedBefore` (confirmation's re-check of values already in the proposal) also accepts the estimate's own number, which
 * an apply before this rule wrote.
 */
function verifyModelField(store: ControlStore, id: string, proposal: BudgetProposalRecord, target: EffectiveProposalEditPayload["operations"][number]["target"], value: number|null, estimateId: string, appliedBefore = false): void {
  const estimate = readEstimateRecord(store, id, estimateId);
  if (estimate.state !== "ready" || !estimate.output || estimate.output.planHash !== proposal.planHash) throw new ControlError("proposal-version-conflict");
  const suggestion = target.scope === "goal-review" ? estimate.output.goalReviewReserve : estimate.output.tasks.find(t => t.taskId === target.taskId)?.[target.allocation];
  if (!suggestion) throw new ControlError("proposal-version-conflict");
  const estimated = suggestion[target.dimension];
  const applied = target.scope === "task" && target.allocation === "work" && target.dimension === "attempts" ? appliedWorkAttempts(estimated) : estimated;
  if (value !== applied && !(appliedBefore && value === estimated)) throw new ControlError("proposal-version-conflict");
}

/**
 * Budget defaults spec 2026-11-11 §7 item 3: in a group whose token limit is null, an estimate's task-work tokens, attempts
 * and active time are an expectation, so a `model` value for one is refused by name -- an old Web bundle cannot set the
 * ceiling either. A person's own (`human`) value is not refused; confirmation does not re-judge values applied before
 * (§7 item 8), so this is checked only where a value is applied.
 */
function refuseAdvisoryTaskWork(limit: { tokens: number | null }, dimensions: readonly string[]): void {
  const advisory = dimensions.find(d => d === "tokens" || d === "activeMs" || d === "attempts");
  if (limit.tokens === null && advisory !== undefined) throw new ControlError("estimate-advisory-in-unlimited-group", advisory);
}

/**
 * W6: a suggestion is applied only from an estimate built from the tasks' current effective contracts. Not part of
 * verifyModelField: confirmation re-checks values already applied, and a later plan change does not undo them.
 */
function refuseStaleEstimate(store: ControlStore, id: string, estimateId: string): void {
  if (estimateIsStale(readEstimateRecord(store, id, estimateId), effectivePlanCanonicalJson(store, id))) throw new ControlError("estimate-stale");
}

/**
 * A draft proposal's commitments -- every non-reserve allocation plus every in-flight estimate -- with the reserve row
 * reset to what the group limit leaves of them. Shared by every proposal change (editProposal, proposalSetAgent,
 * setTaskLoop; loop plans ruling P5), each of which then reopens the proposal with the returned commitments.
 */
function resetDraftReserve(store: ControlStore, id: string, group: Group, proposal: BudgetProposalRecord): Amount {
  const commitments = sumAmounts([...proposal.allocations.filter(a => a.ownerKind !== "reserve").map(a => hasTokenPolicy(store,id)&&a.ownerKind==="task"?{...a.amount,tokens:0}:amountSchema.parse(a.amount)), ...estimateCommitments(store, id).map(a => a.amount)]);
  try { setReserve(proposal, residual(proposal.groupLimit, group.used, commitments)); }
  catch (error) {
    if (!(error instanceof ControlError) || error.code !== "group-budget-unavailable") throw error;
    // #311: name each dimension and the exact missing amount on the proposed draft; preserve the same refusal code and atomic rollback.
    const shortfalls = dimensions.flatMap(d => {
      const limit = proposal.groupLimit[d];
      if (limit === null) return [];
      const missing = BigInt(group.used[d]) + BigInt(commitments[d]) - BigInt(limit);
      return missing > 0n ? [`${d}:+${missing}`] : [];
    });
    if (shortfalls.length === 0) throw error;
    throw new ControlError("group-budget-unavailable", shortfalls.join(","));
  }
  return commitments;
}

/**
 * Any proposal change returns it to editable: the version advances and every confirmation-time fact is dropped. The body
 * transformation is `reopenProposalBodies` (proposalReopen.ts), shared with the schema 18 → 19 repair (tester round 2 §4.3.1).
 */
function reopenProposal(store: ControlStore, id: string, group: Group, proposal: BudgetProposalRecord, commitments: Amount): void {
  readGroupIntegration(group); // a scheme that does not parse refuses by name, as before
  const works = store.db.prepare("SELECT id,body FROM work_items WHERE group_id=?").all(id).map(row => ({ id: String(row.id), body: JSON.parse(String(row.body)) as Record<string, unknown> }));
  reopenProposalBodies(group as unknown as Body, proposal as unknown as Body, works.map(work => work.body), commitments);
  for (const work of works) if (work.body.kind === "task") store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work.body), id, work.id);
  saveWebAuthority(store, group, proposal);
}

/** Web commands only publish durable authority. Provider invocation belongs to scheduler delivery. */
/** One control store has one panel owner. Hold a fold across awaited Git calls, including an archive of its debug group. */
const activeLadderFolds = new WeakMap<ControlStore, Set<string>>();
function foldingLadders(store: ControlStore): Set<string> {
  let set = activeLadderFolds.get(store);
  if (set === undefined) { set = new Set(); activeLadderFolds.set(store, set); }
  return set;
}

/**
 * A confirmed ladder owns the source run until it folds or settles; a draft ladder remains supersedable. Answers the
 * ladder's id for the refusal's detail -- with, when its debug run is stuck where a recovery retry resumes it (tester
 * #332), that command: the ladder holds the task until then, so the refusal names what moves it.
 */
function confirmedLadderFor(store: ControlStore, groupId: string, taskId: string, runId: string): string | null {
  const debugGroupId = systemDebugGroupId({ kind: "ladder", groupId, taskId, runId: null });
  if (foldingLadders(store).has(debugGroupId)) return debugGroupId;
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(debugGroupId);
  if (row === undefined || isGroupArchived(store, debugGroupId)) return null;
  const mark = readSystemDebugMark(JSON.parse(String(row.body)));
  if (mark?.source.kind !== "ladder" || mark.source.groupId !== groupId || mark.source.taskId !== taskId
    || mark.source.runId !== runId || mark.settled !== null) return null;
  if (readBudgetProposal(store, debugGroupId).state !== "confirmed") return null;
  const stuck = stuckDebugRun(store, debugGroupId);
  return stuck?.resumable === true ? `${debugGroupId}; stuck: ${recoveryRetryCommand(stuck.runId)}` : debugGroupId;
}

/** Worker-lost recovery spec §5.4: a task's fourth run in a row that lost its worker is not restarted (a run recovery blocker). */
export const WORKER_LOST_REPEATED = "worker-lost-repeated";
/** Worker-lost recovery spec §5.5: a worker-lost run whose unknown usage a person or agent has to settle before Orca restarts it. */
export const WORKER_LOST_USAGE_UNKNOWN = "worker-lost-usage-unknown";

export class WebControlService {
  private installationObservation: AgentObservation | null = null;
  private installationPreview: AgentPreview | null = null;
  private installationFailure: string | null = null;
  readonly store: ControlStore;
  /** Final review I3: per group, the tail of the approve/reject chain (see serializeDecision). */
  private readonly decisionChains = new Map<string, Promise<unknown>>();
  constructor(readonly deps: WebServiceDeps) { this.store = deps.store; }
  private mutate<T>(action: () => T): T { const release = this.deps.admissionGate?.enter(); try { return action(); } finally { release?.(); } }
  /**
   * Tester #468 (human ruling 2026-11-25, session 5d3d0c09): artifact reclamation is the panel's. Every artifact's contents
   * are read first without blocking; then, in one synchronous step inside the admission gate, the plan is made again from
   * the store as it is and carried out (artifactReclaim.ts applyArtifactReclaim), skipping every id this process published.
   */
  async reclaimArtifacts(options: import("./artifactReclaim.js").ArtifactReclaimOptions): Promise<import("./artifactReclaim.js").ArtifactReclaimResult> {
    const { applyArtifactReclaim, prescanArtifactContents } = await import("./artifactReclaim.js");
    const { publishedArtifactIds } = await import("./archive.js");
    const { runDirectories } = await import("./diskUsage.js");
    const contents = await prescanArtifactContents(this.store);
    const runTouched = new Map<string, number>();
    // gc's own roots, read without creating them (controlWorkspaceRoots would).
    for (const root of [`${this.store.stateDir}.runs`, `${this.store.stateDir}.workspaces`]) for (const dir of await runDirectories(root)) runTouched.set(dir.name, Math.max(runTouched.get(dir.name) ?? 0, dir.mtimeMs));
    return this.mutate(() => applyArtifactReclaim(this.store, { ...options, contents, pinned: publishedArtifactIds(), runTouched }));
  }
  /**
   * Final review I3: approve and reject of a group's pending decisions run one at a time, prepare and apply together.
   * Unserialized, a reject could find no line while an approve is between its check and its commit, mark the item
   * rejected, and leave the approve's commit on orca/<groupId> to integrate. One panel process holds the service.
   */
  private serializeDecision<T>(groupId: string, action: () => Promise<T>): Promise<T> {
    const next = (this.decisionChains.get(groupId) ?? Promise.resolve()).then(action);
    const tail = next.catch(() => undefined);
    this.decisionChains.set(groupId, tail);
    void tail.then(() => { if (this.decisionChains.get(groupId) === tail) this.decisionChains.delete(groupId); });
    return next;
  }
  async importPlan(command: ImportCommand, origin?: ImportOrigin): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return await importControlPlanAsync(this.deps, command, origin === undefined ? {} : { origin }); } finally { release?.(); }
  }
  editProposal(command: ProposalEditCommand): WebCommandResult {
    return this.mutate(() => applyWebCommand(this.store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1", payload: { ...command.payload, proposedGroupLimit: command.payload.proposedGroupLimit ?? null, operations: command.payload.operations.map(op => ({ ...op, estimateId: op.estimateId ?? null })) } }),
      apply: context => {
        const id = groupId(command), group = readWebGroup(this.store, id), proposal = readBudgetProposal(this.store, id);
        const payload = context.effectiveCommand.payload as EffectiveProposalEditPayload;
        if (proposal.proposalVersion !== payload.baseProposalVersion) throw new ControlError("proposal-version-conflict");
        prestart(group); refuseAfterTaskStarted(this.store, id);
        if (payload.capOnly === true) {
          const next = payload.proposedGroupLimit, current = proposal.groupLimit;
          if (proposal.state !== "editable" || payload.operations.length !== 0 || next === null || next.tokens === null
            || (current.tokens !== null && next.tokens >= current.tokens)
            || dimensions.some(d => d !== "tokens" && next[d] !== current[d])) throw new ControlError("agent-group-cap-invalid");
        }
        assertKnownConservation(this.store, group, proposal, payload.proposedGroupLimit ?? undefined);
        // Loop plans spec §4.3 (C6, Rule 7): a loop task's work allocation has one owner, set-task-loop.
        const loopTasks = new Set(readArchivedPlan(this.store, id).plan.tasks.filter(task => task.loop !== undefined).map(task => task.taskId));
        const seen = new Set<string>();
        // Tester follow-up G spec §2.2 / §10.3: in an expectation-model group a task's work tokens are its expectation (or,
        // with the hard switch, its cap), kept on the work item; the allocation's tokens stay null (bounded by the group).
        const expectationGroup = expectationModelApplies(group);
        const intents = (): Buffer => canonicalBytes(this.store.db.prepare("SELECT id,body FROM work_items WHERE group_id=? ORDER BY id").all(id).map(row => [String(row.id), JSON.parse(String(row.body)).tokenIntent ?? null]));
        const before = canonicalBytes({ allocations: proposal.allocations, limit: proposal.groupLimit, intents: expectationGroup ? intents().toString("utf8") : null });
        if(payload.operations.some(op=>op.target.scope==="task"&&op.target.allocation==="work"&&op.target.dimension==="tokens"&&op.value===null))enableOptionalTokenPolicy(this.store,id);
        for (const op of payload.operations) {
          const key = canonicalBytes(op.target).toString("utf8");
          if (seen.has(key)) throw new ControlError("duplicate-proposal-target"); seen.add(key);
          if (op.target.scope === "task" && op.target.allocation === "work" && loopTasks.has(op.target.taskId)) throw new ControlError("budget-owned-by-loop-plan");
          const row = allocationFor(proposal, op.target);
          if (row.bucket === "work" && op.value !== null && op.value <= 0 && op.target.dimension!=="tokens") throw new ControlError("execution-policy-unrepresentable");
          const taskWorkTokens = op.target.scope === "task" && op.target.allocation === "work" && op.target.dimension === "tokens";
          if (op.hard !== undefined) {
            if (!expectationGroup) throw new ControlError("hard-cap-legacy-group");
            if (!taskWorkTokens || (op.hard && op.value === null)) throw new ControlError("hard-cap-needs-tokens");
          }
          if (op.provenance === "model") {
            if (expectationGroup && op.target.scope === "task" && op.target.allocation === "work" && ["tokens", "activeMs", "attempts"].includes(op.target.dimension)) throw new ControlError("estimate-advisory-in-expectation-group", op.target.dimension);
            if (op.target.scope === "task" && op.target.allocation === "work") refuseAdvisoryTaskWork(payload.proposedGroupLimit ?? proposal.groupLimit, [op.target.dimension]);
            verifyModelField(this.store, id, proposal, op.target, op.value, op.estimateId!);
            refuseStaleEstimate(this.store, id, op.estimateId!);
          }
          if (op.provenance === "complex-1m-default") {
            const defaults = op.target.scope === "goal-review" ? GOAL_REVIEW : op.target.allocation === "work" ? TASK_WORK : TASK_HANDOFF;
            if (op.value !== (op.target.scope==="task"&&op.target.allocation==="work"&&op.target.dimension==="tokens"&&hasTokenPolicy(this.store,id)?null:defaults[op.target.dimension])) throw new ControlError("proposal-version-conflict");
          }
          if (expectationGroup && taskWorkTokens && op.target.scope === "task") {
            const intent = writeTokenIntent(op.value, op.hard === true, { provenance: op.provenance, estimateId: op.estimateId });
            const workRow = this.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(id, op.target.taskId);
            if (!workRow) throw new ControlError("work-not-found");
            const work = JSON.parse(String(workRow.body)) as Record<string, unknown>;
            if (intent === null) delete work.tokenIntent; else work.tokenIntent = intent;
            this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, op.target.taskId);
            continue;
          }
          if(op.target.dimension==="tokens")row.amount.tokens=op.value;else row.amount[op.target.dimension]=safeInteger.parse(op.value);
          row.fieldProvenance[op.target.dimension] = { provenance: op.provenance, estimateId: op.estimateId };
        }
        proposal.groupLimit = payload.proposedGroupLimit ?? proposal.groupLimit;
        const commitments = resetDraftReserve(this.store, id, group, proposal);
        if (before.equals(canonicalBytes({ allocations: proposal.allocations, limit: proposal.groupLimit, intents: expectationGroup ? intents().toString("utf8") : null }))) throw new ControlError("no-op-command");
        reopenProposal(this.store, id, group, proposal, commitments);
        return success(context, { kind: "proposal-edited", proposalVersion: proposal.proposalVersion });
      },
    }).body);
  }
  /** Agent selection spec §6.2 (W6-20): replace or clear one selection layer -- a proposal change like any other. */
  async proposalSetAgent(command: ProposalSetAgentCommand): Promise<WebCommandResult> {
    return this.mutate(() => applyWebCommand(this.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: context => {
        const id = groupId(command), group = readWebGroup(this.store, id), proposal = readBudgetProposal(this.store, id);
        const { scope, partial, baseProposalVersion } = command.payload;
        if (proposal.proposalVersion !== baseProposalVersion) throw new ControlError("proposal-version-conflict");
        prestart(group); refuseAfterTaskStarted(this.store, id);
        assertKnownConservation(this.store, group, proposal);
        if (scope.kind === "group") {
          const overrides = readGroupAgentOverrides(group);
          const before = canonicalBytes(overrides);
          if (partial === null) delete overrides[scope.slot];
          else overrides[scope.slot] = partial;
          if (before.equals(canonicalBytes(overrides))) throw new ControlError("no-op-command");
          (group as Record<string, unknown>).agentOverrides = overrides;
        } else {
          const row = this.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(id, scope.taskId);
          const work = row ? JSON.parse(String(row.body)) : null;
          if (!work || work.kind !== "task") throw new ControlError("work-not-found");
          if (canonicalBytes(work.agentOverride ?? null).equals(canonicalBytes(partial))) throw new ControlError("no-op-command");
          work.agentOverride = partial;
          this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, scope.taskId);
        }
        const commitments = resetDraftReserve(this.store, id, group, proposal);
        reopenProposal(this.store, id, group, proposal, commitments);
        return success(context, { kind: "proposal-edited", proposalVersion: proposal.proposalVersion });
      },
    }).body);
  }
  async createEstimate(command: ReestimateCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand(this.store, command); if (replay) return replay.body;
      let prepared: ReturnType<typeof buildBudgetEstimateRequest>;
      let estimatorSlot: FrozenSlot | null;
      let layerAuthority: string;
      try {
        const id = groupId(command), group = readWebGroup(this.store, id);
        const plan = readArchivedPlan(this.store, id), proposal = readBudgetProposal(this.store, id);
        if (proposal.proposalVersion !== command.payload.proposalVersion) throw new ControlError("proposal-version-conflict");
        prestart(group); refuseConfirmedProposal(proposal);
        const profile = this.deps.profileRouter.resolve("budget-estimate", command.payload.estimatorProfileId, command.payload.estimatorProfileHash);
        // Spec §6.4: a re-estimate resolves the estimator layers as they are now -- including the group's, which only
        // the panel sets (controller ruling R7) -- and freezes them for this estimate only.
        const overrides = readGroupAgentOverrides(group);
        const slot = await estimatorSlotFor({ store: this.store, profileRouter: this.deps.profileRouter }, command.actorId, overrides, profile, plan.plan.agent);
        layerAuthority = slot.layerAuthority;
        estimatorSlot = slot.outcome.kind === "frozen" ? slot.outcome.slot : null;
        prepared = slot.outcome.kind === "rejected"
          ? rejectedEstimatorRequest(slot.outcome.code)
          // W6: the model reads each task as set-task-loop last left it; planHash stays the archive's identity.
          : buildBudgetEstimateRequest({ planHash: plan.planHash, planCanonicalJson: plan.canonicalJson, effectivePlanCanonicalJson: effectivePlanCanonicalJson(this.store, id),
            profile, observation: slot.observation, mode: command.payload.estimateMode, exactTokenCount: this.deps.exactTokenCount });
      } catch (error) {
        return applyWebCommand<WebCommandResult>(this.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
      }
      return applyWebCommand(this.store, {
        rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
        apply: context => {
          const id = groupId(command), group = readWebGroup(this.store, id), proposal = readBudgetProposal(this.store, id);
          if (proposal.proposalVersion !== command.payload.proposalVersion) throw new ControlError("proposal-version-conflict");
          prestart(group); refuseConfirmedProposal(proposal);
          const currentPlan = readArchivedPlan(this.store, id).plan;
          const currentPrefs = readAgentPreferences(this.store, command.actorId).preferences;
          if (estimatorLayerAuthority(currentPrefs, readGroupAgentOverrides(group), currentPlan.agent) !== layerAuthority) throw new ControlError("agent-selection-changed");
          // #381 review C1: the payload may name the profile by a legacy hash (the budget editor sends the last estimate's);
          // the record names the binding hash its request and contract froze, as every read of the group checks.
          const resolvedProfile = this.deps.profileRouter.resolve("budget-estimate", command.payload.estimatorProfileId, command.payload.estimatorProfileHash);
          // Issue #144: an estimator that does not resolve gives the same blocked estimate every time; while nothing has
          // changed (proposal version, profile, mode, reason), answer with the newest one instead of adding a version.
          if (prepared.request === null && prepared.reasonCode?.startsWith("agent-selection-rejected:estimator:") === true) {
            const head = this.store.db.prepare("SELECT body FROM estimates WHERE group_id=? ORDER BY estimate_version DESC LIMIT 1").get(id);
            const last = head === undefined ? null : JSON.parse(String(head.body)) as { estimateId: string; estimateVersion: number; state: string; reasonCode: string | null; proposalVersion?: number; mode: string; profile: { profileId: string; profileHash: string } | null };
            if (last !== null && last.state === prepared.state && last.reasonCode === prepared.reasonCode && last.proposalVersion === proposal.proposalVersion && last.mode === command.payload.estimateMode
              && last.profile?.profileId === command.payload.estimatorProfileId && sameProfileHash(last.profile.profileHash, command.payload.estimatorProfileHash, this.deps.profileRouter.aliases)) {
              return success(context, { kind: "estimate-created", estimateId: last.estimateId, estimateVersion: last.estimateVersion, estimateState: prepared.state, reasonCode: prepared.reasonCode, wakeId: null });
            }
          }
          const estimateVersion = safeNumber(BigInt(Number(this.store.db.prepare("SELECT MAX(estimate_version) AS n FROM estimates WHERE group_id=?").get(id)?.n ?? 0)) + 1n);
          const estimateId = `estimate-${sha256Canonical({ groupId: id, planHash: proposal.planHash, version: estimateVersion }).slice(0, 24)}`;
          let grant: Amount = ESTIMATE_GRANT;
          if (prepared.state === "queued") {
            assertKnownConservation(this.store, group, proposal);
            // Tester round 2 spec §5.2.2-§5.2.4: the grant from the group's remaining tokens and the binding cap's headroom,
            // read in this transaction; a limited group with no token left refuses (D3).
            const at = (this.deps.now?.() ?? new Date()).getTime();
            grant = estimateGrantInStore(this.store, group, prepared.requiredRequestTokens!, at);
            prepared = withEstimateGrant(prepared, grant);
            group.ledger.committedRemaining = sumAmounts([group.reserved, grant]);
            setReserve(proposal, residual(group.limit, group.used, group.ledger.committedRemaining));
          }
          const estimate = { estimateId, estimateVersion, state: prepared.state, profile: { profileId: command.payload.estimatorProfileId, profileHash: resolvedProfile.profileHash }, mode: command.payload.estimateMode,
            requestHash: prepared.requestHash, request: prepared.request, outputHash: null, output: null, reasonCode: prepared.reasonCode,
            ...(prepared.compatibilityReasonCodes === undefined ? {} : { compatibilityReasonCodes: prepared.compatibilityReasonCodes }), grant, estimatorSlot, proposalVersion: proposal.proposalVersion };
          this.store.db.prepare("INSERT INTO estimates(group_id,id,estimate_version,state,body) VALUES (?,?,?,?,?)").run(id, estimateId, estimateVersion, prepared.state, canonicalBytes(estimate).toString("utf8"));
          persistEstimateArtifacts(this.store, id, estimateId, prepared);
          const wakeId = prepared.state === "queued" ? `scheduler-wake:${id}:estimate:${estimateId}` : null;
          if (wakeId) this.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,'budget-estimate',?,0)").run(wakeId, id, JSON.stringify({ groupId: id, estimateId, planHash: proposal.planHash }));
          saveWebAuthority(this.store, group, proposal);
          return success(context, { kind: "estimate-created", estimateId, estimateVersion, estimateState: prepared.state, reasonCode: prepared.reasonCode, wakeId }, wakeId ? 202 : 200);
        },
      }).body;
    } finally { release?.(); }
  }
  /** Claim hook for durable wake delivery. It does not accept or invoke a provider. */
  async claimEstimate(id: string, estimateId: string): Promise<EstimateRun | null> {
    const release = this.deps.admissionGate?.enter();
    try {
      const initial = readEstimateRecord(this.store, id, estimateId);
      // Accounts spec §6.3.1: an estimate that left the queue another way no longer waits on a cap.
      const leftQueue = (): null => { this.store.transaction(() => clearSpendCapBlock(this.store, id, "estimate")); return null; };
      if (!["queued", "running", "start-unknown"].includes(initial.state)) return leftQueue();
      if (initial.profile === null) throw new ControlError("recovery-blocked", "estimate-profile-missing");
      // Issue-fixes spec §6.3: a queued estimate of an archived group is not probed; the check in the transaction below
      // stays for a group archived while the probe ran.
      if (initial.state === "queued" && isGroupArchived(this.store, id)) return null;
      const profile = this.deps.profileRouter.resolve("budget-estimate", initial.profile.profileId, initial.profile.profileHash);
      const at = (this.deps.now?.() ?? new Date()).getTime();
      // A capped estimate is not probed (read-only check; the gate in the transaction decides, and records the block).
      const precapped = initial.state === "queued" && claimCapBlocking(this.store, id, initial.grant.tokens, at) !== null;
      // Spec §6.4 last paragraph: the claim probes the estimate's frozen estimator selection. An estimate without one is
      // never queued; asking `{}` lets the port refuse it, which degrades the estimate below.
      const observation = precapped ? null : await this.deps.profileRouter.probe(profile, initial.estimatorSlot?.selection ?? {});
      return this.store.transaction(() => {
        const estimate = readEstimateRecord(this.store, id, estimateId), group = readWebGroup(this.store, id), proposal = readBudgetProposal(this.store, id);
        if (!["queued", "running", "start-unknown"].includes(estimate.state)) { clearSpendCapBlock(this.store, id, "estimate"); return null; }
        const existing = this.store.db.prepare("SELECT body FROM runs WHERE group_id=? AND work_item_id=?").get(id, estimateId);
        if (existing) return JSON.parse(String(existing.body)) as EstimateRun;
        // Issue-fixes spec §6.3 (Part E ruling 2): an archived group claims no estimate; it stays queued and its wake
        // pending until the group is unarchived.
        if (isGroupArchived(this.store, id)) return null;
        if (estimate.state !== "queued" || !estimate.request || estimate.profile === null) throw new ControlError("recovery-blocked");
        // Spec correction 2026-10-20: a queued estimate whose answer can no longer be used is withdrawn, not run -- before
        // prestart, which would throw for a started group and leave the wake re-delivered and the grant held forever.
        const withdrawn = withdrawalReason(this.store, id, group, proposal, estimate);
        if (withdrawn !== null) { withdrawEstimate(this.store, id, group, proposal, estimate, withdrawn); return null; }
        prestart(group); assertKnownConservation(this.store, group, proposal);
        // Estimate parking spec 2026-10-21: a stopped pre-start group's estimate waits, queued with its grant, for an un-stop.
        if (group.stopped) { parkEstimate(this.store, id, estimateId); return null; }
        this.deps.profileRouter.resolve("budget-estimate", estimate.profile.profileId, estimate.profile.profileHash);
        // Found capped before the probe: re-checked here (the block recorded or cleared), never claimed unprobed.
        if (observation === null) { gateClaim(this.store, id, estimate.grant.tokens, at, "estimate"); return null; }
        const degradationReasons = estimateCapabilityDegradationReasons(estimate.request, observation, estimate.mode);
        if (degradationReasons.length > 0) {
          estimate.state = "blocked-capability"; estimate.reasonCode = "estimate-capability-degraded";
          estimate.compatibilityReasonCodes = degradationReasons;
          group.ledger.committedRemaining = residual(group.reserved, zero(), estimate.grant);
          setReserve(proposal, residual(group.limit, group.used, group.ledger.committedRemaining));
          this.store.db.prepare("UPDATE estimates SET state=?,body=? WHERE group_id=? AND id=?").run(estimate.state, canonicalBytes(estimate).toString("utf8"), id, estimateId);
          saveWebAuthority(this.store, group, proposal); recordProjectionChange(this.store, [id]);
          return null;
        }
        // Accounts spec §6.3.1, D9: an estimate is a claim too; under a cap it stays queued and its wake pending.
        if (!gateClaim(this.store, id, estimate.grant.tokens, at, "estimate")) return null;
        const bindingRow = this.store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='estimate-contract'").get(`estimate-contract:${id}:${estimateId}`);
        if (!bindingRow) throw new ControlError("recovery-blocked");
        const binding = z.object({ groupId: z.literal(id), estimateId: z.literal(estimateId), requestHash: z.literal(estimate.requestHash), contractHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(JSON.parse(String(bindingRow.body)));
        const contract = estimateExecutionContractSchema.parse(JSON.parse(readCanonicalRecord(this.store, binding.contractHash)));
        if (contract.requestHash !== estimate.requestHash || !same(contract.profile, estimate.profile) || !same(contract.grant, estimate.grant)
          || !same(contract.estimatorCapabilities, estimate.request.estimatorCapabilities)) throw new ControlError("recovery-blocked");
        // Spec §12 C5: the estimate run's configHash is its frozen estimator selection's, never the profile hash.
        const slot = estimate.estimatorSlot;
        if (!slot) throw new ControlError("recovery-blocked", "estimator-slot-missing");
        const plan = readArchivedPlan(this.store, id), runId = `run-${randomUUID()}`;
        // N1 spec §5.1 (PR-I4): the run row and the frozen envelope are every single call's; the claim row is the estimate's.
        const { run, envelopeHash } = insertSingleCallRun(this.store, {
          groupId: id, workItemId: estimateId, runId, ownerToken: randomUUID(), purpose: "estimate", identity: { estimateId },
          graphVersion: plan.graphVersion, targetVersion: estimate.estimateVersion, commandId: estimateId, slot,
          agentCapabilities: intersectCapabilities(profile.snapshot.profile.capabilities, slot.capabilities), workGrant: estimate.grant, profile: estimate.profile,
          claimIdentity: `estimate:${id}:${estimateId}`, derivedContractHash: binding.contractHash,
        });
        this.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'estimate-claim',?,0)").run(`estimate:${id}:${estimateId}`, canonicalBytes({ groupId: id, estimateId, runId, envelopeHash, sessionReservation: 1, attemptReservation: 0 }).toString("utf8"));
        estimate.state = "running";
        this.store.db.prepare("UPDATE estimates SET state=?,body=? WHERE group_id=? AND id=?").run(estimate.state, canonicalBytes(estimate).toString("utf8"), id, estimateId);
        recordProjectionChange(this.store, [id]); return run as EstimateRun;
      });
    } finally { release?.(); }
  }
  /** The scheduler verifies evidence first, then commits terminal state in this same transaction. */
  completeEstimate(id: string, estimateId: string, rawOutput: unknown, commitTerminal?: () => void): void {
    completeEstimateInStore({ store: this.store, admissionGate: this.deps.admissionGate }, id, estimateId, rawOutput, commitTerminal);
  }
  async start(command: StartCommand): Promise<WebCommandResult> {
    return scheduleStart({ store: this.store, profileRouter: this.deps.profileRouter, admissionGate: this.deps.admissionGate, waitingPrerequisites }, command);
  }
  /**
   * Kanban spec 2026-10-20 §3.1-§3.2: one pass of start-on-confirm. Each start is this service's own start path, sent as
   * orca-auto; a refusal is recorded with its backoff (orchestration.ts). The panel's pump calls it before wake delivery.
   */
  autoStart(prerequisites: PrerequisiteReader = waitingPrerequisites): ReturnType<typeof autoStartPass> {
    return autoStartPass({ store: this.store, now: () => (this.deps.now?.() ?? new Date()).getTime(), start: (command) => this.start(command as StartCommand), prerequisites });
  }
  /**
   * Tester round 2 spec §7.2 (ruling H4): the single automatic confirmer of ordinary groups. Each group the port-free
   * predicate `autoConfirmBlocker` (autoConfirm.ts) clears -- an unlimited-token draft a person created, nothing blocking
   * it -- has its agent slots resolved as orca-auto (condition 10), then is confirmed through the unchanged `confirm` as
   * orca-auto, start authorized (D7), under one command id per proposal version; an unresolved slot is booked under that
   * id as auto-confirm-selections-unresolved (N5). Never `hold`, never a flow effect (§2.2); `integrationHash` only for a
   * `working-tree` copy equal to the stored project default (working-tree delivery spec §4.2, ruling C1).
   * The panel pump calls it after the flow pass and before `autoStart`, so a group it confirms starts in the same pass.
   */
  async autoConfirmUnlimitedPass(defaults: () => ImportDefaults | null = this.deps.defaults): Promise<{ confirmed: string[]; refused: Array<{ groupId: string; code: string }> }> {
    const confirmed: string[] = [], refused: Array<{ groupId: string; code: string }> = [];
    const current = defaults();
    // Tester #541: only drafts with a plan (condition 1) and unreadable bodies, not every group ever made.
    for (const row of autoConfirmCandidates(this.store)) {
      const groupId = String(row.id);
      let command: ConfirmCommand;
      try {
        const body = JSON.parse(String(row.body)) as Record<string, unknown>;
        if (autoConfirmBlocker(this.store, body, current) !== null || current === null) continue;
        const integrationHash = workingTreeDefaultCopy(this.store, body);
        const proposal = readBudgetProposal(this.store, groupId), plan = readArchivedPlan(this.store, groupId);
        const profileId = current.estimatorProfileId!, profileHash = current.estimatorProfileHash!;
        // Tester follow-up F §1 (#195, human ruling 「要改」): the proposal's threshold is sent as it stands -- confirm accepts
        // null whatever the worker's window, so the pass no longer invents one from that window. The worker profile is
        // still resolved here so an unresolvable default stays a skip retried next pass, not a refusal booked under the
        // proposal version's one command id.
        this.deps.profileRouter.resolve("task", profileId, profileHash);
        let selectionsHash: string | null;
        // Review I1: only a resolution that answers "unresolved" is booked; a thrown one (a transient port failure) books
        // nothing, so the next pass tries again.
        try { selectionsHash = (await resolveGroupSelections({ store: this.store, port: this.deps.port }, groupId, selectionOperatorOf(this.store, body) ?? ORCHESTRATION_ACTOR)).selectionsHash; }
        catch (error) { process.stderr.write(`orca-control: automatic confirm of ${groupId} skipped: ${describeError(error)}\n`); continue; }
        const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)!.revision);
        command = {
          schema: "orca-raw-command-v1", commandId: autoConfirmCommandId(proposal.proposalVersion), actorId: ORCHESTRATION_ACTOR, expectedRevision: revision,
          verb: "confirm", target: { kind: "group", groupId },
          payload: {
            planHash: plan.planHash, proposalVersion: proposal.proposalVersion, budgetMode: current.estimateMode,
            profileIds: { estimator: profileId, worker: profileId, handoff: profileId, goalReview: profileId },
            profileHashes: { estimator: profileHash, worker: profileHash, handoff: profileHash, goalReview: profileHash },
            contextPolicy: { handoffAtContextTokens: proposal.contextPolicy.handoffAtContextTokens },
            selectionsHash: selectionsHash ?? "0".repeat(64),
            ...(integrationHash === null ? {} : { integrationHash }),
          },
        };
        if (selectionsHash === null) {
          // Condition 10, booked (round 2 N5): visible without a port, and condition 9 stops the next pass re-resolving.
          const failed = command;
          this.mutate(() => applyWebCommand(this.store, { rawCommand: failed, expand: () => ({ ...failed, schema: "orca-authority-command-v1" }), apply: () => { throw new ControlError("auto-confirm-selections-unresolved"); } }));
          refused.push({ groupId, code: "auto-confirm-selections-unresolved" });
          continue;
        }
      } catch (error) { // review M2: a group the pass cannot read is skipped, named once per pass
        process.stderr.write(`orca-control: automatic confirm of ${groupId} skipped: ${describeError(error)}\n`);
        continue;
      }
      const answer = await this.confirm(command);
      const error = (answer as { error?: { code?: unknown } }).error;
      if (error === undefined) confirmed.push(groupId); else refused.push({ groupId, code: String(error.code) });
    }
    return { confirmed, refused };
  }
  /**
   * Kanban spec 2026-10-20 §9a.2 (overrides integration spec 2026-10-08 §7's human-only approval for this path): a
   * group's integration conflict is handed to an agent by the driver, as orca-auto, through the same command a person
   * sends. One command per conflict attempt and group revision, so a pass that replays a refusal never loops; a person
   * can still send it. The resolution, once integrated, is flagged for the person (integrationPass.ts).
   */
  async autoResolveIntegrationConflicts(): Promise<{ started: string[]; refused: Array<{ groupId: string; code: string }> }> {
    const started: string[] = [], refused: Array<{ groupId: string; code: string }> = [];
    // Tester #541: only groups whose integration is in conflict, not every group ever made.
    for (const row of integrationConflictCandidates(this.store)) {
      const groupId = String(row.id);
      let integration: GroupIntegration | null;
      try { integration = readGroupIntegration(JSON.parse(String(row.body))); } catch { continue; }
      if (integration === null || integration.state !== "conflict" || integration.conflict === null) continue;
      if (isGroupArchived(this.store, groupId)) continue;
      const revision = Number(row.revision);
      const command = {
        schema: "orca-raw-command-v1" as const, commandId: `orca-auto-resolve-${integration.conflict.attempt}-r${revision}`, actorId: ORCHESTRATION_ACTOR,
        expectedRevision: revision, verb: "resolve-integration-conflict" as const, target: { kind: "group" as const, groupId }, payload: {},
      };
      if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, command.commandId) !== undefined) continue;
      const answer = await this.resolveIntegrationConflict(command);
      const error = (answer as { error?: { code?: unknown } }).error;
      if (error === undefined) started.push(groupId); else refused.push({ groupId, code: String(error.code) });
    }
    return { started, refused };
  }
  /** System debug task spec 2026-10-21 §2: Orca opens (or finds) a debug group of its own (systemDebug.ts). */
  async openSystemDebugGroup(command: SystemDebugOpenCommand, reviewAgent?: PartialSelection): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return applySystemDebugOpen({ ...this.deps, repositoryPath: (repoId) => this.repositoryPath(repoId) }, command, reviewAgent); }
    finally { release?.(); }
  }
  /**
   * System debug task spec 2026-10-21 §2-§3, kanban spec §6 levels 1-3: one pass, as orca-auto. (1) A started group's
   * task that ended terminally failed is first re-dispatched once (level 1); failing again, with no ladder yet, it opens a
   * ladder debug group stacked on that group. (2) A system
   * debug group not yet confirmed is confirmed with its source group's profiles (start-on-confirm then starts it). (3) A
   * ladder debug group whose tasks are all done is folded into its original group's branch, and the failed task is
   * retried once. Every outcome that ends the ladder is written on the debug group's mark (level 3: needs you).
   */
  /**
   * Quota failover spec 2026-11-03 §3, §8 (human: 「如果是provider额度用完，且有备用provider，可以改provider并重试。」): a task whose
   * run ran out of quota on an installation it may leave (D2) is switched, as orca-auto, to the first installation of the
   * failover order (D6: the orchestration settings' `failoverOrder`, else the agents table's order) that is another one,
   * is not resting (D3, D4: quotaRest.ts) and the agents table lists, and retried at once -- one command per failed run,
 * unless the person set the installation to wait (quotaWait) --
   * outside the retry ladder (`quota` is ladder-exempt). With nothing to switch to the task stays as it is: the quota wait,
   * if set for the installation, or the person. A listing that fails skips this pass.
   */
  private async failoverPass(out: { redispatched: string[] }, unmoved: Set<string> = new Set()): Promise<void> {
    const candidates = failoverCandidates(this.store);
    if (candidates.length === 0) return;
    let listed: string[];
    try { listed = (await this.deps.port.listAgents()).installations.map((installation) => installation.id); }
    catch (error) { process.stderr.write(`orca: failover: the agents table could not be listed: ${error instanceof Error ? error.message : String(error)}\n`); return; }
    const settings = readOrchestrationSettings(this.store);
    const order = settings.failoverOrder ?? listed;
    // Failure-cause spec 2026-10-21 §5 ("on quota exhausted, wait instead of switching"): an installation the person set to
    // wait is waited for, not left.
    const waiting = new Set(settings.quotaWait ?? []);
    const rests = installationRests(this.store, this.store.now());
    for (const candidate of candidates.filter((entry) => !waiting.has(entry.installation))) {
      // Independent review (session e2ad4802): a target ccloop cannot resolve now is skipped for this pass without booking
      // anything, so the next one is tried and a transient failure is not final; the group revision is read after the
      // resolution, so a command in between does not book a revision conflict; one candidate's error never stops the pass.
      // Quota rest probe spec 2026-11-06 §2 Scope 2: a candidate this pass booked nothing for was not moved.
      unmoved.add(candidate.runId);
      try {
        for (const to of failoverTargets(order, listed, rests, candidate.installation)) {
          let frozen: Awaited<ReturnType<typeof resolveAgentSwitch>>;
          try { frozen = await resolveAgentSwitch({ store: this.store, port: this.deps.port, profileRouter: this.deps.profileRouter as never }, candidate.groupId, to, "failover"); }
          catch { continue; }
          const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(candidate.groupId)?.revision ?? 0);
          const answer = applyRetryTask({ ...this.stopDeps(), prerequisiteDone, applyObservedPaths: applyObservedPathAmendment, ladderInProgress: confirmedLadderFor, switchTo: { frozen, source: "failover" } }, {
            schema: "orca-raw-command-v1", commandId: failoverCommandId(candidate.taskId, candidate.runId), actorId: ORCHESTRATION_ACTOR,
            expectedRevision: revision, verb: "retry-task", target: { kind: "group", groupId: candidate.groupId },
            payload: { taskId: candidate.taskId, runId: candidate.runId, agent: to },
          });
          unmoved.delete(candidate.runId);
          if (!("error" in answer)) out.redispatched.push(`${candidate.groupId}:${candidate.taskId}`);
          break;
        }
      } catch (error) {
        process.stderr.write(`orca: failover ${candidate.groupId}/${candidate.taskId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }
  /**
   * Quota rest probe spec 2026-11-06 §2 (human: 「都同意按你的建议走」): after failover, a quota-failed task failover did
   * not move, on an installation whose rest ended and that is not set to wait, is retried once on it -- at once when a run
   * on it succeeded since the failure (the shortcut), else after one small probe call per installation and rest end
   * (keyed by the streak's last quota run) answered. A probe that hit quota again starts the next rest; any other probe
   * failure leaves the task for the person, recorded once on the failed run (activity `quota-probe`). One candidate's
   * error never stops the pass.
   */
  private quotaProbePass(out: { redispatched: string[] }, unmoved: ReadonlySet<string>): void {
    const settings = readOrchestrationSettings(this.store);
    const streaks = installationStreaks(this.store);
    const resting = new Set([...streaks].filter(([, streak]) => streak.rest !== null && streak.rest.until > this.store.now()).map(([id]) => id));
    const claimed = new Set<string>();
    for (const candidate of quotaProbeCandidates(this.store, { waiting: new Set(settings.quotaWait ?? []), resting, unmoved })) {
      try {
        const streak = streaks.get(candidate.installation);
        // The shortcut: a run on the installation succeeded after this task's failed run -- the quota is back.
        if (streak?.lastSuccessAt != null && streak.lastSuccessAt > candidate.failedAt) { this.sendQuotaProbeRetry(candidate, out); continue; }
        if (streak?.rest == null) continue;
        const key = quotaProbeWorkItemId(candidate.installation, streak.rest.runId);
        const state = probeStateOf(this.store, key);
        if (state.kind === "pending") continue;
        if (state.kind === "done") {
          if (state.verdict.verdict === "back") { if (state.endedAt >= candidate.failedAt) this.sendQuotaProbeRetry(candidate, out); }
          else if (state.verdict.verdict === "failed") this.noteQuotaProbe(candidate, "quota-probe-failed", { probeRunId: state.runId, cause: state.verdict.cause, errorCode: state.verdict.errorCode });
          continue;
        }
        if (claimed.has(candidate.installation)) continue;
        const release = this.deps.admissionGate?.enter();
        let answer: ReturnType<typeof claimQuotaProbeInTransaction>;
        try {
          answer = this.store.transaction(() => claimQuotaProbeInTransaction(this.store, { groupId: candidate.groupId, taskId: candidate.taskId, installation: candidate.installation,
            restRunId: streak.rest!.runId, failedRunId: candidate.runId, at: this.store.now() }));
        } finally { release?.(); }
        if (answer !== null && "unfunded" in answer) { this.noteQuotaProbe(candidate, `quota-probe-unfunded:${answer.unfunded}`, { key }); continue; }
        if (answer !== null) { claimed.add(candidate.installation); recordProjectionChange(this.store, [candidate.groupId]); }
      } catch (error) {
        process.stderr.write(`orca: quota probe ${candidate.groupId}/${candidate.taskId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }
  /** §2 The retry: sent only while the group is still a failover group and the task's current run is still the failed run. */
  private sendQuotaProbeRetry(candidate: { groupId: string; taskId: string; runId: string }, out: { redispatched: string[] }): void {
    const commandId = `orca-auto-quota-probe-retry-${candidate.taskId}-${candidate.runId}`;
    if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(candidate.groupId, commandId) !== undefined) return;
    if (!isFailoverGroup(this.store, candidate.groupId) || terminallyFailedRun(this.store, candidate.groupId, candidate.taskId)?.runId !== candidate.runId) return;
    const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(candidate.groupId)?.revision ?? 0);
    const answer = this.retryTask({
      schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: revision, verb: "retry-task",
      target: { kind: "group", groupId: candidate.groupId }, payload: { taskId: candidate.taskId, runId: candidate.runId },
    });
    if (!("error" in answer)) out.redispatched.push(`${candidate.groupId}:${candidate.taskId}`);
  }
  /**
   * Worker-lost recovery spec 2026-11-12 §5.4-§5.5 (human: 「不考虑历史决策和改动大小的情况下，你看怎么样是整体最优的方案。」): a task
   * whose run lost its worker is started again as orca-auto, once per failed run, through the same retry-task the ladder's
   * level 1 sends -- outside the ladder, and without using up the task's attempts (retryTask.ts credits the lost run's back).
   * The fourth loss in a row is not restarted: the run carries a `worker-lost-repeated` recovery blocker. A run whose usage is
   * unknown (the killed call's) waits for its settlement: in a group with no token limit Orca's approximate floor books it
   * (softLoopSettlement.ts); otherwise the run carries a `worker-lost-usage-unknown` blocker until a person or agent settles
   * it explicitly (#116 ruling), and the next pass restarts it. A blocker whose run is no longer such a candidate is removed.
   */
  private async workerLostPass(out: { redispatched: string[] }): Promise<void> {
    const { approximateLoopScope } = await import("./softLoopSettlement.js");
    const keep = new Set<string>();
    for (const candidate of workerLostCandidates(this.store)) {
      const { groupId, taskId, run } = candidate;
      try {
        if (candidate.consecutive > WORKER_LOST_RESTARTS) { keep.add(this.noteWorkerLost(groupId, run.runId, WORKER_LOST_REPEATED)); continue; }
        const body = this.store.db.prepare("SELECT body FROM runs WHERE id=?").get(run.runId);
        const record = JSON.parse(String(body?.body)) as { unknown?: { work?: boolean; handoff?: boolean }; highWater?: number };
        if (this.store.db.prepare("SELECT 1 FROM usage_events WHERE run_id=? AND seq>?").get(run.runId, Number(record.highWater ?? 0)) !== undefined) continue;
        if (record.unknown?.work === true || record.unknown?.handoff === true) {
          if (!approximateLoopScope(this.store, record as never)) keep.add(this.noteWorkerLost(groupId, run.runId, WORKER_LOST_USAGE_UNKNOWN));
          continue;
        }
        const commandId = workerLostCommandId(taskId, run.runId);
        if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, commandId) !== undefined) continue;
        // A restart the task's own budget cannot fund (e.g. after its usage was settled by charging the remaining grant) is
        // not sent: the run stays with the person, noted as the ladder notes its funding skips (a retry with --work).
        if (this.store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='ladder-skipped'").get(run.runId) !== undefined) continue;
        const funding = workerLostFundingRefusal(this.store, groupId, taskId, run.runId);
        if (funding !== null) { this.noteLadderSkipped(candidate, funding); continue; }
        const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision ?? 0);
        const answer = this.retryTask({
          schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: revision,
          verb: "retry-task", target: { kind: "group", groupId }, payload: { taskId, runId: run.runId },
        });
        if (!("error" in answer)) out.redispatched.push(`${groupId}:${taskId}`);
      } catch (error) {
        process.stderr.write(`orca: worker-lost restart ${groupId}/${taskId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    try {
      this.mutate(() => this.store.transaction(() => {
        for (const row of this.store.db.prepare("SELECT id,group_id FROM recovery_blockers WHERE code IN (?,?)").all(WORKER_LOST_REPEATED, WORKER_LOST_USAGE_UNKNOWN)) {
          if (keep.has(String(row.id))) continue;
          this.store.db.prepare("DELETE FROM recovery_blockers WHERE id=?").run(String(row.id));
          recordProjectionChange(this.store, [String(row.group_id)]);
        }
      }));
    } catch (error) { process.stderr.write(`orca-control: worker-lost blockers: ${String(error)}\n`); }
  }
  /**
   * Off-plan writes W4 (#346; human ruling on W4, 2026-11-17, 「按建议走」): a run ccloop stopped (`blocked_waiting_human`) for
   * writing a parallel sibling's frozen claim (not one Orca's own bound blocked: retry-task refuses that run's outcome
   * `succeeded`; final fix wave) -- classified once, when the block was recorded (`drive.parallelClaim`), never again
   * here -- is retried as orca-auto after the first of those siblings (`retry-task --after`: the task waits for it and
   * stops denying its claims), once per run: the command row, applied or refused, is the record. A refusal leaves the task
   * with the person (two siblings stopped on each other: the second is refused `after-cycle`). A retry the task's own budget
   * cannot fund is not sent; it is noted on the run as the ladder notes its skips (`ladder-skipped`). One candidate's error
   * never stops the pass.
   */
  private parallelClaimPass(out: { redispatched: string[] }): void {
    for (const candidate of parallelClaimCandidates(this.store)) {
      const { groupId, taskId, run } = candidate, runId = run.runId, drive = run.drive!;
      try {
        // Fix round 1 (Important 2): what workerLostPass waits for before it sends -- usage still being folded, or unknown --
        // so the run's one automatic retry is not booked as usage-pending / usage-unknown.
        const body = JSON.parse(String(this.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)?.body)) as { unknown?: { work?: boolean; handoff?: boolean }; highWater?: number };
        if (this.store.db.prepare("SELECT 1 FROM usage_events WHERE run_id=? AND seq>?").get(runId, Number(body.highWater ?? 0)) !== undefined) continue;
        if (body.unknown?.work === true || body.unknown?.handoff === true) continue;
        const commandId = `orca-auto-parallel-claim-${taskId}-${runId}`;
        if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, commandId) !== undefined) continue;
        // A run left to the person for its funding stays theirs.
        if (this.store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='ladder-skipped'").get(runId) !== undefined) continue;
        let funding: ReturnType<typeof autoRetryFundingRefusal>;
        try { funding = autoRetryFundingRefusal(this.store, groupId, taskId, runId); }
        catch (error) { if (!(error instanceof ControlError)) throw error; funding = "retry-funding-missing"; }
        if (funding !== null) { this.noteLadderSkipped({ groupId, taskId, run: { runId, drive } }, funding); continue; }
        const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision ?? 0);
        const answer = this.retryTask({
          schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: revision, verb: "retry-task",
          target: { kind: "group", groupId }, payload: { taskId, runId, after: drive.parallelClaim!.siblingIds[0]! },
        });
        if (!("error" in answer)) out.redispatched.push(`${groupId}:${taskId}`);
      } catch (error) {
        process.stderr.write(`orca: parallel-claim retry ${groupId}/${runId}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
  }
  /** A worker-lost run's recovery blocker (run scope), written once; answers its id. */
  private noteWorkerLost(groupId: string, runId: string, code: string): string {
    const id = `${code}:${runId}`;
    this.mutate(() => this.store.transaction(() => {
      const added = this.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES (?,?,?,'run',?,?) ON CONFLICT(id) DO NOTHING")
        .run(id, groupId, runId, code, canonicalBytes({ evidenceIds: [] }).toString("utf8")).changes;
      if (added > 0) recordProjectionChange(this.store, [groupId]);
    }));
    return id;
  }
  /** Why a task stays with the person, once per failed run and reason, for the task page (as ladder-skipped). Never throws. */
  private noteQuotaProbe(candidate: { groupId: string; taskId: string; runId: string }, reason: string, detail: Record<string, unknown>): void {
    try {
      this.mutate(() => this.store.transaction(() => {
        if (this.store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='quota-probe' AND json_extract(body,'$.reason')=?").get(candidate.runId, reason) !== undefined) return;
        recordActivity(this.store, { groupId: candidate.groupId, taskId: candidate.taskId, runId: candidate.runId, kind: "quota-probe", body: { reason, ...detail } });
      }));
    } catch (error) { process.stderr.write(`orca-control: quota-probe note for ${candidate.runId}: ${String(error)}\n`); }
  }
  /**
   * Quota failover spec §3 Route (registered "Not built" in the 2026-11-05 plan; session 3cfc2e73): before a start wake is
   * delivered (webDispatch.ts createWebWakeHandlers), the task it would claim -- not started yet (no run) -- whose
   * installation rests (D3, D4) and is not set to wait, and whose agent the task may leave (D2), is switched as orca-auto to
   * the first failover target ccloop resolves now (failoverTargets, the order failoverPass uses), with the confirmed
   * snapshot re-issued and the switch recorded (reason `rest`). No run is spent on a wall already known. The groups are
   * failoverPass's. Nothing to switch to, or any error: the task is claimed as it is. Never throws.
   */
  async routeBeforeClaim(groupId: string): Promise<void> {
    try {
      const next = nextClaimableTask(this.store, groupId);
      if (next === null || !isFailoverGroup(this.store, groupId)) return;
      const notStarted = (work: { currentRunId?: string | null; lineageRunIds?: string[] }) => work.currentRunId == null && (work.lineageRunIds ?? []).length === 0;
      const work = readWork(this.store, groupId, next.workItemId) as unknown as { taskId: string | null; currentRunId?: string | null; lineageRunIds?: string[] };
      if (work.taskId === null || !notStarted(work)) return;
      const current = frozenWorkAgent(work), taskId = work.taskId;
      if (!SWITCHABLE_AGENT_SOURCES.has(current.agentProvenance.agent)) return;
      const settings = readOrchestrationSettings(this.store);
      const rests = installationRests(this.store, this.store.now());
      if (!rests.has(current.agent.agent) || (settings.quotaWait ?? []).includes(current.agent.agent)) return;
      const listed = (await this.deps.port.listAgents()).installations.map((entry) => entry.id);
      for (const to of failoverTargets(settings.failoverOrder ?? listed, listed, rests, current.agent.agent)) {
        let frozen: Awaited<ReturnType<typeof resolveAgentSwitch>>;
        try { frozen = await resolveAgentSwitch({ store: this.store, port: this.deps.port, profileRouter: this.deps.profileRouter as never }, groupId, to, "failover"); }
        catch { continue; }
        const release = this.deps.admissionGate?.enter();
        try {
          this.store.transaction(() => {
            // Re-read after the awaits: a claim or another switch in between leaves the task as it now is.
            const now = readWork(this.store, groupId, taskId) as unknown as { currentRunId?: string | null; lineageRunIds?: string[] };
            if (!notStarted(now) || !canonicalBytes(frozenWorkAgent(now)).equals(canonicalBytes(current))) return;
            applyAgentSwitch(this.store, groupId, taskId, null, frozen, ORCHESTRATION_ACTOR, "rest");
            recordProjectionChange(this.store, [groupId]);
          });
        } finally { release?.(); }
        return;
      }
    } catch (error) {
      // A task with skills is refused by applyAgentSwitch (its skills were checked against its agent's kind): it waits.
      if (error instanceof ControlError && error.detail === "agent-switch-skills") return;
      process.stderr.write(`orca: failover route ${groupId}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
  async systemDebugPass(): Promise<{ redispatched: string[]; opened: string[]; confirmed: string[]; folded: string[]; settled: string[] }> {
    const out = { redispatched: [] as string[], opened: [] as string[], confirmed: [] as string[], folded: [] as string[], settled: [] as string[] };
    const unmoved = new Set<string>();
    // Tester follow-up G §6.3 (#189): requests a group allowance covers are let through first.
    await this.allowancePass();
    await this.failoverPass(out, unmoved);
    this.quotaProbePass(out, unmoved);
    // Failure-cause spec 2026-10-21 §5: a quota failure on an installation set to wait is retried once per failed run, as
    // orca-auto, after the re-probe interval; the retry's ledger row and its task-retried activity are its record.
    for (const candidate of quotaWaitCandidates(this.store, new Set(readOrchestrationSettings(this.store).quotaWait ?? []), this.store.now())) {
      const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(candidate.groupId)?.revision ?? 0);
      this.retryTask({
        schema: "orca-raw-command-v1", commandId: `orca-auto-quota-retry-${candidate.taskId}-${candidate.runId}`, actorId: ORCHESTRATION_ACTOR,
        expectedRevision: revision, verb: "retry-task", target: { kind: "group", groupId: candidate.groupId }, payload: { taskId: candidate.taskId },
      });
    }
    await this.workerLostPass(out);
    this.parallelClaimPass(out);
    for (const candidate of ladderCandidates(this.store)) {
      // Task setup and check retry spec 2026-11-04 §4.7: a run another try cannot fix is left out of both levels (this
      // includes a run that was itself the level-1 retry), and why is recorded once on the run for the task page.
      // A run already recorded as left out is passed over without reading its stored copy again.
      if (this.store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='ladder-skipped'").get(candidate.run.runId) !== undefined) continue;
      const decision = await ladderDecisionOf(this.store, candidate, this.store.now());
      // Its final verification may not be collected yet: collected again (nothing else re-collects a blocked run) and
      // re-examined next pass, bounded (ladderDecisionOf).
      if (decision === "held") { this.deps.scheduleTaskResults?.(candidate.run.runId); continue; }
      if (decision !== null) { this.noteLadderSkipped(candidate, decision); continue; }
      let funding: ReturnType<typeof autoRetryFundingRefusal>;
      try { funding = autoRetryFundingRefusal(this.store, candidate.groupId, candidate.taskId, candidate.run.runId); }
      catch (error) { if (!(error instanceof ControlError)) throw error; funding = "retry-funding-missing"; }
      if (funding !== null) { this.noteLadderSkipped(candidate, funding); continue; }
      // Kanban spec §6 level 1 (ccloop priorFailures spec §3): the first escalation of a task is one fresh re-dispatch
      // as orca-auto; its run carries the earlier runs' failures (A2, priorFailures.ts). The retry-task command row is
      // the level's record -- once it exists (applied or refused), the next failure goes to level 2.
      const levelOne = ladderLevelOneCommandId(candidate.taskId);
      if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(candidate.groupId, levelOne) === undefined) {
        const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(candidate.groupId)?.revision ?? 0);
        const answer = this.retryTask({
          schema: "orca-raw-command-v1", commandId: levelOne, actorId: ORCHESTRATION_ACTOR, expectedRevision: revision,
          verb: "retry-task", target: { kind: "group", groupId: candidate.groupId }, payload: { taskId: candidate.taskId },
        });
        if (!("error" in answer)) out.redispatched.push(`${candidate.groupId}:${candidate.taskId}`);
        continue;
      }
      const source = { kind: "ladder" as const, groupId: candidate.groupId, taskId: candidate.taskId, runId: candidate.run.runId };
      const groupId = systemDebugGroupId(source);
      let checks: string[];
      try {
        const task = readArchivedPlan(this.store, candidate.groupId).plan.tasks.find((entry) => entry.taskId === candidate.taskId);
        checks = task === undefined ? [] : taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson)).verification.requiredChecks;
      } catch { checks = []; }
      if (checks.length === 0) continue; // nothing to hold the debug task to: the task stays with the person (level 3)
      const answer = await this.openSystemDebugGroup({
        schema: "orca-raw-command-v1", commandId: `orca-auto-ladder-${candidate.taskId}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0,
        verb: "system-debug-open", target: { kind: "group", groupId },
        payload: { source, stackOn: candidate.groupId, repoId: candidate.repoId, facts: ladderFacts(candidate.run), checks },
      });
      if (!("error" in answer)) out.opened.push(groupId);
    }
    // Protect-acceptance-criteria spec §5: each red test-change flag is judged first (criteriaReview.ts). The judge starts
    // from the flagged group's branch unless that group delivers locally (its change is then on the target already).
    const exists = (groupId: string) => this.store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(groupId) !== undefined;
    for (const candidate of criteriaReviewCandidates(this.store, (source) => exists(systemDebugGroupId(source)))) {
      const groupId = systemDebugGroupId(candidate.source);
      let checks: string[];
      try {
        const task = readArchivedPlan(this.store, candidate.groupId).plan.tasks.find((entry) => entry.taskId === candidate.taskId);
        checks = task === undefined ? [] : taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson)).verification.requiredChecks;
      } catch { checks = []; }
      if (checks.length === 0) continue; // nothing to hold the judge to: the flag stays the person's
      const original = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(candidate.groupId);
      const local = original !== undefined && readGroupIntegration(JSON.parse(String(original.body)))?.scheme.delivery === "local";
      const answer = await this.openSystemDebugGroup({
        schema: "orca-raw-command-v1", commandId: `orca-auto-criteria-review-${candidate.runId}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0,
        verb: "system-debug-open", target: { kind: "group", groupId },
        payload: { source: candidate.source, stackOn: local ? null : candidate.groupId, repoId: candidate.repoId, facts: criteriaReviewFacts(candidate), checks },
      });
      if (!("error" in answer)) out.opened.push(groupId);
    }
    for (const group of systemDebugGroups(this.store)) {
      const { groupId, mark } = group;
      // A fold owns this mark through its final settle write, not only while its Git child runs.
      if (foldingLadders(this.store).has(groupId)) continue;
      // Checks spec 2026-10-22 §6.1: a review's group is settled into exactly one end of its own (modelReviewStep).
      if (mark.source.kind === "model-review" && mark.settled === null) {
        const step = await this.modelReviewStep(group);
        if (step === "confirmed") out.confirmed.push(groupId); else if (step === "settled") out.settled.push(groupId);
        continue;
      }
      if (mark.settled !== null || isGroupArchived(this.store, groupId)) continue;
      if (anyTaskFailed(this.store, groupId)) { settleSystemDebug(this.store, groupId, "debug-failed", null); out.settled.push(groupId); continue; }
      // Tester #332: a ladder's debug run that ended without failing but can never complete its task (settled partial or
      // empty, or blocked where no recovery resumes it) ends the ladder by name, releasing the original task to the person.
      // One a run-scoped recovery retry can still resume stays the ladder's (escalationsOf names it stuck meanwhile).
      if (mark.source.kind === "ladder") {
        const stuck = stuckDebugRun(this.store, groupId);
        if (stuck !== null && !stuck.resumable) { settleSystemDebug(this.store, groupId, DEBUG_SETTLE_FAILED, stuck.detail); out.settled.push(groupId); continue; }
      }
      // §3: a person retried (or otherwise moved) the original task since: the ladder steps aside -- an unconfirmed debug
      // group is never started, a running one is not folded back.
      const superseded = mark.source.kind === "ladder" && terminallyFailedRun(this.store, mark.source.groupId, mark.source.taskId!)?.runId !== mark.source.runId;
      if (superseded && (group.status === "draft" || allTasksDone(this.store, groupId))) { settleSystemDebug(this.store, groupId, "superseded", null); out.settled.push(groupId); continue; }
      // Issue #61: while the person has the original group paused or stopped, its ladder is neither confirmed (no new
      // spend on its behalf) nor folded back (the fold's retry would be refused and settle the ladder); it waits.
      if (mark.source.kind === "ladder" && groupStopped(this.store, mark.source.groupId)) continue;
      if (group.status === "draft") {
        // Checks spec 2026-10-22 §6.1: a finding's fix takes the profiles of its newest involved group that is confirmed,
        // else the repository's newest confirmed group.
        let profileGroup: string | null;
        if (isGroupSource(mark.source)) profileGroup = mark.source.groupId;
        else if (mark.source.kind === "model-review-finding") {
          const involved = readFlaggedDecision(this.store, `model-review:${mark.source.reviewGroupId}:${mark.source.findingId}`)?.involvedGroupIds ?? [];
          profileGroup = newestConfirmedGroup(this.store, mark.source.repoId, involved) ?? newestConfirmedGroup(this.store, mark.source.repoId);
        } else continue;
        const refused = profileGroup === null ? "no-profiles" : await this.autoConfirmSystemDebug(groupId, profileGroup);
        if (refused === null) out.confirmed.push(groupId); else { settleSystemDebug(this.store, groupId, refused === "source-superseded" ? "superseded" : "confirm-refused", refused); out.settled.push(groupId); }
        continue;
      }
      // Protect-acceptance-criteria spec §5: the judge is settled by its run, not by its task -- an empty attempt (justified)
      // leaves the task blocked (D14), which is the verdict, not a failure.
      if (mark.source.kind === "criteria-review") {
        if (criteriaReviewVerdict(this.store, groupId) === null) continue;
        const settled = await this.settleCriteriaReview(groupId, mark.source, mark.stackOn);
        settleSystemDebug(this.store, groupId, settled.state, settled.detail);
        out.settled.push(groupId);
        continue;
      }
      if (!allTasksDone(this.store, groupId)) continue;
      // Only a ladder group folds back; any other is done once its own work landed.
      if (mark.source.kind !== "ladder" || mark.stackOn === null) { settleSystemDebug(this.store, groupId, "done", null); out.settled.push(groupId); continue; }
      const folds = foldingLadders(this.store);
      folds.add(groupId);
      try {
        const refused = await this.foldLadder(groupId, mark.stackOn, mark.source.taskId!, mark.source.runId!);
        settleSystemDebug(this.store, groupId, refused === null ? "folded" : refused.state, refused?.detail ?? null);
        (refused === null ? out.folded : out.settled).push(groupId);
      } finally { folds.delete(groupId); }
    }
    return out;
  }
  /**
   * Checks spec 2026-10-22 §6.1: one step of a review group, by code. Archived, not admitted within 24 h of opening
   * (archived then as orca-auto), stopped, refused at confirm or claim, or a run that ended without success ⇒ one
   * `errored` end; a succeeded run ⇒ its findings are read, checked and routed (completeModelReview). Null: nothing yet.
   */
  private async modelReviewStep(group: { groupId: string; status: string; mark: SystemDebugMark }): Promise<"confirmed" | "settled" | null> {
    const { groupId, mark } = group;
    const source = mark.source as Extract<SystemDebugMark["source"], { kind: "model-review" }>;
    const end = (detail: string): "settled" => { this.endModelReview(groupId, source, { state: "errored", at: this.store.now(), detail }); return "settled"; };
    if (isGroupArchived(this.store, groupId)) return end("archived");
    const orchestration = readGroupOrchestration(this.store, groupId);
    if ((orchestration?.startedRevision ?? null) === null && mark.openedAt !== undefined && this.store.now() - mark.openedAt >= MODEL_REVIEW_ADMIT_MS) {
      const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision ?? 0);
      // A refused archive (something in motion) leaves the group live: not ended, retried on a later pass under a new
      // command id (a refusal is booked under its id and would only replay).
      const archived = this.archiveGroup({ schema: "orca-raw-command-v1", commandId: `orca-auto-not-admitted-${groupId}-${this.store.now()}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: revision, verb: "archive-group", target: { kind: "group", groupId }, payload: {} } as ArchiveGroupCommand);
      return (archived as { error?: unknown }).error === undefined ? end("not-admitted") : null;
    }
    const stop = groupStopState(this.store, groupId);
    if (stop === "handoff-complete" || stop === "handoff-partial") return end("stopped");
    if (group.status === "draft") {
      const profileGroup = newestConfirmedGroup(this.store, source.repoId);
      if (profileGroup === null) return end("no-profiles");
      const refused = await this.autoConfirmSystemDebug(groupId, profileGroup);
      return refused === null ? "confirmed" : end(`confirm-refused:${refused}`);
    }
    const row = this.store.db.prepare("SELECT id, body FROM runs WHERE group_id=? ORDER BY rowid DESC LIMIT 1").get(groupId);
    if (row === undefined) {
      // §6.1: a claim refused for lack of grant or limit before any run is the budget's end; any other refusal is its own.
      if ((orchestration?.startedRevision ?? null) === null) return null;
      const decision = decideFundedAllowance(this.store, groupId, null, this.store.now());
      if (decision.allowance !== null) return null;
      // Only the group's limit is a budget end here: before any run the task's grant is whole, and
      // `task-budget-unavailable` is decideFundedAllowance's answer for every group it skips (a pause or stop intent, a
      // recovery blocker, unknown usage) -- those wait, with no end and nothing added to the streak.
      if (decision.reason === "group-budget-unavailable") return end("budget: limit");
      if (decision.reason === "spend-cap-reached") return end(`claim-refused:${decision.reason}`);
      return null;
    }
    const body = JSON.parse(String(row.body));
    const run = body as { runId: string; state: string; drive?: { outcome?: string | null; blockedReason?: string | null; landedCommit?: string | null; base?: string | null; failureCause?: { cause?: string }; budgetSnapshot?: ReviewRunFacts["budgetSnapshot"] } };
    const facts: ReviewRunFacts = {
      state: run.state, outcome: run.drive?.outcome ?? null, blockedReason: run.drive?.blockedReason ?? null, landedCommit: run.drive?.landedCommit ?? null,
      base: run.drive?.base ?? null, failureCause: run.drive?.failureCause?.cause ?? null, budgetSnapshot: run.drive?.budgetSnapshot ?? null,
    };
    // A blocked run ends the review only when recovery-retry cannot move it (ccloop's own terminal at C, or a write
    // outside the read-only set); any other block waits for a person's recovery-retry (or an archive/stop).
    if (run.state === "blocked") return isTerminallyFailedRun(body) || facts.blockedReason?.startsWith("out-of-bounds:") === true ? end(failedRunDetail(facts)) : null;
    // §6.1 any other non-succeeded terminal ⇒ run-failed -- unless its task was re-armed (a retry-task, a no-start): the
    // next claim continues the review.
    if (isTerminalRunState(run.state) && run.state !== "settled") {
      const rearmed = allWork(this.store, groupId).some((work) => work.kind === "task" && ["ready", "continuing"].includes(work.status));
      return rearmed ? null : end(failedRunDetail({ ...facts, blockedReason: facts.blockedReason ?? run.state }));
    }
    if (run.state !== "settled" || !allTasksDone(this.store, groupId)) return null;
    return this.completeModelReview(groupId, source, mark, run.runId, facts);
  }
  /** §5.2, §6.1: the review's end on its mark and on the check state, in one transaction. */
  private endModelReview(groupId: string, source: { repoId: string; target: string }, end: CheckEnd, extra: () => void = () => {}): void {
    this.store.transaction(() => {
      extra();
      if (writeSystemDebugSettled(this.store, groupId, end.state, end.detail ?? null)) applyCheckEnded(this.store, source.repoId, "model-review", source.target, { ...end, reviewGroupId: groupId });
    });
  }
  /**
   * §6.1 step 3, §6.4, §6.5: a succeeded review. Any path on its branch other than the findings file and its decision
   * ledger ⇒ not-read-only (nothing read); a findings file that fails the schema or names another range ⇒
   * findings-invalid; else each finding is checked against the range's groups and the files at its head, invalid ones are
   * dropped with their reason, valid ones flagged (major red with a fix group held to the involved groups' checks, when
   * they have any; minor not red), the record is written and the watermark moves -- with the end, in one transaction.
   */
  private async completeModelReview(groupId: string, source: Extract<SystemDebugMark["source"], { kind: "model-review" }>, mark: SystemDebugMark, runId: string, run: ReviewRunFacts): Promise<"settled"> {
    const at = this.store.now();
    const errored = (detail: string): "settled" => { this.endModelReview(groupId, source, { state: "errored", at, detail }); return "settled"; };
    const repo = this.repositoryPath(source.repoId);
    const tip = (await gitChild(repo, ["rev-parse", "--verify", "--quiet", `${workBranchRef(groupId)}^{commit}`])).stdout.trim() || run.landedCommit;
    if (tip === null || run.base === null) return errored("range-unavailable");
    const changed = (await gitChild(repo, ["diff", "--name-only", "--no-renames", run.base, tip])).stdout.split("\n").filter((line) => line !== "");
    if (changed.some((path) => path !== FINDINGS_PATH && !path.startsWith(".decisions/"))) return errored("not-read-only");
    const file = await gitChild(repo, ["show", `${tip}:${FINDINGS_PATH}`]);
    let value: unknown = null;
    try { value = file.code === 0 ? JSON.parse(file.stdout) : null; } catch { value = null; }
    const parsed = parseFindings(value, { from: source.from, to: source.to });
    if (!parsed.ok) return errored("findings-invalid");
    const included = new Set(mark.review?.groups ?? []);
    const landed = landedGroups(this.store, source.repoId).filter((entry) => included.has(entry.groupId));
    const boundaries = new Set(landedGroups(this.store, source.repoId, { includeSystem: true }).filter((entry) => entry.target === source.target).map((entry) => entry.integratedCommit));
    const groups = (await rangeOf(gitChild, repo, source.from, source.to, landed, boundaries)).groups;
    const lines = new Map<string, number | null>();
    for (const path of new Set(parsed.doc.findings.flatMap((entry) => entry.evidence.map((evidence) => evidence.path)))) {
      const shown = await gitChild(repo, ["show", `${source.to}:${path}`]);
      lines.set(path, shown.code !== 0 ? null : shown.stdout === "" ? 0 : shown.stdout.split("\n").length - (shown.stdout.endsWith("\n") ? 1 : 0));
    }
    const { valid, dropped } = validateFindings(parsed.doc, groups, (path) => lines.get(path) ?? null);
    const order = groups.map((entry) => entry.groupId);
    const involvedOf = (entry: Finding) => order.filter((id) => entry.evidence.some((evidence) => evidence.groupId === id));
    const routed: Array<{ findingId: string; severity: string; debugGroupId: string | null; detail: string | null }> = [];
    const debugGroupIds: string[] = [];
    for (const entry of valid) {
      if (entry.severity === "minor") { routed.push({ findingId: entry.id, severity: "minor", debugGroupId: null, detail: null }); continue; }
      const involved = involvedOf(entry);
      const checks = [...new Set(groups.filter((group) => involved.includes(group.groupId)).flatMap((group) => group.checks))].slice(0, 32);
      if (checks.length === 0) { routed.push({ findingId: entry.id, severity: "major", debugGroupId: null, detail: "no-checks: fix not opened" }); continue; }
      // Task setup spec §4.6 (I3): the involved groups' checks need their setup; there is no source task to carry it.
      const setup = unionSetup(groups.filter((group) => involved.includes(group.groupId)).map((group) => group.setup));
      const findingSource = { kind: "model-review-finding" as const, repoId: source.repoId, reviewGroupId: groupId, findingId: entry.id };
      const fixId = systemDebugGroupId(findingSource);
      const facts = [`${entry.category} (${entry.severity}): ${entry.title}`, entry.explanation, ...entry.evidence.map((evidence) => `evidence: group ${evidence.groupId}, ${evidence.path}:${evidence.line}${evidence.note === "" ? "" : ` -- ${evidence.note}`}`), ...(entry.suggestedFix === "" ? [] : [`suggested fix: ${entry.suggestedFix}`])].map((fact) => fact.slice(0, 4096)).slice(0, 32);
      const answer = await this.openSystemDebugGroup({
        schema: "orca-raw-command-v1", commandId: `orca-auto-finding-${groupId}-${entry.id}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0,
        verb: "system-debug-open", target: { kind: "group", groupId: fixId }, payload: { source: findingSource, stackOn: null, repoId: source.repoId, facts, checks, ...(setup === undefined ? {} : { setup }) },
      }, [...involved].reverse().map((id) => groupWorkerAgent(this.store, id)).find((agent) => agent !== undefined) ?? (() => { const profile = newestConfirmedGroup(this.store, source.repoId); return profile === null ? undefined : reviewAgentOf(this.store, profile); })());
      const error = (answer as { error?: { code?: unknown } }).error;
      if (error === undefined) debugGroupIds.push(fixId);
      routed.push({ findingId: entry.id, severity: "major", debugGroupId: error === undefined ? fixId : null, detail: error === undefined ? null : `fix-open-refused:${String(error.code)}` });
    }
    const record = { schema: "orca-model-review-record-v1", reviewGroupId: groupId, runId, range: { target: source.target, from: source.from, to: source.to }, groups: order, valid, dropped: dropped.map((entry) => ({ findingId: entry.finding.id, reason: entry.reason })), routed };
    const recordJson = canonicalBytes(record).toString("utf8"), recordHash = sha256Canonical(record);
    const iso = new Date(at).toISOString();
    this.endModelReview(groupId, source, { state: "completed", at, moveTo: source.to, debugGroupIds, recordHash, detail: null }, () => {
      writeCanonicalRecord(this.store, groupId, recordHash, recordJson);
      for (const entry of valid) flagDecision(this.store, {
        decisionId: `model-review:${groupId}:${entry.id}`, groupId, runId, source: "model-review", reason: `${entry.category}: ${entry.title}`.slice(0, 2048),
        evidence: entry.evidence.map((evidence) => `${evidence.groupId}:${evidence.path}:${evidence.line}`), by: ORCHESTRATION_ACTOR, at: iso,
        severity: entry.severity, involvedGroupIds: involvedOf(entry).slice(0, 8),
      });
    });
    return "settled";
  }
  /** §2: confirm as orca-auto with the source group's confirmed profiles, budget mode and context policy; null, or why not. */
  private async autoConfirmSystemDebug(groupId: string, sourceGroupId: string): Promise<string | null> {
    const source = readBudgetProposal(this.store, sourceGroupId);
    if (source.state !== "confirmed" || source.profiles === null || source.budgetMode === null) return "source-not-confirmed";
    const proposal = readBudgetProposal(this.store, groupId), plan = readArchivedPlan(this.store, groupId);
    const commandId = `orca-auto-confirm-v${proposal.proposalVersion}`;
    if (this.store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, commandId) !== undefined) return "confirm-already-refused";
    let selectionsHash: string | null;
    // #388: the debug run inherits the source group's creator preferences, not an empty `orca-auto` layer.
    const sourceBody = JSON.parse(String(this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(sourceGroupId)!.body)) as Record<string, unknown>;
    try { selectionsHash = (await resolveGroupSelections({ store: this.store, port: this.deps.port }, groupId, selectionOperatorOf(this.store, sourceBody) ?? ORCHESTRATION_ACTOR)).selectionsHash; }
    catch (error) { return describeError(error); }
    if (selectionsHash === null) return "agent-selection-rejected";
    const row = this.store.db.prepare("SELECT revision, body FROM groups WHERE id=?").get(groupId)!;
    const integration = readGroupIntegration(JSON.parse(String(row.body)));
    const { profiles } = source;
    const answer = await this.confirm({
      schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: Number(row.revision), verb: "confirm", target: { kind: "group", groupId },
      payload: {
        planHash: plan.planHash, proposalVersion: proposal.proposalVersion, budgetMode: source.budgetMode,
        profileIds: { estimator: profiles.estimator?.profileId ?? null, worker: profiles.worker.profileId, handoff: profiles.handoff.profileId, goalReview: profiles.goalReview.profileId },
        profileHashes: { estimator: profiles.estimator?.profileHash ?? null, worker: profiles.worker.profileHash, handoff: profiles.handoff.profileHash, goalReview: profiles.goalReview.profileHash },
        contextPolicy: source.contextPolicy, selectionsHash, ...(integration === null ? {} : { integrationHash: integration.schemeHash }),
      },
    });
    const error = (answer as { error?: { code?: unknown } }).error;
    return error === undefined ? null : error.code === "task-run-moved" ? "source-superseded" : String(error.code);
  }
  /**
   * Protect-acceptance-criteria spec §5 (criteriaReview.ts): the judge's verdict. Justified (an empty attempt) or
   * restored (a stacked judge's fix is fast-forwarded into the flagged group's branch) clears the flag as orca-auto; an
   * unreadable verdict or a refused fold leaves it red for the person.
   */
  private async settleCriteriaReview(debugGroupId: string, source: { groupId: string; runId: string | null }, stackOn: string | null): Promise<{ state: string; detail: string | null }> {
    const verdict = criteriaReviewVerdict(this.store, debugGroupId);
    if (verdict === null) return { state: "verdict-unknown", detail: null };
    if (verdict === "restored" && stackOn !== null) {
      const refused = await this.fastForwardGroupBranch(debugGroupId, stackOn);
      if (refused !== null) return refused;
    }
    const decisionId = criteriaDecisionIdOf({ kind: "criteria-review", groupId: source.groupId, taskId: null, runId: source.runId });
    try {
      this.store.transaction(() => ratifyFlag(this.store, source.groupId, decisionId, {
        actorId: ORCHESTRATION_ACTOR, commandId: `orca-auto-criteria-review-${debugGroupId}`, at: new Date(this.store.now()).toISOString(),
      }));
    } catch (error) {
      // A person ratified it first, or the flag is gone: the verdict stands, nothing to clear.
      if (!(error instanceof ControlError)) throw error;
    }
    return { state: verdict, detail: null };
  }
  /** Fast-forward `orca/<original>` to the debug group's branch when it is an ancestor; null, or why not. */
  private async fastForwardGroupBranch(debugGroupId: string, originalGroupId: string): Promise<{ state: string; detail: string | null } | null> {
    const repoId = this.planRepository(originalGroupId);
    if (repoId === null) return { state: "fold-refused", detail: "original-repository-unknown" };
    try {
      const repo = this.repositoryPath(repoId);
      const debugHead = await revParse(repo, workBranchRef(debugGroupId)), originalHead = await revParse(repo, workBranchRef(originalGroupId));
      if (debugHead !== originalHead) {
        try { await git(repo, [...QUIET_GIT, "merge-base", "--is-ancestor", originalHead, debugHead]); }
        catch { return { state: "fold-refused", detail: `orca/${originalGroupId} moved: not an ancestor of orca/${debugGroupId}` }; }
        await git(repo, [...QUIET_GIT, "update-ref", workBranchRef(originalGroupId), debugHead, originalHead]);
      }
    } catch (error) { return { state: "fold-refused", detail: describeError(error) }; }
    return null;
  }
  /**
   * §3.3: fast-forward the original group's branch to the debug group's (only when it is an ancestor -- it cannot have
   * moved while its task was blocked), then retry the failed task once as orca-auto. Idempotent: a branch already moved
   * by an earlier pass is only retried.
   */
  private async foldLadder(debugGroupId: string, originalGroupId: string, taskId: string, failedRunId: string): Promise<{ state: string; detail: string | null } | null> {
    if (terminallyFailedRun(this.store, originalGroupId, taskId)?.runId !== failedRunId) return { state: "superseded", detail: "source-run-moved" };
    try {
      const funding = autoRetryFundingRefusal(this.store, originalGroupId, taskId, failedRunId);
      if (funding !== null) return { state: "retry-unfunded", detail: funding };
    } catch (error) { if (!(error instanceof ControlError)) throw error; return { state: "retry-unfunded", detail: error.code }; }
    const refused = await this.fastForwardGroupBranch(debugGroupId, originalGroupId);
    if (refused !== null) return refused;
    const revision = Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(originalGroupId)?.revision ?? 0);
    const answer = this.retryTask({
      schema: "orca-raw-command-v1", commandId: `orca-auto-ladder-retry-${taskId}-${failedRunId}`, actorId: ORCHESTRATION_ACTOR,
      expectedRevision: revision, verb: "retry-task", target: { kind: "group", groupId: originalGroupId }, payload: { taskId },
    });
    const error = (answer as { error?: { code?: unknown; message?: unknown } }).error;
    // The retry-task command is the rerun's record (its ledger row names orca-auto; it writes task-retried).
    if (error === undefined) return null;
    return { state: "retry-refused", detail: `${String(error.code)}${typeof error.message === "string" && error.message !== "" ? `: ${error.message}` : ""}` };
  }
  /** Protect-acceptance-criteria spec §5: an owner turns the repository's automatic reviewer on or off. */
  setCriteriaReview(command: SetCriteriaReviewCommand): WebCommandResult {
    return this.mutate(() => applySetCriteriaReview({ store: this.store, admissionGate: this.deps.admissionGate, knownRepository: this.settingsKnownRepository() }, command)) as WebCommandResult;
  }
  /**
   * Checks spec 2026-10-22 §4.4: a person's check settings, schedules, locks, run-now and resume (checks/commands.ts).
   * Multi-directory projects spec §4.3: set-check-settings refuses a multi id inside its transaction; the orchestration
   * commands below are unchanged.
   */
  private checkDeps() {
    return { store: this.store, admissionGate: this.deps.admissionGate, knownRepository: (repoId: string) => this.deps.knownRepository?.(repoId) ?? false };
  }
  /**
   * Multi-directory projects spec §4.3: the settings setters' known test. A multi id's settings live on its members, so
   * it is refused by name -- thrown inside the transaction, which books it as the command's durable outcome.
   */
  private settingsKnownRepository(): (repoId: string) => boolean {
    return (repoId: string) => {
      if (this.deps.multiDirRepoId?.(repoId) ?? false) throw new ControlError("multi-dir-project-setting-unsupported");
      return this.deps.knownRepository?.(repoId) ?? false;
    };
  }
  setCheckSettings(command: CheckCommand<"set-check-settings">): WebCommandResult {
    return this.mutate(() => applySetCheckSettings({ ...this.checkDeps(), knownRepository: this.settingsKnownRepository() }, command)) as WebCommandResult;
  }
  setScheduledCheck(command: CheckCommand<"set-scheduled-check">): WebCommandResult {
    return this.mutate(() => applySetScheduledCheck({ ...this.checkDeps(), knownRepository: this.settingsKnownRepository() }, command)) as WebCommandResult;
  }
  setCheckLocks(command: CheckCommand<"set-check-locks">): WebCommandResult { return this.mutate(() => applySetCheckLocks(this.checkDeps(), command)) as WebCommandResult; }
  runCheckNow(command: CheckCommand<"run-check-now">): WebCommandResult { return this.mutate(() => applyRunCheckNow(this.checkDeps(), command)) as WebCommandResult; }
  resumeCheck(command: CheckCommand<"resume-check">): WebCommandResult { return this.mutate(() => applyResumeCheck(this.checkDeps(), command)) as WebCommandResult; }
  /** Flow engine spec §11.2: a person's flow settings of a layer and the global locks (flow/settingsCommands.ts). */
  setFlowSettings(command: FlowSettingsCommand<"set-flow-settings">): WebCommandResult {
    return this.mutate(() => applySetFlowSettings({ ...this.checkDeps(), knownRepository: this.settingsKnownRepository() }, command)) as WebCommandResult;
  }
  setFlowLocks(command: FlowSettingsCommand<"set-flow-locks">): WebCommandResult { return this.mutate(() => applySetFlowLocks(this.checkDeps(), command)) as WebCommandResult; }
  /** Flow engine spec §14.2: every flow verb (flowCommands.ts); the kernel acts first, the ledger books the outcome. */
  async flowCommand(command: FlowCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return await applyFlowCommand({ store: this.store, flow: this.deps.flowDeps ?? (() => null), projects: this.deps.flowProjects ?? (() => []), ...(this.deps.multiDirRepoId === undefined ? {} : { multiDirRepoId: this.deps.multiDirRepoId }) }, command) as WebCommandResult; }
    finally { release?.(); }
  }
  /** Scheduled flows and groups spec §5.3, §5.6: the plan library's writes (planLibrary/commands.ts), one transaction each. */
  planLibraryCommand(command: PlanLibraryCommand): WebCommandResult {
    return this.mutate(() => applyPlanLibraryCommand({ store: this.store, ...(this.deps.resolveRepository === undefined ? {} : { resolveRepository: this.deps.resolveRepository }), ...(this.deps.now === undefined ? {} : { now: this.deps.now }) }, command)) as WebCommandResult;
  }
  /** Scheduled flows and groups spec §6, §11.1: a schedule's writes (schedules/commands.ts), one transaction each. */
  scheduleCommand(command: ScheduleCommand): WebCommandResult {
    return this.mutate(() => applyScheduleCommand({
      store: this.store, flowProjects: this.deps.flowProjects ?? (() => []), knownRepository: this.deps.knownRepository ?? (() => false),
      ...(this.deps.multiDirRepoId === undefined ? {} : { multiDirRepoId: this.deps.multiDirRepoId }),
      ...(this.deps.resolveRepository === undefined ? {} : { resolveRepository: this.deps.resolveRepository }), ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
    }, command)) as WebCommandResult;
  }
  /**
   * Scheduled flows and groups spec §7.2: one scheduler pass (schedules/pass.ts), the pump's step after `checksPass` and
   * before the flow pass. The starters are the caller's -- a panel with no execution driver passes none, so a flow fire
   * fails `control-target-not-allowed` as any other unnamed target would.
   */
  async schedulesPass(starters: Omit<SchedulePassDeps, "store" | "now"> = {}): Promise<{ crashes: string[] }> {
    // §9.2 rule 6: step 9 reads the control config's defaults, never a caller's copy of them.
    return schedulesPass({ store: this.store, now: () => (this.deps.now?.() ?? new Date()).getTime(), ...starters, defaults: () => this.deps.defaults() });
  }
  private readonly checkJobs = new Map<string, Promise<void>>();
  /**
   * Checks spec 2026-10-22 §2–§5 (kanban spec §7 layer 1 on the check model): for each repository, convert the pre-16
   * integration-check state once (§5.1), then evaluate each enabled check kind per target: the range W..H since the
   * watermark, its facts, and the effective trigger (project > global > built-in). A due integration check runs without
   * the pump waiting for it -- a slow suite must not hold the pump; a red one opens a system debug group as orca-auto
   * (the next system debug pass confirms it). One run per (project, kind, target) at a time; a `running` record no job
   * of this process owns was cut off by a stop and is forgotten (no failure counted).
   */
  async checksPass(): Promise<{ started: string[]; initialised: string[]; skipped: string[]; opened: string[] }> {
    const out = { started: [] as string[], initialised: [] as string[], skipped: [] as string[], opened: [] as string[] };
    if (this.deps.resolveRepository === undefined) return out;
    // #644 (2026-12-08 third round): the distinct plan repository ids, in first-seen (rowid) order, from SQLite -- not every
    // group body parsed on every pump pass to learn a handful of ids.
    const repoIds = this.store.db.prepare(`SELECT json_extract(body,'$.plan.repoId') AS repo_id FROM groups
        WHERE json_valid(body) AND json_type(body,'$.plan.repoId')='text' GROUP BY repo_id ORDER BY MIN(rowid)`).all()
      .map((row) => String(row.repo_id))
      // Multi-directory projects spec §5.4: a multi id has no single path, so it is skipped by name -- never resolved to
      // a member here, and never a `multi-dir-no-single-path` log line per round.
      .filter((repoId) => !(this.deps.multiDirRepoId?.(repoId) ?? false));
    const now = (this.deps.now?.() ?? new Date()).getTime();
    for (const repoId of repoIds) {
      try {
        const repo = this.repositoryPath(repoId);
        await migrateIntegrationMeta(this.store, gitChild, repo, repoId);
        const settings = effectiveChecks(this.store, repoId).kinds["integration-check"];
        for (const target of projectTargets(this.store, repoId)) await this.modelReviewTick(repoId, repo, target, now, out);
        for (const target of projectTargets(this.store, repoId)) {
          const key = `${repoId}\0integration-check\0${target}`;
          if (this.checkJobs.has(key)) continue; // in flight: its slots and a pending run stay pending (§2.4)
          if (readCheckState(this.store, repoId, "integration-check", target)?.last?.state === "running") {
            recordCheckEnded(this.store, repoId, "integration-check", target, { state: "errored", at: now, detail: "interrupted: Orca stopped while it ran", interrupted: true });
          }
          const due = await this.dueCheck(repoId, repo, "integration-check", target, now, out);
          if (due === null) continue;
          const groups = due.range.groups;
          const commands = settings.command.value !== null ? [settings.command.value] : [...new Set(groups.flatMap((group) => group.checks))];
          if (commands.length === 0) {
            // Nothing to run: a slot or a run now that asked is consumed, not left to ask at every pass.
            if (asked(due.starters)) { recordCheckSkipped(this.store, repoId, "integration-check", target, now, due.starters, "nothing to run"); if (!out.skipped.includes(repoId)) out.skipped.push(repoId); }
            continue;
          }
          recordCheckStarted(this.store, repoId, "integration-check", target, now, due.range, {}, due.starters);
          // Task setup spec 2026-11-04 §4.6: the landed tasks' setup, in group order, each command once.
          const setup = unionSetup(groups.map((group) => group.setup)) ?? [];
          const job = this.runIntegrationCheckJob(repoId, target, groups, due.range.to, commands, setup, now)
            .finally(() => { this.checkJobs.delete(key); });
          this.checkJobs.set(key, job);
          out.started.push(repoId);
        }
      } catch (error) {
        process.stderr.write(`orca-control: checks ${repoId}: ${describeError(error)}\n`);
      }
    }
    return out;
  }
  /**
   * Checks spec 2026-10-22 §2, §6.1-§6.2: the model-review kind on one target. One review in flight per (project, kind,
   * target) -- its group, until settled; a `running` record with no group was cut off before the open and is forgotten.
   * A due trigger cuts the range to maxGroupsPerReview (oldest first), writes the inputs under the runs root and opens
   * the review group as orca-auto; no confirmed group in the project, or a findings path the range's denylist forbids,
   * ends the run errored without opening anything.
   */
  /**
   * Checks spec 2026-10-22 §2.4, §5.3-§5.4: whether one (project, kind, target) with no run in flight starts now, and
   * over which range. Its starters are the kind's event trigger (only while the kind is enabled), each enabled scheduled
   * check of the kind with a due slot, and a person's pending "run now"; a paused check is started by the last alone. A
   * kind with none of them configured is not evaluated at all. No watermark ⇒ initialised (the starters consumed with
   * it); an empty range asked for by a slot or a run now ⇒ consumed and recorded `skipped: nothing new`.
   */
  private async dueCheck(repoId: string, repo: string, kind: CheckKind, target: string, now: number, out: { initialised: string[]; skipped: string[] }): Promise<{ range: CheckRange; state: CheckState; starters: Starters } | null> {
    const effective = effectiveChecks(this.store, repoId);
    const enabled = effective.kinds[kind].enabled.value;
    const schedules = effective.scheduled.map((entry) => entry.value).filter((entry) => entry.kind === kind && entry.enabled);
    if (!enabled && schedules.length === 0 && (readCheckState(this.store, repoId, kind, target)?.pendingRun ?? null) === null) return null;
    const timeZone = readUsageCalendar(this.store).timeZone;
    const state = initialiseSlots(this.store, repoId, kind, target, schedules, timeZone, now);
    const starters = dueStarters(state, schedules, timeZone, now);
    if (state.paused && !asked(starters)) return null;
    const prepared = await prepareRange(this.store, gitChild, repo, repoId, kind, target, now);
    if (prepared.kind === "initialised") {
      if (asked(starters)) consumeStarters(this.store, repoId, kind, target, starters);
      if (!out.initialised.includes(repoId)) out.initialised.push(repoId);
      return null;
    }
    if (prepared.kind === "errored") return null;
    if (prepared.kind === "idle" || prepared.range.groups.length === 0) {
      if (asked(starters)) { recordCheckSkipped(this.store, repoId, kind, target, now, starters); if (!out.skipped.includes(repoId)) out.skipped.push(repoId); }
      return null;
    }
    const byTrigger = enabled && evaluateTrigger(effective.kinds[kind].trigger.value, rangeFacts(this.store, repoId, prepared.range.groups, prepared.state, now));
    return byTrigger || asked(starters) ? { range: prepared.range, state: prepared.state, starters } : null;
  }
  private async modelReviewTick(repoId: string, repo: string, target: string, now: number, out: { initialised: string[]; skipped: string[]; opened: string[] }): Promise<void> {
    const settings = effectiveChecks(this.store, repoId).kinds["model-review"];
    const last = readCheckState(this.store, repoId, "model-review", target)?.last ?? null;
    if (last?.state === "running") {
      const body = last.reviewGroupId === null ? undefined : this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(last.reviewGroupId);
      if (body !== undefined) return; // its group settles it (systemDebugPass)
      recordCheckEnded(this.store, repoId, "model-review", target, { state: "errored", at: now, detail: "interrupted: Orca stopped before the review opened", interrupted: true });
    }
    const due = await this.dueCheck(repoId, repo, "model-review", target, now, out);
    if (due === null) return;
    const { groups, to } = await cutRange(gitChild, repo, due.range, settings.maxGroupsPerReview.value);
    const source = { kind: "model-review" as const, repoId, target, from: due.range.from, to, runSeq: due.state.runSeq + 1 };
    const reviewId = systemDebugGroupId(source);
    recordCheckStarted(this.store, repoId, "model-review", target, now, { from: source.from, to, groups }, { reviewGroupId: reviewId }, due.starters);
    const end = (detail: string) => recordCheckEnded(this.store, repoId, "model-review", target, { state: "errored", at: now, detail: detail.slice(0, 500) });
    try {
      const profileGroup = newestConfirmedGroup(this.store, repoId);
      if (profileGroup === null) { end("no-profiles"); return; }
      const denylist = rangeDenylist(this.store, groups);
      if (reviewPathDenied(denylist)) { end("findings-path-denied"); return; }
      const stats = new Map<string, string>();
      for (const group of groups) stats.set(group.groupId, (await gitChild(repo, ["diff", "--shortstat", `${group.integratedCommit}^1`, group.integratedCommit])).stdout.trim());
      const instruction = [
        "Review the groups that landed in the range for, in priority order: (1) contract or convention drift between groups, (2) duplication, (3) whole behaviour no check covers.",
        `Change no file except ${FINDINGS_PATH}. Write it as orca-model-review-findings-v1 with range {from: ${source.from}, to: ${to}}.`,
        "Every finding needs evidence (group, path, line) from two groups that landed in the range. Report nothing rather than guess.",
      ].join("\n");
      const inputs = reviewInputsOf(this.store, { target, from: source.from, to }, groups, (group) => stats.get(group.groupId) ?? "", instruction);
      const dir = joinPath(controlWorkspaceRoots(this.store.stateDir).runsRoot, "model-review", reviewId);
      const written = await writeReviewInputs(dir, inputs);
      const answer = await this.openSystemDebugGroup({
        schema: "orca-raw-command-v1", commandId: `orca-auto-model-review-${reviewId}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0,
        verb: "system-debug-open", target: { kind: "group", groupId: reviewId },
        payload: {
          source, stackOn: null, repoId, facts: [`model review of ${source.from}..${to} on ${target}; inputs: ${dir}`.slice(0, 4096)], checks: [validatorCommand(source.from, to)],
          review: { inputDir: dir, inputSha256: written.sha256, groups: groups.map((group) => group.groupId), budgetTokens: settings.budgetTokens.value, denylistPaths: denylist },
        },
      }, reviewAgentOf(this.store, profileGroup));
      const error = (answer as { error?: { code?: unknown } }).error;
      if (error !== undefined) { end(`open-refused:${String(error.code)}`); return; }
      out.opened.push(reviewId);
    } catch (error) { end(describeError(error)); }
  }
  /** Every check run this process started, settled (tests; a shutdown does not wait for them). */
  async checksSettled(): Promise<void> { await Promise.all([...this.checkJobs.values()]); }
  private async runIntegrationCheckJob(repoId: string, target: string, groups: readonly RangeGroup[], head: string, commands: string[], setup: readonly string[], at: number): Promise<void> {
    const ids = groups.map((group) => group.groupId);
    try {
      const run = await runIntegrationCheck(this.repositoryPath(repoId), controlWorkspaceRoots(this.store.stateDir), repoId, target, commands, setup, at, join(this.store.stateDir, DISPATCHED_PERSON_DIRNAME));
      // Task setup spec 2026-11-04 §4.6 (controller ruling, A4 fix round 1): a setup that failed means the check could not
      // run -- errored (the watermark stays, the streak grows), never a red check, so no debug group is opened.
      if (run.setupFailure !== null) {
        recordCheckEnded(this.store, repoId, "integration-check", target, { state: "errored", at, detail: `the integration check could not run: setup ${run.setupFailure.command} failed`.slice(0, 500) });
        return;
      }
      // §5.2: a completed check (green or red) covers its range: the watermark moves to the head it read at the start.
      if (run.failures.length === 0) { recordCheckEnded(this.store, repoId, "integration-check", target, { state: "passed", at, moveTo: head }); return; }
      const source = { kind: "integration-check" as const, groupId: ids.at(-1)!, taskId: null, runId: `check-${at}` };
      const groupId = systemDebugGroupId(source);
      const answer = await this.openSystemDebugGroup({
        schema: "orca-raw-command-v1", commandId: `orca-auto-integration-check-${at}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0,
        verb: "system-debug-open", target: { kind: "group", groupId },
        // Task setup spec §4.6 (I3): the red checks ran after the groups' setup; the debug group's run needs it too.
        payload: { source, stackOn: null, repoId, facts: integrationCheckFacts(run, ids, target), checks: run.failures.map((failure) => failure.command), ...(setup.length === 0 ? {} : { setup: [...setup] }) },
      });
      const error = (answer as { error?: { code?: unknown } }).error;
      recordCheckEnded(this.store, repoId, "integration-check", target, { state: "failed", at, moveTo: head, detail: run.failures.map((failure) => failure.command).join("; ").slice(0, 500), debugGroupIds: error === undefined ? [groupId] : [] });
    } catch (error) {
      recordCheckEnded(this.store, repoId, "integration-check", target, { state: "errored", at, detail: describeError(error).slice(0, 500) });
    }
  }
  /** Kanban spec §3.3, §9a.5: a person's edge between groups (groupEdges.ts). */
  addGroupDependency(command: AddGroupDependencyCommand): WebCommandResult {
    return this.mutate(() => applyAddGroupDependency({ store: this.store }, command)) as WebCommandResult;
  }
  removeGroupDependency(command: RemoveGroupDependencyCommand): WebCommandResult {
    return this.mutate(() => applyRemoveGroupDependency({ store: this.store }, command)) as WebCommandResult;
  }
  /** Kanban spec §3.2: the running-group cap (orchestrationCommands.ts). */
  setOrchestrationSettings(command: SetOrchestrationSettingsCommand): WebCommandResult {
    return this.mutate(() => applySetOrchestrationSettings({ store: this.store, admissionGate: this.deps.admissionGate }, command)) as WebCommandResult;
  }
  private stopDeps(): StopDeps {
    return { store: this.store, profileRouter: this.deps.profileRouter, admissionGate: this.deps.admissionGate, now: this.deps.now, beforeCommit: this.deps.beforeCommit, waitingPrerequisites };
  }
  async pauseDispatch(command: PauseCommand): Promise<WebCommandResult> {
    return applyPauseDispatch(this.stopDeps(), command) as WebCommandResult;
  }
  async handoffStop(command: HandoffStopCommand): Promise<WebCommandResult> {
    return applyHandoffStop(this.stopDeps(), command) as WebCommandResult;
  }
  async resumeDispatch(command: ResumeDispatchCommand): Promise<WebCommandResult> {
    return applyResumeDispatch(this.stopDeps(), command) as WebCommandResult;
  }
  async recoveryRetry(command: RecoveryRetryCommand): Promise<WebCommandResult> {
    const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
    const outputBound = command.target.kind === "group" ? await this.retryOutputBound(command.target.groupId) : null;
    const workerSettled = await this.settleLostWorkerBeforeRetry(command);
    const settlement = command.payload.scope === "run" ? { settle: settleSingleCallUsageInTransaction, evaluation: await this.settlementEvaluation(command) } : null;
    return applyRecoveryRetry(this.stopDeps(), command, outputBound, settlement, workerSettled) as WebCommandResult;
  }

  /**
   * Tester #267/#273: a driver run blocked at C with outcome=null may be a worker ccloop can prove dead. Asking
   * ccloop to settle it before the transaction turns the next collect into a terminal instead of a repeat of the same
   * block. An alive worker refuses (control-worker-not-lost) and the retry resumes as before; a port that cannot answer
   * leaves the old behavior too. Any other failure is surfaced rather than reported as a resolution.
   */
  private async settleLostWorkerBeforeRetry(command: RecoveryRetryCommand): Promise<boolean> {
    if (command.target.kind !== "run" || command.payload.scope !== "run") return false;
    const row = this.store.db.prepare("SELECT body FROM runs WHERE id=?").get(command.payload.runId);
    if (row === undefined) return false;
    const run = JSON.parse(String(row.body)) as { phase?: unknown; state?: unknown; mode?: unknown; recoveryOf?: unknown; drive?: { blockedAt?: unknown; outcome?: unknown; prepared?: unknown } };
    if (run.phase !== "work" || run.state !== "blocked" || run.drive?.blockedAt !== "C" || run.drive.outcome !== null
      || run.mode !== undefined || run.recoveryOf !== undefined || run.drive.prepared !== true) return false;
    const port = portFor({ router: this.deps.profileRouter as never }, run as never);
    if (port.settleLostWorker === undefined) return false;
    try {
      await port.settleLostWorker(readStartEnvelope(this.store, run as never));
      return true;
    } catch (error) {
      const code = peerErrorCode(error) ?? (error instanceof ControlError ? error.code : null);
      if (code === "control-worker-not-lost" || code === "control-worker-lost-state-unavailable") return false;
      throw error;
    }
  }
  /**
   * Spec 2026-10-27 single-call unknown usage §9 R2 (review S2): a retry that settles a single call completes it as failed,
   * so a purpose that evaluates its output outside the transaction (split) does so here, as the driver does, with no output.
   * A failed call's null output is schema-invalid before anything outside the store is read (requirementCalls.ts
   * evaluateSplit), so the store is all it is given. Undefined when the command settles nothing; the transaction decides.
   */
  private async settlementEvaluation(command: RecoveryRetryCommand): Promise<unknown> {
    if (command.payload.scope !== "run" || command.payload.acknowledge === undefined) return undefined;
    const row = this.store.db.prepare("SELECT body FROM runs WHERE id=?").get(command.payload.runId);
    if (row === undefined) return undefined;
    const run = JSON.parse(String(row.body)) as SingleCallRunRow;
    const block = settleableSingleCallBlock(run as never), handler = block === null ? null : singleCallHandler(block.purpose);
    // Code review S1: a call a stop closed is not completed again, so it needs no evaluation.
    if (block === null || block.closed || handler?.evaluate === undefined) return undefined;
    return handler.evaluate({ store: this.store } as SingleCallPrepareDeps, run, null, block.failure);
  }
  /**
   * Spec 2026-10-15 ccloop error codes §4.8: for a clarifying requirement whose latest round or draft failed or was
   * interrupted, the output bound its calls would be sent with now -- asked of the frozen selection (plan correction K5)
   * through the requirement's own profile. Null, with one log line, when it cannot be asked: the retry is as before.
   */
  private async retryOutputBound(groupId: string): Promise<number | null> {
    const row = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    if (row === undefined || !hasRequirementBlock(JSON.parse(String(row.body)) as { requirement?: unknown })) return null;
    const group = readRequirementGroup(this.store, groupId);
    if (group.status !== "clarifying") return null;
    const step = group.requirement.consensus === null ? latestRound(this.store, groupId) : latestDraft(this.store, groupId);
    if (step === null || (step.state !== "failed" && step.state !== "interrupted")) return null;
    const kept = (reason: string): null => { process.stderr.write(`orca-control: recovery-retry ${groupId}: output bound kept at ${group.requirement.maxOutputTokens}: ${reason}\n`); return null; };
    let profile: ReturnType<ExecutionProfileRouter["resolve"]>;
    try { profile = this.deps.profileRouter.resolve("budget-estimate", group.requirement.profile.profileId, group.requirement.profile.profileHash); }
    catch (error) { return kept(describeError(error)); }
    const preflight = estimatorSettings(profile); // #381: the profile's bound now, or Orca's default
    if (preflight === null) return kept("estimator-preflight-missing");
    const observation = await this.deps.profileRouter.probe(profile, group.requirement.agentSlot.selection);
    if (observation.resolution === null) return kept(observation.probeFailureCode ?? "probe-failed");
    return singleCallOutputBound(preflight.maxOutputTokens, observation.resolution);
  }
  /** N1 spec §11.1. */
  openRequirement(command: RequirementOpenCommand): Promise<WebCommandResult> { return applyRequirementOpen(this.deps, command); }
  answerRequirement(command: RequirementAnswerCommand): WebCommandResult { return applyRequirementAnswer(this.deps, command); }
  requirementConsensus(command: RequirementConsensusCommand): WebCommandResult { return applyRequirementConsensus(this.deps, command); }
  requirementDraftFeedback(command: RequirementDraftFeedbackCommand): WebCommandResult { return applyRequirementDraftFeedback(this.deps, command); }
  /** Clarify caps spec 2026-10-21 §3.1, §3.3. */
  requirementClarifyMore(command: RequirementClarifyMoreCommand): WebCommandResult { return applyRequirementClarifyMore(this.deps, command); }
  /** Tester #379: split an accepted, unconfirmed requirement again as a new group, archiving this one. */
  requirementResplit(command: RequirementResplitCommand): WebCommandResult { return applyRequirementResplit(this.deps, command); }
  requirementRevise(command: RequirementReviseCommand): WebCommandResult { return applyRequirementRevise(this.deps, command); }
  requirementClassify(command: RequirementClassifyCommand): WebCommandResult { return applyRequirementClassify(this.deps, command); }
  /** Issue #236: re-select a clarifying requirement's agent and restart a call blocked on it. */
  requirementSetAgent(command: RequirementSetAgentCommand): Promise<WebCommandResult> { return applyRequirementSetAgent(this.deps, command); }
  /** N1 spec §9.1. */
  acceptRequirementDraft(command: RequirementDraftAcceptCommand): Promise<WebCommandResult> { return applyRequirementDraftAccept(this.deps, command); }
  /** Tester follow-up K: a person applies a draft's parallel-candidates or implied-path hint. */
  editRequirementDraft(command: RequirementDraftEditCommand): Promise<WebCommandResult> { return applyRequirementDraftEdit(this.deps, command); }
  /** Execution driver spec §3.2. A panel started without the repository refuses it by name. */
  async setWorkspaceMode(command: SetWorkspaceModeCommand): Promise<WebCommandResult> {
    return applySetWorkspaceMode({ store: this.store, admissionGate: this.deps.admissionGate, knownRepository: this.settingsKnownRepository() }, command) as WebCommandResult;
  }
  repositoryKnown(repoId: string): boolean { return this.deps.knownRepository?.(repoId) ?? false; }
  /**
   * Integration spec §3.3: the repository's git checks run after the replay check and before the transaction, which
   * refuses from what they found. An unknown repository is not checked; the transaction refuses it by name.
   */
  async setIntegrationScheme(command: SetIntegrationSchemeCommand): Promise<WebCommandResult> {
    const knownRepository = this.deps.knownRepository ?? (() => false);
    // The git checks run before the admission gate is entered: a drain never waits on a git child.
    // Dir-requirements spec §7: a `dir` project's folder is not checked (the transaction refuses it dir-group-delivery-fixed).
    // Multi-directory projects spec §4.3: a multi id is refused inside the transaction, so its check is skipped here (an
    // earlier throw would escape the durable booking).
    const multiDir = this.deps.multiDirRepoId?.(command.target.repoId) ?? false;
    const dirProject = (this.deps.dirProjectOf?.(command.target.repoId) ?? null) !== null;
    const failedCheck = !multiDir && knownRepository(command.target.repoId) && !dirProject ? await this.schemeCheck(command.target.repoId, command.payload.integration) : null;
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      return applySetIntegrationScheme({ store: this.store, knownRepository: this.settingsKnownRepository(), dirProjectOf: this.deps.dirProjectOf }, command, failedCheck) as WebCommandResult;
    } finally { release?.(); }
  }
  /**
   * Integration spec §3.1, §3.3: the group's copy of the scheme. The setter's git checks run against the plan's
   * repository after the replay check and before the transaction; a group without a plan (missing, clarifying) is not
   * checked, and the transaction refuses it by name.
   */
  async setGroupIntegration(command: SetGroupIntegrationCommand): Promise<WebCommandResult> {
    // Dir-requirements spec §7: a dir group's folder is not checked (the transaction refuses it dir-group-delivery-fixed).
    // Multi-directory projects spec §9.2: a multi group's delivery is frozen per member (multi-dir-delivery-fixed).
    const repoId = isDirGroup(this.store, command.target.groupId) || isMultiGroup(this.store, command.target.groupId) ? null : this.planRepository(command.target.groupId);
    const failedCheck = repoId === null ? null : await this.schemeCheck(repoId, command.payload.integration);
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      return applySetGroupIntegration({ store: this.store }, command, failedCheck) as WebCommandResult;
    } finally { release?.(); }
  }
  /** Integration spec §6.5: a blocked or conflicted integration back to idle (no git child; the next round retries it). */
  retryIntegration(command: RetryIntegrationCommand): WebCommandResult | Promise<WebCommandResult> {
    const row = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(command.target.groupId);
    const integration = row === undefined ? null : readGroupIntegration(JSON.parse(String(row.body)));
    // Ordinary integration stays a synchronous command; only a published history promise needs a Git proof first.
    if (integration?.scheme.delivery !== "local" || !integration.scheme.historyExpectation
      || (integration.historyPublished === undefined && integration.pending?.history === undefined))
      return this.mutate(() => applyRetryIntegration({ store: this.store }, command)) as WebCommandResult;
    return this.retryHistoryIntegration(command, integration);
  }

  private async retryHistoryIntegration(command: RetryIntegrationCommand,
    integration: NonNullable<ReturnType<typeof readGroupIntegration>>): Promise<WebCommandResult> {
    const repoId = isDirGroup(this.store, command.target.groupId) || isMultiGroup(this.store, command.target.groupId) ? null : this.planRepository(command.target.groupId);
    if (repoId === null || this.deps.resolveRepository === undefined) throw new ControlError("task-not-reopenable", "history-target-unavailable");
    const { historyRetryPlan } = await import("./integrationCommands.js");
    const plan = await historyRetryPlan(this.deps.resolveRepository(repoId), integration);
    if (!plan.clearPending && plan.reconciledTargetTip === null) throw new ControlError("task-not-reopenable", "history-reconciliation-required");
    return this.mutate(() => applyRetryIntegration({ store: this.store, historyReconciledTargetTip: plan.reconciledTargetTip,
      clearHistoryPending: plan.clearPending }, command)) as WebCommandResult;
  }
  /** Delivery tail spec D6 (#333): an idle, ready, undelivered integration tried at the next round; the tip is read first. */
  async integrateNow(command: IntegrateNowCommand): Promise<WebCommandResult> {
    const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
    const groupId = command.target.groupId;
    let tip: string | null = null;
    if (this.store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(groupId) !== undefined && !isDirGroup(this.store, groupId) && !isMultiGroup(this.store, groupId) && this.deps.resolveRepository !== undefined) {
      const repoId = this.planRepository(groupId);
      if (repoId !== null) try { tip = await revParse(this.deps.resolveRepository(repoId), `${workBranchRef(groupId)}^{commit}`); } catch { tip = null; }
    }
    return this.mutate(() => applyIntegrateNow({ store: this.store }, command, tip)) as WebCommandResult;
  }
  /**
   * Pre-existing failures spec L4, Task 4 review I-1: the target checkout's HEAD commit, for the confirm step's prediction
   * only (one bounded `git rev-parse`); null when the repository cannot be resolved or read.
   */
  async targetHead(repoId: string): Promise<string | null> {
    if (this.deps.resolveRepository === undefined) return null;
    try { return (await git(this.deps.resolveRepository(repoId), [...QUIET_GIT, "rev-parse", "--verify", "HEAD^{commit}"], { timeoutMs: TARGET_HEAD_TIMEOUT_MS })).trim(); }
    catch { return null; }
  }
  /** Tester follow-up E §5 (#241): a failed group acceptance, checked again on the same tip at the next round (no git child). */
  recheckAcceptance(command: RecheckAcceptanceCommand): WebCommandResult {
    return this.mutate(() => applyRecheckAcceptance({ store: this.store }, command)) as WebCommandResult;
  }
  /** Tester follow-up G spec §3.5: a requirement review that did not pass -- accept it as is, run it again, or fix by hand. */
  reviewAccept(command: ReviewAcceptCommand): WebCommandResult {
    return this.mutate(() => applyReviewAccept({ store: this.store }, command)) as WebCommandResult;
  }
  /** #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.2): a person amends one accepted criterion's text. */
  requirementAmendCriterion(command: RequirementAmendCriterionCommand): WebCommandResult {
    return this.mutate(() => applyRequirementAmendCriterion({ store: this.store }, command)) as WebCommandResult;
  }
  reviewRerun(command: ReviewRerunCommand): WebCommandResult {
    return this.mutate(() => applyReviewRerun({ store: this.store }, command)) as WebCommandResult;
  }
  reviewFix(command: ReviewFixCommand): WebCommandResult {
    return this.mutate(() => applyReviewFix({ store: this.store }, command)) as WebCommandResult;
  }
  /** Tester follow-up G spec §1.4: revoke a task's no-change completion and run it again in the group with a note. */
  reopenTask(command: ReopenTaskCommand): WebCommandResult {
    return this.mutate(() => applyReopenTask({ store: this.store, admissionGate: this.deps.admissionGate }, command)) as WebCommandResult;
  }
  /** Tester follow-up G spec §10.1: accept a stopped no-change task as done; the proof is written before the transaction. */
  async acceptNoChange(command: AcceptNoChangeCommand): Promise<WebCommandResult> {
    const source = await writeAcceptNoChangeProof(this.store, command);
    return this.mutate(() => applyAcceptNoChange({ store: this.store, admissionGate: this.deps.admissionGate }, command, source)) as WebCommandResult;
  }
  async acceptTestChanges(command: AcceptTestChangesCommand): Promise<WebCommandResult> {
    // The person's approval names the exact tip and path digest they read; a tip that moved since is refused as stale.
    return this.mutate(() => applyAcceptTestChanges({ store: this.store }, command, command.payload)) as WebCommandResult;
  }
  /** Tester follow-up E §5 (#241): a person accepts a group whose acceptance failed on its tip, with why. */
  waiveAcceptance(command: WaiveAcceptanceCommand): WebCommandResult {
    return this.mutate(() => applyWaiveAcceptance({ store: this.store }, command)) as WebCommandResult;
  }
  /** Pre-existing failures spec L2 (#341): a person's answer to a check already red before a task changed anything. */
  answerPreexistingFailure(command: AnswerPreexistingFailureCommand): WebCommandResult {
    return this.mutate(() => applyAnswerPreexistingFailure({ store: this.store }, command)) as WebCommandResult;
  }
  /** Dir-requirements spec §9.2: the person's answer to a stopped folder change (no git child; the next round acts). */
  resolveFolderChange(command: ResolveFolderChangeCommand): WebCommandResult {
    return this.mutate(() => applyResolveFolderChange({ store: this.store }, command)) as WebCommandResult;
  }
  /** Multi-directory projects spec §9.7: retry the rest, or record that the person landed it (no git child; next round acts). */
  multiDirLanding(command: MultiDirLandingCommand): WebCommandResult {
    return this.mutate(() => applyMultiDirLanding({ store: this.store }, command)) as WebCommandResult;
  }
  /** Issue-fixes spec §6.3: archive a group (it keeps every record and takes no new work) / take it back. */
  archiveGroup(command: ArchiveGroupCommand): WebCommandResult {
    return this.mutate(() => applyArchiveGroup({ store: this.store }, command)) as WebCommandResult;
  }
  unarchiveGroup(command: UnarchiveGroupCommand): WebCommandResult {
    return this.mutate(() => applyUnarchiveGroup({ store: this.store }, command)) as WebCommandResult;
  }
  /** Tester #355: close a done group (hidden and frozen like an archived one) / take it back. */
  closeGroup(command: CloseGroupCommand): WebCommandResult {
    return this.mutate(() => applyCloseGroup({ store: this.store }, command)) as WebCommandResult;
  }
  uncloseGroup(command: UncloseGroupCommand): WebCommandResult {
    return this.mutate(() => applyUncloseGroup({ store: this.store }, command)) as WebCommandResult;
  }
  /** Terminal run closure #169: release a proved terminal failure's unused reservation without accepting its work. */
  closeRun(command: CloseRunCommand): WebCommandResult {
    return this.mutate(() => applyCloseRun({ store: this.store, admissionGate: this.deps.admissionGate }, command)) as WebCommandResult;
  }
  /**
   * Reviewed acceptance (spec 2026-11-11 §7): an owner accepts a terminal run's attempt. A replay answers first; the run's
   * snapshot is read and verified before the transaction (artifacts are read asynchronously), then the intent is recorded.
   */
  async acceptAttempt(command: AcceptAttemptCommand): Promise<WebCommandResult> {
    const replay = this.mutate(() => preflightWebCommand<WebCommandResult>(this.store, command)); if (replay) return replay.body;
    const prepared = await prepareAcceptAttempt(this.store, command.payload.runId);
    return applyAcceptAttempt({ store: this.store, admissionGate: this.deps.admissionGate, ladderInProgress: confirmedLadderFor }, command, prepared) as WebCommandResult;
  }
  /** Stuck-runs spec 2026-11-17 S2: a person ends a running attempt; the driver stops and settles it (abandonRun.ts). */
  abandonRun(command: AbandonRunCommand): WebCommandResult {
    return this.mutate(() => applyAbandonRun({ store: this.store, admissionGate: this.deps.admissionGate }, command)) as WebCommandResult;
  }
  /**
   * Integration spec §7: an owner approves an agent's resolution of the conflict. The conflict's copy and pinned commit
   * are read before the gate (git, as the setters' checks); the transaction re-checks the record they belong to.
   */
  async resolveIntegrationConflict(command: ResolveIntegrationConflictCommand): Promise<WebCommandResult> {
    const prepared = await prepareResolution(this.store, controlWorkspaceRoots(this.store.stateDir), command.target.groupId, (repoId) => this.repositoryPath(repoId));
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      return applyResolveIntegrationConflict({ store: this.store }, command, prepared) as WebCommandResult;
    } finally { release?.(); }
  }
  /**
   * Control run decisions plan Task 9: an owner approves a refused decision. A replay, a stale revision or an archived
   * group answers before any git runs (§10.5: an archived group's item stays pending); the line is committed before the
   * gate (git, as resolveIntegrationConflict's read), and the transaction marks the item approved.
   */
  approvePendingDecision(command: ApprovePendingDecisionCommand): Promise<WebCommandResult> {
    return this.serializeDecision(command.target.groupId, () => this.approvePendingDecisionNow(command));
  }
  private async approvePendingDecisionNow(command: ApprovePendingDecisionCommand): Promise<WebCommandResult> {
    const early = this.mutate(() => preflightWebCommand<WebCommandResult>(this.store, command));
    if (early) return early.body;
    const repoId = this.planRepository(command.target.groupId);
    // A group with no plan has no runs, so no pending decision; a missing group is refused by name in the transaction.
    const prepared: ApprovePrepared = repoId === null ? { kind: "refused", code: "pending-decision-not-found" }
      : await prepareApproval(this.store, controlWorkspaceRoots(this.store.stateDir), this.repositoryPath(repoId), command, { beforeCas: this.deps.decisionSeams?.beforeCas });
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      return applyApprovePendingDecision({ store: this.store }, command, prepared) as WebCommandResult;
    } finally { release?.(); }
  }
  /**
   * Control run decisions plan Task 10: an owner rejects a refused decision. As approve: a replay, a stale revision or an
   * archived group answers before anything is written; the correction is recorded before the gate, and the transaction
   * marks the item rejected.
   */
  rejectPendingDecision(command: RejectPendingDecisionCommand): Promise<WebCommandResult> {
    return this.serializeDecision(command.target.groupId, () => this.rejectPendingDecisionNow(command));
  }
  private async rejectPendingDecisionNow(command: RejectPendingDecisionCommand): Promise<WebCommandResult> {
    const result = await this.rejectAndRecord(command);
    await this.openDebugGroupAfterReject(command, result);
    return result;
  }
  /**
   * Debug task plan Task 12: a booked reject (first or replayed) opens the correction's debug group as its own command
   * `<rejectCommandId>.debug-open`. The reject's outcome is never changed by it (anti-goal 1): a refused or failed open
   * leaves its own booked row, or none, and the corrections list shows the Open button. A replay first looks the
   * open's row up (controller ruling C23): once the group has moved, re-sending it at a new revision would conflict.
   */
  private async openDebugGroupAfterReject(command: RejectPendingDecisionCommand, result: WebCommandResult): Promise<void> {
    const success = (result as { result?: { kind?: string; correctionId?: string } }).result;
    if (success?.kind !== "pending-decision-rejected" || success.correctionId === undefined) return;
    const commandId = `${command.commandId}.debug-open`;
    if (this.store.db.prepare("SELECT 1 FROM commands WHERE id=? AND original_status IS NOT NULL").get(commandId) !== undefined) return;
    try {
      await this.deps.decisionSeams?.beforeOpen?.();
      const groupId = debugGroupIdFor(this.store, success.correctionId, false);
      const revision = this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId);
      const open: CorrectionDebugOpenCommand = {
        schema: "orca-raw-command-v1", commandId, actorId: command.actorId, expectedRevision: revision === undefined ? 0 : Number(revision.revision),
        verb: "correction-debug-open", target: { kind: "group", groupId }, payload: { correctionId: success.correctionId },
      };
      const client = commandClientFor(command.commandId), principal = commandPrincipalFor(command.commandId);
      const send = () => this.openCorrectionDebugGroup(open);
      await (client === null || principal === null ? send() : withCommandContext(commandId, { client, principal }, send));
    } catch (error) {
      // The reject stands and no refusal is booked (a replay retries the open); the failure is kept as one activity row.
      this.noteDebugOpenFailed(command, success.correctionId, commandId, error);
    }
  }
  /** §4.7: one `ladder-skipped` row per run; a later pass finds it and writes none. A failed write is retried next pass. */
  private noteLadderSkipped(candidate: { groupId: string; taskId: string; run: { runId: string; drive?: DriveRecord } }, reason: LadderSkip): void {
    const runId = candidate.run.runId;
    // Final-review fix wave (I4): the failing command the decision read, for the task page -- only for could-not-run (a
    // setup failure names its command in the run's reason line); absent when there is none.
    const command = reason === "could-not-run" ? candidate.run.drive?.lastFailure?.failingCommand ?? null : null;
    try {
      this.mutate(() => this.store.transaction(() => {
        if (this.store.db.prepare("SELECT 1 FROM activity WHERE run_id=? AND kind='ladder-skipped'").get(runId) !== undefined) return;
        recordActivity(this.store, { groupId: candidate.groupId, taskId: candidate.taskId, runId, kind: "ladder-skipped", body: { reason, ...(command === null ? {} : { command }) } });
      }));
    } catch (error) { process.stderr.write(`orca-control: ladder-skipped note for ${runId}: ${String(error)}\n`); }
  }
  /** Never throws: the reject must stand even if the note cannot be written. */
  private noteDebugOpenFailed(command: RejectPendingDecisionCommand, correctionId: string, commandId: string, error: unknown): void {
    try {
      const message = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().slice(0, 200);
      this.mutate(() => this.store.transaction(() => recordActivity(this.store, {
        groupId: command.target.groupId, runId: null, kind: "debug-open-failed", body: { correctionId, commandId, error: message },
      })));
    } catch (noteError) { process.stderr.write(`orca-control: debug-open-failed note for ${commandId}: ${String(noteError)}\n`); }
  }
  private async rejectAndRecord(command: RejectPendingDecisionCommand): Promise<WebCommandResult> {
    const early = this.mutate(() => preflightWebCommand<WebCommandResult>(this.store, command));
    if (early) return early.body;
    const repoId = this.planRepository(command.target.groupId);
    const { correctionsDir: dir, correctionsBy: by } = this.deps;
    const prepared: RejectPrepared = repoId === null ? { kind: "refused", code: "pending-decision-not-found" }
      : dir === undefined || by === undefined ? { kind: "refused", code: "corrections-store-unconfigured" }
      : await prepareRejection(this.store, this.repositoryPath(repoId), { dir, by }, command, this.deps.now ?? (() => new Date()), { beforeRecord: this.deps.decisionSeams?.beforeRecord });
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      return applyRejectPendingDecision({ store: this.store }, command, prepared) as WebCommandResult;
    } finally { release?.(); }
  }
  /** Debug task plan Task 6: one recorded correction opens (or returns) its debug group; nothing is spent. */
  async openCorrectionDebugGroup(command: CorrectionDebugOpenCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return await applyCorrectionDebugOpen({ ...this.deps, listRepositories: this.deps.listRepositories ?? (() => []) }, command); }
    finally { release?.(); }
  }
  /** Debug task plan Task 11: the human-only correction verbs (correctionCommands.ts). */
  async recordCorrection(command: CorrectionRecordCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return await applyCorrectionRecord(this.deps, command); } finally { release?.(); }
  }
  async closeCorrection(command: CorrectionCloseCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try { return await applyCorrectionClose(this.deps, command); } finally { release?.(); }
  }
  async withdrawCorrection(command: CorrectionWithdrawCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    // Withdraw Amendment 2, as the panel route does it: archived as the command's actor and principal.
    const actor = { actorId: command.actorId, principal: commandPrincipalFor(command.commandId) ?? "web" };
    try { return await applyCorrectionWithdraw(this.deps, command, (id) => archiveUnstartedDebugGroups({ store: this.store, service: this }, id, actor)); }
    finally { release?.(); }
  }
  /** Debug task plan Task 10: every correction with its debug groups and computed closed state; reads only. */
  /**
   * Kanban spec §9a: the decision ids a recorded, not withdrawn correction names -- a flag on one of them no longer waits
   * for the person. No corrections store ⇒ none (every flag keeps waiting: the safe direction).
   */
  async correctedDecisionIds(): Promise<Set<string>> {
    const dir = this.deps.correctionsDir;
    if (dir === undefined) return new Set();
    const withdrawn = withdrawnIds(await readWithdrawals(dir));
    return new Set((await readCorrections(dir)).filter((c) => c.decisionId !== undefined && !withdrawn.has(c.id)).map((c) => c.decisionId!));
  }
  /** Kanban spec §9a: a person ratifies a flagged decision (decisionCommands.ts). */
  ratifyFlaggedDecision(command: RatifyFlaggedDecisionCommand): WebCommandResult {
    return this.mutate(() => applyRatifyFlaggedDecision({ store: this.store }, command)) as WebCommandResult;
  }
  /** Tester follow-up G §6.3 (#189): let one request, or every request of its kind in this group, through (allowanceCommands.ts). */
  async allowRequest(command: AllowRequestCommand): Promise<WebCommandResult> {
    const answer = this.mutate(() => applyAllowRequest({ store: this.store }, command)) as WebCommandResult;
    const request = command.payload.request;
    if ("error" in answer || request.kind !== "path") return answer;
    // A path request's retry (plan A9: "this one" is today's retry --allow-observed-paths), as the same principal.
    const runRow = this.store.db.prepare("SELECT body FROM runs WHERE id=?").get(request.runId);
    const taskId = String((JSON.parse(String(runRow!.body)) as { taskId?: unknown }).taskId);
    const retryCommand: RetryTaskCommand = {
      schema: "orca-raw-command-v1", commandId: `${command.commandId}.retry`, actorId: command.actorId, expectedRevision: this.groupRevision(command.target.groupId),
      verb: "retry-task", target: command.target, payload: { taskId, runId: request.runId, allowObservedPaths: true },
    };
    const context = commandContextFor(command.commandId);
    const retry = (context === null ? this.retryTask(retryCommand) : withCommandContext(retryCommand.commandId, context, () => this.retryTask(retryCommand))) as WebCommandResult;
    return { ...answer, result: { ...answer.result, retry: "error" in retry ? { error: retry.error } : retry.result } } as WebCommandResult;
  }
  private groupRevision(groupId: string): number {
    return Number(this.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId)?.revision ?? 0);
  }
  /**
   * Tester follow-up G §6.3 (#189, plan A7): what the group allowances cover is let through without a person. (1) Decision
   * allowances settle flags raised outside a landing (integration conflicts, model review). (2) A task blocked at C on an
   * allowlist miss whose every missed path an active path allowance names is retried as orca-auto with exactly those paths
   * (the observed-path retry); a retried run is settled, so it is no candidate again. One candidate's failure never stops the pass.
   */
  async allowancePass(): Promise<{ retried: string[]; settled: number }> {
    const out = { retried: [] as string[], settled: 0 };
    const now = this.store.now();
    // #644: only a body that has an `allowances` key can have an active one (JSON.parse keeps the last duplicate, SQLite
    // finds the first; "the key exists" is true either way, so this is a superset). It used to parse every group each pass.
    // INDEXED BY: the planner prefers a rowid scan to avoid the sort; the partial index (migrations.ts) holds only these rows.
    for (const row of this.store.db.prepare("SELECT id, body FROM groups INDEXED BY groups_with_allowances WHERE CASE WHEN json_valid(body) THEN json_type(body,'$.allowances') IS NOT NULL ELSE 0 END ORDER BY rowid").all()) {
      const groupId = String(row.id);
      let active: GroupAllowance[];
      try { active = activeAllowances(JSON.parse(String(row.body)), now); } catch { continue; }
      if (active.length === 0) continue;
      if (active.some((allowance) => allowance.request.type !== "path")) {
        try { out.settled += this.mutate(() => this.store.transaction(() => applyDecisionAllowances(this.store, groupId))).length; }
        catch (error) { process.stderr.write(`orca: allowance: group ${groupId}: ${error instanceof Error ? error.message : String(error)}\n`); }
      }
      const paths = active.filter((allowance) => allowance.request.type === "path");
      if (paths.length === 0) continue;
      for (const runRow of this.store.db.prepare("SELECT id, body FROM runs WHERE group_id=? ORDER BY rowid").all(groupId)) {
        const runId = String(runRow.id);
        const run = JSON.parse(String(runRow.body)) as { state?: unknown; taskId?: unknown; workItemId?: unknown; drive?: { blockedAt?: unknown; outcome?: unknown; stopReason?: unknown; pathPolicyMisses?: unknown } };
        const drive = run.drive;
        if (run.state !== "blocked" || drive?.blockedAt !== "C" || drive.outcome !== "blocked_waiting_human" || typeof drive.stopReason !== "string" || !drive.stopReason.startsWith("allowlist miss: ")) continue;
        if (typeof run.taskId !== "string" || !Array.isArray(drive.pathPolicyMisses)) continue;
        const workRow = this.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(groupId, String(run.workItemId));
        if (workRow === undefined || (JSON.parse(String(workRow.body)) as { currentRunId?: unknown }).currentRunId !== runId) continue;
        const covering = pathsCovered(paths, drive.pathPolicyMisses as PathPolicyMissV1[]);
        if (covering === null) continue;
        const allowanceId = covering[0]!.allowanceId;
        try {
          const answer = this.retryTask({
            schema: "orca-raw-command-v1", commandId: `allowance-retry-${runId}`, actorId: ORCHESTRATION_ACTOR, expectedRevision: this.groupRevision(groupId),
            verb: "retry-task", target: { kind: "group", groupId }, payload: { taskId: run.taskId, runId, allowObservedPaths: true, allowanceId },
          }) as WebCommandResult;
          if ("error" in answer) { process.stderr.write(`orca: allowance: ${runId}: ${answer.error.code}\n`); continue; }
          this.mutate(() => this.store.transaction(() => recordActivity(this.store, { groupId, taskId: run.taskId as string, runId, kind: "allowance", body: { action: "applied", allowanceId, runId } })));
          out.retried.push(runId);
        } catch (error) { process.stderr.write(`orca: allowance: ${runId}: ${error instanceof Error ? error.message : String(error)}\n`); }
      }
    }
    return out;
  }
  revokeAllowance(command: RevokeAllowanceCommand): WebCommandResult {
    return this.mutate(() => applyRevokeAllowance({ store: this.store }, command)) as WebCommandResult;
  }
  async correctionList(): Promise<CorrectionListItemV1[]> {
    const dir = this.deps.correctionsDir;
    if (dir === undefined) throw new ControlError("corrections-store-unconfigured");
    return readCorrectionList({ store: this.store, correctionsDir: dir, listRepositories: this.deps.listRepositories ?? (() => []), repoIdOfProjectKey: this.deps.repoIdOfProjectKey });
  }
  /** Controller ruling (Task 7): the target the panel offers for this repository; null when its path does not resolve. */
  async suggestedTarget(repoId: string): Promise<string | null> {
    let path: string;
    try { path = this.repositoryPath(repoId); } catch { return null; }
    return suggestedTarget(path);
  }
  /** Control run decisions plan Task 8: a repository's trusted path for the group decisions read; null when it does not resolve. */
  repositoryPathOf(repoId: string): string | null {
    try { return this.repositoryPath(repoId); } catch { return null; }
  }
  /** The setters' check against a repository's trusted path; a path that does not resolve is its own named check. */
  private async schemeCheck(repoId: string, scheme: IntegrationScheme): Promise<string | null> {
    let path: string;
    try { path = this.repositoryPath(repoId); } catch { return REPOSITORY_CHECK; }
    return checkScheme(path, scheme);
  }
  /** The repository a group's plan names, read before a transaction; null when the group has none (yet). */
  private planRepository(id: string): string | null {
    const row = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id);
    const repoId = row ? (JSON.parse(String(row.body)) as { plan?: { repoId?: unknown } }).plan?.repoId : undefined;
    return typeof repoId === "string" ? repoId : null;
  }
  private repositoryPath(repoId: string): string {
    if (this.deps.resolveRepository === undefined) throw new Error("integration checks need resolveRepository");
    return this.deps.resolveRepository(repoId);
  }
  /** Agent selection spec §6.2 layer 1: the operator's defaults, under their own revision. */
  async setAgentPreferences(command: SetAgentPreferencesCommand): Promise<WebCommandResult> {
    return applySetAgentPreferences({ store: this.store, admissionGate: this.deps.admissionGate }, command) as WebCommandResult;
  }
  /** One startup observation, with pending same-operation reconciliation first. Failure remains visible and nonfatal. */
  async recoverAgentUpdates(): Promise<void> {
    let reconcileFailure: string | null = null;
    try { await reconcilePendingAgentUpdates(this.store, this.deps.port); }
    catch (error) { reconcileFailure = error instanceof ControlError ? peerCode(error) : "control-internal-error"; }
    await this.observeAgentUpdates();
    if (reconcileFailure) this.installationFailure = reconcileFailure;
  }
  async observeAgentUpdates(): Promise<void> {
    if (!this.deps.port.observeAgentInstallations) { this.installationFailure = "control-agent-update-unsupported"; return; }
    try { this.installationObservation = await this.deps.port.observeAgentInstallations(); this.installationFailure = null; }
    catch (error) { this.installationObservation = null; this.installationFailure = error instanceof ControlError ? peerCode(error) : "control-internal-error"; }
  }
  /** Agent version auto-refresh spec 2026-10-20 §3.3: a refresh's own observation, re-stated against the table it wrote. */
  noteAgentObservation(observation: AgentObservation): void { this.installationObservation = observation; this.installationFailure = null; }
  agentUpdateView(operatorId: string) {
    return { schema: "orca-agent-installation-state-v1" as const, revision: readAgentUpdateRevision(this.store, operatorId),
      pending: hasPendingAgentUpdate(this.store, operatorId), pendingCommand: pendingAgentUpdateCommand(this.store, operatorId), observation: this.installationObservation,
      preview: this.installationPreview, failureCode: this.installationFailure };
  }
  async previewAgentUpdates(): Promise<AgentPreview> {
    if (!this.deps.port.previewAgentInstallations) throw new ControlError("control-agent-update-unsupported");
    if (this.store.db.prepare("SELECT command_id FROM agent_update_outbox WHERE state='pending' LIMIT 1").get()) throw new ControlError("agent-installation-update-pending");
    const preview = await this.deps.port.previewAgentInstallations();
    this.installationPreview = preview;
    this.installationObservation = { schema: "orca-agent-detection-observation-v1", baseTableHash: preview.baseTableHash, observedAt: preview.observedAt, installed: preview.installed };
    this.installationFailure = null;
    return preview;
  }
  async applyAgentUpdate(command: ApplyAgentUpdateCommand, context: { client: string; principal: string }): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = lookupWebCommandReplay<WebCommandResult>(this.store, command);
      if (replay) return replay.body;
      const preflight = preflightWebCommand<WebCommandResult>(this.store, command);
      if (preflight) return preflight.body;
      const pending = hasPendingAgentUpdate(this.store, command.actorId);
      if (!pending) {
        const preview = this.installationPreview;
        if (!preview || preview.previewId !== command.payload.previewId || preview.baseTableHash !== command.payload.baseTableHash
          || command.payload.acceptedChangeIds.some((id) => !preview.changes.some((change) => change.changeId === id))) {
          throw new ControlError("agent-installation-update-conflict", "preview-not-owned-or-changed");
        }
      }
      let result: Awaited<ReturnType<typeof applyAgentUpdate>>;
      try { result = await applyAgentUpdate({ store: this.store, port: this.deps.port }, command, context); }
      catch (error) {
        // Plan correction K2 (2026-10-15): ccloop's apply runs after the outbox row is reserved, and a peer exit leaves the
        // operation pending for same-identity reconciliation -- its outcome is unknown, so it is not a 424 refusal.
        if (peerFailure(error) !== null && hasPendingAgentUpdate(this.store, command.actorId)) throw new Error("agent-installation-update-outcome-unknown", { cause: error });
        throw error;
      }
      if (result.status < 300) {
        this.installationPreview = null;
        await this.observeAgentUpdates();
      }
      return result.body as WebCommandResult;
    } finally {
      release?.();
    }
  }
  /** Accounts spec §6.1: the spend caps and the usage calendar, under the spend scope's revision (D5). */
  setSpendCap(command: Extract<SpendCommand, { verb: "set-spend-cap" }>): WebCommandResult { return this.applySpend(command); }
  clearSpendCap(command: Extract<SpendCommand, { verb: "clear-spend-cap" }>): WebCommandResult { return this.applySpend(command); }
  setUsageCalendar(command: Extract<SpendCommand, { verb: "set-usage-calendar" }>): WebCommandResult { return this.applySpend(command); }
  private applySpend(command: SpendCommand): WebCommandResult {
    return applySpendCommand({ store: this.store, admissionGate: this.deps.admissionGate, now: this.deps.now, knownRepository: this.deps.knownRepository ?? (() => false) }, command) as WebCommandResult;
  }
  async resumeFromHandoff(command: ResumeFromHandoffCommand): Promise<WebCommandResult> {
    return applyResumeFromHandoff(this.stopDeps(), command) as WebCommandResult;
  }
  async continueTask(command: ContinueTaskCommand): Promise<WebCommandResult> {
    return applyContinueTask(this.stopDeps(), command) as WebCommandResult;
  }
  /** Tester follow-up G spec §2.5: continue or stop a task waiting at its pause line (usagePause.ts). */
  usagePauseDecide(command: UsagePauseDecideCommand): WebCommandResult {
    return applyUsagePauseDecide({ store: this.store, ...(this.deps.admissionGate === undefined ? {} : { admissionGate: this.deps.admissionGate }) }, command) as WebCommandResult;
  }
  /** Issue fixes spec §4.2(2): a task whose run ccloop ended failed back to ready (retryTask.ts). */
  async settleUnknownUsage(command: SettleUnknownUsageCommand): Promise<WebCommandResult> {
    const result=await applySettleUnknownUsage(this.stopDeps(), command);
    if("result" in result){const run=readDriverRun(this.store,command.payload.runId);if(run.mode==="verify-saved-result"||run.recoveryOf!==undefined)await retainSavedInterruption({store:this.store,admissionGate:this.deps.admissionGate},run.runId);}
    return result;
  }
  savedResultEligibility(runId:string){return readSavedResultEligibility(this.stopDeps(),runId);}
  verifySavedResult(command:VerifySavedResultCommand){return applyVerifySavedResult(this.stopDeps(),command);}
  retryTask(command: RetryTaskCommand): WebCommandResult {
    if (command.payload.agent !== undefined || command.payload.model !== undefined) throw new ControlError("recovery-blocked", "agent-switch-needs-resolution");
    return applyRetryTask({ ...this.stopDeps(), prerequisiteDone, applyObservedPaths: applyObservedPathAmendment, ladderInProgress: confirmedLadderFor }, command) as WebCommandResult;
  }
  /**
   * Quota failover spec 2026-11-03 §8: a retry on another installation. ccloop resolves the installation before the
   * transaction (a refusal is booked as the command's answer, as estimate books one); the retry then switches and
   * retries in one transaction. orca-auto's switches are marked `failover`, a person's `task`.
   */
  async retryTaskOnAgent(command: RetryTaskCommand): Promise<WebCommandResult> {
    const { agent: named, model } = command.payload;
    if (named === undefined && model === undefined) return this.retryTask(command);
    const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
    const book = (error: unknown) => applyWebCommand<WebCommandResult>(this.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    // Tester #368 (b): `auto` lets orca-auto choose the selection; a model beside it would be silently dropped.
    if (named === AUTO_AGENT) return model === undefined ? this.retryTaskOnAuto(command) : book(new ControlError("agent-selection-invalid", "auto-with-model"));
    const source = command.actorId === ORCHESTRATION_ACTOR ? "failover" as const : "task" as const;
    let frozen: Awaited<ReturnType<typeof resolveAgentSwitch>>;
    try {
      // Tester #368 (b): a model alone stays on the task's own installation.
      const installation = named ?? frozenWorkAgent(readWork(this.store, groupId(command), command.payload.taskId)).agent.agent;
      frozen = await resolveAgentSwitch({ store: this.store, port: this.deps.port, profileRouter: this.deps.profileRouter as never }, groupId(command), installation, source, model);
    } catch (error) {
      return applyWebCommand<WebCommandResult>(this.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    }
    return applyRetryTask({ ...this.stopDeps(), prerequisiteDone, applyObservedPaths: applyObservedPathAmendment, ladderInProgress: confirmedLadderFor, switchTo: { frozen, source } }, command) as WebCommandResult;
  }
  /**
   * Session 3cfc2e73 ruling (「同意按你的建议走」): `retry-task --agent auto` hands the task's installation back to orca-auto
   * -- the unlock of a task a person's or an agent's switch locked against failover. Its installation resting (and not
   * set to wait), the first failover target ccloop resolves now is taken, as failoverPass would; otherwise the task stays
   * on its installation with its agent provenance `failover` (switchable). Either is a recorded switch (reason `auto`).
   * A task already switchable and not resting is retried as it is.
   */
  private async retryTaskOnAuto(command: RetryTaskCommand): Promise<WebCommandResult> {
    const book = (error: unknown) => applyWebCommand<WebCommandResult>(this.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    let frozen: Awaited<ReturnType<typeof resolveAgentSwitch>> | null = null;
    try {
      const current = frozenWorkAgent(readWork(this.store, groupId(command), command.payload.taskId));
      const settings = readOrchestrationSettings(this.store);
      const rests = installationRests(this.store, this.store.now());
      if (rests.has(current.agent.agent) && !(settings.quotaWait ?? []).includes(current.agent.agent)) {
        const listed = await this.deps.port.listAgents().then((answer) => answer.installations.map((entry) => entry.id), () => [] as string[]);
        for (const to of failoverTargets(settings.failoverOrder ?? listed, listed, rests, current.agent.agent)) {
          try { frozen = await resolveAgentSwitch({ store: this.store, port: this.deps.port, profileRouter: this.deps.profileRouter as never }, groupId(command), to, "failover"); break; }
          catch { continue; }
        }
      }
      if (frozen === null && !SWITCHABLE_AGENT_SOURCES.has(current.agentProvenance.agent)) frozen = unlockedAgent(current);
    } catch (error) { return book(error); }
    return applyRetryTask({ ...this.stopDeps(), prerequisiteDone, applyObservedPaths: applyObservedPathAmendment, ladderInProgress: confirmedLadderFor, ...(frozen === null ? {} : { switchTo: { frozen, source: "failover" as const, auto: true as const } }) }, command) as WebCommandResult;
  }
  /**
   * Agent selection spec §6.4 (§12 C4): resolve every slot through ccloop outside the transaction, then freeze only
   * if what was resolved is what the operator saw and no layer moved since. A slot failure is decided inside the
   * transaction, after every existing check, so the precedence of the existing error codes is unchanged.
   */
  async confirm(command: ConfirmCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      // #388: a pass-made confirm resolves the slots under the group creator's preferences (the operator whose layer the
      // automatic pass used), so the resolution and the in-transaction layer check share this one value. A person's own
      // confirm keeps its actor.
      const resolvedFor = command.actorId === ORCHESTRATION_ACTOR ? selectionOperatorOf(this.store, readWebGroup(this.store, groupId(command)) as unknown as Record<string, unknown>) ?? command.actorId : command.actorId;
      const prepared: GroupSelectionResolution | { failure: unknown } = await resolveGroupSelections({ store: this.store, port: this.deps.port }, groupId(command), resolvedFor, "confirm")
        .catch((failure: unknown) => ({ failure }));
      let optionalSupported=true,featureError:unknown=null;
      try {
        const proposalBefore=readBudgetProposal(this.store,groupId(command));
        const needsOptional=proposalBefore.allocations.some(a=>a.ownerKind==="task"&&a.bucket==="work"&&a.amount.tokens===null);
        optionalSupported=!needsOptional||(await this.deps.profileRouter.resolve("task",command.payload.profileIds.worker,command.payload.profileHashes.worker).port.readFeatures?.())?.tokenPolicy==="optional-v1";
      }catch(error){featureError=error;}
      const skillLookup = await lookupSkillProfiles(this.store, groupId(command), this.deps.syncskill ?? UNCONFIGURED_SYNCSKILL, this.deps.port);
      // Integration spec §3.3: a non-keep scheme's preflight, decided inside the transaction. The group revision the
      // command is checked against there covers any set-group-integration since this read. It stays after the selection
      // resolution, which must start before anything awaits (agentFreeze: a layer change during it is refused).
      const preflight = await this.integrationPreflight(groupId(command));
      return applyWebCommand<WebCommandResult>(this.store, {
        rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
        apply: context => {
          const id = groupId(command), group = readWebGroup(this.store, id), plan = readArchivedPlan(this.store, id), proposal = readBudgetProposal(this.store, id), payload = command.payload;
          // A draft ladder may be superseded while its agent selections resolve. Recheck in the confirming write,
          // so an obsolete debug group never starts spending after the person's retry.
          const rawGroup = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id);
          const mark = rawGroup === undefined ? null : readSystemDebugMark(JSON.parse(String(rawGroup.body)));
          if (mark?.source.kind === "ladder" && mark.settled === null
            && terminallyFailedRun(this.store, mark.source.groupId, mark.source.taskId!)?.runId !== mark.source.runId)
            throw new ControlError("task-run-moved", "ladder-source-superseded");
          if (payload.planHash !== plan.planHash) throw new ControlError("plan-version-conflict");
          if (payload.proposalVersion !== proposal.proposalVersion) throw new ControlError("proposal-version-conflict");
          prestart(group); refuseAfterTaskStarted(this.store, id);
          refuseUnnamedDebugChecks(this.store, id, group);
          if (proposal.state === "confirmed") throw new ControlError("no-op-command");
          assertKnownConservation(this.store, group, proposal);
          // Tester #479 (controller decision): a finite limit below the authored goal-review and handoff allocations, which
          // it pays first, is an arithmetic contradiction; a person's confirm is refused unless they accept the shortfall.
          // Orca's own confirms (system debug groups, flow children, auto-confirm) are not changed by this.
          const limitTokens = (group.limit as { tokens: number | null }).tokens;
          if (limitTokens !== null && command.actorId !== ORCHESTRATION_ACTOR && payload.acceptShortfall !== true) {
            const { allocationTokens } = authoredAllocationTokens(proposal);
            if (allocationTokens > limitTokens) throw new ControlError("limit-below-allocations", `${allocationTokens}>${limitTokens}`);
          }
          // Tester #551: a requirement naming a full suite no task runs, in a project with no full-suite command, is confirmed
          // only when the person says so -- acceptance would never run that suite. Orca's automatic confirm waits for a
          // person on it (autoConfirm.ts condition 12), so it never sends this.
          const unsetSuite = rawGroup === undefined ? null : unsetNamedSuite(this.store, JSON.parse(String(rawGroup.body)) as Record<string, unknown>);
          if (unsetSuite !== null && payload.withoutFullSuite !== true) throw new ControlError("requirement-full-suite-unset", unsetSuite);
          if(featureError)throw featureError;
          if(!optionalSupported)throw new ControlError("control-token-policy-unsupported");
          if ((payload.profileIds.estimator === null) !== (payload.profileHashes.estimator === null)) throw new ControlError("control-estimator-unconfigured");
          const selected = { estimator: payload.profileIds.estimator === null ? null : this.deps.profileRouter.resolve("budget-estimate", payload.profileIds.estimator, payload.profileHashes.estimator!), worker: this.deps.profileRouter.resolve("task", payload.profileIds.worker, payload.profileHashes.worker), handoff: this.deps.profileRouter.resolve("handoff", payload.profileIds.handoff, payload.profileHashes.handoff), goalReview: this.deps.profileRouter.resolve("goal-review", payload.profileIds.goalReview, payload.profileHashes.goalReview) };
          const window = selected.worker.snapshot.profile.capabilities.contextWindowTokens, threshold = payload.contextPolicy.handoffAtContextTokens;
          // Tester follow-up B T3 (#203): a profile that declares no window is checked against the frozen task selections'
          // windows below, once the slots are known to be resolved; a declared one is checked here, as before.
          // Tester follow-up F §1 (#195, human ruling 「要改」): a null threshold is accepted whatever the window -- nothing
          // in production feeds acceptContextObservation, so a required number would do nothing. A number is still bounded.
          if (window !== null && threshold !== null && threshold > window) throw new ControlError("execution-policy-unrepresentable", `threshold-above-window:${window}`);
          const profiles = Object.fromEntries(Object.entries(selected).map(([slot, p]) => [slot, p === null ? null : { profileId: p.snapshot.profile.profileId, profileHash: p.profileHash }])) as { estimator: ProfileBindingV1 | null; worker: ProfileBindingV1; handoff: ProfileBindingV1; goalReview: ProfileBindingV1 };
          for (const row of proposal.allocations) for (const d of dimensions) {
            const source = row.fieldProvenance[d];
            if (source.provenance !== "model") continue;
            if (row.ownerKind === "reserve") throw new ControlError("proposal-version-conflict");
            const target = row.ownerKind === "goal-review" ? { scope: "goal-review" as const, dimension: d } : { scope: "task" as const, taskId: row.ownerId, allocation: row.bucket as "work" | "handoff", dimension: d };
            verifyModelField(this.store, id, proposal, target, row.amount[d], source.estimateId!, true);
          }
          // Spec §6.4 step 2: any failed slot refuses the whole confirmation, named after the first one by key.
          if ("failure" in prepared) throw prepared.failure;
          const resolution: GroupSelectionResolution = prepared;
          const rejected = resolution.slots.find(slot => slot.outcome.kind === "rejected");
          if (rejected && rejected.outcome.kind === "rejected") throw new ControlError("agent-selection-rejected", `${rejected.taskId ?? RECONCILE_SLOT_KEY}:${rejected.outcome.code}`);
          // Step 3: what was resolved is what the operator saw, and the layers have not moved since (checked inside the transaction).
          // #388: the layer check runs under the same operator the resolution used (see `resolvedFor` above).
          if (payload.selectionsHash !== resolution.selectionsHash || resolution.proposalVersion !== proposal.proposalVersion
            || !canonicalBytes(answeredPartials(resolution)).equals(canonicalBytes(currentPartials(this.store, id, resolvedFor)))) throw new ControlError("agent-selection-changed");
          const frozenOf = (key: string) => {
            const slot = resolution.slots.find(entry => entry.key === key);
            if (!slot || slot.outcome.kind !== "resolved") throw new ControlError("recovery-blocked", `slot-missing:${key}`);
            return slot.outcome.frozen;
          };
          // #203: under a profile with no declared window the threshold is bounded by the smallest numeric window the
          // tasks' frozen worker selections name; a task left at "agent-default" makes the window unknown.
          if (window === null && threshold !== null) {
            const windows = plan.plan.tasks.map(task => frozenOf(taskSlotKey(task.taskId)).selection.contextWindow);
            if (windows.some(w => typeof w !== "number")) throw new ControlError("execution-policy-unrepresentable", "worker-window-unknown");
            const smallest = Math.min(...(windows as number[]));
            if (threshold > smallest) throw new ControlError("execution-policy-unrepresentable", `threshold-above-window:${smallest}`);
          }
          // Spec §6.5: a task's capabilities are the worker profile's declaration intersected with ccloop's answer for its selection.
          const workerDeclared = selected.worker.snapshot.profile.capabilities;
          const agentTasks = plan.plan.tasks.map(task => {
            const frozen = frozenOf(taskSlotKey(task.taskId));
            return { taskId: task.taskId, agent: frozen.selection, agentProvenance: frozen.provenance, configHash: frozen.configHash,
              timeoutMs: frozen.timeoutMs, killGraceMs: frozen.killGraceMs, agentCapabilities: intersectCapabilities(workerDeclared, frozen.capabilities) };
          });
          const reconcileSlot = frozenOf(RECONCILE_SLOT_KEY);
          // Loop plans spec §5.1 (C5): each task is frozen with its contract as amended, when it was.
          const tasks = plan.plan.tasks.map(archived => {
            const task = effectivePlanTask(this.store, id, archived, workBodyOf(this.store, id, archived.taskId));
            const work = proposal.allocations.find(a => a.ownerId === task.taskId && a.bucket === "work")!.amount;
            const handoff = amountSchema.parse(proposal.allocations.find(a => a.ownerId === task.taskId && a.bucket === "handoff")!.amount);
            if (selected.handoff.snapshot.profile.capabilities.handoffExecution === "model-assisted-v1" && dimensions.some(d => handoff[d] < 1)) throw new ControlError("handoff-grant-insufficient");
            return { ...task, work, handoff };
          });
          // Syncskill integration spec §10.5: a lookup failure (or syncskill unset while any task declares skills) refuses
          // the whole confirmation, decided here as a slot failure is; then each task's skill set is frozen -- names as
          // declared, a profile as syncskill answered it.
          if ("failure" in skillLookup) throw skillLookup.failure;
          // Integration spec §3.2 (ruling R2): a non-keep scheme is approved by the hash of the scheme the owner saw; a keep
          // group carries none. Then the preflight's finding refuses by name.
          const integration = readGroupIntegration(group);
          if (integration === null ? payload.integrationHash !== undefined : payload.integrationHash !== integration.schemeHash) throw new ControlError("integration-unapproved");
          if (integration !== null && preflight !== null) throw new ControlError("integration-preflight-failed", preflight);
          if (integration?.scheme.delivery === "local" && integration.scheme.historyExpectation)
            validateHistoryTasks(integration.scheme.historyExpectation, plan.plan.tasks);
          const skills = tasks.flatMap((task): Array<{ taskId: string; profile: string | null; names: string[] }> => {
            const declared = task.loop?.skills;
            if (declared === undefined) return [];
            assertSkillsAgent(skillLookup.kinds, task.taskId, frozenOf(taskSlotKey(task.taskId)).selection.agent);
            if ("names" in declared) return [{ taskId: task.taskId, profile: null, names: [...declared.names] }];
            const names = skillLookup.members.get(declared.profile);
            // Defensive: a recipe changed since the lookup reopens the proposal, refused above as proposal-version-conflict.
            if (names === undefined) throw new ControlError("recovery-blocked", `skills-lookup-missing:${task.taskId}`);
            return [{ taskId: task.taskId, profile: declared.profile, names }];
          });
          const built = prepareExecutionSnapshot({ store: this.store, groupId: id, planHash: plan.planHash, graphVersion: plan.graphVersion, proposalVersion: proposal.proposalVersion,
            proposalIdentity: { groupId: id, planHash: plan.planHash, proposalVersion: proposal.proposalVersion }, groupLimit: proposal.groupLimit, budgetMode: payload.budgetMode, contextPolicy: payload.contextPolicy, profiles,
            allocations: [...proposal.allocations.map(({ state: _state, ...a }) => a), ...estimateCommitments(this.store, id)], tasks, agents: { tasks: agentTasks, reconcile: reconcileSlot }, skills });
          for (const derived of built.derivedContracts) {
            writeCanonicalRecord(this.store, id, derived.derivedContractHash, derived.canonicalJson);
            const workRow = this.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(id, derived.taskId);
            if (!workRow) throw new ControlError("recovery-blocked");
            const work = JSON.parse(String(workRow.body));
            // Spec §6.4 step 4: the work item carries exactly what the snapshot freezes for its task.
            const { taskId: _taskId, ...frozen } = agentTasks.find(entry => entry.taskId === derived.taskId)!;
            Object.assign(work, frozen);
            work.derivedContractHash = derived.derivedContractHash; work.status = "ready"; work.claimOrdinal = 0; work.currentRunId = null; work.pendingRunId = null; work.lineageRunIds = []; delete work.agentSwitches;
            this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, derived.taskId);
          }
          writeCanonicalRecord(this.store, id, built.snapshotHash, built.canonicalJson);
          (group as Record<string, unknown>).reconcileSlot = reconcileSlot;
          if (integration !== null) (group as Record<string, unknown>).integration = { ...integration, frozen: true } satisfies GroupIntegration;
          proposal.state = "confirmed"; proposal.budgetMode = payload.budgetMode; proposal.contextPolicy = payload.contextPolicy; proposal.profiles = profiles; proposal.executionSnapshotHash = built.snapshotHash;
          proposal.allocations.forEach(a => { a.state = "confirmed"; }); group.status = "ready"; group.budgetMode = payload.budgetMode;
          // #224/#266: an estimate-derived expectation is floored at this repository's historical median task spend (once,
          // here), so a model estimate an order of magnitude low does not set a pause line the repository always crosses.
          if (expectationModelApplies(group)) {
            const median = repoTaskHistory(this.store, id).medianTokens;
            if (median !== null) (group as Record<string, unknown>).expectationFloorTokens = Math.max(EXPECTATION_FLOOR_TOKENS, median);
          }
          saveWebAuthority(this.store, group, proposal);
          // Kanban spec 2026-10-20 §3.1: confirming authorizes the start unless the person chose "Confirm only".
          recordConfirmed(this.store, id, payload.hold === true ? "hold" : "run", context.nextCommandRevision);
          this.deps.beforeCommit?.();
          return success(context, { kind: "confirmed", executionSnapshotHash: built.snapshotHash });
        },
      }).body;
    } finally { release?.(); }
  }
  /** The failed check of the group's non-keep scheme, null when it passed, is keep, or cannot be read here (the transaction refuses that). */
  private async integrationPreflight(id: string): Promise<string | null> {
    let integration: GroupIntegration | null;
    try {
      const row = this.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id);
      integration = row ? readGroupIntegration(JSON.parse(String(row.body))) : null;
    } catch { return null; }
    const repoId = this.planRepository(id);
    if (integration === null || repoId === null) return null;
    let path: string;
    try { path = this.repositoryPath(repoId); } catch { return REPOSITORY_CHECK; }
    const failed = await preflightScheme(path, integration.scheme, process.env.ORCA_GH_BIN || "gh");
    if (failed === "target" && integration.scheme.delivery !== "keep" && integration.scheme.delivery !== "working-tree")
      return targetFailureDetail(path, integration.scheme, id);
    return failed;
  }
  setLimit(command: SetLimitCommand): WebCommandResult {
    return this.mutate(() => applyWebCommand(this.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: context => {
        const id = groupId(command), group = readWebGroup(this.store, id);
        // N1 spec §11.1 (survey S6): before any proposal read, which a clarifying group does not have.
        if (group.status === "clarifying") return success(context, { kind: "limit-set", limit: setRequirementLimit(this.store, id, command.payload.limit) });
        const proposal = readBudgetProposal(this.store, id);
        // Session 3cfc2e73 D2 (spec 2026-11-05 §3.2): a group blocked only by a run over its grant takes a new limit -- the
        // person raising it is the authorisation; a `blocked` group whose block names no such run is still refused.
        const overGrantBlocked = group.status === "blocked" && overGrantBlockRuns(this.store.db, id).length > 0;
        if (!["ready", "running", "review"].includes(group.status) && !overGrantBlocked) throw new ControlError("group-state-invalid");
        const limit = command.payload.limit;
        if (same(limit, group.limit)) throw new ControlError("no-op-command");
        const toppedUp = limit.tokens !== null && group.limit.tokens !== null && limit.tokens > group.limit.tokens;
        // Ruling (2026-11-20, human approval of #389): a finite limit is installed beside an active unbounded run. The run
        // keeps its unbounded grant -- it may overspend until it ends (the accepted one-turn overshoot) -- and the new limit
        // binds every later claim, so `close-run` is no longer required first. A spend cap (spendCommands.ts) and the agent
        // group-cap path (commands.ts) still refuse: there the write itself claims to bind a grant the provider already has.
        const decreasing = dimensions.some(d => limit[d]!==null&&(group.limit[d]===null||limit[d]! < group.limit[d]!));
        // Tester #499: `residual` below refuses a limit under used+reserved with a bare code; the shortfall names each such
        // dimension and the gap, in the refusal's message and (details.shortfall) on the wire body.
        const shortfall = budgetShortfall(group.used, group.reserved, limit);
        const proposedLimit = toppedUp && expectationModelApplies(group) ? limit : undefined;
        // Tester follow-up G spec §2.1: in an expectation-model group a run may pass the cap by what it had in flight, so a
        // top-up is checked against the limit it installs (its deficit must close), not against the one it replaces.
        if (decreasing || !group.ledger.usageUnknown) {
          try { assertKnownConservation(this.store, group, proposal, proposedLimit); }
          catch (error) {
            // Tester #499 review: with a proposed limit the conservation check answers an ordinary raise that is still too
            // small with recovery-blocked (its own deficit) before the shortfall is seen. Re-run the same check with the
            // deficit removed -- a limit that covers what the group already holds -- so every other invariant (the ledger
            // mirror, the commitments, the reserve) still refuses a corrupt ledger, and only then is the limit the answer.
            if (!(error instanceof ControlError) || error.code !== "recovery-blocked" || proposedLimit === undefined || Object.keys(shortfall).length === 0) throw error;
            assertKnownConservation(this.store, group, proposal, {
              tokens: limit.tokens === null ? null : Math.max(limit.tokens, group.used.tokens + group.reserved.tokens),
              activeMs: Math.max(limit.activeMs, group.used.activeMs + group.reserved.activeMs),
              attempts: Math.max(limit.attempts, group.used.attempts + group.reserved.attempts),
              sessions: Math.max(limit.sessions, group.used.sessions + group.reserved.sessions),
            });
            throw new ControlError("group-budget-unavailable", budgetShortfallDetail(shortfall), { shortfall });
          }
        }
        if (Object.keys(shortfall).length > 0) throw new ControlError("group-budget-unavailable", budgetShortfallDetail(shortfall), { shortfall });
        proposal.groupLimit = limit;
        setReserve(proposal, residual(limit, group.used, group.reserved));
        // §3.2: the status the block is lifted to is set by rule (overGrantBlock.ts), not restored from memory.
        if (overGrantBlocked) group.status = unblockedStatus(this.store, id, prerequisiteDone);
        saveWebAuthority(this.store, group, proposal);
        // Tester follow-up G spec §2.1: a top-up continues every task that waits at the group cap (with its stopped run's
        // work); a running one's ceiling is raised by the driver's next pass (liveCeilingRaise.ts).
        if (toppedUp && expectationModelApplies(group)) continueGroupCapStops(this.store, id);
        return success(context, { kind: "limit-set", limit });
      },
    }).body);
  }
  /**
   * Labels and progress spec §3.1 (§8 R6-R8, R16; human ruling L-2): replace or clear a task's operator label layer.
   * Any group state, no proposal change, no re-confirmation: labels are not budget authority. Checked in the spec's
   * order -- the work item, the labels version, the labels themselves, then no-op -- and the vocabulary here, not in the
   * payload schema, so a refusal is ledgered and names the label (R8).
   */
  /**
   * Tester follow-up G Part 5: queue a note for a task's agent, then (after the commit) mirror the queue into its running
   * run's live-notes.json. A crash between the two is repaired by the driver's settleLiveNotes pass.
   */
  addLiveNote(command: AddLiveNoteCommand): WebCommandResult {
    const result = this.mutate(() => applyWebCommand(this.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: (context) => applyAddLiveNote(this.store, command, context),
    }).body);
    if ("schema" in result) writeRunLiveNotes(this.store, command.target.groupId, command.target.taskId);
    return result;
  }
  setTaskLabels(command: SetTaskLabelsCommand): WebCommandResult {
    return this.mutate(() => applyWebCommand(this.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: context => {
        const id = groupId(command), taskId = command.target.taskId;
        // N1 spec §4.1 (survey S14): a clarifying group has no work items to label.
        refuseClarifying(this.store, id);
        readWebGroup(this.store, id);
        const row = this.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(id, taskId);
        const work = row ? JSON.parse(String(row.body)) as Record<string, unknown> : null;
        if (!work || work.kind !== "task") throw new ControlError("work-not-found");
        const state = readTaskLabelState(work);
        if (command.payload.baseLabelsVersion !== state.version) throw new ControlError("labels-version-conflict");
        let next: string[] | null = null;
        if (command.payload.labels === null) {
          if (state.override === null) throw new ControlError("no-op-command");
        } else {
          const checked = normalizeInputLabels(command.payload.labels);
          if (!checked.ok) throw new ControlError("labels-invalid", checked.detail);
          const planTask = readArchivedPlan(this.store, id).plan.tasks.find(task => task.taskId === taskId);
          if (same(checked.labels, effectiveTaskLabels(state, planTask?.labels).labels)) throw new ControlError("no-op-command");
          next = checked.labels;
        }
        if (state.version === Number.MAX_SAFE_INTEGER) throw new ControlError("numeric-overflow");
        work.labelsOverride = next; work.labelsVersion = state.version + 1;
        this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, taskId);
        return success(context, { kind: "task-labels-set", taskId, labelsVersion: state.version + 1 });
      },
    }).body);
  }
  /**
   * Loop plans spec §5.2 (C5, C6): change a not-yet-started loop task's plan, inputs and work budget, before or after
   * confirmation. The archived plan is never rewritten: the new contract lives in a hashed amendment record that
   * effectivePlanTask verifies (taskAmendments.ts). The budget's delta comes out of, or goes back to, the group's
   * reserve; the group limit, `used` and `sessions` never move. Any failure rolls the whole transaction back.
   */
  async setTaskLoop(command: SetTaskLoopCommand): Promise<WebCommandResult> {
    const release = this.deps.admissionGate?.enter();
    try {
      const replay = preflightWebCommand<WebCommandResult>(this.store, command); if (replay) return replay.body;
      // Syncskill integration spec §10.5: the lookup runs before the transaction, as confirm's does (decided synchronously
      // here, before the first await).
      const skillLookup = await lookupProfile(profileToLookUp(this.store, groupId(command), command.target.taskId, command.payload.skills), this.deps.syncskill ?? UNCONFIGURED_SYNCSKILL,
        this.deps.port, confirmedWithSkills(this.store, groupId(command), command.payload.skills));
      return applyWebCommand<WebCommandResult>(this.store, {
        rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
        apply: context => {
          const id = groupId(command), taskId = command.target.taskId, payload = command.payload;
          const group = readWebGroup(this.store, id), proposal = readBudgetProposal(this.store, id), plan = readArchivedPlan(this.store, id);
          // Step 1. assertKnownConservation first (recovery-blocked before any state refusal, ruling P3). Start guard spec
          // (2026-10-15) §3.3: a running, reviewing or paused group takes a change to a task that has not started; a handoff
          // or shutdown stop, a stopped flag with no intent, done and blocked do not.
          assertKnownConservation(this.store, group, proposal);
          const stopIntent = readStopIntent(this.store, id);
          const editable = ["draft", "ready", "running", "review"].includes(group.status)
            && ((!group.stopped && stopIntent === null) || stopIntent?.mode === "pause");
          if (!editable) throw new ControlError("group-state-invalid");
          const body = workBodyOf(this.store, id, taskId);
          const work = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null;
          const archived = plan.plan.tasks.find(task => task.taskId === taskId);
          if (!work || work.kind !== "task" || !archived) throw new ControlError("work-not-found");
          // Step 2: any runs row counts -- a finished run returns its task to ready. Decided inside this transaction, so
          // this command and the driver's claim (webDispatch.ts nextClaimableTask, createStartingRun) cannot both win.
          if ((work.status !== "draft" && work.status !== "ready")
            || this.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=?").get(id, taskId)) throw new ControlError("task-already-started");
          // Step 3. The in-flight predicate is scheduleStart's (webDispatch.ts), Drafter finding F8.
          for (const estimate of this.store.db.prepare("SELECT state FROM estimates WHERE group_id=?").all(id)) {
            if (["running", "start-unknown"].includes(String(estimate.state))) throw new ControlError("estimate-in-flight");
          }
          const loopVersion = typeof work.loopVersion === "number" ? work.loopVersion : 0;
          if (payload.baseLoopVersion !== loopVersion) throw new ControlError("task-loop-version-conflict");
          if (archived.loop === undefined) throw new ControlError("task-has-no-loop-plan");
          // Step 4. repoPath is the current contract's own (Drafter finding F9).
          const current = effectivePlanTask(this.store, id, archived, work);
          const repoPath = taskContractSchema.parse(JSON.parse(current.originalContractCanonicalJson)).context.repoPath;
          // W7 ruling: the task's own plan with its own inputs keeps the recipe's plan version, so a budget-only change (or an
          // estimate's suggestion) never silently re-expands an older version's task at the current one; a change of plan
          // or inputs expands at the current version. The kept recipe keeps its chosenBy too (final review C1): the plan is
          // still the one the labels chose, and rewriting it would change the effective plan and make every estimate stale.
          // Syncskill integration spec §10.4: skills are left out of `kept` (a skills-only change keeps a v1 recipe at v1);
          // the kept recipe takes the payload's skills, and a payload without them removes them.
          const kept = current.loop !== undefined && current.loop.planId === payload.plan
            && canonicalBytes(current.loop.inputs).equals(canonicalBytes(payload.inputs));
          const skills = payload.skills === undefined ? undefined : normalizeLoopSkills(payload.skills);
          if (skills === "skills-shape") throw new ControlError("loop-plan-invalid", skills);
          const expanded: LoopTaskExpansion = kept ? keptExpansion(taskId, repoPath, current.loop!, payload.inputs, skills)
            : expandLoopPlan(taskId, repoPath, payload.plan, payload.inputs, "explicit", skills);
          if (!expanded.ok) throw new ControlError("loop-plan-invalid", expanded.reason);
          const allocation = proposal.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "work");
          const handoff = proposal.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "handoff");
          if (!allocation || !handoff) throw new ControlError("recovery-blocked");
          const before = allocation.amount;
          // Tester #307 (follow-up J), G spec §2.2 / §10.3: in an expectation-model group whose task tokens are optional --
          // the groups whose claim nulls the run's token grant and bounds it by a live ceiling (webDispatch.ts) -- a task's
          // work tokens are its expectation, kept on the work item as its token intent (proposal-edit's rule), and the
          // allocation's tokens stay as they are. set-loop has no hard switch, so the intent is soft. In a finite-legacy group
          // the allocation is still the run's grant, so it moves as before. A payload whose tokens equal the allocation's
          // leaves the intent alone: the plan card sends the allocation's amount with every change of plan or inputs.
          const expectationGroup = expectationModelApplies(group) && hasTokenPolicy(this.store, id);
          const tokenSource = payload.workProvenance?.tokens;
          const intent = !expectationGroup || payload.work.tokens === before.tokens ? undefined
            : writeTokenIntent(payload.work.tokens, false, tokenSource === undefined ? { provenance: "human", estimateId: null } : { provenance: "model", estimateId: tokenSource.estimateId });
          const intentUnchanged = intent === undefined || canonicalBytes(work.tokenIntent ?? null).equals(canonicalBytes(intent));
          // R10: sessions is not in the payload; it is carried over unchanged.
          const next: BudgetAmount = { ...before, tokens: expectationGroup ? before.tokens : payload.work.tokens, activeMs: payload.work.activeMs, attempts: payload.work.attempts };
          if(next.tokens===null&&!hasTokenPolicy(this.store,id)){
            enableOptionalTokenPolicy(this.store,id);
            const draftTokens=sumAmounts(proposal.allocations.filter(a=>a.ownerKind==="task").map(a=>amountSchema.parse(a.amount))).tokens;
            group.ledger.committedRemaining.tokens-=draftTokens;group.reserved={...group.ledger.committedRemaining};
          }
          // A plan-version bump with identical bytes is a no-op too; the recipe then keeps its version.
          // Spec §10.4: a skills-only change is not a no-op.
          const skillsUnchanged = canonicalBytes(current.loop?.skills ?? null).equals(canonicalBytes(expanded.recipe.skills ?? null));
          if (expanded.canonicalJson === current.originalContractCanonicalJson && same(next, before) && skillsUnchanged && intentUnchanged) throw new ControlError("no-op-command");
          // W5: a dimension taken from an estimate is its suggestion for this task's work allocation (proposal-edit's rule).
          const modelDimensions = Object.entries(payload.workProvenance ?? {}).flatMap(([d, source]) => source ? [{ dimension: d as "tokens" | "activeMs" | "attempts", estimateId: source.estimateId }] : []);
          refuseAdvisoryTaskWork(proposal.groupLimit, modelDimensions.map(({ dimension }) => dimension));
          for (const { dimension, estimateId } of modelDimensions) {
            verifyModelField(this.store, id, proposal, { scope: "task", taskId, allocation: "work", dimension }, dimension === "tokens" ? payload.work.tokens : next[dimension], estimateId);
          }
          // Step 6's refusal, before anything is written: the reserve may not go negative in any dimension.
          for (const d of dimensions) {
            if(d==="tokens"&&hasTokenPolicy(this.store,id))continue;
            const shortfall = next[d]! - before[d]! - proposal.explicitUnallocatedReserve[d]!;
            if (shortfall > 0) throw new ControlError("group-reserve-insufficient", `${d}:${shortfall}`);
          }
          if (loopVersion === Number.MAX_SAFE_INTEGER) throw new ControlError("numeric-overflow");
          // Syncskill integration spec §10.5: a lookup failure (or syncskill unset when a lookup was needed) refuses the change,
          // decided here after every existing check, as at confirm.
          if ("failure" in skillLookup) throw skillLookup.failure;
          // Final review N1: a confirmed task's changed declaration, names included, needs syncskill at run start, so it is
          // refused unset as confirm refuses it (lookupSkillProfiles). Removing skills or keeping them unchanged needs none.
          if (proposal.state !== "editable" && !skillsUnchanged && expanded.recipe.skills !== undefined
            && (this.deps.syncskill?.bin ?? null) === null) throw new ControlError("syncskill-unconfigured");
          // Human ruling 2026-10-03 (session 9d95e6c8): skills on a confirmed task need its frozen agent to be claude.
          if (proposal.state !== "editable" && expanded.recipe.skills !== undefined) {
            const agent = agentSelectionSchema.safeParse(work.agent);
            if (!agent.success) throw new ControlError("recovery-blocked", `work-item-agent-invalid:${taskId}`);
            assertSkillsAgent(skillLookup.kinds, taskId, agent.data.agent);
          }
          // Off-plan writes plan Task 3 fix round 1 (ruling): a confirmed task keeps the siblings frozen at confirm, so a change
          // whose own write set meets their claims would forbid its own targets. Refused before anything is written; a path no
          // sibling claims is allowed and is not added to the siblings' frozen denylists (recorded limit).
          if (proposal.state !== "editable") {
            const frozen = executionSnapshotSchema.parse(JSON.parse(readCanonicalRecord(this.store, proposal.executionSnapshotHash!)));
            const denied = ownWritesDenied(taskContractSchema.parse(JSON.parse(expanded.canonicalJson)), offPlanEntryOf(frozen, taskId));
            if (denied.length > 0) throw new ControlError("off-plan-claims-overlap", denied.join(","));
          }
          // Step 5.
          const amendmentHash = writeTaskAmendment(this.store, id, {
            schema: TASK_AMENDMENT_SCHEMA, groupId: id, taskId, loopVersion: loopVersion + 1, previousContractHash: current.originalContractHash,
            recipe: expanded.recipe, originalContractHash: expanded.hash, originalContractCanonicalJson: expanded.canonicalJson,
          });
          writeCanonicalRecord(this.store, id, expanded.hash, expanded.canonicalJson);
          // Drafter finding F10: the projection compares both contract hashes; the claim copies derivedContractHash and grant.
          Object.assign(work, { amendmentHash, loopVersion: loopVersion + 1, originalContractHash: expanded.hash, contract: { contentAddressedHash: expanded.hash } });
          // H12 (human, 2026-10-01): once a change writes a contract other than the task's previous one, the card keeps
          // saying "changed", even after a later change back to the imported contract. Never cleared; a budget-only change
          // (same contract bytes) does not set it.
          if (expanded.canonicalJson !== current.originalContractCanonicalJson) work.planChanged = true;
          if (intent !== undefined) { if (intent === null) delete work.tokenIntent; else work.tokenIntent = intent; }
          // Step 6.
          for (const d of dimensions) if (next[d] !== before[d]) allocation.fieldProvenance[d] = { provenance: "human", estimateId: null };
          for (const { dimension, estimateId } of modelDimensions) if (!(expectationGroup && dimension === "tokens")) allocation.fieldProvenance[dimension] = { provenance: "model", estimateId };
          allocation.amount = next;
          if (proposal.state === "editable") {
            // Step 7, draft: the proposal version advances, as every proposal change does, so a stale confirm is refused.
            this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, taskId);
            reopenProposal(this.store, id, group, proposal, resetDraftReserve(this.store, id, group, proposal));
          } else {
            // Step 7, confirmed: proposalVersion is inside every derived record and checked at A2 and in the projection,
            // so it does not move; only this task's contract is re-derived, at the same derivationVersion.
            for (const d of dimensions) if(d!=="tokens"||!hasTokenPolicy(this.store,id))group.ledger.committedRemaining[d] += next[d]! - before[d]!;
            setReserve(proposal, residual(proposal.groupLimit, group.used, group.ledger.committedRemaining));
            // Off-plan writes spec W2: the changed task keeps the siblings frozen at confirm (its entry is copied as it is below).
            const frozen = executionSnapshotSchema.parse(JSON.parse(readCanonicalRecord(this.store, proposal.executionSnapshotHash!)));
            const derived = deriveContract({ taskId, originalContractHash: expanded.hash, originalContractCanonicalJson: expanded.canonicalJson, work: next, handoff: amountSchema.parse(handoff.amount) }, proposal.proposalVersion, offPlanEntryOf(frozen, taskId));
            writeCanonicalRecord(this.store, id, derived.derivedContractHash, derived.canonicalJson);
            work.derivedContractHash = derived.derivedContractHash;
            work.grant = { ...(work.grant as Record<string, unknown>), work: next };
            this.store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), id, taskId);
            // Step 7: copy the confirmed snapshot, replacing only this task's derived contract and its two allocations,
            // and point the proposal (and, through saveWebAuthority, the group's mirror) at it. Old snapshots are kept.
            const bare = ({ state: _state, ...rest }: BudgetProposalRecord["allocations"][number]) => rest;
            // Spec §10.5, H3: an unchanged declaration keeps its frozen entry as it is (readConfirmedTaskExecution below checks
            // it agrees); a changed one is frozen as confirm freezes it -- names as declared, a profile as syncskill answered it.
            const recipeSkills = expanded.recipe.skills;
            const frozenEntry = frozen.skills?.find(entry => entry.taskId === taskId);
            const profileNames = recipeSkills !== undefined && "profile" in recipeSkills ? skillLookup.members.get(recipeSkills.profile) : undefined;
            // Read as a draft before the transaction, so nothing was looked up, and confirmed since: the state moved under it.
            if (!skillsUnchanged && recipeSkills !== undefined && "profile" in recipeSkills && profileNames === undefined) throw new ControlError("proposal-version-conflict");
            const frozenSkills = skillsUnchanged ? (frozenEntry === undefined ? null : { profile: frozenEntry.profile, names: [...frozenEntry.names] })
              : recipeSkills === undefined ? null
              : "names" in recipeSkills ? { profile: null, names: [...recipeSkills.names] } : { profile: recipeSkills.profile, names: profileNames! };
            const rebuilt = replaceTaskInSnapshot(frozen, taskId, derived.derivedContractHash, { work: bare(allocation), handoff: bare(handoff) }, frozenSkills);
            writeCanonicalRecord(this.store, id, rebuilt.snapshotHash, rebuilt.canonicalJson);
            proposal.executionSnapshotHash = rebuilt.snapshotHash;
            saveWebAuthority(this.store, group, proposal);
            // Step 8: the changed task passes A2 before this commits.
            readConfirmedTaskExecution(this.store, id, taskId);
          }
          // Step 8: the ledger still conserves.
          assertKnownConservation(this.store, readWebGroup(this.store, id), readBudgetProposal(this.store, id));
          // W5/W6: the estimate still describes the contract as this command leaves it (a change in the same command makes it stale).
          for (const { estimateId } of modelDimensions) refuseStaleEstimate(this.store, id, estimateId);
          return success(context, { kind: "task-loop-set", taskId, loopVersion: loopVersion + 1, proposalVersion: proposal.proposalVersion });
        },
      }).body;
    } finally { release?.(); }
  }
}

function keptExpansion(taskId: string, repoPath: string, current: LoopRecipe, inputs: LoopRecipe["inputs"], skills: LoopSkills | undefined): LoopTaskExpansion {
  // An explicit `undefined` would make canonical JSON throw, so absent skills are an omitted key.
  const { skills: _previous, ...rest } = current;
  const recipe: LoopRecipe = { ...rest, inputs: structuredClone(inputs), ...(skills === undefined ? {} : { skills }) };
  const expanded = expandRecipe(taskId, repoPath, recipe);
  return expanded.ok ? { ...expanded, recipe } : expanded;
}
