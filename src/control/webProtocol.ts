import { acceptedIdeaShapesSchema, ideaShapeFindingSchema } from "./ideaCodeShapes.js";
import { MEMORY_NONE_REASONS } from "../memory/memoryState.js";
import { recoveryOfSchema, savedResultSourceEligibilitySchema } from "./savedResultProtocol.js";
import { budgetAmountSchema, operatorNoteSchema } from "./schema.js";
import { z } from "zod";
import { OPERATIONS, type OperationVerbName } from "../panel/operations.js";
import { usageSettlementSchema } from "./usageSettlementSchema.js";
import { agentSelectionSchema, amountSchema, canonicalTimestampSchema, commandEnvelopeSchema, contextWindowSchema, idSchema, panelPartialSelectionSchema, partialSelectionSchema, runFailureCauseSchema, safeInteger } from "./schema.js";
import { nonEmptyStoredLabelsSchema, storedLabelsSchema } from "./labels.js";
import { CLARITIES, DRAFT_STATES, IDEA_MAX_BYTES, REQUIREMENT_WAITING, ROUND_STATES, SCOPES, classPairSchema, classificationSchema, draftBodySchema, questionIdSchema, requirementExportSchema, roundBodySchema } from "./requirementSchemas.js";
import { LOOP_PLAN_IDS, loopInputsSchema, loopRecipeSchema, loopSkillsSchema, setupCommandsSchema } from "./loopPlans.js";
import { isTimeZone } from "./usageCalendar.js";
import { CHECK_KINDS, LOCKABLE_PATHS, globalChecksLayerSchema, integrationCheckLayerSchema, modelReviewLayerSchema, scheduledCheckSchema } from "./checks/settingsSchema.js";
import { FLOW_LOCKABLE_PATHS, FLOW_SETTING_FIELDS, flowsLayerSchema, globalFlowsLayerSchema } from "../flow/settingsSchema.js";
import { WORK_ITEM_CATEGORIES } from "./workItemCategory.js";
import { AWAITING_CONFIRM_CODES } from "./workHealth.js";
import { CORRECTION_KINDS } from "../corrections/schema.js";
import { pathPolicyMissesSchema } from "./pathPolicyMisses.js";
import { historyExpectationSchema } from "./historyExpectation.js";
export { historyExpectationSchema } from "./historyExpectation.js";
import { DECISION_IMPORTANCES } from "../ledger/types.js";
import { systemDebugSourceSchema } from "./systemDebugMark.js";
export { SYSTEM_DEBUG_SOURCE_KINDS, systemDebugSourceSchema } from "./systemDebugMark.js";
// Agent selection spec §12 I10 (plan-review P18): the selection/context/partial schemas are T7's, defined once
// in schema.ts; webProtocol.ts re-exports them so every downstream import can come from one wire module.
export { agentSelectionSchema, contextWindowSchema, panelPartialSelectionSchema, partialSelectionSchema } from "./schema.js";
/** Issue #98: what a requirement waits on after recovery-retry lifted its stop and queued no call (stopIntent.ts). */
// Tester #332: "settle" -- a landed run of the group (or of a debug group stacked on it) is still settling on the lane.
export const RECOVERY_WAITING_ON = ["answer", "consensus", "review", "call", "person", "settle"] as const;

const nonemptyString = z.string().min(1);
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const positiveSafeInteger = safeInteger.positive();
/** Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: a group's forecast (control/costForecast.ts GroupForecast). */
export const groupForecastSchema = z.object({ tokens: safeInteger.nonnegative(), basis: z.enum(["peers", "history", "intent-only"]) }).strict();
/** A group's cost reference (control/estimateHistory.ts CostReference): `meanTokens` only from five tasks (spec D4). */
export const costReferenceSchema = z.object({ tokens: positiveSafeInteger, activeMs: safeInteger.nonnegative().nullable(), n: positiveSafeInteger.nullable(), meanTokens: positiveSafeInteger.optional() }).strict();
const amountDimensionSchema = z.enum(["tokens", "activeMs", "attempts", "sessions"]);

function issue(ctx: z.RefinementCtx, path: PropertyKey[], message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: path as (string | number)[], message });
}

/** UTF-16 code unit order: the order every sorted set on the wire is checked in. A producer must not use localeCompare. */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function requireUnique<T>(values: readonly T[], key: (value: T) => string, ctx: z.RefinementCtx, path: PropertyKey[]): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    const id = key(value);
    if (seen.has(id)) issue(ctx, [...path, index], "duplicate-set-value");
    seen.add(id);
  });
}

function requireSortedUnique<T>(
  values: readonly T[],
  key: (value: T) => string,
  ctx: z.RefinementCtx,
  path: PropertyKey[],
): void {
  requireUnique(values, key, ctx, path);
  for (let index = 1; index < values.length; index += 1) {
    if (compareText(key(values[index - 1]), key(values[index])) >= 0) {
      issue(ctx, [...path, index], "set-not-canonically-sorted");
    }
  }
}

const sortedIdArraySchema = z.array(idSchema).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, []));
const sortedHashArraySchema = z.array(hashSchema).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, []));
const orderedUniqueNonemptyStringsSchema = z
  .array(nonemptyString)
  .min(1)
  .superRefine((values, ctx) => requireUnique(values, String, ctx, []));
// Agent selection spec §6.2 layer 1: an operator's own defaults document (agentSelection.ts's OperatorPreferences).
// Spec §3 I2: model is opaque to Orca; only ccloop's descriptor judges it (§4.1). Orca bounds length only.
const preferenceModelSchema = z.string().min(1).max(200);
export const operatorPreferencesSchema = z
  .object({
    defaultAgent: idSchema.optional(),
    perAgent: z.record(idSchema, z.object({ model: preferenceModelSchema.optional(), contextWindow: contextWindowSchema.optional() }).strict()),
    estimator: partialSelectionSchema.optional(),
    reconcile: partialSelectionSchema.optional(),
    // Checks spec 2026-10-22 §6.1: the agent the model review runs on; absent is defaultAgent.
    review: partialSelectionSchema.optional(),
  })
  .strict();
// Agent selection spec §6.2 (W6-20): a group's own selection layers, one per slot; a panel write replaces a whole layer.
export const groupAgentOverridesSchema = z
  .object({ worker: panelPartialSelectionSchema.optional(), estimator: panelPartialSelectionSchema.optional(), reconcile: panelPartialSelectionSchema.optional() })
  .strict();
const sortedDimensionsSchema = z
  .array(amountDimensionSchema)
  .superRefine((values, ctx) => requireSortedUnique(values, String, ctx, []));

export const webWorkKindSchema = z.enum(["budget-estimate", "task", "handoff", "goal-review"]);
export const profileBindingSchema = z.object({ profileId: idSchema, profileHash: hashSchema }).strict();

const requestBoundProofDescriptorSchema = z
  .object({
    scheme: z.literal("adapter-request-bound-v1"),
    version: nonemptyString,
    workDimensions: sortedDimensionsSchema,
    handoffDimensions: sortedDimensionsSchema,
    evidenceKind: nonemptyString,
  })
  .strict();

const tokenizerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), tokenizerId: nonemptyString, tokenizerVersion: nonemptyString }).strict(),
  z
    .object({
      kind: z.literal("utf8-upper-bound"),
      numerator: positiveSafeInteger,
      denominator: positiveSafeInteger,
      proofRef: nonemptyString,
    })
    .strict(),
]);

export const capabilityViewSchema = z
  .object({
    usageObservation: z.enum(["realtime", "phase-end", "unavailable"]),
    budgetEnforcement: z.enum(["bounded", "soft", "unavailable"]),
    contextObservation: z.enum(["realtime", "phase-end", "unavailable"]),
    handoffControl: z.enum(["durable", "phase-end", "unavailable"]),
    handoffExecution: z.enum(["mechanical-in-run-v1", "model-assisted-v1"]).nullable(),
    contextWindowTokens: positiveSafeInteger.nullable(),
    requestBoundProof: requestBoundProofDescriptorSchema.nullable(),
  })
  .strict();

// Agent selection spec §6.3: where each resolved field came from (agentSelection.ts's ProvenanceSource).
export const provenanceSourceSchema = z.enum([
  "operator", "operator-estimator", "operator-reconcile", "group", "group-estimator", "group-reconcile", "task", "operator-agent", "descriptor",
  // Ruling review R7: the plan file's half of each level, below the panel's (which keeps the older names).
  "group-plan", "group-primary", "group-reconcile-plan", "task-plan",
  // Quota failover spec 2026-11-03 §8: an installation orca-auto switched a task to after a quota failure.
  "failover",
]);
export const selectionProvenanceSchema = z
  .object({ agent: provenanceSourceSchema, model: provenanceSourceSchema, contextWindow: provenanceSourceSchema })
  .strict();
// Spec §6.4 / §12 I5: one frozen slot -- what was asked, where each field came from, and ccloop's capabilities-v3 answer.
export const frozenSlotSchema = z
  .object({
    partial: partialSelectionSchema,
    provenance: selectionProvenanceSchema,
    selection: agentSelectionSchema,
    configHash: hashSchema,
    timeoutMs: positiveSafeInteger.max(2_147_483_647),
    killGraceMs: safeInteger.max(60_000),
    capabilities: capabilityViewSchema,
    // ccloop declared-context-window spec 2026-10-21 §2.3 (#70): the window is the installation's declared value. Optional,
    // so every slot stored before it (and every slot whose window is the catalog's) still parses.
    contextWindowSource: z.literal("installation-declared").optional(),
  })
  .strict();
// Agent selection spec §6.4 step 4: what confirmation froze onto one task's work item, and what its runs carry.
export const frozenTaskAgentSchema = z
  .object({
    taskId: idSchema,
    agent: agentSelectionSchema,
    agentProvenance: selectionProvenanceSchema,
    configHash: hashSchema,
    timeoutMs: positiveSafeInteger.max(2_147_483_647),
    killGraceMs: safeInteger.max(60_000),
    agentCapabilities: capabilityViewSchema,
  })
  .strict();

const declaredCapabilitiesSchema = capabilityViewSchema.extend({
  handoffExecution: z.enum(["mechanical-in-run-v1", "model-assisted-v1"]),
}).strict();

// Agent selection spec §4.6 / §5: the protocol-2 capabilities payload is gone. `control capabilities`
// answers protocol 3 (a table view, or one selection's resolution whose `capabilities` is this view with
// no protocol tag); those response schemas live with the port that parses them (ccloopPort.ts).

// Agent selection spec §6.5 (human ruling "同意删"): profile v2 drops the adapter identity fields -- which agent and
// which model are the frozen selection's now, and capabilities come from ccloop's answer for that selection (spec
// §3 I3), intersected with this declaration per (profile, selection). So the codex-only phase-end/soft rule is gone.
export const executionProfileSnapshotSchema = z
  .object({
    schema: z.literal("orca-execution-profile-snapshot-v2"),
    profile: z
      .object({
        profileId: idSchema,
        allowedWorkKinds: z
          .array(webWorkKindSchema)
          .min(1)
          .superRefine((values, ctx) => requireSortedUnique(values, String, ctx, [])),
        contextTokenizer: z.object({ tokenizerId: nonemptyString, tokenizerVersion: nonemptyString }).strict().nullable(),
        workMaxOutputTokens: positiveSafeInteger.nullable(),
        capabilities: declaredCapabilitiesSchema,
        // #381 (session 3ba26002, human rulings 2-3): every field is optional. instructionVersion and schemaVersion are
        // read but decided by Orca (the newest it holds); the other three default when absent (estimatorCompatibility.ts
        // estimatorSettings). The block is out of the binding hash (profiles.ts profileBindingHash).
        estimatorPreflight: z
          .object({
            instructionVersion: nonemptyString.optional(),
            schemaVersion: z.literal("budget-estimate-v1").optional(),
            maxOutputTokens: positiveSafeInteger.optional(),
            framingTokenOverhead: safeInteger.optional(),
            tokenizer: tokenizerSchema.optional(),
          })
          .strict()
          .nullable()
          // #381 review (controller ruling on the human's 「先按你的建议执行」): an absent key means Orca's defaults; null opts out.
          .optional(),
      })
      .strict(),
    resolved: z
      .object({
        proofDocumentContentHashes: sortedHashArraySchema,
        tokenizerArtifactHashes: z.array(
          z.object({ purpose: z.enum(["context", "estimator"]), contentHash: hashSchema }).strict(),
        ),
        secretValueHashes: z.array(z.object({ name: nonemptyString, valueHash: hashSchema }).strict()),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const { profile, resolved } = value;
    const observesContext = profile.capabilities.contextObservation !== "unavailable";
    if (observesContext !== (profile.contextTokenizer !== null)) {
      issue(ctx, ["profile", "contextTokenizer"], "context-tokenizer-capability-mismatch");
    }
    const doesTaskWork = profile.allowedWorkKinds.includes("task");
    if (doesTaskWork !== (profile.workMaxOutputTokens !== null)) {
      issue(ctx, ["profile", "workMaxOutputTokens"], "work-output-limit-kind-mismatch");
    }
    requireSortedUnique(resolved.tokenizerArtifactHashes, (entry) => entry.purpose, ctx, ["resolved", "tokenizerArtifactHashes"]);
    requireSortedUnique(resolved.secretValueHashes, (entry) => entry.name, ctx, ["resolved", "secretValueHashes"]);
    const expectedPurposes: string[] = [];
    if (profile.contextTokenizer !== null) expectedPurposes.push("context");
    if (profile.estimatorPreflight?.tokenizer?.kind === "exact") expectedPurposes.push("estimator");
    const actualPurposes = resolved.tokenizerArtifactHashes.map((entry) => entry.purpose);
    if (expectedPurposes.join("\0") !== actualPurposes.join("\0")) {
      issue(ctx, ["resolved", "tokenizerArtifactHashes"], "tokenizer-artifact-set-mismatch");
    }
  });

export const requestBoundProofArtifactSchema = z
  .object({
    schema: z.literal("orca-request-bound-proof-v1"),
    phase: z.enum(["estimate", "work", "handoff"]),
    runId: idSchema,
    generation: positiveSafeInteger,
    providerAttemptOrdinal: positiveSafeInteger,
    startEnvelopeHash: hashSchema,
    derivedContractHash: hashSchema,
    profileId: idSchema,
    profileHash: hashSchema,
    proofScheme: z.literal("adapter-request-bound-v1"),
    proofVersion: nonemptyString,
    requestLimits: z
      .object({
        tokens: safeInteger.nullable(),
        activeMs: safeInteger.nullable(),
        attempts: safeInteger.nullable(),
        sessions: safeInteger.nullable(),
      })
      .strict(),
    boundedDimensions: sortedDimensionsSchema,
    evidenceKind: nonemptyString,
    providerStartForbiddenUntilVerified: z.literal(true),
  })
  .strict()
  .superRefine((value, ctx) => {
    const bounded = new Set(value.boundedDimensions);
    (["tokens", "activeMs", "attempts", "sessions"] as const).forEach((dimension) => {
      if (bounded.has(dimension) !== (value.requestLimits[dimension] !== null)) {
        issue(ctx, ["requestLimits", dimension], "request-limit-dimension-mismatch");
      }
    });
    if (value.requestLimits.attempts !== null && value.requestLimits.attempts !== 1) {
      issue(ctx, ["requestLimits", "attempts"], "request-attempt-limit-must-be-one");
    }
    if (value.requestLimits.sessions !== null && ![0, 1].includes(value.requestLimits.sessions)) {
      issue(ctx, ["requestLimits", "sessions"], "request-session-limit-must-be-zero-or-one");
    }
  });

const proofPhaseSchema = z.enum(["estimate", "work", "handoff"]);

export const proofAcceptedRecordSchema = z
  .object({
    schema: z.literal("orca-proof-accepted-v1"),
    runId: idSchema,
    generation: positiveSafeInteger,
    phase: proofPhaseSchema,
    providerAttemptOrdinal: positiveSafeInteger,
    artifactHash: hashSchema,
    dispatchEnvelopeHash: hashSchema,
    acceptedAt: canonicalTimestampSchema,
  })
  .strict();
export type ProofAcceptedRecordV1 = z.infer<typeof proofAcceptedRecordSchema>;

export const providerStartMarkerSchema = z
  .object({
    schema: z.literal("orca-provider-start-v1"),
    runId: idSchema,
    generation: positiveSafeInteger,
    phase: proofPhaseSchema,
    artifactHash: hashSchema.nullable(),
    dispatchEnvelopeHash: hashSchema,
    providerAttemptOrdinal: positiveSafeInteger,
    startedAt: canonicalTimestampSchema,
  })
  .strict();
export type ProviderStartMarkerV1 = z.infer<typeof providerStartMarkerSchema>;

export const noProviderStartProofSchema = z
  .object({
    schema: z.literal("orca-no-provider-start-v1"),
    runId: idSchema,
    generation: positiveSafeInteger,
    phase: proofPhaseSchema,
    providerAttemptOrdinal: positiveSafeInteger,
    artifactHash: hashSchema.nullable(),
    dispatchEnvelopeHash: hashSchema,
    adapterExecutionId: nonemptyString,
    providerInvoked: z.literal(false),
    terminalObservationHash: hashSchema,
    stopProofHash: hashSchema,
    observedAt: canonicalTimestampSchema,
  })
  .strict();
export type NoProviderStartProofV1 = z.infer<typeof noProviderStartProofSchema>;

export const adapterTerminalObservationSchema = z
  .object({
    schema: z.literal("orca-adapter-terminal-observation-v1"),
    adapterExecutionId: nonemptyString,
    runId: idSchema,
    generation: positiveSafeInteger,
    phase: proofPhaseSchema,
    providerAttemptOrdinal: positiveSafeInteger,
    state: z.literal("exited-before-provider"),
    exitCode: z.number().int().nullable(),
    signal: z.string().nullable(),
    finalJournalHash: hashSchema,
    observedAt: canonicalTimestampSchema,
  })
  .strict();

export const adapterStopProofSchema = z
  .object({
    schema: z.literal("orca-adapter-stop-proof-v1"),
    adapterExecutionId: nonemptyString,
    runId: idSchema,
    generation: positiveSafeInteger,
    phase: proofPhaseSchema,
    providerAttemptOrdinal: positiveSafeInteger,
    providerStartMarkerPresent: z.literal(false),
    processGroupStopped: z.literal(true),
    finalJournalHash: hashSchema,
    stoppedAt: canonicalTimestampSchema,
  })
  .strict();

// workerSessionOrdinal must equal 1 and sequence must be the next accepted value; those
// cross-record checks live in the observation handler so they surface as `context-observation-invalid`.
export const contextObservationSchema = z
  .object({
    schema: z.literal("orca-context-observation-v1"),
    runId: idSchema,
    generation: positiveSafeInteger,
    workerSessionOrdinal: safeInteger,
    sequence: positiveSafeInteger,
    occupiedInputTokens: safeInteger,
    requestMaxOutputTokens: positiveSafeInteger,
    tokenizerId: nonemptyString,
    tokenizerVersion: nonemptyString,
    observedAt: canonicalTimestampSchema,
  })
  .strict();
export type ContextObservationV1 = z.infer<typeof contextObservationSchema>;

export const dispatchEnvelopeSchema = z
  .object({
    schema: z.literal("orca-dispatch-envelope-v1"),
    phase: z.enum(["estimate", "work", "handoff", "single-call"]),
    /** N1 DR1: what a `single-call` phase claim is for; an estimate's stored envelope has none. Flow engine §6.2: a flow run's. */
    purpose: z.enum(["clarify", "split", "flow-draft", "flow-review", "flow-ask", "rerun-proposal", "feedback-triage", "quota-probe", "no-change-judge", "requirement-review"]).optional(),
    groupId: idSchema,
    workItemId: idSchema,
    runId: idSchema,
    generation: positiveSafeInteger,
    claimIdentity: nonemptyString,
    ownerTokenHash: hashSchema,
    continuationIntentId: idSchema.nullable(),
    claimOrdinal: positiveSafeInteger.nullable(),
    derivedContractHash: hashSchema,
    grants: z.object({ work: budgetAmountSchema, handoff: amountSchema }).strict(),
    profiles: z
      .object({ estimator: profileBindingSchema.nullable(), worker: profileBindingSchema.nullable(), handoff: profileBindingSchema.nullable() })
      .strict(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const populated = (Object.entries(value.profiles) as ["estimator" | "worker" | "handoff", unknown][])
      .filter(([, binding]) => binding !== null)
      .map(([slot]) => slot);
    // N1 spec §5.1: a `single-call` claim is held to an estimate's rules (the existing issue strings, byte for byte).
    const singleCall = value.phase === "estimate" || value.phase === "single-call";
    const expected = singleCall ? ["estimator"] : value.phase === "handoff" ? ["handoff"] : ["worker", "handoff"];
    if (populated.join("\0") !== expected.join("\0")) issue(ctx, ["profiles"], "dispatch-profile-slot-mismatch");
    if (singleCall && value.claimOrdinal !== null) issue(ctx, ["claimOrdinal"], "estimate-claim-ordinal-must-be-null");
    if (singleCall && Object.values(value.grants.handoff).some((amount) => amount !== 0)) {
      issue(ctx, ["grants", "handoff"], "estimate-handoff-grant-must-be-zero");
    }
    if (!singleCall && value.claimOrdinal === null) {
      issue(ctx, ["claimOrdinal"], "phase-claim-ordinal-required");
    }
    // N1 DR1: a purpose is named exactly when the phase is "single-call"; an estimate's stored envelope has none.
    if ((value.phase === "single-call") !== (value.purpose !== undefined)) issue(ctx, ["purpose"], "single-call-purpose-mismatch");
    if (value.phase !== "work" && value.continuationIntentId !== null) {
      issue(ctx, ["continuationIntentId"], "continuation-only-valid-for-work");
    }
  });

const effectiveEstimatorCapabilitiesSchema = z
  .object({
    contextWindowTokens: positiveSafeInteger,
    usageObservation: z.enum(["realtime", "phase-end", "unavailable"]),
    budgetEnforcement: z.enum(["bounded", "soft", "unavailable"]),
    contextObservation: z.enum(["realtime", "phase-end", "unavailable"]),
  })
  .strict();

export const estimateExecutionContractSchema = z
  .object({
    schema: z.literal("orca-estimate-execution-contract-v1"),
    requestHash: hashSchema,
    grant: amountSchema,
    profile: profileBindingSchema,
    estimatorCapabilities: effectiveEstimatorCapabilitiesSchema,
    instructionVersion: nonemptyString,
    responseSchemaVersion: z.literal("budget-estimate-v1"),
    tokenizer: tokenizerSchema,
    framingTokenOverhead: safeInteger,
    maxOutputTokens: positiveSafeInteger,
    // Estimate-usable-answer spec §4.3: present only on an automatic retry's contract.
    retryProblems: z.array(nonemptyString.max(200)).min(1).max(20).optional(),
  })
  .strict();

export const controlPlanSchema = z
  .object({
    schema: z.literal("orca-control-plan-v1"),
    repoId: idSchema,
    planId: idSchema,
    goal: nonemptyString,
    successConditions: orderedUniqueNonemptyStringsSchema,
    // Agent selection spec §6.2: the plan's group layers; absent keys stay absent. Controller ruling R7: a plan
    // names no estimator selection (the import-time estimator slot is the operator's; a group's comes from the panel).
    agent: partialSelectionSchema.optional(),
    reconcileAgent: partialSelectionSchema.optional(),
    tasks: z.array(
      z
        .object({
          taskId: idSchema,
          dependencyTaskIds: sortedIdArraySchema,
          targetVersion: positiveSafeInteger,
          // Agent selection spec §6.2 / §12 I3: a plan carries no configHash; confirmation freezes ccloop's.
          agent: partialSelectionSchema.optional(),
          // Labels and progress spec §2.3: optional, format only, never empty -- a label-free plan's archive bytes and
          // planHash stay what they were. Never `.default([])`: every archive re-parses to its own bytes (queries.ts,
          // executionSnapshot.ts, estimator.ts), and a default would turn every older group recovery-blocked.
          labels: nonEmptyStoredLabelsSchema.optional(),
          // Loop plans spec §3.3 (R12): the recipe a loop task was expanded from, inside the entry planHash covers. Optional
          // and never defaulted, for the reason given for labels above.
          loop: loopRecipeSchema.optional(),
          originalContractHash: hashSchema,
          originalContractCanonicalJson: nonemptyString,
        })
        .strict(),
    ),
  })
  .strict()
  .superRefine((value, ctx) => requireSortedUnique(value.tasks, (task) => task.taskId, ctx, ["tasks"]));

export const fieldProvenanceSchema = z
  .object({ provenance: z.enum(["complex-1m-default", "model", "human", "system"]), estimateId: idSchema.nullable() })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.provenance === "model") !== (value.estimateId !== null)) issue(ctx, ["estimateId"], "estimate-provenance-mismatch");
  });

export const amountProvenanceSchema = z
  .object({
    tokens: fieldProvenanceSchema,
    activeMs: fieldProvenanceSchema,
    attempts: fieldProvenanceSchema,
    sessions: fieldProvenanceSchema,
  })
  .strict();

const executionAllocationSchema = z
  .object({
    ownerKind: z.enum(["task", "goal-review", "reserve"]),
    ownerId: nonemptyString,
    bucket: z.enum(["work", "handoff", "review", "reserve"]),
    amount: budgetAmountSchema,
    fieldProvenance: amountProvenanceSchema,
  })
  .strict();

export const executionSnapshotSchema = z
  .object({
    schema: z.literal("orca-execution-snapshot-v2"),
    groupId: idSchema,
    planHash: hashSchema,
    graphVersion: positiveSafeInteger,
    proposalVersion: positiveSafeInteger,
    groupLimit: budgetAmountSchema,
    budgetMode: z.enum(["strict", "soft"]),
    contextPolicy: z.object({ handoffAtContextTokens: positiveSafeInteger.nullable() }).strict(),
    profiles: z
      .object({ estimator: profileBindingSchema.nullable(), worker: profileBindingSchema, handoff: profileBindingSchema, goalReview: profileBindingSchema })
      .strict(),
    allocations: z.array(executionAllocationSchema),
    derivedContracts: z.array(z.object({ taskId: idSchema, derivedContractHash: hashSchema }).strict()),
    // Agent selection spec §6.4 step 4 (§12 I3): each task's frozen selection and the group's reconcile slot.
    agents: z.object({ tasks: z.array(frozenTaskAgentSchema), reconcile: frozenSlotSchema }).strict(),
    // Syncskill integration spec §10.5: each task's frozen skill set (profile null for a task that named its skills).
    // Optional and never empty: a group without skills has no key, so its snapshot bytes and hash are unchanged.
    skills: z.array(z.object({ taskId: idSchema, profile: nonemptyString.nullable(), names: z.array(nonemptyString).min(1) }).strict()).min(1).optional(),
    // Off-plan writes spec W2 (plan Task 3): each v4 task's parallel siblings' claims, frozen at confirm and denied in its
    // derived contract. `repoKey` is the receiving task's (null: its primary). Optional and never empty, as `skills` is.
    offPlan: z.array(z.object({
      taskId: idSchema,
      siblings: z.array(z.object({
        siblingId: idSchema,
        claims: z.array(z.object({ repoKey: nonemptyString.nullable(), path: nonemptyString }).strict()).min(1),
      }).strict()).min(1),
    }).strict()).min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    requireSortedUnique(value.derivedContracts, (contract) => contract.taskId, ctx, ["derivedContracts"]);
    if (value.skills !== undefined) {
      requireSortedUnique(value.skills, (entry) => entry.taskId, ctx, ["skills"]);
      const contracted = new Set(value.derivedContracts.map((contract) => contract.taskId));
      value.skills.forEach((entry, index) => { if (!contracted.has(entry.taskId)) issue(ctx, ["skills", index, "taskId"], "skills-task-unknown"); });
    }
    if (value.offPlan !== undefined) {
      requireSortedUnique(value.offPlan, (entry) => entry.taskId, ctx, ["offPlan"]);
      const contracted = new Set(value.derivedContracts.map((contract) => contract.taskId));
      value.offPlan.forEach((entry, index) => {
        if (!contracted.has(entry.taskId)) issue(ctx, ["offPlan", index, "taskId"], "off-plan-task-unknown");
        requireSortedUnique(entry.siblings, (sibling) => sibling.siblingId, ctx, ["offPlan", index, "siblings"]);
      });
    }
    requireSortedUnique(value.agents.tasks, (task) => task.taskId, ctx, ["agents", "tasks"]);
    if (value.agents.tasks.map((task) => task.taskId).join("\0") !== value.derivedContracts.map((contract) => contract.taskId).join("\0")) {
      issue(ctx, ["agents", "tasks"], "agent-task-set-mismatch");
    }
    requireSortedUnique(
      value.allocations,
      (allocation) => `${allocation.ownerKind}\0${allocation.ownerId}\0${allocation.bucket}`,
      ctx,
      ["allocations"],
    );
    const taskIds = new Set(value.derivedContracts.map((contract) => contract.taskId));
    const seenTaskBuckets = new Set<string>();
    let goalReviews = 0;
    let reserves = 0;
    value.allocations.forEach((allocation, index) => {
      const provenanceValues = Object.values(allocation.fieldProvenance).map((field) => field.provenance);
      if (allocation.ownerKind === "task") {
        if (!taskIds.has(allocation.ownerId) || !["work", "handoff"].includes(allocation.bucket)) {
          issue(ctx, ["allocations", index], "invalid-task-allocation");
        }
        if (provenanceValues.includes("system")) issue(ctx, ["allocations", index, "fieldProvenance"], "invalid-editable-provenance");
        seenTaskBuckets.add(`${allocation.ownerId}\0${allocation.bucket}`);
      } else if (allocation.ownerKind === "goal-review") {
        goalReviews += 1;
        if (allocation.ownerId !== `${value.groupId}:goal-review` || allocation.bucket !== "review") {
          issue(ctx, ["allocations", index], "invalid-goal-review-allocation");
        }
        if (provenanceValues.includes("system")) issue(ctx, ["allocations", index, "fieldProvenance"], "invalid-editable-provenance");
      } else {
        reserves += 1;
        if (allocation.ownerId !== `${value.groupId}:reserve` || allocation.bucket !== "reserve") {
          issue(ctx, ["allocations", index], "invalid-reserve-allocation");
        }
        if (provenanceValues.some((provenance) => provenance !== "system")) {
          issue(ctx, ["allocations", index, "fieldProvenance"], "invalid-system-provenance");
        }
      }
    });
    for (const taskId of taskIds) {
      for (const bucket of ["work", "handoff"]) {
        if (!seenTaskBuckets.has(`${taskId}\0${bucket}`)) issue(ctx, ["allocations"], "missing-task-allocation");
      }
    }
    if (goalReviews !== 1) issue(ctx, ["allocations"], "goal-review-allocation-count");
    if (reserves !== 1) issue(ctx, ["allocations"], "reserve-allocation-count");
  });

export const budgetEstimateRequestSchema = z
  .object({
    schema: z.literal("budget-estimate-request-v1"),
    planHash: hashSchema,
    planSnapshotCanonicalJson: nonemptyString,
    estimatorProfile: profileBindingSchema,
    estimatorCapabilities: effectiveEstimatorCapabilitiesSchema,
    responseSchemaVersion: z.literal("budget-estimate-v1"),
    instructionVersion: nonemptyString,
  })
  .strict();

/** One task entry of a budget estimate; estimateRepair judges entries one by one with it. */
export const budgetEstimateTaskSchema = z
  .object({
    taskId: idSchema,
    complexity: z.enum(["S", "M", "L", "XL"]),
    confidence: z.enum(["low", "medium", "high"]),
    work: amountSchema,
    handoff: amountSchema,
    rationale: nonemptyString,
    assumptions: orderedUniqueNonemptyStringsSchema,
  })
  .strict();

export const budgetEstimateSchema = z
  .object({
    schema: z.literal("budget-estimate-v1"),
    planHash: hashSchema,
    tasks: z.array(budgetEstimateTaskSchema),
    goalReviewReserve: amountSchema,
    groupRationale: nonemptyString,
  })
  .strict()
  .superRefine((value, ctx) => requireSortedUnique(value.tasks, (task) => task.taskId, ctx, ["tasks"]));

