// #670 orphan GC, Slice A (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §3, §6, R2.3-R2.13, R3.4-R3.8):
// the planner's guards, the reference closure, and the panel's apply end to end on a real store. Every path is a temp
// directory (Rule 17); nothing reads ~/.orca.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { orphanOutlook, planOrphanReclaim } from "../../src/control/orphanReclaim.js";
import { applyOrphanReclaim, dryRunOrphansAt, recordRegistry, registryKeysOf } from "../../src/control/orphanGc.js";
import { ORPHAN_DELETE_TABLES, ORPHAN_HOLD_IF_PRESENT_TABLES } from "../../src/control/orphanRows.js";
import { orphanAutoBatch } from "../../src/control/orphanAuto.js";
import { ORPHAN_RECLAIM_META_PREFIX, readAutoState, writeAutoState } from "../../src/control/orphanMeta.js";
import { dryRunArtifactReclaim } from "../../src/control/artifactReclaim.js";
import { readProjectionChanges, readProjectionState } from "../../src/control/projectionJournal.js";
import { repositoryAbsent } from "../../src/control/workspace.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { saveStopIntent, writeHandoffRequest, type StopIntentV1 } from "../../src/control/stopIntent.js";

vi.mock("node:fs", { spy: true });

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18);
const OLD = NOW - 90 * DAY;
const LIVE = controlRepoKey("live.repo");
const GONE = "gone-12345678";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* closed by the test */ } }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Inserts a row, filling every NOT NULL column the test does not name (0 for numbers, "x" for text). */
function insert(db: DatabaseSync, table: string, values: Record<string, unknown>): void {
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; notnull: number; dflt_value: unknown; type: string; pk: number }>;
  const row: Record<string, unknown> = {};
  for (const column of columns) {
    if (column.name in values) row[column.name] = values[column.name];
    else if (column.notnull === 1 && column.dflt_value === null) row[column.name] = /INT/i.test(column.type) ? 0 : "x";
  }
  const names = Object.keys(row);
  db.prepare(`INSERT INTO "${table}"(${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`).run(...names.map((n) => row[n] as never));
}

