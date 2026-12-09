// Spec 2026-12-09 (#644 round eight) §1.2 D3 (controller decision on review finding 4): stores written before the fix
// hold stop/context `handoff-request` rows still at delivered=0 whose request has settled. Every writable open repairs
// them in one idempotent statement (no schema step): only a settled request's own stop/context row changes.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";

it("C1-6: a writable open marks exactly the settled stop/context rows, once", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-outbox-repair-")));
  const stateDir = join(root, "state");
  try {
    let store = await openControlStore({ stateDir });
    store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g',1,1,'{\"groupId\":\"g\"}')").run();
    const request = (requestId: string, state: string) => store.db.prepare("INSERT INTO handoff_requests(id,group_id,run_id,state,body) VALUES (?,'g','r',?,?)")
      .run(requestId, state, JSON.stringify({ requestId, runId: "r", state, deadlineAt: "2030-01-01T00:00:00.000Z", phaseAttemptOrdinal: 1, failureCode: null, evidenceIds: [] }));
    const outbox = (id: string, body: string) => store.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,'handoff-request',?,0)").run(id, body);
    request("h-settled", "settled-unrecoverable"); request("h-open", "collecting"); request("h-service", "settled-recoverable");
    request("h-context", "settled-recoverable");
    outbox("handoff-stop:g:1:r", JSON.stringify({ groupId: "g", requestId: "h-settled", runId: "r", origin: "handoff" }));
    outbox("handoff-stop:g:2:r", JSON.stringify({ groupId: "g", requestId: "h-open", runId: "r", origin: "handoff" }));
    outbox("handoff-request:r", JSON.stringify({ workItemId: "w", request: { requestId: "h-service", runId: "r" } }));
    outbox("context-handoff-request:r:1:9", JSON.stringify({ groupId: "g", requestId: "h-context", runId: "r", origin: "context" }));
    outbox("handoff-stop:g:3:r", "not json");
    store.close();
    const delivered = async () => {
      store = await openControlStore({ stateDir });
      const rows = Object.fromEntries(store.db.prepare("SELECT id,delivered FROM outbox ORDER BY id").all().map((row) => [String(row.id), Number(row.delivered)]));
      store.close();
      return rows;
    };
    const expected = { "context-handoff-request:r:1:9": 1, "handoff-request:r": 0, "handoff-stop:g:1:r": 1, "handoff-stop:g:2:r": 0, "handoff-stop:g:3:r": 0 };
    // mutation (C1-6): drop the `state IN (...)` filter -> handoff-stop:g:2:r becomes 1, red; no repair at open -> 0s, red
    expect(await delivered()).toEqual(expected);
    expect(await delivered()).toEqual(expected);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
