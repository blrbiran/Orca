import express, { type Express, type Request, type Response } from "express";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { planLibraryImportBody, registerControlReadRoutes, verifyControlJsonBody, type ControlReadApiDeps } from "./controlApi.js";
import { sendControlError, sendMappedControlError } from "./controlErrors.js";
import { registerSocketProjectRoutes, type ProjectsDeps } from "./projects.js";
import { CLIENT_HEADER, CLIENT_PATTERN, DISPATCHED_RUN_HEADER } from "../control/commandClient.js";
import type { Principal } from "./permissions.js";
import type { PanelAuth } from "./auth.js";
import type { CliLoginRequests } from "./cliLogin.js";

/** CLI v2 spec §15.5: the person token header. Sent by the CLI only with --as-person. */
export const PERSON_TOKEN_HEADER = "x-orca-person-token";

// CLI v2 plan Task 1: the socket's name and path rules live in a module the CLI can load without the control routes.
export { CONTROL_SOCKET_NAME, controlSocketPath, socketPathTooLong } from "./controlSocketPath.js";
import { socketPathTooLong } from "./controlSocketPath.js";

/** `close()` resolves once the socket server has closed (in-flight requests finished); repeated calls return the same promise. */
export interface ControlSocketHandle { path: string; close(): Promise<void> }
export interface ControlSocketFailure { code: "control-socket-path-too-long" | "control-socket-path-occupied" | "control-socket-listen-failed"; detail: string }

/**
 * Spec §3.2: only the control routes; no page, no Host check -- there is no network peer. CLI v2 spec §15.3: a request
 * may carry a person token (`auth`, the panel's accounts; without it no token is live), and `orca login`/`logout` mint
 * and revoke one here.
 */
export function buildControlSocketApp(deps: ControlReadApiDeps, projects?: ProjectsDeps, auth?: PanelAuth, cliLogin?: CliLoginDeps): Express {
  const app = express();
  // Spec §4.2: before the body is read and for every verb, GET included. Attribution only, never authorization (§6).
  app.use((req, res, next) => {
    const client = req.header(CLIENT_HEADER);
    if (client === undefined || !CLIENT_PATTERN.test(client)) {
      sendControlError(res, 400, "control-client-invalid", `Socket requests carry ${CLIENT_HEADER}: cli|mcp[:<name>].`);
      return;
    }
    // Accounts spec §3.5: every socket request acts as the agent principal; the header names it, never authorizes it.
    // CLI v2 spec §15.4: a request from a run Orca dispatched carries its run id; present (any value) marks it.
    const dispatchedRun = req.header(DISPATCHED_RUN_HEADER);
    // CLI v2 spec §15.3: a token is checked on every request that carries one, a read too; one that is not live is refused
    // by name rather than ignored, so a stale login is never mistaken for the tier the caller asked for.
    const token = req.header(PERSON_TOKEN_HEADER);
    let person: { userId: string; name: string; roles: readonly ("owner" | "member")[] } | undefined;
    if (token !== undefined) {
      const current = auth?.authenticatePerson(token, auth.nowMs()) ?? null;
      if (current === null) {
        sendControlError(res, 401, "control-person-token-invalid", "The person token is not live (wrong, expired or revoked): run orca auth login again.");
        return;
      }
      person = { userId: current.user.id, name: current.user.name, roles: current.user.roles };
    }
    res.locals.orcaPrincipal = { kind: "agent", client, ...(dispatchedRun === undefined ? {} : { dispatchedRun }), ...(person === undefined ? {} : { person }) } satisfies Principal;
    next();
  });
  app.use(planLibraryImportBody);
  app.use(express.json({ limit: "64kb", verify: verifyControlJsonBody }));
  if (auth !== undefined) registerPersonRoutes(app, auth);
  if (auth !== undefined && cliLogin !== undefined) registerCliLoginRoutes(app, auth, cliLogin);
  // CLI v2 spec §14 R4: plan registration over the socket, by the HTTP route's own handler (projects.ts).
  if (projects !== undefined) registerSocketProjectRoutes(app, projects);
  registerArtifactReclaimRoute(app, deps);
  registerOrphanReclaimRoute(app, deps);
  registerControlReadRoutes(app, deps, "socket");
  app.use((_req, res) => { sendControlError(res, 404, "route-not-found", "The control socket serves only /api/control routes."); });
  return app;
}