// S1 batch 2d (#644): the verb enum is derived from the operation descriptor rather than hand-listed here.
//
// `OPERATIONS` carries the 97 route-bearing verbs; the three escape-hatch verbs have an access tier and no route, so they
// are named once, beside the other escape-hatch bookkeeping (registry.ts's ESCAPE_HATCH_ONLY). The old hand list was 100
// lines beside a 100-line hand union in this same file. `commandVerbSchema` must stay a value whose `options` is the full
// list -- the raw/effective unions and the panel's dispatch both read it.
/** The 97 descriptor verbs, in descriptor order, typed as the descriptor's literal union so the enum stays literal. */
const ROUTE_VERBS: OperationVerbName[] = OPERATIONS.rows.map((row) => row.verb as OperationVerbName);

const ESCAPE_HATCH_VERBS = ["settle-approximate-usage", "shutdown", "system-debug-open"] as const;
export const commandVerbSchema = z.enum([
  ...ROUTE_VERBS,
  ...ESCAPE_HATCH_VERBS,
] as unknown as [OperationVerbName | "settle-approximate-usage" | "shutdown" | "system-debug-open", ...(OperationVerbName | "settle-approximate-usage" | "shutdown" | "system-debug-open")[]]);
const repositoryCommandTargetSchema = z.object({ kind: z.literal("repository"), repoId: idSchema }).strict();
// Agent selection spec §6.2 / §12 I10: an operator-scoped setting, keyed like the actor that sets it.
const operatorCommandTargetSchema = z.object({ kind: z.literal("operator"), operatorId: nonemptyString }).strict();
// Accounts spec §6.1, D5: the spend settings (caps and the usage calendar) are one scope with one revision.
const spendCommandTargetSchema = z.object({ kind: z.literal("spend") }).strict();
// Debug task plan Task 11 (controller's call 6): the corrections store is one scope with constant revision 0 (no CAS);
// a duplicate is the store's own `again` check.
const correctionsCommandTargetSchema = z.object({ kind: z.literal("corrections") }).strict();
// Kanban spec 2026-10-20 §3.2: the orchestration settings (running-group cap) are one scope with one revision.
const orchestrationCommandTargetSchema = z.object({ kind: z.literal("orchestration") }).strict();
// Checks spec 2026-10-22 §4.1: a check setting lives in the project layer (repository) or the global one (@orchestration).
const checkSettingsTargetSchema = z.discriminatedUnion("kind", [repositoryCommandTargetSchema, orchestrationCommandTargetSchema]);
// Flow engine spec §14.2 (writer's call, as the corrections scope): every flow verb is one scope with constant revision 0;
// the kernel's own checks (a message deduped by its command id, a plan by its number, a record by its state) guard it.
const flowsCommandTargetSchema = z.object({ kind: z.literal("flows") }).strict();
// Scheduled flows and groups plan B2: the plan library is one scope with constant revision 0 (as `@flows`); its writes are
// guarded by their own checks (an entry id is unique, versions are append-only). A schedule is its own scope, its
// revision the `schedules` row's (0 while there is none).
const planLibraryCommandTargetSchema = z.object({ kind: z.literal("plan-library") }).strict();
const scheduleCommandTargetSchema = z.object({ kind: z.literal("schedule"), scheduleId: idSchema }).strict();

export const commandTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("group"), groupId: idSchema }).strict(),
  z.object({ kind: z.literal("task"), groupId: idSchema, taskId: idSchema }).strict(),
  z.object({ kind: z.literal("run"), groupId: idSchema, runId: idSchema }).strict(),
  z.object({ kind: z.literal("global"), epoch: nonemptyString }).strict(),
  repositoryCommandTargetSchema,
  operatorCommandTargetSchema,
  spendCommandTargetSchema,
  correctionsCommandTargetSchema,
  orchestrationCommandTargetSchema,
  flowsCommandTargetSchema,
  planLibraryCommandTargetSchema,
  scheduleCommandTargetSchema,
]);

export const emptyPayloadSchema = z.object({}).strict();
// Issue #419 (lifecycle): `derived: true` makes archive-group a one-shot cleanup of the target parent's derived
// criteria-review judges; the parent itself is left untouched. Absent for a normal archive.
export const archiveGroupPayloadSchema = z.object({ derived: z.literal(true).optional() }).strict();
// Scheduled flows and groups spec §5.5, §9.1 (plan B4): a registered plan (`planId`) or a pinned library version
// (`libraryEntry`), exactly one; `tokenLimit` (the group limit's tokens; null = unlimited) and `integration` (the group's
// scheme; null = keep) only with `libraryEntry`. Absent fields add no bytes, so a planId import hashes as before.
const libraryEntryRefSchema = z.object({ entryId: idSchema, sha256: hashSchema }).strict();
const importSourceFields = {
  planId: idSchema.optional(),
  libraryEntry: libraryEntryRefSchema.optional(),
  tokenLimit: safeInteger.positive().nullable().optional(),
  integration: z.lazy(() => integrationSchemeSchema).nullable().optional(),
};
function refineImportSource(value: { planId?: unknown; libraryEntry?: unknown; tokenLimit?: unknown; integration?: unknown }, ctx: z.RefinementCtx): void {
  if ((value.planId === undefined) === (value.libraryEntry === undefined)) issue(ctx, ["planId"], "plan-id-or-library-entry-required");
  if (value.libraryEntry === undefined && (value.tokenLimit !== undefined || value.integration !== undefined)) issue(ctx, ["libraryEntry"], "library-entry-required");
}
export const importPlanPayloadSchema = z
  .object({
    groupId: idSchema,
    repoId: idSchema,
    ...importSourceFields,
    estimatorProfileId: idSchema.optional(),
    estimatorProfileHash: hashSchema.optional(),
    estimateMode: z.enum(["strict", "soft"]).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.estimatorProfileId === undefined) !== (value.estimatorProfileHash === undefined)) {
      issue(ctx, ["estimatorProfileHash"], "estimator-profile-id-hash-pair-required");
    }
    refineImportSource(value, ctx);
  });
// Scheduled flows and groups spec §5.3, §11.1: the library verbs' payloads. A save names Orca's own data (a group's
// archived plan, or a requirement's stored split with the hash the person saw); an import carries the document itself
// (the panel never reads a path) and where it came from.
const libraryNameSchema = z.string().min(1).max(200);
export const planLibrarySavePayloadSchema = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("group"), groupId: idSchema }).strict(),
    z.object({ kind: z.literal("requirement-draft"), groupId: idSchema, draftNo: safeInteger.positive(), draftHash: hashSchema }).strict(),
  ]),
  name: libraryNameSchema,
  entryId: idSchema.optional(),
}).strict();
export const planLibraryImportPayloadSchema = z.object({
  projectId: idSchema,
  name: libraryNameSchema,
  entryId: idSchema.optional(),
  doc: z.unknown(),
  provenance: z.object({ fileName: z.string().min(1).max(255), fileSha256: hashSchema, format: z.enum(["orca-plan-v1", "scheduler-plan-file"]) }).strict(),
}).strict();
export const planLibraryArchivePayloadSchema = z.object({ entryId: idSchema }).strict();
export const handoffStopPayloadSchema = z.object({ handoffDeadlineAt: canonicalTimestampSchema.optional() }).strict();
export const resumeFromHandoffPayloadSchema = z
  .object({
    // #226 (ii): each continued task may carry the operator's note into its continuation run (live transcript spec §10.5.2).
    selections: z.array(z.object({ taskId: idSchema, predecessorRunId: idSchema, checkpointId: idSchema, operatorNote: operatorNoteSchema.optional() }).strict()),
  })
  .strict()
  .superRefine((value, ctx) => requireUnique(value.selections, (selection) => selection.taskId, ctx, ["selections"]));
// #226 (ii): the operator's note for the continuation run, delivered as the start envelope's work.operatorNote.
export const continueTaskPayloadSchema = z.object({ predecessorRunId: idSchema, checkpointId: idSchema, operatorNote: operatorNoteSchema.optional() }).strict();
// Tester follow-up G Part 5 (ccloop C3 bounds a note at 1..2048 UTF-8 bytes): the note itself, nothing else.
export const addLiveNotePayloadSchema = z.object({ text: z.string().min(1).refine((text) => Buffer.byteLength(text, "utf8") <= 2048, { message: "over-2048-utf8-bytes" }) }).strict();
/** Tester follow-up G spec §2.5: a person's or an orchestrating agent's decision on a task waiting at its pause line. */
export const usagePauseDecidePayloadSchema = z.object({ decision: z.enum(["continue", "stop"]), note: operatorNoteSchema.optional() }).strict();
export const recoveryRetryPayloadSchema = z.discriminatedUnion("scope", [
  // Spec 2026-10-27 single-call unknown usage §9 R1: a single call blocked on unknown usage is retried only with its grant's charge acknowledged.
  // Tester follow-up F §2 (#116, ledger C3): or with the call's observed floor charged instead (singleCallSettlement.ts).
  z.object({ scope: z.literal("run"), runId: idSchema, acknowledge: z.enum(["charge-remaining-grant", "charge-observed-floor"]).optional() }).strict(),
  z.object({ scope: z.literal("group"), groupId: idSchema }).strict(),
]);
// Issue fixes spec §4.2(2): start a task again whose current run ccloop ended failed. Group target; the task is named here.
// CLI v2 spec §14 R2: `runId`, when present, is the run the sender saw failing; refused task-run-moved unless it is current.
// Quota failover spec 2026-11-03 §8: `agent` retries the task on another installation (the switch is recorded on the task).
// Retry work top-up spec 2026-11-06 §2 "The command": `work` adds to the task's authored work ceiling for the retried run and
// every later run (an append-only row, workTopUp.ts). Each dimension a non-negative safe integer or omitted (= 0); an
// all-zero or empty `work` reaches the apply so its refusal (retry-top-up-empty) is booked.
export const retryTopUpWorkSchema = z.object({ tokens: safeInteger.optional(), activeMs: safeInteger.optional(), attempts: safeInteger.optional(), sessions: safeInteger.optional() }).strict();
// Tester follow-up G §6.3 (#189): `allowanceId` names the group path allowance an Orca retry acts under (only with allowObservedPaths).
// Off-plan writes W4 (#346): `after` orders the task after one of its frozen parallel siblings and drops that sibling's claims.
// Tester #368 (b): `model` -- the retry's model, on `agent` or the task's own installation (webService.ts retryTaskOnAgent).
export const retryTaskPayloadSchema = z.object({ taskId: idSchema, runId: idSchema.optional(), agent: idSchema.optional(), model: z.string().min(1).max(200).optional(), work: retryTopUpWorkSchema.optional(), allowObservedPaths: z.literal(true).optional(), allowanceId: idSchema.optional(), after: idSchema.optional() }).strict();
// Tester follow-up F §2 (#116, ledger C3): `charge-observed-floor` books ccloop's observed floor of a finite remainder, approximate.
export const settleUnknownUsagePayloadSchema = z.object({ taskId: idSchema, runId: idSchema, generation: positiveSafeInteger, acknowledge: z.enum(["charge-remaining-grant", "release-unmetered", "release-known-zero", "charge-observed-floor"]) }).strict();
export const settleApproximateUsagePayloadSchema = z.object({ taskId: idSchema, runId: idSchema, generation: positiveSafeInteger }).strict();
/** Terminal run closure #169: the run whose accounting is closed; its group is the target. */
export const closeRunPayloadSchema = z.object({ runId: idSchema }).strict();
/** Reviewed acceptance (spec 2026-11-11 §7): the terminal run whose last attempt lands after its checks, and why the person accepts it. */
export const acceptAttemptPayloadSchema = z.object({ taskId: idSchema, runId: idSchema, note: z.string().max(2048).refine((note) => note.trim().length > 0, "note-empty"),
  /** #539 (spec 2026-12-01 Revision 4): required checks a person accepts red for this one landing; absent = today's bytes. */
  acceptRed: z.array(z.string().min(1).max(4096)).min(1).max(16).optional() }).strict();
/** Stuck-runs spec 2026-11-17 S2: the running attempt a person abandons, and why. */
export const abandonRunPayloadSchema = z.object({ runId: idSchema, note: z.string().max(2048).refine((note) => note.trim().length > 0, "note-empty") }).strict();
/** Tester follow-up G spec §1.4: a note is required, non-blank and at most 2048 UTF-8 bytes (not characters). */
export const noChangeNoteSchema = z.string().refine((note) => note.trim().length > 0, "note-empty").refine((note) => Buffer.byteLength(note, "utf8") <= 2048, "note-over-2048-bytes");
export const reopenTaskPayloadSchema = z.object({ taskId: idSchema, runId: idSchema, note: noChangeNoteSchema }).strict();
export const acceptNoChangePayloadSchema = z.object({ taskId: idSchema, runId: idSchema, note: noChangeNoteSchema }).strict();
/** Tester follow-up E §5 (#241): why the person accepts a group whose acceptance failed on its tip. */
/** Tester follow-up G spec §3.5: a review exit's note (≤2048 UTF-8 bytes), and a hand fix's goal (≤4096 bytes) and optional write set. */
export const reviewNotePayloadSchema = z.object({ note: noChangeNoteSchema }).strict();
/** #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.5): one stored amendment as the summary and the view carry it. */
export const criterionAmendmentViewSchema = z.object({ n: positiveSafeInteger, ac: nonemptyString, from: nonemptyString, text: nonemptyString,
  note: nonemptyString, by: nonemptyString, at: canonicalTimestampSchema, afterRound: safeInteger }).strict();
/** #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.2): the criterion, its corrected text and why (each ≤2048 UTF-8 bytes). */
export const requirementAmendCriterionPayloadSchema = z.object({
  ac: z.string().min(1).max(64),
  text: z.string().refine((text) => text.trim().length > 0, "text-empty").refine((text) => Buffer.byteLength(text, "utf8") <= 2048, "text-over-2048-bytes"),
  note: noChangeNoteSchema,
}).strict();
export const reviewFixPayloadSchema = z.object({
  goal: z.string().refine((goal) => goal.trim().length > 0, "goal-empty").refine((goal) => Buffer.byteLength(goal, "utf8") <= 4096, "goal-over-4096-bytes"),
  paths: z.array(z.string().min(1).max(1024)).max(64).optional(),
}).strict();
const allowanceRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("path"), paths: z.array(z.object({ repoKey: z.string().min(1).nullable(), path: nonemptyString }).strict()).min(1) }).strict(),
  z.object({ type: z.literal("pending-decision"), kind: z.string().nullable(), scope: z.string().nullable() }).strict(),
  z.object({ type: z.literal("flagged-decision"), source: nonemptyString, kind: z.string().nullable(), scope: z.string().nullable() }).strict(),
]);
const allowanceAttributionSchema = { by: nonemptyString, via: nonemptyString, commandId: nonemptyString, at: safeInteger };
/** Tester follow-up G §6.3 (#189): one entry of a group's allowance list (groupAllowances.ts GroupAllowance). */
export const groupAllowanceSchema = z.object({
  allowanceId: idSchema, request: allowanceRequestSchema,
  from: z.union([z.object({ runId: idSchema }).strict(), z.object({ pendingId: nonemptyString }).strict(), z.object({ decisionId: nonemptyString }).strict()]),
  ...allowanceAttributionSchema, principal: z.string().nullable(),
  revoked: z.object(allowanceAttributionSchema).strict().optional(),
}).strict();
/**
 * Tester follow-up G §6.3 (#189): the request to let through -- a run's allowlist block (its exact paths), a refused pending
 * decision, or a flagged decision -- and whether for this one request or every request of its kind in this group.
 */
export const allowRequestPayloadSchema = z.object({
  request: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("path"), runId: idSchema }).strict(),
    z.object({ kind: z.literal("pending-decision"), pendingId: nonemptyString }).strict(),
    z.object({ kind: z.literal("flagged-decision"), decisionId: nonemptyString }).strict(),
  ]),
  scope: z.enum(["one", "group"]),
}).strict();
export const revokeAllowancePayloadSchema = z.object({ allowanceId: idSchema }).strict();
export const waiveAcceptancePayloadSchema = z.object({ note: z.string().max(2048).refine((note) => note.trim().length > 0, "note-empty") }).strict();
export const acceptTestChangesPayloadSchema = z.object({
  note: z.string().max(2048).refine((note) => note.trim().length > 0, "note-empty"),
  tip: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
/** Pre-existing failures spec L2 (#341): the three answers to a check that was already red before a task changed anything. */
export const preexistingFailureAnswerSchema = z.enum(["allow-fix", "relative", "edit-requirement"]);
export type PreexistingFailureAnswer = z.infer<typeof preexistingFailureAnswerSchema>;
/** The row's command (as the group view names it; preexistingFailure.ts bounds it at 1024 bytes) and the answer. */
export const answerPreexistingFailurePayloadSchema = z.object({
  command: nonemptyString.refine((command) => Buffer.byteLength(command, "utf8") <= 1024, "command-too-large"), answer: preexistingFailureAnswerSchema,
}).strict();

const proposalTargetSchema = z.discriminatedUnion("scope", [
  z
    .object({ scope: z.literal("task"), taskId: idSchema, allocation: z.enum(["work", "handoff"]), dimension: amountDimensionSchema })
    .strict(),
  z.object({ scope: z.literal("goal-review"), dimension: amountDimensionSchema }).strict(),
]);

const proposalOperationSchema = z
  .object({
    target: proposalTargetSchema,
    value: safeInteger.nullable(),
    provenance: z.enum(["complex-1m-default", "model", "human"]),
    estimateId: idSchema.optional(),
    // Tester follow-up G spec §10.3: the separate hard-cap switch for a task's work tokens; absent adds no byte.
    hard: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if(value.value===null&&(value.target.scope!=="task"||value.target.allocation!=="work"||value.target.dimension!=="tokens"||value.provenance==="model"))issue(ctx,["value"],"nullable-task-token-ceiling-only");
    if ((value.provenance === "model") !== (value.estimateId !== undefined)) issue(ctx, ["estimateId"], "estimate-provenance-mismatch");
  });

export const proposalEditPayloadSchema = z
  .object({ baseProposalVersion: positiveSafeInteger, operations: z.array(proposalOperationSchema), proposedGroupLimit: budgetAmountSchema.optional(), capOnly: z.literal(true).optional() })
  .strict();

// Agent selection spec §6.2 (W6-6/W6-20): replace one selection layer of the proposal, or clear it with null.
export const proposalSetAgentPayloadSchema = z
  .object({
    baseProposalVersion: positiveSafeInteger,
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("group"), slot: z.enum(["worker", "estimator", "reconcile"]) }).strict(),
      z.object({ kind: z.literal("task"), taskId: idSchema }).strict(),
    ]),
    // Ruling review R7: the panel's own layer, whose null fields mask the plan's; null clears the panel layer.
    partial: panelPartialSelectionSchema.nullable(),
  })
  .strict();

export const reestimatePayloadSchema = z
  .object({ proposalVersion: positiveSafeInteger, estimatorProfileId: idSchema, estimatorProfileHash: hashSchema, estimateMode: z.enum(["strict", "soft"]) })
  .strict();
export const confirmPayloadSchema = z
  .object({
    planHash: hashSchema,
    proposalVersion: positiveSafeInteger,
    budgetMode: z.enum(["strict", "soft"]),
    profileIds: z.object({ estimator: idSchema.nullable(), worker: idSchema, handoff: idSchema, goalReview: idSchema }).strict(),
    profileHashes: z.object({ estimator: hashSchema.nullable(), worker: hashSchema, handoff: hashSchema, goalReview: hashSchema }).strict(),
    contextPolicy: z.object({ handoffAtContextTokens: positiveSafeInteger.nullable() }).strict(),
    // Agent selection spec §6.4 step 3 (§12 C4): the hash of the selections the operator saw; refused as
    // agent-selection-changed when what confirmation resolves is not that.
    selectionsHash: hashSchema,
    // Integration spec §3.2 (ruling R2): the group's integration.schemeHash the owner saw; present exactly when the
    // group's scheme is not keep. Absent adds no bytes, so a keep group's confirm hashes as before.
    integrationHash: hashSchema.optional(),
    // Kanban spec 2026-10-20 §3.1: "Confirm only, don't run yet". Absent (the default, "Confirm and run") adds no bytes,
    // so a confirm that does not hold hashes as before.
    hold: z.literal(true).optional(),
    // Tester #479: the person accepts a group limit below its authored goal-review and handoff allocations (otherwise
    // refused limit-below-allocations). Absent adds no bytes, so every other confirm hashes as before.
    acceptShortfall: z.literal(true).optional(),
    // Tester #551: the person confirms a group whose requirement names a full suite no task runs while the project sets no
    // full-suite command (otherwise refused requirement-full-suite-unset). Absent adds no bytes.
    withoutFullSuite: z.literal(true).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.profileIds.estimator === null) !== (value.profileHashes.estimator === null)) issue(ctx, ["profileHashes", "estimator"], "estimator-profile-id-hash-pair-required");
  });
export const setLimitPayloadSchema = z.object({ limit: budgetAmountSchema }).strict();

const effectiveImportPlanPayloadSchema = z
  .object({
    groupId: idSchema,
    repoId: idSchema,
    ...importSourceFields,
    estimatorProfileId: idSchema.nullable(),
    estimatorProfileHash: hashSchema.nullable(),
    estimateMode: z.enum(["strict", "soft"]),
  })
  .strict()
  .superRefine(refineImportSource);
const effectiveProposalOperationSchema = z
  .object({
    target: proposalTargetSchema,
    value: safeInteger.nullable(),
    provenance: z.enum(["complex-1m-default", "model", "human"]),
    estimateId: idSchema.nullable(),
    hard: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if(value.value===null&&(value.target.scope!=="task"||value.target.allocation!=="work"||value.target.dimension!=="tokens"||value.provenance==="model"))issue(ctx,["value"],"nullable-task-token-ceiling-only");
    if ((value.provenance === "model") !== (value.estimateId !== null)) issue(ctx, ["estimateId"], "estimate-provenance-mismatch");
  });
export const effectiveProposalEditPayloadSchema = z
  .object({
    baseProposalVersion: positiveSafeInteger,
    operations: z.array(effectiveProposalOperationSchema),
    proposedGroupLimit: budgetAmountSchema.nullable(),
    capOnly: z.literal(true).optional(),
  })
  .strict();
export const effectiveHandoffStopPayloadSchema = z.object({ handoffDeadlineAt: canonicalTimestampSchema }).strict();
export const shutdownPayloadSchema = z
  .object({ shutdownAcceptedAt: canonicalTimestampSchema, shutdownDeadlineAt: canonicalTimestampSchema })
  .strict();
export const workspaceModeSchema = z.enum(["worktree", "clone"]);
/** A git commit id, SHA-1 or SHA-256 (the drive record's own pattern). */
export const commitShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const setWorkspaceModePayloadSchema = z.object({ workspaceMode: workspaceModeSchema }).strict();
// Integration spec §3 (ruling R1: no `rebase`). Names are checked outside the transaction (§3.3), so an invalid one is
// refused as integration-invalid naming the check rather than as a payload that does not parse.
const integrationTriggerSchema = z.enum(["task", "group"]);
const integrationMethodSchema = z.enum(["merge", "squash"]);
export const integrationSchemeSchema = z.discriminatedUnion("delivery", [
  z.object({ delivery: z.literal("keep") }).strict(),
  z.object({ delivery: z.literal("local"), trigger: integrationTriggerSchema, method: integrationMethodSchema, target: z.string(), historyExpectation: historyExpectationSchema.optional() }).strict(),
  z.object({ delivery: z.literal("push-target"), trigger: integrationTriggerSchema, method: integrationMethodSchema, target: z.string(), remote: z.string() }).strict(),
  z.object({ delivery: z.enum(["push-branch", "github-pr"]), trigger: integrationTriggerSchema, target: z.string(), remote: z.string() }).strict(),
  // Working-tree delivery spec 2026-11-19 §4.1 (#365): the group's change written into the registered checkout,
  // uncommitted. No trigger (always "group"), method, target or remote.
  z.object({ delivery: z.literal("working-tree") }).strict(),
]).superRefine((scheme, ctx) => {
  if (scheme.delivery === "local" && scheme.historyExpectation && (scheme.trigger !== "group" || scheme.method !== "merge" || scheme.historyExpectation.targetRef !== `refs/heads/${scheme.target}`))
    ctx.addIssue({ code: "custom", message: "history-scheme-invalid", path: ["historyExpectation"] });
});
export const setIntegrationSchemePayloadSchema = z.object({ integration: integrationSchemeSchema }).strict();
// Kanban spec 2026-10-20 §7 layer 1: the repository's integration check -- on/off and an optional command run instead
// of the landed groups' own required checks (some suites are slow, the human said).
export const integrationCheckSettingSchema = z.object({ enabled: z.boolean(), command: z.string().min(1).max(4096).nullable() }).strict();
// Checks spec 2026-10-22 §4.1, §4.4: one kind's fields of a settings layer (repository or @orchestration). `set` writes
// fields (a `command: null` overrides with "the groups' own checks"); `clear` removes fields so the next layer applies.
const clearOf = <T extends readonly [string, ...string[]]>(fields: T) => z.array(z.enum(fields)).max(fields.length).superRefine((values, ctx) => requireUnique(values, String, ctx, []));
export const setCheckSettingsPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("integration-check"), set: integrationCheckLayerSchema, clear: clearOf(["enabled", "trigger", "command"] as const) }).strict(),
  z.object({ kind: z.literal("model-review"), set: modelReviewLayerSchema, clear: clearOf(["enabled", "trigger", "budgetTokens", "maxGroupsPerReview"] as const) }).strict(),
]).superRefine((value, ctx) => {
  for (const field of value.clear) if (Object.hasOwn(value.set, field)) issue(ctx, ["clear"], "check-field-set-and-cleared");
});
// §2.4: add or replace one scheduled check by id (params reserved: always {}), or remove it.
export const setScheduledCheckPayloadSchema = z.union([
  scheduledCheckSchema.omit({ params: true }).strict(),
  z.object({ id: scheduledCheckSchema.shape.id, remove: z.literal(true) }).strict(),
]);
// §4.2: the whole lock list of the global layer.
export const setCheckLocksPayloadSchema = z.object({ locks: z.array(z.enum(LOCKABLE_PATHS)).max(LOCKABLE_PATHS.length).superRefine((values, ctx) => requireUnique(values, String, ctx, [])) }).strict();
// Flow engine spec §11.2: fields of a layer's `flows` (set merges the nested objects; clear removes fields so the next
// layer applies); the whole global lock list.
// Gaps spec §8.2, §13: `paramDefaults.<template>.<param>` clears one preset entry (`paramDefaults` clears them all).
const flowPresetEntrySchema = z.string().regex(/^paramDefaults\.[a-z0-9][a-z0-9-]{0,63}\.[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
export const setFlowSettingsPayloadSchema = z.object({
  set: flowsLayerSchema,
  clear: z.array(z.union([z.enum(FLOW_SETTING_FIELDS), flowPresetEntrySchema])).max(64).superRefine((values, ctx) => requireUnique(values, String, ctx, [])),
}).strict();
export const setFlowLocksPayloadSchema = z.object({ locks: z.array(z.enum(FLOW_LOCKABLE_PATHS)).max(FLOW_LOCKABLE_PATHS.length).superRefine((values, ctx) => requireUnique(values, String, ctx, [])) }).strict();
// §2.4, §5.4: a person's run of one kind now (trigger ignored), and re-arming a kind paused after three errored ends.
export const checkKindPayloadSchema = z.object({ kind: z.enum(CHECK_KINDS) }).strict();
// Protect-acceptance-criteria spec §5: the automatic reviewer of flagged test changes, per repository (absent: the global default).
export const setCriteriaReviewPayloadSchema = z.object({ enabled: z.boolean() }).strict();
// Integration spec §3.1: the group's copy, the same body shape as the repository default's.
export const setGroupIntegrationPayloadSchema = z.object({ integration: integrationSchemeSchema }).strict();
// Dir-requirements spec §9.2: keep the folder's version and continue, check again, or leave these paths out.
export const folderChangeActionSchema = z.enum(["take-folder", "recheck", "withhold"]);
export type FolderChangeAction = z.infer<typeof folderChangeActionSchema>;
export const resolveFolderChangePayloadSchema = z.object({ action: folderChangeActionSchema, dir: idSchema.optional() }).strict();
// Multi-directory projects spec §9.7: retry the directories not yet landed, or record that the person landed the rest.
export const multiDirLandingActionSchema = z.enum(["retry-rest", "mark-resolved"]);
export const multiDirLandingPayloadSchema = z.object({ action: multiDirLandingActionSchema }).strict();
// Controller ruling W6-8: the envelope's expectedRevision (checked against agent_preferences.revision) is the only one.
export const setAgentPreferencesPayloadSchema = z.object({ preferences: operatorPreferencesSchema }).strict();
export const applyAgentUpdatePayloadSchema = z.object({
  previewId: idSchema,
  baseTableHash: hashSchema,
  acceptedChangeIds: z.array(idSchema).min(1).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, [])),
}).strict();
// Accounts spec §6.1: a cap's amount. Its own instance (not the shared positiveSafeInteger), so the human-only criterion
// (C19) can find every field that carries it.
export const spendTokensSchema = safeInteger.positive();
export const spendScopeSchema = z.string().refine((scope) => scope === "all" || (scope.startsWith("repo:") && idSchema.safeParse(scope.slice(5)).success), "spend-scope-invalid");
export const spendPeriodSchema = z.enum(["total", "week", "month"]);
/** Accounts spec §6.3.1, D9: why a group's claim waits (spend_cap_blocks); projected on views, never a command outcome. */
export const spendCapBlockSchema = z.object({ code: z.literal("spend-cap-reached"), scope: spendScopeSchema, period: spendPeriodSchema, capTokens: spendTokensSchema, grantTokens: safeInteger.positive() }).strict();
export const setSpendCapPayloadSchema = z.object({ scope: spendScopeSchema, period: spendPeriodSchema, tokens: spendTokensSchema }).strict();
export const clearSpendCapPayloadSchema = z.object({ scope: spendScopeSchema, period: spendPeriodSchema }).strict();
// Spec §5.2: an IANA zone this runtime's Intl knows, or the setter is refused by name; weekStart 1 = Monday .. 7 = Sunday.
export const setUsageCalendarPayloadSchema = z
  .object({ timeZone: nonemptyString.refine(isTimeZone, "time-zone-invalid"), weekStart: z.number().int().min(1).max(7) })
  .strict();
// Labels and progress spec §3.1 (§8 R8, R16): shape only -- a list of strings, or null to drop the operator layer. The
// vocabulary, prefix, NFC and the 16-label cap are checked in apply, so a refusal is ledgered and names the label. The
// raw cap (64) only bounds the request: 16 is counted after deduplication (R15; plan finding F2).
export const setTaskLabelsPayloadSchema = z
  .object({ labels: z.array(z.string()).max(64).nullable(), baseLabelsVersion: safeInteger })
  .strict();
// W5: one work dimension of set-task-loop taken from an estimate (the estimate names where it came from).
const modelProvenanceSchema = z.object({ provenance: z.literal("model"), estimateId: idSchema }).strict();
// Loop plans spec §5.2 (Drafter finding F3): the task is the target; sessions is not here -- it is never mapped into the
// contract and is carried over unchanged (R10). Shape only: the plan id and the path shapes are judged in apply, so a
// refusal is ledgered and named (loop-plan-invalid).
export const setTaskLoopPayloadSchema = z
  .object({
    baseLoopVersion: safeInteger,
    plan: nonemptyString,
    inputs: loopInputsSchema,
    work: z.object({ tokens: safeInteger.nullable(), activeMs: positiveSafeInteger, attempts: positiveSafeInteger }).strict(),
    // W5: the work dimensions taken from an estimate's suggestion for this task, checked like proposal-edit's model
    // fields; a dimension absent here that changes is the person's own.
    workProvenance: z.object({ tokens: modelProvenanceSchema.optional(), activeMs: modelProvenanceSchema.optional(), attempts: modelProvenanceSchema.optional() }).strict().optional(),
    // Syncskill integration spec §10.4: the task's skill set, the full desired state like `inputs` -- absent removes it.
    skills: loopSkillsSchema.optional(),
  })
  .strict();

