import { createServer } from "node:http";
import type { Server } from "node:http";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { correctionsDir } from "../corrections/paths.js";
import type { CcmemAdapterOptions } from "../memory/ccmem.js";
import { buildApi, panelCorrections } from "./api.js";
import { createPanelAuth } from "./auth.js";
import { PANEL_HOST_NOT_ALLOWED, assertBindAllowed, isHostAllowed } from "./bindGuard.js";
import { controlErrorBody } from "./controlErrors.js";
import { verifyControlJsonBody, planLibraryImportBody, type ControlReadApiDeps } from "./controlApi.js";
import { createCliLoginRequests } from "./cliLogin.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath, panelUrlFor, type ControlSocketHandle } from "./controlSocket.js";
import { CONTROL_SOCKET_MAX_BYTES, CONTROL_SOCKET_NAME } from "./controlSocketPath.js";
import { projectsDepsOf } from "./projects.js";
import { projectGroupsPort } from "./projectGroups.js";
import { randomUUID } from "node:crypto";
import { migrateAgentTimeouts } from "../agents/timeoutMigration.js";
import { assembleControlRuntime, type ControlRuntime } from "./controlAssembly.js";
import { createMultiDirProjects } from "../control/multiGroup.js";
import { runControlPanelStartup } from "./controlLifecycle.js";
import { controlRoot, controlRepoKey, resolveControlOptions, type ControlOptionsResolution } from "./controlOptions.js";
import { withDefaultCcloopBin } from "../control/ccloopBin.js";
import { createProjectRegistry } from "./projectRegistry.js";
import { projectsFilePath, readProjectsFile, type ProjectsFileRead } from "./projectsFile.js";
import { NO_VIEWER_IDENTITY, PANEL_BIND_FAILED, PanelRejection } from "./rejection.js";
import { ReviewsWriter } from "./reviewsStore.js";
import { loadStaticFiles } from "./staticFiles.js";
import { bindMembershipRead } from "../control/groupMembershipProjection.js";

export interface PanelOptions {
  by: string;
  bind: string;
  port: number;
  confirmedExternal: boolean;
  correctionsDir: string;
  root?: string;
  /** Flow engine spec §5.1: a registered `dir` project names its kind (absent: a repository). */
  repos: Array<{ projectKey: string; path: string; kind?: "dir" }>;
  /** Absolute path to web/dist. Injected so a criterion can point at a fixture. */
  distDir?: string;
  /**
   * spec §4.3 / task 5 ruling G3: the ONE clock this subsystem injects.
   * `parsePanelArgs` never sets it -- `undefined` means the real wall clock,
   * applied where it is read (`src/panel/api.ts`'s `currentMetrics`). A
   * criterion sets this directly on the parsed options so it can fix `as_of`
   * and deep-equal a whole report against one it computed itself.
   */
  now?: () => Date;
  /** D-launch: the environment `orca dev chain start` is spawned with. Criteria put a fake claude first on its PATH. */
  chainEnv?: NodeJS.ProcessEnv;
  /** D-launch spec §2: how long POST /api/chains waits for the `started` line (default 10 s). Criteria shorten it. */
  chainStartWaitMs?: number;
  /**
   * D-launch, review fix round 1: the executable `orca dev chain start` is spawned through (default:
   * `node_modules/.bin/tsx` under the Orca checkout). `parsePanelArgs` never sets it -- a criterion points this at
   * a path that does not exist to make the spawn itself fail (ENOENT), without relying on the real filesystem
   * being in a particular broken state.
   */
  chainTsxBin?: string;
  /**
   * Assembly plan Task 1. Decided at parse time for the same reason `correctionsDir` is: the
   * answer depends on the environment, and a criterion must be able to relocate it. `enabled:
   * false` means `createPanelServer` passes no `control` dep, which is byte-for-byte the behaviour
   * that shipped before this existed.
   */
  control: ControlOptions;
  /**
   * Memory tab spec §3.4. Optional so the many criteria that build PanelOptions as a literal stay as they are
   * (plan D7); absent means not configured, and nothing starts ccmem. `parsePanelArgs` always sets it.
   */
  memory?: CcmemAdapterOptions;
  /**
   * Corrections-to-ccmem spec 2026-10-21 As-built: `--ccmem-corrections` writes closed corrections to ccmem
   * (src/memory/correctionExport.ts). On by default when ORCA_CCMEM_BIN is absolute and the control plane is on; absence
   * means either the person passed `--no-ccmem-corrections`, or ccmem/control was not configured.
   */
  ccmemCorrections?: true;
  /** Run-outcome writeback spec 2026-11-21 §3.2: on by default under the same prerequisites; `--no-ccmem-outcomes` turns it off. */
  ccmemOutcomes?: true;
  /** Project registry spec §4: present in file mode only. */
  projectsFile?: { file: string; boot: ProjectsFileRead };
  /** Accounts spec §3.3: `--session-days`, 1..30, default 15. Optional for literal options; `parsePanelArgs` always sets it. */
  sessionDays?: number;
  /** Accounts D1: the control root (`accounts.sqlite`, `jwt.key`, `initial-password`); `parsePanelArgs` sets it from the env. */
  accountsDir?: string;
}

