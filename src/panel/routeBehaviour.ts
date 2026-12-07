// S1 batch 2a (#644): the command handlers and the route target builders, as values.
//
// `controlApi.ts` spelled a command's behaviour twice: a `target` builder inside the route array, and a `case` arm inside
// a 84-arm switch. Batch 2a moves both here, keyed by verb, so the route array and the switch become one loop over the
// operation descriptor. The bodies are copied verbatim from `controlApi.ts` at commit 58649c0e; the criterion compares
// them to `docs/research/evidence/644-route-behaviour.json`, which was frozen before the move.
//
// Why a table of functions and not a switch: the descriptor names a handler, every caller resolves the same name, and a
// verb that gains or loses an arm is one row, not two places kept in step by a test.
import type { Request } from "express";
import type { ControlStore } from "../control/store.js";
import { ControlError } from "../control/errors.js";
import { idSchema } from "../control/schema.js";
import { debugGroupIdFor, debugGroupIds } from "../control/debugGroup.js";
import { correctionDebugOpenPayloadSchema, recoveryRetryPayloadSchema } from "../control/webProtocol.js";
import type { CommandTargetV1 } from "../control/webProtocol.js";
import type { WebControlService } from "../control/webService.js";

export type RouteTarget = (params: Request["params"], payload: unknown, store: ControlStore, commandId: string) => { groupId: string; target: CommandTargetV1 };

const payloadFields = (payload: unknown): Record<string, unknown> =>
  typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
const scoped = (groupId: string) => ({ groupId, target: { kind: "group" as const, groupId } });
/** The default builder for a `:groupId` route (the old `fromParams`). */
export const FROM_PARAMS: RouteTarget = (params) => scoped(idSchema.parse(params.groupId));

// --- shared builders, one per ledger scope -----------------------------------------------------------------------------
export const SPEND_SCOPED: RouteTarget = () => ({ groupId: "@spend", target: { kind: "spend" } });
export const ORCHESTRATION_SCOPED: RouteTarget = () => ({ groupId: "@orchestration", target: { kind: "orchestration" } });
// Flow engine spec §14.2: every flow verb's ledger key.
export const FLOWS_SCOPED: RouteTarget = () => ({ groupId: "@flows", target: { kind: "flows" } });
// Scheduled flows and groups plan B2: every library verb's ledger key.
export const PLAN_LIBRARY_SCOPED: RouteTarget = () => ({ groupId: "@plan-library", target: { kind: "plan-library" } });
// Scheduled flows and groups plan B2: a schedule's own ledger key `@schedule:<id>`, its revision the row's (0 while none).
export const SCHEDULE_SCOPED: RouteTarget = (params) => {
  const scheduleId = idSchema.parse(params.scheduleId);
  return { groupId: `@schedule:${scheduleId}`, target: { kind: "schedule", scheduleId } };
};
export const REPOSITORY_SCOPED: RouteTarget = (params) => {
  const repoId = idSchema.parse(params.repoId);
  return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } };
};
/** Debug task plan Task 11: the `@corrections` scope; a path naming a correction must name the payload's. */
export const CORRECTIONS_SCOPED: RouteTarget = (params, payload) => {
  if (params.correctionId !== undefined && String(params.correctionId) !== payloadFields(payload).correctionId) {
    throw new ControlError("control-non-json-payload", "correction-id-mismatch");
  }
  return { groupId: "@corrections", target: { kind: "corrections" } };
};
/**
 * Debug task plan Task 6: the group a correction's open is booked on, read from the store (debugGroupIdFor). A command id
 * already booked on one of the correction's debug groups is that group's, so a retry replays even after the newest has
 * since stopped and a reopen would now name the next one.
 */
