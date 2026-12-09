import { budgetAmountSchema, type BudgetAmount } from "./tokenPolicy.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { dimensions, zero } from "./commands.js";
import { ControlError } from "./errors.js";
import { buildEstimatePrompt, estimateTaskIds } from "./estimatePrompt.js";
import { estimatorCompatibility, estimatorSettings } from "./estimatorCompatibility.js";
import { intersectCapabilities, sameProfileHash, type FrozenProfile, type ObservedProfile } from "./profiles.js";
import { amountSchema } from "./schema.js";
import type { ControlStore } from "./store.js";
import { readCanonicalRecord, writeCanonicalRecord } from "./snapshot.js";
import type { Amount } from "./types.js";
import type { AgentResolution } from "./agentSelection.js";
import { budgetEstimateRequestSchema, budgetEstimateSchema, controlPlanSchema, estimateExecutionContractSchema,
  type AmountProvenanceV1, type BudgetEstimateRequestV1, type BudgetEstimateV1, type EstimateExecutionContractV1 } from "./webProtocol.js";

import { GOAL_REVIEW, TASK_HANDOFF, TASK_WORK } from "./defaultAmounts.js";
export { GOAL_REVIEW, TASK_HANDOFF, TASK_WORK };
/**
 * Tester round 2 spec §5.2.2 (ruling H2): the estimate grant's cap -- 1,000,000 tokens / 30 minutes. It is no longer the
 * preflight's input bound (the model's context window is); an estimate's own grant is `estimateGrantFor`.
 */
export const ESTIMATE_GRANT: Amount = Object.freeze({ tokens: 1_000_000, activeMs: 1_800_000, attempts: 1, sessions: 1 });
/**
 * Spec §5.2.2: an estimate's grant. Tokens: the cap, the group's remaining tokens in a limited group, and the binding
 * spend cap's headroom -- that last term only when it covers the request (controller, round 2 N4), so the estimate runs
 * now instead of waiting; a smaller headroom is left out and the claim gate holds the estimate as before. The other
 * dimensions are the cap's in every group. A breach past the grant is advice only (§5.2.5).
 */
export function estimateGrantFor(input: { limitTokens: number | null; remainingTokens: number | null; capHeadroom: number | null; requiredRequestTokens: number }): Amount {
  let tokens = ESTIMATE_GRANT.tokens;
  if (input.limitTokens !== null && input.remainingTokens !== null) tokens = Math.min(tokens, Math.max(input.remainingTokens, 0));
  if (input.capHeadroom !== null && input.capHeadroom >= input.requiredRequestTokens) tokens = Math.min(tokens, input.capHeadroom);
  return { ...ESTIMATE_GRANT, tokens };
}
export const safeNumber = (value: bigint): number => {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ControlError("numeric-overflow");
  return Number(value);
};
export function sumAmounts(values: readonly Amount[]): Amount {
  for (const value of values) amountSchema.parse(value);
  const result = zero();
  for (const d of dimensions) result[d] = safeNumber(values.reduce((sum, v) => sum + BigInt(v[d]), 0n));
  return result;
}
export function residual(limit: Amount, used: Amount, committed: Amount): Amount;
export function residual(limit: BudgetAmount, used: Amount, committed: Amount): BudgetAmount;
export function residual(limit: BudgetAmount, used: Amount, committed: Amount): BudgetAmount {
  budgetAmountSchema.parse(limit);[used, committed].forEach(value => amountSchema.parse(value));
  const result:BudgetAmount = zero();
  for (const d of dimensions) {
    if(d==="tokens"&&limit.tokens===null){result.tokens=null;continue;}
    const value = BigInt(limit[d]!) - BigInt(used[d]) - BigInt(committed[d]);
    if (value < 0n) throw new ControlError("group-budget-unavailable");
    result[d] = safeNumber(value);
  }
  return result;
}
export function provenance(kind: "complex-1m-default" | "system"): AmountProvenanceV1 {
  return Object.fromEntries(dimensions.map(d => [d, { provenance: kind, estimateId: null }])) as AmountProvenanceV1;
}
export interface DefaultLedger { base: Amount; reserve: Amount; limit: Amount }
export function complex1mDefaults(taskCount: number): DefaultLedger {
  if (!Number.isSafeInteger(taskCount) || taskCount < 0) throw new ControlError("numeric-overflow");
  const base = zero(), reserve = zero(), limit = zero();
  for (const d of dimensions) {
    const total = BigInt(taskCount) * (BigInt(TASK_WORK[d]) + BigInt(TASK_HANDOFF[d])) + BigInt(GOAL_REVIEW[d]) + BigInt(ESTIMATE_GRANT[d]);
    // #311: a new group can accept one estimated handoff per task without spending its ordinary 20% buffer.
    const extra = (total * 20n + 99n) / 100n + (d === "attempts" || d === "sessions" ? BigInt(taskCount) : 0n);
    base[d] = safeNumber(total); reserve[d] = safeNumber(extra); limit[d] = safeNumber(total + extra);
  }
  return { base, reserve, limit };
}
/**
 * OMP single call (spec 2026-10-14 §4): the output bound a single call is sized and sent with -- the preflight's cap, or the
 * agent's own catalog cap when that is larger (omp cannot lower its cap per call; ccloop refuses at spawn if it rose).
 */
