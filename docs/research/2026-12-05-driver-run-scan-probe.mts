/**
 * #649 qualification probe: cost of the per-round driver candidate scan as finished-run history grows.
 * Read-only with respect to product code; creates its own temporary control store.
 *
 * Run: d=$(mktemp -d /tmp/tsxrun.XXXXXX); TMPDIR="$d" ./node_modules/.bin/tsx docs/research/2026-12-05-driver-run-scan-probe.mts
 * A private TMPDIR is required: a stale root-owned /tmp/tsx-501 makes tsx fail with EACCES.
 * Environment: RUN_HISTORY (finished runs to seed, default 2000), SAMPLES (default 20).
 * Measured on v24.22.3 / Darwin arm64 (2026-12-05): 200 rows p50 0.138 ms; 2k 1.07 ms; 10k 5.25 ms; 40k 33.5 ms p50 / 85.0 ms p95.
 * The plan is a full SCAN of `runs`; cost is linear in total run history, not in active work.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../src/control/store.js";

const history = Number(process.env.RUN_HISTORY ?? 2000);
const samples = Number(process.env.SAMPLES ?? 20);
const root = mkdtempSync(join(tmpdir(), "orca-driver-scan-"));
const store = await openControlStore({ stateDir: join(root, "state") });

const insertGroup = store.db.prepare("INSERT INTO groups(id,revision,graph_version,projection_seq,body) VALUES (?,1,1,0,?)");
const insertRun = store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)");

store.transaction(() => {
  insertGroup.run("g-live", JSON.stringify({ groupId: "g-live", status: "running" }));
  for (let i = 0; i < 5; i++) {
    insertRun.run(`run-live-${i}`, "g-live", `w${i}`, JSON.stringify({ state: "accepted", phase: "work" }));
  }
  for (let i = 0; i < history; i++) {
    insertGroup.run(`g-${i}`, JSON.stringify({ groupId: `g-${i}`, status: "done" }));
    insertRun.run(`run-done-${i}`, `g-${i}`, "w", JSON.stringify({ state: "settled", phase: "work", drive: { cleanedUp: true, publishError: null } }));
  }
});

const scan = () => store.db.prepare(`SELECT id, body FROM runs WHERE json_extract(body,'$.state') IN ('starting','start-pending','accepted','unknown','collected','landed','reconciling')
  OR (json_extract(body,'$.state') IN ('settled','settled-failed') AND json_type(body,'$.drive') = 'object'
    AND (json_extract(body,'$.drive.cleanedUp') IS NOT 1 OR json_type(body,'$.drive.publishError') IS NOT 'null'
      OR json_extract(body,'$.operatorAcceptance.state') = 'pending'))
  ORDER BY id`).all();

const plan = store.db.prepare("EXPLAIN QUERY PLAN " + `SELECT id FROM runs WHERE json_extract(body,'$.state') IN ('accepted')`).all();
console.log(JSON.stringify({ history, plan }));
const times: number[] = [];
for (let i = -3; i < samples; i++) {
  const start = performance.now();
  const rows = scan();
  const elapsed = performance.now() - start;
  if (i === 0) console.log(JSON.stringify({ selected: rows.length, ids: rows.slice(0, 8).map((r) => String(r.id)) }));
  if (i >= 0) times.push(elapsed);
}
times.sort((a, b) => a - b);
console.log(JSON.stringify({ history, node: process.version, samples: times.length, p50Ms: times[Math.ceil(0.5 * times.length) - 1]!.toFixed(3), p95Ms: times[Math.ceil(0.95 * times.length) - 1]!.toFixed(3) }));
store.close();