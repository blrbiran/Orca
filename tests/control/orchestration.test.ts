import { describe, expect, it } from "vitest";
import { resolveGroupSelections } from "../../src/control/agentFreeze.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { ORCHESTRATION_ACTOR, orchestrationRevision, readGroupOrchestration, writeOrchestrationSettings } from "../../src/control/orchestration.js";
import { orchestrationView } from "../../src/control/orchestrationView.js";
import { isFailoverGroup } from "../../src/control/systemDebug.js";
import { readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { WebControlService } from "../../src/control/webService.js";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";

// Kanban spec 2026-10-20 §3.1-§3.2 (goal.md §1.4): a confirmed group starts on its own when a slot is free. Every
// assertion reads the store, the summary or a command's answer after the call under test.
type H = Awaited<ReturnType<typeof webFixture>>;
const revisionOf = (h: H, id: string) => Number(h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(id)!.revision);
let sequence = 0;

async function confirm(h: H, service: WebControlService, groupId: string, hold = false) {
  const payload = {
    planHash: readArchivedPlan(h.store, groupId).planHash, proposalVersion: readBudgetProposal(h.store, groupId).proposalVersion, budgetMode: "strict" as const,
    profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" },
    profileHashes: { estimator: h.frozen.profileHash, worker: h.frozen.profileHash, handoff: h.frozen.profileHash, goalReview: h.frozen.profileHash },
    contextPolicy: { handoffAtContextTokens: 800_000 },
    selectionsHash: (await resolveGroupSelections({ store: h.store, port: h.deps.port }, groupId, "human")).selectionsHash ?? "0".repeat(64),
    ...(hold ? { hold: true as const } : {}),
  };
  const answer = await service.confirm(h.rawCommand(`confirm-${groupId}-${++sequence}`, revisionOf(h, groupId), "confirm", { kind: "group", groupId }, payload) as never);
  if ("error" in (answer as object)) throw new Error(JSON.stringify(answer));
}
const startCommands = (h: H, groupId: string) => h.store.db.prepare("SELECT id, actor_id, body_json FROM commands WHERE group_id=? ORDER BY rowid").all(groupId)
  .filter((r) => (JSON.parse(String(r.body_json)) as { verb?: unknown }).verb === "start").map((r) => [String(r.id), String(r.actor_id)]);
const startWakes = (h: H, groupId: string) => Number(h.store.db.prepare("SELECT count(*) AS n FROM scheduler_wakes WHERE group_id=? AND kind='start'").get(groupId)!.n);
const setCap = (h: H, service: WebControlService, maxRunningGroups: number) => service.setOrchestrationSettings(h.rawCommand(`cap-${++sequence}`,
  Number(h.store.db.prepare("SELECT revision FROM orchestration_settings").get()?.revision ?? 0), "set-orchestration-settings", { kind: "orchestration" }, { maxRunningGroups }) as never);

describe("start on confirm (kanban spec §3.1)", () => {
  it("a confirmed group is started by the next pass as orca-auto, once", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      await confirm(h, service, "g");
      expect(readGroupSummary(h.store, "g").orchestration).toEqual({ mode: "run", state: "queued", waitingFor: [], refusal: null });
      // mutation: autoStartPass skips every candidate -> started [], red
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
      expect(startCommands(h, "g")).toEqual([[expect.stringMatching(/^orca-auto-start-\d+-1$/), ORCHESTRATION_ACTOR]]);
      expect(startWakes(h, "g")).toBe(1);
      expect(readGroupSummary(h.store, "g").orchestration!.state).toBe("started");
      // mutation: recordStarted does nothing -> the second pass starts it again (refused group-execution-pending), red
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(startWakes(h, "g")).toBe(1);
    } finally { await h.dispose(); }
  });

  it("\"Confirm only\" holds the group; a person's start takes it and nothing starts it again", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      await confirm(h, service, "g", true);
      // mutation: recordConfirmed ignores hold (always "run") -> started ["g"], red
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(readGroupSummary(h.store, "g").orchestration).toMatchObject({ mode: "hold", state: "held" });
      await service.start(h.command("start", {}));
      expect(readGroupOrchestration(h.store, "g")!.startedRevision).toBe(revisionOf(h, "g"));
      expect(isFailoverGroup(h.store, "g")).toBe(true);
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(startCommands(h, "g").map(([, actor]) => actor)).toEqual(["human"]);
    } finally { await h.dispose(); }
  });

  it("a group confirmed with no orchestration row (before this existed) is never started and has no orchestration summary", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      await confirm(h, service, "g");
      h.store.db.prepare("DELETE FROM group_orchestration").run();
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(readGroupSummary(h.store, "g").orchestration).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("a paused group is not started; resume-dispatch starts it itself and no pass starts it again", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      await confirm(h, service, "g");
      const paused = await service.pauseDispatch(h.command("pause-dispatch", {}));
      if ("error" in (paused as object)) throw new Error(JSON.stringify(paused));
      // mutation: drop the stop-intent check -> started ["g"] while paused, red
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(readGroupSummary(h.store, "g").orchestration!.state).toBe("stopped");
      const resumed = await service.resumeDispatch(h.command("resume-dispatch", {}));
      if ("error" in (resumed as object)) throw new Error(JSON.stringify(resumed));
      // mutation: startSchedulerWake does not recordStarted -> once the resumed run ends the group would be started again
      expect(readGroupOrchestration(h.store, "g")!.startedRevision).toBe(revisionOf(h, "g"));
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
    } finally { await h.dispose(); }
  });

  it("a refused start backs off (30 s, then 60 s) and is persistent after five in a row; the next good pass clears it", async () => {
    let now = Date.parse("2026-10-21T00:00:00.000Z");
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService({ ...h.deps, now: () => new Date(now) });
      await confirm(h, service, "g");
      h.store.dispatchBlocked = true;
      expect(await service.autoStart()).toEqual({ started: [], refused: [{ groupId: "g", code: "recovery-blocked" }] });
      expect(readGroupOrchestration(h.store, "g")!.refusal).toMatchObject({ code: "recovery-blocked", count: 1, nextAt: now + 30_000 });
      // Inside the backoff nothing is sent.
      now += 29_000;
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      now += 2_000;
      await service.autoStart();
      // mutation: a constant delay -> nextAt now + 30 s, red
      expect(readGroupOrchestration(h.store, "g")!.refusal).toMatchObject({ count: 2, nextAt: now + 60_000 });
      for (let i = 0; i < 3; i += 1) { now += 600_000; await service.autoStart(); }
      expect(readGroupSummary(h.store, "g").orchestration!.refusal).toEqual({ code: "recovery-blocked", count: 5, persistent: true });
      h.store.dispatchBlocked = false;
      now += 600_000;
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
      expect(readGroupOrchestration(h.store, "g")!.refusal).toBeNull();
    } finally { await h.dispose(); }
  });
});

