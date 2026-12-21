/**
 * Task 9: the budget editor.
 *
 * It renders the proposal the server already computed, takes the person's typed
 * numbers as drafts, and hands one command back per action. It never derives a
 * reserve, a deficit, an "is there budget" answer or a snapshot hash: those are
 * the ledger's, and the panel shows them read-only. A field whose value came
 * from the model or a complex-1m default says so next to the box, because the
 * person is about to type over it.
 */
import { ConfirmFullSuiteNote, ConfirmKnownRedNote } from "./GroupFullSuiteWarning.js";
import { useContext, useEffect, useState } from "react";
import { useRegionDraft } from "./regionDraft.js";
import type { JSX } from "react";
import { AccountContext, mayHumanOnly } from "./AuthGate.js";
import { GroupIntegrationConfirm } from "./IntegrationScheme.js";
import { useTranslation } from "react-i18next";
import type { ControlAction } from "./controlApi.js";
import i18n, { enumText, refusalText } from "./i18n.js";
import { TokenInput, parseTokens, shortTokens } from "./TokenInput.js";
import { phaseEndRuns } from "./runFacts.js";
import { clockText } from "./usageNotes.js";
import {
  DIMENSIONS, MIN_APPLIED_WORK_ATTEMPTS, adviceOf as sharedAdviceOf, appliedWorkAttempts, budgetFieldKey, estimateIsAdvisory, loopOwned, suggestedLoopActions as sharedSuggestedLoopActions,
  suggestedOperations as sharedSuggestedOperations, suggestionActions as sharedSuggestionActions, targetOf,
} from "../../src/shared/budgetSuggestions.js";
import { Select } from "./ui/Select.js";
import { GroupForecast } from "./GroupForecast.js";
import { localDateTime } from "./ui/localTime.js";
import type {
  BudgetAmount,
  AmountDimensionV1,
  BudgetEstimateV1,
  ControlConfigV1,
  FieldProvenanceV1,
  GroupViewV1,
  ProfileBindingV1,
  ProposalOperationV1,
  ProposalTargetV1,
} from "./controlTypes.js";

// Issue #156 (session 3cfc2e73): the suggestion transform moved to a module the CLI shares; re-exported under the same names.
export { DIMENSIONS, budgetFieldKey, loopOwned };

export function groupLimitKey(groupId: string, dimension: AmountDimensionV1): string {
  return `${groupId}:group-limit:${dimension}`;
}

export const CONTEXT_POLICY_KEY = (groupId: string): string => `${groupId}:context-policy`;

export function provenanceText(provenance: FieldProvenanceV1): string {
  if (provenance.provenance === "model" && provenance.estimateId) return i18n.t("budget.provenanceModel", { estimateId: provenance.estimateId });
  return enumText("fieldProvenance", provenance.provenance);
}

function valueFor(drafts: Record<string, string>, key: string, serverValue: number|null): string {
  const draft = drafts[key];
  return draft === undefined ? serverValue===null?"":String(serverValue) : draft;
}

/** Draft text a token field holds while what is typed is not an amount; it holds Save, Set limit and Confirm. */
const BAD_DRAFT = "invalid";
/** A blank handoff field (kept as a one-space draft, since an empty draft means "no draft"): the context policy stays unset. */
const BLANK_DRAFT = " ";
const hasBadDraft = (drafts: Record<string, string>): boolean => Object.values(drafts).includes(BAD_DRAFT);

/** The number a token field shows: the draft (kept as digits by TokenInput) or the server's value. */
function tokenValueFor(drafts: Record<string, string>, key: string, serverValue: number|null): number | null {
  return parseTokens(valueFor(drafts, key, serverValue));
}

/** Tester follow-up G spec §10.3: the draft key of a task's "Hard cap" switch ("1" when on). */
export const hardCapKey = (groupId: string, taskId: string): string => `budget-hard:${groupId}:${taskId}`;

/** The edits actually typed: a draft that reads as a different safe integer from the server's value. */
export function editedOperations(view: GroupViewV1, drafts: Record<string, string>): ProposalOperationV1[] {
  const groupId = view.summary.groupId;
  const operations: ProposalOperationV1[] = [];
  for (const allocation of view.allocations) {
    if (allocation.ownerKind !== "task" && allocation.ownerKind !== "goal-review") continue;
    for (const dimension of DIMENSIONS) {
      const target = targetOf(view, allocation.ownerId, allocation.bucket, dimension);
      if (target === null) continue;
      const draft = drafts[budgetFieldKey(groupId, target)];
      if(draft===BLANK_DRAFT&&target.scope==="task"&&target.allocation==="work"&&dimension==="tokens"){if(allocation.amount.tokens!==null)operations.push({target,value:null,provenance:"human"});continue;}
      if (draft === undefined || draft.trim() === "") continue;
      const value = Number(draft);
      if (!Number.isSafeInteger(value) || value < 0 || value === allocation.amount[dimension]) continue;
      // Tester follow-up G spec §10.3: in an expectation-model group a task's work tokens are an expectation unless its Hard cap is on.
      const hard = view.expectationModel === true && target.scope === "task" && target.allocation === "work" && dimension === "tokens" && drafts[hardCapKey(groupId, target.taskId)] === "1";
      operations.push({ target, value, provenance: "human", ...(hard ? { hard: true } : {}) });
    }
  }
  return operations;
}

