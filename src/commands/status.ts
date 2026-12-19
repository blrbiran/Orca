import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { groupCommands } from "./groupCommands.js";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HealthRecovery, HealthSummary, WorkHealthFacts, WorkHealthV2 } from "../control/workHealth.js";
import { confirmWait } from "./confirmWait.js";
import type { CommandIo, ParsedArgs } from "./types.js";
import { isoTime } from "./domains/format.js";

/**
 * CLI v2 spec §8: `orca status`, and the checks `orca doctor` shares. Each check is one injectable function that reads
 * and never writes, starts or fixes anything; its modules load on demand so `orca panel …` never pays for them.
 */
export interface StatusCheck { level: "ok" | "warn" | "fail"; subject: string; fact: string; fix?: string }
/** `serviceEnv`: the installed service's environment, when one exists (launchd hands its panel that, not this shell). */
export interface CheckContext {
  env: NodeJS.ProcessEnv; serviceEnv?: NodeJS.ProcessEnv | null; stateDirFlag?: string; checkout: string;
  /** Why an installed service's config could not be read (absent: none installed, or it read). */
  serviceConfigUnreadable?: string;
  compactWorkHealth?: true;
}
export type Check = (ctx: CheckContext) => Promise<StatusCheck>;

/** What the panel would see. The service config's location and manager selection stay this shell's (`ctx.env`). */
export const envOf = (ctx: CheckContext): NodeJS.ProcessEnv => ctx.serviceEnv ?? ctx.env;

/** The Orca checkout this CLI runs from: the nearest directory above this module holding a package.json. */
export function cliCheckout(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

const homeOf = (env: NodeJS.ProcessEnv): string => (env.HOME !== undefined && env.HOME.length > 0 ? env.HOME : homedir());
export const packageVersion = (checkout: string): string =>
  (JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")) as { version: string }).version;
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The service manager's view: installed or not, and its state (launchctl print / systemctl show; read-only). */
export async function serviceCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { servicePaths } = await import("../service/paths.js");
  const { installedFile, selectManager } = await import("../service/command.js");
  const { defaultContext } = await import("../service/manager.js");
  const { runTool } = await import("../service/tools.js");
  const paths = servicePaths(ctx.env);
  const { manager } = selectManager({ env: ctx.env, platform: process.platform, detach: false, run: runTool, uid: process.getuid?.() ?? 0 });
  const file = installedFile(manager.kind, paths);
  if (!existsSync(file)) return { level: "warn", subject: "service", fact: `not installed (no ${file}); a panel may still run by hand`, fix: "orca panel install" };
  const state = manager.state(defaultContext(ctx.env, paths, { stdout: () => undefined, stderr: () => undefined }));
  if (!state.loaded) return { level: "warn", subject: "service", fact: `${manager.kind}: installed, not loaded`, fix: "orca panel start" };
  return { level: "ok", subject: "service", fact: `${manager.kind} ${state.state} pid=${state.pid ?? "-"}` };
}

/**
 * Tester #399: the panel check and the work check both want the panel's summary, and asking twice sent the whole
 * (large) document twice. One request per run: the cache is keyed on the run's context, which `contextOf` makes fresh
 * for every invocation, so a later run (or a direct call with its own context) asks again.
 */
const summaryRequests = new WeakMap<CheckContext, Promise<{ status: number; body: unknown }>>();
function sharedSummary(ctx: CheckContext): Promise<{ status: number; body: unknown }> {
  const prior = summaryRequests.get(ctx);
  if (prior !== undefined) return prior;
  const request = (async () => {
    const { discoverSocketPath } = await import("../entry/discovery.js");
    const { requestOverSocket } = await import("../entry/socketClient.js");
    const socketPath = discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) });
    return await requestOverSocket({ socketPath, method: "GET", path: "summary", client: "cli", timeoutMs: 10_000 });
  })();
  summaryRequests.set(ctx, request);
  return request;
}

type CompactHealth = { facts: WorkHealthFacts | WorkHealthV2 } | { status: number };
const compactRequests = new WeakMap<CheckContext, Promise<CompactHealth | null>>();

/** Null leaves the checks on the legacy reads (doctor, or a panel that predates the compact route). */
function sharedCompactHealth(ctx: CheckContext, socketPath: string): Promise<CompactHealth | null> | null {
  if (ctx.compactWorkHealth !== true) return null;
  const prior = compactRequests.get(ctx);
  if (prior !== undefined) return prior;
  const request = (async () => {
    const { requestOverSocket } = await import("../entry/socketClient.js");
    const get = (path: string) => requestOverSocket({ socketPath, method: "GET", path, client: "cli", timeoutMs: 10_000, rejectIncompleteResponse: true });
    const parseFailure = async (path: string): Promise<never> => {
      const { EntryRejection } = await import("../entry/envelope.js");
      throw new EntryRejection("control-cli-response-invalid", `the panel answered 200 with an invalid ${path} body`);
    };
    const current = await get("work-health-v2");
    if (current.status === 200) {
      const { workHealthV2Schema } = await import("../control/workHealth.js");
      const parsed = workHealthV2Schema.safeParse(current.body);
      return parsed.success ? { facts: parsed.data } : parseFailure("work-health-v2");
    }
    if (current.status !== 404) return { status: current.status };
    const { commandErrorBodySchema } = await import("../control/webProtocol.js");
    const absence = commandErrorBodySchema.safeParse(current.body);
    if (!absence.success || absence.data.error.code !== "route-not-found") return { status: current.status };

    const { status, body } = await get("work-health");
    if (status === 404 && (body as { error?: { code?: unknown } } | null)?.error?.code === "route-not-found") return null;
    if (status !== 200) return { status };
    const { workHealthSchema } = await import("../control/workHealth.js");
    const parsed = workHealthSchema.safeParse(body);
    return parsed.success ? { facts: parsed.data } : parseFailure("work-health");
  })();
  compactRequests.set(ctx, request);
  return request;
}

/** Is the panel answering on its control socket. A GET, never a start. */
export async function panelSocketCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { EntryRejection } = await import("../entry/envelope.js");
  try {
    const socketPath = discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) });
    const answer = (await sharedCompactHealth(ctx, socketPath)) ?? await sharedSummary(ctx);
    if (!("facts" in answer) && (!("body" in answer) || answer.status !== 200)) {
      return { level: "fail", subject: "panel", fact: `${socketPath} answered ${answer.status}`, fix: "orca panel logs" };
    }
    if ("facts" in answer) {
      const facts = answer.facts;
      if ("unreadableGroups" in facts) {
        const groups = facts.openGroups;
        return { level: "ok", subject: "panel", fact: `answering on ${socketPath} (${groups} current group${groups === 1 ? "" : "s"}; history not checked)` };
      }
      return { level: "ok", subject: "panel", fact: `answering on ${socketPath} (${facts.totalGroups} group${facts.totalGroups === 1 ? "" : "s"})` };
    }
    const groups = (answer.body as HealthSummary).groups?.length ?? 0;
    return { level: "ok", subject: "panel", fact: `answering on ${socketPath} (${groups} group${groups === 1 ? "" : "s"})` };
  } catch (error) {
    if (error instanceof EntryRejection) return { level: "fail", subject: "panel", fact: `${error.code}: ${error.message}`, fix: "orca panel start (orca panel status says why it stopped)" };
    throw error;
  }
}

