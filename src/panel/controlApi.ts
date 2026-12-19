import { readRunResults, readGroupResults } from './taskResults.js';
import { readFlowJournal, readFlowList, readFlowRun } from "../flow/views.js";
import { asFlowControlError, dirProjectOf, registeredDirProject } from "../flow/flowCommands.js";
import { FLOW_VAULT_REPO_PREFIX } from "../flow/groups.js";
import { readResultOutputBytes } from './taskResultOutputs.js';
import { readControlOverview, withNeedsYouFromOverview } from "./controlOverview.js";
import { parseHistoryQuery, parseTaskHistoryQuery, readGroupHistory, readTaskHistory } from "./controlHistory.js";
import { withAwaitingConfirm, type PersonConfirmCode } from "../control/autoConfirm.js";
import { isDeepStrictEqual } from "node:util";
import { currentWorkFacts, workHealthFacts, workHealthSchema, workHealthV2Schema } from "../control/workHealth.js";
import { GROUP_LIST_SCHEMA, groupListCurrentBody, parseGroupListFields, projectGroupSummary, terminalListRow } from "../control/webProtocol.js";
import { readGroupDecisionsView } from "./groupDecisions.js";
import { groupRepoId } from "../control/executionDriver.js";
import { fundingPreview, limitCheck } from "../control/fundedAllowance.js";
import { retryFundingPreview } from "../control/retryTask.js";
import { multiDirOf, multiPrimaryRepoIdOf } from "../control/multiGroup.js";
import { readGroup } from "../control/queries.js";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { planLibraryEntryView, planLibraryListView, planLibraryVersionBytes } from "../control/planLibrary/views.js";
import { scheduleDetailView, scheduleFiresView, scheduleListView } from "../control/schedules/views.js";
import { ATTACHMENT_MAX_BYTES, storeAttachment } from "../flow/feedback/attachments.js";
import { loadRun } from "../flow/kernel.js";
import { randomUUID } from "node:crypto";
import { canonicalBytes } from "../control/canonicalJson.js";
import { readArtifact } from "../control/archive.js";
import { ZodError } from "zod";
import { lookupCommandResult } from "../control/commandLedger.js";
import { ControlError } from "../control/errors.js";
import { withCommandContext, type Attribution } from "../control/commandClient.js";
import { attributionOf, hasPauseAuthority, hasPersonAuthority, may, permissionRefusal, principalLabel, type Principal } from "./permissions.js";
import { readVersions } from "../control/queries.js";
import { readAgentPreferences } from "../control/agentPreferences.js";
import { agentUpdateStateSchema } from "../control/agentInstallationProtocol.js";
import { resolveSelection, slotLayers, type PartialSelection } from "../control/agentSelection.js";
import { idSchema } from "../control/schema.js";
import { controlCommandRoutes as buildControlCommandRoutes } from "./commandRoutes.js";
import { runDispatch } from "./routeBehaviour.js";
import { orchestrationRevision, slotUse } from "../control/orchestration.js";
import { installationRests } from "../control/quotaRest.js";
import { orchestrationViewSchema, savedResultEligibilityViewSchema, agentModelsViewSchema, agentVersionRefreshSchema, agentPreferencesViewSchema, agentsViewSchema, usageViewSchema, commandEnvelopeSchema, controlConfigSchema, rawAuthorityCommandSchema, repositoryIntegrationSchema, repositoryWorkspaceSchema, taskHandoffContentSchema, type CommandTargetV1, type CommandVerbV1, type RawAuthorityCommandV1 } from "../control/webProtocol.js";
import { parseUsageScope, readUsageView, type UsageGroupBy, type UsageQuery } from "../control/usageQuery.js";
import { groupRepoIdOf } from "../control/usageLedger.js";
import { readWorkspaceSetting } from "../control/repositorySettingsRecord.js";
import { integrationChosen, readGroupIntegration, readIntegrationDefault } from "../control/integrationScheme.js";
import { checksRead, readReviewRecord, reviewDismissals } from "../control/checks/settings.js";
import { suggestFullSuiteCommand } from "../control/fullSuite.js";
import { readFlowSettings } from "../flow/settings.js";
import { FolderTooLarge, listFolderImages, readBuiltinTemplates, type FolderListCaps } from "../flow/startForm.js";
import { loadBuiltin } from "../flow/template/load.js";
import { AgentCeilingRefusal } from "../control/spendCaps.js";
import type { WebControlService } from "../control/webService.js";
import type { ExecutionPort } from "../control/executionPort.js";
import { readOnlySnapshot, type ControlStore } from "../control/store.js";
import { suiteCountEvidenceOf } from "../control/groupAcceptanceRecord.js";
import { suiteCountEvidenceBriefOmittedSchema, suiteCountEvidenceViewSchema, suiteCountEvidenceWithBriefSchema } from "../control/webProtocol.js";
import type { TrustedControlConfig } from "./controlConfig.js";
import { controlErrorCatalog, sendControlError, sendMappedControlError } from "./controlErrors.js";
import { registerTranscriptRoutes } from "../agentTranscript/routes.js";
import { deliveryQuestionView, estimatorInstructionOf, integrationView, readControlGroup, readControlRecovery, readControlSummary, readGroupSummary, readOpenGroupSummary, readCurrentWorkBlockers, readRequirementView, readRunActivityView, readRunEntry, readRunEvidence, readSelectionPreview, readUnreadableRuns, taskHandoffView, type GroupSourceCache } from "./controlViews.js";
import { readStoredHandoff } from "../control/taskHandoffs.js";
import { resolveControlIds } from "./idResolution.js";
import { activeRunsOf, costOutliersOf, phaseEndUsageOf } from "../control/runUsageView.js";
import { confirmKnownRed, knownRedAtBase, type KnownRedAtBase } from "../control/knownRedAtBase.js";
import { preexistingFailureWaiting } from "../control/preexistingFailure.js";
import { modelFailureHistory } from "../control/modelHealth.js";
import { currentTerminalCounts, liveTerminalGroupRows } from "../control/terminalCounts.js";
import { observeForeignCommits } from "../control/openCursor.js";
import { readProjectionState } from "../control/projectionJournal.js";
import { membershipReadOf, type MembershipRead } from "../control/groupMembershipProjection.js";

export interface ControlReadApiDeps {
  store: ControlStore;
  epoch: string;
  config: Pick<TrustedControlConfig, "readView">;
  service?: WebControlService;
  /** Gaps plan Task 10-B fix round 2: the registered dir projects (default: the service's `flowProjects`). */
  flowProjects?: () => ReadonlyArray<{ repoId: string; path: string }>;
  /** The folder-image read's caps (default: startForm's FOLDER_* constants); a test narrows them instead of writing 20,001 files. */
  folderListCaps?: Partial<FolderListCaps>;
  /** Only an assembly that qualified the stored projection's producer can select this read mode. A fixed value is a test
   *  seam; absent, each read asks the store's bound decision (`membershipReadOf`, tester #671). */
  openMembershipRead?: "verified-membership-snapshot";
  /** Agent selection spec §6.8 (W6-10): the reads that ask ccloop about agents. Absent, those routes 404. */
  port?: Pick<ExecutionPort, "listAgents" | "resolveAgent" | "listModels" | "refreshAgentVersions" | "readFeatures" | "agentsTableAbsent">;
  /** P0.3: the process facts the health read cannot derive from the store (its own pid, RSS, lag). Absent: no /health. */
  health?: () => { pid: number; uptimeMs: number; rssBytes: number; heapUsedBytes: number; eventLoopLagMs: { p50: number; p95: number; max: number } };
  /** P0.3: this panel's build identity, read once at boot from dist/build-info.json (null when it has none). */
  buildInfo?: { commit: string | null; dirty: boolean; version: string | null; treeSha256: string | null; builtAt: string; files: number } | null;
}

let knownRedFailureLogged = false;
/** Tester #671: the membership read mode in force for this request -- a fixed test seam, else the store's bound decision. */
const membershipMode = (deps: Pick<ControlReadApiDeps, "store" | "openMembershipRead">): MembershipRead | undefined =>
  deps.openMembershipRead ?? membershipReadOf(deps.store);

function deliveryOf(store: ControlStore, groupId: string): string | null {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) return null;
  try { return readGroupIntegration(JSON.parse(String(row.body)))?.scheme.delivery ?? "keep"; } catch { return null; }
}

/**
 * #365 review (controller ruling Q2): the registered checkout's path, beside the first-use question or a working-tree
 * record -- where the files go -- so the question and the rows name it (a person may have several projects). Absent
 * everywhere else, and when the path does not resolve, so every other read keeps its bytes.
 */
function checkoutPathOf(service: WebControlService | undefined, repoId: unknown, read: { projectDeliveryChosen?: unknown; integration?: unknown }): { checkoutPath?: string } {
  const delivery = (read.integration as { scheme?: { delivery?: unknown } } | undefined)?.scheme?.delivery;
  if (service === undefined || typeof repoId !== "string" || (read.projectDeliveryChosen !== false && delivery !== "working-tree")) return {};
  const path = service.repositoryPathOf(repoId);
  return path === null ? {} : { checkoutPath: path };
}

/** The brief's working-tree keys (spec §4.2, §4.6); an unreadable body or record says nothing here (the full view names it). */
function workingTreeBrief(store: ControlStore, service: WebControlService | undefined, groupId: string, state: string,
  observation?: { state: "present" | "omitted" | "failed"; observedAt: number }): Record<string, unknown> {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row === undefined) return {};
  try {
    const body = JSON.parse(String(row.body)) as unknown;
    const working = readGroupIntegration(body)?.scheme.delivery === "working-tree" ? integrationView(store, groupId, body) : {};
    const read = { ...working, ...deliveryQuestionView(store, groupId, body, state) };
    if (observation !== undefined) observation.observedAt = store.now();
    const path = checkoutPathOf(service, groupRepoIdOf(body as Record<string, unknown>), read);
    if (observation !== undefined) observation.state = path.checkoutPath === undefined ? "omitted" : "present";
    return { ...read, ...path };
  } catch { if (observation !== undefined) { observation.state = "failed"; observation.observedAt = store.now(); } return {}; }
}

