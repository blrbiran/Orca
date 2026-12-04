#!/usr/bin/env node
// Read-only qualification probe for Orca issue #653 (control-store journal modes) and
// ccloop issues #654/#655 (replay storage shapes). Measurement only: it creates seeded
// synthetic stores in fresh temp directories, never opens real Orca/ccloop state, never
// imports product code, and never writes outside its own arena.
//
// Run with a Node that ships node:sqlite (verified on v22.23.4):
//   /Users/biran/.nvm/versions/node/v22.23.4/bin/node docs/research/2026-12-05-orca-journal-and-ccloop-storage-harness.mjs run
//
// The same file is re-entered as its own child workers so that cold-process reads and
// SIGKILL recovery are measured across real process boundaries:
//   open <db> <journal> <sync>          cold open + read-only schema probe
//   reader <db> <stopFile>              reader latency loop (used during writes)
//   crash <db> <journal> <sync> <mark>  commits rows, opens a txn, then waits to be killed
//   read <shape> <dir> <cursor>         cold read of one ccloop storage shape
//
// What this does NOT do: no power-loss simulation (SIGKILL keeps the OS page cache), no
// authority/generation fencing, no real ccloop CLI, no Linux, no fsync-failure injection.

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir, loadavg, arch, release, type, cpus } from 'node:os';
import { join } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const NODE = process.execPath;
const SELF = new URL(import.meta.url).pathname;
const sha = (v) => createHash('sha256').update(v).digest('hex');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Atomics.wait blocks the event loop, so it must NEVER be used to wait on a child handle:
// libuv would never deliver 'data'/'exit'. Parent-side waits use this instead.
const sleepAsync = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const round = (n, d = 3) => Number(n.toFixed(d));
const pct = (sorted, q) => round(sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]);
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, p50Ms: pct(s, 0.5), p95Ms: pct(s, 0.95), minMs: round(s[0]), maxMs: round(s[s.length - 1]) };
};
const emit = (row) => process.stdout.write(`${JSON.stringify(row)}\n`);
const load = () => loadavg().map((x) => round(x, 2));

// ---------------------------------------------------------------------------
// Gate discipline: an Orca test gate owns the machine's load. Never measure under it.
// ---------------------------------------------------------------------------
function gateFree() {
  return !readdirSync('/tmp').some((n) => /^orca-gate-.*\.lock$/.test(n));
}
// A phase is the unit that must not straddle a gate. If the lock reappears mid-run, the
// phase that is already running finishes (its numbers are marked contaminated) and the
// run stops there rather than starting another one.
let gateReappeared = false;
async function phase(label, fn) {
  if (!gateFree()) { gateReappeared = true; emit({ kind: 'stop-gate-reappeared', beforePhase: label, load: load() }); return false; }
  const loadBefore = load();
  const t = now();
  await fn();
  const lockNow = !gateFree();
  emit({ kind: 'phase', label, loadBefore, loadAfter: load(), wallMs: round(now() - t), gateLockReappearedDuringPhase: lockNow });
  if (lockNow) { gateReappeared = true; emit({ kind: 'stop-gate-reappeared', afterPhase: label, load: load() }); return false; }
  return true;
}

// ---------------------------------------------------------------------------
// Deterministic payload generator (seeded LCG so runs are byte-reproducible).
// ---------------------------------------------------------------------------
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}
function blob(rand, bytes) {
  let out = '';
  while (out.length < bytes) out += Math.floor(rand() * 1e9).toString(36);
  return out.slice(0, bytes);
}

// ---------------------------------------------------------------------------
// (a) Control-store-shaped synthetic schema. Column sets copied from
// src/control/migrations.ts (legacySchema + schema7To8Tables); no product import.
// ---------------------------------------------------------------------------
const CONTROL_SCHEMA = `
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE groups(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, graph_version INTEGER NOT NULL, body TEXT NOT NULL, projection_seq INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE work_items(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, target_version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id)) STRICT;
CREATE TABLE commands(group_id TEXT NOT NULL, id TEXT NOT NULL, payload_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(group_id,id)) STRICT;
CREATE TABLE runs(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), work_item_id TEXT NOT NULL, generation INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), body TEXT NOT NULL) STRICT;
CREATE UNIQUE INDEX one_active_work ON runs(group_id,work_item_id) WHERE active=1;
CREATE TABLE usage_events(run_id TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, payload_hash TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run_id,seq)) STRICT;
CREATE TABLE usage_ledger(id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, group_id TEXT NOT NULL, repo_id TEXT, run_id TEXT, source TEXT NOT NULL CHECK(source IN ('run-work','run-handoff','estimate','clarify','split','pre-ledger')), model TEXT, input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER, tokens INTEGER NOT NULL CHECK(tokens >= 0), quality TEXT NOT NULL CHECK(quality IN ('reported','unattributed','breakdown-mismatch'))) STRICT;
CREATE INDEX usage_ledger_at ON usage_ledger(applied_at);
CREATE INDEX usage_ledger_repo_at ON usage_ledger(repo_id,applied_at);
`;

