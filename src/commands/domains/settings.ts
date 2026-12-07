/**
 * CLI v2 plan Task 6 (spec §4 table): project, decision, correction, agent, usage, orchestration and recovery writes. Each
 * sends its scope's revision read now (spec §6.1): repository, operator, spend, orchestration, corrections (0), group.
 */
import { EntryRejection } from "../../entry/envelope.js";
import { resolveId } from "../resolve.js";
import type { CommandDef, PositionalDef, WriteContext } from "../types.js";
import { ceilingStopNext, file, group, GROUP, invalid, list, str, verb } from "./verbs.js";

const ID: PositionalDef = { name: "id", summary: "the pending item's id", required: true };
const CORRECTION: PositionalDef = { name: "correction", summary: "a correction id (c_ + 16 hex)", required: true };
const repo = async (c: WriteContext): Promise<string> => (await c.project()).repoId;
const onOff = (c: WriteContext): boolean => {
  if ((c.args.flags.on === true) === (c.args.flags.off === true)) throw invalid("give exactly one of --on and --off");
  return c.args.flags.on === true;
};
const ON_OFF = [{ name: "on", type: "boolean" as const, summary: "switch it on" }, { name: "off", type: "boolean" as const, summary: "switch it off" }];
const correction = (c: WriteContext): string => c.ids.correction!;

/** Integration spec §3: one scheme, from flags (the same flags as `orca group set-integration`). */
export function schemeFromFlags(c: WriteContext): unknown {
  const delivery = str(c, "delivery");
  const sources = list(c, "history-source"), artifacts = list(c, "history-artifact");
  if ((sources.length > 0 || artifacts.length > 0) && delivery !== "local") throw invalid("--history-source and --history-artifact go only with --delivery local");
  if (artifacts.length > 0 && sources.length === 0) throw invalid("--history-artifact needs at least one --history-source");
  if (delivery === "keep") return { delivery };
  // Working-tree delivery spec §5: the scheme has no trigger, method, target or remote; none is accepted with it.
  if (delivery === "working-tree") {
    const extra = ["trigger", "method", "target", "remote"].find((flag) => str(c, flag) !== undefined);
    if (extra !== undefined) throw invalid(`--delivery working-tree takes no --${extra}`);
    return { delivery };
  }
  const required = delivery === "local" ? ["trigger", "method", "target"] : delivery === "push-target" ? ["trigger", "method", "target", "remote"]
    : delivery === "push-branch" || delivery === "github-pr" ? ["trigger", "target", "remote"] : [];
  const missing = required.filter(flag => str(c, flag) === undefined);
  if (missing.length > 0) throw invalid(`--delivery ${delivery} wants ${missing.map(flag => `--${flag}${flag === "trigger" ? " (task|group)" : flag === "method" ? " (merge|squash)" : ""}`).join(", ")}`);
  const need = (flag: string): string => str(c, flag)!;
  if (delivery === "local") {
    const scheme = { delivery, trigger: need("trigger"), method: need("method"), target: need("target") };
    if (sources.length === 0) return scheme;
    // Tester #339: the named-source history delivery (#328). The panel checks the rest (trigger group, method merge,
    // the refs' shape, duplicates); targetRef is always the target branch, so it is derived, not asked for.
    const sourceRefs = sources.map((entry) => {
      const at = entry.indexOf("=");
      if (at <= 0 || !entry.slice(at + 1).startsWith("refs/heads/")) throw invalid(`--history-source wants <taskId>=refs/heads/<branch>, got ${JSON.stringify(entry)}`);
      return { taskId: entry.slice(0, at), ref: entry.slice(at + 1) };
    });
    return { ...scheme, historyExpectation: { version: 1, targetRef: `refs/heads/${scheme.target}`, directSecondParent: true, sourceRefs,
      ...(artifacts.length === 0 ? {} : { artifactPaths: artifacts }) } };
  }
  if (delivery === "push-target") return { delivery, trigger: need("trigger"), method: need("method"), target: need("target"), remote: need("remote") };
  if (delivery === "push-branch" || delivery === "github-pr") return { delivery, trigger: need("trigger"), target: need("target"), remote: need("remote") };
  throw invalid("--delivery wants keep|local|push-target|push-branch|github-pr|working-tree");
}
export const SCHEME_FLAGS = [
  { name: "delivery", type: "string" as const, required: true, summary: "keep|local|push-target|push-branch|github-pr|working-tree; local needs trigger, method, target; push-target needs trigger, method, target, remote; push-branch and github-pr need trigger, target, remote (working-tree: written into the registered checkout, uncommitted, once the group is accepted; the project setter always needs a person token, the group setter for anything but keep)" },
  { name: "trigger", type: "string" as const, summary: "task|group" }, { name: "method", type: "string" as const, summary: "merge|squash" },
  { name: "target", type: "string" as const, summary: "an existing target branch; for push-branch it is the baseline checked, while Orca pushes orca/<group>" }, { name: "remote", type: "string" as const, summary: "the remote" },
  { name: "history-source", type: "string" as const, repeatable: true,
    summary: "local only: <taskId>=refs/heads/<branch>, in merge order (repeatable); delivers each task's named source branch as a direct second parent on the target (needs --trigger group --method merge)" },
  { name: "history-artifact", type: "string" as const, repeatable: true, summary: "with --history-source: a file the final target tree must hold (repeatable)" },
];

