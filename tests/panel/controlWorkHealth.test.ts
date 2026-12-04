import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import express from "express";
import { afterEach, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { webFixture } from "../control/fixtures/web.js";
import { overSocket } from "./fixtures/socketPanel.js";

const exec = promisify(execFile);
const checkout = resolve(import.meta.dirname, "../..");
const base = "/api/control/";
const absent = { status: 404, body: { error: { code: "route-not-found" } } };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function setup({ epoch = "test-epoch", configured = true } = {}) {
  const fixture = await webFixture();
  cleanups.push(fixture.dispose);
  const { store, root } = fixture;
  const requests: string[] = [];
  let override: { status: number; body: unknown } | "bad-json" | "timeout" | "drop" | "truncate" | undefined;
  const app = express();
  app.use((req, res, next) => {
    const path = req.path.slice(base.length);
    requests.push(path);
    if (path !== "work-health" || override === undefined) return next();
    if (override === "bad-json") { res.status(200).type("json").send("{"); return; }
    if (override === "timeout") return;
    if (override === "drop") { req.socket.destroy(); return; }
    if (override === "truncate") {
      res.writeHead(200, { "content-type": "application/json", "content-length": 500 });
      res.write("{", () => req.socket.end());
      return;
    }
    res.status(override.status).json(override.body);
  });
  const service = new WebControlService(fixture.deps);
  const deps = { store, epoch, config: { async readView(): Promise<never> { throw new Error("unexpected provider config read"); } },
    ...(configured ? { service } : {}) };
  app.use(buildControlSocketApp(deps));
  const socket = await bindControlSocket(app, controlSocketPath(store.stateDir));
  if (!("close" in socket)) throw new Error(JSON.stringify(socket));
  cleanups.push(socket.close);
  const env = { PATH: process.env.PATH, HOME: root, ORCA_PANEL_DIR: join(root, "panel"),
    ORCA_CONTROL_DIR: root, ORCA_PROJECTS_FILE: join(root, "projects.json"), ORCA_LAUNCH_AGENTS_DIR: join(root, "LaunchAgents"),
    XDG_CONFIG_HOME: join(root, ".config"), ORCA_AGENTS_TABLE: join(root, "agents.json") };
  async function cli(...args: string[]) {
    requests.length = 0;
    const result = await exec(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "tsx", "src/cli.ts", ...args,
      "--control-state-dir", store.stateDir], { cwd: checkout, env }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: Error & { code?: unknown; stdout: string; stderr: string }) => {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      });
    return { ...result, requests: [...requests] };
  }
  return { ...fixture, cli, deps, get: (path: string) => overSocket(socket.path, "GET", base + path), setOverride: (answer: typeof override) => { override = answer; } };
}

const compactEmpty = { schema: "orca-control-work-health-v1", totalGroups: 0, openGroups: 0, blocked: 0,
  stopped: 0, refused: 0, blockers: 0, needsYou: 0, dispatchBlocked: false, confirming: [] };
const healthReads = (requests: string[]) => requests.filter((path) => ["summary", "recovery", "work-health"].includes(path));
const healthLines = (text: string) => text.split("\n").filter((line) => /^(ok|warn|fail) (work|panel):/.test(line));

async function parity(h: Awaited<ReturnType<typeof setup>>, args: string[], legacyReads = ["summary", "recovery"]) {
  h.setOverride(absent);
  const { requests: fallbackReads, ...legacy } = await h.cli(...args);
  h.setOverride(undefined);
  const { requests: compactReads, ...compact } = await h.cli(...args);
  expect(compact).toEqual(legacy);
  expect(healthReads(compactReads)).toEqual(["work-health"]);
  expect(healthReads(fallbackReads)).toEqual(["work-health", ...legacyReads]);
  return legacy;
}

it("sends one compact read and keeps complete text and JSON across ordered waits and terminal groups", async () => {
  const h = await setup();
  for (const id of ["z-limited", "archived", "closed", "hidden", "unreadable"]) h.importDeferred(id);
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.limit.tokens',1000000) WHERE id IN ('g','z-limited')").run();
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?").run('{"at":100,"actor":"human"}', "archived");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done','$.archived',json(?)) WHERE id=?").run('{"at":100,"actor":"human","kind":"closed"}', "closed");
  h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.flow',json(?)) WHERE id='hidden'").run('{"role":"child","flowRunId":"flow"}');
  h.store.db.prepare("UPDATE groups SET body='{}' WHERE id='unreadable'").run();
  const blocker = h.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES (?,?,NULL,'group','fixture','{\"evidenceIds\":[]}')");
  for (const id of ["archived", "closed", "hidden", "unreadable"]) blocker.run(id, id);
  const summary = await h.get("summary");
  const recovery = await h.get("recovery");
  expect(summary.status).toBe(200);
  expect(recovery.status).toBe(200);
  expect(JSON.parse(summary.text).groups.map(({ groupId }: { groupId: string }) => groupId)).toEqual(["archived", "closed", "g", "z-limited"]);
  expect(JSON.parse(recovery.text).blockers).toHaveLength(4);

  const text = await parity(h, ["status"]);
  expect(text.code).toBe(0);
  expect(healthLines(text.stdout)).toEqual([
    `ok panel: answering on ${controlSocketPath(h.store.stateDir)} (4 groups)`,
    "warn work: 2 groups, 0 blocked tasks, 0 stopped, 0 refused persistently, 2 recovery blockers, 2 needing you (g has a token limit, so Orca does not confirm it: confirm to start: orca group confirm g; z-limited has a token limit, so Orca does not confirm it: confirm to start: orca group confirm z-limited): work is waiting on a person -- read: orca recovery list, orca group list",
  ]);
  const json = await parity(h, ["status", "--json"]);
  expect(json.stdout.trim().split("\n")).toHaveLength(1);
  const compact = await h.get("work-health");
  expect(compact.status).toBe(200);
  expect(JSON.parse(compact.text)).toEqual({ ...compactEmpty, totalGroups: 4, openGroups: 2, blockers: 2, needsYou: 2,
    confirming: [{ groupId: "g", reason: "limited" }, { groupId: "z-limited", reason: "limited" }] });
  expect(Buffer.byteLength(compact.text)).toBeLessThan(Buffer.byteLength(summary.text) + Buffer.byteLength(recovery.text));
});