const group = (repoId: string, extra: Record<string, unknown> = {}) => JSON.stringify({ status: "done", plan: { repoId }, archived: { at: OLD, actor: "human" }, ...extra });
const run = (extra: Record<string, unknown> = {}) => JSON.stringify({ state: "settled", endedAt: OLD, drive: { cleanedUp: true, publishError: null }, highWater: 0, ...extra });

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-orphan-gc-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir, now: () => NOW });
  stores.push(store);
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "live.repo", name: "live", path: join(root, "repo") }] })}\n`, { mode: 0o600 });
  const addGroup = (id: string, body: string) => insert(store.db, "groups", { id, revision: 1, graph_version: 1, body });
  const addRun = (id: string, groupId: string, body = run(), active = 0) => insert(store.db, "runs", { id, group_id: groupId, work_item_id: "T1", generation: 1, active, body });
  return { root, stateDir: store.stateDir, store, projectsFile, addGroup, addRun, registry: registryKeysOf(projectsFile) };
}

const plan = (w: Awaited<ReturnType<typeof world>>, extra: Partial<Parameters<typeof planOrphanReclaim>[1]> = {}) =>
  planOrphanReclaim(w.store.db, { registry: w.registry.keys, now: NOW, olderThanDays: 30, ...extra });
const reasons = (p: ReturnType<typeof planOrphanReclaim>) => Object.fromEntries(p.skipped.map((s) => [s.groupId, s.reason]));
const acceptedAt = new Date(OLD).toISOString(), deadlineAt = new Date(OLD + DAY).toISOString();
const pause: StopIntentV1 = { mode: "pause", state: "paused", frozenRunIds: [], acceptedAt: null, deadlineAt: null };
const handoff = (runId: string, mode: "handoff" | "shutdown" = "handoff", state: StopIntentV1["state"] = "handoff-complete"): StopIntentV1 =>
  ({ mode, state, frozenRunIds: [runId], acceptedAt, deadlineAt });
const putStop = (w: Awaited<ReturnType<typeof world>>, groupId: string, stop: StopIntentV1) =>
  w.store.transaction(() => saveStopIntent(w.store, groupId, stop.mode, 1, stop));
const addRequest = (w: Awaited<ReturnType<typeof world>>, groupId: string, runId: string, state: Parameters<typeof writeHandoffRequest>[1]["state"], sequence = 1) => {
  const requestId = `request-${groupId}-${sequence}`;
  writeHandoffRequest(w.store, { requestId, runId, state, deadlineAt, evidenceIds: [], phaseAttemptOrdinal: sequence, failureCode: state === "settled-unrecoverable" ? "fixture-lost" : null }, groupId);
  return requestId;
};

describe("#670 planner guards (spec §3, R2.3)", () => {
  // Mutation for each row: drop that guard -> its group is planned -> red.
  it("plans only a terminal, idle, old orphan; every other shape is held with its reason", async () => {
    const w = await world();
    w.addGroup("registered", group(LIVE));
    w.addGroup("clean", group(GONE)); w.addRun("run-clean", "clean");
    w.addGroup("open", JSON.stringify({ status: "done", plan: { repoId: GONE } }));
    w.addGroup("young", group(GONE, { archived: { at: NOW - DAY, actor: "human" } }));
    w.addGroup("active", group(GONE)); w.addRun("run-active", "active", run(), 1);
    w.addGroup("uncleaned", group(GONE)); w.addRun("run-uncleaned", "uncleaned", run({ drive: { cleanedUp: false } }));
    w.addGroup("unknown", group(GONE)); w.addRun("run-unknown", "unknown", run({ unknown: { work: true } }));
    w.addGroup("unapplied", group(GONE)); w.addRun("run-unapplied", "unapplied");
    insert(w.store.db, "usage_events", { run_id: "run-unapplied", seq: 1, payload_hash: "h", body: "{}" });
    w.addGroup("stopping", group(GONE)); insert(w.store.db, "stop_intents", { group_id: "stopping", mode: "pause", revision: 1, body: "{}" });
    w.addGroup("blocked", group(GONE)); insert(w.store.db, "recovery_blockers", { id: "b1", group_id: "blocked", scope: "group", code: "c", body: "{}" });
    w.addGroup("bad-mark", JSON.stringify({ status: "done", plan: { repoId: GONE }, archived: { at: "x" } }));
    const p = plan(w);
    expect(p.planned.map((g) => g.groupId)).toEqual(["clean"]);
    expect(reasons(p)).toEqual({
      open: "not-terminal", young: "too-recent", active: "live-run", uncleaned: "live-run", unknown: "live-run", unapplied: "live-run",
      stopping: "live-state:stop_intents", blocked: "live-state:recovery_blockers", "bad-mark": "archive-mark-invalid",
    });
    expect(p.skipped.find((s) => s.groupId === "unknown")!.detail).toContain("usage-unknown");
    expect(p.skipped.find((s) => s.groupId === "unapplied")!.detail).toContain("usage-unapplied");
  });

  it.each(["pause", "complete shutdown", "partial handoff"] as const)("reclaims a dormant %s without trusting the saved summary", async shape => {
    const w = await world();
    w.addGroup("gone", group(GONE));
    if (shape === "pause") putStop(w, "gone", pause);
    else {
      const complete = shape === "complete shutdown";
      const terminal = complete ? "settled-recoverable" : "settled-unrecoverable";
      w.addRun("run-gone", "gone", run({ state: terminal }));
      putStop(w, "gone", handoff("run-gone", complete ? "shutdown" : "handoff", "handoff-pending"));
      addRequest(w, "gone", "run-gone", terminal);
    }
    const original = w.store.db.prepare("SELECT body FROM stop_intents WHERE group_id='gone'").get();
    const p = plan(w);
    expect(p.planned.map(g => g.groupId)).toEqual(["gone"]);
    expect(p.rows.stop_intents).toBe(1);
    expect(w.store.db.prepare("SELECT body FROM stop_intents WHERE group_id='gone'").get()).toEqual(original);
  });

  // Mutations: use cached complete, accept a missing/mismatched owner, or treat a manual failure as an ordinary receipt.
  it.each(["missing run", "foreign run", "body names another run", "latest pending", "manual failed", "pause with frozen runs", "unknown outcome"] as const)("holds a stop with %s", async shape => {
    const w = await world();
    w.addGroup("gone", group(GONE));
    w.addGroup("other", group(LIVE));
    if (shape !== "missing run") w.addRun("run-gone", shape === "foreign run" ? "other" : "gone");
    const mode = shape === "pause with frozen runs" ? { ...pause, frozenRunIds: ["run-gone"] } : handoff("run-gone");
    putStop(w, "gone", mode);
    if (shape === "body names another run") {
      w.addRun("run-second", "gone");
      const request = addRequest(w, "gone", "run-second", "settled-recoverable");
      w.store.db.prepare("UPDATE handoff_requests SET run_id='run-gone' WHERE id=?").run(request);
    } else addRequest(w, "gone", "run-gone", shape === "manual failed" ? "settled-failed" : shape === "unknown outcome" ? "outcome-unknown" : "settled-recoverable");
    if (shape === "latest pending") addRequest(w, "gone", "run-gone", "request-pending", 2);
    const p = plan(w);
    expect(reasons(p)).toMatchObject({ gone: "live-state:stop_intents" });
    expect(p.planned).toEqual([]);
  });

  it("holds an out-of-range SQLite stop revision without losing the rest of the preview", async () => {
    const w = await world();
    w.addGroup("clean", group(GONE));
    w.addGroup("damaged", group(GONE));
    putStop(w, "damaged", pause);
    w.store.db.prepare("UPDATE stop_intents SET revision=9223372036854775807 WHERE group_id='damaged'").run();
    recordRegistry(w.store, w.projectsFile);
    const result = await dryRunOrphansAt(w.stateDir, { olderThanDays: 30, now: NOW });
    expect(result.skipped.map(s => [s.groupId, s.reason, s.detail])).toEqual([["damaged", "live-state:stop_intents", "stop-or-owner-invalid"]]);
    expect(result.groups.map(g => g.groupId)).toEqual(["clean"]);
  });

  it("still treats a retained stop row naming another group's run as an external holder", async () => {
    const w = await world();
    w.addGroup("retained", group(LIVE));
    w.addGroup("gone", group(GONE));
    w.addRun("run-gone", "gone");
    putStop(w, "retained", handoff("run-gone"));
    expect(reasons(plan(w))).toEqual({ gone: "named-by:stop_intents" });
  });

  // Mutation: skip the reference scan (or count snapshot hashes out of its index) -> the named group is planned -> red.
  it("holds a group a live row names, a shared snapshot, and a row it shares with a live owner", async () => {
    const w = await world();
    w.addGroup("live", group(LIVE, { note: "see named" }));
    w.addGroup("named", group(GONE));
    w.addGroup("snap", group(GONE));
    insert(w.store.db, "execution_snapshots", { hash: sha("s"), group_id: "snap", body: "{}" });
    w.addRun("run-live", "live", run({ drive: { cleanedUp: true, envelopeHash: sha("s") } }));
    w.addGroup("edged", group(GONE));
    insert(w.store.db, "group_edges", { from_group: "live", to_group: "edged", body: "{}" });
    const p = plan(w);
    expect(p.planned).toEqual([]);
    expect(reasons(p)).toEqual({ named: "named-by:groups", snap: "shared-snapshot", edged: "shared-row:group_edges" });
  });

  // Mutation: no fixpoint -> "b" is planned while "a", which an edge ties to it, is held -> red.
  it("deletes two orphans an edge ties together, and holds both when one is held", async () => {
    const w = await world();
    w.addGroup("a", group(GONE)); w.addGroup("b", group(GONE));
    insert(w.store.db, "group_edges", { from_group: "a", to_group: "b", body: "{}" });
    expect(plan(w).planned.map((g) => g.groupId)).toEqual(["a", "b"]);
    // Held by a file step (a reason found outside the store): the edge it keeps ties b to it.
    expect(reasons(plan(w, { held: new Map([["a", { reason: "file-held:worktree-dirty" }]]) }))).toEqual({ a: "file-held:worktree-dirty", b: "tied-to-held-group" });
    // Held by live state before the scan: the edge row then has an owner outside the set.
    insert(w.store.db, "stop_intents", { group_id: "a", mode: "pause", revision: 1, body: "{}" });
    expect(reasons(plan(w))).toEqual({ a: "live-state:stop_intents", b: "shared-row:group_edges" });
  });

  it("the pass's own meta rows hold nothing, in both scans (R3.8, one constant)", async () => {
    const w = await world();
    w.addGroup("g", group(GONE)); w.addRun("run-g", "g", run({ artifacts: ["sha256-" + sha("a")] }));
    insert(w.store.db, "meta", { key: `${ORPHAN_RECLAIM_META_PREFIX}Seen`, value: JSON.stringify({ g: 1, "run-g": 1, ["sha256-" + sha("a")]: 1 }) });
    mkdirSync(join(w.stateDir, "artifacts", `sha256-${sha("a")}`), { recursive: true });
    writeFileSync(join(w.stateDir, "artifacts", `sha256-${sha("a")}`, "data"), "a");
    insert(w.store.db, "artifacts", { id: `sha256-${sha("a")}`, hash: sha("a"), body: "{}" });
    expect(plan(w).planned.map((g) => g.groupId)).toEqual(["g"]);
    const artifacts = dryRunArtifactReclaim({ db: w.store.db, stateDir: w.stateDir, groupIds: new Set(["g"]), olderThanDays: 0, now: NOW });
    expect(artifacts.planned.map((a) => a.artifactId)).toEqual([`sha256-${sha("a")}`]);
  });

  it("the delete list and the hold-if-present list are exactly the FK children of a fresh store (structural)", async () => {
    const w = await world();
    const parents = new Set(["groups", "runs", "flow_runs", "flow_messages", "handoff_requests"]);
    const children = new Set<string>();
    for (const { name } of w.store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>) {
      for (const fk of w.store.db.prepare(`PRAGMA foreign_key_list("${name}")`).all() as Array<{ table: string }>) if (parents.has(fk.table)) children.add(name);
    }
    const listed = new Set([...ORPHAN_DELETE_TABLES.map((e) => e.table), ...ORPHAN_HOLD_IF_PRESENT_TABLES]);
    // usage_events/activity etc. are FK children; `runs` is both parent and child.
    expect([...children].filter((t) => !listed.has(t)).sort()).toEqual([]);
    // Review N5: every FK column of a deleted table that points at a parent is one of its owner columns.
    for (const entry of ORPHAN_DELETE_TABLES) {
      const fkColumns = (w.store.db.prepare(`PRAGMA foreign_key_list("${entry.table}")`).all() as Array<{ table: string; from: string }>)
        .filter((fk) => parents.has(fk.table) && !(entry.table === "flow_feedback" && fk.from === "message_seq")).map((fk) => fk.from);
      expect(fkColumns.filter((column) => !entry.owners.some((owner) => owner.column === column)), entry.table).toEqual([]);
    }
  });
});

describe("#670 apply (spec §4, §6, R2.10, R2.13, R3.6)", () => {
  async function seeded() {
    const w = await world();
    w.addGroup("live", group(LIVE)); w.addRun("run-live", "live");
    w.addGroup("gone", group(GONE)); w.addRun("run-gone", "gone");
    insert(w.store.db, "activity", { group_id: "gone", run_id: "run-gone", at: OLD, kind: "k", body: "{}" });
    insert(w.store.db, "usage_events", { run_id: "run-gone", seq: 1, payload_hash: "h", body: "{}" });
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1 }));
    insert(w.store.db, "usage_ledger", { applied_at: OLD, group_id: "gone", repo_id: GONE, run_id: "run-gone", tokens: 7, source: "run-work", quality: "reported" });
    insert(w.store.db, "commands", { group_id: "gone", id: "c1" });
    mkdirSync(join(`${w.stateDir}.runs`, "run-gone"), { recursive: true });
    writeFileSync(join(`${w.stateDir}.runs`, "run-gone", "f"), "x");
    recordRegistry(w.store, w.projectsFile);
    return w;
  }
  const apply = (w: Awaited<ReturnType<typeof world>>, expect: Array<{ groupId: string; revision: number }>) =>
    applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: (fn) => fn(), pinned: new Set() }, { olderThanDays: 30, now: NOW }, expect);

  // Mutations: delete without export (export file absent) / delete retained tables (usage_ledger gone) / skip the
  // removed list (no deletedGroupIds) / delete rows before files (run tree left) -> each red.
  it("dry run = apply set; rows exported and deleted; spend and audit kept; files gone; readers told; idempotent", async () => {
    const w = await seeded();
    const before = readProjectionState(w.store).changeSeq;
    const dry = await dryRunOrphansAt(w.stateDir, { olderThanDays: 30, now: NOW });
    expect(dry.groups.map((g) => g.groupId)).toEqual(["gone"]);
    // Spec R4: a usage event whose run is gone is removed at the store's open, not by gc; the answer keeps fkRepair: [].
    expect(dry.fkRepair).toEqual([]);
    expect(dry.retained).toEqual({ commands: 1, usage_ledger: 1 });
    expect(dry.files.items.map((item) => item.runId)).toEqual(["run-gone"]);

    const result = await apply(w, dry.groups.map((g) => ({ groupId: g.groupId, revision: g.revision })));
    expect(result.groups.map((g) => g.groupId)).toEqual(dry.groups.map((g) => g.groupId));
    expect(result.rows).toMatchObject({ groups: 1, runs: 1, activity: 1, usage_events: 1 });
    const count = (sql: string) => Number((w.store.db.prepare(sql).get() as { n: number }).n);
    expect(count("SELECT count(*) AS n FROM groups WHERE id='gone'")).toBe(0);
    expect(count("SELECT count(*) AS n FROM usage_events")).toBe(0);
    expect(count("SELECT count(*) AS n FROM usage_ledger WHERE group_id='gone'")).toBe(1);
    expect(count("SELECT count(*) AS n FROM commands WHERE group_id='gone'")).toBe(1);
    expect(count("SELECT count(*) AS n FROM groups WHERE id='live'")).toBe(1);
    expect(existsSync(join(`${w.stateDir}.runs`, "run-gone"))).toBe(false);
    expect(w.store.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // The export: 0600, restorable, holds exactly the deleted rows.
    expect(statSync(result.exportPath!).mode & 0o777).toBe(0o600);
    const exported = new DatabaseSync(result.exportPath!, { readOnly: true });
    try {
      expect(exported.prepare("SELECT id FROM groups").all().map((r) => r.id)).toEqual(["gone"]);
      expect(exported.prepare("SELECT run_id, seq FROM usage_events ORDER BY seq").all().map((r) => [r.run_id, r.seq])).toEqual([["run-gone", 1]]);
    } finally { exported.close(); }
    expect(readdirSync(w.stateDir).some((name) => name.startsWith("control.sqlite-mj"))).toBe(false);
    // Delta readers learn of the deletion without a reset.
    expect(readProjectionChanges(w.store, before)).toMatchObject({ resetRequired: false, deletedGroupIds: ["gone"] });
    // The durable record and the log.
    const record = w.store.db.prepare(`SELECT value FROM meta WHERE key LIKE '${ORPHAN_RECLAIM_META_PREFIX}ed:%'`).all().map((r) => JSON.parse(String(r.value)));
    expect(record).toEqual([[["gone", GONE, OLD, NOW]]]);
    expect(result.lastPass).toMatchObject({ trigger: "explicit" });
    expect(result.lastPass).not.toHaveProperty("fkRepaired");
    // A second apply plans nothing and changes nothing.
    const again = await apply(w, []);
    expect(again.groups).toEqual([]);
  });

  // Mutation: apply the panel's plan without `expect` -> the unlisted group is deleted -> red.
  it("deletes only groups the dry run listed at the same revision", async () => {
    const w = await seeded();
    w.addGroup("late", group(GONE));
    const result = await apply(w, [{ groupId: "gone", revision: 2 }]);
    expect(result.groups).toEqual([]);
    expect(Object.fromEntries(result.skipped.map((s) => [s.groupId, s.reason]))).toMatchObject({ gone: "changed-since-plan", late: "not-in-dry-run" });
    expect(Number((w.store.db.prepare("SELECT count(*) AS n FROM groups").get() as { n: number }).n)).toBe(3);
  });

  // Mutation: delete the rows although a workspace could not go -> the group's rows are gone and a workspace dir is left -> red.
  it("holds a group whose workspace cannot be removed; its rows stay (I2)", async () => {
    const w = await seeded();
    const ws = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, ".git"), `gitdir: ${join(w.root, "elsewhere", ".git", "worktrees", "x")}\n`);
    // The repository exists but is not a git repository: unreadable, not absent.
    mkdirSync(join(w.root, "repo-unreadable"), { recursive: true });
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: (fn) => fn(), pinned: new Set(), repoResolver: () => join(w.root, "repo-unreadable") },
      { olderThanDays: 30, now: NOW }, [{ groupId: "gone", revision: 1 }]);
    expect(result.groups).toEqual([]);
    expect(result.skipped.find((s) => s.groupId === "gone")!.reason).toBe("file-held:repository-unreadable");
    expect(Number((w.store.db.prepare("SELECT count(*) AS n FROM groups WHERE id='gone'").get() as { n: number }).n)).toBe(1);
  });

  // Spec §5.3 predicate 5 -- mutation: drop the hold seed -> the held group is planned and deleted -> red.
  it("a hold in the settings keeps a group from the dry run and the apply, and a hold naming no group is reported", async () => {
    const w = await seeded();
    w.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)").run(JSON.stringify({ maxRunningGroups: 3, orphanReclaim: { hold: ["gone", "no-such"] } }));
    const dry = await dryRunOrphansAt(w.stateDir, { olderThanDays: 30, now: NOW });
    expect(dry.groups).toEqual([]);
    expect(dry.skipped.find((s) => s.groupId === "gone")!.reason).toBe("held");
    expect(dry.holdMissing).toEqual(["no-such"]);
    const result = await apply(w, [{ groupId: "gone", revision: 1 }]);
    expect(result.groups).toEqual([]);
    expect(Number((w.store.db.prepare("SELECT count(*) AS n FROM groups WHERE id='gone'").get() as { n: number }).n)).toBe(1);
  });

  const artifact = (w: Awaited<ReturnType<typeof world>>, text: string) => {
    const id = `sha256-${sha(text)}`;
    mkdirSync(join(w.stateDir, "artifacts", id), { recursive: true });
    writeFileSync(join(w.stateDir, "artifacts", id, "data"), text);
    insert(w.store.db, "artifacts", { id, hash: sha(text), body: "{}" });
    return id;
  };
  const applyWith = (w: Awaited<ReturnType<typeof world>>, extra: Partial<Parameters<typeof applyOrphanReclaim>[0]>) =>
    applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: (fn) => fn(), pinned: new Set(), ...extra }, { olderThanDays: 30, now: NOW }, [{ groupId: "gone", revision: 1 }]);
  const groupsLeft = (w: Awaited<ReturnType<typeof world>>) => (w.store.db.prepare("SELECT id FROM groups ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);

  // Splitting the artifact and group scans, or discarding the observation between rounds, repeats real reads.
  it("observes each reachable artifact once across the manual closure and compatible automatic outlook", async () => {
    const w = await world();
    w.addGroup("active", group(LIVE));
    for (const id of ["orphan-alpha", "orphan-beta", "orphan-clean"]) w.addGroup(id, group(GONE));
    const texts = ["keeps orphan-alpha", "then keeps orphan-beta", "independent bytes"];
    const [root, retained, clean] = texts.map(text => artifact(w, text));
    w.addRun("active-run", "active", run({ artifacts: [root] }));
    w.addRun("alpha-run", "orphan-alpha", run({ artifacts: [retained] }));
    w.addRun("clean-run", "orphan-clean", run({ artifacts: [clean] }));
    const state = readAutoState(w.store.db);
    for (const id of ["orphan-alpha", "orphan-beta", "orphan-clean"]) state.seen[id] = { firstSeenAt: OLD, passes: 3 };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    recordRegistry(w.store, w.projectsFile);

    const read = vi.mocked(readFileSync).mockClear();
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    const readTexts = read.mock.results.flatMap(result => result.type === "return" && Buffer.isBuffer(result.value) ? [result.value.toString("latin1")] : []);
    expect(preview.groups.map(g => g.groupId)).toEqual(["orphan-clean"]);
    expect(preview.skipped.map(s => [s.groupId, s.reason, s.detail])).toEqual([
      ["orphan-alpha", "named-by-artifact", root], ["orphan-beta", "named-by-artifact", retained],
    ]);
    expect(preview.artifacts.items.map(item => item.artifactId)).toEqual([clean]);
    expect(preview.auto?.outlook).toEqual([
      { groupId: "orphan-alpha", held: `named-by-artifact: ${root}` },
      { groupId: "orphan-beta", held: `tied-to-held-group: ${retained}` },
      { groupId: "orphan-clean", notBefore: OLD + 30 * DAY },
    ]);
    expect(preview.ifPlan).toMatch(/^orphan-v1-[0-9a-f]{64}$/);
    expect(JSON.stringify(await dryRunOrphansAt(w.stateDir, options))).toBe(JSON.stringify(preview));
    expect(texts.map(text => readTexts.filter(value => value === text).length)).toEqual([1, 1, 1]);
  });

  it("exports a dormant stop and request after an exclusive artifact is reclaimed", async () => {
    const w = await seeded();
    const id = artifact(w, "handoff sole artifact");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ state: "settled-recoverable", highWater: 1, artifacts: [id] }));
    const stop = handoff("run-gone");
    putStop(w, "gone", stop);
    const requestId = addRequest(w, "gone", "run-gone", "settled-recoverable");
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    expect(preview.groups.map(g => Object.keys(g).includes("stopIdentity"))).toEqual([false]);
    expect(preview.artifacts.items.map(a => a.artifactId)).toEqual([id]);
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: fn => fn(), pinned: new Set() }, options, preview.ifPlan!);
    expect(result.groups.map(g => g.groupId)).toEqual(["gone"]);
    expect(result.rows).toMatchObject({ stop_intents: 1, handoff_requests: 1 });
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(false);
    expect(w.store.db.prepare("SELECT 1 FROM stop_intents WHERE group_id='gone'").get()).toBeUndefined();
    expect(w.store.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const exported = new DatabaseSync(result.exportPath!, { readOnly: true });
    try {
      expect(exported.prepare("SELECT name FROM sqlite_master WHERE name='stop_intents'").get()?.name).toBe("stop_intents");
      expect(exported.prepare("SELECT mode,revision,body FROM stop_intents WHERE group_id='gone'").get()).toEqual({ mode: "handoff", revision: 1, body: canonicalBytes(stop).toString("utf8") });
      expect(exported.prepare("SELECT run_id,state FROM handoff_requests WHERE id=?").get(requestId)).toEqual({ run_id: "run-gone", state: "settled-recoverable" });
    } finally { exported.close(); }
  });

  it.each(["added", "changed"] as const)("refuses the original preview when a dormant stop is %s at the same group revision", async change => {
    const w = await seeded();
    if (change === "changed") putStop(w, "gone", pause);
    const options = { olderThanDays: 30, now: NOW };
    const dry = await dryRunOrphansAt(w.stateDir, options);
    expect(dry.groups.map(g => g.groupId)).toEqual(["gone"]);
    putStop(w, "gone", change === "changed" ? { ...pause, acceptedAt } : pause);
    const next = await dryRunOrphansAt(w.stateDir, options);
    expect(next.groups.map(g => [g.groupId, g.revision])).toEqual([["gone", 1]]);
    expect(next.files.items).toEqual(dry.files.items);
    expect(next.artifacts.items).toEqual(dry.artifacts.items);
    await expect(applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: fn => fn(), pinned: new Set() }, options, dry.ifPlan!))
      .rejects.toMatchObject({ code: "orphan-plan-changed" });
    expect(existsSync(join(`${w.stateDir}.runs`, "run-gone", "f"))).toBe(true);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
  });

  // Review S1 -- mutation: drop holdForKeptArtifacts -> the rows go and the pinned artifact is named by nothing, forever -> red.
  it("holds a group whose own rows name an artifact the plan keeps (published since the panel started)", async () => {
    const w = await seeded();
    const id = artifact(w, "pinned bytes");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    const result = await applyWith(w, { pinned: new Set([id]) });
    expect(result.groups).toEqual([]);
    expect(result.skipped.find((s) => s.groupId === "gone")).toMatchObject({ reason: "artifact-kept:published-since-panel-start", detail: id });
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    expect(existsSync(join(w.stateDir, "artifacts", id))).toBe(true);
  });

  // Mutation: omit the automatic file admission hooks -> gc removes a run tree from the old, archived selection.
  it("automatic reclaim keeps the tree when its group is unarchived during file preparation", async () => {
    const w = await seeded();
    const id = artifact(w, "owned during automatic preparation");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    const tree = join(`${w.stateDir}.runs`, "run-gone", "f");
    let applying = false, unarchived = false;
    await applyWith(w, {
      gate: fn => { applying = true; return fn(); },
      repoResolver: () => {
        if (applying && !unarchived) {
          unarchived = true;
          w.store.db.prepare("UPDATE groups SET revision=2, body=json_remove(body, '$.archived') WHERE id='gone'").run();
        }
        return null;
      },
    });
    expect(unarchived).toBe(true);
    expect(existsSync(tree)).toBe(true);
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(true);
    expect(w.store.db.prepare("SELECT id FROM runs WHERE id='run-gone'").get()?.id).toBe("run-gone");
    expect(w.store.db.prepare("SELECT revision FROM groups WHERE id='gone'").get()?.revision).toBe(2);
  });

  // Mutation: only authorize the batch, never check again -> the workspace goes after the user has unarchived it.
  it("automatic reclaim stops later effects when its selection changes after the first file effect", async () => {
    const w = await seeded();
    const id = artifact(w, "owned after the first effect");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    const workspace = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "f"), "keep");
    let unarchived = false;
    const result = await applyWith(w, { gate: fn => {
      if (!unarchived && !existsSync(tree)) {
        unarchived = true;
        w.store.db.prepare("UPDATE groups SET revision=2, body=json_remove(body, '$.archived') WHERE id='gone'").run();
      }
      return fn();
    } });
    expect(unarchived).toBe(true);
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(join(workspace, "f"))).toBe(true);
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(true);
    expect(result.groups).toEqual([]);
    expect(w.store.db.prepare("SELECT revision FROM groups WHERE id='gone'").get()?.revision).toBe(2);
  });

  // Review S2 -- mutation: read the registry once before the steps -> the re-registered project's group is deleted -> red.
  it("re-reads the registry at every step: a project re-registered after the dry run keeps its group", async () => {
    const w = await seeded();
    let reads = 0;
    const registry = () => (reads++ === 0 ? w.registry : { ...w.registry, keys: new Set([...w.registry.keys, GONE]) });
    const result = await applyWith(w, { registry });
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    // The re-check before the file step already saw the registration, so even the run tree stays.
    expect(existsSync(join(`${w.stateDir}.runs`, "run-gone"))).toBe(true);
  });

  it.each(["new owned run", "late retained reference"])("keeps the remaining group after %s appears during the file stage", async change => {
    const w = await seeded();
    const options = { olderThanDays: 30, now: NOW };
    const dry = await dryRunOrphansAt(w.stateDir, options);
    expect(dry.groups.map(g => g.groupId)).toEqual(["gone"]);
    const removedRoot = join(`${w.stateDir}.runs`, "run-gone");
    const lateRoot = join(`${w.stateDir}.runs`, "run-late");
    let lateId: string | undefined;
    let injected = false;
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => {
      if (!injected && !existsSync(removedRoot)) {
        injected = true;
        if (change === "new owned run") {
          w.addRun("run-late", "gone");
          mkdirSync(lateRoot);
          writeFileSync(join(lateRoot, "f"), "late data");
        } else {
          lateId = artifact(w, JSON.stringify({ groupId: "gone" }));
          w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-live'").run(run({ artifacts: [lateId] }));
        }
      }
      return fn();
    } }, options, dry.ifPlan!);
    expect(injected).toBe(true);
    expect(result.files.items.map(item => item.runId)).toEqual(["run-gone"]);
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    expect(result.exportPath).toBeNull();
    if (change === "new owned run") {
      expect(w.store.db.prepare("SELECT id FROM runs WHERE id='run-late'").get()?.id).toBe("run-late");
      expect(existsSync(join(lateRoot, "f"))).toBe(true);
    } else expect(existsSync(join(w.stateDir, "artifacts", lateId!, "data"))).toBe(true);
  });

  it("keeps a group when an existing artifact starts being pinned without a database write", async () => {
    const w = await seeded();
    const id = artifact(w, JSON.stringify({ groupId: "gone" }));
    const options = { olderThanDays: 30, now: NOW };
    const dry = await dryRunOrphansAt(w.stateDir, options);
    expect(dry.groups.map(group => group.groupId)).toEqual(["gone"]);
    const first = join(`${w.stateDir}.runs`, "run-gone");
    const pinned = new Set<string>();
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned, gate: fn => {
      if (!existsSync(first)) pinned.add(id);
      return fn();
    } }, options, dry.ifPlan!);
    expect(pinned.has(id)).toBe(true);
    expect(result.files.items.map(item => item.runId)).toEqual(["run-gone"]);
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(true);
  });

  it("records why automatic reclaim stopped after one file effect when a pinned reader reappears", async () => {
    const w = await seeded();
    const reader = artifact(w, "missing pinned reader");
    const readerData = join(w.stateDir, "artifacts", reader, "data");
    unlinkSync(readerData);
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    const workspace = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "f"), "keep");
    const auto = readAutoState(w.store.db);
    auto.seen.gone = { firstSeenAt: OLD, passes: 3 };
    w.store.transaction(() => writeAutoState(w.store.db, auto));
    let injected = false;
    const result = await orphanAutoBatch({ store: w.store, registry: () => w.registry, pinned: () => new Set([reader]),
      stopped: () => false, now: () => NOW, serialize: fn => fn(), gate: fn => {
        if (!injected && !existsSync(tree)) {
          injected = true;
          writeFileSync(readerData, "now names run-gone", { mode: 0o600 });
        }
        return fn();
      } });
    expect(injected).toBe(true);
    expect(result?.groups).toEqual([]);
    expect(existsSync(workspace)).toBe(true);
    expect(groupsLeft(w)).toContain("gone");
    expect(readAutoState(w.store.db)).toMatchObject({ failure: { code: "artifact-scan-incomplete" }, lastPass: { deleted: 0, note: "artifact-scan-incomplete" } });
  });

  it.each(["initial artifact scan", "first file effect"] as const)("keeps run files when a pinned reader regains bytes during %s", async phase => {
    const w = await seeded();
    const root = join(w.stateDir, "artifacts");
    const reader = artifact(w, "missing pinned reader");
    const readerData = join(root, reader, "data");
    unlinkSync(readerData);
    const targetText = "artifact owned by the candidate group";
    const target = artifact(w, targetText);
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [target] }));
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    const runFile = join(`${w.stateDir}.runs`, "run-gone", "f");
    expect(preview.files.items.map(item => item.runId)).toEqual(["run-gone"]);
    expect(preview.artifacts.items.map(item => item.artifactId)).toEqual([target]);

    const original = await vi.importActual<typeof import("node:fs")>("node:fs");
    let injected = false;
    const restoreReader = () => {
      injected = true;
      writeFileSync(readerData, "now names run-gone", { mode: 0o600 });
    };
    const read = vi.mocked(readFileSync).mockImplementation((...args) => {
      const bytes = original.readFileSync(...args);
      if (phase === "initial artifact scan" && !injected && Buffer.isBuffer(bytes) && bytes.toString() === targetText) restoreReader();
      return bytes;
    });
    let gates = 0;
    const outcome = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set([reader]), gate: fn => {
      // Recheck the selection, authorize the file batch, then enter the first removal's gate.
      if (phase === "first file effect" && ++gates === 3) restoreReader();
      return fn();
    } }, options, preview.ifPlan!).catch((error: unknown) => error).finally(() => read.mockReset());

    expect(injected).toBe(true);
    expect(existsSync(runFile)).toBe(true);
    expect(existsSync(join(root, target, "data"))).toBe(true);
    expect(w.store.db.prepare("SELECT id FROM artifacts ORDER BY id").all().map(row => row.id)).toEqual([reader, target].sort());
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    if (phase === "initial artifact scan") expect(outcome).toMatchObject({ code: "orphan-plan-changed" });
    else expect(outcome).toMatchObject({ groups: [], files: { items: [] }, artifacts: { items: [] }, skipped: expect.arrayContaining([
      { groupId: "gone", repoId: GONE, reason: "artifact-scan-incomplete", detail: `${reader} (data-changed)` },
    ]) });
  });

  // The live reader gains an artifact edge after it was visited. Refreshing only group keys would miss the edge.
  it.each(["rewritten bytes", "restored missing bytes"] as const)("refuses final artifact removal on %s after observing a live reader", async change => {
    const w = await seeded();
    const root = join(w.stateDir, "artifacts");
    const live = artifact(w, "initial live reader");
    const liveData = join(root, live, "data");
    if (change === "restored missing bytes") unlinkSync(liveData);
    const targetText = "planned artifact payload";
    const target = artifact(w, targetText);
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-live'").run(run({ artifacts: [live] }));
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [target] }));
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    expect(preview.artifacts.items.map(item => item.artifactId)).toEqual([target]);
    const original = await vi.importActual<typeof import("node:fs")>("node:fs");
    const runTree = join(`${w.stateDir}.runs`, "run-gone");
    let injected = false;
    const read = vi.mocked(readFileSync).mockImplementation((...args) => {
      const bytes = original.readFileSync(...args);
      if (!injected && !existsSync(runTree) && Buffer.isBuffer(bytes) && bytes.toString() === targetText) {
        injected = true;
        writeFileSync(liveData, `now names ${target}`, { mode: 0o600 });
      }
      return bytes;
    });
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, gate: fn => fn(), pinned: new Set() }, options, preview.ifPlan!)
      .finally(() => read.mockReset());

    expect(injected).toBe(true);
    expect(existsSync(join(root, target, "data"))).toBe(true);
    expect(w.store.db.prepare("SELECT id FROM artifacts WHERE id=?").get(target)?.id).toBe(target);
    expect(result.artifacts.items).toEqual([]);
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    expect(result.skipped).toContainEqual({ groupId: "gone", repoId: GONE, reason: "artifact-scan-incomplete", detail: `${live} (data-changed)` });
  });

  it.each(["data-changed", "root-symlink", "directory-symlink"] as const)("keeps a retired reader and its target when the final scan reports %s", async reason => {
    const w = await seeded();
    const root = join(w.stateDir, "artifacts");
    const target = artifact(w, "target of retired reader");
    const readerText = `edge to ${target}`;
    const reader = artifact(w, readerText);
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [reader, target] }));
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    expect(preview.artifacts.items.map(item => item.artifactId).sort()).toEqual([reader, target].sort());
    const original = await vi.importActual<typeof import("node:fs")>("node:fs");
    const runTree = join(`${w.stateDir}.runs`, "run-gone");
    let injected = false;
    const read = vi.mocked(readFileSync).mockImplementation((...args) => {
      const bytes = original.readFileSync(...args);
      if (reason === "data-changed" && !injected && !existsSync(runTree) && Buffer.isBuffer(bytes) && bytes.toString() === readerText) {
        injected = true;
        writeFileSync(join(root, reader, "data"), `${readerText} updated`, { mode: 0o600 });
      }
      return bytes;
    });
    const readerDir = join(root, reader);
    const stat = vi.mocked(lstatSync).mockImplementation((...args) => {
      // Only the size/classification pass sees the link. The content pass and final metadata check see the real directory.
      if (reason !== "directory-symlink" || injected || existsSync(runTree) || args[0] !== readerDir || args[1]?.bigint) {
        return original.lstatSync(...args);
      }
      injected = true;
      const moved = join(w.stateDir, "moved-reader");
      renameSync(readerDir, moved);
      symlinkSync(moved, readerDir);
      try { return original.lstatSync(...args); }
      finally {
        unlinkSync(readerDir);
        renameSync(moved, readerDir);
      }
    });
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => {
      if (reason === "root-symlink" && !injected && !existsSync(runTree)) {
        injected = true;
        const moved = join(w.stateDir, "moved-artifacts");
        renameSync(root, moved);
        symlinkSync(moved, root);
      }
      return fn();
    } }, options, preview.ifPlan!).finally(() => { read.mockReset(); stat.mockReset(); });

    expect(injected).toBe(true);
    expect(existsSync(join(root, target, "data"))).toBe(true);
    expect(existsSync(join(root, reader, "data"))).toBe(true);
    expect(w.store.db.prepare("SELECT id FROM artifacts ORDER BY id").all().map(row => row.id)).toEqual([reader, target].sort());
    expect(result.artifacts.items).toEqual([]);
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    const detail = reason === "data-changed" ? `${reader} (${reason})` : expect.stringContaining(`(${reason})`);
    expect(result.skipped).toContainEqual({ groupId: "gone", repoId: GONE, reason: "artifact-scan-incomplete", detail });
  });

  it("does not remove a replacement run directory after an earlier approved removal", async () => {
    const w = await seeded();
    w.addGroup("second", group(GONE));
    w.addRun("run-second", "second");
    const first = join(`${w.stateDir}.runs`, "run-gone"), second = join(`${w.stateDir}.runs`, "run-second");
    mkdirSync(second);
    writeFileSync(join(second, "old"), "approved tree");
    const options = { olderThanDays: 30, now: NOW };
    const dry = await dryRunOrphansAt(w.stateDir, options);
    expect(dry.files.items.map(item => item.runId)).toEqual(["run-gone", "run-second"]);
    let replaced = false;
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => {
      if (!replaced && !existsSync(first)) {
        replaced = true;
        rmSync(second, { recursive: true });
        mkdirSync(second);
        writeFileSync(join(second, "new"), "not approved");
      }
      return fn();
    } }, options, dry.ifPlan!);
    expect(replaced).toBe(true);
    expect(result.files.items.map(item => item.runId)).toEqual(["run-gone"]);
    expect(result.groups).toEqual([]);
    expect(readFileSync(join(second, "new"), "utf8")).toBe("not approved");
  });

  it.each(["runs", "scratch"] as const)("keeps the group and artifacts if a %s leaf appears after file removal", async shape => {
    const w = await seeded();
    const id = artifact(w, "owned by a recreated tree");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    const newLeaf = shape === "runs" ? tree : join(`${w.stateDir}.workspaces`, "check-run-gone");
    let recreated = false;
    const result = await applyWith(w, { gate: fn => {
      if (!recreated && !existsSync(tree)) {
        recreated = true;
        mkdirSync(newLeaf, { recursive: true });
        writeFileSync(join(newLeaf, "f"), "new data");
      }
      return fn();
    } });
    expect(recreated).toBe(true);
    expect(readFileSync(join(newLeaf, "f"), "utf8")).toBe("new data");
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(true);
    expect(result.groups).toEqual([]);
    expect(groupsLeft(w)).toContain("gone");
  });

  it("keeps artifacts on a driver stop after file removal and before the artifact step", async () => {
    const w = await seeded();
    const id = artifact(w, "keep on stop");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    await expect(applyWith(w, { stopped: () => !existsSync(tree) })).rejects.toMatchObject({ code: "orphan-reclaim-stopped" });
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(join(w.stateDir, "artifacts", id, "data"))).toBe(true);
    expect(groupsLeft(w)).toContain("gone");
  });

  it("re-checks stop after removing an empty handle before submitting Git unregistration", async () => {
    const w = await seeded();
    const repo = join(w.root, "repo");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, stdio: "pipe" }).toString();
    mkdirSync(repo); git("init", "-q"); git("commit", "--allow-empty", "-qm", "init");
    const workspace = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(`${w.stateDir}.workspaces`);
    git("worktree", "add", "--no-checkout", "-q", workspace);
    let stopped = false;
    const result = applyWith(w, { repoResolver: () => repo, stopped: () => stopped ||= !existsSync(workspace) });
    await expect(result).rejects.toMatchObject({ code: "orphan-reclaim-stopped" });
    expect(git("worktree", "list", "--porcelain")).toContain(`worktree ${workspace}`);
    expect(existsSync(join(workspace, ".git"))).toBe(true);
    expect(groupsLeft(w)).toContain("gone");
  });

  it("keeps another orphan referenced by a retained artifact after the owner’s Git removal refuses", async () => {
    const w = await seeded();
    w.addGroup("second", group(GONE));
    const ownerArtifact = artifact(w, JSON.stringify({ groupId: "second" }));
    const secondArtifact = artifact(w, "owned by second");
    const later = join(`${w.stateDir}.workspaces`, "run-second");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [ownerArtifact] }));
    w.addRun("run-second", "second", run({ artifacts: [secondArtifact] }));
    const repo = join(w.root, "repo");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, stdio: "pipe" });
    mkdirSync(repo); git("init", "-q"); git("commit", "--allow-empty", "-qm", "init");
    const workspace = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(`${w.stateDir}.workspaces`);
    git("worktree", "add", "-q", workspace);
    writeFileSync(join(workspace, "untracked"), "keep");
    mkdirSync(later);
    writeFileSync(join(later, "still-owned"), "keep too");
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => fn(), repoResolver: () => repo },
      { olderThanDays: 30, now: NOW, trigger: "auto" }, [{ groupId: "gone", revision: 1 }, { groupId: "second", revision: 1 }]);
    expect(result.skipped.find(s => s.groupId === "gone")?.reason).toBe("file-held:worktree-dirty");
    expect(existsSync(join(w.stateDir, "artifacts", ownerArtifact, "data"))).toBe(true);
    expect(existsSync(join(w.stateDir, "artifacts", secondArtifact, "data"))).toBe(true);
    expect(existsSync(join(later, "still-owned"))).toBe(true);
    expect(groupsLeft(w)).toEqual(["gone", "live", "second"]);
  });

  it.each(["auto restore", "manual restore", "manual rewrite"] as const)("honors a late reference from an already pinned artifact after %s", async change => {
    const w = await seeded();
    const rewritten = change === "manual rewrite";
    const automatic = change === "auto restore";
    const bytes = JSON.stringify({ groupId: "gone" });
    const id = artifact(w, rewritten ? JSON.stringify({ groupId: "lost" }) : bytes);
    const artifactPath = join(w.stateDir, "artifacts", id, "data");
    if (!rewritten) rmSync(artifactPath);
    const options = { olderThanDays: 30, now: NOW };
    const preview = await dryRunOrphansAt(w.stateDir, options);
    expect(preview.groups.map(group => group.groupId)).toEqual(["gone"]);
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    let published = false;
    const gate = <T>(fn: () => T): T => {
      if (!published && !existsSync(tree)) {
        published = true;
        writeFileSync(artifactPath, bytes, { mode: 0o600 });
      }
      return fn();
    };
    const approval = automatic ? [{ groupId: "gone", revision: 1 }] : preview.ifPlan!;
    const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set([id]), gate },
      { ...options, trigger: automatic ? "auto" : "explicit" }, approval);
    expect(published).toBe(true);
    expect(result.files.items.map(item => item.runId)).toEqual(["run-gone"]);
    expect(result.groups).toEqual([]);
    expect(result.skipped.find(skip => skip.groupId === "gone")?.reason).toBe("named-by-artifact");
    expect(readFileSync(artifactPath, "utf8")).toBe(bytes);
    expect(groupsLeft(w)).toContain("gone");
  });

  it("does not spend the sole run-age evidence in the automatic file stage", async () => {
    const w = await seeded();
    const id = artifact(w, "still needs its history");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ endedAt: undefined, highWater: 1, artifacts: [id] }));
    const tree = join(`${w.stateDir}.runs`, "run-gone");
    utimesSync(tree, new Date(OLD), new Date(OLD));
    const state = readAutoState(w.store.db);
    state.seen.gone = { firstSeenAt: OLD, passes: 30 };
    w.store.transaction(() => writeAutoState(w.store.db, state));
    recordRegistry(w.store, w.projectsFile);
    const preview = await dryRunOrphansAt(w.stateDir, { olderThanDays: 30, now: NOW });
    expect(preview.groups.map(group => group.groupId)).toContain("gone");
    expect(preview.auto?.outlook.find(group => group.groupId === "gone")).toEqual({ groupId: "gone", held: `artifact-kept:run-age-unknown: ${id}` });
    const deps = { store: w.store, registry: () => w.registry, pinned: new Set<string>(), gate: <T>(fn: () => T) => fn() };
    for (let pass = 0; pass < 2; pass++) {
      const result = await applyOrphanReclaim(deps, { olderThanDays: 30, now: NOW + pass * DAY, trigger: "auto" }, [{ groupId: "gone", revision: 1 }]);
      expect(result.groups).toEqual([]);
      expect(result.skipped.find(skip => skip.groupId === "gone")?.reason).toBe("artifact-kept:run-age-unknown");
      expect(existsSync(tree)).toBe(true);
    }
  });

  it("does not count an unreadable subtree as a complete automatic file inventory", async () => {
    const w = await seeded();
    const root = join(`${w.stateDir}.runs`, "run-gone");
    const hidden = join(root, "not-readable");
    mkdirSync(hidden);
    writeFileSync(join(hidden, "data"), "keep");
    chmodSync(hidden, 0o000);
    try {
      const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => fn() },
        { olderThanDays: 30, now: NOW, trigger: "auto" }, [{ groupId: "gone", revision: 1 }]);
      expect(result.files.items).toEqual([]);
      expect(result.skipped.some(skip => skip.reason === "auto-unit-too-large" && skip.detail === "file inventory incomplete")).toBe(true);
      expect(groupsLeft(w)).toContain("gone");
    } finally { if (existsSync(hidden)) chmodSync(hidden, 0o700); }
  });

  it("keeps a referenced artifact and both group rows when its reader fails to be removed", async () => {
    const w = await seeded();
    w.addGroup("second", group(GONE));
    const reader = artifact(w, "second fixture-artifact-target");
    const target = "fixture-artifact-target";
    insert(w.store.db, "artifacts", { id: target, hash: sha("target"), body: "{}" });
    const targetDir = join(w.stateDir, "artifacts", target);
    mkdirSync(targetDir);
    writeFileSync(join(targetDir, "data"), "target");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [reader] }));
    w.addRun("run-second", "second", run({ artifacts: [target] }));
    const readerDir = join(w.stateDir, "artifacts", reader);
    chmodSync(readerDir, 0o500);
    try {
      const result = await applyOrphanReclaim({ store: w.store, registry: () => w.registry, pinned: new Set(), gate: fn => fn() },
        { olderThanDays: 30, now: NOW, trigger: "auto" }, [{ groupId: "gone", revision: 1 }, { groupId: "second", revision: 1 }]);
      expect(result.groups).toEqual([]);
      expect(result.skipped.some(skip => skip.reason === "artifact-kept:remove-failed")).toBe(true);
      expect(readFileSync(join(targetDir, "data"), "utf8")).toBe("target");
      expect(groupsLeft(w)).toEqual(["gone", "live", "second"]);
    } finally { chmodSync(readerDir, 0o700); }
  });

  it("reports a partial artifact stage if a child fails after its sole reader was removed", async () => {
    const w = await seeded();
    const child = "fixture-orphan-child";
    const parent = artifact(w, child);
    const dataDir = join(w.stateDir, "artifacts", child);
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, "data"), "cannot remove yet");
    insert(w.store.db, "artifacts", { id: child, hash: sha("cannot remove yet"), body: "{}" });
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [parent] }));
    const deps = { store: w.store, registry: () => w.registry, pinned: new Set<string>(), gate: <T>(fn: () => T) => fn() };
    const scope = [{ groupId: "gone", revision: 1 }];
    chmodSync(dataDir, 0o500);
    try {
      const partial = await applyOrphanReclaim(deps, { olderThanDays: 30, now: NOW, trigger: "auto" }, scope);
      expect(partial.artifacts.items.map(item => item.artifactId)).toEqual([parent]);
      expect(partial.groups).toEqual([]);
      expect(partial.skipped.find(skip => skip.groupId === "gone")?.reason).toBe("artifact-stage-partial");
    } finally { chmodSync(dataDir, 0o700); }
    const later = await applyOrphanReclaim(deps, { olderThanDays: 30, now: NOW + DAY, trigger: "auto" }, scope);
    expect(later.groups.map(group => group.groupId)).toEqual(["gone"]);
    // The bytes are no longer attributable to a selected holder. Do not guess the missing provenance.
    expect(readFileSync(join(dataDir, "data"), "utf8")).toBe("cannot remove yet");
  });

  // Review S3 -- mutation: run the artifact step before the file step -> the held group's artifact is gone with its rows kept -> red.
  it("a group whose workspace stays keeps its artifacts too", async () => {
    const w = await seeded();
    const id = artifact(w, "own bytes");
    w.store.db.prepare("UPDATE runs SET body=? WHERE id='run-gone'").run(run({ highWater: 1, artifacts: [id] }));
    // A real worktree, dirty: the plan names it (registered), and only `git worktree remove` refuses it, at the file step.
    const repo = join(w.root, "repo");
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, stdio: "pipe" });
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q"); writeFileSync(join(repo, "f"), "x"); git(repo, "add", "f"); git(repo, "commit", "-qm", "init");
    const ws = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(`${w.stateDir}.workspaces`, { recursive: true });
    git(repo, "worktree", "add", "-q", ws);
    writeFileSync(join(ws, "dirty.txt"), "uncommitted");
    const result = await applyWith(w, { repoResolver: () => repo });
    expect(result.skipped.find((s) => s.groupId === "gone")!.reason).toBe("file-held:worktree-dirty");
    expect(result.groups).toEqual([]);
    expect(existsSync(join(w.stateDir, "artifacts", id))).toBe(true);
    expect(groupsLeft(w)).toContain("gone");
  });

  // Review N6 -- an export that cannot be created deletes nothing; a crash after the file step is completed by a second apply.
  it("an export failure deletes nothing, and a file step without its row step is completed later", async () => {
    const w = await seeded();
    writeFileSync(join(w.stateDir, "orphan-reclaim"), "not a directory");
    await expect(applyWith(w, {})).rejects.toThrow();
    expect(groupsLeft(w)).toEqual(["gone", "live"]);
    rmSync(join(w.stateDir, "orphan-reclaim"));
    // The run tree is already gone (as after a crash between the steps); the next apply completes the group.
    expect(existsSync(join(`${w.stateDir}.runs`, "run-gone"))).toBe(false);
    const result = await applyWith(w, {});
    expect(result.groups.map((g) => g.groupId)).toEqual(["gone"]);
    expect(groupsLeft(w)).toEqual(["live"]);
  });

  // Review N6 / ledger #664 -- a workspace whose repository was under a cleared temp directory is reclaimed.
  it("reclaims a #664-shaped group: its repository and the worktree's gitdir are gone", async () => {
    const w = await seeded();
    const ws = join(`${w.stateDir}.workspaces`, "run-gone");
    mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, ".git"), `gitdir: ${join(w.root, "cleared-tmp", "repo", ".git", "worktrees", "run-gone")}\n`);
    const result = await applyWith(w, { repoResolver: () => join(w.root, "cleared-tmp", "repo") });
    expect(result.groups.map((g) => g.groupId)).toEqual(["gone"]);
    expect(existsSync(ws)).toBe(false);
    expect(result.files.items.map((item) => item.kind).sort()).toEqual(["runs", "workspaces"]);
  });

  it("refuses a dry run with no recorded registry (R3.1: `--repo`-only stores are never reclaimable)", async () => {
    const w = await world();
    await expect(dryRunOrphansAt(w.stateDir, { olderThanDays: 30, now: NOW })).rejects.toMatchObject({ code: "registry-source-unknown" });
  });
});

describe("#670 R3.4: an absent repository", () => {
  // Mutation: treat any ENOENT repository as absent -> the gitdir-present case is absent -> red.
  it("is absent only when the repository and the worktree's gitdir are gone, on the state directory's device", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-absent-")));
    roots.push(root);
    const ws = join(root, "ws"); mkdirSync(ws);
    writeFileSync(join(ws, ".git"), `gitdir: ${join(root, "tmp-repo", ".git", "worktrees", "w")}\n`);
    expect(repositoryAbsent(join(root, "tmp-repo"), ws, root)).toBe(true);
    mkdirSync(join(root, "kept-gitdir"), { recursive: true });
    writeFileSync(join(ws, ".git"), `gitdir: ${join(root, "kept-gitdir")}\n`);
    expect(repositoryAbsent(join(root, "tmp-repo"), ws, root)).toBe(false);
    // git's worktree.useRelativePaths writes the path relative to the workspace. mutation: read it as it is -> true, red.
    mkdirSync(join(root, "elsewhere", "worktrees", "w"), { recursive: true });
    writeFileSync(join(ws, ".git"), `gitdir: ${relative(ws, join(root, "elsewhere", "worktrees", "w"))}\n`);
    expect(repositoryAbsent(join(root, "tmp-repo"), ws, root)).toBe(false);
    mkdirSync(join(root, "tmp-repo"));
    expect(repositoryAbsent(join(root, "tmp-repo"), ws, root)).toBe(false);
  });

  // Review B1 -- mutations: drop the mount-parent check / drop the mount-point device check -> the volume reads absent -> red.
  it("an unplugged volume is never absent: a /Volumes ancestor, or an ancestor that is a mount point", () => {
    const io = (existing: string[], devs: Record<string, number>) => ({
      missing: (path: string) => !existing.includes(path), readGit: () => "", dev: (path: string) => devs[path] ?? 1,
    });
    const devs = { "/": 1, "/Volumes": 1, "/state": 1, "/data": 2 };
    expect(repositoryAbsent("/Volumes/Gone/repo", "/ws", "/state", io(["/", "/Volumes", "/state"], devs))).toBe(false);
    expect(repositoryAbsent("/media/user/Gone/repo", "/ws", "/state", io(["/", "/media", "/media/user", "/state"], devs))).toBe(false);
    // An ancestor on another device than its parent is a mount point: never evidence, even on the state's own device.
    expect(repositoryAbsent("/data/gone/repo", "/ws", "/data/state", io(["/", "/data", "/data/state"], { ...devs, "/data/state": 2 }))).toBe(false);
    // The same shape on the state directory's own device, not a mount point: absent.
    expect(repositoryAbsent("/home/gone/repo", "/ws", "/state", io(["/", "/home", "/state"], devs))).toBe(true);
  });
});

describe("what the automatic pass will do with what it has seen (spec 2026-12-26 R6)", () => {
  it("dates a group the plan would delete from the later of its clocks, and names what holds the rest", async () => {
    const w = await world();
    const seen = Object.fromEntries(["single", "quiet", "failed", "kept", "back"].map((id) => [id, { firstSeenAt: NOW }]));
    w.addGroup("single", group(GONE)); w.addRun("run-s", "single", run({ state: "settled-restartable", drive: { cleanedUp: false } }));
    w.addGroup("quiet", group(GONE, { archived: { at: NOW + DAY, actor: "human" } }));
    w.addGroup("failed", group(GONE)); w.addRun("run-f", "failed", run({ state: "settled-failed", drive: { cleanedUp: false } }));
    w.addGroup("kept", group(GONE)); w.addGroup("back", group(LIVE)); w.addGroup("unseen", group(GONE));
    const outlook = orphanOutlook(w.store.db, seen, 30, w.registry.keys, new Set(["kept"]));
    // mutations: date from `seen` alone -> quiet a day early and failed gets a date; drop the holds -> kept gets one. Red.
    expect(outlook).toEqual([
      { groupId: "single", notBefore: NOW + 30 * DAY }, { groupId: "quiet", notBefore: NOW + 31 * DAY },
      { groupId: "failed", held: "live-run: cleanup-pending (run-f)" }, { groupId: "kept", held: "held" },
    ]);
    expect(orphanOutlook(w.store.db, seen, "off", w.registry.keys, new Set())).toEqual([]);
  });
});
