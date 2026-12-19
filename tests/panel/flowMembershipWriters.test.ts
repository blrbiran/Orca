import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { ORCHESTRATION_ACTOR } from "../../src/control/orchestration.js";
import { applySetOrchestrationSettings } from "../../src/control/orchestrationCommands.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { CHILD_CONFIRM_COMMAND_ID } from "../../src/flow/childPort.js";
import { flowVaultRepoId } from "../../src/flow/groups.js";
import { uuidOf } from "../../src/flow/kernel.js";
import { answerAsk } from "../../src/flow/kinds/ask.js";
import { childGroupIdOf } from "../../src/flow/kinds/work.js";
import { getFlowRun, listExecutions } from "../../src/flow/store.js";
import type { ControlRuntime } from "../../src/panel/controlAssembly.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { bindControlSocket, buildControlSocketApp } from "../../src/panel/controlSocket.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { seedPanelOperator } from "../control/fixtures/agents.js";
import { ccloopWorlds, realBinary } from "../control/fixtures/ccloopWorld.js";
import { seedBudgetCase } from "../control/fixtures/store.js";
import { flowWorld } from "../flow/fixtures/flowWorld.js";
import { overSocket } from "./fixtures/socketPanel.js";

const { world, removeRoots, relocateHome } = ccloopWorlds({ rootPrefix: "orca-flow-writer-", epochPrefix: "flow-writer-" });
afterAll(removeRoots);

const template = {
  yaml: `format: orca-flow-v1
id: membership
workspace: {kind: dir}
roles:
  writer: {tier: low, suggest: {agent: codex}}
steps:
  - {id: inspect, kind: check, acceptance: {checks: [{run: "test -f notes.md", role: gate}]}}
  - id: approve
    kind: ask
    executor: person
    candidatesFrom: {step: inspect, name: approval}
    form: {approved: {type: bool}}
  - {id: write, kind: work, role: writer, prompt: work.md}
`,
  assets: { "work.md": "Write answer.txt.\n" },
};

const GIT_REDIRECTS = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_NAMESPACE"] as const;

/**
 * The fixture's own git calls inherit process.env, so an agent host (or a hook) that exports
 * GIT_DIR/GIT_INDEX_FILE makes world() write into that repository and index instead of its
 * temporary one. Removing just those variables around the fixture construction is local to this
 * test: no shared helper changes, and the host's environment is restored afterwards.
 */
async function withoutInheritedGit<T>(run: () => T | Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of GIT_REDIRECTS) { saved.set(key, process.env[key]); delete process.env[key]; }
  try { return await run(); } finally {
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

/** Refuse a supplied binary whose recorded build is not the commit the lockfile pins. */
function expectPinnedBinary(binary: string | undefined): void {
  if (binary === undefined) return;
  const lock = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "package-lock.json"), "utf8")) as {
    packages: Record<string, { dependencies?: { ccloop?: string } }>;
  };
  const pin = /#([0-9a-f]{40})$/.exec(lock.packages[""]?.dependencies?.ccloop ?? "")?.[1];
  const build = JSON.parse(readFileSync(join(dirname(binary), "build-info.json"), "utf8")) as { commit?: string };
  expect(pin, "package-lock.json must pin ccloop by full commit").toMatch(/^[0-9a-f]{40}$/);
  expect(build.commit, `build-info.json beside ${binary}`).toBe(pin);
}

const route = "/api/control/flows";
const commandId = "qualify-flow-start";
const flowRunId = `fr-${uuidOf(commandId)}`;
const parentId = `flow-${uuidOf(commandId)}`;
const childId = childGroupIdOf(flowRunId, "write", 1);

const dirty = (store: ControlStore) => store.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all();
const fact = (store: ControlStore, id: string) => store.db.prepare("SELECT membership FROM derived_group_membership WHERE id=?").get(id)?.membership;
const group = (store: ControlStore, id: string) => store.db.prepare("SELECT id,revision,projection_seq,body FROM groups WHERE id=?").get(id);
const receipts = (store: ControlStore, id: string) => store.db.prepare("SELECT id,verb,actor_id,original_status,body_json FROM commands WHERE group_id=? ORDER BY id").all(id);

