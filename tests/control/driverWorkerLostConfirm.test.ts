import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import type { ExecutionPort, ExecutionReport } from "../../src/control/executionPort.js";
import { driverHarness } from "./fixtures/driverHarness.js";

// Worker-lost recovery spec §5.1 "a live worker is never settled" (#273). ccloop's collect reads the candidate, its stop
// proof and the launch before it asks whether the worker is alive. A worker that ends normally in between -- writes its
// candidate, seals, releases its lease and exits -- is reported `lost` beside a snapshot with no candidate. Seen as the
// intermittent red of workerLostE2E "never asks ccloop to settle a run whose worker is alive" under load, and every time
// with a delay injected before ccloop's liveness check. Orca then asked ccloop to settle a run that ended by itself and
// recorded a `worker-lost` activity on a run that succeeded. A dead worker writes nothing more, so Orca settles only when
// a collect started after the verdict still reports an actionable lost worker.

const lost = { state: "lost" as const, reason: "owner pid 1 does not exist" };
type Rewrite = (report: ExecutionReport, call: number, settles: number) => ExecutionReport;

/** The synthetic ccloop with its collect answers rewritten, counting Orca's settle-lost-worker calls. */
async function lostWorkerHarness(rewrite: Rewrite) {
  let calls = 0, settles = 0;
  const wrapPort = (port: ExecutionPort): ExecutionPort => ({
    ...port,
    collect: async (...args: Parameters<ExecutionPort["collect"]>) => rewrite(await port.collect(...args), ++calls, settles),
    settleLostWorker: async () => { settles += 1; return { candidate: null }; },
  } as unknown as ExecutionPort);
  const t = await driverHarness([{ taskId: "a" }], { wrapPort });
  const activity = (kind: string) => readGroupActivity(t.h.store, "g", 100).filter((row) => row.kind === kind);
  return { t, settles: () => settles, activity };
}

describe("Orca settles a worker ccloop reported lost only when a later collect confirms it (#273)", () => {
  it("a worker that ended by itself while collect was reading is not settled; its own success lands", async () => {
    // The first collect is the stale one: no candidate and no terminal (read while the worker ran), `lost` (asked after it exited).
    const { t, settles, activity } = await lostWorkerHarness((report, call) => call === 1 ? { ...report, candidate: null, terminal: null, worker: lost } : report);
    try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).drive?.outcome != null);
      // mutation: settleLostWorker acts on the first report (no confirming collect) -> one settle call and a worker-lost activity, red
      expect(settles()).toBe(0);
      expect(activity("worker-lost")).toEqual([]);
      expect(t.body(runId).drive.outcome).toBe("succeeded");
    } finally { await t.h.dispose(); }
  });

  it("a worker every collect reports lost is settled once, with its worker-lost activity", async () => {
    // Until ccloop settles it, the run has neither candidate nor terminal and its worker is dead; then its terminal is collected.
    const { t, settles, activity } = await lostWorkerHarness((report, _call, settled) => settled === 0 ? { ...report, candidate: null, terminal: null, worker: lost } : report);
    try {
      const runId = await t.claim();
      // A fixed number of rounds, so a run that is never settled is red at the settle count, not at a wait.
      const driver = t.driver();
      for (let round = 0; round < 10; round += 1) await driver.round();
      // mutation: the confirming collect never confirms (settleLostWorker returns false before settling) -> no settle, red
      expect(settles()).toBe(1);
      expect(activity("worker-lost").map((row) => row.runId)).toEqual([runId]);
      expect(t.body(runId).drive.outcome).toBe("succeeded");
    } finally { await t.h.dispose(); }
  });
});