const integerAtLeast0 = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

/**
 * Tester #468 (human ruling 2026-11-25, session 5d3d0c09): `orca gc --include-artifacts --apply` asks the panel, which
 * deletes inside its admission gate (WebControlService.reclaimArtifacts). Socket only: a run Orca dispatched is refused --
 * deleting evidence is a person's act, as `orca gc --apply` is run from a terminal.
 */
function registerArtifactReclaimRoute(app: Express, deps: ControlReadApiDeps): void {
  app.post("/api/control/gc/artifacts", (req, res) => {
    const principal = res.locals.orcaPrincipal as Principal;
    if (principal.kind === "agent" && principal.dispatchedRun !== undefined) {
      sendControlError(res, 403, "control-dispatched-run-refused", `orca gc --include-artifacts --apply is not done by a run Orca dispatched (${principal.dispatchedRun}); a person reclaims artifacts from a terminal they attend.`);
      return;
    }
    if (deps.service === undefined) {
      sendControlError(res, 409, "gc-artifacts-needs-control", "this panel runs without the task control plane, so it holds no artifacts to reclaim");
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const known = ["olderThanDays", "keepLast", "includeUncleaned", "groupId"];
    if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !known.includes(key))
      || (body.olderThanDays !== undefined && !integerAtLeast0(body.olderThanDays)) || (body.keepLast !== undefined && !integerAtLeast0(body.keepLast))
      || (body.includeUncleaned !== undefined && typeof body.includeUncleaned !== "boolean") || (body.groupId !== undefined && typeof body.groupId !== "string")) {
      sendControlError(res, 400, "query-invalid", "gc/artifacts takes { olderThanDays?: integer >= 0, keepLast?: integer >= 0, includeUncleaned?: boolean, groupId?: string }");
      return;
    }
    const options = {
      ...(body.olderThanDays === undefined ? {} : { olderThanDays: body.olderThanDays as number }),
      ...(body.keepLast === undefined ? {} : { keepLast: body.keepLast as number }),
      ...(body.includeUncleaned === true ? { includeUncleaned: true } : {}),
      ...(typeof body.groupId === "string" ? { groupId: body.groupId } : {}),
    };
    deps.service.reclaimArtifacts(options).then(
      (result) => { res.json({ schema: "orca-gc-artifacts-v1", ...result }); },
      (error: unknown) => { sendMappedControlError(res, error); },
    );
  });
}

/**
 * #670 orphan GC (spec §4.1-§4.2): `orca gc --orphans --apply` asks the panel, the store's only writer. Socket only; a run
 * Orca dispatched is refused (as gc/artifacts). No person token (owner ruling 2026-12-18). A panel without a projects file
 * cannot tell which groups no project owns: `registry-not-authoritative`.
 */
function registerOrphanReclaimRoute(app: Express, deps: ControlReadApiDeps): void {
  app.post("/api/control/gc/orphans", (req, res) => {
    const principal = res.locals.orcaPrincipal as Principal;
    if (principal.kind === "agent" && principal.dispatchedRun !== undefined) {
      sendControlError(res, 403, "control-dispatched-run-refused", `orca gc --orphans --apply is not done by a run Orca dispatched (${principal.dispatchedRun}); a person runs it from a terminal they attend.`);
      return;
    }
    if (deps.service === undefined) {
      sendControlError(res, 409, "gc-orphans-needs-control", "this panel runs without the task control plane, so it holds no groups to reclaim");
      return;
    }
    if (!deps.service.orphanReclaimAvailable()) {
      sendControlError(res, 409, "registry-not-authoritative", "this panel runs on --repo projects, not a projects file; it cannot say which groups no project owns, so nothing is reclaimed");
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    // `expectFk` (an older CLI's #666 list) is still accepted and ignored: the panel removes those rows at its open (R4.5).
    const known = ["olderThanDays", "includeUncleaned", "groupId", "expect", "expectFk"];
    const expectValid = Array.isArray(body.expect) && body.expect.every((entry) => typeof entry === "object" && entry !== null
      && typeof (entry as { groupId?: unknown }).groupId === "string" && Number.isSafeInteger((entry as { revision?: unknown }).revision));
    if (typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !known.includes(key))
      || !integerAtLeast0(body.olderThanDays) || (body.includeUncleaned !== undefined && typeof body.includeUncleaned !== "boolean")
      || (body.groupId !== undefined && typeof body.groupId !== "string") || !expectValid
      || (body.expectFk !== undefined && !(Array.isArray(body.expectFk) && body.expectFk.every((rowid) => Number.isSafeInteger(rowid))))) {
      sendControlError(res, 400, "query-invalid", "gc/orphans takes { olderThanDays: integer >= 0, includeUncleaned?: boolean, groupId?: string, expect: [{ groupId, revision }] }");
      return;
    }
    const options = {
      olderThanDays: body.olderThanDays as number,
      ...(body.includeUncleaned === true ? { includeUncleaned: true } : {}),
      ...(typeof body.groupId === "string" ? { groupId: body.groupId } : {}),
    };
    deps.service.reclaimOrphans(options, body.expect as Array<{ groupId: string; revision: number }>).then(
      (result) => { res.json({ schema: "orca-gc-orphans-v1", ...result }); },
      (error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === "string" && code.startsWith("orphan-")) { sendControlError(res, 409, code, (error as Error).message); return; }
        sendMappedControlError(res, error);
      },
    );
  });
}

