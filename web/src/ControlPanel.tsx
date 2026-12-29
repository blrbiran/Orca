/**
 * Task 9: the control panel's shell.
 *
 * Every number and state on this page is the server's: the panel polls the
 * summary, re-reads whichever group is open, and shows the ledger's own answer
 * to a command it is still waiting on. The one thing a browser is allowed to
 * originate is an intent -- which button was pressed and under which revision --
 * so nothing here decides whether a group may start, how much budget is free, or
 * whether an unknown run is finished.
 */
import type { GroupCardVerb } from "./controlApi.js";
import { ShortcutsHelp } from "./ShortcutsHelp.js";
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { fetchPlanLibrary, nextCommandId, type ControlAction } from "./controlApi.js";
import { ControlGroupView } from "./ControlGroupView.js";
import type { DetailRegion } from "./detailRegion.js";
import type { GroupDecisionsRead } from "./RunDecisions.js";
import { RecoveryView } from "./RecoveryView.js";
import { RefusalNotice } from "./RefusalNotice.js";
import { enumText, refusalText } from "./i18n.js";
import { GroupList, type GroupListProps } from "./GroupList.js";
import { Select } from "./ui/Select.js";
import { Dialog } from "./ui/Dialog.js";
import { Menu, MenuItem } from "./ui/Menu.js";
import { FlowStartDialog } from "./FlowBoard.js";
import { ALL_PROJECTS } from "./projectScope.js";
import type { GroupScope } from "./projectScope.js";
import type {
  AgentPreferencesViewV1, AgentSelectionPreviewV1, AgentsViewV1, ControlConfigV1, ControlSummaryV1, GroupViewV1, ModelListState,
  PlanLibraryEntryV1, RecoveryViewV1, RepositoryIntegrationV1, RepositoryWorkspaceV1, GroupSummaryV1, TerminalCountV1,
} from "./controlTypes.js";
import { initialControlState } from "./controlState.js";
import type { ControlClientState, ControlRefusal, UncertainCommand } from "./controlState.js";
import type { RecoveryTarget } from "./recoveryTarget.js";

import type { OverviewTarget } from "./overviewNavigation.js";

