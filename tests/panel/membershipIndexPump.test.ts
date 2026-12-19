import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdmissionGate } from "../../src/control/admissionGate.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import { terminalCountObjects } from "../../src/control/terminalCountsSchema.js";
import { applySetOrchestrationSettings } from "../../src/control/orchestrationCommands.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { membershipIndexSetting } from "../../src/panel/controlAssembly.js";
import { membershipStep, resetMembershipFailureLog } from "../../src/panel/orchestrationPump.js";
import { readMembershipHealth, readMembershipReadHealth } from "../../src/panel/panelHealth.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness } from "./fixtures/controlPanel.js";

/**
 * #644 / #646 (spec 2026-12-05-open-membership-cursor-safety-design.md): the membership index must have a production
 * writer and a production reader, and BOTH must be off when a person turned the setting off. #644 A0' (master spec §9.9):
 * a store that never set it is ON; an unreadable settings row stays OFF.
 *
 * The traps this file is written against, each measured while writing it:
 *  · An `indexed === null` fallback returns the SAME ANSWER as the index would on a small store, so "the two reads
 *    agree" is green while the index is never used (review finding 6). Every index claim below is therefore witnessed
 *    by the SELECT itself (`indexUsed`), not by equality of answers.
 *  · `applySetOrchestrationSettings` accepted `membershipIndex` in its payload schema while dropping it on the floor;
 *    the setting criteria read the STORED row, not the accepted payload.
 *  · `readOpenGroupSummary`'s verified mode always resets, so "no stale empty increment" alone proves nothing.
 */
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) { try { store.close(); } catch { /* already closed */ } }
  return Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))).then(() => { resetMembershipFailureLog(); vi.restoreAllMocks(); });
});

async function tempStore(): Promise<ControlStore> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-membership-pump-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  stores.push(store);
  return store;
}

/** Seeds groups through the same fixture the open-route criteria use, on an arbitrary store. */
const harness = createHarness();
const { seedZeroQuestion } = createOverviewFixtures(harness);

function indexedSelectSeen(store: ControlStore): () => boolean {
  const prepare = vi.spyOn(store.db, "prepare");
  return () => prepare.mock.calls.some(([sql]) => /FROM\s+(?:main\.)?derived_group_membership\s+(?:AS\s+)?m\b/i.test(sql));
}

function installOrThrow(store: ControlStore): void {
  for (const object of groupMembershipObjects) store.db.exec(object.sql);
  store.db.exec("INSERT INTO derived_group_membership_state VALUES (1,1,NULL,0)");
}

/**
 * Drains the index to ready, BOUNDED: a mutation that stops the pump from advancing must fail this file by name, not hang
 * it. (A first draft used `while (… !== "ready")` and a mutation that dropped the stored setting turned it into an
 * infinite loop -- the criterion was green-but-hanging, which is worse than red.)
 */
function drain(store: ControlStore): void {
  const seen: string[] = [];
  for (let i = 0; i < 64; i++) { const kind = membershipStep(store, membershipIndexSetting(store)).kind; seen.push(kind); if (kind === "ready") return; }
  throw new Error(`membership index never reached ready: ${seen.slice(-4).join(", ")}`);
}

function enable(store: ControlStore): void {
  applySetOrchestrationSettings({ store }, {
    schema: "orca-raw-command-v1", commandId: "enable-membership", actorId: "human", expectedRevision: 0,
    verb: "set-orchestration-settings", target: { kind: "orchestration" },
    payload: { maxRunningGroups: 3, membershipIndex: true },
  } as never);
}

