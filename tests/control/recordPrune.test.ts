/**
 * Tester #560, the row half (spec docs/superpowers/specs/2026-12-02-control-db-row-reclaim-design.md, Revision 1). A sealed
 * single call's prompt is pruned from its start envelope; the record, its key and every other field stay; any strict read
 * of it fails closed by name; the panel's daily pass is bounded, persisted and switchable. Why each case matters is said
 * in its name. Rule 17: every store is a temp directory; nothing reads or writes the real ~/.orca.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { dryRunArtifactReclaim } from "../../src/control/artifactReclaim.js";
import { ControlError } from "../../src/control/errors.js";
import { readStartEnvelope, taskResultOwnerOf } from "../../src/control/executionDriver.js";
import { openControlStore, type ControlStore } from "../../src/control/store.js";
import { OUTBOX_QUEUE_KINDS, OUTBOX_RECORD_KINDS } from "../../src/control/outboxKinds.js";
import { readCanonicalRecord, writeCanonicalRecord } from "../../src/control/snapshot.js";
import {
  DAY_MS, dryRunRecordPruneAt, planRecordPrune, pruneRecordBatch, readRecordPrunePass, recordPruneStep, RECORD_PRUNE_PASS_LIMIT,
} from "../../src/control/recordPrune.js";
import { diskCheck, recordPruneFact } from "../../src/commands/status.js";
import { formatBytes } from "../../src/control/diskUsage.js";
import { openTestStore } from "./fixtures/store.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const NOW = Date.UTC(2026, 11, 2, 12);
const OLD = NOW - 90 * DAY_MS;
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

function seedGroup(store: ControlStore, id: string) {
  store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(id, 1, 1, JSON.stringify({ status: "ready" }));
}
function envelopeOf(runId: string, prompt: string) {
  return { claim: { runId, ownerToken: `owner-${runId}`, generation: 1, groupId: "g", taskId: null }, contractHash: "c".repeat(64), protocol: 1,
    work: { kind: "single-call", prompt, responseSchema: { type: "object" }, maxOutputTokens: 100, sourceDir: "/nowhere" } };
}
/** A single call's start envelope and its run, by default sealed 90 days ago. */
function seedCall(store: ControlStore, runId: string, options: { prompt?: string; run?: Record<string, unknown>; active?: boolean; claimRunId?: string; groupId?: string; inTransaction?: boolean } = {}): string {
  const groupId = options.groupId ?? "g";
  const json = canonicalBytes(envelopeOf(options.claimRunId ?? runId, options.prompt ?? `review prompt of ${runId} ${"x".repeat(2000)}`)).toString("utf8");
  const hash = sha(json);
  if (options.inTransaction === true) writeCanonicalRecord(store, groupId, hash, json);
  else store.transaction(() => writeCanonicalRecord(store, groupId, hash, json));
  store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run(runId, groupId, "review-1", 1, options.active === true ? 1 : 0,
    JSON.stringify({ runId, groupId, phase: "single-call", purpose: "requirement-review", state: "settled-restartable", endedAt: OLD, executionId: "e1",
      unknown: { work: false, handoff: false }, drive: { envelopeHash: hash }, ...options.run }));
  return hash;
}
const bodyOf = (store: ControlStore, hash: string) => String(store.db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(hash)!.body);

/** Spec Revision 2: the daily pass is off unless a person turns it on, so the world these tests prune in has it on. */
async function world(prune: boolean | null = true) {
  const h = await openTestStore({ now: () => NOW });
  seedGroup(h.store, "g");
  if (prune !== null) setSettings(h.store, JSON.stringify({ maxRunningGroups: 3, recordPrune: prune }));
  return h;
}

function setSettings(s: { db: { prepare(sql: string): { run(...args: unknown[]): unknown } } }, body: string): void {
  s.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?) ON CONFLICT(singleton) DO UPDATE SET body=excluded.body").run(body);
}

