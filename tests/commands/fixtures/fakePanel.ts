/**
 * A stand-in for the panel's control socket (CLI v2 plan Tasks 3-6): canned answers per `METHOD path`, every request
 * recorded byte for byte. It checks what the CLI sends; the real panel's behaviour is pinned by the panel's own criteria
 * and by the real-panel cases in these files.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { runRegistered } from "../../../src/commands/run.js";
import { GROUP_LIST_SCHEMA, groupListCurrentFromSummary, projectGroupSummary } from "../../../src/control/webProtocol.js";
import { currentWorkFacts } from "../../../src/control/workHealth.js";
import type { CommandIo } from "../../../src/commands/types.js";

export interface Recorded { method: string; path: string; headers: IncomingHttpHeaders; text: string }
export type Answer = { status: number; body: unknown } | "drop";
export type Route = Answer | ((request: Recorded, nth: number) => Answer);

const servers: Array<{ server: Server; dir: string }> = [];
export function useFakePanels(): void {
  afterEach(async () => {
    while (servers.length) {
      const { server, dir } = servers.pop()!;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
}

/** `routes` keys: `GET summary`, `POST groups/g/start` (no /api/control/ prefix; a query is part of the path); `POST *` answers the rest. */
export async function fakePanel(routes: Record<string, Route>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "fp-")));
  const requests: Recorded[] = [];
  const counts = new Map<string, number>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = (req.url ?? "").replace(/^\/api\/control\//, "");
      const recorded: Recorded = { method: req.method ?? "", path, headers: req.headers, text: Buffer.concat(chunks).toString("utf8") };
      requests.push(recorded);
      const key = `${req.method} ${path}`;
      const nth = counts.get(key) ?? 0;
      counts.set(key, nth + 1);
      const route = routes[key] ?? (req.method === "GET" ? narrowRead(routes, path) : undefined) ?? routes[`${req.method} *`];
      const answer: Answer = route === undefined ? { status: 404, body: { error: { code: "route-not-found", message: key, commandRevision: null, evidenceIds: [], retryable: false } } } : typeof route === "function" ? route(recorded, nth) : route;
      if (answer === "drop") { req.socket.destroy(); return; }
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(join(dir, "control.sock"), resolve));
  servers.push({ server, dir });
  return { dir, requests, routes };
}

const refusal = (status: number, code: string, message: string): Answer => ({ status, body: { error: { code, message, commandRevision: null, evidenceIds: [], retryable: false } } });
/** The canned body of a GET route, read without recording it (the CLI did not ask for it). */
function cannedBody(routes: Record<string, Route>, path: string): any {
  const route = routes[`GET ${path}`];
  if (route === undefined) return undefined;
  const answer = typeof route === "function" ? route({ method: "GET", path, headers: {}, text: "" }, 0) : route;
  return answer === "drop" || answer.status !== 200 ? undefined : answer.body;
}
/**
 * One-build spec 2026-12-20 D4': the CLI reads the panel's narrow routes with no fallback to the summary, so the fake
 * answers them the way the real panel does (src/panel/idResolution.ts, controlApi.ts), from the canned summary and group
 * views a case already gives. A case that names one of these routes itself keeps its own answer; a case with no data for
 * it gets the wildcard or route-not-found as before.
 */