/** Issue #182: the work layer, not the service. A healthy panel with work waiting on a person is not a broken panel,
 * and scripts rely on status exiting 0 while work is stuck. Scoped work health distinguishes work state from action. */
export async function workHealthCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { requestOverSocket } = await import("../entry/socketClient.js");
  let health: WorkHealthFacts | WorkHealthV2;
  try {
    const socketPath = discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) });
    const answer = (await sharedCompactHealth(ctx, socketPath)) ?? await sharedSummary(ctx);
    if ("facts" in answer) health = answer.facts;
    else {
      if (!("body" in answer) || answer.status !== 200) {
        return { level: "warn", subject: "work", fact: `unknown: the panel answered summary ${answer.status}`, fix: "orca panel logs" };
      }
      const recovery = await requestOverSocket({ socketPath, method: "GET", path: "recovery", client: "cli", timeoutMs: 10_000 });
      const { workHealthFacts } = await import("../control/workHealth.js");
      health = workHealthFacts(answer.body as HealthSummary, recovery.status === 200 ? recovery.body as HealthRecovery : {});
    }
  } catch (error) {
    // No panel: the panel checks already say so; the work state is unknown here, not broken.
    return { level: "warn", subject: "work", fact: `unknown (${message(error)})` };
  }
  return formatWorkHealth(health);
}

function formatWorkHealth(health: WorkHealthFacts | WorkHealthV2): StatusCheck {
  const { openGroups, blocked, stopped, refused, blockers, needsYou, dispatchBlocked, confirming } = health;
  const current = "unreadableGroups" in health ? health : null;
  const waits = confirming.map(({ groupId, reason }) => { const wait = confirmWait(groupId ?? "<groupId>", reason); return `${groupId ?? "?"} ${wait.why}: ${wait.action}: ${wait.command}`; });
  const facts = [`${openGroups} group${openGroups === 1 ? "" : "s"}`, `${blocked} blocked task${blocked === 1 ? "" : "s"}`, `${stopped} stopped`, `${refused} refused persistently`, `${blockers} recovery blocker${blockers === 1 ? "" : "s"}`, `${needsYou} needing you${waits.length === 0 ? "" : ` (${waits.join("; ")})`}`];
  const needing = blockers > 0 || needsYou > 0 || (current === null
    ? blocked > 0 || stopped > 0 || refused > 0 || dispatchBlocked
    : waits.length > 0);
  const incomplete = current !== null && (current.blockersIncomplete || current.unreadableGroups > 0)
    ? `; current-work inspection incomplete (${current.unreadableGroups} unreadable groups, recovery blockers ${current.blockersIncomplete ? "not fully verified" : "verified"})`
    : "";
  const observed = `${facts.join(", ")}${dispatchBlocked ? " (dispatch blocked)" : ""}${incomplete}`;
  if (!needing) return { level: dispatchBlocked || incomplete !== "" ? "warn" : "ok", subject: "work", fact: observed };
  const next = current === null ? "read: orca recovery list, orca group list" : "see the panel Overview";
  return { level: "warn", subject: "work", fact: `${observed}: work is waiting on a person -- ${next}` };
}


export async function panelHttpCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { servicePaths } = await import("../service/paths.js");
  const { readPanelJson } = await import("../service/instance.js");
  const file = servicePaths(envOf(ctx)).panelJson;
  const read = readPanelJson(file);
  if (read.kind === "missing") return { level: "warn", subject: "panel-http", fact: `no ${file} (only the service panel writes one)` };
  if (read.kind === "invalid") return { level: "fail", subject: "panel-http", fact: `${file}: ${read.reason}`, fix: "orca panel restart" };
  try {
    const response = await fetch(`${read.body.url}/`, { signal: AbortSignal.timeout(5_000) });
    if (response.status === 200) return { level: "ok", subject: "panel-http", fact: `${read.body.url} answers (version ${read.body.version})` };
    return { level: "fail", subject: "panel-http", fact: `${read.body.url} answered ${response.status}`, fix: "orca panel logs" };
  } catch (error) {
    return { level: "fail", subject: "panel-http", fact: `${read.body.url}: ${message(error)}`, fix: "orca panel status" };
  }
}

/**
 * Compare this checkout's bundle with its source. A running panel has to reload the rebuilt assets.
 *
 * Tester #523: the comparison is by CONTENT digest, not mtime. `git checkout` and `git stash` reset a file's mtime to
 * the checkout time, so a bundle built afterwards looked stale, and a bundle copied between trees looked fine. The web
 * build now writes `web/dist/build-stamp.json` (web/build-stamp.mjs, run from web/package.json's build script) holding a
 * sha256 over its inputs; this reads the sources' digest again and compares. A bundle with no stamp predates the stamp
 * and cannot be compared: that is a warning naming the rebuild, not a silent ok and not a false "stale".
 */
export async function webBuildCheck(ctx: CheckContext): Promise<StatusCheck> {
  const built = await webBundleOnDisk(ctx.checkout);
  if (!("digest" in built)) return built;
  const index = join(ctx.checkout, "web", "dist", "index.html");
  const recorded = built.digest;
  // Tester #523 residual: a rebuild without `orca panel restart` left the panel serving the bundle it loaded at start,
  // while this check read the (fresh) disk. The panel serves its own build-stamp.json; a different digest is named.
  // No panel, or one that does not answer, says nothing here (panelHttpCheck reports it).
  const served = await servedBundleDigest(ctx);
  if (served !== null && served !== recorded) {
    return { level: "warn", subject: "web", fact: `the running panel serves an older bundle (${served.slice(0, 19)}) than the one built at ${index} (${recorded.slice(0, 19)})`, fix: "orca panel restart" };
  }
  return { level: "ok", subject: "web", fact: `bundle present at ${index}, built from the sources it sits beside` };
}

/**
 * The on-disk half of webBuildCheck: the bundle in `<checkout>/web/dist` against its sources (no panel is asked).
 * Tester #523: `orca panel restart` warns from it too -- a restart serves whatever bundle is on disk.
 */