/** What survives parsing: a rejection never reaches here, it is thrown. */
export type ControlOptions = Omit<ControlOptionsResolution, "rejection">;

export interface StartedPanel {
  url: string;
  port: number;
  /** Agent entry spec §3: the control socket this panel bound, or null (no control plane, store held elsewhere, or bind refused). */
  socketPath: string | null;
  /** Resolves when the server has closed. */
  closed: Promise<void>;
  close(): Promise<void>;
}

export interface PanelMode {
  /** `orca panel run --service` (panel service spec §5, plan D2). */
  service?: boolean;
  /** Issue 92: why the boot could not fill ORCA_CCLOOP_BIN from the installed ccloop; served in the config read. */
  executionPortReason?: string;
  /** In-process qualification of an already installed projection. The CLI does not set this mode. */
  openMembershipRead?: ControlReadApiDeps["openMembershipRead"];
}

/** The panel's announcement, shared by the foreground panel and the service panel: one machine line on stdout. */
export function panelReadyLines(started: StartedPanel): { stdout: string; stderr: string } {
  return {
    // Accounts D11: the url and nothing else; the page carries no credential and the browser logs in.
    stdout: `orca-panel ready url=${started.url}\n`,
    stderr: `orca-panel: open ${started.url} in a browser and log in\n` +
      (started.socketPath !== null ? `orca-panel: control socket ${started.socketPath}\n` : ""),
  };
}

/**
 * The words a panel boot accepts (tester #450). parsePanelArgs ignored anything it did not know, so
 * `orca panel --help` — after cli.ts's alias fell through to it — started a server on a random port instead of
 * printing usage, and `orca panel --bytypo x` booted a panel with nobody's identity set. Every unknown word is
 * refused by name now, the same rule the registry's own commands follow.
 */
const PANEL_VALUE_FLAGS = [
  "--by", "--bind", "--port", "--root", "--repo", "--projects-file", "--dist", "--session-days",
  "--profile", "--plan", "--control-state-dir", "--control-wake-ms", "--estimator-profile", "--estimate-mode",
] as const;
const PANEL_BOOLEAN_FLAGS = [
  "--i-know-this-is-exposed", "--no-control", "--ccmem-corrections", "--no-ccmem-corrections",
  "--ccmem-outcomes", "--no-ccmem-outcomes",
] as const;

