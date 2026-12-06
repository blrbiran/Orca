import { readRunResults, readGroupResults } from './taskResults.js';
import { readFlowJournal, readFlowList, readFlowRun } from "../flow/views.js";
import { asFlowControlError, dirProjectOf, registeredDirProject } from "../flow/flowCommands.js";
import { FLOW_VAULT_REPO_PREFIX } from "../flow/groups.js";
import { readResultOutputBytes } from './taskResultOutputs.js';
import { readControlOverview, withNeedsYouFromOverview } from "./controlOverview.js";
import { parseHistoryQuery, readGroupHistory } from "./controlHistory.js";
import { withAwaitingConfirm } from "../control/autoConfirm.js";
import { workHealthFacts, workHealthSchema } from "../control/workHealth.js";
import { GROUP_LIST_SCHEMA, parseGroupListFields, projectGroupSummary } from "../control/webProtocol.js";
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
import { debugGroupIdFor, debugGroupIds } from "../control/debugGroup.js";
import { orchestrationRevision, slotUse } from "../control/orchestration.js";
import { installationRests } from "../control/quotaRest.js";
import { correctionDebugOpenPayloadSchema, orchestrationViewSchema, savedResultEligibilityViewSchema, agentModelsViewSchema, agentVersionRefreshSchema, agentPreferencesViewSchema, agentsViewSchema, recoveryRetryPayloadSchema, usageViewSchema, commandEnvelopeSchema, controlConfigSchema, rawAuthorityCommandSchema, repositoryIntegrationSchema, repositoryWorkspaceSchema, taskHandoffContentSchema, type CommandTargetV1, type CommandVerbV1, type RawAuthorityCommandV1 } from "../control/webProtocol.js";
import { parseUsageScope, readUsageView, type UsageGroupBy, type UsageQuery } from "../control/usageQuery.js";
import { groupRepoIdOf } from "../control/usageLedger.js";
import { readWorkspaceSetting } from "../control/workspaceSettings.js";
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
import { deliveryQuestionView, estimatorInstructionOf, integrationView, readControlGroup, readControlRecovery, readControlSummary, readGroupSummary, readOpenGroupSummary, readRequirementView, readRunActivityView, readRunEntry, readRunEvidence, readSelectionPreview, readUnreadableRuns, taskHandoffView, type GroupSourceCache } from "./controlViews.js";
import { readStoredHandoff } from "../control/taskHandoffs.js";
import { costOutliersOf, phaseEndUsageOf } from "../control/runUsageView.js";
import { confirmKnownRed, knownRedAtBase, type KnownRedAtBase } from "../control/knownRedAtBase.js";
import { preexistingFailureWaiting } from "../control/preexistingFailure.js";
import { modelFailureHistory } from "../control/modelHealth.js";

export interface ControlReadApiDeps {
  store: ControlStore;
  epoch: string;
  config: Pick<TrustedControlConfig, "readView">;
  service?: WebControlService;
  /** Gaps plan Task 10-B fix round 2: the registered dir projects (default: the service's `flowProjects`). */
  flowProjects?: () => ReadonlyArray<{ repoId: string; path: string }>;
  /** The folder-image read's caps (default: startForm's FOLDER_* constants); a test narrows them instead of writing 20,001 files. */
  folderListCaps?: Partial<FolderListCaps>;
  /** Only an assembly that qualified the stored projection's producer can select this read mode. */
  openMembershipRead?: "verified-membership-snapshot";
  /** Agent selection spec §6.8 (W6-10): the reads that ask ccloop about agents. Absent, those routes 404. */
  port?: Pick<ExecutionPort, "listAgents" | "resolveAgent" | "listModels" | "refreshAgentVersions" | "readFeatures" | "agentsTableAbsent">;
  /** P0.3: the process facts the health read cannot derive from the store (its own pid, RSS, lag). Absent: no /health. */
  health?: () => { pid: number; uptimeMs: number; rssBytes: number; heapUsedBytes: number; eventLoopLagMs: { p50: number; p95: number; max: number } };
  /** P0.3: this panel's build identity, read once at boot from dist/build-info.json (null when it has none). */
  buildInfo?: { commit: string | null; dirty: boolean; version: string | null; treeSha256: string | null; builtAt: string; files: number } | null;
}

