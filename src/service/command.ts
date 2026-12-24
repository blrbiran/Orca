import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServiceConfig, CAPTURED_ENV, missingAgentPathDirs, servicePathOf } from "./config.js";
import { detached } from "./detached.js";
import { readServiceConfig, tailLines, writeServiceFiles } from "./files.js";
import { identifyPanel } from "./identify.js";
import type { PanelJsonV1 } from "./instance.js";
import { launchd } from "./launchd.js";
import { defaultContext, type ServiceContext, type ServiceIo, type ServiceManager } from "./manager.js";
import { assertNoOtherManager } from "./managerConflict.js";
import { servicePaths, type ServicePaths } from "./paths.js";
import { ServiceRejection } from "./rejection.js";
import { entryOfCurrentRelease } from "./release.js";
import { renderPlist, renderRunSh, renderServiceEnv, renderUnit } from "./render.js";
import { statusLines } from "./status.js";
import { realRuntimeProbe, systemd, systemdEnv } from "./systemd.js";
import type { RunTool } from "./tools.js";

export { SERVICE_SUBCOMMANDS } from "./subcommands.js";
const MANAGERS: Record<string, ServiceManager> = { launchd, systemd, detached };

export function selectManager(input: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform; detach: boolean; run: RunTool; uid: number }): { manager: ServiceManager; auto: boolean } {
  const forced = input.env.ORCA_SERVICE_MANAGER;
  if (forced !== undefined && forced !== "") {
    const manager = MANAGERS[forced];
    if (manager === undefined) throw new ServiceRejection("service-manager-invalid", `ORCA_SERVICE_MANAGER=${forced}: want launchd, systemd or detached`);
    return { manager, auto: false };
  }
  if (input.detach) return { manager: detached, auto: false };
  if (input.platform === "darwin") return { manager: launchd, auto: true };
  if (input.platform === "linux") {
    const answer = input.run("systemctl", ["--user", "show-environment"], { env: systemdEnv(input.env, input.uid, realRuntimeProbe) });
    return { manager: answer.code === 0 ? systemd : detached, auto: true };
  }
  throw new ServiceRejection("service-platform-unsupported", `orca panel services run on macOS and Linux, not ${input.platform}`);
}

/**
 * Tester #523: pulling new sources and restarting without `npm run build` left the panel on the old dist and the Web UI
 * on the old bundle, and restart said nothing. Restart checks the checkout the service runs from (service.json's entry)
 * with `orca status`'s own checks -- the service start's checkDist and the Web bundle's digest -- and warns by name;
 * it never refuses: restarting on what is built is still what the person asked for.
 */
async function staleBuildWarnings(checkout: string): Promise<string[]> {
  const { checkDist } = await import("./config.js");
  const { webBundleOnDisk } = await import("../commands/status.js");
  const warnings: string[] = [];
  const again = "the panel restarts on what is built now; run npm run build, then orca panel restart again to pick up the sources";
  try { checkDist(checkout); }
  catch (error) {
    if (!(error instanceof ServiceRejection)) throw error;
    warnings.push(`${error.code}: ${error.message} (${again})`);
  }
  const web = await webBundleOnDisk(checkout);
  if (!("digest" in web)) warnings.push(`web bundle: ${web.fact} (${again})`);
  return warnings;
}

/** Plan D14: with no manager found, the person types --detach, accepting no restart and no reboot survival. */
export function startNeedsDetach(kind: ServiceManager["kind"], auto: boolean, detach: boolean): boolean {
  return kind === "detached" && auto && !detach;
}

/** What `status` calls installed: the manager's own file, never systemd's `loaded` (`systemctl show` exits 0 for a missing unit). */
export function installedFile(kind: ServiceManager["kind"], paths: ServicePaths): string {
  return kind === "launchd" ? paths.plistFile : kind === "systemd" ? paths.unitFile : paths.runScript;
}

const defaultCheckout = (): string => join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The release artifact's entry when one is current, else null. `<panelDir>/releases/current -> <artifact>/dist/cli.js`. */
const currentReleaseEntry = (panelDir: string): string | null => entryOfCurrentRelease(join(panelDir, "releases"));

function parseLogs(args: string[]): { follow: boolean; lines: number } {
  let follow = false, lines = 200;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-f") { follow = true; continue; }
    if (args[i] === "-n" && /^[1-9]\d{0,5}$/.test(args[i + 1] ?? "")) { lines = Number(args[i + 1]); i += 1; continue; }
    throw new ServiceRejection("service-argument-invalid", `orca panel logs takes -f and -n <lines>, not ${JSON.stringify(args[i])}`);
  }
  return { follow, lines };
}

