import type { DatabaseSync } from "node:sqlite";
import { archivedMarkOf } from "./archivedMark.js";
import { keysIn } from "./artifactReclaim.js";
import { ORPHAN_RECLAIM_META_PREFIX, referenceRowsOf, scanTextOf } from "./orphanMeta.js";
import { basicSkip, type RunRow } from "./gc.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { flowProjectsOf, groupOwnerKey } from "./orphanOwner.js";
import { bindFor, ORPHAN_DELETE_TABLES, ORPHAN_HOLD_IF_PRESENT_TABLES, params, type OrphanKeys } from "./orphanRows.js";
import { OUTBOX_QUEUE_KINDS, OUTBOX_RECORD_KINDS } from "./outboxKinds.js";
import { terminalCountNames } from "./terminalCountsSchema.js";
import { sha256Canonical } from "./canonicalJson.js";
import { decodeHandoffRequest } from "./handoffRequest.js";
import { decodeStopIntent, reduceStopRequests, stopIsDormant, type StopIntentV1 } from "./stopState.js";
import { groupNode, linkReclaim, type ReclaimEdges } from "./orphanBatch.js";

/**
 * #670 orphan GC (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §3, R2.3-R2.7): which groups `orca gc
 * --orphans` may delete. A pure read of the store plus the registry the caller names; the CLI's dry run and the panel's
 * apply call the same function, so the two answer the same set for the same store.
 *
 * A group is planned only when every guard holds; any doubt holds it and names why. The last guard is a reference scan:
 * every row of every table outside the deletion set (and outside the retained-history classes, which keep naming a
 * deleted group by design) is searched for the candidates' keys -- group ids, run ids, flow run ids, handoff request ids
 * and execution-snapshot hashes. A named candidate is held, and so, transitively, is every candidate a held group's
 * remaining rows would still tie to it.
 */
export const DAY_MS = 86_400_000;
/** Spec §2.1: rows that keep naming a reclaimed group as history (spend, audit, repository baselines). */
export const ORPHAN_RETAINED_TABLES = ["commands", "usage_ledger", "base_check_results", "acceptance_failure_baselines", "acceptance_suite_baselines"] as const;
/** Live schedule fires (still acting for their group); `started`, `skipped` and `failed` are history. */
const LIVE_FIRE_OUTCOMES = new Set(["starting", "waiting"]);

export interface OrphanPlanOptions {
  /** Registered control repo keys (spec R2.1). */
  registry: ReadonlySet<string>;
  now: number;
  /** Age floor from the group's last recorded activity (§3 predicate 4, explicit form). */
  olderThanDays: number;
  /** Narrow to this group and the groups it must be deleted with. */
  groupId?: string;
  /** Groups held for a reason found outside the store (a file or artifact step), with that reason. */
  held?: ReadonlyMap<string, { reason: string; detail?: string }>;
  /** Retain the scan's directed dependencies for automatic batch selection, not for the public plan. */
  batchFacts?: boolean;
  /** Membership-only reads do not compute the CLI's row summaries and FK report. */
  details?: boolean;
}

export interface ReclaimRowWork { rows: number; bytes: number }

export interface OrphanPlannedGroup {
  groupId: string; repoId: string; revision: number; archivedAt: number; lastActivityAt: number;
  runs: string[]; flows: string[]; handoffs: string[];
  /** Internal plan identity; not returned by GC commands. */
  stopIdentity?: string;
}
export interface OrphanSkip { groupId: string; repoId: string | null; reason: string; detail?: string }
export interface OrphanFkRow { table: string; rowid: number; parent: string }
export interface OrphanPlan {
  planned: OrphanPlannedGroup[];
  skipped: OrphanSkip[];
  batchFacts?: { edges: ReclaimEdges; groupKeys: ReadonlyMap<string, string>; rowWork: ReadonlyMap<string, ReclaimRowWork> };
  /** Rows the planned groups delete, by table (`groups` included). */
  rows: Record<string, number>;
  /** Retained-history rows that keep naming a planned group (§2.1), by table. */
  retained: Record<string, number>;
  /** Every FK violation (a usage event whose run is gone is removed at the store's open, spec R4): reported, never repaired. */
  notRepaired: OrphanFkRow[];
}

