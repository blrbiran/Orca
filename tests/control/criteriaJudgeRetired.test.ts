/**
 * Spec 2026-12-24 (one reader for every group): Orca opens no criteria-review judge, and archives the ones an earlier
 * version left open, whatever their status, once no run of theirs is active.
 */
import { expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { archivedMarkOf } from "../../src/control/archivedMark.js";
import { retireCriteriaJudges } from "../../src/control/criteriaReviewLifecycle.js";
import { flagDecision, readFlaggedDecision } from "../../src/control/flaggedDecisions.js";
import { systemDebugGroupId } from "../../src/control/systemDebug.js";
import { WebControlService } from "../../src/control/webService.js";
import { driverHarness } from "./fixtures/driverHarness.js";

const mark = (kind: string, settled: unknown = null) => ({ source: { kind, groupId: "g", taskId: "a", runId: "run-a" }, stackOn: "g", inputHash: "a".repeat(64), settled });

it("the driver archives every open judge with no active run, once, and leaves the rest", async () => {
  const t = await driverHarness([{ taskId: "a" }]);
  const { store } = t.h;
  try {
    const put = (id: string, body: object) => store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,4,1,?)").run(id, JSON.stringify(body));
    const id = (name: string) => `sysdebug-criteria-review-${name}`;
    const open = ["draft", "ready", "running", "blocked", "review"];
    const kept = { done: { status: "done" }, archived: { status: "blocked", archived: { at: 1, actor: "person" } }, busy: { status: "running" } };
    store.transaction(() => {
      for (const status of open) put(id(status), { status, systemDebug: mark("criteria-review") });
      for (const [name, body] of Object.entries(kept)) put(id(name), { ...body, systemDebug: mark("criteria-review") });
      put("sysdebug-ladder-other", { status: "blocked", systemDebug: mark("ladder") });
      put(id("unreadable"), { status: "blocked", systemDebug: {} });
      store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('r-busy',?,'debug',1,1,'{}')").run(id("busy"));
      store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,delivered,body) VALUES ('w1',?,'start',0,'{}')").run(id("ready"));
      flagDecision(store, { decisionId: "run-a/orca-criteria", groupId: "g", runId: "run-a", source: "test-change", reason: "x", evidence: [], by: "orca-auto", at: "2026-12-24T00:00:00.000Z" });
    });
    const body = (group: string) => JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id=?").get(group)!.body)) as Record<string, unknown>;
    const before = Object.fromEntries(["sysdebug-ladder-other", id("unreadable"), ...Object.keys(kept).map(id)].map((group) => [group, body(group)]));

    await t.driver().round();
    for (const status of open) {
      expect(body(id(status)), status).toMatchObject({ status, archived: { actor: "orca-auto" }, derivedArchive: { parentGroupId: "g", reason: "judge-retired" } });
      expect(archivedMarkOf(body(id(status)))).not.toBeNull();
      expect(store.db.prepare("SELECT revision FROM groups WHERE id=?").get(id(status))!.revision).toBe(5);
    }
    for (const [group, was] of Object.entries(before)) expect(body(group), group).toEqual(was);
    expect(store.db.prepare("SELECT delivered FROM scheduler_wakes WHERE id='w1'").get()!.delivered).toBe(1);
    expect(readGroupActivity(store, id("draft"), 10).map((entry) => entry.kind)).toContain("archived");
    // The person's question stays open: a retired judge answered nothing.
    expect(readFlaggedDecision(store, "run-a/orca-criteria")?.state).toBe("flagged");
    expect(store.transaction(() => retireCriteriaJudges(store))).toEqual([]);

    store.db.prepare("UPDATE runs SET active=0 WHERE id='r-busy'").run();
    expect(store.transaction(() => retireCriteriaJudges(store))).toEqual([id("busy")]);
  } finally { await t.h.dispose(); }
});

it("no judge group can be opened", async () => {
  const t = await driverHarness([{ taskId: "a" }]);
  try {
    const service = new WebControlService({ ...t.h.deps, knownRepository: () => true, resolveRepository: () => t.repo });
    const source = { kind: "criteria-review" as const, groupId: "g", taskId: "a", runId: "run-a" };
    const answer = await service.openSystemDebugGroup({ schema: "orca-raw-command-v1", commandId: "open-judge", actorId: "orca-auto", expectedRevision: 0,
      verb: "system-debug-open", target: { kind: "group", groupId: systemDebugGroupId(source) }, payload: { source, stackOn: "g", repoId: "repo", facts: ["x"], checks: ["true"] } });
    expect(answer).toMatchObject({ error: { code: "control-argument-invalid", message: expect.stringContaining("criteria-review-retired") } });
    expect(t.h.store.db.prepare("SELECT id FROM groups WHERE id GLOB 'sysdebug-*'").all()).toEqual([]);
  } finally { await t.h.dispose(); }
});
