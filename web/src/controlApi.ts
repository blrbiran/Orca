import type {PanelPartialSelectionV1, SavedResultEligibilityV1} from "./controlTypes.js";
import type { AllowRequestV1, ConfirmKnownRedV1 } from "./controlTypes.js";
import { WEB_ACTIVITY_KINDS } from "./controlTypes.js";
/**
 * Task 9: the browser's only door to the control plane.
 *
 * Nothing in this module decides anything. A read returns the server's DTO; a
 * write returns either the server's own answer (2xx or a durable 4xx, both of
 * which have a ledger row) or `uncertain`, which is what a lost response, a
 * never-answered fetch and every 5xx collapse to: the command may or may not
 * have committed, so the caller keeps the id and looks it up (spec §9.3). A
 * caller that guessed "it failed" and re-issued with a new id would be creating
 * a second execution the ledger never asked for.
 */
import { csrfHeader, failureFrom, noteAnswer } from "./api.js";
import { CONTROL_COMMAND_PATHS } from "../../src/shared/controlCommandPaths.js";
import { readTaskHistoryResponse, TASK_HISTORY_PAGE_LIMIT, type TaskHistoryRead, type TaskHistoryV1 } from "../../src/contracts/taskHistoryProtocol.js";
import i18n from "./i18n.js";
import { isRecoveryReceipt, readRecoveryQuote } from "./singleCallRecoveryWire.js";
import type {
  AgentPreferencesViewV1,
  AgentInstallationStateV1,
  AgentInstallationPreviewV1,
  AgentSelectionPreviewV1,
  AgentModelsViewV1,
  AgentVersionRefreshV1,
  AgentsViewV1,
  CommandEnvelopeV1,
  CommandErrorV1,
  CommandLookupV1,
  CommandSuccessV1,
  ConfirmPayloadV1,
  ContinueTaskPayloadV1,
  ControlConfigV1,
  ControlSummaryV1,
  CorrectionClosePayloadV1,
  CorrectionDebugOpenPayloadV1,
  CorrectionListV1,
  EvidenceManifestV1,
  GroupDecisionsViewV1,
  GroupViewV1,
  HandoffStopPayloadV1,
  TaskHandoffContentV1,
  ImportPlanPayloadV1,
  IntegrationSchemeV1,
  PlanLibraryEntryViewV1,
  PlanLibraryListViewV1,
  ProposalEditPayloadV1,
  ProposalSetAgentPayloadV1,
  RecoveryRetryPayloadV1,
  RetryTaskPayloadV1,
  SettleUnknownUsagePayloadV1,
  RecoveryViewV1,
  RepositoryIntegrationV1,
  RepositoryWorkspaceV1,
  RequirementAnswerPayloadV1,
  RequirementConsensusPayloadV1,
  RequirementDraftAcceptPayloadV1,
  RequirementDraftEditPayloadV1,
  RequirementClarityV1,
  RequirementScopeV1,
  RequirementDraftFeedbackPayloadV1,
  RequirementOpenPayloadV1,
  RequirementViewV1,
  ResumeFromHandoffPayloadV1,
  RunActivityV1,
  ScheduleFiresViewV1,
  SchedulesViewV1,
  SetGroupIntegrationPayloadV1,
  SetLimitPayloadV1,
  SetTaskLabelsPayloadV1,
  SetTaskLoopPayloadV1,
  UsageViewV1,
  RunTranscriptsV1,
  TranscriptPageV1,
  TranscriptWindowV1,
  OpenGroupsV1,
  GroupHistoryV1,
} from "./controlTypes.js";
import type { ControlRefusal, UncertainCommand } from "./controlState.js";

export const UNCERTAIN_COMMANDS_KEY = "orca.control.uncertain";

const segment = (value: string): string => encodeURIComponent(value);

function refusalOf(what: string, status: number | null, body: unknown, fallbackMessage: string): ControlRefusal {
  const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const error = typeof fields.error === "object" && fields.error !== null ? (fields.error as Partial<CommandErrorV1>) : undefined;
  return {
    status,
    code: typeof error?.code === "string" ? error.code : typeof fields.code === "string" ? fields.code : `http-${status ?? "unreachable"}`,
    message: typeof error?.message === "string" ? error.message : typeof fields.message === "string" ? fields.message : `${what}: ${fallbackMessage}`,
    commandRevision: typeof error?.commandRevision === "number" ? error.commandRevision : null,
  };
}

export class ControlRequestError extends Error {
  constructor(readonly refusal: ControlRefusal) {
    super(`${refusal.code}: ${refusal.message}`);
    this.name = "ControlRequestError";
  }
}

/** What the page shows for anything a control request threw. */
export function controlFailureFrom(err: unknown): ControlRefusal {
  if (err instanceof ControlRequestError) return err.refusal;
  const refusal = failureFrom(err);
  return { status: refusal.status, code: refusal.code, message: refusal.message, commandRevision: null };
}

export type AdvisoryRead = { kind: "stale" } | { kind: "response"; status: number; body: unknown } | { kind: "network-error"; error: unknown };

let advisoryActive = 0;
const advisoryWaiting: Array<() => void> = [];

/** Optional reads must not report a stale session's 401 to the global auth gate. */
export async function controlGetAdvisory(path: string, isCurrent: () => boolean, signal?: AbortSignal): Promise<AdvisoryRead> {
  if (advisoryActive < 4) advisoryActive += 1;
  else await new Promise<void>((resolve) => advisoryWaiting.push(resolve));
  try {
    if (!isCurrent() || signal?.aborted) return { kind: "stale" };
    const response = await fetch(path, signal === undefined ? undefined : { signal });
    const body: unknown = await response.json().catch(() => undefined);
    if (!isCurrent()) return { kind: "stale" };
    noteAnswer(response.status, body);
    return { kind: "response", status: response.status, body };
  } catch (error) {
    return isCurrent() ? { kind: "network-error", error } : { kind: "stale" };
  } finally {
    const next = advisoryWaiting.shift();
    if (next === undefined) advisoryActive -= 1; else next();
  }
}