/**
 * CLI v2 spec §15.3: `orca login` ({name, password} -> a person token, its own `cli` session) and `orca logout` (revokes
 * the session of the token it carries). Refusals by the Web login's codes; the throttle is the Web login's.
 */
function registerPersonRoutes(app: Express, auth: PanelAuth): void {
  app.post("/api/control/person/login", (req, res) => {
    const body = req.body as { name?: unknown; password?: unknown } | undefined;
    if (typeof body?.name !== "string" || typeof body.password !== "string") {
      sendControlError(res, 400, "control-non-json-payload", "person/login wants {name, password} strings");
      return;
    }
    auth.personLogin(body.name, body.password, auth.nowMs()).then((result) => {
      if (result.ok) { res.json({ token: result.token, sid: result.sid, user: { id: result.user.id, name: result.user.name }, expiresAt: result.expiresAt }); return; }
      if (result.code === "login-throttled") sendControlError(res, 429, "login-throttled", `too many failed logins for this name; wait ${result.retryAfterSec} s and try again`, { retryable: true });
      else sendControlError(res, 401, "login-failed", "the name or the password is wrong");
    }, (error: unknown) => { sendMappedControlError(res, error); });
  });
  app.post("/api/control/person/logout", (req, res) => {
    const principal = res.locals.orcaPrincipal as Principal;
    const token = req.header(PERSON_TOKEN_HEADER);
    const current = token === undefined || principal.kind !== "agent" || principal.person === undefined ? null : auth.authenticatePerson(token, auth.nowMs());
    if (current === null) { sendControlError(res, 401, "control-person-token-invalid", "logout wants the live person token it ends"); return; }
    auth.logout(current.claims.sid, auth.nowMs());
    res.json({ revoked: current.claims.sid });
  });
}

/** CLI browser login spec §6: the panel's open requests and the URL its Web app answers at (known after listen). */
export interface CliLoginDeps { requests: CliLoginRequests; panelUrl: string }

const intOrNull = (value: unknown): number | null => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null);

/**
 * CLI browser login spec §6: `orca auth login` starts a request, then polls with its request id until an owner approves or
 * denies its code in the browser, or it expires; the person token is minted at that collect (§6.5). Every answer is at
 * once (§6.3): a held response would delay the panel's shutdown. The token is the only secret any of these answers carries.
 */
