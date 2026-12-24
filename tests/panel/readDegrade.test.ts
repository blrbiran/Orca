// Read-degrade spec 2026-12-19 (#723 follow-up): reads never refuse an existing state; only decisions refuse. Found on the
// live panel (group a3-20261120, archived while clarifying): `orca run show <run>` answered 423 with ANOTHER run's
// `run-requirement-agent` failure, because the run view threw for the whole group on its first failing run. A run that fails
// its own view checks is now named, with its reason, where #348 already named a run whose body does not decode: on the
// group (`unreadableRuns`), on its task, and as its own run entry; a sibling's read is unaffected.
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { readControlGroup, readRunEntry, readRunEvidence } from "../../src/panel/controlViews.js";
import { requirementHarness } from "../control/fixtures/requirementHarness.js";
import { ROUND_ONE } from "../control/fixtures/requirementOutputs.js";
import { driverHarness } from "../control/fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

async function serve(store: Parameters<typeof registerControlReadRoutes>[1]["store"], fn: (get: (path: string) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const app = express();
  registerControlReadRoutes(app, { store, epoch: "e", config: { readView: async () => ({}) } as never }, "web");
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port;
    await fn(async (path) => { const res = await fetch(`http://127.0.0.1:${port}/api/control/${path}`); return { status: res.status, body: await res.json() }; });
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}

describe("one run's failed check stays with that run (read-degrade)", () => {
  it("a clarifying group: the sibling call reads and lists its evidence; the failing call is its own named entry", async () => {
    // Two clarify calls of round 1: the first answer is not a round, so Orca asks again.
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: "not a round" }, { purpose: "clarify", output: ROUND_ONE }] });
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      const ids = x.runs().map((run) => run.runId).sort();
      expect(ids).toHaveLength(2);
      // The run sorted first fails its profile check, the same reason as an agent mismatch (as run-9de57f34 did on the live panel).
      const [bad, good] = ids as [string, string];
      const row = x.store.db.prepare("SELECT body FROM runs WHERE id=?").get(bad) as { body: string };
      const body = JSON.parse(row.body);
      body.executionProfile = { ...body.executionProfile, profileId: "never-bound" };
      x.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(body), bad);

      // mutation: build every run of the group for one entry (drop `only`) -> the sibling's run-requirement-agent refuses, red
      expect(readRunEntry(x.store, "e", good)).toMatchObject({ schema: "orca-run-entry-v1", groupId: "r", run: { runId: good, purpose: "clarify" } });
      expect(readRunEntry(x.store, "e", good)).not.toHaveProperty("unreadable");
      // mutation: rethrow a recovery-blocked check in runViews -> the failing run's entry refuses again, red
      expect(readRunEntry(x.store, "e", bad)).toEqual({ schema: "orca-run-entry-v1", groupId: "r",
        unreadable: { runId: bad, workItemId: "round-1", taskId: null, reason: `run-requirement-agent:${bad}` } });
      // The evidence of the sibling lists; the failing run's own manifest still refuses, named by its reason.
      expect((await readRunEvidence(x.store, good)).runId).toBe(good);
      await expect(readRunEvidence(x.store, bad)).rejects.toMatchObject({ code: "recovery-blocked", detail: `run-requirement-agent:${bad}` });
      await serve(x.store, async (get) => {
        expect(await get(`runs/${bad}`)).toMatchObject({ status: 200, body: { unreadable: { runId: bad, reason: `run-requirement-agent:${bad}` } } });
        expect(await get(`runs/${good}/evidence`)).toMatchObject({ status: 200, body: { runId: good } });
      });
    } finally { await x.dispose(); }
  }, loadScaledMs(60_000));

  it("a split group: the group view renders, names the run on the group and its task; the sibling's entry is the view's", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }]);
    try {
      const runA = await t.claim();
      const runB = await t.claim();
      expect([t.body(runA).taskId, t.body(runB).taskId]).toEqual(["a", "b"]);
      t.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.generation',99) WHERE id=?").run(runA);

      // mutation: rethrow a recovery-blocked check in runViews -> readControlGroup refuses run-identity for the whole group, red
      const view = readControlGroup(t.h.store, "e", "g");
      const entry = { runId: runA, workItemId: "a", taskId: "a", reason: `run-identity:${runA}` };
      expect(view.unreadableRuns).toEqual([entry]);
      expect(view.runs.map((run) => run.runId)).toEqual([runB]);
      // mutation: keep the task view on the decode-only list (readUnreadableRuns) -> task a names nothing, red
      expect(view.workItems.find((item) => item.taskId === "a")).toMatchObject({ unreadableRuns: [{ runId: runA, reason: entry.reason }] });
      expect(view.workItems.find((item) => item.taskId === "b")).not.toHaveProperty("unreadableRuns");
      // The sibling's entry is the group view's, byte for byte; the failing run's entry names it.
      expect(readRunEntry(t.h.store, "e", runB)).toEqual({ schema: "orca-run-entry-v1", groupId: "g", run: view.runs[0] });
      expect(readRunEntry(t.h.store, "e", runA)).toEqual({ schema: "orca-run-entry-v1", groupId: "g", unreadable: entry });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60_000));
});
