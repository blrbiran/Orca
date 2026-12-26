import { readArtifact } from "./archive.js";
import { saveRun } from "./budget.js";
import { peerExitText, peerFailure } from "./ccloopPort.js";
import { ControlError } from "./errors.js";
import { readGroup } from "./queries.js";
import { singleCallPurposeOf } from "./singleCall.js";
import type { AdmissionGate } from "./admissionGate.js";
import type { AgentSelection } from "./agentSelection.js";
import type { BaseCheckRun } from "./baseCheck.js";
import type { CheckFailure, PostMergeOutcome } from "./checkCommand.js";
import type { CriteriaBaseVerdict } from "./criteriaProtection.js";
import type { checkReproduction, ReproVerdict } from "./debugRepro.js";
import type { DriveRecord, DriveStep } from "./driveRecord.js";
import type { ExecutionPort, ExecutionReport } from "./executionPort.js";
import type { GroupAcceptanceCheck } from "./groupAcceptance.js";
import type { LandingWatchCheck } from "./landingWatch.js";
import type { MultiDirProjectOf } from "./multiGroup.js";
import type { MultiPlanEntry } from "./multiLandingRecord.js";
import type { ExecutionProfileRouter } from "./profiles.js";
import type { PendingEntry } from "./runLedger.js";
import type { ControlStore } from "./store.js";
import type { TaskResultCollector } from "./taskResultCollector.js";
import type { WorkingTreeCrashPoint } from "./workingTreeDelivery.js";
import type { WorkspaceRoots } from "./workspace.js";
import type { SyncskillOptions } from "../skills/syncskill.js";

/**
 * #644 round eight R8-2 (spine-remainder spec §3 R8-2): the execution driver's primitives, a leaf outside the driver's
 * import cycle. Moved byte for byte from executionDriver.ts and, for the types the driver's context and crash points
 * name, from integrationPass.ts, dirPlacement.ts, multiLanding.ts, acceptAttemptDriver.ts and driverLanding.ts. Each of
 * those modules re-exports what it gave up, so callers outside the cycle are unchanged.
 */

export type CrashPoint = "A2-after-workspace" | "B-after-accept" | "C-after-terminal" | "D-after-cas" | "E-after-acceptance"
  // Tester follow-up G Part 4: after a run's handoff was ingested (and its activity row written), before it lands or blocks.
  | "C-after-handoff"
  // #644 round eight (spec 2026-12-09 §4 finding 1): inside collect's context write, after the observation was accepted
  // and before the reading it came from is recorded -- a crash here rolls both back.
  | "C-after-context-observation"
  // Control run decisions plan Task 7: after an empty result's ledger-only commit swapped, before it is recorded.
  | "E-after-ledger-cas"
  // Reviewed acceptance (spec 2026-11-11 §7): an accepted attempt's landing swapped, before it is recorded.
  | "accept-after-cas"
  // Handoff delivery spec §9.2 R-H, §11 I5, §13.2 I-1.
  | "H-after-deliver" | "H-after-candidate" | "H-between-commit-and-settle" | "A2-after-bundle"
  // Change-sized runs spec 2026-11-19 §5.6 (P0, review I1): around the result copy's removal at step E and in a failed
  // run's cleanup, before the `cleanedUp` write that must stay last.
  | "E-before-result-copies" | "cleanup-failed-after-result-copies"
  // #644 S5 Task 10: the four windows the legacy round's recovery matrix proved, expressed on this driver so that
  // retirement of `scheduler/run.ts` does not remove the evidence. Each sits at the same boundary the legacy fixture
  // marked: after the archive, after the settle transaction, before publication, before the workspace is removed.
  | "E-after-archive" | "E-after-commit" | "E-before-publish" | "E-before-cleanup"
  // Integration spec §6.1: the integration pass's outward actions (integrationPass.ts).
  | IntegrationCrashPoint
  // Dir-requirements spec §8.5 (D7): the placement pass's journal, folder writes and swap (dirPlacement.ts).
  | DirPlacementCrashPoint
  // Multi-directory projects spec §9.6: the multi landing's journal, publish and record (multiLanding.ts).
  | MultiLandingCrashPoint;

