// #644 round eight (spec 2026-12-09-spine-remainder-design.md §2): a wire type the server already declares is
// re-exported here, type-only, never copied. The browser bundle cannot change (types are erased); the import gate allows
// a web/src type edge into src/** only from this file, and caps how many src files the Web program reaches
// (scripts/check-web-type-graph.mjs). What is still declared below is the remainder (R8-3..R8-5).
import type { CheckKindV1, CheckLastStateV1, CheckLockV1, CheckSourceV1, ChecksReadV1, CheckStateV1 } from "../../src/control/checks/settings.js";
export type { CheckKindV1, CheckLastStateV1, CheckLockV1, CheckSourceV1, ChecksReadV1, CheckStateV1 };
import type { IdeaShapeFinding } from "../../src/control/ideaCodeShapes.js";
export type { IdeaShapeFinding };
import type { RecoveryOf } from "../../src/control/savedResultProtocol.js";
export type { RecoveryOf };
import type { CheckRetry } from "../../src/control/taskResultProtocol.js";
export type { CheckRetry };
import type { BudgetAmount } from "../../src/control/tokenPolicy.js";
export type { BudgetAmount };
import type { Amount, WebWorkKind as WorkKind } from "../../src/control/types.js";
export type { Amount, WorkKind };
import type {
  AcceptanceEvidenceV1, AcceptanceFailureIdentityV1, AcceptanceIdentityComparisonV1, AcceptanceTestChangesV1,
  ActivityEntryV1, AgentInstallationV1, AgentModelsViewV1, AgentPreferencesViewV1, AgentSelectionPreviewV1,
  AgentSelectionV1, AgentSlotV1, AgentsViewV1, AgentVersionRefreshV1, AllocationViewV1 as ServerAllocationViewV1, AllowanceRequestKindV1,
  AllowRequestV1, AmountDimensionV1, AmountProvenanceV1, CapabilityViewV1, CapStatusV1,
  CheckpointViewV1, CheckRunCommandV1, ClearSpendCapPayloadV1, CommandEnvelopeV1, CommandErrorV1, CommandLookupV1,
  CommandSuccessV1, CommandTargetV1, ConfirmPayload as ConfirmPayloadV1, ContextWindowV1, ContinuationSelectionV1,
  ContinueTaskPayload as ContinueTaskPayloadV1, ControlConfigV1, ControlSummaryV1, CorrectionClosePayloadV1,
  CorrectionDebugOpenPayloadV1, CriterionAmendmentV1, DebugClosingV1, DebugInputPieceV1, DecisionFlagV1,
  DecisionImportanceV1, DecisionWhereV1, DraftViewV1,
  EvidenceManifestV1, FieldProvenanceV1, FrozenSlotV1, GroupAcceptanceV1, GroupAgentOverridesV1,
  GroupAllowanceV1, GroupCriteriaReviewV1, GroupDecisionsViewV1, GroupEscalationV1, GroupIntegrationViewV1,
  GroupMultiDirV1, GroupOrchestrationV1, GroupPlacementV1, GroupResultsV1, GroupSummaryV1, GroupSystemDebugV1,
  GroupViewV1 as ServerGroupViewV1, HandoffFileStateV1, HandoffRequestViewV1, HandoffStopPayload as HandoffStopPayloadV1,
  ImportPlanPayload as ImportPlanPayloadV1, IntegrationSchemeV1, IntermittentCheckV1, KnownRedAtBaseV1,
  LandingWatchV1, LiveNoteViewV1, LoopInputsV1, LoopPlanIdV1, LoopPlanViewV1, LoopSkillsV1, NoChangeCompletionV1,
  OperatorPreferencesV1, OrchestrationViewV1, OverviewDestinationV1, OverviewIssueV1, OverviewStepV1, OverviewV1,
  PanelPartialSelectionV1, PartialSelectionV1, PostMergeCheckV1,
  PreexistingFailureAnswer as PreexistingFailureAnswerV1, PreexistingFailureV1, ProfileBindingV1,
  ProposalEditPayload as ProposalEditPayloadV1, ProposalOperationV1,
  ProposalSetAgentPayload as ProposalSetAgentPayloadV1, ProposalTargetV1, ProvenanceSourceV1,
  RecoveryRetryPayload as RecoveryRetryPayloadV1, RecoveryViewV1, RepositoryIntegrationV1, RepositoryWorkspaceV1,
  RequirementAnswerInputV1, RequirementAnswerPayload as RequirementAnswerPayloadV1, RequirementClarityV1,
  RequirementConsensusPayload as RequirementConsensusPayloadV1, RequirementDecisionInputV1,
  RequirementDraftAcceptPayload as RequirementDraftAcceptPayloadV1,
  RequirementDraftFeedbackPayload as RequirementDraftFeedbackPayloadV1,
  RequirementOpenPayload as RequirementOpenPayloadV1, RequirementReviewV1, RequirementScopeV1, RequirementSummaryV1,
  RequirementViewV1, ResultAttemptV1, ResultExplanationContentV1, ResultExplanationV1, ResultOutputMetadataV1,
  ResultOutputStatusV1, ResultOutputV1, ResultVerificationV1,
  ResumeFromHandoffPayload as ResumeFromHandoffPayloadV1, RetryTaskPayload as RetryTaskPayloadV1, RunActivityV1,
  RunResultsV1, RunSkillLockV1, RunViewV1, SelectionProvenanceV1, SessionCleanupEntryV1,
  SetAgentPreferencesPayload as SetAgentPreferencesPayloadV1, SetGroupIntegrationPayloadV1,
  SetLimitPayload as SetLimitPayloadV1, SetSpendCapPayloadV1, SetTaskLabelsPayload as SetTaskLabelsPayloadV1,
  SettleAcknowledgeV1, SettleUnknownUsagePayloadV1, SetUsageCalendarPayloadV1, SlotOutcomeV1, SpendCapBlockV1,
  SpendPeriodV1, SuiteCountBaselineV1, TaskHandoffContentV1, TaskHandoffViewV1, UsageModelEntryV1, UsageViewV1,
  WorkItemProgressV1, WorkItemViewV1,
} from "../../src/control/webProtocol.js";
export type {
  AcceptanceEvidenceV1, AcceptanceFailureIdentityV1, AcceptanceIdentityComparisonV1, AcceptanceTestChangesV1,
  ActivityEntryV1, AgentInstallationV1, AgentModelsViewV1, AgentPreferencesViewV1, AgentSelectionPreviewV1,
  AgentSelectionV1, AgentSlotV1, AgentsViewV1, AgentVersionRefreshV1, AllowanceRequestKindV1,
  AllowRequestV1, AmountDimensionV1, AmountProvenanceV1, CapabilityViewV1, CapStatusV1,
  CheckpointViewV1, CheckRunCommandV1, ClearSpendCapPayloadV1, CommandEnvelopeV1, CommandErrorV1, CommandLookupV1,
  CommandSuccessV1, CommandTargetV1, ConfirmPayloadV1, ContextWindowV1, ContinuationSelectionV1,
  ContinueTaskPayloadV1, ControlConfigV1, ControlSummaryV1, CorrectionClosePayloadV1, CorrectionDebugOpenPayloadV1,
  CriterionAmendmentV1, DebugClosingV1, DebugInputPieceV1, DecisionFlagV1, DecisionImportanceV1, DecisionWhereV1,
  DraftViewV1, EvidenceManifestV1, FieldProvenanceV1,
  FrozenSlotV1, GroupAcceptanceV1, GroupAgentOverridesV1, GroupAllowanceV1, GroupCriteriaReviewV1,
  GroupDecisionsViewV1, GroupEscalationV1, GroupIntegrationViewV1, GroupMultiDirV1, GroupOrchestrationV1,
  GroupPlacementV1, GroupResultsV1, GroupSummaryV1, GroupSystemDebugV1, HandoffFileStateV1,
  HandoffRequestViewV1, HandoffStopPayloadV1, ImportPlanPayloadV1, IntegrationSchemeV1, IntermittentCheckV1,
  KnownRedAtBaseV1, LandingWatchV1, LiveNoteViewV1, LoopInputsV1, LoopPlanIdV1, LoopPlanViewV1, LoopSkillsV1,
  NoChangeCompletionV1, OperatorPreferencesV1, OrchestrationViewV1, OverviewDestinationV1, OverviewIssueV1,
  OverviewStepV1, OverviewV1, PanelPartialSelectionV1, PartialSelectionV1, PostMergeCheckV1,
  PreexistingFailureAnswerV1, PreexistingFailureV1, ProfileBindingV1, ProposalEditPayloadV1, ProposalOperationV1,
  ProposalSetAgentPayloadV1, ProposalTargetV1, ProvenanceSourceV1, RecoveryRetryPayloadV1, RecoveryViewV1,
  RepositoryIntegrationV1, RepositoryWorkspaceV1, RequirementAnswerInputV1, RequirementAnswerPayloadV1,
  RequirementClarityV1, RequirementConsensusPayloadV1, RequirementDecisionInputV1, RequirementDraftAcceptPayloadV1,
  RequirementDraftFeedbackPayloadV1, RequirementOpenPayloadV1, RequirementReviewV1, RequirementScopeV1,
  RequirementSummaryV1, RequirementViewV1, ResultAttemptV1, ResultExplanationContentV1, ResultExplanationV1,
  ResultOutputMetadataV1, ResultOutputStatusV1, ResultOutputV1, ResultVerificationV1,
  ResumeFromHandoffPayloadV1, RetryTaskPayloadV1, RunActivityV1, RunResultsV1, RunSkillLockV1, RunViewV1,
  SelectionProvenanceV1, SessionCleanupEntryV1, SetAgentPreferencesPayloadV1, SetGroupIntegrationPayloadV1, SetLimitPayloadV1,
  SetSpendCapPayloadV1, SetTaskLabelsPayloadV1, SettleAcknowledgeV1, SettleUnknownUsagePayloadV1,
  SetUsageCalendarPayloadV1, SlotOutcomeV1, SpendCapBlockV1, SpendPeriodV1, SuiteCountBaselineV1,
  TaskHandoffContentV1, TaskHandoffViewV1, UsageModelEntryV1, UsageViewV1, WorkItemProgressV1, WorkItemViewV1,
};
/*
 * DEPRECATED SHIM, removed by the Web half of the estimate retirement (plan 2026-12-21-retire-estimate-history-forecast
 * Phase 2 item 5, "2b"): the server no longer has an estimate step (spec D1), so it sends no `estimates`, no
 * `estimateHistory`, no `estimatorInstruction` and no `estimate` allocation, and serves no `estimate` command. The Web's
 * estimate UI still names these shapes; they are declared here until 2b deletes that UI. `estimates` is filled with an
 * empty list where the group view is fetched (controlApi.ts fetchControlGroup), so that UI renders nothing.
 */
