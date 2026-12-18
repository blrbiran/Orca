import { createServer } from "node:http";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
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
import { controlRoot } from "./controlOptions.js";
import { controlRepoKey } from "../control/repoKey.js";
import { withDefaultCcloopBin } from "../control/ccloopBin.js";
import { createProjectRegistry } from "./projectRegistry.js";
import { PANEL_BIND_FAILED, PanelRejection } from "./rejection.js";
import { ReviewsWriter } from "./reviewsStore.js";
import { loadStaticFiles } from "./staticFiles.js";
import { bindMembershipRead } from "../control/groupMembershipProjection.js";
import { panelArgsWithDefaultProjects, parsePanelArgs, type ControlOptions, type PanelOptions } from "./panelArgs.js";

export { panelArgsWithDefaultProjects, parsePanelArgs, type ControlOptions, type PanelOptions };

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
      ...(opts.projectsFile === undefined ? {} : { projectsFile: opts.projectsFile.file }),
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
