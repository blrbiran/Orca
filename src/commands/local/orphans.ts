import { dirname } from "node:path";
import { EntryRejection } from "../../entry/envelope.js";
import { discoverSocketPath } from "../../entry/discovery.js";
import { OrphanRefusal, orphanProjectsFileFor, readOrphanGroups, type OrphanReport } from "../../control/orphans.js";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * #664: `orca group orphans` -- groups whose repoId no registered project owns, read-only. It exists because a removed
 * project leaves its history behind and nothing could show it: `group list` needs a project, `gc` does not touch groups.
 * Removal is deliberately not offered here (the history is the record; a person decides). The command takes no flags
 * beyond the global ones, opens the store read-only, and works with the panel running or stopped.
 */
export async function runOrphans(args: ParsedArgs, io: CommandIo): Promise<number> {
  // Rule 17: both paths come from the arguments/environment, never from a home directory. `--control-state-dir` skips
  // service discovery entirely (and with it the panel.json probe); otherwise discovery refuses a broken projects file.
  const viaFlag = args.global.controlStateDir;
  let stateDir: string;
  try {
    stateDir = viaFlag !== undefined
      ? viaFlag
      : dirname(discoverSocketPath({ stateDirFlag: undefined, env: io.env }));
  } catch (error) {
    throw new EntryRejection((error as { code?: string }).code ?? "control-state-dir-missing", (error as Error).message);
  }
  if (stateDir.length === 0) throw new EntryRejection("control-cli-argument-invalid", "--control-state-dir wants a directory, not an empty string");
  let report: OrphanReport;
  try { report = readOrphanGroups(stateDir, orphanProjectsFileFor(io.env)); }
  catch (error) {
    if (error instanceof OrphanRefusal) throw new EntryRejection(error.code, error.message);
    throw error;
  }
  if (args.global.json) io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: report })}\n`);
  else io.stdout(`${formatOrphans(report)}\n`);
  return 0;
}

export function formatOrphans(report: OrphanReport): string {
  if (report.orphans.length === 0 && report.projectsWithoutGroups.length === 0) return "no orphan groups: every group belongs to a registered project, and every registered project has a group";
  const lines: string[] = [];
  if (report.orphans.length > 0) {
    lines.push(`${report.orphans.length} group${report.orphans.length === 1 ? "" : "s"} belong to no registered project (read-only; the history is kept):`);
    const shown = report.orphans.slice(0, 50);
    for (const group of shown) lines.push(`  ${group.groupId}  ${group.repoId}  ${group.state}${group.archived ? " (archived)" : ""}`);
    if (report.orphans.length > shown.length) lines.push(`  ... ${report.orphans.length - shown.length} more (--json lists them all)`);
    lines.push("  next: if a project was removed by mistake, re-add it with orca project add; otherwise the history stays in place");
  }
  if (report.projectsWithoutGroups.length > 0) {
    lines.push(`${report.projectsWithoutGroups.length} registered project${report.projectsWithoutGroups.length === 1 ? " has" : "s have"} no group in this store: ${report.projectsWithoutGroups.join(", ")}`);
  }
  return lines.join("\n");
}