/** Single-call estimate spec §7: what one "apply" control covers. */
export type SuggestionScope =
  | { kind: "field"; target: ProposalTargetV1 }
  | { kind: "row"; ownerKind: "task" | "goal-review"; ownerId: string; bucket: "work" | "handoff" | "review" }
  | { kind: "all" };

/** The newest ready estimate for this plan while the proposal is editable, or null (shared: budgetSuggestions.ts). */
export const adviceOf = (view: GroupViewV1): { estimateId: string; output: BudgetEstimateV1; stale: boolean } | null => sharedAdviceOf(view);
/** The proposal-edit operations one suggestion control sends (shared: budgetSuggestions.ts). */
// DEPRECATED 2b shim (controlTypes.ts): a `model` operation is refused by the server's schema since the estimate retired.
export const suggestedOperations = (view: GroupViewV1, scope: SuggestionScope): ProposalOperationV1[] => sharedSuggestedOperations(view, scope) as unknown as ProposalOperationV1[];
/** The set-task-loop commands a loop task's work suggestion sends (shared: budgetSuggestions.ts). */
export const suggestedLoopActions = (view: GroupViewV1, scope: SuggestionScope): ControlAction[] => sharedSuggestedLoopActions(view, scope) as ControlAction[];
/** Every command one suggestion control sends, in order (shared: budgetSuggestions.ts). */
export const suggestionActions = (view: GroupViewV1, scope: SuggestionScope): ControlAction[] => sharedSuggestionActions(view, scope) as ControlAction[];

function limitAmount(view: GroupViewV1, drafts: Record<string, string>): BudgetAmount {
  const groupId = view.summary.groupId;
  const limit = { ...view.ledger.groupLimit };
  for (const dimension of DIMENSIONS) {
    const draft = drafts[groupLimitKey(groupId, dimension)];
    if(dimension==="tokens"&&draft===BLANK_DRAFT){limit.tokens=null;continue;}
    if (draft === undefined || draft.trim() === "") continue;
    const value = Number(draft);
    if (Number.isSafeInteger(value) && value >= 0) limit[dimension] = value;
  }
  return limit;
}

/** The person's own choices on a page with no control-config defaults (BudgetEditor's manual mode and profile selects). */
export type ManualConfirmChoice = { mode: "" | "strict" | "soft"; profiles: Record<"worker" | "handoff" | "goalReview", string> };
/** Tester round 2 §7.4: why Confirm is disabled, in this order (the four conditions of §7.1). */
/** Spec §21 (review I1): "deficit" -- a limited group over its limit; the server refuses confirm until the limit is raised. */
export type ConfirmBlocker = "profiles" | "selections" | "owner" | "draft" | "deficit";

function confirmModeOf(view: GroupViewV1, config: ControlConfigV1, manual: ManualConfirmChoice): "strict" | "soft" | null {
  return view.proposal.budgetMode ?? config.defaults?.estimateMode ?? (manual.mode || null);
}
function confirmProfileOf(view: GroupViewV1, config: ControlConfigV1, manual: ManualConfirmChoice, kind: "estimator" | "worker" | "handoff" | "goalReview"): ProfileBindingV1 | null {
  if (view.proposal.profiles !== null) return view.proposal.profiles[kind];
  const defaults = config.defaults;
  if (defaults !== null) return { profileId: defaults.estimatorProfileId, profileHash: defaults.estimatorProfileHash };
  if (kind === "estimator") return null;
  const workKind = kind === "worker" ? "task" : kind === "goalReview" ? "goal-review" : "handoff";
  const profile = config.profiles.find((candidate) => candidate.profileId === manual.profiles[kind] && candidate.allowedWorkKinds.includes(workKind));
  return profile ? { profileId: profile.profileId, profileHash: profile.profileHash } : null;
}

/**
 * Tester round 2 §7.4 item 1: the one function that decides both the checklist above the confirm buttons and whether they
 * are disabled. `mayLimit`: the reader may send human-only fields (an owner); `manual`: the person's own mode and profiles.
 */
export function confirmBlockers(view: GroupViewV1, config: ControlConfigV1, selectionsHash: string | null | undefined, mayLimit: boolean,
  drafts: Record<string, string>, manual: ManualConfirmChoice): ConfirmBlocker[] {
  const blockers: ConfirmBlocker[] = [];
  if (confirmModeOf(view, config, manual) === null || (["worker", "handoff", "goalReview"] as const).some((kind) => confirmProfileOf(view, config, manual, kind) === null)) blockers.push("profiles");
  if (selectionsHash == null) blockers.push("selections");
  // Integration spec §3.2, ruling R2: confirming a group Orca merges or pushes is an owner's approval of its scheme.
  if (view.integration !== undefined && !mayLimit) blockers.push("owner");
  if (hasBadDraft(drafts)) blockers.push("draft");
  if (view.ledger.groupLimit.tokens !== null && DIMENSIONS.some((dimension) => view.ledger.budgetDeficit[dimension] > 0)) blockers.push("deficit");
  return blockers;
}