interface Summary { groups: Array<{ groupId: string }> }

/** Debug task plan Task 6: a correction's debug groups are `debug-<id>`, `debug-<id>-2`, …; the newest is the one acted on. */
export async function debugGroupOf(c: WriteContext, correctionId: string, reopen: boolean): Promise<string> {
  const base = `debug-${correctionId}`;
  const ordinals = (await c.read("summary") as Summary).groups
    .map((g) => (g.groupId === base ? 1 : g.groupId.startsWith(`${base}-`) ? Number(g.groupId.slice(base.length + 1)) : NaN))
    .filter((n) => Number.isSafeInteger(n));
  const newest = ordinals.length === 0 ? 0 : Math.max(...ordinals);
  const ordinal = reopen || newest === 0 ? newest + 1 : newest;
  return ordinal === 1 ? base : `${base}-${ordinal}`;
}

/**
 * Issue #98: a retry that lifted a requirement's stop but re-ran nothing answers `wakeIds: []` with `waitingOn`; the
 * human output says so in one more line, so nobody reads the retry as a call that ran again.
 */
function recoveryFormat(def: CommandDef): CommandDef {
  return { ...def, format: (body) => {
    const waitingOn = (body as { result?: { waitingOn?: unknown } } | null)?.result?.waitingOn;
    const base = def.format(body);
    // Tester #332: nothing was lifted -- a landed run is settling; the person only waits.
    if (waitingOn === "settle") return `${base}\na landed run is still settling (its evidence is being archived); nothing to retry, it finishes on its own`;
    return typeof waitingOn === "string" ? `${base}\nthe stop is lifted and no call was re-run; now waiting on: ${waitingOn}` : base;
  } };
}

/** Resolve the recovery list's blocked work runs and single calls before reading ordinary group views. */
export async function groupOfRunId(c: WriteContext, runId: string): Promise<string> {
  const recovery = (await c.read("recovery")) as { blockers?: Array<{ groupId: string; runId: string | null }>; blockedCalls?: Array<{ groupId: string; runId: string }> };
  const blocked = [...(recovery.blockers ?? []), ...(recovery.blockedCalls ?? [])].find((row) => row.runId === runId);
  if (blocked !== undefined) return blocked.groupId;
  for (const { groupId } of (await c.read("summary") as Summary).groups) {
    try {
      const view = await c.read(`groups/${groupId}`) as { runs: Array<{ runId: string }> };
      if (view.runs.some((r) => r.runId === runId)) return groupId;
    } catch { /* requirement groups are not exposed as ordinary group views */ }
  }
  throw new EntryRejection("run-not-found", `no group lists run ${JSON.stringify(runId)}`);
}

async function recoveryTarget(c: WriteContext): Promise<{ scope: "run"; runId: string } | { scope: "group"; groupId: string }> {
  const run = str(c, "run"), named = str(c, "group");
  if ((run === undefined) === (named === undefined)) throw invalid("give exactly one of --run <run> and --group <group>");
  if (run !== undefined) return { scope: "run", runId: run };
  return { scope: "group", groupId: resolveId("group", named!, (await c.read("summary") as Summary).groups.map((g) => g.groupId)) };
}