// N1 spec §11.1: the five requirement commands. Shape only; every transition is decided in apply and ledgered.
const answerInputSchema = z.discriminatedUnion("kind", [
  z.object({ id: questionIdSchema, kind: z.literal("recommended") }).strict(),
  z.object({ id: questionIdSchema, kind: z.literal("text"), text: nonemptyString.max(8 * 1024) }).strict(),
]);
const decisionInputSchema = z.object({ id: nonemptyString, accept: z.boolean() }).strict();
const ideaSchema = nonemptyString.refine((idea) => Buffer.byteLength(idea, "utf8") <= IDEA_MAX_BYTES, "idea-too-large");
export const requirementOpenPayloadSchema = z.object({
  groupId: idSchema, repoId: idSchema, idea: ideaSchema, limit: budgetAmountSchema.optional(), agent: panelPartialSelectionSchema.optional(), contentLanguage: z.enum(["en", "zh"]).optional(),
}).strict();
const effectiveRequirementOpenPayloadSchema = z.object({
  groupId: idSchema, repoId: idSchema, idea: ideaSchema, limit: budgetAmountSchema, agent: panelPartialSelectionSchema.nullable(), contentLanguage: z.enum(["en", "zh"]),
}).strict();
export const requirementAnswerPayloadSchema = z.object({
  roundNo: positiveSafeInteger, answers: z.array(answerInputSchema), glossaryDecisions: z.array(decisionInputSchema), adrDecisions: z.array(decisionInputSchema),
  // Tester follow-up E §7 (#251): answer and close clarification in one command. Only `true` is sent; absent keeps a
  // plain answer's bytes (and its replay hash).
  finish: z.literal(true).optional(),
}).strict();
export const requirementConsensusPayloadSchema = z.object({ roundNo: positiveSafeInteger }).strict();
export const requirementDraftFeedbackPayloadSchema = z.object({
  draftNo: positiveSafeInteger, feedback: nonemptyString.refine((text) => Buffer.byteLength(text, "utf8") <= IDEA_MAX_BYTES, "feedback-too-large"),
}).strict();
// Tester #551: `withoutFullSuite`, the person accepts a requirement naming a full suite no task runs while the project sets
// no full-suite command (refused requirement-full-suite-unset otherwise). Absent adds no bytes.
export const requirementDraftAcceptPayloadSchema = z.object({ draftNo: positiveSafeInteger, draftHash: hashSchema, withoutFullSuite: z.literal(true).optional(), despiteIdeaChanges: z.literal(true).optional() }).strict();
/**
 * Tester follow-up K (#284, #265): a person applies one of the draft's code-made hints -- drop every listed parallel
 * candidate's dependsOn edge, or add one implied path to the task's targets -- and Orca re-validates the edited split
 * as a new draft. `draftHash` names the draft the person read, as for accept.
 */
export const requirementDraftEditPayloadSchema = z.object({
  draftNo: positiveSafeInteger, draftHash: hashSchema,
  edit: z.discriminatedUnion("kind", [
    // Tester #384: a person applies chosen pairs (`--pair T1:T2`, repeatable) or the whole list on purpose (`--all`);
    // naming neither selects nothing, so the old apply-everything behaviour is never the default.
    z.object({ kind: z.literal("apply-parallel-candidates"), pairs: z.array(z.object({ before: nonemptyString, after: nonemptyString }).strict()).min(1).max(64).optional(),
      all: z.literal(true).optional() }).strict(),
    z.object({ kind: z.literal("add-implied-path"), taskId: nonemptyString, path: nonemptyString }).strict(),
    // Tester #335: one claim replaced by paths inside it (requirementDraftEdit.ts narrowedSplit).
    z.object({ kind: z.literal("narrow-target-path"), taskId: nonemptyString, path: nonemptyString, to: z.array(nonemptyString).min(1).max(16) }).strict(),
    // Tester #380: one target path of one task removed (requirementDraftEdit.ts droppedSplit).
    z.object({ kind: z.literal("drop-target-path"), taskId: nonemptyString, path: nonemptyString }).strict(),
  ]),
}).strict();
// Clarify caps spec 2026-10-21 §3.1, §3.3: the person grants one more round after the latest one, or sets the class.
export const requirementClarifyMorePayloadSchema = z.object({ roundNo: positiveSafeInteger }).strict();
export const requirementClassifyPayloadSchema = classPairSchema;
// Flow engine spec §10.3 (W-76): the group is the target, as for requirement-answer; stepKey/execSeq name the step
// execution (the dev flow's is ('clarify', 1), the default); `exclude` names superseded rounds whose answers the next
// round must not carry.
export const requirementRevisePayloadSchema = z.object({
  stepKey: nonemptyString.optional(), execSeq: positiveSafeInteger.optional(), roundNo: positiveSafeInteger,
  answers: z.array(answerInputSchema), glossaryDecisions: z.array(decisionInputSchema), adrDecisions: z.array(decisionInputSchema),
  reason: nonemptyString.optional(), exclude: z.array(positiveSafeInteger).optional(),
}).strict();
// Issue #236: re-select a clarifying requirement's agent (requirement-open's `agent`, required here).
export const requirementSetAgentPayloadSchema = z.object({ agent: panelPartialSelectionSchema }).strict();
/** Tester #379 (spec 2026-11-19 resplit-as-new-group §2): the new group's id and what was wrong with the accepted split. */
export const requirementResplitPayloadSchema = z.object({
  newGroupId: idSchema, feedback: nonemptyString.refine((text) => Buffer.byteLength(text, "utf8") <= IDEA_MAX_BYTES, "feedback-too-large"),
}).strict();

// Flow engine spec §14.2: the flow verbs' payloads. A run, a step and a record are named by id; values are the kernel's
// to check (a template's params, an ask's form), so they arrive as plain JSON scalars.
const flowRunIdSchema = z.string().regex(/^fr-[0-9a-f-]{36}$/);
const flowStepKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(64);
const flowScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
export const flowStartPayloadSchema = z.object({
  template: z.string().regex(/^(builtin\/)?[a-z0-9][a-z0-9-]*(@\d+)?$/), dir: z.string().min(1).startsWith("/").optional(), projectId: idSchema.optional(),
  params: z.record(flowScalarSchema), clarify: z.literal("skip").optional(), pool: positiveSafeInteger.optional(), unattended: z.boolean().optional(),
}).strict();
const flowMessageTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run") }).strict(),
  z.object({ kind: z.literal("step"), stepKey: flowStepKeySchema }).strict(),
  z.object({ kind: z.literal("execution"), stepKey: flowStepKeySchema, seq: positiveSafeInteger }).strict(),
  // Gaps spec §9: an `edit` at a round of a clarify step revises that round (the kernel refuses any other kind there).
  z.object({ kind: z.literal("round"), stepKey: flowStepKeySchema, roundNo: positiveSafeInteger }).strict(),
]);
export const flowMessagePayloadSchema = z.object({
  runId: flowRunIdSchema, kind: z.enum(["feedback", "edit", "command"]), target: flowMessageTargetSchema,
  body: z.record(z.unknown()),
}).strict();
export const flowPlanPayloadSchema = z.object({ runId: flowRunIdSchema }).strict();
export const flowRerunPayloadSchema = z.object({
  runId: flowRunIdSchema, planNo: positiveSafeInteger, skip: z.array(flowStepKeySchema).optional(), add: z.array(flowStepKeySchema).optional(),
  // §7.4 (T18 enact): the person withdraws the plan instead of running it (`orca flow discard-plan`); no skip or add.
  discard: z.literal(true).optional(),
}).strict();
export const flowAnswerPayloadSchema = z.object({
  // Gaps spec §4.6, §13: exactly one of a waiting step, or a feedback intake by its message number (its clarify round:
  // `clarify` or `consensus`).
  runId: flowRunIdSchema, stepKey: flowStepKeySchema.optional(), feedback: positiveSafeInteger.optional(),
  // Exactly one: an ask's form values, the answer to a step's own question, a clarify round's answers, or consensus.
  values: z.record(flowScalarSchema).optional(), text: z.string().min(1).optional(),
  clarify: z.object({ roundNo: positiveSafeInteger, answers: z.array(answerInputSchema), glossaryDecisions: z.array(decisionInputSchema), adrDecisions: z.array(decisionInputSchema) }).strict().optional(),
  consensus: z.literal(true).optional(),
}).strict();
export const flowEffectPayloadSchema = z.object({ recordId: z.string().regex(/^eff-[0-9a-f-]{36}$/), action: z.enum(["confirm", "enact", "discard"]) }).strict();
export const flowPoolPayloadSchema = z.object({ runId: flowRunIdSchema, raiseTokens: positiveSafeInteger }).strict();
// Gaps spec §5.5, §13: one step of the running plan -- `run` takes an open question into it, `accept-unchanged` keeps its output.
export const flowPlanStepPayloadSchema = z.object({ runId: flowRunIdSchema, planNo: positiveSafeInteger, stepKey: flowStepKeySchema, choice: z.enum(["run", "accept-unchanged"]) }).strict();
// Scheduled flows and groups spec 2026-10-24 §6.1, plan B4: a schedule's start is a flow's (minus dir/projectId, so a
// version and its params) or a group's pinned entry version, token limit and integration scheme; a group start always
// names the version's sha256. A create names the project; an edit replaces the start whole, same kind.
const scheduleNameSchema = z.string().min(1).max(80);
const scheduleFlowStartSchema = z.object({
  kind: z.literal("flow"), template: z.string().regex(/^(builtin\/)?[a-z0-9][a-z0-9-]*(@\d+)?$/), params: z.record(flowScalarSchema),
  clarify: z.literal("skip").optional(), unattended: z.boolean().optional(), pool: positiveSafeInteger.optional(),
}).strict();
const scheduleGroupStartSchema = z.object({
  kind: z.literal("group"), entryId: idSchema, sha256: hashSchema,
  tokenLimit: safeInteger.positive().nullable(), integration: z.lazy(() => integrationSchemeSchema).nullable(),
}).strict();
const scheduleStartPayloadSchema = z.discriminatedUnion("kind", [scheduleFlowStartSchema, scheduleGroupStartSchema]);
export const scheduleSetPayloadSchema = z.union([
  z.object({ projectId: idSchema, name: scheduleNameSchema, cron: nonemptyString, enabled: z.boolean(), start: scheduleStartPayloadSchema }).strict(),
  z.object({ set: z.object({ name: scheduleNameSchema.optional(), cron: nonemptyString.optional(), start: scheduleStartPayloadSchema.optional() }).strict() }).strict(),
]);
export const scheduleEnablePayloadSchema = z.object({ enabled: z.boolean() }).strict();
export const scheduleRemovePayloadSchema = emptyPayloadSchema;
export const scheduleResumePayloadSchema = emptyPayloadSchema;
export const scheduleFromGroupPayloadSchema = z.object({
  scheduleId: idSchema, name: scheduleNameSchema, cron: nonemptyString, enabled: z.boolean(), tokenLimit: safeInteger.positive().nullable().optional(),
}).strict();

const groupCommandTargetSchema = z.object({ kind: z.literal("group"), groupId: idSchema }).strict();
const taskCommandTargetSchema = z.object({ kind: z.literal("task"), groupId: idSchema, taskId: idSchema }).strict();
const globalCommandTargetSchema = z.object({ kind: z.literal("global"), epoch: nonemptyString }).strict();
const rawCommandFields = {
  schema: z.literal("orca-raw-command-v1"),
  commandId: idSchema,
  expectedRevision: safeInteger,
  actorId: nonemptyString,
} as const;
const effectiveCommandFields = {
  schema: z.literal("orca-authority-command-v1"),
  commandId: idSchema,
  expectedRevision: safeInteger,
  actorId: nonemptyString,
} as const;

// Control run decisions plan Task 9: an owner's executable undo.how for a refused decision.
export const approvePendingDecisionPayloadSchema = z.object({ pendingId: idSchema, undoHow: nonemptyString }).strict();
// Control run decisions plan Task 10: an owner rejects a refused decision, with an optional line of their own.
export const rejectPendingDecisionPayloadSchema = z.object({ pendingId: idSchema, because: nonemptyString.optional() }).strict();
// Kanban spec 2026-10-20 §9a: a person ratifies a landed decision Orca flagged (clears the flag; nothing else changes).
// Checks spec 2026-10-22 §6.5: dismissing a model-review finding is this ratify, with the person's optional reason.
export const ratifyFlaggedDecisionPayloadSchema = z.object({ decisionId: nonemptyString, note: z.string().min(1).max(2048).optional() }).strict();
// Kanban spec §3.2: at most this many groups run at once (default 3; the human asked for it for CPU load and conflicts).
// Protect-acceptance-criteria spec §5: `criteriaReview` is the reviewer's global default (absent: unchanged; never set: on).
// Tester #670 residue: every field is optional, an absent one keeps the stored value (the server merges, orchestrationCommands.ts);
// an older client that always sends maxRunningGroups is unchanged.
export const setOrchestrationSettingsPayloadSchema = z.object({ maxRunningGroups: z.number().int().min(1).max(64).optional(), criteriaReview: z.boolean().optional(), quotaWait: z.array(z.string().min(1).max(200)).max(64).optional(), failoverOrder: z.array(z.string().min(1).max(200)).max(64).optional(),
  // Retry work top-up spec 2026-11-06 §2 "The cap": what an agent may add to one group's tasks by retry-task `work`, summed
  // per group; null = agents may not top up (the default); omitted keeps the stored value.
  agentTopUpCap: amountSchema.nullable().optional(),
  // Tester #174: a criteria-review judge's work-token grant over a contract with no token ceiling (default 200000, never
  // set); omitted keeps the stored value. A spend amount: a person token on the socket (humanOnly.ts SOCKET_TIER).
  criteriaReviewTokens: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  // Tester #560: the daily record prune (absent: unchanged; never set: on).
  recordPrune: z.boolean().optional(),
  // #644 / #646: the derived group-membership index (absent: unchanged; never set: on, #644 A0'). A person token on the
  // socket (humanOnly.ts SOCKET_TIER) -- it changes what the panel reads and maintains, not what any run spends.
  membershipIndex: z.boolean().optional(),
  // #670 orphan GC §5.3: the automatic reclaim's age ("off" stops it) and holds added or removed (absent: unchanged).
  orphanReclaimTtl: z.union([z.number().int().min(1).max(3650), z.literal("off")]).optional(),
  orphanHoldAdd: z.array(z.string().min(1).max(200)).max(256).optional(),
  orphanHoldRemove: z.array(z.string().min(1).max(200)).max(256).optional() }).strict();
// Kanban spec §3.3, §9a.5: a person's edge between groups; the target group is the dependent, `dependsOn` must land first.
export const groupDependencyPayloadSchema = z.object({ dependsOn: idSchema }).strict();
export const addGroupDependencyPayloadSchema = groupDependencyPayloadSchema.extend({ replaces: idSchema.optional() });
// Debug task plan Task 6: one recorded correction opens one debug group (spending nothing). `reopen` asks for the next
// ordinal once the newest debug group is stopped or archived; `undoHow` is the owner's, recorded for the closing row.
export const correctionDebugOpenPayloadSchema = z.object({
  correctionId: z.string().regex(/^c_[a-f0-9]{16}$/), reopen: z.boolean().optional(), undoHow: nonemptyString.optional(),
  // The checks the debug task is held to; required when the original run has no contract to inherit them from.
  checks: z.array(nonemptyString).min(1).optional(),
}).strict();
export const systemDebugOpenPayloadSchema = z.object({
  source: systemDebugSourceSchema,
  // The group whose work branch the debug group starts from and folds back into (ladder); null: the target's HEAD.
  stackOn: idSchema.nullable(),
  repoId: idSchema,
  facts: z.array(z.string().min(1).max(4096)).min(1).max(32),
  checks: z.array(nonemptyString).min(1).max(32),
  // Task setup spec 2026-11-04 §4.6 (final-review fix wave, I3): the setup the checks need when there is no source task
  // (an integration check's groups, a finding's involved groups); omitted when there is none, so the bytes do not change.
  setup: setupCommandsSchema.optional(),
  // Checks spec 2026-10-22 §6.1-§6.2: a model review's own plan inputs (required for that source kind, refused on any other).
  review: z.object({
    inputDir: z.string().min(1).max(4096), inputSha256: hashSchema, groups: z.array(idSchema).min(1).max(50),
    budgetTokens: safeInteger.positive(), denylistPaths: z.array(z.string().min(1).max(4096)).max(256),
  }).strict().optional(),
}).strict();
// Debug task plan Task 11 (design §12.4): the panel form's record, the UI's manual close (`orca dev correct --close`'s
// arguments) and the author's withdraw, as human-only verbs on the `@corrections` scope.
const correctionIdSchema = z.string().regex(/^c_[a-f0-9]{16}$/);
// Flow engine spec §13.2–§13.3 (W-COR): `decisionId` names a recorded decision; `runId` alone a finished run; neither,
// the repository only (one sentence). Both together is refused by the corrections schema (correction-row-invalid).
export const correctionRecordPayloadSchema = z.object({
  repoId: idSchema, decisionId: nonemptyString.optional(), runId: idSchema.optional(), kind: z.enum(CORRECTION_KINDS), because: nonemptyString,
  chose_instead: z.string().optional(), again: z.boolean().optional(),
}).strict();
export const correctionClosePayloadSchema = z.object({
  correctionId: correctionIdSchema, choseInstead: nonemptyString.optional(), undoHow: nonemptyString,
  undoCost: nonemptyString.optional(), undoBlastRadius: nonemptyString.optional(),
}).strict();
export const correctionWithdrawPayloadSchema = z.object({ correctionId: correctionIdSchema }).strict();
export const verifySavedResultPayloadSchema=z.object({sourceRunId:idSchema,sourceAttempt:positiveSafeInteger,capsuleHash:hashSchema,work:retryTopUpWorkSchema.optional()}).strict();
export const savedResultEligibilityViewSchema=savedResultSourceEligibilitySchema;
const rawAuthorityCommandVariants = z.discriminatedUnion("verb", [
  z.object({ ...rawCommandFields, verb: z.literal("import-plan"), target: groupCommandTargetSchema, payload: importPlanPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("proposal-edit"), target: groupCommandTargetSchema, payload: proposalEditPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("proposal-set-agent"), target: groupCommandTargetSchema, payload: proposalSetAgentPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("estimate"), target: groupCommandTargetSchema, payload: reestimatePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("confirm"), target: groupCommandTargetSchema, payload: confirmPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("start"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("pause-dispatch"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("handoff-stop"), target: groupCommandTargetSchema, payload: handoffStopPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("resume-dispatch"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z
    .object({ ...rawCommandFields, verb: z.literal("resume-from-handoff"), target: groupCommandTargetSchema, payload: resumeFromHandoffPayloadSchema })
    .strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-limit"), target: groupCommandTargetSchema, payload: setLimitPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("continue-task"), target: taskCommandTargetSchema, payload: continueTaskPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("add-live-note"), target: taskCommandTargetSchema, payload: addLiveNotePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("usage-pause-decide"), target: taskCommandTargetSchema, payload: usagePauseDecidePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("recovery-retry"), target: commandTargetSchema, payload: recoveryRetryPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("retry-task"), target: groupCommandTargetSchema, payload: retryTaskPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb:z.literal("verify-saved-result"), target:taskCommandTargetSchema, payload:verifySavedResultPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("settle-unknown-usage"), target: groupCommandTargetSchema, payload: settleUnknownUsagePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("settle-approximate-usage"), target: groupCommandTargetSchema, payload: settleApproximateUsagePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("close-run"), target: groupCommandTargetSchema, payload: closeRunPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("accept-attempt"), target: groupCommandTargetSchema, payload: acceptAttemptPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("abandon-run"), target: groupCommandTargetSchema, payload: abandonRunPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("reopen-task"), target: groupCommandTargetSchema, payload: reopenTaskPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("accept-no-change"), target: groupCommandTargetSchema, payload: acceptNoChangePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("shutdown"), target: globalCommandTargetSchema, payload: shutdownPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-workspace-mode"), target: repositoryCommandTargetSchema, payload: setWorkspaceModePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-integration-scheme"), target: repositoryCommandTargetSchema, payload: setIntegrationSchemePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-check-settings"), target: checkSettingsTargetSchema, payload: setCheckSettingsPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-scheduled-check"), target: checkSettingsTargetSchema, payload: setScheduledCheckPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-check-locks"), target: checkSettingsTargetSchema, payload: setCheckLocksPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-flow-settings"), target: checkSettingsTargetSchema, payload: setFlowSettingsPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-flow-locks"), target: checkSettingsTargetSchema, payload: setFlowLocksPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-start"), target: flowsCommandTargetSchema, payload: flowStartPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-message"), target: flowsCommandTargetSchema, payload: flowMessagePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-plan"), target: flowsCommandTargetSchema, payload: flowPlanPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-rerun"), target: flowsCommandTargetSchema, payload: flowRerunPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-answer"), target: flowsCommandTargetSchema, payload: flowAnswerPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-effect"), target: flowsCommandTargetSchema, payload: flowEffectPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-pool"), target: flowsCommandTargetSchema, payload: flowPoolPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("plan-library-save"), target: planLibraryCommandTargetSchema, payload: planLibrarySavePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("plan-library-import"), target: planLibraryCommandTargetSchema, payload: planLibraryImportPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("plan-library-archive"), target: planLibraryCommandTargetSchema, payload: planLibraryArchivePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("schedule-set"), target: scheduleCommandTargetSchema, payload: scheduleSetPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("schedule-enable"), target: scheduleCommandTargetSchema, payload: scheduleEnablePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("schedule-remove"), target: scheduleCommandTargetSchema, payload: scheduleRemovePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("schedule-resume"), target: scheduleCommandTargetSchema, payload: scheduleResumePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("schedule-from-group"), target: groupCommandTargetSchema, payload: scheduleFromGroupPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("flow-plan-step"), target: flowsCommandTargetSchema, payload: flowPlanStepPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("run-check-now"), target: repositoryCommandTargetSchema, payload: checkKindPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("resume-check"), target: repositoryCommandTargetSchema, payload: checkKindPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-criteria-review"), target: repositoryCommandTargetSchema, payload: setCriteriaReviewPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-group-integration"), target: groupCommandTargetSchema, payload: setGroupIntegrationPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("retry-integration"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("integrate-now"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("resolve-integration-conflict"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("recheck-acceptance"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("waive-acceptance"), target: groupCommandTargetSchema, payload: waiveAcceptancePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("accept-test-changes"), target: groupCommandTargetSchema, payload: acceptTestChangesPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("answer-preexisting-failure"), target: groupCommandTargetSchema, payload: answerPreexistingFailurePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("review-accept"), target: groupCommandTargetSchema, payload: reviewNotePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("review-rerun"), target: groupCommandTargetSchema, payload: reviewNotePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("review-fix"), target: groupCommandTargetSchema, payload: reviewFixPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("allow-request"), target: groupCommandTargetSchema, payload: allowRequestPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("revoke-allowance"), target: groupCommandTargetSchema, payload: revokeAllowancePayloadSchema }).strict(),
  // Dir-requirements spec §9.2: the person's answer to a stopped folder change.
  z.object({ ...rawCommandFields, verb: z.literal("resolve-folder-change"), target: groupCommandTargetSchema, payload: resolveFolderChangePayloadSchema }).strict(),
  // Multi-directory projects spec §9.7: the person's answer to a stopped multi landing.
  z.object({ ...rawCommandFields, verb: z.literal("multi-dir-landing"), target: groupCommandTargetSchema, payload: multiDirLandingPayloadSchema }).strict(),
  // Issue-fixes spec §6.3: archive and unarchive, group target, empty payload.
  z.object({ ...rawCommandFields, verb: z.literal("archive-group"), target: groupCommandTargetSchema, payload: archiveGroupPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("unarchive-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  // Tester #355: close and unclose, group target, empty payload.
  z.object({ ...rawCommandFields, verb: z.literal("close-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("unclose-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("approve-pending-decision"), target: groupCommandTargetSchema, payload: approvePendingDecisionPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("reject-pending-decision"), target: groupCommandTargetSchema, payload: rejectPendingDecisionPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("ratify-flagged-decision"), target: groupCommandTargetSchema, payload: ratifyFlaggedDecisionPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-orchestration-settings"), target: orchestrationCommandTargetSchema, payload: setOrchestrationSettingsPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("add-group-dependency"), target: groupCommandTargetSchema, payload: addGroupDependencyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("remove-group-dependency"), target: groupCommandTargetSchema, payload: groupDependencyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("correction-debug-open"), target: groupCommandTargetSchema, payload: correctionDebugOpenPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("system-debug-open"), target: groupCommandTargetSchema, payload: systemDebugOpenPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("correction-record"), target: correctionsCommandTargetSchema, payload: correctionRecordPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("correction-close"), target: correctionsCommandTargetSchema, payload: correctionClosePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("correction-withdraw"), target: correctionsCommandTargetSchema, payload: correctionWithdrawPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-agent-preferences"), target: operatorCommandTargetSchema, payload: setAgentPreferencesPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("apply-agent-update"), target: operatorCommandTargetSchema, payload: applyAgentUpdatePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-task-labels"), target: taskCommandTargetSchema, payload: setTaskLabelsPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-task-loop"), target: taskCommandTargetSchema, payload: setTaskLoopPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-open"), target: groupCommandTargetSchema, payload: requirementOpenPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-answer"), target: groupCommandTargetSchema, payload: requirementAnswerPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-consensus"), target: groupCommandTargetSchema, payload: requirementConsensusPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-draft-feedback"), target: groupCommandTargetSchema, payload: requirementDraftFeedbackPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-draft-accept"), target: groupCommandTargetSchema, payload: requirementDraftAcceptPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-draft-edit"), target: groupCommandTargetSchema, payload: requirementDraftEditPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-clarify-more"), target: groupCommandTargetSchema, payload: requirementClarifyMorePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-classify"), target: groupCommandTargetSchema, payload: requirementClassifyPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-revise"), target: groupCommandTargetSchema, payload: requirementRevisePayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-set-agent"), target: groupCommandTargetSchema, payload: requirementSetAgentPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-resplit"), target: groupCommandTargetSchema, payload: requirementResplitPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("requirement-amend-criterion"), target: groupCommandTargetSchema, payload: requirementAmendCriterionPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-spend-cap"), target: spendCommandTargetSchema, payload: setSpendCapPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("clear-spend-cap"), target: spendCommandTargetSchema, payload: clearSpendCapPayloadSchema }).strict(),
  z.object({ ...rawCommandFields, verb: z.literal("set-usage-calendar"), target: spendCommandTargetSchema, payload: setUsageCalendarPayloadSchema }).strict(),
]);

const effectiveAuthorityCommandVariants = z.discriminatedUnion("verb", [
  z
    .object({ ...effectiveCommandFields, verb: z.literal("import-plan"), target: groupCommandTargetSchema, payload: effectiveImportPlanPayloadSchema })
    .strict(),
  z
    .object({ ...effectiveCommandFields, verb: z.literal("proposal-edit"), target: groupCommandTargetSchema, payload: effectiveProposalEditPayloadSchema })
    .strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("proposal-set-agent"), target: groupCommandTargetSchema, payload: proposalSetAgentPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("estimate"), target: groupCommandTargetSchema, payload: reestimatePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("confirm"), target: groupCommandTargetSchema, payload: confirmPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("start"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("pause-dispatch"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z
    .object({ ...effectiveCommandFields, verb: z.literal("handoff-stop"), target: groupCommandTargetSchema, payload: effectiveHandoffStopPayloadSchema })
    .strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("resume-dispatch"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z
    .object({
      ...effectiveCommandFields,
      verb: z.literal("resume-from-handoff"),
      target: groupCommandTargetSchema,
      payload: resumeFromHandoffPayloadSchema,
    })
    .strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-limit"), target: groupCommandTargetSchema, payload: setLimitPayloadSchema }).strict(),
  z
    .object({ ...effectiveCommandFields, verb: z.literal("continue-task"), target: taskCommandTargetSchema, payload: continueTaskPayloadSchema })
    .strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("add-live-note"), target: taskCommandTargetSchema, payload: addLiveNotePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("usage-pause-decide"), target: taskCommandTargetSchema, payload: usagePauseDecidePayloadSchema }).strict(),
  z
    .object({ ...effectiveCommandFields, verb: z.literal("recovery-retry"), target: commandTargetSchema, payload: recoveryRetryPayloadSchema })
    .strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("retry-task"), target: groupCommandTargetSchema, payload: retryTaskPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb:z.literal("verify-saved-result"), target:taskCommandTargetSchema, payload:verifySavedResultPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("settle-unknown-usage"), target: groupCommandTargetSchema, payload: settleUnknownUsagePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("settle-approximate-usage"), target: groupCommandTargetSchema, payload: settleApproximateUsagePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("close-run"), target: groupCommandTargetSchema, payload: closeRunPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("accept-attempt"), target: groupCommandTargetSchema, payload: acceptAttemptPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("abandon-run"), target: groupCommandTargetSchema, payload: abandonRunPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("reopen-task"), target: groupCommandTargetSchema, payload: reopenTaskPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("accept-no-change"), target: groupCommandTargetSchema, payload: acceptNoChangePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("shutdown"), target: globalCommandTargetSchema, payload: shutdownPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-workspace-mode"), target: repositoryCommandTargetSchema, payload: setWorkspaceModePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-integration-scheme"), target: repositoryCommandTargetSchema, payload: setIntegrationSchemePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-check-settings"), target: checkSettingsTargetSchema, payload: setCheckSettingsPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-scheduled-check"), target: checkSettingsTargetSchema, payload: setScheduledCheckPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-check-locks"), target: checkSettingsTargetSchema, payload: setCheckLocksPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-flow-settings"), target: checkSettingsTargetSchema, payload: setFlowSettingsPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-flow-locks"), target: checkSettingsTargetSchema, payload: setFlowLocksPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-start"), target: flowsCommandTargetSchema, payload: flowStartPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-message"), target: flowsCommandTargetSchema, payload: flowMessagePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-plan"), target: flowsCommandTargetSchema, payload: flowPlanPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-rerun"), target: flowsCommandTargetSchema, payload: flowRerunPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-answer"), target: flowsCommandTargetSchema, payload: flowAnswerPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-effect"), target: flowsCommandTargetSchema, payload: flowEffectPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-pool"), target: flowsCommandTargetSchema, payload: flowPoolPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("plan-library-save"), target: planLibraryCommandTargetSchema, payload: planLibrarySavePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("plan-library-import"), target: planLibraryCommandTargetSchema, payload: planLibraryImportPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("plan-library-archive"), target: planLibraryCommandTargetSchema, payload: planLibraryArchivePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("schedule-set"), target: scheduleCommandTargetSchema, payload: scheduleSetPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("schedule-enable"), target: scheduleCommandTargetSchema, payload: scheduleEnablePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("schedule-remove"), target: scheduleCommandTargetSchema, payload: scheduleRemovePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("schedule-resume"), target: scheduleCommandTargetSchema, payload: scheduleResumePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("schedule-from-group"), target: groupCommandTargetSchema, payload: scheduleFromGroupPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("flow-plan-step"), target: flowsCommandTargetSchema, payload: flowPlanStepPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("run-check-now"), target: repositoryCommandTargetSchema, payload: checkKindPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("resume-check"), target: repositoryCommandTargetSchema, payload: checkKindPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-criteria-review"), target: repositoryCommandTargetSchema, payload: setCriteriaReviewPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-group-integration"), target: groupCommandTargetSchema, payload: setGroupIntegrationPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("retry-integration"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("integrate-now"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("resolve-integration-conflict"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("recheck-acceptance"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("waive-acceptance"), target: groupCommandTargetSchema, payload: waiveAcceptancePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("accept-test-changes"), target: groupCommandTargetSchema, payload: acceptTestChangesPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("answer-preexisting-failure"), target: groupCommandTargetSchema, payload: answerPreexistingFailurePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("review-accept"), target: groupCommandTargetSchema, payload: reviewNotePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("review-rerun"), target: groupCommandTargetSchema, payload: reviewNotePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("review-fix"), target: groupCommandTargetSchema, payload: reviewFixPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("allow-request"), target: groupCommandTargetSchema, payload: allowRequestPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("revoke-allowance"), target: groupCommandTargetSchema, payload: revokeAllowancePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("resolve-folder-change"), target: groupCommandTargetSchema, payload: resolveFolderChangePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("multi-dir-landing"), target: groupCommandTargetSchema, payload: multiDirLandingPayloadSchema }).strict(),
  // Issue-fixes spec §6.3: archive and unarchive, group target, empty payload.
  z.object({ ...effectiveCommandFields, verb: z.literal("archive-group"), target: groupCommandTargetSchema, payload: archiveGroupPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("unarchive-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  // Tester #355: close and unclose, group target, empty payload.
  z.object({ ...effectiveCommandFields, verb: z.literal("close-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("unclose-group"), target: groupCommandTargetSchema, payload: emptyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("approve-pending-decision"), target: groupCommandTargetSchema, payload: approvePendingDecisionPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("reject-pending-decision"), target: groupCommandTargetSchema, payload: rejectPendingDecisionPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("ratify-flagged-decision"), target: groupCommandTargetSchema, payload: ratifyFlaggedDecisionPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-orchestration-settings"), target: orchestrationCommandTargetSchema, payload: setOrchestrationSettingsPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("add-group-dependency"), target: groupCommandTargetSchema, payload: addGroupDependencyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("remove-group-dependency"), target: groupCommandTargetSchema, payload: groupDependencyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("correction-debug-open"), target: groupCommandTargetSchema, payload: correctionDebugOpenPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("system-debug-open"), target: groupCommandTargetSchema, payload: systemDebugOpenPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("correction-record"), target: correctionsCommandTargetSchema, payload: correctionRecordPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("correction-close"), target: correctionsCommandTargetSchema, payload: correctionClosePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("correction-withdraw"), target: correctionsCommandTargetSchema, payload: correctionWithdrawPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-agent-preferences"), target: operatorCommandTargetSchema, payload: setAgentPreferencesPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("apply-agent-update"), target: operatorCommandTargetSchema, payload: applyAgentUpdatePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-task-labels"), target: taskCommandTargetSchema, payload: setTaskLabelsPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-task-loop"), target: taskCommandTargetSchema, payload: setTaskLoopPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-open"), target: groupCommandTargetSchema, payload: effectiveRequirementOpenPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-answer"), target: groupCommandTargetSchema, payload: requirementAnswerPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-consensus"), target: groupCommandTargetSchema, payload: requirementConsensusPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-draft-feedback"), target: groupCommandTargetSchema, payload: requirementDraftFeedbackPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-draft-accept"), target: groupCommandTargetSchema, payload: requirementDraftAcceptPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-draft-edit"), target: groupCommandTargetSchema, payload: requirementDraftEditPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-clarify-more"), target: groupCommandTargetSchema, payload: requirementClarifyMorePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-classify"), target: groupCommandTargetSchema, payload: requirementClassifyPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-revise"), target: groupCommandTargetSchema, payload: requirementRevisePayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-set-agent"), target: groupCommandTargetSchema, payload: requirementSetAgentPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-resplit"), target: groupCommandTargetSchema, payload: requirementResplitPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("requirement-amend-criterion"), target: groupCommandTargetSchema, payload: requirementAmendCriterionPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-spend-cap"), target: spendCommandTargetSchema, payload: setSpendCapPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("clear-spend-cap"), target: spendCommandTargetSchema, payload: clearSpendCapPayloadSchema }).strict(),
  z.object({ ...effectiveCommandFields, verb: z.literal("set-usage-calendar"), target: spendCommandTargetSchema, payload: setUsageCalendarPayloadSchema }).strict(),
]);