describe("the prune rule takes only a sealed single call's envelope (§2.1)", () => {
  it("names every other envelope with the guard that keeps it, so a loosened guard shows as an extra pruned record", async () => {
    const h = await world();
    try {
      const s = h.store;
      const ok = seedCall(s, "r-ok");
      seedCall(s, "r-recent", { run: { endedAt: NOW - DAY_MS } });
      seedCall(s, "r-noend", { run: { endedAt: undefined } });
      seedCall(s, "r-recoverable", { run: { state: "settled-recoverable" } });
      seedCall(s, "r-active", { active: true });
      seedCall(s, "r-unknown", { run: { unknown: { work: true, handoff: false } } });
      seedCall(s, "r-outbox");
      s.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,0)").run("projection:x", "projection", JSON.stringify({ runId: "r-outbox" }));
      const shared = seedCall(s, "r-shared");
      s.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run("r-shared-2", "g", "w", 1, 0,
        JSON.stringify({ state: "settled-failed", endedAt: OLD, drive: { envelopeHash: shared } }));
      seedCall(s, "r-unowned", { claimRunId: "someone-else" });
      // A body that no longer verifies against its key (edited in place).
      const bad = seedCall(s, "r-bad");
      s.db.prepare("UPDATE execution_snapshots SET body=? WHERE hash=?").run(bodyOf(s, bad).replace("review prompt", "edited prompt"), bad);
      // A loop run's envelope (no prompt; its own readers verify it whole) is never this rule's, however old its run.
      const loop = canonicalBytes({ ...envelopeOf("r-loop", ""), work: { kind: "loop", contract: { goal: "x" }, sourceDir: "/nowhere" } }).toString("utf8");
      s.transaction(() => writeCanonicalRecord(s, "g", sha(loop), loop));
      s.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)").run("r-loop", "g", "a", 1, 0,
        JSON.stringify({ runId: "r-loop", phase: "work", state: "settled-failed", endedAt: OLD, unknown: { work: false, handoff: false }, drive: { envelopeHash: sha(loop) } }));
      const plan = planRecordPrune(s.db, { now: NOW });
      expect(plan.prunable.map((c) => c.hash)).toEqual([ok]);
      expect(Object.fromEntries(plan.skipped.map((e) => [e.reason, e.count]))).toEqual({
        "too-recent": 1, "no-ended-at": 1, "run-live": 2, "usage-unsettled": 1, "named-by-undelivered:projection": 1,
        "envelope-shared": 1, "envelope-unowned": 1, "record-unverifiable": 1,
      });
    } finally { await h.dispose(); }
  });

  it("prunes a snapshot named by a legacy undelivered record and preserves the outbox row", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedCall(s, "r-record");
      const body = '{ "runId": "r-record", "note": "历史" }';
      s.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,0)").run("estimate-claim:x", "estimate-claim", body);

      expect(s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 })).pruned).toBe(1);
      expect(s.db.prepare("SELECT kind, body, delivered FROM outbox WHERE id=?").get("estimate-claim:x")).toEqual({
        kind: "estimate-claim", body, delivered: 0,
      });
    } finally { await h.dispose(); }
  });

  it("protects only snapshots named by undelivered unknown kinds, even in malformed bodies", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedCall(s, "r-future-id");
      const namedHash = seedCall(s, "r-future-body");
      const eligible = seedCall(s, "r-future-delivered");
      const insert = s.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,?)");
      insert.run("future:r-future-id", "future-kind", "{}", 0);
      insert.run("future:malformed", "future-kind", `invalid JSON naming ${namedHash}`, 0);
      insert.run("future:r-future-delivered", "future-kind", "{}", 1);

      const plan = planRecordPrune(s.db, { now: NOW });
      expect(plan.prunable.map((c) => c.hash)).toEqual([eligible]);
      expect(plan.skipped).toMatchObject([{ reason: "named-by-undelivered:future-kind", count: 2 }]);
    } finally { await h.dispose(); }
  });

  it("derives the record-prune exclusion from the shared kind lists for every known kind", async () => {
    const h = await world();
    try {
      const s = h.store;
      const insert = s.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,0)");
      const records = OUTBOX_RECORD_KINDS.map((kind) => {
        const runId = `r-record-${kind}`;
        const hash = seedCall(s, runId);
        insert.run(`record:${kind}`, kind, JSON.stringify({ runId }));
        return hash;
      });
      for (const kind of OUTBOX_QUEUE_KINDS) {
        const runId = `r-queue-${kind}`;
        seedCall(s, runId);
        insert.run(`queue:${kind}`, kind, JSON.stringify({ runId }));
      }
      const plan = planRecordPrune(s.db, { now: NOW });
      expect(plan.prunable.map((c) => c.hash).sort()).toEqual([...records].sort());
      expect(Object.fromEntries(plan.skipped.map((entry) => [entry.reason, entry.count]))).toEqual(
        Object.fromEntries(OUTBOX_QUEUE_KINDS.map((kind) => [`named-by-undelivered:${kind}`, 1])),
      );
    } finally { await h.dispose(); }
  });
});