export const STALE_CONTROL_READ = Symbol();

export function controlGet<T>(path: string, signal?: AbortSignal): Promise<T>;
export function controlGet<T>(path: string, signal: AbortSignal | undefined, isCurrent: () => boolean): Promise<T | typeof STALE_CONTROL_READ>;
export async function controlGet<T>(path: string, signal?: AbortSignal, isCurrent?: () => boolean): Promise<T | typeof STALE_CONTROL_READ> {
  if (isCurrent?.() === false) return STALE_CONTROL_READ;
  let res: Response;
  try {
    res = await fetch(path, signal === undefined ? undefined : { signal });
  } catch (err) {
    if (isCurrent?.() === false) return STALE_CONTROL_READ;
    throw new ControlRequestError(refusalOf(`GET ${path}`, null, undefined, err instanceof Error ? err.message : i18n.t("panelErrors.noAnswer")));
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (isCurrent?.() === false) return STALE_CONTROL_READ;
  noteAnswer(res.status, body);
  if (!res.ok) throw new ControlRequestError(refusalOf(`GET ${path}`, res.status, body, i18n.t("panelErrors.answered", { status: res.status })));
  return body as T;
}

/**
 * Gaps spec §4.7: POST /api/control/flows/:runId/attachments -- one screenshot's raw bytes into the run's attachment
 * store; the answer names its id (`<sha256>.<ext>`). A refusal (`flow-attachment-invalid`, too large, no answer) comes
 * back as one, never as an id.
 */
export async function uploadFlowAttachment(runId: string, file: File): Promise<{ ok: true; id: string } | { ok: false; refusal: ControlRefusal }> {
  const path = `/api/control/flows/${encodeURIComponent(runId)}/attachments`;
  const what = `POST ${path}`;
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "content-type": file.type || "application/octet-stream", ...csrfHeader() }, body: file });
  } catch (err) {
    return { ok: false, refusal: refusalOf(what, null, undefined, err instanceof Error ? err.message : i18n.t("panelErrors.neverAnswered")) };
  }
  const body: unknown = await res.json().catch(() => undefined);
  noteAnswer(res.status, body);
  const id = (body as { id?: unknown } | undefined)?.id;
  if (res.ok && typeof id === "string") return { ok: true, id };
  return { ok: false, refusal: refusalOf(what, res.status, body, i18n.t("panelErrors.answered", { status: res.status })) };
}

/** GET /api/control/config -- src/panel/controlApi.ts. */
export const fetchControlConfig = (): Promise<ControlConfigV1> => controlGet<ControlConfigV1>("/api/control/config");
/**
 * #646e spec §3, open-deltas spec §3: GET /api/control/open-groups -- the open groups only. With the client's cursor
 * (both keys together) the answer is a delta to it, or a reset when the server cannot answer one; without, a reset.
 */
type OpenGroupCursor = { changeSeq: number; generation: number };
export function fetchOpenGroups(cursor?: OpenGroupCursor): Promise<OpenGroupsV1>;
export function fetchOpenGroups(cursor: OpenGroupCursor | undefined, active: () => boolean, signal?: AbortSignal): Promise<OpenGroupsV1 | typeof STALE_CONTROL_READ>;
export function fetchOpenGroups(cursor?: OpenGroupCursor, active?: () => boolean, signal?: AbortSignal): Promise<OpenGroupsV1 | typeof STALE_CONTROL_READ> {
  const query = cursor === undefined ? "" : `?sinceChangeSeq=${cursor.changeSeq}&generation=${cursor.generation}`;
  return active === undefined ? controlGet<OpenGroupsV1>(`/api/control/open-groups${query}`)
    : controlGet<OpenGroupsV1>(`/api/control/open-groups${query}`, signal, active);
}
/**
 * #646e spec §3 item 3: GET /api/control/group-history -- one page of the terminal groups a surface shows (v2 keyset
 * cursor): every one for Tasks and the board, only requirement groups for Requirements. #716: one project's (`repoId`),
 * or every project's (null, All projects); the server skips another project's group before deriving it.
 */
export function fetchGroupHistory(surface: "tasks" | "requirements", repoId: string | null, cursor: string | undefined, isCurrent: () => boolean): Promise<GroupHistoryV1 | typeof STALE_CONTROL_READ> {
  const query = `?kind=terminal&surface=${surface}${repoId === null ? "" : `&repoId=${encodeURIComponent(repoId)}`}&limit=100${cursor === undefined ? "" : `&cursor=${cursor}`}`;
  return controlGet<GroupHistoryV1>(`/api/control/group-history${query}`, undefined, isCurrent);
}
export async function fetchTaskHistory(read: TaskHistoryRead, isCurrent: () => boolean, signal?: AbortSignal): Promise<TaskHistoryV1 | typeof STALE_CONTROL_READ> {
  const query = new URLSearchParams({ kind: read.kind });
  if (read.repoId !== null) query.set("repoId", read.repoId);
  if ("ids" in read) query.set("ids", read.ids.join(","));
  else {
    query.set("limit", String(TASK_HISTORY_PAGE_LIMIT));
    if (read.cursor !== null) query.set("cursor", read.cursor);
  }
  const value = await controlGet<unknown>(`/api/control/task-history?${query}`, signal, isCurrent);
  if (value === STALE_CONTROL_READ || !isCurrent()) return STALE_CONTROL_READ;
  const answer = readTaskHistoryResponse(value, read);
  if (answer === null) throw new ControlRequestError({ status: 200, code: "task-history-response-invalid",
    message: i18n.t("panelErrors.taskHistoryResponseInvalid"), commandRevision: null });
  return answer;
}
/** GET /api/control/groups/:groupId -- the canonical view of one group. */
export function fetchControlGroup(groupId: string): Promise<GroupViewV1>;
export function fetchControlGroup(groupId: string, active: () => boolean): Promise<GroupViewV1 | typeof STALE_CONTROL_READ>;
export function fetchControlGroup(groupId: string, active?: () => boolean): Promise<GroupViewV1 | typeof STALE_CONTROL_READ> {
  const path = `/api/control/groups/${segment(groupId)}`;
  return active === undefined ? controlGet<GroupViewV1>(path) : controlGet<GroupViewV1>(path, undefined, active);
}
/** GET /api/control/groups/:groupId/confirm-known-red -- the confirm step's own read (#341 L4, Task 4 review I-1). */
export const fetchConfirmKnownRed = (groupId: string): Promise<ConfirmKnownRedV1> =>
  controlGet<ConfirmKnownRedV1>(`/api/control/groups/${segment(groupId)}/confirm-known-red`);
