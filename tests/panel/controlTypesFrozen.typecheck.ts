// R8-1 oracle (#644 round eight, spec 2026-12-09-spine-remainder-design.md): for every declaration of
// web/src/controlTypes.ts that became a re-export of a server type, the type the Web now sees must still be the one the
// frozen copy declared. Compile-time only: `npm run typecheck` fails, nothing here runs. Generated once from
// docs/research/evidence/644-r8-control-types-delta.json (the equal-name rows); not hand-maintained. Deleted in R8-5.
//
// Three checks per type:
//   Mutual  -- each assignable to the other (a renamed/retyped/now-required field is red);
//   NoAny   -- no `any` anywhere in the Web type (mutual assignability is blind to any);
//   Exact   -- identity after normalising `?: T | undefined` to `?: T` and readonly arrays (also sees readonly and extra
//              optional keys). Exact is waived for 12 types whose server declaration has optional fields the hand copy
//              never declared (measured with a property walk in a clone at b7bf4100; listed beside each). The Web
//              learning a field the wire already carries is not a change to what it reads.
import type * as F from "./fixtures/controlTypes.frozen.js";
import type * as W from "../../web/src/controlTypes.js";

type Norm<T> = T extends (...args: never[]) => unknown ? T : T extends readonly (infer U)[] ? Norm<U>[]
  : T extends object ? { [K in keyof T]: Norm<{} extends Pick<T, K> ? Exclude<T[K], undefined> : T[K]> } : T;
type Exact<A, B> = (<T>() => T extends Norm<A> ? 1 : 2) extends (<T>() => T extends Norm<B> ? 1 : 2) ? true : false;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type IsAny<T> = 0 extends 1 & T ? true : false;
type AnyFree<T, D extends unknown[] = []> = D["length"] extends 10 ? true : IsAny<T> extends true ? false
  : T extends (...args: never[]) => unknown ? true : T extends readonly (infer U)[] ? AnyFree<U, [...D, 0]>
  : T extends object ? (false extends { [K in keyof T]-?: AnyFree<T[K], [...D, 0]> }[keyof T] ? false : true) : true;
type NoAny<T> = [AnyFree<T>] extends [true] ? true : false;
// R8-3 (spec §3, review finding 9): a re-exported wire type may hold nothing JSON cannot carry.
type JsonFree<T, D extends unknown[] = []> = D["length"] extends 10 ? true : IsAny<T> extends true ? true
  : T extends bigint | Date | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown> | ((...args: never[]) => unknown) ? false
  : T extends readonly (infer U)[] ? JsonFree<U, [...D, 0]>
  : T extends object ? (false extends { [K in keyof T]-?: JsonFree<T[K], [...D, 0]> }[keyof T] ? false : true) : true;
type Json<T> = [JsonFree<T>] extends [true] ? true : false;