describe("a pruned record keeps everything but the prompt text, and fails closed by name (§2.2, §2.3)", () => {
  it("keeps the key, the group and every other field, and the prompt's digest and size", async () => {
    const h = await world();
    try {
      const s = h.store;
      const prompt = "the review prompt ✓ " + "y".repeat(5000);
      const hash = seedCall(s, "r1", { prompt });
      const originalJson = bodyOf(s, hash);
      const original = JSON.parse(originalJson) as Record<string, unknown> & { work: Record<string, unknown> };
      const result = s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 }));
      expect(result.pruned).toBe(1);
      const row = s.db.prepare("SELECT group_id, body FROM execution_snapshots WHERE hash=?").get(hash)!;
      expect(String(row.group_id)).toBe("g");
      const pruned = JSON.parse(String(row.body));
      expect(String(row.body)).toBe(canonicalBytes(pruned).toString("utf8"));
      expect(pruned).toMatchObject({ schema: "orca-pruned-record-v1", of: hash, rule: "single-call-prompt", prunedAt: NOW });
      expect(pruned.removed["work.prompt"]).toEqual({ bytes: Buffer.byteLength(prompt), sha256: sha(prompt), names: [] });
      expect(canonicalBytes(pruned.record).toString("utf8")).toBe(canonicalBytes({ ...original, work: { ...original.work, prompt: "" } }).toString("utf8"));
      expect(result.bytes).toBe(Buffer.byteLength(originalJson) - Buffer.byteLength(String(row.body)));
    } finally { await h.dispose(); }
  });

  it("every strict read and a re-write of the original say record-pruned:<hash>, so a misclassified reader is named", async () => {
    const h = await world();
    try {
      const s = h.store;
      const hash = seedCall(s, "r1");
      const json = bodyOf(s, hash);
      s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 }));
      const detail = (fn: () => unknown) => { try { fn(); return "no error"; } catch (error) { return error instanceof ControlError ? `${error.code}:${error.detail}` : String(error); } };
      expect(detail(() => readCanonicalRecord(s, hash))).toBe(`recovery-blocked:record-pruned:${hash}`);
      expect(detail(() => readCanonicalRecord(s, hash, new Map([[hash, bodyOf(s, hash)]])))).toBe(`recovery-blocked:record-pruned:${hash}`);
      expect(detail(() => readStartEnvelope(s, JSON.parse(String(s.db.prepare("SELECT body FROM runs WHERE id='r1'").get()!.body))))).toBe(`recovery-blocked:record-pruned:${hash}`);
      expect(detail(() => s.transaction(() => writeCanonicalRecord(s, "g", hash, json)))).toBe(`recovery-blocked:record-pruned:${hash}`);
    } finally { await h.dispose(); }
  });

  it("the task-result collector leaves a single call before reading its (pruned) envelope", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedCall(s, "r1");
      s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 }));
      expect(taskResultOwnerOf({ store: s, router: undefined as never }, "r1")).toBeNull();
    } finally { await h.dispose(); }
  });

  it("carries the artifact keys the prompt named, so the artifact pass plans exactly as before", async () => {
    const h = await world();
    try {
      const s = h.store;
      const bytes = "an artifact only a prompt names";
      const id = `sha256-${sha(bytes)}`;
      mkdirSync(join(s.stateDir, "artifacts", id), { recursive: true, mode: 0o700 });
      writeFileSync(join(s.stateDir, "artifacts", id, "data"), bytes, { mode: 0o600 });
      s.db.prepare("INSERT INTO artifacts(id,hash,body) VALUES (?,?,?)").run(id, sha(bytes), JSON.stringify({ path: `artifacts/${id}/data` }));
      const hash = seedCall(s, "r1", { prompt: `see the stored file ${id} for the diff` });
      const plan = () => dryRunArtifactReclaim({ db: s.db, stateDir: s.stateDir, now: NOW });
      const before = plan();
      s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 }));
      expect(JSON.parse(bodyOf(s, hash)).removed["work.prompt"].names).toContain(id);
      expect(plan()).toEqual(before);
    } finally { await h.dispose(); }
  });

  it("leaves other record kinds and the views that read them alone", async () => {
    const h = await world();
    try {
      const s = h.store;
      const plan = canonicalBytes({ schema: "orca-control-plan-v1", tasks: [] }).toString("utf8");
      s.transaction(() => writeCanonicalRecord(s, "g", sha(plan), plan));
      seedCall(s, "r1");
      s.transaction(() => pruneRecordBatch(s, { now: NOW, max: 10 }));
      expect(readCanonicalRecord(s, sha(plan))).toBe(plan);
    } finally { await h.dispose(); }
  });
});