describe("running-group cap (kanban spec §3.2)", () => {
  it("defaults to 3, waits for a slot at the cap, and starts once the cap is raised", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      // Review-exit spec 2026-11-05 §3.1 (D1): a running group holds its slot by what it runs (here an active run), not by its status.
      for (const id of ["busy-1", "busy-2", "busy-3"]) {
        h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,'{\"status\":\"running\"}')").run(id);
        h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'a',1,1,'{\"phase\":\"work\"}')").run(`r-${id}`, id);
      }
      await confirm(h, service, "g");
      // mutation: the cap check reads `running <= cap` -> started at 3 running, red
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
      expect(readGroupSummary(h.store, "g").orchestration!.state).toBe("waiting-slot");
      expect(setCap(h, service, 4)).toMatchObject({ result: { kind: "orchestration-settings-set", maxRunningGroups: 4, revision: 1 } });
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
    } finally { await h.dispose(); }
  });

  it("a ready group holds a slot through each execution fact alone: an active work run, a busy task, a pending start wake", async () => {
    for (const fact of ["run", "task", "wake"] as const) {
      const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
        const service = new WebControlService(h.deps);
        setCap(h, service, 1);
        h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('busy',1,1,'{\"status\":\"ready\"}')").run();
        if (fact === "run") h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rb','busy','a',1,1,'{\"phase\":\"work\"}')").run();
        if (fact === "task") h.store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES ('busy','a',1,'{\"kind\":\"task\",\"status\":\"running\"}')").run();
        if (fact === "wake") h.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('w','busy','start','{}',0)").run();
        await confirm(h, service, "g");
        // mutation: drop the active-run (or busy-task, or wake) clause of runningGroupIds -> started ["g"], red
        expect(await service.autoStart(), fact).toEqual({ started: [], refused: [] });
      } finally { await h.dispose(); }
    }
  });

  it("a blocked group does not hold a slot", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('stuck',1,1,'{\"status\":\"blocked\"}')").run();
      await confirm(h, service, "g");
      // mutation: groupHoldsSlot counts every non-done group -> waiting-slot, red
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
    } finally { await h.dispose(); }
  });

  // Issue #129, kanban spec §S2 ("a blocked or paused group does not" hold a slot): a paused running or review group
  // frees its slot; a handoff stop is not a pause and keeps it.
  it("a paused running or review group does not hold a slot; a group under a handoff stop still does", async () => {
    for (const [status, mode, started] of [["running", "pause", ["g"]], ["review", "pause", ["g"]], ["running", "handoff", []]] as const) {
      const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
        const service = new WebControlService(h.deps);
        setCap(h, service, 1);
        h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('held',1,1,?)").run(JSON.stringify({ status }));
        // Review-exit spec §3.1 (D1): the slot comes from what the group runs; a pause frees it, a handoff stop does not.
        h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rh','held','a',1,1,'{\"phase\":\"work\"}')").run();
        h.store.db.prepare("INSERT INTO stop_intents(group_id,mode,revision,body) VALUES ('held',?,1,'{}')").run(mode);
        await confirm(h, service, "g");
        // mutation: drop the pause clause of runningGroupIds -> waiting-slot for both paused cases, red
        expect(await service.autoStart(), `${status}/${mode}`).toEqual({ started, refused: [] });
      } finally { await h.dispose(); }
    }
  });

  it("setting the same cap is a no-op command; a stale revision is refused", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      expect(setCap(h, service, 3)).toMatchObject({ error: { code: "no-op-command" } });
      expect(setCap(h, service, 2)).toMatchObject({ result: { revision: 1 } });
      const stale = service.setOrchestrationSettings(h.rawCommand("cap-stale", 0, "set-orchestration-settings", { kind: "orchestration" }, { maxRunningGroups: 5 }) as never);
      expect(stale).toMatchObject({ error: { code: "revision-conflict" } });
    } finally { await h.dispose(); }
  });

  it("a cleared setting is stored as never set, and orchestration show names both under unset (#787)", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      const set = (payload: object) => service.setOrchestrationSettings(h.rawCommand(`set-${++sequence}`, orchestrationRevision(h.store),
        "set-orchestration-settings", { kind: "orchestration" }, payload as never) as never);
      const body = () => JSON.parse(String(h.store.db.prepare("SELECT body FROM orchestration_settings").get()!.body)) as object;
      const topUp = { tokens: 9, activeMs: 8, attempts: 7, sessions: 6 };
      expect(setCap(h, service, 5)).toMatchObject({ result: { maxRunningGroups: 5 } });
      const before = body(), names = orchestrationView(h.store).unset;
      set({ agentTopUpCap: topUp, quotaWait: ["codex", "codex", "a"], orphanReclaimTtl: 7, orphanHoldAdd: ["g2", "g1"] });
      expect(body()).toEqual({ ...before, agentTopUpCap: topUp, quotaWait: ["a", "codex"], orphanReclaim: { ttlDays: 7, hold: ["g1", "g2"] } });
      expect(orchestrationView(h.store).unset).toEqual(names.filter((name) => !["agentTopUpCap", "quotaWait", "orphanReclaimDays"].includes(name)));
      // A payload that carries one field keeps the rest.
      set({ orphanHoldRemove: ["g1", "g2"] });
      expect(body()).toEqual({ ...before, agentTopUpCap: topUp, quotaWait: ["a", "codex"], orphanReclaim: { ttlDays: 7 } });
      // mutation: drop agentTopUpCap or quotaWait from `settled` -> the cleared value stays in the body, red
      set({ agentTopUpCap: null, quotaWait: [] });
      expect(body()).toEqual({ ...before, orphanReclaim: { ttlDays: 7 } });
      expect(set({ agentTopUpCap: null, quotaWait: [] })).toMatchObject({ error: { code: "no-op-command" } });
      // An empty failover order is a value (failover off), not a cleared one.
      set({ failoverOrder: [] });
      expect(body()).toMatchObject({ failoverOrder: [] });
      expect(orchestrationView(h.store).unset).not.toContain("failoverOrder");
    } finally { await h.dispose(); }
  });

  it("starts a debug group before an ordinary one confirmed earlier when one slot is free", async () => {
    let now = Date.parse("2026-10-21T00:00:00.000Z");
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService({ ...h.deps, now: () => new Date(now) });
      h.importDeferred("fix");
      const body = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='fix'").get()!.body));
      h.store.db.prepare("UPDATE groups SET body=? WHERE id='fix'").run(JSON.stringify({ ...body, debug: { correctionId: "c_0000000000000000", ordinal: 1, inputHash: "a".repeat(64), missing: [], agentFallback: null, undoHow: null, closing: null } }));
      setCap(h, service, 1);
      await confirm(h, service, "g");
      now += 1_000;
      await confirm(h, service, "fix");
      // mutation: drop the debug-first key in the sort -> started ["g"], red
      expect((await service.autoStart()).started).toEqual(["fix"]);
    } finally { await h.dispose(); }
  });

  it("admits a debug group Orca opened itself (systemDebug mark) first too (system debug task spec 2026-10-21 §2)", async () => {
    let now = Date.parse("2026-10-21T00:00:00.000Z");
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService({ ...h.deps, now: () => new Date(now) });
      setCap(h, service, 1);
      await confirm(h, service, "g");
      expect((await service.autoStart()).started).toEqual(["g"]);
      const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify({ ...work, status: "blocked", currentRunId: "run-1" }));
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('run-1','g','a',1,1,?)")
        .run(JSON.stringify({ runId: "run-1", state: "blocked", drive: { blockedAt: "C", outcome: "failed" } }));
      h.store.db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE group_id='g' AND kind='start'").run();
      h.importDeferred("ordinary");
      await confirm(h, service, "ordinary");
      h.importDeferred("fix");
      const body = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='fix'").get()!.body));
      h.store.db.prepare("UPDATE groups SET body=? WHERE id='fix'").run(JSON.stringify({ ...body, systemDebug: { source: { kind: "ladder", groupId: "g", taskId: "a", runId: "run-1" }, stackOn: "g", inputHash: "a".repeat(64), settled: null } }));
      now += 1_000;
      await confirm(h, service, "fix");
      // mutation: groupFacts reads only body.debug -> started ["ordinary"], red
      expect((await service.autoStart()).started).toEqual(["fix"]);
      expect(readGroupSummary(h.store, "ordinary").orchestration!.state).toBe("waiting-slot");
    } finally { await h.dispose(); }
  });
});