export const BudgetAmount_mutual: Mutual<F.BudgetAmount, W.BudgetAmount> = true;
export const BudgetAmount_noAny: NoAny<W.BudgetAmount> = true;
export const BudgetAmount_exact: Exact<F.BudgetAmount, W.BudgetAmount> = true;
export const Amount_mutual: Mutual<F.Amount, W.Amount> = true;
export const Amount_noAny: NoAny<W.Amount> = true;
export const Amount_exact: Exact<F.Amount, W.Amount> = true;
export const ProfileBindingV1_mutual: Mutual<F.ProfileBindingV1, W.ProfileBindingV1> = true;
export const ProfileBindingV1_noAny: NoAny<W.ProfileBindingV1> = true;
export const ProfileBindingV1_exact: Exact<F.ProfileBindingV1, W.ProfileBindingV1> = true;
export const CapabilityViewV1_mutual: Mutual<F.CapabilityViewV1, W.CapabilityViewV1> = true;
export const CapabilityViewV1_noAny: NoAny<W.CapabilityViewV1> = true;
export const CapabilityViewV1_exact: Exact<F.CapabilityViewV1, W.CapabilityViewV1> = true;
export const ControlConfigV1_mutual: Mutual<F.ControlConfigV1, W.ControlConfigV1> = true;
export const ControlConfigV1_noAny: NoAny<W.ControlConfigV1> = true;
export const ControlConfigV1_exact: Exact<F.ControlConfigV1, W.ControlConfigV1> = true;
export const IdeaShapeFinding_mutual: Mutual<F.IdeaShapeFinding, W.IdeaShapeFinding> = true;
export const IdeaShapeFinding_noAny: NoAny<W.IdeaShapeFinding> = true;
export const IdeaShapeFinding_exact: Exact<F.IdeaShapeFinding, W.IdeaShapeFinding> = true;
export const RequirementSummaryV1_mutual: Mutual<F.RequirementSummaryV1, W.RequirementSummaryV1> = true;
export const RequirementSummaryV1_noAny: NoAny<W.RequirementSummaryV1> = true;
// Exact waived: the server also declares openProposals.
export const OrchestrationViewV1_mutual: Mutual<F.OrchestrationViewV1, W.OrchestrationViewV1> = true;
export const OrchestrationViewV1_noAny: NoAny<W.OrchestrationViewV1> = true;
export const OrchestrationViewV1_exact: Exact<F.OrchestrationViewV1, W.OrchestrationViewV1> = true;
export const CorrectionListItemV1_mutual: Mutual<F.CorrectionListItemV1, W.CorrectionListItemV1> = true;
export const CorrectionListItemV1_noAny: NoAny<W.CorrectionListItemV1> = true;
// Exact waived: the server also declares correction.via.
export const FieldProvenanceV1_mutual: Mutual<F.FieldProvenanceV1, W.FieldProvenanceV1> = true;
export const FieldProvenanceV1_noAny: NoAny<W.FieldProvenanceV1> = true;
export const FieldProvenanceV1_exact: Exact<F.FieldProvenanceV1, W.FieldProvenanceV1> = true;
export const AmountProvenanceV1_mutual: Mutual<F.AmountProvenanceV1, W.AmountProvenanceV1> = true;
export const AmountProvenanceV1_noAny: NoAny<W.AmountProvenanceV1> = true;
export const AmountProvenanceV1_exact: Exact<F.AmountProvenanceV1, W.AmountProvenanceV1> = true;
export const AllocationViewV1_mutual: Mutual<F.AllocationViewV1, W.AllocationViewV1> = true;
export const AllocationViewV1_noAny: NoAny<W.AllocationViewV1> = true;
export const AllocationViewV1_exact: Exact<F.AllocationViewV1, W.AllocationViewV1> = true;
export const BudgetEstimateV1_mutual: Mutual<F.BudgetEstimateV1, W.BudgetEstimateV1> = true;
export const BudgetEstimateV1_noAny: NoAny<W.BudgetEstimateV1> = true;
export const BudgetEstimateV1_exact: Exact<F.BudgetEstimateV1, W.BudgetEstimateV1> = true;
export const EstimateViewV1_mutual: Mutual<F.EstimateViewV1, W.EstimateViewV1> = true;
export const EstimateViewV1_noAny: NoAny<W.EstimateViewV1> = true;
export const EstimateViewV1_exact: Exact<F.EstimateViewV1, W.EstimateViewV1> = true;
export const CheckpointViewV1_mutual: Mutual<F.CheckpointViewV1, W.CheckpointViewV1> = true;
export const CheckpointViewV1_noAny: NoAny<W.CheckpointViewV1> = true;
export const CheckpointViewV1_exact: Exact<F.CheckpointViewV1, W.CheckpointViewV1> = true;
export const HandoffRequestViewV1_mutual: Mutual<F.HandoffRequestViewV1, W.HandoffRequestViewV1> = true;
export const HandoffRequestViewV1_noAny: NoAny<W.HandoffRequestViewV1> = true;
export const HandoffRequestViewV1_exact: Exact<F.HandoffRequestViewV1, W.HandoffRequestViewV1> = true;
export const TaskHandoffViewV1_mutual: Mutual<F.TaskHandoffViewV1, W.TaskHandoffViewV1> = true;
export const TaskHandoffViewV1_noAny: NoAny<W.TaskHandoffViewV1> = true;
export const TaskHandoffViewV1_exact: Exact<F.TaskHandoffViewV1, W.TaskHandoffViewV1> = true;
export const LiveNoteViewV1_mutual: Mutual<F.LiveNoteViewV1, W.LiveNoteViewV1> = true;
export const LiveNoteViewV1_noAny: NoAny<W.LiveNoteViewV1> = true;
export const LiveNoteViewV1_exact: Exact<F.LiveNoteViewV1, W.LiveNoteViewV1> = true;
export const TaskHandoffContentV1_mutual: Mutual<F.TaskHandoffContentV1, W.TaskHandoffContentV1> = true;
export const TaskHandoffContentV1_noAny: NoAny<W.TaskHandoffContentV1> = true;
export const TaskHandoffContentV1_exact: Exact<F.TaskHandoffContentV1, W.TaskHandoffContentV1> = true;
export const UsageViewV1_mutual: Mutual<F.UsageViewV1, W.UsageViewV1> = true;
export const UsageViewV1_noAny: NoAny<W.UsageViewV1> = true;
export const UsageViewV1_exact: Exact<F.UsageViewV1, W.UsageViewV1> = true;
export const RecoveryViewV1_mutual: Mutual<F.RecoveryViewV1, W.RecoveryViewV1> = true;
export const RecoveryViewV1_noAny: NoAny<W.RecoveryViewV1> = true;
// Exact waived: the server also declares reviewFixStops, deferredWakes, handoffOutbox, finishedHidden, integrationBlocked, failedRounds.
export const EvidenceManifestV1_mutual: Mutual<F.EvidenceManifestV1, W.EvidenceManifestV1> = true;
export const EvidenceManifestV1_noAny: NoAny<W.EvidenceManifestV1> = true;
export const EvidenceManifestV1_exact: Exact<F.EvidenceManifestV1, W.EvidenceManifestV1> = true;
export const ActivityEntryV1_mutual: Mutual<F.ActivityEntryV1, W.ActivityEntryV1> = true;
export const ActivityEntryV1_noAny: NoAny<W.ActivityEntryV1> = true;
export const ActivityEntryV1_exact: Exact<F.ActivityEntryV1, W.ActivityEntryV1> = true;
export const RunActivityV1_mutual: Mutual<F.RunActivityV1, W.RunActivityV1> = true;
export const RunActivityV1_noAny: NoAny<W.RunActivityV1> = true;
export const RunActivityV1_exact: Exact<F.RunActivityV1, W.RunActivityV1> = true;
export const CommandErrorV1_mutual: Mutual<F.CommandErrorV1, W.CommandErrorV1> = true;
export const CommandErrorV1_noAny: NoAny<W.CommandErrorV1> = true;
// Exact waived: the server also declares activeRuns, shortfall.
export const CommandTargetV1_mutual: Mutual<F.CommandTargetV1, W.CommandTargetV1> = true;
export const CommandTargetV1_noAny: NoAny<W.CommandTargetV1> = true;
export const CommandTargetV1_exact: Exact<F.CommandTargetV1, W.CommandTargetV1> = true;
export const CommandEnvelopeV1_mutual: Mutual<F.CommandEnvelopeV1, W.CommandEnvelopeV1> = true;
export const CommandEnvelopeV1_noAny: NoAny<W.CommandEnvelopeV1> = true;
export const CommandEnvelopeV1_exact: Exact<F.CommandEnvelopeV1, W.CommandEnvelopeV1> = true;
export const CommandSuccessV1_mutual: Mutual<F.CommandSuccessV1, W.CommandSuccessV1> = true;
export const CommandSuccessV1_noAny: NoAny<W.CommandSuccessV1> = true;
// Exact waived: the server also declares (inside a union arm).
export const CommandLookupV1_mutual: Mutual<F.CommandLookupV1, W.CommandLookupV1> = true;
export const CommandLookupV1_noAny: NoAny<W.CommandLookupV1> = true;
// Exact waived: the server also declares argumentsHash.
export const RepositoryWorkspaceV1_mutual: Mutual<F.RepositoryWorkspaceV1, W.RepositoryWorkspaceV1> = true;
export const RepositoryWorkspaceV1_noAny: NoAny<W.RepositoryWorkspaceV1> = true;
export const RepositoryWorkspaceV1_exact: Exact<F.RepositoryWorkspaceV1, W.RepositoryWorkspaceV1> = true;
export const ChecksReadV1_mutual: Mutual<F.ChecksReadV1, W.ChecksReadV1> = true;
export const ChecksReadV1_noAny: NoAny<W.ChecksReadV1> = true;
// Exact waived: the server also declares (inside a union arm).
export const AgentsViewV1_mutual: Mutual<F.AgentsViewV1, W.AgentsViewV1> = true;
export const AgentsViewV1_noAny: NoAny<W.AgentsViewV1> = true;
export const AgentsViewV1_exact: Exact<F.AgentsViewV1, W.AgentsViewV1> = true;
export const AgentModelsViewV1_mutual: Mutual<F.AgentModelsViewV1, W.AgentModelsViewV1> = true;
export const AgentModelsViewV1_noAny: NoAny<W.AgentModelsViewV1> = true;
// Exact waived: the server also declares models[].lastFailure.
export const AgentPreferencesViewV1_mutual: Mutual<F.AgentPreferencesViewV1, W.AgentPreferencesViewV1> = true;
export const AgentPreferencesViewV1_noAny: NoAny<W.AgentPreferencesViewV1> = true;
export const AgentPreferencesViewV1_exact: Exact<F.AgentPreferencesViewV1, W.AgentPreferencesViewV1> = true;
export const AgentSelectionPreviewV1_mutual: Mutual<F.AgentSelectionPreviewV1, W.AgentSelectionPreviewV1> = true;
export const AgentSelectionPreviewV1_noAny: NoAny<W.AgentSelectionPreviewV1> = true;
// Exact waived: the server also declares (inside a union arm).
export const WorkItemProgressV1_mutual: Mutual<F.WorkItemProgressV1, W.WorkItemProgressV1> = true;
export const WorkItemProgressV1_noAny: NoAny<W.WorkItemProgressV1> = true;
export const WorkItemProgressV1_exact: Exact<F.WorkItemProgressV1, W.WorkItemProgressV1> = true;
export const OverviewDestinationV1_mutual: Mutual<F.OverviewDestinationV1, W.OverviewDestinationV1> = true;
export const OverviewDestinationV1_noAny: NoAny<W.OverviewDestinationV1> = true;
export const OverviewDestinationV1_exact: Exact<F.OverviewDestinationV1, W.OverviewDestinationV1> = true;
export const OverviewStepV1_mutual: Mutual<F.OverviewStepV1, W.OverviewStepV1> = true;
export const OverviewStepV1_noAny: NoAny<W.OverviewStepV1> = true;
export const OverviewStepV1_exact: Exact<F.OverviewStepV1, W.OverviewStepV1> = true;
export const OverviewIssueV1_mutual: Mutual<F.OverviewIssueV1, W.OverviewIssueV1> = true;
export const OverviewIssueV1_noAny: NoAny<W.OverviewIssueV1> = true;
export const OverviewIssueV1_exact: Exact<F.OverviewIssueV1, W.OverviewIssueV1> = true;
export const ResultOutputV1_mutual: Mutual<F.ResultOutputV1, W.ResultOutputV1> = true;
export const ResultOutputV1_noAny: NoAny<W.ResultOutputV1> = true;
export const ResultOutputV1_exact: Exact<F.ResultOutputV1, W.ResultOutputV1> = true;
export const RunResultsV1_mutual: Mutual<F.RunResultsV1, W.RunResultsV1> = true;
export const RunResultsV1_noAny: NoAny<W.RunResultsV1> = true;
// Exact waived: the server also declares run.probeVerdict, run.operatorSettlement, run.usageDetail, run.failureCause.usageKnownZero, run.postMergeCheck.intermittent.
export const GroupResultsV1_mutual: Mutual<F.GroupResultsV1, W.GroupResultsV1> = true;
export const GroupResultsV1_noAny: NoAny<W.GroupResultsV1> = true;
// Exact waived: the server also declares the same five fields on each run.
export const RecoveryOf_mutual: Mutual<F.RecoveryOf, W.RecoveryOf> = true;
export const RecoveryOf_noAny: NoAny<W.RecoveryOf> = true;
// Exact waived: the server also declares (inside a union arm).
export const FlowListV1_mutual: Mutual<F.FlowListV1, W.FlowListV1> = true;
export const FlowListV1_noAny: NoAny<W.FlowListV1> = true;
export const FlowListV1_exact: Exact<F.FlowListV1, W.FlowListV1> = true;
export const FlowRunScheduledV1_mutual: Mutual<F.FlowRunScheduledV1, W.FlowRunScheduledV1> = true;
export const FlowRunScheduledV1_noAny: NoAny<W.FlowRunScheduledV1> = true;
export const FlowRunScheduledV1_exact: Exact<F.FlowRunScheduledV1, W.FlowRunScheduledV1> = true;
export const ResultExplanationContentV1_mutual: Mutual<F.ResultExplanationContentV1, W.ResultExplanationContentV1> = true;
export const ResultExplanationContentV1_noAny: NoAny<W.ResultExplanationContentV1> = true;
export const ResultExplanationContentV1_exact: Exact<F.ResultExplanationContentV1, W.ResultExplanationContentV1> = true;
export const ResultExplanationContentV1_json: Json<W.ResultExplanationContentV1> = true;
export const ResultExplanationV1_mutual: Mutual<F.ResultExplanationV1, W.ResultExplanationV1> = true;
export const ResultExplanationV1_noAny: NoAny<W.ResultExplanationV1> = true;
export const ResultExplanationV1_exact: Exact<F.ResultExplanationV1, W.ResultExplanationV1> = true;
export const ResultExplanationV1_json: Json<W.ResultExplanationV1> = true;
export const ResultVerificationV1_mutual: Mutual<F.ResultVerificationV1, W.ResultVerificationV1> = true;
export const ResultVerificationV1_noAny: NoAny<W.ResultVerificationV1> = true;
export const ResultVerificationV1_exact: Exact<F.ResultVerificationV1, W.ResultVerificationV1> = true;
export const ResultVerificationV1_json: Json<W.ResultVerificationV1> = true;
export const ResultOutputStatusV1_mutual: Mutual<F.ResultOutputStatusV1, W.ResultOutputStatusV1> = true;
export const ResultOutputStatusV1_noAny: NoAny<W.ResultOutputStatusV1> = true;
export const ResultOutputStatusV1_exact: Exact<F.ResultOutputStatusV1, W.ResultOutputStatusV1> = true;
export const ResultOutputStatusV1_json: Json<W.ResultOutputStatusV1> = true;
export const ResultOutputMetadataV1_mutual: Mutual<F.ResultOutputMetadataV1, W.ResultOutputMetadataV1> = true;
export const ResultOutputMetadataV1_noAny: NoAny<W.ResultOutputMetadataV1> = true;
export const ResultOutputMetadataV1_exact: Exact<F.ResultOutputMetadataV1, W.ResultOutputMetadataV1> = true;
export const ResultOutputMetadataV1_json: Json<W.ResultOutputMetadataV1> = true;
export const ResultAttemptV1_mutual: Mutual<F.ResultAttemptV1, W.ResultAttemptV1> = true;
export const ResultAttemptV1_noAny: NoAny<W.ResultAttemptV1> = true;
export const ResultAttemptV1_exact: Exact<F.ResultAttemptV1, W.ResultAttemptV1> = true;
export const ResultAttemptV1_json: Json<W.ResultAttemptV1> = true;
export const AmountDimensionV1_mutual: Mutual<F.AmountDimensionV1, W.AmountDimensionV1> = true;
export const AmountDimensionV1_noAny: NoAny<W.AmountDimensionV1> = true;
export const AmountDimensionV1_exact: Exact<F.AmountDimensionV1, W.AmountDimensionV1> = true;
export const AmountDimensionV1_json: Json<W.AmountDimensionV1> = true;
export const ProposalTargetV1_mutual: Mutual<F.ProposalTargetV1, W.ProposalTargetV1> = true;
export const ProposalTargetV1_noAny: NoAny<W.ProposalTargetV1> = true;
export const ProposalTargetV1_exact: Exact<F.ProposalTargetV1, W.ProposalTargetV1> = true;
export const ProposalTargetV1_json: Json<W.ProposalTargetV1> = true;
export const ProposalOperationV1_mutual: Mutual<F.ProposalOperationV1, W.ProposalOperationV1> = true;
export const ProposalOperationV1_noAny: NoAny<W.ProposalOperationV1> = true;
export const ProposalOperationV1_exact: Exact<F.ProposalOperationV1, W.ProposalOperationV1> = true;
export const ProposalOperationV1_json: Json<W.ProposalOperationV1> = true;
export const ProposalEditPayloadV1_mutual: Mutual<F.ProposalEditPayloadV1, W.ProposalEditPayloadV1> = true;
export const ProposalEditPayloadV1_noAny: NoAny<W.ProposalEditPayloadV1> = true;
// ProposalEditPayloadV1: Exact waived: the server also declares capOnly.
export const ProposalEditPayloadV1_json: Json<W.ProposalEditPayloadV1> = true;
export const EstimatePayloadV1_mutual: Mutual<F.EstimatePayloadV1, W.EstimatePayloadV1> = true;
export const EstimatePayloadV1_noAny: NoAny<W.EstimatePayloadV1> = true;
export const EstimatePayloadV1_exact: Exact<F.EstimatePayloadV1, W.EstimatePayloadV1> = true;
export const EstimatePayloadV1_json: Json<W.EstimatePayloadV1> = true;
export const ConfirmPayloadV1_mutual: Mutual<F.ConfirmPayloadV1, W.ConfirmPayloadV1> = true;
export const ConfirmPayloadV1_noAny: NoAny<W.ConfirmPayloadV1> = true;
// ConfirmPayloadV1: Exact waived: the server also declares withoutFullSuite.
export const ConfirmPayloadV1_json: Json<W.ConfirmPayloadV1> = true;
export const SetLimitPayloadV1_mutual: Mutual<F.SetLimitPayloadV1, W.SetLimitPayloadV1> = true;
export const SetLimitPayloadV1_noAny: NoAny<W.SetLimitPayloadV1> = true;
export const SetLimitPayloadV1_exact: Exact<F.SetLimitPayloadV1, W.SetLimitPayloadV1> = true;
export const SetLimitPayloadV1_json: Json<W.SetLimitPayloadV1> = true;
export const ImportPlanPayloadV1_mutual: Mutual<F.ImportPlanPayloadV1, W.ImportPlanPayloadV1> = true;
export const ImportPlanPayloadV1_noAny: NoAny<W.ImportPlanPayloadV1> = true;
export const ImportPlanPayloadV1_exact: Exact<F.ImportPlanPayloadV1, W.ImportPlanPayloadV1> = true;
export const ImportPlanPayloadV1_json: Json<W.ImportPlanPayloadV1> = true;
export const HandoffStopPayloadV1_mutual: Mutual<F.HandoffStopPayloadV1, W.HandoffStopPayloadV1> = true;
export const HandoffStopPayloadV1_noAny: NoAny<W.HandoffStopPayloadV1> = true;
export const HandoffStopPayloadV1_exact: Exact<F.HandoffStopPayloadV1, W.HandoffStopPayloadV1> = true;
export const HandoffStopPayloadV1_json: Json<W.HandoffStopPayloadV1> = true;
export const OperatorNoteV1_mutual: Mutual<F.OperatorNoteV1, W.OperatorNoteV1> = true;
export const OperatorNoteV1_noAny: NoAny<W.OperatorNoteV1> = true;
export const OperatorNoteV1_exact: Exact<F.OperatorNoteV1, W.OperatorNoteV1> = true;
export const OperatorNoteV1_json: Json<W.OperatorNoteV1> = true;
export const ContinuationSelectionV1_mutual: Mutual<F.ContinuationSelectionV1, W.ContinuationSelectionV1> = true;
export const ContinuationSelectionV1_noAny: NoAny<W.ContinuationSelectionV1> = true;
export const ContinuationSelectionV1_exact: Exact<F.ContinuationSelectionV1, W.ContinuationSelectionV1> = true;
export const ContinuationSelectionV1_json: Json<W.ContinuationSelectionV1> = true;
export const ResumeFromHandoffPayloadV1_mutual: Mutual<F.ResumeFromHandoffPayloadV1, W.ResumeFromHandoffPayloadV1> = true;
export const ResumeFromHandoffPayloadV1_noAny: NoAny<W.ResumeFromHandoffPayloadV1> = true;
export const ResumeFromHandoffPayloadV1_exact: Exact<F.ResumeFromHandoffPayloadV1, W.ResumeFromHandoffPayloadV1> = true;
export const ResumeFromHandoffPayloadV1_json: Json<W.ResumeFromHandoffPayloadV1> = true;
export const ContinueTaskPayloadV1_mutual: Mutual<F.ContinueTaskPayloadV1, W.ContinueTaskPayloadV1> = true;
export const ContinueTaskPayloadV1_noAny: NoAny<W.ContinueTaskPayloadV1> = true;
export const ContinueTaskPayloadV1_exact: Exact<F.ContinueTaskPayloadV1, W.ContinueTaskPayloadV1> = true;
export const ContinueTaskPayloadV1_json: Json<W.ContinueTaskPayloadV1> = true;
export const RecoveryRetryPayloadV1_mutual: Mutual<F.RecoveryRetryPayloadV1, W.RecoveryRetryPayloadV1> = true;
export const RecoveryRetryPayloadV1_noAny: NoAny<W.RecoveryRetryPayloadV1> = true;
export const RecoveryRetryPayloadV1_exact: Exact<F.RecoveryRetryPayloadV1, W.RecoveryRetryPayloadV1> = true;
export const RecoveryRetryPayloadV1_json: Json<W.RecoveryRetryPayloadV1> = true;
export const RetryTaskPayloadV1_mutual: Mutual<F.RetryTaskPayloadV1, W.RetryTaskPayloadV1> = true;
export const RetryTaskPayloadV1_noAny: NoAny<W.RetryTaskPayloadV1> = true;
// RetryTaskPayloadV1: Exact waived: the server also declares agent, model, work, allowanceId.
export const RetryTaskPayloadV1_json: Json<W.RetryTaskPayloadV1> = true;
export const SettleUnknownUsagePayloadV1_mutual: Mutual<F.SettleUnknownUsagePayloadV1, W.SettleUnknownUsagePayloadV1> = true;
export const SettleUnknownUsagePayloadV1_noAny: NoAny<W.SettleUnknownUsagePayloadV1> = true;
export const SettleUnknownUsagePayloadV1_exact: Exact<F.SettleUnknownUsagePayloadV1, W.SettleUnknownUsagePayloadV1> = true;
export const SettleUnknownUsagePayloadV1_json: Json<W.SettleUnknownUsagePayloadV1> = true;
export const PreexistingFailureAnswerV1_mutual: Mutual<F.PreexistingFailureAnswerV1, W.PreexistingFailureAnswerV1> = true;
export const PreexistingFailureAnswerV1_noAny: NoAny<W.PreexistingFailureAnswerV1> = true;
export const PreexistingFailureAnswerV1_exact: Exact<F.PreexistingFailureAnswerV1, W.PreexistingFailureAnswerV1> = true;
export const PreexistingFailureAnswerV1_json: Json<W.PreexistingFailureAnswerV1> = true;
export const ProposalSetAgentPayloadV1_mutual: Mutual<F.ProposalSetAgentPayloadV1, W.ProposalSetAgentPayloadV1> = true;
export const ProposalSetAgentPayloadV1_noAny: NoAny<W.ProposalSetAgentPayloadV1> = true;
export const ProposalSetAgentPayloadV1_exact: Exact<F.ProposalSetAgentPayloadV1, W.ProposalSetAgentPayloadV1> = true;
export const ProposalSetAgentPayloadV1_json: Json<W.ProposalSetAgentPayloadV1> = true;
export const SetTaskLabelsPayloadV1_mutual: Mutual<F.SetTaskLabelsPayloadV1, W.SetTaskLabelsPayloadV1> = true;
export const SetTaskLabelsPayloadV1_noAny: NoAny<W.SetTaskLabelsPayloadV1> = true;
export const SetTaskLabelsPayloadV1_exact: Exact<F.SetTaskLabelsPayloadV1, W.SetTaskLabelsPayloadV1> = true;
export const SetTaskLabelsPayloadV1_json: Json<W.SetTaskLabelsPayloadV1> = true;
