import { join } from "node:path";
import { realpathSync } from "node:fs";
import { EntryRejection } from "../../entry/envelope.js";
import { resolveStateDirOrRefuse } from "../../entry/stateDir.js";
import { gcControl, GcRefusal, type GcResult } from "../../control/gc.js";
import { formatBytes } from "../../control/diskUsage.js";
import type { ArtifactReclaimResult } from "../../control/artifactReclaim.js";
import type { RecordPruneDryRun } from "../../control/recordPrune.js";
import { DISPATCHED_RUN_ENV } from "../../control/commandClient.js";
import { printResponse } from "../output.js";
import { projectsFilePath, readProjectsFile } from "../../control/projectsFile.js";
import type { CommandIo, ParsedArgs } from "../types.js";
import type { OrphanGcOptions, OrphanGcResult } from "../../control/orphanGc.js";
import { shellQuote } from "../../shared/sessionCleanupCommand.js";
import { groupCommands } from "../groupCommands.js";
import { isoTime } from "../domains/format.js";

/**
 * Issue #366: `orca gc` is the CLI half of the retention policy -- a local command (it needs no panel answer) that
 * reads the control store READ-ONLY and removes only the two per-run roots, so it works with the panel running. The
 * state directory is resolved by `entry/stateDir.ts` (`--control-state-dir`, the service's `panel.json`, the projects
 * file, `<ORCA_CONTROL_DIR>/panel`, the single socket under the root); `ORCA_CONTROL_DIR` is the control root above it.
 */

function repoResolver(io: CommandIo): (repoId: string) => string | null {
  const read = readProjectsFile(projectsFilePath(io.env));
  if (read.kind !== "valid") return () => null;
  const paths = new Map(read.config.projects.map((project) => [project.id, project.path] as const));
  return (repoId) => paths.get(repoId) ?? null;
}