export async function webBundleOnDisk(checkout: string): Promise<StatusCheck | { level: "ok"; digest: string }> {
  const { readFile } = await import("node:fs/promises");
  const web = join(checkout, "web");
  const index = join(web, "dist", "index.html");
  const stampPath = join(web, "dist", "build-stamp.json");
  const fix = "npm run build, then orca panel restart";
  // P0.2 (#644): an artifact has no Web sources beside the bundle. Its manifest names the bundle's hash; that is the
  // freshness answer, and importing web/build-stamp.mjs (absent from an artifact) would throw instead of reporting.
  const { isReleaseArtifact, readReleaseManifest } = await import("../service/config.js");
  if (isReleaseArtifact(checkout)) {
    const manifest = readReleaseManifest(checkout);
    const recorded = manifest?.files["web/dist/index.html"];
    if (recorded === undefined) return { level: "warn", subject: "web", fact: `${checkout}: manifest lists no web/dist/index.html`, fix: "orca release build, then orca release use" };
    if (!existsSync(index)) return { level: "warn", subject: "web", fact: `missing ${index} in release artifact ${checkout}`, fix: "orca release build, then orca release use" };
    return { level: "ok", digest: recorded };
  }
  const readIfPresent = (path: string) => readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if ((await readIfPresent(index)) === undefined) return { level: "warn", subject: "web", fact: `missing ${index}. Run ${fix}.`, fix };
  const stampText = await readIfPresent(stampPath);
  if (stampText === undefined) {
    return { level: "warn", subject: "web", fact: `${stampPath} is missing: this bundle predates the build stamp, so it cannot be compared with the sources. Run ${fix}.`, fix };
  }
  let recorded: unknown;
  try {
    recorded = (JSON.parse(stampText) as { digest?: unknown } | null)?.digest;
  } catch (error) {
    return { level: "warn", subject: "web", fact: `${stampPath} is not JSON (${message(error)}); cannot compare. Run ${fix}.`, fix };
  }
  if (typeof recorded !== "string" || recorded.length === 0) {
    return { level: "warn", subject: "web", fact: `${stampPath} names no digest; cannot compare. Run ${fix}.`, fix };
  }
  const current = await webInputDigest(web);
  if (current !== recorded) {
    // Name which side moved by listing the inputs whose bytes differ from the stamp's time, not by mtime: the reader
    // cares which file changed, not when it was touched.
    return { level: "warn", subject: "web", fact: `stale: the sources' content no longer matches ${stampPath} (bundle ${recorded.slice(0, 19)}, sources ${current.slice(0, 19)}). Run ${fix}.`, fix };
  }
  return { level: "ok", digest: recorded };
}

/**
 * Tester #611: the backend half of #523. The service panel runs `dist/` as it was when it started; a later
 * `npm run build` without `orca panel restart` left it on the old code while every line said ok. Two states, two fixes:
 * sources newer than the dist (`dist-stale`: build, reusing the service start's own `checkDist`), and a dist that differs
 * from the one the panel recorded loading in panel.json (`panel-stale`: restart). A panel started from another checkout
 * is reported, not compared.
 */
export async function serviceCodeCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { checkDist } = await import("../service/config.js");
  const { ServiceRejection } = await import("../service/rejection.js");
  const { distFingerprint } = await import("../service/distStamp.js");
  const { servicePaths } = await import("../service/paths.js");
  const { readPanelJson } = await import("../service/instance.js");
  const paths = servicePaths(envOf(ctx));
  const read = readPanelJson(paths.panelJson);
  const restart = "orca panel restart";
  const { currentRelease } = await import("../service/release.js");
  const selected = currentRelease(join(paths.panelDir, "releases"));
  if (selected !== null) {
    const onDisk = distFingerprint(selected);
    if (read.kind !== "valid" || read.body.checkout === undefined || resolve(read.body.checkout) !== resolve(selected)
      || onDisk === null || read.body.dist !== onDisk) {
      return { level: "warn", subject: "service-code", fact: `panel-stale: the running panel does not match the selected release ${selected}`, fix: restart };
    }
    const build = (await import("../service/distStamp.js")).readBuildInfo(selected);
    const built = build?.commit === null || build?.commit === undefined ? "no build-info" : `${build.commit.slice(0, 12)}${build.dirty ? "+dirty" : ""}`;
    return { level: "ok", subject: "service-code", fact: `the running panel runs the selected release ${selected} (build ${built})` };
  }
  try { checkDist(ctx.checkout); }
  catch (error) {
    if (!(error instanceof ServiceRejection)) throw error;
    const fix = "npm run build, then orca panel restart";
    if (error.code === "service-dist-stale") return { level: "warn", subject: "service-code", fact: `dist-stale: ${error.message}`, fix };
    return { level: "warn", subject: "service-code", fact: `${error.code}: ${error.message}`, fix };
  }
  // No service panel (or an unreadable panel.json, which panelHttpCheck already fails): the dist alone was checked.
  if (read.kind !== "valid") return { level: "ok", subject: "service-code", fact: `dist built from the sources in ${ctx.checkout}; no service panel to compare` };
  if (read.body.dist === undefined || read.body.checkout === undefined) {
    return { level: "warn", subject: "service-code", fact: `the running panel (pid ${read.body.pid}) records no dist fingerprint in panel.json: it predates the check, so whether it runs the current build cannot be told`, fix: restart };
  }
  if (resolve(read.body.checkout) !== resolve(ctx.checkout)) {
    return { level: "ok", subject: "service-code", fact: `the running panel runs from ${read.body.checkout}, not this checkout; not compared` };
  }
  const onDisk = distFingerprint(ctx.checkout);
  if (onDisk !== read.body.dist) {
    return { level: "warn", subject: "service-code", fact: `panel-stale: the running panel (pid ${read.body.pid}) loaded an earlier build than ${join(ctx.checkout, "dist")}`, fix: restart };
  }
  // The build identity is the precise answer; the fingerprint (path/size/mtime) only says "different files".
  const build = (await import("../service/distStamp.js")).readBuildInfo(ctx.checkout);
  const built = build?.commit === null || build?.commit === undefined ? "no build-info" : `${build.commit.slice(0, 12)}${build.dirty ? "+dirty" : ""}`;
  return { level: "ok", subject: "service-code", fact: `the running panel runs the dist built from the current sources (build ${built})` };
}

/** The build stamp digest the running panel serves; null when there is no panel or it does not answer with one. */
async function servedBundleDigest(ctx: CheckContext): Promise<string | null> {
  try {
    const { servicePaths } = await import("../service/paths.js");
    const { readPanelJson } = await import("../service/instance.js");
    const read = readPanelJson(servicePaths(envOf(ctx)).panelJson);
    if (read.kind !== "valid") return null;
    const response = await fetch(`${read.body.url}/build-stamp.json`, { signal: AbortSignal.timeout(3_000) });
    if (response.status !== 200) return null;
    const digest = ((await response.json()) as { digest?: unknown } | null)?.digest;
    return typeof digest === "string" && digest.length > 0 ? digest : null;
  } catch { return null; }
}

