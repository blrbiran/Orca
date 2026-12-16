import { execFile } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { afterEach, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { runTool } from "../../src/entry/mcp.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { webFixture } from "../control/fixtures/web.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { overSocket } from "./fixtures/socketPanel.js";

const exec = promisify(execFile);
const checkout = resolve(import.meta.dirname, "../..");
const base = "/api/control/";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const fields = ["--json", "--fields", "goal,goal,stopState"];
const probe = "group-list?fields=goal%2CstopState%2CrepoId";

type Override = { status: number; body: unknown } | "bad-json" | "truncate";

async function setup(indexed = false) {
  const fixture = await webFixture();
  cleanups.push(fixture.dispose);
  const { store, root } = fixture;
  const requests: Array<{ path: string; client?: string; dispatchedRun?: string }> = [];
  let override: Override | undefined;
  let overrideRoute = "group-list";
  const app = express();
  app.use((req, res, next) => {
    requests.push({ path: req.url.slice(base.length), client: req.header("x-orca-client"), dispatchedRun: req.header("x-orca-dispatched-run") });
    if (req.path !== `${base}${overrideRoute}` || override === undefined) return next();
    if (override === "bad-json") { res.status(404).type("json").send("{"); return; }
    if (override === "truncate") {
      res.writeHead(200, { "content-type": "application/json", "content-length": 500 });
      res.write("{", () => req.socket.end());
      return;
    }
    res.status(override.status).json(override.body);
  });
  const deps = { store, epoch: "test-epoch", service: new WebControlService(fixture.deps),
    openMembershipRead: indexed ? "verified-membership-snapshot" as const : undefined,
    config: { async readView(): Promise<never> { throw new Error("unexpected provider config read"); } } };
  app.use(buildControlSocketApp(deps, {
    opts: { repos: [{ projectKey: "known", path: join(root, "repo"), kind: "dir" }] },
    controlRepoId: (key) => key === "known" ? "repo" : null,
  }));
  const socket = await bindControlSocket(app, controlSocketPath(store.stateDir));
  if (!("close" in socket)) throw new Error(JSON.stringify(socket));
  cleanups.push(socket.close);
  const env = { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: join(root, ".config"),
    ORCA_CONTROL_DIR: root, ORCA_PANEL_DIR: join(root, "panel"), ORCA_PROJECTS_FILE: join(root, "projects.json"),
    ORCA_CCLOOP_BIN: process.env.ORCA_CCLOOP_BIN, ORCA_DISPATCHED_RUN: "fixture-run" };
  async function cli(...args: string[]) {
    requests.length = 0;
    const result = await exec(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "tsx", "src/cli.ts", "group", "list", ...args,
      "--control-state-dir", store.stateDir], { cwd: checkout, env, timeout: 8_000 }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: Error & { code?: unknown; stdout: string; stderr: string }) => {
        // An incomplete socket response must produce an error, even if the child exits with no outstanding handles.
        if (typeof error.code !== "number") throw error;
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      });
    return { ...result, paths: requests.map((request) => request.path) };
  }
  return { ...fixture, cli, deps, env, requests,
    get: (path: string) => overSocket(socket.path, "GET", base + path),
    setOverride: (answer: Override | undefined, route = "group-list") => { override = answer; overrideRoute = route; } };
}

type Harness = Awaited<ReturnType<typeof setup>>;
async function legacyRefusal(h: Harness) {
  const { status, text } = await h.get("no-such-route");
  expect(status).toBe(404);
  return { status, body: JSON.parse(text) };
}