/** A reason sentence placed inside another sentence: its own closing full stop dropped. */
const clause = (text: string): string => text.replace(/[.。]$/u, "");

/**
 * Tester #479: the goal-review and task handoff token allocations above a finite group limit (the server's
 * authoredAllocationTokens, fundedAllowance.ts, from the same rows); null when there is no finite limit or they fit.
 */
export function limitShortfall(view: GroupViewV1): { limitTokens: number; allocationTokens: number } | null {
  const limitTokens = view.ledger.groupLimit.tokens;
  if (limitTokens === null) return null;
  let allocationTokens = 0;
  for (const a of view.allocations) {
    if (typeof a.amount.tokens !== "number") continue;
    if (a.ownerKind === "goal-review" || (a.ownerKind === "task" && a.bucket === "handoff")) allocationTokens += a.amount.tokens;
  }
  return allocationTokens > limitTokens ? { limitTokens, allocationTokens } : null;
}

export interface BudgetEditorProps {
  view: GroupViewV1;
  config: ControlConfigV1;
  drafts: Record<string, string>;
  onDraft: (key: string, text: string) => void;
  onCommand: (action: ControlAction) => void;
  /**
   * W5 (human ruling H16: no manual step): send these in order, each at the commandRevision the previous one's success
   * returned, stopping at the first that does not succeed. Used when one control needs more than one command. Absent
   * (a render without the page around it), only the first is sent; the rest stay offered on screen.
   */
  onCommands?: (actions: ControlAction[]) => void;
  /**
   * Agent selection spec §6.4 step 3: the hash of the agent resolution on screen (the group's preview, T15).
   * Without one, confirm is not offered: a confirmation is never sent unbound to the selections the operator saw.
   */
  selectionsHash?: string | null;
  /** Integration spec §9.1: the target the group's repository suggests, for a keep group an owner switches on. */
  suggestedTarget?: string | null;
  /** Issue-fixes spec §6.3: an archived group refuses every command but the unarchive, so no action is offered (read-only). */
  archived?: boolean;
  /** Tester round 2 §7.4 item 3: a task slot resolves only through the person's own default agent (provenance operator). */
  ownAgent?: boolean;
}

