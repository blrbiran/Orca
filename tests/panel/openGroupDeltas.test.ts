import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { writeGroupBody } from "../../src/control/groupWrites.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { claudeCodexResolveAgent, createHarness, get, type Panel } from "./fixtures/controlPanel.js";

/**
 * #644 #646e open deltas (spec docs/superpowers/specs/2026-12-08-open-group-deltas-design.md §3; criteria 1–3).
 * Why: the Web's 2 s tick becomes `/open-groups?sinceChangeSeq=N&generation=G`. A client that applies every answer from
 * its cursor must hold exactly what a fresh reset says -- the open map, the unreadable list and the terminal counts --
 * or the board silently diverges until a reload. Red if: a delta forgets removed ids, lets a flow group in, misses a
 * group that turned terminal or came back, answers a delta to a cursor of another generation (a foreign write the
 * journal never saw), or the indexed mode is still replacement-only for a current cursor.
 */
const h = createHarness();
afterAll(() => h.dispose());
const { seedZeroQuestion } = createOverviewFixtures(h);
const path = "/api/control/open-groups";

type Count = { repoId: string | null; kind: string; requirement: boolean; n: number };
type Answer = {
  epoch: string; changeSeq: number; generation: number; resetRequired: boolean; since: { changeSeq: number; generation: number | null } | null;
  groups: Array<{ groupId: string } & Record<string, unknown>>; unreadable?: Array<{ groupId: string }>; removedGroupIds: string[];
  terminalCounts?: Count[];
};
async function read(panel: Panel, url: string): Promise<Answer> {
  const response = await get(panel, url);
  expect(response.status, url).toBe(200);
  return await response.json() as Answer;
}

/** The Web reducer's contract (spec §5), reduced to what parity needs. */
class Client {
  open = new Map<string, unknown>(); unreadable = new Map<string, unknown>(); counts: Count[] = []; cursor: { seq: number; gen: number } | null = null;
  resets = 0; deltas = 0;
  apply(a: Answer): void {
    if (a.resetRequired) { this.open.clear(); this.unreadable.clear(); this.resets += 1; }
    else {
      this.deltas += 1;
      for (const id of a.removedGroupIds) { this.open.delete(id); this.unreadable.delete(id); }
    }
    for (const g of a.groups) { this.open.set(g.groupId, g); this.unreadable.delete(g.groupId); }
    for (const u of a.unreadable ?? []) { this.unreadable.set(u.groupId, u); this.open.delete(u.groupId); }
    if (a.terminalCounts !== undefined) this.counts = a.terminalCounts;
    this.cursor = { seq: a.changeSeq, gen: a.generation };
  }
  url(): string { return this.cursor === null ? path : `${path}?sinceChangeSeq=${this.cursor.seq}&generation=${this.cursor.gen}`; }
}

async function boot(indexed: boolean): Promise<Panel> {
  return await h.boot(`deltas-${indexed}`, await h.workspace(), { resolveAgent: claudeCodexResolveAgent, ...(indexed ? { openMembershipRead: "verified-membership-snapshot" as const } : {}) });
}
const ARCHIVED = { at: 1, actor: "t" }, CLOSED = { at: 1, actor: "t", kind: "closed" };
function edit(panel: Panel, id: string, change: (body: Record<string, unknown>) => void): void {
  const body = JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, unknown>;
  change(body);
  writeGroupBody(panel.store, id, JSON.stringify(body));
}