export interface ControlPanelProps {
  active?: boolean;
  resultsScope?: string;
  focusRequest?: number;
  importFocusRequest?: number;
  /** Tester #306: a flow started from the Tasks page's New menu; absent, the menu offers no Start a flow. */
  onFlowStarted?: (flowRunId: string) => void;
  focus?: Extract<OverviewTarget, { kind: "group" }> | null;
  roles?: readonly import("./auth.js").Role[];
  config: ControlConfigV1;
  summary: ControlSummaryV1;
  listSummary?: ControlSummaryV1;
  recovery: RecoveryViewV1;
  groups: Record<string, GroupViewV1>;
  selected: string | null;
  drafts: Record<string, string>;
  uncertain: UncertainCommand[];
  /** Spec 2026-10-08 §2.2(d): a refusal that belongs to no group and no import, on the panel's own line. */
  refusal: ControlRefusal | null;
  /** Each group's last refusal, shown at the top of that group's view. */
  groupRefusals?: Record<string, ControlRefusal>;
  /** Review-exit spec 2026-11-05 §3.4 (D4): each group's queued start, how many go first. */
  startQueued?: Record<string, number>;
  /** The last import's refusal, shown inside the import form. */
  importRefusal?: ControlRefusal | null;
  /** In-repo plan path spec 2026-10-21 (#65): present in file mode; registers a plan file of the chosen repository. */
  onRegisterPlan?: RegisterPlan;
  refetchRequired: boolean;
  /**
   * Project switcher spec D4: the chosen project's control repository. Undefined when no project is chosen (the first
   * repository, as before); null when the control plane does not hold the chosen project.
   */
  repoId?: string | null;
  onSelect: (groupId: string) => void;
  onSelectRequirement?: (groupId: string) => void;
  onSourceRequirement?: (groupId: string) => void;
  onGroupAction?: (groupId: string, verb: GroupCardVerb, repoId: string) => void;
  /** Tester #357: the list's bulk archive/close, one group at a time (GroupList onBulkAction). */
  onGroupBulk?: GroupListProps["onBulkAction"];
  onOpenDispatch?: (groupId: string) => void;
  onDraft: (key: string, text: string) => void;
  onCommand: (action: ControlAction) => void | Promise<number | null>;
  onRecoveryRefresh?: (groupId: string) => void;
  /** W5: commands one control sends in order (BudgetEditor's onCommands). */
  onCommands?: (actions: ControlAction[]) => void;
  /** Execution driver spec §3.2: the chosen project's repository workspace mode (project mode only), once read. */
  workspace?: RepositoryWorkspaceV1 | null;
  /** Project filtering spec §5: one repository's workspace, so an open group's detail uses its own, not the panel's. */
  workspaceFor?: (repoId: string) => RepositoryWorkspaceV1 | null;
  /** Integration spec §9.1: the chosen project's repository integration default (project mode only), once read. */
  integration?: RepositoryIntegrationV1 | null;
  /** A repository's integration read, for the target an open group's confirm step suggests. */
  integrationFor?: (repoId: string) => RepositoryIntegrationV1 | null;
  /** Working-tree delivery spec §4.2 item 1: the first-use question's project command (App.tsx). */
  onProjectDelivery?: import("./DeliveryChoice.js").ProjectDeliverySender;
  /** Control run decisions plan Task 11: a group's decisions as last read, and opening one in Decisions to correct it. */
  decisionsFor?: (groupId: string) => GroupDecisionsRead | null;
  onCorrectDecision?: (projectKey: string, decisionId: string, origin?: { groupId: string; taskId: string | null; runId: string }) => void;
  /** Tester round 2 §9.3: the group route, when the URL names one; the open group takes its region and task from it. */
  route?: { groupId: string; region: DetailRegion | null; taskId: string | null } | null;
  /** §9.3: a region tab or an opened / closed task, written back to the URL by a replace. */
  onRouteChange?: (groupId: string, region: DetailRegion, taskId: string | null) => void;
  /** Agent selection spec §6.8: the installation table and this operator's defaults, once read. */
  agents?: AgentsViewV1 | null;
  preferences?: AgentPreferencesViewV1 | null;
  /** The server's agent resolution per group, keyed by groupId. */
  previews?: Record<string, AgentSelectionPreviewV1>;
  /** Drop a group's agent preview and read it again (the operator's Re-read). */
  onRereadPreview?: (groupId: string) => void;
  /** The server's code for why the installation table or the preferences could not be read. */
  agentsFailure?: string | null;
  /** Ruling review R17: what the page's retry of the agent reads is doing, if anything. */
  retryNotice?: string | null;
  /** Spec 2026-10-15 §5 (R3): each installation's model list as last read, and (owner only) re-probing one. */
  models?: (installationId: string) => ModelListState | undefined;
  onRefreshModels?: (installationId: string) => void;
  /**
   * Project filtering spec §5: which groups the list shows. Undefined: every group, as before. `unresolved`: none,
   * with a note (plan decision P1); `all`: every group, each labelled with its repository.
   */
  scope?: GroupScope;
  /** Plan decision P5: a repository's name for a row or an uncertain command. */
  repoLabel?: (repoId: string) => string;
  /** Spec §6: the repositories an import may target in All projects -- the registered projects' control repositories. */
  targets?: readonly string[];
  /**
   * Spec §11 R1: the client state a recovery Retry is judged against, and the App's click-time sender and re-reader.
   * Absent (a component rendered on its own), the state is assembled from this panel's own props and the command goes
   * through onCommand.
   */
  controlState?: ControlClientState;
  /** #646e spec §3 item 2: the server's terminal counts for the list's chips. */
  terminalCounts?: readonly TerminalCountV1[];
  history?: GroupListProps["history"];
  filterControl?: GroupListProps["filterControl"];
  onRecoveryRetry?: (target: RecoveryTarget) => void;
  onRecoveryReread?: () => void;
  /** Issue-fixes spec §6.4: the clock "updated N minutes ago" is read against; the list reads it itself when absent. */
  now?: number;
}