/** `web/build-stamp.mjs`'s digest, computed the same way, loaded lazily so `src/` keeps no static edge to a script. */
async function webInputDigest(web: string): Promise<string> {
  const { pathToFileURL } = await import("node:url");
  const module = await import(/* @vite-ignore */ pathToFileURL(join(web, "build-stamp.mjs")).href) as { buildDigest: (root: string) => string };
  return module.buildDigest(web);
}

/** The control store's schema version (opened read-only) against the one this CLI's code writes. */
export async function schemaCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { schemaVersion } = await import("../control/migrations.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); }
  catch (error) { return { level: "warn", subject: "schema", fact: `no control state directory found (${message(error)})` }; }
  const file = join(stateDir, "control.sqlite");
  if (!existsSync(file)) return { level: "warn", subject: "schema", fact: `no control store at ${file} yet; this CLI writes schema ${schemaVersion}` };
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  let stored: string;
  try { stored = String((db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value?: unknown } | undefined)?.value ?? ""); }
  finally { db.close(); }
  if (stored === schemaVersion) return { level: "ok", subject: "schema", fact: `control schema ${stored} (${file})` };
  if (Number(stored) < Number(schemaVersion)) return { level: "warn", subject: "schema", fact: `store ${stored}, CLI ${schemaVersion}: the panel migrates it on its next start`, fix: "orca panel restart" };
  return { level: "fail", subject: "schema", fact: `store ${stored} is not this CLI's ${schemaVersion} (${file})`, fix: "update this Orca checkout (git pull, npm install, npm run build)" };
}

/** The agents table: present, JSON, a ccloop-agents-table-v1 document. */
export async function agentsTableCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { agentsTablePath } = await import("../agents/paths.js");
  const table = agentsTablePath(envOf(ctx));
  if (!existsSync(table)) return { level: "warn", subject: "agents", fact: `no agents table at ${table}`, fix: "orca agent init" };
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(table, "utf8")); }
  catch (error) { return { level: "fail", subject: "agents", fact: `${table} is not JSON (${message(error)})`, fix: `orca agent init writes a draft beside ${table}; compare and fix the table by hand` }; }
  const schema = (parsed as { schema?: unknown } | null)?.schema;
  if (schema !== "ccloop-agents-table-v1") return { level: "fail", subject: "agents", fact: `${table} is not a ccloop-agents-table-v1 table (schema ${JSON.stringify(schema ?? null)})`, fix: `orca agent init writes a draft beside ${table}; compare and fix the table by hand` };
  const installations = (parsed as { installations?: unknown }).installations;
  return { level: "ok", subject: "agents", fact: `${table}${Array.isArray(installations) ? ` (${installations.length} installation${installations.length === 1 ? "" : "s"})` : ""}` };
}

