// CLI output spec 2026-12-23 R6: one world per result command, for tests/commands/resultWalk.test.ts. A world is built again
// for every run (several commands change what they read), under one temporary root: no path outside it (AGENTS.md Rule 17).
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PERSON_TOKEN_SCHEMA } from "../../../src/commands/person.js";
import type { CommandIo } from "../../../src/commands/types.js";
import { openControlStore } from "../../../src/control/store.js";
import { snapshotStore } from "../../../src/control/storeSnapshot.js";
import { buildReleaseArtifact, switchCurrentRelease } from "../../../src/service/release.js";
import { schemaVersion } from "../../../src/control/migrations.js";
import { TABLE, writeFakeCcloop } from "../../agents/fixtures/fakeCcloop.js";
import { buildFixture } from "../../metrics/buildFixture.js";
import { makeSandbox, seedPlan, writePlan } from "../../scheduler/sandbox.js";
import { fakePanel, type Route } from "./fakePanel.js";

export interface Case {
  /** Answers; exit 0 unless `exit` says otherwise. */
  argv: string[];
  /** The exit codes `argv` may end with. A code other than 0 still answers, and --quiet still prints it. */
  exit?: number[];
  /** Refused by name. Left out: a flag the command does not know. */
  refused?: string[];
  io?: Partial<CommandIo>;
}
type Fixture = (w: World) => Promise<Case>;
interface World { root: string; env: NodeJS.ProcessEnv; stateDir: string; cleanup: Array<() => Promise<void>> }

const roots: string[] = [];
export async function removeWorlds(): Promise<void> {
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
}

async function isolated(): Promise<World> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-walk-")));
  roots.push(root);
  for (const dir of ["panel", "corrections", "person"]) await mkdir(join(root, dir), { mode: 0o700 });
  return {
    root, stateDir: join(root, "state"), cleanup: [],
    env: {
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, ORCA_PANEL_DIR: join(root, "panel"), ORCA_CONTROL_DIR: join(root, "state"),
      ORCA_PROJECTS_FILE: join(root, "projects.json"), ORCA_PERSON_DIR: join(root, "person"), ORCA_CORRECTIONS_DIR: join(root, "corrections"),
      ORCA_AGENTS_TABLE: join(root, "agents.json"), ORCA_SERVICE_CHECKOUT: join(root, "checkout"),
    },
  };
}

/** The case of one run, in a world no other run has touched. */
export async function caseFor(fixture: Fixture): Promise<Case & { env: NodeJS.ProcessEnv; cwd: string; done(): Promise<void> }> {
  const w = await isolated();
  const made = await fixture(w);
  return { ...made, env: w.env, cwd: made.io?.cwd ?? w.root, done: async () => { for (const undo of w.cleanup) await undo(); } };
}

const state = (dir: string): string[] => ["--control-state-dir", dir];
async function store(w: World): Promise<string[]> {
  (await openControlStore({ stateDir: w.stateDir })).close();
  return state(w.stateDir);
}
const panel = async (routes: Record<string, Route>): Promise<string[]> => state((await fakePanel(routes)).dir);
const denied: Route = { status: 403, body: { error: { code: "control-person-token-required", message: "wants a person", retryable: false } } };