interface ImportFormProps {
  config: ControlConfigV1;
  repoId?: string | null;
  scope?: GroupScope;
  targets?: readonly string[];
  repoLabel?: (repoId: string) => string;
  onCommand: (action: ControlAction) => void;
  /** Spec 2026-10-08 §2.2(d): the last import's refusal, with the refused plan's problems one per line. */
  refusal?: ControlRefusal | null;
  onRegisterPlan?: RegisterPlan;
  /** Ruling R1 (#219): the target and the plan path live in Task control's draft store, so they outlive leaving the section. */
  drafts: Record<string, string>;
  onDraft: (key: string, text: string) => void;
}

/** Ruling R1 (#219): the import form's draft keys -- its All-projects target, and the plan path typed for one repository. */
export const IMPORT_TARGET_DRAFT = JSON.stringify(["import-target"]);
export const importPathDraft = (repoId: string): string => JSON.stringify(["import-path", repoId]);

export type RegisterPlan = (repoId: string, path: string) => Promise<{ ok: true } | { ok: false; code: string; message: string }>;

/** In-repo plan path spec 2026-10-21 §2.5: a repository-relative path; registering it is the person trusting that file. */
function RegisterPlanForm(props: { repoId: string; onRegister: RegisterPlan; path: string; onPath: (path: string) => void }): JSX.Element {
  const { t } = useTranslation();
  const { path, onPath: setPath } = props;
  const [answer, setAnswer] = useState<{ ok: true; path: string } | { ok: false; code: string; message: string } | null>(null);
  const submit = (): void => {
    const trimmed = path.trim();
    if (trimmed === "") return;
    void props.onRegister(props.repoId, trimmed).then((result) => {
      setAnswer(result.ok ? { ok: true, path: trimmed } : result);
      if (result.ok) setPath("");
    });
  };
  return (
    <div className="register-plan">
      <label>
        {t("control.import.registerLabel")}
        <input type="text" value={path} placeholder={t("control.import.registerPlaceholder")} onChange={(e) => setPath(e.currentTarget.value)} />
      </label>
      <button type="button" disabled={path.trim() === ""} onClick={submit}>{t("control.import.registerButton")}</button>
      {answer?.ok === true && <p role="status">{t("control.import.registered", { path: answer.path })}</p>}
      {answer?.ok === false && <p role="alert">{t("control.import.registerRefused", { code: answer.code, message: answer.message })}</p>}
    </div>
  );
}

