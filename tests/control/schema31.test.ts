import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schemaVersion } from "../../src/control/migrations.js";
import { listPendingDecisions } from "../../src/control/pendingDecisions.js";
import { openControlStore } from "../../src/control/store.js";
import { openTestStore } from "./fixtures/store.js";

/**
 * Landed-undo spec 2026-12-23, Correction 1: migration 30 -> 31 settles the refused decisions that still waited for a person,
 * as kept by Orca, and changes nothing else. The rows are written as an older Orca left them, then the marker is set back.
 */
const entry = (n: number) => ({ pendingId: `pending-r-${n}`, ledgerRun: "r", entryIndex: n, entry: { question: `q${n}`, undo: { how: "revert it" } }, reason: "tier-0: undo.how is not executable", at: "2026-12-01T00:00:00.000Z", evidence: ["run r"] });
const ROWS: Array<[state: string, body: string]> = [
  ["pending", JSON.stringify(entry(0))],
  ["approved", JSON.stringify({ ...entry(1), approvedId: "r/agent-1" })],
  ["rejected", JSON.stringify({ ...entry(2), correctionId: "c_0123456789abcdef" })],
  ["approved", JSON.stringify({ ...entry(3), allowed: { by: "ana", via: "web", at: 7, commandId: "c", allowanceId: "allow-1" } })],
];

describe("schema 31 (Correction 1)", () => {
  let h: Awaited<ReturnType<typeof openTestStore>>;
  let path: string;
  beforeEach(async () => { h = await openTestStore(); path = join(h.store.stateDir, "control.sqlite"); });
  afterEach(async () => { await h.dispose(); });

  function older(version: string, rows: typeof ROWS): void {
    h.store.close();
    const db = new DatabaseSync(path);
    try {
      db.exec("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g',4,1,'{}')");
      db.exec("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('r','g','a',1,0,'{}')");
      rows.forEach(([state, body], n) => db.prepare("INSERT INTO pending_decisions(id,group_id,run_id,ledger_run,entry_index,state,body) VALUES (?,'g','r','r',?,?,?)").run(`pending-r-${n}`, n, state, body));
      if (version === "28") db.exec("CREATE TABLE estimates(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, estimate_version INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id), UNIQUE(group_id,estimate_version)) STRICT");
      db.prepare("UPDATE meta SET value=? WHERE key='schemaVersion'").run(version);
    } finally { db.close(); }
  }

  // mutation: move settleWaitingDecisions into the `< 29` branch -> the 30 case keeps its waiting row, red
  it.each(["30", "28"])("settles only the waiting row of a schema-%s store, with its entry kept", async (version) => {
    older(version, ROWS);
    const store = await openControlStore({ stateDir: h.store.stateDir });
    try {
      expect(store.db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()!.value).toBe(schemaVersion);
      const rows = store.db.prepare("SELECT state,body FROM pending_decisions ORDER BY entry_index").all() as Array<{ state: string; body: string }>;
      // mutation: drop the WHERE -> the answered rows are rewritten, red
      expect(rows.slice(1).map((row) => [row.state, row.body])).toEqual(ROWS.slice(1));
      expect(listPendingDecisions(store, "g")[0]).toEqual({ pendingId: "pending-r-0", groupId: "g", runId: "r", state: "allowed", entry: entry(0), approvedId: null, correctionId: null,
        allowed: { by: "orca", via: "migration", at: expect.any(Number), commandId: null, allowanceId: null } });
      // mutation: drop the CAST -> the time is stored as a real (`….0`), unlike every other writer, red
      expect(rows[0]!.body).toMatch(/"at":\d+,/);
      expect(store.db.prepare("SELECT revision FROM groups WHERE id='g'").get()!.revision).toBe(4);
    } finally { store.close(); }
  });

  // mutation: drop the json_valid guard -> the open throws "malformed JSON", red
  it("opens a store whose waiting row holds unreadable text, and settles that row too", async () => {
    older("30", [["pending", "{"]]);
    const store = await openControlStore({ stateDir: h.store.stateDir });
    try {
      expect(store.db.prepare("SELECT state,body FROM pending_decisions").all()).toEqual([{ state: "approved", body: "{" }]);
    } finally { store.close(); }
  });
});
