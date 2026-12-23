import { execFileSync } from "node:child_process";
import type { LastFailure, RunFailureCause } from "../../../src/control/driveRecord.js";
import type { PathPolicyMissV1 } from "../../../src/control/pathPolicyMisses.js";
import { schemeHash, type IntegrationScheme } from "../../../src/control/integrationScheme.js";
import type { ToolRulesReport } from "../../../src/control/toolRules.js";
import { writeFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createExecutionProfileRouter, resolveProfile } from "../../../src/control/profiles.js";
import { WebControlService } from "../../../src/control/webService.js";
import { deliverScheduledStart } from "../../../src/control/webDispatch.js";
import { controlWorkspaceRoots } from "../../../src/control/workspace.js";
import { createExecutionDriver, replenishStartWakes, type ExecutionDriver } from "../../../src/control/executionDriver.js";
import { type ExecutionDriverDeps } from "../../../src/control/driverCore.js";
import { groupExecutionPendingInStore } from "../../../src/control/executionPending.js";
import { fakeCcloopPort, type FakeBehaviour } from "./driverPort.js";
import { seedBaseRepo } from "./gitTemplate.js";
import type { AgentsView, ExecutionPort, StartEnvelope } from "../../../src/control/executionPort.js";
import type { SyncskillOptions } from "../../../src/skills/syncskill.js";
import { profileSnapshot, webFixture, type WebFixtureOptions, type WebFixtureTask } from "./web.js";
import type { MultiDirProjectOf } from "../../../src/control/multiGroup.js";

/** A `ccloop run` stand-in for reconciliation criteria (created in Task 6). */
export const FAKE_CCLOOP_RUN = resolve("tests/control/fixtures/fake-ccloop-run.mjs");

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();