/** Test-only fault injection (spec §7.2 R1): thrown from `crash`, it ends the driver as a process death would. */
export class DriverCrash extends Error {
  constructor(readonly point: CrashPoint) { super(`driver-crash:${point}`); this.name = "DriverCrash"; }
}

export interface ExecutionDriverDeps {
  taskResults?:TaskResultCollector;
  store: ControlStore;
  router: ExecutionProfileRouter;
  admissionGate?: AdmissionGate;
  roots: WorkspaceRoots;
  /** spec §3.1: the trusted path for a repoId, its witness re-validated on every call. */
  resolveRepository(repoId: string): string;
  /** spec §5.3(6): the binary and agents table a reconciliation `ccloop run` is spawned with (agent selection spec §4.9). */
  ccloopBin: string;
  agentsTablePath: string;
  /** Memory in runs spec 2026-11-20: ccmem's binary and env for the A2 bundle; absent = no memory configured. */
  memory?: { ccmemBin: string; env: NodeJS.ProcessEnv };
  /** Run-outcome writeback spec 2026-11-21 §3.2: drain the memory outbox from the pass. Off unless the panel enables it. */
  memoryOutcomes?: boolean;
  /** Tester #560 (spec 2026-12-02-control-db-row-reclaim-design.md §2.6): run the daily record prune's steps. Off unless the panel enables it. */
  recordPrune?: boolean;
  /**
   * #670 orphan GC Slice B (spec §5): the automatic reclaim of terminal orphan groups -- its registry, the gc serial chain
   * and the published ids. Set by a file-mode panel only; absent (a `--repo` panel, every test that does not opt in), the
   * round never reclaims. The setting (`orphanReclaim.ttlDays`, absent = 30 days, "off") is read at each tick.
   */
  orphanReclaim?: Pick<import("./orphanAuto.js").OrphanAutoDeps, "registry" | "serialize" | "pinned" | "repoResolver">;
  /** CLI v2 spec §15.3: the ORCA_PERSON_DIR of a reconciliation or resolution `ccloop run` (runTask's option), and of the debug and criteria checks (review I1). */
  dispatchedPersonDir?: string;
  /** N1 spec §6: the ast-grep binary the overview's structure part runs; null = unavailable. */
  astGrepBin?: string | null;
  kickPump?: () => void;
  crash?: (point: CrashPoint) => void;
  /** Test seam (spec §5.1): runs between a landing's merge and its compare-and-swap. */
  beforeCas?: () => Promise<void>;
  /** Handoff delivery spec §3: the clock a request's grace is judged by (tests move it). */
  now?: () => Date;
  /** Issue #192 test seam: the settle wall time at or above which stepE writes its timing line (default 5 s). */
  settleSlowMs?: number;
  /** Tester follow-up G §6.1 (#192) test seam: awaited on the settle lane right before a landed run's step E. */
  beforeSettle?: (runId: string) => Promise<void>;
  /** Tester follow-up G §6.2 (#269) test seam: handed to the landing watch's scratch worktree runner (groupAcceptance.ts). */
  beforeScratchRemoved?: (path: string) => Promise<void>;
  /**
   * Test seam only: overrides handoffGraceMsOf(run) (agent selection spec §6.6: the run's frozen killGraceMs + 60 s).
   * *** ERRATUM (ccloop consolidation step 1, 2026-10-01, Orca session be653b22, ruling R5) *** it overrides handoffGraceMsOf(run, window): max(killGraceMs, frozen recovery window + 5 s) + 60 s.
   */
  handoffGraceMs?: number;
  /**
   * Test seam only (test pruning, 2026-11-17): replaces just the fixed HANDOFF_EXTRA_GRACE_MS (60 s) inside
   * handoffGraceMsOf, so an end-to-end criterion still measures the run's frozen killGraceMs without waiting a minute.
   */
  handoffExtraGraceMs?: number;
  /** Syncskill integration spec §10.6: the syncskill A2 injects a run's skills with (ORCA_SYNCSKILL_BIN); absent = unconfigured. */
  syncskill?: SyncskillOptions;
  /** Test seam only (debug task plan Task 8): replaces checkReproduction, so a criterion can see it is never called. */
  checkReproduction?: typeof checkReproduction;
  /** Dir-requirements spec §6.1 (Rule 17): the panel's environment, where a dir group's vault is found ($ORCA_VAULT_DIR). */
  env?: NodeJS.ProcessEnv;
  /**
   * Multi-directory projects spec §6.3: the registry's members of a multi-dir project by control repo id, for the
   * composed overview's member names. A2 passes it through to the purpose's prepare deps.
   */
  multiDirProjectOf?: MultiDirProjectOf;
}

