import { StatementSync } from "node:sqlite";
import { afterAll, describe, expect, it, vi } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { bindMembershipRead } from "../../src/control/groupMembershipProjection.js";
import { projectTargets } from "../../src/control/checks/pass.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { acceptGroups } from "../../src/control/groupAcceptance.js";
import { acceptDeliveries } from "../../src/control/deliveredAcceptance.js";
import { integratePendingGroups } from "../../src/control/integrationPass.js";
import { watchLandings } from "../../src/control/landingWatch.js";
import { markGroupsDone } from "../../src/control/groupDone.js";
import { refreshHistoryAcceptance } from "../../src/control/historyAcceptance.js";
import { reviewRequirements } from "../../src/control/requirementReview.js";
import { claudeCodexResolveAgent, command, createHarness, GROUP, type Panel } from "./fixtures/controlPanel.js";

/**
 * #644 (2026-12-08 third round): one orchestration pump pass read every group ever made. Measured with
 * docs/research/2026-12-08-pump-pass-cost-vs-history.mts at 4,000 archived groups that keep their orchestration row
 * (nothing deletes it): 708 ms per pass, of which systemDebugPass 605 ms (six candidate scans, each parsing every
 * orchestration row and re-reading the group to skip it as archived) and autoStart 75 ms (every body parsed to find the
 * few unstarted groups). With the membership projection read, the pass is 35 ms.
 *
 * Criterion by query plan (row work), not statement counts: with the projection read, no statement the pass runs scans
 * `groups` or `group_orchestration`; autoStart's candidate read is served by the unstarted partial index either way.
 */
const h = createHarness();
afterAll(() => h.dispose());

async function panelWithHistory(archived: number, read: boolean): Promise<Panel> {
  const panel = await h.boot("scan-scope", await h.workspace(), { resolveAgent: claudeCodexResolveAgent, ...(read ? { openMembershipRead: "verified-membership-snapshot" as const } : {}) });
  const imported = await command(panel, "/api/control/groups/import-plan", { commandId: "import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
  expect(imported.status).toBeLessThan(300);
  const body = JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body));
  panel.store.transaction(() => {
    for (let i = 0; i < archived; i++) {
      const id = `old-${String(i).padStart(4, "0")}`;
      panel.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)").run(id, JSON.stringify({ ...body, groupId: id, status: "done", archived: { at: 1, actor: "fixture" } }));
      panel.store.db.prepare("INSERT INTO group_orchestration(group_id,body) VALUES (?,?)").run(id, JSON.stringify({ mode: "run", confirmRevision: 1, confirmedAt: 1, startedRevision: 2, refusal: null }));
    }
  });
  if (read) for (let i = 0; i < 64; i++) if (advanceGroupMembership(panel.store).kind === "ready") break;
  return panel;
}

async function plansOf(panel: Panel, pass: () => Promise<unknown>): Promise<string[]> {
  const plans: string[] = [];
  const all = StatementSync.prototype.all, get = StatementSync.prototype.get;
  const record = function (this: StatementSync, args: unknown[]) {
    if (this.sourceSQL.startsWith("EXPLAIN")) return;
    try { for (const row of panel.store.db.prepare(`EXPLAIN QUERY PLAN ${this.sourceSQL}`).all(...(args as never[]))) plans.push(String(row.detail)); }
    catch { /* a statement whose parameters are named; not one of the scans this file is about */ }
  };
  vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) { record.call(this, args); return all.apply(this, args as never); } as never);
  vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (this: StatementSync, ...args: unknown[]) { record.call(this, args); return get.apply(this, args as never); } as never);
  try { await pass(); } finally { vi.restoreAllMocks(); }
  return plans;
}
// A scan through a partial index is bounded by what the index holds; a bare SCAN of these tables reads all of history.
const historyScans = (plans: string[]) => plans.filter((detail) => /^SCAN (groups|group_orchestration|g|o)$/.test(detail));

