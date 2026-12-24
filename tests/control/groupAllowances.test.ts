import { describe, expect, it } from "vitest";
import { write } from "../../src/control/driverCore.js";
import { flagDecision, readFlaggedDecision } from "../../src/control/flaggedDecisions.js";
import { applyDecisionAllowances } from "../../src/control/groupAllowances.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Tester follow-up G §6.3 (#189, 「本组里同类请示都自动放行」): "allow this kind in this group" settles the request, the
// open same-kind ones and later ones of this group; "allow this one" settles only that one; a revoke stops later ones.

// Ruling (human, 2026-12-24, "旧审批流：自动结清旧行并整块删除"; landed-undo spec 2026-12-23, Correction 1): refused decisions wait for nobody, so the
// decision requests here are flags; what each criterion protects is unchanged.
type Harness = Awaited<ReturnType<typeof driverHarness>>;

/** a landed with three flags open (two criteria/task, one criteria/repo). */
async function world() {
  const t = await driverHarness([{ taskId: "a" }]);
  const aRun = await t.claim();
  await t.until(t.driver(), () => ["landed", "settled"].includes(t.body(aRun).state));
  const p = (n: number) => `${aRun}/flag-${n}`;
  write(t.deps, () => { flag(t, p(0), "task"); flag(t, p(1), "task"); flag(t, p(2), "repo"); });
  return { t, p };
}
const flag = (t: Harness, decisionId: string, scope: string, groupId = "g") => flagDecision(t.h.store, { decisionId, groupId, runId: null, source: "test-change", reason: "r", evidence: [], by: "orca-auto", at: "2026-11-12T00:00:00Z", kind: "criteria", scope });
const state = (t: Harness, decisionId: string) => readFlaggedDecision(t.h.store, decisionId)!.state;
const allow = (t: Harness, request: Parameters<Harness["service"]["allowRequest"]>[0]["payload"]["request"], scope: "one" | "group") =>
  t.service.allowRequest(t.h.command("allow-request", { request, scope }));
const groupBody = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));

