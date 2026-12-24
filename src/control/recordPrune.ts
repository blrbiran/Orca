import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { keysIn, readUniverse } from "./artifactReclaim.js";
import { canonicalBytes } from "./canonicalJson.js";
import { databaseReadout, type DatabaseReadout } from "./databaseReadout.js";
import { OUTBOX_PENDING_NON_RECORD_PREDICATE, OUTBOX_RECORD_KINDS } from "./outboxKinds.js";
import { readOrchestrationSettings } from "./orchestration.js";
import { PRUNED_RECORD_SCHEMA } from "./snapshot.js";
import type { ControlStore } from "./store.js";

/**
 * Tester #560, the row half (spec 2026-12-02-control-db-row-reclaim-design.md, Revision 1). `execution_snapshots` is Orca's
 * content-addressed store of canonical records; measured on one machine, 59 % of its bytes were the `work.prompt` of
 * single-call start envelopes whose runs had long ended. A record is never deleted here: only that one field of that one
 * kind is pruned, and only once its run is sealed (§2.1 S1-S5). The pruned body keeps the key, every other field, the
 * prompt's digest and size, and the artifact keys the prompt named (so `orca gc --include-artifacts` plans the same).
 *
 * Every strict read of a pruned record fails closed by name (snapshot.ts `record-pruned:<hash>`). RECORD_READ_SITES below is
 * the classified list of every source file that names this store; tests/control/recordPruneRegistry.test.ts keeps it
 * complete, so a new reader is classified before it ships.
 *
 * The panel runs one batch per driver round while a daily pass is open (recordPruneStep); `orca gc --include-records` only
 * plans (planRecordPrune, read-only). The orchestration setting `recordPrune` turns the pass on; absent is off (Revision 2).
 */
export const DAY_MS = 86_400_000;
export const RECORD_PRUNE_AGE_MS = 30 * DAY_MS;
export const RECORD_PRUNE_BATCH = 100;
export const RECORD_PRUNE_PASS_LIMIT = 2_000;
export const RECORD_PRUNE_EVERY_MS = DAY_MS;
export const RECORD_PRUNE_RULE = "single-call-prompt";
export const RECORD_PRUNE_META_KEY = "recordPrunePass";
/** §2.1 S3: a single call's end states whose envelope no reader asks for again. `settled-recoverable` is not one (priorFailures.ts). */
export const PRUNABLE_END_STATES: ReadonlySet<string> = new Set(["settled-restartable", "settled-failed", "settled-unrecoverable", "failed-before-provider"]);