/**
 * Tester #434: the brief's warning for a delivery the record says was refused, or null. A failed read is no warning
 * (the full view names the group's own state), like the note helpers beside this one.
 */
function refusedDeliveryWarning(store: ControlStore, groupId: string): string | null {
  try {
    const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    if (row === undefined) return null;
    const integration = readGroupIntegration(JSON.parse(String(row.body)));
    if (integration === null || integration.state !== "blocked" || typeof integration.reason !== "string") return null;
    return `delivery-blocked:${integration.scheme.delivery}:${integration.reason.split(":")[0] === undefined ? integration.reason : integration.reason.split(":")[0]}`;
  } catch { return null; }
}

/** Task 4 review minor 4: the brief's L4 note never fails the brief -- a failed read is no note, said on stderr once. */
function knownRedNote(store: ControlStore, groupId: string): KnownRedAtBase[] {
  try { return knownRedAtBase(store, groupId); }
  catch (error) {
    if (!knownRedFailureLogged) { knownRedFailureLogged = true; process.stderr.write(`orca-panel: known-red-at-base: not read: ${error instanceof Error ? error.message : String(error)}\n`); }
    return [];
  }
}

/** Tester #402: the brief's waiting rows; a failed read is no note (the full view still names the group's state). */
function preexistingFailureWaitingNote(store: ControlStore, groupId: string): ReturnType<typeof preexistingFailureWaiting> {
  try {
    const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
    return row === undefined ? [] : preexistingFailureWaiting(store, groupId, JSON.parse(String(row.body)));
  } catch { return []; }
}

/** Agent version auto-refresh spec 2026-10-20 §3.3: the agents view probes the installed CLIs at most this often. */
export const AGENT_VERSION_REFRESH_MS = 60_000;

function asyncRoute(handler: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction): void => { void Promise.resolve(handler(req, res)).catch(next); };
}

/**
 * Scheduled flows and groups spec §5.2, §13.3: a plan-library import carries the document itself (up to 2 MiB canonical),
 * past the control routes' 64 kb body limit. Mounted before that parser (server.ts, controlSocket.ts), it parses only this
 * one route's JSON; the 64 kb parser then skips the already-read body.
 */
export const PLAN_LIBRARY_IMPORT_ROUTE = "/api/control/plan-library/import";
export const planLibraryImportBody: (req: Request, res: Response, next: NextFunction) => void = express.json({
  limit: "3mb", verify: (req, res, bytes) => verifyControlJsonBody(req, res, bytes),
  type: (req) => req.method === "POST" && (req.url ?? "").split("?")[0] === PLAN_LIBRARY_IMPORT_ROUTE
    && String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json"),
});

/** Validate control JSON before the parser discards duplicate object keys. */

/**
 * Dogfood run 3 F22 (session 86352010): a body that fails the closed schema is answered with each failing field's path and
 * zod's message (the first three; then how many more), so a caller can tell which field to fix.
 */
