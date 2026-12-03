import { sweepWorkingTreeStaging } from "../control/workingTreeDelivery.js";
import { createArtifactsSizer } from "../control/artifactsSizeCache.js";
import type { PanelCorrections } from "../control/correctionCommands.js";
import { advanceFlowRuns, recordRunError, startFlowRun } from "../flow/kernel.js";
import { getFlowRun, listRunsWithOpenWork } from "../flow/store.js";
import { registeredDirProject } from "../flow/flowCommands.js";
import type { SchedulePassDeps } from "../control/schedules/pass.js";
import { createPanelFlow, type PanelFlow } from "./flowAssembly.js";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createAdmissionGate, type AdmissionGate } from "../control/admissionGate.js";
import { ControlError, type KnownControlErrorCode } from "../control/errors.js";
import { createCcloopExecutionPort } from "../control/ccloopPort.js";
import { createUnconfiguredControlPort } from "../control/unconfiguredPort.js";
import type { ExecutionPort } from "../control/executionPort.js";
import { deliverSchedulerWakes } from "../control/dispatch.js";
import { recoverControl } from "../control/recovery.js";
import { archiveAdmission, createExecutionDriver, settleSlowMsFromEnv, type CrashPoint, type ExecutionDriver } from "../control/executionDriver.js";
import { publishPending } from "../control/projection.js";
import { controlWorkspaceRoots } from "../control/workspace.js";
import { createWebWakeHandlers } from "../control/webDispatch.js";
import { resolveAstGrepBin } from "../control/requirementOverview.js";
import { createExecutionProfileRouter, resolveProfile, type ExecutionProfileRouter, type FrozenProfile } from "../control/profiles.js";
import { carryProfileBindings } from "../control/profileCarryOver.js";
import { openControlStore, type ControlStore } from "../control/store.js";
import { recordSoftLoopSince } from "../control/softLoopSince.js";
import { stagingSweepLine } from "../control/stagingSweep.js";
import { WebControlService, type WebCommandResult } from "../control/webService.js";
import { firedGroupId } from "../control/schedules/model.js";
import type { ImportCommand, ImportOrigin } from "../control/planImport.js";
import { ORCHESTRATION_ACTOR } from "../control/orchestration.js";
import { syncskillOptionsFromEnv } from "../skills/syncskill.js";
import { executionProfileSnapshotSchema } from "../control/webProtocol.js";
import { createTrustedControlConfig, type TrustedControlConfig } from "./controlConfig.js";
import { applyPanelShutdown, withAdmission } from "./controlLifecycle.js";
import { controlRepoKey } from "./controlOptions.js";
import { createMultiDirProjects, type MultiDirProjects } from "../control/multiGroup.js";
import { readCorrectionList } from "../control/correctionState.js";
import { createCorrectionExporter } from "../memory/correctionExport.js";
import type { ControlOptions } from "./server.js";
import type { MultiDirMember } from "./projectsFile.js";
import { DISPATCHED_PERSON_DIRNAME } from "../control/commandClient.js";
import { vaultPathOfRepoId } from "../flow/groups.js";

/**
 * Assembly plan Task 5. Everything above `server.ts` stays as it was; this turns parsed options into
 * the four objects the control plane needs and hands back something the process can close.
 *
 * The shape of every refusal here follows rulings R5 and R7: a panel that cannot *do* the work still
 * boots and still serves the reads, because the reads are what a person needs after a crash. What it
 * cannot do, it refuses by name.
 */

/** spec §4: the store's siblings live under the relocated root, so one variable moves all of them. */
const ARCHIVE = "archive";
const EXPORT = "export";
const EVIDENCE = "evidence";

/** Not an operator choice: how long a shutdown waits, not what it means. */
const SHUTDOWN_GRACE_MS = 30_000;
/** A ccloop subprocess call that has not answered in this long is not going to. */
const PORT_TIMEOUT_MS = 60_000;

/**
 * Ruling R5's shape, applied one level further out. A control store is a single-writer resource:
 * the second `orca panel` on the same repository cannot have it, and must not, because two writers
 * against one ledger is the corruption the lock exists to prevent.
 *
 * But refusing to *boot* the second panel would be wrong for the same reason refusing to boot
 * without a port is wrong -- the panel is mostly a read-only decision viewer, and taking that away
 * from the second person on a machine buys nothing. So the second panel boots without the plane and
 * says why on stderr.
 *
 * ⚠️ This is a decision, not a ruling: reversible, and recorded here because it changes what
 * `orca panel` does when run twice. Before this slice a second panel simply worked, because there
 * was no store to contend for.
 */
const CONTENDED = new Set(["control-writer-active", "control-recovery-busy", "control-owner-changed"]);

