/**
 * Issue #366 (the retention/GC half): `orca gc` is a dry run by default and reclaims only what it can prove is safe --
 * a run whose group carries a terminal mark (archived/closed), whose own state is terminal, that is inactive and already
 * cleaned up, older than --older-than (or beyond --keep-last), and whose registered worktree is clean (git removes it,
 * never --force). Rule 17: every path here is a temp state dir; nothing reads or writes the real ~/.orca.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openTestStore } from "../control/fixtures/store.js";
import { gcControl } from "../../src/control/gc.js";
import { formatGc, runGc } from "../../src/commands/local/gc.js";
import { runStatus } from "../../src/commands/status.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 20, 12);
const OLD = NOW - 90 * DAY;
const roots: string[] = [];
afterAll(() => { for (const root of roots) rm(root, { recursive: true, force: true }); });

async function caseDir() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-gc-")));
  roots.push(root);
  const h = await openTestStore();
  return { root, h, stateDir: h.store.stateDir, runsRoot: `${h.store.stateDir}.runs`, workspacesRoot: `${h.store.stateDir}.workspaces` };
}

function seedGroup(h: Awaited<ReturnType<typeof openTestStore>>, id: string, archived = true) {
  const body = { status: "done", ...(archived ? { archived: { at: NOW, actor: "human" } } : {}) };
  h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(id, 1, 1, JSON.stringify(body));
}

function seedRun(
  h: Awaited<ReturnType<typeof openTestStore>>, groupId: string, runId: string,
  options: { state?: string; active?: number; endedAt?: number; drive?: Record<string, unknown>; operatorAcceptance?: Record<string, unknown> } = {},
) {
  const body = {
    state: options.state ?? "settled",
    ...(options.endedAt === undefined ? {} : { endedAt: options.endedAt }),
    ...(options.drive === undefined ? {} : { drive: { publishError: null, ...options.drive } }),
    ...(options.operatorAcceptance === undefined ? {} : { operatorAcceptance: options.operatorAcceptance }),
  };
  h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)")
    .run(runId, groupId, "T1", 1, options.active ?? 0, JSON.stringify(body));
}

async function makeRunDir(path: string, bytes: number, touchedAt: number) {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "payload.bin"), Buffer.alloc(bytes, 7));
  // The top directory's mtime is a backstop for old records with no endedAt; the walk does not descend for age.
  await utimes(path, touchedAt / 1000, touchedAt / 1000);
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "GC Test", GIT_AUTHOR_EMAIL: "gc@example.invalid", GIT_COMMITTER_NAME: "GC Test", GIT_COMMITTER_EMAIL: "gc@example.invalid" },
  });
}

async function repoWithCommit(root: string): Promise<string> {
  const repo = join(root, "target");
  await mkdir(repo, { recursive: true });
  git(repo, "init", "-q");
  await writeFile(join(repo, "tracked.txt"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  return repo;
}

const reasonOf = (result: Awaited<ReturnType<typeof gcControl>>, runId: string) => result.skipped.find((entry) => entry.runId === runId)?.reason;

describe("orca gc (#366)", () => {
  it("summarizes why runs were skipped and names the next action for each reason", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-open", false);
      seedGroup(h, "g-open-2", false);
      seedGroup(h, "g-archived");
      seedRun(h, "g-open", "run-open-1", { endedAt: OLD });
      seedRun(h, "g-open", "run-open-2", { endedAt: OLD });
      seedRun(h, "g-open-2", "run-open-3", { endedAt: OLD });
      seedRun(h, "g-archived", "run-uncleaned", { endedAt: OLD, drive: { cleanedUp: false } });
      for (const id of ["run-open-1", "run-open-2", "run-open-3", "run-uncleaned"]) await makeRunDir(join(runsRoot, id), 128, OLD);

      const result = await gcControl({ stateDir, now: NOW });
      // mutation (count runs per reason but not distinct groups) -> `groups` would equal the run count, red.
      expect(result.skippedByReason).toEqual([
        { reason: "group-not-archived", count: 3, groups: 2 },
        { reason: "cleanup-pending", count: 1, groups: 1 },
      ]);
      const text = formatGc(result);
      // mutation (drop the summary line) -> red.
      expect(text).toContain("skipped by reason: group-not-archived 3, cleanup-pending 1");
      // mutation (omit the per-reason next lines) -> both assertions red.
      // Tester #727: the next line names the groups, not a <groupId> placeholder. Mutation: render the placeholder -> red.
      expect(text).toContain("next: 3 runs in 2 groups are not archived; archive them first: orca group archive g-open; orca group archive g-open-2");
      expect(text).not.toContain("<groupId>");
      expect(text).toContain("next: the panel is still cleaning up 1 run, and tries again while it runs");
    } finally { await h.dispose(); }
  });

  it("is a dry run: it reports the plans and removes nothing", async () => {
    const { h, stateDir, runsRoot, workspacesRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-a", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: null } });
      await makeRunDir(join(runsRoot, "run-a"), 4096, OLD);
      await makeRunDir(join(workspacesRoot, "run-a"), 1024, OLD);

      const result = await gcControl({ stateDir, now: NOW });
      // mutation (apply unless asked) -> the directories below are gone, red.
      expect(result.dryRun).toBe(true);
      expect(result.removed).toEqual([]);
      expect(result.planned.map((entry) => entry.kind).sort()).toEqual(["runs", "workspaces"]);
      expect(result.bytes).toBeGreaterThanOrEqual(4096 + 1024);
      expect(existsSync(join(runsRoot, "run-a"))).toBe(true);
      expect(existsSync(join(workspacesRoot, "run-a"))).toBe(true);
    } finally { await h.dispose(); }
  });

  it("never deletes an active run or a run whose group is not terminal", async () => {
    const { h, stateDir, runsRoot, workspacesRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedGroup(h, "g-open", false);
      seedRun(h, "g-archived", "run-active", { active: 1, endedAt: OLD, drive: { cleanedUp: true } });
      seedRun(h, "g-open", "run-open", { endedAt: OLD, drive: { cleanedUp: true } });
      // The driver still retries a failed publish, so a settled run with one is not the GC's.
      seedRun(h, "g-archived", "run-publish", { endedAt: OLD, drive: { cleanedUp: true, publishError: "projection unavailable" } });
      for (const id of ["run-active", "run-open", "run-publish"]) {
        await makeRunDir(join(runsRoot, id), 512, OLD);
        await makeRunDir(join(workspacesRoot, id), 512, OLD);
      }

      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (ignore active) -> run-active's directories are removed, red here.
      expect(reasonOf(result, "run-active")).toBe("run-active");
      // mutation (ignore the group mark) -> run-open's directories are removed, red here.
      expect(reasonOf(result, "run-open")).toBe("group-not-archived");
      // mutation (drop the publish guard) -> run-publish's directories are removed, red here.
      expect(reasonOf(result, "run-publish")).toBe("publish-pending");
      for (const id of ["run-active", "run-open", "run-publish"]) {
        expect(existsSync(join(runsRoot, id))).toBe(true);
        expect(existsSync(join(workspacesRoot, id))).toBe(true);
      }
    } finally { await h.dispose(); }
  });

  it("removes an archived, old, terminal run's directories with --apply, and nothing beside them", async () => {
    const { h, stateDir, runsRoot, workspacesRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-old", { endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-old"), 4096, OLD);
      await makeRunDir(join(workspacesRoot, "run-old"), 2048, OLD);
      await mkdir(join(stateDir, "artifacts", "sha256-x"), { recursive: true });
      await writeFile(join(stateDir, "artifacts", "sha256-x", "data"), "keep me\n");
      await mkdir(join(stateDir, "staging"), { recursive: true });
      await writeFile(join(stateDir, "staging", "temp"), "keep me\n");

      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (plan but never remove) -> both directories remain, red.
      expect(result.removed.map((entry) => entry.kind).sort()).toEqual(["runs", "workspaces"]);
      expect(result.planned.length).toBe(2);
      expect(result.skipped).toEqual([]);
      expect(result.bytes).toBeGreaterThanOrEqual(4096 + 2048);
      expect(existsSync(join(runsRoot, "run-old"))).toBe(false);
      expect(existsSync(join(workspacesRoot, "run-old"))).toBe(false);
      // mutation (scan the state dir itself) -> artifacts/staging/control.sqlite disappear, red.
      expect(existsSync(join(stateDir, "artifacts", "sha256-x", "data"))).toBe(true);
      expect(existsSync(join(stateDir, "staging", "temp"))).toBe(true);
      expect(existsSync(join(stateDir, "control.sqlite"))).toBe(true);
    } finally { await h.dispose(); }
  });

  it("--group limits the plan to one group's runs", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-one");
      seedGroup(h, "g-two");
      for (const id of ["run-one", "run-two"]) seedRun(h, id === "run-one" ? "g-one" : "g-two", id, { endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-one"), 128, OLD);
      await makeRunDir(join(runsRoot, "run-two"), 128, OLD);
      const result = await gcControl({ stateDir, now: NOW, apply: true, groupId: "g-one" });
      // mutation (ignore --group) -> run-two is removed too, red.
      expect(result.removed.map((entry) => entry.runId)).toEqual(["run-one"]);
      expect(existsSync(join(runsRoot, "run-one"))).toBe(false);
      expect(existsSync(join(runsRoot, "run-two"))).toBe(true);
    } finally { await h.dispose(); }
  });

  // Tester #735: --group checked nothing -- a misspelt id answered rc 0, "0 planned" -- and a run directory with no DB row
  // was listed under any --group. Mutations: drop the group check -> resolves, red; drop the unknown-run skip -> listed, red.
  it("--group refuses a group the store does not have, and lists no run outside it", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-one");
      seedRun(h, "g-one", "run-one", { endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-one"), 128, OLD);
      await makeRunDir(join(runsRoot, "run-stray"), 128, OLD); // no DB row
      await expect(gcControl({ stateDir, now: NOW, groupId: "no-such-group" })).rejects.toMatchObject({ code: "group-not-found" });
      const result = await gcControl({ stateDir, now: NOW, groupId: "g-one" });
      expect(result.skipped.map((entry) => entry.runId)).not.toContain("run-stray");
      expect(result.planned.map((entry) => entry.runId)).toEqual(["run-one"]);
    } finally { await h.dispose(); }
  });

  // Tester #733: 139 skipped runs printed one line each; the text shows the first 20 like the artifacts section does.
  // Mutation: drop the cap -> 25 lines, red.
  it("the text lists at most 20 skipped runs and says how many more --json has", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-open", false);
      for (let i = 0; i < 25; i += 1) {
        const id = `run-${String(i).padStart(2, "0")}`;
        seedRun(h, "g-open", id, { endedAt: OLD });
        await makeRunDir(join(runsRoot, id), 16, OLD);
      }
      const text = formatGc(await gcControl({ stateDir, now: NOW }));
      expect(text.split("\n").filter((line) => line.startsWith("  skipped run-"))).toHaveLength(20);
      expect(text).toContain("  ... and 5 more skipped runs (--json lists every one)");
    } finally { await h.dispose(); }
  });

  it("keeps a run that was touched within --older-than", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-recent", { endedAt: NOW - DAY, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-recent"), 512, NOW - DAY);
      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (drop the age check) -> the directory is removed, red.
      expect(reasonOf(result, "run-recent")).toBe("too-recent");
      expect(existsSync(join(runsRoot, "run-recent"))).toBe(true);
    } finally { await h.dispose(); }
  });

  it("--keep-last keeps the newest runs regardless of age", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-newer", { endedAt: OLD + 10 * DAY, drive: { cleanedUp: true } });
      seedRun(h, "g-archived", "run-older", { endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-newer"), 256, OLD + 10 * DAY);
      await makeRunDir(join(runsRoot, "run-older"), 256, OLD);

      const result = await gcControl({ stateDir, now: NOW, apply: true, keepLast: 1 });
      // mutation (keep the oldest, or ignore keep-last) -> run-newer is removed, red.
      expect(reasonOf(result, "run-newer")).toBe("keep-last");
      expect(result.removed.map((entry) => entry.runId)).toEqual(["run-older"]);
      expect(existsSync(join(runsRoot, "run-newer"))).toBe(true);
      expect(existsSync(join(runsRoot, "run-older"))).toBe(false);
    } finally { await h.dispose(); }
  });

  it("skips a dirty registered worktree by name and removes a clean one", async () => {
    const { root, h, stateDir, workspacesRoot } = await caseDir();
    try {
      const repo = await repoWithCommit(root);
      seedGroup(h, "g-archived");
      const clean = join(workspacesRoot, "run-clean");
      const dirty = join(workspacesRoot, "run-dirty");
      await mkdir(workspacesRoot, { recursive: true });
      git(repo, "worktree", "add", "--detach", clean, "HEAD");
      git(repo, "worktree", "add", "--detach", dirty, "HEAD");
      await writeFile(join(dirty, "tracked.txt"), "uncommitted work\n");
      await utimes(clean, OLD / 1000, OLD / 1000);
      await utimes(dirty, OLD / 1000, OLD / 1000);
      seedRun(h, "g-archived", "run-clean", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: repo } });
      seedRun(h, "g-archived", "run-dirty", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: repo } });

      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (add --force) -> the dirty worktree is removed, red here and below.
      expect(reasonOf(result, "run-dirty")).toBe("worktree-dirty");
      expect(existsSync(dirty)).toBe(true);
      expect(await readFile(join(dirty, "tracked.txt"), "utf8")).toBe("uncommitted work\n");
      expect(result.removed.map((entry) => entry.runId)).toEqual(["run-clean"]);
      expect(existsSync(clean)).toBe(false);
      // registered only while it existed: git no longer lists the clean worktree
      expect(git(repo, "worktree", "list", "--porcelain")).not.toContain(`worktree ${clean}\n`);
    } finally { await h.dispose(); }
  });

  it("ignores non-run directory names and directory traversal", async () => {
    const { h, stateDir, runsRoot, workspacesRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      await mkdir(join(workspacesRoot, "landing-run-x"), { recursive: true });
      await mkdir(join(workspacesRoot, "skills-run-y"), { recursive: true });
      await mkdir(join(workspacesRoot, "not-a-run"), { recursive: true });
      await mkdir(join(runsRoot, "check-run-z"), { recursive: true });
      await utimes(join(workspacesRoot, "landing-run-x"), OLD / 1000, OLD / 1000);
      const stray = join(runsRoot, "..", "outside-run");
      await mkdir(stray, { recursive: true });
      await utimes(stray, OLD / 1000, OLD / 1000);

      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (treat every child as a run) -> these appear in the plan, red.
      expect(result.planned).toEqual([]);
      // A leaf that names a run the store does not have is reported, as a run directory is; nothing else is listed.
      expect(result.skipped.map((entry) => [entry.runId, entry.reason])).toEqual([["run-x", "run-not-found"], ["run-y", "run-not-found"]]);
      expect(existsSync(join(workspacesRoot, "skills-run-y"))).toBe(true);
      expect(existsSync(join(workspacesRoot, "landing-run-x"))).toBe(true);
      expect(existsSync(join(workspacesRoot, "not-a-run"))).toBe(true);
      expect(existsSync(stray)).toBe(true);
    } finally { await h.dispose(); }
  });

  it("names a directory whose run is not in the store, and one whose run is not terminal", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-open", { state: "landed", endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-orphan"), 128, OLD);
      await makeRunDir(join(runsRoot, "run-open"), 128, OLD);
      const result = await gcControl({ stateDir, now: NOW, apply: true });
      // mutation (skip only when the row is missing) -> run-open is removed, red.
      expect(reasonOf(result, "run-orphan")).toBe("run-not-found");
      expect(reasonOf(result, "run-open")).toBe("run-not-terminal:landed");
      expect(existsSync(join(runsRoot, "run-orphan"))).toBe(true);
      expect(existsSync(join(runsRoot, "run-open"))).toBe(true);
    } finally { await h.dispose(); }
  });
  // Spec 2026-12-26-gc-driver-scope-design.md R1: the driver says whether it is finished with a run; `cleanedUp` alone does
  // not. A single call settles `settled-restartable` with the mark unwritten, and nothing will ever write it (#670).
  it("holds a run the driver still has work for, by what the work is, and plans one it never comes back to", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      const states = ["settled-restartable", "settled-recoverable", "settled-unrecoverable"];
      for (const state of states) seedRun(h, "g-archived", `run-${state}`, { state, endedAt: OLD, drive: { cleanedUp: false } });
      seedRun(h, "g-archived", "run-uncleaned", { endedAt: OLD, drive: { cleanedUp: false } });
      seedRun(h, "g-archived", "run-failed", { state: "settled-failed", endedAt: OLD, drive: { cleanedUp: false, cleanupError: "cleanup-awaiting-stop" } });
      seedRun(h, "g-archived", "run-publish", { endedAt: OLD, drive: { cleanedUp: true, publishError: "projection unavailable" } });
      seedRun(h, "g-archived", "run-accept", { state: "settled-failed", endedAt: OLD, drive: { cleanedUp: true }, operatorAcceptance: { state: "pending" } });
      const ids = [...states.map((state) => `run-${state}`), "run-uncleaned", "run-failed", "run-publish", "run-accept"];
      for (const id of ids) await makeRunDir(join(runsRoot, id), 128, OLD);
      const result = await gcControl({ stateDir, now: NOW });
      // mutation: hold every run whose `cleanedUp` is not true -> nothing planned, red.
      expect(result.planned.map((entry) => entry.runId).sort()).toEqual(states.map((state) => `run-${state}`).sort());
      // mutation: drop one clause of driverWork -> that run is planned, red.
      expect(reasonOf(result, "run-uncleaned")).toBe("cleanup-pending");
      expect(result.skipped.find((entry) => entry.runId === "run-failed")).toMatchObject({ reason: "cleanup-pending", detail: "cleanup-awaiting-stop" });
      expect(reasonOf(result, "run-publish")).toBe("publish-pending");
      expect(reasonOf(result, "run-accept")).toBe("acceptance-pending");
    } finally { await h.dispose(); }
  });

  it("marks a task's result copy that no complete archive holds (R8)", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      const work = JSON.stringify({ state: "settled-unrecoverable", phase: "work", endedAt: OLD });
      for (const id of ["run-kept", "run-partial"]) {
        h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run(id, "g-archived", id, 1, 0, work);
        await makeRunDir(join(runsRoot, id, "repo"), 64, OLD);
        await utimes(join(runsRoot, id), OLD / 1000, OLD / 1000);
      }
      // A multi-directory run's archive holds its primary result only; an extra is safe once pinned in its own target.
      for (const [id, version] of [["run-extras", 1], ["run-pinned", 2]] as const) {
        const drive = { snapshotVersion: version, dirs: [{ key: "api" }, { key: "web", runRef: version === 2 ? "refs/x" : null }] };
        h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run(id, "g-archived", id, 1, 0, JSON.stringify({ ...JSON.parse(work), drive }));
        await makeRunDir(join(runsRoot, id, "repos", "web"), 64, OLD);
        await utimes(join(runsRoot, id), OLD / 1000, OLD / 1000);
      }
      const archive = h.store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'archive',?,0)");
      archive.run("a1", JSON.stringify({ runId: "run-kept", missing: ["x"], snapshot: null }));
      archive.run("a2", JSON.stringify({ runId: "run-kept", missing: [], snapshot: { artifactId: "s" } }));
      archive.run("a3", JSON.stringify({ runId: "run-partial", missing: ["x"], snapshot: { artifactId: "s" } }));
      for (const id of ["run-extras", "run-pinned"]) archive.run(id, JSON.stringify({ runId: id, missing: [], snapshot: { artifactId: "s" } }));
      const result = await gcControl({ stateDir, now: NOW });
      // mutation: ask the archive alone -> run-extras unmarked, red. mutation: read any archive row instead of the newest, or ignore `missing` -> red.
      expect(result.planned.map((entry) => [entry.runId, entry.unarchived ?? false])).toEqual([["run-extras", true], ["run-kept", false], ["run-partial", true], ["run-pinned", false]]);
      expect(formatGc(result)).toContain("not fully archived: the only copy");
    } finally { await h.dispose(); }
  });

  /** A run's workspace as Orca makes it: `git worktree add --no-checkout`, holding only `.git` (workspace.ts ensureWorkspace). */
  async function handles(names: string[]) {
    const c = await caseDir();
    const repo = await repoWithCommit(c.root);
    seedGroup(c.h, "g-archived");
    seedRun(c.h, "g-archived", "run-a", { state: "settled-recoverable", endedAt: OLD, drive: { cleanedUp: false, targetRepo: repo } });
    await mkdir(c.workspacesRoot, { recursive: true });
    for (const name of names) git(repo, "worktree", "add", "-q", "--no-checkout", "--detach", join(c.workspacesRoot, name), "HEAD");
    return { ...c, repo, listed: () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length - 1 };
  }
  // The handle's own mtime is now: --older-than 0 against a later clock.
  const LATER = Date.now() + DAY;

  it("removes and unregisters Orca's own empty handle, and keeps one that holds a file (R3)", async () => {
    const c = await handles(["run-a"]);
    try {
      writeFileSync(join(c.workspacesRoot, "run-a", "work.txt"), "mine");
      const kept = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true });
      // mutation: treat every registered workspace as a handle -> the file is deleted, red.
      expect(reasonOf(kept, "run-a")).toBe("worktree-dirty");
      expect(await readFile(join(c.workspacesRoot, "run-a", "work.txt"), "utf8")).toBe("mine");
      await rm(join(c.workspacesRoot, "run-a", "work.txt"));
      const result = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true });
      // mutation: drop the handle path -> git refuses it as dirty, red.
      expect(result.removed.map((entry) => entry.kind)).toEqual(["workspaces"]);
      expect(existsSync(join(c.workspacesRoot, "run-a"))).toBe(false);
      expect(c.listed()).toBe(0);
    } finally { await c.h.dispose(); }
  });

  it("a handle deleted before git was told is unregistered by the next pass, unless the driver may rebuild it (review B1)", async () => {
    const c = await handles(["run-a"]);
    try {
      await rm(join(c.workspacesRoot, "run-a"), { recursive: true });
      c.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.state','settled-failed') WHERE id='run-a'").run();
      // mutation: sweep without asking basicSkip -> unregistered under the driver, red.
      expect((await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true })).unregistered).toEqual([]);
      c.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.state','settled-recoverable') WHERE id='run-a'").run();
      const result = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true, groupIds: new Set(["g-archived"]) });
      // mutation: read only the runs root's registrations -> it stays registered for ever, red.
      expect(result.unregistered.map((entry) => [entry.runId, entry.orphan])).toEqual([["run-a", true]]);
      expect(c.listed()).toBe(0);
    } finally { await c.h.dispose(); }
  });

  it("a handle git refuses to unregister is put back, for it may be all that names its repository", async () => {
    const c = await handles(["run-a"]);
    try {
      const path = join(c.workspacesRoot, "run-a"), dotGit = await readFile(join(path, ".git"), "utf8");
      c.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.drive.targetRepo',NULL) WHERE id='run-a'").run();
      git(c.repo, "worktree", "lock", path);
      for (let pass = 0; pass < 2; pass += 1) {
        // mutation: do not put it back -> the second pass plans and reports nothing, and the registration stays for ever, red.
        expect(reasonOf(await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true }), "run-a")).toBe("worktree-remove-failed");
        expect(await readFile(join(path, ".git"), "utf8")).toBe(dotGit);
      }
      git(c.repo, "worktree", "unlock", path);
      expect((await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true })).removed).toHaveLength(1);
      expect(c.listed()).toBe(0);
    } finally { await c.h.dispose(); }
  });

  it("a locked scratch tree is reported, and stays a registration a later pass finds", async () => {
    const c = await handles(["check-run-a"]);
    try {
      git(c.repo, "worktree", "lock", join(c.workspacesRoot, "check-run-a"));
      const first = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true });
      expect(reasonOf(first, "run-a")).toBe("worktree-remove-failed");
      const again = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true });
      expect(again.skipped.map((entry) => [entry.runId, entry.groupId, entry.reason])).toEqual([["run-a", "g-archived", "worktree-unregister-failed"]]);
      git(c.repo, "worktree", "unlock", join(c.workspacesRoot, "check-run-a"));
      expect((await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true })).unregistered).toHaveLength(1);
      expect(c.listed()).toBe(0);
    } finally { await c.h.dispose(); }
  });

  it("everything a run left in the workspaces root goes with it (R7)", async () => {
    const c = await handles(["run-a", "run-a.dir-web", "check-run-a"]);
    try {
      writeFileSync(join(c.workspacesRoot, "check-run-a", "build.log"), "scratch");
      const skill = join(c.workspacesRoot, "skills-run-a", "skill");
      mkdirSync(skill, { recursive: true });
      writeFileSync(join(skill, "SKILL.md"), "x", { mode: 0o400 });
      chmodSync(skill, 0o500);
      git(c.root, "clone", "-q", c.repo, join(c.workspacesRoot, "conflict-run-a"));
      const made = ["reconcile", "landing", "post-merge", "accept", "accept-check", "ledger"];
      for (const step of made) mkdirSync(join(c.workspacesRoot, `${step}-run-a`));
      const others = ["group-acceptance-run-a.check-1", "integration-conflict-run-a-1", "landing-watch-g-archived.check-1"];
      for (const name of others) mkdirSync(join(c.workspacesRoot, name));
      const result = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true, groupIds: new Set(["g-archived"]) });
      // mutation: drop a prefix -> that leaf stays, red.
      expect(result.skipped).toEqual([]);
      expect(result.removed).toHaveLength(5 + made.length);
      expect(readdirSync(c.workspacesRoot).sort()).toEqual(others);
      expect(c.listed()).toBe(0);
    } finally { await c.h.dispose(); }
  });

  it("a workspace whose repository is really gone is a plain directory in every pass (#813)", async () => {
    const c = await handles(["run-a"]);
    try {
      await rm(c.repo, { recursive: true });
      const result = await gcControl({ stateDir: c.stateDir, now: LATER, olderThanDays: 0, apply: true });
      // mutation: treat every unreadable repository as unknown -> repository-unreadable, red.
      expect(result.removed.map((entry) => [entry.runId, entry.worktree])).toEqual([["run-a", false]]);
      expect(existsSync(join(c.workspacesRoot, "run-a"))).toBe(false);
    } finally { await c.h.dispose(); }
  });
});