/** GET /api/control/groups/:groupId/requirement -- one requirement in full (N1 spec §11.2). */
export async function fetchSingleCallRecovery(groupId: string, runId: string, signal: AbortSignal, current: () => boolean, accountId?: string) {
  const body = await controlGet<unknown>(`/api/control/groups/${segment(groupId)}/runs/${segment(runId)}/recovery-quote`, signal, current);
  return body === STALE_CONTROL_READ ? body : readRecoveryQuote(body, groupId, runId, accountId);
}

export function fetchRequirement(groupId: string): Promise<RequirementViewV1>;
export function fetchRequirement(groupId: string, active: () => boolean): Promise<RequirementViewV1 | typeof STALE_CONTROL_READ>;
export function fetchRequirement(groupId: string, active?: () => boolean): Promise<RequirementViewV1 | typeof STALE_CONTROL_READ> {
  const path = `/api/control/groups/${segment(groupId)}/requirement`;
  return active === undefined ? controlGet<RequirementViewV1>(path) : controlGet<RequirementViewV1>(path, undefined, active);
}
/** GET /api/control/groups/:groupId/decisions -- control run decisions plan Task 8: the group's decisions, read from refs. */
export const fetchGroupDecisions = (groupId: string): Promise<GroupDecisionsViewV1> =>
  controlGet<GroupDecisionsViewV1>(`/api/control/groups/${segment(groupId)}/decisions`);
/** GET /api/control/groups/:groupId/handoffs/:taskId/:runId -- tester follow-up G Part 4.7: one run's stored handoff. */
export const fetchTaskHandoff = (groupId: string, taskId: string, runId: string): Promise<TaskHandoffContentV1> =>
  controlGet<TaskHandoffContentV1>(`/api/control/groups/${segment(groupId)}/handoffs/${segment(taskId)}/${segment(runId)}`);
/** GET /api/control/corrections -- debug task plan Task 10: every correction, its debug groups and its closed state. */
export const readCorrections = (): Promise<CorrectionListV1> => controlGet<CorrectionListV1>("/api/control/corrections");
/** GET /api/control/recovery -- every blocker the panel can see, across groups. */
export function fetchControlRecovery(): Promise<RecoveryViewV1>;
export function fetchControlRecovery(active: () => boolean, signal?: AbortSignal): Promise<RecoveryViewV1 | typeof STALE_CONTROL_READ>;
export function fetchControlRecovery(active?: () => boolean, signal?: AbortSignal): Promise<RecoveryViewV1 | typeof STALE_CONTROL_READ> {
  return active === undefined ? controlGet<RecoveryViewV1>("/api/control/recovery") : controlGet<RecoveryViewV1>("/api/control/recovery", signal, active);
}
/** GET /api/control/runs/:runId/evidence -- the manifest of raw evidence retained for one run. */
export const fetchRunEvidence = (runId: string): Promise<EvidenceManifestV1> =>
  controlGet<EvidenceManifestV1>(`/api/control/runs/${segment(runId)}/evidence`);

/**
 * Live transcript spec §12.3: the transcript reads, keyed by Orca run. The flow run page, the task detail and the group's
 * runs table all call these same helpers. `include=thinking` is never sent in v1 (spec §10.3, ruling 2).
 */
export const fetchRunTranscripts = (runId: string): Promise<RunTranscriptsV1> =>
  controlGet<RunTranscriptsV1>(`/api/control/runs/${segment(runId)}/transcripts`);
export type TranscriptWindowAsk = { tail: true } | { before: number } | { after: number };
const callPath = (runId: string, call: { attempt: number; phase: string; seq: number }): string =>
  `/api/control/runs/${segment(runId)}/transcripts/${call.attempt}/${segment(call.phase)}/${call.seq}`;
export const fetchTranscriptWindow = (runId: string, call: { attempt: number; phase: string; seq: number }, ask: TranscriptWindowAsk): Promise<TranscriptWindowV1> =>
  controlGet<TranscriptWindowV1>(`${callPath(runId, call)}?${"tail" in ask ? "tail=1" : "before" in ask ? `before=${ask.before}` : `after=${ask.after}`}`);
export const fetchTranscriptPage = (runId: string, call: { attempt: number; phase: string; seq: number }, at: number, page: number, field?: { i: number; name: string }): Promise<TranscriptPageV1> =>
  controlGet<TranscriptPageV1>(`${callPath(runId, call)}/expand?at=${at}&page=${page}${field === undefined ? "" : `&i=${field.i}&field=${segment(field.name)}`}`);

export const fetchSavedResultEligibility=(runId:string):Promise<SavedResultEligibilityV1>=>controlGet(`/api/control/runs/${segment(runId)}/saved-result-eligibility`);

