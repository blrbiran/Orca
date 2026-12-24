import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { DriverCrash, type CrashPoint } from "../../src/control/driverCore.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// #644 S5 Task 10: the recovery matrix the legacy round owned, proved on the production boot path instead.
//
// The old evidence lived in `tests/control/recovery.test.ts` + `ccloopProtocol.integration.test.ts`, whose fixture
// (`fixtures/crash-worker.mjs`) drives `makeControlledExecution(...).land(...)` -- the legacy engine itself. Four of
// its six windows map onto step E of this driver one for one:
//
//   legacy `after-archive`      -> `E-after-archive`       the archive is durable, the settle transaction has not run
//   legacy `after-transaction`  -> `E-after-commit`        the settle transaction committed, nothing is published
//   legacy `before-projection`  -> `E-before-publish`      the handoff projection is staged and undelivered
//   legacy `before-cleanup`     -> `E-before-cleanup`      the result is settled, the workspace is still on disk
//
// The other two (legacy `after-claim`, `after-accept`) live at B, not E; `driverRecovery.test.ts` and
// `driverSettle.test.ts` already prove those windows with their own crashes, so they are not repeated here.
//
// Each criterion asserts the same three things the legacy one did: a second boot converges (no second launch, no
// second checkpoint), the run is settled exactly once, and D3's `handoff.md` is not rewritten by the recovery.

const groupHandoff = (h: Awaited<ReturnType<typeof driverHarness>>) =>
  join(h.h.store.stateDir, "exports", "groups", "g", "handoff.md");

const checkpointCount = (h: Awaited<ReturnType<typeof driverHarness>>, runId: string) =>
  Number(h.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)!.n);

const outboxCount = (h: Awaited<ReturnType<typeof driverHarness>>, kind: string) =>
  Number(h.h.store.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind=?").get(kind)!.n);

/** Boot the driver, crash it at `point`, and report what the store held at that instant. */
async function crashAt(point: CrashPoint) {
  const t = await driverHarness([{ taskId: "a" }]);
  const runId = await t.claim();
  const crashing = createExecutionDriver({ ...t.deps, crash: (at) => { if (at === point) throw new DriverCrash(at); } });
  await t.until(crashing, () => crashing.crashed !== null);
  return { t, runId, crashed: crashing.crashed as CrashPoint | null };
}

describe("#644 S5 Task 10: the legacy round's step-E recovery windows, on the production driver", () => {
  it.each<CrashPoint>(["E-after-archive", "E-after-commit", "E-before-publish", "E-before-cleanup"])(
    "%s: a second boot converges without a second launch, checkpoint or published handoff",
    async (point) => {
      const { t, runId, crashed } = await crashAt(point);
      try {
        expect(crashed).toBe(point);
        // The crash left the run unsettled: every one of these windows is before the workspace is removed.
        const atCrash = t.body(runId);
        expect(atCrash.state).not.toBe("start-pending");
        const checkpointsAtCrash = checkpointCount(t, runId);
        expect(t.fake.calls.collect).toBe(1);

        // A restarted driver finishes the settle. `until` runs real rounds, so a recovery that re-collected or
        // re-committed would show up in the call counts and the checkpoint count below.
        const restarted = t.driver();
        await t.until(restarted, () => t.body(runId).state === "settled" && t.body(runId).drive?.cleanedUp === true);

        expect(t.fake.calls.collect).toBe(1);
        expect(checkpointCount(t, runId)).toBe(Math.max(checkpointsAtCrash, 1));
        expect(outboxCount(t, "acceptance")).toBe(1);
        expect(t.body(runId)).toMatchObject({ state: "settled", drive: { cleanedUp: true, blockedReason: null } });

        // D3: the group handoff is written once and the recovery did not rewrite it with different bytes.
        const path = groupHandoff(t);
        expect(existsSync(path)).toBe(true);
        const first = readFileSync(path, "utf8");
        await restarted.round();
        await restarted.round();
        expect(readFileSync(path, "utf8")).toBe(first);
      } finally { await t.h.dispose(); }
    },
    loadScaledMs(30_000),
  );

  it("E-after-archive leaves the archive in place and no settle behind it", async () => {
    const { t, runId, crashed } = await crashAt("E-after-archive");
    try {
      expect(crashed).toBe("E-after-archive");
      // The archive is durable; the checkpoint the settle writes is not there yet.
      expect(checkpointCount(t, runId)).toBe(0);
      expect(outboxCount(t, "acceptance")).toBe(0);
      expect(t.body(runId).state).toBe("landed");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30_000));

  it("E-after-commit leaves one checkpoint and one acceptance, and the second boot adds none", async () => {
    const { t, runId, crashed } = await crashAt("E-after-commit");
    try {
      expect(crashed).toBe("E-after-commit");
      expect(checkpointCount(t, runId)).toBe(1);
      expect(outboxCount(t, "acceptance")).toBe(1);
      expect(t.body(runId).state).toBe("settled");
      const restarted = t.driver();
      await t.until(restarted, () => t.body(runId).drive?.cleanedUp === true);
      expect(checkpointCount(t, runId)).toBe(1);
      expect(outboxCount(t, "acceptance")).toBe(1);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30_000));

  it("E-before-publish leaves the handoff projection undelivered, and the second boot delivers it once", async () => {
    const { t, runId, crashed } = await crashAt("E-before-publish");
    try {
      expect(crashed).toBe("E-before-publish");
      expect(t.body(runId).state).toBe("settled");
      const pending = outboxCount(t, "group-handoff");
      const restarted = t.driver();
      await t.until(restarted, () => t.body(runId).drive?.cleanedUp === true);
      expect(outboxCount(t, "group-handoff")).toBe(Math.max(pending, 1));
      expect(existsSync(groupHandoff(t))).toBe(true);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30_000));

  it("E-before-cleanup keeps the workspace until the second boot removes it exactly once", async () => {
    const { t, runId, crashed } = await crashAt("E-before-cleanup");
    try {
      expect(crashed).toBe("E-before-cleanup");
      const drive = t.body(runId).drive;
      expect(t.body(runId).state).toBe("settled");
      expect(drive.cleanedUp).toBe(false);
      expect(existsSync(drive.sourceDir)).toBe(true);
      const restarted = t.driver();
      await t.until(restarted, () => t.body(runId).drive?.cleanedUp === true);
      expect(t.body(runId).drive.cleanupError).toBe(null);
      // `cleanedUp` means the result copy is gone, not the source directory: `removeResultCopies` deletes
      // `<sourceDir>/repo` (and `<sourceDir>/repos`), and leaves the directory that holds the run's logs.
      expect(existsSync(join(drive.sourceDir, "repo"))).toBe(false);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(30_000));
});