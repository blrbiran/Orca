import { createHash } from "node:crypto";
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
  const observations: number[] = [];
  const bytes = Buffer.from("synthetic observation-only usage"), source = { artifactId: "observation-only-usage", hash: createHash("sha256").update(bytes).digest("hex") };
  const wrapPort = (port: ExecutionPort): ExecutionPort => {
    let fixtureCandidate: ExecutionReport["candidate"] = null;
    const collect: ExecutionPort["collect"] = async (input, afterSeq) => {
      const full = await port.collect(input, afterSeq);
      fixtureCandidate = full.candidate;
      const report = rewrite(full, ++calls, settles);
      if (calls !== 2) return report;
      return { ...report, events: [...report.events, {
        runId: input.claim.runId, generation: input.claim.generation, eventSeq: 3, bucket: "work",
        cumulative: { tokens: 11, activeMs: 5, attempts: 1, sessions: 1 }, source,
      }] };
    };
    return {
      ...port,
      collect: async (input, afterSeq) => { observations.push(afterSeq); return collect(input, afterSeq); },
      collectWithEvidence: async (input, afterSeq) => ({
        report: await collect(input, afterSeq),
        readEvidence: (ref) => ref.artifactId === source.artifactId ? Promise.resolve(bytes) : port.readEvidence(ref),
      }),
      settleLostWorker: async () => {
        if (fixtureCandidate === null) throw new Error("missing fixture candidate");
        settles += 1;
        return { candidate: fixtureCandidate };
      },
    };
  };
  const t = await driverHarness([{ taskId: "a" }], { wrapPort });
  const activity = (kind: string) => readGroupActivity(t.h.store, "g", 100).filter((row) => row.kind === kind);
  function expectObservationOnly(runId: string) {
    expect(observations).toEqual([2]); // The first, authoritative report has booked events 1 and 2.
    expect(t.body(runId).highWater).toBe(2);
    expect(t.h.store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(source.artifactId)).toBeUndefined();
  }
  return { t, settles: () => settles, activity, expectObservationOnly };
}

describe("Orca settles a worker ccloop reported lost only when a later collect confirms it (#273)", () => {
  it("a worker that ended by itself while collect was reading is not settled; its own success lands", async () => {
    // The first collect is the stale one: no candidate and no terminal (read while the worker ran), `lost` (asked after it exited).
    const { t, settles, activity, expectObservationOnly } = await lostWorkerHarness((report, call) => call === 1 ? { ...report, candidate: null, terminal: null, worker: lost } : report);
    try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).drive?.outcome != null);
      expectObservationOnly(runId);
      // mutation: settleLostWorker acts on the first report (no confirming collect) -> one settle call and a worker-lost activity, red
      expect(settles()).toBe(0);
      expect(activity("worker-lost")).toEqual([]);
      expect(t.body(runId).drive.outcome).toBe("succeeded");
    } finally { await t.h.dispose(); }
  });

  it("settles a confirmed lost worker once when its candidate has no stop proof", async () => {
    // A candidate without proof is still actionable. Confirm it without applying the second report's evidence.
    const { t, settles, activity, expectObservationOnly } = await lostWorkerHarness((report, _call, settled) =>
      settled === 0 && report.candidate !== null ? { ...report, candidate: { ...report.candidate, stopProof: null }, worker: lost } : report);
    try {
      const runId = await t.claim();
      // A fixed number of rounds, so a run that is never settled is red at the settle count, not at a wait.
      const driver = t.driver();
      for (let round = 0; round < 10; round += 1) await driver.round();
      expectObservationOnly(runId);
      // mutation: the confirming collect never confirms (settleLostWorker returns false before settling) -> no settle, red
      expect(settles()).toBe(1);
      expect(activity("worker-lost").map((row) => row.runId)).toEqual([runId]);
      expect(t.body(runId).drive.outcome).toBe("succeeded");
    } finally { await t.h.dispose(); }
  });
});