export interface DriverRun {
  runId: string; groupId: string; workItemId: string; taskId: string | null;
  generation: number; graphVersion: number; targetVersion: number;
  state: string; phase: string; configHash: string; agent: AgentSelection; executionId: string | null;
  highWater: number; providerAttemptOrdinal: number; continuationIntentId?: string | null;
  /** Tester round 3 spec §3: a loop run's observed usage floor, from collect. Shown, never booked. */
  usageLowerBound?: { tokens: number };
  /** Tester #349: the run's Codex sessions ccloop could not delete, from the latest collect that listed one. */
  sessionCleanup?: NonNullable<ExecutionReport["sessionCleanup"]>;
  executionProfile: { profileId: string; profileHash: string };
  drive?: DriveRecord;
  [key: string]: unknown;
}

/** Per-driver process state: reconciliation runs in flight (spec §5.3(6)), and whether the driver was stopped. */
export interface DriverContext {
  reconciling: Map<string, Promise<void>>; stopped: boolean;
  /** Begins a round of a started driver: work that ended off the round is taken on now, not at the next tick of the timer. */
  wake?: () => void;
  /** Debug task plan Task 8 (fix round 1, R1): reproduce-first checks in flight, by run; absent, a process-wide map is used. */
  debugChecks?: Map<string, DebugCheck>;
  /** Multi-directory projects spec §9.4: opt-in checks in flight, by group; a restart re-pre-checks (nothing was written). */
  multiPrechecks?: Map<string, MultiPrecheck>;
  /** Spec 2026-12-25-multi-remote-off-the-round-design.md: what a multi landing asked a remote, by group; a restart asks again. */
  multiRemoteAsks?: Map<string, RemoteAsk>;
  /** Ruling R2 (#241): post-merge checks in flight, by run; a restart merges and checks again (nothing was written). */
  postMergeChecks?: Map<string, PostMergeCheck>;
  /** Reviewed acceptance (spec 2026-11-11 §7): an accepted attempt's checks in flight, by run; a restart merges and checks again. */
  acceptChecks?: Map<string, AcceptCheck>;
  /** Tester follow-up E §5 (#241): group acceptance checks in flight, by group; a restart checks a tip with no record again. */
  acceptanceChecks?: Map<string, GroupAcceptanceCheck>;
  /** Tester follow-up G §6.2 (#269): landing watches in flight, by group; a restart watches the uncovered landings again. */
  landingWatches?: Map<string, LandingWatchCheck>;
  /** Pre-existing failures spec L3 (#341): base runs in flight, by (repository, base, command); a restart runs a pending one again. */
  baseChecks?: Map<string, BaseCheckRun>;
  /**
   * Tester #229/#230 (plan 2026-11-10 follow-up B, T1): transient step-E failures already retried, by run. In memory: a
   * restart grants at most TRANSIENT_E_RETRIES more, which is still bounded, and needs no drive-record field.
   */
  transientRetries?: Map<string, number>;
  /**
   * Tester follow-up G §6.1 (#192): runs whose step E is in flight on the settle lane, by run (a pass skips them), and the
   * lane itself -- one chain, so two settles never overlap. A death mid-settle leaves the run landed or settled-but-not-
   * cleaned, which the next driver visits again (D15).
   */
  settles?: Map<string, Promise<boolean>>;
  settleLane?: Promise<unknown>;
  /**
   * Spec 2026-12-24 (remote delivery off the round): the groups whose delivery to a remote is queued or running, and the
   * lane they run on, one after another. A round starts them and never waits for one.
   */
  remoteDeliveries?: Map<string, Promise<boolean>>;
  remoteLane?: Promise<unknown>;
}