async function checkout(w: World): Promise<string> {
  const root = w.env.ORCA_SERVICE_CHECKOUT!;
  const files: Record<string, string> = {
    "dist/cli.js": "console.log('v1');\n",
    "dist/build-info.json": JSON.stringify({ schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "sha256:t", files: 1, builtAt: "2026-12-06T00:00:00.000Z", node: "v24" }),
    "dist/control/migrations.js": `export const schemaVersion = "${schemaVersion}";\n`,
    "web/dist/index.html": "<html></html>\n",
    "package.json": JSON.stringify({ name: "orca", version: "0.1.0" }),
    "package-lock.json": JSON.stringify({ name: "orca", version: "0.1.0", lockfileVersion: 3, packages: { "": { name: "orca", version: "0.1.0", dependencies: { zod: "^3.0.0" } }, "node_modules/zod": { version: "3.0.0" } } }),
    "node_modules/zod/package.json": JSON.stringify({ name: "zod", version: "3.0.0" }),
    "flows/builtin/x/template.yaml": "version: 1\n",
    "skills/orca-control/SKILL.md": "# orca-control\n",
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  await mkdir(join(root, "src"), { recursive: true });
  return root;
}
async function release(w: World): Promise<string> {
  const releases = join(w.env.ORCA_PANEL_DIR!, "releases");
  const { dir } = buildReleaseArtifact(await checkout(w), releases);
  switchCurrentRelease(releases, dir);
  return dir;
}
async function token(w: World): Promise<void> {
  await writeFile(join(w.env.ORCA_PERSON_DIR!, "token.json"), JSON.stringify({ schema: PERSON_TOKEN_SCHEMA, token: "fake.token", sid: "s", user: "ana", expiresAt: 1_900_000_000_000 }), { mode: 0o600 });
}
const signedIn = { token: "fake.token", sid: "s", user: { name: "ana" }, expiresAt: 1_900_000_000_000 };
const logout: Fixture = async (w) => {
  await token(w);
  return { argv: await panel({ "POST person/logout": { status: 200, body: {} } }), refused: await panel({ "POST person/logout": denied }) };
};
async function ccloop(w: World): Promise<void> {
  w.env.ORCA_CCLOOP_BIN = (await writeFakeCcloop(w.root)).binary;
}
async function ledgers(w: World, corruptMiddleLine: boolean): Promise<string> {
  const repos = join(w.root, "repos");
  await mkdir(repos);
  await buildFixture(repos, w.env.ORCA_CORRECTIONS_DIR!, { corruptMiddleLine });
  return repos;
}
const AS_OF = ["--as-of", "2026-09-09T00:00:00.000Z"];

/** Keyed by the command words. Every registry row whose handler returns a result has one; the walk fails otherwise. */
export const RESULT_FIXTURES: Record<string, Fixture> = {
  // Nothing is installed or running here, so the checks may fail: the rule is the exit code's, not the machine's.
  status: async () => ({ argv: [], exit: [0, 1] }),
  doctor: async () => ({ argv: [], exit: [0, 1] }),
  version: async () => ({ argv: [] }),
  help: async () => ({ argv: ["group"], refused: ["no-such-topic"] }),
  gc: async (w) => ({ argv: await store(w), refused: state(join(w.root, "none")) }),
  "auth login": async () => ({
    argv: await panel({
      "POST person/cli-login": { status: 200, body: { requestId: "R".repeat(43), code: "ABCD-EFGH", url: "http://127.0.0.1:4321/#cli-login/ABCD-EFGH", expiresAt: Date.now() + 300_000, pollMs: 1 } },
      "POST person/cli-login/poll": { status: 200, body: signedIn },
    }),
    refused: await panel({ "POST person/cli-login": denied }),
    io: { openUrl: async () => undefined },
  }),
  "auth logout": logout,
  logout,
  "auth status": async (w) => { await token(w); return { argv: [] }; },
  login: async () => ({
    argv: ["--name", "ana", ...await panel({ "POST person/login": { status: 200, body: signedIn } })],
    refused: ["--name", "ana", ...await panel({ "POST person/login": denied })],
    io: { readSecret: async () => "secret", stdinIsTTY: true },
  }),
  "store backup": async (w) => ({ argv: await store(w), refused: state(join(w.root, "none")) }),
  "store list": async (w) => ({ argv: await store(w) }),
  "store scrub": async (w) => ({ argv: await store(w), refused: state(join(w.root, "none")) }),
  "store restore": async (w) => {
    const at = await store(w);
    const { path } = snapshotStore(w.stateDir, w.stateDir, { reason: "manual" });
    return { argv: ["--from", path, "--dry-run", ...at], refused: ["--from", join(w.root, "none.snapshot"), "--force", ...at] };
  },
  "store remove": async (w) => {
    const at = await store(w);
    const { path } = snapshotStore(w.stateDir, w.stateDir, { reason: "manual" });
    return { argv: [basename(path), "--apply", ...at], refused: ["no-such-copy", "--apply", ...at] };
  },
  "release build": async (w) => { await checkout(w); return { argv: [] }; },
  "release list": async (w) => { await release(w); return { argv: [] }; },
  "release current": async (w) => { await release(w); return { argv: [] }; },
  "release verify": async (w) => { await release(w); return { argv: [], refused: ["--artifact", "previous"] }; },
  "release use": async (w) => { const dir = await release(w); return { argv: ["--artifact", basename(dir), "--no-restart", ...await store(w)], refused: ["--artifact", "previous"] }; },
  "project add": async () => ({
    argv: ["Web", "--path", "/repos/web", ...await panel({ "POST projects": { status: 201, body: { project: { projectKey: "web", kind: "repo", path: "/repos/web" } } } })],
    refused: ["Web", "--path", "/repos/web", ...await panel({ "POST projects": denied })],
  }),
  "project remove": async () => ({
    argv: ["web", ...await panel({ "POST projects/web/remove": { status: 200, body: { removed: { projectKey: "web", kind: "repo", path: "/repos/web" } } } })],
    refused: ["web", ...await panel({ "POST projects/web/remove": denied })],
  }),
  "project register-plan": async () => {
    const projects: Route = { status: 200, body: { source: "command-line", projects: [{ projectKey: "web", name: "web", path: "/repos/web", controlRepoId: "r" }] } };
    const at = await panel({ "GET projects": projects, "POST projects/web/plans": { status: 201, body: { path: "plans/a.json" } } });
    return { argv: ["plans/a.json", "--project", "web", ...at], refused: ["/elsewhere/a.json", "--project", "web", ...at], io: { cwd: "/repos/web" } };
  },
  "command retry": async (w) => {
    const file = join(w.root, "request.json");
    await writeFile(file, JSON.stringify({ route: "groups/g1/start", expectedRevision: 1, payload: {}, commandId: "c1" }));
    const held: Route = { status: 200, body: { schema: "orca-command-lookup-v1", originalStatus: 200, body: { commandId: "c1", commandRevision: 2 } } };
    return { argv: ["--request", file, ...await panel({ "GET groups/g1/commands/c1": held })], refused: ["--request", join(w.root, "none.json")] };
  },
  "group orphans": async (w) => {
    await writeFile(w.env.ORCA_PROJECTS_FILE!, JSON.stringify({ version: 1, projects: [{ id: "web", name: "web", path: "/repos/web" }] }), { mode: 0o600 });
    return { argv: await store(w), refused: state(join(w.root, "none")) };
  },
  "control membership-exit": async (w) => ({ argv: await store(w), refused: state(join(w.root, "none")) }),
  "decision validate": async (w) => ({ argv: [join(await ledgers(w, false), "alpha", ".decisions", "archive", "2026")], exit: [0, 1, 2] }),
  "decision metrics": async (w) => ({ argv: ["--root", await ledgers(w, true), ...AS_OF], exit: [6], refused: ["--repo", "no-equals-sign"] }),
  "decision compact-reviews": async (w) => ({ argv: ["--root", await ledgers(w, false)], refused: ["--repo", "no-equals-sign"] }),
  "plan preview": async (w) => {
    const s = await makeSandbox();
    w.cleanup.push(s.cleanup);
    return { argv: [await writePlan(s, await seedPlan(s))] };
  },
  "agent init": async (w) => { await ccloop(w); return { argv: [] }; },
  "agent show": async (w) => { await ccloop(w); await writeFile(w.env.ORCA_AGENTS_TABLE!, "{}"); return { argv: [] }; },
  "agent refresh": async (w) => { await ccloop(w); await writeFile(w.env.ORCA_AGENTS_TABLE!, JSON.stringify(TABLE)); return { argv: [], exit: [0, 1] }; },
};