const MODES = [
  { name: 'DELETE+FULL', journal: 'DELETE', sync: 'FULL' },
  { name: 'WAL+FULL', journal: 'WAL', sync: 'FULL' },
  { name: 'WAL+NORMAL', journal: 'WAL', sync: 'NORMAL' },
];

// Exact order mirrored from src/control/store.ts:142 (one exec string, journal_mode last),
// then read back what actually stuck. `PRAGMA journal_mode=X` returns the resulting mode.
function applyPragmas(db, journal, sync) {
  const order = `PRAGMA foreign_keys=ON; PRAGMA synchronous=${sync}; PRAGMA busy_timeout=5000; PRAGMA journal_mode=${journal};`;
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA synchronous=${sync}; PRAGMA busy_timeout=5000;`);
  const setMode = String(Object.values(db.prepare(`PRAGMA journal_mode=${journal}`).get())[0]);
  const rb = (name) => Object.values(db.prepare(`PRAGMA ${name}`).get())[0];
  return {
    order,
    readBack: {
      journal_mode: String(rb('journal_mode')), synchronous: Number(rb('synchronous')),
      foreign_keys: Number(rb('foreign_keys')), busy_timeout: Number(rb('busy_timeout')),
      modeReturnedBySet: setMode,
    },
  };
}

// Mirrors openControlStore's read-only probe before any mutable open (store.ts:129).
function probe(dbPath) {
  const p = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(p.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get().value, '27');
    assert.ok(p.prepare("SELECT value FROM meta WHERE key='identity'").get().value);
  } finally { p.close(); }
}

function seedControl(dbPath, groups = 200, ledgerRows = 2000) {
  const fd = openSync(dbPath, 'wx', 0o600); closeSync(fd);
  const db = new DatabaseSync(dbPath);
  applyPragmas(db, 'DELETE', 'FULL');
  db.exec('PRAGMA auto_vacuum=INCREMENTAL');
  db.exec(CONTROL_SCHEMA);
  const rand = rng(0x653);
  const gBody = blob(rand, 1500), rBody = blob(rand, 900), cBody = blob(rand, 400);
  db.exec('BEGIN IMMEDIATE');
  db.prepare('INSERT INTO meta VALUES (?,?)').run('schemaVersion', '27');
  db.prepare('INSERT INTO meta VALUES (?,?)').run('identity', JSON.stringify({ host: 'probe', path: dbPath }));
  const g = db.prepare('INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)');
  const w = db.prepare('INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,?,?,?)');
  const r = db.prepare('INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)');
  const c = db.prepare('INSERT INTO commands(group_id,id,payload_hash,result) VALUES (?,?,?,?)');
  const u = db.prepare('INSERT INTO usage_ledger(applied_at,group_id,repo_id,run_id,source,model,input,output,cache_read,cache_write,tokens,quality) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  for (let i = 0; i < groups; i++) {
    const gid = `group-${i}`, rid = `run-${i}`;
    g.run(gid, 1, 1, JSON.stringify({ id: gid, pad: gBody }));
    w.run(gid, `work-${i}`, 1, JSON.stringify({ pad: rBody }));
    r.run(rid, gid, `work-${i}`, 1, 0, JSON.stringify({ id: rid, pad: rBody }));
    c.run(gid, `cmd-${i}`, sha(`c${i}`), JSON.stringify({ pad: cBody }));
  }
  for (let i = 0; i < ledgerRows; i++) {
    u.run(1700000000000 + i, `group-${i % groups}`, `repo-${i % 8}`, `run-${i % groups}`, 'run-work', 'fixture', i, i, i, i, i * 4, 'reported');
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
}

// One command-shaped write transaction: group revision bump + run body + command + usage row.
function makeWriteTxn(db) {
  const g = db.prepare('UPDATE groups SET revision=revision+1, body=? WHERE id=?');
  const r = db.prepare('UPDATE runs SET body=? WHERE id=?');
  const c = db.prepare('INSERT INTO commands(group_id,id,payload_hash,result) VALUES (?,?,?,?)');
  const u = db.prepare('INSERT INTO usage_ledger(applied_at,group_id,repo_id,run_id,source,model,input,output,cache_read,cache_write,tokens,quality) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  const rand = rng(0x654);
  const gBody = blob(rand, 1500), rBody = blob(rand, 900), cBody = blob(rand, 400);
  return (i) => {
    const gid = `group-${i % 200}`, rid = `run-${i % 200}`;
    db.exec('BEGIN IMMEDIATE');
    g.run(JSON.stringify({ id: gid, rev: i, pad: gBody }), gid);
    r.run(JSON.stringify({ id: rid, rev: i, pad: rBody }), rid);
    c.run(gid, `cmd-bench-${i}`, sha(`b${i}`), JSON.stringify({ pad: cBody }));
    u.run(1800000000000 + i, gid, 'repo-0', rid, 'run-work', 'fixture', i, i, i, i, i * 4, 'reported');
    db.exec('COMMIT');
  };
}

// ---------------------------------------------------------------------------
// Child workers
// ---------------------------------------------------------------------------
function childOpen(dbPath, journal, sync) {
  const t0 = now();
  probe(dbPath);
  const db = new DatabaseSync(dbPath);
  const p = applyPragmas(db, journal, sync);
  db.prepare('SELECT id FROM runs WHERE active=1 LIMIT 1').get();
  const openMs = now() - t0;
  db.close();
  emit({ openMs: round(openMs), ...p });
}

// A separate read-only process polling at ~1ms, modelling a panel/CLI reader while the
// owner keeps committing. Paced (not a tight spin) so the probe does not itself saturate a core.
function childReader(dbPath, stopFile) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout=5000');
  const readerBusyTimeoutMs = Number(Object.values(db.prepare('PRAGMA busy_timeout').get())[0]);
  const readerJournalMode = String(Object.values(db.prepare('PRAGMA journal_mode').get())[0]);
  const point = db.prepare('SELECT revision,body FROM groups WHERE id=?');
  const range = db.prepare('SELECT tokens FROM usage_ledger WHERE repo_id=? ORDER BY applied_at LIMIT 200');
  const samples = [];
  const failures = [];
  const deadline = now() + 25_000;
  let i = 0, busy = 0;
  while (!existsSync(stopFile) && now() < deadline && i < 50_000) {
    const t = now();
    try {
      point.get(`group-${i % 200}`);
      range.all(`repo-${i % 8}`);
    } catch (e) {
      busy++;
      // Distinguish "blocked then failed" from "failed immediately": record the wall time
      // this read burned before throwing, against the busy_timeout actually in force.
      if (failures.length < 5) failures.push({ iteration: i, elapsedMsBeforeError: round(now() - t), message: String(e.message), code: e.code ?? null, errcode: e.errcode ?? null });
    }
    samples.push(now() - t);
    i++;
    sleep(1);
  }
  db.close();
  emit({
    reads: samples.length, busyErrors: busy, readerBusyTimeoutMs, readerJournalMode,
    failureSamples: failures, ...stats(samples),
  });
}

// The crash child commits `committed` rows one transaction each, then opens a transaction
// with `pending` more and holds it until SIGKILL. It records the exact pragmas it ran with,
// whether STRICT tables are in force, and an fsynced receipt of every acknowledged commit
// so the parent can name which seqs a mode may lose.
function childCrash(dbPath, journal, sync, markFile, receiptFile, committed = 20, pending = 20) {
  const db = new DatabaseSync(dbPath);
  const p = applyPragmas(db, journal, sync);
  db.exec("CREATE TABLE IF NOT EXISTS crash_probe(id INTEGER PRIMARY KEY, phase TEXT NOT NULL, n INTEGER NOT NULL) STRICT");
  const strictTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE '%STRICT%'").all().map((r) => r.name);
  const ins = db.prepare('INSERT INTO crash_probe(phase,n) VALUES (?,?)');
  const receiptFd = openSync(receiptFile, 'wx', 0o600);
  for (let i = 0; i < committed; i++) {
    db.exec('BEGIN IMMEDIATE');
    ins.run('committed', i);
    db.exec('COMMIT');
    // External-receipt analogue: durable record written AFTER the commit was acknowledged.
    appendFileSync(receiptFd, `${i}\n`);
    fsyncSync(receiptFd);
  }
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < pending; i++) ins.run('pending', i);
  closeSync(receiptFd);
  writeFileSync(markFile, JSON.stringify({ ...p, strictTables, foreignKeysAtKill: p.readBack.foreign_keys, committed, pending }), { mode: 0o600, flag: 'wx' });
  // Hold the uncommitted transaction open until the parent SIGKILLs this process.
  setInterval(() => {}, 1000);
}

// ---------------------------------------------------------------------------
// (b) ccloop storage shapes over one identical 10,000-event dataset.
// Event shape matches docs/research/2026-12-04-ccloop-collect-baseline.mjs.
// ---------------------------------------------------------------------------
const EVENT_COUNT = 10_000;
function buildEvents() {
  const events = [];
  const tokens = (n) => ({ tokens: n, activeMs: n, attempts: n === 0 ? 0 : 1, sessions: n === 0 ? 0 : 1 });
  for (let i = 1; i <= EVENT_COUNT; i++) {
    const id = `obs-${i}`;
    events.push({
      runId: 'run-1', generation: 1, eventSeq: i, bucket: 'work',
      cumulative: i === EVENT_COUNT - 1 ? null : tokens(i === 1 ? 0 : i),
      source: { artifactId: id, hash: sha(id) },
    });
  }
  return events;
}

function buildShapes(root, events) {
  const dirs = {};
  // 1. current single JSON ledger (whole-history rewrite on every append)
  dirs.json = join(root, 'json'); mkdirSync(dirs.json, { mode: 0o700 });
  const ledger = { protocol: 1, nextSeq: EVENT_COUNT + 1, totals: { work: { tokens: EVENT_COUNT } }, events, observations: {} };
  writeFileSync(join(dirs.json, 'usage.json'), JSON.stringify(ledger), { mode: 0o600, flag: 'wx' });

  // 2. append-only NDJSON + BigUInt64LE offset index + synced committed watermark
  dirs.ndjson = join(root, 'ndjson'); mkdirSync(dirs.ndjson, { mode: 0o700 });
  const lines = events.map((e) => JSON.stringify(e));
  writeFileSync(join(dirs.ndjson, 'events.ndjson'), `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  const offsets = Buffer.alloc((lines.length + 1) * 8);
  let end = 0;
  for (let i = 0; i < lines.length; i++) {
    end += Buffer.byteLength(lines[i]) + 1;
    offsets.writeBigUInt64LE(BigInt(end), (i + 1) * 8);
  }
  writeFileSync(join(dirs.ndjson, 'events.offsets'), offsets, { mode: 0o600, flag: 'wx' });
  writeFileSync(join(dirs.ndjson, 'watermark'), String(EVENT_COUNT), { mode: 0o600, flag: 'wx' });

  // 3. per-run SQLite event table, WAL + FULL
  dirs.sqlite = join(root, 'sqlite'); mkdirSync(dirs.sqlite, { mode: 0o700 });
  const dbPath = join(dirs.sqlite, 'events.sqlite');
  const fd = openSync(dbPath, 'wx', 0o600); closeSync(fd);
  const db = new DatabaseSync(dbPath);
  applyPragmas(db, 'WAL', 'FULL');
  db.exec('CREATE TABLE event(seq INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT');
  db.exec('CREATE TABLE watermark(id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER NOT NULL) STRICT');
  db.exec('BEGIN IMMEDIATE');
  const ins = db.prepare('INSERT INTO event(seq,body) VALUES (?,?)');
  for (const e of events) ins.run(e.eventSeq, JSON.stringify(e));
  db.prepare('INSERT INTO watermark(id,seq) VALUES (1,?)').run(EVENT_COUNT);
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  return dirs;
}