// Review-exit spec 2026-11-05 §3.1, criteria 6-7 (D1): a group holds a slot while it has something to run.
describe("who holds a slot (review-exit spec §3.1)", () => {
  /** A started group (it has a delivered start wake) in `status` whose one task is `taskStatus`. */
  const started = (h: H, id: string, status: string, taskStatus: string) => {
    h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)").run(id, JSON.stringify({ groupId: id, planHash: "p".repeat(64), status, stopped: false }));
    h.store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,'t',1,?)").run(id, JSON.stringify({ workItemId: "t", taskId: "t", kind: "task", status: taskStatus, dependsOn: [] }));
    h.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,'start',?,1)").run(`w-${id}`, id, JSON.stringify({ groupId: id, startRevision: 1 }));
  };

  it("with cap 1 a review group whose only task is blocked does not stop another group's auto-start", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      started(h, "rev", "review", "blocked");
      await confirm(h, service, "g");
      // mutation: restore counting every `review` group -> waiting-slot, red
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
    } finally { await h.dispose(); }
  });

  it("with cap 1 a review group with a ready task does", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      started(h, "rev", "review", "ready");
      await confirm(h, service, "g");
      // mutation: drop the claimable-task clause -> started ["g"], red
      expect(await service.autoStart()).toEqual({ started: [], refused: [] });
    } finally { await h.dispose(); }
  });

  // Dogfood run 3 F20 (session 86352010): after a handoff stop settles, the task is `held` (stopIntent.ts) with no active run:
  // it waits for a person's continue or resume-from-handoff, which §3.1 "regained work" says then waits for a slot. Seen
  // live: such a group still counted in runningGroups. `held` stays in BUSY_WORK for the start gate.
  it("with cap 1 a group whose only task is held after a handoff stop does not stop another group's auto-start", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      started(h, "handed", "ready", "held");
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rh','handed','t',1,0,'{\"phase\":\"work\"}')").run();
      h.store.db.prepare("INSERT INTO stop_intents(group_id,mode,revision,body) VALUES ('handed','handoff',1,'{}')").run();
      await confirm(h, service, "g");
      // mutation: count `held` among the busy statuses of runningGroupIds again -> waiting-slot, red
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
    } finally { await h.dispose(); }
  });

  it("a spend-capped pending wake holds no slot", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      started(h, "capped", "ready", "ready");
      h.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES ('w2','capped','start','{}',0)").run();
      h.store.db.prepare("INSERT INTO spend_cap_blocks(group_id,body) VALUES ('capped','{\"code\":\"spend-cap-reached\",\"claim\":\"start\"}')").run();
      await confirm(h, service, "g");
      // mutation: count any pending wake (drop the spend-cap gate) -> waiting-slot, red
      expect(await service.autoStart()).toEqual({ started: ["g"], refused: [] });
    } finally { await h.dispose(); }
  });

  it("regained work in a slotless group waits while the cap is full", async () => {
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      setCap(h, service, 1);
      h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('busy',1,1,'{\"status\":\"running\"}')").run();
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rb','busy','a',1,1,'{\"phase\":\"work\"}')").run();
      // A review group whose blocked task was retried: ready again, nothing running, no wake.
      started(h, "rev", "review", "ready");
      // mutation: arm the wake without the cap check -> ["drive:rev:1"], red
      expect(replenishStartWakes({ store: h.store, admissionGate: h.deps.admissionGate })).toEqual([]);
      h.store.db.prepare("UPDATE runs SET active=0 WHERE id='rb'").run();
      expect(replenishStartWakes({ store: h.store, admissionGate: h.deps.admissionGate })).toEqual(["drive:rev:1"]);
    } finally { await h.dispose(); }
  });
});

