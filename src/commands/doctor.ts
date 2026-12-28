import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { connect } from "node:net";
import { contextOf, envOf, report, runChecks, STATUS_CHECKS, type Check, type CheckContext, type StatusCheck } from "./status.js";
import type { LocalIo, LocalResult, ParsedArgs } from "./types.js";
import { storageIdentifier, storageRefusalMessage } from "./storageIdentifier.js";
import { groupCommands } from "./groupCommands.js";
import { shellQuote } from "../shared/sessionCleanupCommand.js";
import { isoTime } from "./domains/format.js";

/**
 * CLI v2 spec §8: `orca doctor` -- status's checks plus slower ones, and one line per failure saying what to do.
 * Read-only like status: it names a fix, it never applies one.
 */

/** The agent CLIs' directories the agents table needs on the service's PATH (what `orca panel install` computes). */
export async function agentPathCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { servicePaths } = await import("../service/paths.js");
  const { readServiceConfig } = await import("../service/files.js");
  const { missingAgentPathDirs } = await import("../service/config.js");
  const paths = servicePaths(ctx.env);
  if (!existsSync(paths.configFile)) return { level: "warn", subject: "agent-path", fact: `no service installed (no ${paths.configFile}); nothing to compare` };
  const config = readServiceConfig(paths);
  const missing = missingAgentPathDirs(config, ctx.env.PATH ?? "");
  if (missing.length > 0) {
    return { level: "fail", subject: "agent-path", fact: `the service PATH in ${paths.configFile} lacks ${missing.join(", ")}, which the agents table needs`, fix: "orca panel restart (it reads the PATH from your login shell again)" };
  }
  return { level: "ok", subject: "agent-path", fact: `the service PATH reaches every agent the table names` };
}

/**
 * Rule 17's modes for what Orca writes under ~/.orca: the directory itself and its entries one level down (control,
 * panel, person, agents.json, …), directories 0700 and files 0600. Dot-entries (a person's own git, say) are not Orca's.
 * Named, never changed: they are the person's.
 */
export async function orcaModesCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { orcaRoot } = await import("./local/release.js");
  const root = orcaRoot(ctx.env);
  if (!existsSync(root)) return { level: "ok", subject: "orca-modes", fact: `no ${root}` };
  const open: { dirs: string[]; files: string[] } = { dirs: [], files: [] };
  for (const path of [root, ...readdirSync(root).filter((name) => !name.startsWith(".")).sort().map((name) => join(root, name))]) {
    const stat = lstatSync(path);
    if ((stat.mode & 0o077) === 0) continue;
    if (stat.isDirectory()) open.dirs.push(path);
    else if (stat.isFile()) open.files.push(path);
  }
  if (open.dirs.length + open.files.length === 0) return { level: "ok", subject: "orca-modes", fact: `${root}: directories 0700, files 0600` };
  const fixes = [...(open.dirs.length > 0 ? [`chmod 700 ${open.dirs.join(" ")}`] : []), ...(open.files.length > 0 ? [`chmod 600 ${open.files.join(" ")}`] : [])];
  return { level: "warn", subject: "orca-modes", fact: `open to group or others: ${[...open.dirs, ...open.files].join(", ")}`, fix: fixes.join("; ") };
}

const isSocket = (path: string): boolean => { try { return lstatSync(path).isSocket(); } catch { return false; } };

/** True when something accepts a connection on the socket; false on ECONNREFUSED (no listener: a stale file). */
const listening = (path: string): Promise<boolean> => new Promise((resolve) => {
  const socket = connect(path);
  socket.setTimeout(2_000, () => { socket.destroy(); resolve(true); });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "ECONNREFUSED" && error.code !== "ENOENT"));
});