function refuseUnknownPanelWords(args: string[]): void {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (!word.startsWith("-")) continue;
    const takesValue = (PANEL_VALUE_FLAGS as readonly string[]).includes(word);
    if (!takesValue && !(PANEL_BOOLEAN_FLAGS as readonly string[]).includes(word)) {
      // Tester #450's own live shape: the refusal must name the word and point at the usage line.
      throw new PanelRejection(
        "panel-argument-invalid",
        `orca panel run does not take ${JSON.stringify(word)}; see orca panel --help for the flags it does take`,
      );
    }
    if (takesValue) i += 1;
  }
}

export function parsePanelArgs(args: string[], env: NodeJS.ProcessEnv): PanelOptions {
  refuseUnknownPanelWords(args);
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };

  const by = flag("--by");
  if (by === undefined || by.length === 0) {
    throw new PanelRejection(
      NO_VIEWER_IDENTITY,
      "orca panel needs --by <who>. Every review and every correction it records is stamped with " +
        "it, and `by` reaches both derived ids, so a default would be a sentence nobody said " +
        "written permanently into an append-only ledger.",
    );
  }

  const repos: Array<{ projectKey: string; path: string; kind?: "dir" }> = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== "--repo") continue;
    const pair = args[i + 1] ?? "";
    const split = pair.indexOf("=");
    if (split <= 0) {
      throw new PanelRejection(
        "malformed-repo-argument",
        `--repo wants <projectKey>=<path>, got ${JSON.stringify(pair)}`,
      );
    }
    repos.push({ projectKey: pair.slice(0, split), path: pair.slice(split + 1) });
  }

  // Project registry spec §4 / §12 C1: file mode is asked for by name. The real `orca panel` asks for it by
  // default (panelArgsWithDefaultProjects); a criterion calling this with no --repo stays in command-line mode.
  let projectsFile: PanelOptions["projectsFile"];
  const projectsFlag = args.indexOf("--projects-file");
  if (projectsFlag !== -1) {
    const file = args[projectsFlag + 1] ?? "";
    if (file.length === 0 || file.startsWith("--")) throw new PanelRejection("malformed-projects-file-argument", "--projects-file wants a path");
    if (args.includes("--repo") || args.includes("--root")) {
      throw new PanelRejection("projects-file-with-repo", "--projects-file and --repo/--root are two sources of projects; give one");
    }
    const boot = readProjectsFile(file);
    if (boot.kind === "invalid") throw new PanelRejection("projects-file-invalid", `${file}: ${boot.reason}. Fix the file; the panel never rewrites it.`);
    for (const project of boot.kind === "valid" ? boot.config.projects : []) repos.push({ projectKey: project.id, path: project.path, ...(project.kind === "dir" ? { kind: "dir" as const } : {}) });
    projectsFile = { file, boot };
  }

  const portText = flag("--port") ?? "0";
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new PanelRejection("malformed-port", `--port wants an integer 0-65535, got ${JSON.stringify(portText)}`);
  }

  const daysText = args.includes("--session-days") ? flag("--session-days") ?? "" : "15";
  const sessionDays = Number(daysText);
  if (!/^[0-9]+$/.test(daysText) || sessionDays < 1 || sessionDays > 30) {
    throw new PanelRejection("malformed-session-days", `--session-days wants an integer 1-30, got ${JSON.stringify(daysText)}`);
  }

  // Resolved after --repo and before the return, because it is a function of the repo list.
  // A rejection is raised here rather than carried, so no caller can hold a half-resolved plane.
  const { rejection, ...control } = resolveControlOptions(args, env, repos, projectsFile === undefined ? undefined : {
    controlStateDir: projectsFile.boot.kind === "valid" ? projectsFile.boot.config.controlStateDir ?? null : null,
  });
  if (rejection !== null) throw new PanelRejection(rejection, controlRejectionMessage(rejection));

  // Corrections-to-ccmem As-built: refused by name rather than ignored -- a flag that silently does nothing is a write the
  // person believes happens (Rule 12). #418 / Q1 ruling: the export is on by default when ORCA_CCMEM_BIN is an absolute
  // path and the control plane is on; --no-ccmem-corrections turns it off, and an explicit --ccmem-corrections keeps the
  // old refusal when either prerequisite is missing. Both flags together are refused rather than resolved silently.
  const explicitCorrections = args.includes("--ccmem-corrections");
  const optOutCorrections = args.includes("--no-ccmem-corrections");
  if (explicitCorrections && optOutCorrections) {
    throw new PanelRejection("ccmem-corrections-conflict", "use either --ccmem-corrections or --no-ccmem-corrections, not both");
  }
  const ccmemBin = env.ORCA_CCMEM_BIN ?? "";
  const ccmemCorrections = !optOutCorrections && control.enabled && (explicitCorrections || (ccmemBin !== "" && isAbsolute(ccmemBin)));
  if (explicitCorrections) {
    if (ccmemBin === "" || !isAbsolute(ccmemBin)) throw new PanelRejection("ccmem-corrections-need-ccmem", "--ccmem-corrections writes corrections through ccmem: set ORCA_CCMEM_BIN to the absolute path of ccmem");
    if (!control.enabled) throw new PanelRejection("ccmem-corrections-need-control", "--ccmem-corrections reads corrections' closed state from the control plane; it cannot run with --no-control");
  }
  // Run-outcome writeback spec 2026-11-21 §3.2: same default/opt-out shape as corrections. A flag that cannot work is
  // refused by name, and both together are a conflict rather than a silent pick.
  const explicitOutcomes = args.includes("--ccmem-outcomes");
  const optOutOutcomes = args.includes("--no-ccmem-outcomes");
  if (explicitOutcomes && optOutOutcomes) {
    throw new PanelRejection("ccmem-outcomes-conflict", "use either --ccmem-outcomes or --no-ccmem-outcomes, not both");
  }
  const ccmemOutcomes = !optOutOutcomes && control.enabled && (explicitOutcomes || (ccmemBin !== "" && isAbsolute(ccmemBin)));
  if (explicitOutcomes) {
    if (ccmemBin === "" || !isAbsolute(ccmemBin)) throw new PanelRejection("ccmem-outcomes-need-ccmem", "--ccmem-outcomes writes run outcomes through ccmem: set ORCA_CCMEM_BIN to the absolute path of ccmem");
    if (!control.enabled) throw new PanelRejection("ccmem-outcomes-need-control", "--ccmem-outcomes reads run outcomes from the control plane; it cannot run with --no-control");
  }

  return {
    by,
    bind: flag("--bind") ?? "127.0.0.1",
    port,
    confirmedExternal: args.includes("--i-know-this-is-exposed"),
    // Read at parse time, so ORCA_CORRECTIONS_DIR is honoured (Rule 17). A
    // module-level constant would have frozen the real ~/.orca in at import.
    correctionsDir: correctionsDir(env),
    root: flag("--root"),
    repos,
    distDir: flag("--dist"),
    control,
    // Memory tab spec §3.4: read at parse time from the env this panel was given, like correctionsDir. Unset or empty
    // means not configured; there is no PATH lookup, so a criterion reaches a real ccmem only by naming it.
    memory: { ccmemBin: env.ORCA_CCMEM_BIN !== undefined && env.ORCA_CCMEM_BIN !== "" ? env.ORCA_CCMEM_BIN : null, env },
    ...(ccmemCorrections ? { ccmemCorrections: true as const } : {}),
    ...(ccmemOutcomes ? { ccmemOutcomes: true as const } : {}),
    ...(projectsFile === undefined ? {} : { projectsFile }),
    sessionDays,
    // Read at parse time from the env this panel was given, like correctionsDir (Rule 17).
    accountsDir: controlRoot(env),
  };
}