type Db = Pick<DatabaseSync, "prepare">;

function parse(text: unknown): Record<string, unknown> | null {
  try { const value = JSON.parse(String(text)) as unknown; return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
  catch { return null; }
}

/** The plan's key sets for the row step. */
export function orphanKeysOf(groups: readonly OrphanPlannedGroup[]): OrphanKeys {
  return { groups: groups.map((g) => g.groupId).sort(), runs: groups.flatMap((g) => g.runs).sort(), flows: groups.flatMap((g) => g.flows).sort(), handoffs: groups.flatMap((g) => g.handoffs).sort() };
}

interface Candidate extends OrphanPlannedGroup { snapshots: string[] }

export function planOrphanReclaim(db: Db, options: OrphanPlanOptions): OrphanPlan {
  const skipped: OrphanSkip[] = [];
  const flowProjectOf = flowProjectsOf(db);
  const runsByGroup = new Map<string, Array<{ id: string; row: RunRow }>>();
  const runGroup = new Map<string, string>();
  for (const row of db.prepare("SELECT id, group_id, active, body FROM runs").all() as Array<{ id: unknown; group_id: unknown; active: unknown; body: unknown }>) {
    const id = String(row.id), groupId = String(row.group_id);
    runGroup.set(id, groupId);
    const list = runsByGroup.get(groupId) ?? [];
    list.push({ id, row: { groupId, active: Number(row.active) === 1, body: parse(row.body) ?? {} } });
    runsByGroup.set(groupId, list);
  }
  const flowGroup = new Map<string, string>();
  for (const row of db.prepare("SELECT id, group_id FROM flow_runs").all() as Array<{ id: unknown; group_id: unknown }>) flowGroup.set(String(row.id), String(row.group_id));
  const handoffGroup = new Map<string, string>();

  // --- §3 predicates 1-6, per group -------------------------------------------------------------------------------
  const candidates = new Map<string, Candidate>();
  const unapplied = db.prepare("SELECT 1 FROM usage_events WHERE run_id=? AND seq>? LIMIT 1");
  const lastActivity = lastActivityOf(db);
  const cutoff = options.now - options.olderThanDays * DAY_MS;
  for (const row of db.prepare("SELECT id, revision, body FROM groups ORDER BY id").all() as Array<{ id: unknown; revision: unknown; body: unknown }>) {
    const groupId = String(row.id);
    const body = parse(row.body);
    if (body === null) { skipped.push({ groupId, repoId: null, reason: "unplaceable", detail: "body-unreadable" }); continue; }
    const owner = groupOwnerKey(body, flowProjectOf);
    if ("unplaceable" in owner) { skipped.push({ groupId, repoId: null, reason: "unplaceable", detail: owner.unplaceable }); continue; }
    if (options.registry.has(owner.key)) continue; // registered: not an orphan, not reported
    const repoId = owner.key;
    const skip = (reason: string, detail?: string) => skipped.push({ groupId, repoId, reason, ...(detail === undefined ? {} : { detail }) });
    let mark;
    try { mark = archivedMarkOf(body); } catch { skip("archive-mark-invalid"); continue; }
    if (mark === null) { skip("not-terminal"); continue; }
    const last = Math.max(mark.at, lastActivity.get(groupId) ?? 0);
    if (last > cutoff) { skip("too-recent", new Date(last).toISOString()); continue; }
    const runs = runsByGroup.get(groupId) ?? [];
    let held: string | null = null;
    for (const { id, row: run } of runs) {
      const basic = basicSkip(run, { body });
      if (basic !== undefined) { held = `${basic.reason}${basic.detail === undefined ? "" : `:${basic.detail}`} (${id})`; break; }
      const unknown = run.body.unknown as { work?: unknown; handoff?: unknown } | undefined;
      if (unknown?.work === true || unknown?.handoff === true) { held = `usage-unknown (${id})`; break; }
      const highWater = typeof run.body.highWater === "number" ? run.body.highWater : 0;
      if (unapplied.get(id, highWater) !== undefined) { held = `usage-unapplied (${id})`; break; }
    }
    if (held !== null) { skip("live-run", held); continue; }
    const flows = [...flowGroup].filter(([, g]) => g === groupId).map(([id]) => id).sort();
    const runIds = runs.map((run) => run.id).sort();
    const snapshots = (db.prepare("SELECT hash FROM execution_snapshots WHERE group_id=?").all(groupId) as Array<{ hash: unknown }>).map((r) => String(r.hash));
    candidates.set(groupId, { groupId, repoId, revision: Number(row.revision), archivedAt: mark.at, lastActivityAt: last, runs: runIds, flows, handoffs: [], snapshots });
  }
  // Live state rows (FK children that are never deleted, and the no-FK recovery blockers).
  for (const table of [...ORPHAN_HOLD_IF_PRESENT_TABLES, "recovery_blockers"]) {
    for (const row of db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>) {
      const groupId = typeof row.group_id === "string" ? row.group_id : typeof row.run_id === "string" ? runGroup.get(row.run_id) : undefined;
      if (groupId !== undefined && candidates.has(groupId)) holdCandidate(groupId, `live-state:${table}`);
    }
  }
  function holdCandidate(groupId: string, reason: string, detail?: string): void {
    const c = candidates.get(groupId);
    if (c === undefined) return;
    candidates.delete(groupId);
    skipped.push({ groupId, repoId: c.repoId, reason, ...(detail === undefined ? {} : { detail }) });
  }

  // A dormant stop is group-owned history. Decode just candidate stops, then find their latest requests during the
  // existing handoff ownership scan. Do not read request bodies for all historical requests or query a table per run.
  const stops = new Map<string, { intent: StopIntentV1; identity: string; latest: Map<string, string | null> }>();
  for (const row of referenceRowsOf(db, "stop_intents")) {
    const groupId = String(row.group_id), candidate = candidates.get(groupId);
    if (candidate === undefined) continue;
    try {
      const intent = decodeStopIntent(row, candidate.revision);
      if (intent.mode === "pause" && intent.frozenRunIds.length !== 0) throw new Error("pause-with-frozen-runs");
      if (intent.frozenRunIds.some(runId => runGroup.get(runId) !== groupId)) throw new Error("frozen-run-not-owned");
      stops.set(groupId, { intent, identity: sha256Canonical([row.mode, Number(row.revision), row.body]), latest: new Map(intent.frozenRunIds.map(runId => [runId, null])) });
    } catch { holdCandidate(groupId, "live-state:stop_intents", "stop-or-owner-invalid"); }
  }
  for (const row of db.prepare("SELECT id, group_id, run_id FROM handoff_requests ORDER BY rowid").iterate()) {
    const id = String(row.id), groupId = String(row.group_id), runId = String(row.run_id);
    handoffGroup.set(id, groupId);
    candidates.get(groupId)?.handoffs.push(id);
    const latest = stops.get(groupId)?.latest;
    if (latest?.has(runId)) latest.set(runId, id);
  }
  const requestRow = db.prepare("SELECT id, run_id, state, body FROM handoff_requests WHERE id=? AND group_id=?");
  for (const [groupId, stop] of stops) {
    try {
      const state = stop.intent.mode === "pause" ? "paused" : reduceStopRequests(stop.intent.frozenRunIds, runId => {
        const id = stop.latest.get(runId);
        const row = id == null ? undefined : requestRow.get(id, groupId);
        if (row === undefined) return null;
        const { request } = decodeHandoffRequest(row);
        // The recovery reader verifies a manual failure's proof bytes. This planner also runs after the artifact step:
        // it cannot use those bytes to authorize their own removal. Leave that case held rather than weakening the proof.
        if (request.state === "settled-failed") return null;
        // Every run of a candidate has already passed the inactive, terminal and accounting checks above.
        return { state: request.state, failureCode: request.failureCode, active: false, blockedAndLanded: false };
      });
      if (stopIsDormant(state)) candidates.get(groupId)!.stopIdentity = stop.identity;
      else holdCandidate(groupId, "live-state:stop_intents", state);
    } catch { holdCandidate(groupId, "live-state:stop_intents", "request-invalid"); }
  }
  for (const candidate of candidates.values()) candidate.handoffs.sort();

  // --- §3 predicate 7: the reference scan and its closure ---------------------------------------------------------
  const scope = options.groupId;
  if (scope !== undefined && !candidates.has(scope)) {
    const reason = skipped.find((entry) => entry.groupId === scope);
    return emptyPlan(skipped.filter((entry) => entry.groupId === scope), reason === undefined ? [{ groupId: scope, repoId: null, reason: "not-an-orphan" }] : []);
  }
  let selected = new Set(candidates.keys());
  let scan = scanReferences(db, candidates, selected, runGroup, flowGroup, handoffGroup, options.batchFacts);
  if (scope !== undefined) {
    // The group and every candidate it shares a row with (co-owners must go together).
    const closure = new Set([scope]);
    for (let grew = true; grew;) {
      grew = false;
      for (const id of [...closure]) for (const other of scan.coOwners.get(id) ?? []) if (!closure.has(other)) { closure.add(other); grew = true; }
    }
    selected = new Set([...closure].filter((id) => candidates.has(id)));
    if (selected.size !== closure.size) {
      for (const id of closure) if (candidates.has(id)) holdCandidate(id, "orphan-closure-outside-scope");
      selected = new Set();
    }
    for (const id of [...candidates.keys()]) if (!selected.has(id)) candidates.delete(id);
    scan = scanReferences(db, candidates, selected, runGroup, flowGroup, handoffGroup, options.batchFacts);
  }
  // Externally named: held. Then every group a held group's rows still tie to is held too, to a fixpoint.
  const queue: string[] = [];
  for (const [groupId, why] of [...(options.held ?? new Map()), ...scan.external]) if (candidates.has(groupId)) { holdCandidate(groupId, why.reason, why.detail); queue.push(groupId); }
  for (let next = 0; next < queue.length; next++) {
    const held = queue[next]!;
    for (const tied of scan.implies.get(held) ?? []) {
      if (candidates.has(tied)) { holdCandidate(tied, "tied-to-held-group", held); queue.push(tied); }
    }
  }

  const planned = [...candidates.values()].sort((a, b) => a.groupId.localeCompare(b.groupId))
    .map(({ snapshots: _snapshots, ...group }) => group);
  const keys = orphanKeysOf(planned);
  const edges = new Map<string, Set<string>>();
  if (options.batchFacts) {
    for (const [holder, targets] of scan.implies) {
      if (!candidates.has(holder)) continue;
      for (const target of targets) if (candidates.has(target)) linkReclaim(edges, groupNode(holder), groupNode(target));
    }
  }
  const batchFacts = options.batchFacts ? { edges, groupKeys: new Map([...scan.index].filter(([, owner]) => candidates.has(owner.groupId)).map(([key, owner]) => [key, owner.groupId])), rowWork: scan.rowWork } : undefined;
  return { planned, skipped: skipped.sort((a, b) => a.groupId.localeCompare(b.groupId)), batchFacts,
    rows: options.details === false ? {} : countRows(db, keys), retained: options.details === false ? {} : countRetained(db, keys), notRepaired: options.details === false ? [] : fkViolations(db) };
}

/**
 * What the automatic pass will do with each group it has seen (spec 2026-12-26-gc-driver-scope-design.md R6): the plan itself,
 * read as if every age had passed. A planned group may go no earlier than the later of its two clocks plus the TTL (the
 * passes, a tied younger group and its files are judged when the pass runs); a held one has its reason and no date.
 */
export type OrphanOutlook = { groupId: string } & ({ notBefore: number } | { held: string });
export function orphanOutlook(db: Db, seen: Readonly<Record<string, { firstSeenAt: number }>>, ttlDays: number | "off", registry: ReadonlySet<string>, hold: ReadonlySet<string>): OrphanOutlook[] {
  if (ttlDays === "off" || Object.keys(seen).length === 0) return [];
  const plan = planOrphanReclaim(db, { registry, now: Number.MAX_SAFE_INTEGER, olderThanDays: 0, details: false, held: new Map([...hold].map((id) => [id, { reason: "held" }])) });
  const dated = plan.planned.filter((group) => Object.hasOwn(seen, group.groupId))
    .map((group) => ({ groupId: group.groupId, notBefore: Math.max(seen[group.groupId]!.firstSeenAt, group.lastActivityAt) + ttlDays * DAY_MS }));
  const held = plan.skipped.filter((group) => Object.hasOwn(seen, group.groupId))
    .map((group) => ({ groupId: group.groupId, held: group.detail === undefined ? group.reason : `${group.reason}: ${group.detail}` }));
  return [...dated.sort((a, b) => a.notBefore - b.notBefore), ...held];
}

/** Spec §5.2: every placeable group whose owner is not registered, whatever its state (the automatic pass's `seen`). */
export function orphanGroupIds(db: Db, registry: ReadonlySet<string>): string[] {
  const flowProjectOf = flowProjectsOf(db);
  const ids: string[] = [];
  for (const row of db.prepare("SELECT id, body FROM groups ORDER BY id").all() as Array<{ id: unknown; body: unknown }>) {
    const body = parse(row.body);
    if (body === null) continue;
    const owner = groupOwnerKey(body, flowProjectOf);
    if ("key" in owner && !registry.has(owner.key)) ids.push(String(row.id));
  }
  return ids;
}

function emptyPlan(skipped: OrphanSkip[], extra: OrphanSkip[]): OrphanPlan {
  return { planned: [], skipped: [...skipped, ...extra], rows: {}, retained: {}, notRepaired: [] };
}

/** The newest recorded activity per group (activity, run end, applied usage), as the details report reads it. */
function lastActivityOf(db: Db): Map<string, number> {
  const last = new Map<string, number>();
  const note = (groupId: unknown, at: unknown) => {
    if (typeof at !== "number" || !Number.isFinite(at)) return;
    const id = String(groupId);
    last.set(id, Math.max(last.get(id) ?? at, at));
  };
  for (const row of db.prepare("SELECT group_id, max(at) AS at FROM activity GROUP BY group_id").all() as Array<{ group_id: unknown; at: unknown }>) note(row.group_id, row.at);
  for (const row of db.prepare(`SELECT group_id, max(CASE WHEN json_valid(body) AND json_type(body,'$.endedAt') IN ('integer','real') THEN json_extract(body,'$.endedAt') END) AS at FROM runs GROUP BY group_id`).all() as Array<{ group_id: unknown; at: unknown }>) note(row.group_id, row.at);
  for (const row of db.prepare("SELECT group_id, max(applied_at) AS at FROM usage_ledger WHERE applied_at > 0 GROUP BY group_id").all() as Array<{ group_id: unknown; at: unknown }>) note(row.group_id, row.at);
  return last;
}

interface ReferenceScan {
  /** Candidate -> why a row outside the deletion set names it (the first such row). */
  external: Map<string, { reason: string; detail?: string }>;
  /** Candidate -> candidates that must be held if it is held (its rows would keep naming them). */
  implies: Map<string, Set<string>>;
  /** Candidate -> candidates it shares a row with as an owner. */
  coOwners: Map<string, Set<string>>;
  index: Map<string, { groupId: string; kind: string }>;
  rowWork: Map<string, ReclaimRowWork>;
}

const deleteSpec = new Map(ORPHAN_DELETE_TABLES.map((entry) => [entry.table, entry]));

/** Tables never scanned: the artifact index (the artifact step's), derived projections, SQLite's own bookkeeping. */
function skippedTables(db: Db): Set<string> {
  let derived: readonly string[] = [];
  try { derived = inspectGroupMembership(db as DatabaseSync); }
  catch (error) { if (!(error instanceof GroupMembershipExitRefusal)) throw error; }
  return new Set(["artifacts", "sqlite_sequence", "projection_state", ...ORPHAN_RETAINED_TABLES, ...derived, ...terminalCountNames(db as DatabaseSync)]);
}

function scanReferences(db: Db, candidates: ReadonlyMap<string, Candidate>, selected: ReadonlySet<string>, runGroup: ReadonlyMap<string, string>,
  flowGroup: ReadonlyMap<string, string>, handoffGroup: ReadonlyMap<string, string>, countWork = false): ReferenceScan {
  const index = new Map<string, { groupId: string; kind: string }>();
  for (const c of candidates.values()) {
    if (!selected.has(c.groupId)) continue;
    index.set(c.groupId, { groupId: c.groupId, kind: "group" });
    for (const id of c.runs) index.set(id, { groupId: c.groupId, kind: "run" });
    for (const id of c.flows) index.set(id, { groupId: c.groupId, kind: "flow" });
    for (const id of c.handoffs) index.set(id, { groupId: c.groupId, kind: "handoff" });
    for (const hash of c.snapshots) index.set(hash, { groupId: c.groupId, kind: "snapshot" });
  }
  const external = new Map<string, { reason: string; detail?: string }>();
  const implies = new Map<string, Set<string>>();
  const coOwners = new Map<string, Set<string>>();
  const rowWork = new Map<string, ReclaimRowWork>();
  const add = (map: Map<string, Set<string>>, from: string, to: string) => { if (from === to) return; const set = map.get(from) ?? new Set(); set.add(to); map.set(from, set); };
  const groupOfOwner = (kind: string, value: string): string | undefined =>
    kind === "group" ? value : kind === "run" ? runGroup.get(value) : kind === "flow" ? flowGroup.get(value) : handoffGroup.get(value);
  const skip = skippedTables(db);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: unknown }>).map((row) => String(row.name));
  for (const table of tables) {
    if (skip.has(table)) continue;
    const spec = table === "groups" ? { owners: [{ kind: "group" as const, column: "id" }] } : deleteSpec.get(table);
    for (const raw of referenceRowsOf(db, table)) {
      if (!liveHolder(table, raw)) continue;
      const named = new Set<string>();
      for (const [column, value] of Object.entries(raw)) { const text = scanTextOf(table, column, value); if (typeof text === "string") keysIn(text, index, named); }
      if (named.size === 0 && (!countWork || spec === undefined)) continue;
      // Owners of a row of a deleted table: internal when every owner is a selected candidate.
      const owners = new Set<string>();
      let outside = spec === undefined;
      if (spec !== undefined) {
        for (const owner of spec.owners) {
          const value = raw[owner.column];
          if (typeof value !== "string" || value === "") continue;
          const groupId = groupOfOwner(owner.kind, value);
          if (groupId !== undefined && selected.has(groupId)) owners.add(groupId);
          else outside = true;
        }
        if (owners.size === 0) outside = true;
      }
      if (countWork && owners.size > 0) {
        // Over-count a multiply owned row rather than allocating it to one owner that a later scope can omit.
        const bytes = Object.values(raw).reduce<number>((n, value) => n + (typeof value === "string" ? Buffer.byteLength(value) : value instanceof Uint8Array ? value.byteLength : 8), 0);
        for (const groupId of owners) {
          const work = rowWork.get(groupId) ?? { rows: 0, bytes: 0 };
          work.rows++; work.bytes += bytes;
          rowWork.set(groupId, work);
        }
      }
      if (named.size === 0) continue;
      const namedGroups = new Set([...named].map((key) => index.get(key)!.groupId));
      if (outside) {
        for (const key of named) {
          const hit = index.get(key)!;
          if (owners.has(hit.groupId)) continue; // a row this group co-owns with an outside owner: held below as well
          if (!external.has(hit.groupId)) external.set(hit.groupId, { reason: hit.kind === "snapshot" ? "shared-snapshot" : `named-by:${table}`, detail: key });
        }
        for (const groupId of owners) if (!external.has(groupId)) external.set(groupId, { reason: `shared-row:${table}` });
        continue;
      }
      for (const owner of owners) {
        for (const other of owners) { add(coOwners, owner, other); add(implies, owner, other); }
        for (const groupId of namedGroups) add(implies, owner, groupId);
      }
    }
  }
  return { external, implies, coOwners, index, rowWork };
}