/** @deprecated see the shim note above. */
export type BudgetEstimateV1 = {
  schema: "budget-estimate-v1"; planHash: string; goalReviewReserve: Amount; groupRationale: string;
  tasks: Array<{ taskId: string; complexity: "S" | "M" | "L" | "XL"; confidence: "low" | "medium" | "high"; work: Amount; handoff: Amount; rationale: string; assumptions: string[] }>;
};
/** @deprecated see the shim note above. */
export type EstimateViewV1 = {
  estimateId: string; estimateVersion: number;
  state: "queued" | "running" | "start-unknown" | "ready" | "failed" | "interrupted" | "blocked-capability" | "input-too-large" | "withdrawn";
  profile: ProfileBindingV1 | null; mode: "strict" | "soft"; requestHash: string | null; outputHash: string | null; output: BudgetEstimateV1 | null;
  reasonCode: string | null; compatibilityReasonCodes?: string[]; proposalVersion?: number; repairs?: string[];
  origin?: { kind: "auto-retry"; of: string; problems: string[] }; retriedAs?: string; retrySkipped?: string; stale?: boolean;
};
/** @deprecated see the shim note above. */
export type EstimatePayloadV1 = { proposalVersion: number; estimatorProfileId: string; estimatorProfileHash: string; estimateMode: "strict" | "soft" };
/** @deprecated see the shim note above. */
export type EstimateHistoryV1 = { medianTokens: number | null; sampleCount: number; minimumSample: number; tasks: Array<{ taskId: string; estimateTokens: number | null; ratio: number | null }> };
/** @deprecated `estimate` is the shim's (see above); the server's allocations are task, goal-review and reserve only. */
export type AllocationViewV1 = Omit<ServerAllocationViewV1, "ownerKind"> & { ownerKind: ServerAllocationViewV1["ownerKind"] | "estimate" };
/** The server's group view, with the shim's deprecated estimate fields (see above), always absent from a server answer. */
export type GroupViewV1 = Omit<ServerGroupViewV1, "allocations"> & {
  allocations: AllocationViewV1[];
  /** @deprecated always [] (controlApi.ts fetchControlGroup) */ estimates: EstimateViewV1[];
  /** @deprecated */ estimateHistory?: EstimateHistoryV1;
  /** @deprecated */ estimatorInstruction?: { used: number; newest: number };
};

