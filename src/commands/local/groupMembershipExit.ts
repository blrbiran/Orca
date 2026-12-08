import { DISPATCHED_RUN_ENV } from "../../control/commandClient.js";
import { ControlError } from "../../control/errors.js";
import { GroupMembershipExitRefusal, inspectGroupMembership, removeGroupMembership } from "../../control/groupMembershipSchema.js";
import { openControlStore, readOnlySnapshot } from "../../control/store.js";
import { inspectTerminalCounts, removeTerminalCounts, TerminalCountsRefusal } from "../../control/terminalCountsSchema.js";
import { EntryRejection } from "../../entry/envelope.js";
import type { CommandIo, ParsedArgs } from "../types.js";

export async function runGroupMembershipExit(args: ParsedArgs, io: CommandIo): Promise<number> {
  if (io.client?.startsWith("mcp") || (io.env[DISPATCHED_RUN_ENV] ?? "") !== "") {
    throw new EntryRejection("membership-exit-local-only", "prepare rollback in a local operator terminal");
  }
  const stateDir = args.global.controlStateDir;
  if (stateDir === undefined || stateDir.length === 0) throw new EntryRejection("control-state-dir-missing", "pass --control-state-dir explicitly");
  const dryRun = args.flags.apply !== true;
  try {
    const store = await openControlStore({ stateDir, maintenance: dryRun ? "inspect" : "write" });
    let objects: string[];
    // #646e: the terminal-count rows go with it (spec 2026-12-08-terminal-counts-and-web-open-read-design.md §7.2: the
    // deployed release's GC does not know that table and would hold every terminal group's artifacts while it exists).
    try {
      objects = dryRun ? readOnlySnapshot(store, () => [...inspectTerminalCounts(store.db), ...inspectGroupMembership(store.db)])
        : [...removeTerminalCounts(store), ...removeGroupMembership(store)];
    }
    finally { store.close(); }
    if (args.global.json) {
      io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-membership-exit-v1", dryRun, objects } })}\n`);
    } else if (objects.length === 0) {
      io.stdout("orca membership exit: nothing to remove\n");
    } else {
      io.stdout(`orca membership exit: ${dryRun ? "would remove" : "removed"} ${objects.join(", ")}\n`);
    }
    return 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EntryRejection("control-store-missing", "the selected control store does not exist");
    if (error instanceof ControlError && error.code === "control-writer-active") {
      throw new EntryRejection(error.code, "the service lock is held; stop the panel or resolve its existing lock before rollback");
    }
    if (error instanceof ControlError || error instanceof GroupMembershipExitRefusal || error instanceof TerminalCountsRefusal) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}
