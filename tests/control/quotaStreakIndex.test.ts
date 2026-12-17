import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installationStreaks, parseResetAt, REST_CAP_MS, REST_DEFAULT_MS, type InstallationRest } from "../../src/control/quotaRest.js";
import { openControlStore, type ControlStore } from "../../src/control/store.js";

/**
 * #644 §9.8: installationStreaks used to JSON.parse every quota or successful run ever recorded on each pump pass (98 ms
 * at 20,000 runs before addendum 3, 28-30 ms after); it now walks the runs_streak index per installation. The criteria:
 * equivalence with the old algorithm, kept here verbatim as the reference, over random histories that exercise what it
 * relied on -- ties in end time (store order breaks them), runs with no `endedAt` (their latest activity, or 0), probe
 * verdicts, a run that is both, a non-string installation, installations with no success -- and a plan with no scan of
 * `runs` outside an index.
 */
const roots: string[] = [];
const stores: ControlStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function tempStore(): Promise<ControlStore> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-quota-streak-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  stores.push(store);
  return store;
}

interface RunRow { runId: string; installation: string; at: number; quota: boolean; succeeded: boolean; detail: string | null }
/** The implementation before #644, verbatim apart from the in-place append (a pure speed change). */
function reference(store: ControlStore): Map<string, { rest: InstallationRest | null; lastSuccessAt: number | null }> {
  const rows: RunRow[] = [];
  for (const row of store.db.prepare("SELECT id, body FROM runs WHERE json_extract(body,'$.drive.failureCause.cause')='quota' OR json_extract(body,'$.drive.outcome')='succeeded' OR json_extract(body,'$.probeVerdict.verdict')='back' ORDER BY rowid").all()) {
    let body: { agent?: { agent?: unknown }; endedAt?: unknown; probeVerdict?: { verdict?: unknown }; drive?: { outcome?: unknown; failureCause?: { cause?: unknown; detail?: unknown } } };
    try { body = JSON.parse(String(row.body)); } catch { continue; }
    const installation = body.agent?.agent;
    if (typeof installation !== "string") continue;
    const quota = body.drive?.failureCause?.cause === "quota", succeeded = body.drive?.outcome === "succeeded" || body.probeVerdict?.verdict === "back";
    if (!quota && !succeeded) continue;
    const ended = typeof body.endedAt === "number" ? body.endedAt : Number(store.db.prepare("SELECT MAX(at) AS at FROM activity WHERE run_id=?").get(String(row.id))?.at ?? 0);
    const detail = typeof body.drive?.failureCause?.detail === "string" ? body.drive.failureCause.detail : null;
    rows.push({ runId: String(row.id), installation, at: ended, quota, succeeded, detail });
  }
  const streaks = new Map<string, { rest: InstallationRest | null; lastSuccessAt: number | null }>();
  const byInstallation = new Map<string, RunRow[]>();
  for (const row of rows) { const list = byInstallation.get(row.installation); if (list === undefined) byInstallation.set(row.installation, [row]); else list.push(row); }
  for (const [installation, list] of byInstallation) {
    list.sort((left, right) => left.at - right.at);
    const lastSuccess = list.map((row) => row.succeeded).lastIndexOf(true);
    const streak = list.slice(lastSuccess + 1).filter((row) => row.quota);
    const last = streak.at(-1);
    const lastSuccessAt = lastSuccess < 0 ? null : list[lastSuccess]!.at;
    if (last === undefined) { streaks.set(installation, { rest: null, lastSuccessAt }); continue; }
    const named = parseResetAt(last.detail, last.at);
    // 2026-12-17 ruling: the index compares with the same rest policy, without the former 24 h clamp.
    const vendor = named !== null && named > last.at ? named : null;
    const until = vendor ?? last.at + Math.min(REST_CAP_MS, REST_DEFAULT_MS * 2 ** Math.min(streak.length - 1, 10));
    streaks.set(installation, { rest: { installation, until, source: vendor === null ? "default" : "vendor", runId: last.runId, since: streak[0]!.at, detail: last.detail }, lastSuccessAt });
  }
  return streaks;
}