/**
 * ⚠️ A pre-existing race in `src/control/store.ts`, reachable only now that panels contend for a
 * store. The owner file is created with `openSync(..., "wx")` and written immediately afterwards, so
 * a second process that reads it in between sees zero bytes and `JSON.parse` throws a plain
 * `SyntaxError`, not a `ControlError`.
 *
 * It is handled here rather than fixed there (CLAUDE.md Rule 3: this slice does not rewrite the
 * store's locking), and it is reported rather than swallowed, because the same symptom after a crash
 * means a genuinely unreadable lock and not a busy one. Either way this panel must not take the
 * store, so it boots without the plane and says which file it could not read.
 */
function unreadableOwner(error: unknown): boolean {
  return error instanceof SyntaxError && /JSON/i.test(error.message);
}

export interface ControlRuntime {
  store: ControlStore;
  config: TrustedControlConfig;
  service: WebControlService;
  router: ExecutionProfileRouter;
  admissionGate: AdmissionGate;
  port: ExecutionPort;
  epoch: string;
  /** Execution driver spec §2.1: present only when an execution port is configured. */
  driver: ExecutionDriver | null;
  /** Flow engine spec §8.2: the flow kernel's production ports; present only with a driver (nothing else runs a flow). */
  flow: PanelFlow | null;
  /**
   * Multi-directory projects spec §4.3: the members of a multi-dir project by control repo id, or null. Filled from the
   * registry's map (`server.ts` hands it in and wires the hooks); it never resolves a repo id accepted as a path.
   */
  multiDirProjectOf(repoId: string): { dirs: MultiDirMember[] } | null;
  /** spec §6: runs to completion before the server accepts anything. */
  recover(): Promise<void>;
  /** One delivery pass. Re-entrant calls while one is in flight are no-ops, not queued. */
  pump(): Promise<void>;
  /**
   * spec §6: close the gate, write exactly one shutdown identity for this epoch, stop the timer.
   * Answers whether this call was the one that ran it, so a second signal is observably a no-op
   * rather than a second ledger identity discovered as a conflict.
   */
  shutdown(): Promise<boolean>;
  /**
   * Owned by the process, not by a request. Answers whether it armed the timer: idempotence that
   * cannot be observed is idempotence that cannot be judged, and a second timer would double every
   * delivery pass for the life of the process.
   */
  startPump(intervalMs: number): boolean;
  /** Releases the store; resolves once nothing this runtime started off the pump still writes (the state directory, the corrections directory). */
  close(): Promise<void>;
}

export interface ControlAssemblyInput {
  control: ControlOptions;
  repos: ReadonlyArray<{ projectKey: string; path: string; kind?: "dir" }>;
  epoch: string;
  env: NodeJS.ProcessEnv;
  /**
   * Multi-directory projects spec §4.3: the registry's multi map by control repo id. Absent, every answer is null (the
   * panel's own `server.ts` creates one and fills it through the registry's control hooks).
   */
  multiDirProjects?: MultiDirProjects;
  /** Issue 92: why the boot left ORCA_CCLOOP_BIN unset (the installed ccloop could not be used); served in the config read. */
  executionPortReason?: string;
  /** Test-only fault injection for the execution driver (spec §7.2 R1). Never set by the CLI. */
  driverCrash?: (point: CrashPoint) => void;
  /** Test-only (test pruning, 2026-11-17): the driver's handoffExtraGraceMs seam. Never set by the CLI. */
  handoffExtraGraceMs?: number;
  /**
   * Test-only (agent selection spec §9 criterion 8, plan T16): wraps the chosen port, before any profile or service
   * is built on it, so a criterion can record which selection each gate asked ccloop about. Never set by the CLI.
   */
  wrapPort?: (port: ExecutionPort) => ExecutionPort;
  /**
   * Control run decisions plan Task 10: the panel's corrections store and resolved identity, the very values
   * `/api/corrections` records with (cross-plan resolution 1). Absent, reject-pending-decision is refused by name.
   */
  corrections?: { dir: string; by: string; panel?: PanelCorrections };
  /** Corrections-to-ccmem spec 2026-10-21 As-built: present when ccmem is configured (and the person did not opt out). */
  ccmemCorrections?: { ccmemBin: string; env: NodeJS.ProcessEnv };
  /** Memory in runs spec 2026-11-20 §4.1: ccmem's binary and env for the A2 bundle; absent = the run carries no memory. */
  memory?: { ccmemBin: string; env: NodeJS.ProcessEnv };
  /** Run-outcome writeback spec 2026-11-21 §3.2: drain the memory outbox from the driver's pass. */
  memoryOutcomes?: boolean;
}

