// #644 (2026-12-08): what installationStreaks (quotaRest.ts, read by every pump pass's failover and quota-probe steps)
// costs as finished runs accumulate. Run: BENCH_SIZES=0,4000,20000 node --import tsx docs/research/2026-12-08-quota-streak-cost.mts
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { installationStreaks } from "../../src/control/quotaRest.js";

const sizes = (process.env.BENCH_SIZES ?? "0,4000,20000").split(",").map(Number);
const rounds = Number(process.env.BENCH_ROUNDS ?? 9);
const q = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length / 2) - 1]!;
for (const runs of sizes) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-streak-bench-")));
  const store = await openControlStore({ stateDir: join(root, "state") });
  try {
    store.db.exec("PRAGMA foreign_keys=OFF");
    store.transaction(() => {
      const insert = store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)");
      for (let i = 0; i < runs; i++) {
        // Mostly successes on three installations, a quota failure every 50th run.
        const quota = i % 50 === 49;
        insert.run(`run-${i}`, `g-${i}`, "t", JSON.stringify({ agent: { agent: `inst-${i % 3}` }, endedAt: 1_000 + i,
          drive: quota ? { outcome: "failed", failureCause: { cause: "quota", detail: null } } : { outcome: "succeeded" } }));
      }
    });
    store.db.exec("PRAGMA foreign_keys=ON");
    const answer = JSON.stringify([...installationStreaks(store)].sort());
    const samples: number[] = [];
    for (let i = 0; i < rounds; i++) { const t = performance.now(); installationStreaks(store); samples.push(performance.now() - t); }
    console.log(JSON.stringify({ runs, p50ms: +q(samples).toFixed(2), answerHash: answer.length }));
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
}
