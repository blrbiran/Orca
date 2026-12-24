import { describe, expect, it, vi } from "vitest";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { contextLimitNote } from "../../src/control/contextContinuation.js";
import { collectInto, readStartEnvelope } from "../../src/control/executionDriver.js";
import type { ExecutionPort, ExecutionReport } from "../../src/control/executionPort.js";
import { readWork } from "../../src/control/queries.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readGroupSummaryFromSnapshot } from "../../src/panel/controlViews.js";
import { appendTopUp } from "../../src/control/workTopUp.js";
import type { ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * #644 round eight (spec docs/superpowers/specs/2026-12-09-context-observation-and-handoff-delivery-design.md §2.4 O-C1..O-C4,
 * §4 findings 1, 2, 8, 9, 13): the driver feeds ccloop's loop-phase context reading to the observation handler, the
 * crossing becomes a context hand-off ccloop receives with reason "context", and the task continues from it -- at most
 * three times in a row.
 */

const MEASURE = "ccloop-context-usage-v1";
type Harness = Awaited<ReturnType<typeof driverHarness>>;
type Usage = { callId?: string; revision: number; peak: number; runPeak?: number; contextTokens?: number } | "malformed" | undefined;

/** The worker profile shipped as docs/examples/profiles/worker-context-realtime.json, in the fixture's shape. */
function realtime(window: number | null = 200_000) {
  return (snapshot: ExecutionProfileSnapshotV1) => {
    snapshot.profile.capabilities.contextObservation = "realtime";
    snapshot.profile.capabilities.contextWindowTokens = window;
    snapshot.profile.contextTokenizer = { tokenizerId: "provider-reported", tokenizerVersion: MEASURE };
    snapshot.resolved.tokenizerArtifactHashes = [{ purpose: "context", contentHash: sha256Canonical(MEASURE) }];
  };
}

async function observed(threshold: number | null, options: { window?: number | null; behaviour?: "stoppable" | "stoppable-silent"; unavailable?: boolean; tokenPolicy?: boolean } = {}) {
  let usage: Usage;
  let tick = 0;
  const wrapPort = (port: ExecutionPort): ExecutionPort => ({
    ...port,
    collect: async (input, afterSeq) => {
      const report = await port.collect(input, afterSeq);
      if (usage === undefined || report.terminal !== null) return report;
      if (usage === "malformed") return { ...report, contextUsage: { current: { callId: "nope" }, runPeak: 1, measure: MEASURE } };
      const at = new Date(Date.UTC(2026, 11, 9, 0, 0, tick += 1)).toISOString();
      const current = { callId: usage.callId ?? "call-1", attempt: 1, phase: "execute" as const, contextTokens: usage.contextTokens ?? usage.peak, peak: usage.peak, revision: usage.revision, observedAt: at };
      return { ...report, contextUsage: { current, runPeak: usage.runPeak ?? usage.peak, measure: MEASURE } } as ExecutionReport;
    },
  });
  const t = await driverHarness([{ taskId: "a" }], {
    behaviour: () => options.behaviour ?? "stoppable-silent", profile: realtime(options.window === undefined ? 200_000 : options.window),
    contextThreshold: threshold, wrapPort,
    // ccloop's answer for the selection, frozen at confirm: realtime declared, unavailable observed (the intersection).
    ...(options.unavailable ? { beforeConfirm: (h: { setObserved: (value: never) => void; frozen: { snapshot: ExecutionProfileSnapshotV1 } }) => {
      h.setObserved({ ...h.frozen.snapshot.profile.capabilities, contextObservation: "unavailable" } as never);
    } } : {}), ...(options.tokenPolicy ? { tokenPolicy: "optional-v1" as const, modelVersion: "followup-g" as const } : {}),
  });
  if (options.tokenPolicy) {
    // As liveCeilingSettle.test.ts: room in the group (every dimension: each continuation is a run), so one is fundable.
    const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
    const set = await t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: 20_000_000, attempts: limit.attempts + 20, sessions: limit.sessions + 20, activeMs: limit.activeMs * 10 } }));
    if ("error" in set) throw new Error(`set-limit refused: ${JSON.stringify(set)}`);
  }
  return { t, set: (value: Usage) => { usage = value; } };
}