/** Control sockets under the control root and the service's panel.json that no panel listens on. */
export async function staleSocketsCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { controlRoot } = await import("../panel/controlOptions.js");
  const { CONTROL_SOCKET_NAME } = await import("../panel/controlSocketPath.js");
  const { servicePaths } = await import("../service/paths.js");
  const { readPanelJson } = await import("../service/instance.js");
  const root = controlRoot(ctx.env);
  const candidates = new Set<string>();
  let entries: string[] = [];
  try { entries = readdirSync(root).sort(); } catch { entries = []; }
  for (const name of entries) candidates.add(join(root, name, CONTROL_SOCKET_NAME));
  const panel = readPanelJson(servicePaths(ctx.env).panelJson);
  if (panel.kind === "valid" && panel.body.socketPath !== null) candidates.add(panel.body.socketPath);
  const stale: string[] = [];
  for (const path of candidates) if (isSocket(path) && !(await listening(path))) stale.push(path);
  if (stale.length === 0) return { level: "ok", subject: "stale-sockets", fact: `none under ${root}` };
  return { level: "fail", subject: "stale-sockets", fact: `no panel listens on ${stale.join(", ")}`, fix: `start the panel that owns it (it replaces the file), or rm ${stale.join(" ")}` };
}

const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * Issue 92: the ccloop bin a panel would start with exists. A panel without one boots with no execution port. The
 * environment is the installed service's when there is one (launchd hands it that, not this shell's), and the
 * installed package resolves from that service's entry, the way the panel process resolves it; otherwise this shell
 * and this checkout.
 */
export async function ccloopBinCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { servicePaths } = await import("../service/paths.js");
  const { readServiceConfig } = await import("../service/files.js");
  const { CcloopNotInstalled, installedCcloopBin } = await import("../control/ccloopBin.js");
  const paths = servicePaths(ctx.env);
  const service = existsSync(paths.configFile) ? readServiceConfig(paths) : null;
  const env: NodeJS.ProcessEnv = service?.env ?? ctx.env;
  const whose = service === null ? "this shell" : `the service (${paths.configFile})`;
  const named = env.ORCA_CCLOOP_BIN;
  if (named !== undefined) {
    if (named.length === 0) return { level: "fail", subject: "ccloop-bin", fact: `ORCA_CCLOOP_BIN is empty in ${whose}: its panel has no execution port`, fix: "unset ORCA_CCLOOP_BIN to use the installed ccloop, or point it at a ccloop build's dist/cli.js" };
    if (!isFile(named)) return { level: "fail", subject: "ccloop-bin", fact: `ORCA_CCLOOP_BIN=${named} in ${whose} is not a file: its panel has no execution port`, fix: "point ORCA_CCLOOP_BIN at a ccloop build's dist/cli.js, or unset it to use the installed ccloop" };
    return { level: "ok", subject: "ccloop-bin", fact: `${named} (ORCA_CCLOOP_BIN in ${whose})` };
  }
  try {
    return { level: "ok", subject: "ccloop-bin", fact: `${installedCcloopBin(service?.entry ?? join(ctx.checkout, "package.json"))} (the installed ccloop; ORCA_CCLOOP_BIN unset in ${whose})` };
  } catch (error) {
    if (!(error instanceof CcloopNotInstalled)) throw error;
    return { level: "fail", subject: "ccloop-bin", fact: error.message, fix: "npm install in the Orca checkout, then orca panel restart" };
  }
}

/**
 * Tester #375: an omp phase that waits for an unreachable MCP server records the warning on its transcript entry, and
 * Orca stores the listing on the run. This reads those stored listings -- no network probe, no profile parsing, no write
 * -- and names the newest warning, so "why was this phase slow" does not require finding a per-call stderr.log by hand.
 */
export async function agentWarningsCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); }
  catch { return { level: "ok", subject: "agent-warnings", fact: "no control state directory found; nothing stored to read" }; }
  const file = join(stateDir, "control.sqlite");
  if (!existsSync(file)) return { level: "ok", subject: "agent-warnings", fact: `no control store at ${file} yet` };
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    let rows: Array<{ id: unknown; body: unknown }>;
    try { rows = db.prepare("SELECT id, body FROM runs WHERE body LIKE '%\"warnings\"%' ORDER BY rowid DESC LIMIT 50").all() as typeof rows; }
    catch { return { level: "ok", subject: "agent-warnings", fact: `no readable runs in ${file}` }; }
    const found: Array<{ runId: string; warning: string }> = [];
    for (const row of rows) {
      try {
        const body = JSON.parse(String(row.body)) as { transcripts?: { entries?: Array<{ warnings?: unknown }> } };
        for (const entry of body.transcripts?.entries ?? []) {
          if (!Array.isArray(entry.warnings)) continue;
          for (const warning of entry.warnings) if (typeof warning === "string" && warning.length > 0) found.push({ runId: String(row.id), warning });
        }
      } catch { /* an unreadable run body is named by the run views, not here */ }
    }
    if (found.length === 0) return { level: "ok", subject: "agent-warnings", fact: `no stored agent phase reported a launch warning (${file})` };
    const latest = found[0]!;
    return { level: "warn", subject: "agent-warnings",
      fact: `${found.length} stored launch warning${found.length === 1 ? "" : "s"}; newest in ${latest.runId}: ${latest.warning}`,
      fix: "check the agent profile's MCP servers and disable the unreachable one (omp: its profile/config); a phase waits for it even when the task does not use MCP" };
  } finally { db.close(); }
}