function refineCommandIdentity(
  value: z.infer<typeof rawAuthorityCommandVariants> | z.infer<typeof effectiveAuthorityCommandVariants>,
  ctx: z.RefinementCtx,
): void {
  if (value.verb === "import-plan" && value.target.groupId !== value.payload.groupId) {
    issue(ctx, ["target", "groupId"], "command-target-payload-mismatch");
  }
  if (value.verb === "requirement-open" && value.target.groupId !== value.payload.groupId) {
    issue(ctx, ["target", "groupId"], "command-target-payload-mismatch");
  }
  if (value.verb === "recovery-retry") {
    if (value.payload.scope === "run") {
      if (value.target.kind !== "run" || value.target.runId !== value.payload.runId) {
        issue(ctx, ["target"], "command-target-payload-mismatch");
      }
    } else if (value.target.kind !== "group" || value.target.groupId !== value.payload.groupId) {
      issue(ctx, ["target"], "command-target-payload-mismatch");
    }
  }
}

export const rawAuthorityCommandSchema = rawAuthorityCommandVariants.superRefine(refineCommandIdentity);
export const effectiveAuthorityCommandSchema = effectiveAuthorityCommandVariants.superRefine(refineCommandIdentity);
export const authorityCommandSchema = z.union([rawAuthorityCommandSchema, effectiveAuthorityCommandSchema]);

export const controlConfigSchema = z
  .object({
    schema: z.literal("orca-control-config-v1"),
    epoch: nonemptyString,
    repositories: z.array(z.object({ repoId: idSchema, displayName: nonemptyString }).strict()),
    plans: z.array(z.object({ planId: idSchema, repoId: idSchema, displayName: nonemptyString }).strict()),
    profiles: z.array(
      z
        .object({
          profileId: idSchema,
          profileHash: hashSchema,
          allowedWorkKinds: z.array(webWorkKindSchema).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, [])),
          contextTokenizer: z.object({ tokenizerId: nonemptyString, tokenizerVersion: nonemptyString }).strict().nullable(),
          workMaxOutputTokens: positiveSafeInteger.nullable(),
          declared: capabilityViewSchema,
          observed: capabilityViewSchema,
          observedAt: canonicalTimestampSchema,
          probeFailureCode: nonemptyString.nullable(),
          // Tester follow-up B T3 (#224): the profile's estimate instruction version (null without an estimator
          // preflight), so a client can warn when it is older than the newest the panel holds. Optional: older panels.
          // #381 (session 3ba26002, human ruling 2): no longer sent -- Orca always uses its newest instruction, and the
          // warning is gone; kept optional so an older panel's config still parses.
          estimatorInstructionVersion: nonemptyString.nullable().optional(),
        })
        .strict(),
    ),
    // Assembly spec §10 (ruling R7): null is "no estimator was configured on this process", which
    // is a state the panel serves rather than a state it refuses to boot in.
    defaults: z
      .object({ estimatorProfileId: idSchema, estimatorProfileHash: hashSchema, estimateMode: z.enum(["strict", "soft"]) })
      .strict()
      .nullable(),
    // Assembly spec §9.2 (ruling R6). Per process, for the life of the epoch. Deliberately NOT
    // inferable from `profiles[].probeFailureCode`, which answers a per-profile, per-probe question
    // -- see §9.3: letting one stand in for the other blends two facts of different sizes.
    executionPort: z.enum(["configured", "unconfigured"]),
    // Issue 92: present only when the boot knows why there is no port (the installed ccloop could not be used).
    executionPortReason: nonemptyString.optional(),
    errorCatalog: z.array(z.object({ code: nonemptyString, status: safeInteger }).strict()),
  })
  .strict()
  .superRefine((value, ctx) => {
    requireSortedUnique(value.repositories, (entry) => entry.repoId, ctx, ["repositories"]);
    requireSortedUnique(value.plans, (entry) => entry.planId, ctx, ["plans"]);
    requireSortedUnique(value.profiles, (entry) => entry.profileId, ctx, ["profiles"]);
    requireSortedUnique(value.errorCatalog, (entry) => entry.code, ctx, ["errorCatalog"]);
  });

// N1 spec §11.2: the requirement line of the summary, on the existing 2-second changeSeq pull. Tool-reported numbers only.
export const requirementSummarySchema = z.object({
  roundNo: positiveSafeInteger.nullable(), roundState: z.enum(ROUND_STATES).nullable(), openQuestions: safeInteger,
  // Tester #515: glossary entries and ADRs the round still waits on -- an empty `answer --finish` accepts them all.
  openProposals: safeInteger.optional(),
  draftNo: positiveSafeInteger.nullable(), draftState: z.enum(DRAFT_STATES).nullable(),
  waiting: z.enum(REQUIREMENT_WAITING).nullable(), reasonCode: nonemptyString.nullable(),
  exportState: z.enum(["not-due", "pending", "done", "conflict"]),
  used: amountSchema, reserved: amountSchema, limit: budgetAmountSchema, usageUnknown: z.boolean(),
  // Final review finding 4: the requirement's call blocked by the driver, and why; the group view refuses a clarifying
  // group (DR25), so this is where its reason and its run-scoped recovery-retry are shown.
  // Plan follow-up B, T10: `next` names `orca requirement set-agent` when the call is blocked on its agent.
  blockedRun: z.object({ runId: idSchema, reason: nonemptyString.nullable(), next: nonemptyString.optional() }).strict().nullable(),
  // Spec 2026-10-27 single-call unknown usage §9 R1, R6: present only when blockedRun is a call blocked on unknown usage --
  // the remaining grant its retry charges, and ccloop's lower bound on what it spent (null when none was observed).
  blockedRunCharge: z.object({ tokens: safeInteger, usageLowerBound: positiveSafeInteger.nullable() }).strict().optional(),
  // Issue #75: the slug a round named (null before), so the requirement list can name a requirement without its view.
  // Optional on the wire so older fixtures still parse; the server always gives it.
  slug: nonemptyString.nullable().optional(),
  // Task 10a (session 0e13a9b7): the short title the latest clarify round gave; absent while none did. The cards show it.
  title: nonemptyString.optional(),
  // Issue 91 review fix: present only on a handoff-unresolved stop -- whether recovery-retry can act on it.
  stopRetryable: z.boolean().optional(),
  // Dogfood finding (1) (session 3ba26002): present only when the current round or draft ended `requirement-agent-quota`
  // -- its call's provider text, the reset that text names (epoch ms, null when none) and what to do next.
  agentQuota: z.object({ detail: nonemptyString.nullable(), resetAt: safeInteger.nullable(), next: nonemptyString }).strict().optional(),
  // #557: the conflicts the accepted draft reported and the person accepted anyway, with who and when. Absent for
  // conflict-free acceptance and for groups written before this record existed.
  ideaShapes: z.array(ideaShapeFindingSchema).min(1).optional(),
  acceptedIdeaShapes: acceptedIdeaShapesSchema.optional(),
  acceptedConflicts: z.object({ draftNo: positiveSafeInteger, acceptedAt: nonemptyString, acceptedBy: nonemptyString,
    entries: z.array(z.object({ criterion: nonemptyString, feedback: nonemptyString.optional(), why: nonemptyString }).strict()).min(1) }).strict().optional(),
  // #542: a person's amendments of accepted criteria, in order; absent until the first.
  criterionAmendments: z.array(criterionAmendmentViewSchema).min(1).optional(),
  // Tester #542: present only while clarification is open and the latest round is a closing round; `closingAfter`, only
  // when that closing round failed -- the answered round whose criteria are still the ones written before its answers.
  closing: z.literal(true).optional(), closingAfter: positiveSafeInteger.optional(),
  // Tester #548 §6: present only when the latest chain round with a result states no delivery order and an earlier chain
  // round stated one -- both by chain position.
  deliveryOrderDropped: z.object({ stated: positiveSafeInteger, latest: positiveSafeInteger }).strict().optional(),
}).strict();
export type RequirementSummaryV1 = z.infer<typeof requirementSummarySchema>;

export { suiteCountEvidenceViewSchema } from "./suiteCountEvidenceProtocol.js";
import { suiteCountEvidenceViewSchema } from "./suiteCountEvidenceProtocol.js";

const acceptanceFailureIdentitySchema = z.object({ key: hashSchema, file: nonemptyString, testPath: z.array(nonemptyString), diagnosticHash: hashSchema }).strict();
/** Spec 2026-12-02 V1-b: a check red first and green on a whole re-run, nothing owned by the change (checkCommand.ts). */
export const intermittentCheckSchema = z.object({
  command: nonemptyString, classification: z.enum(["intermittent", "intermittent-unidentified"]), exits: z.array(nonemptyString).min(2).max(3),
  tests: z.array(z.object({ file: nonemptyString, testPath: z.array(nonemptyString) }).strict()).max(20),
}).strict();
const acceptanceIdentityComparisonSchema = z.object({
  command: nonemptyString, base: commitShaSchema.nullable(), setupDigest: hashSchema, reporter: z.literal("node-test-tap-v1"),
  baselineSource: z.enum(["stored", "collected", "unavailable"]),
  tipAttempts: z.array(z.object({
    exit: nonemptyString,
    failureIdentityStatus: z.enum(["complete", "unsupported", "ambiguous"]).optional(),
    failureIdentities: z.array(acceptanceFailureIdentitySchema).optional(),
    reportedFailures: safeInteger.nullable().optional(), blockCount: safeInteger.optional(), tests: safeInteger.nullable().optional(), tail: z.string().max(2048).optional(),
  }).strict()),
  baseIdentities: z.array(acceptanceFailureIdentitySchema), tipIdentities: z.array(acceptanceFailureIdentitySchema),
  reason: z.enum(["new-failure", "non-comparable", "baseline-unavailable", "base-green", "intermittent-introduced", "intermittent-unidentified-touched"]).optional(),
}).strict();
const acceptanceTestChangesSchema = z.object({
  // #668: a scan that could not finish records no digest ("", groupAcceptance.ts / deliveredAcceptance.ts) beside its
  // `error`; refusing it here made the whole group summary unreadable exactly when the person had to act.
  base: commitShaSchema.optional(), paths: z.array(nonemptyString), weakeningSignals: z.array(nonemptyString), digest: hashSchema.or(z.literal("")),
  error: z.string().max(2048).optional(),
  pendingResult: z.enum(["passed", "failed", "passed-relative", "not-needed", "not-run", "waived"]).optional(),
  disposition: z.object({ tip: commitShaSchema, digest: hashSchema, by: nonemptyString, note: nonemptyString, at: safeInteger,
    // #721: the review round that accepted the changes; the tip a delivered commit's disposition was carried from.
    review: z.object({ roundNo: positiveSafeInteger, runId: idSchema.nullable() }).strict().optional(), carriedFrom: commitShaSchema.optional() }).strict().optional(),
  // #721 (N3): why the review's counting round did not accept the pending changes.
  reviewBlockers: z.object({ roundNo: positiveSafeInteger, blockers: z.array(nonemptyString) }).strict().optional(),
}).strict();

/** Tester #552: the automatic-confirm blockers a person must act on (autoConfirm.ts says why each is, or is not, here). */
export { AWAITING_CONFIRM_CODES } from "./workHealth.js";

const groupProblemSchema = z.object({ code: nonemptyString, why: nonemptyString, next: z.array(nonemptyString).min(1) }).strict();
/** The kinds of Overview step rows; the group summary's `needsYouStep` names one of the problem kinds (#749). */
export const OVERVIEW_STEP_KINDS = ["requirement-answer", "requirement-review", "requirement-attention", "budget-review", "start-review", "task-attention", "stop-review", "recovery-review", "integration-review", "acceptance-warning", "review-note", "confirm-review"] as const;
export const groupSummarySchema = z
  .object({
    groupId: idSchema,
    repoId: idSchema,
    // Tester #419/#370: an archived (or closed) group's shown state is the terminal mark, with `storedState` beside it
    // (the status the guards read). The stored status itself never leaves the seven values below.
    state: z.enum(["clarifying", "draft", "ready", "running", "review", "done", "blocked", "archived", "closed"]),
    // Tester #361 (plan 2026-11-18 batch D, V2): `state` is the shown word -- `running` while a stored `ready`/`review` group
    // has work under way; `storedState` is the stored status, present only when it differs from `state`.
    storedState: z.enum(["clarifying", "draft", "ready", "running", "review", "done", "blocked"]).optional(),
    commandRevision: positiveSafeInteger,
    projectionSeq: positiveSafeInteger,
    stopMode: z.enum(["pause", "shutdown", "handoff"]).nullable(),
    stopState: z.enum(["paused", "handoff-pending", "handoff-partial", "handoff-unresolved", "handoff-complete"]).nullable(),
    claimBlocked: z.boolean(),
    recoveryBlockerCount: safeInteger,
    // Tester follow-up K, item 1: the one needs-you rule (src/panel/controlOverview.ts, PROBLEM_KINDS): true exactly when
    // Overview gives this group a problem row. Optional: absent where the overview could not read the group.
    needsYou: z.boolean().optional(),
    // #749: the problem row that set `needsYou` (its first in Overview's order), so every surface names the same reason.
    // Absent when `needsYou` is false or the overview could not read the group.
    needsYouStep: z.object({ kind: z.enum(OVERVIEW_STEP_KINDS), reason: z.string().min(1) }).strict().optional(),
    // Tester #552: on a draft waiting for `orca group confirm` whose automatic confirm a person must take over, why
    // (autoConfirm.ts PERSON_CONFIRM_CODES). Absent everywhere else, and on a draft Orca will confirm itself.
    awaitingConfirm: z.enum(AWAITING_CONFIRM_CODES).optional(),
    // Labels and progress spec §4.1 (§8 R14, R19): tasks done out of the plan's tasks. Optional on the wire so older
    // fixtures still parse; the server always gives it. The group view's `summary` is this same object (finding F7).
    completion: z.object({ done: safeInteger, total: safeInteger }).strict().optional(),
    // N1 spec §11.2: present on every group that carries a requirement block (a clarifying group, or the one it became).
    requirement: requirementSummarySchema.optional(),
    // Issue-fixes spec §6.2: optional on the wire so older fixtures parse; the server always gives every one. `goal` is the
    // plan's goal, or a clarifying group's idea; `branch` is orca/<groupId>; `counts` are §6.1's categories over the plan's
    // tasks (a work item that cannot be read is in no count); `updatedAt` is the `at` of the group's newest activity row,
    // null before the first; `archived` says whether the body carries an archive mark (§6.3).
    goal: nonemptyString.optional(),
    branch: nonemptyString.optional(),
    // Tester #376: `settling` counts the tasks whose current run landed and waits for its settle (not in `running`); present
    // only when non-zero.
    counts: z.object({ idle: safeInteger, running: safeInteger, waiting: safeInteger, blocked: safeInteger, done: safeInteger, settling: safeInteger.optional() }).strict().optional(),
    updatedAt: safeInteger.nullable().optional(),
    archived: z.boolean().optional(),
    // Tester #355: which terminal mark `archived` is -- present (with `archived: true`) on every group carrying one. A
    // closed group is frozen exactly as an archived one, so every reader of `archived` treats it alike.
    archiveKind: z.enum(["archived", "closed"]).optional(),
    // Feedback #53: a start wake is undelivered or a task is executing (an active run or a busy work status). A
    // Web-started group stays `ready` through its first run, so this, not `state`, says it is not startable.
    // Given for every group with a plan; optional on the wire so older fixtures still parse.
    executionPending: z.boolean().optional(),
    // Session 3cfc2e73 D2 (spec 2026-11-05 §3.2): present (true) only when the group is not blocked and a non-estimate
    // run of it went over its grant -- in a group with no token limit a breach is recorded, not blocking. The Board's chip.
    overGrant: z.boolean().optional(),
    // Debug task plan Task 6: present only on a group a correction opened (its debug mark), so the panel labels it.
    // Task 13: the mark's facts the group view shows -- the frozen input's missing pieces, why the agent fell back, where
    // the checks came from and what the landing did about the correction. Optional so a Task 6 summary still parses.
    debug: z.object({
      correctionId: nonemptyString, ordinal: positiveSafeInteger,
      missing: z.array(z.enum(["run", "base", "attemptSha", "objects", "contract"])).optional(),
      agentFallback: z.object({ reason: nonemptyString }).strict().nullable().optional(),
      checks: z.object({ from: z.enum(["original", "original+named", "named"]), namedBy: z.enum(["human", "agent"]).nullable() }).strict().optional(),
      // As driveRecord.ts's closingSchema (not imported: that module reaches the store).
      closing: z.discriminatedUnion("state", [
        z.object({ state: z.literal("written"), relPath: nonemptyString, fixRunId: nonemptyString }).strict(),
        z.object({ state: z.literal("refused"), reason: nonemptyString }).strict(),
        z.object({ state: z.literal("chose-instead-missing") }).strict(),
        z.object({ state: z.literal("closed-by-human-first"), commit: nonemptyString }).strict(),
      ]).nullable().optional(),
    }).strict().optional(),
    // Kanban spec 2026-10-20 §3.1-§3.4: present only on a group confirmed since start-on-confirm exists (a row in
    // group_orchestration). `state` is the orchestrator's own answer (src/control/orchestration.ts); `refusal.persistent`
    // marks a start refused PERSISTENT_REFUSALS times in a row (needs-you for this group only).
    // Kanban spec §4: a board card's facts; given for every group with a plan (optional so older fixtures parse).
    card: z.object({
      // Tester #479: `waitingForBudget`, the ready tasks (dependencies met, no run) left unclaimed while the headroom is 0;
      // absent otherwise. Tester #499: the three finite dimensions ride beside tokens (only tokens may be unbounded), so a
      // card never reads a budget as tokens alone.
      budget: z.object({ usedTokens: safeInteger, limitTokens: safeInteger.nullable(), reservedTokens: safeInteger, headroomTokens: safeInteger.nullable(),
        usedActiveMs: safeInteger, limitActiveMs: safeInteger, usedAttempts: safeInteger, limitAttempts: safeInteger, usedSessions: safeInteger, limitSessions: safeInteger,
        waitingForBudget: positiveSafeInteger.optional() }).strict(),
      pendingDecisions: safeInteger,
      // Tester #229 (plan 2026-11-10 follow-up B, T1): `next`, the command that resumes the failed task's run in place --
      // only when it is blocked at a step other than C. Tester #605: a settled required-check failure adds the owner's other
      // exit (`alternatives`, accept-attempt), present only where that command would be taken; absent for every other cause.
      firstFailure: z.object({ taskId: idSchema, cause: nonemptyString, next: nonemptyString.optional(), note: nonemptyString.optional(),
        alternatives: z.array(nonemptyString).min(1).optional(), failingCommand: nonemptyString.optional() }).strict().nullable(),
      // Checks spec 2026-10-22 §6.6, §7: model-review findings waiting on this group (not dismissed) that another group
      // -- the review -- owns and names this one among its involved groups; present only when there is one.
      reviewFindings: z.object({ major: safeInteger, minor: safeInteger }).strict().optional(),
      // Budget defaults spec 2026-11-11 §7 item 4: in a group with no token limit and a ready estimate for its plan, the
      // tasks' summed expectation and summed use (null when any task's usage is unknown); absent otherwise.
      expectation: z.object({ expectedTokens: safeInteger.nonnegative(), usedTokens: safeInteger.nonnegative().nullable() }).strict().optional(),
      // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S7): an expectation-model group's forecast --
      // what its work is expected to cost in total (costForecast.ts, from the frozen reference); absent when a task is
      // unpriced and for other groups.
      forecast: groupForecastSchema.optional(),
      // Tester follow-up G spec §2.4/§2.5: absent unless a task is over its expectation or waits on a person.
      budgetAlerts: z.object({ overExpectation: safeInteger.nonnegative(), waitingDecision: safeInteger.nonnegative(), groupCapReached: safeInteger.nonnegative() }).strict().optional(),
      // Tester #328 residual: pending decisions refused to tier 0 (a person approves or rejects them), by the task whose run
      // recorded them (null: the run is not this group's task run); absent when there are none.
      tier0Pending: z.array(z.object({ taskId: idSchema.nullable(), count: positiveSafeInteger }).strict()).min(1).optional(),
    }).strict().optional(),
    // Kanban spec §3.3: the group's direct prerequisites (a person's edges), only when it has any.
    dependsOn: z.array(idSchema).min(1).optional(),
    // Tester #327: present (true) only once this group is done for its dependents (groupEdges.ts prerequisiteDone) --
    // the moment a group listing it in `dependsOn` stops waiting for it. It is this group's own fact, so it is sent
    // whenever this group's summary is, and a dependent's Dependencies card reads it from here, not from its own row.
    landed: z.literal(true).optional(),
    // System debug task spec 2026-10-21 §3.5: present only on a group Orca opened itself (its systemDebug mark).
    systemDebug: z.object({
      source: systemDebugSourceSchema, stackOn: idSchema.nullable(),
      settled: z.object({ state: nonemptyString, at: safeInteger, detail: z.string().nullable() }).strict().nullable(),
      // Tester #419/#485: the criteria-review judge's code-defined work cap, when its source task had no token ceiling.
      criteriaReviewBudget: positiveSafeInteger.optional(),
    }).strict().optional(),
    // §3.5: a task of this group escalated by the ladder; `exhausted` is level 3 (needs you), the others are Orca's work.
    escalation: z.array(z.object({
      taskId: idSchema, debugGroupId: idSchema, state: z.enum(["debugging", "rerunning", "exhausted"]), reason: z.string().nullable(),
    }).strict()).min(1).optional(),
    // Tester #174: the criteria-review judges opened for this group's flagged tasks; a failed judge stays visible here,
    // on the parent, instead of only on the judge's own group. Optional so a group without one parses unchanged.
    criteriaReviews: z.array(z.object({
      taskId: idSchema, debugGroupId: idSchema, state: z.enum(["debugging", "justified", "restored", "failed"]), reason: z.string().nullable(),
      // Tester #485: on `group-cap-reached`, the debug group's limit that funds its stopped run again (limit + observed).
      raiseLimitTo: positiveSafeInteger.optional(),
    }).strict()).min(1).optional(),
    // Tester follow-up E §5 (#241): the group's acceptance on its final tip (groupAcceptanceRecord.ts); `problem` is
    // `group-acceptance-failed:<command>` when it failed. Optional so a group without a record parses unchanged.
    acceptance: z.object({
      tip: commitShaSchema.nullable(), result: z.enum(["passed", "passed-relative", "failed", "not-needed", "not-run", "waived", "test-change-pending"]),
      why: z.enum(["single-landing", "multi-repo", "dir", "work-branch-missing"]).optional(), landings: safeInteger.optional(),
      commands: z.array(z.object({ command: nonemptyString, exit: nonemptyString, ms: safeInteger }).strict()),
      tail: z.string().max(2048).optional(), at: safeInteger,
      waived: z.object({ by: nonemptyString, note: z.string(), at: safeInteger }).strict().optional(),
      identityComparisons: z.array(acceptanceIdentityComparisonSchema).optional(),
      intermittent: z.array(intermittentCheckSchema).max(64).optional(),
      testChanges: acceptanceTestChangesSchema.optional(),
      problem: nonemptyString.optional(),
      // Full suite spec 2026-11-12 §4-§5 (#279): the project's full-suite command and its runs' exits (null: none set, with
      // the suggestion code detected); `warning` is `full-suite-not-set` or `full-suite-flaky:<command>`, never blocking.
      // Spec 2026-12-02 V1-b: a red first run is re-run whole up to twice, so a suite records at most three exits.
      fullSuite: z.object({ command: nonemptyString.nullable(), suggestion: nonemptyString.nullable(), exits: z.array(nonemptyString).max(3), flaky: z.boolean(),
        baseline: z.object({ tip: commitShaSchema, exits: z.array(nonemptyString).max(2), tail: z.string().max(2048).optional(), tests: safeInteger.nullable().optional() }).strict().optional(),
        tests: safeInteger.nullable().optional(), invocationTests: z.array(safeInteger.nullable()).optional(),
        baselineCount: z.object({ state: z.enum(["counted", "unavailable"]), tests: safeInteger.nullable(), source: z.enum(["base-suite", "failure-baseline"]).optional() }).strict().optional(),
        reported: safeInteger.optional() }).strict().optional(),
      warning: nonemptyString.optional(),
      // Tester #387: where the suite ran and what the tree held there (tip and, once it runs, base counts); absent on older rows.
      evidence: z.object({
        cwd: nonemptyString.nullable(), head: nonemptyString.nullable(),
        trackedFiles: safeInteger.nullable(), testFiles: safeInteger.nullable(), tests: safeInteger.nullable(),
        baselineTrackedFiles: safeInteger.nullable().optional(), baselineTestFiles: safeInteger.nullable().optional(), baselineTests: safeInteger.nullable().optional(),
        suiteTests: z.array(safeInteger.nullable()).optional(),
        baselineCount: z.object({ state: z.enum(["counted", "unavailable"]), tests: safeInteger.nullable(), source: z.enum(["base-suite", "failure-baseline"]).optional() }).strict().optional(),
        shortfall: z.object({ tests: safeInteger, baselineTests: safeInteger }).strict().optional(),
      }).strict().optional(),
      // Tester follow-up K, item 2: present (true) only on a `passed` acceptance that ran no full suite (none adopted).
      passedWithoutFullSuite: z.literal(true).optional(),
    }).strict().optional(),
    // Delivery tail spec D3: the acceptance on a local delivery's commit (groupAcceptanceRecord.ts); `problem` is
    // `delivered-acceptance-failed:<command>` when it failed. Optional so a group without a record parses unchanged.
    deliveredAcceptance: z.object({
      tip: commitShaSchema, commit: commitShaSchema, result: z.enum(["passed", "passed-relative", "failed", "not-needed", "waived", "test-change-pending"]),
      why: z.enum(["same-tree", "already-in-target", "before-record"]).optional(),
      commands: z.array(z.object({ command: nonemptyString, exit: nonemptyString, ms: safeInteger }).strict()),
      tail: z.string().max(2048).optional(), at: safeInteger,
      waived: z.object({ by: nonemptyString, note: z.string(), at: safeInteger }).strict().optional(),
      identityComparisons: z.array(acceptanceIdentityComparisonSchema).optional(),
      intermittent: z.array(intermittentCheckSchema).max(64).optional(),
      testChanges: acceptanceTestChangesSchema.optional(),
      evidence: z.object({
        cwd: nonemptyString.nullable(), head: nonemptyString.nullable(),
        trackedFiles: safeInteger.nullable(), testFiles: safeInteger.nullable(), tests: safeInteger.nullable(),
        baselineTrackedFiles: safeInteger.nullable().optional(), baselineTestFiles: safeInteger.nullable().optional(), baselineTests: safeInteger.nullable().optional(),
        suiteTests: z.array(safeInteger.nullable()).optional(),
        baselineCount: z.object({ state: z.enum(["counted", "unavailable"]), tests: safeInteger.nullable(), source: z.enum(["base-suite", "failure-baseline"]).optional() }).strict().optional(),
        shortfall: z.object({ tests: safeInteger, baselineTests: safeInteger }).strict().optional(),
      }).strict().optional(),
      problem: nonemptyString.optional(),
    }).strict().optional(),
    // Tester follow-up G spec §3.3: the requirement review record (requirementReviewRecord.ts); `problem` is
    // `requirement-review-not-passed:<why>` when it did not pass. Optional so a group without one parses unchanged.
    requirementReview: z.object({
      // #337 §5.5: `noted` -- a folder or multi-directory group's review that did not pass; it does not hold the group.
      state: z.enum(["pending", "reviewing", "passed", "fixing", "not-passed", "accepted", "not-run", "noted"]),
      why: z.enum(["multi-repo", "dir", "unfunded", "invalid", "cannot-judge", "rounds-exhausted", "failed", "check-conflict", "not-fixable-by-work", "test-change-only"]).optional(),
      rounds: z.array(z.object({
        roundNo: positiveSafeInteger, tip: z.string(), runId: idSchema.nullable(), at: safeInteger,
        result: z.enum(["passed", "not-met", "cannot-judge", "invalid", "failed", "unfunded"]),
        criteria: z.array(z.object({ id: nonemptyString, verdict: z.enum(["met", "not-met", "cannot-judge"]),
          evidence: z.array(z.object({ path: nonemptyString, line: safeInteger.nullable(), checked: z.string().optional() }).strict()), missing: z.string().nullable(),
          // Tester #343: optional so a round recorded before it parses unchanged.
          fixableBy: z.enum(["work", "plan", "person"]).optional(),
          // #544 (spec 2026-12-02 review-evidence-checked §2.6): optional, absent in every round recorded before it.
          prohibition: z.literal(true).optional(),
          inspected: z.array(z.object({ path: nonemptyString, occurrences: z.array(z.object({ line: safeInteger.nullable(), text: z.string() }).strict()) }).strict()).optional(),
          inspectedCut: z.literal(true).optional(), unverified: z.array(nonemptyString).optional() }).strict()),
        summary: z.string(), note: z.string().optional(), fixTaskId: idSchema.optional(), fixBy: nonemptyString.optional(),
        checkConflict: z.object({ criterionId: nonemptyString, requiredCheck: nonemptyString, because: nonemptyString }).strict().optional(),
        leftToPerson: z.array(nonemptyString).optional(),
        // Tester #377: optional so a round recorded before it parses unchanged.
        relativePass: z.array(z.object({ criterionId: nonemptyString, command: nonemptyString, tipExits: z.array(nonemptyString), baseExits: z.array(nonemptyString) }).strict()).optional(),
        // #721: the changed pre-existing tests the round was shown; optional so a round recorded before it parses unchanged.
        testChanges: z.object({ tip: nonemptyString, digest: z.string(), blockers: z.array(nonemptyString),
          answers: z.array(z.object({ path: nonemptyString, verdict: z.enum(["follows-requirement", "unexplained"]), criteria: z.array(z.string()), because: z.string() }).strict()) }).strict().optional(),
      }).strict()),
      autoFixRounds: safeInteger,
      accepted: z.object({ by: nonemptyString, note: z.string(), at: safeInteger }).strict().optional(),
      rerun: z.object({ by: nonemptyString, note: z.string(), at: safeInteger }).strict().optional(),
      problem: nonemptyString.optional(),
      // #337 §5.5: `requirement-review-noted:<why>` for a noted review (requirementReviewRecord.ts reviewNote).
      note: nonemptyString.optional(),
    }).strict().optional(),
    // Tester #359 (plan 2026-11-18 batch D, V1): a group-level problem -- a failed group or delivered acceptance, or a
    // requirement review that did not pass (#359 review I2) --
    // given beside card.firstFailure, which stays the tasks' own. Absent when there is none.
    groupProblem: groupProblemSchema.nullable().optional(),
    // #668: every group problem in answer order (controlViews.ts groupProblemsOf); the first is `groupProblem`. The CLI
    // renders these and derives none of its own. Absent when there is none.
    groupProblems: z.array(groupProblemSchema).min(1).optional(),
    // Tester follow-up G §6.2 (#269): the landing watch's last record (landingWatchRecord.ts); each regression's `problem`
    // is `landing-regression:<command>`. Optional so a group without a record parses unchanged.
    landingWatch: z.object({
      tip: commitShaSchema, at: safeInteger,
      commands: z.array(z.object({ command: nonemptyString, exit: nonemptyString, ms: safeInteger, tail: z.string().max(2048).optional() }).strict()),
      // Tester #603: commands skipped because the file they name is a later task's (a legal intermediate state), counted
      // rather than carried in `commands`. Absent when none did not run.
      notRun: safeInteger.optional(),
      regressions: z.array(z.object({
        command: nonemptyString, landedTaskIds: z.array(idSchema), tip: commitShaSchema, exit: nonemptyString,
        tail: z.string().max(2048).optional(), since: safeInteger, problem: nonemptyString,
      }).strict()),
      // Tester #371: present when nothing is left to land (the watch's own stop rule, landingWatchRecord.ts
      // watchHasNothingLeft), so the group acceptance decides the final tip; the regressions are then the watch's last
      // record, not problems.
      supersededBy: z.literal("acceptance").optional(),
    }).strict().optional(),
    // Tester follow-up G §6.3 (#189): what this group lets through (groupAllowances.ts), revoked ones included. Omitted when none.
    allowances: z.array(groupAllowanceSchema).min(1).optional(),
    orchestration: z.object({
      mode: z.enum(["run", "hold"]),
      state: z.enum(["held", "started", "stopped", "waiting-prerequisite", "backoff", "waiting-slot", "queued"]),
      waitingFor: z.array(idSchema),
      refusal: z.object({ code: nonemptyString, count: positiveSafeInteger, persistent: z.boolean() }).strict().nullable(),
    }).strict().optional(),
    // Dir-requirements spec §9.4: a dir group's placement record (§8.2 minus `pending.from/to`), for the group page and
    // the overview's needs-you row. Optional so every other group's summary parses unchanged.
    placement: z.object({
      workspaceKind: z.literal("dir"),
      state: z.enum(["idle", "folder-changed", "folder-unwritable", "folder-missing", "failed"]),
      tip: commitShaSchema.nullable(),
      landedTip: commitShaSchema.nullable(),
      pending: z.object({
        tip: commitShaSchema, tmp: z.array(z.object({ path: z.string(), name: z.string() }).strict()),
        aside: z.array(z.object({ path: z.string(), name: z.string() }).strict()), dirs: z.array(z.string()),
      }).strict().nullable(),
      changed: z.array(z.string()), changedTotal: safeInteger,
      unwritable: z.array(z.object({ path: z.string(), reason: z.string() }).strict()), unwritableTotal: safeInteger,
      withheld: z.array(z.object({ path: z.string(), reason: z.string(), toEntry: z.string(), by: z.string().optional(), at: z.number().optional() }).strict()),
      watch: z.string().nullable(), detail: z.string().nullable(),
      resolution: z.object({ id: z.string(), action: folderChangeActionSchema, by: z.string(), at: z.number() }).strict().nullable(),
      at: safeInteger,
    }).strict().optional(),
    // Scheduled flows and groups spec 2026-10-24 §13.3: the schedule that started this group and why its fire waits.
    scheduleStart: z.object({ scheduleId: idSchema, name: nonemptyString, slot: safeInteger, waitingReason: nonemptyString.nullable() }).strict().optional(),
    // Multi-directory projects spec §9.4, §12: a multi group's directories and its landing, for the group's integration
    // region (per-directory state, both answers) and the overview's needs-you row. Optional so every other group's
    // summary keeps its bytes; `landing` is null until accept freezes it.
    multiDir: z.object({
      project: idSchema,
      dirs: z.array(z.object({
        key: nonemptyString, kind: z.enum(["repo", "dir"]), primary: z.boolean(),
        delivery: z.enum(["keep", "local", "push-target", "place"]).nullable(),
        lastLanded: commitShaSchema.nullable(), landed: z.boolean(), failed: z.boolean(),
        placement: z.object({
          state: z.enum(["idle", "folder-changed", "folder-unwritable", "folder-missing", "failed"]),
          detail: z.string().nullable(), changedTotal: safeInteger, unwritableTotal: safeInteger,
        }).strict().optional(),
      }).strict()).min(2).max(8),
      landing: z.object({
        state: z.enum(["idle", "prechecking", "landing", "landed", "partial", "blocked", "folder-changed", "folder-unwritable"]),
        landedKeys: z.array(nonemptyString),
        reason: z.string().nullable(), detail: z.string().nullable(), failedKey: z.string().nullable(),
        movedBeforeAny: z.union([z.literal(0), z.literal(1)]),
        resolution: z.object({
          action: z.enum(["retry-rest", "mark-resolved"]), by: nonemptyString, at: safeInteger, unlanded: z.array(nonemptyString).optional(),
        }).strict().nullable(),
        at: safeInteger,
      }).strict().nullable(),
    }).strict().optional(),
  })
  .strict();