it("lists the same scoped fields in V1 order over a smaller response", async () => {
  const h = await setup();
  h.importDeferred("archived");
  h.importDeferred("other", "other-repo");
  h.importDeferred("unreadable", "other-repo");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id='archived'").run('{"at":100,"actor":"human"}');
  h.store.db.prepare("UPDATE groups SET body='{}' WHERE id='unreadable'").run();
  const full = await h.get("summary");
  expect(full.status).toBe(200);
  const summary = JSON.parse(full.text);
  expect(summary.groups.map((row: { groupId: string; repoId: string }) => [row.groupId, row.repoId])).toEqual([
    ["archived", "repo"], ["g", "repo"], ["other", "other-repo"],
  ]);
  expect(summary.unreadable).toEqual([expect.objectContaining({ groupId: "unreadable" })]);
  const expected = { schema: "orca-cli-response-v1", status: 200, body: { ...summary, groups: [
    { groupId: "archived", stopState: null, goal: "ship" }, { groupId: "g", stopState: null, goal: "ship" },
  ] } };

  const compact = await h.cli("--project", "known", ...fields);
  expect(compact.paths).toEqual(["projects", probe]);
  expect(compact.code).toBe(0);
  expect(compact.stderr).toBe("");
  expect(JSON.parse(compact.stdout)).toEqual(expected);
  expect(compact.stdout).toBe(JSON.stringify(expected) + "\n");
  const optional = await h.cli("--project", "known", "--json", "--fields", "goal,storedState,stopState");
  expect(JSON.parse(optional.stdout).body.groups).toEqual([
    { groupId: "archived", storedState: "draft", stopState: null, goal: "ship" }, { groupId: "g", stopState: null, goal: "ship" },
  ]);
  const decorated = await h.cli("--json", "--fields", "needsYou,goal,awaitingConfirm,counts");
  expect(decorated.code).toBe(0);
  const decoratedGroups = summary.groups.map(({ groupId, goal, counts, needsYou, awaitingConfirm }: Record<string, unknown>) =>
    ({ groupId, goal, counts, needsYou, awaitingConfirm }));
  expect(decorated.stdout).toBe(JSON.stringify({ ...expected, body: { ...summary, groups: decoratedGroups } }) + "\n");
  const wire = await h.get(probe);
  expect(wire.status).toBe(200);
  expect(Buffer.byteLength(wire.text)).toBeLessThan(Buffer.byteLength(full.text));

  const text = await h.cli("--project", "known");
  expect(text.code).toBe(0);
  expect(text.paths).toEqual(["projects", expect.stringMatching(/^group-list\?fields=/)]);
  const wireFields = new URLSearchParams(text.paths[1]!.split("?")[1]).get("fields")?.split(",");
  expect(wireFields?.sort()).toEqual(["archiveKind", "archived", "commandRevision", "completion", "counts", "goal", "overGrant", "repoId", "state", "stopState", "storedState"]);
  expect(text.stdout.trim().split("\n").map((line) => line.split("  ")[0])).toEqual(["g", "archived"]);
  h.setOverride(await legacyRefusal(h));
  const legacyText = await h.cli("--project", "known");
  expect(legacyText.paths).toEqual([...text.paths, "summary"]);
  expect(legacyText.stdout).toBe(text.stdout);

  // #646: the user chose the narrow default; the complete V1 oracle now uses the explicit compatibility option.
  const complete = await h.cli("--json", "--full");
  expect(complete.paths).toEqual(["summary"]);
  expect(complete.stdout).toBe(`{"schema":"orca-cli-response-v1","status":200,"body":${full.text}}\n`);
});

const currentRoute = "group-list-current";

it("defaults to exact terminal inventory rows without hiding current summaries or project totals", async () => {
  const h = await setup();
  h.importDeferred("archive");
  h.importDeferred("closed", "other-repo");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id='archive'")
    .run('{"at":100,"actor":"human"}');
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?),'$.status','done') WHERE id='closed'")
    .run('{"at":101,"actor":"human","kind":"closed"}');
  const live = await h.cli("--json");
  expect(live.code, live.stderr).toBe(0);
  expect(live.paths).toEqual([currentRoute]);
  expect(JSON.parse(live.stdout).body).toMatchObject({ schema: "orca-control-group-list-current-v1",
    totalGroups: 3, archivedGroups: 1, closedGroups: 1, groups: [
      { groupId: "archive", repoId: "repo", state: "archived" },
      { groupId: "closed", repoId: "other-repo", state: "closed" },
      { groupId: "g", repoId: "repo", goal: "ship" },
    ] });
  expect(JSON.parse(live.stdout).body.groups.slice(0,2)).toEqual([
    { groupId: "archive", repoId: "repo", state: "archived" }, { groupId: "closed", repoId: "other-repo", state: "closed" },
  ]);
  const scoped = await h.cli("--project", "known", "--json");
  expect(scoped.paths).toEqual(["projects", currentRoute]);
  expect(JSON.parse(scoped.stdout).body).toMatchObject({ totalGroups: 2, archivedGroups: 1, closedGroups: 0 });
  h.setOverride(await legacyRefusal(h),currentRoute);
  const fallback = await h.cli("--json");
  expect(fallback.paths).toEqual([currentRoute,"summary"]);
  expect(JSON.parse(fallback.stdout)).toEqual(JSON.parse(live.stdout));
});