export const DEBUG_OPEN_SCOPED: RouteTarget = (params, payload, store, commandId) => {
  const open = correctionDebugOpenPayloadSchema.parse(payload);
  if (String(params.correctionId) !== open.correctionId) throw new ControlError("control-non-json-payload", "correction-id-mismatch");
  const booked = debugGroupIds(store, open.correctionId).find((groupId) => store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, commandId) !== undefined);
  return scoped(booked ?? debugGroupIdFor(store, open.correctionId, open.reopen === true));
};
/** The two operator-scoped verbs: the ledger key names the panel's operator id, which the route factory closes over. */
export const operatorScoped = (actorId: string): RouteTarget => () => ({ groupId: `@operator:${actorId}`, target: { kind: "operator", operatorId: actorId } });

// --- per-verb builders that are a function of the payload, the store or the operator ----------------------------------------
/**
 * `actorId` is a parameter, not a module constant: the two operator verbs close over it, and a closure over a value is
 * invisible to a source-text snapshot (measured: `String(target)` is identical for two different actor ids).
 */
export function routeTargets(actorId: string): Record<string, RouteTarget> {
  return {
    // The default for a `:groupId` route: 53 verbs use it, so it is one function, not 53 copies.
    FROM_PARAMS,
    "import-plan": (_params, payload) => scoped(idSchema.parse(payloadFields(payload).groupId)),
    "requirement-open": (_params, payload) => scoped(idSchema.parse(payloadFields(payload).groupId)),
    // Three routes write the repository scope inline in the old array; the text is identical to REPOSITORY_SCOPED, so a
    // name would be the same function. The frozen source text is compared, so the table holds its own copy with that text.
    "set-workspace-mode": (params) => { const repoId = idSchema.parse(params.repoId); return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } }; },
    "set-integration-scheme": (params) => { const repoId = idSchema.parse(params.repoId); return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } }; },
    "set-criteria-review": (params) => { const repoId = idSchema.parse(params.repoId); return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } }; },

    "set-agent-preferences": operatorScoped(actorId),
    "apply-agent-update": operatorScoped(actorId),
    "recovery-retry": (_params, payload, store) => {
      const retry = recoveryRetryPayloadSchema.parse(payload);
      if (retry.scope === "group") return scoped(retry.groupId);
      const row = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(retry.runId) as { group_id?: unknown } | undefined;
      if (!row) throw new ControlError("run-not-found");
      const groupId = idSchema.parse(String(row.group_id));
      return { groupId, target: { kind: "run", groupId, runId: retry.runId } };
    },
    "set-task-labels": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
    "add-live-note": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
    "set-task-loop": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
    "continue-task": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
    "usage-pause-decide": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
    "verify-saved-result": (params) => {
      const groupId = idSchema.parse(params.groupId);
      return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
    },
  };
}

// --- the dispatch --------------------------------------------------------------------------------------------------------
/** What a routed command carries to its handler besides the command itself. */
export interface HandlerContext { client: string; principal: string }

export type VerbHandler = (service: WebControlService, command: never, context: HandlerContext) => unknown;

/**
 * One row per verb: the `service` method the old switch called, whether the switch awaited it, and (for the one arm that
 * is not `service.x(command)`) the extra argument. 83 distinct methods over 97 verbs; the grouped arms (flow-*, plan-library-*,
 * schedule-*) collapse to their one method because the method already reads `command.verb`.
 */
/**
 * One row per verb: the `service` method the old switch called, and whether the switch awaited it. The rows are generated
 * from the frozen dispatch snapshot (97 verbs, 84 distinct methods): an awaited arm's promise was returned to
 * `withCommandContext`, an un-awaited arm's return value was discarded. `dispatchVerb` reproduces that distinction.
 */