function ImportForm(props: ImportFormProps): JSX.Element {
  const { t } = useTranslation();
  const scope = props.scope;
  const all = scope?.kind === "all";
  // Spec §6: in All projects the target is this form's own choice, empty until the person makes one -- never the first.
  // App forgets it when the scope changes (App.tsx, the scope-change effect).
  const target = props.drafts[IMPORT_TARGET_DRAFT] ?? "";
  const setTarget = (next: string): void => props.onDraft(IMPORT_TARGET_DRAFT, next);
  const fixed = scope === undefined ? props.repoId : scope.kind === "project" ? scope.repoId : undefined;
  const choices = props.config.repositories.filter((entry) => (props.targets ?? []).includes(entry.repoId));
  // Spec §8 (Task 4 review M1): a target that is no longer held is unchosen -- resolved from the allowed choices only.
  const repository = all
    ? choices.find((entry) => entry.repoId === target)
    : fixed === undefined
      ? props.config.repositories[0]
      : props.config.repositories.find((entry) => entry.repoId === fixed);
  const plans = repository === undefined ? [] : props.config.plans.filter((entry) => entry.repoId === repository.repoId);
  const [planId, setPlanId] = useState<string | null>(null);
  const plan = plans.find((entry) => entry.planId === planId) ?? plans[0];
  // Scheduled flows and groups spec §13.3: the repository's library entries beside its registered plans. A failed read
  // is null -- never an empty library -- so the form does not claim there is nothing to import.
  const [library, setLibrary] = useState<PlanLibraryEntryV1[] | null>(null);
  const [libraryId, setLibraryId] = useState("");
  const repoId = repository?.repoId;
  useEffect(() => {
    setLibraryId("");
    setLibrary(null);
    if (repoId === undefined) return undefined;
    let live = true;
    void (async () => {
      try {
        const answer = await fetchPlanLibrary(repoId);
        if (!Array.isArray(answer?.entries)) throw new TypeError("plan-library-shape");
        if (live) setLibrary(answer.entries);
      } catch { if (live) setLibrary(null); }
    })();
    return () => { live = false; };
  }, [repoId]);
  const libraryEntry = library?.find((entry) => entry.entryId === libraryId) ?? null;
  const chosen = libraryEntry !== null && libraryEntry.head !== null ? libraryEntry : null;
  const librarySelect = library !== null && library.length > 0 ? (
    <label>
      {t("planLibrary.title")}
      <Select data-testid="import-library" aria-label={t("planLibrary.title")} value={libraryId}
        onValueChange={(value) => { setLibraryId(value); setPlanId(null); }}
        options={[{ value: "", label: t("planLibrary.title") },
          ...library.map((entry) => ({ value: entry.entryId, label: entry.head === null ? entry.name : `${entry.name} · ${entry.head.sha256.slice(0, 10)}` }))]} />
    </label>
  ) : null;
  const ready = libraryId !== "" ? chosen !== null : plan !== undefined;
  // Fix round 1 (ruling M1): a target seen unheld is forgotten with its plan, so a re-listing needs a new choice.
  useEffect(() => { if (all && target !== "" && repository === undefined) { setTarget(""); setPlanId(null); } }, [all, target, repository]);
  return (
    <section aria-label={t("control.import.region")}>
      <h3>{t("control.import.title")}</h3>
      {props.refusal ? <RefusalNotice refusal={props.refusal} testId="import-refusal" /> : null}
      {props.config.defaults === null && <p role="note">{t("control.import.noEstimator")}</p>}
      {scope?.kind === "unresolved" ? (
        <p role="note">{t("project.listUnavailable")}</p>
      ) : fixed === null ? (
        <p role="note">{t("control.import.notUnderControl")}</p>
      ) : all ? (
        <>
          <label>
            {t("control.import.repository")}
            <Select value={repository?.repoId ?? ""} onValueChange={(value) => { setTarget(value); setPlanId(null); }}
              options={[{ value: "", label: t("project.chooseTarget"), disabled: true },
                ...choices.map((entry) => ({ value: entry.repoId, label: props.repoLabel?.(entry.repoId) ?? entry.displayName }))]} />
          </label>
          {repository !== undefined && plan === undefined && (library === null || library.length === 0) && <p role="note">{t("control.import.noPlan")}</p>}
          {repository !== undefined && plan !== undefined && !chosen && (
            <p>
              {t("control.import.summary", {
                repository: repository.displayName,
                plan: plan.displayName,
                mode: props.config.defaults === null ? t("control.import.notConfigured") : enumText("budgetMode", props.config.defaults.estimateMode),
              })}
            </p>
          )}
          {plans.length > 1 && plan !== undefined && (
            <label>
              {t("control.import.plan")}
              <Select value={plan.planId} onValueChange={(value) => { setPlanId(value); setLibraryId(""); }}
                options={plans.map((entry) => ({ value: entry.planId, label: entry.displayName }))} />
            </label>
          )}
          {librarySelect}
          <button type="button" className="btn-primary" disabled={repository === undefined || !ready} onClick={() => {
            if (repository !== undefined) importPlan(props, repository.repoId, chosen === null ? plan?.planId : undefined,
              chosen === null ? undefined : { entryId: chosen.entryId, sha256: chosen.head!.sha256 });
          }}>
            {t("control.import.button")}
          </button>
        </>
      ) : (
        <>
          {repository !== undefined && plan !== undefined && !chosen ? (
            <p>
              {t("control.import.summary", {
                repository: repository.displayName,
                plan: plan.displayName,
                mode: props.config.defaults === null ? t("control.import.notConfigured") : enumText("budgetMode", props.config.defaults.estimateMode),
              })}
            </p>
          ) : null}
          {plans.length > 1 && plan !== undefined && (
            <label>
              {t("control.import.plan")}
              <Select value={plan.planId} onValueChange={(value) => { setPlanId(value); setLibraryId(""); }}
                options={plans.map((entry) => ({ value: entry.planId, label: entry.displayName }))} />
            </label>
          )}
          {librarySelect}
          {repository === undefined ? <p role="note">{t("control.import.noRepository")}</p>
            : plan === undefined && library === null ? <p role="note">{t("control.import.noPlan")}</p>
            : plan === undefined && library !== null && library.length === 0 ? <p role="note">{t("control.import.noPlanAnywhere")}</p> : null}
          <button type="button" className="btn-primary" disabled={repository === undefined || !ready} onClick={() => {
            if (repository !== undefined) importPlan(props, repository.repoId, chosen === null ? plan?.planId : undefined,
              chosen === null ? undefined : { entryId: chosen.entryId, sha256: chosen.head!.sha256 });
          }}>
            {t("control.import.button")}
          </button>
        </>
      )}
      {repository !== undefined && props.onRegisterPlan !== undefined && <RegisterPlanForm key={repository.repoId} repoId={repository.repoId} onRegister={props.onRegisterPlan}
        path={props.drafts[importPathDraft(repository.repoId)] ?? ""} onPath={(path) => props.onDraft(importPathDraft(repository.repoId), path)} />}
    </section>
  );
}

