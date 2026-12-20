import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { expect, it } from "vitest";
import { withReadScope } from "../../src/control/readScope.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { criteriaReviewsOf, escalationsOf } from "../../src/control/systemDebug.js";
import { currentWorkFacts } from "../../src/control/workHealth.js";
import { DEBUG_PARENT_KEY } from "../../src/control/systemDebugMark.js";
import { readControlRecovery, readControlSummary } from "../../src/panel/controlViews.js";
import { bindControlSocket, buildControlSocketApp, controlSocketPath } from "../../src/panel/controlSocket.js";
import { overSocket } from "./fixtures/socketPanel.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { webFixture } from "../control/fixtures/web.js";

type Kind = "ladder" | "criteria-review";
function mark(kind: Kind, groupId: string, taskId: string | null = "a", settled: { state: string; at: number; detail: string | null } | null = null) {
  return JSON.stringify({ source: { kind, groupId, taskId, runId: null }, stackOn: null, inputHash: "0".repeat(64), settled });
}

// Ruling (bf2df192, 2026-12-14): old stores retain the original one-inventory-per-snapshot bound.
it.each(["ladder", "criteria-review"] as const)("reads the unindexed %s inventory once per real summary snapshot", async (kind) => {
  const h = await webFixture();
  try {
    h.importDeferred("other");
    h.store.db.exec("DROP INDEX IF EXISTS groups_debug_parent");
    const c = installControlReadCounters(h.store);
    try {
      for (let request = 0; request < 2; request++) {
        c.reset();
        const answer = readOnlySnapshot(h.store, () => readControlSummary(h.store, "test", null));
        expect(answer.groups.map(group => group.groupId)).toEqual(["g", "other"]);
        expect(c.snapshot().executions.filter(e => e.method === "all" && e.sql.includes(`id GLOB 'sysdebug-${kind}-*'`))).toHaveLength(1);
      }
    } finally { c.restore(); }
  } finally { await h.dispose(); }
});

it("open-groups reads the selected debug row without decoding unrelated history", async () => {
  const h = await webFixture();
  try {
    const put = h.store.db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?, 1, 1, ?)");
    const archived = '{"at":100,"actor":"human"}';
    h.store.transaction(() => {
      for (let i = 0; i < 80; i++) put.run(`sysdebug-ladder-unrelated-${i}`, `{"archived":${archived},"systemDebug":${mark("ladder", `parent-${i}`)}}`);
      put.run("sysdebug-ladder-selected", `{"archived":${archived},"systemDebug":${mark("ladder", "g")}}`);
    });
    for (let i = 0; i < 32; i++) if (advanceGroupMembership(h.store).kind === "ready") break;
    expect(h.store.db.prepare("SELECT complete FROM derived_group_membership_state").get()?.complete).toBe(1);
    const app = buildControlSocketApp({ store: h.store, epoch: "test", openMembershipRead: "verified-membership-snapshot",
      config: { async readView() { throw new Error("unexpected config read"); } } });
    const socket = await bindControlSocket(app, controlSocketPath(h.store.stateDir));
    if (!("close" in socket)) throw new Error(JSON.stringify(socket));
    const counters = installControlReadCounters(h.store);
    try {
      const answer = await overSocket(socket.path, "GET", "/api/control/open-groups");
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text).groups).toEqual([expect.objectContaining({ groupId: "g", escalation: [
        { debugGroupId: "sysdebug-ladder-selected", taskId: "a", state: "debugging", reason: null }
      ] })]);
      const decoded = [...counters.snapshot().groupParses].filter(([key]) => key.startsWith("groups:sysdebug-"));
      expect(decoded.map(([key]) => key)).toEqual(["groups:sysdebug-ladder-selected"]);
      expect(decoded[0]![1]).toBeLessThanOrEqual(2);
    } finally { counters.restore(); await socket.close(); }
  } finally { await h.dispose(); }
});

