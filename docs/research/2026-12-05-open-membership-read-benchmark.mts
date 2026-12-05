// #644 candidate qualification. No providers, panel service, or real store.
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { insertClarifyingGroup, newRound, writeRound } from "../../src/control/requirementRecords.js";
import { openControlStore, readOnlySnapshot } from "../../src/control/store.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { clarifyingInput } from "../../tests/control/fixtures/requirement.js";
import { CLASSIFICATION, ROUND_TWO } from "../../tests/control/fixtures/requirementOutputs.js";
import { classifyClarifyOutput } from "../../src/control/requirementClarify.js";

const historySizes = [0, 500, 20_000];
const requirementId = "0123456789abcdef0123456789abcdef";
const clarification = classifyClarifyOutput({ ...ROUND_TWO, slug: "markdown-export", classification: CLASSIFICATION }, { roundNo: 1, requirementId, earlierQuestionIds: [] });
assert.ok(clarification.ok);
const now = Date.UTC(2026, 11, 5);
const root = await realpath(await mkdtemp(join(tmpdir(), "orca-member-bench-")));
const emit = (entry: object) => console.log(JSON.stringify(entry));
const fullSnapshot = "verified-membership-snapshot";
const rounds = 15;
function quantile(values: number[], fraction: number): number {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]!;
}

emit({ node: process.version, platform: process.platform, root, rounds, warmups: 3 });
for (const historical of historySizes) {
  const store = await openControlStore({ stateDir: join(root, String(historical)), now: () => now });
  const { db } = store;
  try {
    store.transaction(() => {
      for (const groupId of ["live-1", "live-2", "live-3"]) {
        insertClarifyingGroup(store, clarifyingInput(groupId));
        db.prepare("UPDATE groups SET revision=1 WHERE id=?").run(groupId);
        writeRound(store, groupId, { ...newRound(1), state: "awaiting-answers", result: clarification.result });
      }
      const insert = db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,0,1,?)");
      for (let i = 0; i < historical; i++) {
        const id = `old-${String(i).padStart(5, "0")}`;
        insert.run(id, JSON.stringify({ groupId: id, status: "done", archived: { at: now, actor: "fixture" } }));
      }
    });
    const writingStart = performance.now();
    let turns = 0;
    do {
      assert.ok(++turns < 1_000, "backfill failed to converge");
      const result = advanceGroupMembership(store);
      assert.notEqual(result.kind, "refused", JSON.stringify(result));
      if (result.kind === "ready") break;
    } while (true);
    const backfillMs = performance.now() - writingStart;

    const read = (indexed: boolean) => readOnlySnapshot(store, () => {
      const cache = new Map();
      const { summary, groupIds, removedGroupIds } = readOpenGroupSummary(store, "fixture", null, cache, indexed ? fullSnapshot : undefined);
      const overview = readControlOverview(store, "fixture", null, cache, undefined, { groupIds, changeSeq: summary.changeSeq });
      return JSON.stringify({ summary, groupIds, removedGroupIds, overview });
    });
    const baseline = read(false);
    assert.equal(read(true), baseline);
    const summary = JSON.parse(baseline).summary;
    assert.equal(summary.groups.length, 3, JSON.stringify(summary.unreadable));
    for (let i = 0; i < 3; i++) { read(false); read(true); }
    const measure = (indexed: boolean) => {
      const started = performance.now();
      const cpu = process.cpuUsage();
      assert.equal(read(indexed), baseline);
      const usage = process.cpuUsage(cpu);
      return { ms: performance.now() - started, cpuUs: usage.user + usage.system, rssBytes: process.memoryUsage.rss() };
    };
    const arms = [[], []] as Array<Array<ReturnType<typeof measure>>>;
    for (let i = 0; i < rounds; i++) {
      for (const indexed of i % 2 ? [true, false] : [false, true]) arms[Number(indexed)]!.push(measure(indexed));
    }
    const projectionSql = db.prepare;
    const candidateQueries: { mode: string; sql: string }[] = [];
    db.prepare = function(sql) {
      if (sql.includes("AS mark") || sql.includes("AS m JOIN main.groups")) candidateQueries.push({ mode: sql.includes("AS mark") ? "live-scan" : "indexed", sql });
      return projectionSql.call(db, sql);
    };
    try { read(false); read(true); }
    finally { db.prepare = projectionSql; }
    for (const [i, samples] of arms.entries()) {
      const label = ["live-scan", "indexed"][i];
      const statement = candidateQueries.find(row => row.mode === label)?.sql;
      assert.ok(statement, `candidate query not observed for ${label}`);
      emit({ historical, live: 3, mode: label, backfillMs, turns, resultBytes: Buffer.byteLength(baseline),
        p50Ms: quantile(samples.map(s => s.ms), 0.5), p95Ms: quantile(samples.map(s => s.ms), 0.95),
        cpuP50Us: quantile(samples.map(s => s.cpuUs), 0.5), rssHighBytes: Math.max(...samples.map(s => s.rssBytes)),
        candidateRows: db.prepare(statement).all().length,
        candidatePlan: db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all().map(row => row.detail),
      });
    }
  } finally { store.close(); }
}