function narrowRead(routes: Record<string, Route>, path: string): Answer | undefined {
  const [route, query = ""] = path.split("?") as [string, string?];
  const summaryGroups = (cannedBody(routes, "summary")?.groups ?? []) as Array<{ groupId: string; commandRevision?: number }>;
  const viewIds = Object.keys(routes).flatMap((key) => /^GET groups\/([^/?]+)$/.exec(key)?.[1] ?? []);
  const listedIds = routes["GET group-ids"] === undefined ? [] : ((cannedBody(routes, "group-ids")?.groupIds ?? []) as string[]);
  const groupIds = [...new Set([...summaryGroups.map((group) => group.groupId), ...viewIds, ...listedIds])];
  const recovery = cannedBody(routes, "recovery") as { blockers?: Array<{ groupId?: string | null; runId?: string | null }>; blockedCalls?: Array<{ groupId: string; runId: string }> } | undefined;
  const view = (groupId: string): any => cannedBody(routes, `groups/${groupId}`);
  const runsOf = (groupId: string): Array<{ runId: string }> => view(groupId)?.runs ?? [];
  const canned = cannedBody(routes, "summary");
  // The real panel's summary always carries these and lists groups in id order; a case's canned one may not.
  const summary = canned === undefined ? undefined : { resetRequired: true, dispatchBlocked: false, ...canned,
    groups: [...(canned.groups ?? [])].map((group: { groupId: string }) => ({ projectionSeq: 1, stopMode: null, stopState: null, claimBlocked: false, recoveryBlockerCount: 0, ...group })).sort((a, b) => (a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0)) };
  if (summary !== undefined && route === "group-list-current") return { status: 200, body: groupListCurrentFromSummary(summary) };
  if (summary !== undefined && route === "group-list") {
    const fields = new Set(["groupId", ...(new URLSearchParams(query).get("fields") ?? "").split(",")]);
    return { status: 200, body: { ...summary, schema: GROUP_LIST_SCHEMA, groups: summary.groups.map((group: { groupId: string }) => projectGroupSummary(group, fields)) } };
  }
  // The panel's own current-work facts (controlApi.ts work-health-v2): open groups, and blockers not of an archived one.
  if (summary !== undefined && route === "work-health-v2") {
    const archived = new Set(summary.groups.filter((group: { archived?: boolean }) => group.archived === true).map((group: { groupId: string }) => group.groupId));
    const blockers = (recovery?.blockers ?? []).filter(({ groupId }) => groupId == null || !archived.has(groupId)).length;
    const { confirming, ...facts } = currentWorkFacts(summary, blockers);
    return { status: 200, body: { schema: "orca-control-work-health-v2", ...facts,
      confirming: confirming.filter((wait): wait is { groupId: string; reason: string } => wait.groupId !== undefined).sort((a, b) => (a.groupId < b.groupId ? -1 : 1)),
      unreadableGroups: (summary.unreadable ?? []).length, blockersIncomplete: false } };
  }
  if (groupIds.length === 0) return undefined;
  if (route === "group-ids") return { status: 200, body: { schema: "orca-control-group-ids-v1", groupIds } };
  if (route === "resolve-ids") {
    const params = new URLSearchParams(query);
    const match = (given: string, ids: string[]): string | Answer => {
      if (ids.includes(given)) return given;
      const hits = ids.filter((id) => id.startsWith(given));
      return hits.length === 1 ? hits[0]! : hits.length > 1 ? refusal(409, "id-ambiguous", `${given} matches ${hits.join(", ")}`) : "";
    };
    const group = match(params.get("group") ?? "", groupIds);
    if (typeof group !== "string") return group;
    if (group === "") return refusal(404, "group-not-found", `no group ${JSON.stringify(params.get("group"))}`);
    const task = params.get("task");
    if (task === null) return { status: 200, body: { schema: "orca-resolved-ids-v1", groupId: group } };
    const taskId = match(task, ((view(group)?.workItems ?? []) as Array<{ taskId: string }>).map((item) => item.taskId));
    if (typeof taskId !== "string") return taskId;
    if (taskId === "") return refusal(404, "task-not-found", `no task ${JSON.stringify(task)} in group ${group}`);
    return { status: 200, body: { schema: "orca-resolved-ids-v1", groupId: group, taskId } };
  }
  const revision = /^groups\/([^/]+)\/revision$/.exec(route);
  if (revision !== null) {
    const groupId = decodeURIComponent(revision[1]!);
    const known = summaryGroups.find((group) => group.groupId === groupId)?.commandRevision ?? view(groupId)?.summary?.commandRevision;
    return known === undefined ? refusal(404, "group-not-found", "No control group was found.") : { status: 200, body: { groupId, commandRevision: known } };
  }
  const run = /^runs\/([^/]+)(\/group)?$/.exec(route);
  if (run !== null) {
    const runId = decodeURIComponent(run[1]!);
    const blocked = [...(recovery?.blockers ?? []), ...(recovery?.blockedCalls ?? [])].find((row) => row.runId === runId)?.groupId ?? undefined;
    const groupId = groupIds.find((id) => runsOf(id).some((entry) => entry.runId === runId)) ?? blocked;
    if (groupId === undefined) return refusal(404, "run-not-found", `no run ${runId}`);
    return { status: 200, body: run[2] !== undefined ? { groupId } : { groupId, run: runsOf(groupId).find((entry) => entry.runId === runId) } };
  }
  return undefined;
}

/**
 * A `GET *` route that answers only the command-ledger lookup (`groups/<scope>/commands/<id>`); any other read gets the
 * fake panel's own route-not-found, as if the route were absent. Since #732 a write first reads `resolve-ids`; a bare
 * `GET *` ledger answered that read with command-result-not-found, and every replay criterion went red unnoticed.
 */
export function commandLookupsOnly(lookup: Route): Route {
  return (request, nth) => /^groups\/[^/]+\/commands\/[^/]+$/.test(request.path)
    ? (typeof lookup === "function" ? lookup(request, nth) : lookup)
    : { status: 404, body: { error: { code: "route-not-found", message: `${request.method} ${request.path}`, commandRevision: null, evidenceIds: [], retryable: false } } };
}

/** Run argv through the registry with captured output, against the panel at `stateDir`. */
export async function cli(argv: string[], stateDir: string, extra: Partial<CommandIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CommandIo = {
    stdout: (text) => { out.push(text); }, stderr: (text) => { err.push(text); },
    env: { ORCA_PANEL_DIR: "/nonexistent/panel", ORCA_PROJECTS_FILE: "/nonexistent/p.json" }, cwd: "/", stdinIsTTY: false, ...extra,
  };
  const code = await runRegistered([...argv, "--control-state-dir", stateDir], io);
  const stdout = out.join("");
  return { code, stdout, stderr: err.join(""), json: () => JSON.parse(stdout) as { schema: string; status: number; commandId?: string; body: any; request?: any } };
}