/**
 * One sentence per refusal, saying what the operator must decide. These are not defaults waiting to
 * be filled in: spec §6 makes the estimator an operator choice precisely because guessing the
 * estimate mode is how a soft adapter comes to be treated as a strict one.
 */
function controlRejectionMessage(code: string): string {
  switch (code) {
    case "control-state-dir-required":
      return "more than one --repo leaves no project key to name the control state directory after; " +
        "pass --control-state-dir <path>, or --no-control if this panel is not running work.";
    case "control-wake-ms-invalid":
      return "--control-wake-ms wants a positive integer number of milliseconds.";
    case "control-estimator-profile-required":
      return "--estimator-profile <id> is required while the control plane is mounted; there is no " +
        "default estimator, because an estimate charged to the wrong profile is not a rounding error.";
    case "control-estimate-mode-required":
      return "--estimate-mode strict|soft is required while the control plane is mounted; guessing it " +
        "is how a soft adapter comes to be presented as a strict one.";
    case "control-estimate-mode-invalid":
      return "--estimate-mode wants exactly strict or soft.";
    default:
      return code;
  }
}

export async function createPanelServer(opts: PanelOptions, env: NodeJS.ProcessEnv = process.env, mode: PanelMode = {}): Promise<StartedPanel> {
  // Before listen(), never after -- see bindGuard.ts.
  assertBindAllowed(opts.bind, opts.confirmedExternal);

  const reviews = new ReviewsWriter(opts.correctionsDir);
  await reviews.load();
  const statics = await loadStaticFiles(opts.distDir);

  const app = express();
  // Final review I-4 / ruling R67: FIRST, before the body parser, the static
  // route and the /api session check -- a request naming
  // a foreign Host gets nothing from this process, not even a parse error.
  // See bindGuard.ts's isHostAllowed for why.
  app.use((req, res, next) => {
    if (isHostAllowed(opts.bind, req.headers.host)) {
      next();
      return;
    }
    const message = "this panel answers only to 127.0.0.1, localhost, ::1 or the address it was bound to";
    res.status(403).json(req.path === "/api/control" || req.path.startsWith("/api/control/")
      ? controlErrorBody(PANEL_HOST_NOT_ALLOWED, message)
      : { code: PANEL_HOST_NOT_ALLOWED, message });
  });
  app.use(planLibraryImportBody);
  app.use(express.json({ limit: "64kb", verify: verifyControlJsonBody }));
  // Accounts spec §3.2-§3.3: opened before the control plane, so a refused accounts store takes no lock with it.
  const clock = opts.now ?? (() => new Date());
  const auth = createPanelAuth({
    root: opts.accountsDir ?? controlRoot(env), by: opts.by, sessionDays: opts.sessionDays ?? 15,
    log: (line) => process.stderr.write(line), nowMs: () => clock().getTime(),
  });
  // CLI browser login spec §6: one set of open requests, started on the socket and approved on the Web; the auth clock.
  const cliLogin = createCliLoginRequests({ nowMs: auth.nowMs });

  // Assembly plan Task 5. Built before listen so that a process which cannot build its control
  // plane never accepts a connection that would then meet a half-built one. The epoch is its own
  // per-process value and never a credential: it is served in every view.
  const epoch = randomUUID();
  // Multi-directory projects spec §4.3: one map the control plane and the registry share; the registry's hooks below fill
  // it, so a multi id is known (and has no path) without joining opts.repos.
  const multiDirProjects = createMultiDirProjects();
  let control: ControlRuntime | null = null;
  if (opts.control.enabled) {
    try { control = await assembleControlRuntime({ control: opts.control, repos: opts.repos, epoch, env, multiDirProjects,
      ...(mode.executionPortReason === undefined ? {} : { executionPortReason: mode.executionPortReason }), corrections: { dir: opts.correctionsDir, by: opts.by, panel: panelCorrections(opts, reviews) },
      ...(opts.ccmemCorrections === true && opts.memory?.ccmemBin != null ? { ccmemCorrections: { ccmemBin: opts.memory.ccmemBin, env: opts.memory.env } } : {}),
      // Memory in runs spec 2026-11-20 §4.1: A2 produces the run's bundle from this ccmem, whenever it is configured.
      ...(opts.memory?.ccmemBin != null ? { memory: { ccmemBin: opts.memory.ccmemBin, env: opts.memory.env } } : {}),
      ...(opts.ccmemOutcomes === true && opts.memory?.ccmemBin != null ? { memoryOutcomes: true } : {}) }); }
    catch (error) { auth.close(); throw error; }
  }
  // Multi-directory projects spec §4.2: a multi id's control repoId comes from the assembly's multi map, never from
  // opts.repos (a multi has no path). The registry's hooks fill that map, so a registered multi answers its key.
  const multiControlRepoId = control === null ? undefined
    : (projectKey: string): string | null => (control!.multiDirProjectOf(controlRepoKey(projectKey)) === null ? null : controlRepoKey(projectKey));
  // Project registry spec §5: built after the control plane, which it tells about every project it adds or renames.
  const projects = opts.projectsFile === undefined ? null : createProjectRegistry({
    file: opts.projectsFile.file,
    boot: opts.projectsFile.boot,
    repos: opts.repos,
    control: control === null ? null : {
      check: (entry) => control!.config.checkRepository(entry),
      add: (entry) => control!.config.addRepository(entry),
      rename: (repoId, name) => control!.config.renameRepository(repoId, name),
      addMulti: (entry) => multiDirProjects.add(entry),
      setMultiDirs: (repoId, dirs) => multiDirProjects.setDirs(repoId, dirs),
      removeMulti: (repoId) => multiDirProjects.remove(repoId),
      checkPlan: (entry) => control!.config.checkPlan(entry),
      addPlan: (entry) => control!.config.addPlan(entry),
    },
  });
  // P0.3: the health read's process facts and this panel's build identity, read once at boot. The sampler lives for the
  // panel's life; each health request reports the lag since the previous one.
  const { createLoopLagSampler } = control === null ? { createLoopLagSampler: null } : await import("./loopLag.js");
  const loopLag = control === null ? null : createLoopLagSampler!();
  // The build identity belongs to the backend this process loaded, not to an optional Web asset directory. Without
  // --dist the backend root is derived from this module's own location (dist/panel or src/panel), exactly as the
  // service's loadedCode does; with --dist the explicit directory still wins for the assets it names.
  const backendRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const buildInfo = control === null ? null : (await import("../service/distStamp.js")).readBuildInfo(backendRoot);
  // #644 (2026-12-08 third round): one membership read decision per boot, shared by the routes and the pump's scans.
  const membershipRead = control === null ? undefined : mode.openMembershipRead ?? (control.membershipIndexEnabled() ? "verified-membership-snapshot" as const : undefined);
  if (control !== null) bindMembershipRead(control.store, membershipRead);
  const controlReads = control === null ? undefined : {
    store: control.store, epoch, config: control.config, service: control.service, port: control.port,
    // #644 / #646: the opt-in membership index, read from the store's own orchestration setting at boot. `mode` remains
    // the in-process qualification seam (the CLI never sets it); when either names it on, the open route may use the
    // verified, clean index and otherwise falls back to the legacy live scan (controlViews.readOpenGroupSummary).
    openMembershipRead: membershipRead,
    health: () => {
      const usage = process.memoryUsage();
      return { pid: process.pid, uptimeMs: Math.round(process.uptime() * 1000), rssBytes: usage.rss, heapUsedBytes: usage.heapUsed, eventLoopLagMs: loopLag!.sample() };
    },
    buildInfo: buildInfo === null ? null : { commit: buildInfo.commit, dirty: buildInfo.dirty, version: buildInfo.version, treeSha256: buildInfo.treeSha256, builtAt: buildInfo.builtAt, files: buildInfo.files },
  };
  buildApi(app, {
    opts, reviews, statics, projects, auth, cliLogin,
    ...(multiControlRepoId === undefined ? {} : { multiControlRepoId }),
    ...(control === null ? {} : { holdsRepository: (repoId: string) => control!.config.hasRepository(repoId) }),
    // Disabled means no `control` key at all -- byte-for-byte the shape that shipped before this
    // existed, so `controlApi.ts` registers nothing and every /api/control path is a 404.
    ...(controlReads === undefined ? {} : { control: controlReads }),
  });
  if (control === null && opts.control.enabled) {
    process.stderr.write("orca-panel: another process holds this repository's control store; this panel serves reviews and decisions only\n");
  } else if (control !== null && opts.control.executionPort === "unconfigured") {
    process.stderr.write("orca-panel: control plane mounted with no execution port; it will serve reads and refuse to start work\n");
  }

  const server: Server = createServer(app);
  // Panel service spec §5, plan D13: the one exit-78 path for a service panel that cannot bind its port or its socket.
  // Everything opened so far is closed here, so a later resource needs one more line in one place.
  const bindFailed = async (detail: string): Promise<PanelRejection> => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await control?.close();
    auth.close();
    return new PanelRejection(PANEL_BIND_FAILED, detail, 78);
  };
  // spec §6, ruling R4: recovery runs to completion before the socket is opened. Not "recovery is
  // started first" -- a connection accepted while reconciliation is still in flight can dispatch
  // against run state this process has not yet reconciled, which is the crash it exists to prevent.
  // With no control plane both arms are the no-op they were before this existed.
  await runControlPanelStartup({
    recover: async () => { await control?.recover(); },
    listen: () => new Promise<void>((resolve, reject) => {
      server.once("error", (error: NodeJS.ErrnoException) => {
        if (mode.service !== true) { reject(error); return; }
        void bindFailed(`${opts.bind}:${opts.port}: ${error.code ?? ""} ${error.message}`).then(reject);
      });
      server.listen(opts.port, opts.bind, () => resolve());
    }),
  });
  // Agent entry spec §3.1: only the store's holder binds, and only after recovery -- the same ordering as the TCP listen.
  let socket: ControlSocketHandle | null = null;
  if (controlReads !== undefined) {
    const listening = server.address();
    const cliLoginDeps = listening === null || typeof listening === "string" ? undefined : { requests: cliLogin, panelUrl: panelUrlFor(opts.bind, listening.port) };
    const bound = await bindControlSocket(
      buildControlSocketApp(controlReads, projectsDepsOf(opts, projects, true, multiControlRepoId,
        (repoId) => controlReads.config.hasRepository(repoId), projectGroupsPort(controlReads.store, controlReads.service)), auth, cliLoginDeps),
      controlSocketPath(controlReads.store.stateDir),
    );
    if ("code" in bound) {
      // F13: a foreground panel with no control socket cannot serve its CLI/MCP clients. Fail with the service's same
      // exit-78 cleanup path instead of printing a ready line for a half-usable panel (human's 2026-11-07 ruling).
      const fix = bound.code === "control-socket-path-too-long" ? `; use a --control-state-dir whose ${CONTROL_SOCKET_NAME} path is at most ${CONTROL_SOCKET_MAX_BYTES} bytes` : "";
      throw await bindFailed(`control socket: ${bound.code}: ${bound.detail}${fix}`);
    } else socket = bound;
  }

  // Armed only after recovery and after listen, and fired once immediately: a wake that was armed
  // before the crash is delivered without waiting a whole interval for it.
  if (control !== null) { control.startPump(opts.control.wakeIntervalMs); void control.pump(); }

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new PanelRejection("panel-no-address", "the panel started but has no numeric address");
  }
  // Spec §3.3: the store is released only after BOTH listeners have closed, so a request in flight on either one
  // never meets a closed store.
  const closed = new Promise<void>((resolve) => server.once("close", () => {
    // `closed` (and so close()) resolves only after the control runtime's off-pump writers have finished: a caller that
    // removes the state directory next must not race a write into it.
    void (socket?.close() ?? Promise.resolve()).then(() => control?.close()).then(() => { auth.close(); resolve(); });
  }));

  // spec §6, and the convention src/chain/run.ts:106-107 already uses. On a signal: the control
  // plane closes its gate and writes its one shutdown identity, then the server stops accepting.
  // A second signal does not wait -- it exits -- and says that the next start may be recovery
  // blocked, which is exactly what spec §6.4 requires a shutdown to leave behind when it is cut short.
  let signalled = false;
  const onSignal = (): void => {
    if (signalled) {
      process.stderr.write("orca-panel: second signal; exiting without draining. The next start may be recovery blocked.\n");
      process.exit(1);
    }
    signalled = true;
    void (async () => {
      try { await control?.shutdown(); }
      finally { void socket?.close(); server.close(); }
    })();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  void closed.then(() => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  });

  return {
    url: `http://${opts.bind}:${address.port}`,
    port: address.port,
    socketPath: socket?.path ?? null,
    closed,
    close: () =>
      new Promise<void>((resolve, reject) => {
        void socket?.close();
        server.close((err) => (err ? reject(err) : void closed.then(resolve)));
      }),
  };
}

