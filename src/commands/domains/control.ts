import type { CommandDef } from "../types.js";

/** CLI v2 spec §4, §10: the raw socket client, kept as a hidden escape hatch with its own grammar. */
const raw = (action: "get" | "send", summary: string, positionals: CommandDef["positionals"], examples: string[]): CommandDef => ({
  domain: "control", action, hidden: true, raw: true, summary, positionals, flags: [], access: "open",
  mapsTo: { kind: "stream", load: async () => (await import("../local/control.js")).runControl(action) },
  exitCodes: { 0: "the panel answered 2xx", 1: "refused here", 2: "the panel answered an error" },
  examples, format: () => "",
});

export const CONTROL_ROWS: CommandDef[] = [
  raw("get", "read one control path over the socket: get <path> [--control-state-dir <dir>] [--client-name <name>]",
    [{ name: "path", summary: "a path without /api/control/", required: true }], ["orca control get summary"]),
  raw("send", "send one control command: send <route> --expected-revision <n> (--payload <json> | --payload-file <file>) [--command-id <id>]",
    [{ name: "route", summary: "a route without /api/control/", required: true }], ["orca control send groups/g1/start --expected-revision 3 --payload '{}'"]),
  {
    domain: "control", action: "membership-exit", hidden: true, access: "panel-local",
    summary: "offline rollback preparation: inspect or remove the exact rebuildable group membership schema; requires --control-state-dir",
    positionals: [], flags: [{ name: "apply", type: "boolean", summary: "remove only the verified derived schema (default: inspect)" }],
    mapsTo: { kind: "local", load: async () => (await import("../local/groupMembershipExit.js")).runGroupMembershipExit },
    exitCodes: { 0: "previewed or removed; authoritative rows unchanged", 1: "refused; no membership objects removed" },
    examples: ["orca control membership-exit --control-state-dir <dir>", "orca control membership-exit --control-state-dir <dir> --apply"],
    format: () => "",
  },
];