/**
 * The execution port, chosen once. There is deliberately no third branch: a missing binary selects
 * the refusing port, never `legacyExecutionPort`, which has no ledger authority and no handoff
 * protocol. "Quietly ran the work somewhere else" is worse than "refused by name".
 */
function choosePort(control: ControlOptions, env: NodeJS.ProcessEnv, dispatchedPersonDir: () => string | undefined): ExecutionPort {
  if (control.executionPort === "unconfigured") return createUnconfiguredControlPort();
  return createCcloopExecutionPort({
    binary: env.ORCA_CCLOOP_BIN!,
    agentsTablePath: env.ORCA_AGENTS_TABLE!,
    timeoutMs: PORT_TIMEOUT_MS,
    dispatchedPersonDir,
  });
}

/**
 * Execution profile snapshots come from files the operator names, never from anything derived here.
 * A snapshot pins content hashes of an adapter config, a model policy and proof documents; inventing
 * any of those would make a frozen identity that nothing was actually frozen against.
 *
 * ⚠️ Zero profiles is a state, not an error, for the same reason no port and no estimator are:
 * a panel with no profile serves every read and can start nothing. It is reported, not fatal.
 */
function loadProfiles(paths: ReadonlyArray<string>, port: ExecutionPort): FrozenProfile[] {
  return paths.map((path) => {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(path, "utf8")); }
    catch { throw new ControlError("control-profile-invalid", `unreadable:${path}`); }
    const parsed = executionProfileSnapshotSchema.safeParse(raw);
    if (!parsed.success) throw new ControlError("control-profile-invalid", `file:${path}`);
    return resolveProfile(parsed.data, port);
  });
}

