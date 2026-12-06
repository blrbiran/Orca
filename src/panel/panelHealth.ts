import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ControlStore } from "../control/store.js";

/**
 * P0.3 of the 2026-12-06 refactor plan: a bounded, read-only health payload for a running panel.
 *
 * The rule this exists to satisfy is "the health answer must not cost what a full read costs": it reads fixed-size
 * counters and one schema row, never a group, run or work body, and never scans history. Every query here is either a
 * single indexed `get`, a `count`, or the project's own `PRAGMA`. The point is a payload an operator (or an agent) can
 * read in one request to answer "is this build healthy, and is it the build I think it is".
 *
 * Process-derived facts (RSS, event-loop lag, uptime) are passed in by the caller, which owns the process; this module
 * owns the store-derived facts. It is not a metrics server: the rolling file (metrics file) is separate.
 */
export const panelHealthSchema = z.object({
  schema: z.literal("orca-panel-health-v1"),
  process: z.object({
    pid: z.number().int().positive(), uptimeMs: z.number().int().nonnegative(),
    rssBytes: z.number().int().nonnegative(), heapUsedBytes: z.number().int().nonnegative(),
    eventLoopLagMs: z.object({ p50: z.number().nonnegative(), p95: z.number().nonnegative(), max: z.number().nonnegative() }),
  }).strict(),
  // `builtAt` and `files` are what let two builds of the same commit be told apart: the release key is commit + builtAt,
  // so a drill that installs A then B under one commit otherwise reports the same identity for both and proves nothing.
  build: z.object({ commit: z.string().nullable(), dirty: z.boolean(), version: z.string().nullable(), treeSha256: z.string().nullable(), builtAt: z.string(), files: z.number().int().nonnegative() }).strict().nullable(),
  store: z.object({
    schemaVersion: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    walBytes: z.number().int().nonnegative(),
    journalMode: z.string().min(1),
    autoVacuum: z.number().int(),
  }).strict(),
  queues: z.object({
    schedulerWakes: z.number().int().nonnegative(),
    outbox: z.number().int().nonnegative(),
    recoveryBlockers: z.number().int().nonnegative(),
  }).strict(),
}).strict();
export type PanelHealthV1 = z.infer<typeof panelHealthSchema>;

export interface StoreHealthFacts { schemaVersion: number; sizeBytes: number; walBytes: number; journalMode: string; autoVacuum: number }
export interface QueueHealthFacts { schedulerWakes: number; outbox: number; recoveryBlockers: number }

/** Fixed-size counters only: each is a `count(*)` or a single row; none reads a body or scans by anything unindexed. */
export function readQueueHealth(store: ControlStore): QueueHealthFacts {
  const count = (sql: string): number => Number((store.db.prepare(sql).get() as { n?: unknown } | undefined)?.n ?? 0);
  return {
    schedulerWakes: count("SELECT count(*) AS n FROM scheduler_wakes WHERE delivered=0"),
    outbox: count("SELECT count(*) AS n FROM outbox WHERE delivered=0"),
    recoveryBlockers: count("SELECT count(*) AS n FROM recovery_blockers"),
  };
}

/** The store's own facts from PRAGMAs and `sqlite_master`, never a row scan. */
export function readStoreHealth(store: ControlStore, stateDir: string): StoreHealthFacts {
  const pragmaInt = (name: string): number => Number((store.db.prepare(`PRAGMA ${name}`).get() as { [k: string]: unknown } | undefined)?.[name] ?? 0);
  const journal = String((store.db.prepare("PRAGMA journal_mode").get() as { journal_mode?: unknown } | undefined)?.journal_mode ?? "unknown");
  // Schema version lives in the store's own `meta` table (migrations.ts), not `PRAGMA user_version`.
  const schemaVersion = Number((store.db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get() as { value?: unknown } | undefined)?.value ?? 0);
  // File sizes come from the filesystem, not from SQLite: a `page_count * page_size` product misses the WAL and is not
  // what an operator means by "how big is the store on disk". A missing file is zero, not an error.
  const size = (path: string): number => { try { return statSync(path).size; } catch { return 0; } };
  const dbPath = join(stateDir, "control.sqlite");
  return { schemaVersion, sizeBytes: size(dbPath), walBytes: size(`${dbPath}-wal`), journalMode: journal, autoVacuum: pragmaInt("auto_vacuum") };
}