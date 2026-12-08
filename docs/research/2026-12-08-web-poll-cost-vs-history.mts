// #644 step 0 (session 2026-12-08 third round): what the Web's steady-state poll costs as retained history grows.
// No providers, no real store: a real panel app (tests/panel/fixtures/controlPanel.ts) over a temporary stateDir,
// one live imported group, and N archived groups. Every number is the HTTP answer the browser would get.
// Run: node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts
import assert from "node:assert/strict";
import { command, createHarness, GROUP } from "../../tests/panel/fixtures/controlPanel.js";
import { claudeCodexResolveAgent } from "../../tests/panel/fixtures/controlPanel.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";

const sizes = (process.env.BENCH_SIZES ?? "0,2000,20000").split(",").map(Number);
// BENCH_INDEX=on: the boot reads through the verified membership projection (the setting on), after a full backfill.
const indexed = process.env.BENCH_INDEX === "on";
const rounds = Number(process.env.BENCH_ROUNDS ?? 9);
const emit = (entry: object) => console.log(JSON.stringify(entry));
const q = (values: number[], f: number) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * f) - 1]!;

emit({ node: process.version, platform: process.platform, rounds, indexed });
for (const archived of sizes) {
  const h = createHarness();
  try {
    const paths = await h.workspace();
    const panel = await h.boot("bench-epoch", paths, { resolveAgent: claudeCodexResolveAgent, ...(indexed ? { openMembershipRead: "verified-membership-snapshot" as const } : {}) });
    const imported = await command(panel, "/api/control/groups/import-plan", { commandId: "import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    assert.ok(imported.status === 200 || imported.status === 201, JSON.stringify(imported.body));
    // Archived history: the live group's own body, archived, under N ids (same plan hash; owner checks may make some
    // unreadable -- either way each is one group the cold reader walks).
    const body = JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body));
    panel.store.transaction(() => {
      const insert = panel.store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)");
      for (let i = 0; i < archived; i++) {
        const id = `old-${String(i).padStart(6, "0")}`;
        insert.run(id, JSON.stringify({ ...body, groupId: id, archived: { at: 1, actor: "fixture" } }));
        // Retained history is not only group rows: each archived group keeps a work item and a finished run.
        panel.store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,1,?)").run(id, "a", JSON.stringify({ status: "done", kind: "task", taskId: "a" }));
        panel.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)").run(`run-${id}`, id, "a", JSON.stringify({ phase: "work", state: "succeeded" }));
      }
    });
    if (indexed) { let turns = 0; while (advanceGroupMembership(panel.store).kind !== "ready") assert.ok(++turns < 2_000); }
    const timed = async (path: string) => {
      const started = performance.now();
      const res = await panel.session.fetch(path);
      const text = await res.text();
      assert.equal(res.status, 200, `${path}: ${text.slice(0, 200)}`);
      return { ms: performance.now() - started, bytes: text.length, json: JSON.parse(text) as { changeSeq?: number; groups?: unknown[] } };
    };
    const cold = await timed("/api/control/summary");
    const seq = cold.json.changeSeq!;
    const overviewCold = await timed("/api/control/overview");
    const oseq = overviewCold.json.changeSeq!;
    const arms: Record<string, string> = {
      "summary-cold": "/api/control/summary",
      "summary-delta": `/api/control/summary?sinceChangeSeq=${seq}`,
      "overview-cold": "/api/control/overview",
      "overview-delta": `/api/control/overview?sinceChangeSeq=${oseq}`,
      "recovery": "/api/control/recovery",
      "open-groups-cold": "/api/control/open-groups",
      "chains": "/api/chains",
    };
    for (const [arm, path] of Object.entries(arms)) {
      await timed(path); await timed(path);
      const samples: Array<{ ms: number; bytes: number }> = [];
      for (let i = 0; i < rounds; i++) samples.push(await timed(path));
      const ms = samples.map(s => s.ms);
      emit({ archived, arm, p50ms: +q(ms, 0.5).toFixed(2), p95ms: +q(ms, 0.95).toFixed(2), bytes: samples[0]!.bytes });
    }
  } finally { await h.dispose(); }
}
