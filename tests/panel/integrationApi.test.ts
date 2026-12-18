// Integration spec §3.1, §3.3, §3.4: the repository's integration default over HTTP. Setting it is human-only (an agent
// on the socket and a member over the Web are refused by name and book nothing); an owner's is checked against the
// repository before the transaction and read back from its own GET.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { controlRoot } from "../../src/panel/controlOptions.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import type { StartedPanel } from "../../src/panel/server.js";
import { login, seedUser, sessionFor } from "./fixtures/auth.js";
import { boot, overSocket, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

useSocketPanels();

const ids = (state: string): string[] => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(join(state, "control.sqlite"), { readOnly: true });
  try { return (db.prepare("SELECT id FROM commands ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id); } finally { db.close(); }
};
// The test's own git children never see a GIT_* variable of the shell that started vitest (the Task 3 incident class).
const gitEnv = (): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))), GIT_CONFIG_NOSYSTEM: "1" });
const git = (repo: string, ...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { env: gitEnv(), encoding: "utf8" });
const LOCAL = { delivery: "local", trigger: "task", method: "merge", target: "main" };
const PUSH = { delivery: "push-branch", trigger: "task", target: "main", remote: "origin" };

async function setUp() {
  const w = await workspace();
  execFileSync("git", ["init", "-q", "-b", "trunk", w.repo], { env: gitEnv() });
  const panel = await boot(w, [], { port: true });
  const repo = controlRepoKey("proj");
  const owner = await sessionFor(panel, w.env);
  const post = (route: string, envelope: unknown) =>
    owner.fetch(`/api/control/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(envelope) });
  return { w, panel, repo, owner, post };
}

describe("the repository integration default over HTTP (integration spec §3.4)", () => {
  it("refuses an agent on the socket and a member over the Web by name, and books nothing", async () => {
    const { w, panel, repo } = await setUp();
    seedUser(controlRoot(w.env), "amy", "member");
    const amy = await login(panel.url, "amy");
    const route = `/api/control/repositories/${repo}/integration`;
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", route, { "x-orca-client": "cli:test" }, { commandId: "int-a", expectedRevision: 0, payload: { integration: LOCAL } });
    // CLI v2 spec §15.1 (plan Task 10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): a non-keep delivery is the token tier on the socket.
    expect([socket.status, JSON.parse(socket.text).error.code]).toEqual([403, "control-person-token-required"]);
    const member = await amy.fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ commandId: "int-m", expectedRevision: 0, payload: { integration: LOCAL } }) });
    expect([member.status, ((await member.json()) as { error: { code: string } }).error.code]).toEqual([403, "control-verb-human-only"]);
    expect(ids(w.state).filter((id) => id.startsWith("int-"))).toEqual([]);
  });

  it("reads keep at revision 0, sets an owner's scheme, reads it back, and leaves the workspace read's shape alone", async () => {
    const { repo, owner, post } = await setUp();
    expect(await (await owner.fetch(`/api/control/repositories/${repo}/integration`)).json())
      // Ruling: human approved rewriting all necessary criteria (Orca session 9ec98639, 2026-10-21): the read also names
      // the repository's integration check (kanban spec §7 layer 1), off and never run here.
      // Ruling: 这次批准改写所有必要的判据 (b37f7ce9): the check settings moved to GET /api/control/checks (checks spec
      // 2026-10-22 §4.3), so this read no longer names them.
      // Ruling: 这次批准改写所有必要的判据 (Orca session 3ba26002, working-tree delivery spec §10.2): the read carries
      // `chosen` -- false until a person stores a delivery, true after (spec §4.2, §5).
      .toEqual({ schema: "orca-repository-integration-v1", repoId: repo, integration: { delivery: "keep" }, revision: 0, suggestedTarget: "trunk", chosen: false });
    const set = await post(`repositories/${repo}/integration`, { commandId: "int-o", expectedRevision: 0, payload: { integration: LOCAL } });
    expect([set.status, ((await set.json()) as { result: unknown }).result]).toEqual([200, { kind: "integration-scheme-set", repoId: repo, integration: LOCAL }]);
    expect(await (await owner.fetch(`/api/control/repositories/${repo}/integration`)).json())
      .toEqual({ schema: "orca-repository-integration-v1", repoId: repo, integration: LOCAL, revision: 1, suggestedTarget: "trunk", chosen: true });
    expect(await (await owner.fetch(`/api/control/repositories/${repo}/workspace`)).json())
      .toEqual({ schema: "orca-repository-workspace-v1", repoId: repo, workspaceMode: "worktree", revision: 1 });
  });

  it("refuses a scheme whose remote the repository does not have as integration-invalid naming the check, before writing", async () => {
    const { repo, owner, post } = await setUp();
    const set = await post(`repositories/${repo}/integration`, { commandId: "int-x", expectedRevision: 0, payload: { integration: PUSH } });
    expect([set.status, ((await set.json()) as { error: unknown }).error]).toEqual([400, { code: "integration-invalid", message: "integration-invalid:remote-missing", commandRevision: 0, evidenceIds: [], retryable: false }]);
    expect(await (await owner.fetch(`/api/control/repositories/${repo}/integration`)).json()).toMatchObject({ integration: { delivery: "keep" }, revision: 0 });
  });

  // Controller ruling (Task 7): the read names the branch the person most likely integrates into, so the panel can offer
  // it for a repository with no scheme yet: what refs/remotes/origin/HEAD points at, else the current branch, else none.
  it("suggests origin's HEAD branch first, then the current branch, and nothing for a detached HEAD", async () => {
    const { w, repo, owner } = await setUp();
    const suggested = async (): Promise<unknown> => ((await (await owner.fetch(`/api/control/repositories/${repo}/integration`)).json()) as { suggestedTarget: unknown }).suggestedTarget;
    expect(await suggested()).toBe("trunk");
    git(w.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    expect(await suggested()).toBe("develop");
    git(w.repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    git(w.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "c");
    git(w.repo, "checkout", "-q", "--detach");
    expect(await suggested()).toBeNull();
  });

  it("answers an unknown repository 404 on read", async () => {
    const { owner } = await setUp();
    const read = await owner.fetch("/api/control/repositories/elsewhere/integration");
    expect([read.status, ((await read.json()) as { error: { code: string } }).error.code]).toEqual([404, "control-target-not-allowed"]);
  });
});

describe("the group's integration and confirm's approval over HTTP (integration spec §3.1, §3.2, ruling R2)", () => {
  it("refuses set-group-integration from an agent on the socket and a member over the Web by name, booking nothing", async () => {
    const { w, panel } = await setUp();
    seedUser(controlRoot(w.env), "amy", "member");
    const amy = await login(panel.url, "amy");
    const route = "/api/control/groups/g/integration";
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", route, { "x-orca-client": "cli:test" }, { commandId: "gi-a", expectedRevision: 0, payload: { integration: LOCAL } });
    // CLI v2 spec §15.1 (plan Task 10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): a non-keep delivery is the token tier on the socket.
    expect([socket.status, JSON.parse(socket.text).error.code]).toEqual([403, "control-person-token-required"]);
    const member = await amy.fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ commandId: "gi-m", expectedRevision: 0, payload: { integration: LOCAL } }) });
    expect([member.status, ((await member.json()) as { error: { code: string } }).error.code]).toEqual([403, "control-verb-human-only"]);
    expect(ids(w.state).filter((id) => id.startsWith("gi-"))).toEqual([]);
  });

  // CLI v2 spec §15.1 (plan Task 10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): open to the socket agent (the human moved it there:
  // Orca already dispatches conflict resolution itself); a member is refused as before (I3).
  it("refuses retry-integration from a member over the Web by name; routes the socket agent's and an owner's (booked)", async () => {
    const { w, panel, post } = await setUp();
    seedUser(controlRoot(w.env), "amy", "member");
    const amy = await login(panel.url, "amy");
    const route = "/api/control/groups/g/integration/retry";
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", route, { "x-orca-client": "cli:test" }, { commandId: "ri-a", expectedRevision: 0, payload: {} });
    expect([socket.status, JSON.parse(socket.text).error.code]).toEqual([404, "group-not-found"]);
    const member = await amy.fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ commandId: "ri-m", expectedRevision: 0, payload: {} }) });
    expect([member.status, ((await member.json()) as { error: { code: string } }).error.code]).toEqual([403, "control-verb-human-only"]);
    expect(ids(w.state).filter((id) => id.startsWith("ri-"))).toEqual(["ri-a"]);
    const owner = await post("groups/nogroup/integration/retry", { commandId: "ri-o", expectedRevision: 0, payload: {} });
    expect([owner.status, ((await owner.json()) as { error: { code: string } }).error.code]).toEqual([404, "group-not-found"]);
    expect(ids(w.state)).toContain("ri-o");
  });

  // CLI v2 spec §15.1 (plan Task 10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): open to the socket agent (the human moved it there:
  // Orca already dispatches conflict resolution itself); a member is refused as before (I3).
  it("refuses resolve-integration-conflict from a member over the Web by name; routes the socket agent's and an owner's (booked)", async () => {
    const { w, panel, post } = await setUp();
    seedUser(controlRoot(w.env), "amy", "member");
    const amy = await login(panel.url, "amy");
    const route = "/api/control/groups/g/integration/resolve";
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", route, { "x-orca-client": "cli:test" }, { commandId: "rc-a", expectedRevision: 0, payload: {} });
    expect([socket.status, JSON.parse(socket.text).error.code]).toEqual([404, "group-not-found"]);
    const member = await amy.fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ commandId: "rc-m", expectedRevision: 0, payload: {} }) });
    expect([member.status, ((await member.json()) as { error: { code: string } }).error.code]).toEqual([403, "control-verb-human-only"]);
    expect(ids(w.state).filter((id) => id.startsWith("rc-"))).toEqual(["rc-a"]);
    const owner = await post("groups/nogroup/integration/resolve", { commandId: "rc-o", expectedRevision: 0, payload: {} });
    expect([owner.status, ((await owner.json()) as { error: { code: string } }).error.code]).toEqual([404, "group-not-found"]);
    expect(ids(w.state)).toContain("rc-o");
  });

  it("routes an owner's set-group-integration to the service (an unknown group is refused by name and booked)", async () => {
    const { w, post } = await setUp();
    const set = await post("groups/nogroup/integration", { commandId: "gi-o", expectedRevision: 0, payload: { integration: LOCAL } });
    expect([set.status, ((await set.json()) as { error: { code: string } }).error.code]).toEqual([404, "group-not-found"]);
    expect(ids(w.state)).toContain("gi-o");
  });

  // CLI v2 spec §15.1 R3a (plan Task 10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): integrationHash left HUMAN_ONLY_FIELDS for the socket agent
  // (confirm carries only the hash; a mismatch is refused integration-unapproved anyway).
  it("routes a confirm carrying integrationHash from an agent on the socket to the service (booked)", async () => {
    const { w, panel } = await setUp();
    const payload = { planHash: "a".repeat(64), proposalVersion: 1, budgetMode: "strict", profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" },
      profileHashes: { estimator: "b".repeat(64), worker: "b".repeat(64), handoff: "b".repeat(64), goalReview: "b".repeat(64) }, contextPolicy: { handoffAtContextTokens: null },
      selectionsHash: "c".repeat(64), integrationHash: "d".repeat(64) };
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", "/api/control/groups/g/confirm", { "x-orca-client": "cli:test" }, { commandId: "cf-a", expectedRevision: 0, payload });
    expect([socket.status, JSON.parse(socket.text).error.code]).toEqual([404, "group-not-found"]);
    expect(ids(w.state).filter((id) => id.startsWith("cf-"))).toEqual(["cf-a"]);
  });

  it("books the refusal of an unknown repository's integration default (it is not checked against any path first)", async () => {
    const { w, post } = await setUp();
    const set = await post("repositories/elsewhere/integration", { commandId: "int-u", expectedRevision: 0, payload: { integration: PUSH } });
    expect([set.status, ((await set.json()) as { error: { code: string } }).error.code]).toEqual([404, "control-target-not-allowed"]);
    expect(ids(w.state)).toContain("int-u");
  });
});