describe("a client applying deltas holds what a reset says (criterion 1)", () => {
  for (const indexed of [false, true]) {
    it(`over random journaled histories, ${indexed ? "indexed" : "live"} mode`, async () => {
      const panel = await boot(indexed);
      let seed = indexed ? 0x5eed : 0xbeef;
      const rand = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) % n; };
      const ids: string[] = [];
      const client = new Client();
      for (let step = 0; step < 160; step++) {
        const op = rand(10), id = ids.length === 0 ? null : ids[rand(ids.length)]!;
        if (op <= 1 || id === null) { const fresh = `g-${String(step).padStart(3, "0")}`; seedZeroQuestion(panel, fresh); ids.push(fresh); }
        else if (op === 2) edit(panel, id, b => { b.archived = ARCHIVED; });
        else if (op === 3) edit(panel, id, b => { b.archived = CLOSED; });
        else if (op === 4) edit(panel, id, b => { delete b.archived; });
        else if (op === 5) edit(panel, id, b => { (b.requirement as Record<string, unknown>).repoId = `repo-${rand(3)}`; });
        else if (op === 6) {
          // A flow group is one from its creating transaction on (childPort.importChild, kernel, parent): no read can see
          // it before its role, and the role never changes. Created and marked in one step here, read only after.
          const fresh = `f-${String(step).padStart(3, "0")}`;
          seedZeroQuestion(panel, fresh);
          edit(panel, fresh, b => { b.flow = { role: "child" }; });
        }
        else if (op === 7) edit(panel, id, b => { b.archived = rand(2) === 0 ? { at: "bad", actor: "t" } : ARCHIVED; });
        else advanceGroupMembership(panel.store);
        if (rand(2) === 0) continue;
        client.apply(await read(panel, client.url()));
        const truth = await read(panel, path);
        expect([...client.open.keys()].sort(), `step ${step}`).toEqual(truth.groups.map(g => g.groupId).sort());
        expect(Object.fromEntries(client.open), `step ${step} bytes`).toEqual(Object.fromEntries(truth.groups.map(g => [g.groupId, g])));
        expect([...client.unreadable.keys()].sort(), `step ${step} unreadable`).toEqual((truth.unreadable ?? []).map(u => u.groupId).sort());
        expect(client.counts, `step ${step} counts`).toEqual(truth.terminalCounts);
      }
      expect(client.resets, "one cold reset, then deltas only").toBe(1);
      expect(client.deltas).toBeGreaterThan(40);
      expect(client.counts.length).toBeGreaterThan(1);
    });
  }

  it("an unchanged tick is the tiny shape without counts; a moved one carries them", async () => {
    const panel = await boot(true);
    seedZeroQuestion(panel, "g-a");
    seedZeroQuestion(panel, "g-b");
    const client = new Client();
    client.apply(await read(panel, client.url()));
    const quiet = await read(panel, client.url());
    expect(quiet).toMatchObject({ resetRequired: false, groups: [], removedGroupIds: [] });
    expect(quiet.terminalCounts).toBeUndefined();
    edit(panel, "g-a", b => { b.archived = ARCHIVED; });
    const moved = await read(panel, client.url());
    expect(moved).toMatchObject({ resetRequired: false, groups: [], removedGroupIds: ["g-a"], since: client.cursor === null ? null : { changeSeq: client.cursor.seq, generation: client.cursor.gen } });
    expect(moved.terminalCounts?.reduce((n, c) => n + c.n, 0)).toBe(1);
  });

  it("a tick in which only flow groups moved is the tiny shape: busy flow children do not resend counts", async () => {
    const panel = await boot(true);
    seedZeroQuestion(panel, "g-a");
    seedZeroQuestion(panel, "f-child");
    edit(panel, "f-child", b => { b.flow = { role: "child" }; });
    const client = new Client();
    client.apply(await read(panel, client.url()));
    expect([...client.open.keys()]).toEqual(["g-a"]);
    edit(panel, "f-child", b => { b.note = "busy"; });
    const quiet = await read(panel, client.url());
    expect(quiet).toMatchObject({ resetRequired: false, groups: [], removedGroupIds: [] });
    expect(quiet.terminalCounts).toBeUndefined();
  });
});

describe("a write the journal never saw resets every older cursor (criterion 2)", () => {
  for (const indexed of [true, false]) for (const sql of [
    "UPDATE groups SET body=json_set(body,'$.archived',json('{\"at\":1,\"actor\":\"raw\"}')) WHERE id='g-a'",
    "DELETE FROM groups WHERE id='g-a'",
    "INSERT OR REPLACE INTO groups(rowid,id,revision,graph_version,body) SELECT rowid,'g-z',revision,graph_version,body FROM groups WHERE id='g-a'",
    "INSERT INTO meta(key,value) VALUES ('open-deltas-unrelated','1')",
  ]) {
    it(`${sql.split(" ")[0]}${sql.includes("meta") ? " (unrelated)" : sql.includes("REPLACE") ? " (rowid)" : ""}, ${indexed ? "indexed" : "live"} mode`, async () => {
      const panel = await boot(indexed);
      seedZeroQuestion(panel, "g-a");
      seedZeroQuestion(panel, "g-b");
      for (let i = 0; i < 10; i++) advanceGroupMembership(panel.store);
      const client = new Client();
      client.apply(await read(panel, client.url()));
      const foreign = new DatabaseSync(join(panel.store.stateDir, "control.sqlite"), { enableForeignKeyConstraints: false });
      try { foreign.exec(sql); } finally { foreign.close(); }
      const stale = client.url();
      for (const turnFirst of [false, true]) {
        // The cursor from before the write, before and after the membership turn repaired what it dirtied.
        if (turnFirst) for (let i = 0; i < 10; i++) advanceGroupMembership(panel.store);
        const answer = await read(panel, stale);
        expect(answer.resetRequired, `turn first: ${turnFirst}`).toBe(true);
        client.apply(answer);
        const truth = await read(panel, path);
        expect([...client.open.keys()].sort()).toEqual(truth.groups.map(g => g.groupId).sort());
        expect(client.counts).toEqual(truth.terminalCounts);
        // The next tick from the new cursor is a delta again.
        expect((await read(panel, client.url())).resetRequired).toBe(false);
      }
    });
  }
});

describe("the cursor's wire (criterion 3a)", () => {
  it("keeps the v1 shape without a generation and refuses malformed cursors", async () => {
    const panel = await boot(true);
    seedZeroQuestion(panel, "g-a");
    const first = await read(panel, path);
    expect(first).toMatchObject({ resetRequired: true, generation: 0, since: null });
    expect(await read(panel, `${path}?sinceChangeSeq=${first.changeSeq}`)).toMatchObject({ resetRequired: true, since: { changeSeq: first.changeSeq, generation: null } });
    expect(await read(panel, `${path}?sinceChangeSeq=${first.changeSeq}&generation=0`)).toMatchObject({ resetRequired: false, since: { changeSeq: first.changeSeq, generation: 0 } });
    expect(await read(panel, `${path}?sinceChangeSeq=${first.changeSeq}&generation=7`)).toMatchObject({ resetRequired: true, generation: 0 });
    for (const bad of ["generation=0", "sinceChangeSeq=1&generation=01", "sinceChangeSeq=1&generation=-1", "sinceChangeSeq=1&generation=0&x=1", "sinceChangeSeq=1&generation=1&generation=2"]) {
      expect((await get(panel, `${path}?${bad}`)).status, bad).toBe(400);
    }
  });
});
