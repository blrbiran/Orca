import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { applySetOrchestrationSettings } from "../../src/control/orchestrationCommands.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { QUIET_GIT, unsetInheritedGitEnv } from "../../src/control/workspace.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { createPanelServer, parsePanelArgs } from "../../src/panel/server.js";
import { createHarness } from "./fixtures/controlPanel.js";
import { overSocket, trackSocketPanel, untrackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

const harness = createHarness();
afterAll(() => harness.dispose());
useSocketPanels();

/** #644 A0' (master spec §9.9): absent is now on, so "a boot that has not opted in" is a stored `off`. */
function optOut(store: ControlStore): void {
  applySetOrchestrationSettings({ store }, {
    schema: "orca-raw-command-v1", commandId: "membership-off", actorId: "human", expectedRevision: 0,
    verb: "set-orchestration-settings", target: { kind: "orchestration" }, payload: { maxRunningGroups: 3, membershipIndex: false },
  } as never);
}

const group = "g-qualify";
const route = "/api/control/open-groups";

type Workspace = Awaited<ReturnType<typeof workspace>>;
async function withStore<T>(w: Workspace, run: (store: ControlStore) => T): Promise<T> {
  const store = await openControlStore({ stateDir: w.state });
  try { return run(store); } finally { store.close(); }
}

async function withPanel<T>(w: Workspace, projectArgs: string[], run: (socket: string) => Promise<T>): Promise<T> {
  const opts = parsePanelArgs(["--by", "tester", "--control-state-dir", w.state, ...projectArgs], w.env);
  const panel = trackSocketPanel(await createPanelServer(opts, w.env));
  try {
    expect(panel.socketPath).toBeTruthy();
    return await run(panel.socketPath!);
  } finally {
    await panel.close();
    untrackSocketPanel(panel);
  }
}

async function call(socket: string, method: string, path: string, body?: unknown) {
  const reply = await overSocket(socket, method, path, { "x-orca-client": "cli" }, body);
  return { status: reply.status, body: JSON.parse(reply.text) };
}

const groupRow = (s: ControlStore) => s.db.prepare("SELECT revision,projection_seq,body FROM groups WHERE id=?").get(group);
const dirty = (s: ControlStore) => s.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all();
const fact = (s: ControlStore) => s.db.prepare("SELECT membership FROM derived_group_membership WHERE id=?").get(group)?.membership;
const receipt = (s: ControlStore, id: string) => s.db.prepare("SELECT original_status,body_json FROM commands WHERE group_id=? AND id=?").get(group, id);

function expectInvalidatedOrRepaired(store: ControlStore, membership: string, message: string) {
  const state = { fact: fact(store), dirty: dirty(store).map((row) => ({ ...(row as object) })) };
  expect([{ fact: undefined, dirty: [{ id: group }] }, { fact: membership, dirty: [] }], message).toContainEqual(state);
}

function expectReady(store: ControlStore, membership: string) {
  expect(advanceGroupMembership(store).kind).toBe("ready");
  expect(fact(store)).toBe(membership);
  expect(dirty(store)).toEqual([]);
}

it("invalidates and repairs membership after a registered import and real terminal commands", async () => {
  const w = await workspace();
  const { repo, planPath } = await harness.workspace();
  const planFile = relative(repo, planPath);
  const outerDir = join(w.root, "outer-git");
  const outerIndex = join(w.root, "outer-index");
  vi.stubEnv("GIT_DIR", outerDir);
  vi.stubEnv("GIT_WORK_TREE", repo);
  vi.stubEnv("GIT_INDEX_FILE", outerIndex);
  try {
    const options = { cwd: repo, env: { ...process.env, ...unsetInheritedGitEnv() } };
    execFileSync("git", [...QUIET_GIT, "init", "-q"], options);
    execFileSync("git", [...QUIET_GIT, "add", "--", planFile], options);
  } finally { vi.unstubAllEnvs(); }
  expect([outerDir, outerIndex].filter(existsSync), "fixture Git must ignore inherited repository and index paths").toEqual([]);
  const projects = join(w.root, "projects.json");
  await writeFile(projects, JSON.stringify({ version: 1, projects: [{ id: "qual", name: "Qualification", path: repo }] }), { mode: 0o600 });
  const args = ["--projects-file", projects];
  // Tester #671: an off index does not exist (the pump removes it), so the writers are qualified with the setting on (the
  // default); the pump may then repair a dirty key before this criterion looks, so each write is checked as "invalidated
  // (fact gone, group dirty) or already repaired to the new state" -- never the stale fact with nothing dirty.
  const planId = await withPanel(w, args, async socket => {
    expect(await call(socket, "GET", route)).toMatchObject({ status: 200, body: { groups: [] } });
    const registered = await call(socket, "POST", "/api/control/projects/qual/plans", { path: planFile });
    expect(registered).toMatchObject({ status: 201, body: { plan: { path: planFile } } });
    expect(typeof registered.body.plan.id).toBe("string");
    return registered.body.plan.id as string;
  });
  await withStore(w, store => {
    while (advanceGroupMembership(store).kind === "pending") { /* install and backfill to ready */ }
    expect(groupRow(store)).toBeUndefined();
    expect(fact(store)).toBeUndefined();
    expect(dirty(store)).toEqual([]);
  });

  const imported = await withPanel(w, args, socket => call(socket, "POST", "/api/control/groups/import-plan", {
    commandId: "qual-import", expectedRevision: 0, payload: { groupId: group, repoId: controlRepoKey("qual"), planId },
  }));
  expect(imported, JSON.stringify(imported)).toMatchObject({ status: 201, body: { result: { kind: "imported", groupId: group } } });
  await withStore(w, store => {
    expect(groupRow(store)?.revision).toBe(imported.body.commandRevision);
    expect(receipt(store, "qual-import")).toMatchObject({ original_status: 201 });
    // No enqueue in either the INSERT or the revision's UPDATE leaves a successful command invisible here.
    expectInvalidatedOrRepaired(store, "open", "registered import enqueues the newly committed group");
    expectReady(store, "open");
    // Stage eligibility only; all archive marks below come from actual commands.
    store.transaction(() => {
      store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done') WHERE id=?").run(group);
      store.db.prepare("UPDATE work_items SET body=json_set(body,'$.status','done') WHERE group_id=? AND json_extract(body,'$.kind')='task'").run(group);
    });
    expectReady(store, "open");
  });

  const steps = [
    ["archive", "archived", "open", "archived"], ["unarchive", "unarchived", "archived", "open"],
    ["close", "closed", "open", "closed"], ["unclose", "unclosed", "closed", "open"],
  ] as const;
  for (const [verb, result, prior, next] of steps) {
    const expectedRevision = await withStore(w, store => {
      expect(fact(store)).toBe(prior);
      expect(dirty(store)).toEqual([]);
      return Number(groupRow(store)?.revision);
    });
    const commandId = `qual-${verb}`;
    const path = `/api/control/groups/${group}/${verb}`;
    const input = { commandId, expectedRevision, payload: {} };
    const reply = await withPanel(w, args, socket => call(socket, "POST", path, input));
    expect(reply, JSON.stringify(reply)).toMatchObject({ status: 200, body: { commandId, result: { kind: result, groupId: group } } });
    const committed = await withStore(w, store => {
      const canonical = groupRow(store)!;
      const booked = receipt(store, commandId)!;
      expect(canonical.revision).toBe(expectedRevision + 1);
      expect(JSON.parse(String(booked.body_json))).toEqual(reply.body);
      const mark = JSON.parse(String(canonical.body)).archived;
      if (next === "open") expect(mark).toBeUndefined();
      else if (next === "closed") expect(mark).toMatchObject({ kind: "closed", at: expect.any(Number) });
      else {
        expect(mark).toMatchObject({ at: expect.any(Number) });
        expect(mark.kind).toBeUndefined();
      }
      expectInvalidatedOrRepaired(store, next, `${verb} enqueues the changed canonical group`);
      expectReady(store, next);
      expect(groupRow(store)).toEqual(canonical);
      expect(receipt(store, commandId)).toEqual(booked);
      return { canonical, booked };
    });
    if (verb === "unclose") {
      expect(await withPanel(w, args, socket => call(socket, "POST", path, input))).toEqual(reply);
      await withStore(w, store => {
        expect(dirty(store)).toEqual([]);
        expect(fact(store)).toBe("open");
        expect(groupRow(store)).toEqual(committed.canonical);
        expect(receipt(store, commandId)).toEqual(committed.booked);
      });
    }
  }
});

it("uses the index only after explicit qualification and keeps an opted-out boot off untrusted clean facts", async () => {
  const w = await workspace();
  const projection = (s: ControlStore) => ({
    progress: s.db.prepare("SELECT * FROM derived_group_membership_state").all(),
    facts: s.db.prepare("SELECT * FROM derived_group_membership ORDER BY id").all(),
    dirty: dirty(s),
  });
  const before = await withStore(w, store => {
    const insert = store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
    insert.run(group, JSON.stringify({ status: "done" }));
    insert.run("g-damaged", "{invalid");
    optOut(store);
    expect(advanceGroupMembership(store).kind).toBe("pending");
    expectReady(store, "open");
    const reads: Array<"indexed" | "live"> = [];
    const prepare = store.db.prepare.bind(store.db);
    const queries = vi.spyOn(store.db, "prepare").mockImplementation(sql => {
      const statement = prepare(sql);
      const kind = sql.includes("FROM main.derived_group_membership AS m") ? "indexed"
        : sql.includes("FROM groups g WHERE") && sql.includes("AS mark") ? "live" : null;
      if (kind !== null) {
        const all = statement.all.bind(statement);
        vi.spyOn(statement, "all").mockImplementation((...params) => {
          reads.push(kind);
          return Reflect.apply(all, statement, params);
        });
      }
      return statement;
    });
    try {
      readOnlySnapshot(store, () => {
        const legacy = readOpenGroupSummary(store, "fixed-epoch", null, new Map());
        expect(reads, "legacy candidate selection uses only the live scan").toEqual(["live"]);
        reads.length = 0;
        const indexed = readOpenGroupSummary(store, "fixed-epoch", null, new Map(), "verified-membership-snapshot");
        expect(reads, "qualified candidate selection uses only the index").toEqual(["indexed"]);
        expect(indexed.groupIds).toEqual(legacy.groupIds);
        expect(indexed.summary.unreadable).toEqual(legacy.summary.unreadable);
        expect(indexed.summary.unreadable).toContainEqual(expect.objectContaining({ groupId: "g-damaged" }));
      });
    } finally { queries.mockRestore(); }
    store.db.prepare("UPDATE derived_group_membership SET membership='archived' WHERE id=?").run(group);
    expect(fact(store)).toBe("archived");
    return projection(store);
  });
  await withPanel(w, ["--repo", `proj=${w.repo}`], async socket => {
    const reply = await call(socket, "GET", route);
    expect(reply.status).toBe(200);
    const ids = [...reply.body.groups, ...reply.body.unreadable].map((row: { groupId: string }) => row.groupId);
    expect(ids, "an opted-out boot must read the canonical row even if a clean fact says archived").toContain(group);
    expect(reply.body.unreadable).toContainEqual(expect.objectContaining({ groupId: "g-damaged" }));
  });
  // Tester #671: the opted-out boot also removed the index it may not trust (`before` was its last state).
  expect(before.facts).not.toEqual([]);
  expect(await withStore(w, store => store.db.prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'derived_group_membership*'").all())).toEqual([]);
});