export const VERB_HANDLERS: Readonly<Record<string, { method: string; awaited: boolean; extra?: (context: HandlerContext) => unknown }>> = {
  "abandon-run": { method: "abandonRun", awaited: false },
  "accept-attempt": { method: "acceptAttempt", awaited: true },
  "accept-no-change": { method: "acceptNoChange", awaited: true },
  "accept-test-changes": { method: "acceptTestChanges", awaited: true },
  "add-group-dependency": { method: "addGroupDependency", awaited: false },
  "add-live-note": { method: "addLiveNote", awaited: false },
  "allow-request": { method: "allowRequest", awaited: true },
  "answer-preexisting-failure": { method: "answerPreexistingFailure", awaited: false },
  "apply-agent-update": { method: "applyAgentUpdate", awaited: true, extra: (context) => ({ client: context.client, principal: context.principal }) },
  "approve-pending-decision": { method: "approvePendingDecision", awaited: true },
  "archive-group": { method: "archiveGroup", awaited: false },
  "clear-spend-cap": { method: "clearSpendCap", awaited: false },
  "close-group": { method: "closeGroup", awaited: false },
  "close-run": { method: "closeRun", awaited: false },
  "confirm": { method: "confirm", awaited: true },
  "continue-task": { method: "continueTask", awaited: true },
  "correction-close": { method: "closeCorrection", awaited: true },
  "correction-debug-open": { method: "openCorrectionDebugGroup", awaited: true },
  "correction-record": { method: "recordCorrection", awaited: true },
  "correction-withdraw": { method: "withdrawCorrection", awaited: true },
  "estimate": { method: "createEstimate", awaited: true },
  "flow-answer": { method: "flowCommand", awaited: true },
  "flow-effect": { method: "flowCommand", awaited: true },
  "flow-message": { method: "flowCommand", awaited: true },
  "flow-plan": { method: "flowCommand", awaited: true },
  "flow-plan-step": { method: "flowCommand", awaited: true },
  "flow-pool": { method: "flowCommand", awaited: true },
  "flow-rerun": { method: "flowCommand", awaited: true },
  "flow-start": { method: "flowCommand", awaited: true },
  "handoff-stop": { method: "handoffStop", awaited: true },
  "import-plan": { method: "importPlan", awaited: true },
  "integrate-now": { method: "integrateNow", awaited: true },
  "multi-dir-landing": { method: "multiDirLanding", awaited: false },
  "pause-dispatch": { method: "pauseDispatch", awaited: true },
  "plan-library-archive": { method: "planLibraryCommand", awaited: false },
  "plan-library-import": { method: "planLibraryCommand", awaited: false },
  "plan-library-save": { method: "planLibraryCommand", awaited: false },
  "proposal-edit": { method: "editProposal", awaited: false },
  "proposal-set-agent": { method: "proposalSetAgent", awaited: true },
  "ratify-flagged-decision": { method: "ratifyFlaggedDecision", awaited: false },
  "recheck-acceptance": { method: "recheckAcceptance", awaited: false },
  "recovery-retry": { method: "recoveryRetry", awaited: true },
  "reject-pending-decision": { method: "rejectPendingDecision", awaited: true },
  "remove-group-dependency": { method: "removeGroupDependency", awaited: false },
  "reopen-task": { method: "reopenTask", awaited: false },
  "requirement-amend-criterion": { method: "requirementAmendCriterion", awaited: false },
  "requirement-answer": { method: "answerRequirement", awaited: false },
  "requirement-clarify-more": { method: "requirementClarifyMore", awaited: false },
  "requirement-classify": { method: "requirementClassify", awaited: false },
  "requirement-consensus": { method: "requirementConsensus", awaited: false },
  "requirement-draft-accept": { method: "acceptRequirementDraft", awaited: true },
  "requirement-draft-edit": { method: "editRequirementDraft", awaited: true },
  "requirement-draft-feedback": { method: "requirementDraftFeedback", awaited: false },
  "requirement-open": { method: "openRequirement", awaited: true },
  "requirement-resplit": { method: "requirementResplit", awaited: false },
  "requirement-revise": { method: "requirementRevise", awaited: false },
  "requirement-set-agent": { method: "requirementSetAgent", awaited: true },
  "resolve-folder-change": { method: "resolveFolderChange", awaited: false },
  "resolve-integration-conflict": { method: "resolveIntegrationConflict", awaited: true },
  "resume-check": { method: "resumeCheck", awaited: false },
  "resume-dispatch": { method: "resumeDispatch", awaited: true },
  "resume-from-handoff": { method: "resumeFromHandoff", awaited: true },
  "retry-integration": { method: "retryIntegration", awaited: true },
  "retry-task": { method: "retryTaskOnAgent", awaited: true },
  "review-accept": { method: "reviewAccept", awaited: false },
  "review-fix": { method: "reviewFix", awaited: false },
  "review-rerun": { method: "reviewRerun", awaited: false },
  "revoke-allowance": { method: "revokeAllowance", awaited: false },
  "run-check-now": { method: "runCheckNow", awaited: false },
  "schedule-enable": { method: "scheduleCommand", awaited: false },
  "schedule-from-group": { method: "scheduleCommand", awaited: false },
  "schedule-remove": { method: "scheduleCommand", awaited: false },
  "schedule-resume": { method: "scheduleCommand", awaited: false },
  "schedule-set": { method: "scheduleCommand", awaited: false },
  "set-agent-preferences": { method: "setAgentPreferences", awaited: true },
  "set-check-locks": { method: "setCheckLocks", awaited: false },
  "set-check-settings": { method: "setCheckSettings", awaited: false },
  "set-criteria-review": { method: "setCriteriaReview", awaited: false },
  "set-flow-locks": { method: "setFlowLocks", awaited: false },
  "set-flow-settings": { method: "setFlowSettings", awaited: false },
  "set-group-integration": { method: "setGroupIntegration", awaited: true },
  "set-integration-scheme": { method: "setIntegrationScheme", awaited: true },
  "set-limit": { method: "setLimit", awaited: false },
  "set-orchestration-settings": { method: "setOrchestrationSettings", awaited: false },
  "set-scheduled-check": { method: "setScheduledCheck", awaited: false },
  "set-spend-cap": { method: "setSpendCap", awaited: false },
  "set-task-labels": { method: "setTaskLabels", awaited: false },
  "set-task-loop": { method: "setTaskLoop", awaited: true },
  "set-usage-calendar": { method: "setUsageCalendar", awaited: false },
  "set-workspace-mode": { method: "setWorkspaceMode", awaited: true },
  "settle-unknown-usage": { method: "settleUnknownUsage", awaited: true },
  "start": { method: "start", awaited: true },
  "unarchive-group": { method: "unarchiveGroup", awaited: false },
  "unclose-group": { method: "uncloseGroup", awaited: false },
  "usage-pause-decide": { method: "usagePauseDecide", awaited: false },
  "verify-saved-result": { method: "verifySavedResult", awaited: true },
  "waive-acceptance": { method: "waiveAcceptance", awaited: false },
};