/**
 * Spec §9: a manager's exit code says the job was submitted, not that the panel runs. Wait for the panel panel.json
 * names to answer a real request; after an install or a restart, the panel from before it does not count.
 */
async function waitForPanel(ctx: ServiceContext, kind: string, verb: string, before: PanelJsonV1 | null): Promise<number> {
  const deadline = ctx.now() + ctx.startWaitMs;
  for (;;) {
    const id = await identifyPanel(ctx.paths.panelJson);
    const old = id.answering && before !== null && id.panel.pid === before.pid && id.panel.startTime === before.startTime;
    if (id.answering && !old) { ctx.out(`orca panel: answering at ${id.panel.url} (pid ${id.panel.pid})`); return 0; }
    if (ctx.now() >= deadline) {
      const why = id.answering ? `only the panel from before the ${verb} (pid ${id.panel.pid}) answered` : id.reason;
      ctx.err(`orca panel: ${kind} accepted ${verb}, but no panel answered through ${ctx.paths.panelJson} within ${ctx.startWaitMs} ms (${why}); see orca panel status and orca panel logs`);
      return 1;
    }
    await ctx.sleep(200);
  }
}

/**
 * Incident 308b874c: a re-install from a shell lacking variables the installed service had captured dropped them and
 * turned off the Memory page and skills. Each captured variable this shell leaves unset keeps the installed value; one
 * the shell sets, even to empty (the way to drop one), wins. buildServiceConfig checks a kept value as it checks a
 * shell value. No service.json: nothing to keep. An unreadable or invalid one: warned about, and the shell alone decides.
 */
function keepStoredEnv(env: NodeJS.ProcessEnv, paths: ServicePaths, err: (line: string) => void): NodeJS.ProcessEnv {
  let stored: Record<string, string>;
  try { stored = readServiceConfig(paths).env; }
  catch (error) {
    if (error instanceof ServiceRejection && error.code === "service-not-installed") return env;
    const why = error instanceof ServiceRejection ? `${error.code}: ${error.message}` : String(error);
    err(`orca panel: warning: could not read the installed ${paths.configFile}, so nothing is kept from it (${why})`);
    return env;
  }
  const kept = CAPTURED_ENV.filter((name) => env[name] === undefined && stored[name] !== undefined);
  if (kept.length === 0) return env;
  err(`orca panel: kept ${kept.join(", ")} from ${paths.configFile} (this shell does not set them); set one to empty (e.g. ${kept[0]}=) to drop it`);
  return { ...env, ...Object.fromEntries(kept.map((name) => [name, stored[name]!])) };
}

export interface ServiceSeams { ctx?: Partial<ServiceContext>; platform?: NodeJS.Platform }