function parsed(flags: Record<string, string | number | boolean>, stateDir: string): ParsedArgs {
  return { positionals: {}, flags, global: { json: false, quiet: false, verbose: false, help: false, asPerson: false, controlStateDir: stateDir } };
}
function capture(): { io: CommandIo; out: () => string; err: () => string } {
  let out = "", err = "";
  return {
    // process.env, not {}: the vitest setup relocates ORCA_PROJECTS_FILE away from the person's real ~/.orca (Rule 17).
    io: { stdout: (text) => { out += text; }, stderr: (text) => { err += text; }, env: process.env, cwd: process.cwd(), stdinIsTTY: false },
    out: () => out, err: () => err,
  };
}

describe("orca gc --json (#366)", () => {
  // Tester #466 (narrowed, human-approved): ccloop's attempt worktrees under `<stateDir>.runs/run-*/run/worktrees/` stayed
  // registered (`prunable`) in the target repository after gc deleted the run directory. gc now unregisters each one under
  // a runs directory it removes, sweeps those whose run directory was already gone, and touches no other registration --
  // the user's own stale worktree stays listed (no `git worktree prune`, which would drop it).
  it("unregisters the attempt worktrees under a removed runs directory and sweeps orphans; the user's stale one stays", async () => {
    const { root, h, stateDir, runsRoot } = await caseDir();
    try {
      const repo = await repoWithCommit(root);
      seedGroup(h, "g-archived");
      seedGroup(h, "g-live", false);
      const attempt = (runId: string, n: number) => join(runsRoot, runId, "run", "worktrees", `attempt-${n}`);
      await mkdir(join(runsRoot, "run-old", "run", "worktrees"), { recursive: true });
      await mkdir(join(runsRoot, "run-gone", "run", "worktrees"), { recursive: true });
      await mkdir(join(runsRoot, "run-live", "run", "worktrees"), { recursive: true });
      for (const path of [attempt("run-old", 1), attempt("run-old", 2), attempt("run-gone", 1), attempt("run-live", 1)]) git(repo, "worktree", "add", "-q", "--detach", path, "HEAD");
      const userStale = join(root, "user-stale");
      git(repo, "worktree", "add", "-q", "--detach", userStale, "HEAD");
      await rm(userStale, { recursive: true, force: true });
      await rm(join(runsRoot, "run-gone"), { recursive: true, force: true }); // deleted before this gc: an orphan
      await utimes(join(runsRoot, "run-old"), OLD / 1000, OLD / 1000);
      seedRun(h, "g-archived", "run-old", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: repo } });
      seedRun(h, "g-archived", "run-gone", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: repo } });
      seedRun(h, "g-live", "run-live", { endedAt: OLD, drive: { cleanedUp: true, targetRepo: repo } });
      const listed = () => git(repo, "worktree", "list", "--porcelain");

      const dry = await gcControl({ stateDir, now: NOW });
      // mutation: drop the sweep (no unregisterPlanned) -> [], red
      expect(dry.unregisterPlanned.map((entry) => [entry.runId, entry.orphan]).sort()).toEqual([["run-gone", true], ["run-old", false], ["run-old", false]]);
      expect(formatGc(dry)).toContain(`would unregister worktree ${attempt("run-gone", 1)} in ${repo} (its run directory was already gone)`);
      expect(listed()).toContain(`worktree ${attempt("run-old", 1)}\n`);

      const applied = await gcControl({ stateDir, now: NOW, apply: true });
      expect(existsSync(join(runsRoot, "run-old"))).toBe(false);
      // mutation: unregister nothing after the runs directory is removed -> run-old's entries stay listed (prunable), red
      expect(applied.unregistered.map((entry) => entry.path).sort()).toEqual([attempt("run-gone", 1), attempt("run-old", 1), attempt("run-old", 2)].sort());
      const after = listed();
      for (const path of [attempt("run-old", 1), attempt("run-old", 2), attempt("run-gone", 1)]) expect(after).not.toContain(`worktree ${path}\n`);
      // mutation: `git worktree prune` instead -> the user's stale entry is dropped too, red
      expect(after).toContain(`worktree ${userStale}\n`);
      // A run gc keeps (its group is not archived) keeps its live worktree, registered and on disk.
      expect(after).toContain(`worktree ${attempt("run-live", 1)}\n`);
      expect(existsSync(attempt("run-live", 1))).toBe(true);
      expect(formatGc(applied)).toContain("3 worktree registrations unregistered");
      // Idempotent: nothing left to unregister.
      expect((await gcControl({ stateDir, now: NOW, apply: true })).unregistered).toEqual([]);
    } finally { await h.dispose(); }
  });

  it("prints one body with planned, removed, skipped and bytes, and removes nothing without --apply", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      seedGroup(h, "g-archived");
      seedRun(h, "g-archived", "run-a", { endedAt: OLD, drive: { cleanedUp: true } });
      await makeRunDir(join(runsRoot, "run-a"), 512, OLD);
      const { io, out } = capture();
      const args = parsed({ json: true }, stateDir);
      args.global.json = true;
      expect(await printed(runGc, args, io)).toBe(0);
      const line = JSON.parse(out().trim()) as { status: number; body: { planned: Array<{ runId: string }>; removed: unknown[]; skipped: unknown[]; bytes: number } };
      expect(line.status).toBe(200);
      expect(line.body.planned.map((entry) => entry.runId)).toEqual(["run-a"]);
      expect(line.body.removed).toEqual([]);
      expect(line.body.skipped).toEqual([]);
      expect(line.body.bytes).toBeGreaterThanOrEqual(512);
      expect(existsSync(join(runsRoot, "run-a"))).toBe(true);
    } finally { await h.dispose(); }
  });
});

