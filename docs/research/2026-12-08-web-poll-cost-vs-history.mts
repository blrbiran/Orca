// #644 step 0 (session 2026-12-08 third round): what the Web's steady-state poll costs as retained history grows.
// No providers, no real store: a real panel app (tests/panel/fixtures/controlPanel.ts) over a temporary stateDir,
// one live imported group, and N archived groups. Every number is the HTTP answer the browser would get.
// Run: node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts
import assert from "node:assert/strict";
import { command, createHarness, GROUP } from "../../tests/panel/fixtures/controlPanel.js";
import { claudeCodexResolveAgent } from "../../tests/panel/fixtures/controlPanel.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import { terminalCounts } from "../../src/control/terminalCounts.js";
import { writeGroupBody } from "../../src/control/groupWrites.js";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

const sizes = (process.env.BENCH_SIZES ?? "0,2000,20000").split(",").map(Number);
// BENCH_INDEX=on: the boot reads through the verified membership projection (the setting on), after a full backfill.
const indexed = process.env.BENCH_INDEX === "on";
const rounds = Number(process.env.BENCH_ROUNDS ?? 9);
// #646e: BENCH_OPEN=n adds n more open (unarchived) groups, so the open read's per-tick cost is seen at a realistic count.
const open = Number(process.env.BENCH_OPEN ?? 0);
const emit = (entry: object) => console.log(JSON.stringify(entry));
const q = (values: number[], f: number) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * f) - 1]!;

emit({ node: process.version, platform: process.platform, rounds, indexed, open });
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
      for (let i = 0; i < open; i++) insert.run(`live-${String(i).padStart(6, "0")}`, JSON.stringify({ ...body, groupId: `live-${i}` }));
    });
    if (indexed) {
      let turns = 0;
      while (advanceGroupMembership(panel.store).kind !== "ready") assert.ok(++turns < 2_000);
      // #646e: the terminal-count lane (rows for facts that predate the set) finishes on later turns.
      for (let i = 0; i < 2_000 && panel.store.db.prepare("SELECT complete FROM derived_group_terminal_state").get()?.complete !== 1; i++) advanceGroupMembership(panel.store);
    }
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
      "open-groups-delta": `/api/control/open-groups?sinceChangeSeq=${seq}`,
      "chains": "/api/chains",
    };
    for (const [arm, path] of Object.entries(arms)) {
      await timed(path); await timed(path);
      const samples: Array<{ ms: number; bytes: number }> = [];
      for (let i = 0; i < rounds; i++) samples.push(await timed(path));
      const ms = samples.map(s => s.ms);
      emit({ archived, arm, p50ms: +q(ms, 0.5).toFixed(2), p95ms: +q(ms, 0.95).toFixed(2), bytes: samples[0]!.bytes });
    }
    // Open-deltas spec criterion 8 (2026-12-08 fourth round): the 2 s tick as the Web will send it, from a current
    // (changeSeq, generation) cursor. Each sample of a "moved" arm first makes its one journaled change, untimed.
    const openTick = async (cursor: { seq: number; gen: number }) => timed(`/api/control/open-groups?sinceChangeSeq=${cursor.seq}&generation=${cursor.gen}`);
    const openCold = await timed("/api/control/open-groups");
    let cursor = { seq: openCold.json.changeSeq!, gen: (openCold.json as { generation: number }).generation };
    const liveIds = panel.store.db.prepare("SELECT id FROM groups WHERE id LIKE 'live-%' ORDER BY id").all().map(r => String(r.id));
    const bodyOf = (id: string) => JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, unknown>;
    const deltaArms: Record<string, (i: number) => void> = {
      "open-delta-unchanged": () => {},
      "open-delta-one-open-change": (i) => { const id = liveIds[i % liveIds.length] ?? GROUP; writeGroupBody(panel.store, id, JSON.stringify({ ...bodyOf(id), benchNote: i })); },
      "open-delta-archive": (i) => { const id = liveIds[i % liveIds.length] ?? GROUP; const b = bodyOf(id); if (b.archived) delete b.archived; else b.archived = { at: 1, actor: "bench" }; writeGroupBody(panel.store, id, JSON.stringify(b)); },
    };
    const deltaRounds = Number(process.env.BENCH_DELTA_ROUNDS ?? 200);
    for (const [arm, change] of Object.entries(deltaArms)) {
      const ms: number[] = [];
      let withCounts = 0;
      for (let i = 0; i < deltaRounds + 2; i++) {
        change(i);
        const sample = await openTick(cursor);
        const json = sample.json as { changeSeq: number; generation: number; resetRequired: boolean; terminalCounts?: unknown };
        assert.equal(json.resetRequired, false, arm);
        cursor = { seq: json.changeSeq, gen: json.generation };
        if (json.terminalCounts !== undefined) withCounts += 1;
        if (i >= 2) ms.push(sample.ms);
      }
      emit({ archived, arm, p50ms: +q(ms, 0.5).toFixed(2), p95ms: +q(ms, 0.95).toFixed(2), withCounts, n: ms.length });
    }
    // One foreign commit (an unrelated table): the next tick resets and rebuilds the counts for the new generation.
    const rebuilds: number[] = [];
    for (let i = 0; i < 9; i++) {
      const foreign = new DatabaseSync(join(panel.store.stateDir, "control.sqlite"), { enableForeignKeyConstraints: false });
      try { foreign.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES ('bench-foreign',?)").run(String(i)); } finally { foreign.close(); }
      const sample = await openTick(cursor);
      const json = sample.json as { changeSeq: number; generation: number; resetRequired: boolean };
      assert.equal(json.resetRequired, true);
      cursor = { seq: json.changeSeq, gen: json.generation };
      rebuilds.push(sample.ms);
    }
    emit({ archived, arm: "open-after-foreign-commit (reset + count rebuild)", p50ms: +q(rebuilds, 0.5).toFixed(2), p95ms: +q(rebuilds, 0.95).toFixed(2) });
    // #646e: the terminal chips' counts alone, in-process (no HTTP), through the same mode the route uses.
    const mode = indexed ? "verified-membership-snapshot" as const : undefined;
    const counts: number[] = [];
    for (let i = 0; i < rounds + 2; i++) {
      const started = performance.now();
      readOnlySnapshot(panel.store, () => terminalCounts(panel.store, mode));
      if (i >= 2) counts.push(performance.now() - started);
    }
    emit({ archived, arm: "terminal-counts", p50ms: +q(counts, 0.5).toFixed(2), p95ms: +q(counts, 0.95).toFixed(2) });
  } finally { await h.dispose(); }
}