describe("#189: allowances for decision requests", { timeout: loadScaledMs(120_000) }, () => {
  it("allow this kind settles the request and the open same-kind ones", async () => {
    const { t, p } = await world(); try {
      const answer = await allow(t, { kind: "flagged-decision", decisionId: p(0) }, "group");
      expect("error" in answer ? answer.error : answer.result).toMatchObject({ kind: "request-allowed", allowanceId: "allow-1" });
      expect([state(t, p(0)), state(t, p(1)), state(t, p(2))]).toEqual(["ratified", "ratified", "flagged"]);
      expect(readFlaggedDecision(t.h.store, p(1))).toMatchObject({ ratifiedBy: "allowance:allow-1" });
      // The group view lists the allowance with who, how, when and from which request.
      const listed = readControlGroup(t.h.store, "epoch", "g").summary.allowances!;
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ allowanceId: "allow-1", from: { decisionId: p(0) }, request: { type: "flagged-decision", source: "test-change", kind: "criteria", scope: "task" } });
      expect(typeof listed[0]!.by).toBe("string");
      expect(typeof listed[0]!.at).toBe("number");
    } finally { await t.h.dispose(); }
  });

  it("allow this one settles only that request", async () => {
    const { t, p } = await world(); try {
      const answer = await allow(t, { kind: "flagged-decision", decisionId: p(0) }, "one");
      expect("error" in answer ? answer.error : answer.result).toMatchObject({ kind: "request-allowed", allowanceId: null, settled: [p(0)] });
      expect([state(t, p(0)), state(t, p(1))]).toEqual(["ratified", "flagged"]);
      expect(groupBody(t).allowances).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  it("what a revoked allowance let through stays", async () => {
    const { t, p } = await world(); try {
      await allow(t, { kind: "flagged-decision", decisionId: p(0) }, "group");
      const revoked = await t.service.revokeAllowance(t.h.command("revoke-allowance", { allowanceId: "allow-1" }));
      expect("error" in revoked ? revoked.error : revoked.result).toEqual({ kind: "allowance-revoked", allowanceId: "allow-1" });
      expect([state(t, p(0)), state(t, p(1))]).toEqual(["ratified", "ratified"]);
      expect(readControlGroup(t.h.store, "epoch", "g").summary.allowances![0]!.revoked).toBeDefined();
      const again = await t.service.revokeAllowance(t.h.command("revoke-allowance", { allowanceId: "allow-1" }));
      expect("error" in again && again.error.code).toBe("no-op-command");
      const unknown = await t.service.revokeAllowance(t.h.command("revoke-allowance", { allowanceId: "allow-9" }));
      expect("error" in unknown && unknown.error.code).toBe("allowance-not-found");
    } finally { await t.h.dispose(); }
  });

  it("lists an allowance stored for refused decisions and lets nothing through by it", async () => {
    const { t, p } = await world(); try {
      const stored = { allowanceId: "allow-1", request: { type: "pending-decision", kind: "criteria", scope: "task" }, from: { pendingId: "pending-run-0" }, by: "ana", via: "web", principal: "user:ana", commandId: "c1", at: 1 };
      write(t.deps, () => t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...groupBody(t), allowances: [stored] })));
      expect(readControlGroup(t.h.store, "epoch", "g").summary.allowances).toMatchObject([{ allowanceId: "allow-1", from: { pendingId: "pending-run-0" }, request: { type: "pending-decision" } }]);
      write(t.deps, () => applyDecisionAllowances(t.h.store, "g"));
      // mutation: sameDecisionKind ignores type and source -> both task flags are ratified, red
      expect([state(t, p(0)), state(t, p(1)), state(t, p(2))]).toEqual(["flagged", "flagged", "flagged"]);
    } finally { await t.h.dispose(); }
  });

  it("a flag of the same kind is ratified by the allowance, now and when raised later", async () => {
    const { t } = await world(); try {
      const raise = (decisionId: string) => write(t.deps, () => flag(t, decisionId, "task"));
      raise("run-x/orca-criteria");
      const answer = await allow(t, { kind: "flagged-decision", decisionId: "run-x/orca-criteria" }, "group");
      expect("error" in answer ? answer.error : answer.result).toMatchObject({ kind: "request-allowed", allowanceId: "allow-1" });
      expect(readFlaggedDecision(t.h.store, "run-x/orca-criteria")!.state).toBe("ratified");
      raise("run-y/orca-criteria");
      write(t.deps, () => applyDecisionAllowances(t.h.store, "g"));
      expect(readFlaggedDecision(t.h.store, "run-y/orca-criteria")).toMatchObject({ state: "ratified", ratifiedBy: "allowance:allow-1" });
      // Another source's flag of the same kind and scope is another kind of request.
      write(t.deps, () => flagDecision(t.h.store, { decisionId: "run-z/x", groupId: "g", runId: null, source: "reconcile", reason: "r", evidence: [], by: "orca-auto", at: "2026-11-12T00:00:00Z", kind: "criteria", scope: "task" }));
      write(t.deps, () => applyDecisionAllowances(t.h.store, "g"));
      expect(readFlaggedDecision(t.h.store, "run-z/x")!.state).toBe("flagged");
    } finally { await t.h.dispose(); }
  });

  it("another group's request is untouched", async () => {
    const { t, p } = await world(); try {
      await allow(t, { kind: "flagged-decision", decisionId: p(0) }, "group");
      // The same kind of request, recorded for another group, stays open: nothing reads g's list for it.
      write(t.deps, () => {
        t.h.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) SELECT 'h', revision, graph_version, body FROM groups WHERE id='g'").run();
        const { allowances: _dropped, ...hBody } = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='h'").get()!.body));
        t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='h'").run(JSON.stringify(hBody));
        flag(t, "run-h/orca-criteria", "task", "h");
      });
      write(t.deps, () => { applyDecisionAllowances(t.h.store, "g"); applyDecisionAllowances(t.h.store, "h"); });
      expect(state(t, "run-h/orca-criteria")).toBe("flagged");
      expect(groupBody(t).allowances).toHaveLength(1);
    } finally { await t.h.dispose(); }
  });

  it("refuses a request that is not this group's or not open", async () => {
    const { t, p } = await world(); try {
      const missing = await allow(t, { kind: "flagged-decision", decisionId: "run-nope/agent-0" }, "group");
      expect("error" in missing && missing.error.code).toBe("flagged-decision-not-found");
      await allow(t, { kind: "flagged-decision", decisionId: p(2) }, "one");
      const twice = await allow(t, { kind: "flagged-decision", decisionId: p(2) }, "one");
      expect("error" in twice && twice.error.code).toBe("no-op-command");
      const notBlocked = await allow(t, { kind: "path", runId: t.h.store.db.prepare("SELECT id FROM runs LIMIT 1").get()!.id as string }, "group");
      expect("error" in notBlocked && notBlocked.error).toMatchObject({ code: "allowance-request-invalid" });
    } finally { await t.h.dispose(); }
  });
});