export interface HarnessOptions {
  /** The group's delivery promise when confirmation freezes the plan. */
  integration?: IntegrationScheme;
  budgetMode?: "soft" | "strict";
  tokenPolicy?:WebFixtureOptions["tokenPolicy"];
  /** Tester follow-up G spec §11 (web.ts). */
  modelVersion?: WebFixtureOptions["modelVersion"];
  behaviour?: (workItemId: string) => FakeBehaviour;
  files?: (workItemId: string) => Record<string, string | null>;
  delayAccept?: () => Promise<void>;
  workTokens?: (workItemId: string) => number;
  /** Tester follow-up B T2 (#234): the work attempts a run reports (driverPort.ts; 1 unless said otherwise). */
  workAttempts?: (workItemId: string) => number;
  duringCollect?: () => Promise<void>;
  /**
   * Agent selection spec §6.6 (plan T11): the killGraceMs ccloop answers at confirmation, frozen onto every work item
   * and run. The driver's synthetic ccloop keeps answering its own default (0), so only the frozen value can matter.
   */
  killGraceMs?: number;
  /** Agent selection plan T12: the plan's group agent layers (spec §6.2), so a criterion can freeze a reconcile slot that differs from the worker slot. */
  planAgents?: WebFixtureOptions["planAgents"];
  /** Audit 2026-09-26 (seat B): confirmation freezes a distinct configHash per selection (web.ts `distinctConfigHash`). */
  distinctConfigHash?: boolean;
  /** Audit 2026-09-26 (seat B): the configHash the synthetic ccloop's `accept` answers, instead of echoing the claim's. */
  acceptedConfigHash?: (envelope: StartEnvelope) => string;
  /** Syncskill integration plan Task 6: the syncskill both confirm (the freeze) and the driver (A2's injection) are given. */
  syncskill?: SyncskillOptions;
  agentKinds?: AgentsView;
  /** Terminal-closure spec 2026-11-07: the synthetic ccloop's stop proof states the owner lease released and the worker sealed. */
  sealedOwnerProof?: boolean;
  /** Issue fixes spec §4.4: the stop reason the synthetic ccloop states with a run's terminal (driverPort.ts). */
  stopReason?: (workItemId: string) => string | null;
  /** Issue-fixes spec §5.2: the control store's clock (ms); absent, Date.now. */
  storeNow?: () => number;
  /** Failure-cause spec 2026-10-21 §3: the cause and last rejection the synthetic ccloop maps onto a terminal (driverPort.ts). */
  failure?: (workItemId: string) => { failureCause?: RunFailureCause; lastFailure?: LastFailure } | undefined;
  pathPolicyMisses?: (workItemId: string) => PathPolicyMissV1[] | undefined;
  /** Control run decisions: the `decisions` the synthetic ccloop reports with a terminal (driverPort.ts); absent or undefined = not reported. */
  decisions?: (workItemId: string) => unknown;
  /** Debug task plan Task 8: the `debug` the synthetic ccloop reports with a terminal (driverPort.ts); absent = not reported. */
  debug?: (workItemId: string) => unknown;
  /** ccloop per-contract tool rules spec §5: the tool-rule report the synthetic ccloop answers at collect (driverPort.ts). */
  toolRules?: (workItemId: string) => ToolRulesReport | undefined;
  /** Protect-acceptance-criteria spec §4.2: every contract's verification.requiredChecks (web.ts; ["true"] unless said otherwise). */
  requiredChecks?: string[];
  /** Checks spec 2026-10-22 §6.1: the terminal's budgetSnapshot the synthetic ccloop reports (driverPort.ts). */
  budgetSnapshot?: (workItemId: string) => { attemptsRemaining: number; timeRemainingMs: number; tokenBudgetRemaining: number | null } | undefined;
  /** Multi-directory projects spec §5.2: repositories beside the primary, by control repo id (built under the fixture root). */
  repositories?: (root: string) => Promise<Record<string, string>> | Record<string, string>;
  /** Multi-directory projects spec §4.3: the live registry, when a criterion needs it to disagree with the frozen list. */
  multiDirProjectOf?: MultiDirProjectOf;
  /** Issue #209: the agent catalog the driver's port answers (the router copies the port, so it is set before). */
  listModels?: ExecutionPort["listModels"];
  /** Tester follow-up G spec §2.1: ccloop's `live-ceiling` method as the driver's port answers it (set before the router copies the port). */
  setLiveCeiling?: ExecutionPort["setLiveCeiling"];
  /** Tester follow-up G spec §2.1: the live-ceiling stop the synthetic ccloop reports with a terminal (driverPort.ts). */
  liveCeilingStop?: (workItemId: string, envelope: StartEnvelope) => import("../../../src/control/executionPort.js").ExecutionReport["liveCeilingStop"];
  /** Tester follow-up I (seat L): the evidence a terminal candidate names missing (driverPort.ts). */
  candidateMissing?: (workItemId: string) => string[];
  candidateResult?: (workItemId: string) => "complete" | "partial";
  /** #478: ccloop's continuation of a resumable live-ceiling stop, carried in the terminal's packet (driverPort.ts). */
  ceilingContinuation?: Parameters<typeof fakeCcloopPort>[0]["ceilingContinuation"];
  /** Test-owned collect behavior must be installed before the router copies the port's methods. */
  wrapPort?: (port: ExecutionPort) => ExecutionPort;
  /** Change-sized runs P2: the synthetic ccloop advertises attemptRef "v1" and records keyed attempts (driverPort.ts). */
  attemptRef?: boolean;
  /** Memory in runs spec §3: the synthetic ccloop advertises features.memory "v1" and echoes the bundle. */
  memory?: boolean;
  /** Change-sized runs §5.7 (P2): what a keyed run writes into each extra directory (driverPort.ts `extraFiles`). */
  extraFiles?: (workItemId: string, key: string) => Record<string, string>;
  /** #644 round eight: edits the profile snapshot (declared capabilities; the synthetic ccloop answers the same view). */
  profile?: (snapshot: ReturnType<typeof profileSnapshot>) => void;
  /** #644 round eight: the context hand-off threshold confirmation freezes (absent: the fixture's own payload). */
  contextThreshold?: number | null;
  /** #644 round eight: runs on the Web fixture right before confirmation (e.g. `setObserved`, ccloop's answer it freezes). */
  beforeConfirm?: (h: Awaited<ReturnType<typeof webFixture>>) => void;
}