function integer(args: ParsedArgs, name: string, fallback: number): number {
  const value = args.flags[name];
  return typeof value === "number" ? value : fallback;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Tester #366 follow-up: what the backlog is waiting on, and the one action that clears each reason. */
function nextLines(result: GcResult): string[] {
  const byReason = new Map(result.skippedByReason.map((entry) => [entry.reason, entry] as const));
  const lines: string[] = [];
  const notArchived = byReason.get("group-not-archived");
  if (notArchived !== undefined) {
    const ids = result.skipped.filter((skip) => skip.reason === "group-not-archived" && skip.groupId !== undefined).map((skip) => skip.groupId!);
    lines.push(`  next: ${plural(notArchived.count, "run", "runs")} in ${plural(notArchived.groups, "group", "groups")} ${notArchived.count === 1 ? "is" : "are"} not archived; archive ${notArchived.groups === 1 ? "it" : "them"} first: ${groupCommands("orca group archive", ids)}`);
  }
  const uncleaned = byReason.get("not-cleaned-up");
  if (uncleaned !== undefined) {
    lines.push(`  next: pass --include-uncleaned to plan the ${plural(uncleaned.count, "run", "runs")} whose driver never finished cleaning`);
  }
  const dirty = byReason.get("worktree-dirty");
  if (dirty !== undefined) {
    lines.push(`  next: ${dirty.count === 1 ? "1 worktree is" : `${dirty.count} worktrees are`} dirty; gc never deletes uncommitted work`);
  }
  return lines;
}

/**
 * Tester #468: the artifacts section -- what would go (or went), and what holds the rest, by reason with the bytes each
 * reason keeps, so a small result reads as "held by unarchived groups", not as "gc does not work".
 */
/** Tester #733: the text lists at most this many runs or artifacts per section; --json lists every one. */
const LINES_SHOWN = 20;
function artifactNext(result: ArtifactReclaimResult): string[] {
  const byReason = new Map(result.skippedByReason.map((entry) => [entry.reason, entry] as const));
  const lines: string[] = [];
  const notArchived = byReason.get("group-not-archived");
  if (notArchived !== undefined) {
    const ids = result.skipped.filter((skip) => skip.reason === "group-not-archived" && skip.groupId !== undefined).map((skip) => skip.groupId!);
    lines.push(`    next: ${formatBytes(notArchived.bytes)} held by ${plural(notArchived.groups, "group", "groups")} not archived; archive ${notArchived.groups === 1 ? "it" : "them"} first: ${groupCommands("orca group archive", ids)}`);
  }
  const recent = [byReason.get("too-recent"), byReason.get("group-ended-recently"), byReason.get("group-archived-recently")].filter((entry) => entry !== undefined);
  if (recent.length > 0) lines.push(`    next: ${formatBytes(recent.reduce((sum, entry) => sum + entry.bytes, 0))} held by runs or archives newer than --older-than; a smaller --older-than plans them (--older-than 0 sets no age floor)`);
  if (byReason.has("not-cleaned-up")) lines.push(`    next: pass --include-uncleaned to retire runs whose driver never finished cleaning`);
  if (byReason.has("published-since-panel-start")) lines.push(`    next: the running panel published (or reused) some of these since it started; a later gc after a panel restart can plan them`);
  if (result.scan.incomplete !== null) lines.push(`    nothing planned: a held artifact could not be read (${result.scan.incomplete}); gc never guesses what it names`);
  return lines;
}

function formatArtifacts(result: ArtifactReclaimResult): string[] {
  const lines: string[] = [];
  const verb = result.dryRun ? "would free" : "freed";
  const items = result.dryRun ? result.planned : result.removed;
  lines.push(`artifacts: ${result.planned.length} planned, ${result.removed.length} removed, ${result.skipped.length} kept; ${verb} ${formatBytes(result.bytes)}; ${formatBytes(result.heldBytes)} kept`);
  if (result.skippedByReason.length > 0) {
    lines.push(`  kept by reason: ${result.skippedByReason.map((entry) => `${entry.reason} ${entry.count} (${formatBytes(entry.bytes)}${entry.groups > 0 ? `, ${plural(entry.groups, "group", "groups")}` : ""})`).join(", ")}`);
    lines.push(...artifactNext(result));
  }
  for (const item of items.slice(0, LINES_SHOWN)) lines.push(`  ${result.dryRun ? "would remove" : "removed"} artifact ${item.artifactId} (${formatBytes(item.bytes)}${item.dataMissing === true ? ", data already missing" : ""})`);
  if (items.length > LINES_SHOWN) lines.push(`  ... and ${items.length - LINES_SHOWN} more (--json lists every id)`);
  if (result.scan.unclassified.length > 0) lines.push(`  note: scanned as global holders (this gc does not know them): ${result.scan.unclassified.join(", ")}`);
  return lines;
}

/** Tester #560 §2.6: the records section -- always a plan; the panel's daily pass is the only writer. */
export function formatRecords(result: RecordPruneDryRun): string[] {
  const pass = result.lastPass;
  const last = pass === null ? "never" : pass.completedAt === undefined ? `open since ${isoTime(pass.startedAt)}, ${pass.pruned} pruned so far`
    : `${isoTime(pass.completedAt)}, ${pass.pruned} prompts, ${formatBytes(pass.bytes)}${pass.failure === undefined ? "" : `, failed: ${pass.failure.code}`}`;
  const lines = [
    `records: ${result.prunable} single-call prompts the daily prune would drop (${formatBytes(result.promptBytes)}; at most ${result.firstPass} in one pass); the daily prune is ${result.enabled ? "on" : "off (orca orchestration set --record-prune on)"}; last pass: ${last}`,
  ];
  if (result.skipped.length > 0) lines.push(`  kept by reason: ${result.skipped.map((entry) => `${entry.reason} ${entry.count} (${formatBytes(entry.bytes)})`).join(", ")}`);
  lines.push("  record kinds (rows, bytes):");
  for (const kind of result.kinds) lines.push(`    ${kind.kind} ${kind.rows} ${formatBytes(kind.bytes)}`);
  // Retention-remainder spec §3.1: every table, so a person sees where the file's bytes are and which of them stay for good.
  const db = result.database;
  lines.push(`  database: ${db.pageCount} pages of ${formatBytes(db.pageSize)}, ${db.freePages} free (${formatBytes(db.freeBytes)}), auto_vacuum ${db.autoVacuum}`);
  lines.push("  database tables (rows, bytes, retention):");
  for (const table of db.tables) lines.push(`    ${table.table} ${table.rows} ${table.bytes === null ? "bytes unavailable" : formatBytes(table.bytes)} ${table.retention}`);
  return lines;
}

export function formatGc(result: GcResult & { artifacts?: ArtifactReclaimResult; records?: RecordPruneDryRun }): string {
  const lines: string[] = [];
  lines.push(result.dryRun ? "orca gc: dry run (nothing removed; pass --apply to delete)" : "orca gc: applied");
  if (result.skippedByReason.length > 0) {
    lines.push(`  skipped by reason: ${result.skippedByReason.map((entry) => `${entry.reason} ${entry.count}`).join(", ")}`);
    lines.push(...nextLines(result));
  }
  for (const item of result.dryRun ? result.planned : result.removed) {
    lines.push(`  ${result.dryRun ? "would remove" : "removed"} ${item.kind} ${item.path} (${formatBytes(item.bytes)}${item.worktree ? ", git worktree" : ""}${item.uncleaned === true ? ", driver cleanup incomplete" : ""})`);
  }
  for (const skip of result.skipped.slice(0, LINES_SHOWN)) {
    lines.push(`  skipped ${skip.runId}${skip.path === null ? "" : ` ${skip.path}`}: ${skip.reason}${skip.detail === undefined ? "" : ` (${skip.detail})`}`);
  }
  if (result.skipped.length > LINES_SHOWN) lines.push(`  ... and ${result.skipped.length - LINES_SHOWN} more skipped runs (--json lists every one)`);
  // Tester #466: attempt worktrees registered in a target repository under the runs root.
  for (const entry of result.dryRun ? result.unregisterPlanned : result.unregistered) {
    lines.push(`  ${result.dryRun ? "would unregister" : "unregistered"} worktree ${entry.path} in ${entry.repo}${entry.orphan ? " (its run directory was already gone)" : ""}`);
  }
  const verb = result.dryRun ? "would free" : "freed";
  const worktrees = result.dryRun ? `${result.unregisterPlanned.length} worktree registrations to unregister` : `${result.unregistered.length} worktree registrations unregistered`;
  lines.push(`${result.planned.length} planned, ${result.removed.length} removed, ${result.skipped.length} skipped; ${verb} ${formatBytes(result.bytes)}; ${worktrees}`);
  if (result.artifacts !== undefined) lines.push(...formatArtifacts(result.artifacts));
  if (result.records !== undefined) lines.push(...formatRecords(result.records));
  return `${lines.join("\n")}\n`;
}

/** The options both halves read (the runs pass here, the artifacts pass here or in the panel). */
function artifactOptions(args: ParsedArgs): { olderThanDays: number; keepLast: number; includeUncleaned?: true; groupId?: string } {
  return {
    olderThanDays: integer(args, "older-than", 30),
    keepLast: integer(args, "keep-last", 0),
    ...(args.flags["include-uncleaned"] === true ? { includeUncleaned: true as const } : {}),
    ...(typeof args.flags.group === "string" ? { groupId: args.flags.group } : {}),
  };
}

/**
 * Tester #468 (human ruling 2026-11-25): the delete is the panel's. Asked before the runs pass, so a refusal (no panel, a
 * run Orca dispatched, MCP) leaves everything as it was. Returns the panel's answer, or the exit code it printed.
 */
async function applyArtifactsInPanel(args: ParsedArgs, io: CommandIo): Promise<ArtifactReclaimResult | number> {
  if ((io.client ?? "cli").startsWith("mcp")) throw new EntryRejection("gc-artifacts-not-over-mcp", "orca gc --include-artifacts --apply deletes stored evidence and is not available over MCP; a person runs it in a terminal (the dry run is available)");
  if ((io.env[DISPATCHED_RUN_ENV] ?? "") !== "") throw new EntryRejection("control-dispatched-run-refused", "orca gc --include-artifacts --apply is not done by a run Orca dispatched; a person runs it in a terminal they attend");
  const { openSession } = await import("../panelCommand.js");
  const { requestOverSocket } = await import("../../entry/socketClient.js");
  const session = openSession(args, io);
  let answer: { status: number; body: unknown };
  try {
    answer = await requestOverSocket({ socketPath: session.socketPath, method: "POST", path: "gc/artifacts", client: session.client, headers: session.headers, body: artifactOptions(args), timeoutMs: 3_600_000 });
  } catch (error) {
    if (error instanceof EntryRejection && error.code === "panel-not-running") {
      throw new EntryRejection("panel-not-running", `orca gc --include-artifacts --apply asks the panel to delete, and no panel is listening at ${session.socketPath}; nothing was removed. Start the panel (orca panel start), or drop --apply for the dry run`, true);
    }
    throw error;
  }
  if (answer.status < 200 || answer.status >= 300) return printResponse({ schema: "orca-cli-response-v1", status: answer.status, body: answer.body }, { json: args.global.json, quiet: args.global.quiet, format: () => "" }, io);
  const { schema: _schema, ...result } = answer.body as ArtifactReclaimResult & { schema?: string };
  return result;
}

/** #670 orphan GC: the text form (dry run or applied). Ids and paths as stored; `--json` carries every field. */
export function formatOrphanGc(result: OrphanGcResult, preview?: { stateDir: string; options: OrphanGcOptions }): string {
  const lines: string[] = [];
  const verb = result.dryRun ? "would delete" : "deleted";
  lines.push(result.dryRun ? "orca gc --orphans: dry run (nothing removed)" : "orca gc --orphans: applied");
  lines.push(`  registry: ${result.registry.mode} ${result.registry.path} (${result.registry.keys} registered keys)`);
  for (const group of result.groups.slice(0, 50)) lines.push(`  ${verb} group ${group.groupId} (${group.repoId}, archived ${isoTime(group.archivedAt)}, ${group.runs.length} run${group.runs.length === 1 ? "" : "s"})`);
  if (result.groups.length > 50) lines.push(`  ... and ${result.groups.length - 50} more (--json lists every id)`);
  if (result.skippedByReason.length > 0) lines.push(`  kept by reason: ${result.skippedByReason.map((entry) => `${entry.reason} ${entry.count}`).join(", ")}`);
  const rows = Object.entries(result.rows).map(([table, n]) => `${table} ${n}`).join(", ");
  if (rows !== "") lines.push(`  rows ${result.dryRun ? "to export and delete" : "exported and deleted"}: ${rows}`);
  const retained = Object.entries(result.retained).map(([table, n]) => `${table} ${n}`).join(", ");
  if (retained !== "") lines.push(`  kept as history (they keep naming the group): ${retained}`);
  lines.push(`  files: ${result.files.items.length} run trees/workspaces (${formatBytes(result.files.bytes)}); artifacts: ${result.artifacts.items.length} (${formatBytes(result.artifacts.bytes)})`);
  if (result.files.registrations !== undefined) lines.push(`  ${result.dryRun ? "would unregister" : "unregistered"} ${plural(result.files.registrations.length, "Git worktree", "Git worktrees")}`);
  if (result.notRepaired.length > 0) lines.push(`  foreign-key violations, not repaired: ${result.notRepaired.length} (orca doctor --storage names them)`);
  if (result.exportPath !== null) lines.push(`  export of the deleted rows: ${result.exportPath}`);
  if (result.lastPass !== null && result.dryRun) lines.push(`  last apply: ${isoTime(result.lastPass.at)}, ${result.lastPass.groups.length} groups`);
  if (result.auto !== undefined) {
    const auto = result.auto;
    const last = auto.lastPass === null ? "never" : `${isoTime(auto.lastPass.completedAt)}, ${auto.lastPass.deleted} deleted${auto.lastPass.note === null ? "" : ` (${auto.lastPass.note})`}`;
    lines.push(`  automatic reclaim: ${auto.ttlDays === "off" ? "off (orca orchestration set --orphan-reclaim <days>)" : `on, ${auto.ttlDays} days`}${auto.earliest == null ? "" : `; earliest: group ${auto.earliest.groupId} from ${isoTime(auto.earliest.at).slice(0, 10)}`}; last pass: ${last}${auto.open ? "; a pass is open" : ""}${auto.failure === null ? "" : `; last failure: ${auto.failure.code}`}`);
  }
  // Tester #670: a dry run that plans nothing says what would, as the artifacts section does (artifactNext).
  if (result.dryRun && result.groups.length === 0 && result.skippedByReason.some((entry) => entry.reason === "too-recent")) {
    lines.push("  next: the too-recent groups are newer than --older-than; a smaller --older-than plans them (--older-than 0 sets no age floor)");
  }
  if (result.holdMissing.length > 0) lines.push(`  holds naming no group: ${result.holdMissing.join(", ")}`);
  if (result.dryRun && result.groups.length > 0 && result.ifPlan !== undefined && preview !== undefined) {
    const { stateDir, options } = preview;
    const command = ["orca gc --orphans", "--control-state-dir", shellQuote(stateDir), "--older-than", String(options.olderThanDays),
      ...(options.groupId === undefined ? [] : ["--group", shellQuote(options.groupId)]),
      ...(options.includeUncleaned ? ["--include-uncleaned"] : [])];
    lines.push(result.groups.length > 50
      ? `  next: ${command.join(" ")} --json (inspect the complete group list before applying its ifPlan)`
      : `  next: ${[...command, "--apply", "--if-plan", result.ifPlan].join(" ")}`);
  }
  return `${lines.join("\n")}\n`;
}

async function runOrphanGc(args: ParsedArgs, io: CommandIo, stateDir: string): Promise<number> {
  for (const flag of ["include-artifacts", "include-records", "keep-last"]) {
    if (args.flags[flag] !== undefined && args.flags[flag] !== false) throw new EntryRejection("control-cli-argument-invalid", `--orphans does not combine with --${flag}`);
  }
  const options = {
    olderThanDays: integer(args, "older-than", 30),
    ...(args.flags["include-uncleaned"] === true ? { includeUncleaned: true } : {}),
    ...(typeof args.flags.group === "string" ? { groupId: args.flags.group } : {}),
  };
  const ifPlan = args.flags["if-plan"];
  const { ORPHAN_PLAN_TOKEN, dryRunOrphansAt } = await import("../../control/orphanGc.js");
  let result: OrphanGcResult;
  if (args.flags.apply === true) {
    if ((io.client ?? "cli").startsWith("mcp")) throw new EntryRejection("gc-orphans-not-over-mcp", "orca gc --orphans --apply deletes groups and is not available over MCP; a person runs it in a terminal (the dry run is available)");
    if ((io.env[DISPATCHED_RUN_ENV] ?? "") !== "") throw new EntryRejection("control-dispatched-run-refused", "orca gc --orphans --apply is not done by a run Orca dispatched; a person runs it in a terminal they attend");
    if (typeof ifPlan !== "string" || !ORPHAN_PLAN_TOKEN.test(ifPlan)) throw new EntryRejection("orphan-plan-required", "run `orca gc --orphans` with the same selection options, then use the preview's apply command");
    const { openSession } = await import("../panelCommand.js");
    const { requestOverSocket } = await import("../../entry/socketClient.js");
    const session = openSession({ ...args, global: { ...args.global, controlStateDir: stateDir } }, io);
    let answer: { status: number; body: unknown };
    try {
      answer = await requestOverSocket({ socketPath: session.socketPath, method: "POST", path: "gc/orphans", client: session.client, headers: session.headers,
        body: { ...options, ifPlan }, timeoutMs: 3_600_000 });
    } catch (error) {
      if (error instanceof EntryRejection && error.code === "panel-not-running") throw new EntryRejection("panel-not-running", `no panel is listening at ${session.socketPath}; nothing was removed. Start the panel (orca panel start), or drop --apply and --if-plan for the dry run`, true);
      throw error;
    }
    if (answer.status < 200 || answer.status >= 300) return printResponse({ schema: "orca-cli-response-v1", status: answer.status, body: answer.body }, { json: args.global.json, quiet: args.global.quiet, format: () => "" }, io);
    const { schema: _schema, ...applied } = answer.body as OrphanGcResult & { schema?: string };
    result = applied;
  } else {
    if (ifPlan !== undefined) throw new EntryRejection("control-cli-argument-invalid", "--if-plan needs --orphans --apply");
    try { result = await dryRunOrphansAt(stateDir, options, repoResolver(io)); }
    catch (error) { if (error instanceof GcRefusal) throw new EntryRejection(error.code, error.message); throw error; }
  }
  if (args.global.json) io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-gc-orphans-v1", ...result } })}\n`);
  else io.stdout(formatOrphanGc(result, result.dryRun ? { stateDir: realpathSync(stateDir), options } : undefined));
  return 0;
}

export async function runGc(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = resolveStateDirOrRefuse({ stateDirFlag: args.global.controlStateDir, env: io.env });
  if (args.flags.orphans === true) return runOrphanGc(args, io, stateDir);
  if (args.flags["if-plan"] !== undefined) throw new EntryRejection("control-cli-argument-invalid", "--if-plan needs --orphans --apply");
  const includeArtifacts = args.flags["include-artifacts"] === true;
  let artifacts: ArtifactReclaimResult | undefined;
  if (includeArtifacts && args.flags.apply === true) {
    const answered = await applyArtifactsInPanel(args, io);
    if (typeof answered === "number") return answered;
    artifacts = answered;
  }
  let result: GcResult;
  let records: RecordPruneDryRun | undefined;
  try {
    result = await gcControl({
      stateDir,
      apply: args.flags.apply === true,
      olderThanDays: integer(args, "older-than", 30),
      keepLast: integer(args, "keep-last", 0),
      ...(args.flags["include-uncleaned"] === true ? { includeUncleaned: true } : {}),
      ...(typeof args.flags.group === "string" ? { groupId: args.flags.group } : {}),
      repoResolver: repoResolver(io),
    });
    if (includeArtifacts && artifacts === undefined) {
      const { dryRunArtifactsAt } = await import("../../control/artifactReclaim.js");
      artifacts = await dryRunArtifactsAt(stateDir, artifactOptions(args));
    }
    if (args.flags["include-records"] === true) {
      const { dryRunRecordPruneAt } = await import("../../control/recordPrune.js");
      try { records = dryRunRecordPruneAt(join(stateDir, "control.sqlite"), Date.now()); }
      catch (error) { throw new GcRefusal("control-store-unreadable", `${join(stateDir, "control.sqlite")}: ${(error as Error).message}`); }
    }
  } catch (error) {
    if (error instanceof GcRefusal) throw new EntryRejection(error.code, error.message);
    throw error;
  }
  const body = { schema: "orca-gc-v1", ...result, ...(artifacts === undefined ? {} : { artifacts }), ...(records === undefined ? {} : { records }) };
  if (args.global.json) io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body })}\n`);
  else io.stdout(formatGc(body));
  return 0;
}