import type { OperatorNote as OperatorNoteV1 } from "../../src/control/schema.js";
export type { OperatorNoteV1 };
import type {
  ClarifyResult as ClarifyResultV1, MultiSplitTaskV1, MultiSplitWriteV1, CallRecord as RequirementCallRecordV1,
  Classification as RequirementClassificationV1, RequirementConflictV1, RoundBody as RoundBodyV1, SplitTaskV1,
} from "../../src/control/requirementSchemas.js";
export type {
  ClarifyResultV1, MultiSplitTaskV1, MultiSplitWriteV1, RequirementCallRecordV1, RequirementClassificationV1,
  RequirementConflictV1, RoundBodyV1, SplitTaskV1,
};
import type { UnmeteredChargeV1, UsageSettlement as UsageSettlementV1 } from "../../src/control/usageSettlementSchema.js";
export type { UnmeteredChargeV1, UsageSettlementV1 };
import type { ScheduledCheck as ScheduledCheckV1 } from "../../src/control/checks/settingsSchema.js";
export type { ScheduledCheckV1 };
import type { Condition as CheckConditionV1, Trigger as CheckTriggerV1 } from "../../src/control/checks/trigger.js";
export type { CheckConditionV1, CheckTriggerV1 };
import type {
  AgentObservation as AgentInstallationObservationV1, AgentPreview as AgentInstallationPreviewV1,
  AgentInstallationStateV1,
} from "../../src/control/agentInstallationProtocol.js";
export type { AgentInstallationObservationV1, AgentInstallationPreviewV1, AgentInstallationStateV1 };
import type {
  FlowEffectClass as FlowEffectClassV1, FlowLevelSetting as FlowLevelSettingV1, FlowLevel as FlowLevelV1,
  FlowLockablePath as FlowLockablePathV1, FlowLockablePath as FlowLockV1, GlobalFlowsLayer as FlowsLayerV1,
} from "../../src/flow/settingsSchema.js";
export type { FlowEffectClassV1, FlowLevelSettingV1, FlowLevelV1, FlowLockablePathV1, FlowLockV1, FlowsLayerV1 };
import type {
  ResolvedLevel as FlowResolvedLevelV1, FlowSettingsRead as FlowSettingsReadV1, Sourced as FlowSourcedV1,
} from "../../src/flow/settings.js";
export type { FlowResolvedLevelV1, FlowSettingsReadV1, FlowSourcedV1 };
import type { ToolRuleStatus as FlowToolRuleStatusV1, ToolRulesReport as FlowToolRulesReportV1 } from "../../src/control/toolRules.js";
export type { FlowToolRuleStatusV1, FlowToolRulesReportV1 };
import type { SuiteCountEvidenceView as SuiteCountEvidenceViewV1 } from "../../src/control/suiteCountEvidenceProtocol.js";
export type { SuiteCountEvidenceViewV1 };
import type { LibraryOrigin as LibraryOriginV1 } from "../../src/control/planLibrary/store.js";
export type { LibraryOriginV1 };
import type {
  PlanLibraryEntry as PlanLibraryEntryV1, PlanLibraryEntryView as PlanLibraryEntryViewV1,
  PlanLibraryListView as PlanLibraryListViewV1, PlanLibraryVersion as PlanLibraryVersionV1,
} from "../../src/control/planLibrary/views.js";
export type { PlanLibraryEntryV1, PlanLibraryEntryViewV1, PlanLibraryListViewV1, PlanLibraryVersionV1 };
import type { FieldHead as TranscriptFieldV1 } from "../../src/agentTranscript/redact.js";
export type { TranscriptFieldV1 };
import type { ServedEvent as TranscriptEventV1 } from "../../src/agentTranscript/events.js";
export type { TranscriptEventV1 };