/** One reproduce-first check running off the driver round: aborted by stop(), its outcome read by a later round. */
export interface DebugCheck { controller: AbortController; settled: { verdict: ReproVerdict | CriteriaBaseVerdict } | { error: unknown } | null }

export function describeError(error: unknown): string {
  // Spec 2026-10-15 ccloop error codes §4.4: a peer exit is stored cut -- `control-peer-exit:<exit>:<code>: <detail≤512>`.
  const peer = peerFailure(error);
  if (peer !== null) { const text = peerExitText(peer); return text === "" ? "control-peer-exit" : `control-peer-exit:${text}`; }
  if (error instanceof ControlError) return error.detail ? `${error.code}:${error.detail}` : error.code;
  return error instanceof Error && error.message.length > 0 ? error.message : String(error);
}

export function readDriverRun(store: ControlStore, runId: string): DriverRun {
  const row = store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId);
  if (!row) throw new ControlError("run-not-found");
  return JSON.parse(String(row.body)) as DriverRun;
}

export function saveDriverRun(store: ControlStore, run: DriverRun): void {
  saveRun(store, run as never);
}

export function admitted<T>(deps: Pick<ExecutionDriverDeps, "admissionGate">, action: () => T): T {
  const release = deps.admissionGate?.enter();
  try { return action(); } finally { release?.(); }
}

export async function admittedAsync<T>(deps: Pick<ExecutionDriverDeps, "admissionGate">, action: () => Promise<T>): Promise<T> {
  const release = deps.admissionGate?.enter();
  try { return await action(); } finally { release?.(); }
}

export const archiveAdmission = (deps: Pick<ExecutionDriverDeps, "admissionGate">) =>
  ({ admit: <T>(operation: () => Promise<T>): Promise<T> => admittedAsync(deps, operation) });

/** Every synchronous write the driver makes: admitted, then one transaction (spec §2.1). */
export function write<T>(deps: Pick<ExecutionDriverDeps, "store" | "admissionGate">, action: () => T): T {
  return admitted(deps, () => deps.store.transaction(action));
}

/** spec §2.2: a run that cannot move on its own is blocked alone, with the step and the reason. */
/** `runFields`: keys set on the run itself beside the block (a single call's lower bound, spec 2026-10-27 §9 R4). */
/**
 * Tester #439: every block writes one line to the panel log (most did not), so `grep <runId> panel.err.log` finds it;
 * `detail` follows the reason. `null`: the caller writes its own line (the driver's catch paths, with logError's detail).
 */
export function blockRun(deps: Pick<ExecutionDriverDeps, "store" | "admissionGate">, runId: string, step: DriveStep, reason: string, patch: Partial<DriveRecord> = {}, runFields: Record<string, unknown> = {}, detail?: string | null): void {
  write(deps, () => {
    const run = readDriverRun(deps.store, runId);
    if (run.drive === undefined) throw new ControlError("recovery-blocked", `drive-missing:${runId}`);
    Object.assign(run, runFields);
    run.state = "blocked";
    run.drive = { ...run.drive, ...patch, blockedAt: step, blockedReason: reason };
    saveDriverRun(deps.store, run);
  });
  if (detail !== null) process.stderr.write(`orca-driver: ${runId}: blocked at ${step}: ${reason}${detail === undefined ? "" : ` ${detail}`}\n`);
}

export function groupStopped(store: ControlStore, groupId: string): boolean {
  return readGroup(store, groupId).stopped || store.db.prepare("SELECT group_id FROM stop_intents WHERE group_id=?").get(groupId) !== undefined;
}

