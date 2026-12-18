import { EntryRejection } from "../../entry/envelope.js";
import { resolveStateDirOrRefuse } from "../../entry/stateDir.js";
import { OrphanRefusal, orphanProjectsFileFor, readOrphanDetails, readOrphanGroups, scopedOrphanRefusal, type LastActivity, type OrphanReport, type OrphanReportDetails } from "../../control/orphans.js";
import { StorageInspectionRefusal } from "../../control/storageInspection.js";
import { storageIdentifier, storageRefusalMessage } from "../storageIdentifier.js";
import type { CommandIo, ParsedArgs } from "../types.js";
import { isoTime } from "../domains/format.js";
import { flagRequirement, ORPHAN_DETAILS_FLAG } from "../stateDirFlags.js";

/**
 * #664: `orca group orphans` -- groups whose repoId no registered project owns, read-only. It exists because a removed
 * project leaves its history behind and nothing could show it: `group list` needs a project, `gc` does not touch groups.
 * The store is opened read-only. The default keeps #664's state discovery; --details requires a named directory and
 * reads only its control store and the projects registry, with no service or socket discovery.
 */
export async function runOrphans(args: ParsedArgs, io: CommandIo): Promise<number> {
  const details = args.flags.details === true;
  let stateDir = args.global.controlStateDir;
  if (details) {
    if (!stateDir) throw new EntryRejection("control-cli-argument-invalid", flagRequirement(ORPHAN_DETAILS_FLAG));
  } else {
    stateDir = resolveStateDirOrRefuse({ stateDirFlag: stateDir, env: io.env });
  }
  try {
    const projectsFile = orphanProjectsFileFor(io.env);
    const report = details ? readOrphanDetails(stateDir, projectsFile) : readOrphanGroups(stateDir, projectsFile);
    if (args.global.json) io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: report })}\n`);
    else io.stdout(`${report.schema === "orca-orphan-groups-details-v1" ? formatOrphanDetails(report) : formatOrphans(report)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof StorageInspectionRefusal) throw new EntryRejection(error.code, storageRefusalMessage(error));
    const refusal = details ? scopedOrphanRefusal(error) : error;
    if (refusal instanceof OrphanRefusal) throw new EntryRejection(refusal.code, refusal.message);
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

/** `never` means no recorded activity. Zero can be a recorded archive timestamp. */
function activityLine(activity: LastActivity | null): string {
  return activity === null ? "never" : `${isoTime(activity.at)} (${activity.source})`;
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
      lines.push(`  ${storageIdentifier(group.groupId)}  ${storageIdentifier(group.repoId)}  ${group.state}${group.archived ? " (archived)" : ""}  last recorded activity ${activityLine(group.lastActivity)}`);
    }
    if (report.orphans.length > 50) lines.push(`  ... ${report.orphans.length - 50} more (--json lists them all)`);
  }
  if (report.unplaceable.length > 0) {
    lines.push(`${report.unplaceable.length} group${report.unplaceable.length === 1 ? "" : "s"} could not be placed (${report.unplaceable.map((entry) => `${storageIdentifier(entry.groupId)} (${entry.reason})`).join(", ")})`);
  }
  if (report.projectsWithoutGroups.length > 0) {
    lines.push(`${report.projectsWithoutGroups.length} registered project${report.projectsWithoutGroups.length === 1 ? " has" : "s have"} no group in this store: ${report.projectsWithoutGroups.map(storageIdentifier).join(", ")}`);
  }
  lines.push("  read-only: no byte counts, no filesystem walk, and nothing is removed by this build");
  return lines.join("\n");
}