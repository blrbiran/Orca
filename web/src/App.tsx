/**
 * task 8. `App` owns the ONLY side effects in this package: it fetches (via
 * `web/src/api.ts`) and then feeds the result to pure components that a
 * criterion can render with `renderToStaticMarkup` (plan ruling 2) --
 * `PanelHome` for the default view (task 8 ruling K5) and `DecisionDetail`
 * for whichever row was opened. `useEffect` never runs during static
 * server rendering, so this component's own render is never exercised
 * against a live server in a test; `PanelHome` and `DecisionDetail` carry
 * that weight instead.
 *
 * *** ERRATUM (2026-09-16, run orca-dev-5d5c8055, final review of E3, ruling R66) ***
 * The first version `void`ed both POSTs, so a refused Agree or Correct changed
 * nothing on the page, and a successful one left the row on the to-do list
 * until reload. Every outcome is now shown: a refusal through `Refusal` (with
 * "record another" when the server names `again`), a success as a status line
 * followed by a refetch of the to-do list and metrics. A load failure renders
 * `ErrorPage` with the server's code and message. `Refusal` and `ErrorPage`
 * are pure and carry the criteria (web/tests/outcome.test.tsx).
 *
 * *** ERRATUM (2026-09-27, session a50f4d80, rulings U1/U2) ***
 * PanelHome is gone: the default view is the Decisions pane (DecisionsView), inside Shell.
 * Every pane stays mounted and only styles.css hides the inactive ones (panel UI redesign
 * spec §5.1): App-level criteria find Task control's buttons by role from the default pane.
 *
 * *** ERRATUM (2026-10-06, Orca session 32306496, project filtering spec §11 R3) ***
 * The single `outcome` / `lastCorrection` described above no longer exist. Decision POST
 * results are request records (web/src/decisionRequests.ts): a record is shown inline only
 * for the selected owner's active request, and every other record is shown in the
 * owner-labelled notice (DecisionOperations), so a result never lands on another decision.
 *
 * *** ERRATUM (2026-11-10, ruling R1, #219; panel UI redesign spec, correction section) ***
 * The 2026-09-27 erratum's "every pane stays mounted" no longer holds: SectionPane renders only the
 * current section, and the CSS that hid the others is gone. App-level criteria navigate to a section
 * before reading it. Unsent input that must outlive leaving a section lives here, in App's draft stores.
 * A group renders only its selected detail region too (tester follow-up G; GroupDetailRegions.tsx, regionDraft.ts).
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import {
  correctionBody,
  addProject,
  addMultiProject,
  failureFrom,
  fetchChains,
  fetchDecision,
  fetchMetrics,
  fetchProjects,
  fetchDecisions,
  fetchTodo,
  recordCorrection,
  recordReview,
  renameProject,
  registerPlan,
  setProjectDirs,
  removeProject,
  requestChainStart,
  requestChainStop,
  startChainBody,
  withdrawCorrection,
  withdrawReview,
} from "./api.js";
import type { CorrectionForm, DecisionReviewState, PanelRefusal, RecordCorrectionInput } from "./api.js";
import { bannersFor, readDismissed, writeDismissed } from "./chainBanner.js";
import { ChainBanners, ChainPanel } from "./ChainPanel.js";
import { readShowAdvanced, writeShowAdvanced } from "./advancedPreference.js";
import type { ChainOutcome } from "./ChainPanel.js";
import {
  AGENT_PREFERENCES_PATH,
  commandEnvelope,
  controlCommandPath,
  controlFailureFrom,
  fetchControlConfig,
  fetchControlGroup,
  fetchControlRecovery,
  fetchGroupHistory,
  fetchOpenGroups,
  fetchRequirement,
  fetchAgentPreferences,
  fetchAgentInstallationState,
  detectAgentInstallations,
  refreshAgentVersions,
  AGENT_UPDATE_PATH,
  readPendingAgentUpdate,
  writePendingAgentUpdate,
  fetchAgentPreview,
  fetchAgentModels,
  fetchAgentsView,
  fetchGroupDecisions,
  fetchRepositoryIntegration,
  fetchRepositoryWorkspace,
  nextCommandId,
  readUncertainCommands,
  recoverUncertainCommand,
  refusalFromAnswer,
  sendControlCommand,
  sendIntegrationScheme,
  STALE_CONTROL_READ,
  workspaceModePath,
  writeUncertainCommands,
} from "./controlApi.js";
import type { ControlAction, GroupCardVerb } from "./controlApi.js";
import type { BulkOutcome } from "./GroupList.js";
import { AccountContext, AccountLifetimeContext } from "./AuthGate.js";
import { groupFilterStorage, readGroupFilter, type GroupFilter } from "./groupCategory.js";
import { TaskHistoryOpening } from "./taskHistory.js";
import type { TaskHistoryCard } from "../../src/contracts/taskHistoryProtocol.js";
import { ControlPanel, IMPORT_TARGET_DRAFT } from "./ControlPanel.js";
import { initialControlState, reduceControlState, startQueuedEvent, keptForDeliveryOf, type KeptForDelivery, summaryView, groupSummaryOf } from "./controlState.js";
import type { ControlAnswer } from "./controlApi.js";
import type { ControlRefusal, UncertainCommand } from "./controlState.js";
import { UncertainOperations } from "./UncertainOperations.js";
import { RecoveryPendingContext } from "./ChargeRetry.js";
import type {
  AgentPreferencesViewV1, AgentInstallationStateV1, AgentSelectionPreviewV1, AgentsViewV1, CommandSuccessV1, ControlConfigV1, ControlSummaryV1, GroupDecisionsViewV1, IntegrationSchemeV1, ModelListState, OperatorPreferencesV1, RepositoryIntegrationV1,
  RepositoryWorkspaceV1, RequirementViewV1, OverviewV1, RecoveryViewV1, GroupSummaryV1,
} from "./controlTypes.js";
import { DecisionDetail } from "./DecisionDetail.js";
import { AttemptNotice, CorrectionsView, debugOpenAction, sendCorrectionCommand } from "./CorrectionsView.js";
import type { CorrectionAttempt } from "./CorrectionsView.js";
import { RefusalNotice } from "./RefusalNotice.js";
import { DecisionOperations } from "./DecisionOperations.js";
import { EMPTY_REQUESTS, dismissRequest, inlineRequest, noticeRequests, pendingWithdrawals, retryPayload, settleRequest, startRequest } from "./decisionRequests.js";
import type { DecisionRequest, DecisionRequests } from "./decisionRequests.js";
import { EMPTY_DRAFTS, NEW_REQUIREMENT_FORM, clearIfUnchanged, correctionKey, setDraft } from "./detailDrafts.js";
import type { DetailDrafts, DraftSlot } from "./detailDrafts.js";
import type { Decision } from "./DecisionDetail.js";
import { Overview } from "./Overview.js";
import { fetchOverview } from "./overviewApi.js";
import { deriveOverview, loadingSource, sourceFailure } from "./overviewModel.js";
import type { OverviewSource } from "./overviewModel.js";
import { focusSection, overviewFocusId } from "./overviewNavigation.js";
import type { OverviewTarget } from "./overviewNavigation.js";
import { ErrorPage } from "./ErrorPage.js";
import i18n, { currentLanguage, refusalDetail, writeLanguage } from "./i18n.js";
import { codeAndDetail } from "./ccloopCodes.js";
import { DecisionsView, NO_FILTER, filterRows, rowsForStatus } from "./DecisionsView.js";
import { isMinor, visibleByImportance } from "./MinorToggle.js";
import { rowKey } from "./DecisionList.js";
import { nextAfterReview } from "./reviewFlow.js";
import { reviewKeyAction } from "./reviewKeys.js";
import type { DecisionFilter, DecisionStatus } from "./DecisionsView.js";
import { MemoryView } from "./MemoryView.js";
import { pickProject, projectKindForRepo, projectName, readProject, repoLabelOf, repoPathOf, writeProject } from "./project.js";
import type { ProjectsAnswerV1 } from "./project.js";
import { ProjectControl } from "./ProjectControl.js";
import { ALL_PROJECTS, allowsAll, groupScope, readProjectView, writeProjectView } from "./projectScope.js";
import type { ProjectView } from "./projectScope.js";
import { ProjectNames } from "./projectNames.js";
import { MetricsView } from "./MetricsView.js";
import { UsagePanel } from "./UsagePanel.js";
import { Refusal } from "./Refusal.js";
import { RequirementsPanel } from "./RequirementsPanel.js";
import { loopDraftKey } from "./LoopPlanCard.js";
import { tabButton, tabButtonRow } from "./ui/classes.js";
import { DEFAULT_SECTION, DEFAULT_SETTINGS_CATEGORY, consumeOwnHash, formatRoute, parseRoute, rememberOwnHash } from "./sections.js";
import type { Route } from "./sections.js";
import { DETAIL_REGIONS, focusedDetailRegion, type DetailRegion } from "./detailRegion.js";
import { BackLine } from "./BackLine.js";
import type { Section } from "./sections.js";
import { SettingsPage } from "./SettingsPage.js";
import { NAV_KEY, SectionPane, Shell, controlAlert } from "./Shell.js";
import { BOARD_PREFS } from "./BoardView.js";
import { FlowBoard } from "./FlowBoard.js";
import { applyTheme, readTheme, writeTheme } from "./theme.js";
import type { ThemePref } from "./theme.js";
import { acceptArrival } from "./selection.js";
import { recoveryRetryAction } from "./recoveryTarget.js";
import { SavedRunAuthorityContext } from "./TaskResults.js";
import type { SavedRunAuthorityStore } from "./TaskResults.js";
import type { ChainRepoView, DecisionListRow, DecisionStatusRow, MetricsReport, PanelCoverage } from "./types.js";

type DecisionIdentity = Pick<DecisionListRow, "projectKey" | "id">;
/** Tester round 2 §9.4 (#47): the run a correction was started from. */
export type DecisionOrigin = { groupId: string; taskId: string | null; runId: string };
type RouteNoticeState =
  | { kind: "missing"; section: Section; id: string }
  | { kind: "other-project"; section: Section; id: string; projectKey: string; route: Route };
/** The owner id a route names, for the routeMissing line. */
function routeOwnerId(route: Route): string {
  switch (route.kind) {
    case "group": case "requirement": return route.groupId;
    case "decision": return route.decisionId;
    case "flow-run": return route.flowRunId;
    default: return route.section;
  }
}