/** The frozen profile's port: the one the run was claimed against -- the estimator's for every single call (F2 of the estimate plan). */
export function portFor(deps: Pick<ExecutionDriverDeps, "router">, run: DriverRun): ExecutionPort {
  return deps.router.resolve(singleCallPurposeOf(run) !== null ? "budget-estimate" : "task", run.executionProfile.profileId, run.executionProfile.profileHash).port;
}

export async function savedReport(store: ControlStore, runId: string): Promise<ExecutionReport> {
  const row = store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='report'").get(`report:${runId}`);
  if (!row) throw new ControlError("control-terminal-pending");
  return JSON.parse((await readArtifact(store, JSON.parse(String(row.body)).source)).toString()) as ExecutionReport;
}

export type IntegrationCrashPoint = "after-pending" | "after-publish" | "after-pr-create" | "after-pr-ready" | WorkingTreeCrashPoint;

/**
 * Test-only fault injection and test hooks (plan, builder's decision "crash hooks"; the pattern of IntegrationCrashPoint):
 * a throw ends the pass as a process death would (no record is written after it); a hook that returns lets the pass go on
 * (the lossless criteria write into the folder there). `path` is the landing path being written.
 */
export type DirPlacementCrashPoint =
  /** §8.5 step 6: after classification, before any stop or write. */
  | "after-classify"
  /** §8.5 step 7: after the `pending` ref and the journal, before any folder write. */
  | "after-journal"
  /** After one `at-from` path is written. */
  | "after-path"
  /** §8.4: inside a write, the temporary created and half-filled. */
  | "tmp-half-written"
  /** §8.4: after classification, before `rename(p, a)`. */
  | "before-aside"
  /** §8.4: after `rename(p, a)`, before the comparison. */
  | "after-aside"
  /** §8.4: after the comparison found `from`, before `link(t, p)`. */
  | "before-link"
  /** §8.4: after `link(t, p)`, before `unlink(a)`. */
  | "after-link"
  /** §8.5 step 8: after the `placed` CAS, before the body update. */
  | "after-placed-cas"
  /** §9.2 step 4: after the `T′` CAS of a take-folder, before the `placed` CAS. */
  | "after-tip-cas"
  /** §9.2 step 5: after the `placed` CAS of a take-folder, before the body update. */
  | "after-take-placed-cas";

export type MultiLandingCrashPoint = "multi-land-after-journal" | `multi-land-after-publish:${string}` | `multi-land-after-record:${string}`;

export interface CheckSpec { key: string; repo: string; repoId: string; target: string; commands: string[]; rev: string }
export interface Prechecked { plan: MultiPlanEntry[]; carried: Record<string, string>; checks: CheckSpec[] }
export type PrecheckResult = { kind: "ready"; prechecked: Prechecked } | { kind: "blocked"; state: "blocked" | "folder-changed" | "folder-unwritable"; reason: string; failedKey: string | null; detail: string | null }
  | { kind: "again"; reason: string; failedKey: string; detail: string | null } | { kind: "aborted" };

/** One pre-check's settled outcome, kept in memory: a restart re-pre-checks from scratch (nothing was written). */
export interface MultiPrecheck {
  settled: null | { kind: "ready"; prechecked: Prechecked } | { kind: "blocked"; result: Extract<PrecheckResult, { kind: "blocked" }> } | { kind: "error"; error: unknown };
}

/** One question to a remote, asked on the remote lane; the round that finds it settled takes the answer. */
export interface RemoteAsk { name: string; settled: { value: unknown } | { error: unknown } | null }

export interface AcceptCheck {
  controller: AbortController; groupId: string; old: string; next: string; attemptSha: string; pending: PendingEntry[];
  settled: { outcomes: CheckFailure[]; failure: CheckFailure | null } | { error: unknown } | null;
}

export interface PostMergeCheck { controller: AbortController; groupId: string; old: string; next: string; settled: { outcome: PostMergeOutcome } | { error: unknown } | null }