async function withOwner<T>(stateDir: string, run: (store: ControlStore) => T | Promise<T>): Promise<T> {
  const store = await openControlStore({ stateDir, maintenance: "write" });
  try { return await run(store); } finally { store.close(); }
}

async function withSocket<T>(runtime: ControlRuntime, socketPath: string, run: () => Promise<T>): Promise<T> {
  const socket = await bindControlSocket(buildControlSocketApp(runtime), socketPath);
  if ("code" in socket) throw new Error(`${socket.code}: ${socket.detail}`);
  try { return await run(); } finally { await socket.close(); }
}

async function call(socket: string, method: string, path: string, body?: unknown) {
  const reply = await overSocket(socket, method, path, { "x-orca-client": "cli" }, body);
  return { status: reply.status, body: JSON.parse(reply.text) };
}

function expectReady(store: ControlStore, id: string): void {
  expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 1 });
  expect(fact(store, id)).toBe("not-a-card");
  expect(dirty(store)).toEqual([]);
  readOnlySnapshot(store, () => {
    const legacy = readOpenGroupSummary(store, "flow-qualification", null, new Map());
    const indexed = readOpenGroupSummary(store, "flow-qualification", null, new Map(), "verified-membership-snapshot");
    expect(legacy.groupIds).toEqual(["g1"]);
    expect(indexed.groupIds).toEqual(legacy.groupIds);
    expect(indexed.summary.unreadable).toEqual(legacy.summary.unreadable);
  });
}

type ChildObservation = { role: unknown; dirty: string[]; confirmed: boolean };
// A second SQLite connection can only see committed state, so this records what the database
// held at the end of every transaction the caller makes. It is used around one HTTP route's own
// inline advance, and around an explicit pump pass.
function observeTransactions(runtime: ControlRuntime, run: () => Promise<void>): Promise<ChildObservation[]> {
  const db = new DatabaseSync(join(runtime.store.stateDir, "control.sqlite"), { readOnly: true });
  const readRole = db.prepare("SELECT json_extract(body,'$.flow.role') AS role FROM groups WHERE id=?");
  const readDirty = db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id");
  const readConfirm = db.prepare("SELECT 1 FROM commands WHERE group_id=? AND id=?");
  const seen: ChildObservation[] = [];
  const transaction = runtime.store.transaction.bind(runtime.store);
  const spy = vi.spyOn(runtime.store, "transaction").mockImplementation(work => {
    const result = transaction(work);
    const row = readRole.get(childId);
    if (row !== undefined) seen.push({
      role: row.role,
      dirty: (readDirty.all() as Array<{ id: string }>).map(entry => entry.id),
      confirmed: readConfirm.get(childId, CHILD_CONFIRM_COMMAND_ID) !== undefined,
    });
    return result;
  });
  return run().then(() => seen, (error: unknown) => { throw error; }).finally(() => { spy.mockRestore(); db.close(); });
}