export async function runServiceCommand(sub: string, args: string[], env: NodeJS.ProcessEnv, io: ServiceIo, seams: ServiceSeams = {}): Promise<number> {
  try {
    const paths = servicePaths(env);
    const ctx: ServiceContext = { ...defaultContext(env, paths, io), ...seams.ctx };
    const detach = sub === "start" && args.includes("--detach");
    const rest = sub === "install" ? args.filter((a) => a !== "--dry-run") : args.filter((a) => !(sub === "start" && a === "--detach"));
    if (sub !== "install" && sub !== "logs" && rest.length > 0) throw new ServiceRejection("service-argument-invalid", `orca panel ${sub} takes no ${JSON.stringify(rest[0])}`);
    const platform = seams.platform ?? process.platform;
    const { manager, auto } = selectManager({ env, platform, detach, run: ctx.run, uid: ctx.uid });
    // The detached manager waits for its own child's pid itself; it starts nothing on install.
    const confirm = (verb: string, code: number, before: PanelJsonV1 | null = null): Promise<number> =>
      code !== 0 || manager.kind === "detached" ? Promise.resolve(code) : waitForPanel(ctx, manager.kind, verb, before);
    switch (sub) {
      case "install": {
        const installEnv = keepStoredEnv(env, paths, ctx.err);
        const login = await ctx.loginPath();
        if (!("dirs" in login)) ctx.err(`orca panel: warning: your login shell's PATH could not be read (${login.why}); the service PATH is node's, the agents' and the system's directories only`);
        const { config, warnings } = buildServiceConfig({
          loginDirs: "dirs" in login ? login.dirs : null,
          // config.ts does not check these: a relative checkout would put a relative entry into run.sh.
          args: rest, env: installEnv, execPath: process.execPath, checkout: resolve(env.ORCA_SERVICE_CHECKOUT || defaultCheckout()), home: homedir(), panelDir: paths.panelDir,
          // P0.2: when a release artifact is current, the service runs that immutable build, not the checkout's mutable
          // dist. `orca release use` moves the pointer; install/restart re-render the service files from it.
          ...(currentReleaseEntry(paths.panelDir) === null ? {} : { entryOverride: currentReleaseEntry(paths.panelDir)! }),
        });
        for (const warning of warnings) ctx.err(`orca panel: warning: ${warning}`);
        if (args.includes("--dry-run")) {
          const files: Array<[string, string]> = [[paths.configFile, `${JSON.stringify(config, null, 2)}\n`], [paths.envFile, renderServiceEnv(config)], [paths.runScript, renderRunSh(config, paths)]];
          if (manager.kind === "launchd") files.push([paths.plistFile, renderPlist(paths)]);
          if (manager.kind === "systemd") files.push([paths.unitFile, renderUnit(config, paths)]);
          for (const [path, text] of files) io.stdout(`--- ${path}\n${text}`);
          return 0;
        }
        writeServiceFiles(paths, config);
        const before = await identifyPanel(paths.panelJson);
        const code = await manager.install(ctx);
        if (code !== 0) {
          // Spec §9: no rollback in v1. Re-running install is idempotent and is the way out.
          ctx.err(`orca panel: install did not finish: the files under ${paths.panelDir} are written but the service may not be loaded. Fix the error above, then re-run orca panel install`);
          return 1;
        }
        return confirm("install", code, before.answering ? before.panel : null);
      }
      case "start":
        if (startNeedsDetach(manager.kind, auto, detach)) throw new ServiceRejection("service-detach-required", "no service manager here; orca panel start --detach starts a process that neither restarts on crash nor survives a reboot");
        if (detach) assertNoOtherManager(ctx, manager, platform, "start --detach"); // issue #120
        return confirm("start", await manager.start(ctx));
      case "stop": return manager.stop(ctx);
      case "restart": {
        const stored = readServiceConfig(paths);
        // P0.2: if a release artifact became current since install (or `use previous` ran), the restart follows it.
        const currentEntry = currentReleaseEntry(paths.panelDir);
        if (currentEntry !== null) stored.entry = currentEntry;
        assertNoOtherManager(ctx, manager, platform, "restart"); // issue #120
        // Spec 2026-12-24 checks decide P1-P3 (tester #807): the PATH the person has now, not the one at install.
        const login = await ctx.loginPath();
        if ("dirs" in login) {
          const { path, warnings } = servicePathOf({ loginDirs: login.dirs, node: stored.node, agentsTable: stored.env.ORCA_AGENTS_TABLE, shellPath: env.PATH ?? "" });
          for (const warning of warnings) ctx.err(`orca panel: warning: ${warning}`);
          if (path !== stored.env.PATH) ctx.out(`orca panel: the service PATH now follows your login shell: ${path}`);
          stored.env.PATH = path;
        } else ctx.err(`orca panel: warning: your login shell's PATH could not be read (${login.why}); restart keeps the stored one`);
        const missing = "dirs" in login ? [] : missingAgentPathDirs(stored, env.PATH ?? "");
        if (missing.length > 0) ctx.err(`orca panel: warning: the service PATH in ${paths.configFile} lacks ${missing.join(", ")}, which the agents in ${stored.env.ORCA_AGENTS_TABLE} need; restart keeps the stored PATH, re-run orca panel install to recompute it`);
        for (const warning of await staleBuildWarnings(dirname(dirname(stored.entry)))) ctx.err(`orca panel: warning: ${warning}`);
        writeServiceFiles(paths, stored); // plan D20
        const now = await identifyPanel(paths.panelJson);
        return confirm("restart", await manager.restart(ctx), now.answering ? now.panel : null);
      }
      case "status": {
        const file = installedFile(manager.kind, paths);
        if (!existsSync(file)) throw new ServiceRejection("service-not-installed", `${file} does not exist; orca panel install installs the service`);
        const s = statusLines(manager.kind, manager.state(ctx), await identifyPanel(paths.panelJson), manager.kind === "systemd" ? [] : tailLines(paths.errLog, 5), paths.errLog);
        for (const line of s.lines) ctx.out(line);
        return s.code;
      }
      // Managers return the tool's raw code (130 on Ctrl-C under -f); this command answers 0 or 1.
      case "logs": return manager.logs(ctx, parseLogs(rest)) === 0 ? 0 : 1;
      case "uninstall": return manager.uninstall(ctx);
      default: throw new ServiceRejection("service-argument-invalid", `unknown orca panel subcommand ${sub}`);
    }
  } catch (error) {
    if (error instanceof ServiceRejection) { io.stderr(`rejected: ${error.code}: ${error.message}\n`); return 1; }
    throw error;
  }
}