describe("orca status --disk (#366)", () => {
  it("adds the disk section only when --disk is given", async () => {
    const { h, stateDir, runsRoot } = await caseDir();
    try {
      await makeRunDir(join(runsRoot, "run-big"), 8192, NOW);
      const plain = capture();
      const plainArgs = parsed({}, stateDir);
      plainArgs.global.json = true;
      expect(await printed(runStatus, plainArgs, plain.io, [])).toBe(0);
      expect((JSON.parse(plain.out().trim()) as { body: { checks: unknown[] } }).body.checks).toEqual([]);

      const disk = capture();
      const args = parsed({ disk: true }, stateDir);
      args.global.json = true;
      expect(await printed(runStatus, args, disk.io, [])).toBe(0);
      const checks = (JSON.parse(disk.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks;
      // mutation (always include the section) -> the first, plain run has checks, red.
      expect(checks.map((check) => check.subject)).toEqual(["disk", "disk-top"]);
      expect(checks[0]!.fact).toContain("runs ");
      expect(checks[1]!.fact).toContain("run-big");
    } finally { await h.dispose(); }
  });

  // Tester #468 (human ruling 2026-12-01): artifacts are never removed automatically, so a large artifacts directory names
  // the explicit command; a small one does not.
  it("names the artifacts reclaim command once artifacts pass the nudge size, and not before (#468)", async () => {
    const { h, stateDir } = await caseDir();
    try {
      const { ARTIFACTS_NUDGE_BYTES } = await import("../../src/commands/status.js");
      const { truncateSync, mkdirSync: mkdir } = await import("node:fs");
      mkdir(join(stateDir, "artifacts", "sha256-x"), { recursive: true });
      const data = join(stateDir, "artifacts", "sha256-x", "data");
      writeFileSync(data, "x");
      const fixOf = async () => {
        const disk = capture();
        const args = parsed({ disk: true }, stateDir);
        args.global.json = true;
        expect(await printed(runStatus, args, disk.io, [])).toBe(0);
        return (JSON.parse(disk.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks[0]!.fact;
      };
      expect(await fixOf()).not.toContain("orca gc");
      // Sparse: the logical size is what the line reports.
      truncateSync(data, ARTIFACTS_NUDGE_BYTES);
      // mutation: never name the command -> undefined, red
      expect(await fixOf()).toContain("orca gc --include-artifacts");
    } finally { await h.dispose(); }
  });

  // Tester #468 (human ruling 2026-12-02, over #366's unchanged default screen): the default `orca status` warns past the
  // nudge size from the panel's cached measurement only -- it never walks artifacts/ itself.
  it("the default screen warns from the panel's cached artifacts size, says nothing without one, and --disk is unchanged (#468)", async () => {
    const { h, stateDir } = await caseDir();
    try {
      const { ARTIFACTS_NUDGE_BYTES, STATUS_NUDGES } = await import("../../src/commands/status.js");
      const { ARTIFACTS_SIZE_FILE } = await import("../../src/control/artifactsSizeCache.js");
      const plain = async (disk = false) => {
        const run = capture();
        const args = parsed(disk ? { disk: true } : {}, stateDir);
        args.global.json = true;
        expect(await printed(runStatus, args, run.io, [], STATUS_NUDGES)).toBe(0);
        return (JSON.parse(run.out().trim()) as { body: { checks: Array<{ level: string; subject: string; fact: string }> } }).body.checks;
      };
      // No measurement yet: nothing extra.
      expect(await plain()).toEqual([]);
      // A real 1 GiB (sparse) artifacts tree the panel has NOT measured: still nothing -- status does not walk it.
      mkdirSync(join(stateDir, "artifacts", "sha256-x"), { recursive: true });
      const { truncateSync } = await import("node:fs");
      writeFileSync(join(stateDir, "artifacts", "sha256-x", "data"), "x");
      truncateSync(join(stateDir, "artifacts", "sha256-x", "data"), ARTIFACTS_NUDGE_BYTES);
      // mutation: measure the directory in status instead of reading the cache -> a warn line here, red.
      expect(await plain()).toEqual([]);
      // Below the line: nothing.
      writeFileSync(join(stateDir, ARTIFACTS_SIZE_FILE), JSON.stringify({ bytes: ARTIFACTS_NUDGE_BYTES - 1, truncated: false, at: NOW }));
      expect(await plain()).toEqual([]);
      // At the line: one warn naming the dry run. Mutation: drop the nudge from runStatus -> [], red here.
      writeFileSync(join(stateDir, ARTIFACTS_SIZE_FILE), JSON.stringify({ bytes: ARTIFACTS_NUDGE_BYTES, truncated: false, at: NOW }));
      const warned = await plain();
      expect(warned.map((check) => [check.level, check.subject])).toEqual([["warn", "artifacts"]]);
      expect(warned[0]!.fact).toContain("orca gc --include-artifacts");
      // With no done group left unmarked, the line says nothing about archiving.
      expect(warned[0]!.fact).not.toContain("not archived");
      // --disk keeps its own line and adds no second one.
      expect((await plain(true)).map((check) => check.subject)).toEqual(["disk", "disk-top"]);
    } finally { await h.dispose(); }
  });

  // Tester #468 (human-approved 2026-12-02): gc's artifact half keeps everything a group without a terminal mark holds, so
  // the warning counts the groups that ended (`done`) but are neither archived nor closed, and names the command that
  // marks one. A running group, and a done group already archived or closed, are not counted.
  it("the artifacts warning counts done groups that are not archived or closed and names the command (#468)", async () => {
    const { h, stateDir } = await caseDir();
    try {
      const { ARTIFACTS_NUDGE_BYTES, STATUS_NUDGES } = await import("../../src/commands/status.js");
      const { ARTIFACTS_SIZE_FILE } = await import("../../src/control/artifactsSizeCache.js");
      writeFileSync(join(stateDir, ARTIFACTS_SIZE_FILE), JSON.stringify({ bytes: ARTIFACTS_NUDGE_BYTES, truncated: false, at: NOW }));
      seedGroup(h, "g-done-1", false);
      seedGroup(h, "g-done-2", false);
      seedGroup(h, "g-archived", true);
      h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g-closed", 1, 1, JSON.stringify({ status: "done", archived: { at: NOW, actor: "human", kind: "closed" } }));
      h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g-running", 1, 1, JSON.stringify({ status: "running" }));
      const run = capture();
      const args = parsed({}, stateDir);
      args.global.json = true;
      expect(await printed(runStatus, args, run.io, [], STATUS_NUDGES)).toBe(0);
      const checks = (JSON.parse(run.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks;
      // mutation: drop the status='done' filter -> 3 (the running group counted), red; drop the archived filter -> 4, red.
      expect(checks[0]!.fact).toContain("; 2 done groups are not archived or closed, so gc keeps their artifacts: orca group close g-done-1; orca group close g-done-2 (archive instead of close to set one aside) first");
      expect(checks[0]!.fact).not.toContain("<groupId>"); // tester #727
    } finally { await h.dispose(); }
  });

  // Tester #560 (read-only half): the control database and the copies Orca keeps beside it (profile carry-over
  // `control.sqlite.bak.<ms>`, pre-migration `control.sqlite.pre-v<N>-<ms>`) were in no disk line; every one is kept
  // forever. They are reported, with their count; nothing is removed.
  it("names the control database and the backups beside it, with their count", async () => {
    const { h, stateDir } = await caseDir();
    try {
      writeFileSync(join(stateDir, "control.sqlite.bak.1700000000000"), Buffer.alloc(3000));
      writeFileSync(join(stateDir, "control.sqlite.pre-v9-1700000000000"), Buffer.alloc(5000));
      const disk = capture();
      const args = parsed({ disk: true }, stateDir);
      args.global.json = true;
      expect(await printed(runStatus, args, disk.io, [])).toBe(0);
      const fact = (JSON.parse(disk.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks[0]!.fact;
      // mutation: leave the database out of the disk line -> red
      expect(fact).toMatch(/database \S+/);
      // Store-copies spec 2026-12-20 R8 (criteria rewrite authorised 2026-12-20): Orca's legacy bare copies are automatic
      // store copies, one line with the snapshots.
      expect(fact).toContain("store copies 2 automatic 7.8K (keeps the newest 3 plus the last 2 release switches)");
    } finally { await h.dispose(); }
  });

  // Release-snapshot spec 2026-12-19 R7 (#725): a person's own copy, a restore's set-aside store with its sidecars and a
  // leftover temporary are copies too -- counted once per main file. Mutation: back to the two Orca prefixes -> 2 files, red.
  it("counts every control.sqlite.<x> copy once, its -wal/-shm in its bytes", async () => {
    const { h, stateDir } = await caseDir();
    try {
      writeFileSync(join(stateDir, "control.sqlite.bak.1700000000000"), Buffer.alloc(1024));
      writeFileSync(join(stateDir, "control.sqlite.bak-20261127-0655-verified"), Buffer.alloc(1024));
      writeFileSync(join(stateDir, "control.sqlite.replaced-1700000000001"), Buffer.alloc(1024));
      writeFileSync(join(stateDir, "control.sqlite.replaced-1700000000001-wal"), Buffer.alloc(1024));
      writeFileSync(join(stateDir, "control.sqlite.restore-1700000000002"), Buffer.alloc(1024));
      const disk = capture();
      const args = parsed({ disk: true }, stateDir);
      args.global.json = true;
      expect(await printed(runStatus, args, disk.io, [])).toBe(0);
      const fact = (JSON.parse(disk.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks[0]!.fact;
      // R8: Orca's legacy copy is automatic; the person's, the restore's (with its -wal) and the leftover are "other".
      expect(fact).toContain("store copies 1 automatic 1.0K (keeps the newest 3 plus the last 2 release switches) + 3 other 4.0K (set aside by a restore or made by hand; never removed by Orca)");
    } finally { await h.dispose(); }
  });

  // Owned-storage spec 2026-12-18 §3.3 (#725): store snapshots and release artifacts were in no disk line (4.8 GB on
  // the tester's machine). Mutation: drop the snapshot or release part -> red.
  it("names the automatic and named store snapshots and the releases", async () => {
    const { h, stateDir, root } = await caseDir();
    try {
      const automatic = join(stateDir, "control-2026-12-01T00-00-00-000Z");
      const image = Buffer.alloc(2048);
      writeFileSync(`${automatic}.snapshot`, image);
      writeFileSync(`${automatic}.manifest.json`, JSON.stringify({
        schema: "orca-store-snapshot-v1", schemaVersion: 28, takenAt: "2026-12-01T00:00:00.000Z",
        bytes: image.length, sha256: createHash("sha256").update(image).digest("hex"), retention: "automatic",
      }));
      // A generated filename without a manifest belongs in the retained inventory.
      writeFileSync(join(stateDir, "control-2026-11-01T00-00-00-000Z.snapshot"), Buffer.alloc(1024));
      const panel = join(root, "panel");
      const rel = join(panel, "releases", "abcdefabcdef-2026-12-01T00-00-00-000Z");
      await mkdir(rel, { recursive: true });
      writeFileSync(join(rel, "manifest.json"), "{}");
      const disk = capture();
      disk.io.env = { ...disk.io.env, HOME: root, ORCA_PANEL_DIR: panel };
      const args = parsed({ disk: true }, stateDir);
      args.global.json = true;
      expect(await printed(runStatus, args, disk.io, [])).toBe(0);
      const fact = (JSON.parse(disk.out().trim()) as { body: { checks: Array<{ subject: string; fact: string }> } }).body.checks[0]!.fact;
      expect(fact).toContain("store copies 1 automatic 2.0K (keeps the newest 3 plus the last 2 release switches) + 1 named 1.0K (yours, never removed)");
      expect(fact).toMatch(/releases 1 \S+ \(keeps the newest 3 plus every one that may still run\)/);
    } finally { await h.dispose(); }
  });
});