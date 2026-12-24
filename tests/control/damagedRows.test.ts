import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlError } from "../../src/control/errors.js";
import { readGroup } from "../../src/control/queries.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;

/** A second group beside `g`: its stored rows under another id, sorted before it, so a scan meets the damage first. */
function twin(t: Harness, id: string): void {
  const db = t.h.store.db;
  const rename = (body: unknown) => String(body).replaceAll('"groupId":"g"', `"groupId":"${id}"`);
  for (const table of ["groups", "work_items", "runs", "budget_proposals"]) {
    const key = table === "groups" ? "id" : "group_id";
    for (const row of db.prepare(`SELECT * FROM ${table} WHERE ${key}='g'`).all()) {
      const copy: Record<string, unknown> = { ...row, [key]: id, body: rename(row.body) };
      if (table === "runs") { copy.id = `${id}-${String(row.id)}`; copy.body = String(copy.body).replaceAll(String(row.id), String(copy.id)); }
      const columns = Object.keys(copy);
      db.prepare(`INSERT INTO ${table}(${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...Object.values(copy) as never[]);
    }
  }
}

const DAMAGE: Array<[string, string]> = [
  ["a group row that is not JSON", "UPDATE groups SET body='{' WHERE id='a-broken'"],
  ["a group row without its fields", "UPDATE groups SET body='{\"planHash\":\"x\",\"status\":\"running\"}' WHERE id='a-broken'"],
  ["a work item row that is not JSON", "UPDATE work_items SET body='{' WHERE group_id='a-broken'"],
  ["an active run row that is not JSON", "UPDATE runs SET body='{' WHERE group_id='a-broken'"],
  ["an ended run row that is not JSON", "UPDATE runs SET body='{', active=0 WHERE group_id='a-broken'"],
  ["a run row without its fields", "UPDATE runs SET body='{\"state\":\"accepted\"}' WHERE group_id='a-broken'"],
  ["a proposal row that is not JSON", "UPDATE budget_proposals SET body='{' WHERE group_id='a-broken'"],
];

/** Rounds until `g` is done (its acceptance runs off the round, so each round gets a moment); what the driver said. */
async function drive(t: Harness): Promise<string[]> {
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { lines.push(String(chunk)); return true; });
  const driver = t.driver();
  for (let i = 0; i < 40 && readGroup(t.h.store, "g").status !== "done"; i += 1) { await driver.round(); await new Promise((r) => setTimeout(r, 25)); }
  vi.restoreAllMocks();
  return lines.filter((line) => line.startsWith("orca-driver: "));
}

/**
 * One damaged row used to end the round for every group: a scan over the whole store reads JSON in SQL, SQLite throws on a
 * body that is not JSON, and the round stopped at the first pass that threw. The other group's work must go on to done.
 */
describe("a damaged row stays with its own group", { timeout: loadScaledMs(120_000) }, () => {
  afterEach(() => { vi.restoreAllMocks(); });
  // mutation: read one of the driver's scans without overReadable -> the row it meets stops g (or its pass is named), red
  it.each(DAMAGE)("%s: the other group still runs to done", async (_label, sql) => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      await t.claim();
      twin(t, "a-broken");
      t.h.store.db.prepare(sql).run();
      const said = await drive(t);
      expect(readGroup(t.h.store, "g").status, said.join("")).toBe("done");
      // No pass failed as a whole, and no round did: every scan stepped over the row.
      expect(said.filter((line) => / pass: |round failed/.test(line))).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("names an active run that does not read once, however many rounds meet it", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      const runId = await t.claim();
      twin(t, "a-broken");
      t.h.store.db.prepare("UPDATE runs SET body='{' WHERE group_id='a-broken'").run();
      const said = (await drive(t)).filter((line) => line.includes("unreadable"));
      // mutation: `damaged` 0 in driverRunCandidates -> nobody names it, red; log without the once -> one line a round, red
      expect(said).toHaveLength(1);
      expect(said[0]).toContain(`run a-broken-${runId} is unreadable and is skipped`);
    } finally { await t.h.dispose(); }
  });

  it("a draining panel ends the round at the first refused write, and nothing is called a failure", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      await t.claim();
      const prepare = t.h.store.db.prepare.bind(t.h.store.db);
      let refused = 0, later = 0;
      vi.spyOn(t.h.store.db, "prepare").mockImplementation((sql: string) => {
        if (sql.includes("$.liveNotes") && sql.includes("ORDER BY id")) { refused += 1; throw new ControlError("panel-draining"); }
        // The pass after the refused one.
        if (refused > 0 && sql.includes("status") && new Error().stack!.includes("markGroupsDone")) later += 1;
        return prepare(sql);
      });
      const said: string[] = [];
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { said.push(String(chunk)); return true; });
      expect(await t.driver().round()).toBe(false);
      expect(refused).toBe(1);
      // mutation: treat draining as a pass failure in passFailed -> the later pass runs and the pass is named, red
      expect(later).toBe(0);
      // mutation: drop the draining branch of round()'s catch -> "round failed", red
      expect(said.filter((line) => / pass: |round failed/.test(line))).toEqual([]);
    } finally { vi.restoreAllMocks(); await t.h.dispose(); }
  });

  it("a pass that fails as a whole is named once, and the passes after it still run", async () => {
    const t = await driverHarness([{ taskId: "a" }]);
    try {
      await t.claim();
      const prepare = t.h.store.db.prepare.bind(t.h.store.db);
      vi.spyOn(t.h.store.db, "prepare").mockImplementation((sql: string) => {
        if (sql.includes("$.liveNotes") && sql.includes("ORDER BY id")) throw new Error("live-notes-boom");
        return prepare(sql);
      });
      const lines: string[] = [];
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { lines.push(String(chunk)); return true; });
      const driver = t.driver();
      // `done` is marked by a pass after this one: it is reached only when the round goes on.
      for (let i = 0; i < 40 && readGroup(t.h.store, "g").status !== "done"; i += 1) { await driver.round(); await new Promise((r) => setTimeout(r, 25)); }
      // mutation: rethrow in passFailed -> the group stays in review, red; clear without a success -> many lines, red
      expect(readGroup(t.h.store, "g").status).toBe("done");
      expect(lines.filter((line) => line.includes("boom"))).toEqual(["orca-driver: live notes pass: live-notes-boom\n"]);
    } finally { vi.restoreAllMocks(); await t.h.dispose(); }
  });
});
