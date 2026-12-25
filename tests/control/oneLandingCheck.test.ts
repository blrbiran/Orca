import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DriverContext, PostMergeCheck } from "../../src/control/driverCore.js";
import { stepD } from "../../src/control/driverLanding.js";
import { DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { driverHarness } from "./fixtures/driverHarness.js";

// Spec 2026-12-25-one-landing-check-at-a-time-design.md: every finished run of a group used to merge onto the same tip and check
// that merge; one landed, and all the others began again.
const LANDED = ["landed", "settled"];
const untilDeadline = driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "round-first" });

/** Independent tasks whose check notes where it runs and, on a merged tree, waits while `hold` exists. */
async function world(taskIds: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "orca-one-check-"));
  const log = join(dir, "calls"), hold = join(dir, "hold");
  const check = `echo "$PWD" >> '${log}'; while test -f '${hold}'; do sleep 0.05; done; true`;
  const t = await driverHarness(taskIds.map((taskId) => ({ taskId })), { requiredChecks: [check] });
  const ids: string[] = [];
  for (const _ of taskIds) ids.push(await t.claim());
  const landed = () => ids.filter((id) => LANDED.includes(t.body(id).state)).length;
  /** The worktrees a landing's check ran in; the watch of a landed tip has its own (#269). */
  const checks = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []).filter((path) => !basename(path).startsWith("landing-watch-"));
  return { t, ids, hold, landed, checks, dispose: async () => { await rm(hold, { force: true }); await t.h.dispose(); await rm(dir, { recursive: true, force: true }); } };
}

describe("one landing check at a time in a group", { timeout: loadScaledMs(60_000) }, () => {
  it("five independent runs land with one check each at most", async () => {
    const w = await world(["a", "b", "c", "d", "e"]); try {
      const driver = w.t.driver();
      await untilDeadline(driver, () => w.landed() === 5);
      // The first merges onto the tip it was tested on. mutation: let every run check its own merge -> more than four, red
      expect(w.checks()).toHaveLength(4);
      expect(new Set(w.checks()).size).toBe(4);
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("a run waits for a sibling's check only: not for another group's, nor for one whose run is no longer collected", async () => {
    const w = await world(["a", "b", "c"]); try {
      const driver = w.t.driver();
      writeFileSync(w.hold, "");
      await untilDeadline(driver, () => w.checks().length === 1 && w.landed() === 1 && w.ids.filter((id) => w.t.body(id).state === "collected").length === 2);
      for (let i = 0; i < 3; i += 1) await driver.round();
      // mutation: drop the rule -> the third run checks its merge too, red
      expect(w.checks()).toHaveLength(1);
      const checked = w.ids.find((id) => w.checks()[0]!.includes(id))!;
      const waiting = w.ids.find((id) => id !== checked && w.t.body(id).state === "collected")!;

      const groupId = w.t.body(waiting).groupId as string;
      /** Whether the waiting run starts its check beside one of `checked` that carries `group`. */
      const starts = async (group: string): Promise<boolean> => {
        const other: PostMergeCheck = { controller: new AbortController(), groupId: group, old: "", next: "", settled: null };
        const context: DriverContext = { reconciling: new Map(), stopped: false, postMergeChecks: new Map([[checked, other]]) };
        await stepD(w.t.deps, waiting, context);
        const mine = context.postMergeChecks!.get(waiting);
        if (mine === undefined) return false;
        mine.controller.abort();
        await vi.waitFor(() => expect(mine.settled).not.toBeNull(), { timeout: loadScaledMs(10_000) });
        return true;
      };
      expect(await starts(groupId)).toBe(false);
      // mutation: ignore the group -> false, red
      expect(await starts("another-group")).toBe(true);
      const row = w.t.h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(checked) as { body: string };
      w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(row.body), state: "blocked" }), checked);
      // mutation: ignore the state -> a check nobody visits holds the group for ever, false, red
      expect(await starts(groupId)).toBe(true);
      w.t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(row.body, checked);
      await driver.stop();
    } finally { await w.dispose(); }
  });

  it("a started driver takes a check's answer when it is there, not at its next tick", async () => {
    const w = await world(["a", "b", "c"]); try {
      const driver = w.t.driver();
      driver.start(3_600_000);
      driver.kick();
      // mutation: no wake when a check ends -> the second run waits an hour for the timer, red
      await vi.waitFor(() => expect(w.landed()).toBe(3), { timeout: loadScaledMs(DRIVER_WAIT_MS), interval: 50 });
      await driver.stop();
    } finally { await w.dispose(); }
  });
});