describe("the membership setting is stored, read per pass, and on by default", () => {
  it("stores membershipIndex rather than accepting and dropping it, and a no-op set is refused", async () => {
    const store = await tempStore();
    // #644 A0': never set is on -- and no row is written to make it so (a restored older store keeps its own bytes).
    expect(membershipIndexSetting(store)).toBe(true);
    expect(store.db.prepare("SELECT body FROM orchestration_settings WHERE singleton=1").get()).toBeUndefined();
    enable(store);
    expect(membershipIndexSetting(store)).toBe(true);
    expect(JSON.parse(String(store.db.prepare("SELECT body FROM orchestration_settings WHERE singleton=1").get()!.body))).toMatchObject({ membershipIndex: true });
    // The same payload again is the ledger's no-op, not a second revision: the field participates in the comparison, so
    // a missing term there would make this set a second revision instead of a refusal. Flipping it back off and on again
    // must be a real move, so the comparison is not vacuously true either (Rule 9's positive twin).
    const revision = (): number => Number(store.db.prepare("SELECT revision FROM orchestration_settings WHERE singleton=1").get()!.revision);
    const before = revision();
    // A refused set is BOOKED as a 4xx outcome (commandLedger's savepoint), not thrown: read the answer, not the throw.
    const again = applySetOrchestrationSettings({ store }, {
      schema: "orca-raw-command-v1", commandId: "enable-again", actorId: "human", expectedRevision: before,
      verb: "set-orchestration-settings", target: { kind: "orchestration" },
      payload: { maxRunningGroups: 3, membershipIndex: true },
    } as never) as unknown as { error?: { code?: string } };
    expect(again.error?.code).toBe("no-op-command");
    expect(revision()).toBe(before);
    applySetOrchestrationSettings({ store }, {
      schema: "orca-raw-command-v1", commandId: "disable", actorId: "human", expectedRevision: before,
      verb: "set-orchestration-settings", target: { kind: "orchestration" },
      payload: { maxRunningGroups: 3, membershipIndex: false },
    } as never);
    expect(membershipIndexSetting(store)).toBe(false);
    expect(revision()).toBeGreaterThan(before);
  });

  it("an unreadable settings row answers false rather than guessing on", async () => {
    const store = await tempStore();
    store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?)").run('{"maxRunningGroups":3,"membershipIndex":"yes"}');
    const lines: string[] = [];
    expect(membershipIndexSetting(store, (line) => lines.push(line))).toBe(false);
    expect(lines.join("")).toMatch(/membership index setting unreadable/);
  });
});

describe("the pump turn installs and advances only when the setting is on", () => {
  it("off: one pass installs nothing, and no derived object exists afterwards", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    for (let i = 0; i < 3; i++) expect(membershipStep(store, false)).toEqual({ kind: "skipped" });
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'derived_group_membership%'").all();
    expect(tables).toEqual([]);
  });

  it("on: the first turn installs (pending) and later turns reach ready, and the reader then uses the index", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    seedZeroQuestion({ store }, "g-terminal");
    store.db.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"tester"}')) WHERE id='g-terminal'`);
    const turns: string[] = [];
    for (let i = 0; i < 20 && turns.at(-1) !== "ready"; i++) turns.push(membershipStep(store, true).kind);
    expect(turns[0]).toBe("pending");
    expect(turns.at(-1)).toBe("ready");
    const seen = indexedSelectSeen(store);
    const scoped = readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(seen()).toBe(true);
    expect(scoped.groupIds).toEqual(["g-open"]);
  });

  it("a closed store mid-pass is written once and never rejects the pump's pass", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    store.close();
    const lines: string[] = [];
    const first = membershipStep(store, true, (line) => lines.push(line));
    expect(first.kind).toBe("refused");
    pool(store, lines);
    expect(lines).toHaveLength(1);
  });
});

/** A second and third turn over the same (closed) store must not repeat the line. */
function pool(store: ControlStore, lines: string[]): void {
  membershipStep(store, true, (line) => lines.push(line));
  membershipStep(store, true, (line) => lines.push(line));
}

describe("the read route falls back to the legacy scan whenever the index cannot be trusted", () => {
  // #644 §9.5 A0 (ruling 2026-12-08 third round, 「这次批准改写所有必要的判据」): a dirty key no longer sends the whole read
  // to the legacy scan. The trigger deleted its fact when it marked it dirty, so the reader answers from the index and
  // classifies only the dirty key live -- the same answer, without walking every group on each write burst.
  it("a raw UPDATE the triggers recorded as dirty is classified live while the rest comes from the index", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    seedZeroQuestion({ store }, "g-late");
    installOrThrow(store);
    for (let i = 0; i < 20 && advanceGroupMembership(store).kind !== "ready";) { /* drain */ }
    store.db.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"t"}')) WHERE id='g-late'`);
    // The index's own trigger recorded the key as dirty: its stale 'open' fact must not count, its live verdict does.
    const seen = indexedSelectSeen(store);
    const before = readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(seen()).toBe(true);
    expect(before.groupIds).toEqual(["g-open"]);
    expect(readMembershipHealth(store)).toMatchObject({ state: "pending", dirty: 1 });
    for (let i = 0; i < 20 && advanceGroupMembership(store).kind !== "ready";) { /* repair */ }
    expect(readMembershipHealth(store)).toMatchObject({ state: "ready", dirty: 0 });
    const after = readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(after.groupIds).toEqual(["g-open"]);
    expect(seen()).toBe(true);
  });

  it("a partial or drifted projection reads as unreadable in health and never uses the index", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    installOrThrow(store);
    for (let i = 0; i < 20 && advanceGroupMembership(store).kind !== "ready";) { /* drain */ }
    store.db.exec("DROP TRIGGER derived_group_membership_insert");
    expect(readMembershipHealth(store)).toMatchObject({ state: "unreadable", reason: "membership-exit-schema" });
    const seen = indexedSelectSeen(store);
    readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(seen()).toBe(false);
  });

  it("health omits the field entirely on a store that never installed the projection", async () => {
    const store = await tempStore();
    expect(readMembershipHealth(store)).toBeNull();
  });
});

