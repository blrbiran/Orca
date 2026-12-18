// Tester #741: a requirement review ran 13.8 minutes while the polled brief said only `review: reviewing` and
// `counts.running: 0` -- no run id, no elapsed time, nothing to tell running from stuck. The brief names every run of the
// group still under way, of any purpose, with when it started and how long it has run (absent when none is).
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { groupBriefV1Schema } from "../../src/control/webProtocol.js";
import { profileSnapshot, webFixture } from "../control/fixtures/web.js";

const MIN = 60_000;
const NOW = 1_797_000_000_000;
type Row = { id: string; item: string; active: 0 | 1; body: Record<string, unknown> };

async function brief(rows: readonly Row[]): Promise<Record<string, unknown>> {
  const h = await webFixture(profileSnapshot(), [{ taskId: "a" }, { taskId: "b" }], { storeNow: () => NOW });
  const server = createServer((() => { const app = express(); app.use(express.json());
    registerControlReadRoutes(app, { store: h.store, epoch: "epoch", config: { readView: async () => ({}) } as never }, "web"); return app; })());
  try {
    const zero = { tokens: 0, activeMs: 0, attempts: 0, sessions: 0 };
    for (const row of rows) h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g',?,1,?,?)")
      .run(row.id, row.item, row.active, JSON.stringify({ failureCode: null, cumulative: { work: zero, handoff: zero }, ...row.body }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("address");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/control/groups/g/brief`);
    expect(response.status).toBe(200);
    return await response.json() as Record<string, unknown>;
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); await h.dispose(); }
}

describe("group brief's activeRuns (#741)", () => {
  it("names a running review call and a running task run, with start and elapsed time, and no run that is not running", async () => {
    const body = await brief([
      { id: "run-review", item: "requirement-review-r1", active: 1, body: { taskId: null, phase: "single-call", purpose: "requirement-review", state: "running", startedAt: NOW - 13 * MIN } },
      { id: "run-a", item: "a", active: 1, body: { taskId: "a", phase: "work", state: "running", startedAt: NOW - 2 * MIN } },
      // Not running: settled (inactive), ended, and blocked on a person.
      { id: "run-a0", item: "a", active: 0, body: { taskId: "a", phase: "work", state: "settled", startedAt: NOW - 60 * MIN, endedAt: NOW - 50 * MIN } },
      { id: "run-b", item: "b", active: 1, body: { taskId: "b", phase: "work", state: "blocked", startedAt: NOW - 5 * MIN } },
    ]);
    // mutation: drop `...(activeRuns === null ? {} : { activeRuns })` from the brief route -> undefined, red
    // mutation: drop the runUnderWay filter -> run-b listed, red
    expect(body.activeRuns).toEqual([
      { runId: "run-a", taskId: "a", phase: "work", startedAt: NOW - 2 * MIN, elapsedMs: 2 * MIN },
      { runId: "run-review", taskId: null, phase: "single-call", purpose: "requirement-review", startedAt: NOW - 13 * MIN, elapsedMs: 13 * MIN },
    ]);
    // mutation: leave activeRuns out of groupBriefV1Schema -> the strict schema refuses it, red
    expect(groupBriefV1Schema.safeParse(body).success).toBe(true);
  });

  it("is absent when nothing runs, and a run not yet started has no elapsed time", async () => {
    expect(await brief([])).not.toHaveProperty("activeRuns");
    expect((await brief([{ id: "run-a", item: "a", active: 1, body: { taskId: "a", phase: "estimate", state: "starting" } }])).activeRuns)
      .toEqual([{ runId: "run-a", taskId: "a", phase: "estimate", startedAt: null, elapsedMs: null }]);
  });
});