const pinOf = (spec: string | undefined): string | null => spec?.match(/#([0-9a-f]{7,40})$/)?.[1] ?? null;

/** A built ccloop's own `dist/build-info.json` commit, or a sentence saying why it cannot be read. */
function buildCommitOf(distDir: string): { commit: string } | { unreadable: string } {
  const file = join(distDir, "build-info.json");
  if (!existsSync(file)) return { unreadable: `${file} is missing` };
  try {
    const commit = (JSON.parse(readFileSync(file, "utf8")) as { commit?: unknown } | null)?.commit;
    if (typeof commit === "string" && commit.length > 0) return { commit };
    return { unreadable: `${file} names no build commit (commit ${JSON.stringify(commit ?? null)})` };
  } catch (error) {
    return { unreadable: `${file} is not JSON (${message(error)})` };
  }
}

/** How `ORCA_CCLOOP_BIN` relates to the pin: the sentence a reader needs, and the level it deserves. */
function overrideReading(bin: string, pinned: string): { level: StatusCheck["level"]; fact: string; fix?: string } {
  // The override is what actually runs, so its own build-info answers "which ccloop is this" — the node_modules chain
  // says nothing about a path elsewhere. Tester #582 criterion 3: printing the path alone let `ok` stand while the
  // override ran another commit (2026-11-29 measured: pin cf4f9b47, a sibling checkout built f76196c5).
  const built = buildCommitOf(join(bin, ".."));
  if ("unreadable" in built) {
    return { level: "warn", fact: `ORCA_CCLOOP_BIN=${bin} overrides it; cannot verify which commit it was built from: ${built.unreadable}` };
  }
  const same = built.commit.startsWith(pinned) || pinned.startsWith(built.commit);
  return same
    ? { level: "ok", fact: `ORCA_CCLOOP_BIN=${bin} overrides it, built from the pinned ${built.commit.slice(0, 7)}` }
    : { level: "fail", fact: `ORCA_CCLOOP_BIN=${bin} was built from ${built.commit.slice(0, 7)}, not the pin`, fix: "unset ORCA_CCLOOP_BIN, or point it at a build of the pinned commit" };
}

/** The ccloop commit package.json pins against the one installed in node_modules (npm's lockfile entry for it). */
export async function ccloopPinCheck(ctx: CheckContext): Promise<StatusCheck> {
  const manifest = JSON.parse(readFileSync(join(ctx.checkout, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  const pinned = pinOf(manifest.dependencies?.ccloop);
  let installed: string | null;
  try { installed = pinOf((JSON.parse(readFileSync(join(ctx.checkout, "node_modules", ".package-lock.json"), "utf8")) as { packages?: Record<string, { resolved?: string }> }).packages?.["node_modules/ccloop"]?.resolved); }
  catch { installed = null; }
  const overrideBin = envOf(ctx).ORCA_CCLOOP_BIN;
  const override = overrideBin !== undefined && overrideBin.length > 0 ? `; ORCA_CCLOOP_BIN=${overrideBin} overrides it` : "";
  if (pinned === null) return { level: "fail", subject: "ccloop", fact: "package.json pins no ccloop commit", fix: "node scripts/pin-ccloop.mjs <commit>" };
  if (installed === null) return { level: "fail", subject: "ccloop", fact: `pinned ${pinned.slice(0, 7)}, none installed under ${join(ctx.checkout, "node_modules")}${override}`, fix: "npm install" };
  if (installed !== pinned) return { level: "fail", subject: "ccloop", fact: `pinned ${pinned.slice(0, 7)}, installed ${installed.slice(0, 7)}${override}`, fix: "npm install" };
  // Tester #287: the lockfile names what npm resolved, not what node_modules/ccloop/dist was built from; ccloop 9c83b38
  // writes dist/build-info.json {commit, builtAt}. A dist built before that file existed, or from an unknown commit, cannot
  // be verified (a warning); one built from another commit is a failure naming both.
  const built = buildCommitOf(join(ctx.checkout, "node_modules", "ccloop", "dist"));
  if ("unreadable" in built) {
    const why = built.unreadable.endsWith("is missing") ? "built before build-info" : built.unreadable;
    return { level: "warn", subject: "ccloop", fact: `${pinned.slice(0, 7)} pinned and installed, but ${why}; cannot verify the build${override}`, fix: "npm install" };
  }
  const same = built.commit.startsWith(pinned) || pinned.startsWith(built.commit);
  if (!same) return { level: "fail", subject: "ccloop", fact: `pinned ${pinned.slice(0, 7)}, but node_modules/ccloop/dist was built from ${built.commit.slice(0, 7)}${override}`, fix: "npm ci" };
  if (overrideBin !== undefined && overrideBin.length > 0) {
    // The override is a different path from node_modules: what runs is whatever that path was built from, not what was
    // verified above. Read it (tester #582 criterion 3) instead of printing it.
    const reading = overrideReading(overrideBin, pinned);
    return { level: reading.level, subject: "ccloop", fact: `${pinned.slice(0, 7)} pinned and installed and built; ${reading.fact}`, ...(reading.level === "fail" ? { fix: "unset ORCA_CCLOOP_BIN, or point it at a build of the pinned commit" } : {}) };
  }
  return { level: "ok", subject: "ccloop", fact: `${pinned.slice(0, 7)} pinned, installed and built` };
}

/**
 * ORCA_CCMEM_BIN: unset is a warning (memory off); set, it must be an absolute executable file.
 * Tester #417 (human ruling 2026-11-20): the binary powers the panel's memory page and correction export only. The agents
 * Orca launches never load their own ccmem hooks -- a codex phase runs in a private CODEX_HOME that holds only the
 * symlinked auth.json and config.toml and no hooks.json (tester #493: the `features.hooks=false` flag is a no-op on
 * codex-cli, not a boundary), an omp phase passes `--no-extensions`, and a claude phase loads only project/local settings.
 * Saying `ok` here made people believe the agents had memory; the line now names what the binary is for, and that runs
 * do not use it.
 */
export async function ccmemCheck(ctx: CheckContext): Promise<StatusCheck> {
  const bin = envOf(ctx).ORCA_CCMEM_BIN;
  if (bin === undefined || bin.length === 0) return { level: "warn", subject: "ccmem", fact: "ORCA_CCMEM_BIN is not set; memory features are off" };
  if (!isAbsolute(bin)) return { level: "fail", subject: "ccmem", fact: `ORCA_CCMEM_BIN=${bin} is not an absolute path`, fix: "set ORCA_CCMEM_BIN to the ccmem binary's absolute path" };
  try { accessSync(bin, constants.X_OK); }
  catch (error) { return { level: "fail", subject: "ccmem", fact: `ORCA_CCMEM_BIN=${bin}: ${message(error)}`, fix: "build ccmem, or point ORCA_CCMEM_BIN at its binary" }; }
  return {
    level: "ok",
    subject: "ccmem",
    fact: `${bin} is executable; it serves the panel's memory page, correction export, and each run's bounded memory bundle (work.memory) with outcome writeback — not the agents' own ccmem hooks (a codex phase runs in a private CODEX_HOME with no hooks.json, an omp phase passes --no-extensions, and a target repository's own project/local settings still load in a claude phase)`,
    fix: "nothing to set up for runs; see the README's Memory section for what memory does and does not reach",
  };
}

/** Where agents load the orca-control skill from (Claude Code, the shared agents dir, Codex). */
export const skillCopies = (env: NodeJS.ProcessEnv): string[] =>
  [".claude", ".agents", ".codex"].map((dir) => join(homeOf(env), dir, "skills", "orca-control", "SKILL.md"));

export const frontmatterVersion = (text: string): string | null =>
  text.match(/^---\n([\s\S]*?)\n---/)?.[1]?.match(/^version:\s*(\S+)\s*$/m)?.[1] ?? null;

/** Spec §8: every installed skill copy's frontmatter `version:` against this CLI's package version. */
export async function skillCheck(ctx: CheckContext): Promise<StatusCheck> {
  const cli = packageVersion(ctx.checkout);
  const candidates = skillCopies(envOf(ctx));
  const found = candidates.filter((path) => existsSync(path));
  const source = join(ctx.checkout, "skills", "orca-control");
  if (found.length === 0) return { level: "warn", subject: "skill", fact: `no installed orca-control skill found (looked in ${candidates.map((path) => dirname(path)).join(", ")})`, fix: `link ${source} into your agent's skills directory` };
  const wrong = found.map((path) => ({ path, version: frontmatterVersion(readFileSync(path, "utf8")) })).filter((copy) => copy.version !== cli);
  if (wrong.length > 0) {
    return {
      level: "fail", subject: "skill",
      fact: `${wrong.map((copy) => `${copy.path} is version ${copy.version ?? "(none)"}`).join("; ")}; the CLI is ${cli}`,
      fix: `replace it with ${source} (a link keeps it current)`,
    };
  }
  return { level: "ok", subject: "skill", fact: `${found.join(", ")} at ${cli}` };
}

/**
 * Issue 148 (session 3cfc2e73): the projects file as the panel applied it. A file that does not parse keeps the last
 * good list (registry spec) and is named in fileError -- a fail, since the person's edit is not in effect; edits that
 * wait for a restart are a warning. A panel that does not answer is a warning here: the panel check already fails.
 */
export async function projectsCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { requestOverSocket } = await import("../entry/socketClient.js");
  const { EntryRejection } = await import("../entry/envelope.js");
  let answer: { status: number; body: unknown };
  try {
    const socketPath = discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) });
    answer = await requestOverSocket({ socketPath, method: "GET", path: "projects", client: "cli", timeoutMs: 10_000 });
  } catch (error) {
    if (error instanceof EntryRejection) return { level: "warn", subject: "projects", fact: `not checked: the panel does not answer (${error.code})` };
    throw error;
  }
  if (answer.status !== 200) return { level: "warn", subject: "projects", fact: `not checked: the panel answered ${answer.status}` };
  const body = answer.body as { projects?: unknown[]; fileError?: unknown; pendingRestart?: unknown; missingPaths?: unknown };
  if (typeof body.fileError === "string") {
    return { level: "fail", subject: "projects", fact: `the projects file is not in effect (the panel keeps the last good list): ${body.fileError}`, fix: "fix the projects file; orca project list shows what the panel uses" };
  }
  // Tester #470: a registered folder that is gone is a warning; the file is in effect, and `status` must not exit 1 for it.
  if (Array.isArray(body.missingPaths) && body.missingPaths.length > 0) {
    return { level: "warn", subject: "projects", fact: `folder not found, not mounted: ${body.missingPaths.join("; ")}`, fix: "restore the folder, or orca project remove <id> --as-person (--archive-groups if it still has groups)" };
  }
  if (Array.isArray(body.pendingRestart) && body.pendingRestart.length > 0) {
    return { level: "warn", subject: "projects", fact: `restart needed for: ${body.pendingRestart.join(", ")}`, fix: "orca panel restart" };
  }
  const count = body.projects?.length ?? 0;
  return { level: "ok", subject: "projects", fact: `${count} project${count === 1 ? "" : "s"} in effect` };
}