/** Project registry spec §12 C1: the real `orca panel` reads the projects file unless told where its projects are. */
export function panelArgsWithDefaultProjects(args: string[], env: NodeJS.ProcessEnv): string[] {
  if (args.includes("--repo") || args.includes("--root") || args.includes("--projects-file")) return args;
  return [...args, "--projects-file", projectsFilePath(env)];
}

/**
 * ccloop dependency plan (2026-09-29): ORCA_CCLOOP_BIN unset ⇒ the installed ccloop package. Filled at the process
 * boundary, so resolveControlOptions and its criteria keep reading only the environment. A missing package leaves the
 * variable unset and the panel boots without an execution port, as ruling R5 requires -- and (issue 92) says why, on
 * stderr and in what it returns, instead of dropping the reason. Stdout is untouched: its ready line is a contract.
 */
export function panelEnvWithCcloop(
  env: NodeJS.ProcessEnv,
  from?: string,
  log: (line: string) => void = (line) => { process.stderr.write(line); },
): { env: NodeJS.ProcessEnv; executionPortReason: string | null } {
  const filled = from === undefined ? withDefaultCcloopBin(env) : withDefaultCcloopBin(env, from);
  if (filled.notInstalled === null) return { env: filled.env, executionPortReason: null };
  log(`orca-panel: ${filled.notInstalled.message}\n`);
  return { env: filled.env, executionPortReason: filled.notInstalled.message };
}

/**
 * Tester round 3 spec §4, §7: the installed service only. A foreground `orca panel` is also what criteria boot with the real
 * HOME, and one of those rewrote a real ~/.orca/agents.json. A migration that fails is said and leaves the table as it was;
 * the panel still starts.
 */
export async function migrateAgentTimeoutsAsService(mode: PanelMode, env: NodeJS.ProcessEnv): Promise<void> {
  if (mode.service !== true) return;
  await migrateAgentTimeouts(env).then(
    (moved) => { if (moved.length > 0) process.stderr.write(`orca-panel: agent wall-clock limit raised from 30 min to 2 h: ${moved.join(", ")}\n`); },
    (error: unknown) => { process.stderr.write(`orca-panel: agent timeout migration skipped: ${error instanceof Error ? error.message : String(error)}\n`); },
  );
}

export async function startPanelFromArgs(args: string[], mode: PanelMode = {}): Promise<StartedPanel> {
  const { env, executionPortReason } = panelEnvWithCcloop(process.env);
  const told = executionPortReason === null ? mode : { ...mode, executionPortReason };
  await migrateAgentTimeoutsAsService(told, env);
  return createPanelServer(parsePanelArgs(panelArgsWithDefaultProjects(args, env), env), env, told);
}