export const SETTINGS_ROWS: CommandDef[] = [
  // --- project (repository scope)
  verb({ domain: "project", action: "set-workspace-mode", verb: "set-workspace-mode", scope: "repository",
    route: async (c) => `repositories/${await repo(c)}/workspace-mode`, payload: (c) => ({ workspaceMode: str(c, "mode") }) }),
  verb({ domain: "project", action: "set-integration", verb: "set-integration-scheme", scope: "repository",
    route: async (c) => `repositories/${await repo(c)}/integration`, payload: (c) => ({ integration: schemeFromFlags(c) }) }),
  verb({ domain: "project", action: "set-criteria-review", verb: "set-criteria-review", scope: "repository", route: async (c) => `repositories/${await repo(c)}/criteria-review`, payload: (c) => ({ enabled: onOff(c) }) }),
  {
    domain: "project", action: "register-plan", summary: "register (or re-trust) a git-tracked plan file of the project so it can be imported",
    positionals: [{ name: "path", summary: "the plan file, relative to cwd or absolute", required: true }], flags: [], access: "open",
    mapsTo: { kind: "local", load: async () => (await import("../local/registerPlan.js")).runRegisterPlan },
    examples: ["orca project register-plan docs/plans/next.json"], format: () => "",
  },
  // Tester follow-up E §9 (D21): the Web's add-project form; a person's act (an owner's token), never an agent's.
  {
    domain: "project", action: "add", summary: "register a project: a git repository's root (--path) or a multi project of registered ones (--dirs); an owner's act",
    positionals: [{ name: "name", summary: "the project's display name", required: true }],
    flags: [
      { name: "path", type: "string", summary: "the repository's top-level directory (relative to cwd or absolute)" },
      { name: "dirs", type: "string", summary: "a multi project's member project ids, comma-separated, in order" },
    ],
    access: "token",
    mapsTo: { kind: "local", load: async () => (await import("../local/addProject.js")).runAddProject },
    examples: ["orca project add Web --path ~/code/web --as-person", "orca project add Shop --dirs web,api --as-person"], format: () => "",
  },
  // Project remove spec 2026-11-25 §6 (tester #470): unregister one, mounted or not; an owner's act, as add is.
  {
    domain: "project", action: "remove", summary: "unregister a project (its folder may be gone): refused while it has groups not archived, unless --archive-groups archives them first; nothing on disk is deleted; an owner's act",
    positionals: [{ name: "project", summary: "the project's id (as orca project list prints it) or its exact name", required: true }],
    flags: [{ name: "archive-groups", type: "boolean", summary: "archive the project's groups that are not archived first (stops at the first one archive refuses)" }],
    access: "token",
    mapsTo: { kind: "local", load: async () => (await import("../local/removeProject.js")).runRemoveProject },
    examples: ["orca project remove old-lab --as-person", "orca project remove old-lab --archive-groups --as-person"], format: () => "",
  },

  // --- decision (group scope)
  verb({ domain: "decision", action: "approve", verb: "approve-pending-decision",
    route: (c) => `groups/${group(c)}/decisions/approve`, payload: (c) => ({ pendingId: c.ids.id, undoHow: str(c, "undo-how") }) }),
  verb({ domain: "decision", action: "reject", verb: "reject-pending-decision",
    route: (c) => `groups/${group(c)}/decisions/reject`, payload: (c) => ({ pendingId: c.ids.id, ...(str(c, "because") === undefined ? {} : { because: str(c, "because") }) }) }),
  verb({ domain: "decision", action: "ratify", verb: "ratify-flagged-decision",
    route: (c) => `groups/${group(c)}/decisions/ratify`, payload: (c) => ({ decisionId: c.ids.id, ...(str(c, "note") === undefined ? {} : { note: str(c, "note") }) }) }),
  // Tester follow-up G §6.3 (#189): let a request through -- every one of its kind in this group by default, or only it.
  verb({ domain: "decision", action: "allow", verb: "allow-request",
    route: (c) => `groups/${group(c)}/allowances/allow`,
    payload: (c) => ({ request: c.ids.id!.startsWith("pending-") ? { kind: "pending-decision", pendingId: c.ids.id } : { kind: "flagged-decision", decisionId: c.ids.id }, scope: c.args.flags.one === true ? "one" : "group" }) }),
  verb({ domain: "decision", action: "allow-paths", verb: "allow-request",
    route: (c) => `groups/${group(c)}/allowances/allow`, payload: (c) => ({ request: { kind: "path", runId: str(c, "run") }, scope: c.args.flags.one === true ? "one" : "group" }) }),
  verb({ domain: "decision", action: "revoke-allowance", verb: "revoke-allowance",
    route: (c) => `groups/${group(c)}/allowances/revoke`, payload: (c) => ({ allowanceId: c.ids.id }) }),

  // --- correction (corrections scope: revision 0; debug opens a group)
  // Flow engine spec §13.2–§13.3 (W-COR): --decision names a decision, --run alone a finished run, neither the repository.
  verb({ domain: "correction", action: "record", verb: "correction-record", scope: "corrections",
    route: () => "corrections",
    payload: async (c) => ({
      repoId: await repo(c), ...(str(c, "decision") === undefined ? {} : { decisionId: str(c, "decision") }),
      ...(str(c, "run") === undefined ? {} : { runId: str(c, "run") }), kind: str(c, "kind"), because: str(c, "because"),
      ...(str(c, "chose-instead") === undefined ? {} : { chose_instead: str(c, "chose-instead") }), ...(c.args.flags.again === true ? { again: true } : {}),
    }) }),
  verb({ domain: "correction", action: "close", verb: "correction-close", scope: "corrections",
    route: (c) => `corrections/${correction(c)}/close`,
    payload: (c) => ({
      correctionId: correction(c), undoHow: str(c, "undo-how"),
      ...Object.fromEntries((["chose-instead", "undo-cost", "undo-blast-radius"] as const).flatMap((flag) => {
        const value = str(c, flag);
        return value === undefined ? [] : [[flag.replace(/-([a-z])/g, (_m, ch: string) => ch.toUpperCase()), value]];
      })),
    }) }),
  verb({ domain: "correction", action: "withdraw", verb: "correction-withdraw", scope: "corrections",
    route: (c) => `corrections/${correction(c)}/withdraw`, payload: (c) => ({ correctionId: correction(c) }) }),
  verb({ domain: "correction", action: "debug", verb: "correction-debug-open",
    scopeId: (c) => debugGroupOf(c, correction(c), c.args.flags.reopen === true),
    route: (c) => `corrections/${correction(c)}/debug-group`,
    payload: (c) => ({
      correctionId: correction(c), ...(c.args.flags.reopen === true ? { reopen: true } : {}),
      ...(list(c, "check").length === 0 ? {} : { checks: list(c, "check") }), ...(str(c, "undo-how") === undefined ? {} : { undoHow: str(c, "undo-how") }),
    }) }),

  // --- agent (operator scope)
  verb({ domain: "agent", action: "set-preferences", verb: "set-agent-preferences", scope: "operator",
    route: () => "operator/agent-preferences",
    payload: async (c) => {
      const review = str(c, "review");
      if (str(c, "file") === undefined && review === undefined) throw invalid("give --file <preferences.json>, --review <installation>[:<model>], or both");
      const base = str(c, "file") !== undefined ? file(c) : (await c.read("operator/agent-preferences") as { preferences: unknown }).preferences;
      if (review === undefined) return { preferences: base };
      const at = review.indexOf(":");
      const slot = at < 0 ? { agent: review } : { agent: review.slice(0, at), model: review.slice(at + 1) };
      return { preferences: { ...(base as object), review: slot } };
    } }),
  verb({ domain: "agent", action: "apply-update", verb: "apply-agent-update", scope: "operator",
    route: () => "operator/apply-agent-update",
    payload: async (c) => {
      const preview = (await c.read("operator/agent-update-preview") as { preview: { previewId: string; baseTableHash: string } | null }).preview;
      if (preview === null) throw new EntryRejection("agent-update-preview-missing", "no installation update preview; the person runs detection in the Web UI first");
      return { previewId: preview.previewId, baseTableHash: preview.baseTableHash, acceptedChangeIds: [...new Set(list(c, "accept"))].sort() };
    } }),

  // --- usage (spend scope; token tier)
  verb({ domain: "usage", action: "set-cap", verb: "set-spend-cap", scope: "spend",
    route: () => "operator/set-spend-cap", payload: (c) => ({ scope: str(c, "scope"), period: str(c, "period"), tokens: c.args.flags.tokens }) }),
  verb({ domain: "usage", action: "clear-cap", verb: "clear-spend-cap", scope: "spend",
    route: () => "operator/clear-spend-cap", payload: (c) => ({ scope: str(c, "scope"), period: str(c, "period") }) }),
  verb({ domain: "usage", action: "set-calendar", verb: "set-usage-calendar", scope: "spend",
    route: () => "operator/set-usage-calendar", payload: (c) => ({ timeZone: str(c, "time-zone"), weekStart: c.args.flags["week-start"] }) }),

  // --- orchestration
  verb({ domain: "orchestration", action: "set", verb: "set-orchestration-settings", scope: "orchestration",
    route: () => "operator/set-orchestration-settings",
    payload: (c) => {
      const review = str(c, "criteria-review");
      if (review !== undefined && review !== "on" && review !== "off") throw invalid("--criteria-review wants on|off");
      const prune = str(c, "record-prune");
      if (prune !== undefined && prune !== "on" && prune !== "off") throw invalid("--record-prune wants on|off");
      const membership = str(c, "membership-index");
      if (membership !== undefined && membership !== "on" && membership !== "off") throw invalid("--membership-index wants on|off");
      const cap = str(c, "agent-top-up-cap");
      if (cap !== undefined && c.args.flags["agent-top-up-cap-off"] === true) throw invalid("give one of --agent-top-up-cap and --agent-top-up-cap-off");
      let parsedCap: unknown;
      if (cap !== undefined) { try { parsedCap = JSON.parse(cap); } catch { throw invalid("--agent-top-up-cap wants JSON"); } }
      return {
        maxRunningGroups: c.args.flags["max-running-groups"], ...(review === undefined ? {} : { criteriaReview: review === "on" }),
        ...(list(c, "quota-wait").length === 0 ? {} : { quotaWait: list(c, "quota-wait") }),
        ...(c.args.flags["failover-off"] === true ? { failoverOrder: [] } : list(c, "failover-order").length === 0 ? {} : { failoverOrder: list(c, "failover-order") }),
        ...(c.args.flags["agent-top-up-cap-off"] === true ? { agentTopUpCap: null } : cap === undefined ? {} : { agentTopUpCap: parsedCap }),
        ...(c.args.flags["criteria-review-tokens"] === undefined ? {} : { criteriaReviewTokens: c.args.flags["criteria-review-tokens"] }),
        ...(prune === undefined ? {} : { recordPrune: prune === "on" }),
        ...(membership === undefined ? {} : { membershipIndex: membership === "on" }),
      };
    } }),

  // --- recovery (the group it acts on)
  recoveryFormat(verb({ domain: "recovery", action: "retry", verb: "recovery-retry",
    scopeId: async (c) => { const target = await recoveryTarget(c); return target.scope === "group" ? target.groupId : groupOfRunId(c, target.runId); },
    route: () => "recovery/retry", payload: async (c) => {
      const target = await recoveryTarget(c), acknowledge = str(c, "acknowledge");
      if (acknowledge === undefined) return target;
      if (target.scope !== "run") throw invalid("--acknowledge goes with --run <run>");
      if (acknowledge !== "charge-remaining-grant" && acknowledge !== "charge-observed-floor") throw invalid("--acknowledge wants charge-remaining-grant or charge-observed-floor");
      return { ...target, acknowledge };
    },
    // Tester #478: a run a live ceiling stopped is moved on by a top-up or a decision, which the refusal names.
    next: (error) => {
      const next = error.code === "recovery-blocked" && error.message.startsWith(`${error.code}:`) ? ceilingStopNext(error.message.slice(error.code.length + 1)) : undefined;
      return next === undefined ? undefined : [next];
    } })),
];