/**
 * Issue #366: the disk section is opt-in (`orca status --disk`), so the default screen is byte-for-byte what it was. It
 * reads sizes only (no panel answer, no write), never follows a symbolic link, and bounds its recursive walk
 * (diskUsage.ts). `--apply` removals are `orca gc`'s; status only reports.
 */
/** Tester #468: the artifacts size at which `status --disk` names the reclaim command. */
export const ARTIFACTS_NUDGE_BYTES = 1024 ** 3;
export async function diskCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { directorySize, formatBytes } = await import("../control/diskUsage.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); }
  catch (error) { return { level: "warn", subject: "disk", fact: `unknown: no control state directory (${message(error)})` }; }
  const roots: Array<[string, string]> = [
    ["runs", `${stateDir}.runs`], ["workspaces", `${stateDir}.workspaces`],
    ["artifacts", join(stateDir, "artifacts")], ["staging", join(stateDir, "staging")],
  ];
  const parts: string[] = [];
  let artifactBytes = 0;
  for (const [label, path] of roots) {
    const { bytes, truncated } = await directorySize(path);
    if (label === "artifacts") artifactBytes = bytes;
    parts.push(`${label} ${formatBytes(bytes)}${truncated ? " (partial: entry limit)" : ""}`);
  }
  // Tester #560 (read-only half): the control database (with its WAL) and the copies Orca keeps beside it -- the profile
  // carry-over backups `control.sqlite.bak.<ms>` and the pre-migration `control.sqlite.pre-v<N>-<ms>`; since 2026-12-01 Orca keeps the
  // newest three of each kind it wrote (backupRetention.ts), and copies a person made under other names are listed, never removed.
  const { readdir, lstat } = await import("node:fs/promises");
  // Release-snapshot spec 2026-12-19 R7 (#725): every `control.sqlite.<x>` copy counts -- Orca's own, a restore's
  // `.replaced-<ms>`, a leftover `.restore-<ms>`, a person's own name -- once per main file, its sidecars in its bytes.
  let database = 0, backupBytes = 0;
  const copies = new Set<string>();
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    const isDb = name === "control.sqlite" || name === "control.sqlite-wal" || name === "control.sqlite-shm" || name === "control.sqlite-journal";
    if (!isDb && !name.startsWith("control.sqlite.")) continue;
    const info = await lstat(join(stateDir, name)).catch(() => null);
    if (info === null || !info.isFile()) continue;
    if (isDb) { database += info.size; continue; }
    copies.add(name.replace(/-(?:wal|shm|journal)$/, ""));
    backupBytes += info.size;
  }
  const backups = copies.size;
  parts.push(`database ${formatBytes(database)}`, `database backups ${backups} file${backups === 1 ? "" : "s"} ${formatBytes(backupBytes)}`);
  // Owned-storage spec 2026-12-18 §3.3 (#725): the store snapshots beside the database (automatic ones keep the newest
  // SNAPSHOTS_KEPT; a named one is the person's) and the release artifacts, which status used not to see at all.
  const { SNAPSHOTS_KEPT } = await import("../control/ownedStorage.js");
  let autoSnapshots = 0, autoBytes = 0, namedSnapshots = 0, namedBytes = 0;
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    if (!name.endsWith(".snapshot")) continue;
    const info = await lstat(join(stateDir, name)).catch(() => null);
    if (info === null || !info.isFile()) continue;
    if (/^control-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.snapshot$/.test(name)) { autoSnapshots += 1; autoBytes += info.size; } else { namedSnapshots += 1; namedBytes += info.size; }
  }
  parts.push(`store snapshots ${autoSnapshots} automatic ${formatBytes(autoBytes)} (keeps the newest ${SNAPSHOTS_KEPT})${namedSnapshots === 0 ? "" : ` + ${namedSnapshots} named ${formatBytes(namedBytes)} (yours, never removed)`}`);
  const { orcaRoot, releaseRoot } = await import("./local/release.js");
  const { listReleases } = await import("../service/release.js");
  const { RELEASES_KEPT } = await import("../service/releaseRetention.js");
  const releases = (() => { try { return listReleases(releaseRoot(envOf(ctx))); } catch { return []; } })();
  let releaseBytes = 0, releaseTruncated = false;
  // Release-shared-files spec 2026-12-20 R6: releases share unchanged files by hard link; one inode set across the
  // per-release calls counts each shared file once, and the number still covers exactly the releases listed.
  const releaseInodes = new Set<string>();
  for (const release of releases) { const size = await directorySize(release.dir, undefined, { seen: releaseInodes }); releaseBytes += size.bytes; releaseTruncated ||= size.truncated; }
  parts.push(`releases ${releases.length} ${formatBytes(releaseBytes)}${releaseTruncated ? " (partial: entry limit)" : ""} (keeps the newest ${RELEASES_KEPT} plus every one that may still run)`);
  const other = await otherUnderOrcaRoot(orcaRoot(envOf(ctx)), stateDir, releaseRoot(envOf(ctx)), directorySize);
  // Tester #560 (spec 2026-12-02-control-db-row-reclaim-design.md §2.6): the panel's daily record prune -- off, never run,
  // or its last pass. Read with a read-only open, as schemaCheck reads the schema version.
  parts.push(`last record prune: ${await recordPruneFact(join(stateDir, "control.sqlite"), formatBytes)}`);
  // Tester #724 (spec 2026-12-19-artifact-row-repair-design.md D4): the panel's daily removal of rows whose bytes are gone.
  parts.push(`artifact rows repaired: ${await artifactRowRepairFact(join(stateDir, "control.sqlite"))}`);
  // Retention-remainder spec §3.1 / #591 criterion 3: the page facts (free pages are what a VACUUM could return) and the
  // suite baselines, which are kept for the life of the store.
  parts.push(await databasePagesFact(join(stateDir, "control.sqlite"), formatBytes));
  // Tester #468 (human ruling 2026-12-01): artifacts are never removed automatically; past ARTIFACTS_NUDGE_BYTES the line
  // names the explicit command whose dry run shows what it would free.
  if (other !== null) parts.push(`other under ${other.root} ${formatBytes(other.bytes)}${other.truncated ? " (partial: entry limit)" : ""} (largest: ${other.largest.map((entry) => `${entry.name} ${formatBytes(entry.bytes)}`).join(", ")}; listed, never removed by status or gc)`);
  if (artifactBytes >= ARTIFACTS_NUDGE_BYTES) {
    return { level: "ok", subject: "disk", fact: `${parts.join(", ")} (${stateDir}); next: orca gc --include-artifacts is a dry run listing what archived groups that finished before --older-than would free (--apply removes it)` };
  }
  return { level: "ok", subject: "disk", fact: `${parts.join(", ")} (${stateDir})` };
}