describe("the daily pass (§2.6)", () => {
  const seedMany = (s: ControlStore, n: number) => s.transaction(() => { for (let i = 0; i < n; i += 1) seedCall(s, `r${String(i).padStart(5, "0")}`, { prompt: `p${i}`, inTransaction: true }); });
  const prunedCount = (s: ControlStore) => Number(s.db.prepare("SELECT count(*) AS n FROM execution_snapshots WHERE json_extract(body,'$.schema')='orca-pruned-record-v1'").get()!.n);

  it("prunes at most one batch per step, each in its own transaction, so other work interleaves", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedMany(s, 250);
      expect(recordPruneStep(s, NOW)).toMatchObject({ pruned: 100, remaining: 150, completed: false });
      expect(prunedCount(s)).toBe(100);
      expect(readRecordPrunePass(s.db)).toMatchObject({ startedAt: NOW, pruned: 100, remaining: 150 });
      expect(readRecordPrunePass(s.db)!.completedAt).toBeUndefined();
      // A record that becomes ineligible while the pass is open is not pruned by a later step of the same pass.
      s.db.prepare("INSERT INTO outbox(id,kind,body,delivered) VALUES (?,?,?,0)").run("late", "projection", JSON.stringify({ runId: "r00249" }));
      expect(recordPruneStep(s, NOW + 1)).toMatchObject({ pruned: 100, completed: false });
      expect(recordPruneStep(s, NOW + 2)).toMatchObject({ pruned: 49, remaining: 0, completed: true });
      expect(prunedCount(s)).toBe(249);
      expect(JSON.parse(bodyOf(s, String(s.db.prepare("SELECT json_extract(body,'$.drive.envelopeHash') AS h FROM runs WHERE id='r00249'").get()!.h))).work.prompt).toBe("p249");
    } finally { await h.dispose(); }
  });

  it("returns the pages a batch freed to the file system in an incremental store (retention remainder R1.5)", async () => {
    // Why: rows shrink but the file would not; a born-incremental store gives the bytes back in the batch's transaction.
    // mutation (remove the batch's PRAGMA incremental_vacuum) -> red: free pages stay and the file does not shrink.
    const h = await world();
    try {
      const s = h.store, path = join(s.stateDir, "control.sqlite");
      s.transaction(() => { for (let i = 0; i < 40; i += 1) seedCall(s, `big${i}`, { prompt: `p${i} ${"y".repeat(20_000)}`, inTransaction: true }); });
      const pragma = (name: string) => Number(Object.values(s.db.prepare(`PRAGMA ${name}`).get() as object)[0]);
      expect(pragma("auto_vacuum")).toBe(2);
      const before = statSync(path).size;
      expect(recordPruneStep(s, NOW)).toMatchObject({ pruned: 40 });
      expect(pragma("freelist_count")).toBe(0);
      expect(statSync(path).size).toBeLessThan(before - 40 * 15_000);
    } finally { await h.dispose(); }
  });

  it("closes a pass at the pass limit", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedMany(s, RECORD_PRUNE_PASS_LIMIT + 100);
      let last: ReturnType<typeof recordPruneStep> = null;
      for (let i = 0; i < 40 && (last === null || !("completed" in last) || !last.completed); i += 1) last = recordPruneStep(s, NOW + i);
      expect(prunedCount(s)).toBe(RECORD_PRUNE_PASS_LIMIT);
      expect(readRecordPrunePass(s.db)).toMatchObject({ pruned: RECORD_PRUNE_PASS_LIMIT, remaining: 100 });
      expect(readRecordPrunePass(s.db)!.completedAt).toBeDefined();
    } finally { await h.dispose(); }
  }, loadScaledMs(60_000));

  it("runs once a day across a restart: the pass state is in the store, not in the process", async () => {
    const h = await world();
    try {
      seedCall(h.store, "r1");
      expect(recordPruneStep(h.store, NOW)).toMatchObject({ pruned: 1, completed: true });
      seedCall(h.store, "r2");
      h.store.close();
      const reopened = await openControlStore({ stateDir: h.store.stateDir, now: () => NOW });
      try {
        expect(recordPruneStep(reopened, NOW + 3_600_000)).toBeNull();
        expect(planRecordPrune(reopened.db, { now: NOW }).total).toBe(1);
        expect(recordPruneStep(reopened, NOW + DAY_MS)).toMatchObject({ pruned: 1, completed: true });
      } finally { reopened.close(); }
    } finally { await h.dispose(); }
  });

  it("does nothing while the setting is off or absent; only an explicit on prunes (Revision 2)", async () => {
    const h = await world(null);
    try {
      const s = h.store;
      seedCall(s, "r1");
      // Revision 2: no settings row at all is off -- a fresh install never drops a prompt nobody asked it to drop.
      expect(recordPruneStep(s, NOW)).toBeNull();
      setSettings(s, JSON.stringify({ maxRunningGroups: 3 }));
      expect(recordPruneStep(s, NOW)).toBeNull();
      setSettings(s, JSON.stringify({ maxRunningGroups: 3, recordPrune: false }));
      expect(recordPruneStep(s, NOW)).toBeNull();
      expect(prunedCount(s)).toBe(0);
      expect(readRecordPrunePass(s.db)).toBeNull();
      setSettings(s, JSON.stringify({ maxRunningGroups: 3, recordPrune: true }));
      expect(recordPruneStep(s, NOW)).toMatchObject({ pruned: 1 });
    } finally { await h.dispose(); }
  });

  it("records a failed batch in its pass state instead of throwing into the driver's round", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedCall(s, "r1");
      setSettings(s, "{not json");
      const out = recordPruneStep(s, NOW);
      expect(out).toMatchObject({ failed: expect.any(String) });
      const pass = readRecordPrunePass(s.db)!;
      expect(pass.failure?.at).toBe(NOW);
      expect(pass.completedAt).toBe(NOW);
      expect(await recordPruneFact(join(s.stateDir, "control.sqlite"), formatBytes)).toMatch(/^failed: /);
    } finally { await h.dispose(); }
  });
});