/** Debug task plan Task 10: one item of GET /api/control/corrections (src/control/correctionState.ts CorrectionListItemV1). */
// R8-3 residue: correctionState.ts reaches 206 more src files; a leaf would need CorrectionClosedState moved and
// ClosingRecord re-homed (debugChecks.ts reaches 57 more). CorrectionListV1 wraps it (the route builds the object inline).
export type CorrectionListItemV1 = {
  correction: {
    id: string; projectKey: string; decisionId?: string; runId?: string; pendingId?: string;
    kind: "wrong" | "not_my_taste" | "stale"; chose_instead?: string; because: string; at: string; by: string;
  };
  repoId: string | null;
  debugGroups: Array<{ groupId: string; ordinal: number; live: boolean; state: string }>;
  closed: { state: "open" } | { state: "closed"; ref: string; via: "debug-group" | "by-hand" };
  closing: DebugClosingV1 | null;
  withdrawn: { by: string; at: string } | null;
};
export type CorrectionListV1 = { schema: "orca-correction-list-v1"; corrections: CorrectionListItemV1[] };

// R8-3 residue: TerminalCountV1, OpenGroupsV1 and GroupHistoryV1 -- their home terminalCounts.ts reaches 43 more src
// files (spec §11), and the open-groups and history answers are built inline in controlApi.ts / controlHistory.ts.
/** #646e spec §3: one bucket of terminal groups, keyed by the stored body (§7.1); unreadable ones are counted too. */
export type TerminalCountV1 = { repoId: string | null; kind: "archived" | "closed"; requirement: boolean; n: number };

/**
 * Open-deltas spec §3 (src/panel/controlApi.ts `/api/control/open-groups`): the open groups, as a reset or as a delta to
 * the `since` cursor. `terminalCounts` is absent only on an unchanged tick, where it means "as at your cursor".
 */
export type OpenGroupsV1 = Omit<ControlSummaryV1, "schema"> & {
  schema: "orca-control-open-groups-v1";
  removedGroupIds: string[];
  /** #670 orphan GC: groups deleted since the cursor (absent when none); they leave every map. */
  deletedGroupIds?: string[];
  generation: number;
  since: { changeSeq: number; generation: number | null } | null;
  terminalCounts?: TerminalCountV1[];
};

/** #644 §9.6 (src/panel/controlHistory.ts): one page of terminal groups; walked by `nextCursor`, restarted on a reset. */
export type GroupHistoryV1 = {
  schema: "orca-control-group-history-v1";
  epoch: string;
  changeSeq: number;
  resetRequired: boolean;
  groups: GroupSummaryV1[];
  unreadable: Array<{ groupId: string; reason: string; requirement: boolean | null }>;
  nextCursor: string | null;
};
/** Task 4 review I-1: the confirm step's read -- at the base when one is known, else a prediction at the target's current HEAD. */
// R8-3 residue: GET .../confirm-known-red sends knownRedAtBase.ts confirmKnownRed's plain object (no schema); that module reaches 83 more src files.
export type ConfirmKnownRedV1 = { schema: "orca-confirm-known-red-v1"; knownRedAtBase?: KnownRedAtBaseV1[]; atHead?: { head: string; known: KnownRedAtBaseV1[] } };
/** Issue-fixes spec §5.2: one row of Orca's activity record. */
// Tester follow-up E §2: the activity reader accepts exactly these kinds -- the server's ACTIVITY_KINDS (src/shared, #644 R8-5).
import { ACTIVITY_KINDS as WEB_ACTIVITY_KINDS } from "../../src/shared/valueLists.js";
export { WEB_ACTIVITY_KINDS };
export type ActivityKindV1 = (typeof WEB_ACTIVITY_KINDS)[number];
/** Tester follow-up K: apply one of the draft's hints; the server re-validates the edited split as the next draft. */
// R8-3 residue: requirementDraftEditPayloadSchema also accepts narrow-target-path and drop-target-path, which the Web never sends.
export type RequirementDraftEditPayloadV1 = { draftNo: number; draftHash: string;
  // Tester #384: the edit names the pairs (`--pair`) or asks for all of them; the Web button keeps the old one-shot meaning.
  edit: { kind: "apply-parallel-candidates"; pairs?: Array<{ before: string; after: string }>; all?: true } | { kind: "add-implied-path"; taskId: string; path: string } };