/** Progress and human steps are navigation hints, never executable command authority. */
export const overviewDestinationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("requirement"), groupId: idSchema, region: z.enum(["answers", "draft", "problem"]) }).strict(),
  z.object({ kind: z.literal("group"), groupId: idSchema, region: z.enum(["preparation", "dispatch", "problem", "integration", "results"]), taskId: idSchema.nullable(), runId: idSchema.nullable() }).strict(),
  z.object({ kind: z.literal("recovery") }).strict(),
]);
export const overviewStepSchema = z.object({
  key: nonemptyString, groupId: idSchema.nullable(), repoId: idSchema.nullable(), taskId: idSchema.nullable(), runId: idSchema.nullable(),
  kind: z.enum(OVERVIEW_STEP_KINDS),
  reason: nonemptyString, ownerRequired: z.boolean(), destination: overviewDestinationSchema,
}).strict();
export const overviewIssueSchema = z.object({ groupId: idSchema.nullable(), repoId: idSchema.nullable(), reason: nonemptyString }).strict();
export const overviewSchema = z.object({
  schema: z.literal("orca-control-overview-v1"), epoch: nonemptyString, changeSeq: safeInteger,
  groups: z.array(groupSummarySchema), steps: z.array(overviewStepSchema), issues: z.array(overviewIssueSchema),
}).strict().superRefine((value, ctx) => {
  requireSortedUnique(value.groups, group => group.groupId, ctx, ["groups"]);
  if (new Set(value.steps.map(step => step.key)).size !== value.steps.length) issue(ctx, ["steps"], "duplicate-overview-step");
});
export type OverviewV1 = z.infer<typeof overviewSchema>;
export type OverviewStepV1 = z.infer<typeof overviewStepSchema>;
export type OverviewDestinationV1 = z.infer<typeof overviewDestinationSchema>;
export type OverviewIssueV1 = z.infer<typeof overviewIssueSchema>;

/** N1 spec §11.2: one requirement in full, for the Requirements section. Model content is passed as written. */
export const requirementViewSchema = z.object({
  schema: z.literal("orca-requirement-view-v1"), epoch: nonemptyString, changeSeq: safeInteger, summary: groupSummarySchema,
  requirement: z.object({
    requirementId: z.string().regex(/^[a-f0-9]{32}$/), repoId: idSchema, slug: nonemptyString.nullable(), contentLanguage: z.enum(["en", "zh"]),
    createdOn: nonemptyString, idea: nonemptyString,
    consensus: z.object({ roundNo: positiveSafeInteger, at: canonicalTimestampSchema, openBranches: z.array(nonemptyString), openQuestions: z.array(nonemptyString) }).strict().nullable(),
    acceptedDraftNo: positiveSafeInteger.nullable(), document: z.object({ sha256: hashSchema, frozenAt: canonicalTimestampSchema }).strict().nullable(),
    export: requirementExportSchema,
    // Tester #379: present only on a requirement re-split as a new group (requirementRecords.ts), each naming the other.
    resplitOf: z.object({ groupId: idSchema, draftNo: positiveSafeInteger }).strict().optional(),
    resplitAs: z.object({ groupId: idSchema, at: canonicalTimestampSchema }).strict().optional(),
    // #557: the conflicts the accepted draft reported, with who accepted them and when; absent when none were accepted.
    ideaShapes: z.array(ideaShapeFindingSchema).min(1).optional(),
    acceptedIdeaShapes: acceptedIdeaShapesSchema.optional(),
    acceptedConflicts: z.object({ draftNo: positiveSafeInteger, acceptedAt: canonicalTimestampSchema, acceptedBy: nonemptyString,
      entries: z.array(z.object({ criterion: nonemptyString, feedback: nonemptyString.optional(), why: nonemptyString }).strict()).min(1) }).strict().optional(),
    // #542: a person's amendments of accepted criteria, in order; absent until the first.
    criterionAmendments: z.array(criterionAmendmentViewSchema).min(1).optional(),
  }).strict(),
  ledger: z.object({ limit: budgetAmountSchema, used: amountSchema, reserved: amountSchema, usageUnknown: z.boolean(), approximateRuns: safeInteger.nonnegative().optional() }).strict(),
  rounds: z.array(roundBodySchema),
  // Tester #284: optional -- only a draft with layers has it, and older fixtures carry none.
  // Tester #265: optional on the same terms.
  drafts: z.array(draftBodySchema.omit({ plan: true }).extend({ parallelCandidates: z.array(z.object({ before: nonemptyString, after: nonemptyString }).strict()).optional(),
    impliedPathsOutsideTargets: z.array(z.object({ taskId: nonemptyString, path: nonemptyString, writers: z.array(nonemptyString).min(1) }).strict()).optional(),
    // Tester #345: optional on the same terms.
    goalPathsOutsideTargets: z.array(z.object({ taskId: nonemptyString, path: nonemptyString }).strict()).optional(),
    // Tester #335: optional on the same terms as the two hints above.
    overlapSerialized: z.array(z.object({ a: nonemptyString, b: nonemptyString, paths: z.array(nonemptyString).min(1) }).strict()).optional(),
    // Tester #362 (session 3ba26002): optional on the same terms -- a data file under a dot-directory the requirement names.
    // Multi instruction version 6: a multi draft's entry names the directory key whose write lists the path.
    runtimeDataPaths: z.array(z.object({ taskId: nonemptyString, dir: nonemptyString.optional(), path: nonemptyString }).strict()).optional(),
    // Tester #385: optional on the same terms -- a unit the requirement names with no task, or with a file its task lacks.
    requirementUnits: z.array(z.object({ unit: nonemptyString, problem: z.enum(["missing", "path"]), path: nonemptyString.optional() }).strict()).optional(),
    // Tester #385 (second shape): the requirement asks for a full suite no task's checks run -- a hint only.
    fullSuiteUnset: z.string().min(1).optional(),
    requirementDelivery: z.array(z.object({ problem: z.literal("missing-full-suite"), command: nonemptyString }).strict()).optional(),
    // Dogfood finding (3): present only on a valid draft Orca re-drafted after the person's feedback that reports no
    // conflict about it (requirementSplit.ts feedbackAfterRedraft).
    feedbackAfterRedraft: z.object({ feedbackDraftNo: positiveSafeInteger, feedback: nonemptyString, redrafts: z.array(positiveSafeInteger).min(1), conflictsBefore: z.array(nonemptyString) }).strict().optional() })),
  document: z.string(),
  spendCapBlock: spendCapBlockSchema.nullable().optional(),
  // Clarify caps spec 2026-10-21 §3.6: code's caps for this requirement, and when the current drafting step was asked for
  // (epoch ms of its command's activity row; null when nothing drafts or the row was retired). Optional on the wire so
  // older fixtures still parse; the server always gives both.
  clarify: z.object({
    classification: classificationSchema.nullable(), override: classPairSchema.nullable(), tier: z.enum(["small", "medium", "large"]),
    roundCap: positiveSafeInteger, questions: positiveSafeInteger, glossary: positiveSafeInteger, adrs: positiveSafeInteger, stoppedAtCap: z.boolean(),
    // Flow engine spec §10.3: the active chain's round numbers in order; every other round is superseded.
    chain: z.array(positiveSafeInteger),
  }).strict().optional(),
  draftingSince: safeInteger.nullable().optional(),
}).strict();
export type RequirementViewV1 = z.infer<typeof requirementViewSchema>;

const controlSummaryObject = z
  .object({
    schema: z.literal("orca-control-summary-v1"),
    epoch: nonemptyString,
    changeSeq: safeInteger,
    resetRequired: z.boolean(),
    dispatchBlocked: z.boolean(),
    groups: z.array(groupSummarySchema),
    // Issue 94: groups whose stored body does not parse, by id and parse error; absent when there are none.
    unreadable: z.array(z.object({ groupId: idSchema, reason: nonemptyString, requirement: z.boolean().nullable() }).strict()).min(1).optional(),
    // #670 orphan GC spec R2.13: on a delta, the groups deleted since the cursor; absent when there are none.
    deletedGroupIds: z.array(idSchema).min(1).optional(),
  })
  .strict();

function validateSummaryOrder(value: { groups: Array<{ groupId: string }>; unreadable?: Array<{ groupId: string }> }, ctx: z.RefinementCtx): void {
  requireSortedUnique(value.groups, (group) => group.groupId, ctx, ["groups"]);
  if (value.unreadable !== undefined) requireSortedUnique(value.unreadable, (row) => row.groupId, ctx, ["unreadable"]);
}

export const controlSummarySchema = controlSummaryObject.superRefine(validateSummaryOrder);

const groupSummaryFieldSchema = groupSummarySchema.keyof();
export type GroupSummaryField = z.infer<typeof groupSummaryFieldSchema>;
export const groupSummaryFields = groupSummaryFieldSchema.options;
const maxGroupListFieldsLength = groupSummaryFields.join(",").length;
export const GROUP_LIST_SCHEMA = "orca-control-group-list-v1";

export function parseGroupListFields(value: unknown): ReadonlySet<GroupSummaryField> | null {
  if (typeof value !== "string" || value.length > maxGroupListFieldsLength) return null;
  const names = value.split(",");
  const parsed = z.array(groupSummaryFieldSchema).max(groupSummaryFields.length).safeParse(names);
  if (!parsed.success || new Set(names).size !== names.length) return null;
  return new Set(["groupId", ...parsed.data]);
}

/** Pick in wire order, including decorations appended after the original summary was validated. */
export function projectGroupSummary(group: { groupId: string }, fields: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(group).filter(([key]) => key === "groupId" || fields.has(key)));
}

export function groupListResponseSchema(fields: ReadonlySet<GroupSummaryField>) {
  const shape = Object.fromEntries([...fields].map((key) => [key, groupSummarySchema.shape[key]]));
  return controlSummaryObject.extend({
    schema: z.literal(GROUP_LIST_SCHEMA),
    groups: z.array(z.object({ ...shape, groupId: idSchema }).strict()),
  }).superRefine(validateSummaryOrder);
}

const terminalListStateSchema = z.enum(["archived", "closed"]);
const terminalListRowSchema = z.object({ groupId: idSchema, repoId: idSchema.nullable(), state: terminalListStateSchema }).strict();

function terminalListState(row: GroupSummaryV1): "archived" | "closed" | undefined {
  return row.archiveKind ?? (row.state === "archived" || row.state === "closed" ? row.state : row.archived === true ? "archived" : undefined);
}

export function terminalListRow(groupId: string, repoId: string | null, state: "archived" | "closed") {
  return { groupId, repoId: idSchema.safeParse(repoId).success ? repoId : null, state };
}

type GroupListCurrentRow = GroupSummaryV1 | z.infer<typeof terminalListRowSchema>;
const groupListCurrentBase = controlSummaryObject.omit({ resetRequired: true }).extend({
  schema: z.literal("orca-control-group-list-current-v1"),
  groups: z.array(z.union([terminalListRowSchema, groupSummarySchema.refine(row => terminalListState(row) === undefined)])),
  totalGroups: safeInteger, archivedGroups: safeInteger, closedGroups: safeInteger,
});

function groupListCounts(groups: readonly GroupListCurrentRow[]) {
  let archivedGroups = 0, closedGroups = 0;
  for (const group of groups) {
    if (group.state === "archived") archivedGroups++;
    if (group.state === "closed") closedGroups++;
  }
  return { totalGroups: groups.length, archivedGroups, closedGroups };
}

export const groupListCurrentResponseSchema = groupListCurrentBase.superRefine((value, ctx) => {
  validateSummaryOrder(value, ctx);
  const counts = groupListCounts(value.groups);
  for (const name of ["totalGroups", "archivedGroups", "closedGroups"] as const) {
    if (value[name] !== counts[name]) ctx.addIssue({ code: "custom", path: [name], message: "count disagrees with inventory" });
  }
  const ids = new Set(value.groups.map(group => group.groupId));
  if (value.unreadable?.some(row => ids.has(row.groupId))) ctx.addIssue({ code: "custom", path: ["unreadable"], message: "inventory lists the same group twice" });
});

/** Old-server summaries and snapshot inventory use the same ordering and count rules. */
export function groupListCurrentBody(
  { epoch, changeSeq, dispatchBlocked, unreadable }: Pick<ControlSummaryV1, "epoch" | "changeSeq" | "dispatchBlocked" | "unreadable">,
  groups: readonly GroupListCurrentRow[],
): z.infer<typeof groupListCurrentBase> {
  return { schema: "orca-control-group-list-current-v1", epoch, changeSeq, dispatchBlocked, ...groupListCounts(groups),
    groups: [...groups].sort((a, b) => compareText(a.groupId, b.groupId)), ...(unreadable === undefined ? {} : { unreadable }) };
}

export function groupListCurrentFromSummary(summary: ControlSummaryV1) {
  return groupListCurrentBody(summary, summary.groups.map(row => {
    const state = terminalListState(row);
    return state === undefined ? row : terminalListRow(row.groupId,row.repoId,state);
  }));
}

export const allocationViewSchema = z
  .object({
    ownerKind: z.enum(["estimate", "task", "goal-review", "reserve"]),
    ownerId: nonemptyString,
    bucket: z.enum(["work", "handoff", "review", "reserve"]),
    state: z.enum(["draft-encumbered", "confirmed", "active", "held", "continuing", "retrying", "terminal", "unknown"]),
    amount: budgetAmountSchema,
    fieldProvenance: amountProvenanceSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    const provenanceValues = Object.values(value.fieldProvenance).map((field) => field.provenance);
    const systemOwned = value.ownerKind === "estimate" || value.ownerKind === "reserve";
    if (systemOwned && provenanceValues.some((provenance) => provenance !== "system")) {
      issue(ctx, ["fieldProvenance"], "invalid-system-provenance");
    }
    if (!systemOwned && provenanceValues.includes("system")) {
      issue(ctx, ["fieldProvenance"], "invalid-editable-provenance");
    }
  });

// Labels and progress spec §4.1 (§8 R10, R11, R18; plan finding F6): the current run's progress. Step, attempt and
// lastTransitionAt are ccloop's, null until it reported any; tokens are the run's booked tokens out of its grant, null
// when unknown or overrun -- never 0 for "unknown".
export const workItemProgressSchema = z
  .object({
    runId: idSchema,
    step: z.enum(["queued", "plan", "execute", "verify", "succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"]).nullable(),
    attempt: z.object({ current: safeInteger, max: safeInteger }).strict().nullable(),
    tokens: z.object({ used: safeInteger, grant: safeInteger.nullable() }).strict().nullable(),
    lastTransitionAt: nonemptyString.nullable(),
  })
  .strict();

// Loop plans spec §4.1, panel i18n spec §3.1: a loop task's plan as the fields the panel builds its words from -- the
// effective recipe, the expanded contract's file cap and whether the plan version has a discipline line; no English
// sentence travels. chosenByLabel is the plan file's label that chose it (spec §2.4); loopVersion is what set-task-loop
// must name.
export const loopPlanViewSchema = z
  .object({
    planId: z.enum(LOOP_PLAN_IDS),
    planVersion: positiveSafeInteger,
    chosenBy: z.enum(["explicit", "labels"]),
    chosenByLabel: nonemptyString.nullable(),
    amended: z.boolean(),
    loopVersion: safeInteger,
    inputs: loopInputsSchema,
    maxFiles: positiveSafeInteger,
    hasDiscipline: z.boolean(),
    // C4 (loop plans spec §13): the recipe prepends one existence check per target path to the person's checks.
    documentChecks: z.boolean(),
    // Syncskill integration spec §10.4: the recipe's skill set, absent when it has none; the card sends it back unchanged.
    skills: loopSkillsSchema.optional(),
    // Syncskill integration spec §4.6: the names the task's skill set froze to at confirm; absent before that.
    frozenSkillNames: z.array(nonemptyString).min(1).optional(),
  })
  .strict();

export const workItemViewSchema = z
  .object({
    taskId: idSchema,
    tokenAccountingMode: z.enum(["finite-legacy", "optional-v1"]).optional(),
    status: z.enum(["draft", "ready", "starting", "start-unknown", "active", "held", "continuing", "completed", "blocked"]),
    dependencyTaskIds: sortedIdArraySchema,
    targetVersion: positiveSafeInteger,
    // Agent selection spec §6.2 / §12 I3 (W6-9): null until confirmation freezes a selection onto the work item.
    configHash: hashSchema.nullable(),
    agent: agentSelectionSchema.nullable(),
    agentProvenance: selectionProvenanceSchema.nullable(),
    originalContractHash: hashSchema,
    derivedContractHash: hashSchema.nullable(),
    currentRunId: idSchema.nullable(),
    pendingRunId: idSchema.nullable(),
    lineageRunIds: sortedIdArraySchema,
    // Labels and progress spec §2.5, §4.1 (§8 R19): the task's effective labels, where they came from, and the version a
    // set-task-labels must name. Optional on the wire; the server always gives them.
    labels: storedLabelsSchema.optional(),
    labelsProvenance: z.enum(["plan", "operator"]).optional(),
    labelsVersion: safeInteger.optional(),
    // §8 R19: optional on the wire, always given by the server; null when the task has no current run.
    progress: workItemProgressSchema.nullable().optional(),
    // Loop plans spec §4.1: null for a hand-written contract. Optional on the wire like labels; the server always gives it.
    loopPlan: loopPlanViewSchema.nullable().optional(),
    // Loop plans spec §4.1 (Drafter finding F4): the effective contract's goal and success condition.
    objective: z.object({ goal: nonemptyString, successCondition: nonemptyString }).strict().optional(),
    // Tester follow-up G spec §1.2: the task's no-change completion (who decided, which time); omitted when it has none.
    noChangeCompletion: z.object({ runId: idSchema, ordinal: positiveSafeInteger, decidedBy: nonemptyString, at: safeInteger, why: z.string().nullable() }).strict().optional(),
    // Issue-fixes spec §6.1: the item's display category, computed once on the server. Optional on the wire like labels;
    // the server always gives it.
    category: z.enum(WORK_ITEM_CATEGORIES).optional(),
    // Retry work top-up spec 2026-11-06 §2 "The board": every top-up of the task, oldest first, so a run's grant above the
    // confirmed allocation is never unexplained. Absent when the task has none.
    topUps: z.array(z.object({ amount: amountSchema, by: nonemptyString, at: safeInteger, fromRunId: idSchema }).strict()).min(1).optional(),
    // Budget defaults spec 2026-11-11 §7 items 2 and 4: in a group with no token limit, the task's work tokens from the newest
    // ready estimate for the current plan -- its expectation, never a ceiling -- and the work tokens its runs used so far
    // (null when any run's usage is unknown). Derived when the view is read, never stored; absent otherwise.
    // Tester follow-up G spec §2.2: in an expectation-model group too (finite or not), where a person's amount is the
    // expectation (estimateId null) and an estimate's is floored at 1M.
    // Spec 2026-12-21-task-cost-reference-design.md D4: where the expectation came from -- a person's amount, the group's
    // frozen history reference (expectation-model groups), or the newest ready estimate (a legacy unlimited group only).
    expected: z.object({ tokens: safeInteger.nonnegative(), source: z.enum(["intent", "history", "default", "estimate"]), estimateId: idSchema.nullable(), stale: z.boolean(), usedTokens: safeInteger.nonnegative().nullable() }).strict().optional(),
    // Tester follow-up G spec §2.3-§2.5: the task's budget state in an expectation-model group -- a person's hard cap, its
    // first booking over the expectation, a pause waiting for a decision, a stop decided on it, a wait at the group cap.
    // Absent when the task has none of them.
    budgetState: z.object({
      hardCapTokens: safeInteger.positive().nullable(),
      overExpectation: z.object({ at: safeInteger, usedTokens: safeInteger, expectationTokens: safeInteger }).strict().nullable(),
      usagePause: z.object({ line: safeInteger, multiple: positiveSafeInteger, usedTokens: safeInteger, expectationTokens: safeInteger.nullable(), runId: idSchema, at: safeInteger, restartsFresh: z.literal(true).optional() }).strict().nullable(),
      usageStopped: z.object({ at: safeInteger, principal: nonemptyString, note: z.string().optional() }).strict().nullable(),
      groupCapStop: z.object({ runId: idSchema, at: safeInteger, observedTokens: safeInteger }).strict().nullable(),
      // Tester #432: beside a stop only, whether any task of the group is claimable now; absent otherwise.
      groupHasClaimableTask: z.boolean().optional(),
      // #478 §5.4: beside a wait after a live-ceiling stop, the stopped run and every way on -- the wait's own command, then
      // `task accept-attempt` on that run (usagePause.ts ceilingStopExits). Absent otherwise.
      ceilingStop: z.object({ runId: idSchema, next: z.array(nonemptyString).min(1) }).strict().optional(),
      // #668: the commands that answer a blocked task's budget wait, first one first -- the card's firstFailure next and
      // alternatives come from the same derivation (controlViews.ts budgetWaitOf). Absent with no wait.
      next: z.array(nonemptyString).min(1).optional(),
      // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: beside a group-cap raise in `next`, what it pays for --
      // `group-forecast` (at least the group's forecast: expected to finish the group) or `parked-tasks` (only the parked
      // tasks continue). Absent otherwise.
      raiseScope: z.enum(["parked-tasks", "group-forecast"]).optional(),
    }).strict().optional(),
    // Tester #348: this task's runs whose stored body the run read schema does not decode, and why (the group's other
    // tasks read and act as before). Absent when every run of the task reads.
    unreadableRuns: z.array(z.object({ runId: idSchema, reason: nonemptyString }).strict()).min(1).optional(),
  })
  .strict();

// Issue-fixes spec §5.2 (ruling H5): one row of Orca's activity record as the views show it (src/control/activity.ts).
export const activityKindSchema = z.enum([
  "usage-settled", "command", "run-claimed", "run-started", "phase", "run-blocked", "run-resumed", "run-settled", "task-retried", "saved-result-top-up", "integration", "stop", "stop-cleared", "archived", "unarchived", "correction-closed", "debug-open-failed", "ladder-skipped", "group-done", "quota-probe",
  // Delivery tail spec 2026-11-17 (#333/#336): a backoff said, a person's integrate-now, the acceptance on the delivered commit.
  "integration-backoff", "integration-requested", "delivered-acceptance",
  // Reviewed acceptance (spec 2026-11-11 §7): a person's accepted attempt landed after its checks, or was refused.
  "attempt-accepted", "attempt-accept-refused",
  // Tester follow-up E §4 (#245): a post-merge check's outcome, written with the landing or the block.
  "post-merge-check",
  // Tester follow-up E §5 (#241): a group acceptance passed, failed, or was waived.
  "group-acceptance",
  // Tester follow-up G spec §1.2: a task completed with no change.
  "no-change-completed",
  // Tester follow-up G spec §1.4: a no-change completion revoked (or a no-change block reopened) with a note.
  "no-change-revoked",
  // Tester follow-up G spec §10.1: the goal judge's verdict when it was not `met`.
  "no-change-judged",
  // Tester follow-up G spec §3: a requirement review round, its fix task, or an exit.
  "requirement-review",
  // Tester follow-up G §6.2 (#269): a check turned red after a landing, or green again.
  "landing-watch",
  // Tester follow-up G §6.3 (#189): an allowance granted, revoked, or applied to a request.
  "allowance",
  // Tester follow-up G Parts 4–5: an invalid or missing handoff; a Live note delivered, or never delivered.
  "handoff-invalid", "live-note-delivered", "live-note-undelivered",
  // Worker-lost recovery spec 2026-11-12 §5.2: the run's worker died and ccloop settled the run.
  "worker-lost",
  // Tester follow-up G spec §2.1/§2.4/§2.5.
  "group-cap-reached", "usage-paused", "usage-pause-decided", "usage-over-expectation",
  // Stuck-runs spec 2026-11-17 S2: a person asked to end a run's attempt now.
  "run-abandon-requested",
  // Off-plan writes spec W3 (#346): a landed run's paths outside its task's targetPaths.
  "off-plan-write",
  // Pre-existing failures spec L2 (#341): a run's agent reported a required check already failing before its change.
  "preexisting-failure",
  // Tester #355: a done group closed, and the close undone.
  "closed", "unclosed",
]);
export const activityEntrySchema = z
  .object({
    seq: positiveSafeInteger, groupId: idSchema, taskId: idSchema.nullable(), runId: idSchema.nullable(), at: safeInteger,
    kind: activityKindSchema, body: z.record(z.unknown()),
  })
  .strict();

/**
 * Quota rest probe spec 2026-11-06 §2: what a probe call's run keeps of its outcome (quotaProbeCall.ts probeVerdictOf).
 * Defined here, on the wire, so the run view and the run read schema share the probe's own shape (tester #348).
 */
export const probeVerdictSchema = z.object({
  verdict: z.enum(["back", "quota", "failed", "aborted"]), cause: z.string().nullable(), detail: z.string().nullable(), errorCode: z.string().nullable(),
}).strict();

