import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { withReadScope } from "../../src/control/readScope.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { criteriaReviewsOf, escalationsOf } from "../../src/control/systemDebug.js";
import { workHealthFacts } from "../../src/control/workHealth.js";
import { readControlRecovery, readControlSummary } from "../../src/panel/controlViews.js";
import { installControlReadCounters } from "../control/fixtures/controlReadCounters.js";
import { webFixture } from "../control/fixtures/web.js";

type Kind = "ladder" | "criteria-review";
function mark(kind: Kind, groupId: string, taskId: string | null = "a", settled: { state: string; at: number; detail: string | null } | null = null) {
  return JSON.stringify({ source: { kind, groupId, taskId, runId: null }, stackOn: null, inputHash: "0".repeat(64), settled });
}

it.each(["ladder", "criteria-review"] as const)("reads the %s inventory once per real summary snapshot", async (kind) => {
  const h = await webFixture();
  try {
    h.importDeferred("other");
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
      expect(workHealthFacts(summary, recovery)).toMatchObject({ totalGroups: 1, openGroups: 1, blockers: 1 });
    });
  } finally { await h.dispose(); }
});