// `overriddenByLock`: the project's own value a global lock ignores (§4.2), present only then.
export type CheckSourcedV1<T> = { value: T; source: CheckSourceV1; lockedBy: "global" | null; overriddenByLock?: T };
/** Spec §6.5, §7: GET /api/control/checks/reviews/:reviewGroupId -- the review's record and its dismissals. */
// R8-3 residue: the route sends the stored record body unparsed plus dismissals (controlApi.ts, checks/settings.ts
// readReviewRecord); its only schema, modelReview/findings.ts findingSchema, reaches 51 more src files.
export type ReviewFindingV1 = {
  id: string; category: "contract-drift" | "duplication" | "uncovered-behaviour"; severity: "major" | "minor"; title: string; explanation: string;
  evidence: Array<{ groupId: string; path: string; line: number; note: string }>; suggestedFix: string;
};
export type ReviewRecordV1 = {
  schema: "orca-model-review-record-v1"; reviewGroupId: string; runId: string; range: { target: string; from: string; to: string }; groups: string[];
  valid: ReviewFindingV1[]; dropped: Array<{ findingId: string; reason: string }>;
  routed: Array<{ findingId: string; severity: string; debugGroupId: string | null; detail: string | null }>;
  dismissals: Array<{ decisionId: string; by: string | null; at: string | null; note: string | null }>;
};
/** One installation's model list as the selection editor shows it: being read, read, or ccloop's code and detail. */
// R8-3 residue: the Web's own UI state around AgentModelsViewV1, not a wire type.
export type ModelListState = { state: "loading" } | { state: "ready"; view: AgentModelsViewV1 } | { state: "unavailable"; code: string; detail: string };

/** Labels and progress spec §2.1: G11's system words -- src/control/labels.ts's list, one copy in src/shared (#644 R8-5). */
import { SYSTEM_LABELS as WEB_SYSTEM_LABELS } from "../../src/shared/valueLists.js";
export { WEB_SYSTEM_LABELS };
import { CUSTOM_LABEL_PREFIX } from "../../src/shared/valueLists.js";
export { CUSTOM_LABEL_PREFIX };

/** Issue-fixes spec §6.1: the server's categories in its table's order (one copy in src/shared, #644 R8-5). */
import { WORK_ITEM_CATEGORIES as WEB_WORK_ITEM_CATEGORIES } from "../../src/shared/valueLists.js";
export { WEB_WORK_ITEM_CATEGORIES };
export type WorkItemCategoryV1 = (typeof WEB_WORK_ITEM_CATEGORIES)[number];
/** Loop plans spec §5.2: change a loop task's plan, inputs and work budget (sessions is carried over). */
// R8-3 residue: setTaskLoopPayloadSchema's skills is loopSkillsSchema, a z.unknown().transform, so its z.input is not its z.infer.
export type SetTaskLoopPayloadV1 = {
  baseLoopVersion: number; plan: string; inputs: LoopInputsV1; work: { tokens: number|null; activeMs: number; attempts: number };
  /** W5: the work dimensions taken from an estimate's suggestion; the server re-checks each against it. */
  workProvenance?: Partial<Record<"tokens" | "activeMs" | "attempts", { provenance: "model"; estimateId: string }>>;
  /** Syncskill integration spec §10.4: the full desired skill set, like inputs -- absent removes the task's skills. */
  skills?: LoopSkillsV1;
};
/**
 * Loop plans spec §2.2, panel i18n spec §3.1: the plans a person can pick, at their current registry version (the
 * picker's words are keyed by version) -- a mirror of src/control/loopPlans.ts, compared by tests/panel/taskLoopApi.test.ts.
 */
// R8-5 residue: the server has no such list -- each version is computed from loopPlans.ts's registry (LOOP_PLAN_IDS x
// currentLoopPlanVersion; the module needs zod), so there is no plain value to move to src/shared without moving the
// registry. taskLoopApi.test.ts:82 keeps its runtime pin.
export const WEB_LOOP_PLANS: ReadonlyArray<{ planId: LoopPlanIdV1; version: number }> = [
  { planId: "standard", version: 5 },
  { planId: "bugfix", version: 5 },
  { planId: "refactor", version: 5 },
  { planId: "design", version: 5 },
  { planId: "investigate", version: 5 },
];
// R8-3 residue: the server's z.infer of savedResultEligibilityViewSchema is wider than the wire (its `.refine`s do not
// narrow `recoveryOf`); narrowing them retypes ccloopPort.ts's producer, so the Web keeps the narrowed form here.
export type SavedResultEligibilityV1={status:"unavailable";reason:string}|{status:"eligible";authorityKind:"execution-format-failure-v1"|"legacy-published-candidate-v1"|"execution-complete-before-verification-v1";sourceIdentity:{groupId:string;workItemId:string;taskId:string;runId:string;generation:number;graphVersion:number;targetVersion:number;executionId:string;envelopeHash:string};rawExecutionTokens:number|null;recoveryOf:Extract<RecoveryOf,{normalizedExecutionHash:string}>;limitation:"published-candidate-only; current membership and settled accounting require controller admission"}|{status:"eligible";authorityKind:"execution-without-final-v1";verificationOnly:true;sourceIdentity:{groupId:string;workItemId:string;taskId:string;runId:string;generation:number;graphVersion:number;targetVersion:number;executionId:string;envelopeHash:string};rawExecutionTokens:number;recoveryOf:Extract<RecoveryOf,{kind:"verification-only-v1"}>;limitation:"published-candidate-only; current membership and settled accounting require controller admission"};