export async function assembleControlRuntime(input: ControlAssemblyInput): Promise<ControlRuntime | null> {
  const { control, repos, env, epoch } = input;
  if (!control.enabled || control.stateDir === null) throw new ControlError("control-trusted-config-invalid", "assembly-called-while-disabled");
  const multi = input.multiDirProjects ?? createMultiDirProjects();

  // CLI v2 spec §15.3-§15.4: known once the store has canonicalised its directory, below; no run is dispatched before.
  let dispatchedPersonDir: string | undefined;
  const chosen = choosePort(control, env, () => dispatchedPersonDir);
  const port = input.wrapPort ? input.wrapPort(chosen) : chosen;
  const profiles = loadProfiles(control.profilePaths, port);

  // Created with explicit modes rather than inherited from the umask, and only underneath the
  // relocated root, so a criterion that sets ORCA_CONTROL_DIR cannot reach a person's real ~/.orca.
  // An existing directory keeps whatever mode it has: it is someone's, and its mode is their decision.
  const stateDir = control.stateDir;
  let store: ControlStore;
  try { store = await openControlStore({ stateDir, recovery: true }); }
  catch (error) {
    if (error instanceof ControlError && CONTENDED.has(error.code)) return null;
    if (unreadableOwner(error)) {
      process.stderr.write(`orca-panel: ${join(stateDir, "service-lock", "owner.json")} could not be read; this panel serves reviews and decisions only\n`);
      return null;
    }
    throw error;
  }
  // Tester #364 (b): once, what opening the store swept from staging (an interrupted archive's leftovers).
  const swept = store.stagingSweep === undefined ? null : stagingSweepLine(join(store.stateDir, "staging"), store.stagingSweep);
  if (swept !== null) process.stderr.write(swept);
  // Spec 2026-11-06 soft-mode loop run settlement §3.6 (Q1): the first start of this version marks the cutoff, once.
  recordSoftLoopSince(store, Date.now());
  // #381 (session 3ba26002, human ruling 6): bindings frozen before the binding hash keep resolving through an alias of
  // each loaded file's legacy hash, recorded after one backup of the database; a changed secret is said here, once.
  const carried = carryProfileBindings(store, profiles);
  for (const note of carried.notes) process.stderr.write(`${note}\n`);
  const router = createExecutionProfileRouter(profiles, { aliases: carried.aliases });
  // The store canonicalises its own directory; its siblings are built from that rather than from
  // the spelling we were given, because /tmp is a symlink on this platform and the trusted config
  // refuses a path with a symlink in it.
  const root = store.stateDir;
  for (const child of [ARCHIVE, EXPORT, EVIDENCE]) mkdirSync(join(root, child), { recursive: true, mode: 0o700 });
  // CLI v2 spec §15.3: the ORCA_PERSON_DIR of every run Orca dispatches -- empty, so a dispatched CLI finds no token.
  // Created 0700; an existing one keeps its mode (Rule 17). Registered in the accounts spec's Correction (plan Task 10).
  dispatchedPersonDir = join(root, DISPATCHED_PERSON_DIRNAME);
  mkdirSync(dispatchedPersonDir, { recursive: true, mode: 0o700 });

  // Issue #201: paths the trusted config cannot hold because the folder is gone. Named on stderr and
  // in the projects view; the rest of the panel runs.
  const unavailable: string[] = [];
  const config = createTrustedControlConfig({
    epoch,
    stateDir: store.stateDir,
    executablePath: process.execPath,
    agentsTablePath: control.executionPort === "configured" ? env.ORCA_AGENTS_TABLE! : null,
    executionPort: control.executionPort,
    ...(input.executionPortReason === undefined ? {} : { executionPortReason: input.executionPortReason }),
    archiveRoot: join(root, ARCHIVE),
    exportRoot: join(root, EXPORT),
    evidenceRoot: join(root, EVIDENCE),
    shutdownGraceMs: SHUTDOWN_GRACE_MS,
    // Resolved, for the same reason as the roots above: the trusted config refuses a path that
    // traverses a symlink, and an operator typing a path through /tmp has not done anything wrong.
    // Issue #201: one registered folder that moved must not keep the whole panel from starting. The
    // entry is left out of the trusted config (so it is never an executable target) and named, not
    // silently dropped; the registry keeps listing it so a person can see and fix it.
    repositories: repos.flatMap((repo) => {
      try { return [{ repoId: controlRepoKey(repo.projectKey), displayName: repo.projectKey, path: realpathSync(repo.path) }]; }
      catch { unavailable.push(`repository ${repo.projectKey}: ${repo.path}`); return []; }
    }),
    plans: control.plans.flatMap((plan) => {
      try { return [{ planId: plan.planId, repoId: plan.repoId, displayName: plan.planId, path: realpathSync(plan.path) }]; }
      catch { unavailable.push(`plan ${plan.planId}: ${plan.path}`); return []; }
    }),
    defaultEstimatorProfileId: control.estimatorProfileId,
    defaultEstimateMode: control.estimateMode,
  }, router);
  // Issue #201: said once, at the boundary where the entries were left out; a person reading panel.err.log
  // learns which folder to restore, and every other project keeps working.
  for (const entry of unavailable) process.stderr.write(`orca-control: not mounted, path is gone: ${entry}\n`);

  const estimator = control.estimatorProfileId === null
    ? null
    : router.list().find((profile) => profile.snapshot.profile.profileId === control.estimatorProfileId) ?? null;

  // Flow engine spec §5.2: a `dir` flow group's repository id names its run's vault ($ORCA_VAULT_DIR, Rule 17); every
  // other id is a trusted repository of the config, as before.
  // Multi-directory projects spec §4.3: a multi id has no single path, so it is refused by name before either lookup --
  // never resolved to a member, which would act on one directory silently.
  const resolveRepository = (repoId: string): string => {
    if (multi.has(repoId)) throw new ControlError("multi-dir-no-single-path", repoId);
    return vaultPathOfRepoId(env, repoId) ?? config.resolveRepository(repoId);
  };

  const admissionGate = createAdmissionGate();
  // Multi-directory projects spec §6.3: the composed overview's member names come from the registry's members.
  const multiDirProjectOf = (repoId: string) => {
    const found = multi.of(repoId);
    return found === null ? null : { dirs: found.dirs };
  };
  // Review finding I4: a flow starts only on a registered `dir` project's folder; its settings key is the project's.
  const flowProjects = () => repos.filter((repo) => repo.kind === "dir").map((repo) => ({ repoId: controlRepoKey(repo.projectKey), path: repo.path }));
  const service = new WebControlService({
    store,
    // Agent selection W6-19: confirm resolves selections through the very port the profiles probe.
    port,
    // Syncskill integration spec §10.5: confirm looks up each declared skills profile (ORCA_SYNCSKILL_BIN, unset = none).
    syncskill: syncskillOptionsFromEnv(env),
    admissionGate,
    profileRouter: router,
    trustedConfig: config,
    // Flow engine spec §14.2: the flow verbs act through the kernel's production ports, made below with the driver.
    flowDeps: () => flow?.deps ?? null,
    // Task setup and check retry spec §4.7 (I1): the ladder pass has the driver collect a held run's results again.
    scheduleTaskResults: (runId: string) => driver?.scheduleTaskResults(runId),
    // Review finding I4: a flow starts only on a registered `dir` project's folder; its settings key is the project's.
    flowProjects,
    // Dir-requirements spec §5.1: the same `dir` entries, by repo id -- a requirement on one is a dir group (its folder frozen
    // at open), import-plan and the debug opens on one are refused, and a dispatched run may not open a requirement on one.
    dirProjectOf: (repoId: string) => {
      const found = repos.find((repo) => repo.kind === "dir" && controlRepoKey(repo.projectKey) === repoId);
      return found === undefined ? null : { path: found.path };
    },
    // Execution driver spec §2.1: a workspace mode means something only to a driver, so an unconfigured
    // panel knows no repository here and refuses set-workspace-mode as it did before this slice.
    // Multi-directory projects spec §4.3: a multi id is known (a requirement may open on it), though it has no path.
    knownRepository: control.executionPort === "configured"
      ? (repoId: string) => config.hasRepository(repoId) || multi.has(repoId)
      : undefined,
    // Integration spec §3.3: the path the integration setters' git checks run in (only a known repository is checked).
    resolveRepository: (repoId: string) => resolveRepository(repoId),
    // Multi-directory projects spec §4.3: the settings setters refuse a multi id by name, inside their transaction.
    multiDirRepoId: (repoId: string) => multi.has(repoId),
    // §5.2: requirement-open freezes the members of a multi-dir project (the registry's list, copied).
    multiDirProjectOf,
    // Debug task plan Task 6: correction-debug-open finds the repository a correction's projectKey names among these.
    listRepositories: () => config.listRepositories(),
    // A correction recorded on the panel names the panel's project key; its repository's repoId is that key's.
    repoIdOfProjectKey: controlRepoKey,
    // Ruling R7: the commands that need an estimate refuse by name. Nothing is substituted, and in
    // particular no mode is guessed -- a guessed mode is how a soft adapter comes to be driven as
    // a strict one, which is the whole reason these are operator arguments.
    ...(input.corrections === undefined ? {} : { correctionsDir: input.corrections.dir, correctionsBy: input.corrections.by }),
    // Debug task plan Task 11: the panel's key, clock, closed rule and review marks, for correction-record/-withdraw.
    ...(input.corrections?.panel === undefined ? {} : { panelCorrections: input.corrections.panel }),
    defaults: () => {
      if (estimator === null || control.estimateMode === null) return null;
      return { estimatorProfileId: estimator.snapshot.profile.profileId, estimatorProfileHash: estimator.profileHash, estimateMode: control.estimateMode };
    },
  });

  const wakeHandlers = createWebWakeHandlers({ store, profileRouter: router, admissionGate, service });

  // Corrections-to-ccmem As-built: closed corrections go to ccmem off the pump's path -- started, never awaited, at most one
  // pass per PASS_INTERVAL_MS -- so a slow or missing ccmem never holds the control plane.
  const correctionsDir = input.corrections?.dir;
  const correctionExporter = input.ccmemCorrections === undefined || correctionsDir === undefined ? null : createCorrectionExporter({
    ccmemBin: input.ccmemCorrections.ccmemBin, env: input.ccmemCorrections.env, correctionsDir,
    listCorrections: (options) => readCorrectionList({ store, correctionsDir, listRepositories: () => config.listRepositories(), repoIdOfProjectKey: controlRepoKey }, options),
    repositoryPath: (repoId) => config.listRepositories().find((repository) => repository.repoId === repoId)?.path ?? null,
    log: (line) => process.stderr.write(line),
  });

  // spec §6. One pass at a time, and a re-entrant call is dropped rather than queued: the delivery
  // already drains the whole table, so a second concurrent pass would only race the single-writer
  // gate for rows the first one is about to take. Dropping is the correct answer, not a shortcut.
  let driver: ExecutionDriver | null = null;
  let inFlight: Promise<void> | null = null;
  // Tester follow-up I: a flow pass failing the same way every pass (a ccloop file gone mid-install answered
  // `control-peer-exit:ENOENT` some 260 times in a real panel log) is logged once until it changes or a pass succeeds. When
  // the agents cannot be listed, no flow run can advance: each open run shows why on its page (lastError), cleared by the
  // next clean pass (advanceFlowRuns).
  let flowFailure: string | null = null;
  const flowFailed = (message: string): void => {
    if (message === flowFailure) return;
    flowFailure = message;
    process.stderr.write(`orca-control: flow pass failed: ${message}\n`);
  };
  const flowPass = async (): Promise<void> => {
    try { await flow!.refreshAgents(); }
    catch (error) {
      const message = `the agents could not be listed: ${error instanceof Error ? error.message : String(error)}`;
      flowFailed(message);
      for (const flowRunId of listRunsWithOpenWork(store)) {
        if (getFlowRun(store, flowRunId)?.state === "stopped") continue;
        try { recordRunError(flow!.deps, flowRunId, message); } catch { /* the line above already said it */ }
      }
      return;
    }
    try { await advanceFlowRuns(flow!.deps); flowFailure = null; }
    catch (error) { flowFailed(error instanceof Error ? error.message : String(error)); }
  };
  // Tester #468: the artifacts size the default `orca status` reads, measured off the pump at most once per interval.
  const artifactsSizer = createArtifactsSizer(store.stateDir);
  const pump = (): Promise<void> => {
    if (inFlight !== null) return inFlight;
    void correctionExporter?.maybeRun();
    void artifactsSizer.maybeRun();
    // Through the admission gate like every other write, so a pass cannot slip a claim past a
    // shutdown that has already begun draining.
    // Kanban spec 2026-10-20 §3.1: with a driver, confirmed groups start on their own before the wakes are delivered (each
    // start is the service's own start path, which takes the admission gate itself). Without one nothing would run them.
    // System debug task spec 2026-10-21: Orca's own debug groups (the escalation ladder) are opened, confirmed and folded
    // first, so one that was just confirmed starts in the same pass; a due integration check (kanban §7 layer 1) is
    // started without being waited for.
    // Flow engine spec §8.2: flow runs advance at their step boundaries before the auto-start pass, so a child a step just
    // opened and confirmed starts in the same pass.
    const autoStart = driver === null || flow === null ? Promise.resolve() : service.systemDebugPass().then(() => service.checksPass())
      // Scheduled flows and groups spec §7.1: fires are decided after the checks and before the flow pass, so a flow run a
      // fire just started advances in this same pump. Its own catch keeps a bad schedule from skipping the flow pass.
      .then(() => schedulesStep(service, {
        startFlow: flowScheduleStarter(flow!, flowProjects, admissionGate),
        // §9.1: a group fire is one booked import through the service's own import path, as orca-auto.
        startGroup: groupScheduleStarter((command, origin) => service.importPlan(command, origin)),
      }))
      // A flow error never skips the auto-start pass of every other group (advanceFlowRuns records a run's own error on it).
      .then(() => flowPass())
      // Tester round 2 spec §7.2: unlimited-token groups a person created are confirmed before the auto-start pass, so one
      // confirmed here starts in the same pass. Refusals are booked (one per proposal version) and written here.
      .then(() => autoConfirmStep(service))
      .then(() => service.autoStart()).then(() => service.autoResolveIntegrationConflicts()).then(() => undefined, (error: unknown) => {
      process.stderr.write(`orca-control: auto-start pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
    });
    const pass = autoStart.then(() => withAdmission({ admissionGate }, () => deliverSchedulerWakes(store, wakeHandlers)))
      // A delivered wake is a claimed run the driver can now start (spec §2.1).
      .then((delivery) => { if (delivery.delivered.length > 0) driver?.kick(); }, () => undefined)
      // Issue #126: a usage event of a requirement call or a blocked run queues a group-handoff projection that only a
      // task settle (or a restart) used to deliver; every pass now drains what is pending (one SELECT when nothing is).
      .then(() => publishPending(store, archiveAdmission({ admissionGate })).catch((error: unknown) => {
        process.stderr.write(`orca-control: projection pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
      }))
      .finally(() => { inFlight = null; });
    inFlight = pass;
    return pass;
  };

  // Execution driver spec §2.1: only with a configured port. Unconfigured, nothing here runs and no
  // directory is created, so the panel is what it was before this slice.
  let flow: PanelFlow | null = null;
  if (control.executionPort === "configured") {
    flow = createPanelFlow({
      store, env, router, port, admissionGate, confirm: (command) => service.confirm(command as never), kick: () => driver?.kick(),
      importDeps: { store, trustedConfig: config, profileRouter: router, defaults: () => {
        if (estimator === null || control.estimateMode === null) return null;
        return { estimatorProfileId: estimator.snapshot.profile.profileId, estimatorProfileHash: estimator.profileHash, estimateMode: control.estimateMode };
      } },
    });
    driver = createExecutionDriver({
      store, router, admissionGate, roots: controlWorkspaceRoots(store.stateDir),
      resolveRepository,
      // Dir-requirements spec §6.1 (Rule 17): a dir group's vault is found from this environment, never os.homedir().
      env,
      // Multi-directory projects spec §6.3: the composed overview's member names come from the registry's members.
      multiDirProjectOf,
      ccloopBin: env.ORCA_CCLOOP_BIN!, agentsTablePath: env.ORCA_AGENTS_TABLE!, dispatchedPersonDir, astGrepBin: resolveAstGrepBin(env),
      ...(input.memory === undefined ? {} : { memory: input.memory }),
      ...(input.memoryOutcomes === true && input.memory !== undefined ? { memoryOutcomes: true } : {}),
      // Tester #560 §2.6: the panel runs the daily record prune (its setting, absent = on, is read at each step).
      recordPrune: true,
      // Handoff grace: the run's frozen killGraceMs + 60 s (driverHandoff.handoffGraceMsOf, agent selection spec §6.6).
      // *** ERRATUM (ccloop consolidation step 1, 2026-10-01, Orca session be653b22, ruling R5) *** the grace is max(killGraceMs, frozen recovery window + 5 s) + 60 s.
      kickPump: () => { void pump(); }, crash: input.driverCrash, handoffExtraGraceMs: input.handoffExtraGraceMs,
      // Change-sized runs spec 2026-11-19 §6.2 (P2): acceptance A3 starts the panel with ORCA_SETTLE_SLOW_MS=0.
      ...(settleSlowMsFromEnv(env) === undefined ? {} : { settleSlowMs: settleSlowMsFromEnv(env) }),
      // Syncskill integration spec §10.6: A2 injects a run's frozen skills with the same ORCA_SYNCSKILL_BIN confirm froze them with.
      syncskill: syncskillOptionsFromEnv(env),
    });
  }

  let timer: NodeJS.Timeout | null = null;
  const stopTimer = () => { if (timer !== null) { clearInterval(timer); timer = null; } };

  // One shutdown per runtime, by a latch rather than by hoping the signal arrives once. A second
  // SIGTERM while the first is still draining must not write a second ledger identity for the same
  // epoch, and `applyPanelShutdown` is not the place to discover that -- it would be a conflict.
  let shutdownRun: Promise<boolean> | null = null;

  return Object.freeze({
    store, config, service, router, admissionGate, port, epoch, driver, flow,
    multiDirProjectOf,
    recover: async () => {
      await recoverControl(store, port, { handlers: wakeHandlers }, { driverOwnsWebRuns: driver !== null });
      await service.recoverAgentUpdates();
      // Working-tree delivery spec §7 (controller ruling Q4; #365 review): every registered repository's
      // `<git-dir>/orca/deliver-*` is removed before the driver's first round -- which is this kick, not the timer
      // `startPump` arms later, so the sweep runs here and is awaited. A repository that fails is logged, never fatal.
      if (driver !== null) {
        let paths: string[] = [];
        try { paths = config.listRepositories().map((repository) => repository.path).filter((path): path is string => typeof path === "string"); }
        catch (error) { process.stderr.write(`orca-panel: working-tree staging sweep: ${error instanceof Error ? error.message : String(error)}\n`); }
        await sweepWorkingTreeStaging(paths, (line) => process.stderr.write(`${line}\n`));
      }
      driver?.kick();
    },
    shutdown() {
      if (shutdownRun !== null) return shutdownRun.then(() => false);
      // The timer stops first: a pass that starts after the gate begins draining would be refused
      // anyway, and one that is already in flight is what the drain exists to wait for.
      stopTimer();
      // Execution driver spec §2.1: the driver's timer stops and its step in flight finishes first, then
      // the pump's pass, then the shutdown is written -- freezing no run the driver owns (spec §4).
      shutdownRun = (async () => {
        await driver?.stop();
        await inFlight;
        await applyPanelShutdown({ store, profileRouter: router, admissionGate, epoch, shutdownGraceMs: config.shutdownGraceMs, exemptDriverRuns: driver !== null });
        return true;
      })();
      return shutdownRun;
    },
    pump,
    startPump(intervalMs: number): boolean {
      if (timer !== null) return false;
      // unref'd: the pump is a thing the process does while it is alive, never a reason for it to
      // stay alive. A panel that has closed its server should exit.
      timer = setInterval(() => { void pump(); }, intervalMs);
      timer.unref();
      driver?.start(intervalMs);
      return true;
    },
    // Controller ruling P10: a shutdown already stopped the driver and awaited it; close does not
    // start a second, un-awaited stop behind it.
    close: async () => {
      stopTimer();
      if (shutdownRun === null) void driver?.stop();
      try { await Promise.all([artifactsSizer.stop(), correctionExporter?.stop()]); }
      finally { store.close(); }
    },
  });
}