it("conserves JS parent attribution and order for rows outside SQLite's certified JSON shape", async () => {
  const h = await webFixture();
  try {
    const db = h.store.db;
    const put = db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?, 1, 1, ?)");
    const selected = mark("ladder", "g");
    const other = mark("ladder", "different");
    const canonical = `{"systemDebug":${selected}}`;
    const escapedParent = `"${String.fromCharCode(92)}u0067roupId"`;
    const cases = [
      ["ordinary", canonical],
      ["duplicate-mark", `{"systemDebug":${other},"systemDebug":${selected}}`],
      ["duplicate-source", `{"systemDebug":${selected.replace('"source":', '"source":{"groupId":"different"},"source":')}}`],
      ["duplicate-parent", `{"systemDebug":${selected.replace('"groupId":', '"groupId":"different","groupId":')}}`],
      ["escaped-key", canonical.replace('"groupId"', escapedParent)],
      ["escaped-duplicate", canonical.replace('"groupId":', `"groupId":"different",${escapedParent}:`)],
      ["over-depth", `{"deep":${"[".repeat(1100)}null${"]".repeat(1100)},"systemDebug":${selected}}`],
      ["trailing-nul", `${canonical}\0invalid`],
      ["canonical", canonical],
    ];
    for (const [id, body] of cases) put.run(`sysdebug-ladder-${id}`, body);
    put.run("ordinary-other", canonical);
    const keyFor = db.prepare(`SELECT ${DEBUG_PARENT_KEY} AS parent FROM groups WHERE id=?`);
    expect(keyFor.get("sysdebug-ladder-canonical")?.parent).toBe("g");
    for (const [id] of cases.slice(1, -1)) expect(keyFor.get(`sysdebug-ladder-${id}`)?.parent, id).toBeNull();
    const read = () => readOnlySnapshot(h.store, () => escalationsOf(h.store, "g").map(row => row.debugGroupId));
    // The Node SQLite binding presents TEXT up to its first NUL on the deployed runtimes. Preserve the old reader's
    // answer on each runtime; SQLite may extract a parent but the same JS reader must still be the authority.
    const text = db.prepare("SELECT body FROM groups WHERE id='sysdebug-ladder-trailing-nul'").get()!.body;
    const legacyIncludesNul = text === canonical;
    const expected = ["ordinary", "duplicate-mark", "duplicate-source", "duplicate-parent", "escaped-key", "escaped-duplicate", "over-depth",
      ...(legacyIncludesNul ? ["trailing-nul"] : []), "canonical"].map(id => `sysdebug-ladder-${id}`);
    expect(read()).toEqual(expected);
    expect(escalationsOf(h.store, "different")).toEqual([]);
    db.exec("DROP INDEX IF EXISTS groups_debug_parent");
    const readOnly = new DatabaseSync(join(h.store.stateDir, "control.sqlite"), { readOnly: true });
    try {
      const legacyStore = { ...h.store, db: readOnly };
      expect(readOnlySnapshot(legacyStore, () => escalationsOf(legacyStore, "g").map(row => row.debugGroupId))).toEqual(expected);
    } finally { readOnly.close(); }
  } finally { await h.dispose(); }
});

