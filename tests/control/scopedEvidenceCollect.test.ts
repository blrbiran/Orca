import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { collectInto } from "../../src/control/executionDriver.js";
import type { ExecutionPort, ExecutionReport } from "../../src/control/executionPort.js";
import type { ArtifactRef, UsageEvent } from "../../src/control/types.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { driverHarness } from "./fixtures/driverHarness.js";

/**
 * #644 S14-2: `collectInto` owns the order the scoped reader depends on -- read one member, validate and archive it,
 * and only then ask for the next. These criteria observe that order through the production function, not a re-written
 * loop: a later member is never asked for after a read or an archive refusal, and no usage is booked past the failure.
 */
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const refOf = (index: number): ArtifactRef => ({ artifactId: `evidence-${index}`, hash: sha(`bytes-${index}`) });

interface ReaderOptions {
  readonly refs: readonly ArtifactRef[];
  /** Make this report ref an archive id the store refuses after its read (the archive failure shape). */
  readonly brokenArchiveAt?: number;
  /** The scoped reader refuses this member. */
  readonly failReadAt?: number;
  /** Close also fails: the first failure must stay the outcome. */
  readonly closeError?: Error;
  /** Called before each member is answered, so a criterion can observe what has been archived. */
  readonly onRead?: (index: number) => void;
}

function scopedPort(port: ExecutionPort, options: ReaderOptions) {
  const reads: number[] = [];
  const flags: Array<boolean | undefined> = [];
  let closes = 0;
  const refs = options.refs.map((ref, index) => options.brokenArchiveAt === index ? { ...ref, artifactId: "bad id" } : ref);
  const events: UsageEvent[] = refs.map((source, index) => ({
    runId: "", generation: 1, eventSeq: index + 1, bucket: "work",
    cumulative: { tokens: 1, activeMs: 1, attempts: 1, sessions: 1 }, source,
  }));
  const wrapped = {
    ...port,
    async collectWithEvidence(input: Parameters<NonNullable<ExecutionPort["collectWithEvidence"]>>[0], _afterSeq: number, allowScoped?: boolean): ReturnType<NonNullable<ExecutionPort["collectWithEvidence"]>> {
      flags.push(allowScoped);
      const report: ExecutionReport = {
        events: events.map((event) => ({ ...event, runId: input.claim.runId, generation: input.claim.generation })),
        candidate: null, terminal: null,
      };
      return {
        report,
        async readEvidence() {
          const index = reads.length;
          reads.push(index);
          if (options.failReadAt === index) throw new Error(`read refusal at ${index}`);
          options.onRead?.(index);
          return Buffer.from(`bytes-${index}`);
        },
        async close() {
          closes += 1;
          if (options.closeError !== undefined) throw options.closeError;
        },
      };
    },
  };
  return { port: wrapped as ExecutionPort, reads, flags, closes: () => closes };
}

async function acceptedRun(portOptions: ReaderOptions) {
  let scoped: ReturnType<typeof scopedPort> | null = null;
  const t = await driverHarness([{ taskId: "a" }], {
    behaviour: () => "stoppable-silent",
    wrapPort: (port) => { scoped = scopedPort(port, portOptions); return scoped.port; },
  });
  const runId = await t.claim();
  const driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "accepted");
  return { t, runId, scoped: scoped! };
}

describe("collectInto orders scoped reads behind successful archives", () => {
  it("reads member N only after member N-1 is already in the archive", async () => {
    const refs = [refOf(0), refOf(1), refOf(2)];
    const archivedBefore = new Map<number, boolean>();
    const { t, runId, scoped } = await acceptedRun({
      refs,
      onRead: (index) => {
        if (index === 0) return;
        archivedBefore.set(index, t.h.store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(refs[index - 1]!.artifactId)?.hash === refs[index - 1]!.hash);
      },
    });
    try {
      await collectInto(t.deps, t.body(runId), true);
      expect(scoped.reads).toEqual([0, 1, 2]);
      expect([...archivedBefore.values()]).toEqual([true, true]);
      expect(scoped.closes()).toBe(1);
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id=?").get(runId)).toEqual({ n: 3 });
    } finally { await t.h.dispose(); }
  });

  it("stops after an archive refusal: no later request and no later accounting", async () => {
    const refs = [refOf(0), refOf(1), refOf(2)];
    const { t, runId, scoped } = await acceptedRun({ refs, brokenArchiveAt: 1 });
    try {
      const before = readControlGroup(t.h.store, "epoch", "g").ledger.used.tokens;
      const runBefore = t.body(runId);
      const projectionBefore = t.h.store.db.prepare("SELECT projection_seq FROM groups WHERE id='g'").get();
      await expect(collectInto(t.deps, runBefore, true)).rejects.toBeTruthy();
      expect(scoped.reads).toEqual([0, 1]);
      expect(scoped.closes()).toBe(1);
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id=?").get(runId)).toEqual({ n: 0 });
      expect(readControlGroup(t.h.store, "epoch", "g").ledger.used.tokens).toBe(before);
      expect(t.body(runId)).toEqual(runBefore);
      expect(t.h.store.db.prepare("SELECT projection_seq FROM groups WHERE id='g'").get()).toEqual(projectionBefore);
      // Exactly the accepted prefix is durable: member 0 is archived, member 1 (whose archive admission refused) is not.
      expect(t.h.store.db.prepare("SELECT id, hash FROM artifacts WHERE id IN (?, ?, ?, ?)").all(...refs.map((ref) => ref.artifactId), "bad id"))
        .toEqual([{ id: refs[0]!.artifactId, hash: refs[0]!.hash }]);
    } finally { await t.h.dispose(); }
  });

  it("collects a two-member report through step H with the unary binding", async () => {
    const refs = [refOf(0), refOf(1)];
    const { t, runId, scoped } = await acceptedRun({ refs });
    try {
      expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).toMatchObject({ result: {} });
      const driver = t.driver();
      await t.until(driver, () => scoped.reads.length > 0);
      expect(scoped.flags).toEqual([false]);
      expect(scoped.reads).toEqual([0, 1]);
      expect(t.body(runId).highWater).toBe(2);
    } finally { await t.h.dispose(); }
  });

  it("keeps the scoped read refusal as the outcome while close also fails", async () => {
    const refs = [refOf(0), refOf(1), refOf(2)];
    const { t, runId, scoped } = await acceptedRun({ refs, failReadAt: 1, closeError: new Error("close-failed") });
    try {
      await expect(collectInto(t.deps, t.body(runId), true)).rejects.toThrow("read refusal at 1");
      expect(scoped.reads).toEqual([0, 1]);
      expect(scoped.closes()).toBe(1);
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM usage_events WHERE run_id=?").get(runId)).toEqual({ n: 0 });
    } finally { await t.h.dispose(); }
  });

  // Ruling (2026-12-11, session ee3ad0ac): the user approved necessary criterion rewrites. Spec Independent review 3
  // says a close failure is logged and reaped while the accepted report stays the outcome, so this pins the report.
  it("logs a close failure after the report was accepted and keeps the report as the outcome", async () => {
    const refs = [refOf(0), refOf(1)];
    const { t, runId, scoped } = await acceptedRun({ refs, closeError: new Error("close-failed") });
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(collectInto(t.deps, t.body(runId), true)).resolves.toBeTruthy();
      expect(scoped.closes()).toBe(1);
      expect(write.mock.calls.map(([line]) => String(line)).join("")).toContain(`${runId}: evidence reader close failed: close-failed`);
    } finally { write.mockRestore(); await t.h.dispose(); }
  });
});