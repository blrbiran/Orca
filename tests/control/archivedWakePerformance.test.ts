// Ownership: Codex implement_archived_wakes, 2026-10-09; baseline 63d9e9b (performance Task 2).
import { describe, expect, it } from "vitest";
import { createGroup } from "../../src/control/commands.js";
import { deliverSchedulerWakes, type SchedulerWakeKind, type WakeHandlers } from "../../src/control/dispatch.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { createWebWakeHandlers, deliverScheduledStart, nextClaimableTask } from "../../src/control/webDispatch.js";
import { WebControlService } from "../../src/control/webService.js";
import { installControlReadCounters, type ReadCounters } from "./fixtures/controlReadCounters.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";
import { amount } from "./fixtures/store.js";

type H = Awaited<ReturnType<typeof webFixture>>;
const bodyOf = (h: H) => JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
const writeBody = (h: H, body: unknown) => h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(body));
const wake = (h: H, id: string, kind: SchedulerWakeKind, groupId = "g", body: unknown = { groupId, startRevision: 1 }) =>
  h.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,?,?,0)").run(id, groupId, kind, JSON.stringify(body));
const pending = (h: H) => h.store.db.prepare("SELECT id FROM scheduler_wakes WHERE delivered=0 ORDER BY rowid").all().map(row => String(row.id));
const active = (h: H) => Number(h.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE active=1").get()!.n);
const groupGets = (counts: ReadCounters) => counts.executions.filter(e => e.method === "get" && /^SELECT body FROM groups WHERE id=\?$/i.test(e.sql)).length;
async function started() {
  const h = await webFixture(profileSnapshot());
  const service = new WebControlService(h.deps);
  await service.confirm(h.command("confirm", await h.confirmPayload()));
  await service.start(h.command("start", {}));
  return { h, service };
}
function countedHandlers(h: H, service: WebControlService, duringProbe?: () => void) {
  let probes = 0, calls = 0;
  const router = h.deps.profileRouter;
  const profileRouter = { ...router, probe: async (...args: Parameters<typeof router.probe>) => {
    probes++; if (probes === 1) duringProbe?.(); return router.probe(...args);
  } };
  const actual = createWebWakeHandlers({ ...h.deps, profileRouter, service });
  const handlers: WakeHandlers = {};
  for (const [kind, handler] of Object.entries(actual)) handlers[kind as SchedulerWakeKind] = async w => { calls++; return handler!(w); };
  return { handlers, calls: () => calls, probes: () => probes };
}

describe("archived wake performance at actual entry points", () => {
  // Deleting the driver's body argument must restore its extra group lookup and parse.
  it("replenishes from one parsed group body with no extra archive lookup", async () => {
    const { h, service } = await started();
    h.store.db.prepare("UPDATE scheduler_wakes SET delivered=1").run();
    const counter = installControlReadCounters(h.store);
    try {
      expect(replenishStartWakes(h.deps)).toEqual(["drive:g:1"]);
      expect(counter.snapshot().groupParses.get("groups:g")).toBe(1);
      expect(groupGets(counter.snapshot())).toBe(0);
      counter.reset();
      expect(replenishStartWakes(h.deps)).toEqual([]);
      expect(counter.snapshot().groupParses.get("groups:g")).toBe(1);
      expect(groupGets(counter.snapshot())).toBe(0);
      service.archiveGroup(h.command("archive-group", {}));
      h.store.db.prepare("UPDATE scheduler_wakes SET delivered=1").run();
      counter.reset();
      expect(replenishStartWakes(h.deps)).toEqual([]);
      expect(counter.snapshot().groupParses.get("groups:g")).toBe(1);
      expect(groupGets(counter.snapshot())).toBe(0);
    } finally { counter.restore(); await h.dispose(); }
  });

  // Rewritten with the person's approval of 2026-12-26 (tester #812): the pump kept deferring an archived group's wake for as
  // long as the group stayed archived, reading the group on every round. It retires it: one read, once.
  it("retires the wakes of archived groups in one pump, without a handler, and has nothing to read in the next", async () => {
    const { h, service } = await started();
    try {
      h.store.db.prepare("DELETE FROM scheduler_wakes").run();
      service.archiveGroup(h.command("archive-group", {}));
      for (const kind of ["start", "no-start", "resume", "requirement-call", "requirement-export"] as const) wake(h, `g:${kind}`, kind);
      const target = countedHandlers(h, service), counter = installControlReadCounters(h.store);
      try {
        // mutation: defer them instead -> four more ids here and still pending, red
        expect(await deliverSchedulerWakes(h.store, target.handlers)).toEqual({ delivered: [], deferred: ["g:requirement-export"] });
        expect([target.calls(), target.probes()]).toEqual([0, 0]);
        expect(h.accept).not.toHaveBeenCalled();
        expect(pending(h)).toEqual(["g:requirement-export"]);
        counter.reset();
        await deliverSchedulerWakes(h.store, target.handlers);
        expect(groupGets(counter.snapshot())).toBe(0);
      } finally { counter.restore(); }
    } finally { await h.dispose(); }
  });

  it("retains optional-body and default authority results at the original archive check", async () => {
    const { h, service } = await started();
    const counter = installControlReadCounters(h.store);
    try {
      const body = bodyOf(h);
      counter.reset();
      expect(nextClaimableTask(h.store, "g", body)).toEqual({ workItemId: "a" });
      expect(groupGets(counter.snapshot())).toBe(0);
      counter.reset();
      expect(nextClaimableTask(h.store, "g")).toEqual({ workItemId: "a" });
      expect(groupGets(counter.snapshot())).toBe(1);
      service.archiveGroup(h.command("archive-group", {}));
      const archived = bodyOf(h);
      counter.reset();
      expect(nextClaimableTask(h.store, "g", archived)).toBeNull();
      expect(groupGets(counter.snapshot())).toBe(0);
      expect(() => nextClaimableTask(h.store, "g", { ...body, archived: null })).toThrow("group-archived-invalid");
    } finally { counter.restore(); await h.dispose(); }
  });

  it("keeps malformed group JSON visible to actual handlers and pending", async () => {
    const { h, service } = await started();
    try {
      const target = countedHandlers(h, service);
      h.store.db.prepare("UPDATE groups SET body='{' WHERE id='g'").run();
      const ids = pending(h);
      await expect(deliverScheduledStart(h.deps, "g")).rejects.toBeInstanceOf(SyntaxError);
      expect(await deliverSchedulerWakes(h.store, target.handlers)).toEqual({ delivered: [], deferred: ids });
      expect(target.calls()).toBe(1); expect(target.probes()).toBe(0); expect(active(h)).toBe(0);
    } finally { await h.dispose(); }
  });

  it.each(["global", "missing-handler", "group"] as const)("keeps %s blocker ahead of archive parsing and wake decoding", async blocker => {
    const { h, service } = await started();
    try {
      const target = countedHandlers(h, service), ids = pending(h);
      h.store.db.prepare("UPDATE groups SET body='{' WHERE id='g'").run();
      h.store.db.prepare("UPDATE scheduler_wakes SET body='{' WHERE delivered=0").run();
      if (blocker === "global") h.store.dispatchBlocked = true;
      if (blocker === "group") h.store.db.prepare("INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES ('blocked','g',NULL,'group','fixture','{}')").run();
      const counter = installControlReadCounters(h.store);
      try {
        expect(await deliverSchedulerWakes(h.store, blocker === "missing-handler" ? {} : target.handlers)).toEqual({ delivered: [], deferred: ids });
        expect(groupGets(counter.snapshot())).toBe(0); expect(counter.snapshot().parses.size).toBe(0); expect(counter.snapshot().groupParses.size).toBe(0); expect(target.calls()).toBe(0);
      } finally { counter.restore(); }
    } finally { await h.dispose(); }
  });
});