/** localStorage, or undefined where touching it throws. */
function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** sessionStorage: an unresolved command id survives a reload, a page refresh does not outlive the tab. */
function browserSession(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The control summary is polled this fast (spec §9.2); the panel itself never pushes. */
const CONTROL_POLL_MS = 2_000;
/**
 * Ruling review R17 (human ruling 2026-09-27, "节奏改为 10、20、40、80、160"): a read of the agent preview or of the
 * installation table that failed, or a preview in which ccloop could not answer a slot for now, is read again after
 * these delays -- at most this many times, never while the page is hidden -- and then waits for the operator.
 */
export const AGENT_RETRY_DELAYS_MS = [10_000, 20_000, 40_000, 80_000, 160_000] as const;
export type RetryState = { state: "waiting"; attempt: number; delayMs: number } | { state: "stopped" } | { state: "paused" } | null;
/** Ruling review R17's notice, in the reader's language (panel i18n spec §3.3); exported for the criterion. */
export const retryNotice = (retry: RetryState): string | null => {
  if (retry === null) return null;
  if (retry.state === "waiting") return i18n.t("agents.retryWaiting", { seconds: retry.delayMs / 1000, attempt: retry.attempt, total: AGENT_RETRY_DELAYS_MS.length });
  if (retry.state === "paused") return i18n.t("agents.retryPaused");
  return i18n.t("agents.retryStopped", { total: AGENT_RETRY_DELAYS_MS.length });
};
const pageHidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";

/** The sidebar footer's lines (panel i18n spec §3.3); exported for the pseudo-locale criterion. */
export function footerLines(summary: ControlSummaryV1 | null): string[] {
  if (summary === null) return [];
  return [i18n.t("shell.epoch", { epoch: summary.epoch }), i18n.t(summary.dispatchBlocked ? "common.dispatchBlocked" : "common.dispatchLive")];
}

interface HomeState {
  report: MetricsReport;
  coverage: PanelCoverage;
}

/** A refusal without its retry field: an Agree has no correction to record again, whatever the server named. */
const withoutRetry = ({ retry_field: _dropped, ...rest }: PanelRefusal): PanelRefusal => rest;

const NO_TERMINAL_ROWS = {};
const SCOPED_POLL_REQUEST_MS = 15_000;
const isTerminalCardVerb = (verb: string | undefined): boolean => verb === "archive-group" || verb === "unarchive-group" || verb === "close-group" || verb === "unclose-group";

// Also recognizes the known intent restored from sessionStorage, whose payload is untrusted JSON.
function quotedRecoveryRun(action: { verb?: string; payload?: unknown }): string | undefined {
  if (action.verb !== "recovery-retry" || typeof action.payload !== "object" || action.payload === null) return undefined;
  const { scope, runId, acknowledge, quoteWitness } = action.payload as Record<string, unknown>;
  return scope === "run" && typeof runId === "string" && (acknowledge === "charge-remaining-grant" || acknowledge === "charge-observed-floor")
    && typeof quoteWitness === "string" && /^[a-f0-9]{64}$/.test(quoteWitness) ? runId : undefined;
}

export function App(): JSX.Element {
  const account = useContext(AccountContext);
  const activeLogin = useContext(AccountLifetimeContext);
  const taskHistory = useRef<TaskHistoryOpening | null>(null);
  const retireTasks = (): void => { taskHistory.current?.retire(); taskHistory.current = null; };
  const tasksVisit = useRef(0);
  const leaveTasks = (): void => { tasksVisit.current++; retireTasks(); };
  const [taskFilter, setTaskFilter] = useState<GroupFilter>(() => readGroupFilter(groupFilterStorage()));
  const [, redrawTasks] = useReducer((n: number) => n + 1, 0);
  const openPollSerial = useRef(0);
  const scopedPollInFlight = useRef(false);
  useLayoutEffect(() => () => { openPollSerial.current++; retireTasks(); }, []);
  const { t } = useTranslation();
  const [metricsFailure, setMetricsFailure] = useState<PanelRefusal | null>(null);
  type OwnedSource<T> = OverviewSource<T> & { identity: string };
  const [todoSource, setTodoSource] = useState<OwnedSource<readonly DecisionListRow[]>>({ ...loadingSource(), identity: "" });
  const [overviewSource, setOverviewSource] = useState<OwnedSource<OverviewV1>>({ ...loadingSource(), identity: "" });
  const [recoverySource, setRecoverySource] = useState<OwnedSource<RecoveryViewV1>>({ ...loadingSource(), identity: "" });
  const todoSeq = useRef(0), overviewSeq = useRef(0), recoverySeq = useRef(0), navigationSeq = useRef(0);
  const [overviewFocus, setOverviewFocus] = useState<{ target: OverviewTarget; request: number } | null>(null);
  const focusedRequest = useRef(0);
  const [overviewNavigationFailure, setOverviewNavigationFailure] = useState<string | null>(null);
  const authNow = useRef(account); authNow.current = account;
  const [home, setHome] = useState<HomeState | null>(null);
  const [error, setError] = useState<PanelRefusal | null>(null);
  // Only a row's identity is read off the open decision (Task 11: 纠正 opens one no list row carries yet).
  const [selected, setSelected] = useState<DecisionIdentity | null>(null);
  /** A body belongs to the read that accepted it, never merely to a reused detail wrapper. */
  const [acceptedDecision, setAcceptedDecision] = useState<{
    owner: Pick<DecisionListRow, "projectKey" | "id">; body: Decision; identity: string; request: number | null;
    review?: DecisionReviewState;
  } | null>(null);
  /** Decisions review withdraw spec §7: bumped after a recorded Agree / Correct / withdrawal to read the open detail again. */
  const [detailRefresh, setDetailRefresh] = useState(0);
  const [overviewDecisionRead, setOverviewDecisionRead] = useState<{
    owner: DecisionListRow; identity: string; request: number;
  } | null>(null);
  /**
   * Project filtering spec §11 R3: every Agree / Correct sent, by request, independent of the open detail. Its answer
   * updates only its own record; the detail shows only its owner's active request, the global notice every other one.
   */
  const [decisionRequests, setDecisionRequests] = useState<DecisionRequests>(EMPTY_REQUESTS);
  /**
   * Debug task plan Task 13 (§3.1, ruling C11): the debug-group open sent right after a correction is recorded, by its
   * decision (correctionKey). A failed open leaves the correction recorded and shows here with its Retry; an answer that
   * named no correction could not be followed by an open at all, and says so.
   */
  const [debugOpens, setDebugOpens] = useState<Record<string, CorrectionAttempt | { refusal: ControlRefusal }>>({});
  /** The row whose answer may still be applied; read by `acceptArrival` when one arrives. */
  const wanted = useRef<DecisionIdentity | null>(null);

  const [chains, setChains] = useState<ChainRepoView[] | null>(null);
  const [chainOutcome, setChainOutcome] = useState<ChainOutcome | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => readDismissed(browserStorage()));
  // Panel UI redesign spec §5.1: the active section lives in the URL hash; the theme choice in this browser only.
  // Tester round 2 §9 (H11): the whole hash is a route -- the section and, inside it, the owner open there.
  const [route, setRoute] = useState<Route>(() => typeof window === "undefined" ? { kind: "section", section: DEFAULT_SECTION } : parseRoute(window.location.hash));
  const section: Section = route.section;
  const routeNow = useRef(route); routeNow.current = route;
  // Ruling R1 (#219): each group's last route (region and open task), so Task control remounted by a bare #tasks (the
  // sidebar link) shows the open group as it was left, as the always-mounted pane used to.
  const groupRoutes = useRef<Record<string, Extract<Route, { kind: "group" }>>>({});
  if (route.kind === "group") groupRoutes.current[route.groupId] = route;
  /** Ruling C12: the Decisions page's two tabs, now a route (§9.3: the toggle replaces the history entry). */
  const decisionsTab: "decisions" | "corrections" = route.kind === "corrections" ? "corrections" : "decisions";
  /**
   * §9.3 (review I6): a route naming an owner, read on load, waits for the first overview read before it is checked and
   * opened; any navigate or hashchange before then cancels it (the newest route wins).
   */
  const [pendingRoute, setPendingRoute] = useState<Route | null>(() => {
    if (typeof window === "undefined") return null;
    const first = parseRoute(window.location.hash);
    return first.kind === "group" || first.kind === "requirement" || first.kind === "decision" ? first : null;
  });
  /** §9.3: a route whose owner was not found, or belongs to another project (a line, and a button that switches). */
  const [routeNotice, setRouteNotice] = useState<RouteNoticeState | null>(null);
  /** §9.4: the shared back line -- set by an in-app push into another section, shown while its hash is current. */
  const [from, setFrom] = useState<{ leftHash: string; pushedHash: string; label: string } | null>(null);
  /** §9.4 (#47): where a correction was started from, kept with the opened decision (never in the URL). */
  const [decisionOrigin, setDecisionOrigin] = useState<DecisionOrigin | null>(null);
  /**
   * The hashes this page itself assigned whose hashchange has not arrived yet, oldest first (review minor 5: two quick
   * pushes must not make the first one's event read as external). An event for one of them applies nothing more and
   * drops it with every older one -- a browser may coalesce their events, and a stale entry must never swallow the
   * person's own later visit to that hash.
   */
  const selfHashes = useRef<string[]>([]);
  const pendingNow = useRef<Route | null>(null);
  const applyExternalRoute = useRef<(next: Route) => void>(() => {});
  /**
   * §9.3: the one way the page moves. Push (a history entry) for a section change and for opening a group, requirement,
   * decision or flow run; replace for a region tab, a task opened or closed in the group view, the Decisions/Corrections
   * toggle. The caller sets its own selection; this writes the URL, the route and the back line.
   */
  const navigate = (asked: Route, options: { replace?: boolean } = {}): void => {
    // Review minor 4: the route kept is the one its hash reads back as (a task with no region is not written, so not kept).
    const next = parseRoute(formatRoute(asked));
    if (next.section !== "tasks" && routeNow.current.section === "tasks") leaveTasks();
    setPendingRoute(null); setRouteNotice(null);
    const hash = formatRoute(next);
    const leaving = window.location.hash;
    if (options.replace === true) {
      window.history.replaceState(null, "", hash);
      setFrom((prior) => prior !== null && prior.pushedHash === leaving ? { ...prior, pushedHash: hash } : prior);
    } else {
      const was = routeNow.current.section;
      setFrom(next.section !== was ? { leftHash: leaving, pushedHash: hash, label: t(NAV_KEY[was]) } : null);
      if (leaving !== hash) { selfHashes.current = rememberOwnHash(selfHashes.current, hash); window.location.hash = hash; }
    }
    setRoute(next);
  };
  const navigateNow = useRef(navigate); navigateNow.current = navigate;
  const [filter, setFilter] = useState<DecisionFilter>(NO_FILTER);
  // Reported-decisions spec 2026-10-20 §6: minor decisions are listed only once asked for; j / k walks what is listed.
  const [showMinor, setShowMinor] = useState(false);
  // Spec §9.2(1): Unreviewed reads /api/todo (home.todo, also the sidebar badge); the other two read /api/decisions.
  const [status, setStatus] = useState<DecisionStatus>("unreviewed");
  const [allRows, setAllRows] = useState<DecisionStatusRow[] | null>(null);
  // Tester #257: /api/todo's per-project count of unreviewed major decisions outside the high tier, with its read's identity.
  const [outsideHighTier, setOutsideHighTier] = useState<{ identity: string; counts: Record<string, number> }>({ identity: "", counts: {} });
  /** Taste refinement P1-3: reviews this browser recorded since it opened the panel, and a pending move to the next row. */
  const [reviewedThisSession, setReviewedThisSession] = useState(0);
  const [pendingAdvance, setPendingAdvance] = useState<{ reviewed: DecisionIdentity; before: DecisionListRow[] } | null>(null);
  const [theme, setTheme] = useState<ThemePref>(() => readTheme(browserStorage()));
  const [showAdvanced, setShowAdvanced] = useState(() => readShowAdvanced(browserStorage()));
  useEffect(() => {
    const onHash = (event: HashChangeEvent): void => {
      // The event's own URL, not the location now: two quick pushes fire two events after both assignments.
      const hash = event.newURL ? new URL(event.newURL).hash : window.location.hash;
      setFrom((prior) => prior !== null && prior.pushedHash === hash ? prior : null);
      const left = consumeOwnHash(selfHashes.current, hash);
      if (left !== null) { selfHashes.current = left; setPendingRoute(null); return; }
      navigationSeq.current++;
      setRouteNotice(null);
      const next = parseRoute(hash);
      if (next.section !== "tasks" && routeNow.current.section === "tasks") leaveTasks();
      // Review I3: before the first reads settle, the newest route replaces the pending one (it is applied once they do).
      if (pendingNow.current !== null) {
        setRoute(next);
        setPendingRoute(next.kind === "group" || next.kind === "requirement" || next.kind === "decision" ? next : null);
        return;
      }
      applyExternalRoute.current(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /** Null while the control plane is not mounted on this panel; then the page shows no control section at all. */
  const [controlConfig, setControlConfig] = useState<ControlConfigV1 | null>(null);
  // Tester #77: a null config or recovery also means "not read yet"; this says the config read failed.
  const [controlConfigFailed, setControlConfigFailed] = useState(false);
  const [boardPrefs, setBoardPrefs] = useState(BOARD_PREFS);
  /** Project registry spec §7: the whole answer, including file errors, editability and restart warnings. */
  const [projectsAnswer, setProjectsAnswer] = useState<ProjectsAnswerV1 | null>(null);
  const projects = projectsAnswer?.projects ?? null;
  const [project, setProject] = useState<string | null>(null);
  /** Project filtering spec §3: one project, or every project. Kept in this browser beside the chosen project. */
  const [projectView, setProjectView] = useState<ProjectView>(() => readProjectView(browserStorage()));
  /**
   * Execution driver spec §3.2, project filtering spec §5: each repository's workspace mode as last read, by repoId.
   * `workspaceSeq` numbers the reads of one repository, so a late answer never replaces a newer one.
   */
  const [workspaces, setWorkspaces] = useState<Record<string, RepositoryWorkspaceV1>>({});
  const workspaceSeq = useRef<Record<string, number>>({});
  /** Integration spec §9.1: each repository's integration default as last read, by repoId; numbered like the workspace reads. */
  const [integrations, setIntegrations] = useState<Record<string, RepositoryIntegrationV1>>({});
  const integrationSeq = useRef<Record<string, number>>({});
  /** Control run decisions plan Task 11: each group's decisions as last read, by groupId; only the newest read is applied. */
  const [groupDecisions, setGroupDecisions] = useState<Record<string, GroupDecisionsViewV1 | { failed: string }>>({});
  const decisionsSeq = useRef(0);
  /** Agent selection spec §6.8: the installation table and this operator's defaults; null until read, or when the port refuses. */
  const [agents, setAgents] = useState<AgentsViewV1 | null>(null);
  const [agentPreferences, setAgentPreferences] = useState<AgentPreferencesViewV1 | null>(null);
  /** Spec 2026-10-15 §5 (R3): each omp or codex installation's model list as last read, by installation id. */
  const [agentModels, setAgentModels] = useState<Record<string, ModelListState>>({});
  /** Numbers the model reads of one installation (as workspaceSeq does), so a late answer never replaces a newer one. */
  const modelsSeq = useRef<Record<string, number>>({});
  /** The installations whose newest model read has not answered yet; a background read does not start another. */
  const modelsInFlight = useRef<Record<string, boolean>>({});
  const [agentInstallations, setAgentInstallations] = useState<AgentInstallationStateV1 | null>(null);
  const [localPendingUpdate, setLocalPendingUpdate] = useState(() => readPendingAgentUpdate(browserSession()));
  const [agentUpdateNotice, setAgentUpdateNotice] = useState<string | null>(null);
  const [agentUpdateBusy, setAgentUpdateBusy] = useState(false);
  /**
   * Wave 4 review I-1: the code the server gave when the installation table or the preferences could not be
   * read (e.g. control-port-unconfigured), so the proposal view says why instead of resolving forever.
   */
  const [agentsFailure, setAgentsFailure] = useState<string | null>(null);
  /** The server's resolution per open group; a new proposal version or new preferences re-read it. */
  const [previews, setPreviews] = useState<Record<string, AgentSelectionPreviewV1>>({});
  /**
   * Wave 3 review I-3: bumped to re-read the open group's preview when the one on screen can no longer be
   * confirmed -- the server refused it as agent-selection-changed, the read did not conclude (one automatic
   * retry), or the operator pressed Re-read. The key below does not move for any of these on its own.
   */
  const [previewNonce, setPreviewNonce] = useState(0);
  /** T15 fix round 1: only the answer to the latest preview request may land; an older one arriving late is dropped. */
  const previewSeq = useRef(0);
  /**
   * Ruling review R17: retries spent in the current round and the pending timer. One failure code is one report on
   * the page without any bookkeeping here: the control state keeps one refusal per group (battery R17-M8 measured it).
   */
  const previewRetries = useRef(0);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const agentsRetries = useRef(0);
  const agentsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [previewRetry, setPreviewRetry] = useState<RetryState>(null);
  const [agentsRetry, setAgentsRetry] = useState<RetryState>(null);
  /** Bumped when the page comes back into view (R17 a): the table, the preferences and the open preview are read again. */
  const [returnNonce, setReturnNonce] = useState(0);
  // The ids still waiting on a lookup are restored in the initializer, not in an
  // effect: the effect that mirrors the reducer's list back into sessionStorage runs
  // on the very same mount commit, and would clear the key before anything read it.
  const [control, dispatchControl] = useReducer(reduceControlState, undefined, () => ({
    ...initialControlState(), uncertainCommandIds: readUncertainCommands(browserSession()).filter(command =>
      quotedRecoveryRun(command) === undefined || command.recoveryAccountId === account?.user.id),
  }));
  const [selectedGroup, setSelectedGroupState] = useState<string | null>(null);
  const groupSelection = useRef(0);
  const setSelectedGroup = (id: string | null): void => { groupSelection.current++; setSelectedGroupState(id); };
  /** N1 spec §11.2: each requirement's view as last read, and the one open in Requirements. */
  const [requirementViews, setRequirementViews] = useState<Record<string, RequirementViewV1>>({});
  const requirementViewsNow = useRef(requirementViews); requirementViewsNow.current = requirementViews;
  const storeRequirement = (value: RequirementViewV1) => {
    const { groupId } = value.summary;
    setRequirementViews(all => all[groupId]?.epoch === value.epoch && all[groupId]!.changeSeq > value.changeSeq ? all : { ...all, [groupId]: value });
  };
  const [selectedRequirement, setSelectedRequirementState] = useState<string | null>(null);
  const requirementSelection = useRef(0);
  const setSelectedRequirement = (id: string | null): void => { requirementSelection.current++; setSelectedRequirementState(id); };
  /**
   * Project filtering spec §11 R2: unsent detail inputs (requirement answers, split feedback, a raised limit, a new
   * requirement per target, a decision correction), keyed by owner. Held here so closing a detail or switching scope
   * never loses them; never persisted.
   */
  const [detailDrafts, setDetailDrafts] = useState<DetailDrafts>(EMPTY_DRAFTS);
  const onDetailDraft = useCallback(<S extends DraftSlot>(slot: S, key: string, value: DetailDrafts[S][string]): void => {
    setDetailDrafts((all) => setDraft(all, slot, key, value));
  }, []);
  /** The last refusal of a command sent from Requirements, shown there (Task control shows a group's at the top of its view). */
  const [requirementRefusal, setRequirementRefusal] = useState<ControlRefusal | null>(null);
  const [requirementRefusalsByGroup, setRequirementRefusalsByGroup] = useState<Record<string, ControlRefusal | null>>({});
  const lastGroupIntent = useRef<Map<string, string> | null>(null);
  const feedbackOwners = lastGroupIntent.current ??= new Map(control.uncertainCommandIds.map(command => [command.groupId, command.commandId]));
  const ownsFeedback = (command: UncertainCommand) => (feedbackOwners.get(command.groupId) ?? command.commandId) === command.commandId;
  const recordRequirementRefusal = (command: UncertainCommand, refusal: ControlRefusal | null, fallback = false) => {
    setRequirementRefusalsByGroup(all => !ownsFeedback(command) || (fallback && all[command.groupId] != null)
      ? all : { ...all, [command.groupId]: refusal });
  };
  // #548/#617: the edges the last draft edit kept for delivery (null: none, or another requirement command came since).
  const [requirementKept, setRequirementKept] = useState<KeptForDelivery | null>(null);
  /** The open requirement, for the poll tick, which outlives the render it was built in. */
  const requirementNow = useRef<string | null>(null);
  requirementNow.current = selectedRequirement;
  /** The open group, for a command's answer, which outlives the render it was sent from. */
  const selectedGroupNow = useRef<string | null>(null);
  selectedGroupNow.current = selectedGroup;
  /** The reducer's latest value, for callbacks that outlive the render they were built in. */
  const controlNow = useRef(control);
  controlNow.current = control;
  /** Receipts may consult the poll already requested by the page, never start another list request. */
  const summaryPoll = useRef<Promise<Pick<ControlSummaryV1, "epoch" | "groups"> | null> | null>(null);
  /** #646e spec §7.6: by-id reads in flight, so a lookup that misses open ∪ terminal asks once (an effect, never a render). */
  const byIdReads = useRef<Map<string, Promise<GroupSummaryV1 | undefined>>>(new Map());
  /** Ids a by-id read found nowhere under this epoch, so a render-driven want does not ask again every render. */
  const byIdMissed = useRef<{ epoch: string | null; ids: Set<string> }>({ epoch: null, ids: new Set() });
  /** Command ids whose lookup is already in flight, so one tick does not ask twice. */
  const resolving = useRef<Set<string>>(new Set());
  /** Closed identities bridge the time between a fast lookup and the reducer's next render. */
  const closedLookups = useRef<Set<string>>(new Set());

  const loadChains = async (): Promise<void> => {
    try {
      setChains((await fetchChains()).repos);
    } catch (err) {
      setChainOutcome({ kind: "refused", refusal: failureFrom(err) });
    }
  };
  // Spec §6.2: the banner appears when a chain stops, so the status is re-read while the page is open.
  useEffect(() => {
    void loadChains();
    const timer = setInterval(() => void loadChains(), 5_000);
    return () => clearInterval(timer);
  }, []);

  const chainAction = async (act: () => Promise<ChainOutcome>): Promise<void> => {
    try {
      setChainOutcome(await act());
    } catch (err) {
      setChainOutcome({ kind: "refused", refusal: failureFrom(err) });
    }
    await loadChains();
  };

  /**
   * Spec §9.2: the summary is polled, never pushed. Once the client has an epoch,
   * a tick asks only for what moved (`sinceChangeSeq`) -- a partial answer that
   * must not evict the groups it does not mention. A voided cache asks for
   * everything instead.
   */
  const readControlTick = async (): Promise<void> => {
    if (scopedPollInFlight.current) return;
    scopedPollInFlight.current = true;
    try { await readControlTickOnce(); } finally { scopedPollInFlight.current = false; }
  };
  const readControlTickOnce = async (): Promise<void> => {
    const state = controlNow.current;
    const poll = ++openPollSerial.current;
    const current = () => (activeLogin?.() ?? true) && poll === openPollSerial.current;
    const since = state.epoch !== null && !state.refetchRequired ? state.changeSeq : undefined;
    try {
      // #646e spec §3 item 1, open-deltas spec §5: the open groups only, from the (generation, changeSeq) cursor; a
      // voided cache or no cursor yet asks cold. The reducer drops an answer that is not to its cursor.
      const generation = state.generation ?? null;
      const cursor = since !== undefined && generation !== null ? { changeSeq: since, generation } : undefined;
      const pending = fetchOpenGroups(cursor, current, AbortSignal.timeout(SCOPED_POLL_REQUEST_MS));
      summaryPoll.current = pending.then(value => value === STALE_CONTROL_READ ? null : value).catch(() => null);
      const answer = await pending;
      if (answer === STALE_CONTROL_READ || !current()) return;
      const owner = taskHistory.current;
      dispatchControl({ type: "open-summary", value: answer, keep: [selectedGroupNow.current, requirementNow.current],
        ...(owner === null ? {} : { historyOwner: owner }) });
      if (owner !== null && controlNow.current.epoch === answer.epoch) owner.retry();
      // N1 spec §11.2: the open requirement's details move with the pull -- re-read when it is listed or left the open set.
      const open = requirementNow.current;
      if (open !== null && (answer.groups.some((group) => group.groupId === open) || answer.removedGroupIds.includes(open))) void readRequirement(open);
    } catch (err) {
      if (!current()) return;
      dispatchControl({ type: "refusal", place: "panel", groupId: null, value: controlFailureFrom(err) });
    }
    // Tester #298 (follow-up J): recovery is read whether or not the summary was, so its blockers are current the moment a
    // summary arrives; until then the panes say "not available" with the summary's refusal (controlLoadState).
    try {
      const recovery = await fetchControlRecovery(current, AbortSignal.timeout(SCOPED_POLL_REQUEST_MS));
      if (recovery === STALE_CONTROL_READ || !current()) return;
      dispatchControl({ type: "recovery", value: recovery });
    } catch (err) {
      if (!current()) return;
      dispatchControl({ type: "refusal", place: "panel", groupId: null, value: controlFailureFrom(err) });
    }
    for (const command of controlNow.current.uncertainCommandIds) void resolveUncertain(command);
  };

  const pendingQuotes = useRef<Map<string, Map<string, string>> | null>(null);
  const seedQuotes = pendingQuotes.current === null;
  const quotedCommands = pendingQuotes.current ??= new Map();
  const setPendingQuote = (command: UncertainCommand, runId: string) => {
    const pending = quotedCommands.get(command.groupId) ?? new Map<string, string>();
    pending.set(runId, command.commandId);
    quotedCommands.set(command.groupId, pending);
  };
  const releasePendingQuote = (command: UncertainCommand) => {
    const runId = quotedRecoveryRun(command);
    if (runId === undefined) return;
    const pending = quotedCommands.get(command.groupId);
    if (pending?.get(runId) !== command.commandId) return;
    pending.delete(runId);
    if (pending.size === 0) quotedCommands.delete(command.groupId);
  };
  if (seedQuotes) for (const command of control.uncertainCommandIds) {
    const runId = quotedRecoveryRun(command);
    if (runId !== undefined) setPendingQuote(command, runId);
  }
  const pendingQuote = (groupId: string, runId: string) => quotedCommands.get(groupId)?.has(runId) === true;
  const postingRecovery = useRef(new Set<string>());
  const receiptKey = (command: UncertainCommand) => `${command.groupId}\0${command.commandId}`;
  const persistRecovery = (command: UncertainCommand, present: boolean) => {
    const storage = browserSession();
    const others = readUncertainCommands(storage).filter(entry => receiptKey(entry) !== receiptKey(command));
    writeUncertainCommands(storage, present ? [...others, command] : others);
  };
  const detailGuard = (selection: { current: number }, stillCurrent?: (epoch?: string) => boolean): ((epoch?: string) => boolean) | undefined => {
    const epoch = controlNow.current.epoch, version = selection.current, scope = scopeKeyNow.current;
    // A section change can retain the very same selection; it does not invalidate that detail read.
    return (answerEpoch) => (activeLogin?.() ?? true) && selection.current === version && scopeKeyNow.current === scope && controlNow.current.epoch === epoch
      && (answerEpoch === undefined || epoch === null || answerEpoch === epoch) && stillCurrent?.(answerEpoch) !== false;
  };
  const readControlGroup = async (groupId: string, stillCurrent?: (epoch?: string) => boolean): Promise<void> => {
    const current = detailGuard(groupSelection, stillCurrent);
    try {
      const value = await (current === undefined ? fetchControlGroup(groupId) : fetchControlGroup(groupId, () => current()));
      if (value !== STALE_CONTROL_READ && current?.(value.epoch) !== false) dispatchControl({ type: "group", value });
    } catch (err) {
      if (current?.() === false) return;
      dispatchControl({ type: "group-read-failed", groupId, value: controlFailureFrom(err) });
    }
  };

  const readRequirement = async (groupId: string, stillCurrent?: (epoch?: string) => boolean, onFailure?: (error: ControlRefusal) => void): Promise<void> => {
    const current = detailGuard(requirementSelection, stillCurrent);
    try {
      const value = await (current === undefined ? fetchRequirement(groupId) : fetchRequirement(groupId, () => current()));
      if (value !== STALE_CONTROL_READ && current?.(value.epoch) !== false) storeRequirement(value);
    } catch (err) {
      if (current?.() !== false) {
        const value = controlFailureFrom(err);
        if (onFailure === undefined) dispatchControl({ type: "refusal", place: "panel", groupId, value });
        else onFailure(value);
      }
    }
  };

  /**
   * #646e spec §3 item 4, §7.6: a lookup that misses open ∪ terminal reads the group by id, so it is never silently
   * skipped. A clarifying group has no group view (DR25), so a refused group read falls back to its requirement view. A
   * terminal answer joins the terminal map (never counted); any answer's view is kept as the views are. One read per id
   * at a time; an id found nowhere is not asked again under this epoch.
   */
  const loadGroupById = (groupId: string): Promise<GroupSummaryV1 | undefined> => {
    const inFlight = byIdReads.current.get(groupId);
    if (inFlight !== undefined) return inFlight;
    const epoch = controlNow.current.epoch;
    if (byIdMissed.current.epoch === epoch && byIdMissed.current.ids.has(groupId)) return Promise.resolve(undefined);
    const read = (async (): Promise<GroupSummaryV1 | undefined> => {
      // A view of another epoch than the page's is not taken: a lookup must never be what voids the page's caches.
      const sameEpoch = (valueEpoch: string): boolean => valueEpoch === controlNow.current.epoch;
      const stillCurrent = (valueEpoch: string): boolean => sameEpoch(valueEpoch) && (activeLogin?.() ?? true);
      let summary: GroupSummaryV1 | undefined, valueEpoch: string;
      try {
        const value = activeLogin === null ? await fetchControlGroup(groupId) : await fetchControlGroup(groupId, activeLogin);
        if (value === STALE_CONTROL_READ || !stillCurrent(value.epoch)) return undefined;
        dispatchControl({ type: "group", value });
        summary = value.summary; valueEpoch = value.epoch;
      } catch (groupErr) {
        if (activeLogin?.() === false) return undefined;
        try {
          const value = activeLogin === null ? await fetchRequirement(groupId) : await fetchRequirement(groupId, activeLogin);
          if (value === STALE_CONTROL_READ || !stillCurrent(value.epoch)) return undefined;
          storeRequirement(value);
          summary = value.summary; valueEpoch = value.epoch;
        } catch (requirementErr) {
          // Review 1: only a group both reads say does not exist is remembered as missing; a blip, a 5xx or a 423 is not,
          // so the next path that needs the group reads it again.
          const notFound = (err: unknown): boolean => { const refusal = controlFailureFrom(err); return refusal.status === 404 && refusal.code === "group-not-found"; };
          if (notFound(groupErr) && notFound(requirementErr)) {
            if (byIdMissed.current.epoch !== epoch) byIdMissed.current = { epoch, ids: new Set() };
            byIdMissed.current.ids.add(groupId);
          }
          return undefined;
        }
      }
      if (summary.archived === true) dispatchControl({ type: "terminal-groups", epoch: valueEpoch, groups: [summary], complete: false });
      return summary;
    })().finally(() => byIdReads.current.delete(groupId));
    byIdReads.current.set(groupId, read);
    return read;
  };

  const finishQuotedRecovery = async (command: UncertainCommand, answer: Extract<ControlAnswer, { kind: "answered" }>): Promise<number | null> => {
    const refusal = answer.status < 400 ? null : refusalFromAnswer(answer);
    releasePendingQuote(command);
    persistRecovery(command, false);
    dispatchControl({ type: "command-resolved", value: command });
    if (ownsFeedback(command)) dispatchControl(refusal === null ? { type: "command-succeeded", place: "group", groupId: command.groupId }
      : { type: "refusal", place: "group", groupId: command.groupId, value: refusal });
    if (command.recoveryOrigin === "requirement") {
      recordRequirementRefusal(command, refusal);
      await readRequirement(command.groupId, undefined, error => recordRequirementRefusal(command, error, true));
    } else await readControlGroup(command.groupId);
    return refusal === null ? (answer.body as CommandSuccessV1).commandRevision : null;
  };

  /**
   * A command the browser lost the answer to is looked up, never re-issued: the
   * ledger dedupes on the whole raw envelope, so a fresh id would be a second
   * intent -- possibly a second execution -- rather than a retry of this one.
   */
  const resolveUncertain = async (command: UncertainCommand, explicit = false): Promise<void> => {
    const id = receiptKey(command);
    const quotedRunId = quotedRecoveryRun(command), quoted = quotedRunId !== undefined;
    if ((!explicit && (command.parked || closedLookups.current.has(id))) || resolving.current.has(id)
      || postingRecovery.current.has(id) || (quoted && command.recoveryAccountId !== undefined && command.recoveryAccountId !== authNow.current?.user.id)) return;
    resolving.current.add(id);
    const lookupAuth = authNow.current, lookupScope = scopeKeyNow.current;
    const result = await recoverUncertainCommand(command.groupId, command.commandId, activeLogin ?? undefined, quotedRunId);
    resolving.current.delete(id);
    if (activeLogin?.() === false || (activeLogin === null && lookupAuth !== authNow.current)) return;
    if (result.kind === "missing-group") {
      closedLookups.current.add(id);
      dispatchControl({ type: "command-parked", value: command, reason: "group-missing" });
      return;
    }
    if (result.kind === "unresolved" || (quoted && result.kind === "absent")) {
      // Missing is not proof that a submitted accounting command cannot still arrive., so the command is still unresolved: keep the id
      // for the next tick and show why this round could not conclude.
      closedLookups.current.delete(id);
      if (explicit) dispatchControl({ type: "command-resumed", value: command });
      dispatchControl({ type: "command-lookup-failed", value: command, refusal: result.refusal });
      return;
    }
    closedLookups.current.add(id);
    if (quoted && result.kind === "found") {
      await finishQuotedRecovery(command, { kind: "answered", status: result.lookup.originalStatus, body: result.lookup.body });
      return;
    }
    // A retained answer resolves the original identity even after its owner leaves the list. A detail refresh
    // must not gate the receipt or require a full list read. An absent result is typed only for an existing group.
    dispatchControl({ type: "command-resolved", value: command });
    const place = command.importPlan === true ? ("import" as const) : ("group" as const);
    const succeeded = result.kind === "found" && result.lookup.originalStatus < 400;
    const refusal = result.kind === "absent" ? result.refusal : succeeded ? null
      : refusalFromAnswer({ kind: "answered", status: result.lookup.originalStatus, body: result.lookup.body });
    if (succeeded) {
      if (isTerminalCardVerb(command.verb)) taskHistory.current?.localChange(command.groupId);
      dispatchControl({ type: "command-succeeded", place, groupId: command.groupId });
    }
    if (refusal !== null) dispatchControl({ type: "refusal", place, groupId: command.groupId, value: refusal });
    const expectedEpoch = controlNow.current.epoch ?? controlConfig?.epoch;
    const current = (epoch?: string) => lookupAuth === authNow.current && lookupScope === scopeKeyNow.current
      && (controlNow.current.epoch ?? controlConfig?.epoch) === expectedEpoch && (epoch === undefined || epoch === expectedEpoch);
    // #646e spec §3 item 4: open ∪ terminal.
    let group: ControlSummaryV1["groups"][number] | undefined = groupSummaryOf(controlNow.current, command.groupId);
    if (group === undefined && summaryPoll.current !== null) {
      // At reload the poll can have returned before React commits it. Its result may classify a detail, but the
      // receipt above is already applied, including if the poll fails or never arrives.
      const polled = await summaryPoll.current.catch(() => null);
      if (polled !== null && current(polled.epoch)) group = polled.groups.find((candidate) => candidate.groupId === command.groupId);
    }
    // §7.7: an archive whose answer was lost has left the open set; its group is read by id rather than skipped.
    // An import's group is read only after its success (spec 2026-10-08 §2.2(d)), so it is not read by id here.
    let readById = false;
    if (group === undefined && command.importPlan !== true && current()) {
      group = await loadGroupById(command.groupId);
      readById = group !== undefined;
    }
    if (group === undefined || !current()) return;
    const stored = group.storedState ?? group.state;
    const requirement = stored === "clarifying" || group.requirement !== undefined;
    if (requirement) {
      if (requirementNow.current === null && ownsFeedback(command)) setRequirementRefusal(refusal); // Legacy unselected lookup feedback.
      recordRequirementRefusal(command, refusal);
      await readRequirement(command.groupId, current);
    }
    // A group just read by id (after the lookup) is already the view this read would bring.
    if (current() && !readById && stored !== "clarifying" && (succeeded || requirement || command.verb === "recovery-retry")) await readControlGroup(command.groupId, current);
  };

  const postQuotedRecovery = async (command: UncertainCommand, replay: boolean): Promise<number | null> => {
    const runId = quotedRecoveryRun(command), revision = command.recoveryRevision, id = receiptKey(command);
    if (runId === undefined || revision === undefined || !Number.isSafeInteger(revision) || revision < 0 || postingRecovery.current.has(id)
      || resolving.current.has(id) || activeLogin?.() === false || command.recoveryAccountId !== authNow.current?.user.id
      || (replay && quotedCommands.get(command.groupId)?.get(runId) !== command.commandId)) return null;
    postingRecovery.current.add(id);
    setPendingQuote(command, runId);
    persistRecovery(command, true);
    if (!replay) dispatchControl({ type: "command-uncertain", value: command });
    const action = { verb: "recovery-retry", groupId: command.groupId, expectedRevision: revision, payload: command.payload } as ControlAction;
    const auth = authNow.current;
    const answer = await sendControlCommand(controlCommandPath(action), commandEnvelope(command.commandId, action), activeLogin ?? undefined, { groupId: command.groupId, runId, accountId: command.recoveryAccountId })
      .finally(() => postingRecovery.current.delete(id));
    if (activeLogin?.() === false || (activeLogin === null && auth !== authNow.current)) return null;
    if (replay && (answer.kind === "uncertain" || answer.status >= 400)) {
      // A transit refusal to a replay cannot disprove the original write. Read its retained result.
      await resolveUncertain(command, true);
      return null;
    }
    if (answer.kind === "answered") return finishQuotedRecovery(command, answer);
    dispatchControl({ type: "command-lookup-failed", value: command, refusal: answer.refusal });
    return null;
  };

  /**
   * Send one intent. Whatever the ledger says afterwards is read, not inferred here. Answers the commandRevision a
   * success carries, or null when the command did not succeed (refused, or its outcome unknown).
   */
  const sendControl = async (action: ControlAction, sent?: { uncertain: boolean }, checkedOwner?: GroupSummaryV1, origin?: "requirement"): Promise<number | null> => {
    const runId = quotedRecoveryRun(action);
    if (activeLogin?.() === false || (runId !== undefined && pendingQuote(action.groupId, runId))) return null;
    const commandId = nextCommandId();
    const command: UncertainCommand = { groupId: action.groupId, commandId, verb: action.verb, payload: action.payload,
      ...(action.verb === "import-plan" ? { importPlan: true } : {}) };
    feedbackOwners.set(action.groupId, commandId);
    if (runId !== undefined) return postQuotedRecovery({ ...command, recoveryRevision: action.expectedRevision,
      recoveryOrigin: origin ?? "group", recoveryAccountId: authNow.current?.user.id }, false);
    // N1 spec §11.2: a requirement's details come from its own view; a clarifying group has no group view (DR25).
    const archiveVerb = action.verb === "archive-group" || action.verb === "unarchive-group" || action.verb === "close-group" || action.verb === "unclose-group";
    // #646e spec §3 item 4: open ∪ terminal; the verbs that judge their owner read it by id when both miss.
    const owner = checkedOwner ?? (groupSummaryOf(controlNow.current, action.groupId)
      ?? (archiveVerb || action.verb === "recovery-retry" || action.verb === "handoff-stop" || action.verb === "set-limit" ? await loadGroupById(action.groupId) : undefined));
    if (activeLogin?.() === false) return null;
    const requirementArchive = (action.verb === "archive-group" || action.verb === "unarchive-group" || action.verb === "close-group" || action.verb === "unclose-group") && owner?.requirement !== undefined;
    const requirementVerb = action.verb.startsWith("requirement-") || requirementArchive
      || ((action.verb === "recovery-retry" || action.verb === "handoff-stop" || action.verb === "set-limit") && owner?.state === "clarifying");
    // Spec 2026-10-08 §2.2(d): an import's refusal is shown in the import form, every other command's in its group.
    const requirementFeedback = (refusal: ControlRefusal | null) => {
      if (action.verb === "requirement-open") setRequirementRefusal(refusal);
      else recordRequirementRefusal(command, refusal);
    };
    const place = command.importPlan === true ? ("import" as const) : ("group" as const);
    dispatchControl({ type: "command-uncertain", value: command });
    // Spec §5: an answer that arrives after the scope changed may fill the cache, but must not reopen a detail.
    const scopeAtSend = scopeKeyNow.current;
    const navigationAtSend = navigationSeq.current;
    const groupAtSend = groupSelection.current, requirementAtSend = requirementSelection.current;
    const answer = await sendControlCommand(controlCommandPath(action), commandEnvelope(commandId, action), activeLogin ?? undefined);
    if (activeLogin?.() === false) return null; // The original ID stays durable for a later lookup.
    if (answer.kind === "uncertain") {
      // The id stays where it is: sessionStorage keeps it across a reload, and the
      // next tick looks it up. The page shows that the outcome is unknown.
      dispatchControl({ type: "refusal", place, groupId: action.groupId, value: answer.refusal });
      if (requirementVerb) requirementFeedback(answer.refusal);
      // #355 review (minor 4): the caller that asks is told the null is an unknown outcome, not a refusal.
      if (sent !== undefined) sent.uncertain = true;
      return null;
    }
    dispatchControl({ type: "command-resolved", value: command });
    // A success clears the refusal shown where the person acted; another group's stays (spec 2026-10-08 §2.2(d)).
    if (answer.status < 400) {
      if (archiveVerb) taskHistory.current?.localChange(action.groupId);
      dispatchControl({ type: "command-succeeded", place, groupId: action.groupId });
    }
    // Review-exit spec 2026-11-05 §3.4 (D4): a start at the cap is queued; the group view says how many go first.
    const queued = startQueuedEvent(action.groupId, answer.status, answer.body);
    if (queued !== null) dispatchControl(queued);
    // Loop plans spec §4.2: a loop draft is the person's own data, cleared only once set-task-loop succeeded.
    if (answer.status < 400 && action.verb === "set-task-loop") dispatchControl({ type: "draft", key: loopDraftKey(action.groupId, action.taskId), text: "" });
    if (answer.status >= 400) {
      const refusal = refusalFromAnswer(answer);
      dispatchControl({ type: "refusal", place, groupId: action.groupId, value: refusal });
      // The server re-resolved at confirm time and got another hash (changed), or found a slot it refuses
      // (rejected, wave 4 M-1): either way the preview on screen is void and must not be sent again.
      if (refusal.code === "agent-selection-changed" || refusal.code === "agent-selection-rejected") rereadPreview(action.groupId, 0);
    }
    if (requirementVerb) requirementFeedback(answer.status >= 400 ? refusalFromAnswer(answer) : null);
    if (requirementVerb) setRequirementKept(keptForDeliveryOf(action.groupId, answer.status, answer.body));
    // Tester #63: an archived group or requirement leaves the list it was opened from, so its open detail closes with it;
    // "Show archived" brings both back. Not after a scope change: that already closed every detail (scopeKey effect).
    // The URL follows only when it names that group, so an archive from the Board or a list stays on its page.
    // Tester #355: a closed group leaves the list the same way.
    if (answer.status < 400 && (action.verb === "archive-group" || action.verb === "close-group")
      && scopeKeyNow.current === scopeAtSend) {
      const shown = routeNow.current;
      const ownsNavigation = navigationSeq.current === navigationAtSend;
      if (selectedGroupNow.current === action.groupId && groupSelection.current === groupAtSend) {
        setSelectedGroup(null);
        if (ownsNavigation && shown.kind === "group" && shown.groupId === action.groupId) {
          navigationSeq.current++;
          navigate({ kind: "section", section: "tasks" }, { replace: true });
        }
      }
      if (requirementNow.current === action.groupId && requirementSelection.current === requirementAtSend) {
        setSelectedRequirement(null);
        if (ownsNavigation && shown.kind === "requirement" && shown.groupId === action.groupId) {
          navigationSeq.current++;
          navigate({ kind: "section", section: "requirements" }, { replace: true });
        }
      }
    }
    // A refused open made no group: reading it would only replace the refusal on screen with group-not-found.
    if (requirementVerb && (action.verb !== "requirement-open" || answer.status < 400)) {
      if (action.verb === "requirement-open" && scopeKeyNow.current === scopeAtSend && navigationSeq.current === navigationAtSend) setSelectedRequirement(action.groupId);
      await readRequirement(action.groupId);
    }
    // Accept turns the group into a plan group: Task control reads it from here on.
    // A refused import made no group either (mirrors the requirement-open guard above).
    if (place === "import" && answer.status >= 400) return null;
    if (!requirementVerb || (requirementArchive && (owner?.storedState ?? owner?.state) !== "clarifying") || (action.verb === "requirement-draft-accept" && answer.status < 400)) await readControlGroup(action.groupId);
    return answer.status < 400 ? (answer.body as CommandSuccessV1).commandRevision : null;
  };

  /**
   * W5 (human ruling H16: no manual step): one control's commands, in order. Each after the first is sent at the
   * commandRevision the previous success returned -- the group's revision right after it, not the last poll's -- and
   * the first that does not succeed stops the rest; its refusal shows as any refusal does.
   */
  const sendControlSequence = async (actions: ControlAction[]): Promise<void> => {
    let revision: number | null = null;
    for (const [index, action] of actions.entries()) {
      revision = await sendControl(index === 0 ? action : { ...action, expectedRevision: revision! });
      if (revision === null) return;
    }
  };

  /** The stored state on a history card is a hint; the current detail still owns the destination. */
  const readHistoryOwner = async (card: TaskHistoryCard, current: () => boolean) => {
    const readRequirementOwner = () => fetchRequirement(card.groupId, current);
    if (card.storedState === "clarifying") {
      const requirement = await readRequirementOwner();
      if (requirement === STALE_CONTROL_READ || (requirement.summary.storedState ?? requirement.summary.state) === "clarifying") return requirement;
    }
    try { return await fetchControlGroup(card.groupId, current); }
    catch (error) {
      if (!current() || controlFailureFrom(error).code !== "requirement-not-split") throw error;
      return readRequirementOwner();
    }
  };

  const openHistoryCard = async (card: TaskHistoryCard, opening: TaskHistoryOpening): Promise<void> => {
    const request = ++navigationSeq.current;
    const epoch = control.epoch;
    const current = () => navigationSeq.current === request && controlNow.current.epoch === epoch
      && taskHistory.current === opening && (activeLogin?.() ?? true);
    try {
      const detail = await readHistoryOwner(card, current);
      if (detail === STALE_CONTROL_READ || !current()) return;
      if (detail.epoch !== epoch || detail.summary.groupId !== card.groupId || detail.summary.repoId !== card.repoId) return;
      setOverviewFocus(null);
      if (detail.schema === "orca-requirement-view-v1") {
        storeRequirement(detail);
        setSelectedRequirement(card.groupId);
        navigate({ kind: "requirement", section: "requirements", groupId: card.groupId });
      } else {
        dispatchControl({ type: "group", value: detail });
        setSelectedGroup(card.groupId);
        navigate({ kind: "group", section: "tasks", groupId: card.groupId, region: null, taskId: null });
      }
    } catch (error) {
      if (current()) dispatchControl({ type: "group-read-failed", groupId: card.groupId, value: controlFailureFrom(error) });
    }
  };

  /**
   * Card actions read the exact owner at click time; a stale card cannot submit its old revision. Tester #357: answers how
   * it went, for the list's bulk toolbar (skipped: the group is already as the verb would set it, or changed under the click).
   */
  const sendGroupCardAction = async (groupId: string, verb: GroupCardVerb, repoId: string, bulk = false): Promise<BulkOutcome> => {
    try {
      const scopeAtClick = scopeKeyNow.current;
      const sourceAtClick = sourceIdentityNow.current;
      // #646e spec §3 item 4: a card on a terminal surface is a terminal group: open ∪ terminal, else read by id.
      const ownerOf = (): GroupSummaryV1 | undefined => groupSummaryOf(controlNow.current, groupId);
      const historyCard = displayedHistory?.snapshot().cards.find(card => card.groupId === groupId);
      const summaryOwner = historyCard === undefined ? ownerOf() ?? await loadGroupById(groupId) : undefined;
      if ((historyCard?.repoId ?? summaryOwner?.repoId) !== repoId) return "skipped";
      const epoch = control.epoch;
      const current = () => (activeLogin?.() ?? true) && controlNow.current.epoch === epoch
        && (historyCard === undefined ? scopeAtClick === scopeKeyNow.current && sourceAtClick === sourceIdentityNow.current
          : bulk || taskHistory.current === displayedHistory);
      const clarifying = (summaryOwner?.storedState ?? summaryOwner?.state) === "clarifying";
      const fresh = historyCard !== undefined ? await readHistoryOwner(historyCard, current)
        : clarifying ? await fetchRequirement(groupId, current) : await fetchControlGroup(groupId, current);
      if (fresh === STALE_CONTROL_READ || !current() || fresh.epoch !== epoch || fresh.summary.groupId !== groupId || fresh.summary.repoId !== repoId) return "skipped";
      // Tester #355: the mark's kind decides; archive and close each convert the other kind (human ruling 「同意允许互转」).
      const kind = fresh.summary.archived === true ? (fresh.summary as { archiveKind?: "archived" | "closed" }).archiveKind ?? "archived" : null;
      const already = verb === "archive-group" ? kind === "archived" : verb === "close-group" ? kind === "closed"
        : verb === "unarchive-group" ? kind !== "archived" : kind !== "closed";
      if (already) return "skipped";
      // A project/auth/epoch change during the GET invalidates this click. The ledger judges all remaining archive guards.
      if (historyCard === undefined && ownerOf()?.repoId !== repoId) return "skipped";
      if (fresh.schema === "orca-requirement-view-v1") storeRequirement(fresh);
      else dispatchControl({ type: "group", value: fresh });
      const sent = { uncertain: false };
      const revision = await sendControl({ verb, groupId, expectedRevision: fresh.summary.commandRevision, payload: {} }, sent, fresh.summary);
      return revision !== null ? "succeeded" : sent.uncertain ? "uncertain" : "refused";
    } catch (err) {
      dispatchControl({ type: "refusal", place: "group", groupId, value: controlFailureFrom(err) });
      return "refused";
    }
  };

  /**
   * Spec 2026-10-15 §5 (R3, R4): one installation's models; ccloop's own cache serves a read, `refresh` (owner) re-probes.
   * Each read spawns ccloop and the page re-reads the agents table whenever it comes back into view, so a background read
   * (`refresh` false) is skipped while one is in flight, and a list already on screen stays there until its answer lands.
   * An owner's Refresh always reads. Only the newest read of an installation is applied.
   */
  const loadModels = async (id: string, refresh: boolean): Promise<void> => {
    if (!refresh && modelsInFlight.current[id] === true) return;
    const seq = (modelsSeq.current[id] ?? 0) + 1;
    modelsSeq.current[id] = seq;
    modelsInFlight.current[id] = true;
    setAgentModels((all) => (all[id]?.state === "ready" ? all : { ...all, [id]: { state: "loading" } }));
    let next: ModelListState;
    try {
      next = { state: "ready", view: await fetchAgentModels(id, refresh) };
    } catch (err) {
      const refusal = controlFailureFrom(err);
      const parsed = refusal.code === "ccloop-failed" ? codeAndDetail(refusalDetail(refusal)) : { code: refusal.code, detail: "" };
      next = { state: "unavailable", ...parsed };
    }
    if (modelsSeq.current[id] !== seq) return;
    modelsInFlight.current[id] = false;
    setAgentModels((all) => ({ ...all, [id]: next }));
  };
  /**
   * Read the installation table and this operator's defaults. Wave 4 review I-1, ruling review R17: a read that
   * failed is retried on AGENT_RETRY_DELAYS_MS while the page is visible (when `retry`), then by the operator.
   */
  const loadAgents = async (retry: boolean): Promise<void> => {
    try {
      const table = await fetchAgentsView();
      const preferences = await fetchAgentPreferences();
      setAgents(table);
      for (const row of table.installations) if (row.kind === "omp" || row.kind === "codex") void loadModels(row.id, false);
      setAgentPreferences(preferences);
      try { setAgentInstallations(await fetchAgentInstallationState()); } catch { setAgentInstallations(null); }
      agentsRetries.current = 0;
      setAgentsRetry(null);
    } catch (err) {
      const refusal = controlFailureFrom(err);
      // The amber no-port note already says this, so it is not a panel alert (taste round 2, H1-b).
      if (refusal.code !== "control-port-unconfigured") dispatchControl({ type: "refusal", place: "panel", groupId: null, value: refusal });
      setAgentsFailure(refusal.code);
      // An unconfigured port stays so until the panel restarts: nothing to retry.
      if (!retry || controlConfig?.executionPort !== "configured") return;
      clearTimeout(agentsTimer.current);
      if (pageHidden()) { setAgentsRetry({ state: "paused" }); return; }
      const attempt = agentsRetries.current;
      if (attempt >= AGENT_RETRY_DELAYS_MS.length) { setAgentsRetry({ state: "stopped" }); return; }
      agentsRetries.current = attempt + 1;
      const delayMs = AGENT_RETRY_DELAYS_MS[attempt]!;
      setAgentsRetry({ state: "waiting", attempt: attempt + 1, delayMs });
      agentsTimer.current = setTimeout(() => {
        if (pageHidden()) { setAgentsRetry({ state: "paused" }); return; }
        void loadAgents(true);
      }, delayMs);
    }
  };

  /**
   * Ruling review R17 (d): the open preview is read again after the next backoff delay -- without dropping the one
   * on screen, which cannot be confirmed anyway (its hash is null) and shows which slot is waiting.
   */
  const schedulePreviewRetry = (): void => {
    clearTimeout(previewTimer.current);
    if (pageHidden()) { setPreviewRetry({ state: "paused" }); return; }
    const attempt = previewRetries.current;
    if (attempt >= AGENT_RETRY_DELAYS_MS.length) { setPreviewRetry({ state: "stopped" }); return; }
    previewRetries.current = attempt + 1;
    const delayMs = AGENT_RETRY_DELAYS_MS[attempt]!;
    setPreviewRetry({ state: "waiting", attempt: attempt + 1, delayMs });
    previewTimer.current = setTimeout(() => {
      if (pageHidden()) { setPreviewRetry({ state: "paused" }); return; }
      setPreviewNonce((value) => value + 1);
    }, delayMs);
  };
  /** A new round: no retry pending, none spent. */
  const resetPreviewRetries = (): void => {
    clearTimeout(previewTimer.current);
    previewRetries.current = 0;
    setPreviewRetry(null);
  };
  /** The operator's Re-read (R17 c): a fresh round of retries, the table and preferences again if they are missing. */
  const manualReread = (groupId: string): void => {
    resetPreviewRetries();
    clearTimeout(agentsTimer.current);
    agentsRetries.current = 0;
    setAgentsRetry(null);
    rereadPreview(groupId, 0);
  };

  /** Drop a group's preview, so no confirm can carry it, and read it again after `delayMs`. */
  const rereadPreview = (groupId: string, delayMs: number): void => {
    // Wave 4 review I-1: without the table or the preferences no preview is read at all, so read them first.
    if (agents === null || agentPreferences === null) void loadAgents(false);
    setPreviews((prior) => {
      const next = { ...prior };
      delete next[groupId];
      return next;
    });
    if (delayMs === 0) setPreviewNonce((value) => value + 1);
    else setTimeout(() => setPreviewNonce((value) => value + 1), delayMs);
  };

  // Settings feedback is display-only, keyed by the actual owner; unrelated panel refusals never enter it.
  const [settingsRefusals, setSettingsRefusals] = useState<Record<string, { epoch: string | null; refusal: ControlRefusal | null }>>({});
  const settingsSeq = useRef<Record<string, number>>({});
  const beginSettingsSave = (scope: string): { seq: number; epoch: string | null } => {
    const seq = (settingsSeq.current[scope] ?? 0) + 1;
    settingsSeq.current[scope] = seq;
    return { seq, epoch: controlNow.current.epoch };
  };
  const showSettingsAnswer = (scope: string, request: { seq: number; epoch: string | null }, answer: ControlAnswer): void => {
    if (settingsSeq.current[scope] !== request.seq || controlNow.current.epoch !== request.epoch) return;
    const refusal = answer.kind === "uncertain" ? answer.refusal : answer.status >= 400 ? refusalFromAnswer(answer) : null;
    setSettingsRefusals((current) => ({ ...current, [scope]: { epoch: controlNow.current.epoch, refusal } }));
  };
  const settingsRefusal = (scope: string): ControlRefusal | null => {
    const feedback = settingsRefusals[scope];
    return feedback?.epoch === control.epoch ? feedback.refusal : null;
  };

  /** Name the choice under the revision it was read at; whatever the server says is read back, not assumed. */
  const sendWorkspaceMode = async (repoId: string, mode: "worktree" | "clone", expectedRevision: number): Promise<void> => {
    const scope = `@repository:${repoId}`;
    const request = beginSettingsSave(scope);
    const answer = await sendControlCommand(workspaceModePath(repoId), { commandId: nextCommandId(), expectedRevision, payload: { workspaceMode: mode } });
    showSettingsAnswer(scope, request, answer);
    if (answer.kind === "uncertain") dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: answer.refusal });
    else if (answer.status >= 400) dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: refusalFromAnswer(answer) });
    await readWorkspace(repoId); // a failed read leaves the refusal above to say why
  };

  /** Integration spec §3.1: name the repository's scheme under the revision it was read at; the answer is read back. */
  const sendRepositoryIntegration = async (repoId: string, scheme: IntegrationSchemeV1, expectedRevision: number): Promise<void> => {
    const scope = `@repository:${repoId}`;
    const request = beginSettingsSave(scope);
    const answer = await sendIntegrationScheme(repoId, scheme, expectedRevision);
    showSettingsAnswer(scope, request, answer);
    if (answer.kind === "uncertain") dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: answer.refusal });
    else if (answer.status >= 400) dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: refusalFromAnswer(answer) });
    await readIntegration(repoId);
  };

  /**
   * Working-tree delivery spec §4.2 item 1: the first-use question's project command. As sendRepositoryIntegration, and it
   * answers the caller: null when applied, else the refusal's code ("uncertain" when the outcome is unknown).
   */
  const chooseProjectDelivery = async (repoId: string, scheme: IntegrationSchemeV1, expectedRevision: number): Promise<string | null> => {
    const scope = `@repository:${repoId}`;
    const answer = await sendIntegrationScheme(repoId, scheme, expectedRevision);
    const code = answer.kind === "uncertain" ? "uncertain" : answer.status >= 400 ? refusalFromAnswer(answer).code : null;
    if (answer.kind === "uncertain") dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: answer.refusal });
    else if (answer.status >= 400 && code !== "no-op-command") dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: refusalFromAnswer(answer) });
    await readIntegration(repoId);
    return code;
  };

  /** Name the operator's new defaults under the revision they were read at; whatever the server says is read back. */
  const sendAgentPreferences = async (preferences: OperatorPreferencesV1, expectedRevision: number): Promise<void> => {
    if (agentPreferences === null) return;
    const scope = `@operator:${agentPreferences.operatorId}`;
    // Review P5: the payload is { preferences } only; the revision travels in the envelope.
    const request = beginSettingsSave(scope);
    const answer = await sendControlCommand(AGENT_PREFERENCES_PATH, { commandId: nextCommandId(), expectedRevision, payload: { preferences } });
    showSettingsAnswer(scope, request, answer);
    if (answer.kind === "uncertain") dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: answer.refusal });
    else if (answer.status >= 400) dispatchControl({ type: "refusal", place: "panel", groupId: scope, value: refusalFromAnswer(answer) });
    try { setAgentPreferences(await fetchAgentPreferences()); } catch { /* the refusal above already says why */ }
  };

  /** Spec 2026-10-20 §3.3: the owner's Refresh versions, then the table and the detection state read again. */
  const refreshVersions = async (): Promise<void> => {
    setAgentUpdateBusy(true);
    try { await refreshAgentVersions(); setAgentUpdateNotice(null); }
    catch (error) { setAgentUpdateNotice(controlFailureFrom(error).message); }
    await loadAgents(false);
    setAgentUpdateBusy(false);
  };
  const detectInstallationUpdates = async (): Promise<void> => {
    setAgentUpdateBusy(true);
    try {
      await detectAgentInstallations();
      setAgentInstallations(await fetchAgentInstallationState());
      setAgentUpdateNotice(null);
    } catch (error) { setAgentUpdateNotice(controlFailureFrom(error).message); }
    finally { setAgentUpdateBusy(false); }
  };
  const applyInstallationUpdates = async (acceptedChangeIds: string[]): Promise<void> => {
    const view = agentInstallations, preview = view?.preview;
    if (!view || !preview || acceptedChangeIds.length === 0) return;
    setAgentUpdateBusy(true);
    const commandId = nextCommandId();
    const envelope = { commandId, expectedRevision: view.revision,
      payload: { previewId: preview.previewId, baseTableHash: preview.baseTableHash, acceptedChangeIds: [...acceptedChangeIds].sort() } };
    setLocalPendingUpdate(envelope); writePendingAgentUpdate(browserSession(), envelope);
    const answer = await sendControlCommand(AGENT_UPDATE_PATH, envelope);
    if (answer.kind === "uncertain") setAgentUpdateNotice(`${answer.refusal.message} (${commandId})`);
    else if (answer.status >= 400) { setLocalPendingUpdate(null); writePendingAgentUpdate(browserSession(), null); setAgentUpdateNotice(refusalFromAnswer(answer).message); }
    else {
      setLocalPendingUpdate(null); writePendingAgentUpdate(browserSession(), null);
      setAgentUpdateNotice(null);
      await loadAgents(false);
    }
    try { setAgentInstallations(await fetchAgentInstallationState()); } catch { /* old view remains visible */ }
    setAgentUpdateBusy(false);
  };
  const retryPendingInstallationUpdate = async (): Promise<void> => {
    const pending = agentInstallations?.pendingCommand;
    const local = localPendingUpdate;
    if (!pending && !local) return;
    setAgentUpdateBusy(true);
    if (!pending && local && agentPreferences) {
      const result = await recoverUncertainCommand(`@operator:${agentPreferences.operatorId}`, local.commandId);
      if (result.kind === "found" || result.kind === "absent") {
        setLocalPendingUpdate(null); writePendingAgentUpdate(browserSession(), null);
        setAgentUpdateNotice(result.kind === "absent" ? result.refusal.message
          : result.lookup.originalStatus >= 400 ? refusalFromAnswer({ kind: "answered", status: result.lookup.originalStatus, body: result.lookup.body }).message : null);
        if (result.kind === "found" && result.lookup.originalStatus < 300) await loadAgents(false);
      } else setAgentUpdateNotice(result.refusal.message);
      setAgentUpdateBusy(false);
      return;
    }
    if (!pending) { setAgentUpdateBusy(false); return; }
    const answer = await sendControlCommand(AGENT_UPDATE_PATH, {
      commandId: pending.commandId, expectedRevision: pending.expectedRevision, payload: pending.payload,
    });
    if (answer.kind === "uncertain") setAgentUpdateNotice(`${answer.refusal.message} (${pending.commandId})`);
    else if (answer.status >= 400) { setAgentUpdateNotice(refusalFromAnswer(answer).message); setLocalPendingUpdate(null); writePendingAgentUpdate(browserSession(), null); }
    else { setAgentUpdateNotice(null); setLocalPendingUpdate(null); writePendingAgentUpdate(browserSession(), null); await loadAgents(false); }
    try { setAgentInstallations(await fetchAgentInstallationState()); } catch { /* retain command for another explicit retry */ }
    setAgentUpdateBusy(false);
  };

  const readControlConfig = async (): Promise<void> => {
    setControlConfigFailed(false);
    try {
      setControlConfig(await fetchControlConfig());
    } catch {
      setControlConfig(null);
      setControlConfigFailed(true);
    }
  };
  useEffect(() => { void readControlConfig(); }, []);
  /**
   * Tester #77 (Board), extended to Tasks and Requirements: not there yet is not "not available". That is said only after a
   * read failed -- the config read, or the poll that follows it -- with a way to ask again; reading the config again restarts
   * that poll. Until then the pane reads neutrally.
   */
  const controlLoadState = (loading: "control.loading" | "control.loadingBoard"): JSX.Element =>
    controlConfigFailed || (controlConfig !== null && control.panelRefusal !== null)
      ? <div className="empty"><p>{t("control.unavailable")}</p>
        {/* Tester #298 (follow-up J): the refusal that made the read fail, so a 423 names its group and run instead of nothing. */}
        {controlConfig !== null && control.panelRefusal !== null && <RefusalNotice refusal={control.panelRefusal} testId="control-load-refusal" />}
        <button type="button" onClick={() => { void readControlConfig(); }}>{t("control.retryRead")}</button></div>
      : <p className="empty" role="status">{t(loading)}</p>;

  useEffect(() => {
    if (controlConfig === null) return;
    // A command id that survived the reload is resolved before anything else reads.
    for (const command of controlNow.current.uncertainCommandIds) void resolveUncertain(command);
    // Tester #393(c): a hidden tab polls nothing; coming back reads once, then the timer resumes.
    const tick = (): void => { if (!pageHidden()) void readControlTick(); };
    tick();
    const timer = setInterval(tick, CONTROL_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [controlConfig]);


  /**
   * #646e spec §3 item 4, §7.6: the render-time lookups (an uncertain command's owner, a recovery blocker's group, the open
   * group's prerequisites) that miss open ∪ terminal are read by id here, in an effect, never from the render.
   */
  const missingIds = control.epoch === null ? "" : (() => {
    const wanted = new Set<string>();
    // An uncertain command's owner is not wanted here: a command in flight may be creating its group, and a lost answer's
    // lookup reads its group by id itself (resolveUncertain).
    for (const blocker of control.recovery?.blockers ?? []) if (blocker.groupId !== "") wanted.add(blocker.groupId);
    const queue = [...((selectedGroup === null ? undefined : control.canonical[selectedGroup])?.summary.dependsOn ?? [])];
    while (queue.length > 0) {
      const groupId = queue.shift()!;
      if (wanted.has(groupId)) continue;
      wanted.add(groupId);
      queue.push(...(groupSummaryOf(control, groupId)?.dependsOn ?? []));
    }
    const missed = byIdMissed.current.epoch === control.epoch ? byIdMissed.current.ids : new Set<string>();
    return [...wanted].filter((groupId) => groupSummaryOf(control, groupId) === undefined && !missed.has(groupId)
      && !(groupId in control.unreadable) && !(groupId in (control.terminalUnreadable ?? {}))).sort().join("\0");
  })();
  // Review 1: asked again each tick (a new recovery view) while still missing; only a group-not-found is remembered.
  useEffect(() => {
    if (missingIds !== "") for (const groupId of missingIds.split("\0")) void loadGroupById(groupId);
  }, [missingIds, control.recovery]);

  // Project switcher spec D2, project registry spec §7: the stored (or current) choice while it is still listed, else
  // the first project. Re-read after an add or rename and whenever the window regains focus (another tab may have
  // added one). A failed read leaves no choice: every section acts on the first repository as before.
  /** §9.3: a route waits for the project list too (its scope decides "another project"); true once the first read settled. */
  const [projectsRead, setProjectsRead] = useState(false);
  const readProjects = useCallback((): Promise<void> => fetchProjects().then(
    (answer) => {
      setProjectsAnswer(answer);
      setProject((current) => pickProject(answer.projects, current ?? readProject(browserStorage())));
      setProjectsRead(true);
    },
    () => { setProjectsAnswer(null); setProject(null); setProjectsRead(true); },
  ), []);
  useEffect(() => { void readProjects(); }, [readProjects]);
  useEffect(() => {
    const onFocus = (): void => { void readProjects(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [readProjects]);
  const rereadAfterProjectChange = async (): Promise<void> => {
    await readProjects();
    try { setControlConfig(await fetchControlConfig()); } catch { /* keep the config already on screen */ }
  };
  const chooseProject = (projectKey: string): void => {
    if (projectKey !== project || projectView === "all") { navigationSeq.current++; leaveTasks(); }
    setFrom(null);
    setProject(projectKey);
    setProjectView("project");
    writeProject(browserStorage(), projectKey);
    writeProjectView(browserStorage(), "project");
  };
  const chooseAll = (): void => {
    if (projectView !== "all") { navigationSeq.current++; leaveTasks(); }
    setProjectView("all");
    writeProjectView(browserStorage(), "all");
  };
  // "All projects" needs two or more projects: a stored "all" over a shorter list is normalised to "project".
  const projectCount = projectsAnswer?.projects.length ?? null;
  useEffect(() => {
    if (projectCount === null || allowsAll(projectCount) || projectView !== "all") return;
    setProjectView("project");
    writeProjectView(browserStorage(), "project");
  }, [projectCount, projectView]);
  // The scope the lists are filtered by (spec §3, §5).
  const scope = groupScope(projectsAnswer, project, projectView);
  const taskKind = taskFilter === "closed" || taskFilter === "archived" ? taskFilter : null;
  const taskRepo = scope.kind === "all" ? null : scope.kind === "project" && scope.repoId !== null ? scope.repoId : undefined;
  const taskProject = scope.kind === "all" ? null : project;
  const taskSource = section === "tasks" && controlConfig !== null && taskKind !== null && taskRepo !== undefined;
  const displayedHistory = taskSource ? taskHistory.current : null;
  /**
   * #646e spec §3 item 3: terminal groups load only while a surface shows them -- the Archived or Closed chip, the
   * requirements' closed or archived part (requirement groups only), the board's Show archived -- by walking the history
   * pages. Their counts never come from this walk.
   * Review 2: a walk runs when a surface opens (or its kind changes) and on an epoch change, never again while one is
   * running for the same epoch; it is not cancelled by the surface closing. An id that leaves the open map meanwhile is read
   * by id into the terminal map (`departed`), O(changed), instead of walking from page 1.
   * Review 4: a walk that failed or gave up is tried again on the next tick (each tick brings a new recovery view).
   * #716: the walk reads the scope's project only (`taskRepo`, as Tasks' history does; null for All projects), so a
   * one-project Board or Requirements never pages through, or makes the server derive, another project's history. A
   * scope with no project to read (unresolved, or not held) walks nothing: it shows no terminal group either. A walk for
   * another surface or project is superseded, not waited for: its pages are not this surface's.
   */
  const [requirementsWantTerminal, setRequirementsWantTerminal] = useState(false);
  const terminalWanted = controlConfig !== null && taskRepo !== undefined
    && ((section === "requirements" && requirementsWantTerminal) || (section === "board" && boardPrefs.showArchived));
  const terminalSurface = section === "requirements" ? "requirements" as const : "tasks" as const;
  const terminalKey = JSON.stringify([terminalSurface, taskRepo ?? null]);
  /** Which surface opening the current walk serves; a new opening (or another surface or project) asks for a new walk. */
  const terminalOpening = useRef({ wanted: false, key: terminalKey, n: 0 });
  if (terminalWanted && (!terminalOpening.current.wanted || terminalOpening.current.key !== terminalKey)) {
    terminalOpening.current = { wanted: true, key: terminalKey, n: terminalOpening.current.n + 1 };
  } else if (!terminalWanted && terminalOpening.current.wanted) terminalOpening.current = { ...terminalOpening.current, wanted: false };
  const terminalWalk = useRef<{ key: string; opening: number; running: boolean; complete: boolean } | null>(null);
  // Retire the walk during commit when this App or epoch goes away. Closing the surface within that lifetime leaves it running.
  useLayoutEffect(() => () => { terminalWalk.current = null; }, [control.epoch]);
  useEffect(() => {
    const epoch = control.epoch, opening = terminalOpening.current.n, surface = terminalSurface, repoId = taskRepo ?? null, key = terminalKey;
    if (!terminalWanted || epoch === null) return;
    const prior = terminalWalk.current;
    if (prior !== null && prior.key === key && (prior.running || (prior.complete && prior.opening === opening))) return;
    const walk = { key, opening, running: true, complete: false };
    terminalWalk.current = walk;
    const isCurrent = (): boolean => terminalWalk.current === walk;
    const fail = (refusal: ControlRefusal): void => {
      walk.running = false;
      dispatchControl({ type: "refusal", place: "panel", groupId: null, value: refusal });
    };
    void (async () => {
      const groups: GroupSummaryV1[] = [];
      const unreadable: NonNullable<ControlSummaryV1["unreadable"]> = [];
      let cursor: string | undefined, restarts = 0;
      for (;;) {
        let page: Awaited<ReturnType<typeof fetchGroupHistory>>;
        try {
          page = await fetchGroupHistory(surface, repoId, cursor, isCurrent);
        } catch (err) {
          if (isCurrent()) fail(controlFailureFrom(err));
          return;
        }
        if (page === STALE_CONTROL_READ || !isCurrent()) return;
        // A page of another epoch stops the walk; the open poll supplies the next epoch.
        if (page.epoch !== epoch) { walk.running = false; return; }
        // The anchor went away under the walk (v2 cursor): start over, a few times at most, then say so.
        if (page.resetRequired) {
          if (++restarts > 3) {
            fail({ status: null, code: "group-history-restarted", message: t("panelErrors.terminalWalkRestarted"), commandRevision: null });
            return;
          }
          cursor = undefined; groups.length = 0; unreadable.length = 0;
          continue;
        }
        groups.push(...page.groups); unreadable.push(...page.unreadable);
        dispatchControl({ type: "terminal-groups", epoch, groups: page.groups, unreadable: page.unreadable, complete: false });
        if (page.nextCursor === null) break;
        cursor = page.nextCursor;
      }
      dispatchControl({ type: "terminal-groups", epoch, groups, unreadable, complete: true });
      walk.running = false; walk.complete = true;
    })();
  }, [terminalWanted, terminalKey, control.epoch, control.recovery]);
  useEffect(() => {
    if (terminalWanted && control.departed !== undefined) for (const groupId of control.departed) void loadGroupById(groupId);
  }, [control.departed]);
  useLayoutEffect(() => {
    if (!taskSource || taskKind === null || taskRepo === undefined || control.epoch === null || control.generation == null) return;
    const owner: TaskHistoryOpening = new TaskHistoryOpening({ kind: taskKind, repoId: taskRepo },
      { epoch: control.epoch, generation: control.generation, changeSeq: control.changeSeq },
      redrawTasks, undefined, (): boolean => taskHistory.current === owner && (activeLogin?.() ?? true),
      id => Object.hasOwn(controlNow.current.groups, id) || Object.hasOwn(controlNow.current.unreadable, id));
    taskHistory.current = owner;
    redrawTasks();
    owner.retry();
    return () => { owner.retire(); if (taskHistory.current === owner) taskHistory.current = null; };
  }, [taskSource, taskKind, taskRepo, taskProject, control.epoch, control.generation, activeLogin, tasksVisit.current]);
  useLayoutEffect(() => {
    const queue = control.acceptedHistory;
    if (queue === undefined || queue.length === 0) return;
    for (const { owner, change } of queue) if (taskHistory.current === owner) taskHistory.current.observe(change);
    dispatchControl({ type: "history-consumed", through: queue[queue.length - 1]! });
  }, [control.acceptedHistory]);
  // Spec §5: the open group, requirement and decision close when the scope changes. The first resolved scope (nothing
  // was chosen before it) closes nothing, and a failed project list (no project) neither closes nor counts as a
  // change. Drafts are the person's own data and are never touched.
  const scopeKey = JSON.stringify([scope.kind === "all", project]);
  /** The scope key now, for a command whose answer outlives the render it was sent from. */
  const scopeKeyNow = useRef(scopeKey);
  scopeKeyNow.current = scopeKey;
  const lastScopeKey = useRef<string | null>(null);
  /** Ruling R1 (#219): see TaskResults.tsx SavedRunAuthorityContext. */
  const savedRunAuthority = useRef<SavedRunAuthorityStore>(new Map());
  useEffect(() => {
    if (project === null) return;
    const previous = lastScopeKey.current;
    lastScopeKey.current = scopeKey;
    if (previous === null || previous === scopeKey) return;
    setSelectedGroup(null);
    setSelectedRequirement(null);
    setSelected(null);
    // Ruling R1 (#219): the saved-run authority outlives the Task control pane now; a scope change forgets it, as closing
    // (unmounting) the open group used to.
    savedRunAuthority.current.clear();
    // Ruling R1 (#219): the creation forms' All-projects targets are a choice made in one scope, not typed text; App holds
    // them now (the forms used to remount, and forget them, on a scope change), so App forgets them here.
    dispatchControl({ type: "draft", key: IMPORT_TARGET_DRAFT, text: "" });
    setDetailDrafts((all) => {
      const form = all.newRequirementForm[NEW_REQUIREMENT_FORM];
      return form === undefined || form.target === "" ? all : setDraft(all, "newRequirementForm", NEW_REQUIREMENT_FORM, { ...form, target: "" });
    });
  }, [scopeKey]);
  // Source identity is updated during render: a reply cannot land between a scope/auth/epoch change and effect cleanup.
  const sourceIdentity = JSON.stringify([account, control.epoch, scope, project]);
  const sourceIdentityNow = useRef(sourceIdentity); sourceIdentityNow.current = sourceIdentity;
  const todo = todoSource.identity === sourceIdentity ? todoSource : loadingSource<readonly DecisionListRow[]>();
  const overview = overviewSource.identity === sourceIdentity ? overviewSource : loadingSource<OverviewV1>();
  const overviewRecovery = recoverySource.identity === sourceIdentity ? recoverySource : loadingSource<RecoveryViewV1>();
  const readTodo = async (): Promise<void> => {
    const identity = sourceIdentityNow.current, seq = ++todoSeq.current;
    try {
      const body = await fetchTodo();
      if (identity !== sourceIdentityNow.current || seq !== todoSeq.current) return;
      setTodoSource({ identity, status: "available", data: body.rows, error: null });
      setOutsideHighTier({ identity, counts: body.majorOutsideHighTier ?? {} });
    } catch (err) {
      if (identity !== sourceIdentityNow.current || seq !== todoSeq.current) return;
      setTodoSource((prior) => ({ ...sourceFailure(prior.identity === identity ? prior : loadingSource(), failureFrom(err).message), identity }));
    }
  };
  const readOverview = async (): Promise<void> => {
    const identity = sourceIdentityNow.current, epoch = controlNow.current.epoch, seq = ++overviewSeq.current;
    // Tester #393(d): with a prior projection of this identity/epoch, a poll asks only for what moved.
    const known = overviewNow.current.data;
    const since = known !== null && (epoch === null || known.epoch === epoch) ? known.changeSeq : undefined;
    try {
      const value = await fetchOverview(since);
      if (identity !== sourceIdentityNow.current || seq !== overviewSeq.current || (epoch !== null && value.epoch !== epoch)) return;
      // Unchanged only at the cursor's own changeSeq. An empty answer ahead of it is a change whose groups are no
      // longer listed (the last one was archived), so it takes the complete read below like any other change.
      if (since !== undefined && value.changeSeq <= since && value.groups.length === 0 && value.steps.length === 0 && value.issues.length === 0) {
        // Unchanged: the answer carries no list, so the prior one stays and only its cursor is adopted.
        setOverviewSource((stored) => stored.identity === identity && stored.data !== null
          ? { identity, status: "available", data: { ...stored.data, changeSeq: Math.max(stored.data.changeSeq, value.changeSeq) }, error: null }
          : stored);
        return;
      }
      // A changed-only answer names only what moved; read the whole projection once rather than let it replace the list.
      const full = since === undefined ? value : await fetchOverview();
      if (identity !== sourceIdentityNow.current || seq !== overviewSeq.current || (epoch !== null && full.epoch !== epoch)) return;
      setOverviewSource((prior) => prior.identity === identity && prior.data !== null && prior.data.changeSeq > full.changeSeq ? prior : { identity, status: "available", data: full, error: null });
    } catch (err) {
      if (identity !== sourceIdentityNow.current || seq !== overviewSeq.current) return;
      setOverviewSource((prior) => ({ ...sourceFailure(prior.identity === identity ? prior : loadingSource(), failureFrom(err).message), identity }));
    }
  };
  const readOverviewRecovery = async (): Promise<void> => {
    const identity = sourceIdentityNow.current, epoch = controlNow.current.epoch, seq = ++recoverySeq.current;
    try {
      const value = await fetchControlRecovery();
      if (identity !== sourceIdentityNow.current || seq !== recoverySeq.current || (epoch !== null && value.epoch !== epoch)) return;
      setRecoverySource({ identity, status: "available", data: value, error: null });
    } catch (err) {
      if (identity !== sourceIdentityNow.current || seq !== recoverySeq.current) return;
      setRecoverySource((prior) => ({ ...sourceFailure(prior.identity === identity ? prior : loadingSource(), failureFrom(err).message), identity }));
    }
  };
  useEffect(() => {
    // Every pane has its initial todo read; only Overview maintains the independent refresh timer.
    if (section === "overview" || todoSource.identity !== sourceIdentity) void readTodo();
    if (section !== "overview") return;
    void readOverview(); void readOverviewRecovery();
    // Tester #393(c): a hidden tab polls nothing; the return to view reads each once, then the timers resume.
    const refresh = (): void => { void readTodo(); void readOverview(); void readOverviewRecovery(); };
    const tick = (): void => { if (!pageHidden()) refresh(); };
    const todoTimer = setInterval(() => { if (!pageHidden()) void readTodo(); }, 5_000);
    const controlTimer = setInterval(() => { if (!pageHidden()) { void readOverview(); void readOverviewRecovery(); } }, CONTROL_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(todoTimer); clearInterval(controlTimer); document.removeEventListener("visibilitychange", tick); todoSeq.current++; overviewSeq.current++; recoverySeq.current++; };
  }, [sourceIdentity, section === "overview"]);
  useEffect(() => () => { todoSeq.current++; overviewSeq.current++; recoverySeq.current++; navigationSeq.current++; }, []);

  const decision = acceptedDecision !== null && selected !== null
    && acceptedDecision.identity === sourceIdentity && acceptArrival(selected, acceptedDecision.owner)
    && (overviewDecisionRead === null || acceptedDecision.request === overviewDecisionRead.request)
    ? acceptedDecision.body : null;
  const decisionReview = decision !== null ? acceptedDecision?.review : undefined;
  /** §9.3: a list click pushes the decision's route; j / k and the review advance replace it (Back is not flooded). */
  const openDecisionRow = (row: DecisionIdentity, how: "push" | "replace" | "none" = "none", origin: DecisionOrigin | null = null): void => {
    navigationSeq.current++; setOverviewFocus(null); setOverviewDecisionRead(null); setSelected(row); setDecisionOrigin(origin);
    if (how !== "none") navigate({ kind: "decision", section: "decisions", projectKey: row.projectKey, decisionId: row.id }, { replace: how === "replace" });
  };
  /**
   * Control run decisions plan Task 11: a group's 纠正 opens that decision's detail in Decisions, as a list row does. The
   * detail is read by projectKey and id; a decision no list row carries yet is opened by that identity alone, and the
   * pane says it is not in the list.
   */
  const openDecisionById = (projectKey: string, decisionId: string, origin?: DecisionOrigin): void => {
    openDecisionRow({ projectKey, id: decisionId }, "push", origin ?? null);
  };
  const overviewModel = deriveOverview({ projection: overview, todo, recovery: overviewRecovery, uncertain: control.uncertainCommandIds,
    scope, projectKey: project, projects, roles: account?.user.roles ?? [] });
  const overviewModelNow = useRef(overviewModel); overviewModelNow.current = overviewModel;
  const overviewNow = useRef(overview); overviewNow.current = overview;
  /**
   * Opens an overview destination. `fromRoute` (§9.3): the URL already names it (on load, Back, a typed hash), so the
   * route is not pushed again and the region and task come from the route; a target not found is the routeMissing line,
   * and one in another project the switch line, instead of the Overview's failure line.
   */
  const openOverviewTarget = (target: OverviewTarget, fromRoute: Route | null = null): void => {
    const request = ++navigationSeq.current, identity = sourceIdentityNow.current;
    setOverviewNavigationFailure(null);
    const current = (): boolean => navigationSeq.current === request && identity === sourceIdentityNow.current && activeLogin?.() !== false;
    const missing = (): void => {
      if (!current() || fromRoute === null) return;
      const bare: Route = { kind: "section", section: fromRoute.section };
      window.history.replaceState(null, "", formatRoute(bare)); setRoute(bare);
      setRouteNotice({ kind: "missing", section: fromRoute.section, id: routeOwnerId(fromRoute) });
    };
    const unavailable = (): void => {
      if (fromRoute !== null) { missing(); return; }
      if (current()) { setOverviewNavigationFailure(t("overview.navigationUnavailable")); void readProjects(); void readOverview(); void readTodo(); }
    };
    const finish = (section: Section, resolved: DetailRegion | null = null): void => {
      if (fromRoute !== null) return;
      navigate(target.kind === "group"
        ? { kind: "group", section: "tasks", groupId: target.groupId, region: resolved ?? ((DETAIL_REGIONS as readonly string[]).includes(target.region) ? target.region as DetailRegion : null), taskId: target.taskId }
        : target.kind === "requirement" ? { kind: "requirement", section: "requirements", groupId: target.groupId }
        : target.kind === "decision" ? { kind: "decision", section: "decisions", projectKey: target.projectKey, decisionId: target.id }
        : { kind: "section", section });
      setOverviewFocus({ target, request });
    };
    if (target.kind === "global-control") { void readControlTick(); finish("tasks"); return; }
    if (target.kind === "decision") {
      if (todo.status !== "available") { unavailable(); return; }
      const row = todo.data?.find((row) => row.projectKey === target.projectKey && row.id === target.id);
      if (row === undefined || (scope.kind === "project" && target.projectKey !== project)) { unavailable(); return; }
      // Every click owns a fresh read, including the same retained todo row during a pending refresh.
      setOverviewDecisionRead({ owner: row, identity, request }); setSelected(row);
      wanted.current = row; setAcceptedDecision(null);
      void fetchDecision(target.projectKey, target.id).then(
        (body) => {
          if (!current()) return;
          setStatus("unreviewed"); setFilter(NO_FILTER); setSelected(row);
          setAcceptedDecision({ owner: row, body: body.decision as Decision, identity, request, review: body.review });
          finish("decisions");
        },
        () => {
          if (!current()) return;
          setSelected(null); setOverviewDecisionRead(null);
          unavailable();
        },
      );
      return;
    }
    // The overview lists no archived group: a link to one is unavailable, as #63 ruled.
    const owner = overview.data?.groups.find((g) => g.groupId === target.groupId);
    if (overview.status !== "available" || owner === undefined) { unavailable(); return; }
    if (scope.kind === "project" && owner.repoId !== scope.repoId) {
      // §9.3 (H11 sub-ruling): a route to another project's group never switches the project; it says so, with a button.
      const holder = fromRoute === null ? undefined : projects?.find((entry) => entry.controlRepoId === owner.repoId);
      if (fromRoute !== null && holder !== undefined) { setRouteNotice({ kind: "other-project", section: fromRoute.section, id: target.groupId, projectKey: holder.projectKey, route: fromRoute }); return; }
      unavailable(); return;
    }
    void (async () => {
      try {
        if (target.kind === "requirement") {
          const requirement = owner;
          const requested = await fetchRequirement(target.groupId, current);
          if (requested === STALE_CONTROL_READ || !current()) return;
          const newer = requirementViewsNow.current[target.groupId];
          let value = newer?.epoch === requested.epoch && newer.changeSeq > requested.changeSeq ? newer : requested;
          if (value.changeSeq < Math.max(overviewNow.current.data?.changeSeq ?? 0, controlNow.current.changeSeq)) {
            const latest = await fetchRequirement(target.groupId, current);
            if (latest === STALE_CONTROL_READ || !current()) return;
            value = latest;
          }
          if (value.summary.groupId !== target.groupId || value.summary.repoId !== requirement.repoId || value.summary.archived === true
            || value.epoch !== overviewNow.current.data?.epoch || value.changeSeq < Math.max(overviewNow.current.data?.changeSeq ?? 0, controlNow.current.changeSeq)) { unavailable(); return; }
          if (fromRoute === null && !overviewModelNow.current.progress.some((p) => p.group.groupId === target.groupId)) { unavailable(); return; }
          storeRequirement(value); setSelectedRequirement(target.groupId); finish("requirements");
        } else {
          const requested = await fetchControlGroup(target.groupId, current);
          if (requested === STALE_CONTROL_READ || !current()) return;
          const newer = controlNow.current.canonical[target.groupId];
          let value = newer?.epoch === requested.epoch && newer.changeSeq > requested.changeSeq ? newer : requested;
          if (value.changeSeq < Math.max(overviewNow.current.data?.changeSeq ?? 0, controlNow.current.changeSeq)) {
            const latest = await fetchControlGroup(target.groupId, current);
            if (latest === STALE_CONTROL_READ || !current()) return;
            value = latest;
          }
          if (value.summary.groupId !== target.groupId || value.summary.repoId !== owner.repoId || value.summary.archived === true
            || value.epoch !== overviewNow.current.data?.epoch || value.changeSeq < Math.max(overviewNow.current.data?.changeSeq ?? 0, controlNow.current.changeSeq)
            || (target.taskId !== null && !value.workItems.some((item) => item.taskId === target.taskId))
            || (target.runId !== null && !value.runs.some((run) => run.runId === target.runId))) { unavailable(); return; }
          if (fromRoute === null && !overviewModelNow.current.progress.some((p) => p.group.groupId === target.groupId)) { unavailable(); return; }
          // Review minor 4: the task goes into the URL under the region it opens in (dispatch / integration resolve to one).
          dispatchControl({ type: "group", value }); setSelectedGroup(target.groupId); finish("tasks", focusedDetailRegion(value, target.region));
        }
      } catch { unavailable(); }
    })();
  };
  /**
   * §9.3: apply a route the URL names. The section is set at once; an owner is checked and opened as an Overview target
   * (a group, a requirement), or fetched by its id (a decision: no list row needed). A bare section keeps what is open.
   */
  const applyRoute = (next: Route): void => {
    setRoute(next);
    // An owner checked against the overview while it has not been read here (the page opened on another section) waits
    // for that read, as on load.
    if ((next.kind === "group" || next.kind === "requirement") && overview.status !== "available"
      && !(next.kind === "group" && selectedGroup === next.groupId) && !(next.kind === "requirement" && selectedRequirement === next.groupId)) {
      setPendingRoute(next); return;
    }
    if (next.kind === "group") {
      if (selectedGroup === next.groupId && control.canonical[next.groupId] !== undefined) return;
      openOverviewTarget({ kind: "group", groupId: next.groupId, region: next.region ?? "progress", taskId: next.taskId, runId: null }, next);
    } else if (next.kind === "requirement") {
      if (selectedRequirement === next.groupId) return;
      openOverviewTarget({ kind: "requirement", groupId: next.groupId, region: "answers" } as OverviewTarget, next);
    } else if (next.kind === "decision") {
      if (selected !== null && selected.projectKey === next.projectKey && selected.id === next.decisionId) return;
      if (scope.kind === "project" && projects !== null && next.projectKey !== project && projects.some((entry) => entry.projectKey === next.projectKey)) {
        setRouteNotice({ kind: "other-project", section: "decisions", id: next.decisionId, projectKey: next.projectKey, route: next }); return;
      }
      const request = navigationSeq.current;
      void fetchDecision(next.projectKey, next.decisionId).then(
        () => { if (navigationSeq.current === request) openDecisionRow({ projectKey: next.projectKey, id: next.decisionId }); },
        () => {
          if (navigationSeq.current !== request) return;
          const bare: Route = { kind: "section", section: "decisions" };
          window.history.replaceState(null, "", formatRoute(bare)); setRoute(bare);
          setRouteNotice({ kind: "missing", section: "decisions", id: next.decisionId });
        },
      );
    }
  };
  applyExternalRoute.current = applyRoute;
  pendingNow.current = pendingRoute;
  // §9.3 (review I6): a pending route waits for the project list, the control epoch and the first overview read; a decision
  // (fetched by its id, review I2) waits only for the project list, so it opens without the control plane.
  const routeReady = pendingRoute !== null && projectsRead
    && (pendingRoute.kind === "decision" || (control.epoch !== null && overview.status !== "loading"));
  useEffect(() => {
    if (pendingRoute === null || pendingRoute.kind === "decision" || section === "overview" || overview.status !== "loading") return;
    void readOverview();
  }, [pendingRoute, sourceIdentity]);
  useEffect(() => {
    if (!routeReady || pendingRoute === null) return;
    const next = pendingRoute;
    setPendingRoute(null);
    if (next.kind !== "decision" && overview.status !== "available") {
      const bare: Route = { kind: "section", section: next.section };
      window.history.replaceState(null, "", formatRoute(bare)); setRoute(bare);
      setRouteNotice({ kind: "missing", section: next.section, id: routeOwnerId(next) });
      return;
    }
    applyRoute(next);
  }, [routeReady]);
  useEffect(() => {
    if (overviewFocus === null || focusedRequest.current === overviewFocus.request) return;
    if (overviewFocus.target.kind === "decision" && (
      section !== "decisions" || decision === null || acceptedDecision?.request !== overviewFocus.request
      || !acceptArrival(acceptedDecision.owner, overviewFocus.target)
    )) return;
    const element = document.getElementById(overviewFocusId(overviewFocus.target));
    if (element === null) return;
    element.focus(); element.scrollIntoView?.({ block: "nearest" }); focusedRequest.current = overviewFocus.request;
  }, [overviewFocus, selected, decision, acceptedDecision, selectedGroup, control.canonical, selectedRequirement, requirementViews, section]);
  // Ruling R1 (#219): a pane mounts again each time its section is shown, so an arrival is spent once its section is
  // left -- else the remounted pane would take it again (Task control would reopen the import dialog an Overview link opened).
  useEffect(() => {
    setOverviewFocus((focus) => focus === null || focusSection(focus.target) === section ? focus : null);
  }, [section]);

  // The chosen project's control repository: undefined while no project is chosen (the first repository, as before),
  // null when the control plane does not hold the chosen project.
  const chosen = projects?.find((entry) => entry.projectKey === project);
  const nameOf = useCallback((key: string) => {
    const entry = projects?.find((candidate) => candidate.projectKey === key);
    return entry ? projectName(entry) : key;
  }, [projects]);
  const controlRepoId = chosen === undefined ? undefined : chosen.controlRepoId;
  // Plan decision P5: a repository's name is its project's, else the config's display name, else the repoId itself --
  // never the selected project's name.
  const repoLabel = useMemo(() => (repoId: string): string => repoLabelOf(projects, controlConfig?.repositories ?? [], repoId), [projects, controlConfig]);
  // Spec §6: what an All-projects import or new requirement may target -- a registered project's control repository.
  const targets = useMemo(() => (projects ?? []).flatMap((entry) => (entry.controlRepoId === null ? [] : [entry.controlRepoId])), [projects]);
  /** Read one repository's workspace mode; only the newest read of that repository is applied (spec §8). */
  const readWorkspace = async (repoId: string): Promise<void> => {
    const seq = (workspaceSeq.current[repoId] ?? 0) + 1;
    workspaceSeq.current[repoId] = seq;
    let answer: RepositoryWorkspaceV1 | null = null;
    try { answer = await fetchRepositoryWorkspace(repoId); } catch { /* an unread repository shows no mode */ }
    if (workspaceSeq.current[repoId] !== seq) return;
    setWorkspaces((current) => {
      if (answer !== null) return { ...current, [repoId]: answer };
      const { [repoId]: _gone, ...rest } = current;
      return rest;
    });
  };
  /** Read one repository's integration default; only the newest read of that repository is applied. */
  const readIntegration = async (repoId: string): Promise<void> => {
    const seq = (integrationSeq.current[repoId] ?? 0) + 1;
    integrationSeq.current[repoId] = seq;
    let answer: RepositoryIntegrationV1 | null = null;
    try { answer = await fetchRepositoryIntegration(repoId); } catch { /* an unread repository shows no integration section */ }
    if (integrationSeq.current[repoId] !== seq) return;
    setIntegrations((current) => {
      if (answer !== null) return { ...current, [repoId]: answer };
      const { [repoId]: _gone, ...rest } = current;
      return rest;
    });
  };
  // Plan decision P3: the panel-level selector belongs to the chosen project's repository, in project mode only.
  const panelRepoId = scope.kind === "project" ? scope.repoId : null;
  const openRepoId = selectedGroup === null ? null : control.canonical[selectedGroup]?.plan.repoId ?? null;
  useEffect(() => {
    if (controlConfig === null || panelRepoId === null) return;
    void readWorkspace(panelRepoId);
    void readIntegration(panelRepoId);
  }, [controlConfig, panelRepoId]);
  // Control run decisions plan Task 11: the open group's decisions, read again whenever its projection or revision moves.
  const openGroupView = selectedGroup === null ? undefined : control.canonical[selectedGroup];
  useEffect(() => {
    if (selectedGroup === null || openGroupView === undefined) return;
    const seq = ++decisionsSeq.current, groupId = selectedGroup;
    fetchGroupDecisions(groupId).then(
      (value) => { if (seq === decisionsSeq.current) setGroupDecisions((all) => ({ ...all, [groupId]: value })); },
      // A failed read is kept as failed (Rule 12): the group says its decisions could not be read, rather than showing a
      // stale read as current or silently dropping its badge.
      (err: unknown) => { if (seq === decisionsSeq.current) setGroupDecisions((all) => ({ ...all, [groupId]: { failed: controlFailureFrom(err).code } })); },
    );
  }, [selectedGroup, openGroupView?.changeSeq, openGroupView?.summary.commandRevision]);
  // Spec §5: an open group's detail always uses its own repository's workspace, whatever the scope.
  useEffect(() => {
    if (controlConfig === null || openRepoId === null) return;
    void readWorkspace(openRepoId);
    void readIntegration(openRepoId);
  }, [controlConfig, openRepoId]);

  useEffect(() => {
    const storage = browserSession();
    const otherAccounts = readUncertainCommands(storage).filter(command => quotedRecoveryRun(command) !== undefined && command.recoveryAccountId !== account?.user.id);
    writeUncertainCommands(storage, [...otherAccounts, ...control.uncertainCommandIds]);
  }, [control.uncertainCommandIds]);

  // Agent selection spec §6.8. An unconfigured port is asked too: its refusal code is what the proposal view shows.
  useEffect(() => {
    if (controlConfig === null) return;
    void loadAgents(true);
  }, [controlConfig]);

  // Ruling review R17 (a): the operator usually fixes an installation outside this page (a terminal), so coming back
  // to the page -- focus, or the tab becoming visible -- reads the table, the preferences and the open preview again.
  useEffect(() => {
    const back = (): void => { if (!pageHidden()) setReturnNonce((value) => value + 1); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, []);
  useEffect(() => {
    if (returnNonce === 0 || controlConfig === null || controlConfig.executionPort !== "configured") return;
    clearTimeout(agentsTimer.current);
    agentsRetries.current = 0;
    setAgentsRetry(null);
    void loadAgents(true);
    resetPreviewRetries();
    setPreviewNonce((value) => value + 1);
  }, [returnNonce]);

  // The preview is re-read whenever what it depends on moved: the open group, its proposal version, the
  // preferences -- or the page decided the one it holds is void (previewNonce).
  const openGroup = selectedGroup === null ? undefined : control.canonical[selectedGroup];
  // Ruling review R17 (b): the installation table's content is part of the key, so a table that changed (a new
  // version recorded after an upgrade) re-reads the preview by itself; the same table read again does not.
  const agentsKey = agents === null ? null : JSON.stringify(agents.installations);
  const baseKey = openGroup === undefined || openGroup.proposal.state !== "editable"
    ? null
    : `${openGroup.summary.groupId}\0${openGroup.proposal.proposalVersion}\0${agentPreferences?.revision ?? -1}\0${agentsKey}`;
  const previewKey = baseKey === null ? null : `${baseKey}\0${previewNonce}`;
  // Another group, proposal version, preferences or table is a new round of retries (R17).
  useEffect(() => { resetPreviewRetries(); }, [baseKey]);
  useEffect(() => {
    if (previewKey === null || openGroup === undefined || agents === null) return;
    const groupId = openGroup.summary.groupId;
    const seq = ++previewSeq.current;
    void fetchAgentPreview(groupId).then(
      (value) => {
        if (seq !== previewSeq.current) return;
        // An unavailable slot (spec §6.8, wave 3 I-1) is shown red with its code; R17 reads it again on the backoff.
        setPreviews((prior) => ({ ...prior, [groupId]: value }));
        if (value.slots.some((slot) => slot.outcome.kind === "unavailable")) schedulePreviewRetry();
        else resetPreviewRetries();
      },
      (err) => {
        if (seq !== previewSeq.current) return;
        dispatchControl({ type: "refusal", place: "group", groupId, value: controlFailureFrom(err) });
        schedulePreviewRetry();
      },
    );
  }, [previewKey]);

  // Opening a group, a voided cache and a projection gap all mean: re-read it canonically.
  // Each of those empties the cache entry it voids, so "not cached" is the whole trigger: also reading while the
  // voided mark is still up made every arriving body the cause of the next GET.
  // Web-recoverable-control spec §3.2: the open group is also re-read once the projection has moved past the cached
  // body (its changeSeq is older than the summary's), with the cached body left on the page until the new one
  // arrives. This is wider than "its projectionSeq moved" -- another group moving re-reads it too -- and it is what
  // keeps the open group fresh now that a summary no longer voids the cache. Only strictly older counts, so a body
  // read after the summary (after a command) reads nothing, and an arriving body settles it.
  useEffect(() => {
    if (controlConfig === null || selectedGroup === null) return;
    const cached = control.canonical[selectedGroup];
    if (cached !== undefined && cached.changeSeq >= control.changeSeq) return;
    void readControlGroup(selectedGroup);
  }, [controlConfig, selectedGroup, control.canonical, control.changeSeq]);

  const loadHome = async (): Promise<void> => {
    const auth = authNow.current;
    try {
      const metrics = await fetchMetrics();
      if (auth !== authNow.current) return;
      setHome({ report: metrics.report, coverage: metrics.panel_review_coverage }); setMetricsFailure(null);
    } catch (err) { if (auth === authNow.current) setMetricsFailure(failureFrom(err)); }
  };
  useEffect(() => { void loadHome(); }, [account]);

  // Reviewed / All follow the independent decision read, including after a recorded review when metrics failed.
  useEffect(() => {
    if (status === "unreviewed") return;
    let live = true;
    void fetchDecisions().then(
      (body) => { if (live) setAllRows(body.rows); },
      (err) => { if (live) setError(failureFrom(err)); },
    );
    return () => { live = false; };
  }, [status, todo.data]);

  const statusRows: readonly DecisionListRow[] =
    status === "unreviewed" ? todo.data ?? [] : rowsForStatus(allRows ?? [], status);
  // Final review M-T8: Reviewed / All before their first read are loading, not empty.
  const statusLoading = status === "unreviewed" ? todo.status === "loading" : allRows === null;
  // The Decisions pane's rows and filter, shared by both of its branches and by the review loop (taste refinement P1-3).
  const scopedDecisionRows = projects === null || scope.kind === "all" ? statusRows : statusRows.filter((row) => row.projectKey === project);
  const effectiveDecisionFilter = projects === null ? filter : { ...filter, projectKey: "" };
  // Tester #257: summed over the projects the pane shows, the same scope rule as scopedDecisionRows.
  const majorOutsideInView = outsideHighTier.identity !== sourceIdentity ? 0
    : Object.entries(outsideHighTier.counts).reduce((sum, [key, n]) => sum + (projects === null || scope.kind === "all" || key === project ? n : 0), 0);
  const visibleDecisionRows = visibleByImportance(filterRows(scopedDecisionRows, effectiveDecisionFilter), showMinor);

  /**
   * Parked finding N-1 / ruling R71. Opening another row takes the previous
   * decision off the screen FIRST, so the buttons and the text under them can
   * never mean two different decisions; and an answer is only applied when it
   * is still the one being waited for, so a slow answer that arrives after the
   * person moved on is dropped instead of repainting the page behind them.
   */
  useEffect(() => {
    // The explicit Overview request above owns both read and arrival; never issue a second selected-row GET for it.
    if (overviewDecisionRead !== null) {
      if (overviewDecisionRead.identity !== sourceIdentity || !acceptArrival(selected, overviewDecisionRead.owner)) {
        // A context/selection change cancels this intent; it must not become an automatic read of the old owner.
        setOverviewDecisionRead(null); setSelected(null); setAcceptedDecision(null);
      }
      return;
    }
    setAcceptedDecision(null);
    wanted.current = selected;
    if (selected === null) return;
    const identity = sourceIdentityNow.current;
    let live = true;
    void (async () => {
      try {
        const body = await fetchDecision(selected.projectKey, selected.id);
        if (!live || identity !== sourceIdentityNow.current || !acceptArrival(wanted.current, selected)) return;
        setAcceptedDecision({ owner: selected, body: body.decision as Decision, identity, request: null, review: body.review });
      } catch (err) {
        if (!live || identity !== sourceIdentityNow.current || !acceptArrival(wanted.current, selected)) return;
        setError(failureFrom(err));
      }
    })();
    return () => { live = false; };
  }, [selected, sourceIdentity, overviewDecisionRead]);

  /**
   * Decisions review withdraw spec §7: after a recorded request the open detail is read again IN PLACE -- the body on
   * screen stays until the new one lands, so the inline result under it never blinks -- and the new answer is kept
   * only while the same decision is still the wanted one (the rule above). The read that opened it keeps its
   * `request`, so an Overview-opened detail stays shown.
   */
  useEffect(() => {
    if (detailRefresh === 0 || selected === null) return;
    const owner = selected, identity = sourceIdentityNow.current;
    let live = true;
    void (async () => {
      try {
        const body = await fetchDecision(owner.projectKey, owner.id);
        if (!live || identity !== sourceIdentityNow.current || !acceptArrival(wanted.current, owner)) return;
        setAcceptedDecision((prior) => prior === null || prior.identity !== identity || !acceptArrival(prior.owner, owner)
          ? prior : { ...prior, body: body.decision as Decision, review: body.review });
      } catch (err) {
        if (!live || identity !== sourceIdentityNow.current || !acceptArrival(wanted.current, owner)) return;
        setError(failureFrom(err));
      }
    })();
    return () => { live = false; };
  }, [detailRefresh]);

  /**
   * Spec §11 R3: send one Agree or Correct as its own request record (owner, verb, a copy of the exact payload) and
   * apply its answer to that record only -- whatever is selected by then. After a success, refetch so the to-do list
   * and coverage reflect it (the scope and the open detail stay as they are). Spec §11 R2: a correction's success
   * clears its owner's draft only if it still equals `submittedForm`; a refusal or a transport error keeps it.
   */
  const submitDecision = async (
    owner: { projectKey: string; decisionId: string },
    verb: "agree" | "correct",
    payload: RecordCorrectionInput | null,
    submittedForm?: CorrectionForm,
    advanceFrom?: { reviewed: DecisionIdentity; before: DecisionListRow[] },
  ): Promise<void> => {
    const requestId = nextCommandId();
    const sent = payload === null ? null : { ...payload };
    setDecisionRequests((all) => startRequest(all, { requestId, owner, verb, payload: sent }));
    try {
      const result = sent === null ? await recordReview(owner.projectKey, owner.decisionId) : await recordCorrection(sent);
      if (!result.ok) {
        const { ok: _ok, ...refusal } = result;
        setDecisionRequests((all) => settleRequest(all, requestId, { kind: "refused", refusal }));
        return;
      }
      setDecisionRequests((all) => settleRequest(all, requestId, { kind: "recorded", text: verb === "agree" ? "decisions.recordedReviewed" : "decisions.correctionRecorded" }));
      if (verb === "correct") void openDebugGroup(owner, result.body);
      if (submittedForm !== undefined) setDetailDrafts((all) => clearIfUnchanged(all, "correction", correctionKey(owner.projectKey, owner.decisionId), submittedForm));
      setReviewedThisSession((n) => n + 1);
      await Promise.all([readTodo(), loadHome()]);
      if (verb === "agree" && advanceFrom !== undefined) setPendingAdvance(advanceFrom);
      setDetailRefresh((n) => n + 1);
    } catch (err) {
      setDecisionRequests((all) => settleRequest(all, requestId, { kind: "refused", refusal: failureFrom(err) }));
    }
  };
  /**
   * Debug task plan Task 13 (§3.1 panel bullet, ruling C11): the panel form keeps POST /api/corrections, and once the row is
   * stored it opens the correction's debug group at once (expected revision 0). The record's outcome never depends on it.
   */
  const openDebugGroup = async (owner: { projectKey: string; decisionId: string }, answer: unknown): Promise<void> => {
    const key = correctionKey(owner.projectKey, owner.decisionId);
    const id = (answer as { correction?: { id?: unknown } } | null)?.correction?.id;
    if (typeof id !== "string") {
      setDebugOpens((all) => ({ ...all, [key]: { refusal: { status: 200, code: "command-result-invalid", message: "command-result-invalid", commandRevision: null } } }));
      return;
    }
    await sendDebugOpen(key, debugOpenAction(id), nextCommandId());
  };
  const sendDebugOpen = async (key: string, action: CorrectionAttempt["action"], commandId: string): Promise<void> => {
    setDebugOpens((all) => ({ ...all, [key]: { action, commandId, outcome: { kind: "pending" } } }));
    const attempt = await sendCorrectionCommand(action, commandId);
    setDebugOpens((all) => ({ ...all, [key]: attempt }));
  };
  /**
   * Decisions review withdraw spec §7 / §10.1: a withdrawal is a request record like Agree / Correct, but it never
   * advances -- the decision stays open, the lists and coverage are re-read, and its detail is read again so the
   * withdrawal shows. It is not a review, so the session count does not move.
   */
  const submitWithdraw = async (
    owner: { projectKey: string; decisionId: string },
    withdrawal: { verb: "withdraw-review" } | { verb: "withdraw-correction"; correctionId: string },
  ): Promise<void> => {
    const requestId = nextCommandId();
    const target = withdrawal.verb === "withdraw-correction" ? { correctionId: withdrawal.correctionId } : {};
    setDecisionRequests((all) => startRequest(all, { requestId, owner, verb: withdrawal.verb, payload: null, ...target }));
    try {
      const result = withdrawal.verb === "withdraw-review"
        ? await withdrawReview(owner.projectKey, owner.decisionId)
        : await withdrawCorrection(withdrawal.correctionId);
      if (!result.ok) {
        const { ok: _ok, ...refusal } = result;
        setDecisionRequests((all) => settleRequest(all, requestId, { kind: "refused", refusal }));
        // A refusal can still follow a write: the correction route's 409 after the withdrawal landed but the review
        // mark did not (final review Minor 3). Read the detail again so it shows what the files now hold.
        setDetailRefresh((n) => n + 1);
        return;
      }
      const text = withdrawal.verb === "withdraw-review" ? "decisions.reviewWithdrawn" : "decisions.correctionWithdrawn";
      setDecisionRequests((all) => settleRequest(all, requestId, { kind: "recorded", text }));
      await Promise.all([readTodo(), loadHome()]);
      setDetailRefresh((n) => n + 1);
    } catch (err) {
      setDecisionRequests((all) => settleRequest(all, requestId, { kind: "refused", refusal: failureFrom(err) }));
    }
  };
  /** "Record another" of one refused record: its own stored payload with again:true, under its own owner. */
  const recordAnother = (record: DecisionRequest): void => {
    const retry = retryPayload(record);
    if (retry !== null) void submitDecision(record.owner, "correct", retry);
  };

  // Taste refinement P1-3: once the list has been re-read after an Agree, open the row that followed the reviewed one
  // -- only if that row is still the open one and has left the list. Runs every render; returns at once when idle.
  useEffect(() => {
    if (pendingAdvance === null) return;
    setPendingAdvance(null);
    if (selected === null || rowKey(selected) !== rowKey(pendingAdvance.reviewed)) return;
    const next = nextAfterReview(pendingAdvance.before, pendingAdvance.reviewed, visibleDecisionRows);
    if (next !== null) openDecisionRow(next, "replace");
  }, [pendingAdvance, visibleDecisionRows]);

  // Taste refinement P1-3: j / k move, a agrees, c starts a correction -- on the Decisions pane only, never while
  // typing (reviewKeyAction), and never a second Agree while this decision's first is in flight (Review Focus 2).
  // No dependency array: rebound every render, so the handler always reads the current state.
  useEffect(() => {
    if (section !== "decisions" || decisionsTab !== "decisions") return;
    const onKey = (event: KeyboardEvent): void => {
      const action = reviewKeyAction(event);
      if (action === null) return;
      // Final review M6 (WCAG 2.1.4): act only with focus on the page body or inside the Decisions pane, never while it
      // sits on some other control (an account-bar or notice button), where a stray `a` would record an Agree.
      // Visual acceptance (session fb98aa31): Decisions' own nav link also counts -- clicking it is how a person
      // arrives here, and focus stays on it.
      const target = event.target as Element | null;
      if (target !== document.body && target?.closest?.('.section-pane[data-section="decisions"]') == null && target?.closest?.('.nav-item[href="#decisions"]') == null) return;
      const at = selected === null ? -1 : visibleDecisionRows.findIndex((row) => rowKey(row) === rowKey(selected));
      if (action === "next" || action === "previous") {
        const to = visibleDecisionRows[action === "next" ? at + 1 : Math.max(at - 1, 0)];
        // Final review M5: j on the last row / k on the first resolves to the open row itself; do not re-open (re-fetch) it.
        if (to !== undefined && (selected === null || rowKey(to) !== rowKey(selected))) {
          event.preventDefault(); openDecisionRow(to, "replace");
          requestAnimationFrame(() => document.querySelector('.decision-row[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" }));
        }
      } else if (action === "agree" && selected !== null && decision !== null) {
        // Fix round 1: no second Agree while one is in flight, nor once one is recorded for this row (the ledger would
        // keep a duplicate review, and the session count would count it twice).
        const record = inlineRequest(decisionRequests, selected);
        if (record?.status.kind === "pending" || (record?.status.kind === "recorded" && record.verb === "agree")) return;
        // Spec §7: nor while the open detail reads reviewed -- the Agree button is disabled then, and so is its key.
        if (decisionReview?.mine === "reviewed") return;
        event.preventDefault();
        void submitDecision({ projectKey: selected.projectKey, decisionId: selected.id }, "agree", null, undefined, { reviewed: selected, before: visibleDecisionRows });
      } else if (action === "correct") {
        const pane = document.querySelector('.section-pane[data-section="decisions"]');
        const box = pane?.querySelector<HTMLTextAreaElement>('textarea[name="because"]') ?? null;
        if (box !== null) { event.preventDefault(); box.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (error !== null) return <ErrorPage failure={error} />;

  const dismiss = (chainId: string): void => {
    const next = new Set(dismissed);
    next.add(chainId);
    setDismissed(next);
    writeDismissed(browserStorage(), next);
  };
  const summary = controlConfig !== null && control.recovery !== null ? summaryView(control) : null;
  const inline = inlineRequest(decisionRequests, selected);
  const debugOpen = selected === null ? undefined : debugOpens[correctionKey(selected.projectKey, selected.id)];
  const detail =
    selected !== null && decision !== null ? (
      <>
      <div id="overview-decision-detail" tabIndex={-1} data-overview-region="decision">
      <DecisionDetail
        decision={decision}
        draft={detailDrafts.correction[correctionKey(selected.projectKey, selected.id)]}
        onDraft={(form) => onDetailDraft("correction", correctionKey(selected.projectKey, selected.id), form)}
        onAgree={() => {
          void submitDecision({ projectKey: selected.projectKey, decisionId: selected.id }, "agree", null, undefined, { reviewed: selected, before: visibleDecisionRows });
        }}
        onCorrect={(form) => {
          const owner = { projectKey: selected.projectKey, decisionId: selected.id };
          void submitDecision(owner, "correct", correctionBody(owner, form), form);
        }}
        review={decisionReview}
        withdrawing={pendingWithdrawals(decisionRequests, { projectKey: selected.projectKey, decisionId: selected.id })}
        onWithdrawReview={() => {
          void submitWithdraw({ projectKey: selected.projectKey, decisionId: selected.id }, { verb: "withdraw-review" });
        }}
        onWithdrawCorrection={(correctionId) => {
          void submitWithdraw({ projectKey: selected.projectKey, decisionId: selected.id }, { verb: "withdraw-correction", correctionId });
        }}
      />
      </div>
      {inline?.status.kind === "recorded" && <p role="status" data-tone="ok">{t(inline.status.text)}</p>}
      {inline?.status.kind === "refused" && (
        <Refusal
          refusal={inline.payload === null ? withoutRetry(inline.status.refusal) : inline.status.refusal}
          onRecordAnother={() => recordAnother(inline)}
        />
      )}
      {debugOpen !== undefined && ("refusal" in debugOpen
        ? <RefusalNotice refusal={debugOpen.refusal} testId="debug-open-refusal" />
        : <AttemptNotice attempt={debugOpen} onResend={(action, commandId) => { void sendDebugOpen(correctionKey(selected!.projectKey, selected!.id), action, commandId); }} />)}
      </>
    ) : null;
  const modelsFor = (id: string): ModelListState | undefined => agentModels[id];
  // Spec 2026-10-15 §5 (R4): only an owner may make ccloop re-probe (the server refuses a member), so only an owner sees the button.
  const refreshModels = (account?.user.roles ?? []).includes("owner") ? (id: string): void => { void loadModels(id, true); } : undefined;

  return (
    <ProjectNames.Provider value={nameOf}>
    <SavedRunAuthorityContext.Provider value={savedRunAuthority.current}>
    <RecoveryPendingContext.Provider value={pendingQuote}>
    <Shell
      active={section}
      showAdvanced={showAdvanced}
      badges={{
        // Reported-decisions spec 2026-10-20 §6 (goal.md §1.3): the badge counts what asks for attention, so not minor rows.
        unreviewed: todo.status === "available" ? todo.data?.filter((row) => !isMinor(row)).length ?? null : null,
        chainRunning: chains?.some((r) => r.chain?.state === "running") ?? false,
        controlAlert: controlAlert(
          summary === null || control.recovery === null
            ? null
            : {
                resetRequired: summary.resetRequired,
                dispatchBlocked: summary.dispatchBlocked || control.recovery.dispatchBlocked,
                blockers: control.recovery.blockers.length,
                refusal: control.panelRefusal !== null || control.importRefusal !== null || Object.keys(control.refusals).length > 0,
              },
        ),
      }}
      footer={footerLines(summary)}
      projectControl={projectsAnswer === null ? null : (
        <ProjectControl
          answer={projectsAnswer}
          project={project}
          view={projectView}
          onAll={chooseAll}
          onProject={chooseProject}
          onAdd={async (input) => {
            const result = await addProject(input);
            if (result.ok) { await rereadAfterProjectChange(); chooseProject(result.body.project.projectKey); }
            return result;
          }}
          onRename={async (id, name) => {
            const result = await renameProject(id, name);
            if (result.ok) await rereadAfterProjectChange();
            return result;
          }}
          onAddMulti={async (input) => {
            const result = await addMultiProject(input);
            if (result.ok) { await rereadAfterProjectChange(); chooseProject(result.body.project.projectKey); }
            return result;
          }}
          onSetDirs={async (id, dirs) => {
            const result = await setProjectDirs(id, dirs);
            if (result.ok) await rereadAfterProjectChange();
            return result;
          }}
          onRemove={async (id, archiveGroups) => {
            const result = await removeProject(id, archiveGroups);
            if (result.ok) await rereadAfterProjectChange();
            return result;
          }}
        />
      )}
      banners={
        <>
          {chains !== null && <ChainBanners banners={bannersFor(chains, dismissed)} onDismiss={dismiss} />}
          {chains?.filter((repo) => repo.chain?.state === "running").map((repo) => <div key={repo.repoKey} role="status" data-tone="info" className="chain-banner">
            <a href="#chains">{t("chains.activeBanner", { chainId: repo.chain!.chainId })}</a>{" "}
            <button type="button" onClick={() => { void chainAction(async () => {
              const answer = await requestChainStop(repo.repoKey, repo.chain!.chainId);
              return answer.ok ? { kind: "stop-requested", chainId: repo.chain!.chainId } : { kind: "refused", refusal: answer };
            }); }}>{t("chains.stop")}</button>
          </div>)}
          <UncertainOperations commands={control.uncertainCommandIds}
            canResend={(command) => quotedRecoveryRun(command) !== undefined && command.recoveryRevision !== undefined
              && command.recoveryAccountId === authNow.current?.user.id && !postingRecovery.current.has(receiptKey(command))}
            onResend={(command) => { void postQuotedRecovery(command, true); }}
            onCheck={(command) => { void resolveUncertain(command, true); }}
            onDismiss={(command) => dispatchControl({ type: "command-dismissed", value: command })} />
          <DecisionOperations
            requests={noticeRequests(decisionRequests, selected)}
            projectName={nameOf}
            onDismiss={(requestId) => setDecisionRequests((all) => dismissRequest(all, requestId))}
            onRecordAnother={recordAnother}
          />
        </>
      }
    >
      {routeNotice !== null && routeNotice.section === section && (
        <p role="status" data-testid="route-notice">
          {routeNotice.kind === "missing"
            ? t("nav.routeMissing", { id: routeNotice.id, section: t(NAV_KEY[routeNotice.section]) })
            : <>{t("nav.otherProject", { id: routeNotice.id, project: nameOf(routeNotice.projectKey) })}{" "}
              <button type="button" onClick={() => { const again = routeNotice.route; chooseProject(routeNotice.projectKey); setRouteNotice(null); setPendingRoute(again); }}>
                {t("nav.switchProject", { project: nameOf(routeNotice.projectKey) })}
              </button></>}
        </p>
      )}
      {section === "decisions" && decisionOrigin !== null && selected !== null && (
        <p data-testid="decision-origin">{t("decisions.origin", { group: decisionOrigin.groupId, task: decisionOrigin.taskId ?? "—", run: decisionOrigin.runId })}</p>
      )}
      {from !== null && formatRoute(route) === from.pushedHash && <BackLine label={from.label} />}
      {/* Ruling H6(b): one Settings page; the route names its category (an old #global-settings / #project-settings maps to one). */}
      <SectionPane section="settings" active={section}>
        <SettingsPage
          category={route.kind === "settings" ? route.category : DEFAULT_SETTINGS_CATEGORY}
          global={{
            theme,
            showAdvanced,
            onAdvanced: (value) => { setShowAdvanced(value); writeShowAdvanced(browserStorage(), value); },
            language: currentLanguage(),
            onLanguage: (lang) => {
              writeLanguage(browserStorage(), lang);
              void i18n.changeLanguage(lang);
            },
            onTheme: (pref) => {
              setTheme(pref);
              writeTheme(browserStorage(), pref);
              applyTheme(document.documentElement, pref);
            },
            refusal: agentPreferences === null ? null : settingsRefusal(`@operator:${agentPreferences.operatorId}`),
            agents: agents === null || agentPreferences === null ? null : {
              agents, preferences: agentPreferences, drafts: control.drafts,
              onDraft: (key, text) => dispatchControl({ type: "draft", key, text }),
              onSave: (preferences, revision) => { void sendAgentPreferences(preferences, revision); },
              installationState: agentInstallations,
              updateNotice: agentUpdateNotice,
              updateBusy: agentUpdateBusy,
              onDetectUpdates: () => { void detectInstallationUpdates(); },
              onRefreshVersions: () => { void refreshVersions(); },
              onApplyUpdates: (ids) => { void applyInstallationUpdates(ids); },
              onRetryPendingUpdate: () => { void retryPendingInstallationUpdate(); },
              unansweredCommandId: localPendingUpdate?.commandId ?? null,
              models: modelsFor, onRefreshModels: refreshModels,
            },
          }}
          projectKey={panelRepoId ?? "unresolved"}
          pick={{ projects, project: scope.kind === "project" ? project : null, onProject: chooseProject }}
          project={{
            repoId: panelRepoId, repoLabel: panelRepoId === null ? null : repoLabel(panelRepoId),
            repoPath: repoPathOf(projects, panelRepoId),
            dir: projectKindForRepo(projects ?? [], panelRepoId) === "dir",
            refusal: panelRepoId === null ? null : settingsRefusal(`@repository:${panelRepoId}`),
            workspace: panelRepoId === null ? null : workspaces[panelRepoId] ?? null,
            integration: panelRepoId === null ? null : integrations[panelRepoId] ?? null,
            onWorkspaceMode: (mode, revision) => { if (panelRepoId !== null) void sendWorkspaceMode(panelRepoId, mode, revision); },
            onIntegrationScheme: (scheme, revision) => { if (panelRepoId !== null) void sendRepositoryIntegration(panelRepoId, scheme, revision); },
          }}
        />
      </SectionPane>
      <SectionPane section="overview" active={section}>
        {overviewNavigationFailure && <p role="alert">{overviewNavigationFailure}</p>}
        <Overview model={overviewModel} onOpen={openOverviewTarget}
          onImport={() => openOverviewTarget({ kind: "global-control", region: "import" })}
          onViewDecisions={() => { setStatus("unreviewed"); setFilter(NO_FILTER); setSelected(null); }}
          onRequirement={() => { navigationSeq.current++; setSelectedRequirement(null); navigate({ kind: "section", section: "requirements" }); }} />
      </SectionPane>
      <SectionPane section="chains" active={section}>
      {chains === null && <p className="empty">{t("chains.notLoaded")}</p>}
      {chains !== null && (
        <ChainPanel
          repos={chains}
          banners={[]}
          outcome={chainOutcome}
          onDismiss={dismiss}
          onStart={(form) => {
            void chainAction(async () => {
              const r = await requestChainStart(startChainBody(form));
              return r.ok ? { kind: "started", chainId: r.body.chainId } : { kind: "refused", refusal: r };
            });
          }}
          project={project}
          onProject={chooseProject}
          onStop={(repoKey, chainId) => {
            void chainAction(async () => {
              const r = await requestChainStop(repoKey, chainId);
              return r.ok ? { kind: "stop-requested", chainId } : { kind: "refused", refusal: r };
            });
          }}
        />
      )}
      </SectionPane>
      <SectionPane section="tasks" active={section}>
      {/* Tester #298: recovery is now read even when the summary is refused; a pane with no summary yet still says why. */}
      {(controlConfig === null || control.recovery === null || control.epoch === null) && controlLoadState("control.loading")}
      {controlConfig !== null && control.recovery !== null && control.epoch !== null && (
        <ControlPanel
          active={section === "tasks"}
          resultsScope={JSON.stringify([account?.user.id, scope])}
          roles={account?.user.roles ?? []}
          config={controlConfig}
          summary={summaryView(control)}
          listSummary={summaryView({ ...control, terminal: NO_TERMINAL_ROWS, terminalUnreadable: NO_TERMINAL_ROWS })}
          recovery={control.recovery}
          groups={control.canonical}
          selected={selectedGroup}
          drafts={control.drafts}
          uncertain={control.uncertainCommandIds.filter((command) => !command.parked)}
          refusal={control.panelRefusal}
          groupRefusals={control.refusals}
          startQueued={control.startQueued}
          importRefusal={control.importRefusal}
          {...(projectsAnswer?.editable === true ? { onRegisterPlan: async (repoId: string, path: string) => {
            // In-repo plan path spec 2026-10-21 §2.5: the browser never derives a project from a repoId; it asks the list.
            const holder = projectsAnswer.projects.find((entry) => entry.controlRepoId === repoId);
            if (holder === undefined) return { ok: false as const, code: "project-unknown", message: repoId };
            const result = await registerPlan(holder.projectKey, path);
            if (!result.ok) return { ok: false as const, code: result.code, message: result.message };
            await rereadAfterProjectChange();
            return { ok: true as const };
          } } : {})}
          refetchRequired={control.refetchRequired}
          repoId={controlRepoId}
          scope={scope}
          repoLabel={repoLabel}
          targets={targets}
          focusRequest={overviewFocus?.request}
          importFocusRequest={overviewFocus?.target.kind === "global-control" && overviewFocus.target.region === "import" ? overviewFocus.request : undefined}
          onFlowStarted={(flowRunId) => navigate({ kind: "flow-run", section: "board", flowRunId })}
          focus={overviewFocus?.target.kind === "group" ? overviewFocus.target : null}
          onSelect={(id) => {
            const card = displayedHistory?.snapshot().cards.find(row => row.groupId === id);
            if (card !== undefined && displayedHistory !== null) { void openHistoryCard(card, displayedHistory); return; }
            navigationSeq.current++; setOverviewFocus(null); setSelectedGroup(id); navigate({ kind: "group", section: "tasks", groupId: id, region: null, taskId: null });
          }}
          route={route.kind === "group" ? route : selectedGroup === null ? null : groupRoutes.current[selectedGroup] ?? null}
          onRouteChange={(groupId, region, taskId) => navigate({ kind: "group", section: "tasks", groupId, region, taskId }, { replace: true })}
          onSelectRequirement={(id) => {
            const card = displayedHistory?.snapshot().cards.find(row => row.groupId === id);
            if (card !== undefined && displayedHistory !== null) { void openHistoryCard(card, displayedHistory); return; }
            navigationSeq.current++; setOverviewFocus(null); setSelectedRequirement(id); navigate({ kind: "requirement", section: "requirements", groupId: id }); void readRequirement(id);
          }}
          onSourceRequirement={(id) => { navigationSeq.current++; setOverviewFocus(null); setSelectedRequirement(id); navigate({ kind: "requirement", section: "requirements", groupId: id }); void readRequirement(id); }}
          onGroupAction={(groupId, verb, repoId) => { void sendGroupCardAction(groupId, verb, repoId); }}
          onGroupBulk={(id, verb, owner) => sendGroupCardAction(id, verb, owner, true)}
          onOpenDispatch={(groupId) => { navigate({ kind: "group", section: "tasks", groupId, region: null, taskId: null }); const request = ++navigationSeq.current; setSelectedGroup(groupId); setOverviewFocus({ target: { kind: "group", groupId, region: "dispatch", taskId: null, runId: null }, request }); }}
          onDraft={(key, text) => dispatchControl({ type: "draft", key, text })}
          onCommand={(action) => sendControl(action)}
          onCommands={(actions) => {
            void sendControlSequence(actions);
          }}
          controlState={control}
          {...(control.terminalCounts === undefined ? {} : { terminalCounts: control.terminalCounts })}
          filterControl={{ value: taskFilter, onChange: (next) => {
            if (next !== taskFilter) leaveTasks();
            setTaskFilter(next);
          } }}
          history={displayedHistory === null ? undefined : { ...displayedHistory.snapshot(), retry: () => displayedHistory.retry() }}
          onRecoveryRetry={(target) => {
            // Spec §11 R1: built now, from the target's own current summary; nothing is sent when it may not be.
            const action = recoveryRetryAction(controlNow.current, target);
            if (action !== null) void sendControl(action);
          }}
          onRecoveryReread={() => void readControlTick()}
          workspace={panelRepoId === null ? null : workspaces[panelRepoId] ?? null}
          workspaceFor={(repoId) => workspaces[repoId] ?? null}
          integration={panelRepoId === null ? null : integrations[panelRepoId] ?? null}
          integrationFor={(repoId) => integrations[repoId] ?? null}
          onProjectDelivery={chooseProjectDelivery}
          decisionsFor={(groupId) => groupDecisions[groupId] ?? null}
          onCorrectDecision={openDecisionById}
          agents={agents}
          preferences={agentPreferences}
          previews={previews}
          onRereadPreview={manualReread}
            retryNotice={retryNotice(agents === null ? agentsRetry : previewRetry)}
          agentsFailure={agentsFailure}
          models={modelsFor} onRefreshModels={refreshModels}
        />
      )}
      </SectionPane>
      <SectionPane section="board" active={section}>
        {/* Mounted only while shown: its cards would otherwise duplicate the Task control list's buttons in every pane. */}
        {section !== "board" ? null : controlConfig === null || control.recovery === null || control.epoch === null ? controlLoadState("control.loadingBoard") : (
          <FlowBoard groups={summaryView(control).groups} epoch={control.epoch} scope={scope} repoLabel={repoLabel} prefs={boardPrefs} onPrefs={setBoardPrefs}
            {...(control.terminalCounts === undefined ? {} : { terminalCounts: control.terminalCounts })}
            openFlowRunId={route.kind === "flow-run" ? route.flowRunId : null}
            onOpenFlowRun={(flowRunId) => navigate(flowRunId === null ? { kind: "section", section: "board" } : { kind: "flow-run", section: "board", flowRunId })}
            onOpen={(group) => {
              navigationSeq.current++; setOverviewFocus(null);
              if (group.state === "clarifying") { setSelectedRequirement(group.groupId); navigate({ kind: "requirement", section: "requirements", groupId: group.groupId }); void readRequirement(group.groupId); return; }
              setSelectedGroup(group.groupId); navigate({ kind: "group", section: "tasks", groupId: group.groupId, region: null, taskId: null });
            }}
            // Tester #552: a draft whose confirm waits for the person opens at its preparation region (the confirm button),
            // as the requirement page's "go to preparation" does.
            onPrepare={(group) => { const request = ++navigationSeq.current; setOverviewFocus({ target: { kind: "group", groupId: group.groupId, region: "preparation", taskId: null, runId: null }, request }); setSelectedGroup(group.groupId); navigate({ kind: "group", section: "tasks", groupId: group.groupId, region: "preparation", taskId: null }); void readControlGroup(group.groupId); }}
            onCommand={(action) => { void sendControl(action); }}
            // Tester #94: a card menu archives as a Tasks card does, and a refused card action is said on its card.
            onGroupAction={(groupId, verb, repoId) => { void sendGroupCardAction(groupId, verb, repoId); }} groupRefusals={control.refusals} />
        )}
      </SectionPane>
      <SectionPane section="requirements" active={section}>
        {/* Tester #298: recovery is now read even when the summary is refused; a list with no summary yet still says why. */}
        {(controlConfig === null || control.recovery === null || control.epoch === null) && controlLoadState("control.loading")}
        {controlConfig !== null && control.recovery !== null && control.epoch !== null && (
          <RequirementsPanel config={controlConfig} summary={summaryView(control)} views={requirementViews} selected={selectedRequirement} agents={agents}
            {...(control.terminalCounts === undefined ? {} : { terminalCounts: control.terminalCounts })} onTerminalWanted={setRequirementsWantTerminal}
            preferences={agentPreferences?.preferences ?? null}
            models={modelsFor} onModels={(id) => { void loadModels(id, false); }}
            onPrepare={(groupId) => { const request = ++navigationSeq.current; setOverviewFocus({ target: { kind: "group", groupId, region: "preparation", taskId: null, runId: null }, request }); setSelectedGroup(groupId); navigate({ kind: "group", section: "tasks", groupId, region: "preparation", taskId: null }); void readControlGroup(groupId); }}
            onGroupAction={(groupId, verb, repoId) => { void sendGroupCardAction(groupId, verb, repoId); }}
            groupRefusals={control.refusals}
            focus={overviewFocus?.target.kind === "requirement" ? overviewFocus.target : null}
            language={currentLanguage()} refusal={selectedRequirement === null ? requirementRefusal : Object.hasOwn(requirementRefusalsByGroup, selectedRequirement) ? requirementRefusalsByGroup[selectedRequirement] ?? null : requirementRefusal} kept={requirementKept}
            scope={scope} repoLabel={repoLabel} targets={targets} drafts={detailDrafts} onDraft={onDetailDraft}
            repoId={controlRepoId} onRepo={(repoId) => { const entry = projects?.find((p) => p.controlRepoId === repoId); if (entry) chooseProject(entry.projectKey); }}
            onSelect={(groupId) => { navigationSeq.current++; setOverviewFocus(null); setSelectedRequirement(groupId); void readRequirement(groupId); }}
            onCommand={(action, submitted) => {
              void (async () => {
                const revision = await sendControl(action, undefined, undefined, "requirement");
                // Spec §11 R2: a success clears the submitted draft only if it is unchanged since; a failure keeps it.
                if (revision !== null && submitted) setDetailDrafts((all) => clearIfUnchanged(all, submitted.slot, submitted.key, submitted.value as DetailDrafts[DraftSlot][string]));
              })();
            }} />
        )}
      </SectionPane>
      <SectionPane section="decisions" active={section}>
        {/* Toggle buttons, not ARIA tabs: the group view's region tabs are the page's one tablist. */}
        <div role="group" aria-label={t("corrections.tabs")} className={tabButtonRow}>
          {(["decisions", "corrections"] as const).map((tab) => (
            <button key={tab} type="button" className={tabButton} aria-pressed={decisionsTab === tab} onClick={() => navigate(tab === "corrections" ? { kind: "corrections", section: "decisions" } : { kind: "section", section: "decisions" }, { replace: true })}>
              {t(tab === "decisions" ? "corrections.tabDecisions" : "corrections.tabCorrections")}
            </button>
          ))}
        </div>
        {decisionsTab === "corrections" ? <CorrectionsView active={section === "decisions"} /> : <>
        {todo.status !== "available" && <p role="status">{t("overview.source.decisions")} · {t(`overview.status.${todo.status}`)}{todo.error ? ` · ${todo.error}` : ""}</p>}
        {projects === null ? (
          // Plan decision P2: without a project list the rows keep today's repository filter.
          <DecisionsView rows={scopedDecisionRows} status={status} onStatus={setStatus} loading={statusLoading} sourceStatus={status === "unreviewed" ? todo.status : undefined} filter={effectiveDecisionFilter} onFilter={setFilter} selected={selected} onOpen={(row) => openDecisionRow(row, "push")} detail={detail} reviewedCount={reviewedThisSession} showMinor={showMinor} onShowMinor={setShowMinor} majorOutsideHighTier={majorOutsideInView} />
        ) : (
          // With one, the pane follows the global scope: rows are restricted here, and its repository select is the sidebar's.
          <DecisionsView
            rows={scopedDecisionRows}
            status={status}
            onStatus={setStatus}
            loading={statusLoading} sourceStatus={status === "unreviewed" ? todo.status : undefined}
            filter={effectiveDecisionFilter}
            onFilter={setFilter}
            selected={selected}
            onOpen={(row) => openDecisionRow(row, "push")}
            detail={detail}
            reviewedCount={reviewedThisSession}
            showMinor={showMinor}
            onShowMinor={setShowMinor}
            majorOutsideHighTier={majorOutsideInView}
            scope={{
              projects,
              value: scope.kind === "all" ? ALL_PROJECTS : project ?? "",
              allowAll: allowsAll(projects.length),
              onChange: (value) => (value === ALL_PROJECTS ? chooseAll() : chooseProject(value)),
            }}
          />
        )}
        </>}
      </SectionPane>
      <SectionPane section="memory" active={section}>
        <MemoryView active={section === "memory"} project={project} onProject={chooseProject} />
      </SectionPane>
      <SectionPane section="metrics" active={section}>
        {metricsFailure !== null ? <ErrorPage failure={metricsFailure} /> : home === null ? <p>{t("shell.loading")}</p> : <MetricsView report={home.report} coverage={home.coverage} />}
        {/* Accounts spec §7: usage is per control repository, so a project the control plane does not hold offers All only. */}
        <UsagePanel project={controlRepoId ?? null} active={section === "metrics"} />
      </SectionPane>
    </Shell>
    </RecoveryPendingContext.Provider>
    </SavedRunAuthorityContext.Provider>
    </ProjectNames.Provider>
  );
}
