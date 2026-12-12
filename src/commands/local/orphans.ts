import { EntryRejection } from "../../entry/envelope.js";
import { resolveStateDirOrRefuse } from "../../entry/stateDir.js";
import { OrphanRefusal, orphanProjectsFileFor, readOrphanDetails, readOrphanGroups, type LastActivity, type OrphanReport, type OrphanReportDetails } from "../../control/orphans.js";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * #664: `orca group orphans` -- groups whose repoId no registered project owns, read-only. It exists because a removed
 * project leaves its history behind and nothing could show it: `group list` needs a project, `gc` does not touch groups.
 * Removal is deliberately not offered here (the history is the record; a person decides). The command takes no flags
 * beyond the global ones, opens the store read-only, and works with the panel running or stopped.
 *
 * #670 Slot A: `--details` adds typed unplaceable bodies and SQL last activity; it reads no filesystem beyond the
 * projects file and reports no byte counts. It is still read-only and offers no reclaim.
 */
export async function runOrphans(args: ParsedArgs, io: CommandIo): Promise<number> {
  // Rule 17: both paths come from the arguments/environment, never from a home directory. `--control-state-dir` skips
  // service discovery entirely (and with it the panel.json probe); otherwise discovery refuses a broken projects file.
  const stateDir = resolveStateDirOrRefuse({ stateDirFlag: args.global.controlStateDir, env: io.env });
  if (stateDir.length === 0) throw new EntryRejection("control-cli-argument-invalid", "--control-state-dir wants a directory, not an empty string");
  const projectsFile = orphanProjectsFileFor(io.env);
  try {
    const report = args.flags.details === true ? readOrphanDetails(stateDir, projectsFile) : readOrphanGroups(stateDir, projectsFile);
    if (args.global.json) io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: report })}\n`);
    else io.stdout(`${report.schema === "orca-orphan-groups-details-v1" ? formatOrphanDetails(report) : formatOrphans(report)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof OrphanRefusal) throw new EntryRejection(error.code, error.message);
    throw error;
  }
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

/** How a recorded fact reads in the details text: `never` when nothing is recorded, never a zero. */
function activityLine(activity: LastActivity | null): string {
  return activity === null ? "never" : `${activity.at} (${activity.source})`;
}

/**
 * #670 Slot A: the opt-in details text. It says it is read-only and names unplaceable bodies; it prints no byte count
 * and makes no removal claim, because this build cannot remove anything.
 */
export function formatOrphanDetails(report: OrphanReportDetails): string {
  const lines: string[] = [];
  if (report.orphans.length === 0) lines.push("no groups identified as orphans (read-only)");
  else {
    lines.push(`${report.orphans.length} group${report.orphans.length === 1 ? "" : "s"} belong to no registered project (details, read-only; the history is kept):`);
    for (const group of report.orphans.slice(0, 50)) {
      lines.push(`  ${group.groupId}  ${group.repoId}  ${group.state}${group.archived ? " (archived)" : ""}  last recorded activity ${activityLine(group.lastActivity)}`);
    }
    if (report.orphans.length > 50) lines.push(`  ... ${report.orphans.length - 50} more (--json lists them all)`);
  }
  if (report.unplaceable.length > 0) {
    lines.push(`${report.unplaceable.length} group${report.unplaceable.length === 1 ? "" : "s"} could not be placed (${report.unplaceable.map((entry) => `${entry.groupId} (${entry.reason})`).join(", ")})`);
  }
  if (report.projectsWithoutGroups.length > 0) {
    lines.push(`${report.projectsWithoutGroups.length} registered project${report.projectsWithoutGroups.length === 1 ? " has" : "s have"} no group in this store: ${report.projectsWithoutGroups.join(", ")}`);
  }
  lines.push("  read-only: no byte counts, no filesystem walk, and nothing is removed by this build");
  return lines.join("\n");
}