/**
 * Tester #468 (human ruling 2026-12-02, over #366's "default screen unchanged"): the default screen warns when the
 * panel's last measurement of `<stateDir>/artifacts` (artifactsSizeCache.ts) is at least ARTIFACTS_NUDGE_BYTES, naming
 * the reclaim command. It never walks the directory; with no measurement, or one below the line, it adds nothing.
 */
export async function artifactsNudge(ctx: CheckContext): Promise<StatusCheck | null> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { readArtifactsSize } = await import("../control/artifactsSizeCache.js");
  const { formatBytes } = await import("../control/diskUsage.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); } catch { return null; }
  const size = await readArtifactsSize(stateDir);
  if (size === null || size.bytes < ARTIFACTS_NUDGE_BYTES) return null;
  const unarchived = await doneUnarchivedGroups(join(stateDir, "control.sqlite"));
  const held = unarchived === null || unarchived.length === 0 ? "" : `; ${unarchived.length} done group${unarchived.length === 1 ? " is" : "s are"} not archived or closed, so gc keeps their artifacts: ${groupCommands("orca group close", unarchived)} (archive instead of close to set one aside) first`;
  return { level: "warn", subject: "artifacts", fact: `${formatBytes(size.bytes)}${size.truncated ? " or more" : ""} in ${join(stateDir, "artifacts")} (measured by the panel ${isoTime(size.at)}); next: orca gc --include-artifacts is a dry run listing what archived groups would free (--apply removes it)${held}` };
}

/**
 * Tester #468: how many groups have ended (`done`) without the terminal mark gc's artifact half requires (archived, or its
 * `closed` kind -- artifactReclaim.ts holds them as group-not-archived). One read-only COUNT over `groups`, no walk;
 * null when the store is absent or cannot be read (the warning then says only what it knows).
 */
export async function doneUnarchivedGroups(dbPath: string): Promise<string[] | null> {
  if (!existsSync(dbPath)) return null;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=5000");
      // Tester #727: the ids, so the hint names them (rowid order: the oldest first).
      return (db.prepare("SELECT id FROM groups WHERE json_extract(body,'$.status')='done' AND json_extract(body,'$.archived') IS NULL ORDER BY rowid").all() as Array<{ id: string }>).map((row) => String(row.id));
    } finally { db.close(); }
  } catch { return null; }
}

/** Tester #560 §2.6: the daily record prune as `status --disk` says it. */
export async function recordPruneFact(dbPath: string, formatBytes: (bytes: number) => string): Promise<string> {
  if (!existsSync(dbPath)) return "no control store";
  const { dryRunPassFacts } = await import("../control/recordPrune.js");
  let facts: ReturnType<typeof dryRunPassFacts>;
  try { facts = dryRunPassFacts(dbPath); } catch (error) { return `unknown (${message(error)})`; }
  if (!facts.enabled) return "off (orca orchestration set --record-prune on)";
  const pass = facts.lastPass;
  if (pass === null) return "never";
  if (pass.failure !== undefined) return `failed: ${pass.failure.code} at ${isoTime(pass.failure.at)}`;
  if (pass.completedAt === undefined) return `in progress since ${isoTime(pass.startedAt)}, ${pass.pruned} prompts so far`;
  return `${isoTime(pass.completedAt)}, ${pass.pruned} prompts, ${formatBytes(pass.bytes)}`;
}

/** Tester #724: the panel's last artifact row repair as `status --disk` says it. Read-only open. */
export async function artifactRowRepairFact(dbPath: string): Promise<string> {
  if (!existsSync(dbPath)) return "no control store";
  const { readArtifactRowRepair } = await import("../control/artifactReclaim.js");
  const { DatabaseSync } = await import("node:sqlite");
  let last: ReturnType<typeof readArtifactRowRepair>;
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { db.exec("PRAGMA busy_timeout=5000"); last = readArtifactRowRepair(db); } finally { db.close(); }
  } catch (error) { return `unknown (${message(error)})`; }
  if (last === null) return "never (the panel runs it once a day)";
  if (last.failure !== undefined) return `failed: ${last.failure} at ${isoTime(last.at)}`;
  return `${last.removed} at ${isoTime(last.at)}${last.skipped === 0 ? "" : `, ${last.skipped} kept (directory not empty or changed)`}`;
}

/** Retention-remainder spec §3.1: the control database's page facts as `status --disk` says them. Read-only open. */
export async function databasePagesFact(dbPath: string, formatBytes: (bytes: number) => string): Promise<string> {
  if (!existsSync(dbPath)) return "database pages: no control store";
  const { databaseFactsAt } = await import("../control/databaseReadout.js");
  let facts: ReturnType<typeof databaseFactsAt>;
  try { facts = databaseFactsAt(dbPath); } catch (error) { return `database pages: unknown (${message(error)})`; }
  return `database pages ${facts.pageCount} of ${formatBytes(facts.pageSize)}, free ${facts.freePages} (${formatBytes(facts.freeBytes)}), auto_vacuum ${facts.autoVacuum}, suite baselines ${facts.suiteBaselines.rows} (${facts.suiteBaselines.retention})`;
}

/** The five largest run directories under `<stateDir>.runs`, named after their run ids. */
export async function diskTopCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  const { directorySize, formatBytes, runDirectories } = await import("../control/diskUsage.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); }
  catch (error) { return { level: "warn", subject: "disk-top", fact: `unknown: no control state directory (${message(error)})` }; }
  const runsRoot = `${stateDir}.runs`;
  const sized: Array<{ name: string; bytes: number }> = [];
  for (const dir of await runDirectories(runsRoot)) sized.push({ name: dir.name, bytes: (await directorySize(dir.path)).bytes });
  sized.sort((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name));
  if (sized.length === 0) return { level: "ok", subject: "disk-top", fact: `${runsRoot}: no run directories` };
  const top = sized.slice(0, 5).map((entry) => `${entry.name} ${formatBytes(entry.bytes)}`);
  return { level: "ok", subject: "disk-top", fact: `${runsRoot}: ${sized.length} run director${sized.length === 1 ? "y" : "ies"}; largest ${top.join(", ")}` };
}

/**
 * Tester #725 (2026-12-20): what else lies under the Orca root, so the line adds up to what the disk says. One level into
 * the root, and into the state directory's parent (control/) and the releases' parent (panel/) when they sit inside it;
 * every entry not already on the line (the state directory, its .runs and .workspaces, the releases) is sized once.
 * Hand backups, an earlier state directory, logs and config files all land here; none is claimed or removed.
 */