/** A small deterministic generator (mulberry32), so a red seed can be replayed. */
function random(seed: number): () => number {
  return () => { seed |= 0; seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

function seedHistory(store: ControlStore, seed: number, runs: number): void {
  const next = random(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  store.db.exec("PRAGMA foreign_keys=OFF");
  store.transaction(() => {
    for (let i = 0; i < runs; i++) {
      const id = `run-${String(i).padStart(3, "0")}`;
      const kind = pick(["ok", "ok", "quota", "quota", "probe-back", "probe-quota", "other", "both"] as const);
      const body: Record<string, unknown> = { agent: next() < 0.05 ? { agent: 7 } : { agent: pick(["a", "b", "c"]) } };
      // Few distinct end times, so ties are common; some runs carry none.
      // A string `endedAt` is not a time: the old code took the activity instead (§9.8 review item 1).
      if (next() < 0.8) body.endedAt = pick([100, 200, 200, 300, 400, "300"]);
      if (kind === "ok") body.drive = { outcome: "succeeded" };
      if (kind === "quota") body.drive = { outcome: "failed", failureCause: { cause: "quota", detail: pick([null, "resets 3am", "try again later", 5]) } };
      if (kind === "probe-back") body.probeVerdict = { verdict: "back" };
      if (kind === "probe-quota") { body.probeVerdict = { verdict: "quota" }; body.drive = { outcome: "failed", failureCause: { cause: "quota" } }; }
      if (kind === "other") body.drive = { outcome: "failed", failureCause: { cause: "crash" } };
      if (kind === "both") body.drive = { outcome: "succeeded", failureCause: { cause: "quota", detail: "x" } };
      store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,1,0,?)").run(id, "g", "t", JSON.stringify(body));
      if (typeof body.endedAt !== "number" && next() < 0.7) for (const at of [pick([150, 250, 350]), pick([150, 250, 350])])
        store.db.prepare("INSERT INTO activity(group_id,run_id,at,kind,body) VALUES ('g',?,?,'x','{}')").run(id, at);
    }
  });
  store.db.exec("PRAGMA foreign_keys=ON");
}
const sorted = (map: Map<string, unknown>) => [...map].sort(([a], [b]) => a.localeCompare(b));

describe("installationStreaks reads only the current streak and answers as before (#644 §9.8)", () => {
  it("equals the old algorithm on 200 random histories", async () => {
    const store = await tempStore();
    let restsSeen = 0;
    for (let seed = 1; seed <= 200; seed++) {
      store.db.exec("DELETE FROM activity; DELETE FROM runs;");
      seedHistory(store, seed, 1 + (seed % 40));
      const expected = reference(store);
      restsSeen += [...expected.values()].filter((entry) => entry.rest !== null).length;
      expect({ seed, streaks: sorted(installationStreaks(store)) }).toEqual({ seed, streaks: sorted(expected) });
    }
    // The histories did exercise rests, not only empty answers.
    expect(restsSeen).toBeGreaterThan(50);
  });

  it("plans no scan of runs outside the streak index", async () => {
    const store = await tempStore();
    seedHistory(store, 11, 40);
    const plans: string[] = [];
    const all = StatementSync.prototype.all, iterate = StatementSync.prototype.iterate;
    const record = function (this: StatementSync, args: unknown[]) {
      for (const row of store.db.prepare(`EXPLAIN QUERY PLAN ${this.sourceSQL}`).all(...(args as never[]))) plans.push(String(row.detail));
    };
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (this: StatementSync, ...args: unknown[]) { if (!this.sourceSQL.startsWith("EXPLAIN")) record.call(this, args); return all.apply(this, args as never); } as never);
    vi.spyOn(StatementSync.prototype, "iterate").mockImplementation(function (this: StatementSync, ...args: unknown[]) { record.call(this, args); return iterate.apply(this, args as never); } as never);
    try { installationStreaks(store); } finally { vi.restoreAllMocks(); }
    expect(plans.some((detail) => detail.includes("runs_streak"))).toBe(true);
    expect(plans.filter((detail) => /^SCAN runs\b/.test(detail) && !detail.includes("USING"))).toEqual([]);
    // No sort of the walked rows: the index serves ENDED DESC, rowid DESC.
    expect(plans.filter((detail) => detail.includes("TEMP B-TREE"))).toEqual([]);
  });

  // §9.8 review item 2: the one deliberate deviation -- the old read threw on such a body.
  it("skips a run whose body is not JSON instead of failing the whole read", async () => {
    const store = await tempStore();
    seedHistory(store, 7, 10);
    const before = sorted(installationStreaks(store));
    store.db.exec("PRAGMA foreign_keys=OFF");
    store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('broken','g','t',1,0,'{not json')").run();
    expect(sorted(installationStreaks(store))).toEqual(before);
  });
});