function zodIssueList(error: ZodError): string {
  const shown = error.issues.slice(0, 3).map((issue) => `${issue.path.length === 0 ? "(body)" : issue.path.join(".")}: ${issue.message}`);
  const more = error.issues.length - shown.length;
  return `${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}

export function verifyControlJsonBody(req: { url?: string; method?: string }, _res: unknown, bytes: Buffer): void {
  if (req.method !== "POST" || !req.url?.startsWith("/api/control/")) return;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(text);
  const stack: Array<Set<string> | null> = [];
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]:,]/g)) {
    const token = match[0];
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else if (token.startsWith('"') && /^\s*:/.test(text.slice(match.index! + token.length))) {
      const keys = stack[stack.length - 1], key = JSON.parse(token) as string;
      if (!keys || keys.has(key)) throw new ControlError("control-non-canonical-json");
      keys.add(key);
    }
  }
  canonicalBytes(parsed);
}


function sinceChangeSeq(req: Request): number | null {
  const keys = Object.keys(req.query);
  if (keys.length === 0) return null;
  if (keys.length !== 1 || keys[0] !== "sinceChangeSeq") throw new ControlError("query-invalid");
  const raw = req.query.sinceChangeSeq;
  if (typeof raw !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(raw)) throw new ControlError("query-invalid");
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new ControlError("query-invalid");
  return value;
}

/**
 * Open-deltas spec §3: the open-groups cursor -- `sinceChangeSeq` alone (the v1 shape), both keys, or neither. Each is a
 * canonical decimal safe integer; any other key, or `generation` alone, is query-invalid.
 */
function openGroupsCursor(req: Request): { since: number; generation: number | null } | null {
  const keys = Object.keys(req.query);
  if (keys.length === 0) return null;
  const allowed = keys.every(key => key === "sinceChangeSeq" || key === "generation") && keys.includes("sinceChangeSeq");
  if (!allowed) throw new ControlError("query-invalid");
  const decimal = (raw: unknown) => {
    if (typeof raw !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new ControlError("query-invalid");
    return Number(raw);
  };
  return { since: decimal(req.query.sinceChangeSeq), generation: keys.includes("generation") ? decimal(req.query.generation) : null };
}

/** Issue #202: the funding preview's optional retry question; both keys or neither, `tokens` a non-negative safe integer. */
function retryPreviewQuery(req: Request): { taskId: string; tokens: number } | null {
  const keys = Object.keys(req.query);
  if (keys.length === 0) return null;
  const { retry, tokens } = req.query;
  if (keys.length !== 2 || typeof retry !== "string" || !idSchema.safeParse(retry).success || typeof tokens !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(tokens)
    || !Number.isSafeInteger(Number(tokens))) throw new ControlError("query-invalid");
  return { taskId: retry, tokens: Number(tokens) };
}

const USAGE_GROUPS: readonly UsageGroupBy[] = ["model", "repo", "day", "week", "month"];

/** Issue #184: is every byte part of well-formed UTF-8 text (and no NUL)? Binary evidence is sent base64 instead. */
function isTextBytes(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return true; } catch { return false; }
}
/** The longest well-formed UTF-8 prefix of `bytes`, so a byte cap never cuts a character into U+FFFD. */
function textPrefix(bytes: Buffer): string {
  for (let cut = 0; cut < 4 && cut < bytes.byteLength; cut += 1) {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytes.byteLength - cut)); } catch { /* one byte shorter may end on a boundary */ }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/** Accounts spec §5.3: `scope` is required; `from`/`to` are canonical decimal safe integers with from < to; no other key. */
function usageQuery(req: Request): UsageQuery {
  const bad = () => new ControlError("usage-query-invalid");
  const text = (key: string): string | undefined => {
    const raw = req.query[key];
    if (raw === undefined) return undefined;
    if (typeof raw !== "string") throw bad();
    return raw;
  };
  if (Object.keys(req.query).some((key) => !["scope", "from", "to", "groupBy"].includes(key))) throw bad();
  const scope = parseUsageScope(text("scope") ?? "");
  if (scope === null) throw bad();
  const bound = (key: string): number | null => {
    const raw = text(key);
    if (raw === undefined) return null;
    if (!/^(?:0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw bad();
    return Number(raw);
  };
  const from = bound("from"), to = bound("to");
  if (from !== null && to !== null && from >= to) throw bad();
  const groupBy = text("groupBy") ?? "model";
  if (!USAGE_GROUPS.includes(groupBy as UsageGroupBy)) throw bad();
  return { scope, from, to, groupBy: groupBy as UsageGroupBy };
}

function readErrorContext(store: ControlStore, groupId: string): { commandRevision: number | null; evidenceIds: string[] } {
  const group = store.db.prepare("SELECT revision FROM groups WHERE id=?").get(groupId);
  if (!group) return { commandRevision: null, evidenceIds: [] };
  const evidenceIds = new Set<string>();
  for (const row of store.db.prepare("SELECT body FROM recovery_blockers WHERE group_id=?").all(groupId)) {
    try {
      const parsed = JSON.parse(String(row.body)) as { evidenceIds?: unknown };
      if (Array.isArray(parsed.evidenceIds)) for (const value of parsed.evidenceIds) if (idSchema.safeParse(value).success) evidenceIds.add(String(value));
    } catch { /* best-effort context must not mask the primary read failure */ }
  }
  return { commandRevision: Number(group.revision), evidenceIds: [...evidenceIds].sort() };
}

/**
 * Agent selection spec §6.4 last paragraph (W5-M14): the panel's profile display is the one place that probes the
 * operator's default rather than a frozen selection -- the panel operator's worker slot with no group or task layer.
 * No operator yet, or none that chose an agent, asks `{}`, which ccloop refuses: shown as the probe's failure code.
 */
function operatorDefaultSelection(store: ControlStore): PartialSelection {
  const row = store.db.prepare("SELECT value FROM meta WHERE key='panelOperatorId'").get();
  if (!row) return {};
  const prefs = readAgentPreferences(store, String(row.value)).preferences;
  try { return resolveSelection(slotLayers("worker", prefs, {}), prefs.perAgent).partial; }
  catch (error) {
    if (error instanceof ControlError && error.code === "agent-unselected") return {};
    throw error;
  }
}

/** The one operator this panel acts as (meta.panelOperatorId): minted on first use, then read. */
export function ensurePanelOperatorId(store: ControlStore): string {
  return store.transaction(() => {
    const prior = store.db.prepare("SELECT value FROM meta WHERE key='panelOperatorId'").get();
    if (prior) {
      if (!/^operator-[0-9a-f-]{36}$/.test(String(prior.value))) throw new ControlError("recovery-blocked");
      return String(prior.value);
    }
    const value = `operator-${randomUUID()}`;
    store.db.prepare("INSERT INTO meta(key,value) VALUES ('panelOperatorId',?)").run(value);
    return value;
  });
}

/** Agent entry spec §3, §6: which listener a request arrived on. "socket" records its agent's client; "web" records "web". */
export type ControlChannel = "web" | "socket";

export function registerControlReadRoutes(app: Express, deps: ControlReadApiDeps, channel: ControlChannel): void {
  if (deps.service) registerControlMutationRoutes(app, deps.store, deps.service, channel);
  app.get("/api/control/config", asyncRoute(async (_req, res) => {
    const base = await deps.config.readView(operatorDefaultSelection(deps.store));
    res.json(controlConfigSchema.parse({ ...base, epoch: deps.epoch, errorCatalog: controlErrorCatalog() }));
  }));

  // Undefined means no service; null is a real observation (no configured defaults).
  const confirmDefaults = () => deps.service?.deps.defaults();
  const observeGroupDecoration = (groups: ReturnType<typeof readControlSummary>["groups"], cache: GroupSourceCache, since: number | null,
    selected?: Parameters<typeof readControlOverview>[5]) => {
    const defaults = confirmDefaults();
    const sampled = defaults == null ? defaults : { ...defaults };
    const observed = new Map<string, PersonConfirmCode | null>();
    const overview = readControlOverview(deps.store, deps.epoch, since, cache, sampled, selected, membershipMode(deps), observed);
    const decorated = withNeedsYouFromOverview(overview, groups);
    // Keep V1's second observation; the scoped health read uses a single snapshot of its inputs.
    const current = selected?.groupFactsOnly === true ? sampled : confirmDefaults();
    return { issues: overview.issues, groups: current === undefined ? decorated
      : withAwaitingConfirm(deps.store, current, decorated, isDeepStrictEqual(sampled, current) ? observed : undefined) };
  };
  const decorateGroups = (...args: Parameters<typeof observeGroupDecoration>) => observeGroupDecoration(...args).groups;

  const readDecoratedSummary = (since: number | null, forceComplete = false) => {
    // Tester #393(b): the needs-you flags are the overview pass's own result, not a second walk over the groups; the
    // request-scoped cache makes both readers decode each group's stored bodies once.
    const cache: GroupSourceCache = new Map();
    const summary = readControlSummary(deps.store, deps.epoch, since, forceComplete, cache);
    return { ...summary, groups: decorateGroups(summary.groups, cache, since) };
  };

  app.get("/api/control/summary", asyncRoute((req, res) => {
    let since: number | null;
    try { since = sinceChangeSeq(req); }
    catch {
      sendControlError(res, 400, "query-invalid", "sinceChangeSeq must be a canonical decimal safe integer");
      return;
    }
    res.json(readDecoratedSummary(since));
  }));

  if (channel === "socket") app.get("/api/control/group-list", asyncRoute((req, res) => {
    const fields = parseGroupListFields(req.query.fields);
    if (fields === null) {
      sendControlError(res, 400, "query-invalid", "fields must be a comma-separated list of distinct group summary fields");
      return;
    }
    const summary = readDecoratedSummary(null);
    res.json({ ...summary, schema: GROUP_LIST_SCHEMA, groups: summary.groups.map((group) => projectGroupSummary(group, fields)) });
  }));

  if (channel === "socket") app.get("/api/control/group-list-current", asyncRoute((req, res) => {
    if (Object.keys(req.query).length > 0) return sendControlError(res,400,"query-invalid","group-list-current takes no query parameters");
    res.json(readOnlySnapshot(deps.store, () => {
      const cache: GroupSourceCache = new Map();
      const { summary, groupIds } = readOpenGroupSummary(deps.store, deps.epoch, null, cache, membershipMode(deps));
      const current = decorateGroups(summary.groups, cache, null, { groupIds, changeSeq: summary.changeSeq });
      const terminal = liveTerminalGroupRows(deps.store).map(row => terminalListRow(row.groupId,row.repoId,row.state));
      return groupListCurrentBody(summary,[...current,...terminal]);
    }));
  }));

  app.get("/api/control/open-groups", asyncRoute((req, res) => {
    let cursor: ReturnType<typeof openGroupsCursor>;
    try { cursor = openGroupsCursor(req); }
    catch {
      sendControlError(res, 400, "query-invalid", "sinceChangeSeq (and optionally generation) must be canonical decimal safe integers");
      return;
    }
    const view = readOnlySnapshot(deps.store, () => {
      // Open-deltas spec §2.4: the first statement fixes the snapshot; the generation is observed inside it. A cursor of
      // another generation may have missed a write the journal never saw, so it is answered as if it had none (reset).
      readProjectionState(deps.store);
      const generation = observeForeignCommits(deps.store);
      const stale = cursor !== null && cursor.generation !== null && cursor.generation !== generation;
      const since = cursor === null || stale ? null : cursor.since;
      // A cursor that names a generation and was not stale is a continuation (a stale one has no `since` left).
      const continuation = cursor !== null && cursor.generation !== null;
      const cache: GroupSourceCache = new Map();
      const { summary, groupIds, removedGroupIds, deletedGroupIds } = readOpenGroupSummary(deps.store, deps.epoch, since, cache, membershipMode(deps), continuation);
      const groups = decorateGroups(summary.groups, cache, null, { groupIds, changeSeq: summary.changeSeq });
      // #646e: the terminal chips' exact counts, on every reset and every delta that moved anything; absent only on the
      // unchanged tick, where they are the counts at the cursor (open-deltas spec §3, §4).
      const moved = summary.resetRequired || summary.groups.length > 0 || removedGroupIds.length > 0 || deletedGroupIds.length > 0 || (summary.unreadable?.length ?? 0) > 0;
      return { ...summary, schema: "orca-control-open-groups-v1", groups, removedGroupIds, ...(deletedGroupIds.length === 0 ? {} : { deletedGroupIds }),
        generation, since: cursor === null ? null : { changeSeq: cursor.since, generation: cursor.generation },
        ...(moved ? { terminalCounts: currentTerminalCounts(deps.store, membershipMode(deps), generation) } : {}) };
    });
    res.json(view);
  }));

  app.get("/api/control/group-history", (req, res) => {
    try {
      const query = parseHistoryQuery(req.query);
      res.json(readOnlySnapshot(deps.store, () => readGroupHistory(deps.store, deps.epoch, query)));
    } catch (error) { sendMappedControlError(res, error); }
  });

  app.get("/api/control/task-history", (req, res) => {
    try {
      const query = parseTaskHistoryQuery(req.query);
      res.json(readOnlySnapshot(deps.store, () => readTaskHistory(deps.store, deps.epoch, query)));
    } catch (error) { sendMappedControlError(res, error); }
  });

  // Tester #393(a): `?sinceChangeSeq=` answers only what moved, as the summary does; unchanged is the same tiny shape.
  app.get("/api/control/overview", asyncRoute((req, res) => {
    let since: number | null;
    try { since = sinceChangeSeq(req); }
    catch {
      sendControlError(res, 400, "query-invalid", "sinceChangeSeq must be a canonical decimal safe integer");
      return;
    }
    res.json(readControlOverview(deps.store, deps.epoch, since, undefined, confirmDefaults(), undefined, membershipMode(deps)));
  }));

  // Accounts spec §5.3: every principal reads usage (the permission table's reading is open to every row).
  app.get("/api/control/usage", (req, res) => {
    try {
      const query = usageQuery(req);
      // Issue #185: a typo must not read as a valid zero-spend view. A scope naming neither a registered repository nor
      // one the ledger has ever recorded is refused; a registered repository with no rows is still a real empty range.
      if (query.scope !== "all") {
        const repoId = query.scope.slice(5);
        const seen = deps.store.db.prepare("SELECT 1 FROM usage_ledger WHERE repo_id=? LIMIT 1").get(repoId) !== undefined
          || deps.store.db.prepare("SELECT body FROM groups").all().some(row => groupRepoIdOf(JSON.parse(String(row.body))) === repoId);
        if (!deps.service?.repositoryKnown(repoId) && !seen) {
          throw new ControlError("control-target-not-allowed", `no registered project is ${JSON.stringify(repoId)}`);
        }
      }
      res.json(usageViewSchema.parse(readUsageView(deps.store, query, Date.now())));
    }
    catch (error) {
      if (error instanceof ControlError && error.code === "usage-query-invalid") { sendControlError(res, 400, error.code, "The usage query is not valid."); return; }
      if (error instanceof ControlError && error.code === "control-target-not-allowed") { sendControlError(res, 404, error.code, error.message); return; }
      sendMappedControlError(res, error);
    }
  });

  app.get("/api/control/groups", (_req, res) => {
    res.json(readDecoratedSummary(null, true));
  });

  // N1 spec §11.2: a requirement's details; its group view is refused while it is clarifying (DR25).
  app.get("/api/control/groups/:groupId/requirement", (req, res) => {
    const groupId = String(req.params.groupId);
    try { res.json(readRequirementView(deps.store, deps.epoch, groupId)); }
    catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") { sendControlError(res, 404, error.code, "No control group was found."); return; }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  });

  app.get("/api/control/runs/:runId/saved-result-eligibility",asyncRoute(async(req,res)=>{
    const runId=idSchema.parse(req.params.runId);
    if(!deps.store.db.prepare("SELECT id FROM runs WHERE id=?").get(runId)){sendControlError(res,404,"run-not-found","No control run was found.");return;}
    res.json(savedResultEligibilityViewSchema.parse(deps.service?await deps.service.savedResultEligibility(runId):{status:"unavailable",reason:"control-saved-result-unsupported"}));
  }));
  // Issue #199 follow-up: a poller gets the summary alone -- never the full view -- so a large group costs neither
  // the server's plan/run reads nor the socket transfer, and a clarifying group answers (its full view is refused).
  app.get("/api/control/groups/:groupId/suite-count-evidence", (req, res) => {
    res.set("Cache-Control", "no-store");
    const groupId = String(req.params.groupId);
    try {
      const view = readOnlySnapshot(deps.store, () => {
        const row = deps.store.db.prepare("SELECT body, projection_seq FROM groups WHERE id=?").get(groupId);
        if (row === undefined) throw new ControlError("group-not-found");
        const evidence = { schema: "orca-suite-count-evidence-v1", epoch: deps.epoch, groupId,
          projectionSeq: Number(row.projection_seq), ...suiteCountEvidenceOf(JSON.parse(String(row.body))) };
        if (req.query.include === undefined) return suiteCountEvidenceViewSchema.parse(evidence);
        if (req.query.include !== "brief-v1") throw new ControlError("query-invalid");
        const sampledAt = deps.store.now();
        const observation: { state: "present" | "omitted" | "failed"; observedAt: number } = { state: "omitted", observedAt: sampledAt };
        const brief = groupBrief(groupId, sampledAt, observation);
        const paired = suiteCountEvidenceWithBriefSchema.safeParse({ ...evidence, brief, sampledAt, checkoutObservation: observation });
        if (paired.success) return paired.data;
        // #616 remainder: a brief that fails its strict schema leaves the brief out, named, instead of answering 500.
        const paths = [...new Set(paired.error.issues.map((issue) => issue.path.join(".")))].slice(0, 5);
        return suiteCountEvidenceBriefOmittedSchema.parse({ ...suiteCountEvidenceViewSchema.parse(evidence), sampledAt, briefOmitted: { reason: "brief-schema-mismatch", paths } });
      });
      res.json(view);
    } catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") { sendControlError(res, 404, error.code, "No control group was found."); return; }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  });

  const groupBrief = (groupId: string, sampledAt?: number, observation?: { state: "present" | "omitted" | "failed"; observedAt: number }): Record<string, unknown> => {
    // Tester #285: with a run under way whose agent reports usage only at phase end, the brief says so (absent otherwise).
    // Tester #552 (audit 2026-12-03): the brief carries `awaitingConfirm` as the summary does, so its draft line can say
    // whether a person must confirm or Orca will.
    const readSummary = readGroupSummary(deps.store, groupId, sampledAt);
    const defaults = confirmDefaults();
    const summary = defaults === undefined ? readSummary : withAwaitingConfirm(deps.store, defaults, [readSummary])[0]!;
    const phaseEndUsage = phaseEndUsageOf(deps.store, groupId);
      // Tester follow-up K, item 2: the acceptance's warning (no full suite adopted, or a flaky one) as the brief's own key.
      // Tester #434: a delivery the record says was refused belongs in this list too — `state=done` beside no warning read
      // as delivered while the working-tree write had been refused.
      const refusedDelivery = refusedDeliveryWarning(deps.store, groupId);
      // Tester #479: ready tasks waiting for budget while the group's headroom is 0 -- a JSON field alone was not seen.
      const waitingForBudget = summary.card?.budget.waitingForBudget;
      const warnings = [...(summary.acceptance?.warning === undefined ? [] : [summary.acceptance.warning]), ...(refusedDelivery === null ? [] : [refusedDelivery]),
        ...(waitingForBudget === undefined ? [] : [`budget-headroom-zero:${waitingForBudget}`])];
      // Tester #321 part C: the tasks costing a multiple of the group median, or running long (absent when none); display only.
      const costOutliers = costOutliersOf(deps.store, groupId, sampledAt ?? deps.store.now());
      // Tester #741: the runs under way of any purpose (a requirement review is no task, so `counts` never shows it).
      const activeRuns = activeRunsOf(deps.store, groupId, sampledAt ?? deps.store.now());
      // Tester #348: the runs whose stored body does not decode, each with its task (or null) and why; absent when none.
      const unreadableRuns = readUnreadableRuns(deps.store, groupId);
      // Pre-existing failures spec L4 (#341): each check already known red at this group's base, from the store only
      // (nothing runs); absent when none. The web confirm step reads it here too.
      const knownRed = knownRedNote(deps.store, groupId);
      // Tester #402: a reported pre-existing failure nobody answered kept a 5/5 group silently at review; the person
      // had no way to find the row. Absent when none waits, so other briefs keep their bytes.
      const waiting = preexistingFailureWaitingNote(deps.store, groupId);
      // Tester #365(a): the group's delivery, so the brief can say where a kept group's files are; a keep group has no
      // integration record. An unreadable record says nothing here (the full view names it).
      // Batch D re-review: only a done group's, the one the kept lines read; a group still clarifying has no copy yet.
      // #419: `state` is the shown word now (an archived done group says archived), so this reads the stored status.
      const storedState = summary.storedState ?? summary.state;
      const delivery = storedState === "done" ? deliveryOf(deps.store, groupId) : null;
      const estimatorInstruction = estimatorInstructionOf(deps.store, groupId, storedState);
      // Working-tree delivery spec §4.2, §4.6: the first-use question's key, and a working-tree group's record (where its
      // files went, or why not, or which prerequisite it waits for) -- each absent otherwise, so other briefs keep their bytes.
      const workingTree = workingTreeBrief(deps.store, deps.service, groupId, storedState, observation);
      return { schema: "orca-group-brief-v1", ...summary, ...(phaseEndUsage === null ? {} : { phaseEndUsage }), ...(warnings.length === 0 ? {} : { warnings }),
        ...(activeRuns === null ? {} : { activeRuns }), ...(costOutliers === null ? {} : { costOutliers }), ...(unreadableRuns.length === 0 ? {} : { unreadableRuns }), ...(knownRed.length === 0 ? {} : { knownRedAtBase: knownRed }),
        ...(waiting.length === 0 ? {} : { preexistingFailuresWaiting: waiting }),
        ...(delivery === null ? {} : { delivery }), ...(estimatorInstruction === null ? {} : { estimatorInstruction }), ...workingTree };
  };
  app.get("/api/control/groups/:groupId/brief", (req, res) => {
    const groupId = String(req.params.groupId);
    try { res.json(groupBrief(groupId)); }
    catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") {
        sendControlError(res, 404, error.code, "No control group was found.");
        return;
      }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  });

  // Pre-existing failures spec L4, Task 4 review I-1: the confirm step's own read (never polled; the web asks it once per view
  // change). What is known red at the group's base; with none known, it may read the target's HEAD once to predict it.
  app.get("/api/control/groups/:groupId/confirm-known-red", asyncRoute(async (req, res) => {
    const groupId = String(req.params.groupId);
    try {
      if (deps.store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(groupId) === undefined) { sendControlError(res, 404, "group-not-found", "No control group was found."); return; }
      const service = deps.service;
      res.json({ schema: "orca-confirm-known-red-v1", ...(await confirmKnownRed(deps.store, groupId, service === undefined ? null : (repoId) => service.targetHead(repoId))) });
    } catch (error) { sendMappedControlError(res, error, readErrorContext(deps.store, groupId)); }
  }));

  app.get("/api/control/groups/:groupId", (req, res) => {
    const groupId = String(req.params.groupId);
    try { const view = readControlGroup(deps.store, deps.epoch, groupId); res.json({ ...view, ...checkoutPathOf(deps.service, view.plan.repoId, view) }); }
    catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") {
        sendControlError(res, 404, error.code, "No control group was found.");
        return;
      }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  });

  // Tester #497: the CLI resolves a group-name prefix before its real request; the summary cost a full projection per group
  // (600 KB / seconds at 168 groups) to answer a name. This route answers names only, from the groups table.
  app.get("/api/control/group-ids", (_req, res) => {
    res.json({ groupIds: (deps.store.db.prepare("SELECT id FROM groups ORDER BY id").all() as Array<{ id: unknown }>).map((row) => String(row.id)) });
  });

  // Panel id resolution spec 2026-12-19 (#732): the one resolver of a typed group (and task) id -- full id or unique
  // prefix -- from index lookups; a miss is the kind's 404, two prefix matches 409 id-ambiguous naming them.
  app.get("/api/control/resolve-ids", (req, res) => {
    const { group, task } = req.query;
    if (typeof group !== "string" || (task !== undefined && typeof task !== "string")) {
      sendControlError(res, 400, "query-invalid", "resolve-ids wants group=<id or prefix> and at most one task=<id or prefix>");
      return;
    }
    const resolved = readOnlySnapshot(deps.store, () => resolveControlIds(deps.store.db, task === undefined ? { group } : { group, task }));
    if (!resolved.ok) { sendControlError(res, resolved.status, resolved.code, resolved.message); return; }
    res.json({ schema: "orca-resolved-ids-v1", groupId: resolved.groupId, ...(resolved.taskId === undefined ? {} : { taskId: resolved.taskId }) });
  });

  // Issue #646: one group's command revision, for a CLI write's expectedRevision -- one row, not the summary's derivation of
  // every group (about 1 MB at 200 archived groups). A group not yet created answers group-not-found; the CLI reads 0.
  app.get("/api/control/groups/:groupId/revision", (req, res) => {
    const groupId = String(req.params.groupId);
    try { res.json({ groupId, commandRevision: readVersions(deps.store, groupId).commandRevision }); }
    catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") { sendControlError(res, 404, error.code, "No control group was found."); return; }
      sendMappedControlError(res, error);
    }
  });

  // Tester follow-up G Part 4.7: one run's stored handoff and summary (the group view lists the records). Here, so the socket
  // (agents, `orca task handoff --run`) reads it too. Ids are parsed before they name a file.
  app.get("/api/control/groups/:groupId/handoffs/:taskId/:runId", (req, res) => {
    const groupId = String(req.params.groupId);
    try {
      const ids = [groupId, String(req.params.taskId), String(req.params.runId)].map((id) => idSchema.safeParse(id));
      if (!ids.every((id) => id.success)) { sendControlError(res, 404, "handoff-not-found", "No such handoff."); return; }
      const [taskId, runId] = [String(req.params.taskId), String(req.params.runId)];
      const stored = readStoredHandoff(deps.store.stateDir, groupId, taskId, runId);
      if (stored === null) { sendControlError(res, 404, "handoff-not-found", "No such handoff."); return; }
      res.json(taskHandoffContentSchema.parse({ schema: "orca-task-handoff-v1", groupId, taskId, runId, record: taskHandoffView(deps.store.stateDir, stored.record), handoff: stored.handoff, summary: stored.summary }));
    } catch (error) { sendMappedControlError(res, error, readErrorContext(deps.store, groupId)); }
  });

  // Control run decisions plan Task 8: the group's decisions, read from refs. Here, so the socket (agents) reads it too.
  app.get("/api/control/groups/:groupId/decisions", asyncRoute(async (req, res) => {
    const groupId = String(req.params.groupId);
    try {
      const group = readGroup(deps.store, groupId);
      // Multi-directory projects spec §5.4: one ledger, in the primary directory's commit (the group has no single repository).
      const repoId = multiDirOf(group) !== null ? multiPrimaryRepoIdOf(group, groupId) : groupRepoId(deps.store, groupId, group);
      // Dir-requirements spec §10: a vault id (a dir group's, a dir flow group's) is resolved by the panel's resolver; it
      // is no trusted repository. Every other id keeps the trusted-repository check.
      const repo = repoId.startsWith(FLOW_VAULT_REPO_PREFIX) || deps.service?.repositoryKnown(repoId) ? deps.service?.repositoryPathOf(repoId) ?? null : null;
      if (repo === null) { sendControlError(res, 404, "control-target-not-allowed", "No trusted repository has this id."); return; }
      res.json(await readGroupDecisionsView(deps.store, repo, groupId, await deps.service!.correctedDecisionIds(), group));
    } catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") { sendControlError(res, 404, error.code, "No control group was found."); return; }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  }));

  // Kanban spec 2026-10-20 §3.2: the running-group cap, its revision and how many groups hold a slot now.
  app.get("/api/control/orchestration", (_req, res) => {
    try {
      const { running, cap } = slotUse(deps.store);
      res.json(orchestrationViewSchema.parse({ schema: "orca-orchestration-v1", revision: orchestrationRevision(deps.store), maxRunningGroups: cap, runningGroups: running }));
    } catch (error) { sendMappedControlError(res, error); }
  });

  // Scheduled flows and groups spec §13.1, §13.3: the plan library's reads, open to every principal (§11.1); here, so the
  // socket (agents) reads them too. A version's download is its canonical orca-plan-v1 bytes, re-hashed on read.
  app.get("/api/control/plan-library", (req, res) => {
    try {
      const repoId = idSchema.safeParse(req.query.repoId);
      if (!repoId.success) throw new ControlError("control-argument-invalid", "repoId is required");
      res.json(planLibraryListView(deps.store, repoId.data, req.query.archived === "1" || req.query.archived === "true"));
    } catch (error) { sendMappedControlError(res, error); }
  });
  app.get("/api/control/plan-library/:entryId", (req, res) => {
    try { res.json(planLibraryEntryView(deps.store, String(req.params.entryId))); } catch (error) { sendMappedControlError(res, error); }
  });
  app.get("/api/control/plan-library/:entryId/versions/:sha256", (req, res) => {
    try {
      const { bytes, fileName } = planLibraryVersionBytes(deps.store, String(req.params.entryId), String(req.params.sha256));
      res.status(200).type("application/json").setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
      res.send(bytes);
    } catch (error) { sendMappedControlError(res, error); }
  });

  // Scheduled flows and groups spec §13.1, §13.3: a project's schedules, one schedule's body and fires, and its fire list,
  // open to every principal (§11.1); here, so the socket (agents) reads them too.
  app.get("/api/control/schedules", (req, res) => {
    try {
      const repoId = idSchema.safeParse(req.query.repoId);
      if (!repoId.success) throw new ControlError("control-argument-invalid", "repoId is required");
      res.json(scheduleListView(deps.store, repoId.data, Date.now()));
    } catch (error) { sendMappedControlError(res, error); }
  });
  app.get("/api/control/schedules/:scheduleId", (req, res) => {
    try { res.json(scheduleDetailView(deps.store, String(req.params.scheduleId), Date.now())); } catch (error) { sendMappedControlError(res, error); }
  });
  app.get("/api/control/schedules/:scheduleId/fires", (req, res) => {
    try {
      const raw = req.query.limit;
      // A strict decimal positive integer: `Number("0x10")` and `Number("+3")` are not the query the caller meant.
      const limit = raw === undefined ? 50 : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new ControlError("control-argument-invalid", "limit");
      res.json(scheduleFiresView(deps.store, String(req.params.scheduleId), limit));
    } catch (error) { sendMappedControlError(res, error); }
  });

  // Debug task plan Task 10: every correction, its debug groups and its closed state, computed from refs (never fetched).
  // Here, so the socket (agents) reads it too. A panel with no corrections store answers corrections-store-unconfigured.
  app.get("/api/control/corrections", asyncRoute(async (_req, res) => {
    try {
      if (deps.service === undefined) throw new ControlError("corrections-store-unconfigured");
      res.json({ schema: "orca-correction-list-v1", corrections: await deps.service.correctionList() });
    } catch (error) { sendMappedControlError(res, error); }
  }));

  app.get("/api/control/groups/:groupId/commands/:commandId", (req, res, next) => {
    try {
      const groupId = String(req.params.groupId), commandId = String(req.params.commandId);
      // A repository-scope result (`@repository:<id>`) has no group row, so versions are read only on a miss.
      const result = lookupCommandResult(deps.store, groupId, commandId);
      if (!result) {
        if (groupId.startsWith("@operator:") && deps.store.db.prepare("SELECT command_id FROM agent_update_outbox WHERE operator_id=? AND command_id=? AND state='pending'").get(groupId.slice(10), commandId)) {
          sendControlError(res, 423, "agent-installation-update-pending", "The installation update outcome is still being reconciled.", { retryable: true });
          return;
        }
        // A scope key (`@spend`, `@repository:<id>`, `@operator:<id>`) has no group row and no group revision to name.
        const commandRevision = groupId.startsWith("@") ? null : readVersions(deps.store, groupId).commandRevision;
        sendControlError(res, 404, "command-result-not-found", "No retained command result was found.", { commandRevision });
        return;
      }
      res.json(result);
    } catch (error) { next(error); }
  });

  // P0.3: one bounded, read-only health request. Every fact is a fixed-size counter or a PRAGMA; it reads no group,
  // run or work body and never scans history, so its cost does not grow with the store.
  if (channel === "socket" && deps.health !== undefined) app.get("/api/control/health", asyncRoute(async (_req, res) => {
    try {
      const { panelHealthSchema, readMembershipHealth, readMembershipReadHealth, readQueueHealth, readStoreHealth } = await import("./panelHealth.js");
      const membership = readMembershipHealth(deps.store);
      const body = panelHealthSchema.parse({
        schema: "orca-panel-health-v1",
        process: deps.health!(),
        build: deps.buildInfo ?? null,
        store: readStoreHealth(deps.store, deps.store.stateDir),
        queues: readQueueHealth(deps.store),
        membershipRead: readMembershipReadHealth(deps.store, membershipMode(deps)),
        // Projection facts only describe objects present in the store.
        ...(membership === null ? {} : { derived: { membership } }),
      });
      res.json(body);
    } catch (error) { sendMappedControlError(res, error); }
  }));

  if (channel === "socket") app.get("/api/control/work-health-v2", asyncRoute((_req, res) => {
    const view = readOnlySnapshot(deps.store, () => {
      const cache: GroupSourceCache = new Map();
      const { summary, groupIds } = readOpenGroupSummary(deps.store, deps.epoch, null, cache, membershipMode(deps));
      const { groups, issues } = observeGroupDecoration(summary.groups, cache, null, { groupIds, changeSeq: summary.changeSeq, groupFactsOnly: true });
      const unreadable = new Set((summary.unreadable ?? []).map(row => row.groupId));
      for (const issue of issues) if (issue.groupId !== null) unreadable.add(issue.groupId);
      const { blockers, blockersIncomplete } = readCurrentWorkBlockers(deps.store, groupIds);
      return workHealthV2Schema.parse({ schema: "orca-control-work-health-v2",
        ...currentWorkFacts({ groups, dispatchBlocked: summary.dispatchBlocked }, blockers), unreadableGroups: unreadable.size, blockersIncomplete });
    });
    res.json(view);
  }));

  if (channel === "socket") app.get("/api/control/work-health", (_req, res) => {
    const view = readOnlySnapshot(deps.store, () => {
      const summary = readDecoratedSummary(null);
      let recovery;
      try { recovery = readControlRecovery(deps.store, deps.epoch, { membership: membershipMode(deps) }); }
      catch { /* As with the legacy route's JSON non-200, only the recovery blocker count falls back to zero. */ }
      return workHealthSchema.parse({ schema: "orca-control-work-health-v1", ...workHealthFacts(summary, recovery ?? {}) });
    });
    res.json(view);
  });

  app.get("/api/control/recovery", (req, res) => {
    // Tester #372: `?all=1` lists the finished handoff rows too.
    res.json(readControlRecovery(deps.store, deps.epoch, { all: req.query.all === "1", membership: membershipMode(deps) }));
  });

  app.get("/api/control/repositories/:repoId/workspace", (req, res) => {
    const repoId = String(req.params.repoId);
    if (!idSchema.safeParse(repoId).success || !deps.service?.repositoryKnown(repoId)) {
      sendControlError(res, 404, "control-target-not-allowed", "No trusted repository has this id.");
      return;
    }
    // Integration spec §3.1: the body also carries the integration default, so the fields are picked, not spread.
    const { workspaceMode, revision } = readWorkspaceSetting(deps.store, repoId);
    res.json(repositoryWorkspaceSchema.parse({ schema: "orca-repository-workspace-v1", repoId, workspaceMode, revision }));
  });

  // Integration spec §3.4: the repository's integration default and the settings revision it is at.
  // The suggested target is read with git (local refs only) before the settings are read; it is never stored.
  app.get("/api/control/repositories/:repoId/integration", asyncRoute(async (req, res) => {
    const repoId = String(req.params.repoId);
    if (!idSchema.safeParse(repoId).success || !deps.service?.repositoryKnown(repoId)) {
      sendControlError(res, 404, "control-target-not-allowed", "No trusted repository has this id.");
      return;
    }
    try {
      const suggestedTarget = await deps.service.suggestedTarget(repoId);
      const { scheme, revision } = readIntegrationDefault(deps.store, repoId);
      res.json(repositoryIntegrationSchema.parse({ schema: "orca-repository-integration-v1", repoId, integration: scheme, revision, suggestedTarget, chosen: integrationChosen(deps.store, repoId) }));
    } catch (error) { sendMappedControlError(res, error); }
  }));

  // Checks spec 2026-10-22 §4.3: the effective check settings, each field with its source layer and lock; `?repoId=`
  // for a project, none for the global layer alone. A read (open to an agent, §7).
  app.get("/api/control/checks", (req, res) => {
    const repoId = typeof req.query.repoId === "string" ? req.query.repoId : null;
    if (repoId !== null && (!idSchema.safeParse(repoId).success || !deps.service?.repositoryKnown(repoId))) {
      sendControlError(res, 404, "control-target-not-allowed", "No trusted repository has this id.");
      return;
    }
    // Full suite spec 2026-11-12 §3: the suggestion is read from the project's checkout, by code; it is never run.
    const path = repoId === null ? null : deps.service?.repositoryPathOf(repoId) ?? null;
    try { res.json(checksRead(deps.store, repoId, deps.store.now(), () => (path === null ? null : suggestFullSuiteCommand(path)))); } catch (error) { sendMappedControlError(res, error); }
  });
  // Flow engine spec §11.2, §14.2: the effective flow settings, each field with its source layer and lock; `?repoId=` for
  // a project, none for the global layer alone. A read.
  app.get("/api/control/flows/settings", asyncRoute(async (req, res) => {
    // Gaps plan Task 10-B fix round 2: `?dir=` reads the settings of the dir project that folder is -- resolved by the
    // start's own resolver (flowCommands.ts dirProjectOf) -- else the global layer alone, so the start dialog shows the
    // presets a start on that folder applies. It tells whether a path is a registered project, so like the folder
    // image list it is served to the Web only and refused to a run Orca dispatched.
    if (req.query.dir !== undefined) {
      const dir = req.query.dir;
      if (channel !== "web") { sendControlError(res, 404, "route-not-found", "flows/settings?dir= is served to the Web UI only."); return; }
      const principal = res.locals.orcaPrincipal as Principal | undefined;
      if (principal?.kind === "agent" && principal.dispatchedRun !== undefined) {
        sendControlError(res, 403, "control-dispatched-run-refused", `reading a folder's project is not done by a run Orca dispatched (${principal.dispatchedRun}); a person does it, from the Web UI.`);
        return;
      }
      if (typeof dir !== "string" || !dir.startsWith("/") || req.query.repoId !== undefined) {
        sendControlError(res, 400, "query-invalid", "dir must be an absolute folder, and is not given with repoId");
        return;
      }
      try { res.json(readFlowSettings(deps.store, await dirProjectOf(deps.flowProjects?.() ?? deps.service?.deps.flowProjects?.() ?? [], dir))); }
      catch (error) { sendMappedControlError(res, error); }
      return;
    }
    const repoId = typeof req.query.repoId === "string" ? req.query.repoId : null;
    if (repoId !== null && (!idSchema.safeParse(repoId).success || !deps.service?.repositoryKnown(repoId))) {
      sendControlError(res, 404, "control-target-not-allowed", "No trusted repository has this id.");
      return;
    }
    try { res.json(readFlowSettings(deps.store, repoId)); } catch (error) { sendMappedControlError(res, error); }
  }));
  // Gaps spec §8.4 (plan Task 10-B): the start dialog's reads -- the built-in templates with their params, and the image
  // files of a folder for an `image` param's picker (excludes applied, at most FOLDER_IMAGE_LIMIT). Reads.
  const builtinRoot = (): string | undefined => deps.service?.deps.flowDeps?.()?.builtinRoot;
  app.get("/api/control/flows/templates", (_req, res) => {
    try { res.json(readBuiltinTemplates(builtinRoot())); } catch (error) { sendMappedControlError(res, new ControlError("flow-template-invalid", (error as Error).message)); }
  });
  // Task 10-B fix I1 (controller ruling): the folder listing is served to the Web only -- never on the control socket --
  // and refused to a run Orca dispatched, as flow-start is (humanOnly.ts DISPATCHED_RUN_REFUSED); and (final review M4)
  // only for a registered dir project's folder.
  if (channel === "web") app.get("/api/control/flows/images", asyncRoute(async (req, res) => {
    const principal = res.locals.orcaPrincipal as Principal | undefined;
    if (principal?.kind === "agent" && principal.dispatchedRun !== undefined) {
      sendControlError(res, 403, "control-dispatched-run-refused", `listing a folder is not done by a run Orca dispatched (${principal.dispatchedRun}); a person does it, from the Web UI.`);
      return;
    }
    const dir = req.query.dir, template = req.query.template;
    if (typeof dir !== "string" || !dir.startsWith("/") || typeof template !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(template)) {
      sendControlError(res, 400, "query-invalid", "dir must be an absolute folder and template a built-in template id");
      return;
    }
    // Final review M4: only a folder a start may run on is listed -- a registered dir project's, by the start's own
    // resolver; any other path is refused as a start on it is (flow-dir-unregistered), so no member probes arbitrary paths.
    try { await registeredDirProject(deps.flowProjects?.() ?? deps.service?.deps.flowProjects?.() ?? [], dir, undefined); }
    catch (error) { sendMappedControlError(res, error); return; }
    let excludes: string[];
    try { excludes = [...(loadBuiltin(template, builtinRoot()).template.workspace.excludes ?? [])]; }
    catch (error) { sendMappedControlError(res, new ControlError("flow-template-invalid", (error as Error).message)); return; }
    try { res.json(await listFolderImages(dir, excludes, deps.folderListCaps)); }
    catch (error) {
      if (error instanceof FolderTooLarge) sendControlError(res, 400, error.code, error.message);
      else sendControlError(res, 400, "query-invalid", `${dir} is not a folder that can be listed`);
    }
  }));
  // Flow engine spec §14.2: the flow reads (after flows/settings, which these would otherwise take as a run id).
  app.get("/api/control/flows", (_req, res) => { try { res.json(readFlowList(deps.store)); } catch (error) { sendMappedControlError(res, error); } });
  app.get("/api/control/flows/:runId", (req, res) => {
    try { res.json(readFlowRun(deps.store, String(req.params.runId))); } catch (error) { sendMappedControlError(res, asFlowControlError(error)); }
  });
  app.get("/api/control/flows/:runId/journal", (req, res) => {
    try { res.json(readFlowJournal(deps.store, String(req.params.runId))); } catch (error) { sendMappedControlError(res, asFlowControlError(error)); }
  });
  // Spec §6.5 / §7: a model review's record by its review group's id (`orca check findings`). A read.
  app.get("/api/control/checks/reviews/:reviewGroupId", (req, res) => {
    const record = readReviewRecord(deps.store, String(req.params.reviewGroupId));
    if (record === null) { sendControlError(res, 404, "group-not-found", "No model review record was found for this group."); return; }
    res.json({ ...(record as Record<string, unknown>), dismissals: reviewDismissals(deps.store, String(req.params.reviewGroupId)) });
  });

  // Agent selection spec §6.8 (plan T14). The operator is the one the mutation routes act as, so only a panel that
  // can command has one; the agents view and the preview also ask ccloop, so they need the port as well.
  if (deps.service) {
    const operatorId = ensurePanelOperatorId(deps.store);
    const owner = (res: Response): boolean => {
      const principal = res.locals.orcaPrincipal as Principal | undefined;
      if (principal === undefined) throw new Error("control request carries no principal");
      if (may(principal, "accounts")) return true;
      sendControlError(res, 403, "owner-required", "An owner account is required.");
      return false;
    };
    app.get("/api/control/operator/agent-installations", (_req, res) => {
      if (owner(res)) res.json(agentUpdateStateSchema.parse(deps.service!.agentUpdateView(operatorId)));
    });
    app.get("/api/control/operator/agent-update-preview", (_req, res) => {
      if (owner(res)) res.json(agentUpdateStateSchema.parse(deps.service!.agentUpdateView(operatorId)));
    });
    app.post("/api/control/operator/agent-update-preview", asyncRoute(async (req, res) => {
      if (!owner(res)) return;
      if (typeof req.body !== "object" || req.body === null || Array.isArray(req.body) || Object.keys(req.body).length !== 0) {
        sendControlError(res, 400, "control-non-json-payload", "Detection accepts no caller paths or commands.");
        return;
      }
      try { res.json(await deps.service!.previewAgentUpdates()); }
      catch (error) { sendMappedControlError(res, error); }
    }));
    app.get("/api/control/operator/agent-preferences", (_req, res) => {
      try {
        res.json(agentPreferencesViewSchema.parse({ schema: "orca-agent-preferences-v1", operatorId, ...readAgentPreferences(deps.store, operatorId) }));
      } catch (error) { sendMappedControlError(res, error); }
    });
    if (deps.port) {
      const port = deps.port;
      // Agent version auto-refresh spec 2026-10-20 §3.3: the agents view first records the versions the installed CLIs
      // answer now, so the Agents page shows current numbers. The page re-reads this view whenever it comes back into
      // view, so a refresh runs at most once per AGENT_VERSION_REFRESH_MS; its failure is silent (the read goes on).
      let refreshedAt: number | null = null;
      const refreshVersions = async (): Promise<void> => {
        if (port.refreshAgentVersions === undefined || (refreshedAt !== null && Date.now() - refreshedAt < AGENT_VERSION_REFRESH_MS)) return;
        refreshedAt = Date.now();
        try { deps.service!.noteAgentObservation((await port.refreshAgentVersions()).observation); } catch { /* silent by ruling */ }
      };
      app.get("/api/control/agents", asyncRoute(async (_req, res) => {
        try {
          // Handoff §4.0 item 5 (seat G1): no table yet is "no agent installed", so the Agents page renders and an owner
          // can detect and add agents there (the preview seeds the table); ccloop would refuse it as agents-table-invalid.
          if (port.agentsTableAbsent?.() === true) { res.json(agentsViewSchema.parse({ schema: "orca-agents-view-v1", installations: [] })); return; }
          await refreshVersions();
          const listed = await port.listAgents();
          const installations = [...listed.installations].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
          // Quota failover spec 2026-11-03 §3 "Show" (session 3cfc2e73, batch FB): each listed installation's rest.
          const resting = installationRests(deps.store, deps.store.now());
          const rests = installations.flatMap((entry) => { const rest = resting.get(entry.id); return rest === undefined ? [] : [{ installation: entry.id, until: rest.until, since: rest.since, source: rest.source, detail: rest.detail }]; });
          res.json(agentsViewSchema.parse({ schema: "orca-agents-view-v1", installations, ...(rests.length === 0 ? {} : { rests }) }));
        } catch (error) { sendMappedControlError(res, error); }
      }));
      // Spec 2026-10-15 §5 (R3, R4): the installation's models for the selection editor; ccloop's file cache serves a read.
      // A refresh spawns the agent's CLI and rewrites ccloop's cache, so it is a POST (the session's CSRF check covers it,
      // session 4de777f4 deferred minor) and owner-only; a GET takes no query at all.
      const listModels = async (req: Request, res: Response, refresh: boolean): Promise<void> => {
        const installation = String(req.params.installation);
        if (!idSchema.safeParse(installation).success || Object.keys(req.query).length > 0) {
          sendMappedControlError(res, new ControlError("query-invalid")); return;
        }
        if (refresh && !owner(res)) return;
        if (port.listModels === undefined) { sendMappedControlError(res, new ControlError("control-protocol-unavailable")); return; }
        try {
          const view = await port.listModels(installation, refresh);
          // #369: the catalog says what can be listed; the run history says what last failed. Merge by model, keeping the
          // catalog's own bytes for every model without a health-relevant failure.
          const history = modelFailureHistory(deps.store, installation);
          const models = view.models.map((model) => history.has(model.model) ? { ...model, lastFailure: history.get(model.model)! } : model);
          res.json(agentModelsViewSchema.parse({ schema: "orca-agent-models-v1", ...view, models }));
        }
        catch (error) { sendMappedControlError(res, error); }
      };
      // Agent version auto-refresh spec 2026-10-20 §3.3: records the versions the installed CLIs answer now. It spawns them
      // and rewrites the user's agents table, so it is an owner-only POST like the models refresh; the refreshed
      // observation replaces the stored one, so the detection list agrees with the table it just wrote.
      app.post("/api/control/agents/refresh-versions", asyncRoute(async (req, res) => {
        if (!owner(res)) return;
        if (port.refreshAgentVersions === undefined) { sendMappedControlError(res, new ControlError("control-protocol-unavailable")); return; }
        try {
          const refreshed = await port.refreshAgentVersions();
          deps.service!.noteAgentObservation(refreshed.observation);
          res.json(agentVersionRefreshSchema.parse({ schema: "orca-agent-version-refresh-v1", rows: refreshed.rows }));
        } catch (error) { sendMappedControlError(res, error); }
      }));
      app.get("/api/control/agents/:installation/models", asyncRoute((req, res) => listModels(req, res, false)));
      app.post("/api/control/agents/:installation/models/refresh", asyncRoute((req, res) => listModels(req, res, true)));
      app.get("/api/control/groups/:groupId/agent-preview", asyncRoute(async (req, res) => {
        const groupId = String(req.params.groupId);
        try { res.json(await readSelectionPreview(deps.store, port, operatorId, groupId)); }
        catch (error) {
          if (error instanceof ControlError && error.code === "group-not-found") {
            sendControlError(res, 404, error.code, "No control group was found.");
            return;
          }
          sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
        }
      }));
    }
  }

  // Issue #212: the authored work allocation is a request; this is what a claim would actually fund now.
  app.get("/api/control/groups/:groupId/funding-preview", asyncRoute(async (req, res) => {
    const groupId = String(req.params.groupId);
    try {
      // Issue #202: `?retry=<task>&tokens=<n>` also answers what retrying that task with that top-up funds (task retry --work).
      const retry = retryPreviewQuery(req);
      res.json(readOnlySnapshot(deps.store, () => {
        const rows = fundingPreview(deps.store, groupId, deps.store.now());
        // Tester #479: the limit's arithmetic beside the rows (only-add; absent with no finite limit).
        const check = limitCheck(deps.store, groupId, rows);
        return { schema: "orca-funding-preview-v1", groupId, rows, ...(check === null ? {} : { limitCheck: check }), ...(retry === null ? {} : { retry: retryFundingPreview(deps.store, groupId, retry.taskId, retry.tokens) }) };
      }));
    }
    catch (error) {
      if (error instanceof ControlError && error.code === "group-not-found") { sendControlError(res, 404, error.code, "No control group was found."); return; }
      sendMappedControlError(res, error, readErrorContext(deps.store, groupId));
    }
  }));
  app.get('/api/control/groups/:groupId/results', asyncRoute(async(req,res)=>{res.json(await readGroupResults(deps.store,String(req.params.groupId),{epoch:deps.epoch}));}));
  app.get('/api/control/runs/:runId/results', asyncRoute(async(req,res)=>{res.json(await readRunResults(deps.store,String(req.params.runId),{epoch:deps.epoch}));}));
  app.get('/api/control/runs/:runId/results/outputs/:outputId', asyncRoute(async(req,res)=>{
    if(Object.keys(req.query).some(k=>k!=='download')||(req.query.download!==undefined&&req.query.download!=='1'))throw new ControlError('query-invalid');
    const {view,bytes}=await readResultOutputBytes(deps.store,String(req.params.runId),String(req.params.outputId),{epoch:deps.epoch});
    res.setHeader('x-content-type-options','nosniff');res.setHeader('content-security-policy',"default-src 'none'");
    if(req.query.download==='1'){
      if(!bytes)throw new ControlError('recovery-blocked','task-result-output-unavailable');
      res.setHeader('content-type','application/octet-stream');res.setHeader('content-disposition',`attachment; filename="${view.outputId}"`);res.send(bytes);
    }else res.json(view);
  }));

  app.get("/api/control/runs/:runId/evidence", asyncRoute(async (req, res) => {
    const runId = String(req.params.runId);
    try { res.json(await readRunEvidence(deps.store, runId)); }
    catch (error) {
      const run = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
      sendMappedControlError(res, error, run ? readErrorContext(deps.store, String(run.group_id)) : undefined);
    }
  }));

  // Issue #184: the bytes behind one manifest entry, as JSON, so a CLI (which speaks JSON over the socket) can read
  // an artifact's content without a browser session. The same store-verified path as the attachment route above:
  // only an id the manifest lists is read, and only under that entry's hash. `maxBytes` caps what is sent (0 = all).
  app.get("/api/control/runs/:runId/evidence/:artifactId/content", asyncRoute(async (req, res) => {
    const runId = String(req.params.runId);
    const artifactId = String(req.params.artifactId);
    const asked = Number(req.query.maxBytes ?? 262_144);
    try {
      if (!Number.isInteger(asked) || asked < 0) throw new ControlError("control-argument-invalid", "maxBytes must be a non-negative integer");
      const manifest = await readRunEvidence(deps.store, runId);
      const entry = manifest.entries.find((row) => row.evidenceId === artifactId);
      if (!entry) throw new ControlError("recovery-blocked", "evidence-reference-unknown");
      if ("missing" in entry) throw new ControlError("artifact-data-missing", entry.evidenceId);
      const bytes = await readArtifact(deps.store, { artifactId: entry.evidenceId, hash: entry.sha256 });
      const cap = asked === 0 ? bytes.byteLength : Math.min(asked, bytes.byteLength);
      const shown = bytes.subarray(0, cap);
      const utf8 = isTextBytes(bytes);
      res.json({ schema: "orca-run-evidence-content-v1", runId, evidenceId: entry.evidenceId, sha256: entry.sha256, byteLength: bytes.byteLength,
        truncated: cap < bytes.byteLength, encoding: utf8 ? "utf8" : "base64",
        ...(utf8 ? { text: textPrefix(shown) } : { base64: shown.toString("base64") }) });
    } catch (error) {
      const run = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
      sendMappedControlError(res, error, run ? readErrorContext(deps.store, String(run.group_id)) : undefined);
    }
  }));

  // The manifest hands the browser these URLs, so the bytes behind one have to be served by the
  // same store-verified path: the reference list is re-walked, and only a listed hash is read.
  app.get("/api/control/runs/:runId/evidence/:artifactId", asyncRoute(async (req, res) => {
    const runId = String(req.params.runId);
    const artifactId = String(req.params.artifactId);
    try {
      const manifest = await readRunEvidence(deps.store, runId);
      const entry = manifest.entries.find((row) => row.evidenceId === artifactId);
      if (!entry) throw new ControlError("recovery-blocked", "evidence-reference-unknown");
      if ("missing" in entry) throw new ControlError("artifact-data-missing", entry.evidenceId);
      const bytes = await readArtifact(deps.store, { artifactId: entry.evidenceId, hash: entry.sha256 });
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("content-security-policy", "default-src 'none'");
      res.setHeader("content-disposition", `attachment; filename="${entry.sha256}"`);
      res.send(bytes);
    } catch (error) {
      const run = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
      sendMappedControlError(res, error, run ? readErrorContext(deps.store, String(run.group_id)) : undefined);
    }
  }));

  // Tester #374 (c): one run's entry by its id, for `orca run show`; a clarifying group's requirement call included, whose
  // group view is refused (controlViews.ts readRunEntry).
  app.get("/api/control/runs/:runId", (req, res) => {
    const runId = String(req.params.runId);
    try { res.json(readRunEntry(deps.store, deps.epoch, runId)); }
    catch (error) {
      if (error instanceof ControlError && error.code === "run-not-found") { sendControlError(res, 404, error.code, "No control run was found."); return; }
      const run = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
      sendMappedControlError(res, error, run ? readErrorContext(deps.store, String(run.group_id)) : undefined);
    }
  });

  // Issue #646: the group holding a run, from the run's row -- the CLI's run-scoped writes (recovery retry --run) and an
  // unnamed run lookup no longer walk every group's view to find it.
  app.get("/api/control/runs/:runId/group", (req, res) => {
    const runId = String(req.params.runId);
    const row = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
    if (!row) { sendControlError(res, 404, "run-not-found", "No control run was found."); return; }
    res.json({ runId, groupId: String(row.group_id) });
  });

  // Issue-fixes spec §5.2: a run's newest 200 activity rows, under the evidence route's checks (the panel's login, and a
  // run of this store -- another project's is run-not-found).
  app.get("/api/control/runs/:runId/activity", (req, res) => {
    const runId = String(req.params.runId);
    try { res.json(readRunActivityView(deps.store, runId)); }
    catch (error) {
      const run = deps.store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(runId);
      sendMappedControlError(res, error, run ? readErrorContext(deps.store, String(run.group_id)) : undefined);
    }
  });

  // Live transcript spec §10.6.3 / §12.3: the transcript reads, on both listeners (spec Correction, session 3cfc2e73).
  registerTranscriptRoutes(app, { store: deps.store, ...(deps.port === undefined ? {} : { port: deps.port }) });

  app.use("/api/control", (_req, res) => {
    sendControlError(res, 404, "route-not-found", "No control route matches this request.");
  });

  app.use("/api/control", (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof SyntaxError || (typeof error === "object" && error !== null && "type" in error && ["entity.parse.failed", "entity.verify.failed"].includes(String(error.type)))) {
      sendControlError(res, 400, "control-non-json-payload", "The command body is not valid V1 JSON.");
    } else sendMappedControlError(res, error);
  });
}