/**
 * Dispatch one command to the method the old switch named, and say whether the old switch awaited it.
 *
 * The distinction is not cosmetic: the old switch ran `await service.x(command)` for 45 verbs and `service.x(command)` for
 * 52. Inside the async callback the un-awaited arms returned immediately, so the caller's `lookupCommandResult` ran before
 * that promise settled. Awaiting everything here would be a behaviour change (a slower callback, and a failed promise
 * surfacing at a different place), so the caller decides -- see `dispatchVerb`'s only call site.
 */
export function dispatchVerb(service: WebControlService, command: { verb: string }, context: HandlerContext): { awaited: boolean; value: unknown } {
  const handler = VERB_HANDLERS[(command as { verb: string }).verb];
  if (handler === undefined) throw new ControlError("route-not-found");
  const method = (service as unknown as Record<string, (c: unknown, extra?: unknown) => unknown>)[handler.method];
  if (typeof method !== "function") throw new ControlError("route-not-found");
  const value = handler.extra === undefined ? method.call(service, command) : method.call(service, command, handler.extra(context));
  return { awaited: handler.awaited, value };
}

/**
 * Apply the old switch's await policy and return: awaited arms are settled here, un-awaited arms are left to settle on
 * their own. This is the *only* place the decision is made -- the registration callback just awaits this function, so a
 * test of this function is a test of the route's settle behaviour (a mutant that awaits everything must be visible).
 */
export async function runDispatch(service: WebControlService, command: { verb: string }, context: HandlerContext): Promise<void> {
  const dispatched = dispatchVerb(service, command, context);
  if (dispatched.awaited) await dispatched.value;
}