async function otherUnderOrcaRoot(
  root: string, stateDir: string, releases: string,
  directorySize: (path: string) => Promise<{ bytes: number; truncated: boolean }>,
): Promise<{ root: string; bytes: number; truncated: boolean; largest: Array<{ name: string; bytes: number }> } | null> {
  const { readdir, lstat } = await import("node:fs/promises");
  const { relative } = await import("node:path");
  const inside = (path: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
  const expanded = [...new Set([root, dirname(stateDir), dirname(releases)].filter(inside))];
  const counted = new Set([...expanded, stateDir, `${stateDir}.runs`, `${stateDir}.workspaces`, releases]);
  const entries: Array<{ name: string; bytes: number }> = [];
  let truncated = false;
  for (const dir of expanded) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const path = join(dir, name);
      if (counted.has(path)) continue;
      const info = await lstat(path).catch(() => null);
      if (info === null || info.isSymbolicLink()) continue;
      let bytes = 0;
      if (info.isFile()) bytes = info.size;
      else if (info.isDirectory()) { const size = await directorySize(path); bytes = size.bytes; truncated ||= size.truncated; }
      entries.push({ name: relative(root, path), bytes });
    }
  }
  if (entries.length === 0) return null;
  entries.sort((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name));
  return { root, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), truncated, largest: entries.slice(0, 3) };
}

export const STATUS_CHECKS: readonly Check[] = [serviceCheck, panelSocketCheck, workHealthCheck, panelHttpCheck, webBuildCheck, serviceCodeCheck, schemaCheck, agentsTableCheck, ccloopPinCheck, ccmemCheck, skillCheck, projectsCheck];

/** Every check in order; one that throws is a fail by name, never a crash of the whole screen. */
export async function runChecks(checks: readonly Check[], ctx: CheckContext): Promise<StatusCheck[]> {
  const results: StatusCheck[] = [];
  // Review 7753e97d finding 8: a config that exists but cannot be read is said, not swallowed -- the checks below then
  // describe this shell, which may not be what the panel sees.
  if (ctx.serviceConfigUnreadable !== undefined) {
    results.push({ level: "warn", subject: "service-config", fact: `${ctx.serviceConfigUnreadable}; the checks below use this shell's environment` });
  }
  for (const check of checks) {
    try { results.push(await check(ctx)); }
    catch (error) { results.push({ level: "fail", subject: "check", fact: `${check.name || "a check"} threw: ${message(error)}` }); }
  }
  return results;
}

/**
 * The checks' context. Rule 17 stays intact: this only reads. A service config that is absent, unreadable or invalid
 * leaves `serviceEnv` null, so the checks fall back to this shell exactly as before; one that exists but cannot be read
 * is named (`serviceConfigUnreadable`), so the fallback is not silent.
 */
export const contextOf = async (args: ParsedArgs, io: CommandIo): Promise<CheckContext> => {
  let serviceEnv: NodeJS.ProcessEnv | null = null;
  let unreadable: string | undefined;
  try {
    const { servicePaths } = await import("../service/paths.js");
    const { readServiceConfig } = await import("../service/files.js");
    serviceEnv = readServiceConfig(servicePaths(io.env)).env;
  } catch (error) {
    serviceEnv = null;
    // No service installed is the ordinary case for a shell-only user, not a warning.
    if ((error as { code?: unknown }).code !== "service-not-installed") unreadable = `the service config is unreadable (${message(error)})`;
  }
  return {
    env: io.env, serviceEnv, checkout: cliCheckout(), ...(args.global.controlStateDir === undefined ? {} : { stateDirFlag: args.global.controlStateDir }),
    ...(unreadable === undefined ? {} : { serviceConfigUnreadable: unreadable }),
  };
};

/** Spec §8: one line per check, `ok|warn|fail <subject>: <fact>`, plus (doctor) one fix line per failure; exit 1 on any fail. */
export function report(results: readonly StatusCheck[], args: ParsedArgs, io: CommandIo, schema: string, fixes: boolean): number {
  const code = results.some((check) => check.level === "fail") ? 1 : 0;
  if (args.global.json) {
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema, checks: results } })}\n`);
    return code;
  }
  if (args.global.quiet && code === 0) return code;
  const lines: string[] = [];
  for (const check of results) {
    lines.push(`${check.level} ${check.subject}: ${check.fact}\n`);
    if (fixes && check.level === "fail") lines.push(`  fix: ${check.fix ?? "no known fix; the fact above names what is wrong"}\n`);
    // Tester #728: a warning's fix was only in --json; the text prints it too.
    else if (fixes && check.level === "warn" && check.fix !== undefined) lines.push(`  fix: ${check.fix}\n`);
  }
  io.stdout(lines.join(""));
  return code;
}

/** Lines the default screen adds only when they have something to say (tester #468); a test's own check list gets none. */
export const STATUS_NUDGES: ReadonlyArray<(ctx: CheckContext) => Promise<StatusCheck | null>> = [artifactsNudge];

export async function runStatus(args: ParsedArgs, io: CommandIo, checks: readonly Check[] = STATUS_CHECKS,
  nudges: ReadonlyArray<(ctx: CheckContext) => Promise<StatusCheck | null>> = checks === STATUS_CHECKS ? STATUS_NUDGES : []): Promise<number> {
  // Issue #366: --disk appends its section; without it the screen is exactly the checks it was.
  const selected = args.flags.disk === true ? [...checks, diskCheck, diskTopCheck] : checks;
  const ctx = await contextOf(args, io);
  if (checks === STATUS_CHECKS) ctx.compactWorkHealth = true;
  const results = await runChecks(selected, ctx);
  // Tester #468: --disk already measures and names the command; without it, the panel's cached size may add one warn line.
  if (args.flags.disk !== true) {
    for (const nudge of nudges) {
      const line = await nudge(ctx).catch(() => null);
      if (line !== null) results.push(line);
    }
  }
  // Fix advice is doctor's; status keeps its one-line-per-check shape.
  return report(results.map(({ fix: _fix, ...rest }) => rest), args, io, "orca-status-v1", false);
}

/** `orca version`: the CLI's package version. */
export async function runVersion(args: ParsedArgs, io: CommandIo): Promise<number> {
  const checkout = cliCheckout();
  const version = packageVersion(checkout);
  // The build identity this CLI's dist records (scripts/write-build-info.mjs): the commit and bytes a panel loaded.
  const { readBuildInfo } = await import("../service/distStamp.js");
  const build = readBuildInfo(checkout);
  // A dist built before this file existed has no identity to show: the bytes are exactly what they were, not `(null)`.
  const named = build !== null && build.commit !== null;
  const text = named ? `${build!.commit!.slice(0, 12)}${build!.dirty ? "+dirty" : ""}` : null;
  if (args.global.json) {
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-version-v1", version, ...(text === null ? {} : { build }) } })}\n`);
    return 0;
  }
  io.stdout(text === null ? `orca ${version}\n` : `orca ${version} (${text})\n`);
  return 0;
}