/** Resolve the command target and the ledger scope a route names; `recovery-retry` carries no group in its path. */
type RouteTarget = (params: Request["params"], payload: unknown, store: ControlStore, commandId: string) => { groupId: string; target: CommandTargetV1 };
/** Debug task plan Task 11: the `@corrections` scope; a path naming a correction must name the payload's. */
/**
 * Debug task plan Task 6: the group a correction's open is booked on, read from the store (debugGroupIdFor). A command id
 * already booked on one of the correction's debug groups is that group's, so a retry replays even after the newest has
 * since stopped and a reopen would now name the next one.
 */

/** Every command route and its verb; exported so the permission criterion can walk them against VERB_ACCESS (accounts spec §3.5). */
export function controlCommandRoutes(actorId: string): Array<{ path: string; verb: CommandVerbV1; target: RouteTarget }> {
  return buildControlCommandRoutes(actorId);
}

export function registerControlMutationRoutes(app: Express, store: ControlStore, service: WebControlService, channel: ControlChannel): void {
  const actorId = ensurePanelOperatorId(store);
  for (const route of controlCommandRoutes(actorId)) app.post(route.path, asyncRoute(async (req, res) => {
    let id: string | null = null;
    try {
      // Accounts spec §3.5: who sent it, set only by the listener's gate (the login middleware, the socket's header
      // gate). Mounted without that gate, fail loud rather than book a command nobody can be named for.
      const principal = res.locals.orcaPrincipal as Principal | undefined;
      if (principal === undefined) throw new Error("control request carries no principal (res.locals.orcaPrincipal)");
      // Agent entry spec §6: the client rides beside the command, in neither hash; the Web channel is always "web".
      const client = channel === "web" ? "web" : principal.kind === "agent" ? principal.client : undefined;
      if (client === undefined) throw new Error("socket channel request carries no agent principal");
      // The human-only surface is refused by name before anything is parsed further or booked: an agent or a member.
      // Dir-requirements spec §5.1: the payload check of requirement-open reads the panel's registered dir projects.
      const refusal = permissionRefusal(principal, route.verb, (req.body as { payload?: unknown } | undefined)?.payload, service.deps.dirProjectOf);
      if (refusal !== null) { sendControlError(res, 403, refusal.code, refusal.message); return; }
      const envelope = commandEnvelopeSchema.parse(req.body);
      const resolved = route.target(req.params, envelope.payload, store, envelope.commandId);
      id = resolved.groupId;
      const command = rawAuthorityCommandSchema.parse({ schema: "orca-raw-command-v1", ...envelope, actorId, verb: route.verb, target: resolved.target }) as RawAuthorityCommandV1;
      // CLI v2 spec §16: the owner is the panel's --by (what corrections are recorded by); the operator id when unconfigured.
      const attribution = attributionOf(principal, service.deps.correctionsBy ?? actorId);
      await withCommandContext(command.commandId, routedCommandContext(client, principal, attribution), async () => {
        // The old switch awaited 45 arms and not the other 52; `runDispatch` applies exactly that policy (see its note).
        await runDispatch(service, command, { client, principal: principalLabel(principal) });
      });
      const result = lookupCommandResult(store, id, command.commandId);
      if (!result) throw new ControlError("control-command-result-invalid");
      res.status(result.originalStatus).json(result.body);
    } catch (error) {
      // Accounts spec §6.3.2, D10: the agent ceiling rolled the command back and booked nothing, so the id is not burned.
      if (error instanceof AgentCeilingRefusal) {
        sendControlError(res, 403, "control-limit-over-cap-headroom", `the import's limit of ${error.limitTokens} tokens exceeds the ${error.cap.scope} ${error.cap.period} cap's headroom of ${error.cap.headroom}; a person can import it from the Web UI or raise the cap`);
        return;
      }
      const context = id === null ? undefined : readErrorContext(store, id);
      if (error instanceof ZodError) sendControlError(res, 400, "control-non-json-payload", `The command body does not match the closed V1 schema: ${zodIssueList(error)}`, context);
      else sendMappedControlError(res, error, context);
    }
  }));
  /**
   * Gaps spec §4.7, §13: a screenshot for a feedback message, the raw image as the body; answers its store id. A write
   * outside the command ledger (content-addressed and idempotent: the same bytes are the same file), so no verb: the
   * verb-coverage test asks a registry row only of VERB_ACCESS verbs (gaps plan Task 5 ruling). Access as `flow-message`
   * (`any`): any principal the listener admitted. Stored under $ORCA_CONTROL_DIR from the flow ports' environment.
   */
  // Review fix (minor 3): the run is checked before the body is read; an over-limit body is `flow-attachment-invalid`.
  const knownRun = (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (res.locals.orcaPrincipal === undefined) throw new Error("control request carries no principal (res.locals.orcaPrincipal)");
      // Final review M5: the store has no quota and no pruning (spec §21), so a run Orca dispatched adds nothing to it --
      // refused as flow-start is (humanOnly.ts DISPATCHED_RUN_REFUSED); a person or an attended session uploads.
      const principal = res.locals.orcaPrincipal as Principal;
      if (principal.kind === "agent" && principal.dispatchedRun !== undefined) {
        sendControlError(res, 403, "control-dispatched-run-refused", `adding an attachment is not done by a run Orca dispatched (${principal.dispatchedRun}); a person or an attended session does it.`);
        return;
      }
      if ((service.deps.flowDeps?.() ?? null) === null) throw new ControlError("flow-unavailable");
      loadRun(store, String(req.params.runId));
      next();
    } catch (error) { sendMappedControlError(res, asFlowControlError(error)); }
  };
  const tooLarge = (error: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if ((error as { type?: unknown } | null)?.type === "entity.too.large") {
      sendMappedControlError(res, new ControlError("flow-attachment-invalid", `larger than ${ATTACHMENT_MAX_BYTES} bytes`));
      return;
    }
    next(error);
  };
  app.post("/api/control/flows/:runId/attachments", knownRun, express.raw({ type: () => true, limit: ATTACHMENT_MAX_BYTES + 1 }), asyncRoute(async (req, res) => {
    try {
      const flow = service.deps.flowDeps!()!;
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const stored = storeAttachment(flow.env, bytes);
      res.json({ schema: "orca-flow-attachment-v1", id: `${stored.sha256}.${stored.ext}`, sha256: stored.sha256, ext: stored.ext });
    } catch (error) { sendMappedControlError(res, asFlowControlError(error)); }
  }), tooLarge);
}

/**
 * What a routed command carries beside it (withCommandContext). Tester #103 (2026-10-28): a socket request with a person
 * token also names that account (`personPrincipal`), which a usage settlement is booked to (settlingPersonFor).
 */
export function routedCommandContext(client: string, principal: Principal, attribution: Attribution): Parameters<typeof withCommandContext>[1] {
  return { client, principal: principalLabel(principal), attribution, personAuthority: hasPersonAuthority(principal), pauseAuthority: hasPauseAuthority(principal),
    ...(principal.kind === "agent" && principal.person !== undefined ? { personPrincipal: `user:${principal.person.userId}` } : {}),
    ...(principal.kind === "agent" && principal.dispatchedRun !== undefined ? { dispatchedRun: principal.dispatchedRun } : {}) };
}