function readShape(shape, dir, afterSeq) {
  if (shape === 'json') {
    const doc = JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8'));
    return doc.events.filter((e) => e.eventSeq > afterSeq);
  }
  if (shape === 'ndjson') {
    if (afterSeq === 0) {
      return readFileSync(join(dir, 'events.ndjson'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
    }
    const ifd = openSync(join(dir, 'events.offsets'), 'r');
    const dfd = openSync(join(dir, 'events.ndjson'), 'r');
    try {
      const off = Buffer.alloc(8);
      assert.equal(readSync(ifd, off, 0, 8, afterSeq * 8), 8);
      const start = Number(off.readBigUInt64LE());
      const size = statSync(join(dir, 'events.ndjson')).size;
      const buf = Buffer.alloc(size - start);
      assert.equal(readSync(dfd, buf, 0, buf.length, start), buf.length);
      return buf.toString('utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
    } finally { closeSync(ifd); closeSync(dfd); }
  }
  const db = new DatabaseSync(join(dir, 'events.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return db.prepare('SELECT body FROM event WHERE seq>? ORDER BY seq').all(afterSeq).map((r) => JSON.parse(r.body));
  } finally { db.close(); }
}

function childRead(shape, dir, cursor) {
  const t = now();
  const events = readShape(shape, dir, Number(cursor));
  const readMs = now() - t;
  const payload = JSON.stringify(events);
  emit({ count: events.length, outBytes: Buffer.byteLength(payload), digest: sha(payload), readMs: round(readMs) });
}

// Append implementations. Each returns logical bytes the operation caused to be written.
function appendJson(dir, newEvents) {
  const path = join(dir, 'usage.json');
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  doc.events.push(...newEvents);
  doc.nextSeq = newEvents[newEvents.length - 1].eventSeq + 1;
  const bytes = Buffer.from(JSON.stringify(doc));
  const tmp = `${path}.tmp`;
  // 'wx': the previous temp must already be gone (it was renamed), so a leftover fails loud.
  const fd = openSync(tmp, 'wx', 0o600);
  writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd);
  renameSync(tmp, path);
  const dfd = openSync(dir, 'r'); fsyncSync(dfd); closeSync(dfd);
  return bytes.length;
}

function appendNdjson(dir, newEvents) {
  const dataPath = join(dir, 'events.ndjson');
  const idxPath = join(dir, 'events.offsets');
  const lines = newEvents.map((e) => `${JSON.stringify(e)}\n`);
  const chunk = Buffer.from(lines.join(''));
  let end = statSync(dataPath).size;
  const dfd = openSync(dataPath, 'a');
  appendFileSync(dfd, chunk); fsyncSync(dfd); closeSync(dfd);
  const idx = Buffer.alloc(newEvents.length * 8);
  for (let i = 0; i < newEvents.length; i++) {
    end += Buffer.byteLength(lines[i]);
    idx.writeBigUInt64LE(BigInt(end), i * 8);
  }
  const ifd = openSync(idxPath, 'a');
  appendFileSync(ifd, idx); fsyncSync(ifd); closeSync(ifd);
  const wm = Buffer.from(String(newEvents[newEvents.length - 1].eventSeq));
  const wfd = openSync(join(dir, 'watermark'), 'w', 0o600);
  writeFileSync(wfd, wm); fsyncSync(wfd); closeSync(wfd);
  const dfd2 = openSync(dir, 'r'); fsyncSync(dfd2); closeSync(dfd2);
  return chunk.length + idx.length + wm.length;
}

function sqliteAppender(dir) {
  const db = new DatabaseSync(join(dir, 'events.sqlite'));
  applyPragmas(db, 'WAL', 'FULL');
  const ins = db.prepare('INSERT INTO event(seq,body) VALUES (?,?)');
  const wm = db.prepare('UPDATE watermark SET seq=? WHERE id=1');
  const walPath = join(dir, 'events.sqlite-wal');
  const walSize = () => (existsSync(walPath) ? statSync(walPath).size : 0);
  return {
    one(e) {
      const before = walSize();
      db.exec('BEGIN IMMEDIATE');
      ins.run(e.eventSeq, JSON.stringify(e));
      wm.run(e.eventSeq);
      db.exec('COMMIT');
      return Math.max(0, walSize() - before);
    },
    batch(list) {
      const before = walSize();
      db.exec('BEGIN IMMEDIATE');
      for (const e of list) { ins.run(e.eventSeq, JSON.stringify(e)); wm.run(e.eventSeq); }
      db.exec('COMMIT');
      return Math.max(0, walSize() - before);
    },
    close() { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); },
  };
}

function extraEvent(i) {
  const id = `obs-${i}`;
  return {
    runId: 'run-1', generation: 1, eventSeq: i, bucket: 'work',
    cumulative: { tokens: i, activeMs: i, attempts: 1, sessions: 1 },
    source: { artifactId: id, hash: sha(id) },
  };
}

// ---------------------------------------------------------------------------
// Parent-side measurements
// ---------------------------------------------------------------------------
function runChild(args, opts = {}) {
  const t = now();
  const r = spawnSync(NODE, [SELF, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  const wallMs = now() - t;
  assert.equal(r.status, 0, `child ${args.join(' ')} failed: ${r.stderr}`);
  return { wallMs: round(wallMs), out: JSON.parse(r.stdout.trim().split('\n').pop()) };
}

async function measureJournal(arena, commits = 300) {
  const rows = [];
  for (const mode of MODES) {
    const ok = await phase(`journal-commit+reader+open:${mode.name}`, async () => {
    const dir = join(arena, `ctl-${mode.name}`);
    mkdirSync(dir, { mode: 0o700 });
    const dbPath = join(dir, 'control.sqlite');
    seedControl(dbPath);
    const loadBefore = load();

    // commit latency (same process; the writer is the store owner in production too)
    const db = new DatabaseSync(dbPath);
    const applied = applyPragmas(db, mode.journal, mode.sync);
    const write = makeWriteTxn(db);
    for (let i = 0; i < 20; i++) write(i); // warm
    const commitMs = [];
    for (let i = 20; i < commits + 20; i++) { const t = now(); write(i); commitMs.push(now() - t); }

    // reader latency in a SEPARATE process while this process keeps committing
    const stopFile = join(dir, 'stop');
    const reader = spawn(NODE, [SELF, 'reader', dbPath, stopFile], { encoding: 'utf8' });
    let readerOut = '', readerErr = '';
    reader.stdout.on('data', (d) => { readerOut += d; });
    reader.stderr.on('data', (d) => { readerErr += d; });
    await sleepAsync(300); // let the reader open before writes start
    const writeBurstStart = now();
    for (let i = commits + 20; i < commits + 420; i++) write(i);
    const writeBurstMs = round(now() - writeBurstStart);
    writeFileSync(stopFile, 'stop', { mode: 0o600, flag: 'wx' });
    // spawnSync only waits for exit, so poll the async handle until it closes.
    while (reader.exitCode === null && reader.signalCode === null) await sleepAsync(20);
    assert.equal(reader.exitCode, 0, `reader failed: ${readerErr}`);
    const readerStats = JSON.parse(readerOut.trim().split('\n').pop());
    const walPath = `${dbPath}-wal`;
    const walBytes = existsSync(walPath) ? statSync(walPath).size : 0;
    db.close();

    // cold open: separate process, read-only probe + mutable open + pragmas
    const opens = [];
    for (let i = 0; i < 7; i++) opens.push(runChild(['open', dbPath, mode.journal, mode.sync]));

    const commitRow = {
      kind: 'journal-commit', mode: mode.name,
      pragmaOrder: applied.order, pragmaReadBack: applied.readBack,
      ...stats(commitMs), walBytesAfter420Commits: walBytes,
      dbBytes: statSync(dbPath).size, loadBefore, loadAfter: load(),
    };
    rows.push(commitRow);
    emit(commitRow);
    emit({ kind: 'journal-reader-under-write', mode: mode.name, ...readerStats, concurrentCommits: 400, writerBurstMs: writeBurstMs });
    emit({
      kind: 'journal-cold-open', mode: mode.name,
      inChild: stats(opens.map((o) => o.out.openMs)),
      processTotal: stats(opens.map((o) => o.wallMs)),
    });
    });
    if (!ok) return rows;
  }
  return rows;
}

async function measureCrash(arena) {
  for (const mode of MODES) {
    const ok = await phase(`journal-sigkill:${mode.name}`, async () => {
    const dir = join(arena, `crash-${mode.name}`);
    mkdirSync(dir, { mode: 0o700 });
    const dbPath = join(dir, 'control.sqlite');
    seedControl(dbPath, 20, 200);
    const mark = join(dir, 'in-txn');
    const receipt = join(dir, 'receipt.ndjson');
    const child = spawn(NODE, [SELF, 'crash', dbPath, mode.journal, mode.sync, mark, receipt], { stdio: 'ignore' });
    const deadline = Date.now() + 30_000;
    while (!existsSync(mark)) {
      if (Date.now() > deadline) { child.kill('SIGKILL'); throw new Error('crash child never reached the open transaction'); }
      await sleepAsync(10);
    }
    child.kill('SIGKILL');
    while (child.exitCode === null && child.signalCode === null) await sleepAsync(10);
    const sidecars = readdirSync(dir).filter((n) => n.startsWith('control.sqlite-'));
    const childPragmas = JSON.parse(readFileSync(mark, 'utf8'));
    const receiptSeqs = readFileSync(receipt, 'utf8').trim().split('\n').map(Number);
    const t = now();
    const db = new DatabaseSync(dbPath);
    const p = applyPragmas(db, mode.journal, mode.sync);
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const survived = db.prepare("SELECT n FROM crash_probe WHERE phase='committed' ORDER BY n").all().map((r) => Number(r.n));
    const pendingSurvived = db.prepare("SELECT n FROM crash_probe WHERE phase='pending' ORDER BY n").all().map((r) => Number(r.n));
    const foreign = db.prepare('PRAGMA foreign_key_check').all();
    const reopenMs = now() - t;
    db.close();
    const lost = receiptSeqs.filter((s) => !survived.includes(s));
    emit({
      kind: 'journal-sigkill-recovery', mode: mode.name,
      childPragmaOrder: childPragmas.order, childPragmaReadBack: childPragmas.readBack,
      foreignKeysOnInCrashChild: childPragmas.foreignKeysAtKill === 1,
      strictTablesInCrashChild: childPragmas.strictTables,
      reopenPragmaOrder: p.order, reopenPragmaReadBack: p.readBack,
      signal: child.signalCode,
      acknowledgedSeqs: receiptSeqs, survivedCommittedSeqs: survived,
      lostAcknowledgedSeqs: lost, lostCount: lost.length,
      uncommittedSeqsSurviving: pendingSurvived, expectedUncommitted: [],
      integrityCheck: Object.values(integrity)[0], foreignKeyViolations: foreign.length,
      reopenAndVerifyMs: round(reopenMs), sidecarsAtKill: sidecars,
      receiptRecoverable: lost.length === 0 ? 'nothing lost' : `${lost.length} seqs recoverable from the external receipt`,
    });
    assert.deepEqual(pendingSurvived, []);
    assert.equal(Object.values(integrity)[0], 'ok');
    });
    if (!ok) return;
  }
}

async function measureStorage(arena, events, readSamples = 9, appendSamples = 15) {
  if (!gateFree()) { emit({ kind: 'stop-gate-reappeared', beforePhase: 'ccloop-storage', load: load() }); return; }
  const root = join(arena, 'ccloop');
  mkdirSync(root, { mode: 0o700 });
  const dirs = buildShapes(root, events);
  const shapes = ['json', 'ndjson', 'sqlite'];

  // Correctness gate before any timing: every shape must return byte-identical evidence.
  const expected = new Map();
  for (const cursor of [0, 9990]) expected.set(cursor, sha(JSON.stringify(events.filter((e) => e.eventSeq > cursor))));
  for (const shape of shapes) for (const cursor of [0, 9990]) {
    const got = readShape(shape, dirs[shape], cursor);
    assert.equal(sha(JSON.stringify(got)), expected.get(cursor), `${shape}@${cursor} evidence mismatch`);
  }
  emit({ kind: 'storage-evidence-gate', result: 'all three shapes byte-identical at cursors 0 and 9990' });

  // (i)/(ii) COLD separate-process reads
  for (const cursor of [0, 9990]) {
    for (const shape of shapes) {
      const ok = await phase(`storage-cold-read:${shape}@${cursor}`, () => {
      const runs = [];
      for (let i = 0; i < readSamples; i++) {
        const r = runChild(['read', shape, dirs[shape], String(cursor)]);
        assert.equal(r.out.digest, expected.get(cursor));
        runs.push(r);
      }
      emit({
        kind: 'storage-cold-read', shape, cursor, samples: runs.length,
        returnedEvents: runs[0].out.count, outBytes: runs[0].out.outBytes,
        inChildRead: stats(runs.map((r) => r.out.readMs)),
        processTotal: stats(runs.map((r) => r.wallMs)),
      });
      });
      if (!ok) return;
    }
  }

  // Same-process WARM reads: no process spawn, OS page cache warm, but each call still
  // re-opens the file/DB (readShape opens and closes), so this isolates spawn cost only.
  for (const cursor of [0, 9990]) {
    for (const shape of shapes) {
      const ok = await phase(`storage-warm-read:${shape}@${cursor}`, () => {
      const xs = [];
      for (let i = -3; i < 15; i++) {
        const t = now();
        const got = readShape(shape, dirs[shape], cursor);
        const ms = now() - t;
        assert.equal(got.length, EVENT_COUNT - cursor);
        if (i >= 0) xs.push(ms);
      }
      emit({ kind: 'storage-warm-read-SAME-PROCESS', shape, cursor, ...stats(xs) });
      });
      if (!ok) return;
    }
  }

  // (c)/(d) append + sync cost and logical bytes written, on separate copies per shape.
  // Two arms per shape: 500 separate synced commits, and 500 events in ONE synced commit.
  // The second arm is the fair comparison for the file shapes, whose single batch append
  // is inherently one durability boundary.
  for (const shape of shapes) {
    for (const arm of ['sequential', 'one-boundary']) {
      const ok = await phase(`storage-append:${shape}/${arm}`, () => {
      const copy = join(root, `append-${shape}-${arm}`);
      mkdirSync(copy, { mode: 0o700 });
      for (const f of readdirSync(dirs[shape])) writeFileSync(join(copy, f), readFileSync(join(dirs[shape], f)), { mode: 0o600, flag: 'wx' });
      const single = shape === 'sqlite' ? sqliteAppender(copy) : null;
      const doOne = (e) => (shape === 'json' ? appendJson(copy, [e]) : shape === 'ndjson' ? appendNdjson(copy, [e]) : single.one(e));
      const doBatch = (list) => (shape === 'json' ? appendJson(copy, list) : shape === 'ndjson' ? appendNdjson(copy, list) : single.batch(list));

      let seq = EVENT_COUNT;
      const appended = [];
      const one = [], oneBytes = [];
      for (let i = 0; i < appendSamples; i++) {
        const e = extraEvent(++seq);
        appended.push(e);
        const t = now();
        oneBytes.push(doOne(e));
        one.push(now() - t);
      }
      emit({
        kind: 'storage-append-1', shape, durabilityBoundaries: 1, ...stats(one),
        logicalBytesPerAppend: round(oneBytes.reduce((a, b) => a + b, 0) / oneBytes.length, 1),
        note: 'logical file bytes (rewrite size / appended bytes / WAL growth), not device writes',
      });

      const many = Array.from({ length: 500 }, () => extraEvent(++seq));
      appended.push(...many);
      const loadAtStart = load();
      const t500 = now();
      const bytes500 = arm === 'sequential' ? many.reduce((acc, e) => acc + doOne(e), 0) : doBatch(many);
      const total500 = now() - t500;
      const loadAtEnd = load();
      emit({
        kind: `storage-append-500-${arm}`, shape, durabilityBoundaries: arm === 'sequential' ? 500 : 1,
        totalMs: round(total500), perAppendMs: round(total500 / 500),
        logicalBytesTotal: bytes500, logicalBytesPerAppend: round(bytes500 / 500, 1),
        loadAtStart, loadAtEnd,
        // Owner's rule: never stop for load, but never let a loaded number pass as quiet either.
        loadExceeded25DuringArm: loadAtStart[0] > 25 || loadAtEnd[0] > 25,
        contaminatedByBackgroundLoad: loadAtStart[0] > 25 || loadAtEnd[0] > 25
          ? 'yes: load>25 during this arm, absolute ms not representative'
          : 'no: load<=25 throughout this arm',
      });
      if (single) single.close();
      // The appended suffix must read back byte-identically to what was appended.
      assert.equal(readShape(shape, copy, EVENT_COUNT).length, appended.length);
      assert.equal(sha(JSON.stringify(readShape(shape, copy, EVENT_COUNT))), sha(JSON.stringify(appended)), `${shape}/${arm} suffix mismatch`);
      });
      if (!ok) return;
    }
  }
  emit({ kind: 'storage-append-evidence-gate', result: 'appended suffix reads back identically in every shape' });
}

// ---------------------------------------------------------------------------
async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'open') return childOpen(rest[0], rest[1], rest[2]);
  if (cmd === 'reader') return childReader(rest[0], rest[1]);
  if (cmd === 'crash') return childCrash(rest[0], rest[1], rest[2], rest[3], rest[4]);
  if (cmd === 'read') return childRead(rest[0], rest[1], rest[2]);
  if (cmd !== 'run') throw new Error(`unknown command ${cmd}`);

  const only = (rest.find((a) => a.startsWith('--only=')) ?? '--only=ab').slice(7);
  const flag = (name, dflt) => {
    const hit = rest.find((a) => a.startsWith(`--${name}=`));
    return hit ? Number(hit.slice(name.length + 3)) : dflt;
  };
  const commits = flag('commits', 300);
  const readSamples = flag('reads', 9);
  const appendSamples = flag('appends', 15);
  const arena = mkdtempSync(join(tmpdir(), 'orca-653-655-'));
  emit({
    kind: 'env', arena, node: process.version, platform: type(), release: release(), arch: arch(),
    cpu: cpus()[0]?.model, sqlite: 'node:sqlite (bundled)', loadAtStart: load(),
    gateLockPresent: !gateFree(), commits, readSamples, appendSamples,
  });
  const events = buildEvents();
  emit({ kind: 'dataset', events: events.length, jsonLedgerBytes: Buffer.byteLength(JSON.stringify({ protocol: 1, nextSeq: EVENT_COUNT + 1, totals: { work: { tokens: EVENT_COUNT } }, events, observations: {} })) });
  if (only.includes('a')) { await measureJournal(arena, commits); if (!gateReappeared) await measureCrash(arena); }
  if (only.includes('b') && !gateReappeared) await measureStorage(arena, events, readSamples, appendSamples);
  emit({ kind: 'done', arena, loadAtEnd: load(), stoppedEarlyForGate: gateReappeared });
}

await main();