export const runViewSchema = z
  .object({
    runId: idSchema,
    recoveryOf:recoveryOfSchema.optional(),savedResultOrdinaryRetry:z.boolean().optional(),
    taskId: idSchema.nullable(),
    estimateId: idSchema.nullable(),
    generation: positiveSafeInteger,
    state: z.enum([
      "starting",
      "unknown",
      "attempt-unknown",
      "attempt-proof-invalid",
      "running",
      "failed-before-provider",
      "settled-recoverable",
      "settled-restartable",
      "settled-unrecoverable",
      "settled-failed",
      "settled-succeeded",
      "collected",
      "landed",
      "reconciling",
      "blocked",
    ]),
    phase: z.enum(["estimate", "work", "handoff", "single-call"]),
    // N1 DR26: what a `single-call` run of a requirement was for; absent on every other phase.
    // Quota rest probe spec 2026-11-06: a group's probe call (quotaProbeCall.ts) shows among its runs.
    // Tester follow-up G spec §10.1: a group's goal judge call (noChangeJudge.ts).
    purpose: z.enum(["clarify", "split", "quota-probe", "no-change-judge", "requirement-review"]).optional(),
    // Tester #348: a quota probe's verdict (quotaProbeCall.ts), for `run show`; absent on every other run.
    probeVerdict: probeVerdictSchema.optional(),
    claimOrdinal: positiveSafeInteger.nullable(),
    providerAttemptOrdinal: safeInteger,
    // Tester #483: the checkpoint the run records (its body's checkpointId), which `task continue` resumes from; null when none.
    // Optional on the wire like `overGrant` (web fixtures and the results view's run literals need no edit); the server always gives it.
    checkpointId: idSchema.nullable().optional(),
    profile: profileBindingSchema,
    // Tester D19: the installation and model the run was frozen with when claimed. Optional on the wire so older readers
    // and fixtures are unaffected; omitted for a run that carries no frozen selection.
    agent: z.object({ installation: idSchema, model: nonemptyString.nullable() }).strict().optional(),
    used: amountSchema,
    // Tester round 2 spec §4.2.2: the dimensions in which the run's cumulative exceeds its grant (its bucket), in
    // `dimensions` order. Optional on the wire so older fixtures parse; the server always gives it.
    overGrant: z.array(amountDimensionSchema).optional(),
    // Tester round 2 web part: the run's grant in its bucket, so a banner can name what an over-grant run went past
    // (`remaining` is clamped at 0). Optional on the wire like `overGrant`; the server always gives it.
    grant: budgetAmountSchema.optional(),
    tokenRemainingStatus:z.enum(["known","unlimited","unknown"]).optional(),
    remaining: budgetAmountSchema,
    failureCode: nonemptyString.nullable(),
    blockedReason: nonemptyString.nullable(),
    // Terminal run closure #169: the failed run's accounting is closed and a fresh retry is admissible.
    terminalClosed: z.boolean().optional(),
    // Tester #469 (spec 2026-11-24 revision): a closed run whose closure proof cannot be checked because its evidence is gone
    // from disk -- neither closed (terminalClosed) nor refused; decisions on it stay refused. Absent otherwise.
    closure: z.literal("evidence-missing").optional(),
    // Tester #469: the ids of the run's settlement or closure evidence whose bytes are gone from disk. Absent when none.
    evidenceMissing: sortedIdArraySchema.optional(),
    // Spec 2026-10-27 single-call unknown usage §5 O3 (code review m1): ccloop's lower bound on a single call's usage, when kept.
    usageLowerBound: positiveSafeInteger.optional(),
    // Spec 2026-11-03 soft-mode approximate usage §2: the run's usage is the booked floor (null: the tool gave none).
    usageApproximate: z.object({ floorTokens: safeInteger.nullable() }).strict().optional(),
    diagnosis: z.object({ phase: z.enum(["estimate", "work", "handoff", "single-call"]), step: z.enum(["planning", "executing", "verifying"]).nullable(), cause: z.enum(["execution-format-invalid", "execution-format-ambiguous-or-hidden", "usage-unsettled", "path-policy", "parallel-claim", "unknown"]),
      // Off-plan writes W4 (#346): with `parallel-claim`, the sibling task ids whose frozen claim the run wrote.
      siblings: z.array(idSchema).min(1).optional(), attempt: safeInteger,
      // Issue #131 (session 3cfc2e73): ccloop's run-level cause (setup-failed, its phase and detail), omitted when none was stated.
      failureCause: runFailureCauseSchema.pick({ cause: true, phase: true, detail: true }).optional(),
      // Session 3cfc2e73 D7 (#158): an omp execute format failure's attempt refs and what each changed (src/panel/formatFailureWork.ts).
      formatFailureWork: z.object({ attempt: positiveSafeInteger, attemptBase: commitShaSchema.nullable(),
        refs: z.array(z.object({ ref: nonemptyString, commit: commitShaSchema.nullable(), files: z.array(z.string()), filesMore: z.boolean(), stat: z.array(z.string()) }).strict()),
        issues: z.array(z.object({ path: z.string(), message: z.string() }).strict()) }).strict().optional(),
      // Tester #274: the field ccloop's strict execute shape refused, from the failure cause's detail (src/control/formatRefusal.ts).
      formatField: nonemptyString.optional() }).strict().optional(),
    // Issue fixes spec §4.2(1), (5): ccloop's own reason for the terminal it reported, and the drive record's outcome (the
    // Retry-task button keys on it). Optional on the wire like `git`; the server always gives both, null when absent.
    stopReason: nonemptyString.nullable().optional(),
    // #748: the run's memory state (src/memory/memoryState.ts RunMemoryView); omitted for a record an older Orca prepared
    // and for single-call runs. `orca run show` prints it; the Web does not render it.
    memory: z.union([
      z.object({ attached: z.object({ ids: z.array(positiveSafeInteger).min(1).max(64), tokens: positiveSafeInteger }).strict(),
        confirmation: z.enum(["confirmed", "pending", "not-confirmed"]) }).strict(),
      z.object({ none: z.enum(MEMORY_NONE_REASONS) }).strict(),
      z.object({ error: nonemptyString }).strict(),
    ]).optional(),
    pathPolicyMisses: pathPolicyMissesSchema.optional(),
    // Off-plan writes W4 (#346): the sibling a parallel-claim stop is retried after (`retry-task --after`); omitted when that
    // sibling already waits on this task (the retry would be refused after-cycle).
    retryAfter: idSchema.optional(),
    // Off-plan writes spec W3 (#346): a landed run's paths outside its task's targetPaths (at most 64) and their count.
    offPlanWrites: z.object({ paths: z.array(nonemptyString).max(64), count: positiveSafeInteger }).strict().optional(),
    outcome: nonemptyString.nullable().optional(),
    // Failure-cause spec 2026-10-21 §5: ccloop's run-level cause (driveRecord.ts runFailureCauseSchema); optional like stopReason.
    failureCause: runFailureCauseSchema.nullable().optional(),
    // Quota failover spec 2026-11-03 §3 (session 3cfc2e73, batch FB): the task's current run failed with quota, was not
    // switched, and its installation rests (quotaRest.ts) until `until`; omitted otherwise.
    quotaRest: z.object({ installation: nonemptyString, until: safeInteger, source: z.enum(["vendor", "default"]) }).strict().optional(),
    // Issue #209: a run that failed as rate-limited having used no tokens, on a model the agent's catalog does not list --
    // the catalog warning (`model-not-in-catalog: ...`); the provider may have refused the model. Omitted otherwise.
    catalogMiss: nonemptyString.optional(),
    // Tester #263 (follow-up I): an exhausted run whose execute completed -- its saved source is ccloop's
    // execution-complete-before-verification capsule -- stopped before verification; omitted for every other run.
    executionCompleteBeforeVerification: z.object({ sourceKind: z.literal("execution-complete-before-verification-v1"), attempt: safeInteger.positive() }).strict().optional(),
    // Reviewed acceptance (spec 2026-11-11 §7, #227): where an owner's accept-attempt stands; omitted when none was sent.
    operatorAcceptance: z.object({ state: z.enum(["pending", "landed", "refused"]), note: z.string(), principal: nonemptyString, at: safeInteger,
      reason: z.string().nullable(), landedCommit: z.string().nullable() }).strict().optional(),
    // Spec 2026-11-16: an owner's acceptance turned a completed-but-unsettled run into the acceptance
    // pipeline's input; the original outcome stays in `drive.outcome`. Omitted for every other run.
    operatorSettlement: z.object({ kind: z.literal("completed-attempt"), outcome: nonemptyString, at: safeInteger, principal: nonemptyString }).strict().optional(),
    // Stuck-runs spec 2026-11-17 S2: a person's abandon request on this run (abandonRun.ts); omitted when none was made.
    abandon: z.object({ by: nonemptyString, note: nonemptyString, at: safeInteger, unresolvedAt: safeInteger.optional() }).strict().optional(),
    // #227 residual: for a run the server could accept, the setup and required checks Orca will run on the merged tree, and
    // the attempt's diff against the run's base (null until read, or when it cannot be); omitted for any other run.
    attemptReview: z.object({ requiredChecks: z.array(z.string()), setupCommands: z.array(z.string()),
      diff: z.object({ shortstat: z.string(), stat: z.array(z.string()) }).strict().nullable() }).strict().optional(),
    // Tester follow-up G spec §10.1: the goal judge of a command-verified no-change run; omitted for every other run.
    noChangeJudge: z.object({ runId: idSchema.nullable(), state: z.enum(["pending", "met", "not-met", "cannot-judge", "failed", "unfunded"]), finding: z.string().optional() }).strict().optional(),
    // Tester #290 (follow-up J): the run's live token ceiling (liveCeiling.ts) and the stop ccloop reported at it, as the run
    // body holds them; absent on a run without one (every run before follow-up G), so older views are unchanged.
    liveCeiling: z.object({ revision: positiveSafeInteger, tokens: safeInteger, cause: z.enum(["group", "pause-line", "task-cap"]), deliveredRevision: safeInteger }).strict().optional(),
    liveCeilingStop: z.object({ revision: positiveSafeInteger, tokens: safeInteger, cause: z.enum(["group", "pause-line", "task-cap"]), observedTokens: safeInteger,
      phase: z.enum(["plan", "execute", "verify"]), at: z.enum(["mid-call", "boundary"]) }).strict().optional(),
    // #478 §5.2: a ceiling stop whose checkpoint carries ccloop's continuation -- the phase its next run resumes at, and
    // whether that run continues the stopped attempt. Absent on any other run.
    ceilingContinuation: z.object({ nextPhase: z.enum(["plan", "execute", "verify"]), resumesAttempt: z.boolean() }).strict().optional(),
    // Tester follow-up E §4 (#245): what the clean-merge landing's post-merge check did (driveRecord.ts postMergeCheckRecordSchema);
    // omitted for a run that did not land through it and for a record written before the field.
    postMergeCheck: z.object({
      // `skipped`/`stopped` (#245): the driver stopped while the check ran; the run is still `collected`.
      result: z.enum(["passed", "failed", "not-needed", "skipped"]), why: z.enum(["fast-forward", "tree-equal", "no-required-checks", "no-task", "stopped"]).optional(),
      attemptSha: commitShaSchema, mergedSha: commitShaSchema, oldTip: commitShaSchema,
      commands: z.array(z.object({ command: nonemptyString, exit: nonemptyString, ms: safeInteger }).strict()), tail: z.string().max(2048).optional(),
      intermittent: z.array(intermittentCheckSchema).max(64).optional(),
    }).strict().optional(),
    unknownUsageSettlement: z.object({ generation: positiveSafeInteger, highWater: safeInteger, remaining: z.object({ work: budgetAmountSchema, handoff: amountSchema }).strict(), allowed: z.boolean(), refusalReason: nonemptyString.nullable(), acknowledge: z.enum(["charge-remaining-grant", "release-unmetered", "release-known-zero"]), settlement: usageSettlementSchema.optional(), approximateRefusal: nonemptyString.optional(),
      // Tester follow-up F §2 (#116): the explicit observed-floor form, offered beside `acknowledge` while the run is unsettled,
      // its work remainder finite and ccloop's floor known; its own admission answer (the floor may fit where the grant does not).
      // Tester follow-up I (seat K): 0 for a worker-lost run whose dead worker left no floor (its observed usage is booked).
      observedFloor: z.object({ tokens: safeInteger, allowed: z.boolean(), refusalReason: nonemptyString.nullable() }).strict().optional() }).strict().optional(),
    continuable: z.boolean(),
    evidenceIds: sortedIdArraySchema,
    // Board spec 2026-10-03 D4: the git facts the run's drive record holds -- the workspace mode it ran in, the work
    // branch commit it started from, the commit that landed it. null for a run without a drive record. Optional on the
    // wire so older fixtures still parse; the server always gives it.
    git: z
      .object({ workspaceMode: workspaceModeSchema, base: commitShaSchema.nullable(), landedCommit: commitShaSchema.nullable() })
      .strict()
      .nullable()
      .optional(),
    // Syncskill integration spec §4.6: the skills the run was given (syncskill's lock; the snapshot's local path is not shown).
    skills: z
      .object({
        profile: nonemptyString.nullable(),
        lock: z.array(z.object({
          name: z.string(),
          source: z.object({ name: z.string(), type: z.string(), url: z.string(), branch: z.string().optional() }).strict().nullable(),
          resolved_commit: z.string().nullable(),
          content_md5: z.string(),
        }).strict()),
      })
      .strict()
      .optional(),
    // Issue-fixes spec §5.2: wall-clock times (ms) -- started when A1 reserved the first attempt, ended when it first
    // landed or settled, and the time of its newest activity row. null for a run written before schema 9. Optional on
    // the wire so older fixtures still parse; the server always gives them.
    startedAt: safeInteger.nullable().optional(),
    endedAt: safeInteger.nullable().optional(),
    lastActivityAt: safeInteger.nullable().optional(),
    // Tester #285: the run's agent's usage observation (phase-end: \`used\` is the last phase end's figure), when its usage
    // was last booked (epoch ms; absent before any), and its split by kind from the newest usage event carrying one.
    // Optional on the wire so older fixtures still parse; the server always gives usageObservation.
    usageObservation: z.enum(["realtime", "phase-end", "unavailable"]).optional(),
    // Codex's response-boundary observation while the run is under way: provisional display only, never part of `used`.
    liveUsage: z.object({ attempt: positiveSafeInteger, phase: z.enum(["plan", "execute", "verify"]), tokens: positiveSafeInteger,
      observedAt: nonemptyString, revision: positiveSafeInteger }).strict().optional(),
    usageAt: safeInteger.optional(),
    // Tester #349: the run's Codex sessions ccloop could not delete, with what the manual delete needs; absent otherwise.
    sessionCleanup: z.array(z.object({ threadId: z.string().uuid(), home: nonemptyString, state: z.enum(["failed", "retry-failed"]), detail: z.string(),
      command: z.array(nonemptyString).min(1).max(256).optional(), userHome: nonemptyString.optional() }).strict()).min(1).optional(),
    // Tester #321 part C (review ruling 2026-11-18): the run's usage in its bucket is unknown, so `used` is not a figure; absent otherwise.
    usageUnknown: z.literal(true).optional(),
    usageBreakdown: z.object({ input: safeInteger, output: safeInteger, cacheRead: safeInteger, cacheWrite: safeInteger }).strict().optional(),
    // Raw usage detail spec 2026-11-13 §2: the run's booked usage per model and phase (model null: unattributed); absent before any.
    usageDetail: z.array(z.object({ model: nonemptyString.nullable(), phase: nonemptyString.nullable(), tokens: safeInteger,
      input: safeInteger.nullable(), output: safeInteger.nullable(), cacheRead: safeInteger.nullable(), cacheWrite: safeInteger.nullable(),
      reasoning: safeInteger.nullable(), cacheWrite5m: safeInteger.nullable(), cacheWrite1h: safeInteger.nullable(), requests: safeInteger.nullable(), maxRequestInput: safeInteger.nullable() }).strict()).optional(),
    // Spec 2026-10-15 §6.2 (R2): a single call's (estimate or requirement) output bound and, when the observed output (the sum
    // of its usage event's byModel[].output) went over it, by how much. Optional on the wire; read-time only.
    outputBound: positiveSafeInteger.optional(),
    outputBoundExceededBy: positiveSafeInteger.optional(),
    // Feedback #59: the run's creation position in its group (1-based, rowid order); `runs` itself stays in id order.
    // Optional on the wire so older fixtures still parse; the server always gives it.
    createdOrdinal: positiveSafeInteger.optional(),
    // Debug task plan Task 13 (Task 8's drive.debugRepro): the reproduce-first check of a debug run -- in progress, or
    // skipped with the agent's reason (未复现). Absent on every other run.
    debugRepro: z.discriminatedUnion("state", [
      z.object({ state: z.literal("checking") }).strict(),
      z.object({ state: z.literal("skipped"), reason: nonemptyString }).strict(),
    ]).optional(),
  })
  .strict();

export const estimateViewSchema = z
  .object({
    estimateId: idSchema,
    estimateVersion: positiveSafeInteger,
    state: z.enum(["queued", "running", "start-unknown", "ready", "failed", "interrupted", "blocked-capability", "input-too-large", "withdrawn"]),
    profile: profileBindingSchema.nullable(),
    mode: z.enum(["strict", "soft"]),
    requestHash: hashSchema.nullable(),
    outputHash: hashSchema.nullable(),
    output: budgetEstimateSchema.nullable(),
    reasonCode: nonemptyString.nullable(),
    compatibilityReasonCodes: z.array(nonemptyString).min(1).optional(),
    proposalVersion: positiveSafeInteger.optional(),
    repairs: z.array(nonemptyString).optional(),
    origin: z.object({ kind: z.literal("auto-retry"), of: idSchema, problems: z.array(nonemptyString).min(1).max(20) }).strict().optional(),
    retriedAs: idSchema.optional(),
    retrySkipped: nonemptyString.optional(),
    // W6: built from contracts a set-task-loop change has since replaced; its suggestions are no longer applied. Always
    // set by the projection; optional only so the Web mirror's literal fixtures need no edit (webParity.test.ts).
    stale: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ready = value.state === "ready";
    if (ready !== (value.outputHash !== null && value.output !== null)) issue(ctx, ["output"], "estimate-output-state-mismatch");
  });

export const checkpointViewSchema = z
  .object({
    checkpointId: idSchema,
    taskId: idSchema,
    runId: idSchema,
    state: z.enum(["complete", "partial", "unknown"]),
    snapshotHash: hashSchema.nullable(),
    evidenceIds: sortedIdArraySchema,
  })
  .strict();

export const handoffRequestViewSchema = z
  .object({
    requestId: idSchema,
    runId: idSchema,
    state: z.enum([
      "request-pending",
      "latched",
      "collecting",
      "settled-recoverable",
      "settled-restartable",
      "settled-unrecoverable",
      "settled-failed",
      "outcome-unknown",
    ]),
    deadlineAt: canonicalTimestampSchema,
    phaseAttemptOrdinal: positiveSafeInteger,
    failureCode: nonemptyString.nullable(),
    evidenceIds: sortedIdArraySchema,
  })
  .strict();

const recoveryBlockerSchema = z
  .object({ scope: z.enum(["global", "group", "run"]), code: nonemptyString, runId: idSchema.nullable(), evidenceIds: sortedIdArraySchema })
  .strict();

const groupIntegrationViewSchema = z
  .object({
    scheme: integrationSchemeSchema,
    schemeHash: hashSchema,
    frozen: z.boolean(),
    state: z.enum(["idle", "blocked", "conflict", "resolving"]),
    reason: z.string().nullable(),
    lastIntegrated: commitShaSchema.nullable(),
    integratedCommit: commitShaSchema.nullable(),
    // Delivery tail spec D5 (#333): present only while a transient failure is backing off.
    retryAfter: safeInteger.optional(), transient: safeInteger.optional(), transientReason: z.string().nullable().optional(),
    history: z.object({ state: z.enum(["pending", "verified", "blocked"]), targetTip: commitShaSchema.nullable(),
      evidenceHash: hashSchema.nullable(), reason: z.string().nullable(),
      sourceRefs: z.array(z.object({ taskId: idSchema, ref: z.string().min(1), sourceSha: commitShaSchema.nullable(),
        mergeSha: commitShaSchema.nullable() }).strict()) }).strict().optional(),
    pr: z.object({ url: z.string(), number: safeInteger, ready: z.boolean() }).strict().nullable(),
    // Working-tree delivery spec §4.4 step 1, §4.6: the stacked prerequisite whose working-tree delivery this one waits for.
    waitingFor: idSchema.optional(),
  })
  .strict();

export const groupBriefV1Schema = groupSummarySchema.extend({
  schema: z.literal("orca-group-brief-v1"),
  phaseEndUsage: z.object({ runIds: z.array(idSchema), asOf: safeInteger.nullable() }).strict().optional(),
  warnings: z.array(nonemptyString).optional(),
  // Tester #741: the group's runs under way, of any purpose (runUsageView.ts activeRunsOf); absent when none is.
  activeRuns: z.array(z.object({ runId: idSchema, taskId: idSchema.nullable(), phase: z.enum(["estimate", "work", "handoff", "single-call"]),
    purpose: nonemptyString.optional(), startedAt: safeInteger.nullable(), elapsedMs: safeInteger.nullable() }).strict()).optional(),
  costOutliers: z.array(z.object({ taskId: idSchema, runs: safeInteger, tokens: safeInteger.nullable(), ms: safeInteger,
    underWay: z.boolean(), comparable: safeInteger, basis: z.enum(["peers", "history"]).nullable(), medianTokens: z.number().nullable(), medianMs: z.number().nullable(),
    tokensMultiple: z.number().nullable(), timeMultiple: z.number().nullable(), reasons: z.array(z.enum(["tokens-multiple", "time-multiple", "long-running"])) }).strict()).optional(),
  unreadableRuns: z.array(z.object({ runId: idSchema, workItemId: idSchema, taskId: idSchema.nullable(), reason: nonemptyString }).strict()).optional(),
  knownRedAtBase: z.array(z.object({ command: nonemptyString, base: commitShaSchema, source: z.enum(["acceptance", "base-check"]), groupId: idSchema, taskId: idSchema.optional(), at: safeInteger }).strict()).optional(),
  preexistingFailuresWaiting: z.array(z.object({ command: nonemptyString, answerable: z.boolean(), onlyRerunUsesIt: z.boolean().optional(), reportedBy: safeInteger, verificationNote: z.string().optional(),
    // #616: what each reporting agent said (preexistingFailureWaiting); absent when none said anything.
    explanations: z.array(z.object({ taskId: idSchema, runId: idSchema, said: z.string() }).strict()).optional() }).strict()).optional(),
  delivery: nonemptyString.optional(), estimatorInstruction: z.object({ used: positiveSafeInteger, newest: positiveSafeInteger }).strict().optional(),
  integration: groupIntegrationViewSchema.optional(), projectDeliveryChosen: z.literal(false).optional(), checkoutPath: nonemptyString.optional(),
}).strict();
export const suiteCountEvidenceWithBriefSchema = suiteCountEvidenceViewSchema.extend({
  brief: groupBriefV1Schema,
  sampledAt: safeInteger,
  checkoutObservation: z.object({ state: z.enum(["present", "omitted", "failed"]), observedAt: safeInteger }).strict(),
}).strict();
/**
 * #616 remainder: the paired read when the brief the panel built fails its own strict schema (the producer gained a key the
 * schema lacks). The count evidence is still answered, the brief is left out, and `briefOmitted` names where it failed --
 * never a 500 on every `group brief` / `group show`.
 */
export const suiteCountEvidenceBriefOmittedSchema = suiteCountEvidenceViewSchema.extend({
  sampledAt: safeInteger,
  briefOmitted: z.object({ reason: z.literal("brief-schema-mismatch"), paths: z.array(z.string()).max(5) }).strict(),
}).strict();

// Tester follow-up G Part 4.7: one run's stored handoff as the group detail lists it (taskHandoffs.ts records).
const handoffFileStateSchema = z.object({
  // Tester #309: `truncated` -- cut at a line end within the byte cap (reason too-large); old records may carry too-many-lines.
  state: z.enum(["stored", "truncated", "missing", "invalid"]),
  reason: z.enum(["empty", "too-large", "not-utf8", "too-many-lines", "not-a-file", "notes-only"]).nullable(),
  bytes: safeInteger.nullable(),
}).strict();
export const taskHandoffViewSchema = z.object({
  taskId: idSchema, runId: idSchema, outcome: nonemptyString, handoff: handoffFileStateSchema, summary: handoffFileStateSchema,
  summaryText: z.string().nullable(), recordedAt: safeInteger, notesMerged: safeInteger,
}).strict();
// Tester follow-up G Part 5.1 / 5.2 / 5.5: a Live note and where it is.
export const liveNoteViewSchema = z.object({
  noteId: idSchema, taskId: idSchema, text: z.string().min(1), at: safeInteger, by: nonemptyString,
  state: z.enum(["queued", "delivered", "undelivered"]),
  delivered: z.object({ runId: idSchema, phase: z.enum(["plan", "execute", "verify"]), attempt: positiveSafeInteger, at: nonemptyString }).strict().nullable(),
}).strict();
// GET /api/control/groups/:groupId/handoffs/:taskId/:runId -- one run's stored handoff and summary.
export const taskHandoffContentSchema = z.object({
  schema: z.literal("orca-task-handoff-v1"), groupId: idSchema, taskId: idSchema, runId: idSchema,
  record: taskHandoffViewSchema, handoff: z.string().nullable(), summary: z.string().nullable(),
}).strict();
export type TaskHandoffViewV1 = z.infer<typeof taskHandoffViewSchema>;
export type LiveNoteViewV1 = z.infer<typeof liveNoteViewSchema>;
export type TaskHandoffContentV1 = z.infer<typeof taskHandoffContentSchema>;
export const groupViewSchema = z
  .object({
    schema: z.literal("orca-control-group-v1"),
    epoch: nonemptyString,
    changeSeq: safeInteger,
    summary: groupSummarySchema,
    graphVersion: positiveSafeInteger,
    plan: z
      .object({ repoId: idSchema, planId: idSchema, planHash: hashSchema, goal: nonemptyString, successConditions: orderedUniqueNonemptyStringsSchema })
      .strict(),
    proposal: z
      .object({
        state: z.enum(["editable", "confirmed"]),
        proposalVersion: positiveSafeInteger,
        planHash: hashSchema,
        budgetMode: z.enum(["strict", "soft"]).nullable(),
        contextPolicy: z.object({ handoffAtContextTokens: positiveSafeInteger.nullable() }).strict(),
        profiles: z
          .object({ estimator: profileBindingSchema.nullable(), worker: profileBindingSchema, handoff: profileBindingSchema, goalReview: profileBindingSchema })
          .strict()
          .nullable(),
        executionSnapshotHash: hashSchema.nullable(),
      })
      .strict(),
    ledger: z
      .object({
        groupLimit: budgetAmountSchema,
        used: amountSchema,
        committedRemaining: amountSchema,
        explicitUnallocatedReserve: budgetAmountSchema,
        budgetDeficit: amountSchema,
        usageUnknown: z.boolean(),
        unmeteredRuns: safeInteger.nonnegative(),
      })
      .strict(),
    allocations: z.array(allocationViewSchema),
    workItems: z.array(workItemViewSchema),
    // Wave 3 M-5 (agent selection spec §6.1, §6.4 step 4): the group's frozen reconcile selection, from the confirmed
    // snapshot; null until confirmation.
    agents: z.object({ reconcile: frozenSlotSchema.nullable() }).strict(),
    estimates: z.array(estimateViewSchema),
    runs: z.array(runViewSchema),
    checkpoints: z.array(checkpointViewSchema),
    handoffRequests: z.array(handoffRequestViewSchema),
    stop: z
      .object({
        mode: z.enum(["pause", "shutdown", "handoff"]),
        state: z.enum(["paused", "handoff-pending", "handoff-partial", "handoff-unresolved", "handoff-complete"]),
        frozenRunIds: sortedIdArraySchema,
        acceptedAt: canonicalTimestampSchema.nullable(),
        deadlineAt: canonicalTimestampSchema.nullable(),
      })
      .strict()
      .nullable(),
    recoveryBlockers: z.array(recoveryBlockerSchema),
    recentCommandIds: sortedIdArraySchema,
    spendCapBlock: spendCapBlockSchema.nullable().optional(),
    // Integration spec §4: the group's integration as an owner sees it; absent for keep (ruling R5).
    integration: groupIntegrationViewSchema.optional(),
    // Working-tree delivery spec §4.2, §5: present (false) only where the first-use question is asked; absent reads as chosen.
    projectDeliveryChosen: z.literal(false).optional(),
    // #365 review (controller ruling Q2): the registered checkout's path, beside the question or a working-tree record.
    checkoutPath: z.string().min(1).optional(),
    // Issue-fixes spec §5.2 Reads: the group's newest 50 activity rows, newest first. Optional on the wire so older
    // fixtures still parse; the server always gives it.
    activity: z.array(activityEntrySchema).optional(),
    // Tester round 2 spec §7.3: whether Orca's automatic confirm applies to this group (conditions 2, 3, 4, 6, 11), and the
    // error code it was refused with under the current proposal version. Optional on the wire (an absent value is "not
    // eligible": an older server never auto-confirms); the server always gives it.
    autoConfirm: z.object({ eligible: z.boolean(), refusedCode: nonemptyString.nullable() }).strict().optional(),
    // Tester follow-up G Parts 4.7, 5: every run's handoff (by task, then oldest first) and the group's Live notes (send
    // order); each present only when non-empty, so a group with neither has the view it had.
    handoffs: z.array(taskHandoffViewSchema).min(1).optional(),
    liveNotes: z.array(liveNoteViewSchema).min(1).optional(),
    // Tester follow-up G spec §2.2: present only for a group created under the expectation model (a task's tokens are an
    // expectation; the group limit is the one hard line), so every other group's view is what it was.
    expectationModel: z.literal(true).optional(),
    // Spec 2026-12-21-task-cost-reference-design.md D1/D4: the median work tokens (and active time, when known) of this
    // repository's finished tasks, frozen at confirm; the cost rule's comparison before three of the group's own tasks
    // have finished. Absent when the group has none.
    // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: `meanTokens` (from five tasks) prices the forecast; while
    // the proposal is editable this is the preview -- what confirm would freeze now (review S4).
    costReference: costReferenceSchema.optional(),
    // Spec D4 (review S7): an expectation-model group's forecast (costForecast.ts), null when a task is unpriced; absent for
    // other groups. `summary.card.expectation.expectedTokens` keeps its meaning (the sum of the tasks' expectations).
    forecast: groupForecastSchema.nullable().optional(),
    // Tester #173/#224/#266 (follow-up L, estimateHistory.ts): while the proposal is editable, the median work tokens of
    // this repository's finished tasks (null below `minimumSample`) and each task's ready estimate as a multiple of it.
    // Absent on a confirmed proposal, so every other view is what it was.
    estimateHistory: z.object({
      medianTokens: safeInteger.nonnegative().nullable(),
      sampleCount: safeInteger.nonnegative(),
      minimumSample: positiveSafeInteger,
      tasks: z.array(z.object({ taskId: idSchema, estimateTokens: safeInteger.nonnegative().nullable(), ratio: z.number().nonnegative().finite().nullable() }).strict()),
    }).strict().optional(),
    // Tester #348: the group's runs the run read schema does not decode, in id order -- left out of `runs` and
    // `checkpoints` -- with the work item each is on, its task (null when that item is no task) and why. Absent when none.
    unreadableRuns: z.array(z.object({ runId: idSchema, workItemId: idSchema, taskId: idSchema.nullable(), reason: nonemptyString }).strict()).min(1).optional(),
    // Tester #381: the estimate instruction the group's newest estimate request used, when older than the newest this Orca
    // holds (controlViews.ts estimatorInstructionOf); absent otherwise, so every other view is what it was.
    estimatorInstruction: z.object({ used: positiveSafeInteger, newest: positiveSafeInteger }).strict().optional(),
    // Pre-existing failures spec L2 (#341): one row per command found already failing before a task changed anything --
    // reported by agents (each reporting run listed) and/or found red at the group's base (L3) -- with the person's answer.
    // Absent when none, so every other group's view is what it was.
    preexistingFailures: z.array(z.object({
      command: nonemptyString,
      reportedBy: z.array(z.object({ taskId: idSchema, runId: idSchema, chose: z.string(), said: z.string().optional() }).strict()),
      // Empty only for an answered row whose reports activity retention pruned (Task 2 review I-2).
      sources: z.array(z.enum(["agent", "base-check"])),
      baseCheck: z.object({ taskId: idSchema, runId: idSchema, at: safeInteger }).strict().optional(),
      // Tester #466: agents reported it and Orca's run at the base was green; absent otherwise.
      notConfirmedAtBase: z.object({ at: safeInteger }).strict().optional(),
      verificationNote: nonemptyString.optional(),
      answer: preexistingFailureAnswerSchema.nullable(),
      answered: z.object({ by: nonemptyString, at: safeInteger }).strict().optional(),
      // Task 2 review I-1: false for a group whose requirement review does not run; its rows are information only.
      answerable: z.boolean(),
      // Tester #504: a finished group (done, archived or closed) -- recorded, and only a review rerun would read an
      // answer; absent otherwise, so every running group's row is what it was.
      onlyRerunUsesIt: z.literal(true).optional(),
    }).strict()).min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    requireSortedUnique(value.allocations, (entry) => `${entry.ownerKind}\0${entry.ownerId}\0${entry.bucket}`, ctx, ["allocations"]);
    requireSortedUnique(value.workItems, (entry) => entry.taskId, ctx, ["workItems"]);
    requireSortedUnique(value.estimates, (entry) => entry.estimateId, ctx, ["estimates"]);
    requireSortedUnique(value.runs, (entry) => entry.runId, ctx, ["runs"]);
    requireSortedUnique(value.checkpoints, (entry) => entry.checkpointId, ctx, ["checkpoints"]);
    requireSortedUnique(value.handoffRequests, (entry) => entry.requestId, ctx, ["handoffRequests"]);
    requireSortedUnique(value.recoveryBlockers, (entry) => `${entry.scope}\0${entry.runId ?? ""}\0${entry.code}`, ctx, ["recoveryBlockers"]);
    const taskIds = new Set(value.workItems.map((entry) => entry.taskId));
    const estimateIds = new Set(value.estimates.map((entry) => entry.estimateId));
    value.allocations.forEach((allocation, index) => {
      if (allocation.ownerKind === "task") {
        if (!taskIds.has(allocation.ownerId) || !["work", "handoff"].includes(allocation.bucket)) {
          issue(ctx, ["allocations", index], "invalid-task-allocation");
        }
      } else if (allocation.ownerKind === "estimate") {
        if (!estimateIds.has(allocation.ownerId) || allocation.bucket !== "work") {
          issue(ctx, ["allocations", index], "invalid-estimate-allocation");
        }
      } else if (allocation.ownerKind === "goal-review") {
        if (allocation.ownerId !== `${value.summary.groupId}:goal-review` || allocation.bucket !== "review") {
          issue(ctx, ["allocations", index], "invalid-goal-review-allocation");
        }
      } else if (allocation.ownerId !== `${value.summary.groupId}:reserve` || allocation.bucket !== "reserve") {
        issue(ctx, ["allocations", index], "invalid-reserve-allocation");
      }
    });
    const confirmed = value.proposal.state === "confirmed";
    if (confirmed !== (value.proposal.profiles !== null && value.proposal.executionSnapshotHash !== null)) {
      issue(ctx, ["proposal"], "proposal-snapshot-state-mismatch");
    }
  });