/** GET /api/control/runs/:runId/activity -- issue-fixes spec §5.2: the run's newest 200 activity rows. */
const activityKinds = new Set<string>(WEB_ACTIVITY_KINDS);
function activityResponse(runId: string, value: unknown): RunActivityV1 {
  const invalid = (): never => { throw new ControlRequestError({ status: 200, code: "activity-response-invalid", message: i18n.t("control.activity.responseInvalid"), commandRevision: null }); };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid();
  const answer = value as Record<string, unknown>;
  if (answer.schema !== "orca-run-activity-v1" || answer.runId !== runId || !Array.isArray(answer.entries) || answer.entries.length > 200 || Object.keys(answer).some(key => !["schema", "runId", "entries"].includes(key))) return invalid();
  let previous = Number.POSITIVE_INFINITY;
  for (const item of answer.entries) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return invalid();
    const entry = item as Record<string, unknown>;
    if (!Number.isSafeInteger(entry.seq) || (entry.seq as number) <= 0 || (entry.seq as number) >= previous
      || Object.keys(entry).some(key => !["seq", "groupId", "taskId", "runId", "at", "kind", "body"].includes(key))
      || typeof entry.groupId !== "string" || !entry.groupId || entry.runId !== runId
      || !(entry.taskId === null || typeof entry.taskId === "string")
      || !Number.isSafeInteger(entry.at) || (entry.at as number) < 0
      || !activityKinds.has(String(entry.kind))
      || typeof entry.body !== "object" || entry.body === null || Array.isArray(entry.body)) return invalid();
    previous = entry.seq as number;
  }
  return answer as RunActivityV1;
}
export const fetchRunActivity = async (runId: string): Promise<RunActivityV1> =>
  activityResponse(runId, await controlGet<unknown>(`/api/control/runs/${segment(runId)}/activity`));

/** Accounts spec §5.3: GET /api/control/usage with the query the Usage panel's pickers name (web/src/UsagePanel.tsx). */
export const fetchUsageView = (query: string): Promise<UsageViewV1> => controlGet<UsageViewV1>(`/api/control/usage?${query}`);

/** Agent selection spec §6.8: the installation table, as ccloop answered it through the panel. */
export const fetchAgentsView = (): Promise<AgentsViewV1> => controlGet<AgentsViewV1>("/api/control/agents");
/** Spec 2026-10-15 §5 (R3, R4): one installation's models, from ccloop's cache unless `refresh` (owner only) asks it to probe. */
/**
 * The panel bounds its own ccloop call at 60 s (src/panel/controlAssembly.ts PORT_TIMEOUT_MS); a read with no answer
 * past that would keep the page's in-flight mark set and skip every background re-read until an owner's Refresh
 * (session 4de777f4 deferred minor). Past this bound the read fails and the list shows as unavailable.
 */