/**
 * A confirmed Web group whose repository is a real git repository on `main`, driven through a
 * synthetic ccloop. Task `x` writes `x` = "x\n" unless `files` says otherwise.
 */
export async function driverHarness(tasks: readonly WebFixtureTask[], options: HarnessOptions = {}) {
  const snapshot = profileSnapshot();
  options.profile?.(snapshot);
  const h = await webFixture(snapshot, tasks, { tokenPolicy:options.tokenPolicy, ...(options.modelVersion !== undefined ? { modelVersion: options.modelVersion } : {}), killGraceMs: options.killGraceMs, planAgents: options.planAgents, ...(options.integration ? { integration: options.integration } : {}), ...(options.requiredChecks ? { requiredChecks: options.requiredChecks } : {}), ...(options.distinctConfigHash ? { distinctConfigHash: true } : {}), ...(options.storeNow ? { storeNow: options.storeNow } : {}) });
  const repo = await realpath(join(h.root, "repo"));
  seedBaseRepo(repo, { "base.txt": "base\n" });
  const repositories: Record<string, string> = { repo, ...(options.repositories === undefined ? {} : await options.repositories(h.root)) };
  const service = new WebControlService({ ...h.deps, knownRepository: (repoId: string) => repoId in repositories,
    resolveRepository: (repoId: string) => { const path = repositories[repoId]; if (path === undefined) throw new Error(`unknown repository ${repoId}`); return path; },
    ...(options.syncskill ? { syncskill: options.syncskill } : {}) });
  options.beforeConfirm?.(h);
  const confirmed = await service.confirm(h.command("confirm", { ...(await h.confirmPayload()), budgetMode: options.budgetMode ?? "soft",
    ...(options.contextThreshold === undefined ? {} : { contextPolicy: { handoffAtContextTokens: options.contextThreshold } }),
    ...(options.integration && options.integration.delivery !== "keep" ? { integrationHash: schemeHash(options.integration) } : {}) }));
  if ("error" in confirmed) throw new Error(`confirm refused: ${JSON.stringify(confirmed.error)}`);
  const fake = fakeCcloopPort({
    capabilities: snapshot.profile.capabilities, behaviour: options.behaviour ?? (() => "succeed"),
    files: options.files ?? ((id) => ({ [id]: `${id}\n` })), delayAccept: options.delayAccept,
    workTokens: options.workTokens, ...(options.workAttempts ? { workAttempts: options.workAttempts } : {}), duringCollect: options.duringCollect,
    ...(options.acceptedConfigHash ? { acceptedConfigHash: options.acceptedConfigHash } : {}),
    ...(options.stopReason ? { stopReason: options.stopReason } : {}),
    ...(options.failure ? { failure: options.failure } : {}),
    ...(options.pathPolicyMisses ? { pathPolicyMisses: options.pathPolicyMisses } : {}),
    ...(options.decisions ? { decisions: options.decisions } : {}),
    ...(options.debug ? { debug: options.debug } : {}),
    ...(options.budgetSnapshot ? { budgetSnapshot: options.budgetSnapshot } : {}),
    ...(options.toolRules ? { toolRules: options.toolRules } : {}),
    ...(options.liveCeilingStop ? { liveCeilingStop: options.liveCeilingStop } : {}),
    ...(options.candidateMissing ? { candidateMissing: options.candidateMissing } : {}),
    ...(options.candidateResult ? { candidateResult: options.candidateResult } : {}),
    ...(options.ceilingContinuation ? { ceilingContinuation: options.ceilingContinuation } : {}),
    ...(options.sealedOwnerProof === true ? { sealedOwnerProof: true } : {}),
    ...(options.attemptRef === true ? { attemptRef: true } : {}),
    ...(options.memory === true ? { memory: true } : {}),
    ...(options.extraFiles === undefined ? {} : { extraFiles: options.extraFiles }),
  });
  fake.port.listAgents = options.agentKinds === undefined ? h.deps.port.listAgents : async () => options.agentKinds!;
  if (options.listModels !== undefined) fake.port.listModels = options.listModels;
  if (options.setLiveCeiling !== undefined) fake.port.setLiveCeiling = options.setLiveCeiling;
  const port = options.wrapPort?.(fake.port) ?? fake.port;
  const deps: ExecutionDriverDeps = {
    store: h.store, router: createExecutionProfileRouter([resolveProfile(snapshot, port)]), admissionGate: h.deps.admissionGate,
    roots: controlWorkspaceRoots(h.store.stateDir),
    // Without `repositories` the fixture collapses every id (a dir flow group's vault included) onto its one real
    // repository, as it always has; a test that registers extras gets strict resolution instead.
    resolveRepository: options.repositories === undefined
      ? () => repo
      : (repoId: string) => { const path = repositories[repoId]; if (path === undefined) throw new Error(`unknown repository ${repoId}`); return path; },
    ccloopBin: FAKE_CCLOOP_RUN, agentsTablePath: join(h.root, "reconcile-agents.json"),
    ...(options.syncskill ? { syncskill: options.syncskill } : {}),
    ...(options.multiDirProjectOf ? { multiDirProjectOf: options.multiDirProjectOf } : {}),
  };
  const dispatch = { store: h.store, profileRouter: h.deps.profileRouter, admissionGate: h.deps.admissionGate };
  /** Start guard spec (2026-10-15) §3.2: while the group's execution is pending a second start is refused, so a later
   * claim is armed as the driver arms it (replenishStartWakes), then delivered. Claims keep the first start's revision.
   * A dispatch wake already waiting (a resume, start or no-start) is delivered as the driver would, not armed again. */
  const claim = async (): Promise<string> => {
    if (groupExecutionPendingInStore(h.store, "g")) {
      const waiting = h.store.db.prepare("SELECT id FROM scheduler_wakes WHERE group_id='g' AND delivered=0 AND kind IN ('start','no-start','resume')").get() !== undefined;
      if (!waiting && replenishStartWakes({ store: h.store, admissionGate: h.deps.admissionGate }).length === 0) throw new Error("claim: the driver would arm no start wake");
    } else {
      const started = await service.start(h.command("start", {}));
      if ("error" in started) throw new Error(`start refused: ${JSON.stringify(started.error)}`);
    }
    const delivered = await deliverScheduledStart(dispatch, "g");
    if (delivered.kind !== "claimed") throw new Error(`claim refused: ${JSON.stringify(delivered)}`);
    return delivered.runId;
  };
  const body = (runId: string) => JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!.body));
  const until = async (driver: ExecutionDriver, predicate: () => boolean, rounds = 60): Promise<void> => {
    for (let i = 0; i < rounds && !predicate(); i += 1) await driver.round();
    if (!predicate()) throw new Error("the driver did not reach the expected state");
  };
  // Ruling (2026-11-11, tester follow-up E): 「这次批准改写所有必要的判据」 — every driver this harness hands out is stopped
  // before the fixture is disposed. A group whose tasks are all done now starts an off-round acceptance check (spec §5);
  // a test that never stopped its driver removed the state directory under that check (ENOTEMPTY). stop() is idempotent.
  const drivers: ExecutionDriver[] = [];
  const dispose = h.dispose.bind(h);
  // Tester follow-up G §6.2 (#269): a landing watch started by a driver the criterion created itself (and never stopped) is
  // waited for too, so its scratch worktree is gone before the state directory is removed.
  h.dispose = async () => { for (const driver of drivers) await driver.stop(); await (await import("../../../src/control/landingWatch.js")).landingWatchesSettled(); await dispose(); };
  const driver = (): ExecutionDriver => { const created = createExecutionDriver(deps); drivers.push(created); return created; };
  return { h, repo, repositories, service, fake, deps, dispatch, claim, body, until, driver };
}