function importPlan(props: ImportFormProps, repoId: string, planId?: string, libraryEntry?: { entryId: string; sha256: string }): void {
  const groupId = `group-${nextCommandId()}`;
  const defaults = props.config.defaults;
  props.onCommand({
    verb: "import-plan",
    groupId,
    expectedRevision: 0,
    payload: {
      groupId,
      repoId,
      ...(libraryEntry === undefined ? {} : { libraryEntry }),
      ...(planId === undefined ? {} : { planId }),
      ...(defaults === null ? {} : { estimatorProfileId: defaults.estimatorProfileId, estimatorProfileHash: defaults.estimatorProfileHash, estimateMode: defaults.estimateMode }),
    },
  });
}

export function ControlPanel(props: ControlPanelProps): JSX.Element {
  const { t } = useTranslation();
  const [importOpen, setImportOpen] = useState(false);
  // Tester #306: the Tasks page's "New" menu -- Import a plan and Start a flow, both secondary (one primary per view).
  const [newOpen, setNewOpen] = useState(false);
  const [flowStarting, setFlowStarting] = useState(false);
  const openedRequest = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (props.importFocusRequest === undefined || props.importFocusRequest === openedRequest.current || props.active === false) return;
    openedRequest.current = props.importFocusRequest;
    setImportOpen(true);
  }, [props.importFocusRequest, props.active]);
  useEffect(() => { if (props.active === false) setImportOpen(false); }, [props.active]);
  const { config, summary, recovery, groups, selected, drafts, uncertain, refusal, refetchRequired } = props;
  const view = selected === null ? undefined : groups[selected];
  const scope = props.scope;
  // The open group's detail gets its own uncertain commands; the panel line lists every one, in every project (P4, spec §7).
  const waiting = uncertain.filter((command) => command.groupId === (selected ?? command.groupId));
  // #646e spec §3 item 4: open ∪ terminal (the summary holds both), else the summary of a canonical view; App's by-id
  // loader reads a miss (an effect, never this render).
  const groupOf = (groupId: string): GroupSummaryV1 | undefined => summary.groups.find((group) => group.groupId === groupId) ?? groups[groupId]?.summary;
  const ownerLabel = (groupId: string): string => {
    const repoId = groupOf(groupId)?.repoId;
    return repoId === undefined || props.repoLabel === undefined ? "" : ` · ${props.repoLabel(repoId)}`;
  };
  return (
    <section aria-label={t("control.title")}>
      <h2>{t("control.title")}</h2>
      {/* #81: the server session and its sequence are technical facts; they fold away under the heading. */}
      <details className="section-meta">
        <summary>{t("detail.technical")}</summary>
        <p className="m-0">{t("control.summaryLine", { epoch: summary.epoch, seq: summary.changeSeq, dispatch: t(summary.dispatchBlocked ? "common.dispatchBlocked" : "common.dispatchLive") })}</p>
      </details>
      {/*
        * Ruling R6. Read from the config's own field, never inferred from profiles[].probeFailureCode:
        * that answers a per-profile, per-probe question, and this one is per process for the life of
        * the epoch. A panel with no port still serves every read -- which is the point, because the
        * reads are what a person needs after a crash -- so this says why the commands will refuse.
        */}
      {config.executionPort === "unconfigured" && (
        <p role="note" data-tone="warn">{t("control.noPort")}{config.executionPortReason !== undefined && ` · ${t("control.noPortReason", { reason: config.executionPortReason })}`}</p>
      )}
      {summary.resetRequired && <p role="alert" data-tone="danger">{t("control.resetRequired")}</p>}
      {refetchRequired && <p role="alert" data-tone="info">{t("control.refetchRequired")}</p>}
      {recovery.dispatchBlocked && <p role="alert" data-tone="danger">{t("control.dispatchBlockedRecovery")}</p>}
      <div id="overview-control-import" tabIndex={-1} data-overview-region="import">
        {/* DESIGN.md: one primary per view -- an open group's Start or Confirm is this page's; the New menu is secondary. */}
        <Menu open={newOpen} onOpenChange={setNewOpen} trigger={
          <button type="button">
            {t("control.new.entry")}
            <svg aria-hidden="true" viewBox="0 0 10 10" className="ms-1.5 inline-block size-2.5"><path d="M1.5 3 5 6.5 8.5 3" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
          </button>
        }>
          <MenuItem onSelect={() => setImportOpen(true)}>{t("control.import.entry")}</MenuItem>
          {props.onFlowStarted !== undefined && <MenuItem onSelect={() => setFlowStarting(true)}>{t("control.new.startFlow")}</MenuItem>}
        </Menu>
        {/* Tester #306: Tasks hides flow groups, so a started flow opens on its own page (the caller navigates). The
            start form sits in a modal dialog, so its Start is the one primary while it is open. */}
        {props.onFlowStarted !== undefined && (
          <Dialog open={flowStarting} onOpenChange={setFlowStarting} title={t("flow.start.title")} closeLabel={t("control.import.close")}>
            <FlowStartDialog onStarted={(flowRunId) => { setFlowStarting(false); props.onFlowStarted?.(flowRunId); }} onClose={() => setFlowStarting(false)} />
          </Dialog>
        )}
        <Dialog open={importOpen} onOpenChange={setImportOpen}
          title={t("control.import.region")} closeLabel={t("control.import.close")}>
          {/* Keyed by repository, so another project starts on its own first plan. */}
          <ImportForm
            key={scope?.kind === "all" ? ALL_PROJECTS : (scope?.kind === "project" ? scope.repoId : props.repoId) ?? ""}
            config={config} repoId={props.repoId} scope={scope} targets={props.targets} repoLabel={props.repoLabel} onCommand={props.onCommand}
            refusal={props.importRefusal ?? null} drafts={drafts} onDraft={props.onDraft}
            {...(props.onRegisterPlan === undefined ? {} : { onRegisterPlan: props.onRegisterPlan })}
          />
        </Dialog>
      </div>
      {/* Issue 94: a group whose stored body does not parse is named here, so the others still render. */}
      {((props.listSummary ?? summary).unreadable ?? []).map((row) => (
        <p role="alert" data-tone="warn" key={row.groupId}>{t("control.unreadableGroup", { groupId: row.groupId, reason: row.reason })}</p>
      ))}
      <GroupList groups={(props.listSummary ?? summary).groups} selected={selected} scope={scope} repoLabel={props.repoLabel} onSelect={props.onSelect}
        {...(props.terminalCounts === undefined ? {} : { terminalCounts: props.terminalCounts })} history={props.history} filterControl={props.filterControl}
        onSelectRequirement={props.onSelectRequirement} onAction={props.onGroupAction} onBulkAction={props.onGroupBulk} refusals={props.groupRefusals} now={props.now} onOpenDispatch={props.onOpenDispatch} />
      {/* Issue #56: the keys an open group's view takes (r, the arrows on its region tabs and menus), above that view and
          outside it, so the group's own actions stay exactly its actions. */}
      {view !== undefined && <div className="mt-3 flex justify-end"><ShortcutsHelp /></div>}
      {view !== undefined && (
        <ControlGroupView
          active={props.active}
          resultsScope={props.resultsScope}
          focusRequest={props.focusRequest}
          focus={props.focus}
          roles={props.roles}
          key={view.summary.groupId}
          view={view}
          config={config}
          uncertain={waiting}
          drafts={drafts}
          onDraft={props.onDraft}
          onCommand={props.onCommand}
          onRecoveryRefresh={props.onRecoveryRefresh === undefined ? undefined : () => props.onRecoveryRefresh?.(view.summary.groupId)}
          onSourceRequirement={props.onSourceRequirement}
          onSelectGroup={props.onSelect}
          onCommands={props.onCommands}
          agents={props.agents}
          preview={props.previews?.[view.summary.groupId] ?? null}
          agentPreferences={props.preferences?.preferences ?? null}
          onRereadPreview={props.onRereadPreview && (() => props.onRereadPreview?.(view.summary.groupId))}
          agentsFailure={props.agentsFailure}
          retryNotice={props.retryNotice}
          models={props.models} onRefreshModels={props.onRefreshModels}
          workspace={props.workspace}
          workspaceFor={props.workspaceFor}
          integrationFor={props.integrationFor}
          onProjectDelivery={props.onProjectDelivery}
          decisions={props.decisionsFor?.(view.summary.groupId) ?? null}
          revisionOf={(groupId) => groupOf(groupId)?.commandRevision ?? null}
          groupOf={groupOf}
          onCorrectDecision={props.onCorrectDecision}
          route={props.route?.groupId === view.summary.groupId ? props.route : null}
          onRouteChange={props.onRouteChange && ((region, taskId) => props.onRouteChange?.(view.summary.groupId, region, taskId))}
          refusal={props.groupRefusals?.[view.summary.groupId] ?? null}
          {...(props.startQueued?.[view.summary.groupId] === undefined ? {} : { startQueued: props.startQueued[view.summary.groupId] })}
        />
      )}
      {view === undefined && selected !== null && <p role="status">{t("control.reading", { groupId: selected })}</p>}
      <div id="overview-control-recovery" tabIndex={-1} data-overview-region="recovery">
      <RecoveryView
        recovery={recovery}
        group={view ?? null}
        state={props.controlState ?? {
          ...initialControlState(),
          epoch: summary.epoch, refetchRequired, recovery, canonical: groups,
          groups: Object.fromEntries(summary.groups.map((group) => [group.groupId, group])),
        }}
        onRetry={props.onRecoveryRetry}
        onReread={props.onRecoveryReread}
        onCommand={props.onCommand}
        repoLabel={props.repoLabel}
      />
      </div>
      {uncertain.length > 0 && (
        <div role="status">
          <p>{t("control.outcomeUnknown", { commands: uncertain.map((command) => `${command.commandId} (${command.groupId}${ownerLabel(command.groupId)})`).join(", ") })}</p>
          {uncertain.filter((command) => command.lookupRefusal).map((command) => <p key={command.commandId}>
            {command.commandId} · {command.lookupRefusal?.code} · {command.lookupRefusal?.message}
          </p>)}
        </div>
      )}
      {refusal !== null && (
        <p role="alert" data-status={refusal.status ?? ""}>
          {refusal.code}
          {refusal.status !== null ? t("panelErrors.httpStatus", { status: refusal.status }) : ""}
          {refusal.commandRevision !== null ? t("panelErrors.serverRevision", { revision: refusal.commandRevision }) : ""} · {refusalText(refusal)}
        </p>
      )}
    </section>
  );
}