const count = (t: Harness, table: "context_observations" | "context_latches" | "handoff_requests", runId: string): number =>
  Number(t.h.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE run_id=?`).get(runId)!.n);
const contextRows = (t: Harness) => t.h.store.db.prepare("SELECT body FROM outbox WHERE kind='handoff-request'").all()
  .map((row) => JSON.parse(String(row.body)) as { origin: string; runId: string });

async function accepted(t: Harness) {
  const runId = await t.claim();
  const driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "accepted").catch((error: unknown) => { throw new Error(`${String(error)}: ${JSON.stringify({ state: t.body(runId).state, drive: t.body(runId).drive })}`); });
  return { runId, driver };
}

describe("the driver feeds ccloop's context reading (O-C1..O-C4)", { timeout: loadScaledMs(120_000) }, () => {
  it("O-C1: a crossing makes one context request, delivered to ccloop with reason context", async () => {
    const { t, set } = await observed(25_000, { behaviour: "stoppable" }); try {
      const { runId, driver } = await accepted(t);
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      expect(envelope.work.kind === "loop" && envelope.work.contextUsage).toBe("v1");
      set({ revision: 1, peak: 10_000 });
      await driver.round();
      expect(count(t, "context_observations", runId)).toBe(1);
      expect(count(t, "handoff_requests", runId)).toBe(0);
      set({ revision: 2, peak: 30_000 });
      await t.until(driver, () => t.fake.calls.handoff.length > 0);
      expect(count(t, "handoff_requests", runId)).toBe(1);
      expect(contextRows(t)).toEqual([expect.objectContaining({ origin: "context", runId })]);
      expect(t.fake.calls.handoff).toEqual([expect.objectContaining({ runId, reason: "context" })]);
      expect(t.body(runId).drive.contextReading).toMatchObject({ callId: "call-1", revision: 2, peak: 30_000 });
    } finally { await t.h.dispose(); }
  });

  it("O-C2: the same revision collected twice feeds one observation", async () => {
    const { t, set } = await observed(150_000); try {
      const { runId, driver } = await accepted(t);
      set({ revision: 1, peak: 10_000 });
      await driver.round();
      await driver.round();
      await collectInto(t.deps, t.body(runId));
      expect(count(t, "context_observations", runId)).toBe(1);
    } finally { await t.h.dispose(); }
  });

  it("O-C3: no threshold, or ccloop not observing the selection, asks for nothing and feeds nothing", async () => {
    for (const [threshold, unavailable] of [[null, false], [25_000, true]] as const) {
      const { t, set } = await observed(threshold, { unavailable }); try {
        const { runId, driver } = await accepted(t);
        const envelope = readStartEnvelope(t.h.store, t.body(runId));
        expect(envelope.work.kind === "loop" && "contextUsage" in envelope.work).toBe(false);
        set({ revision: 1, peak: 30_000 });
        await driver.round();
        await collectInto(t.deps, t.body(runId));
        expect(count(t, "context_observations", runId)).toBe(0);
        expect(t.body(runId).drive).not.toHaveProperty("contextReading");
      } finally { await t.h.dispose(); }
    }
  });

  it("O-C4: a reading over the declared window is a crossing, not invalid (provider-reported only)", async () => {
    // 285771 > 200000: the over-capacity case (spec §2.2 finding 2), above the threshold.
    for (const [threshold, peak] of [[150_000, 285_771], [199_500, 199_200]] as const) {
      // The second: below the threshold, but occupied + requestMaxOutputTokens (1000) > window -- still a crossing.
      const { t, set } = await observed(threshold); try {
        const { runId, driver } = await accepted(t);
        set({ revision: 1, peak });
        await driver.round();
        expect(count(t, "context_observations", runId)).toBe(1);
        expect(count(t, "handoff_requests", runId)).toBe(1);
        expect(t.h.store.db.prepare("SELECT reason FROM context_latches WHERE run_id=?").get(runId)).toEqual({ reason: "context-threshold-crossed" });
      } finally { await t.h.dispose(); }
    }
  });
});

describe("what a reading is never allowed to do (spec §4 findings 1, 8, 13)", { timeout: loadScaledMs(120_000) }, () => {
  it("a crash between ccloop's answer and the write, replayed, yields exactly one observation", async () => {
    const { t, set } = await observed(150_000); try {
      const { runId } = await accepted(t);
      set({ revision: 1, peak: 10_000 });
      let crashes = 1;
      const deps = { ...t.deps, crash: (point: string) => { if (point === "C-after-context-observation" && crashes-- > 0) throw new Error("crash"); } };
      await expect(collectInto(deps, t.body(runId))).rejects.toThrow("crash");
      await collectInto(deps, t.body(runId));
      expect(t.h.store.db.prepare("SELECT sequence FROM context_observations WHERE run_id=?").all(runId).map((row) => row.sequence)).toEqual([1]);
      expect(t.body(runId).drive.contextReading).toMatchObject({ revision: 1 });
    } finally { await t.h.dispose(); }
  });

  it("a regression for the same call is ignored and logged, never a gap latch", async () => {
    const { t, set } = await observed(150_000); try {
      const { runId } = await accepted(t);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        set({ revision: 3, peak: 20_000 });
        await collectInto(t.deps, t.body(runId));
        set({ revision: 2, peak: 20_000 });
        await collectInto(t.deps, t.body(runId));
        set({ revision: 4, peak: 15_000 });
        await collectInto(t.deps, t.body(runId));
        expect(stderr.mock.calls.filter(([line]) => String(line).includes("report-identity-conflict") && String(line).includes(runId))).toHaveLength(2);
      } finally { stderr.mockRestore(); }
      expect(count(t, "context_observations", runId)).toBe(1);
      expect(count(t, "context_latches", runId)).toBe(0);
      expect(t.body(runId).drive.contextReading).toMatchObject({ revision: 3, peak: 20_000 });
    } finally { await t.h.dispose(); }
  });

  it("an earlier call's crossing is advisory: only the current call's peak latches", async () => {
    const { t, set } = await observed(25_000); try {
      const { runId } = await accepted(t);
      set({ callId: "call-2", revision: 1, peak: 10_000, runPeak: 40_000 });
      await collectInto(t.deps, t.body(runId));
      expect(count(t, "context_observations", runId)).toBe(1);
      expect(count(t, "handoff_requests", runId)).toBe(0);
      expect(t.body(runId).drive.contextReading).toMatchObject({ callId: "call-2", runPeak: 40_000 });
    } finally { await t.h.dispose(); }
  });

  it("a malformed reading is ignored with a line; collect does not fail", async () => {
    const { t, set } = await observed(25_000); try {
      const { runId } = await accepted(t);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      try {
        set("malformed");
        await expect(collectInto(t.deps, t.body(runId))).resolves.toBeTruthy();
        expect(stderr.mock.calls.some(([line]) => String(line).includes(`context usage of ${runId} ignored`))).toBe(true);
      } finally { stderr.mockRestore(); }
      expect(count(t, "context_observations", runId)).toBe(0);
    } finally { await t.h.dispose(); }
  });
});

describe("a context hand-off continues its task, at most three times in a row (spec §4 finding 9)", { timeout: loadScaledMs(300_000) }, () => {
  const work = (t: Harness) => readWork(t.h.store, "g", "a") as unknown as Record<string, unknown> & { status: string };
  async function handedOff(t: Harness, driver: ReturnType<Harness["driver"]>, runId: string): Promise<void> {
    for (let i = 0; i < 400 && t.body(runId).state !== "settled-recoverable"; i++) await driver.round();
    expect(t.body(runId).state).toBe("settled-recoverable");
  }
  async function nextRun(t: Harness, driver: ReturnType<Harness["driver"]>): Promise<string> {
    await driver.round();
    const delivered = await deliverScheduledStart(t.dispatch, "g");
    if (delivered.kind !== "claimed") throw new Error(`no claim: ${JSON.stringify(delivered)}`);
    return delivered.runId;
  }

  it("continuations 1-3 are claimed from the hand-off's checkpoint; the 4th hand-off is held; a person's continue starts the count again", async () => {
    const { t, set } = await observed(25_000, { behaviour: "stoppable", tokenPolicy: true }); try {
      set({ revision: 1, peak: 30_000 });
      const driver = t.driver();
      let runId = await t.claim();
      // Every continuation is a run of its own and spends one attempt and one session of the task's grant (3 each in this
      // fixture), so the budget would stop the chain before the limit does: a person's top-up gives it room.
      appendTopUp(t.h.store, "g", "a", runId, { amount: { tokens: 0, activeMs: 0, attempts: 5, sessions: 5 }, commandId: "top-up-1", by: "person", personAuthority: true, at: 0 });
      for (let n = 1; n <= 3; n++) {
        await handedOff(t, driver, runId);
        expect(work(t)).toMatchObject({ status: "ready", allowancePredecessorRunId: runId, contextContinuation: { count: n, predecessorRunId: runId } });
        const previous = runId;
        runId = await nextRun(t, driver);
        for (let i = 0; i < 400 && t.body(runId).drive?.prepared !== true; i++) await driver.round();
        // It continues the handed-off run's work: its envelope carries that run's checkpoint.
        expect(readStartEnvelope(t.h.store, t.body(runId)).inputCheckpoint).not.toBeNull();
        expect(t.body(runId).continuationIntentId ?? null).toBeNull();
        expect(previous).not.toBe(runId);
      }
      await handedOff(t, driver, runId);
      expect(work(t)).toMatchObject({ status: "held", currentRunId: runId, contextContinuation: { count: 3, held: "context-continuations-exhausted" } });
      // mutation: the card answers plain `task-held` -> red
      expect(readGroupSummaryFromSnapshot(t.h.store, "g").card!.firstFailure).toMatchObject({ taskId: "a", cause: "context-continuations-exhausted",
        next: "orca task continue g a", alternatives: ["orca task retry g a"], note: expect.stringContaining("4 times in a row") });
      // The mark outlives this hold: another run's is not worded by it. mutation: heldRunId not compared -> red
      expect(contextLimitNote({ ...work(t), currentRunId: "run-later" })).toBeNull();
      // A person continues the held task: a run the context chain did not start, so its own hand-off counts from one.
      const run = t.body(runId);
      const continued = await t.service.continueTask(t.h.taskCommand("continue-task", "a", { predecessorRunId: runId, checkpointId: run.checkpointId }));
      expect(continued).not.toHaveProperty("error");
      runId = await nextRun(t, driver);
      await handedOff(t, driver, runId);
      expect(work(t)).toMatchObject({ status: "ready", allowancePredecessorRunId: runId, contextContinuation: { count: 1, predecessorRunId: runId } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });
});