describe("what a person sees (§2.6)", () => {
  it("status --disk names the last pass, never-run, and off", async () => {
    const h = await world();
    try {
      const s = h.store, db = join(s.stateDir, "control.sqlite");
      expect(await recordPruneFact(db, formatBytes)).toBe("never");
      seedCall(s, "r1");
      recordPruneStep(s, NOW);
      expect(await recordPruneFact(db, formatBytes)).toMatch(/^2026-12-02T12:00:00\.000Z, 1 prompts, /);
      expect((await diskCheck({ env: {}, stateDirFlag: s.stateDir, checkout: s.stateDir })).fact).toContain("last record prune: 2026-12-02T12:00:00.000Z, 1 prompts, ");
      setSettings(s, JSON.stringify({ maxRunningGroups: 3, recordPrune: false }));
      expect(await recordPruneFact(db, formatBytes)).toBe("off (orca orchestration set --record-prune on)");
      setSettings(s, JSON.stringify({ maxRunningGroups: 3 }));
      expect(await recordPruneFact(db, formatBytes)).toBe("off (orca orchestration set --record-prune on)");
    } finally { await h.dispose(); }
  });

  it("with no settings row at all, the dry run and status --disk both say off (Revision 2)", async () => {
    const h = await world(null);
    try {
      const s = h.store, db = join(s.stateDir, "control.sqlite");
      seedCall(s, "r1");
      expect(dryRunRecordPruneAt(db, NOW)).toMatchObject({ prunable: 1, enabled: false });
      expect(await recordPruneFact(db, formatBytes)).toBe("off (orca orchestration set --record-prune on)");
    } finally { await h.dispose(); }
  });

  it("the dry run changes no byte of the control directory and lists every record kind", async () => {
    const h = await world();
    try {
      const s = h.store;
      seedCall(s, "r1");
      const snapshot = () => readdirSync(s.stateDir).sort().map((name) => { try { return `${name}:${sha(readFileSync(join(s.stateDir, name)))}`; } catch { return `${name}:dir`; } });
      const before = snapshot();
      const result = dryRunRecordPruneAt(join(s.stateDir, "control.sqlite"), NOW);
      expect(snapshot()).toEqual(before);
      expect(result).toMatchObject({ prunable: 1, enabled: true, lastPass: null });
      setSettings(s, JSON.stringify({ maxRunningGroups: 3 }));
      expect(dryRunRecordPruneAt(join(s.stateDir, "control.sqlite"), NOW).enabled).toBe(false);
      expect(result.kinds.map((k) => k.kind)).toContain("start-envelope:single-call");
    } finally { await h.dispose(); }
  });
});