/** Whether a row of this table is a live holder (true) or history that may keep naming a deleted group (false). */
function liveHolder(table: string, raw: Record<string, unknown>): boolean {
  if (table === "meta") return !String(raw.key).startsWith(ORPHAN_RECLAIM_META_PREFIX);
  if (table === "scheduler_wakes") return Number(raw.delivered) !== 1;
  if (table === "schedule_fires") return LIVE_FIRE_OUTCOMES.has(String(raw.outcome));
  if (table === "outbox") {
    const kind = String(raw.kind);
    if (OUTBOX_RECORD_KINDS.includes(kind)) return false;
    if (OUTBOX_QUEUE_KINDS.includes(kind)) return Number(raw.delivered) !== 1;
    return true;
  }
  return true;
}

function countRows(db: Db, keys: OrphanKeys): Record<string, number> {
  if (keys.groups.length === 0) return {};
  const bound = params(keys);
  const rows: Record<string, number> = {};
  for (const entry of ORPHAN_DELETE_TABLES) {
    const where = entry.sql.slice(entry.sql.indexOf(" WHERE ") + 1);
    const n = Number((db.prepare(`SELECT count(*) AS n FROM ${entry.table} ${where}`).get(bindFor(where, bound)) as { n: unknown }).n);
    if (n > 0) rows[entry.table] = n;
  }
  rows.groups = keys.groups.length;
  return rows;
}

function countRetained(db: Db, keys: OrphanKeys): Record<string, number> {
  if (keys.groups.length === 0) return {};
  const groups = JSON.stringify(keys.groups);
  const retained: Record<string, number> = {};
  for (const table of ORPHAN_RETAINED_TABLES) {
    let n = 0;
    try {
      const columns = (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: unknown }>).map((row) => String(row.name));
      if (!columns.includes("group_id")) continue;
      n = Number((db.prepare(`SELECT count(*) AS n FROM ${table} WHERE group_id IN (SELECT value FROM json_each(?))`).get(groups) as { n: unknown }).n);
    } catch { continue; }
    if (n > 0) retained[table] = n;
  }
  return retained;
}

/** `PRAGMA foreign_key_check`: every violation, reported (spec R4: a usage event whose run is gone never gets here). */
export function fkViolations(db: Db): OrphanFkRow[] {
  return (db.prepare("PRAGMA main.foreign_key_check").all() as Array<{ table: unknown; rowid: unknown; parent: unknown }>)
    .map((row) => ({ table: String(row.table), rowid: Number(row.rowid), parent: String(row.parent) }));
}