/**
 * Flow engine spec §11.2, §14.1 (plan Task 16): the flow reads the Web renders. FlowSettingsReadV1 and FlowListV1 are
 * paired with the server's (tests/panel/webParity.test.ts); the run view and the journal are plain JSON the server builds
 * from its store (src/flow/views.ts, typed `unknown` there), so their copies here name only what the run page reads.
 */
import { FLOW_EFFECT_CLASSES as WEB_FLOW_EFFECT_CLASSES } from "../../src/shared/valueLists.js";
export { WEB_FLOW_EFFECT_CLASSES };
import { FLOW_LOCKABLE_PATHS as WEB_FLOW_LOCKABLE_PATHS } from "../../src/shared/valueLists.js";
export { WEB_FLOW_LOCKABLE_PATHS };
// R8-3 residue: FlowListV1 and FlowRunScheduledV1 (R8-1 leftovers) are flow/views.ts's, which reaches 203 more src files
// (spec §11); webParity.test.ts still bridges FlowListV1 both ways.
export type FlowListV1 = {
  schema: "orca-flow-list-v1";
  runs: Array<{ flowRunId: string; groupId: string; templateRef: string; state: string; poolTokens: number; poolDrawn: number; projectId: string | null; dir: string | null; needsYou: number; scheduled: FlowRunScheduledV1 | null }>;
};
/** Scheduled flows and groups spec §13.3: the schedule that started a run, and its slot. */
export type FlowRunScheduledV1 = { scheduleId: string; name: string; slot: number };
// R8-3 residue: FlowTemplatesV1 and its parts are flow/startForm.ts's (+182 src files, spec §11); bridged in webParity.
/** Gaps spec §8.4 (plan Task 10-B): the start dialog's reads, paired with src/flow/startForm.ts (webParity.test.ts). */
export type FlowParamTypeV1 = "text" | "longtext" | "enum" | "bool" | "int" | "path" | "slug" | "image";
export type FlowTemplateParamV1 = { id: string; type: FlowParamTypeV1; required: boolean; options?: string[]; default?: string | number | boolean; derive?: "slug-of-idea" | "today" };
export type FlowTemplatesV1 = {
  schema: "orca-flow-templates-v1";
  templates: Array<{ id: string; version: number | null; title: { en?: string; zh?: string } | null; params: FlowTemplateParamV1[]; excludes: string[] }>;
};
export type FlowFolderImagesV1 = { schema: "orca-flow-folder-images-v1"; dir: string; files: string[]; truncated: boolean; limit: number };
// R8-3 residue: the run view family (FlowAskV1 .. FlowJournalV1) is flow/views.ts's (+203), spend.ts's (+197) and
// rerun.ts's (+181) (spec §11); moving it needs a leaf or a webProtocol schema.
/** What a waiting step asks: an `ask` form, an effect's confirm card, or an agent's question / confirmation request. */
export type FlowAskV1 =
  | { kind: "ask"; form: Record<string, { type: string; options?: string[]; default?: string | number | boolean; required?: boolean }>; candidates: Record<string, string[]>; defaults: Record<string, string | number | boolean>; freeText: boolean }
  | { kind: "effect-confirm"; recordId: string; stepKey: string; effectKind: string; class: string; policy: FlowResolvedLevelV1; summary: string }
  | { kind: "input"; question: string; candidates: string[]; unclassed?: boolean }
  | { kind: "confirmation"; what: string; payloadSummary: string; unclassed?: boolean }
  | { kind: "clarify-round"; roundNo: number };
export type FlowExecutionViewV1 = {
  seq: number; state: string; reasons: string[]; planNo: number | null; childGroupId: string | null; by: string; via: string;
  flags: string[]; failure: string | null;
  output: { kind: "commit" | "artifact" | "none"; ref: string | null; hash: string | null } | null;
  toolRules: FlowToolRulesReportV1 | null; ask: FlowAskV1 | null; needsYou: { reason?: string } | null;
  reported: { candidates?: Record<string, { items: string[]; recommended: number }>; effect?: { remoteId: string; url?: string } } | null;
  warnings: string[]; effectRecordId: string | null;
  spend: FlowSpendV1;
};
/**
 * Gaps spec §10 (src/flow/spend.ts): the tool-reported tokens of an execution, step, intake, plan or run. `tokens` null
 * means the tool gave no number (never 0); a sum over a mix keeps the known part with `unknownReason` "partial: …". No
 * tool reports money. A `legacy:<step>#<seq>` run id names no run record.
 */