it("reads cold archive identity without opening its damaged proposal and sends less inventory than full", async () => {
  const h = await setup();
  const archive = h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?");
  for (let i=0; i<30; i++) {
    const id = `archive-${i}`;
    h.importDeferred(id);
    archive.run('{"at":100,"actor":"human"}',id);
  }
  expect(h.store.db.prepare("UPDATE budget_proposals SET body=' '||body WHERE group_id='archive-0'").run().changes).toBe(1);
  const counters = installControlReadCounters(h.store);
  cleanups.push(async () => counters.restore());
  const proposalReads = () => counters.snapshot().executions.filter(read => read.sql.includes("FROM budget_proposals WHERE group_id=?")).length;
  const full = await h.get("summary");
  expect(JSON.parse(full.text).unreadable).toEqual([expect.objectContaining({groupId:"archive-0"})]);
  const fullReads = proposalReads();
  expect(fullReads).toBeGreaterThanOrEqual(30);
  counters.reset();
  const narrow = await h.get(currentRoute);
  expect(fullReads - proposalReads()).toBeGreaterThanOrEqual(30);
  expect(narrow.status).toBe(200);
  expect(JSON.parse(narrow.text).groups[0]).toEqual({groupId:"archive-0",repoId:"repo",state:"archived"});
  expect(JSON.parse(narrow.text).archivedGroups).toBe(30);
  expect(Buffer.byteLength(narrow.text)).toBeLessThan(Buffer.byteLength(full.text)/2);
  h.setOverride(await legacyRefusal(h),currentRoute);
  const fallback = JSON.parse((await h.cli("--json")).stdout).body;
  expect(fallback.archivedGroups).toBe(29);
  expect(fallback.unreadable).toEqual(JSON.parse(full.text).unreadable);
});

it("uses live identity after an indexed archive changes project and after it is reopened", async () => {
  const h = await setup(true);
  h.importDeferred("moved");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id='moved'")
    .run('{"at":100,"actor":"human"}');
  expect(advanceGroupMembership(h.store)).toEqual({ kind: "pending", visited: 0 });
  expect(advanceGroupMembership(h.store).kind).toBe("ready");
  // Model a terminal fact with matching kind but stale repo metadata after a prior writer processed the dirty key.
  h.store.db.prepare("UPDATE derived_group_terminal SET repo_id='other-repo' WHERE id='moved'").run();
  const first = await h.get(currentRoute);
  expect(first.status).toBe(200);
  expect(JSON.parse(first.text).groups).toContainEqual({groupId:"moved",repoId:"repo",state:"archived"});
  h.store.db.prepare("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='moved'").run();
  const reopen = await h.get(currentRoute);
  expect(reopen.status).toBe(200);
  expect(JSON.parse(reopen.text)).toMatchObject({archivedGroups:0,totalGroups:2});
  expect(JSON.parse(reopen.text).groups.filter((row: {groupId:string}) => row.groupId === "moved"))
    .toEqual([expect.objectContaining({groupId:"moved",repoId:"repo",goal:"ship"})]);
});

it("does not read full history after malformed current success or a refusal other than route-not-found", async () => {
  const h = await setup();
  const absence = await legacyRefusal(h);
  for (const override of [{status:200,body:{schema:"orca-control-group-list-current-v1"}},
    {status:404,body:{error:{...absence.body.error,code:"group-not-found"}}}]) {
    h.setOverride(override,currentRoute);
    const answer = await h.cli("--json");
    expect(answer.paths).toEqual([currentRoute]);
    expect(answer.code).not.toBe(0);
  }
  for (const flags of [["--full"],["--json","--full","--fields","goal"]]) {
    const answer = await h.cli(...flags);
    expect(answer.paths).toEqual([]);
    expect(answer.code).not.toBe(0);
  }
});