it("keeps debug rowid order, duplicate task rows, and the mark's parent in a summary snapshot", async () => {
  const h = await webFixture();
  try {
    h.importDeferred("other");
    const insert = h.store.db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?, 1, 1, ?)");
    for (const kind of ["ladder", "criteria-review"] as const) {
      const prefix = `sysdebug-${kind}-`;
      insert.run(prefix + "z", `{"systemDebug":${mark(kind, "g")}}`);
      insert.run(prefix + "a", `{"systemDebug":${mark(kind, "g", "a", { state: "archived", at: 2, detail: "by-person" })}}`);
      insert.run(prefix + "other", `{"systemDebug":${mark(kind, "other")}}`);
      insert.run(prefix + "no-task", `{"systemDebug":${mark(kind, "g", null)}}`);
      insert.run(prefix + "wrong-kind", `{"systemDebug":${mark(kind === "ladder" ? "criteria-review" : "ladder", "g")}}`);
      insert.run(prefix + "malformed-json", "{");
      insert.run(prefix + "malformed-mark", '{"systemDebug":{}}');
    }
    const result = readOnlySnapshot(h.store, () => [escalationsOf(h.store, "g"), criteriaReviewsOf(h.store, "g"),
      escalationsOf(h.store, "other"), criteriaReviewsOf(h.store, "other")]);
    expect(result).toEqual([
      [{ taskId: "a", debugGroupId: "sysdebug-ladder-z", state: "debugging", reason: null },
        { taskId: "a", debugGroupId: "sysdebug-ladder-a", state: "exhausted", reason: "archived" }],
      [{ taskId: "a", debugGroupId: "sysdebug-criteria-review-z", state: "debugging", reason: null },
        { taskId: "a", debugGroupId: "sysdebug-criteria-review-a", state: "failed", reason: "by-person" }],
      [{ taskId: "a", debugGroupId: "sysdebug-ladder-other", state: "debugging", reason: null }],
      [{ taskId: "a", debugGroupId: "sysdebug-criteria-review-other", state: "debugging", reason: null }],
    ]);
    insert.run("sysdebug-criteria-review-bad-archive", `{"systemDebug":${mark("criteria-review", "g")},"archived":4}`);
    readOnlySnapshot(h.store, () => {
      expect(criteriaReviewsOf(h.store, "other")).toHaveLength(1);
      expect(() => criteriaReviewsOf(h.store, "g")).toThrow("group-archived-invalid");
    });
  } finally { await h.dispose(); }
});

it("sees external commits between read snapshots and between autocommit reads in the same synchronous memo scope", async () => {
  const h = await webFixture();
  try {
    expect(h.store.db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode).toBe("wal");
    const writer = new DatabaseSync(join(h.store.stateDir, "control.sqlite"));
    try {
      const insert = writer.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?, 1, 1, ?)");
      const add = (id: string) => insert.run(`sysdebug-criteria-review-${id}`, `{"systemDebug":${mark("criteria-review", "g")}}`);
      withReadScope(h.store, () => {
        readOnlySnapshot(h.store, () => {
          expect(criteriaReviewsOf(h.store, "g")).toEqual([]);
          add("a");
          expect(criteriaReviewsOf(h.store, "g")).toEqual([]);
        });
        expect(readOnlySnapshot(h.store, () => criteriaReviewsOf(h.store, "g")).map(row => row.debugGroupId)).toEqual(["sysdebug-criteria-review-a"]);
        expect(criteriaReviewsOf(h.store, "g")).toHaveLength(1);
        add("b");
        expect(criteriaReviewsOf(h.store, "g").map(row => row.debugGroupId)).toEqual(["sysdebug-criteria-review-a", "sysdebug-criteria-review-b"]);
      });
    } finally { writer.close(); }
  } finally { await h.dispose(); }
});

it("counts the blocker of an archived group whose plan authority refuses the full summary", async () => {
  const h = await webFixture();
  try {
    h.importDeferred("unreadable-archive", "other-repo");
    const db = h.store.db;
    db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id=?")
      .run('{"at":100,"actor":"human"}', "unreadable-archive");
    const before = readOnlySnapshot(h.store, () => readControlSummary(h.store, "test", null));
    expect(before.groups).toContainEqual(expect.objectContaining({ groupId: "unreadable-archive", archived: true }));
    const hash = db.prepare("SELECT json_extract(body,'$.planHash') AS hash FROM groups WHERE id=?").get("unreadable-archive")!.hash;
    expect(db.prepare("DELETE FROM execution_snapshots WHERE hash=?").run(hash!).changes).toBe(1);
    db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES ('b','unreadable-archive',NULL,'group','fixture','{\"evidenceIds\":[]}')").run();
    readOnlySnapshot(h.store, () => {
      const summary = readControlSummary(h.store, "test", null);
      expect(summary.groups.map(group => group.groupId)).toEqual(["g"]);
      expect(summary.unreadable).toEqual([{ groupId: "unreadable-archive", reason: "recovery-blocked", requirement: false }]);
      const recovery = readControlRecovery(h.store, "test");
      expect(currentWorkFacts(summary, recovery.blockers.length)).toMatchObject({ openGroups: 1, blockers: 1 });
    });
  } finally { await h.dispose(); }
});
