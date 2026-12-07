/**
 * Checks spec 2026-10-22 §7 (deferred to CLI v2 there; plan Tasks 3, 4, 6, 9): the `orca check` domain. Settings write
 * the project layer, or the global one with --global (each its own revision); `lock` is global only. Who may send each
 * is decided by the panel (humanOnly.ts SOCKET_TIER): a custom command, a budget, adding or enabling a schedule and
 * locks need a person token; the rest is open to the socket agent; a run Orca dispatched is refused all of them.
 */
import type { CommandDef, PositionalDef, RevisionScope, WriteContext } from "../types.js";
import { text } from "./format.js";
import { invalid, json, list, str, verb } from "./verbs.js";

const KINDS = ["integration-check", "model-review"] as const;
const KIND: PositionalDef = { name: "kind", summary: "integration-check|model-review", required: true };
const GLOBAL = { name: "global", type: "boolean" as const, summary: "the global layer (every project without its own value) instead of this project's" };
const kindOf = (c: WriteContext): (typeof KINDS)[number] => {
  const kind = c.args.positionals.kind;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) throw invalid("kind wants integration-check|model-review");
  return kind as (typeof KINDS)[number];
};
const isGlobal = (c: WriteContext): boolean => c.args.flags.global === true;
const layerScope = (c: WriteContext): RevisionScope => (isGlobal(c) ? "orchestration" : "repository");
const layerRoute = (leaf: string) => async (c: WriteContext): Promise<string> =>
  (isGlobal(c) ? `operator/checks/${leaf}` : `repositories/${(await c.project()).repoId}/checks/${leaf}`);
const projectRoute = (leaf: string) => async (c: WriteContext): Promise<string> => `repositories/${(await c.project()).repoId}/checks/${leaf}`;
const int = (c: WriteContext, flag: string): number | undefined => (typeof c.args.flags[flag] === "number" ? c.args.flags[flag] as number : undefined);

function settingsSet(c: WriteContext): Record<string, unknown> {
  const kind = kindOf(c);
  const set: Record<string, unknown> = {};
  if (c.args.flags.on === true && c.args.flags.off === true) throw invalid("give at most one of --on and --off");
  if (c.args.flags.on === true) set.enabled = true;
  if (c.args.flags.off === true) set.enabled = false;
  const trigger = json(c, "trigger");
  if (trigger !== undefined) set.trigger = trigger;
  if (kind === "integration-check") {
    if (str(c, "command") !== undefined && c.args.flags["no-command"] === true) throw invalid("give at most one of --command and --no-command");
    if (str(c, "command") !== undefined) set.command = str(c, "command");
    if (c.args.flags["no-command"] === true) set.command = null;
    if (int(c, "budget-tokens") !== undefined || int(c, "max-groups") !== undefined) throw invalid("--budget-tokens and --max-groups are model-review fields");
  } else {
    if (str(c, "command") !== undefined || c.args.flags["no-command"] === true) throw invalid("--command and --no-command are integration-check fields");
    if (int(c, "budget-tokens") !== undefined) set.budgetTokens = int(c, "budget-tokens");
    if (int(c, "max-groups") !== undefined) set.maxGroupsPerReview = int(c, "max-groups");
  }
  if (Object.keys(set).length === 0) throw invalid("nothing to set: give --on, --off, --trigger, or a field of the kind");
  return set;
}

export const CHECK_ROWS: CommandDef[] = [
  {
    domain: "check", action: "show", summary: "the effective check settings, where each value comes from, locks, scheduled checks and each check's state",
    positionals: [], flags: [GLOBAL], access: "open",
    mapsTo: { kind: "read", paths: async (c) => [isGlobal(c) ? "checks" : `checks?repoId=${encodeURIComponent((await c.project()).repoId)}`] },
    examples: ["orca check show", "orca check show --global"], format: (body) => text(body),
  },
  {
    domain: "check", action: "findings", summary: "a model review's record: range, groups, valid findings, dropped findings with reasons",
    positionals: [{ name: "review", summary: "the review group id (check show names the last one)", required: true }], flags: [], access: "open",
    mapsTo: { kind: "read", paths: (c) => [`checks/reviews/${encodeURIComponent(String(c.args.positionals.review))}`] },
    examples: ["orca check findings sysreview-…"], format: (body) => text(body),
  },
  verb({ domain: "check", action: "set", verb: "set-check-settings", scope: layerScope,
    route: layerRoute("settings"), payload: (c) => ({ kind: kindOf(c), set: settingsSet(c), clear: [] }) }),
  // Full suite spec 2026-11-12 §3 (#279): adopting the detected full-suite command is setting it -- the same verb, tier and
  // lock rule as `check set integration-check --command`. The suggestion is the panel's, read fresh; none is refused.
  verb({ domain: "check", action: "adopt", verb: "set-check-settings", scope: "repository",
    route: projectRoute("settings"),
    payload: async (c) => {
      const read = await c.read(`checks?repoId=${encodeURIComponent((await c.project()).repoId)}`) as { suggestedCommand?: unknown };
      if (typeof read.suggestedCommand !== "string") throw invalid("nothing to adopt: this project has a command set, or Orca detected none (check show)");
      return { kind: "integration-check", set: { command: read.suggestedCommand }, clear: [] };
    } }),
  verb({ domain: "check", action: "reset", verb: "set-check-settings", scope: layerScope,
    route: layerRoute("settings"),
    payload: (c) => {
      const fields = c.args.positionals.field;
      return { kind: kindOf(c), set: {}, clear: [...new Set(Array.isArray(fields) ? fields : [String(fields)])] };
    } }),
  verb({ domain: "check", action: "schedule", verb: "set-scheduled-check", scope: layerScope,
    route: layerRoute("scheduled"),
    payload: (c) => {
      const id = String(c.args.positionals.id);
      if (c.args.flags.remove === true) {
        if (str(c, "kind") !== undefined || str(c, "cron") !== undefined || c.args.flags.off === true) throw invalid("--remove takes no other flag");
        return { id, remove: true };
      }
      const kind = str(c, "kind"), cron = str(c, "cron");
      if (kind === undefined || cron === undefined) throw invalid("give --kind and --cron (or --remove)");
      return { id, kind, cron, enabled: c.args.flags.off !== true };
    } }),
  verb({ domain: "check", action: "lock", verb: "set-check-locks", scope: "orchestration",
    route: () => "operator/checks/locks", payload: (c) => ({ locks: [...new Set(list(c, "lock"))].sort() }) }),
  verb({ domain: "check", action: "run", verb: "run-check-now", scope: "repository",
    route: projectRoute("run"), payload: (c) => ({ kind: kindOf(c) }) }),
  verb({ domain: "check", action: "resume", verb: "resume-check", scope: "repository",
    route: projectRoute("resume"), payload: (c) => ({ kind: kindOf(c) }) }),
];