const recoveryViewBlockerSchema = recoveryBlockerSchema.extend({ groupId: idSchema }).strict();
export const recoveryViewSchema = z
  .object({
    schema: z.literal("orca-control-recovery-v1"),
    epoch: nonemptyString,
    dispatchBlocked: z.boolean(),
    blockers: z.array(recoveryViewBlockerSchema),
    // Terminal run closure #169: current terminal failures and the one step that ends their accounting.
    // D5 (salvage narrow fix): a run Orca's own bound stopped carries its out-of-bounds paths and, for a parallel sibling's
    // claim, the sibling to retry after (orca task retry --after).
    terminalRuns: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, outcome: z.string().min(1), next: z.enum(["settle-usage", "close-run"]),
      outOfBounds: z.array(z.string().min(1)).optional(), retryAfter: idSchema.optional() }).strict()).optional(),
    // #531/#547: keep a terminally exhausted review fix visible before and after close-run, until the person resolves it.
    reviewFixStops: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, reason: nonemptyString, next: z.array(nonemptyString).min(1) }).strict()).optional(),
    // Tester #171: a start-family wake the drainer keeps deferring, with the condition that defers it. Absent when none does.
    // #370 review 2: `waitsOn` on an archived group's resume wake -- delivered only after the unarchive and a person's resume.
    deferredWakes: z.array(z.object({ groupId: idSchema, kind: nonemptyString, reason: z.enum(["dispatch-blocked", "group-blocker", "group-archived"]),
      waitsOn: z.enum(["unarchive-then-resume", "unclose-then-resume"]).optional() }).strict()).optional(),
    // Tester follow-up I (seat L): a current work run blocked where recovery retry resumes it, with that command. Absent when none.
    blockedRuns: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, blockedAt: nonemptyString, reason: z.string().nullable(), next: nonemptyString }).strict()).optional(),
    // Tester follow-up J (#308): the same for a single call (requirement clarify/split/review, estimate, flow call), which has no task.
    blockedCalls: z.array(z.object({ groupId: idSchema, runId: idSchema, purpose: nonemptyString, blockedAt: nonemptyString, reason: z.string().nullable(), next: nonemptyString }).strict()).optional(),
    // Tester #170: an outbox bit alone cannot tell whether a handoff is queued, finished, or a service record.
    handoffOutbox: z.array(z.object({ outboxId: nonemptyString, requestId: nonemptyString.nullable(), requestState: nonemptyString.nullable(), delivery: z.enum(["open-request", "in-progress", "finished", "service-record", "unknown"]) }).strict()).optional(),
    // Tester #372: the finished handoff rows the default read leaves out of handoffOutbox (`?all=1` lists them). Absent when none.
    finishedHidden: positiveSafeInteger.optional(),
    // Tester follow-up K: a group a spend cap stopped, waiting for the cap to be raised, with the command that raises it. Absent when none.
    capBlocked: z.array(z.object({ groupId: idSchema, scope: nonemptyString, period: nonemptyString, capTokens: z.number().int().nonnegative(), grantTokens: z.number().int().nonnegative().nullable(), next: nonemptyString }).strict()).optional(),
    // Stuck-runs spec 2026-11-17 S4: a task held behind a run a handoff stopped, outside any stop, with the commands that move it. Absent when none.
    heldTasks: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, continuable: z.boolean(), next: z.array(nonemptyString).min(1) }).strict()).optional(),
    // #478 §5.4: a task waiting after a live-ceiling stop (group cap or pause line), with every way on. Absent when none.
    ceilingStops: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, cause: z.enum(["group", "pause-line"]), next: z.array(nonemptyString).min(1) }).strict()).optional(),
    // Stuck-runs spec 2026-11-17 S4 (third bullet): a run a stop could not end -- its handoff request's outcome is unknown
    // (handoff-unresolved) or ccloop did not stop it within the grace after an abandon (abandon-unresolved) -- still active.
    unresolvedRuns: z.array(z.object({ groupId: idSchema, taskId: idSchema, runId: idSchema, code: z.enum(["handoff-unresolved", "abandon-unresolved"]), next: z.array(nonemptyString).min(1) }).strict()).optional(),
    // Tester #434: a delivery the integration record says was refused (a working-tree write the checkout would not take,
    // a prerequisite not written yet, a busy checkout), with the command that retries it. Absent when none is blocked.
    integrationBlocked: z.array(z.object({ groupId: idSchema, delivery: nonemptyString, reason: nonemptyString, next: nonemptyString }).strict()).optional(),
    // Tester #604: a requirement whose latest clarification round failed with no draft, with the command that re-drafts it.
    failedRounds: z.array(z.object({ groupId: idSchema, roundNo: positiveSafeInteger, reason: z.string().nullable(), next: nonemptyString }).strict()).optional(),
  })
  .strict()
  .superRefine((value, ctx) =>
    requireSortedUnique(
      value.blockers,
      (entry) => `${entry.scope}\0${entry.groupId}\0${entry.runId ?? ""}\0${entry.code}`,
      ctx,
      ["blockers"],
    ),
  );

export const evidenceManifestSchema = z
  .object({
    schema: z.literal("orca-run-evidence-v1"),
    runId: idSchema,
    entries: z.array(
      z.union([
        z.object({ evidenceId: idSchema, kind: nonemptyString, sha256: hashSchema, byteLength: safeInteger, downloadUrl: nonemptyString }).strict(),
        // Tester #469/#723: an entry whose bytes are gone (its row too, once artifact gc reclaimed it); its download answers
        // artifact-data-missing. `sha256` is the reference's hash, null when the reference named only an id and the row is gone.
        z.object({ evidenceId: idSchema, kind: nonemptyString, sha256: hashSchema.nullable(), byteLength: z.null(), missing: z.literal(true), downloadUrl: nonemptyString }).strict(),
      ]),
    ),
  })
  .strict()
  .superRefine((value, ctx) => requireSortedUnique(value.entries, (entry) => entry.evidenceId, ctx, ["entries"]));

// Issue-fixes spec §5.2 Reads: GET /api/control/runs/:runId/activity -- the run's newest 200 rows, newest first.
export const runActivitySchema = z
  .object({ schema: z.literal("orca-run-activity-v1"), runId: idSchema, entries: z.array(activityEntrySchema) })
  .strict();

// Tester #499: on a group-budget-unavailable from set-limit, each dimension the ceiling cannot hold, with what it already
// carries (used + reserved) and what the ceiling allows. Absent on every other error, so their bytes do not move.
const budgetShortfallEntrySchema = z.object({ have: safeInteger.nullable(), need: safeInteger }).strict();
export const budgetShortfallSchema = z.object({
  tokens: budgetShortfallEntrySchema.optional(), activeMs: budgetShortfallEntrySchema.optional(),
  attempts: budgetShortfallEntrySchema.optional(), sessions: budgetShortfallEntrySchema.optional(),
}).strict();
export const commandErrorSchema = z
  .object({ code: nonemptyString, message: nonemptyString, commandRevision: safeInteger.nullable(), evidenceIds: sortedIdArraySchema, retryable: z.boolean(),
    // Tester #292 (follow-up J): on archive-run-active only, the active runs and what moves each. Absent on every other error.
    activeRuns: z.array(z.object({ runId: idSchema, state: nonemptyString, blockedAt: nonemptyString.nullable(), next: nonemptyString.optional() }).strict()).optional(),
    shortfall: budgetShortfallSchema.optional() })
  .strict();
export const commandErrorBodySchema = z.object({ error: commandErrorSchema }).strict();

const commandResultSchema = z.discriminatedUnion("kind", [
 z.object({kind:z.literal("saved-result-verification-started"),taskId:idSchema,runId:idSchema,recoveryOf:recoveryOfSchema}).strict(),
  z
    .object({
      kind: z.literal("imported"),
      groupId: idSchema,
      // Session 3cfc2e73 D3: a group with no token limit is imported with no estimate (null, "none").
      estimateId: idSchema.nullable(),
      estimateState: z.enum(["queued", "blocked-capability", "input-too-large", "none"]),
      estimateReasonCode: nonemptyString.nullable(),
      // Spec 2026-12-21-retire-estimate-history-forecast-design.md D4 (review S8): for an expectation-model group, this
      // repository's reference (null: too little history) and the plan's forecast at the imported allocations (null when a
      // task is unpriced), so the limit can be chosen against them. Absent for other groups.
      forecast: z.object({ reference: costReferenceSchema.nullable(), need: groupForecastSchema.nullable() }).strict().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("proposal-edited"), proposalVersion: positiveSafeInteger }).strict(),
  z
    .object({
      kind: z.literal("estimate-created"),
      estimateId: idSchema,
      estimateVersion: positiveSafeInteger,
      estimateState: z.enum(["queued", "blocked-capability", "input-too-large"]),
      reasonCode: nonemptyString.nullable(),
      wakeId: nonemptyString.nullable(),
    })
    .strict(),
  z.object({ kind: z.literal("confirmed"), executionSnapshotHash: hashSchema }).strict(),
  z.object({ kind: z.literal("scheduled"), operation: z.enum(["start", "resume-dispatch"]), wakeId: nonemptyString }).strict(),
  // Review-exit spec 2026-11-05 §3.4 (D4): the cap was full, so the start waits for a slot; `ahead` groups go first.
  z.object({ kind: z.literal("queued-for-slot"), operation: z.enum(["start", "resume-dispatch"]), ahead: safeInteger }).strict(),
  z.object({ kind: z.literal("resumed"), operation: z.literal("resume-dispatch"), waitingOn: z.literal("blocked-task").optional() }).strict(),
  z.object({ kind: z.literal("paused"), stopMode: z.literal("pause") }).strict(),
  z
    .object({
      kind: z.literal("handoff-stopped"),
      stopRevision: positiveSafeInteger,
      acceptedAt: canonicalTimestampSchema,
      handoffDeadlineAt: canonicalTimestampSchema,
      frozenRunIds: sortedIdArraySchema,
      requestIds: sortedIdArraySchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("resumed-from-handoff"),
      wakeId: nonemptyString,
      pendingRuns: z.array(
        z.object({ taskId: idSchema, continuationIntentId: idSchema, pendingRunId: idSchema, claimOrdinal: positiveSafeInteger }).strict(),
      ),
    })
    .strict(),
  z.object({ kind: z.literal("limit-set"), limit: budgetAmountSchema }).strict(),
  z.object({ kind: z.literal("workspace-mode-set"), repoId: idSchema, workspaceMode: workspaceModeSchema }).strict(),
  z.object({ kind: z.literal("integration-scheme-set"), repoId: idSchema, integration: integrationSchemeSchema }).strict(),
  // Kept for stored results of the retired integration-check setter (checks/retired.ts); nothing writes it now.
  z.object({ kind: z.literal("integration-check-set"), repoId: idSchema, integrationCheck: integrationCheckSettingSchema }).strict(),
  // Checks spec 2026-10-22 §4: the layer written (repoId null = the global layer), and the run-now / resume answers.
  z.object({ kind: z.literal("check-settings-set"), repoId: idSchema.nullable(), checks: globalChecksLayerSchema }).strict(),
  z.object({ kind: z.literal("scheduled-check-set"), repoId: idSchema.nullable(), scheduled: z.array(scheduledCheckSchema) }).strict(),
  z.object({ kind: z.literal("check-locks-set"), locks: z.array(z.enum(LOCKABLE_PATHS)) }).strict(),
  // Flow engine spec §11.2: the layer written (repoId null = the global layer) and the global lock list.
  z.object({ kind: z.literal("flow-settings-set"), repoId: idSchema.nullable(), flows: globalFlowsLayerSchema }).strict(),
  z.object({ kind: z.literal("flow-locks-set"), locks: z.array(z.enum(FLOW_LOCKABLE_PATHS)) }).strict(),
  // Flow engine spec §14.2: what each flow verb did. A message is stored even when refused (`state` rejected, `reason`).
  z.object({ kind: z.literal("flow-started"), flowRunId: nonemptyString, groupId: idSchema }).strict(),
  // Gaps spec §6.3: a `defer` names the effect steps it holds and the command that releases them.
  z.object({ kind: z.literal("flow-message-stored"), flowRunId: nonemptyString, seq: positiveSafeInteger, state: z.enum(["accepted", "applied", "rejected", "excluded"]), reason: z.string().nullable(), deduped: z.boolean(),
    held: z.array(nonemptyString).optional(), release: nonemptyString.optional() }).strict(),
  z.object({ kind: z.literal("flow-plan-made"), flowRunId: nonemptyString, planNo: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("flow-plan-run"), flowRunId: nonemptyString, planNo: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("flow-plan-discarded"), flowRunId: nonemptyString, planNo: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("flow-answered"), flowRunId: nonemptyString, stepKey: nonemptyString, answer: z.enum(["ask", "needs", "clarify", "consensus"]) }).strict(),
  z.object({ kind: z.literal("flow-effect-done"), recordId: nonemptyString, action: z.enum(["confirm", "enact", "discard"]), state: z.enum(["running", "restaged", "discarded"]), replacedBy: nonemptyString.optional() }).strict(),
  z.object({ kind: z.literal("flow-pool-raised"), flowRunId: nonemptyString, poolTokens: positiveSafeInteger }).strict(),
  // Scheduled flows and groups spec §5.3, §5.6: the version a save or an import made (or found: `appended` false when the
  // entry already held these bytes), and an archive.
  z.object({ kind: z.literal("plan-library-saved"), entryId: idSchema, version: positiveSafeInteger, sha256: hashSchema, appended: z.boolean() }).strict(),
  z.object({ kind: z.literal("plan-library-archived"), entryId: idSchema }).strict(),
  // Scheduled flows and groups spec §6, §11.1: a schedule set (created or edited, or made from a group), enabled, removed
  // or resumed; the id names it.
  z.object({ kind: z.literal("schedule-set"), scheduleId: idSchema }).strict(),
  z.object({ kind: z.literal("schedule-enabled"), scheduleId: idSchema, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("schedule-removed"), scheduleId: idSchema }).strict(),
  z.object({ kind: z.literal("schedule-resumed"), scheduleId: idSchema }).strict(),
  // Gaps spec §4.6, §5.5: a feedback intake's clarify round answered; a step of the running plan answered.
  z.object({ kind: z.literal("flow-feedback-answered"), flowRunId: nonemptyString, messageSeq: positiveSafeInteger, answer: z.enum(["clarify", "consensus"]) }).strict(),
  z.object({ kind: z.literal("flow-plan-step-applied"), flowRunId: nonemptyString, planNo: positiveSafeInteger, stepKey: nonemptyString, choice: z.enum(["run", "accept-unchanged"]) }).strict(),
  z.object({ kind: z.literal("check-run-requested"), repoId: idSchema, checkKind: z.enum(CHECK_KINDS), targets: z.array(nonemptyString) }).strict(),
  z.object({ kind: z.literal("check-resumed"), repoId: idSchema, checkKind: z.enum(CHECK_KINDS), targets: z.array(nonemptyString) }).strict(),
  z.object({ kind: z.literal("criteria-review-set"), repoId: idSchema, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("group-integration-set"), groupId: idSchema, integration: integrationSchemeSchema }).strict(),
  z.object({ kind: z.literal("integration-retried"), groupId: idSchema }).strict(),
  z.object({ kind: z.literal("integration-requested"), groupId: idSchema }).strict(),
  z.object({ kind: z.literal("integration-resolution-started"), groupId: idSchema }).strict(),
  // Tester follow-up E §5 (#241): the failed record is cleared and the next round checks the tip again; or it is waived.
  z.object({ kind: z.literal("acceptance-recheck-requested"), groupId: idSchema, tip: commitShaSchema }).strict(),
  z.object({ kind: z.literal("acceptance-waived"), groupId: idSchema, tip: commitShaSchema }).strict(),
  z.object({ kind: z.literal("test-changes-accepted"), groupId: idSchema, tip: commitShaSchema, digest: hashSchema }).strict(),
  // Pre-existing failures spec L2 (#341): the person's answer to one problem row, recorded for the review.
  z.object({ kind: z.literal("preexisting-failure-answered"), groupId: idSchema, command: nonemptyString, answer: preexistingFailureAnswerSchema }).strict(),
  // Tester follow-up G spec §3.5: the requirement review's exits.
  z.object({ kind: z.literal("review-accepted"), groupId: idSchema }).strict(),
  z.object({ kind: z.literal("review-rerun-requested"), groupId: idSchema }).strict(),
  z.object({ kind: z.literal("review-fix-opened"), groupId: idSchema, taskId: idSchema }).strict(),
  // Tester follow-up G §6.3 (#189): the allowance recorded (null for "this one"), what it settled, and a path request's retry.
  z.object({ kind: z.literal("request-allowed"), allowanceId: idSchema.nullable(), settled: z.array(nonemptyString), retry: z.unknown().optional() }).strict(),
  z.object({ kind: z.literal("allowance-revoked"), allowanceId: idSchema }).strict(),
  // Dir-requirements spec §9.2: the answer was recorded; the next placement round does its work.
  z.object({ kind: z.literal("folder-change-resolved"), groupId: idSchema, action: folderChangeActionSchema }).strict(),
  // Multi-directory projects spec §9.7: the answer was recorded; the next round does the git and folder work.
  z.object({ kind: z.literal("multi-dir-landing-set"), groupId: idSchema, action: multiDirLandingActionSchema }).strict(),
  // Issue-fixes spec §6.3: `at` is the archive mark's time (ms since the epoch). Issue #419 (lifecycle): `derived` is
  // present only for the `--derived-of` cleanup, naming what it converged (the parent itself was not archived).
  z.object({ kind: z.literal("archived"), groupId: idSchema, at: safeInteger,
    derived: z.object({ parentTerminal: z.boolean(), archived: z.array(idSchema), paused: z.array(idSchema) }).strict().optional() }).strict(),
  // Terminal run closure #169: the accounting is closed; `alreadyClosed` is the idempotent replay.
  z.object({ kind: z.literal("run-closed"), runId: idSchema, taskId: idSchema, alreadyClosed: z.boolean() }).strict(),
  // Reviewed acceptance (spec 2026-11-11 §7): the intent is recorded; the driver merges, checks and lands (or refuses) off-round.
  z.object({ kind: z.literal("attempt-accept-requested"), runId: idSchema, taskId: idSchema }).strict(),
  // Stuck-runs spec S2: the request is recorded; how the run is stopped -- settled by the driver (never started), its live
  // ceiling lowered, or no ceiling to lower (abandon-unresolved after the grace unless it ends first).
  z.object({ kind: z.literal("run-abandon-requested"), runId: idSchema, taskId: idSchema, stop: z.enum(["not-started", "live-ceiling", "no-live-ceiling"]) }).strict(),
  // Tester #370 (correction 2026-11-18): present (true) only when the unarchive paused a group that would otherwise run on
  // its own (archiveGroup.ts wouldRunOnUnarchive); `orca group resume` starts it.
  z.object({ kind: z.literal("unarchived"), groupId: idSchema, paused: z.literal(true).optional() }).strict(),
  // Tester #355: `at` is the closed mark's time; an unclose pauses a group that would run on its own, as an unarchive does.
  z.object({ kind: z.literal("closed"), groupId: idSchema, at: safeInteger }).strict(),
  z.object({ kind: z.literal("unclosed"), groupId: idSchema, paused: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal("pending-decision-approved"), pendingId: idSchema, decisionId: nonemptyString }).strict(),
  z.object({ kind: z.literal("pending-decision-rejected"), pendingId: idSchema, correctionId: nonemptyString }).strict(),
  z.object({ kind: z.literal("flagged-decision-ratified"), decisionId: nonemptyString }).strict(),
  z.object({ kind: z.literal("orchestration-settings-set"), maxRunningGroups: positiveSafeInteger, revision: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("group-dependency-added"), groupId: idSchema, dependsOn: idSchema }).strict(),
  z.object({ kind: z.literal("group-dependency-replaced"), groupId: idSchema, from: idSchema, to: idSchema }).strict(),
  z.object({ kind: z.literal("group-dependency-removed"), groupId: idSchema, dependsOn: idSchema }).strict(),
  z.object({ kind: z.literal("debug-group-opened"), groupId: idSchema, correctionId: nonemptyString, created: z.boolean() }).strict(),
  z.object({ kind: z.literal("system-debug-opened"), groupId: idSchema, created: z.boolean() }).strict(),
  z.object({ kind: z.literal("correction-recorded"), correctionId: nonemptyString }).strict(),
  z.object({ kind: z.literal("correction-closed"), correctionId: nonemptyString, relPath: nonemptyString, alreadyClosed: z.boolean() }).strict(),
  z.object({
    kind: z.literal("correction-withdrawn"), correctionId: nonemptyString, review: z.enum(["written", "duplicate", "skipped"]),
    debugGroups: z.array(z.object({ groupId: idSchema, state: z.enum(["archived", "started: left running"]) }).strict()),
  }).strict(),
  z.object({ kind: z.literal("agent-preferences-set"), operatorId: nonemptyString, revision: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("agent-installations-updated"), operatorId: nonemptyString, revision: positiveSafeInteger, beforeHash: hashSchema, afterHash: hashSchema }).strict(),
  z.object({ kind: z.literal("spend-cap-set"), revision: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("spend-cap-cleared"), revision: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("usage-calendar-set"), revision: positiveSafeInteger }).strict(),
  z.object({ kind: z.literal("task-labels-set"), taskId: idSchema, labelsVersion: positiveSafeInteger }).strict(),
  // #243 follow-up: `delivery` is optional so stored results written before it still parse.
  z.object({ kind: z.literal("live-note-queued"), noteId: idSchema, taskId: idSchema, delivery: z.enum(["current-run", "next-run"]).optional() }).strict(),
  z.object({ kind: z.literal("task-loop-set"), taskId: idSchema, loopVersion: positiveSafeInteger, proposalVersion: positiveSafeInteger }).strict(),
  // Tester follow-up G spec §2.5: the decision taken and, for continue, the task's next pause line (whole-task tokens).
  z.object({ kind: z.literal("usage-pause-decided"), taskId: idSchema, decision: z.enum(["continue", "stop"]), nextLine: safeInteger.nullable(), note: nonemptyString.optional() }).strict(),
  z
    .object({
      kind: z.literal("task-continuing"),
      continuationIntentId: idSchema,
      pendingRunId: idSchema,
      claimOrdinal: positiveSafeInteger,
      wakeId: nonemptyString,
    })
    .strict(),
  // The receipt copies the marker (usageSettlement.ts), whose schema ties a null work token charge to the unmetered method.
  z.object({ kind: z.literal("usage-settled"), taskId: idSchema, runId: idSchema, generation: positiveSafeInteger, charged: z.object({ work: amountSchema.extend({ tokens: amountSchema.shape.tokens.nullable() }).strict(), handoff: amountSchema }).strict(), at: safeInteger, method: z.enum(["remaining-grant", "owner-acknowledged-unmetered", "approximate-floor", "known-zero", "observed-floor"]) }).strict(),
  // Tester follow-up E §8: `nextRun`, what the new run starts with, when an explicit retry in a group with no token limit
  // gave it fresh attempts and active time (absent otherwise, so every other receipt is as it was).
  z.object({ kind: z.literal("task-retried"), taskId: idSchema, fromRunId: idSchema, nextRun: z.object({ attempts: safeInteger, activeMs: safeInteger, because: z.enum(["no-token-limit", "worker-lost"]).optional() }).strict().optional() }).strict(),
  // Tester follow-up G spec §1.4: a no-change task reopened; its next run carries the note.
  z.object({ kind: z.literal("task-reopened"), taskId: idSchema, fromRunId: idSchema }).strict(),
  // Tester follow-up G spec §10.1: a stopped no-change task accepted as done.
  z.object({ kind: z.literal("no-change-accepted"), taskId: idSchema, runId: idSchema }).strict(),
  z
    .object({
      kind: z.literal("recovery-observed"),
      resolved: z.boolean(),
      blockerCodes: z.array(nonemptyString).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, [])),
      evidenceIds: sortedIdArraySchema,
      wakeIds: z.array(nonemptyString).superRefine((values, ctx) => requireSortedUnique(values, String, ctx, [])),
      // Issue #98: a retry that lifted a requirement's stop and queued no call names the person's step it now waits on.
      waitingOn: z.enum(RECOVERY_WAITING_ON).optional(),
    })
    .strict(),
  // N1 spec §11.1: the requirement commands' results.
  z.object({ kind: z.literal("requirement-opened"), groupId: idSchema, requirementId: z.string().regex(/^[a-f0-9]{32}$/), roundNo: z.literal(1), wakeId: nonemptyString }).strict(),
  // #251: `finished` (with `wakeId` the draft's) when the answer also closed clarification.
  // Tester #542: `closingRoundNo` (with `wakeId` its call's, `finished` absent) when the answer queued a closing round.
  z.object({ kind: z.literal("requirement-answered"), roundNo: positiveSafeInteger, nextRoundNo: positiveSafeInteger.nullable(), wakeId: nonemptyString.nullable(), finished: z.literal(true).optional(),
    closingRoundNo: positiveSafeInteger.optional() }).strict(),
  z.object({ kind: z.literal("requirement-consensus"), roundNo: positiveSafeInteger, draftNo: positiveSafeInteger, wakeId: nonemptyString }).strict(),
  z.object({ kind: z.literal("requirement-draft-rejected"), draftNo: positiveSafeInteger, nextDraftNo: positiveSafeInteger, wakeId: nonemptyString }).strict(),
  // Tester follow-up K: the edited split, re-validated, is the next draft, awaiting review (no call was made).
  // Handoff open item (session f2558b8e): with --all, the overlap-ordered edges left because the delivery checks need them.
  z.object({ kind: z.literal("requirement-draft-edited"), draftNo: positiveSafeInteger, nextDraftNo: positiveSafeInteger,
    keptForDelivery: z.array(z.object({ before: nonemptyString, after: nonemptyString, reasons: z.array(nonemptyString).min(1) }).strict()).min(1).optional() }).strict(),
  z.object({ kind: z.literal("requirement-clarify-more"), roundNo: positiveSafeInteger, nextRoundNo: positiveSafeInteger, wakeId: nonemptyString }).strict(),
  z.object({ kind: z.literal("requirement-classified"), scope: z.enum(SCOPES), clarity: z.enum(CLARITIES) }).strict(),
  z.object({ kind: z.literal("requirement-revised"), roundNo: positiveSafeInteger, revises: positiveSafeInteger, consensusWithdrawn: z.boolean(), nextRoundNo: positiveSafeInteger.nullable(), wakeId: nonemptyString.nullable(),
    closingRoundNo: positiveSafeInteger.optional() }).strict(),
  // Tester #379: the old group archived, the new group's next draft (a split call) queued.
  z.object({ kind: z.literal("requirement-resplit"), groupId: idSchema, newGroupId: idSchema, draftNo: positiveSafeInteger, wakeId: nonemptyString }).strict(),
  // #542: the criterion amended and the amendment's number; the review is run again by review-rerun.
  z.object({ kind: z.literal("requirement-criterion-amended"), groupId: idSchema, ac: nonemptyString, n: positiveSafeInteger }).strict(),
  // Issue #236: the slot frozen in its place, and the blocked round or draft drafted again (null: nothing was blocked).
  z.object({ kind: z.literal("requirement-agent-set"), selection: agentSelectionSchema, configHash: hashSchema,
    restarted: z.union([z.object({ roundNo: positiveSafeInteger, wakeId: nonemptyString }).strict(), z.object({ draftNo: positiveSafeInteger, wakeId: nonemptyString }).strict()]).nullable() }).strict(),
  z
    .object({
      kind: z.literal("requirement-draft-accepted"),
      draftNo: positiveSafeInteger,
      estimateId: idSchema.nullable(),
      estimateState: z.enum(["queued", "blocked-capability", "input-too-large", "none"]),
      documentSha256: hashSchema,
      exportWakeId: nonemptyString,
      // Paid acceptance (session f2558b8e): the requirement's limit accept replaced (§9.1) and the one it set; absent on
      // a result retained before this field.
      limitChange: z.object({ before: budgetAmountSchema, after: budgetAmountSchema }).strict().optional(),
      // #548/#501: the requirement stated no Delivery order (its document says so), so the split ordered the work freely;
      // absent when it stated one, or its rounds predate the section.
      noStatedDeliveryOrder: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("shutdown"),
      groups: z.array(
        z
          .object({
            groupId: idSchema,
            disposition: z.enum([
              "created",
              "strengthened-pause",
              "preserved-pause",
              "preserved-handoff",
              "preserved-shutdown",
              "blocked-inconsistent",
              "skipped-driver-owned",
              "unchanged-idle",
            ]),
            changed: z.boolean(),
            commandRevision: positiveSafeInteger,
            projectionSeq: positiveSafeInteger,
            frozenRunIds: sortedIdArraySchema,
            requestIds: sortedIdArraySchema,
            blockerCode: nonemptyString.nullable(),
          })
          .strict(),
      ).superRefine((values, ctx) => requireSortedUnique(values, (entry) => entry.groupId, ctx, [])),
    })
    .strict(),
]);

/** The success body's fields; checks/retired.ts reads stored bodies of a retired verb with the same fields. */
export const commandSuccessObjectSchema = z
  .object({
    schema: z.literal("orca-command-success-v1"),
    commandId: idSchema,
    actorId: nonemptyString,
    verb: commandVerbSchema,
    target: commandTargetSchema,
    commandRevision: safeInteger.nullable(),
    projectionSeq: safeInteger.nullable(),
    effectivePayloadHash: hashSchema,
    authorityCommandHash: hashSchema,
    result: commandResultSchema,
  })
  .strict();
export const commandSuccessSchema = commandSuccessObjectSchema
  .superRefine((value, ctx) => {
    const isShutdown = value.verb === "shutdown";
    // Execution driver spec §3.2: a repository-scoped command has its setting's revision and no group
    // projection.
    const projectionless = isShutdown || value.verb === "set-workspace-mode" || value.verb === "set-integration-scheme" || value.verb === "set-criteria-review" || value.verb === "set-agent-preferences" || value.verb === "apply-agent-update"
      || value.verb === "set-spend-cap" || value.verb === "clear-spend-cap" || value.verb === "set-usage-calendar"
      // Debug task plan Task 11: the `@corrections` scope has revision 0 and no group projection.
      || value.verb === "correction-record" || value.verb === "correction-close" || value.verb === "correction-withdraw"
      // Kanban spec 2026-10-20 §3.2: the `@orchestration` scope has its own revision and no group projection.
      || value.verb === "set-orchestration-settings"
      // Checks spec 2026-10-22 §4.4: repository or @orchestration settings scopes, no group projection.
      || value.verb === "set-check-settings" || value.verb === "set-scheduled-check" || value.verb === "set-check-locks" || value.verb === "run-check-now" || value.verb === "resume-check"
      // Flow engine spec §11.2: the same two settings scopes.
      || value.verb === "set-flow-settings" || value.verb === "set-flow-locks"
      // Flow engine spec §14.2: the `@flows` scope has revision 0 and no group projection.
      || value.verb.startsWith("flow-")
      // Scheduled flows and groups plan B2: the `@plan-library` scope, likewise.
      || value.verb.startsWith("plan-library-")
      // Scheduled flows and groups plan B2: a schedule is its own scope (no group projection); `schedule-from-group`
      // targets the source group, whose projection the answer carries.
      || value.verb === "schedule-set" || value.verb === "schedule-enable" || value.verb === "schedule-remove" || value.verb === "schedule-resume";
    if (isShutdown ? value.commandRevision !== null : value.commandRevision === null) {
      issue(ctx, ["commandRevision"], "command-revision-nullability-mismatch");
    }
    if (projectionless ? value.projectionSeq !== null : value.projectionSeq === null) {
      issue(ctx, ["projectionSeq"], "command-revision-nullability-mismatch");
    }
  });