/** Tester #469: the most artifact rows one doctor run stats (one lstat each, no hashing), so the check stays bounded. */
export const ARTIFACT_INTEGRITY_ROW_CAP = 500_000;

/**
 * Tester #469 (spec 2026-11-24-artifact-integrity-design.md, revision): artifact rows whose `data` file is gone, counted
 * before a view has to show one as missing. Read-only: the store is opened read-only with gc's busy timeout, each row is
 * one lstat (no hashing), at most ARTIFACT_INTEGRITY_ROW_CAP rows. It repairs nothing -- the bytes are gone.
 */
export async function artifactIntegrityCheck(ctx: CheckContext): Promise<StatusCheck> {
  const { discoverSocketPath } = await import("../entry/discovery.js");
  let stateDir: string;
  try { stateDir = dirname(discoverSocketPath({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) })); }
  catch { return { level: "ok", subject: "artifact-integrity", fact: "no control state directory found; nothing stored to check" }; }
  const file = join(stateDir, "control.sqlite");
  if (!existsSync(file)) return { level: "ok", subject: "artifact-integrity", fact: `no control store at ${file} yet` };
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    let rows: Array<{ id: unknown }>;
    try { rows = db.prepare("SELECT id FROM artifacts ORDER BY rowid LIMIT ?").all(ARTIFACT_INTEGRITY_ROW_CAP + 1) as typeof rows; }
    catch { return { level: "ok", subject: "artifact-integrity", fact: `no readable artifacts table in ${file}` }; }
    const capped = rows.length > ARTIFACT_INTEGRITY_ROW_CAP;
    const missing: string[] = [];
    for (const row of rows.slice(0, ARTIFACT_INTEGRITY_ROW_CAP)) {
      const id = String(row.id);
      // An id that is not one path segment is not a stored artifact's; it is not stat'ed outside artifacts/.
      if (id.length === 0 || id.includes("/") || id === "." || id === "..") continue;
      try { lstatSync(join(stateDir, "artifacts", id, "data")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") missing.push(id); }
    }
    const checked = `${Math.min(rows.length, ARTIFACT_INTEGRITY_ROW_CAP)} artifact rows${capped ? ` (the first ${ARTIFACT_INTEGRITY_ROW_CAP}; more exist)` : ""}`;
    if (missing.length === 0) return { level: "ok", subject: "artifact-integrity", fact: `${checked}, each with its data file (${file})` };
    const gone = new Set(missing);
    let reports = 0;
    try {
      for (const row of db.prepare("SELECT body FROM outbox WHERE kind='report'").all() as Array<{ body: unknown }>) {
        try { if (gone.has(String((JSON.parse(String(row.body)) as { source?: { artifactId?: unknown } }).source?.artifactId))) reports += 1; } catch { /* named by the run views */ }
      }
    } catch { /* an older store without an outbox counts no reports */ }
    return { level: "warn", subject: "artifact-integrity",
      fact: `${checked}: ${missing.length} without their data file (${reports} of them a run's report), e.g. ${missing.slice(0, 5).join(", ")}`,
      // Tester #724/#727: the rows are the exit, not the groups (usually archived already): gc plans every row whose
      // bytes are gone, whoever names it, and the panel removes them itself once a day (spec 2026-12-19 R2.9).
      fix: "the bytes are gone and Orca cannot restore them; group show and run show mark those runs \"evidence missing\". The panel removes these rows within a day of running; orca gc --include-artifacts --apply removes them now. Never delete under artifacts/ by hand (README: Troubleshooting)" };
  } finally { db.close(); }
}

export const DOCTOR_CHECKS: readonly Check[] = [...STATUS_CHECKS, agentPathCheck, orcaModesCheck, staleSocketsCheck, ccloopBinCheck, agentWarningsCheck, artifactIntegrityCheck];