it.each(["ownerless global blocker", "corrupt deferred wake"])("keeps the successful panel line when legacy recovery refuses a %s", async (failure) => {
  const h = await setup({ configured: false });
  const db = h.store.db;
  db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('owned','g','group','fixture','{\"evidenceIds\":[]}')").run();
  if (failure === "ownerless global blocker") {
    db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES ('ownerless',NULL,'global','fixture','{\"evidenceIds\":[]}')").run();
    expect(JSON.parse((await h.get("overview")).text).steps).toContainEqual(expect.objectContaining({ groupId: null, reason: "fixture" }));
  } else {
    h.importDeferred("corrupt");
    db.prepare("UPDATE groups SET body='{' WHERE id='corrupt'").run();
    db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('broken-wake','corrupt','resume','{}',0)").run();
  }
  h.store.dispatchBlocked = true;
  expect((await h.get("recovery")).status).toBe(failure === "ownerless global blocker" ? 423 : 400);
  const legacy = await parity(h, ["status"]);
  expect(legacy.code).toBe(0);
  expect(healthLines(legacy.stdout)).toEqual([
    `ok panel: answering on ${controlSocketPath(h.store.stateDir)} (1 group)`,
    "warn work: 1 group, 0 blocked tasks, 0 stopped, 0 refused persistently, 0 recovery blockers, 1 needing you (dispatch blocked): work is waiting on a person -- read: orca recovery list, orca group list",
  ]);
  expect(JSON.parse((await h.get("work-health")).text)).toEqual({ ...compactEmpty, totalGroups: 1, openGroups: 1, needsYou: 1, dispatchBlocked: true });
});

it("keeps the legacy summary failure status and never reads recovery after it", async () => {
  const h = await setup({ epoch: "" });
  const summary = await h.get("summary");
  expect(summary.status).toBe(423);
  const result = await parity(h, ["status"], ["summary"]);
  expect(result.code).toBe(1);
  expect(healthLines(result.stdout)).toEqual([
    `fail panel: ${controlSocketPath(h.store.stateDir)} answered 423`,
    "warn work: unknown: the panel answered summary 423",
  ]);
  expect(await h.get("work-health")).toEqual(summary);
});

it.each([
  { name: "denied with the fallback code", answer: { status: 403, body: absent.body }, panel: "answered 403" },
  { name: "404 with a different code", answer: { status: 404, body: { error: { code: "group-not-found" } } }, panel: "answered 404" },
  { name: "404 with no code", answer: { status: 404, body: {} }, panel: "answered 404" },
  { name: "a forged success from another schema", answer: { status: 200, body: { ...compactEmpty, schema: "orca-control-summary-v1" } }, panel: "control-cli-response-invalid" },
  { name: "an unsafe count", answer: { status: 200, body: { ...compactEmpty, blocked: Number.MAX_SAFE_INTEGER + 1 } }, panel: "control-cli-response-invalid" },
  { name: "extra fields", answer: { status: 200, body: { ...compactEmpty, groups: [] } }, panel: "control-cli-response-invalid" },
  { name: "a malformed JSON answer", answer: "bad-json" as const, panel: "control-cli-response-invalid" },
  { name: "a dropped connection", answer: "drop" as const, panel: "control-socket-error" },
  { name: "a response truncated after its headers", answer: "truncate" as const, panel: "control-socket-error" },
  { name: "a timeout", answer: "timeout" as const, panel: "control-socket-timeout" },
])("reports $name with work unknown and no fallback", async ({ answer, panel }) => {
  const h = await setup();
  h.setOverride(answer);
  const result = await h.cli("status", "--json");
  expect(result.code).toBe(1);
  expect(healthReads(result.requests)).toEqual(["work-health"]);
  expect(JSON.parse(result.stdout).body.checks).toEqual(expect.arrayContaining([
    { level: "fail", subject: "panel", fact: expect.stringContaining(panel) },
    { level: "warn", subject: "work", fact: expect.stringMatching(/^unknown[: (]/) },
  ]));
});

it("does not expose the compact route on the web channel", async () => {
  const h = await setup();
  const app = express();
  registerControlReadRoutes(app, h.deps, "web");
  const webSocket = await bindControlSocket(app, join(h.store.stateDir, "web-test.sock"));
  if (!("close" in webSocket)) throw new Error(JSON.stringify(webSocket));
  cleanups.push(webSocket.close);
  const summary = await overSocket(webSocket.path, "GET", base + "summary");
  expect(summary.status).toBe(200);
  const compact = await overSocket(webSocket.path, "GET", base + "work-health");
  expect(compact.status).toBe(404);
  expect(JSON.parse(compact.text).error.code).toBe("route-not-found");
});

it("keeps doctor and all-field JSON group list on their legacy reads", async () => {
  const h = await setup();
  const doctor = await h.cli("doctor");
  expect(healthReads(doctor.requests)).toEqual(["summary", "recovery"]);
  const groups = await h.cli("group", "list", "--json");
  expect(groups.code).toBe(0);
  expect(healthReads(groups.requests)).toEqual(["summary"]);
  expect(JSON.parse(groups.stdout).body).toEqual(JSON.parse((await h.get("summary")).text));
});