describe("the pump's candidate scans do not walk retained history (#644)", () => {
  it("systemDebugPass, the integration-conflict pass and the automatic confirm read only unmarked groups when the projection is read", async () => {
    const panel = await panelWithHistory(40, true);
    const plans = await plansOf(panel, async () => { await panel.service.systemDebugPass(); await panel.service.autoResolveIntegrationConflicts(); await panel.service.autoConfirmUnlimitedPass(); });
    expect(plans.length).toBeGreaterThan(0);
    expect(historyScans(plans)).toEqual([]);
  });

  it("autoStart reads unstarted orchestration rows through their partial index, projection or not", async () => {
    const panel = await panelWithHistory(40, false);
    const plans = await plansOf(panel, () => panel.service.autoStart());
    expect(plans.some((detail) => detail.includes("group_orchestration_unstarted"))).toBe(true);
    expect(historyScans(plans)).toEqual([]);
  });

  // The driver's round (executionDriver.ts) runs these on a timer; each read every group body.
  it("the driver round's acceptance and requirement-review passes read only unmarked groups when the projection is read", async () => {
    const panel = await panelWithHistory(40, true);
    const deps = { store: panel.store, stopped: () => false } as never;
    const plans = await plansOf(panel, async () => { await acceptGroups(deps, new Map()); await reviewRequirements(deps); });
    expect(plans.length).toBeGreaterThan(0);
    expect(historyScans(plans)).toEqual([]);
  });

  it("the done and history-acceptance passes hand JavaScript only the rows they can act on", async () => {
    const panel = await panelWithHistory(40, false);
    const returned: number[] = [];
    const all = StatementSync.prototype.all;
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      const rows = all.apply(this, args as never);
      if (/FROM groups/.test(this.sourceSQL) && /ORDER BY (rowid|id)\s*$/.test(this.sourceSQL.trim())) returned.push(rows.length);
      return rows;
    } as never);
    try { markGroupsDone(panel.store); await refreshHistoryAcceptance({ store: panel.store } as never); }
    finally { vi.restoreAllMocks(); }
    // 41 groups: the live draft and 40 archived done ones -- none has a plan in review/running/ready or a local delivery.
    expect(returned).toEqual([0, 0]);
  });

  it("markGroupsDone reads its candidates through their partial index, projection or not", async () => {
    const panel = await panelWithHistory(40, false);
    const plans = await plansOf(panel, async () => { markGroupsDone(panel.store); });
    expect(plans.some((detail) => detail.includes("groups_done_candidates"))).toBe(true);
    expect(historyScans(plans)).toEqual([]);
  });

  it("project targets stay identical when the membership read stops scanning archived history (#672)", async () => {
    const panel = await panelWithHistory(40, true);
    const update = panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.integration',json(?)) WHERE id=?");
    const scheme = (target: string) => JSON.stringify(newGroupIntegration({ delivery: "local", trigger: "group", method: "merge", target }));
    update.run(scheme("live-target"), GROUP);
    update.run(scheme("archived-target"), "old-0000");
    // A dirty archived row must be excluded; an off reader is the independent comparison arm.
    bindMembershipRead(panel.store, undefined);
    expect(projectTargets(panel.store, "repo")).toEqual(["live-target"]);
    bindMembershipRead(panel.store, () => "verified-membership-snapshot");
    const plans = await plansOf(panel, async () => expect(projectTargets(panel.store, "repo")).toEqual(["live-target"]));
    expect(plans.length).toBeGreaterThan(0);
    expect(historyScans(plans)).toEqual([]);
    panel.store.db.prepare("UPDATE groups SET body=json_remove(body,'$.archived') WHERE id='old-0000'").run();
    expect(projectTargets(panel.store, "repo")).toEqual(["archived-target", "live-target"]);
  });

  it("markGroupsDone does not hand archived review rows to JavaScript when membership is read (#674)", async () => {
    const panel = await panelWithHistory(40, true);
    panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','review')").run();
    expect(panel.store.db.prepare("SELECT COUNT(*) AS n FROM groups WHERE json_extract(body,'$.status')='review'").get()?.n).toBe(41);
    const returned: string[] = [];
    const all = StatementSync.prototype.all;
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      const rows = all.apply(this, args as never);
      if (this.sourceSQL.includes("INDEXED BY groups_done_candidates")) returned.push(...rows.map((row) => String(row.id)));
      return rows;
    } as never);
    try { panel.store.transaction(() => markGroupsDone(panel.store)); }
    finally { vi.restoreAllMocks(); }
    expect(returned).toEqual([GROUP]);
  });

  it("landing watch and delivered acceptance read unmarked groups plus an archived one whose check is in flight", async () => {
    const panel = await panelWithHistory(40, true);
    const deps = { store: panel.store, stopped: () => false, write: (fn: () => void) => panel.store.transaction(fn) } as never;
    const read: string[] = [];
    const all = StatementSync.prototype.all;
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      const rows = all.apply(this, args as never);
      if (/^SELECT id, body FROM groups WHERE/.test(this.sourceSQL)) read.push(...rows.map((row) => String(row.id)));
      return rows;
    } as never);
    // An unsettled check on an archived group: each pass must still see that group (to settle or abort the check).
    const pending = () => ({ settled: null, tip: "t", controller: new AbortController() });
    const landing = new Map([["old-0007", pending()]]), delivered = new Map([["delivered:old-0011", pending()]]);
    try { await watchLandings(deps, landing as never); await acceptDeliveries(deps, delivered as never); }
    finally { vi.restoreAllMocks(); }
    expect(read.filter((id) => id.startsWith("old-")).sort()).toEqual(["old-0007", "old-0011"]);
    expect(read.filter((id) => id === GROUP)).toEqual([GROUP, GROUP]);
    // The archived group's unsettled delivered check is aborted and dropped, as before the narrowing.
    expect(delivered.size).toBe(0);
  });

  it("the integration pass finds resolving groups through their partial index, projection or not", async () => {
    const panel = await panelWithHistory(40, false);
    panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.integration',json('{\"state\":\"resolving\"}')) WHERE id='old-0003'").run();
    // What the index holds, read outside the recorder so only the pass's own plans are inspected below.
    const seen = panel.store.db.prepare("SELECT id FROM groups INDEXED BY groups_integration_resolving WHERE CASE WHEN json_valid(body) THEN json_extract(body,'$.integration.state')='resolving' ELSE 0 END").all().map((row) => String(row.id));
    const deps = { store: panel.store, stopped: () => true } as never; // stopped: the pass returns after its resolving read
    const plans = await plansOf(panel, () => integratePendingGroups(deps));
    expect(seen).toEqual(["old-0003"]);
    expect(plans.some((detail) => detail.includes("groups_integration_resolving"))).toBe(true);
    expect(historyScans(plans)).toEqual([]);
  });
});
