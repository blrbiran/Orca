// #644 (2026-12-08 third round, follow-up): what one orchestration pump pass costs as retained history grows. A real
// WebControlService over a temporary store (tests/panel/fixtures/controlPanel.ts), one live imported group plus N
// archived copies of its body, each with a work item and a finished run. Pass steps and the target query are timed separately.
// Run: VITEST=1 node --import tsx docs/research/2026-12-08-pump-pass-cost-vs-history.mts
import assert from "node:assert/strict";
import { projectTargets } from "../../src/control/checks/pass.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { publishPending } from "../../src/control/projection.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { acceptGroups } from "../../src/control/groupAcceptance.js";
import { acceptDeliveries } from "../../src/control/deliveredAcceptance.js";
import { watchLandings } from "../../src/control/landingWatch.js";
import { markGroupsDone } from "../../src/control/groupDone.js";
import { refreshHistoryAcceptance } from "../../src/control/historyAcceptance.js";
import { reviewRequirements } from "../../src/control/requirementReview.js";
import { archiveAdmission } from "../../src/control/driverCore.js";
import { command, createHarness, GROUP, claudeCodexResolveAgent } from "../../tests/panel/fixtures/controlPanel.js";

const sizes = (process.env.BENCH_SIZES ?? "0,20000").split(",").map(Number);
const rounds = Number(process.env.BENCH_ROUNDS ?? 5);
const indexed = process.env.BENCH_INDEX === "on";
const q = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
console.log(JSON.stringify({ node: process.version, rounds, indexed }));
for (const archived of sizes) {
  const h = createHarness();
  try {
    const panel = await h.boot("bench", await h.workspace(), { resolveAgent: claudeCodexResolveAgent, ...(indexed ? { openMembershipRead: "verified-membership-snapshot" as const } : {}) });
    const imported = await command(panel, "/api/control/groups/import-plan", { commandId: "import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    assert.ok(imported.status < 300, JSON.stringify(imported.body));
    const body = JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body));
    panel.store.transaction(() => {
      const insert = panel.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)");
      for (let i = 0; i < archived; i++) {
        const id = `old-${String(i).padStart(6, "0")}`;
        insert.run(id, JSON.stringify({ ...body, groupId: id, status: "done", archived: { at: 1, actor: "fixture" } }));
        panel.store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,1,?)").run(id, "a", JSON.stringify({ status: "done", kind: "task", taskId: "a" }));
        panel.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)").run(`run-${id}`, id, "a", JSON.stringify({ phase: "work", state: "succeeded" }));
        // A finished group keeps its orchestration row (nothing deletes it): mode run, started.
        panel.store.db.prepare("INSERT INTO group_orchestration(group_id,body) VALUES (?,?)").run(id, JSON.stringify({ mode: "run", confirmRevision: 1, confirmedAt: 1, startedRevision: 2, refusal: null }));
      }
    });
    function finishMembershipBackfill() {
      let turns = 0;
      while (advanceGroupMembership(panel.store).kind !== "ready") assert.ok(++turns < 2_000);
    }
    if (indexed) finishMembershipBackfill();
    // The panel fixture doesn't supply a repository resolver. A no-op checks pass cannot count toward the pass total.
    console.log(JSON.stringify({ archived, step: "checksPass", skipped: "fixture has no repository resolver" }));
    const s = panel.service;
    const steps: Record<string, () => Promise<unknown> | unknown> = {
      systemDebugPass: () => s.systemDebugPass(),
      autoConfirmUnlimitedPass: () => s.autoConfirmUnlimitedPass(),
      autoStart: () => s.autoStart(),
      autoResolveIntegrationConflicts: () => s.autoResolveIntegrationConflicts(),
      publishPending: () => publishPending(panel.store, archiveAdmission({ admissionGate: panel.stopDeps.admissionGate })),
      // The driver's timed round (executionDriver.ts), the passes that read every group.
      "driver:acceptGroups": () => acceptGroups({ store: panel.store, stopped: () => false } as never, new Map()),
      "driver:reviewRequirements": () => reviewRequirements({ store: panel.store, stopped: () => false } as never),
      "driver:markGroupsDone": () => markGroupsDone(panel.store),
      "driver:refreshHistoryAcceptance": () => refreshHistoryAcceptance({ store: panel.store } as never),
      "driver:watchLandings": () => watchLandings({ store: panel.store, stopped: () => false } as never, new Map()),
      "driver:acceptDeliveries": () => acceptDeliveries({ store: panel.store, stopped: () => false } as never, new Map()),
    };
    let total = 0;
    for (const [name, run] of Object.entries(steps)) {
      const samples: number[] = [];
      for (let r = 0; r < rounds; r++) {
        const started = performance.now();
        try { await run(); } catch (error) { samples.push(-1); console.log(JSON.stringify({ archived, name, error: String(error).slice(0, 160) })); break; }
        samples.push(performance.now() - started);
      }
      const ms = +q(samples).toFixed(2);
      total += Math.max(0, ms);
      console.log(JSON.stringify({ archived, step: name, p50ms: ms }));
    }
    console.log(JSON.stringify({ archived, passTotalMs: +total.toFixed(1) }));

    // Add contrasting targets after the pass measurements so history acceptance keeps its original fixture workload.
    const integration = (target: string) => JSON.stringify(newGroupIntegration({ delivery: "local", trigger: "group", method: "merge", target }));
    panel.store.transaction(() => {
      const update = panel.store.db.prepare("UPDATE groups SET body=json_set(body,'$.integration',json(CASE WHEN id=? THEN ? ELSE ? END))");
      assert.equal(update.run(GROUP, integration("live-target"), integration("archived-target")).changes, archived + 1);
    });
    if (indexed) finishMembershipBackfill();
    const targetSamples: number[] = [];
    for (let r = 0; r < rounds; r++) {
      const started = performance.now();
      const targets = projectTargets(panel.store, "repo");
      targetSamples.push(performance.now() - started);
      assert.deepEqual(targets, ["live-target"]);
    }
    console.log(JSON.stringify({ archived, step: "projectTargets", targets: 1, p50ms: +q(targetSamples).toFixed(2) }));
  } finally { await h.dispose(); }
}