/** Flow call settlement spec 2026-11-01 §5: a call blocked on unknown usage offers its charge (src/flow/spend.ts SpendCharge). */
export type FlowSpendChargeV1 = { groupId: string; revision: number; tokens: number; usageLowerBound: number | null };
export type FlowSpendV1 = { tokens: number | null; unknownReason: string | null; usd: null; usdReason: string; runs: Array<{ runId: string; purpose: string; tokens: number | null; charge?: FlowSpendChargeV1 }> };
/** Gaps spec §6 (marks.ts): a step's standing skip or defer, with a defer's effect choices. */
export type FlowMarkV1 = { kind: "skip" | "defer"; messageSeq: number; effects: Record<string, "proceed" | "wait"> };
/** Gaps spec §5.2-§5.5 (rerun.ts): an unsure step's question, and a step accepted as unchanged. */
export type FlowPendingAnswerV1 = { choice: "run" | "accept-unchanged"; by: string; via: string; at: number; source: "person" | "timeout" | "carried"; fromPlan?: number };
export type FlowPendingItemV1 = { stepKey: string; question: string; askedAt: number; deadline: number; answer: FlowPendingAnswerV1 | null; closed?: string };
export type FlowAcceptedItemV1 = { stepKey: string; seq: number; by: string; via: string; at: number; source: "person" | "timeout" | "carried"; fromPlan?: number };
/** Gaps spec §4 (views.ts `intakes`): one feedback intake -- where its quote was found, which steps take it, its clarify round. */
export type FlowAnchorV1 = { quote?: string; heading?: string; paragraph?: number };
export type FlowHitV1 = { file: string; paragraph: number; headingPath: string[]; excerpt: string };
export type FlowIntakeV1 = {
  messageSeq: number;
  state: "locating" | "needs-location" | "triaging" | "clarifying" | "restating" | "ready" | "planned" | "withdrawn" | "failed";
  text: string; stepKey: string | null; anchors: FlowAnchorV1[];
  results: Array<{ anchor: FlowAnchorV1; located: FlowHitV1 } | { anchor: FlowAnchorV1; hits: FlowHitV1[]; more: number }>;
  ambiguousFiles: string[]; targets: Array<{ stepKey: string; why: string }>; restated: string | null; flags: string[]; planNo: number | null;
  asIs: boolean; attachments: string[];
  clarify: { roundNo: number; questions: Array<{ id: string; question: string; recommendedAnswer: string }> } | null;
  spend: FlowSpendV1;
};
export type FlowPlanV1 = {
  flowRunId: string; planNo: number; state: "proposed" | "chosen" | "running" | "done" | "abandoned";
  candidates: { list: Array<{ stepKey: string; reasons: string[] }>; feedback: Record<string, string[]>; edits: string[]; trigger: string };
  proposal: { retries: number; lastInvalid: string | null; skips: Array<{ stepKey: string; reason: string }> | null; unsure?: Array<{ stepKey: string; question: string }> | null; exhausted: string | null } | null;
  chosen: { steps: string[]; skips: string[]; added: string[]; pending?: FlowPendingItemV1[]; accepted?: FlowAcceptedItemV1[] } | null; by: string; via: string;
  spend: FlowSpendV1;
};
export type FlowEffectV1 = {
  id: string; flowRunId: string; stepKey: string; seq: number; effectKind: string; class: string; level: string; policy: FlowResolvedLevelV1;
  state: "staged" | "confirmed" | "applied" | "discarded" | "failed"; payloadHash: string; remoteRef: string | null; by: string; via: string; createdAt: number; updatedAt: number;
};
export type FlowRunViewV1 = {
  schema: "orca-flow-run-view-v1"; flowRunId: string; groupId: string; templateRef: string; state: string; params: Record<string, string | number | boolean>;
  poolTokens: number; poolDrawn: number; by: string; via: string; dir: string | null;
  /** Scheduled flows and groups spec §13.3: the schedule that started this run; null for a hand start. */
  scheduled: FlowRunScheduledV1 | null;
  template: { id: string; version: number | null; title: { en?: string; zh?: string } | null };
  steps: Array<{
    stepKey: string; kind: string; head: number | null; executor: "agent" | "person" | "either" | null; parallelWith: string | null;
    effect: { kind: string; class: string | null } | null;
    latest: FlowExecutionViewV1 | null; executions: FlowExecutionViewV1[];
    clarify: { rounds: RoundBodyV1[]; chain: number[] } | null;
    /** Gaps spec §9: a newer execution still working on a revision of this clarify step (`clarify` is the active one's). */
    clarifyRevision: { seq: number; state: string; rounds: RoundBodyV1[]; chain: number[] } | null;
    /** Gaps spec §6: the step's standing mark, the deferred steps holding it, the effect steps a defer of it would hold. */
    mark: FlowMarkV1 | null; heldBy: string[]; deferHolds: string[];
    /** Gaps spec §8.4: the params its `when` reads. */
    whenParams: Array<{ id: string; type: string | null }>;
    spend: FlowSpendV1;
  }>;
  openAsks: Array<{ stepKey: string; seq: number; ask: FlowAskV1 }>;
  plans: FlowPlanV1[];
  intakes: FlowIntakeV1[];
  spend: FlowSpendV1;
  /** The last advance pass's diagnostic; a pass that records one keeps it until the next pass starts. */
  lastError: { message: string; at: number } | null;
  effects: FlowEffectV1[];
  decisions: Array<{ seq: number; grade: "major" | "minor"; stepKey: string | null; body: Record<string, unknown>; by: string }>;
};
export type FlowMessageV1 = {
  flowRunId: string; seq: number; requestId: string; kind: string; target: string; body: Record<string, unknown>;
  by: string; via: string; state: "accepted" | "applied" | "rejected" | "excluded"; reason: string | null; at: number;
};
export type FlowJournalV1 = { schema: "orca-flow-journal-v1"; flowRunId: string; messages: FlowMessageV1[] };