export function singleCallOutputBound(preflightMaxOutputTokens: number, resolution: Pick<AgentResolution, "singleCallOutputCap"> | null): number {
  return Math.max(preflightMaxOutputTokens, resolution?.singleCallOutputCap ?? 0);
}
export interface EstimateInput {
  planHash: string; planCanonicalJson: string; profile: FrozenProfile;
  /**
   * W6 (loop plans spec §5.1): the plan with every task's effective contract, which the request carries for the model to
   * read; absent, the archive itself. planHash stays the archive's: it is the plan's identity the answer must echo.
   */
  effectivePlanCanonicalJson?: string;
  observation: Pick<ObservedProfile, "profile" | "observed" | "probeFailureCode" | "resolution">;
  mode: "strict" | "soft";
  exactTokenCount?: (profile: FrozenProfile, promptBytes: Buffer) => number;
}
export interface FrozenEstimateRequest {
  state: "queued" | "blocked-capability" | "input-too-large"; reasonCode: string | null;
  compatibilityReasonCodes?: string[];
  requestHash: string | null; request: BudgetEstimateRequestV1 | null;
  contract: EstimateExecutionContractV1 | null; contractHash: string | null;
  inputTokens: number | null; requiredRequestTokens: number | null;
}
export function buildBudgetEstimateRequest(input: EstimateInput): FrozenEstimateRequest {
  const { profile, observation } = input;
  if (!sameProfileHash(observation.profile.profileHash, profile.profileHash, profile.aliases)) throw new ControlError("profile-changed");
  const plan = controlPlanSchema.parse(JSON.parse(input.planCanonicalJson));
  if (canonicalBytes(plan).toString("utf8") !== input.planCanonicalJson || sha256Canonical(plan) !== input.planHash) throw new ControlError("recovery-blocked");
  const observed = intersectCapabilities(profile.snapshot.profile.capabilities, observation.observed);
  // #381 (session 3ba26002): read at launch -- Orca's newest instruction, the profile's bounds or Orca's defaults -- and
  // frozen in this request and its contract below; settle, repair and retry read the contract, never the profile.
  const preflight = estimatorSettings(profile);
  const blocked: FrozenEstimateRequest = { state: "blocked-capability", reasonCode: "estimate-blocked-capability", requestHash: null, request: null, contract: null, contractHash: null, inputTokens: null, requiredRequestTokens: null };
  // Active time, attempts and sessions are bounded by the accounted claim path.
  // Single-call estimate spec §4.4: the estimate runs as one ccloop single call, so ccloop must answer v1 for this
  // selection (a failed probe has no resolution). #381: the instruction is always the newest Orca holds (spec §4.2 correction).
  const compatibility = estimatorCompatibility(observation, input.mode);
  if (!compatibility.compatible || !preflight || observed.contextWindowTokens === null) return {
    ...blocked, ...(compatibility.reasonCodes.length === 0 ? {} : { compatibilityReasonCodes: compatibility.reasonCodes }),
  };
  const request = budgetEstimateRequestSchema.parse({ schema: "budget-estimate-request-v1", planHash: input.planHash,
    planSnapshotCanonicalJson: input.effectivePlanCanonicalJson ?? input.planCanonicalJson, estimatorProfile: { profileId: profile.snapshot.profile.profileId, profileHash: profile.profileHash },
    estimatorCapabilities: { contextWindowTokens: observed.contextWindowTokens, usageObservation: observed.usageObservation, budgetEnforcement: observed.budgetEnforcement, contextObservation: observed.contextObservation },
    responseSchemaVersion: preflight.schemaVersion, instructionVersion: preflight.instructionVersion });
  const requestHash = sha256Canonical(request);
  // Spec §4.2 (review I2): both branches count the whole prompt ccloop hands the model -- instruction, blank line and
  // request bytes -- not the request alone.
  const promptBytes = Buffer.from(buildEstimatePrompt(preflight.instructionVersion, canonicalBytes(request).toString("utf8"), { taskIds: estimateTaskIds(request) }), "utf8");
  let serialized: bigint;
  if (preflight.tokenizer.kind === "exact") {
    if (!input.exactTokenCount) return { ...blocked, request, requestHash };
    const count = input.exactTokenCount(profile, promptBytes);
    if (!Number.isSafeInteger(count) || count < 0) throw new ControlError("numeric-overflow");
    serialized = BigInt(count);
  } else {
    const { numerator, denominator } = preflight.tokenizer;
    serialized = (BigInt(promptBytes.length) * BigInt(numerator) + BigInt(denominator) - 1n) / BigInt(denominator);
  }
  const inputTokens = safeNumber(serialized + BigInt(preflight.framingTokenOverhead));
  const bound = singleCallOutputBound(preflight.maxOutputTokens, observation.resolution);
  const requiredRequestTokens = safeNumber(BigInt(inputTokens) + BigInt(bound));
  const contract = estimateExecutionContractSchema.parse({ schema: "orca-estimate-execution-contract-v1", requestHash, grant: ESTIMATE_GRANT,
    profile: request.estimatorProfile, estimatorCapabilities: request.estimatorCapabilities, instructionVersion: preflight.instructionVersion,
    responseSchemaVersion: preflight.schemaVersion, tokenizer: preflight.tokenizer, framingTokenOverhead: preflight.framingTokenOverhead, maxOutputTokens: bound });
  // Tester round 2 spec §5.2.1: the input bound is the selected model's context window, and nothing else.
  const tooLarge = requiredRequestTokens > observed.contextWindowTokens;
  return { state: tooLarge ? "input-too-large" : "queued", reasonCode: tooLarge ? "estimate-input-too-large" : null,
    request, requestHash, contract, contractHash: sha256Canonical(contract), inputTokens, requiredRequestTokens };
}
/**
 * Spec §5.2.3: the grant an estimate is queued with is decided where it is reserved (the group's remaining tokens and the
 * cap headroom, read in that transaction); this re-freezes the prepared contract with it.
 */
