import { statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "../control/groupMembershipSchema.js";
import { membershipIndexReadable, type MembershipRead } from "../control/groupMembershipProjection.js";
import { readOrchestrationSettings } from "../control/orchestration.js";
import { OUTBOX_PENDING_QUEUE_PREDICATE, OUTBOX_QUEUE_KINDS } from "../control/outboxKinds.js";
import type { ControlStore } from "../control/store.js";

const readModeSchema = z.enum(["legacy", "indexed"]);
const membershipReadHealthSchema = z.union([
  z.object({ configured: z.enum(["on", "off"]), readMode: readModeSchema }).strict(),
  z.object({ configured: z.literal("unknown"), readMode: readModeSchema }).strict(),
]);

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
  membershipRead: membershipReadHealthSchema.optional(),
  /**
   * #644 / #646: the derived membership index, if this store has one. Absent means "no such projection was ever
   * installed" (the setting is off, or the pump has not taken its first turn): the payload is then byte-identical to the
   * one before this field.
   * `state` mirrors `advanceGroupMembership`'s four answers plus `unreadable`, which is a store whose projection objects
   * exist but cannot be inspected -- the reader must then take the legacy path, and this field is how an operator sees
   * that instead of guessing from latency.
   */
  derived: z.object({
    membership: z.object({
      state: z.enum(["unreadable", "pending", "ready", "refused"]),
      facts: z.number().int().nonnegative(),
      dirty: z.number().int().nonnegative(),
      /** The reason a refused/unreadable projection gives; omitted when the state needs none. */
      reason: z.string().max(200).optional(),
    }).strict(),
  }).strict().optional(),
}).strict();

/**
 * `readMode` is the path reads take now: `indexed` only when the setting is on AND the projection is readable (installed,
 * verified, complete). While it is being built -- first install, or rebuilt after the setting was off -- reads scan, and
 * this says `legacy`. A probe that throws answers `legacy`: health must not be the thing that fails.
 */
export function readMembershipReadHealth(store: ControlStore, mode: MembershipRead | undefined): z.infer<typeof membershipReadHealthSchema> {
  let indexed = false;
  if (mode !== undefined) { try { indexed = membershipIndexReadable(store); } catch { indexed = false; } }
  const readMode = indexed ? "indexed" : "legacy";
  try {
    const enabled = readOrchestrationSettings(store).membershipIndex !== false;
    return { configured: enabled ? "on" : "off", readMode };
  } catch {
    return { configured: "unknown", readMode };
  }
}

export interface StoreHealthFacts { schemaVersion: number; sizeBytes: number; walBytes: number; journalMode: string; autoVacuum: number }
export interface QueueHealthFacts { schedulerWakes: number; outbox: number; recoveryBlockers: number }

/** Fixed-size counters only: each is a `count(*)` or a single row; none reads a body or scans by anything unindexed. */
export function readQueueHealth(store: ControlStore): QueueHealthFacts {
  const count = (sql: string, ...params: string[]): number => Number((store.db.prepare(sql).get(...params) as { n?: unknown } | undefined)?.n ?? 0);
  return {
    schedulerWakes: count("SELECT count(*) AS n FROM scheduler_wakes WHERE delivered=0"),
    outbox: count(`SELECT count(*) AS n FROM outbox WHERE ${OUTBOX_PENDING_QUEUE_PREDICATE}`, ...OUTBOX_QUEUE_KINDS),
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

export interface MembershipHealthFacts { state: "unreadable" | "pending" | "ready" | "refused"; facts: number; dirty: number; reason?: string }

/** One `sqlite_master` probe, two `count(*)`s and one singleton row: no body is read and nothing grows with history. */
const MEMBERSHIP_TABLES = ["derived_group_membership", "derived_group_membership_state", "derived_group_membership_dirty"] as const;

/**
 * #644 / #646: the derived membership index's readiness, for an operator deciding whether the index is safe to keep on.
 * Returns `null` when no projection object exists -- the setting is off or not yet installed, and the state where `/api/control/health` keeps its
 * pre-#644 shape. Every failure here answers `unreadable` with a reason rather than throwing: health is what a person
 * reads AFTER something broke, so it must not itself be the thing that fails.
 */
export function readMembershipHealth(store: ControlStore): MembershipHealthFacts | null {
  try {
    const present = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?,?)").all(...MEMBERSHIP_TABLES).length;
    if (present === 0) return null;
    if (present !== MEMBERSHIP_TABLES.length) return { state: "unreadable", facts: 0, dirty: 0, reason: "membership-projection-partial" };
    // inspectGroupMembership is the one authority on "the installed objects are EXACTLY the registered v1 ones"; asking it
    // first means a hand-edited trigger reads as unreadable here instead of as a plausible-looking `ready`.
    try { if (inspectGroupMembership(store.db).length === 0) return null; }
    catch (error) {
      if (error instanceof GroupMembershipExitRefusal) return { state: "unreadable", facts: 0, dirty: 0, reason: error.code };
      throw error;
    }
    const count = (sql: string): number => Number((store.db.prepare(sql).get() as { n?: unknown } | undefined)?.n ?? 0);
    const facts = count("SELECT count(*) AS n FROM derived_group_membership");
    const dirty = count("SELECT count(*) AS n FROM derived_group_membership_dirty");
    const row = store.db.prepare("SELECT complete FROM derived_group_membership_state WHERE singleton=1").get() as { complete?: unknown } | undefined;
    if (row === undefined) return { state: "unreadable", facts, dirty, reason: "membership-state-missing" };
    // The reader's own readiness rule (groupMembershipProjection.indexedOpenMembershipIds): complete AND no unresolved
    // dirty key. Reporting `ready` on anything weaker would tell an operator the accelerator is on when the reader is
    // silently on the legacy path.
    return { state: row.complete === 1 && dirty === 0 ? "ready" : "pending", facts, dirty };
  } catch (error) {
    return { state: "unreadable", facts: 0, dirty: 0, reason: `membership-health-failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200) };
  }
}