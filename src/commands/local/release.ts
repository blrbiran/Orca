import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { EntryRejection } from "../../entry/envelope.js";
import { resolveStateDir } from "../../entry/stateDir.js";
import { ServiceRejection } from "../../service/rejection.js";
import { buildReleaseArtifact, currentRelease, listReleases, switchCurrentRelease, verifyReleaseArtifact } from "../../service/release.js";
import { pruneReleases, releasePruneLines } from "../../service/releaseRetention.js";
import { servicePaths } from "../../service/paths.js";
import { readPanelJson } from "../../service/instance.js";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * P0.2 of the 2026-12-06 refactor plan: `orca release build|list|current|verify|use`.
 *
 * A release artifact is the immutable answer to "what build does rollback restore?": the built backend, the built panel,
 * the package and a manifest of file hashes. `use` points the service's deploy slot at a verified artifact, so a
 * rollback is `orca release use <previous>` plus `orca panel restart`. Nothing here touches the checkout's sources.
 *
 * The release root is `<panel dir>/releases` (ORCA_PANEL_DIR honoured), so it lives beside the service's own files, not
 * in the repository. Rule 17: tests redirect ORCA_PANEL_DIR.
 */

export function releaseRoot(env: NodeJS.ProcessEnv): string {
  const panelDir = env.ORCA_PANEL_DIR;
  if (panelDir !== undefined && panelDir.length > 0) return join(panelDir, "releases");
  return join(env.HOME ?? homedir(), ".orca", "panel", "releases");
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

export async function runReleaseUse(args: ParsedArgs, io: CommandIo): Promise<number> {
  const requested = typeof args.flags.artifact === "string" ? args.flags.artifact : undefined;
  if (requested === undefined) throw new EntryRejection("release-artifact-required", "orca release use needs --artifact <dir or current|previous>");
  const root = releaseRoot(io.env);
  const target = requested === "current" || requested === "previous"
    ? (() => { const link = join(root, requested); return existsSync(link) ? readFileSync(link, "utf8").trim() : null; })()
    : requested;
  if (target === null) throw new EntryRejection("release-none-current", `there is no '${requested}' release under ${root}`);
  try {
    // The live store is the one this CLI would talk to, resolved the same way `orca store restore` resolves it
    // (`--control-state-dir`, then panel.json, then the projects file, then the default root). A guessed path would
    // silently skip the schema check against the store that is actually open.
    const switched = switchCurrentRelease(root, target, { liveStoreStateDir: liveStoreStateDir(args, io) });
    const pruned = pruneReleases(root, releaseRefs(io.env));
    if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-release-use-v1", ...switched, pruned } })}\n`); return 0; }
    io.stdout(`current -> ${switched.current}${switched.previous === null ? "" : ` (previous ${switched.previous})`}\nrun: orca panel restart\n`);
    for (const line of releasePruneLines(pruned)) io.stdout(`${line}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ServiceRejection) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}