/**
 * Tester #670 residue: the store a storage check reads is the one every local command resolves (entry/stateDir.ts:
 * --control-state-dir, else the service's panel.json, the projects file, the control root). Resolution only reads files
 * and lstat's sockets; it never connects. A resolution refusal (a broken panel.json, several sockets) is that check's
 * unknown, never an ok.
 */
async function storageScope(ctx: CheckContext, subject: string): Promise<string | StatusCheck> {
  const { resolveStateDir } = await import("../entry/stateDir.js");
  try { return resolveStateDir({ stateDirFlag: ctx.stateDirFlag, env: envOf(ctx) }); }
  catch (error) { return { level: "warn", subject, fact: `unknown: cannot resolve the control state directory (${(error as Error).message}); pass --control-state-dir <dir>` }; }
}

/**
 * The orphan summary (warn, never fail). It uses the common classifier without activity queries or discovery, so a person
 * learns there are groups no project owns, without a healthy install being marked broken. A missing/invalid projects
 * file is "cannot classify", never "every group is an orphan".
 */
export async function orphanGroupsCheck(ctx: CheckContext): Promise<StatusCheck> {
  const subject = "orphan-groups";
  const stateDir = await storageScope(ctx, subject);
  if (typeof stateDir !== "string") return stateDir;
  const { readOrphanSummary, orphanProjectsFileFor, scopedOrphanRefusal } = await import("../control/orphans.js");
  const { StorageInspectionRefusal } = await import("../control/storageInspection.js");
  try {
    const { orphans, unplaceable } = readOrphanSummary(stateDir, orphanProjectsFileFor(ctx.env));
    const dates = await orphanReclaimDates(stateDir);
    const scope = shellQuote(stateDir);
    const preview = `orca gc --orphans --control-state-dir ${scope} --json`;
    if (orphans.length === 0 && unplaceable === 0) {
      if (dates.unknown === true) return { level: "warn", subject, fact: `no orphan or unplaceable groups in the configured registry${dates.text}; see ${preview}` };
      if (!dates.hasGroups) return { level: "ok", subject, fact: "no orphan or unplaceable groups" };
      return { level: "warn", subject, fact: `no orphan or unplaceable groups in the configured registry; the recorded automatic reclaim registry has a different outlook${dates.text}; see ${preview}` };
    }
    const archived = orphans.filter(group => group.archived).length;
    const ids = orphans.slice(0, 5).map(group => storageIdentifier(group.groupId)).join(", ");
    return { level: "warn", subject,
      fact: `${orphans.length} orphan groups (${archived} archived), ${unplaceable} group diagnostics${ids === "" ? "" : `, e.g. ${ids}`}; see orca group orphans --details --control-state-dir ${scope}${dates.text}; automatic preview: ${preview}` };
  } catch (error) {
    const detail = error instanceof StorageInspectionRefusal ? storageRefusalMessage(error) : scopedOrphanRefusal(error).message;
    return { level: "warn", subject, fact: `unknown: cannot classify orphans (${detail})` };
  }
}

/**
 * #670: the earliest age threshold and row-based holds using the recorded registry. This is not the pass's
 * filesystem, dependency-batch or live pin observation. The explicit automatic preview reports its own scope.
 */