export const commandLookupSchema = z
  .object({
    schema: z.literal("orca-command-lookup-v1"), originalStatus: safeInteger, body: z.union([commandSuccessSchema, commandErrorBodySchema]),
    // Issue #149: commandArgumentsHash of the booked request (verb, target, payload); optional, so older readers are unaffected.
    argumentsHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  })
  .strict();

export { canonicalTimestampSchema, commandEnvelopeSchema };

export type WebWorkKindV1 = z.infer<typeof webWorkKindSchema>;
export type ExecutionProfileSnapshotV1 = z.infer<typeof executionProfileSnapshotSchema>;
export type ProfileBindingV1 = z.infer<typeof profileBindingSchema>;
export type DispatchEnvelopeV1 = z.infer<typeof dispatchEnvelopeSchema>;
export type EstimateExecutionContractV1 = z.infer<typeof estimateExecutionContractSchema>;
export type ControlPlanV1 = z.infer<typeof controlPlanSchema>;
export type ExecutionSnapshotV1 = z.infer<typeof executionSnapshotSchema>;
export type BudgetEstimateRequestV1 = z.infer<typeof budgetEstimateRequestSchema>;
export type BudgetEstimateV1 = z.infer<typeof budgetEstimateSchema>;
export type CommandVerbV1 = z.infer<typeof commandVerbSchema>;
export type CommandTargetV1 = z.infer<typeof commandTargetSchema>;
export type RawAuthorityCommandV1 = z.infer<typeof rawAuthorityCommandSchema>;
export type EffectiveAuthorityCommandV1 = z.infer<typeof effectiveAuthorityCommandSchema>;
export type CommandEnvelopeV1 = z.infer<typeof commandEnvelopeSchema>;
export type ImportPlanPayload = z.infer<typeof importPlanPayloadSchema>;
export type HandoffStopPayload = z.infer<typeof handoffStopPayloadSchema>;
export type ResumeFromHandoffPayload = z.infer<typeof resumeFromHandoffPayloadSchema>;
export type ContinueTaskPayload = z.infer<typeof continueTaskPayloadSchema>;
export type RecoveryRetryPayload = z.infer<typeof recoveryRetryPayloadSchema>;
export type RetryTaskPayload = z.infer<typeof retryTaskPayloadSchema>;
export type ProposalEditPayload = z.infer<typeof proposalEditPayloadSchema>;
export type EffectiveProposalEditPayload = z.infer<typeof effectiveProposalEditPayloadSchema>;
export type ReestimatePayload = z.infer<typeof reestimatePayloadSchema>;
export type ConfirmPayload = z.infer<typeof confirmPayloadSchema>;
export type SetLimitPayload = z.infer<typeof setLimitPayloadSchema>;
export type CapabilityViewV1 = z.infer<typeof capabilityViewSchema>;
export type ControlConfigV1 = z.infer<typeof controlConfigSchema>;
export type GroupSummaryV1 = z.infer<typeof groupSummarySchema>;
export type ControlSummaryV1 = z.infer<typeof controlSummarySchema>;
export type FieldProvenanceV1 = z.infer<typeof fieldProvenanceSchema>;
export type AmountProvenanceV1 = z.infer<typeof amountProvenanceSchema>;
export type AllocationViewV1 = z.infer<typeof allocationViewSchema>;
export type WorkItemViewV1 = z.infer<typeof workItemViewSchema>;
export type WorkItemProgressV1 = z.infer<typeof workItemProgressSchema>;
export type RunViewV1 = z.infer<typeof runViewSchema>;
export type SessionCleanupEntryV1 = NonNullable<RunViewV1["sessionCleanup"]>[number];
export type EstimateViewV1 = z.infer<typeof estimateViewSchema>;
export type CheckpointViewV1 = z.infer<typeof checkpointViewSchema>;
export type HandoffRequestViewV1 = z.infer<typeof handoffRequestViewSchema>;
export type GroupViewV1 = z.infer<typeof groupViewSchema>;
export type RecoveryViewV1 = z.infer<typeof recoveryViewSchema>;
export type EvidenceManifestV1 = z.infer<typeof evidenceManifestSchema>;
export type ActivityEntryV1 = z.infer<typeof activityEntrySchema>;
export type RunActivityV1 = z.infer<typeof runActivitySchema>;
export type CommandErrorV1 = z.infer<typeof commandErrorSchema>;
export type CommandErrorBodyV1 = z.infer<typeof commandErrorBodySchema>;
export type CommandSuccessV1 = z.infer<typeof commandSuccessSchema>;
export type CommandLookupV1 = z.infer<typeof commandLookupSchema>;

export const repositoryWorkspaceSchema = z
  .object({ schema: z.literal("orca-repository-workspace-v1"), repoId: idSchema, workspaceMode: workspaceModeSchema, revision: safeInteger })
  .strict();
export type RepositoryWorkspaceV1 = z.infer<typeof repositoryWorkspaceSchema>;
// Integration spec §3.4: the repository default's own read; the workspace read above keeps its shape.
export const repositoryIntegrationSchema = z
  // suggestedTarget (controller ruling, Task 7): the target the panel pre-fills for a repository with no scheme yet.
  .object({
    schema: z.literal("orca-repository-integration-v1"), repoId: idSchema, integration: integrationSchemeSchema, revision: safeInteger, suggestedTarget: z.string().nullable(),
    // Working-tree delivery spec §4.2, §5: whether a person ever stored a delivery for this project (always sent).
    chosen: z.boolean(),
  })
  .strict();
export type RepositoryIntegrationV1 = z.infer<typeof repositoryIntegrationSchema>;
// Control run decisions plan Task 8: a group's decisions, read from the refs they live on (src/panel/groupDecisions.ts).
const decisionWhereSchema = z.enum(["working-tree", "target", "group-branch"]);
const decisionImportanceSchema = z.enum(DECISION_IMPORTANCES);
export const groupDecisionsViewSchema = z
  .object({
    schema: z.literal("orca-group-decisions-v1"), groupId: idSchema, projectKey: z.string().nullable(), pendingCount: safeInteger,
    // Kanban spec §9a: flags still waiting for a person (not ratified, not corrected). Shown; nothing waits on them.
    flaggedCount: safeInteger,
    // Checks spec 2026-10-22 §6.6: `severity` (absent = major), and for a flag another group owns (a model-review finding
    // this group is involved in) `ownerGroupId`, the group a ratify must target.
    groupFlags: z.array(z.object({ decisionId: nonemptyString, state: z.enum(["flagged", "ratified", "corrected"]), source: nonemptyString, reason: nonemptyString, evidence: z.array(z.string()), severity: z.enum(["major", "minor"]).optional(), ownerGroupId: idSchema.optional() }).strict()),
    tasks: z.array(z.object({
      taskId: idSchema,
      runs: z.array(z.object({
        runId: idSchema,
        // Fix round 1: false while the run's decisions may still land (its `reported` is not final yet).
        settled: z.boolean(),
        // "unreadable": the saved report exists but could not be read; that run lists nothing as unlanded.
        reported: z.enum(["absent", "array", "malformed", "unreadable"]),
        // Reported-decisions spec 2026-10-20 §6: every entry of the three lists carries its grade, already resolved.
        // Kanban spec §9a: a landed decision Orca flagged for a person; `corrected` is derived (a correction names it).
        decisions: z.array(z.object({
          id: z.string(), where: decisionWhereSchema, question: z.string(), chose: z.string(), kind: z.string(), scope: z.string(), importance: decisionImportanceSchema,
          flag: z.object({ state: z.enum(["flagged", "ratified", "corrected"]), source: nonemptyString, reason: nonemptyString, evidence: z.array(z.string()) }).strict().nullable(),
        }).strict()),
        pending: z.array(z.object({
          pendingId: z.string(), reason: z.string(), question: z.string().nullable(), chose: z.string().nullable(), undoHow: z.string().nullable(),
          state: z.enum(["pending", "approved", "rejected", "allowed"]), importance: decisionImportanceSchema,
          // Tester follow-up G §6.3 (#189): who let it through, and by which allowance (null for "this one").
          allowed: z.object({ by: nonemptyString, via: nonemptyString, at: safeInteger, allowanceId: idSchema.nullable() }).strict().optional(),
        }).strict()),
        unlanded: z.array(z.object({ entryIndex: safeInteger, question: z.string().nullable(), chose: z.string().nullable(), importance: decisionImportanceSchema }).strict()),
      }).strict()),
    }).strict()),
  })
  .strict();
export type GroupDecisionsViewV1 = z.infer<typeof groupDecisionsViewSchema>;
// Kanban spec 2026-10-20 §3.2: GET /api/control/orchestration.
export const orchestrationViewSchema = z.object({
  schema: z.literal("orca-orchestration-v1"), revision: safeInteger, maxRunningGroups: positiveSafeInteger, runningGroups: safeInteger,
}).strict();
export type OrchestrationViewV1 = z.infer<typeof orchestrationViewSchema>;
export type SetAgentPreferencesPayload = z.infer<typeof setAgentPreferencesPayloadSchema>;
export type ProposalSetAgentPayload = z.infer<typeof proposalSetAgentPayloadSchema>;
export type SetTaskLabelsPayload = z.infer<typeof setTaskLabelsPayloadSchema>;
export type SetTaskLoopPayload = z.infer<typeof setTaskLoopPayloadSchema>;
export type RequirementOpenPayload = z.infer<typeof requirementOpenPayloadSchema>;
export type RequirementAnswerPayload = z.infer<typeof requirementAnswerPayloadSchema>;
export type RequirementConsensusPayload = z.infer<typeof requirementConsensusPayloadSchema>;
export type RequirementDraftFeedbackPayload = z.infer<typeof requirementDraftFeedbackPayloadSchema>;
export type RequirementDraftAcceptPayload = z.infer<typeof requirementDraftAcceptPayloadSchema>;

// Agent selection spec §6.8 (plan T14): the three reads the panel's agent UI is built on. The component schemas
// (contextWindowSchema, partialSelectionSchema, operatorPreferencesSchema, groupAgentOverridesSchema,
// frozenSlotSchema) are T7-T11's; these only compose them into what one GET answers.
export const agentsViewSchema = z
  .object({
    schema: z.literal("orca-agents-view-v1"),
    installations: z.array(
      z
        .object({
          id: idSchema,
          kind: nonemptyString,
          defaults: z.object({ model: nonemptyString, contextWindow: contextWindowSchema }).strict(),
          contextOptions: z.array(contextWindowSchema).min(1),
          version: nonemptyString,
        })
        .strict(),
    ),
    // Quota failover spec 2026-11-03 §3 "Show" (session 3cfc2e73, batch FB): the listed installations resting now
    // (quotaRest.ts), by id; omitted when none rests. Read-only.
    rests: z.array(z.object({ installation: idSchema, until: safeInteger, since: safeInteger, source: z.enum(["vendor", "default"]), detail: z.string().nullable() }).strict()).optional(),
  })
  .strict()
  .superRefine((value, ctx) => requireSortedUnique(value.installations, (entry) => entry.id, ctx, ["installations"]));

// Agent version auto-refresh spec 2026-10-20 §3.3: what recording the installed versions did, per installation.
export const agentVersionRefreshSchema = z
  .object({
    schema: z.literal("orca-agent-version-refresh-v1"),
    rows: z.array(
      z
        .object({ id: idSchema, recorded: nonemptyString, observed: nonemptyString.nullable(), outcome: z.enum(["updated", "unchanged", "unavailable"]) })
        .strict(),
    ),
  })
  .strict();

// Spec 2026-10-15 §5 (part C): one installation's models for the selection editor, as ccloop answered them.
export const agentModelsViewSchema = z
  .object({
    schema: z.literal("orca-agent-models-v1"),
    installation: idSchema,
    kind: nonemptyString,
    source: z.enum(["cache", "probe", "none"]),
    observedAt: z.string().nullable(),
    models: z.array(
      z
        .object({
          model: nonemptyString,
          contextWindowTokens: positiveSafeInteger.nullable(),
          maxOutputTokens: positiveSafeInteger.nullable(),
          singleCallExecution: z.enum(["v1", "v1-soft"]).nullable(),
          // #369: the latest run failure that says the model could not be served; absent for a model with none.
          lastFailure: z.object({ cause: nonemptyString, at: nonemptyString.nullable(), detail: nonemptyString.nullable() }).strict().optional(),
        })
        .strict(),
    ),
  })
  .strict();

export const agentPreferencesViewSchema = z
  .object({ schema: z.literal("orca-agent-preferences-v1"), operatorId: nonemptyString, revision: safeInteger, preferences: operatorPreferencesSchema })
  .strict();

const slotOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resolved"), frozen: frozenSlotSchema }).strict(),
  z.object({ kind: z.literal("rejected"), code: nonemptyString }).strict(),
  // Wave 3 ruling I-1: ccloop could not be asked about this slot just now (a transient failure); not confirmable.
  z.object({ kind: z.literal("unavailable"), code: nonemptyString }).strict(),
]);

/**
 * W6-1/W6-2: the confirm's own resolution (agentFreeze.ts resolveGroupSelections), as the panel shows it. A slot's
 * key is `task:<taskId>` or `reconcile`; the hash exists exactly when every slot resolved, because a confirm can only
 * bind to a resolution it could freeze whole (spec §6.4 step 2).
 */
export const agentSelectionPreviewSchema = z
  .object({
    schema: z.literal("orca-agent-selection-preview-v1"),
    groupId: idSchema,
    proposalVersion: positiveSafeInteger,
    groupOverrides: groupAgentOverridesSchema,
    taskOverrides: z.record(idSchema, panelPartialSelectionSchema.nullable()),
    // Ruling review R7: the plan file's layers, shown under the panel's (the plan's half of each level).
    planLayers: z.object({
      group: z.object({ worker: partialSelectionSchema.optional(), reconcile: partialSelectionSchema.optional() }).strict(),
      tasks: z.record(idSchema, partialSelectionSchema.nullable()),
    }).strict(),
    slots: z.array(
      z.object({ key: nonemptyString, slot: z.enum(["worker", "reconcile"]), taskId: idSchema.nullable(), outcome: slotOutcomeSchema, warning: nonemptyString.optional() }).strict(),
    ),
    rolePreviews: z.object({ worker: slotOutcomeSchema, estimator: slotOutcomeSchema }).strict().optional(),
    selectionsHash: hashSchema.nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    requireSortedUnique(value.slots, (entry) => entry.key, ctx, ["slots"]);
    value.slots.forEach((entry, index) => {
      if ((entry.slot === "worker") !== (entry.taskId !== null)) issue(ctx, ["slots", index, "taskId"], "slot-task-mismatch");
      if (entry.key !== (entry.taskId === null ? "reconcile" : `task:${entry.taskId}`)) issue(ctx, ["slots", index, "key"], "slot-key-mismatch");
    });
    const unresolved = value.slots.some((entry) => entry.outcome.kind !== "resolved");
    if (unresolved !== (value.selectionsHash === null)) issue(ctx, ["selectionsHash"], "selections-hash-rejection-mismatch");
  });

export type AgentsViewV1 = z.infer<typeof agentsViewSchema>;
export type AgentModelsViewV1 = z.infer<typeof agentModelsViewSchema>;
export type AgentPreferencesViewV1 = z.infer<typeof agentPreferencesViewSchema>;
export type AgentSelectionPreviewV1 = z.infer<typeof agentSelectionPreviewSchema>;

// Accounts spec §5: GET /api/control/usage. Spec §6.2: each cap that applies to the view's scope, with what it leaves.
const capStatusSchema = z
  .object({
    scope: z.string().regex(/^(?:all|repo:[a-zA-Z0-9][a-zA-Z0-9_.-]*)$/), period: spendPeriodSchema, tokens: spendTokensSchema,
    updatedAt: safeInteger, updatedBy: nonemptyString, used: safeInteger, committed: safeInteger,
    // Not clamped: a cap lowered below what was used or promised shows how far over it is.
    headroom: z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
    from: safeInteger.nullable(), to: safeInteger.nullable(),
  })
  .strict();
// Raw usage detail spec 2026-11-13 §3, §5 "Readers" (additive): sub-parts and the largest request, null when unknown.
const usageDetailFields = {
  reasoning: safeInteger.nullable().optional(), cacheWrite5m: safeInteger.nullable().optional(), cacheWrite1h: safeInteger.nullable().optional(),
  requests: safeInteger.nullable().optional(), maxRequestInput: safeInteger.nullable().optional(),
};
const usageModelEntrySchema = z
  .object({ model: nonemptyString.nullable(), input: safeInteger, output: safeInteger, cacheRead: safeInteger, cacheWrite: safeInteger, tokens: safeInteger, ...usageDetailFields })
  .strict();
export const usageModelPhaseEntrySchema = usageModelEntrySchema.extend({ phase: nonemptyString.nullable() }).strict();
export const usageViewSchema = z
  .object({
    schema: z.literal("orca-usage-view-v1"),
    scope: z.string().regex(/^(?:all|repo:[a-zA-Z0-9][a-zA-Z0-9_.-]*)$/),
    from: safeInteger.nullable(),
    to: safeInteger.nullable(),
    now: safeInteger,
    calendar: z.object({ timeZone: nonemptyString, weekStart: z.number().int().min(1).max(7) }).strict(),
    spendRevision: safeInteger,
    headline: z.object({ total: safeInteger, week: safeInteger, month: safeInteger }).strict(),
    range: z
      .object({
        tokens: safeInteger,
        byModel: z.array(usageModelEntrySchema),
        byModelPhase: z.array(usageModelPhaseEntrySchema).optional(),
        groups: z.array(z.object({ key: nonemptyString.nullable(), tokens: safeInteger }).strict()),
      })
      .strict(),
    counts: z.object({ unattributedRows: safeInteger, breakdownMismatchRows: safeInteger, unknownUsageRuns: safeInteger }).strict(),
    caps: z.array(capStatusSchema),
  })
  .strict();
export type UsageViewV1 = z.infer<typeof usageViewSchema>;


// Optional saved results; execution and delivery retain their existing authoritative views.
export const resultExplanationContentSchema = z.object({
    schema: z.literal('task-result-v1'), goal: z.string().max(4000).refine(s => s.trim().length > 0), completedWork: z.array(z.string().max(4000)).max(32), conclusions: z.array(z.string().max(4000)).max(32), outputs: z.array(z.object({ path: z.string().max(1024), label: z.string().max(256) }).strict()).max(32), limitations: z.array(z.string().max(4000)).max(32)
}).strict();
export const resultExplanationSchema = z.object({
    status: z.enum(['available', 'missing', 'invalid', 'unavailable']), reason: z.string().max(256).nullable(), content: resultExplanationContentSchema.nullable()
}).strict();
export const resultOutputStatusSchema = z.enum(['available', 'missing', 'deleted', 'symlink', 'binary', 'too-large', 'changed', 'unsafe', 'unavailable']);
export const resultOutputMetadataSchema = z.object({
    outputId: idSchema, path: z.string().max(1024), label: z.string().max(256), origin: z.enum(['reported', 'changed']), status: resultOutputStatusSchema, byteLength: safeInteger.max(1048576).nullable()
}).strict();
export const resultOutputSchema = z.object({
    schema: z.literal('orca-result-output-v1'), runId: idSchema, groupId: idSchema, attempt: positiveSafeInteger, outputId: idSchema, path: z.string().max(1024), status: resultOutputStatusSchema, byteLength: safeInteger.max(1048576).nullable(), content: z.string().refine(s => Buffer.byteLength(s, 'utf8') <= 131072).nullable(), downloadUrl: z.string().nullable()
}).strict();
export const resultVerificationSchema = z.enum(['not-run', 'in-progress', 'passed', 'failed', 'unavailable']);
export const resultAttemptSchema = z.object({
    attempt: positiveSafeInteger, current: z.boolean(), revision: positiveSafeInteger,
    snapshotRevision: positiveSafeInteger.nullable(), execution: z.enum(['complete', 'partial', 'unavailable']), verification: resultVerificationSchema, explanation: resultExplanationSchema, outputs: z.array(resultOutputMetadataSchema).max(64), observations: z.array(z.object({
        revision: positiveSafeInteger, stage: z.enum(['execution', 'verification']), verification: resultVerificationSchema
    }).strict()),
    // Tester #539: the checks this attempt was retried after (panel/taskResults.ts); absent when none.
    checkRetries: z.array(z.object({ rejectCategory: z.string().min(1).max(200), command: z.string().max(512).nullable(), count: positiveSafeInteger }).strict()).min(1).max(32).optional()
}).strict();
export const runResultsSchema = z.object({
    schema: z.literal('orca-run-results-v1'), epoch: nonemptyString, changeSeq: safeInteger, runId: idSchema, groupId: idSchema, taskId: idSchema.nullable(), generation: positiveSafeInteger, executionId: idSchema.nullable(), run: runViewSchema, currentAttempt: safeInteger.nullable(), captureRevision: safeInteger, source: z.object({ status: z.enum(['available', 'missing', 'unsupported', 'stale', 'unavailable']), reason: z.string().max(256).nullable() }).strict(), availability: z.enum(['available', 'partial', 'missing', 'unavailable']), currentExplanation: resultExplanationSchema, attempts: z.array(resultAttemptSchema)
}).strict();
export const groupResultsSchema = z.object({
    schema: z.literal('orca-group-results-v1'), epoch: nonemptyString, changeSeq: safeInteger, groupId: idSchema, goal: nonemptyString, successConditions: z.array(nonemptyString), status: groupSummarySchema.shape.state, review: z.object({ runs: z.array(runViewSchema) }).strict(), delivery: groupIntegrationViewSchema.nullable(), tasks: z.array(z.object({
        taskId: idSchema, status: workItemViewSchema.shape.status, category: workItemViewSchema.shape.category, currentRunId: idSchema.nullable(), pendingRunId: idSchema.nullable(), lineageRunIds: z.array(idSchema), availability: z.enum(['available', 'partial', 'missing', 'unavailable', 'not-produced']), runs: z.array(runResultsSchema)
    }).strict()), coverage: z.object({
        total: safeInteger, available: safeInteger, partial: safeInteger, missing: safeInteger, unavailable: safeInteger, notProduced: safeInteger
    }).strict()
}).strict();
export type RunResultsV1 = z.infer<typeof runResultsSchema>;
export type GroupResultsV1 = z.infer<typeof groupResultsSchema>;
export type ResultOutputV1 = z.infer<typeof resultOutputSchema>;
// #644 R8-3: the results family's nested wire shapes, named for the Web (each the schema readRunResults parses with).
export type ResultExplanationContentV1 = z.infer<typeof resultExplanationContentSchema>;
export type ResultExplanationV1 = z.infer<typeof resultExplanationSchema>;
export type ResultVerificationV1 = z.infer<typeof resultVerificationSchema>;
export type ResultOutputStatusV1 = z.infer<typeof resultOutputStatusSchema>;
export type ResultOutputMetadataV1 = z.infer<typeof resultOutputMetadataSchema>;
export type ResultAttemptV1 = z.infer<typeof resultAttemptSchema>;
// #644 R8-3 (payloads): the request shapes the Web sends, named for it. Each is the z.infer of the payload schema
// rawAuthorityCommandVariants validates with; none of these schemas has a default or a transform, so z.input == z.infer.
export type AmountDimensionV1 = z.infer<typeof amountDimensionSchema>;
export type ProposalTargetV1 = z.infer<typeof proposalTargetSchema>;
export type ProposalOperationV1 = z.infer<typeof proposalOperationSchema>;
export type ContinuationSelectionV1 = ResumeFromHandoffPayload["selections"][number];
export type SettleUnknownUsagePayloadV1 = z.infer<typeof settleUnknownUsagePayloadSchema>;
// #644 R8-3 (requirement): the requirement view's parts and the requirement commands' inner shapes, named for the Web.
// GET /api/control/groups/:groupId/requirement sends requirementViewSchema; the payloads are what
// rawAuthorityCommandVariants validates (no default, no transform).
export type RequirementScopeV1 = z.infer<typeof classificationSchema>["scope"];
export type RequirementClarityV1 = z.infer<typeof classificationSchema>["clarity"];
export type DraftViewV1 = RequirementViewV1["drafts"][number];
export type CriterionAmendmentV1 = z.infer<typeof criterionAmendmentViewSchema>;
export type RequirementReviewV1 = NonNullable<GroupSummaryV1["requirementReview"]>;
export type RequirementAnswerInputV1 = z.infer<typeof answerInputSchema>;
export type RequirementDecisionInputV1 = z.infer<typeof decisionInputSchema>;
// #644 R8-3 (acceptance and landing): the group summary's acceptance, landing-watch and allowance records, the run view's
// post-merge check, the work item's no-change completion and the group view's pre-existing failures, named for the Web.
// Each is the z.infer (or a part of it) of the schema its read route parses with before it sends.
export type AcceptanceFailureIdentityV1 = z.infer<typeof acceptanceFailureIdentitySchema>;
export type AcceptanceIdentityComparisonV1 = z.infer<typeof acceptanceIdentityComparisonSchema>;
export type AcceptanceTestChangesV1 = z.infer<typeof acceptanceTestChangesSchema>;
export type IntermittentCheckV1 = z.infer<typeof intermittentCheckSchema>;
export type GroupAcceptanceV1 = NonNullable<GroupSummaryV1["acceptance"]>;
export type AcceptanceEvidenceV1 = NonNullable<GroupAcceptanceV1["evidence"]>;
export type SuiteCountBaselineV1 = NonNullable<AcceptanceEvidenceV1["baselineCount"]>;
export type CheckRunCommandV1 = GroupAcceptanceV1["commands"][number];
export type LandingWatchV1 = NonNullable<GroupSummaryV1["landingWatch"]>;
export type AllowanceRequestKindV1 = z.infer<typeof allowanceRequestSchema>;
export type GroupAllowanceV1 = z.infer<typeof groupAllowanceSchema>;
export type AllowRequestV1 = z.infer<typeof allowRequestPayloadSchema>["request"];
export type KnownRedAtBaseV1 = NonNullable<z.infer<typeof groupBriefV1Schema>["knownRedAtBase"]>[number];
export type PostMergeCheckV1 = NonNullable<RunViewV1["postMergeCheck"]>;
export type NoChangeCompletionV1 = NonNullable<WorkItemViewV1["noChangeCompletion"]>;
export type PreexistingFailureV1 = NonNullable<GroupViewV1["preexistingFailures"]>[number];
// #644 R8-3 (spend and usage): the spend-cap commands (no default, no transform), the views' spend-cap block, the usage
// view's parts (GET /api/control/usage parses usageViewSchema), the run view's unknown-usage acknowledgement and the group
// view's estimate history, named for the Web.
export type SpendPeriodV1 = z.infer<typeof spendPeriodSchema>;
export type SpendCapBlockV1 = z.infer<typeof spendCapBlockSchema>;
export type SetSpendCapPayloadV1 = z.infer<typeof setSpendCapPayloadSchema>;
export type ClearSpendCapPayloadV1 = z.infer<typeof clearSpendCapPayloadSchema>;
export type SetUsageCalendarPayloadV1 = z.infer<typeof setUsageCalendarPayloadSchema>;
export type CapStatusV1 = z.infer<typeof capStatusSchema>;
export type UsageModelEntryV1 = z.infer<typeof usageModelEntrySchema>;
export type SettleAcknowledgeV1 = NonNullable<RunViewV1["unknownUsageSettlement"]>["acknowledge"];
export type EstimateHistoryV1 = NonNullable<GroupViewV1["estimateHistory"]>;
// #644 R8-3 (agents): the agent selection shapes the agents, preferences, preview and run views carry (each route parses
// with its schema), the installation row of GET /api/control/agents and the version refresh, named for the Web.
export type ContextWindowV1 = z.infer<typeof contextWindowSchema>;
export type AgentSelectionV1 = z.infer<typeof agentSelectionSchema>;
export type PartialSelectionV1 = z.infer<typeof partialSelectionSchema>;
export type PanelPartialSelectionV1 = z.infer<typeof panelPartialSelectionSchema>;
export type ProvenanceSourceV1 = z.infer<typeof provenanceSourceSchema>;
export type SelectionProvenanceV1 = z.infer<typeof selectionProvenanceSchema>;
export type FrozenSlotV1 = z.infer<typeof frozenSlotSchema>;
export type SlotOutcomeV1 = z.infer<typeof slotOutcomeSchema>;
export type GroupAgentOverridesV1 = z.infer<typeof groupAgentOverridesSchema>;
export type OperatorPreferencesV1 = z.infer<typeof operatorPreferencesSchema>;
export type AgentSlotV1 = Extract<ProposalSetAgentPayload["scope"], { kind: "group" }>["slot"];
export type AgentInstallationV1 = AgentsViewV1["installations"][number];
export type AgentVersionRefreshV1 = z.infer<typeof agentVersionRefreshSchema>;
// #644 R8-3 (loops): the work item view's loopPlan parts (workItemViewSchema parses loopPlanViewSchema), named for the Web.
export type LoopPlanIdV1 = z.infer<typeof loopPlanViewSchema>["planId"];
export type LoopInputsV1 = z.infer<typeof loopPlanViewSchema>["inputs"];
export type LoopSkillsV1 = NonNullable<z.infer<typeof loopPlanViewSchema>["skills"]>;
// #644 R8-4: the loopPlan itself, as the work item view carries it.
export type LoopPlanViewV1 = z.infer<typeof loopPlanViewSchema>;
// #644 R8-3 (group sub-shapes): parts of the group summary (groupSummarySchema, which /summary, /open-groups and
// /groups/:groupId parse), named for the Web.
export type GroupPlacementV1 = NonNullable<GroupSummaryV1["placement"]>;
export type GroupMultiDirV1 = NonNullable<GroupSummaryV1["multiDir"]>;
export type GroupSystemDebugV1 = NonNullable<GroupSummaryV1["systemDebug"]>;
export type GroupEscalationV1 = NonNullable<GroupSummaryV1["escalation"]>[number];
export type GroupCriteriaReviewV1 = NonNullable<GroupSummaryV1["criteriaReviews"]>[number];
export type GroupOrchestrationV1 = NonNullable<GroupSummaryV1["orchestration"]>;
// #644 R8-3 (integration): the scheme (repositoryIntegrationSchema and the set-integration-scheme / set-group-integration
// payloads; no default, no transform) and the group view's integration (groupViewSchema), named for the Web.
export type IntegrationSchemeV1 = z.infer<typeof integrationSchemeSchema>;
export type GroupIntegrationViewV1 = z.infer<typeof groupIntegrationViewSchema>;
export type SetGroupIntegrationPayloadV1 = z.infer<typeof setGroupIntegrationPayloadSchema>;
// #644 R8-3 (decisions and run records): GET /api/control/groups/:groupId/decisions's where/importance/flag
// (groupDecisionsViewSchema), the run view's skill lock (runViewSchema) and a stored handoff file's state
// (taskHandoffViewSchema), named for the Web.
export type DecisionWhereV1 = z.infer<typeof decisionWhereSchema>;
export type DecisionImportanceV1 = z.infer<typeof decisionImportanceSchema>;
export type DecisionFlagV1 = NonNullable<GroupDecisionsViewV1["tasks"][number]["runs"][number]["decisions"][number]["flag"]>;
export type RunSkillLockV1 = NonNullable<RunViewV1["skills"]>["lock"][number];
export type HandoffFileStateV1 = z.infer<typeof handoffFileStateSchema>;
// #644 R8-3 (corrections and debug): the correction-debug-open / correction-close payloads (no default, no transform)
// and the group summary's debug record parts (groupSummarySchema), named for the Web.
export type CorrectionDebugOpenPayloadV1 = z.infer<typeof correctionDebugOpenPayloadSchema>;
export type CorrectionClosePayloadV1 = z.infer<typeof correctionClosePayloadSchema>;
export type DebugInputPieceV1 = NonNullable<NonNullable<GroupSummaryV1["debug"]>["missing"]>[number];
export type DebugClosingV1 = NonNullable<NonNullable<GroupSummaryV1["debug"]>["closing"]>;