export const MODEL_READ_TIMEOUT_MS = 75_000;
/** A read is a GET of ccloop's cached list; a refresh re-probes the agent's CLI, so it is a POST carrying the CSRF header. */
export async function fetchAgentModels(installation: string, refresh = false): Promise<AgentModelsViewV1> {
  const path = `/api/control/agents/${segment(installation)}/models`;
  if (!refresh) return controlGet<AgentModelsViewV1>(path, AbortSignal.timeout(MODEL_READ_TIMEOUT_MS));
  return controlProbe<AgentModelsViewV1>(`${path}/refresh`, AbortSignal.timeout(MODEL_READ_TIMEOUT_MS));
}
export const AGENT_PREFERENCES_PATH = "/api/control/operator/agent-preferences";
/** This panel operator's defaults and the revision they are at. */
export const fetchAgentPreferences = (): Promise<AgentPreferencesViewV1> => controlGet<AgentPreferencesViewV1>(AGENT_PREFERENCES_PATH);
export const AGENT_UPDATE_PATH = "/api/control/operator/apply-agent-update";
const PENDING_AGENT_UPDATE_KEY = "orca.agent-update.pending";
export type PendingAgentUpdateEnvelope = { commandId: string; expectedRevision: number; payload: { previewId: string; baseTableHash: string; acceptedChangeIds: string[] } };
export function readPendingAgentUpdate(storage: Storage | null | undefined): PendingAgentUpdateEnvelope | null {
  try {
    const raw = storage?.getItem(PENDING_AGENT_UPDATE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const row = value as Partial<PendingAgentUpdateEnvelope>;
    if (typeof row.commandId !== "string" || !Number.isSafeInteger(row.expectedRevision) || row.expectedRevision! < 0
      || typeof row.payload?.previewId !== "string" || !/^[a-f0-9]{64}$/.test(row.payload.baseTableHash)
      || !Array.isArray(row.payload.acceptedChangeIds) || !row.payload.acceptedChangeIds.every((id) => typeof id === "string")) return null;
    return row as PendingAgentUpdateEnvelope;
  } catch { return null; }
}
export function writePendingAgentUpdate(storage: Storage | null | undefined, value: PendingAgentUpdateEnvelope | null): void {
  try { if (value === null) storage?.removeItem(PENDING_AGENT_UPDATE_KEY); else storage?.setItem(PENDING_AGENT_UPDATE_KEY, JSON.stringify(value)); }
  catch { /* Browsers without session storage still retain the in-memory command for this page. */ }
}
export const fetchAgentInstallationState = (): Promise<AgentInstallationStateV1> => controlGet<AgentInstallationStateV1>("/api/control/operator/agent-installations");
/** A probe sent as a POST with an empty body (it changes no ledger, but it spawns an agent CLI, so it carries the CSRF header). */
async function controlProbe<T>(path: string, signal?: AbortSignal): Promise<T> {
  // A network failure or the read's time bound throws as fetch threw it; controlFailureFrom names it for the page.
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", ...csrfHeader() }, body: "{}", ...(signal === undefined ? {} : { signal }) });
  const body: unknown = await res.json().catch(() => undefined);
  noteAnswer(res.status, body);
  if (!res.ok) throw new ControlRequestError(refusalOf(`POST ${path}`, res.status, body, i18n.t("panelErrors.answered", { status: res.status })));
  return body as T;
}
/** Agent version auto-refresh spec 2026-10-20 §3.3: record the versions the installed CLIs answer now (owner only). */
export const refreshAgentVersions = (): Promise<AgentVersionRefreshV1> => controlProbe<AgentVersionRefreshV1>("/api/control/agents/refresh-versions");
export const detectAgentInstallations = (): Promise<AgentInstallationPreviewV1> => controlProbe<AgentInstallationPreviewV1>("/api/control/operator/agent-update-preview");
/** The confirm's own resolution of a group's agent slots, for the proposal version the server holds now. */
export const fetchAgentPreview = (groupId: string): Promise<AgentSelectionPreviewV1> =>
  controlGet<AgentSelectionPreviewV1>(`/api/control/groups/${segment(groupId)}/agent-preview`);

/** Execution driver spec §3.2: a trusted repository's workspace mode and the revision it is at. */
export const fetchRepositoryWorkspace = (repoId: string): Promise<RepositoryWorkspaceV1> =>
  controlGet<RepositoryWorkspaceV1>(`/api/control/repositories/${segment(repoId)}/workspace`);

export const workspaceModePath = (repoId: string): string => `/api/control/repositories/${segment(repoId)}/workspace-mode`;

/** Integration spec §3.4: a trusted repository's integration default and the settings revision it is at. */
export const fetchRepositoryIntegration = (repoId: string): Promise<RepositoryIntegrationV1> =>
  controlGet<RepositoryIntegrationV1>(`/api/control/repositories/${segment(repoId)}/integration`);

export const integrationSchemePath = (repoId: string): string => `/api/control/repositories/${segment(repoId)}/integration`;

/** Checks spec 2026-10-22 §4.3: the effective check settings of one project, or of the global layer alone. */
export type ChecksScope = "global" | { repoId: string };
export const checksReadPath = (scope: ChecksScope): string => (scope === "global" ? "/api/control/checks" : `/api/control/checks?repoId=${segment(scope.repoId)}`);
/**
 * §4.4: where each check command of a scope is sent. The project layer and its run-now / resume are repository-scoped
 * (the repository settings revision); the global layer and its locks are `@orchestration`'s.
 */
export function checksCommandPath(scope: ChecksScope, verb: "set-check-settings" | "set-scheduled-check" | "set-check-locks" | "run-check-now" | "resume-check"): string {
  const leaf = { "set-check-settings": "settings", "set-scheduled-check": "scheduled", "set-check-locks": "locks", "run-check-now": "run", "resume-check": "resume" }[verb];
  return scope === "global" ? `/api/control/operator/checks/${leaf}` : `/api/control/repositories/${segment(scope.repoId)}/checks/${leaf}`;
}
/** §6.5, §7: a model review's record and its dismissals, by the review group's id. */
export const reviewRecordPath = (reviewGroupId: string): string => `/api/control/checks/reviews/${segment(reviewGroupId)}`;

/** Scheduled flows and groups spec §11.1, §13.3: the schedule and plan-library reads and the routes a schedule's writes use. */
export const schedulesReadPath = (repoId: string): string => `/api/control/schedules?repoId=${segment(repoId)}`;
export const schedulePath = (scheduleId: string): string => `/api/control/schedules/${segment(scheduleId)}`;
export const scheduleFiresPath = (scheduleId: string, limit = 50): string => `${schedulePath(scheduleId)}/fires?limit=${limit}`;
export const scheduleCommandPath = (scheduleId: string, leaf: "set" | "enable" | "remove" | "resume"): string => `${schedulePath(scheduleId)}/${leaf}`;
export const planLibraryReadPath = (repoId: string, archived = false): string => `/api/control/plan-library?repoId=${segment(repoId)}${archived ? "&archived=1" : ""}`;
export const planLibraryImportPath = "/api/control/plan-library/import";
export const planLibraryArchivePath = "/api/control/plan-library/archive";
export const planLibraryEntryPath = (entryId: string): string => `/api/control/plan-library/${segment(entryId)}`;
export const planLibraryVersionPath = (entryId: string, sha256: string): string => `${planLibraryEntryPath(entryId)}/versions/${segment(sha256)}`;

/** A 32-bit FNV-1a of `text`, base36, exactly six lowercase characters. */
function fnv1a36(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return ((hash >>> 0) % 36 ** 6).toString(36).padStart(6, "0");
}

/**
 * B3: `sch-` + the name's slug, as src/control/schedules/model.ts names a client-created schedule. With `distinct`, a
 * hash of it is appended so two schedules of one name (or two non-Latin names) get ids of their own.
 */
export function scheduleIdFor(name: string, distinct?: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 59).replace(/-+$/, "");
  if (distinct === undefined) return `sch-${slug === "" ? "schedule" : slug}`;
  // Keep the whole id within 63 chars, the hash included; `schedule` stands in for an empty slug.
  const tail = `-${fnv1a36(`${name}\0${distinct}`)}`;
  const head = slug.slice(0, 63 - "sch-".length - tail.length).replace(/-+$/, "");
  return `sch-${head === "" ? "schedule" : head}${tail}`;
}

export const fetchSchedules = (repoId: string): Promise<SchedulesViewV1> => controlGet<SchedulesViewV1>(schedulesReadPath(repoId));
export const fetchScheduleFires = (scheduleId: string, limit = 50): Promise<ScheduleFiresViewV1> =>
  controlGet<ScheduleFiresViewV1>(scheduleFiresPath(scheduleId, limit));
export const fetchPlanLibrary = (repoId: string): Promise<PlanLibraryListViewV1> => controlGet<PlanLibraryListViewV1>(planLibraryReadPath(repoId));
export const fetchPlanLibraryEntry = (entryId: string): Promise<PlanLibraryEntryViewV1> => controlGet<PlanLibraryEntryViewV1>(planLibraryEntryPath(entryId));

/** Integration spec §3.1: set-integration-scheme, naming the whole scheme under the settings revision it was read at. */
export const sendIntegrationScheme = (repoId: string, integration: IntegrationSchemeV1, expectedRevision: number, commandId: string = nextCommandId()): Promise<ControlAnswer> =>
  sendControlCommand(integrationSchemePath(repoId), { commandId, expectedRevision, payload: { integration } });