async function orphanReclaimDates(stateDir: string): Promise<{ text: string; hasGroups: boolean; unknown?: true }> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const { readAutoState } = await import("../control/orphanMeta.js");
    const { orphanSettingsOf, recordedRegistry, registryKeysOf } = await import("../control/orphanGc.js");
    const { orphanOutlook } = await import("../control/orphanReclaim.js");
    const db = new DatabaseSync(join(stateDir, "control.sqlite"), { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=5000"); // the panel may be writing
      const { ttlDays, hold: holds } = orphanSettingsOf(db);
      if (ttlDays === "off") return { text: "; automatic reclaim is off", hasGroups: false };
      const { seen } = readAutoState(db), registry = recordedRegistry(db);
      if (registry === null || Object.keys(seen).length === 0) return { text: "", hasGroups: false };
      const outlook = orphanOutlook(db, seen, ttlDays, registryKeysOf(registry.path).keys, holds);
      const due = outlook.flatMap((entry) => ("notBefore" in entry ? [entry] : [])), held = outlook.flatMap((entry) => ("held" in entry ? [entry] : []));
      const more = (count: number) => (count > 3 ? ` and ${count - 3} more` : "");
      const shown = due.slice(0, 3);
      const listed = shown.map((entry) => `${storageIdentifier(entry.groupId)} not before ${isoTime(entry.notBefore).slice(0, 10)}`).join(", ");
      // #727: the hold command names the groups listed, not a `<group>` placeholder.
      const hold = groupCommands("orca orchestration set --orphan-hold", shown.map((entry) => storageIdentifier(entry.groupId)));
      const kept = held.slice(0, 3).map((entry) => `${storageIdentifier(entry.groupId)} (${entry.held})`).join(", ");
      return { hasGroups: outlook.length > 0,
        text: `${due.length === 0 ? "" : `; automatic reclaim may delete ${listed}${more(due.length)} (lower bound, not a deletion forecast) (keep one: ${hold})`}${held.length === 0 ? "" : `; automatic reclaim keeps ${kept}${more(held.length)}`}` };
    } finally { db.close(); }
  } catch (error) { return { text: `; automatic reclaim dates unknown (${(error as { code?: unknown }).code ?? (error as Error).message})`, hasGroups: false, unknown: true }; }
}

/**
 * SQLite foreign-key integrity (fail only on a real violation). `PRAGMA foreign_key_check` names every row whose parent
 * is absent. A store that cannot be read is reported as UNKNOWN (warn), never ok: "we could not check" must not read as
 * "there is nothing wrong". No no-FK census is included in this slice.
 */
export async function controlReferencesCheck(ctx: CheckContext): Promise<StatusCheck> {
  const subject = "control-references";
  const stateDir = await storageScope(ctx, subject);
  if (typeof stateDir !== "string") return stateDir;
  const { inspectControlStore, StorageInspectionRefusal } = await import("../control/storageInspection.js");
  try {
    return inspectControlStore(stateDir, db => {
      let count = 0;
      let usageOnly = true;
      const examples: string[] = [];
      const check = db.prepare("PRAGMA main.foreign_key_check");
      check.setReadBigInts(true);
      for (const row of check.iterate()) {
        count++;
        if (String(row.table) !== "usage_events" || String(row.parent) !== "runs") usageOnly = false;
        if (examples.length < 5) examples.push(`${storageIdentifier(String(row.table))}#${row.rowid ?? "?"} -> ${storageIdentifier(String(row.parent))} (FK ${row.fkid})`);
      }
      if (count === 0) return { level: "ok", subject, fact: "0 violations of declared SQLite foreign keys" };
      return { level: "fail", subject,
        fact: `${count} SQLite foreign-key violation${count === 1 ? "" : "s"}: ${examples.join(", ")}${count > examples.length ? `, and ${count - examples.length} more` : ""}`,
        // Spec 2026-12-18-orphan-gc-design.md R4.6: a usage event whose run is gone is removed at the panel's next open.
        fix: usageOnly ? "the panel removes usage events whose run is gone when it next opens the store (orca panel restart)"
          : "inspect the named rows and verify available backups; do not delete rows by hand" };
    });
  } catch (error) {
    const detail = error instanceof StorageInspectionRefusal ? ` (${storageRefusalMessage(error)})` : "";
    return { level: "warn", subject, fact: `unknown: cannot check declared foreign keys${detail}` };
  }
}

/** #670 Slot A: only these checks run in --storage mode; the default doctor is unchanged. */
export const STORAGE_CHECKS: readonly Check[] = [orphanGroupsCheck, controlReferencesCheck];

export async function runDoctor(args: ParsedArgs, io: LocalIo, checks: readonly Check[] = DOCTOR_CHECKS): Promise<LocalResult> {
  if (args.flags.storage === true) {
    // The default checks and even contextOf() can talk to the service or the panel socket. The storage mode never does:
    // each check only resolves the state directory (storageScope) and reads its store.
    const { controlStateDir } = args.global;
    const ctx: CheckContext = { env: io.env, checkout: io.cwd, ...(controlStateDir === undefined ? {} : { stateDirFlag: controlStateDir }) };
    return report(await runChecks(STORAGE_CHECKS, ctx), "orca-doctor-v1", true);
  }
  return report(await runChecks(checks, await contextOf(args, io)), "orca-doctor-v1", true);
}