export function BudgetEditor(props: BudgetEditorProps): JSX.Element {
  const { view, config, drafts, onDraft, onCommand } = props;
  const { t } = useTranslation();
  // Accounts spec §3.5: set-limit is human-only; a member sees the limit but no control the server would refuse.
  const mayLimit = mayHumanOnly(useContext(AccountContext));
  const groupId = view.summary.groupId;
  const archived = props.archived === true;
  const editable = view.proposal.state === "editable" && !archived;
  // Drafts outlive the detail, the field's text does not: a refusal flag kept from text that is gone would hold Save and
  // Confirm with no error to show, so a fresh editor starts without them.
  useEffect(() => {
    for (const [key, text] of Object.entries(drafts)) if (text === BAD_DRAFT) onDraft(key, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const estimator = view.estimates.at(-1) ?? null;
  const advice = adviceOf(view);
  const allSuggested = suggestionActions(view, { kind: "all" });
  // Spec §7: applying a suggestion is its own command, never a draft; the server re-checks every value.
  // Ruling 26 (Orca ledger 2026-09-27-single-call-estimate §3.21; session c85d2c4e, 2026-09-28): an unsaved draft of a
  // field being applied was left in place and kept masking the applied value, so applying drops those fields' drafts --
  // choosing the model's number replaces what was typed there. Drafts of other fields stay.
  const applySuggestions = (actions: ControlAction[]): void => {
    if (actions.length === 0) return;
    for (const action of actions) {
      if (action.verb !== "proposal-edit") continue;
      for (const operation of action.payload.operations) {
        const key = budgetFieldKey(groupId, operation.target);
        if (drafts[key] !== undefined) onDraft(key, "");
      }
    }
    if (actions.length > 1 && props.onCommands !== undefined) props.onCommands(actions);
    else onCommand(actions[0]!);
  };
  const firstProfile = config.profiles[0];
  const observedEnforcement = view.proposal.profiles === null
    ? firstProfile === undefined ? t("common.unknown") : enumText("budgetEnforcement", firstProfile.observed.budgetEnforcement)
    : t("budget.frozenAtConfirmation");
  // Backlog #11(b) (Orca handoff §9.1): handoffControl "durable" and a handoffExecution are what dispatch requires of a
  // task or handoff profile (webDispatch.ts probeBlocksDispatch, budget.ts assertCapabilities); a group bound to one
  // that lacks them is refused as claim-capability-unavailable and nothing more, so the two values are named here.
  const handoffBlocked = config.profiles.filter((profile) =>
    (profile.allowedWorkKinds.includes("task") || profile.allowedWorkKinds.includes("handoff"))
    && (profile.observed.handoffControl !== "durable" || profile.observed.handoffExecution === null));
  const defaults = config.defaults;
  // Ruling R1 (#219): the manual confirm choices outlive a region switch (regionDraft.ts).
  const [manualMode, setManualMode] = useRegionDraft<"" | "strict" | "soft">(`budget-manual-mode:${view.summary.groupId}`, () => "");
  const [manualProfiles, setManualProfiles] = useRegionDraft<Record<"worker" | "handoff" | "goalReview", string>>(`budget-manual-profiles:${view.summary.groupId}`, () => ({ worker: "", handoff: "", goalReview: "" }));
  const manual: ManualConfirmChoice = { mode: manualMode, profiles: manualProfiles };
  const mode = confirmModeOf(view, config, manual);
  const confirmProfile = (kind: "estimator" | "worker" | "handoff" | "goalReview"): ProfileBindingV1 | null => confirmProfileOf(view, config, manual, kind);
  const shownSelectionsHash = props.selectionsHash ?? null;
  const blockers = confirmBlockers(view, config, shownSelectionsHash, mayLimit, drafts, manual);
  // Tester round 2 §7.3, §7.4 item 3: an unlimited-token group Orca may confirm on its own (absent autoConfirm: never).
  const unlimitedGroup = view.ledger.groupLimit.tokens === null;
  const autoEligible = unlimitedGroup && view.autoConfirm?.eligible === true;
  const refusedCode = view.autoConfirm?.refusedCode ?? null;
  // Budget defaults spec 2026-11-11 §7 items 1, 4: in an unlimited group an estimate's task-work tokens are offered as no
  // ceiling (the shared transform sends none); the task's work tokens cell names the expectation instead.
  const expectedCell = (allocation: { ownerKind: string; ownerId: string; bucket: string }, dimension: string): JSX.Element | null => {
    const model = view.expectationModel === true;
    if ((!unlimitedGroup && !model) || dimension !== "tokens" || allocation.ownerKind !== "task" || allocation.bucket !== "work") return null;
    const item = view.workItems.find((entry) => entry.taskId === allocation.ownerId);
    const expected = item?.expected;
    const hardCap = item?.budgetState?.hardCapTokens ?? null;
    const key = hardCapKey(groupId, allocation.ownerId);
    return <>
      {expected !== undefined && <small className="block num" data-testid={`budget-expected-${allocation.ownerId}`}>{t(model ? "budget.expectedModel" : "budget.expected", { value: shortTokens(expected.tokens) })}</small>}
      {model && hardCap !== null && <small className="block num" data-testid={`budget-hard-cap-${allocation.ownerId}`}>{t("budget.hardCapValue", { value: shortTokens(hardCap) })}</small>}
      {/* Tester follow-up G spec §10.3: the separate switch that makes the typed amount a cap (default off). */}
      {model && editable && <label className="block"><input type="checkbox" data-testid={`budget-hard-${allocation.ownerId}`} checked={drafts[key] === "1"} onChange={(event) => onDraft(key, event.target.checked ? "1" : "")} /> {t("budget.hardCap")}</label>}
    </>;
  };
  const toLimit = (): void => { document.getElementById(`group-limit-${groupId}`)?.querySelector<HTMLInputElement>("input")?.focus(); };
  // The checklist's lines; the list is rendered only when it has one (an empty <ul> names nothing).
  const checklist = [
    ...blockers.map((blocker) => (
      <li key={blocker} data-blocker={blocker}>
        {t(`budget.blocker.${blocker}` as const)}
        {blocker === "selections" && <> <a href="#settings/agents">{t("nav.settings")} › {t("settings.category.agents")}</a></>}
        {blocker === "deficit" && <> <button type="button" onClick={toLimit}>{t("budget.blocker.toLimit")}</button></>}
      </li>
    )),
    ...(autoEligible && view.estimates.some((estimate) => estimate.state === "running" || estimate.state === "start-unknown") ? [<li key="estimate" data-testid="auto-estimate">{t("budget.blocker.estimate")}</li>] : []),
    ...(autoEligible && props.ownAgent === true ? [<li key="own-agent" data-testid="auto-own-agent">{t("budget.blocker.ownAgent")}</li>] : []),
    ...(autoEligible && refusedCode !== null ? [<li key="refused" data-testid="auto-refused">{t("budget.autoConfirm.refused", { reason: clause(refusalText({ code: refusedCode, message: refusedCode, status: null })) })}</li>] : []),
  ];

  const submitEdit = (): void => {
    const operations = editedOperations(view, drafts);
    if (operations.length === 0) return;
    onCommand({
      verb: "proposal-edit",
      groupId,
      expectedRevision: view.summary.commandRevision,
      payload: { baseProposalVersion: view.proposal.proposalVersion, operations },
    });
  };
  const submitLimit = (): void => {
    if (hasBadDraft(drafts)) return;
    onCommand({ verb: "set-limit", groupId, expectedRevision: view.summary.commandRevision, payload: { limit: limitAmount(view, drafts) } });
  };
  // Tester #479: a finite limit below the goal-review and handoff allocations it pays first is refused on confirm unless the
  // person accepts the shortfall; said here, with the explicit choice, so Web can still confirm.
  const shortfall = limitShortfall(view);
  const [acceptShortfall, setAcceptShortfall] = useState(false);
  const shortfallHeld = editable && shortfall !== null && !acceptShortfall;
  /** Kanban spec 2026-10-20 §3.1: the default confirm also starts the group; `hold` is "Confirm only, don't run yet". */
  const submitConfirm = (hold = false): void => {
    if (blockers.length > 0 || shownSelectionsHash === null || mode === null) return;
    const contextDraft = drafts[CONTEXT_POLICY_KEY(groupId)];
    const tokens = contextDraft === undefined || contextDraft.trim() === "" ? null : Number(contextDraft);
    onCommand({
      verb: "confirm",
      groupId,
      expectedRevision: view.summary.commandRevision,
      payload: {
        planHash: view.plan.planHash,
        proposalVersion: view.proposal.proposalVersion,
        budgetMode: mode!,
        profileIds: {
          estimator: confirmProfile("estimator")?.profileId ?? null, worker: confirmProfile("worker")!.profileId,
          handoff: confirmProfile("handoff")!.profileId, goalReview: confirmProfile("goalReview")!.profileId,
        },
        profileHashes: {
          estimator: confirmProfile("estimator")?.profileHash ?? null, worker: confirmProfile("worker")!.profileHash,
          handoff: confirmProfile("handoff")!.profileHash, goalReview: confirmProfile("goalReview")!.profileHash,
        },
        contextPolicy: { handoffAtContextTokens: tokens === null || !Number.isSafeInteger(tokens) ? null : tokens },
        selectionsHash: shownSelectionsHash,
        // The hash of the scheme on screen binds the approval to it; a keep group adds no key, so its hash is unchanged.
        ...(view.integration === undefined ? {} : { integrationHash: view.integration.schemeHash }),
        ...(hold ? { hold: true as const } : {}),
        ...(shortfall !== null && acceptShortfall ? { acceptShortfall: true as const } : {}),
      },
    });
  };
  const submitEstimate = (): void => {
    if (estimator?.profile == null) return;
    onCommand({
      verb: "estimate",
      groupId,
      expectedRevision: view.summary.commandRevision,
      payload: {
        proposalVersion: view.proposal.proposalVersion,
        estimatorProfileId: estimator.profile.profileId,
        estimatorProfileHash: estimator.profile.profileHash,
        estimateMode: estimator.mode,
      },
    });
  };

  return (
    <section aria-label={t("budget.region")}>
      {/* Tester #26: the heading says what the section is; the proposal version and state are small text after it. */}
      <h3>{t("budget.title")} <small>{t("budget.heading", { version: view.proposal.proposalVersion, state: enumText("proposalState", view.proposal.state) })}</small></h3>
      <p role="status">
        {t("budget.modeLine", { mode: view.proposal.budgetMode === null ? t("budget.notChosen") : enumText("budgetMode", view.proposal.budgetMode), enforcement: observedEnforcement })}
        {view.proposal.budgetMode === "soft" ? t("budget.softNote") : ""}
      </p>
      {!unlimitedGroup && (mode === "soft" || view.proposal.budgetMode === "soft") &&
        <p role="note" data-tone="warn">{t("budget.softCeilingWarning")}</p>}
      {defaults === null && view.proposal.state === "editable" && <fieldset>
        <legend>{t("budget.executionProfiles")}</legend>
        <label>{t("budget.budgetMode")}<Select value={manualMode} onValueChange={setManualMode}
          options={[{ value: "", label: t("budget.notChosen") }, { value: "strict", label: enumText("budgetMode", "strict") }, { value: "soft", label: enumText("budgetMode", "soft") }]} /></label>
        {(["worker", "handoff", "goalReview"] as const).map((kind) => {
          const workKind = kind === "worker" ? "task" : kind === "goalReview" ? "goal-review" : "handoff";
          return <label key={kind}>{t(`budget.profile.${kind}`)}<Select value={manualProfiles[kind]} onValueChange={(value) => setManualProfiles({ ...manualProfiles, [kind]: value })}
            options={[{ value: "", label: t("budget.notChosen") },
              ...config.profiles.filter((profile) => profile.allowedWorkKinds.includes(workKind)).map((profile) => ({ value: profile.profileId, label: profile.profileId }))]} /></label>;
        })}
      </fieldset>}
      {handoffBlocked.map((profile) => (
        <p role="note" key={`handoff-capability:${profile.profileId}`}>
          {t("budget.handoffBlocked", { profileId: profile.profileId, control: enumText("handoffControl", profile.observed.handoffControl), execution: profile.observed.handoffExecution === null ? t("common.none") : enumText("handoffExecution", profile.observed.handoffExecution) })}
        </p>
      ))}
      {/* Tester #7, #11, #13: the per-task allocation table is long and wide and seldom changed, so it folds; it opens by
          itself when something in it needs the person -- an invalid value, a deficit, or an estimate's suggestions. */}
      <details className="budget-allocations" open={hasBadDraft(drafts) || view.ledger.budgetDeficit.tokens > 0 || (allSuggested.length > 0 && !archived)}>
      <summary className="my-[6px] cursor-pointer">{t("budget.allocations", { count: view.allocations.length })}</summary>
      <table className="num">
        <thead>
          <tr><th>{t("budget.th.owner")}</th><th>{t("budget.th.bucket")}</th><th>{t("budget.th.state")}</th>{DIMENSIONS.map((dimension) => <th key={dimension}>{enumText("dimension", dimension)}</th>)}{advice !== null && <th>{t("budget.th.suggestion")}</th>}</tr>
        </thead>
        <tbody>
          {view.allocations.map((allocation) => (
            <tr key={`${allocation.ownerKind}:${allocation.ownerId}:${allocation.bucket}`}>
              <td>{enumText("ownerKind", allocation.ownerKind)} {allocation.ownerId}</td>
              <td>{enumText("bucket", allocation.bucket)}</td>
              <td>{enumText("allocationState", allocation.state)}</td>
              {DIMENSIONS.map((dimension) => {
                const target = targetOf(view, allocation.ownerId, allocation.bucket, dimension);
                if (target === null) {
                  const owned = allocation.ownerKind === "task" && allocation.bucket === "work" && view.workItems.some((item) => item.taskId === allocation.ownerId && loopOwned(item));
                  const [loopAction] = owned ? suggestedLoopActions(view, { kind: "field", target: { scope: "task", taskId: allocation.ownerId, allocation: "work", dimension } }) : [];
                  const loopValue = loopAction?.verb === "set-task-loop" && dimension !== "sessions" ? loopAction.payload.work[dimension] : null;
                  return (
                    <td key={dimension}>
                      {allocation.amount[dimension]}{owned ? <small>{t("budget.changeInCard")}</small> : null}
                      {expectedCell(allocation, dimension)}
                      {loopValue !== null && !archived && (
                        <button type="button" aria-label={t("budget.useFor", { value: loopValue, owner: allocation.ownerId, bucket: enumText("bucket", allocation.bucket), dimension: enumText("dimension", dimension) })}
                          onClick={() => applySuggestions([loopAction!])}>{t("budget.use", { value: loopValue })}</button>
                      )}
                    </td>
                  );
                }
                const key = budgetFieldKey(groupId, target);
                const [fieldOperation] = suggestedOperations(view, { kind: "field", target });
                return (
                  <td key={dimension}>
                    <label>
                      <span className="sr-only">{allocation.ownerId} {enumText("bucket", allocation.bucket)} {enumText("dimension", dimension)}</span>
                      {dimension === "tokens" ? (
                        <TokenInput
                          aria-label={`${allocation.ownerId} ${enumText("bucket", allocation.bucket)} ${enumText("dimension", dimension)}`}
                          value={tokenValueFor(drafts, key, allocation.amount[dimension])}
                          readOnly={!editable}
                          allowEmpty={allocation.ownerKind==="task"&&allocation.bucket==="work"}
                          onClear={()=>onDraft(key,BLANK_DRAFT)}
                          emptyLabel={t("budget.unlimited")}
                          onChange={(n) => onDraft(key, String(n))}
                          onInvalid={() => onDraft(key, BAD_DRAFT)}
                        />
                      ) : (
                        <input
                          value={valueFor(drafts, key, allocation.amount[dimension])}
                          readOnly={!editable}
                          inputMode="numeric"
                          onChange={(event) => onDraft(key, event.target.value)}
                        />
                      )}
                      <small>{provenanceText(allocation.fieldProvenance[dimension])}</small>
                    </label>
                    {expectedCell(allocation, dimension)}
                    {fieldOperation !== undefined && !archived && (
                      <button type="button" aria-label={t("budget.useFor", { value: fieldOperation.value??t("budget.unlimited"), owner: allocation.ownerId, bucket: enumText("bucket", allocation.bucket), dimension: enumText("dimension", dimension) })}
                        onClick={() => applySuggestions(suggestionActions(view, { kind: "field", target }))}>{t("budget.use", { value: fieldOperation.value??t("budget.unlimited") })}</button>
                    )}
                  </td>
                );
              })}
              {advice !== null && (() => {
                const row = allocation.ownerKind === "task" || allocation.ownerKind === "goal-review"
                  ? suggestionActions(view, { kind: "row", ownerKind: allocation.ownerKind, ownerId: allocation.ownerId, bucket: allocation.bucket as "work" | "handoff" | "review" })
                  : [];
                return <td>{row.length > 0 && !archived && <button type="button" aria-label={t("budget.applyRowFor", { owner: allocation.ownerId, bucket: enumText("bucket", allocation.bucket) })} onClick={() => applySuggestions(row)}>{t("budget.applyRow")}</button>}</td>;
              })()}
            </tr>
          ))}
        </tbody>
      </table>
      </details>
      {/* Retry work top-up spec 2026-11-06 §2 "The board": a run's grant above the confirmed allocation is never unexplained. */}
      {view.workItems.filter((item) => (item.topUps?.length ?? 0) > 0).map((item) => (
        <section className="budget-top-ups" key={`top-ups:${item.taskId}`} aria-label={t("budget.topUps", { taskId: item.taskId })}>
          <p className="my-[6px]">{t("budget.topUps", { taskId: item.taskId })}</p>
          <ul>
            {item.topUps!.map((topUp, index) => (
              <li key={`${topUp.fromRunId}:${index}`} title={new Date(topUp.at).toISOString()}>
                {t("budget.topUp", {
                  amount: DIMENSIONS.filter((dimension) => topUp.amount[dimension] > 0).map((dimension) => `${enumText("dimension", dimension)} ${topUp.amount[dimension]}`).join(", "),
                  by: topUp.by, at: localDateTime(topUp.at),
                })}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {advice?.stale === true && <p role="note">{t("budget.staleEstimate")}</p>}
      {/* #381 (session 3ba26002, human ruling 2): no older-instruction note -- Orca always estimates with its newest instruction. */}
      {/* Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: the repository's reference and the group's forecast. */}
      <GroupForecast view={view} testId="budget-forecast" />
      {/* Tester #173/#224/#266 (follow-up L): this repository's median task spend and each estimate's multiple of it (the view's, before confirm). */}
      {view.estimateHistory !== undefined && (
        <div role="note" data-testid="budget-history">
          {view.estimateHistory.medianTokens === null
            ? <p className="my-[6px]">{t("budget.history.tooFew", { n: view.estimateHistory.sampleCount, minimum: view.estimateHistory.minimumSample })}</p>
            : <>
              <p className="my-[6px]">{t("budget.history.median", { median: shortTokens(view.estimateHistory.medianTokens), n: view.estimateHistory.sampleCount })}</p>
              <ul>
                {view.estimateHistory.tasks.map((task) => (
                  <li key={task.taskId} className="num">{task.estimateTokens === null
                    ? t("budget.history.unestimated", { taskId: task.taskId })
                    : t("budget.history.task", { taskId: task.taskId, estimate: shortTokens(task.estimateTokens), ratio: task.ratio ?? "—" })}</li>
                ))}
              </ul>
            </>}
        </div>
      )}
      {/* Tester follow-up F §4 (#162): a task's work attempts the estimate put below the floor is applied raised; say so. */}
      {advice !== null && !advice.stale && !archived && !estimateIsAdvisory(view) && advice.output.tasks.filter((task) => task.work.attempts < MIN_APPLIED_WORK_ATTEMPTS).map((task) => (
        <p role="note" key={`attempts-raised:${task.taskId}`} data-testid={`budget-attempts-raised-${task.taskId}`}>
          {t("budget.attemptsRaised", { taskId: task.taskId, estimated: task.work.attempts, applied: appliedWorkAttempts(task.work.attempts), min: MIN_APPLIED_WORK_ATTEMPTS })}
        </p>
      ))}
      {allSuggested.length > 0 && !archived && <button type="button" onClick={() => applySuggestions(allSuggested)}>{t("budget.applyAll")}</button>}
      {advice !== null && (
        <details>
          <summary>{t("budget.rationale", { estimateId: advice.estimateId })}</summary>
          <p>{advice.output.groupRationale}</p>
          <ul>
            {advice.output.tasks.map((task) => (
              <li key={task.taskId}>
                {t("budget.rationaleLine", { taskId: task.taskId, complexity: enumText("complexity", task.complexity), confidence: enumText("confidence", task.confidence), rationale: task.rationale })}
                <ul>{task.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
              </li>
            ))}
          </ul>
        </details>
      )}
      <fieldset id={`group-limit-${groupId}`}>
        <legend>{t("budget.groupLimit")}</legend>
        {DIMENSIONS.map((dimension) => dimension === "tokens" ? (
          <TokenInput
            key={dimension}
            label={enumText("dimension", dimension)}
            aria-label={enumText("dimension", dimension)}
            value={tokenValueFor(drafts, groupLimitKey(groupId, dimension), view.ledger.groupLimit[dimension])}
            readOnly={!mayLimit || archived}
            allowEmpty onClear={()=>onDraft(groupLimitKey(groupId,dimension),BLANK_DRAFT)} emptyLabel={t("budget.unlimited")}
            onChange={(n) => onDraft(groupLimitKey(groupId, dimension), String(n))}
            onInvalid={() => onDraft(groupLimitKey(groupId, dimension), BAD_DRAFT)}
          />
        ) : (
          <label key={dimension}>
            {enumText("dimension", dimension)}
            <input
              value={valueFor(drafts, groupLimitKey(groupId, dimension), view.ledger.groupLimit[dimension])}
              inputMode="numeric"
              readOnly={!mayLimit || archived}
              onChange={(event) => onDraft(groupLimitKey(groupId, dimension), event.target.value)}
            />
          </label>
        ))}
        {archived ? null : mayLimit ? <button type="button" onClick={submitLimit}>{t("budget.setLimit")}</button> : <p role="note">{t("budget.ownerSetsLimit")}</p>}
      </fieldset>
      <TokenInput
        label={t("budget.handoffAt")}
        aria-label={t("budget.handoffAt")}
        // Tester follow-up F §1 (#195): no threshold shows as a blank field marked "not set", not as "0".
        value={tokenValueFor(drafts, CONTEXT_POLICY_KEY(groupId), view.proposal.contextPolicy.handoffAtContextTokens)}
        emptyLabel={t("budget.handoffUnset")}
        readOnly={archived}
        onChange={(n) => onDraft(CONTEXT_POLICY_KEY(groupId), String(n))}
        onInvalid={() => onDraft(CONTEXT_POLICY_KEY(groupId), BAD_DRAFT)}
        allowEmpty
        onClear={() => onDraft(CONTEXT_POLICY_KEY(groupId), BLANK_DRAFT)}
      />
      {/* Tester follow-up F §1 (#195): the threshold is optional; said beside the field every time. #644 round eight (person's
          ruling 2026-12-09, activate): it acts under a worker profile that observes context in realtime, and the note says so. */}
      <p role="note" data-testid="context-handoff-inactive">{t("budget.contextUnavailable")}</p>
      <p className="num">
        {/* Issue #79: the ledger's token figures short, as the rest of the panel writes them (TokenInput.tsx shortTokens). */}
        {t("budget.ledger", { used: shortTokens(view.ledger.used.tokens), committed: shortTokens(view.ledger.committedRemaining.tokens), reserve: view.ledger.explicitUnallocatedReserve.tokens===null?t("budget.unlimited"):shortTokens(view.ledger.explicitUnallocatedReserve.tokens) })}
        {view.ledger.budgetDeficit.tokens > 0 ? t("budget.deficit", { deficit: shortTokens(view.ledger.budgetDeficit.tokens) }) : ""}
        {view.ledger.usageUnknown ? t("budget.usageUnknown") : ""}
        {view.ledger.unmeteredRuns > 0 ? t("budget.usageIncomplete", { count: view.ledger.unmeteredRuns }) : ""}
        {/* Tester #285: while a run whose agent reports at phase end is under way, `used` lags; said so. */}
        {((lag) => lag.count === 0 ? "" : lag.asOf === null ? t("budget.phaseEndNone") : t("budget.phaseEnd", { time: clockText(lag.asOf) }))(phaseEndRuns(view))}
      </p>
      {!archived && <button type="button" disabled={!editable || hasBadDraft(drafts) || editedOperations(view, drafts).length === 0} onClick={submitEdit}>{t("budget.save")}</button>}
      {estimator !== null && !archived && <button type="button" disabled={estimator.profile === null} onClick={submitEstimate}>{t("budget.reestimate")}</button>}
      {editable && <GroupIntegrationConfirm view={view} suggestedTarget={props.suggestedTarget ?? null} onCommand={onCommand} />}
      {!archived && editable && checklist.length > 0 && <ul aria-label={t("budget.checklist.title")} className="confirm-checklist">{checklist}</ul>}
      {!archived && editable && blockers.length === 0 && !autoEligible && <p role="status" data-testid="blocker-none">{t("budget.blocker.none")}</p>}
      {!archived && editable && unlimitedGroup && view.autoConfirm?.eligible === false && view.integration !== undefined && <p role="note" data-testid="auto-integration">{t("budget.autoConfirm.integration")}</p>}
      {/* Tester follow-up K, item 2: no full-suite command adopted, one detected -- say what acceptance runs, offer Adopt. */}
      {!archived && editable && <ConfirmFullSuiteNote repoId={view.plan.repoId} />}
      {/* Pre-existing failures spec L4 (#341): a check already known red at this group's base, named before confirming. */}
      {!archived && editable && <ConfirmKnownRedNote groupId={view.summary.groupId} changeSeq={view.changeSeq} />}
      {!archived && editable && (autoEligible
        ? <p role="note" data-testid="auto-confirm-pending">{t("budget.autoConfirm.pending")}</p>
        : <p role="note" data-testid="confirm-starts-note">{t("budget.confirmStartsNote")}</p>)}
      {/* DESIGN.md: one primary per view -- while the proposal is open, confirming it is the group's main action. */}
      {!archived && editable && shortfall !== null && <p role="alert" data-testid="limit-below-allocations">{t("budget.limitBelowAllocations", { limit: shortfall.limitTokens.toLocaleString("en-US"), allocations: shortfall.allocationTokens.toLocaleString("en-US") })}</p>}
      {!archived && editable && shortfall !== null && <label data-testid="accept-shortfall"><input type="checkbox" checked={acceptShortfall} onChange={(event) => setAcceptShortfall(event.target.checked)} /> {t("budget.acceptShortfall")}</label>}
      {!archived && <button type="button" className={editable ? "btn-primary" : undefined} disabled={blockers.length > 0 || shortfallHeld} onClick={() => submitConfirm()}>{t("budget.confirm")}</button>}
      {!archived && editable && <button type="button" disabled={blockers.length > 0 || shortfallHeld} onClick={() => submitConfirm(true)}>{t("budget.confirmHold")}</button>}
    </section>
  );
}