/** §2.4: every source file that names the store, how often, and why that is safe once a prompt is pruned. */
export type ReadSiteClass = "prompt-live" | "envelope-live" | "loop-only" | "other-kind" | "raw-sql" | "holder-scan" | "prune";
export interface ReadSite { readCanonicalRecord: number; readStartEnvelope: number; table: number; classes: ReadSiteClass[]; why: string }
export const RECORD_READ_SITES: Readonly<Record<string, ReadSite>> = {
  "src/commands/local/store.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["raw-sql"], why: "`store verify` hashes every row; a pruned marker is recognised by name and skipped as non-canonical (store.ts, line 136)" },
  "src/control/agentSwitch.ts": { readCanonicalRecord: 2, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot records of a proposal" },
  "src/control/orphanGc.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["holder-scan"], why: "lists the hashes of an orphan group's rows to free their artifacts; reads no body, so a pruned row reads the same" },
  "src/control/orphanReclaim.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["holder-scan"], why: "lists an orphan group's row hashes for the reclaim plan; reads no body" },
  "src/control/orphanRows.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 2, classes: ["raw-sql"], why: "exports, then deletes, a reclaimed orphan group's rows whole; never parses a record" },
  "src/control/artifactReclaim.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["holder-scan"], why: "every column is an artifact holder; pruned bodies carry the prompt's artifact keys in `names`" },
  "src/control/checks/settings.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["raw-sql"], why: "scans a review group's rows for the model-review record kind only" },
  "src/control/contractAmendment.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot record" },
  "src/control/debugClosing.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "debug input record" },
  "src/control/driverHandoff.ts": { readCanonicalRecord: 0, readStartEnvelope: 4, table: 0, classes: ["envelope-live"], why: "handoff and inspect of a live run" },
  // Ruling (#273, 2026-12-05): 「这次批准改写所有必要的判据。」 The 21st start-envelope read is the B' re-inspect of
  // the same live run after a dead saved-recovery settles; it is a live-run driver path, not a pruned-prompt reader.
  // #644 round nine: the 22nd is round eight's feedContextUsage ("feat(control): activate context observation ..."), which
  // reads the envelope of a live run (it returns early once the report carries a terminal) -- envelope-live, as the rest.
  // That commit's gate did not select this criterion; main was red here from it until this line.
  "src/control/driverRunState.ts": { readCanonicalRecord: 1, readStartEnvelope: 1, table: 0, classes: ["envelope-live"], why: "shared loader of the frozen envelope for the driver and handoff of a live run" },
  "src/control/executionDriver.ts": { readCanonicalRecord: 1, readStartEnvelope: 21, table: 1, classes: ["envelope-live", "prompt-live", "raw-sql"], why: "driver paths of live runs; single-call settlement reads the prompt while the run settles; the debug-input existence check; the task-result resolver leaves single calls before reading" },
  "src/control/executionSnapshot.ts": { readCanonicalRecord: 3, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot and derived contract records" },
  "src/control/fundedAllowance.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "derived contract record" },
  "src/control/groupSingleCall.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "single-call contract record (no prompt)" },
  "src/control/groupTaskAppend.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot record" },
  "src/control/historyAcceptance.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "history acceptance evidence record" },
  "src/control/integrationPass.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "debug input record" },
  "src/control/migrations.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 1, classes: ["raw-sql"], why: "table definition" },
  "src/control/noChangeJudge.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "single-call contract record (no prompt)" },
  "src/control/observedPathAmendment.ts": { readCanonicalRecord: 2, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "amendment and contract records" },
  "src/control/priorFailures.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["envelope-live"], why: "a continuation's predecessor (loop runs; settled-recoverable is never pruned)" },
  "src/control/queries.ts": { readCanonicalRecord: 2, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "plan and contract records" },
  // The request-scoped memo names the snapshot table only in prose (the store query and its fail-closed read stay in
  // snapshot.ts); it adds no read path of its own and no new prompt reach.
  "src/control/readScope.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 2, classes: ["raw-sql"], why: "prose only: the memo mentions the table to explain what it caches; the actual strict read is snapshot.ts's readCanonicalRecord, which fails closed by name" },
  "src/control/recordPrune.ts": { readCanonicalRecord: 0, readStartEnvelope: 0, table: 6, classes: ["prune"], why: "this module" },
  "src/control/requirementExport.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "requirement document record" },
  "src/control/requirementReview.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["prompt-live"], why: "#544: the review's evaluate reads the prompt it sent, at settlement" },
  "src/control/retryAfter.ts": { readCanonicalRecord: 2, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot record" },
  "src/control/retryGrant.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "dispatch envelope record" },
  "src/control/savedResultNoDispatch.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["loop-only"], why: "saved-result proof of a loop run" },
  "src/control/savedResultRecovery.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["loop-only"], why: "source envelope of a loop run (refuses any other kind)" },
  "src/control/snapshot.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 3, classes: ["raw-sql"], why: "the store's own write and strict read; a pruned record fails closed by name" },
  "src/control/taskAmendments.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "task amendment record" },
  "src/control/taskResultStore.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["loop-only"], why: "identity of a run with task results (loop runs only)" },
  "src/control/webDispatch.ts": { readCanonicalRecord: 3, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "execution snapshot and dispatch envelope records" },
  "src/control/webService.ts": { readCanonicalRecord: 2, readStartEnvelope: 1, table: 0, classes: ["other-kind", "envelope-live"], why: "snapshot records and lost-worker settle of a live blocked run (2 reads: 9c314f011 retired the estimate-contract path, contractAmendment.ts took the amendment's)" },
  "src/flow/calls.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "flow call contract record (spec Q3: its prompt is not pruned)" },
  // #644 R9-6: the two reads moved byte for byte with recordOfExecution/writeRecord into kernelBase.ts.
  "src/flow/kernelBase.ts": { readCanonicalRecord: 2, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "flow template and output records" },
  "src/panel/attemptReview.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["other-kind"], why: "derived contract record" },
  "src/panel/controlViews.ts": { readCanonicalRecord: 5, readStartEnvelope: 0, table: 2, classes: ["other-kind", "raw-sql"], why: "plan, budget, contract and document records; owner lookup by hash; the scoped history owner check re-reads a plan record and keeps the original refusal when it is pruned" },
  "src/panel/taskResults.ts": { readCanonicalRecord: 1, readStartEnvelope: 0, table: 0, classes: ["loop-only"], why: "identity of a run with task results (loop runs only)" },
};

type Db = Pick<DatabaseSync, "prepare">;
export interface PruneCandidate { hash: string; runId: string; groupId: string; endedAt: number; bytes: number; promptBytes: number }
export interface PruneSkip { reason: string; count: number; bytes: number }
export interface PrunePlan { prunable: PruneCandidate[]; total: number; promptBytes: number; skipped: PruneSkip[] }

interface RunRef { id: string; active: boolean; body: Record<string, unknown> }

function sha256(text: string): string { return createHash("sha256").update(text, "utf8").digest("hex"); }

/** The record verifies against its key exactly as snapshot.ts readCanonicalRecord checks it. */
function verified(hash: string, body: string, parsed: unknown): boolean {
  try { const bytes = canonicalBytes(parsed); return bytes.toString("utf8") === body && createHash("sha256").update(bytes).digest("hex") === hash; }
  catch { return false; }
}

/**
 * §2.1: what a pass would prune now, oldest run end first, and every other single-call envelope by skip reason. Read-only:
 * the dry run calls it on a read-only connection; the pass calls it inside its own write transaction, so every guard is
 * checked against the store as it is when the batch commits.
 */
export function planRecordPrune(db: Db, input: { now: number; limit?: number }): PrunePlan {
  const cutoff = input.now - RECORD_PRUNE_AGE_MS;
  // Every run that names an envelope, by hash; a run body that does not parse is searched as text (it may name any hash).
  const byEnvelope = new Map<string, RunRef[]>();
  const unreadableRuns: string[] = [];
  for (const row of db.prepare("SELECT id, active, body FROM runs").all() as Array<{ id: unknown; active: unknown; body: unknown }>) {
    let body: Record<string, unknown> | null = null;
    try { const value = JSON.parse(String(row.body)) as unknown; if (value !== null && typeof value === "object" && !Array.isArray(value)) body = value as Record<string, unknown>; } catch { body = null; }
    if (body === null) { unreadableRuns.push(String(row.body)); continue; }
    const hash = (body.drive as { envelopeHash?: unknown } | undefined)?.envelopeHash;
    if (typeof hash !== "string") continue;
    const list = byEnvelope.get(hash) ?? [];
    list.push({ id: String(row.id), active: Number(row.active) === 1, body });
    byEnvelope.set(hash, list);
  }
  const pending = (db.prepare(`SELECT id, kind, body FROM outbox WHERE ${OUTBOX_PENDING_NON_RECORD_PREDICATE}`).all(...OUTBOX_RECORD_KINDS) as Array<{ id: unknown; kind: unknown; body: unknown }>)
    .map((row) => ({ kind: String(row.kind), text: `${String(row.id)}\n${String(row.body)}` }));
  const skips = new Map<string, PruneSkip>();
  const sizeOf = db.prepare("SELECT length(CAST(body AS BLOB)) AS n, substr(body,1,90) AS head FROM execution_snapshots WHERE hash=?");
  const skip = (reason: string, bytes: number) => { const entry = skips.get(reason) ?? { reason, count: 0, bytes: 0 }; entry.count += 1; entry.bytes += bytes; skips.set(reason, entry); };
  // S2-S5 first, from the run rows alone (no envelope body is read): the step stays cheap however many envelopes the store
  // holds. Only a single call's run (`phase` single-call or estimate) can own a single-call envelope.
  const sealed: Array<{ hash: string; run: RunRef; endedAt: number; bytes: number }> = [];
  for (const [hash, refs] of byEnvelope) {
    const owner = refs.find((ref) => ref.body.phase === "single-call" || ref.body.phase === "estimate");
    if (owner === undefined) continue;
    const row = sizeOf.get(hash) as { n: unknown; head: unknown } | undefined;
    if (row === undefined) continue;
    if (String(row.head).startsWith(`{"of":"${hash}"`)) continue; // already pruned
    const bytes = Number(row.n);
    if (refs.length > 1 || unreadableRuns.some((text) => text.includes(hash))) { skip("envelope-shared", bytes); continue; }
    const run = owner;
    if (run.active || !PRUNABLE_END_STATES.has(String(run.body.state))) { skip("run-live", bytes); continue; }
    const endedAt = run.body.endedAt;
    if (typeof endedAt !== "number" || !Number.isFinite(endedAt)) { skip("no-ended-at", bytes); continue; }
    if (endedAt > cutoff) { skip("too-recent", bytes); continue; }
    const unknown = run.body.unknown as { work?: unknown; handoff?: unknown } | undefined;
    if (unknown?.work === true || unknown?.handoff === true) { skip("usage-unsettled", bytes); continue; }
    const named = pending.find((entry) => entry.text.includes(run.id) || entry.text.includes(hash));
    if (named !== undefined) { skip(`named-by-undelivered:${named.kind}`, bytes); continue; }
    sealed.push({ hash, run, endedAt, bytes });
  }
  sealed.sort((a, b) => a.endedAt - b.endedAt || (a.hash < b.hash ? -1 : 1));
  // S1 last, reading the body: a single-call envelope that verifies against its key and is this run's.
  const bodyOf = db.prepare("SELECT group_id, body FROM execution_snapshots WHERE hash=?");
  const prunable: PruneCandidate[] = [];
  let promptBytes = 0, total = 0;
  for (const entry of sealed) {
    if (input.limit !== undefined && prunable.length >= input.limit) { total += 1; continue; }
    const row = bodyOf.get(entry.hash) as { group_id: unknown; body: unknown };
    const body = String(row.body);
    let parsed: { claim?: { runId?: unknown }; work?: { kind?: unknown; prompt?: unknown } } | null = null;
    try { parsed = JSON.parse(body); } catch { parsed = null; }
    if (parsed === null || parsed.work?.kind !== "single-call" || typeof parsed.work.prompt !== "string" || typeof parsed.claim?.runId !== "string") { skip("not-single-call-envelope", entry.bytes); continue; }
    if (!verified(entry.hash, body, parsed)) { skip("record-unverifiable", entry.bytes); continue; }
    if (entry.run.id !== parsed.claim.runId) { skip("envelope-unowned", entry.bytes); continue; }
    const size = Buffer.byteLength(parsed.work.prompt, "utf8");
    total += 1; promptBytes += size;
    prunable.push({ hash: entry.hash, runId: entry.run.id, groupId: String(row.group_id), endedAt: entry.endedAt, bytes: entry.bytes, promptBytes: size });
  }
  return { prunable, total, promptBytes, skipped: [...skips.values()].sort((a, b) => a.reason.localeCompare(b.reason)) };
}

/** §2.2: the pruned body -- canonical JSON, the key it stood for first, the original with an empty prompt. */
export function prunedBody(hash: string, original: Record<string, unknown> & { work: Record<string, unknown> & { prompt: string } }, names: readonly string[], now: number): string {
  const prompt = original.work.prompt;
  return canonicalBytes({
    schema: PRUNED_RECORD_SCHEMA, of: hash, rule: RECORD_PRUNE_RULE, prunedAt: now,
    removed: { "work.prompt": { bytes: Buffer.byteLength(prompt, "utf8"), sha256: sha256(prompt), names: [...names].sort() } },
    record: { ...original, work: { ...original.work, prompt: "" } },
  }).toString("utf8");
}

/**
 * One batch, inside the caller's write transaction: re-plan from the store as it is, prune at most `max` records (each by
 * compare-and-set on its body), and say how many prunable records remain after it.
 */
export function pruneRecordBatch(store: Pick<ControlStore, "db">, input: { now: number; max: number }): { pruned: number; bytes: number; remaining: number } {
  const plan = planRecordPrune(store.db, { now: input.now, limit: input.max });
  if (plan.prunable.length === 0) return { pruned: 0, bytes: 0, remaining: 0 };
  const index = readUniverse(store.db as DatabaseSync).index;
  let pruned = 0, bytes = 0;
  for (const candidate of plan.prunable) {
    const row = store.db.prepare("SELECT body FROM execution_snapshots WHERE hash=?").get(candidate.hash) as { body: unknown } | undefined;
    if (row === undefined) continue;
    const body = String(row.body);
    const original = JSON.parse(body) as Record<string, unknown> & { work: Record<string, unknown> & { prompt: string } };
    const names = new Set<string>();
    keysIn(original.work.prompt, index, names);
    const next = prunedBody(candidate.hash, original, [...names], input.now);
    const changed = store.db.prepare("UPDATE execution_snapshots SET body=? WHERE hash=? AND body=?").run(next, candidate.hash, body).changes;
    if (Number(changed) === 1) { pruned += 1; bytes += Buffer.byteLength(body, "utf8") - Buffer.byteLength(next, "utf8"); }
  }
  // Retention-remainder spec R1.5: in an INCREMENTAL store the pages this batch freed go back to the file system, in the
  // same transaction; in a NONE store this is a no-op and SQLite reuses them for later inserts.
  if (pruned > 0) store.db.exec("PRAGMA incremental_vacuum");
  return { pruned, bytes, remaining: plan.total - pruned };
}

/** §2.6: the daily pass's persisted state (the `meta` row), so a restart neither repeats nor forgets it. */
export interface RecordPrunePass { startedAt: number; completedAt?: number; pruned: number; bytes: number; remaining: number; failure?: { at: number; code: string } }

export function readRecordPrunePass(db: Db): RecordPrunePass | null {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(RECORD_PRUNE_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return null;
  try {
    const value = JSON.parse(String(row.value)) as RecordPrunePass;
    return typeof value?.startedAt === "number" && typeof value.pruned === "number" ? value : null;
  } catch { return null; }
}

function savePass(db: Db, pass: RecordPrunePass): void {
  db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(RECORD_PRUNE_META_KEY, JSON.stringify(pass));
}

/** The pass is off unless a person turned it on (`orca orchestration set --record-prune on`); spec Revision 2. */
export function recordPruneEnabled(store: Pick<ControlStore, "db">): boolean {
  return readOrchestrationSettings(store as ControlStore).recordPrune === true;
}

/**
 * §2.6: one step of the daily pass -- nothing when the setting is off or the last pass completed less than a day ago;
 * otherwise one batch of at most RECORD_PRUNE_BATCH records in one transaction (`transact`, the driver's admitted write),
 * the pass closing after RECORD_PRUNE_PASS_LIMIT records or when nothing is left. A failed batch closes the pass with the
 * failure recorded (status --disk shows it); it is never a Problem, and the next pass waits the normal day.
 */
export function recordPruneStep(store: Pick<ControlStore, "db" | "transaction">, now: number, transact: <T>(fn: () => T) => T = (fn) => store.transaction(fn)):
  { pruned: number; bytes: number; remaining: number; completed: boolean } | { failed: string } | null {
  try {
    return transact(() => {
      if (!recordPruneEnabled(store)) return null;
      const last = readRecordPrunePass(store.db);
      const open = last !== null && last.completedAt === undefined;
      if (!open && last !== null && last.completedAt !== undefined && now - last.completedAt < RECORD_PRUNE_EVERY_MS) return null;
      const pass: RecordPrunePass = open ? { ...last! } : { startedAt: now, pruned: 0, bytes: 0, remaining: 0 };
      const batch = pruneRecordBatch(store, { now, max: Math.min(RECORD_PRUNE_BATCH, RECORD_PRUNE_PASS_LIMIT - pass.pruned) });
      pass.pruned += batch.pruned; pass.bytes += batch.bytes; pass.remaining = batch.remaining;
      const completed = batch.remaining === 0 || batch.pruned === 0 || pass.pruned >= RECORD_PRUNE_PASS_LIMIT;
      if (completed) pass.completedAt = now;
      savePass(store.db, pass);
      return { ...batch, completed };
    });
  } catch (error) {
    // A panel that is draining or closing refuses the write before it starts: not a failed pass, just not this round.
    const refused = (error as { code?: unknown } | null)?.code;
    if (refused === "panel-draining" || refused === "control-store-closed") return null;
    const code = error instanceof Error ? (error as { code?: unknown }).code !== undefined ? String((error as { code?: unknown }).code) : error.message.slice(0, 200) : String(error).slice(0, 200);
    try {
      transact(() => {
        const last = readRecordPrunePass(store.db);
        savePass(store.db, { ...(last ?? { startedAt: now, pruned: 0, bytes: 0, remaining: 0 }), completedAt: now, failure: { at: now, code } });
      });
    } catch { /* the store itself refused; the stderr line below is all that is left */ }
    process.stderr.write(`orca-driver: record prune failed: ${code}\n`);
    return { failed: code };
  }
}

/** The dry run's by-kind table (§4, Q3): every record kind with its rows and bytes, pruned records as their own kind. */
export function recordKindTable(db: Db): Array<{ kind: string; rows: number; bytes: number }> {
  return (db.prepare(`SELECT CASE WHEN NOT json_valid(body) THEN '(not json)'
      WHEN json_extract(body,'$.schema') IS NOT NULL THEN json_extract(body,'$.schema')
      WHEN json_extract(body,'$.claim') IS NOT NULL THEN 'start-envelope:' || coalesce(json_extract(body,'$.work.kind'),'?')
      WHEN json_extract(body,'$.version') IS NOT NULL THEN 'version:' || json_extract(body,'$.version')
      WHEN json_extract(body,'$.objective') IS NOT NULL THEN 'task-contract'
      ELSE '(other)' END AS kind, count(*) AS n, sum(length(CAST(body AS BLOB))) AS b
    FROM execution_snapshots GROUP BY kind ORDER BY b DESC, kind`).all() as Array<{ kind: unknown; n: unknown; b: unknown }>)
    .map((row) => ({ kind: String(row.kind), rows: Number(row.n), bytes: Number(row.b ?? 0) }));
}

/**
 * `orca gc --include-records`: what the next pass would prune, every skip by reason, the by-kind table, the last pass, and
 * (retention-remainder spec §3.1) every table of the store with its rows, bytes and retention class, and the page facts.
 */
export interface RecordPruneDryRun { prunable: number; promptBytes: number; firstPass: number; skipped: PruneSkip[]; kinds: Array<{ kind: string; rows: number; bytes: number }>; lastPass: RecordPrunePass | null; enabled: boolean; database: DatabaseReadout }

export function dryRunRecordPrune(db: Db, now: number): RecordPruneDryRun {
  const plan = planRecordPrune(db, { now });
  let enabled = false;
  const row = db.prepare("SELECT body FROM orchestration_settings WHERE singleton=1").get() as { body: unknown } | undefined;
  if (row !== undefined) { try { enabled = (JSON.parse(String(row.body)) as { recordPrune?: unknown }).recordPrune === true; } catch { enabled = true; } }
  return { prunable: plan.total, promptBytes: plan.promptBytes, firstPass: Math.min(plan.total, RECORD_PRUNE_PASS_LIMIT), skipped: plan.skipped, kinds: recordKindTable(db), lastPass: readRecordPrunePass(db), enabled, database: databaseReadout(db) };
}

/** Read-only, as dryRunArtifactsAt opens the store (gc.ts's open): never a write, never a new file. */
export function dryRunRecordPruneAt(dbPath: string, now: number): RecordPruneDryRun {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec("PRAGMA busy_timeout=5000"); return dryRunRecordPrune(db, now); }
  finally { db.close(); }
}

/** `status --disk`: the setting and the last pass only (no plan, so it stays cheap). Read-only open. */
export function dryRunPassFacts(dbPath: string): { enabled: boolean; lastPass: RecordPrunePass | null } {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    let enabled = false;
    const row = db.prepare("SELECT body FROM orchestration_settings WHERE singleton=1").get() as { body: unknown } | undefined;
    if (row !== undefined) { try { enabled = (JSON.parse(String(row.body)) as { recordPrune?: unknown }).recordPrune === true; } catch { enabled = true; } }
    return { enabled, lastPass: readRecordPrunePass(db) };
  } finally { db.close(); }
}
