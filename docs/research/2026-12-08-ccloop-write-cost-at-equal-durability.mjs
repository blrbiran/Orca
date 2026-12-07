#!/usr/bin/env node
// #644 / #654 / #655 qualification probe: what ccloop's state/event writers actually cost today, and what
// the SQLite candidate costs at the SAME durability (no fsync barrier in either arm), so a writer switch is
// never justified by comparing an fsync'd SQLite commit against a file append that never syncs.
//
// Measurement only. Creates its own temporary directory, imports no product code, writes nothing outside it.
// Run: node docs/research/2026-12-08-ccloop-write-cost-at-equal-durability.mjs
//
// What this does NOT do: no power loss, no fsync-failure injection, no real ccloop CLI, no Linux.

import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, renameSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "ccloop-write-"));
const pct = (xs, q) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(q * xs.length) - 1)];
const stats = (xs) => ({ n: xs.length, p50: +pct(xs, 0.5).toFixed(4), p95: +pct(xs, 0.95).toFixed(4), max: +Math.max(...xs).toFixed(4) });
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const ROUNDS = 200;
const stateOf = (bytes) => JSON.stringify({ schema: "ccloop-run-state-v1", pad: "x".repeat(bytes), attempt: 1, phase: "execute" }, null, 2);

emit({ node: process.version, platform: process.platform, rounds: ROUNDS });
for (const bytes of [4_000, 40_000, 200_000]) {
  const payload = stateOf(bytes);

  // (a) today's `writeRunState`: writeFile to a fresh temp name, then rename (fileStore.writeJsonFileAtomically).
  //     No fsync anywhere in the repository, so this arm's cost is visibility only — the same guarantee SQLite
  //     gives at synchronous=NORMAL.
  const target = join(dir, "loop-state.json");
  const renameTimes = [];
  for (let i = 0; i < ROUNDS; i++) {
    const temp = join(dir, `.loop-state.json.${process.pid}.${i}.tmp`);
    const t0 = performance.now();
    writeFileSync(temp, payload);
    renameSync(temp, target);
    renameTimes.push(performance.now() - t0);
  }
  emit({ shape: "file writeFile+rename (no fsync)", payloadBytes: payload.length, onDisk: statSync(target).size, ...stats(renameTimes) });

  // (b) today's `appendEvent`: one appendFile line, no fsync.
  const evPath = join(dir, `events-${bytes}.jsonl`);
  const appendTimes = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t0 = performance.now();
    writeFileSync(evPath, `${JSON.stringify({ type: "settle", at: new Date().toISOString(), detail: "x".repeat(200) })}\n`, { flag: "a" });
    appendTimes.push(performance.now() - t0);
  }
  emit({ shape: "file appendFile (no fsync)", ...stats(appendTimes) });

  // (c) the SQLite candidate, one event + state update per transaction, at two durability settings.
  for (const [label, pragmas] of [
    ["delete+normal", ["PRAGMA journal_mode=DELETE", "PRAGMA synchronous=NORMAL"]],
    ["wal+full", ["PRAGMA journal_mode=WAL", "PRAGMA synchronous=FULL"]],
  ]) {
    const db = new DatabaseSync(join(dir, `s-${bytes}-${label.replace(/\W/g, "")}.sqlite`));
    for (const pragma of pragmas) db.exec(pragma);
    db.exec("CREATE TABLE events(seq INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    const insert = db.prepare("INSERT INTO events(body) VALUES (?)");
    const times = [];
    for (let i = 0; i < ROUNDS; i++) {
      const t0 = performance.now();
      db.exec("BEGIN IMMEDIATE");
      insert.run(payload.slice(0, 2_000));
      db.exec("COMMIT");
      times.push(performance.now() - t0);
    }
    emit({ shape: `sqlite one-event txn (${label})`, ...stats(times) });
    db.close();
  }
}