describe("Flow membership writer qualification (#644/#646)", () => {
  relocateHome("orca-flow-writer-home-");
  beforeEach(ctx => { if (!realBinary) ctx.skip(); });

  // The fixture's world() runs `git init`/`add` with the inherited environment. This witness sets
  // private sentinel values, shows the unguarded call is redirected (red), then shows the local
  // guard is what keeps the fixture's own repository (green). Nothing outside a temp root is used.
  it("isolates the fixture's git from inherited GIT_DIR/GIT_INDEX_FILE", async () => {
    const root = mkdtempSync(join(tmpdir(), "orca-flow-writer-git-"));
    const redirected = join(root, "redirected"), isolated = join(root, "isolated");
    const sentinelIndex = join(root, "sentinel-index");
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
    try {
      mkdirSync(redirected);
      mkdirSync(isolated);
      const sentinelGit = join(root, "sentinel-git");
      process.env.GIT_DIR = sentinelGit;
      process.env.GIT_INDEX_FILE = sentinelIndex;
      // Red: the fixture's own unguarded call shape writes to the sentinel, not its own repository.
      execFileSync("git", ["init", "-q", "--", redirected], { env: process.env });
      expect(existsSync(join(redirected, ".git")), "red: inherited GIT_DIR redirects world()'s init").toBe(false);
      expect(existsSync(sentinelGit), "red: the inherited path received the repository").toBe(true);
      rmSync(sentinelGit, { recursive: true, force: true });
      // Green: the local guard is what makes the same call own the fixture's repository.
      await withoutInheritedGit(() => { execFileSync("git", ["init", "-q", "--", isolated], { env: process.env }); });
      expect(existsSync(join(isolated, ".git")), "green: the guarded call owns its repository").toBe(true);
      expect(existsSync(sentinelIndex)).toBe(false);
      expect(process.env.GIT_DIR, "the awaited guard restores the caller before it reads the environment").toBe(sentinelGit);
      expect(process.env.GIT_INDEX_FILE).toBe(sentinelIndex);
    } finally {
      for (const key of ["GIT_DIR", "GIT_INDEX_FILE"] as const) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("qualifies the socket start's parent and the pump's work child on committed membership", async () => {
    expectPinnedBinary(realBinary);
    const made = await withoutInheritedGit(async () => {
      const f = await flowWorld({ membership: template }, { files: { "notes.md": "Synthetic Flow input.\n" } });
      const w = await world([], {}, {
        claudeScript: {}, declaredContextWindowTokens: 1_000_000,
        env: { ORCA_VAULT_DIR: f.deps.env.ORCA_VAULT_DIR },
        extraRepos: [{ projectKey: "flow-writer", path: f.folder, kind: "dir" }],
      });
      return { f, w };
    });
    const { f, w } = made;
    try {
      const projectId = controlRepoKey("flow-writer");
      try {
        const runtime = await w.boot();
        const stateDir = runtime.store.stateDir;
        // Qualify work creation and confirmation. The driver need not execute the worker to prove either writer.
        await runtime.driver!.stop();
        runtime.flow!.deps.builtinRoot = f.builtinRoot;
        seedPanelOperator(runtime.store, { defaultAgent: "codex", perAgent: {}, estimator: { agent: "claude", contextWindow: 1_000_000 } });
        seedBudgetCase(runtime.store);
        // #644 A0' (master spec §9.9): absent is now on, and the pump's own membership turn then drains the dirty queue
        // this criterion observes. It qualifies the writers, written when absent meant off, so it stores an explicit off.
        applySetOrchestrationSettings({ store: runtime.store }, {
          schema: "orca-raw-command-v1", commandId: "membership-off", actorId: "human", expectedRevision: 0,
          verb: "set-orchestration-settings", target: { kind: "orchestration" }, payload: { maxRunningGroups: 3, membershipIndex: false },
        } as never);
        expect(advanceGroupMembership(runtime.store)).toEqual({ kind: "pending", visited: 0 });
        expect(advanceGroupMembership(runtime.store)).toEqual({ kind: "ready", visited: 1 });
        expect(dirty(runtime.store)).toEqual([]);
        for (const id of [parentId, childId]) {
          expect(group(runtime.store, id)).toBeUndefined();
          expect(fact(runtime.store, id)).toBeUndefined();
        }

        const socket = join(f.root, "flow.sock");
        const request = { commandId, expectedRevision: 0, payload: { template: "membership", dir: f.folder, params: {} } };
        const detail = () => call(socket, "GET", `${route}/${flowRunId}`);
        const started = await withSocket(runtime, socket, async () => {
          let reply: Awaited<ReturnType<typeof call>> | undefined;
          // The route's own inline advance is not the pump. While it runs, no committed child may exist.
          const inline = await observeTransactions(runtime, async () => { reply = await call(socket, "POST", route, request); });
          expect(inline, "start's inline advance must not open the blocked work child").toEqual([]);
          expect(reply).toMatchObject({ status: 200, body: { commandId, commandRevision: 0, result: { kind: "flow-started", flowRunId, groupId: parentId } } });
          expect(await detail()).toMatchObject({ status: 200, body: {
            schema: "orca-flow-run-view-v1", flowRunId, groupId: parentId, lastError: null, steps: [
              { stepKey: "inspect", latest: { state: "done" } },
              { stepKey: "approve", latest: { state: "needs-person" } },
              { stepKey: "write", latest: null },
            ],
          } });
          return reply!;
        });
        await w.die(runtime);

        const parent = await withOwner(stateDir, store => {
          const canonical = group(store, parentId)!;
          const run = getFlowRun(store, flowRunId)!;
          const booked = receipts(store, "@flows");
          expect(run).toMatchObject({ id: flowRunId, groupId: parentId, templateRef: "builtin/membership", workspace: { kind: "dir", projectId } });
          expect(canonical).toMatchObject({ id: parentId, revision: 1, projection_seq: 1 });
          expect(JSON.parse(String(canonical.body))).toMatchObject({
            groupId: parentId, status: "flow", projectKey: flowVaultRepoId(run.vaultId!),
            flow: { role: "parent", flowRunId, projectId, workspaceKind: "dir", vaultId: run.vaultId },
          });
          expect(booked).toEqual([expect.objectContaining({ id: commandId, verb: "flow-start", original_status: 200 })]);
          expect(JSON.parse(String(booked[0]!.body_json))).toEqual(started.body);
          expect(group(store, childId)).toBeUndefined();
          expect(fact(store, parentId)).toBeUndefined();
          expect(dirty(store), "socket start enqueues only the committed Flow parent").toEqual([{ id: parentId }]);
          expectReady(store, parentId);
          expect(group(store, parentId)).toEqual(canonical);
          expect(receipts(store, "@flows")).toEqual(booked);
          return { canonical, run, booked };
        });

        const resumed = await w.boot();
        await resumed.driver!.stop();
        const child = await withSocket(resumed, socket, async () => {
          const { store, flow } = resumed;
          expect(await call(socket, "POST", route, request)).toEqual(started);
          expect(store.db.prepare("SELECT id FROM flow_runs").all()).toEqual([{ id: flowRunId }]);
          expect(group(store, parentId)).toEqual(parent.canonical);
          expect(getFlowRun(store, flowRunId)).toEqual(parent.run);
          expect(receipts(store, "@flows")).toEqual(parent.booked);
          expect(fact(store, parentId)).toBe("not-a-card");
          expect(dirty(store)).toEqual([]);

          // The flow-answer route advances inline too. Queue the real answer without that advance,
          // so only the production pump can run the now-unblocked work step.
          await answerAsk(flow!.deps, { flowRunId, stepKey: "approve" }, { approved: true }, "tester", "cli:test");
          expect(group(store, childId)).toBeUndefined();
          expect(fact(store, childId)).toBeUndefined();
          expect(dirty(store)).toEqual([]);
          // Tester #671: an off index is removed by the pump's membership turn, so the pump runs with the setting on; the
          // commit-time enqueue is observed inside the child's transactions below, and the pass's own turn repairs it.
          applySetOrchestrationSettings({ store }, {
            schema: "orca-raw-command-v1", commandId: "membership-on", actorId: "human", expectedRevision: 1,
            verb: "set-orchestration-settings", target: { kind: "orchestration" }, payload: { membershipIndex: true },
          } as never);
          const seen = await observeTransactions(resumed, () => resumed.pump());
          expect(seen.map(entry => entry.role), "the pump committed a child").toContain("child");
          expect(new Set(seen.map(entry => entry.role)), "every committed child already carries its Flow mark").toEqual(new Set(["child"]));
          // open() commits the INSERT, the child mark and its revision UPDATE in one transaction,
// before confirmation. So the dirty key is present before the child is confirmed, but it is
// command-level: the INSERT trigger cannot be told apart from the revision UPDATE's enqueue.
          // The later confirmation adds no second membership write.
          expect(seen[0], "the child's dirty key is committed before its confirmation").toEqual({ role: "child", dirty: [childId], confirmed: false });
          // With the index on, the pass's membership turn repairs the key last (dirty []); the confirmation before it adds no
          // second membership write.
          const beforeRepair = seen.filter(entry => entry.dirty.length > 0);
          expect(beforeRepair.at(-1), "confirmation adds no second membership write").toEqual({ role: "child", dirty: [childId], confirmed: true });
          expect(seen.at(-1), "the pass's membership turn repairs it last").toEqual({ role: "child", dirty: [], confirmed: true });
          const executions = listExecutions(store, flowRunId).filter(e => e.stepKey === "write");
          expect(executions).toEqual([expect.objectContaining({ seq: 1, state: "running", childGroupId: childId })]);
          expect(await detail()).toMatchObject({ status: 200, body: { flowRunId, groupId: parentId, lastError: null, steps: [
            { stepKey: "inspect", latest: { state: "done" } },
            { stepKey: "approve", latest: { state: "done" } },
            { stepKey: "write", latest: { seq: 1, childGroupId: childId } },
          ] } });
          const canonical = group(store, childId)!;
          const booked = receipts(store, childId);
          const run = getFlowRun(store, flowRunId)!;
          expect(canonical.id).toBe(childId);
          expect(JSON.parse(String(canonical.body))).toMatchObject({ groupId: childId, plan: { repoId: flowVaultRepoId(run.vaultId!), planId: "flow-step" },
            flow: { role: "child", flowRunId, parentGroupId: parentId, stepKey: "write", seq: 1, baseCommit: executions[0]!.baseCommit },
          });
          const confirm = booked.find(row => row.id === CHILD_CONFIRM_COMMAND_ID);
          expect(confirm).toMatchObject({ verb: "confirm", actor_id: ORCHESTRATION_ACTOR, original_status: 200 });
          expect(JSON.parse(String(confirm!.body_json))).toMatchObject({ commandId: CHILD_CONFIRM_COMMAND_ID, target: { kind: "group", groupId: childId }, result: { kind: "confirmed" } });
          expect(dirty(store), "the pump's own membership turn repairs the child it enqueued").toEqual([]);
          expect(fact(store, childId)).toBe("not-a-card");

          await resumed.pump();
          expect(store.db.prepare("SELECT id FROM groups WHERE id LIKE 'flow-%' ORDER BY id").all()).toEqual([parentId, childId].sort().map(id => ({ id })));
          expect(group(store, childId)).toEqual(canonical);
          expect(receipts(store, childId)).toEqual(booked);
          expect(getFlowRun(store, flowRunId)).toEqual(run);
          expect(listExecutions(store, flowRunId).filter(e => e.stepKey === "write")).toEqual(executions);
          return { canonical, booked };
        });
        await w.die(resumed);

        await withOwner(stateDir, store => {
          expect(group(store, childId)).toEqual(child.canonical);
          expect(receipts(store, childId)).toEqual(child.booked);
          expect(group(store, parentId)).toEqual(parent.canonical);
          expect(fact(store, parentId)).toBe("not-a-card");
          // The pump repaired the child's key before the process died; a separately acquired owner finds it current.
          expect(fact(store, childId)).toBe("not-a-card");
          expect(dirty(store)).toEqual([]);
          expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 0 });
          expect(dirty(store)).toEqual([]);
          expect(group(store, childId)).toEqual(child.canonical);
          expect(receipts(store, childId)).toEqual(child.booked);
        });
      } finally { await w.teardown(); }
    } finally { await f.dispose(); }
  }, loadScaledMs(30_000));
});