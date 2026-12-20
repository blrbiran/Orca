import { existsSync, readFileSync, statSync, statfsSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { EntryRejection } from "../../entry/envelope.js";
import { resolveStateDir } from "../../entry/stateDir.js";
import { ServiceRejection } from "../../service/rejection.js";
import { buildReleaseArtifact, currentRelease, listReleases, switchCurrentRelease, verifyReleaseArtifact } from "../../service/release.js";
import { newestRelease, pruneReleases, releasePruneLines } from "../../service/releaseRetention.js";
import { servicePaths } from "../../service/paths.js";
import { manifestPathFor, snapshotStore } from "../../control/storeSnapshot.js";
import { pruneStoreCopies } from "../../control/ownedStorage.js";
import { formatBytes } from "../../control/diskUsage.js";
import { readPanelJson } from "../../service/instance.js";
import { identifyPanel } from "../../service/identify.js";
import { spawn } from "node:child_process";
import { resolve as resolvePath } from "node:path";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * P0.2 of the 2026-12-06 refactor plan: `orca release build|list|current|verify|use`.
 *
 * A release artifact is the immutable answer to "what build does rollback restore?": the built backend, the built panel,
 * the package and a manifest of file hashes. `use` points the service's deploy slot at a verified artifact, so a
 * rollback is `orca release use --artifact previous`, which also restarts a running panel (one-build spec 2026-12-20 D2'). Nothing here touches the checkout's sources.
 *
 * The release root is `<panel dir>/releases` (ORCA_PANEL_DIR honoured), so it lives beside the service's own files, not
 * in the repository. Rule 17: tests redirect ORCA_PANEL_DIR.
 */

/** The Orca root, `~/.orca` of the HOME the command runs under. */
export function orcaRoot(env: NodeJS.ProcessEnv): string {
  return join(env.HOME !== undefined && env.HOME.length > 0 ? env.HOME : homedir(), ".orca");
}

export function releaseRoot(env: NodeJS.ProcessEnv): string {
  const panelDir = env.ORCA_PANEL_DIR;
  if (panelDir !== undefined && panelDir.length > 0) return join(panelDir, "releases");
  return join(orcaRoot(env), "panel", "releases");
}

/**
 * Owned-storage spec rev2 R2.1: what may still execute a release besides current/previous -- the installed service's
 * entry (run.sh execs it) and the running panel's checkout. Unreadable files name nothing (and protect nothing).
 */
function releaseRefs(env: NodeJS.ProcessEnv): { serviceEntry: string | null; panelCheckout: string | null } {
  const paths = servicePaths(env);
  let serviceEntry: string | null = null;
  try { const entry = (JSON.parse(readFileSync(paths.configFile, "utf8")) as { entry?: unknown }).entry; serviceEntry = typeof entry === "string" ? entry : null; } catch { /* none installed */ }
  const panel = readPanelJson(paths.panelJson);
  return { serviceEntry, panelCheckout: panel.kind === "valid" ? panel.body.checkout ?? null : null };
}

/** Where the live control store is, or undefined when it cannot be resolved (then the schema check has nothing to compare). */
function liveStoreStateDir(args: ParsedArgs, io: CommandIo): string | undefined {
  if (args.global.controlStateDir !== undefined) return args.global.controlStateDir;
  try { return resolveStateDir({ stateDirFlag: args.global.controlStateDir, env: io.env }); }
  catch { return undefined; }
}

function checkout(env: NodeJS.ProcessEnv): string {
  // ORCA_SERVICE_CHECKOUT is the same override `orca panel install` uses; without it, this build's own checkout (the
  // module lives at `<checkout>/dist/commands/local/release.js` once built, so three levels up is the root).
  if (env.ORCA_SERVICE_CHECKOUT !== undefined && env.ORCA_SERVICE_CHECKOUT.length > 0) return env.ORCA_SERVICE_CHECKOUT;
  return dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
}

export async function runReleaseBuild(args: ParsedArgs, io: CommandIo): Promise<number> {
  try {
    const result = buildReleaseArtifact(checkout(io.env), releaseRoot(io.env));
    const pruned = pruneReleases(releaseRoot(io.env), { ...releaseRefs(io.env), justWritten: result.dir });
    if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-build-v1", ...result, pruned } })}\n`); return 0; }
    io.stdout(`built artifact ${result.dir} (commit ${result.manifest.commit?.slice(0, 12) ?? "none"}, ${Object.keys(result.manifest.files).length} files)\n`);
    // Release-shared-files spec 2026-12-20 R5: what this release costs on disk beyond the release before it.
    if (result.shared !== null) io.stdout(`shares ${result.shared.files} files (${formatBytes(result.shared.bytes)}) with ${result.shared.base}\n`);
    for (const line of releasePruneLines(pruned)) io.stdout(`${line}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ServiceRejection) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}

export async function runReleaseList(args: ParsedArgs, io: CommandIo): Promise<number> {
  const rows = listReleases(releaseRoot(io.env));
  if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-list-v1", releases: rows } })}\n`); return 0; }
  if (rows.length === 0) { io.stdout(`no release artifacts under ${releaseRoot(io.env)}; run: npm run build && orca release build\n`); return 0; }
  for (const row of rows) io.stdout(`${row.current ? "* " : "  "}${row.name}\n`);
  return 0;
}

export async function runReleaseCurrent(args: ParsedArgs, io: CommandIo): Promise<number> {
  const current = currentRelease(releaseRoot(io.env));
  if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-current-v1", current } })}\n`); return 0; }
  io.stdout(current === null ? `no release is marked current under ${releaseRoot(io.env)}\n` : `${current}\n`);
  return 0;
}

export async function runReleaseVerify(args: ParsedArgs, io: CommandIo): Promise<number> {
  const target = typeof args.flags.artifact === "string" ? args.flags.artifact : currentRelease(releaseRoot(io.env));
  if (target === null) { throw new EntryRejection("release-none-current", "no artifact is current and no --artifact was given"); }
  try {
    const manifest = verifyReleaseArtifact(target);
    if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-verify-v1", artifact: target, manifest } })}\n`); return 0; }
    io.stdout(`ok: ${target} matches its manifest (${Object.keys(manifest.files).length} files, commit ${manifest.commit?.slice(0, 12) ?? "none"})\n`);
    return 0;
  } catch (error) {
    if (error instanceof ServiceRejection) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}

/**
 * One-build spec 2026-12-20 D2' (§9): the restart a switch runs. The switched-to build's own `panel restart`, as a child
 * under this node with this environment, so the deployed build renders its own service files; its output goes to stderr
 * (a `--json` answer stays one envelope). A seam: tests assert the argv and env and never spawn.
 */
export type RestartChild = (argv: { node: string; entry: string; args: string[] }, env: NodeJS.ProcessEnv, stderr: (text: string) => void) => Promise<number>;
const spawnRestart: RestartChild = ({ node, entry, args }, env, stderr) => new Promise((settle) => {
  const child = spawn(node, [entry, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk: Buffer) => stderr(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => stderr(chunk.toString("utf8")));
  child.on("error", (error) => { stderr(`${error.message}\n`); settle(127); });
  child.on("close", (code) => settle(code ?? 1));
});
export interface ReleaseUseSeams { restart?: RestartChild }
type RestartOutcome = { ran: true; exitCode: number } | { ran: false; reason: "no-restart" | "panel-not-running" | "panel-runs-it" };

export async function runReleaseUse(args: ParsedArgs, io: CommandIo, seams: ReleaseUseSeams = {}): Promise<number> {
  const requested = typeof args.flags.artifact === "string" ? args.flags.artifact : undefined;
  if (requested === undefined) throw new EntryRejection("release-artifact-required", "orca release use needs --artifact <dir or newest|current|previous>");
  const root = releaseRoot(io.env);
  // One-build spec 2026-12-20 D3: `newest` is the retention rule's own order (packaging time), so a deploy needs no path
  // copied from `release build`'s output.
  const target = requested === "newest" ? newestRelease(root)
    : requested === "current" || requested === "previous"
    ? (() => { const link = join(root, requested); return existsSync(link) ? readFileSync(link, "utf8").trim() : null; })()
    : requested;
  if (target === null) throw new EntryRejection("release-none-current", `there is no '${requested}' release under ${root}`);
  // The live store is the one this CLI would talk to, resolved the same way `orca store restore` resolves it
  // (`--control-state-dir`, then panel.json, then the projects file, then the default root). A guessed path would
  // silently skip the schema check against the store that is actually open.
  const stateDir = liveStoreStateDir(args, io);
  const skipSnapshot = args.flags["skip-store-snapshot"] === true;
  try {
    // Release-snapshot spec 2026-12-19 rev2 (#725): the switch snapshots the live store itself (after its checks,
    // before the pointers move), so the deploy procedure needs no named backup and a rollback knows its snapshot.
    let taken = null as string | null;
    const snapshot = stateDir === undefined || skipSnapshot || !existsSync(join(stateDir, "control.sqlite")) ? undefined
      : () => (taken = takeSwitchSnapshot(stateDir, target));
    let switched: ReturnType<typeof switchCurrentRelease>;
    try {
      switched = switchCurrentRelease(root, target, { ...(stateDir === undefined ? {} : { liveStoreStateDir: stateDir }), ...(snapshot === undefined ? {} : { snapshot }) });
    } catch (error) {
      // Store-copies spec 2026-12-20 R6 (rev2 review S1): a switch that failed after its snapshot records nothing, so the
      // snapshot would hold one of the two release-switch slots a rollback's hint relies on. It goes.
      if (taken !== null) for (const path of [taken, manifestPathFor(taken)]) { try { unlinkSync(path); } catch { /* best effort */ } }
      throw error;
    }
    const pruned = pruneReleases(root, releaseRefs(io.env));
    // R6: the one retention rule, never the two snapshots this switch names (the rollback hint's and its own).
    const prunedSnapshots = stateDir === undefined || switched.storeSnapshot === null ? { removed: [], failed: [] }
      : pruneStoreCopies(stateDir, { protect: [switched.storeSnapshot, switched.rollbackRestore?.snapshot] });
    const restoreHint = switched.rollbackRestore === null || stateDir === undefined ? null : rollbackRestoreHint(stateDir, switched.rollbackRestore);
    // D2': the switch is the deploy. A panel that answers and does not already run the switched-to release is restarted
    // on it; a stopped one (or none) is left alone; --no-restart leaves it to `orca panel restart`.
    let restart: RestartOutcome;
    if (args.flags["no-restart"] === true) restart = { ran: false, reason: "no-restart" };
    else {
      const identity = await identifyPanel(servicePaths(io.env).panelJson);
      if (!identity.answering) restart = { ran: false, reason: "panel-not-running" };
      else if (identity.panel.checkout !== undefined && resolvePath(identity.panel.checkout) === resolvePath(switched.current)) restart = { ran: false, reason: "panel-runs-it" };
      else restart = { ran: true, exitCode: await (seams.restart ?? spawnRestart)(
        { node: process.execPath, entry: join(switched.current, "dist", "cli.js"), args: ["panel", "restart"] }, io.env, io.stderr) };
    }
    const failed = restart.ran && restart.exitCode !== 0;
    if (failed) io.stderr(`orca release use: the release is switched, but its panel restart exited ${(restart as { exitCode: number }).exitCode}; run: orca panel restart\n`);
    if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-use-v1", ...switched, restoreHint, pruned, prunedSnapshots, restart } })}\n`); return failed ? 1 : 0; }
    io.stdout(`current -> ${switched.current}${switched.previous === null ? "" : ` (previous ${switched.previous})`}\n`);
    io.stdout(switched.storeSnapshot !== null ? `store snapshot: ${switched.storeSnapshot}\n`
      : skipSnapshot ? "store snapshot: skipped (--skip-store-snapshot)\n"
      : stateDir === undefined || !existsSync(join(stateDir, "control.sqlite")) ? "store snapshot: none (no control store found)\n" : "");
    if (restoreHint !== null) io.stdout(`${restoreHint}\n`);
    if (restart.ran) io.stdout(restart.exitCode === 0 ? `panel restarted on ${switched.current}\n` : "run: orca panel restart\n");
    else if (restart.reason !== "panel-runs-it") io.stdout("run: orca panel restart\n");
    for (const line of releasePruneLines(pruned)) io.stdout(`${line}\n`);
    for (const failure of prunedSnapshots.failed) io.stdout(`could not remove ${failure.path}: ${failure.error}\n`);
    return failed ? 1 : 0;
  } catch (error) {
    if (error instanceof ServiceRejection) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}

/** R2: the switch's snapshot; a failure refuses the switch and says how much room there is and how to switch anyway. */
function takeSwitchSnapshot(stateDir: string, target: string): string {
  try { return snapshotStore(stateDir, stateDir, { reason: "release-switch" }).path; }
  catch (error) {
    let room = "";
    try {
      const fs = statfsSync(stateDir), store = statSync(join(stateDir, "control.sqlite")).size;
      room = `; ${formatBytes(fs.bavail * fs.bsize)} free in ${stateDir}, the store is ${formatBytes(store)}`;
    } catch { /* the numbers are help, not the refusal */ }
    throw new EntryRejection("release-store-snapshot-failed",
      `could not snapshot the control store before switching (${error instanceof Error ? error.message : String(error)})${room}; nothing was switched. To switch without a snapshot: orca release use --artifact ${target} --skip-store-snapshot`);
  }
}

/** R4: the one-step rollback's restore, addressed to the same store (re-review S3), with what it costs. */
function rollbackRestoreHint(stateDir: string, restore: { snapshot: string; at: string }): string {
  return `if the panel refuses the store after restart (a newer release wrote records this one cannot read): orca panel stop && `
    + `orca store restore --control-state-dir ${stateDir} --from ${restore.snapshot} --force --panel-stopped && orca panel start`
    + ` -- the store as it was before ${restore.at}; work done since then is set aside in control.sqlite.replaced-<ms>`;
}