it("falls back once after the old socket's validated 404 and keeps the CLI and MCP headers", async () => {
  const h = await setup();
  h.setOverride(await legacyRefusal(h));
  const compact = await h.cli("--project", "known", ...fields);
  expect(compact.paths).toEqual(["projects", probe, "summary"]);
  expect(compact.code).toBe(0);
  expect(JSON.parse(compact.stdout).body.groups).toEqual([{ groupId: "g", stopState: null, goal: "ship" }]);
  expect(h.requests).toEqual(compact.paths.map((path) => ({ path, client: "cli", dispatchedRun: "fixture-run" })));
  h.requests.length = 0;
  const mcp = await runTool({ args: ["group", "list", "--project", "known", ...fields] }, { client: "mcp:test", stateDirFlag: h.store.stateDir, env: h.env });
  expect(mcp).toEqual({ text: compact.stdout.trim(), isError: false });
  expect(h.requests).toEqual(compact.paths.map((path) => ({ path, client: "mcp:test", dispatchedRun: "fixture-run" })));
});

it.each([
  { name: "403 with the old code", status: 403, code: "route-not-found", exit: 2 },
  { name: "404 with a different code", status: 404, code: "group-not-found", exit: 2 },
  { name: "incomplete 404 envelope", status: 404, code: "route-not-found", exit: 2, incomplete: true },
  { name: "non-JSON 404", override: "bad-json", code: "control-cli-response-invalid", exit: 1 },
  { name: "truncated success", override: "truncate", code: "control-socket-error", exit: 1 },
  { name: "wrong success schema", status: 200, code: "control-cli-response-invalid", exit: 1 },
  { name: "success missing a required requested field", status: 200, code: "control-cli-response-invalid", exit: 1, missing: true },
] as const)("refuses $name without fallback", async (test) => {
  const h = await setup();
  const legacy = await legacyRefusal(h);
  if ("override" in test) h.setOverride(test.override);
  else if (test.status === 200) {
    const full = JSON.parse((await h.get("summary")).text);
    h.setOverride({ status: 200, body: "missing" in test ? { ...full, schema: "orca-control-group-list-v1", groups: [{ groupId: "g", repoId: "repo", goal: "ship" }] } : full });
  } else {
    const error = "incomplete" in test ? { code: test.code } : { ...legacy.body.error, code: test.code };
    h.setOverride({ status: test.status, body: { error } });
  }
  const result = await h.cli("--project", "known", ...fields);
  expect(result.paths).toEqual(["projects", probe]);
  expect(result.code).toBe(test.exit);
  expect(JSON.parse(result.stdout).body.error.code).toBe(test.code);
});

it("resolves the project before validating fields and never lists after either refusal", async () => {
  const h = await setup();
  for (const [project, code] of [["missing", "project-not-found"], ["known", "control-cli-argument-invalid"]]) {
    const result = await h.cli("--project", project!, "--json", "--fields", "unknown");
    expect(result.paths).toEqual(["projects"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).body.error.code).toBe(code);
  }
});

it("rejects invalid field queries over the socket and keeps the route off the web listener", async () => {
  const h = await setup();
  for (const path of ["group-list", "group-list?fields=", "group-list?fields=goal,goal", "group-list?fields=goal&fields=goal", "group-list?fields=__proto__", `group-list?fields=${"goal,".repeat(400)}goal`]) {
    const result = await h.get(path);
    expect(result.status).toBe(400);
    expect(JSON.parse(result.text).error.code).toBe("query-invalid");
  }
  const idOnly = await h.get("group-list?fields=groupId");
  expect(idOnly.status).toBe(200);
  expect(JSON.parse(idOnly.text)).toMatchObject({ schema: "orca-control-group-list-v1", groups: [{ groupId: "g" }] });
  expect(Object.keys(JSON.parse(idOnly.text).groups[0])).toEqual(["groupId"]);

  const web = express();
  registerControlReadRoutes(web, h.deps, "web");
  const server = web.listen(0, "127.0.0.1");
  cleanups.push(() => new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done())));
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("expected a local HTTP listener");
  expect((await fetch(`http://127.0.0.1:${address.port}${base}summary`)).status).toBe(200);
  expect((await fetch(`http://127.0.0.1:${address.port}${base}${probe}`)).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${address.port}${base}${currentRoute}`)).status).toBe(404);
});