export function withEstimateGrant(prepared: FrozenEstimateRequest, grant: Amount): FrozenEstimateRequest {
  if (prepared.contract === null) return prepared;
  const contract = estimateExecutionContractSchema.parse({ ...prepared.contract, grant });
  return { ...prepared, contract, contractHash: sha256Canonical(contract) };
}
export function estimateCapabilityDegraded(request: BudgetEstimateRequestV1, observation: Pick<ObservedProfile, "profile" | "observed" | "probeFailureCode" | "resolution">, mode: "strict" | "soft" = "strict"): boolean {
  return estimateCapabilityDegradationReasons(request, observation, mode).length > 0;
}

/** Local reasons for a selected estimator that no longer satisfies its queued request. */
export function estimateCapabilityDegradationReasons(request: BudgetEstimateRequestV1, observation: Pick<ObservedProfile, "profile" | "observed" | "probeFailureCode" | "resolution">, mode: "strict" | "soft" = "strict"): string[] {
  if (!sameProfileHash(request.estimatorProfile.profileHash, observation.profile.profileHash, observation.profile.aliases)) throw new ControlError("profile-changed");
  const current = intersectCapabilities(observation.profile.snapshot.profile.capabilities, observation.observed), frozen = request.estimatorCapabilities;
  const order = ["unavailable", "phase-end", "realtime"], budgetOrder = ["unavailable", "soft", "bounded"];
  const reasons: string[] = [...estimatorCompatibility(observation, mode).reasonCodes];
  if (current.contextWindowTokens !== null && current.contextWindowTokens < frozen.contextWindowTokens) reasons.push("context-window-degraded");
  if (order.indexOf(current.usageObservation) < order.indexOf(frozen.usageObservation)) reasons.push("usage-observation-degraded");
  // #644 round eight (spec 2026-12-09 §4 finding 7, §5 item 3): an estimate is one single call, which never observes
  // context; ccloop's contextObservation describes its loop phases. It stays recorded in the request but is never a reason
  // here, so a repin that moves it (either way) does not degrade a queued estimate.
  if (budgetOrder.indexOf(current.budgetEnforcement) < budgetOrder.indexOf(frozen.budgetEnforcement)) reasons.push("budget-enforcement-degraded");
  return [...new Set(reasons)];
}
export type EstimateOutputClass =
  | { ok: true; output: BudgetEstimateV1 }
  | { ok: false; reasonCode: "estimate-call-failed" | "estimate-output-invalid" | "estimate-output-plan-mismatch" };