/**
 * Tester round 2 spec §7.2 (review M1): the pump's automatic-confirm step. Refusals (booked, one per proposal version) are
 * written one line each; a pass that fails is written and swallowed, so the auto-start and integration-conflict passes
 * chained after it still run.
 */
export function autoConfirmStep(
  service: { autoConfirmUnlimitedPass(): Promise<{ refused: Array<{ groupId: string; code: string }> }> },
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): Promise<void> {
  return service.autoConfirmUnlimitedPass().then(({ refused }) => {
    for (const { groupId, code } of refused) write(`${new Date().toISOString()} orca-control: automatic confirm of ${groupId} refused: ${code}\n`);
  }, (error: unknown) => { write(`orca-control: automatic confirm pass failed: ${error instanceof Error ? error.message : String(error)}\n`); });
}

/**
 * Scheduled flows and groups spec §7, §8 step 7: a flow fire's starter. The project's folder is resolved through the
 * registry at fire time; the run is started by `orca-auto` through `schedule:<id>`, its id derived from the fire's
 * commandId so a re-run after a crash finds the same run. The start enters the admission gate like every other write;
 * a draining panel is not a refusal of the start, so the fire stays `starting` for the next process. The template-version
 * check and the effect clamp are Task 7's.
 */
export function flowScheduleStarter(
  flow: PanelFlow, projects: () => ReadonlyArray<{ repoId: string; path: string }>, admissionGate: AdmissionGate,
): NonNullable<SchedulePassDeps["startFlow"]> {
  return async (fire, schedule) => {
    const start = schedule.start;
    const commandId = fire.body.commandId;
    if (schedule.kind !== "flow" || start.kind !== "flow" || commandId === undefined) throw new ControlError("control-target-not-allowed");
    const project = projects().find((entry) => entry.repoId === schedule.projectId);
    if (project === undefined) throw new ControlError("flow-dir-unregistered", schedule.projectId);
    const projectId = await registeredDirProject(projects(), project.path, schedule.projectId);
    let started: { flowRunId: string; groupId: string };
    try {
      started = await withAdmission({ admissionGate }, () => startFlowRun(flow.deps, {
        templateRef: start.template, dir: project.path, projectId, params: start.params,
        ...(start.clarify === undefined ? {} : { clarify: start.clarify }),
        ...(start.unattended === undefined ? {} : { unattended: start.unattended }),
        ...(start.pool === undefined ? {} : { pool: start.pool }),
        by: "orca-auto", via: `schedule:${schedule.id}`, operatorId: schedule.enabledBy, idempotencyKey: commandId,
        origin: { kind: "schedule", scheduleId: schedule.id, slot: fire.slot },
      }));
    } catch (error) {
      // The gate refuses by throwing `panel-draining`; rethrown as a plain error it is a crash, never a booked refusal.
      if (error instanceof ControlError && error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw error;
    }
    return { flowRunId: started.flowRunId };
  };
}

/**
 * Scheduled flows and groups spec §9.1: a group fire's starter. Exactly one `import-plan` command goes through the
 * service's import path (booked, replayable, every check of a person's import applies) as `orca-auto`, with the fire's
 * command id, the pinned library version and the values the owner authorised on the schedule. The imported group's id is
 * the fire's deterministic `sgrp-` id. A refusal is a `ControlError`; a draining panel is not a refusal, so the fire
 * stays `starting` for the next process. The import is the only command a schedule's group path sends (no confirm, C7).
 */
export function groupScheduleStarter(
  importScheduledPlan: (command: ImportCommand, origin: ImportOrigin) => Promise<WebCommandResult>,
): NonNullable<SchedulePassDeps["startGroup"]> {
  return async (fire, schedule) => {
    const start = schedule.start;
    const commandId = fire.body.commandId;
    if (schedule.kind !== "group" || start.kind !== "group" || commandId === undefined) throw new ControlError("control-target-not-allowed");
    const groupId = firedGroupId(schedule.id, fire.slot);
    const command: ImportCommand = {
      schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0, verb: "import-plan",
      target: { kind: "group", groupId },
      payload: {
        groupId, repoId: schedule.projectId, libraryEntry: { entryId: start.entryId, sha256: start.sha256 },
        tokenLimit: start.tokenLimit, integration: start.integration,
      },
    };
    let result: WebCommandResult;
    try { result = await importScheduledPlan(command, { kind: "schedule", scheduleId: schedule.id, slot: fire.slot }); }
    catch (error) {
      // The gate refuses by throwing `panel-draining`; rethrown as a plain error it is a crash, never a booked refusal.
      if (error instanceof ControlError && error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw error;
    }
    if ("error" in result) {
      if (result.error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw new ControlError(result.error.code as KnownControlErrorCode, result.error.message);
    }
    return { groupId };
  };
}

/**
 * Scheduled flows and groups spec §7.1: the pump's scheduler step, with the same swallow-and-write shape as
 * `autoConfirmStep`, so the flow pass chained after it still runs when one schedule is unreadable. A crash the pass
 * isolated is written one line each.
 */
export function schedulesStep(
  service: { schedulesPass(starters?: Omit<SchedulePassDeps, "store" | "now">): Promise<{ crashes: string[] }> },
  starters: Omit<SchedulePassDeps, "store" | "now">,
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): Promise<void> {
  return service.schedulesPass(starters).then(({ crashes }) => {
    for (const crash of crashes) write(`orca-control: schedule ${crash}\n`);
  }, (error: unknown) => {
    write(`orca-control: schedules pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
  });
}