let knownRedFailureLogged = false;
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

  // Tester #552: a draft whose automatic confirm a person must take over says why (autoConfirm.ts). Without the service
  // the control config's defaults are unknown, and every unlimited draft would read as defaults-missing: no field then.
  const awaitingConfirm = <T extends { groupId: string; state?: string }>(groups: T[]) =>
    deps.service === undefined ? groups : withAwaitingConfirm(deps.store, deps.service.deps.defaults(), groups);
  // #552: the same defaults, for the needs-you rule's confirm-review row (controlOverview.ts); undefined without the service.
  const confirmDefaults = () => deps.service?.deps.defaults();

  const readDecoratedSummary = (since: number | null) => {
    // Tester #393(b): the needs-you flags are the overview pass's own result, not a second walk over the groups; the
    // request-scoped cache makes both readers decode each group's stored bodies once.
    const cache: GroupSourceCache = new Map();
    const summary = readControlSummary(deps.store, deps.epoch, since, false, cache);
    return { ...summary, groups: awaitingConfirm(withNeedsYouFromOverview(readControlOverview(deps.store, deps.epoch, since, cache, confirmDefaults()), summary.groups)) };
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

  app.get("/api/control/open-groups", asyncRoute((req, res) => {
    let since: number | null;
    try { since = sinceChangeSeq(req); }
    catch {
      sendControlError(res, 400, "query-invalid", "sinceChangeSeq must be a canonical decimal safe integer");
      return;
    }
    const view = readOnlySnapshot(deps.store, () => {
      const cache: GroupSourceCache = new Map();
      const { summary, groupIds, removedGroupIds } = readOpenGroupSummary(deps.store, deps.epoch, since, cache, deps.openMembershipRead);
      const overview = readControlOverview(deps.store, deps.epoch, null, cache, confirmDefaults(), { groupIds, changeSeq: summary.changeSeq });
      return { ...summary, schema: "orca-control-open-groups-v1", groups: awaitingConfirm(withNeedsYouFromOverview(overview, summary.groups)), removedGroupIds };
    });
    res.json(view);
  }));

  app.get("/api/control/group-history", (req, res) => {
    try {
      const query = parseHistoryQuery(req.query);
      res.json(readOnlySnapshot(deps.store, () => readGroupHistory(deps.store, deps.epoch, query)));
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
    res.json(readControlOverview(deps.store, deps.epoch, since, undefined, confirmDefaults()));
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
    const cache: GroupSourceCache = new Map();
    const summary = readControlSummary(deps.store, deps.epoch, null, true, cache);
    res.json({ ...summary, groups: awaitingConfirm(withNeedsYouFromOverview(readControlOverview(deps.store, deps.epoch, null, cache, confirmDefaults()), summary.groups)) });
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
    const summary = awaitingConfirm([readGroupSummary(deps.store, groupId, sampledAt)])[0]!, phaseEndUsage = phaseEndUsageOf(deps.store, groupId);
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
        ...(costOutliers === null ? {} : { costOutliers }), ...(unreadableRuns.length === 0 ? {} : { unreadableRuns }), ...(knownRed.length === 0 ? {} : { knownRedAtBase: knownRed }),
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
      const { panelHealthSchema, readQueueHealth, readStoreHealth } = await import("./panelHealth.js");
      const body = panelHealthSchema.parse({
        schema: "orca-panel-health-v1",
        process: deps.health!(),
        build: deps.buildInfo ?? null,
        store: readStoreHealth(deps.store, deps.store.stateDir),
        queues: readQueueHealth(deps.store),
      });
      res.json(body);
    } catch (error) { sendMappedControlError(res, error); }
  }));

  if (channel === "socket") app.get("/api/control/work-health", (_req, res) => {
    const view = readOnlySnapshot(deps.store, () => {
      const summary = readDecoratedSummary(null);
      let recovery;
      try { recovery = readControlRecovery(deps.store, deps.epoch); }
      catch { /* As with the legacy route's JSON non-200, only the recovery blocker count falls back to zero. */ }
      return workHealthSchema.parse({ schema: "orca-control-work-health-v1", ...workHealthFacts(summary, recovery ?? {}) });
    });
    res.json(view);
  });

  app.get("/api/control/recovery", (req, res) => {
    // Tester #372: `?all=1` lists the finished handoff rows too.
    res.json(readControlRecovery(deps.store, deps.epoch, { all: req.query.all === "1" }));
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
      const rows = fundingPreview(deps.store, groupId, deps.store.now());
      // Tester #479: the limit's arithmetic beside the rows (only-add; absent with no finite limit).
      const check = limitCheck(deps.store, groupId, rows);
      res.json({ schema: "orca-funding-preview-v1", groupId, rows, ...(check === null ? {} : { limitCheck: check }), ...(retry === null ? {} : { retry: retryFundingPreview(deps.store, groupId, retry.taskId, retry.tokens) }) });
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
const payloadFields = (payload: unknown): Record<string, unknown> =>
  typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
const scoped = (groupId: string) => ({ groupId, target: { kind: "group" as const, groupId } });
const fromParams: RouteTarget = (params) => scoped(idSchema.parse(params.groupId));
const spendScoped: RouteTarget = () => ({ groupId: "@spend", target: { kind: "spend" } });
const orchestrationScoped: RouteTarget = () => ({ groupId: "@orchestration", target: { kind: "orchestration" } });
// Flow engine spec §14.2: every flow verb's ledger key.
const flowsScoped: RouteTarget = () => ({ groupId: "@flows", target: { kind: "flows" } });
// Scheduled flows and groups plan B2: every library verb's ledger key.
const planLibraryScoped: RouteTarget = () => ({ groupId: "@plan-library", target: { kind: "plan-library" } });
// Scheduled flows and groups plan B2: a schedule's own ledger key `@schedule:<id>`, its revision the row's (0 while none).
const scheduleScoped: RouteTarget = (params) => {
  const scheduleId = idSchema.parse(params.scheduleId);
  return { groupId: `@schedule:${scheduleId}`, target: { kind: "schedule", scheduleId } };
};
const repositoryScoped: RouteTarget = (params) => {
  const repoId = idSchema.parse(params.repoId);
  return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } };
};
/** Debug task plan Task 11: the `@corrections` scope; a path naming a correction must name the payload's. */
const correctionsScoped: RouteTarget = (params, payload) => {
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
const debugOpenScoped: RouteTarget = (params, payload, store, commandId) => {
  const open = correctionDebugOpenPayloadSchema.parse(payload);
  if (String(params.correctionId) !== open.correctionId) throw new ControlError("control-non-json-payload", "correction-id-mismatch");
  const booked = debugGroupIds(store, open.correctionId).find((groupId) => store.db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?").get(groupId, commandId) !== undefined);
  return scoped(booked ?? debugGroupIdFor(store, open.correctionId, open.reopen === true));
};

/** Every command route and its verb; exported so the permission criterion can walk them against VERB_ACCESS (accounts spec §3.5). */
export function controlCommandRoutes(actorId: string): Array<{ path: string; verb: CommandVerbV1; target: RouteTarget }> {
  return [
    { path: "/api/control/groups/import-plan", verb: "import-plan", target: (_params, payload) => scoped(idSchema.parse(payloadFields(payload).groupId)) },
    { path: "/api/control/groups/:groupId/proposal/edit", verb: "proposal-edit", target: fromParams },
    { path: "/api/control/groups/:groupId/estimates", verb: "estimate", target: fromParams },
    { path: "/api/control/groups/:groupId/confirm", verb: "confirm", target: fromParams },
    { path: "/api/control/groups/:groupId/set-limit", verb: "set-limit", target: fromParams },
    { path: "/api/control/groups/:groupId/start", verb: "start", target: fromParams },
    { path: "/api/control/groups/:groupId/pause-dispatch", verb: "pause-dispatch", target: fromParams },
    { path: "/api/control/groups/:groupId/handoff-stop", verb: "handoff-stop", target: fromParams },
    { path: "/api/control/groups/:groupId/resume-dispatch", verb: "resume-dispatch", target: fromParams },
    { path: "/api/control/groups/:groupId/resume-from-handoff", verb: "resume-from-handoff", target: fromParams },
    {
      path: "/api/control/groups/:groupId/tasks/:taskId/continue",
      verb: "continue-task",
      target: (params) => {
        const groupId = idSchema.parse(params.groupId);
        return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
      },
    },
    {
      // Tester follow-up G spec §2.5: continue or stop a task waiting at its pause line.
      path: "/api/control/groups/:groupId/tasks/:taskId/usage-pause",
      verb: "usage-pause-decide",
      target: (params) => {
        const groupId = idSchema.parse(params.groupId);
        return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
      },
    },
    {
      path: "/api/control/recovery/retry",
      verb: "recovery-retry",
      target: (_params, payload, store) => {
        const retry = recoveryRetryPayloadSchema.parse(payload);
        if (retry.scope === "group") return scoped(retry.groupId);
        const row = store.db.prepare("SELECT group_id FROM runs WHERE id=?").get(retry.runId);
        if (!row) throw new ControlError("run-not-found");
        const groupId = idSchema.parse(String(row.group_id));
        return { groupId, target: { kind: "run", groupId, runId: retry.runId } };
      },
    },
    {
      path: "/api/control/repositories/:repoId/workspace-mode",
      verb: "set-workspace-mode",
      // The ledger key is the repository scope's, so the retained result is looked up under it.
      target: (params) => {
        const repoId = idSchema.parse(params.repoId);
        return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } };
      },
    },
    {
      path: "/api/control/repositories/:repoId/integration",
      verb: "set-integration-scheme",
      // Integration spec §3.4: the repository scope's ledger key, as for set-workspace-mode.
      target: (params) => {
        const repoId = idSchema.parse(params.repoId);
        return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } };
      },
    },
    // Checks spec 2026-10-22 §4.4: the project layer's check settings and schedules, run-now and resume; the
    // repository scope's ledger key, as for set-integration-scheme.
    { path: "/api/control/repositories/:repoId/checks/settings", verb: "set-check-settings", target: repositoryScoped },
    { path: "/api/control/repositories/:repoId/checks/scheduled", verb: "set-scheduled-check", target: repositoryScoped },
    { path: "/api/control/repositories/:repoId/checks/run", verb: "run-check-now", target: repositoryScoped },
    { path: "/api/control/repositories/:repoId/checks/resume", verb: "resume-check", target: repositoryScoped },
    // The global layer and its locks; ledger key `@orchestration`.
    { path: "/api/control/operator/checks/settings", verb: "set-check-settings", target: orchestrationScoped },
    { path: "/api/control/operator/checks/scheduled", verb: "set-scheduled-check", target: orchestrationScoped },
    { path: "/api/control/operator/checks/locks", verb: "set-check-locks", target: orchestrationScoped },
    // Flow engine spec §11.2: the flow settings of the project layer and of the global one, and the global locks.
    { path: "/api/control/repositories/:repoId/flows/settings", verb: "set-flow-settings", target: repositoryScoped },
    { path: "/api/control/operator/flows/settings", verb: "set-flow-settings", target: orchestrationScoped },
    { path: "/api/control/operator/flows/locks", verb: "set-flow-locks", target: orchestrationScoped },
    // Flow engine spec §14.2: the flow verbs, one `@flows` scope with revision 0 (flowCommands.ts); the run, step and record
    // are named in the payload.
    { path: "/api/control/flows", verb: "flow-start", target: flowsScoped },
    { path: "/api/control/flows/messages", verb: "flow-message", target: flowsScoped },
    { path: "/api/control/flows/plan", verb: "flow-plan", target: flowsScoped },
    { path: "/api/control/flows/rerun", verb: "flow-rerun", target: flowsScoped },
    { path: "/api/control/flows/answer", verb: "flow-answer", target: flowsScoped },
    { path: "/api/control/flows/effect", verb: "flow-effect", target: flowsScoped },
    { path: "/api/control/flows/pool", verb: "flow-pool", target: flowsScoped },
    // Gaps spec §5.5, §13: one step of the running re-run plan.
    { path: "/api/control/flows/plan-step", verb: "flow-plan-step", target: flowsScoped },
    // Scheduled flows and groups spec §11.1, §13.3: the library's writes, one `@plan-library` scope with revision 0.
    { path: "/api/control/plan-library/save", verb: "plan-library-save", target: planLibraryScoped },
    // The import route is PLAN_LIBRARY_IMPORT_ROUTE (its larger body parser); written out so the route table reads whole.
    { path: "/api/control/plan-library/import", verb: "plan-library-import", target: planLibraryScoped },
    { path: "/api/control/plan-library/archive", verb: "plan-library-archive", target: planLibraryScoped },
    // Scheduled flows and groups spec §6, §11.1, §13.3: a schedule's writes on its own `@schedule:<id>` scope (the id is
    // the client-named path, so a create and an edit share it), and the one that also saves a library version from a group.
    { path: "/api/control/schedules/:scheduleId", verb: "schedule-set", target: scheduleScoped },
    { path: "/api/control/schedules/:scheduleId/enable", verb: "schedule-enable", target: scheduleScoped },
    { path: "/api/control/schedules/:scheduleId/remove", verb: "schedule-remove", target: scheduleScoped },
    { path: "/api/control/schedules/:scheduleId/resume", verb: "schedule-resume", target: scheduleScoped },
    { path: "/api/control/groups/:groupId/schedule", verb: "schedule-from-group", target: fromParams },
    {
      path: "/api/control/repositories/:repoId/criteria-review",
      verb: "set-criteria-review",
      // Protect-acceptance-criteria spec §5: the repository scope's ledger key, as for set-integration-scheme.
      target: (params) => {
        const repoId = idSchema.parse(params.repoId);
        return { groupId: `@repository:${repoId}`, target: { kind: "repository", repoId } };
      },
    },
    // Integration spec §3.1: the group's copy of the scheme; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/integration", verb: "set-group-integration", target: fromParams },
    // Integration spec §6.5: a blocked or conflicted integration back to idle.
    { path: "/api/control/groups/:groupId/integration/retry", verb: "retry-integration", target: fromParams },
    // Delivery tail spec D6 (#333): an idle integration tried at the next round.
    { path: "/api/control/groups/:groupId/integration/now", verb: "integrate-now", target: fromParams },
    // Integration spec §7: an owner approves an agent's resolution of the group's integration conflict.
    { path: "/api/control/groups/:groupId/integration/resolve", verb: "resolve-integration-conflict", target: fromParams },
    // Tester follow-up E §5 (#241): a failed group acceptance, checked again on the same tip, or accepted by a person.
    { path: "/api/control/groups/:groupId/acceptance/recheck", verb: "recheck-acceptance", target: fromParams },
    { path: "/api/control/groups/:groupId/acceptance/waive", verb: "waive-acceptance", target: fromParams },
    { path: "/api/control/groups/:groupId/acceptance/test-changes", verb: "accept-test-changes", target: fromParams },
    // Pre-existing failures spec L2 (#341): the row's command and the answer are in the payload.
    { path: "/api/control/groups/:groupId/preexisting-failure", verb: "answer-preexisting-failure", target: fromParams },
    // Tester follow-up G spec §3.5: under review/, not requirement/ (the requirement rows are the clarification's).
    { path: "/api/control/groups/:groupId/review/accept", verb: "review-accept", target: fromParams },
    { path: "/api/control/groups/:groupId/review/rerun", verb: "review-rerun", target: fromParams },
    { path: "/api/control/groups/:groupId/review/fix", verb: "review-fix", target: fromParams },
    // Dir-requirements spec §9.2: the person's answer to a folder change that stopped a dir group's placement.
    { path: "/api/control/groups/:groupId/folder-change", verb: "resolve-folder-change", target: fromParams },
    // Multi-directory projects spec §9.7: the person's answer to a stopped multi landing.
    { path: "/api/control/groups/:groupId/multi-dir-landing", verb: "multi-dir-landing", target: fromParams },
    // Issue-fixes spec §6.3: archive and unarchive; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/archive", verb: "archive-group", target: fromParams },
    { path: "/api/control/groups/:groupId/unarchive", verb: "unarchive-group", target: fromParams },
    // Tester #355: close a done group and undo it.
    { path: "/api/control/groups/:groupId/close", verb: "close-group", target: fromParams },
    { path: "/api/control/groups/:groupId/unclose", verb: "unclose-group", target: fromParams },
    // Control run decisions plan Task 9: an owner approves a refused decision with an executable undo.how.
    { path: "/api/control/groups/:groupId/decisions/approve", verb: "approve-pending-decision", target: fromParams },
    { path: "/api/control/groups/:groupId/decisions/ratify", verb: "ratify-flagged-decision", target: fromParams },
    // Tester follow-up G §6.3 (#189).
    { path: "/api/control/groups/:groupId/allowances/allow", verb: "allow-request", target: fromParams },
    { path: "/api/control/groups/:groupId/allowances/revoke", verb: "revoke-allowance", target: fromParams },
    // Kanban spec §3.3, §9a.5: a person's edge; the group in the path is the dependent.
    { path: "/api/control/groups/:groupId/dependencies/add", verb: "add-group-dependency", target: fromParams },
    { path: "/api/control/groups/:groupId/dependencies/remove", verb: "remove-group-dependency", target: fromParams },
    // Control run decisions plan Task 10: an owner rejects a refused decision, recording a correction.
    { path: "/api/control/groups/:groupId/decisions/reject", verb: "reject-pending-decision", target: fromParams },
    // Debug task plan Task 6: a recorded correction opens its debug group; the ledger key is that group's.
    { path: "/api/control/corrections/:correctionId/debug-group", verb: "correction-debug-open", target: debugOpenScoped },
    // Debug task plan Task 11: an owner records, closes by hand, or withdraws a correction; the ledger key is `@corrections`.
    { path: "/api/control/corrections", verb: "correction-record", target: correctionsScoped },
    { path: "/api/control/corrections/:correctionId/close", verb: "correction-close", target: correctionsScoped },
    { path: "/api/control/corrections/:correctionId/withdraw", verb: "correction-withdraw", target: correctionsScoped },
    {
      path: "/api/control/operator/agent-preferences",
      verb: "set-agent-preferences",
      // W6-4: the ledger key is the operator scope's, so the retained result is looked up under it.
      target: () => ({ groupId: `@operator:${actorId}`, target: { kind: "operator", operatorId: actorId } }),
    },
    { path: "/api/control/operator/apply-agent-update", verb: "apply-agent-update",
      target: () => ({ groupId: `@operator:${actorId}`, target: { kind: "operator", operatorId: actorId } }) },
    // Accounts spec §6.1, D5: the spend scope's verbs; the ledger key is `@spend`, so the retained result is looked up under it.
    { path: "/api/control/operator/set-spend-cap", verb: "set-spend-cap", target: spendScoped },
    { path: "/api/control/operator/clear-spend-cap", verb: "clear-spend-cap", target: spendScoped },
    { path: "/api/control/operator/set-usage-calendar", verb: "set-usage-calendar", target: spendScoped },
    // Kanban spec 2026-10-20 §3.2: the running-group cap; ledger key `@orchestration`.
    { path: "/api/control/operator/set-orchestration-settings", verb: "set-orchestration-settings", target: orchestrationScoped },
    { path: "/api/control/groups/:groupId/proposal/agent", verb: "proposal-set-agent", target: fromParams },
    // N1 spec §11.1: the requirement commands; open names its group in the payload, as import-plan does.
    { path: "/api/control/requirements", verb: "requirement-open", target: (_params, payload) => scoped(idSchema.parse(payloadFields(payload).groupId)) },
    { path: "/api/control/groups/:groupId/requirement/answer", verb: "requirement-answer", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/consensus", verb: "requirement-consensus", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/feedback", verb: "requirement-draft-feedback", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/accept", verb: "requirement-draft-accept", target: fromParams },
    // Tester follow-up K: a person applies a draft's parallel-candidates or implied-path hint.
    { path: "/api/control/groups/:groupId/requirement/edit", verb: "requirement-draft-edit", target: fromParams },
    // Clarify caps spec 2026-10-21 §3.1, §3.3.
    { path: "/api/control/groups/:groupId/requirement/clarify-more", verb: "requirement-clarify-more", target: fromParams },
    // Tester #379: split the accepted requirement again as a new group; the old one is archived.
    { path: "/api/control/groups/:groupId/requirement/resplit", verb: "requirement-resplit", target: fromParams },
    // #542: a person amends one accepted criterion's text.
    { path: "/api/control/groups/:groupId/requirement/criteria/amend", verb: "requirement-amend-criterion", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/revise", verb: "requirement-revise", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/classify", verb: "requirement-classify", target: fromParams },
    { path: "/api/control/groups/:groupId/requirement/set-agent", verb: "requirement-set-agent", target: fromParams },
    // Labels and progress spec §8 R9: the one new route; the ledger key is the group's, as for continue-task.
    {
      path: "/api/control/groups/:groupId/tasks/:taskId/labels",
      verb: "set-task-labels",
      target: (params) => {
        const groupId = idSchema.parse(params.groupId);
        return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
      },
    },
    // Tester follow-up G Part 5: the ledger key is the group's, as for set-task-labels.
    {
      path: "/api/control/groups/:groupId/tasks/:taskId/live-notes",
      verb: "add-live-note",
      target: (params) => {
        const groupId = idSchema.parse(params.groupId);
        return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
      },
    },
    // Loop plans spec §5.2: the ledger key is the group's, as for set-task-labels.
    {
      path: "/api/control/groups/:groupId/tasks/:taskId/loop",
      verb: "set-task-loop",
      target: (params) => {
        const groupId = idSchema.parse(params.groupId);
        return { groupId, target: { kind: "task", groupId, taskId: idSchema.parse(params.taskId) } };
      },
    },
    // Issue fixes spec §4.2(2): the task is named in the payload; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/settle-unknown-usage", verb: "settle-unknown-usage", target: fromParams },
    {path:"/api/control/groups/:groupId/tasks/:taskId/verify-saved-result",verb:"verify-saved-result",target:(params)=>{const groupId=idSchema.parse(params.groupId);return {groupId,target:{kind:"task",groupId,taskId:idSchema.parse(params.taskId)}};}},
    { path: "/api/control/groups/:groupId/retry-task", verb: "retry-task", target: fromParams },
    // Terminal run closure #169: close a proved terminal failure's accounting, so the group can be archived.
    { path: "/api/control/groups/:groupId/close-run", verb: "close-run", target: fromParams },
    // Reviewed acceptance (spec 2026-11-11 §7): the task and run are named in the payload; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/accept-attempt", verb: "accept-attempt", target: fromParams },
    // Stuck-runs spec 2026-11-17 S2: the run is named in the payload; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/abandon-run", verb: "abandon-run", target: fromParams },
    // Tester follow-up G spec §1.4: the task and run are named in the payload; the ledger key is the group's.
    { path: "/api/control/groups/:groupId/reopen-task", verb: "reopen-task", target: fromParams },
    { path: "/api/control/groups/:groupId/accept-no-change", verb: "accept-no-change", target: fromParams },
  ];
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
        switch (command.verb) {
          case "import-plan": await service.importPlan(command); break;
          case "proposal-edit": service.editProposal(command); break;
          case "estimate": await service.createEstimate(command); break;
          case "confirm": await service.confirm(command); break;
          case "set-limit": service.setLimit(command); break;
          case "start": await service.start(command); break;
          case "pause-dispatch": await service.pauseDispatch(command); break;
          case "handoff-stop": await service.handoffStop(command); break;
          case "resume-dispatch": await service.resumeDispatch(command); break;
          case "resume-from-handoff": await service.resumeFromHandoff(command); break;
          case "continue-task": await service.continueTask(command); break;
          case "usage-pause-decide": service.usagePauseDecide(command); break;
          case "recovery-retry": await service.recoveryRetry(command); break;
          case "settle-unknown-usage": await service.settleUnknownUsage(command); break;
          case "verify-saved-result":await service.verifySavedResult(command);break;
          // Tester #368 (b): retryTaskOnAgent sends a retry naming neither agent nor model to retryTask itself.
          case "retry-task": await service.retryTaskOnAgent(command); break;
          case "close-run": service.closeRun(command); break;
          case "accept-attempt": await service.acceptAttempt(command); break;
          case "abandon-run": service.abandonRun(command); break;
          case "reopen-task": service.reopenTask(command); break;
          case "accept-no-change": await service.acceptNoChange(command); break;
          case "set-workspace-mode": await service.setWorkspaceMode(command); break;
          case "set-integration-scheme": await service.setIntegrationScheme(command); break;
          case "set-check-settings": service.setCheckSettings(command); break;
          case "set-scheduled-check": service.setScheduledCheck(command); break;
          case "set-check-locks": service.setCheckLocks(command); break;
          case "run-check-now": service.runCheckNow(command); break;
          case "resume-check": service.resumeCheck(command); break;
          case "set-flow-settings": service.setFlowSettings(command); break;
          case "set-flow-locks": service.setFlowLocks(command); break;
          case "flow-start": case "flow-message": case "flow-plan": case "flow-rerun": case "flow-answer": case "flow-effect": case "flow-pool": case "flow-plan-step":
            await service.flowCommand(command); break;
          case "plan-library-save": case "plan-library-import": case "plan-library-archive": service.planLibraryCommand(command); break;
          case "schedule-set": case "schedule-enable": case "schedule-remove": case "schedule-resume": case "schedule-from-group": service.scheduleCommand(command); break;
          case "set-criteria-review": service.setCriteriaReview(command); break;
          case "set-group-integration": await service.setGroupIntegration(command); break;
          case "retry-integration": await service.retryIntegration(command); break;
          case "integrate-now": await service.integrateNow(command); break;
          case "resolve-integration-conflict": await service.resolveIntegrationConflict(command); break;
          case "recheck-acceptance": service.recheckAcceptance(command); break;
          case "waive-acceptance": service.waiveAcceptance(command); break;
          case "accept-test-changes": await service.acceptTestChanges(command); break;
          case "answer-preexisting-failure": service.answerPreexistingFailure(command); break;
          case "review-accept": service.reviewAccept(command); break;
          case "review-rerun": service.reviewRerun(command); break;
          case "review-fix": service.reviewFix(command); break;
          case "resolve-folder-change": service.resolveFolderChange(command); break;
          case "multi-dir-landing": service.multiDirLanding(command); break;
          case "archive-group": service.archiveGroup(command); break;
          case "unarchive-group": service.unarchiveGroup(command); break;
          case "close-group": service.closeGroup(command); break;
          case "unclose-group": service.uncloseGroup(command); break;
          case "approve-pending-decision": await service.approvePendingDecision(command); break;
          case "ratify-flagged-decision": service.ratifyFlaggedDecision(command); break;
          case "allow-request": await service.allowRequest(command); break;
          case "revoke-allowance": service.revokeAllowance(command); break;
          case "add-group-dependency": service.addGroupDependency(command); break;
          case "remove-group-dependency": service.removeGroupDependency(command); break;
          case "reject-pending-decision": await service.rejectPendingDecision(command); break;
          case "correction-debug-open": await service.openCorrectionDebugGroup(command); break;
          case "correction-record": await service.recordCorrection(command); break;
          case "correction-close": await service.closeCorrection(command); break;
          case "correction-withdraw": await service.withdrawCorrection(command); break;
          case "set-agent-preferences": await service.setAgentPreferences(command); break;
          case "apply-agent-update": await service.applyAgentUpdate(command, { client, principal: principalLabel(principal) }); break;
          case "proposal-set-agent": await service.proposalSetAgent(command); break;
          case "set-task-labels": service.setTaskLabels(command); break;
          case "add-live-note": service.addLiveNote(command); break;
          case "set-task-loop": await service.setTaskLoop(command); break;
          case "requirement-open": await service.openRequirement(command); break;
          case "requirement-answer": service.answerRequirement(command); break;
          case "requirement-consensus": service.requirementConsensus(command); break;
          case "requirement-draft-feedback": service.requirementDraftFeedback(command); break;
          case "requirement-draft-accept": await service.acceptRequirementDraft(command); break;
          case "requirement-draft-edit": await service.editRequirementDraft(command); break;
          case "requirement-clarify-more": service.requirementClarifyMore(command); break;
          case "requirement-resplit": service.requirementResplit(command); break;
          case "requirement-amend-criterion": service.requirementAmendCriterion(command); break;
          case "requirement-revise": service.requirementRevise(command); break;
          case "requirement-classify": service.requirementClassify(command); break;
          case "requirement-set-agent": await service.requirementSetAgent(command); break;
          case "set-spend-cap": service.setSpendCap(command); break;
          case "set-orchestration-settings": service.setOrchestrationSettings(command); break;
          case "clear-spend-cap": service.clearSpendCap(command); break;
          case "set-usage-calendar": service.setUsageCalendar(command); break;
          default: throw new ControlError("route-not-found");
        }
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