describe("GET /api/control/orchestration (kanban spec §3.2)", () => {
  it("answers the cap, its revision and how many groups hold a slot", async () => {
    const { default: express } = await import("express");
    const { registerControlReadRoutes } = await import("../../src/panel/controlApi.js");
    const h = await webFixture(profileSnapshot(), [{ taskId: "a" }]); try {
      const service = new WebControlService(h.deps);
      h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('busy',1,1,'{\"status\":\"running\"}')").run();
      // Review-exit spec §3.1 (D1): it holds a slot by its active run.
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('rb','busy','a',1,1,'{\"phase\":\"work\"}')").run();
      setCap(h, service, 5);
      const app = express();
      registerControlReadRoutes(app, { store: h.store, epoch: "e", config: { readView: async () => ({}) } as never, service }, "web");
      const server = app.listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      try {
        const port = (server.address() as { port: number }).port;
        const res = await fetch(`http://127.0.0.1:${port}/api/control/orchestration`);
        expect([res.status, await res.json()]).toEqual([200, { schema: "orca-orchestration-v1", revision: 1, maxRunningGroups: 5, runningGroups: 1,
          settings: { criteriaReview: true, quotaWait: [], failoverOrder: null, agentTopUpCap: null,
            recordPrune: false, membershipIndex: true, orphanReclaimDays: 30, orphanHolds: 0 },
          unset: ["criteriaReview", "quotaWait", "failoverOrder", "agentTopUpCap", "recordPrune", "membershipIndex", "orphanReclaimDays"] }]);
        // Tester #772: every setting reads back as set. Mutation: any field answered from its default -> red.
        const topUp = { tokens: 9, activeMs: 8, attempts: 7, sessions: 6 };
        // `criteriaReviewTokens`: a value stored before spec 2026-12-24 still parses, and is shown nowhere.
        writeOrchestrationSettings(h.store, { maxRunningGroups: 5, criteriaReview: false, criteriaReviewTokens: 123_456, quotaWait: ["codex"], failoverOrder: [],
          agentTopUpCap: topUp, recordPrune: true, membershipIndex: false, orphanReclaim: { ttlDays: "off", hold: ["g-held"] } }, 2);
        const set = await fetch(`http://127.0.0.1:${port}/api/control/orchestration`);
        const shown = await set.json() as { settings: object };
        expect(shown.settings).not.toHaveProperty("criteriaReviewTokens");
        expect(shown).toMatchObject({ revision: 2, unset: [], settings: { criteriaReview: false, quotaWait: ["codex"], failoverOrder: [],
          agentTopUpCap: topUp, recordPrune: true, membershipIndex: false, orphanReclaimDays: "off", orphanHolds: 1 } });
      } finally { await new Promise((resolve) => server.close(resolve)); }
    } finally { await h.dispose(); }
  });
});