describe("the rollback is stop -> membership-exit -> setting off -> restart, and the exit alone is not enough", () => {
  it("with the setting still on, the next turn reinstalls; with it off, nothing is installed", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    enable(store);
    drain(store);
    // The qualified offline exit refuses while a writer holds the store; this criterion plays the writer's part by
    // dropping the derived objects through the same registered DDL, then shows the pump's own answer to each setting.
    for (const object of [...groupMembershipObjects].reverse()) store.db.exec(`DROP ${object.kind} main.${object.name}`);
    expect(membershipStep(store, membershipIndexSetting(store)).kind).toBe("pending");
    for (const object of [...groupMembershipObjects].reverse()) store.db.exec(`DROP ${object.kind} main.${object.name}`);
    // Tester #671: off, the terminal-count rows the drained index left are removed too; nothing derived remains.
    expect(membershipStep(store, false)).toEqual({ kind: "removed", objects: terminalCountObjects.map(o => o.name) });
    expect(store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'derived_group_%'").all()).toEqual([]);
  });
});

const derivedNames = () => [...terminalCountObjects, ...groupMembershipObjects].map(o => o.name);
const derivedObjects = (store: ControlStore) => store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'derived_group_%' ORDER BY name").all().map(row => String(row.name));

describe("tester #671: an index that is off does not exist, and on again rebuilds it from nothing", () => {
  // Mutation M671.1 (the off turn returns `skipped` without removing) -> the objects stay and the raw UPDATE writes a
  // dirty row: red. Mutation M671.2 (removeGroupMembership leaves the terminal-count rows) -> derived_group_terminal*
  // remain: red.
  it("off: the next turn removes the installed index and its terminal-count rows once, and writes record nothing", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    drain(store);
    expect(derivedObjects(store)).toEqual([...derivedNames()].sort());
    expect(membershipStep(store, false)).toEqual({ kind: "removed", objects: derivedNames() });
    expect(derivedObjects(store)).toEqual([]);
    store.db.exec("UPDATE groups SET body=body WHERE id='g-open'");
    expect(derivedObjects(store)).toEqual([]);
    expect(membershipStep(store, false)).toEqual({ kind: "skipped" });
  });

  // Mutation M671.3 (readMode answers `indexed` whenever the setting is on) -> the first reading after re-enabling says
  // indexed while the projection is incomplete: red.
  it("on again: the index is rebuilt by install and backfill, and health says legacy until it is complete", async () => {
    const store = await tempStore();
    seedZeroQuestion({ store }, "g-open");
    seedZeroQuestion({ store }, "g-terminal");
    store.db.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"tester"}')) WHERE id='g-terminal'`);
    drain(store);
    expect(readMembershipReadHealth(store, "verified-membership-snapshot").readMode).toBe("indexed");
    expect(membershipStep(store, false).kind).toBe("removed");
    expect(readMembershipReadHealth(store, "verified-membership-snapshot").readMode).toBe("legacy");
    expect(membershipStep(store, true)).toEqual({ kind: "pending", visited: 0 });
    expect(readMembershipHealth(store)).toMatchObject({ state: "pending" });
    expect(readMembershipReadHealth(store, "verified-membership-snapshot").readMode).toBe("legacy");
    const seen = indexedSelectSeen(store);
    const during = readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(seen()).toBe(false);
    expect(during.groupIds).toEqual(["g-open"]);
    drain(store);
    expect(derivedObjects(store)).toEqual([...derivedNames()].sort());
    expect(readMembershipReadHealth(store, "verified-membership-snapshot").readMode).toBe("indexed");
    const after = readOnlySnapshot(store, () => readOpenGroupSummary(store, "epoch", null, new Map(), "verified-membership-snapshot"));
    expect(seen()).toBe(true);
    expect(after.groupIds).toEqual(["g-open"]);
    expect(store.db.prepare("SELECT id, kind FROM derived_group_terminal").all()).toEqual([{ id: "g-terminal", kind: "archived" }]);
  });
});