/** Single-call estimate spec §6.4: why an estimate failed, by its own code (it used to borrow plan-version-conflict). */
export function classifyEstimateOutput(value: unknown, planHash: string, taskIds: string[]): EstimateOutputClass {
  if (value === null) return { ok: false, reasonCode: "estimate-call-failed" };
  const parsed = budgetEstimateSchema.safeParse(value);
  if (!parsed.success) return { ok: false, reasonCode: "estimate-output-invalid" };
  if (parsed.data.planHash !== planHash || parsed.data.tasks.map(task => task.taskId).join("\0") !== taskIds.join("\0")) {
    return { ok: false, reasonCode: "estimate-output-plan-mismatch" };
  }
  return { ok: true, output: parsed.data };
}

/** The contract an estimate was queued under (persistEstimateArtifacts wrote it); its instruction version and output cap drive the call. */
export function readEstimateContract(store: ControlStore, groupId: string, estimateId: string): EstimateExecutionContractV1 {
  const row = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='estimate-contract'").get(`estimate-contract:${groupId}:${estimateId}`);
  if (!row) throw new ControlError("recovery-blocked", `estimate-contract-missing:${estimateId}`);
  const { contractHash } = JSON.parse(String(row.body)) as { contractHash: string };
  return estimateExecutionContractSchema.parse(JSON.parse(readCanonicalRecord(store, contractHash)));
}

export function persistEstimateArtifacts(store: ControlStore, groupId: string, estimateId: string, prepared: FrozenEstimateRequest): void {
  if (prepared.request && prepared.requestHash) writeCanonicalRecord(store, groupId, prepared.requestHash, canonicalBytes(prepared.request).toString("utf8"));
  if (prepared.contract && prepared.contractHash) {
    writeCanonicalRecord(store, groupId, prepared.contractHash, canonicalBytes(prepared.contract).toString("utf8"));
    store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'estimate-contract',?,1)").run(`estimate-contract:${groupId}:${estimateId}`, canonicalBytes({ groupId, estimateId, requestHash: prepared.requestHash, contractHash: prepared.contractHash }).toString("utf8"));
  }
}