function registerCliLoginRoutes(app: Express, auth: PanelAuth, deps: CliLoginDeps): void {
  const refusedAs = { "cli-login-unknown": [404, "no open login request has this id (the panel may have restarted): run orca auth login again"], "cli-login-expired": [409, "the login request expired: run orca auth login again"], "cli-login-busy": [429, "too many login requests are open; let one finish or expire"] } as const;
  const refuse = (res: Response, code: keyof typeof refusedAs): void => { const [status, message] = refusedAs[code]; sendControlError(res, status, code, message, { retryable: code === "cli-login-busy" }); };
  const requestIdOf = (req: Request, res: Response): string | undefined => {
    const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
    if (typeof requestId === "string") return requestId;
    sendControlError(res, 400, "control-non-json-payload", "this route wants {requestId} as a string");
    return undefined;
  };
  app.post("/api/control/person/cli-login", (req, res) => {
    const principal = res.locals.orcaPrincipal as Principal;
    // Spec §6.7: defence in depth beside the CLI's own refusal; a process that unsets the variable is not stopped.
    if (principal.kind === "agent" && principal.dispatchedRun !== undefined) {
      sendControlError(res, 403, "control-dispatched-run-refused", `orca auth login is not run by a run Orca dispatched (${principal.dispatchedRun}); a person runs it in a terminal they attend`);
      return;
    }
    const body = (req.body ?? {}) as { pid?: unknown; ppid?: unknown; cwd?: unknown; startedAt?: unknown };
    const started = deps.requests.start({
      client: principal.kind === "agent" ? principal.client : "web",
      pid: intOrNull(body.pid), ppid: intOrNull(body.ppid),
      cwd: typeof body.cwd === "string" && body.cwd.length <= 4096 ? body.cwd : null,
      startedAt: intOrNull(body.startedAt),
    });
    if ("refused" in started) { refuse(res, started.refused); return; }
    res.json({ requestId: started.requestId, code: started.code, url: `${deps.panelUrl}/#cli-login/${started.code}`, expiresAt: started.expiresAt, pollMs: deps.requests.pollMs });
  });
  app.post("/api/control/person/cli-login/poll", (req, res) => {
    const requestId = requestIdOf(req, res);
    if (requestId === undefined) return;
    const collected = deps.requests.collect(requestId);
    if ("refused" in collected) { refuse(res, collected.refused); return; }
    if (collected.state === "pending") { res.json({ state: "pending", pollMs: deps.requests.pollMs }); return; }
    // Spec §6.5: the approver is read again here; one disabled or no longer an owner since approving issues nothing.
    const approver = collected.state === "approved" ? auth.cliLoginApprover(collected.approverId) : null;
    if (approver === null) {
      sendControlError(res, 403, "cli-login-denied", collected.state === "denied" ? "the login request was denied in the browser" : "the account that approved may no longer approve a CLI login");
      return;
    }
    const issued = auth.issuePersonToken(approver, auth.nowMs());
    res.json({ token: issued.token, sid: issued.sid, user: { id: issued.user.id, name: issued.user.name }, expiresAt: issued.expiresAt });
  });
  app.post("/api/control/person/cli-login/cancel", (req, res) => {
    const requestId = requestIdOf(req, res);
    if (requestId === undefined) return;
    const cancelled = deps.requests.cancel(requestId);
    if ("refused" in cancelled) { refuse(res, cancelled.refused); return; }
    res.json(cancelled);
  });
}

/** Spec §6.1: the URL the CLI is given -- a wildcard bind is reached at 127.0.0.1, an IPv6 address in brackets. */
export function panelUrlFor(bind: string, port: number): string {
  const host = bind === "0.0.0.0" || bind === "::" || bind === "" ? "127.0.0.1" : bind.includes(":") ? `[${bind}]` : bind;
  return `http://${host}:${port}`;
}

const isSocketAt = (path: string): boolean | null => {
  try { return lstatSync(path).isSocket(); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
};

/**
 * Spec §3.1: called only by the process holding the store lock, after recovery. A socket already at the path is a dead
 * owner's leftover and is replaced; anything else there is not ours to remove.
 */
export async function bindControlSocket(app: Express, path: string): Promise<ControlSocketHandle | ControlSocketFailure> {
  if (socketPathTooLong(path)) return { code: "control-socket-path-too-long", detail: `${Buffer.byteLength(path)} bytes: ${path}` };
  const server: Server = createServer(app);
  try {
    const existing = isSocketAt(path);
    if (existing === false) return { code: "control-socket-path-occupied", detail: path };
    // Safe only because socket close always completes before control.close() releases the store lock (spec §3.3).
    if (existing === true) unlinkSync(path);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, () => resolve()); });
    chmodSync(path, 0o600);
  } catch (error) {
    server.close();
    return { code: "control-socket-listen-failed", detail: error instanceof Error ? error.message : String(error) };
  }
  let closing: Promise<void> | null = null;
  return {
    path,
    close() {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => {
          try { if (isSocketAt(path) === true) unlinkSync(path); } catch { /* the file is already gone or not ours */ }
          resolve();
        });
        server.closeIdleConnections();
      });
      return closing;
    },
  };
}
