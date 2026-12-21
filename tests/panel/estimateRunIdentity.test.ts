import { describe, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D2 (review B3): a retired estimate's run stays readable in
 * the group view without the `estimates` table (migration 29 drops it) -- its identity is checked by what the run itself
 * carries. The run is a claimed work run's row rewritten as an older Orca's estimate run (inactive); the store has no
 * estimates table (migration 29).
 */
const ZERO = { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 };
async function withEstimateRun() {
  const h = await webFixture(profileSnapshot());
  const service = new WebControlService(h.deps);
  await service.confirm(h.command("confirm", await h.confirmPayload()));
  await service.start(h.command("start", {}));
  const claimed = await deliverScheduledStart({ store: h.store, profileRouter: h.deps.profileRouter, admissionGate: h.deps.admissionGate }, "g");
  if (claimed.kind !== "claimed") throw new Error(JSON.stringify(claimed));
  const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(claimed.runId)!.body));
  const runId = "run-estimate-old";
  const estimateRun = { ...work, runId, phase: "estimate", taskId: null, estimateId: "estimate-1", workItemId: "estimate-1", claimOrdinal: null, handoffProfile: null,
    executionProfile: { ...work.executionProfile, workKind: "budget-estimate" }, grant: { ...work.grant, handoff: ZERO }, remaining: { ...work.remaining, handoff: ZERO }, state: "settled-restartable" };
  const write = (body: { workItemId: string }) => h.store.db.prepare("INSERT OR REPLACE INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g',?,1,0,?)").run(runId, body.workItemId, JSON.stringify(body));
  write(estimateRun);
  // Migration 29 dropped the table (spec 2026-12-21 D3). mutation: read the estimates table again for an estimate run (or
  // any group read) -> "no such table", red
  expect(h.store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='estimates'").get()).toBeUndefined();
  return { h, runId, estimateRun, write };
}

describe("a retired estimate's run in the group view (spec 2026-12-21 D2, review B3)", () => {
  it("is listed without the estimates table, with no output bound", async () => {
    const { h, runId } = await withEstimateRun();
    try {
      const view = readControlGroup(h.store, "epoch", "g");
      expect(view.unreadableRuns ?? []).toEqual([]);
      const run = view.runs.find((entry) => entry.runId === runId)!;
      expect(run).toMatchObject({ runId, phase: "estimate" });
      expect(Object.hasOwn(run, "outputBound")).toBe(false);
    } finally { await h.dispose(); }
  });

  // mutation: drop any one identity condition in controlViews.ts's estimate branch -> that tampered run is listed, red
  it.each([
    ["a task id", { taskId: "a" }],
    ["no estimate id", { estimateId: null }],
    ["a claim ordinal", { claimOrdinal: 1 }],
    ["a work item that is not its estimate", { workItemId: "estimate-2" }],
    ["a task work kind", { executionProfile: "task" }],
    ["a handoff grant", { handoff: true }],
  ] as const)("is named unreadable when it carries %s", async (_label, patch) => {
    const { h, runId, estimateRun, write } = await withEstimateRun();
    try {
      const tampered: Record<string, unknown> = { ...estimateRun };
      if ("taskId" in patch) tampered.taskId = patch.taskId;
      if ("estimateId" in patch) tampered.estimateId = patch.estimateId;
      if ("claimOrdinal" in patch) tampered.claimOrdinal = patch.claimOrdinal;
      if ("workItemId" in patch) tampered.workItemId = patch.workItemId;
      if ("executionProfile" in patch) tampered.executionProfile = { ...estimateRun.executionProfile, workKind: patch.executionProfile };
      if ("handoff" in patch) {
        const one = { ...ZERO, tokens: 1 };
        tampered.grant = { ...estimateRun.grant, handoff: one };
        tampered.remaining = { ...estimateRun.remaining, handoff: one };
      }
      write(tampered as { workItemId: string });
      const view = readControlGroup(h.store, "epoch", "g");
      expect(view.runs.map((entry) => entry.runId)).not.toContain(runId);
      expect(view.unreadableRuns).toEqual([expect.objectContaining({ runId, reason: `run-estimate-identity:${runId}` })]);
    } finally { await h.dispose(); }
  });
});