/**
 * Offer a manifest the caller already read as a download. The read has to come
 * first: the manifest is built in the page from the read's answer, so a refusal
 * is named in the page rather than shown as a bare error document.
 */
export function saveEvidenceManifest(manifest: EvidenceManifestV1): void {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(manifest, null, 2)}\n`], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `evidence-${manifest.runId}.json`;
  anchor.click();
  // Revoked on the next tick, once the browser has taken the URL.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Labels and progress spec §4.2: one piece of a run's evidence, fetched with the session cookie (like the manifest, so
 * a refusal is named in the page) and offered as a download named after its evidence id.
 */
export async function downloadEvidenceArtifact(entry: EvidenceManifestV1["entries"][number]): Promise<void> {
  let res: Response;
  try {
    res = await fetch(entry.downloadUrl);
  } catch (err) {
    throw new ControlRequestError(refusalOf(`GET ${entry.downloadUrl}`, null, undefined, err instanceof Error ? err.message : i18n.t("panelErrors.noAnswer")));
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => undefined);
    noteAnswer(res.status, body);
    throw new ControlRequestError(refusalOf(`GET ${entry.downloadUrl}`, res.status, body, i18n.t("panelErrors.answered", { status: res.status })));
  }
  const url = URL.createObjectURL(await res.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = entry.evidenceId;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export type ControlAnswer = { kind: "answered"; status: number; body: CommandSuccessV1 | { error: CommandErrorV1 } } | { kind: "uncertain"; refusal: ControlRefusal };

/**
 * POST one command envelope. A durable answer -- success or refusal -- comes
 * back as `answered`; anything that leaves the outcome unknown comes back
 * `uncertain` rather than as a swallowed error.
 */
export async function sendControlCommand(path: string, envelope: CommandEnvelopeV1, active?: () => boolean, quoted?: { groupId: string; runId: string; accountId?: string }): Promise<ControlAnswer> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...csrfHeader(), ...(quoted?.accountId === undefined ? {} : { "x-orca-recovery-account": quoted.accountId }) },
      body: JSON.stringify(envelope),
    });
  } catch (err) {
    return { kind: "uncertain", refusal: refusalOf(`POST ${path}`, null, undefined, err instanceof Error ? err.message : i18n.t("panelErrors.neverAnswered")) };
  }
  const body: unknown = await res.json().catch(() => undefined);
  if (active?.() !== false) noteAnswer(res.status, body);
  const malformedQuoteReceipt = quoted !== undefined && !isRecoveryReceipt(res.status, body, envelope.commandId, quoted.runId, quoted.groupId);
  if (res.status >= 500 || malformedQuoteReceipt) {
    return { kind: "uncertain", refusal: refusalOf(`POST ${path}`, res.status, res.status >= 500 ? body : undefined, i18n.t("panelErrors.mayNotHaveCommitted")) };
  }
  return { kind: "answered", status: res.status, body: body as CommandSuccessV1 | { error: CommandErrorV1 } };
}

/** The refusal a durable 4xx answer carries, in the shape the page shows. */
export function refusalFromAnswer(answer: Extract<ControlAnswer, { kind: "answered" }>): ControlRefusal {
  const error = (answer.body as { error?: CommandErrorV1 }).error;
  return {
    status: answer.status,
    code: error?.code ?? "command-result-invalid",
    message: error?.message ?? i18n.t("panelErrors.noOutcome"),
    commandRevision: error?.commandRevision ?? null,
  };
}

export type CommandRecovery =
  | { kind: "found"; lookup: CommandLookupV1 }
  | { kind: "absent"; refusal: ControlRefusal }
  | { kind: "missing-group"; refusal: ControlRefusal }
  | { kind: "unresolved"; refusal: ControlRefusal };

/**
 * GET the retained result of a command the browser lost the answer to. `absent`
 * is spec §4.1's `404 command-result-not-found` and nothing else: the ledger
 * holds no such command, so the person may issue the intent again under a new
 * id. Every other refusal -- an unreachable panel, a 5xx, a missing session -- is
 * `unresolved`, because dropping the id there would turn a re-issue into a
 * second execution rather than a retry of this one.
 */
export async function recoverUncertainCommand(groupId: string, commandId: string, active?: () => boolean, quotedRunId?: string): Promise<CommandRecovery> {
  const path = `/api/control/groups/${segment(groupId)}/commands/${segment(commandId)}`;
  try {
    const lookup = await (active === undefined ? controlGet<CommandLookupV1>(path) : controlGet<CommandLookupV1>(path, undefined, active));
    if (lookup === STALE_CONTROL_READ) return { kind: "unresolved", refusal: { status: null, code: "login-required",
      message: i18n.t("auth.sessionEnded"), commandRevision: null } };
    if (quotedRunId !== undefined && (lookup?.schema !== "orca-command-lookup-v1" || !Number.isSafeInteger(lookup.originalStatus)
      || !isRecoveryReceipt(lookup.originalStatus, lookup.body, commandId, quotedRunId, groupId))) {
      return { kind: "unresolved", refusal: { status: null, code: "command-result-invalid", message: i18n.t("panelErrors.noOutcome"), commandRevision: null } };
    }
    return { kind: "found", lookup };
  } catch (err) {
    const refusal = controlFailureFrom(err);
    if (refusal.code === "command-result-not-found") return { kind: "absent", refusal };
    if (!groupId.startsWith("@") && refusal.status === 404 && refusal.code === "group-not-found") return { kind: "missing-group", refusal };
    return { kind: "unresolved", refusal };
  }
}

/** A command the UI can offer, already carrying the revision the server was last seen at. */
/** Issue-fixes spec §6.3, tester #355: the terminal-mark verbs a group card (list, Board, menu) sends. */
export type GroupCardVerb = "archive-group" | "unarchive-group" | "close-group" | "unclose-group";

export type ControlAction =
  | { verb: "import-plan"; groupId: string; expectedRevision: number; payload: ImportPlanPayloadV1 }
  | { verb: "proposal-edit"; groupId: string; expectedRevision: number; payload: ProposalEditPayloadV1 }
  | { verb: "proposal-set-agent"; groupId: string; expectedRevision: number; payload: ProposalSetAgentPayloadV1 }
  | { verb: "confirm"; groupId: string; expectedRevision: number; payload: ConfirmPayloadV1 }
  | { verb: "set-limit"; groupId: string; expectedRevision: number; payload: SetLimitPayloadV1 }
  | { verb: "start" | "pause-dispatch" | "resume-dispatch"; groupId: string; expectedRevision: number; payload: Record<string, never> }
  | { verb: "handoff-stop"; groupId: string; expectedRevision: number; payload: HandoffStopPayloadV1 }
  | { verb: "resume-from-handoff"; groupId: string; expectedRevision: number; payload: ResumeFromHandoffPayloadV1 }
  | { verb: "continue-task"; groupId: string; taskId: string; expectedRevision: number; payload: ContinueTaskPayloadV1 }
  // Tester follow-up G Part 5: a note for a task's agent.
  | { verb: "add-live-note"; groupId: string; taskId: string; expectedRevision: number; payload: { text: string } }
  // Tester follow-up G spec §2.5: continue or stop a task waiting at its pause line.
  | { verb: "usage-pause-decide"; groupId: string; taskId: string; expectedRevision: number; payload: { decision: "continue" | "stop"; note?: { text: string; scope: "next-attempt" | "remaining-attempts" } } }
  | { verb: "recovery-retry"; groupId: string; expectedRevision: number; payload: RecoveryRetryPayloadV1 }
  // Issue fixes spec §4.2(2): retry a task whose run ccloop ended failed, as a new run.
  | { verb: "settle-unknown-usage"; groupId: string; expectedRevision: number; payload: SettleUnknownUsagePayloadV1 }
  // #169/#215: end a proved terminal failure's accounting (server route /api/control/groups/:groupId/close-run).
  | { verb: "close-run"; groupId: string; expectedRevision: number; payload: { runId: string } }
  | { verb:"verify-saved-result";groupId:string;taskId:string;expectedRevision:number;payload:{sourceRunId:string;sourceAttempt:number;capsuleHash:string} }
  | { verb: "retry-task"; groupId: string; expectedRevision: number; payload: RetryTaskPayloadV1 }
  // Reviewed acceptance (spec 2026-11-11 §7, #227): an owner lands a settled, failed run's last attempt after its checks.
  | { verb: "accept-attempt"; groupId: string; expectedRevision: number; payload: { taskId: string; runId: string; note: string } }
  // Stuck-runs spec 2026-11-17 S2: a person ends a running attempt (server route /api/control/groups/:groupId/abandon-run).
  | { verb: "abandon-run"; groupId: string; expectedRevision: number; payload: { runId: string; note: string } }
  | { verb: "reopen-task"; groupId: string; expectedRevision: number; payload: { taskId: string; runId: string; note: string } }
  | { verb: "accept-no-change"; groupId: string; expectedRevision: number; payload: { taskId: string; runId: string; note: string } }
  // Issue-fixes spec §6.3: archive and unarchive a group (empty payload). Tester #355: close and unclose a done group.
  | { verb: GroupCardVerb; groupId: string; expectedRevision: number; payload: Record<string, never> }
  // Integration spec §3.1, §6.5, §7: the group's scheme, Retry, and an owner's approval of an agent's resolution.
  | { verb: "set-group-integration"; groupId: string; expectedRevision: number; payload: SetGroupIntegrationPayloadV1 }
  | { verb: "retry-integration" | "integrate-now" | "resolve-integration-conflict"; groupId: string; expectedRevision: number; payload: Record<string, never> }
  // Tester follow-up E §5 (#241): a failed group acceptance, checked again (any), or accepted by an owner with why.
  | { verb: "recheck-acceptance"; groupId: string; expectedRevision: number; payload: Record<string, never> }
  | { verb: "waive-acceptance"; groupId: string; expectedRevision: number; payload: { note: string } }
  | { verb: "accept-test-changes"; groupId: string; expectedRevision: number; payload: { note: string; tip: string; digest: string } }
  | { verb: "review-accept"; groupId: string; expectedRevision: number; payload: { note: string } }
  | { verb: "review-rerun"; groupId: string; expectedRevision: number; payload: { note: string } }
  | { verb: "review-fix"; groupId: string; expectedRevision: number; payload: { goal: string; paths?: string[] } }
  // Dir-requirements spec §9.2: the person's answer to a folder change that stopped a dir group's placement.
  | { verb: "resolve-folder-change"; groupId: string; expectedRevision: number; payload: { action: "take-folder" | "recheck" | "withhold"; dir?: string } }
  // Multi-directory projects spec §9.7: the person's answer to a stopped multi landing.
  | { verb: "multi-dir-landing"; groupId: string; expectedRevision: number; payload: { action: "retry-rest" | "mark-resolved" } }
  | { verb: "set-task-labels"; groupId: string; taskId: string; expectedRevision: number; payload: SetTaskLabelsPayloadV1 }
  | { verb: "set-task-loop"; groupId: string; taskId: string; expectedRevision: number; payload: SetTaskLoopPayloadV1 }
  // N1 spec §11.1: the requirement commands (accept's server route is Task 10's).
  | { verb: "requirement-open"; groupId: string; expectedRevision: number; payload: RequirementOpenPayloadV1 }
  | { verb: "requirement-answer"; groupId: string; expectedRevision: number; payload: RequirementAnswerPayloadV1 }
  | { verb: "requirement-consensus"; groupId: string; expectedRevision: number; payload: RequirementConsensusPayloadV1 }
  | { verb: "requirement-draft-feedback"; groupId: string; expectedRevision: number; payload: RequirementDraftFeedbackPayloadV1 }
  | { verb: "requirement-draft-accept"; groupId: string; expectedRevision: number; payload: RequirementDraftAcceptPayloadV1 }
  | { verb: "requirement-draft-edit"; groupId: string; expectedRevision: number; payload: RequirementDraftEditPayloadV1 }
  // Clarify caps spec 2026-10-21 §3.1, §3.3: one more round after the latest, and the person's class.
  | { verb: "requirement-clarify-more"; groupId: string; expectedRevision: number; payload: { roundNo: number } }
  | { verb: "requirement-classify"; groupId: string; expectedRevision: number; payload: { scope: RequirementScopeV1; clarity: RequirementClarityV1 } }
  // Flow engine spec §10.3 (W-76): revise an answered round as a new round.
  | { verb: "requirement-revise"; groupId: string; expectedRevision: number; payload: RequirementAnswerPayloadV1 & { reason?: string; exclude?: number[] } }
  // Issue #236: re-select a clarifying requirement's agent; a call blocked on the old one is drafted again.
  | { verb: "requirement-set-agent"; groupId: string; expectedRevision: number; payload: { agent: PanelPartialSelectionV1 } }
  // Control run decisions plan Tasks 9-11: an owner approves a refused decision with an undo.how, or rejects it (no
  // `because` key when the person wrote no line -- the server's schema refuses an empty one).
  // Kanban spec 2026-10-20 §9a: a person ratifies a landed decision Orca flagged.
  // Checks spec 2026-10-22 §6.5: a dismissed model-review finding carries the person's note; `groupId` is the flag's owner
  // (the review group), whatever card it was dismissed from.
  | { verb: "ratify-flagged-decision"; groupId: string; expectedRevision: number; payload: { decisionId: string; note?: string } }
  // Tester follow-up G §6.3 (#189): let a request (or every request of its kind in the group) through; revoke an allowance.
  | { verb: "allow-request"; groupId: string; expectedRevision: number; payload: { request: AllowRequestV1; scope: "one" | "group" } }
  | { verb: "revoke-allowance"; groupId: string; expectedRevision: number; payload: { allowanceId: string } }
  // Kanban spec §3.3, §9a.5: a person's edge; `groupId` is the dependent, `dependsOn` lands first.
  | { verb: "add-group-dependency"; groupId: string; expectedRevision: number; payload: { dependsOn: string; replaces?: string } }
  | { verb: "remove-group-dependency"; groupId: string; expectedRevision: number; payload: { dependsOn: string } }
  // Debug task plan Tasks 6, 11: a correction's debug group is opened (expected revision 0 for a new one), and a correction
  // is recorded or closed by hand on the `@corrections` scope (constant revision 0). `groupId` is "@corrections" for all
  // three: the open's ledger key is the debug group the server picks (src/panel/controlApi.ts debugOpenScoped).
  | { verb: "correction-debug-open"; groupId: string; expectedRevision: number; payload: CorrectionDebugOpenPayloadV1 }
  | { verb: "correction-record"; groupId: string; expectedRevision: number; payload: { repoId: string; decisionId?: string; runId?: string; kind: "wrong" | "not_my_taste" | "stale"; because: string; chose_instead?: string; again?: boolean } }
  | { verb: "correction-close"; groupId: string; expectedRevision: number; payload: CorrectionClosePayloadV1 }
  // Scheduled flows and groups spec 2026-10-24 §11.1: the library and schedule writes offered on a group's page.
  | { verb: "plan-library-save"; groupId: string; expectedRevision: number; payload: { source: { kind: "group"; groupId: string } | { kind: "requirement-draft"; groupId: string; draftNo: number; draftHash: string }; name: string } }
  | { verb: "schedule-from-group"; groupId: string; expectedRevision: number; payload: { scheduleId: string; name: string; cron: string; enabled: boolean; tokenLimit?: number | null } };

/**
 * The route a verb is served on -- the server's own route templates (`src/panel/operations.ts`), projected to
 * `src/shared/controlCommandPaths.ts` and frozen against `docs/research/evidence/644-web-paths.json`.
 *
 * The `Record` type is the coverage check: a `ControlAction` verb the table lacks does not compile. The ids are
 * substituted through `segment()`, so a group id with `/` or a space is encoded exactly as the switch encoded it.
 */
const COMMAND_PATHS: Record<ControlAction["verb"], string> = CONTROL_COMMAND_PATHS;

const actionParam = (action: ControlAction, name: string): unknown => {
  if (name === "groupId") return action.groupId;
  if (name === "taskId") return (action as { taskId?: unknown }).taskId;
  if (name === "correctionId") return (action.payload as { correctionId?: unknown }).correctionId;
  throw new Error(`controlCommandPath: ${action.verb} has no :${name} segment`);
};

export function controlCommandPath(action: ControlAction): string {
  return COMMAND_PATHS[action.verb].replace(/:([a-zA-Z]+)/g, (_match, name: string) => segment(String(actionParam(action, name))));
}

/**
 * A command id is minted once per intent and then kept: the ledger dedupes on the
 * whole raw envelope, so a retry of an uncertain command must replay this exact
 * id and revision, never a fresh one.
 */
export function nextCommandId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function commandEnvelope(commandId: string, action: ControlAction): CommandEnvelopeV1 {
  return { commandId, expectedRevision: action.expectedRevision, payload: { ...action.payload } };
}

/** sessionStorage keeps an unresolved id across a reload; storage can be missing or throw. */
export function readUncertainCommands(storage: Pick<Storage, "getItem"> | undefined): UncertainCommand[] {
  try {
    const raw = storage?.getItem(UNCERTAIN_COMMANDS_KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is UncertainCommand => {
      const record = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
      return typeof record.groupId === "string" && typeof record.commandId === "string";
    });
  } catch {
    return [];
  }
}

export function writeUncertainCommands(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, commands: readonly UncertainCommand[]): void {
  try {
    if (commands.length === 0) storage?.removeItem(UNCERTAIN_COMMANDS_KEY);
    else storage?.setItem(UNCERTAIN_COMMANDS_KEY, JSON.stringify([...commands]));
  } catch {
    // Not remembered; the command stays unresolved in this tab only.
  }
}