// R8-3 residue: TranscriptCallV1's home listing.ts reaches 48 more src files (spec §11). RunTranscriptsV1,
// TranscriptWindowV1 and TranscriptPageV1 are built inline in agentTranscript/routes.ts (no named type, no schema), and
// the page answer also carries runId/attempt/phase/seq, which this copy lacks (routes.ts:145).
/** Live transcript spec §12.3: one call of a run's transcripts listing (src/agentTranscript/listing.ts). No path, ever. */
export interface TranscriptCallV1 { attempt: number; phase: string; seq: number; runtime: "claude" | "codex" | "omp" | null; recorded: boolean; bytes: number; final: boolean; truncatedAt: number | null; startedAt?: string; warnings?: string[] }
/** GET /api/control/runs/:runId/transcripts. `available: false` -- the ccloop records no transcripts (`reason`). */
export interface RunTranscriptsV1 { schema: "orca-run-transcripts-v1"; runId: string; available: boolean; reason?: string; calls: TranscriptCallV1[];
  /** Tester #285: the newest write to the run's transcripts in its run directory (epoch ms); absent with none there. */
  lastTranscriptAt?: number }
// R8-3: TranscriptFieldV1 and TranscriptEventV1 are the server's (agentTranscript/redact.ts, events.ts), re-exported above.
/** GET …/transcripts/:attempt/:phase/:seq -- a window (≤ 200 events, ≤ 4 MiB read); `start`/`end` continue it. */
export interface TranscriptWindowV1 {
  schema: "orca-transcript-window-v1"; runId: string; attempt: number; phase: string; seq: number; runtime: string;
  source: "run" | "archive"; final: boolean; truncatedAt: number | null; events: TranscriptEventV1[]; start: number; end: number; indexedEnd: number; counted: number;
}
/** GET …/expand -- one page (65 536 code units) of an event's field, or of an oversized line's decoded text. */
export interface TranscriptPageV1 { schema: "orca-transcript-page-v1"; at: number; text: string; page: number; pages: number; length: number }

// R8-3 residue: the schedules family -- schedules/model.ts reaches 185 more src files and the views are built inline
// (spec §11).
// Scheduled flows and groups spec 2026-10-24 §6, §13.1: mirrors of src/control/schedules/views.ts and model.ts.
export type ScheduleStartV1 =
  | { kind: "flow"; template: string; params: Record<string, string | number | boolean>; clarify?: "skip"; unattended?: boolean; pool?: number }
  | { kind: "group"; entryId: string; sha256: string; tokenLimit: number | null; integration: IntegrationSchemeV1 | null };
export type ScheduleFireOutcomeV1 = "starting" | "started" | "waiting" | "skipped" | "failed";
export type ScheduleFireViewV1 = {
  seq: number; slot: number; at: number; lateMs: number | null; missed: number; outcome: ScheduleFireOutcomeV1;
  reason: string | null; commandId: string | null; flowRunId: string | null; groupId: string | null;
  creditedTo: string | null; confirm: Record<string, unknown> | null; by: string; via: string;
};
export type ScheduleViewV1 = {
  id: string; projectId: string; name: string; kind: "flow" | "group"; cron: string; enabled: boolean;
  start: ScheduleStartV1; removed: boolean; revision: number;
  createdBy: string; createdVia: string; createdAt: number;
  updatedBy: string; updatedVia: string; updatedAt: number;
  enabledBy: string; enabledVia: string; enabledAt: number;
  lastSlot: number | null; tz: string | null; failureStreak: number; paused: boolean; pausedReason: string | null;
  nextSlots: number[]; lastFire: ScheduleFireViewV1 | null; newerVersion: string | null;
};
export type SchedulesViewV1 = {
  schema: "orca-schedules-v1"; repoId: string; schedules: ScheduleViewV1[];
  /** A live row whose stored body cannot be read: listed by id, never rendered as a schedule. */
  corrupt?: Array<{ id: string; code: string; message: string }>;
};
export type ScheduleDetailV1 = { schema: "orca-schedule-v1" } & ScheduleViewV1;
export type ScheduleFiresViewV1 = { schema: "orca-schedule-fires-v1"; scheduleId: string; fires: ScheduleFireViewV1[] };
