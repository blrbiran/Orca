import { execFile } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { afterEach, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { runTool } from "../../src/entry/mcp.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { webFixture } from "../control/fixtures/web.js";
import { overSocket } from "./fixtures/socketPanel.js";

const exec = promisify(execFile);
const checkout = resolve(import.meta.dirname, "../..");
const base = "/api/control/";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const fields = ["--json", "--fields", "goal,goal,stopState"];
const probe = "group-list?fields=goal%2CstopState%2CrepoId";

type Override = { status: number; body: unknown } | "bad-json" | "truncate";

async function setup() {
  const fixture = await webFixture();
  cleanups.push(fixture.dispose);
  const { store, root } = fixture;
  const requests: Array<{ path: string; client?: string; dispatchedRun?: string }> = [];
  let override: Override | undefined;
  const app = express();
  app.use((req, res, next) => {
    requests.push({ path: req.url.slice(base.length), client: req.header("x-orca-client"), dispatchedRun: req.header("x-orca-dispatched-run") });
    if (req.path !== `${base}group-list` || override === undefined) return next();
    if (override === "bad-json") { res.status(404).type("json").send("{"); return; }
    if (override === "truncate") {
      res.writeHead(200, { "content-type": "application/json", "content-length": 500 });
      res.write("{", () => req.socket.end());
      return;
    }
    res.status(override.status).json(override.body);
  });
  const deps = { store, epoch: "test-epoch", service: new WebControlService(fixture.deps),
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
    setOverride: (answer: Override | undefined) => { override = answer; } };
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

  const complete = await h.cli("--json");
  expect(complete.paths).toEqual(["summary"]);
  expect(complete.stdout).toBe(`{"schema":"orca-cli-response-v1","status":200,"body":${full.text}}\n`);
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
});
