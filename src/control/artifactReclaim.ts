import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { archivedMarkOf } from "./archivedMark.js";
import { createRequire } from "node:module";
import { existsSync, realpathSync } from "node:fs";
import { runDirectories } from "./diskUsage.js";
import { basicSkip, GcRefusal, type GroupRow, type RunRow } from "./gc.js";
import { GroupMembershipExitRefusal, inspectGroupMembership } from "./groupMembershipSchema.js";
import { terminalCountNames } from "./terminalCountsSchema.js";
import { OUTBOX_QUEUE_KINDS, OUTBOX_RECORD_KINDS } from "./outboxKinds.js";
import { idSchema } from "./schema.js";
import { ORPHAN_RECLAIM_META_PREFIX, referenceRowsOf, scanTextOf } from "./orphanMeta.js";
import type { ControlStore } from "./store.js";

/**
 * Tester #468 (spec 2026-11-24-artifact-reclamation-design.md, approach A; integrity spec's "Review and revisions"; human
 * ruling 2026-11-25, session 5d3d0c09: the panel deletes). `orca gc --include-artifacts` reclaims `<stateDir>/artifacts/<id>`
 * and its `artifacts` row, run-scoped: an artifact is eligible only when something retired names it and nothing live does.
 *
 * The reference scan is computed from the store and fails closed:
 *  - holders: scan every column of every main table except the artifact index and the verified membership projection
 *    (#646). Every token that names
 *    an artifact counts -- the id, the row hash, a 64-hex piece of the id (`checkpoint-<hash>` is built from a hash at
 *    read time), and a run or group id the artifact id embeds (`acceptance-<runId>` is built from the run id). A holder
 *    is retired only when its owner (a run, a group, a flow's group: ARTIFACT_HOLDER_TABLES) is; a table the map does not
 *    know, an owner that does not resolve, an outbox row still pending on its queue kind and every global table hold for
 *    good. `delivered` is read only for a QUEUE kind; a RECORD kind has no consumer, so it goes straight to its owner
 *    (tester #505), and a kind in neither list holds only what it names (`outbox-kind-unclassified`, tester #509).
 *  - transitive: artifacts name artifacts (snapshot trees, capsules, packets, manifests). The contents of every held
 *    artifact are read and tokenized the same way -- no parse, so content that is not JSON still holds what it names. A
 *    held artifact whose contents cannot be read (anything but "the bytes are gone") stops the whole plan:
 *    `reference-scan-incomplete`, nothing is removed.
 *  - tokens are matched at separator boundaries (`-`, `_`, `.`, or any character an id cannot hold), never inside a run
 *    of letters and digits: a reader that built an id by gluing it to other letters would not be seen. None does today.
 *
 * Deletion is the panel's (applyArtifactReclaim): in one synchronous step under its admission gate it re-plans from the
 * store, skips every id this panel process has published or re-published since it started (an in-flight writer may hold
 * that ref only in memory), removes each directory and then deletes the rows in one transaction. A crash between the two
 * leaves rows whose data is gone -- the state #469's reads already degrade around and its write path repairs, and the
 * panel's daily repair removes (#724, artifactRowRepairStep).
 */

const DAY_MS = 86_400_000;
const MAX_ID = 200;
const HEX64 = /^[a-f0-9]{64}$/;

/** Who owns a holder row: the first non-null owner column decides; with `all`, every non-null one must be retired. */
type Owner = { kind: "run" | "group" | "flow"; column: string };
/**
 * Tester #560 / #591 criterion 3 (spec 2026-12-02-control-db-retention-remainder-design.md, Revision 1 R1.6): what happens to
 * a table's rows over the life of the store. A statement, not a deleter: nothing reads it to delete rows.
 *  - kept: Orca never deletes a row (a test fails when a `DELETE FROM` names a kept table);
 *  - capped: a bound deletes the oldest rows;
 *  - pruned-field: rows stay, one field is pruned (recordPrune.ts);
 *  - owner-deletes: a person's command deletes (`orca gc --include-artifacts --apply`); for `artifacts`, a row whose bytes
 *    are gone is removed by the panel's daily repair (#724, artifactRowRepairStep);
 *  - state: a row is current state and is deleted when that state ends;
 *  - orphan-reclaim (#670): kept for its group's life; only `orca gc --orphans` deletes it, with its terminal orphan group
 *    (orphanRows.ts), after an export of the rows.
 */
export type TableRetention = "kept" | "capped" | "pruned-field" | "owner-deletes" | "state" | "orphan-reclaim";
export type HolderTable = { retention: TableRetention } & (
  | { kind: "artifact-index"; columns: readonly string[] }
  | { kind: "global"; columns: readonly string[] }
  | { kind: "owned"; owners: readonly Owner[]; all?: boolean; columns: readonly string[] }
  | { kind: "outbox"; columns: readonly string[] });

const run = (column: string): Owner => ({ kind: "run", column });
const group = (column: string): Owner => ({ kind: "group", column });
const flow = (column: string): Owner => ({ kind: "flow", column });

/**
 * Every table of the control store and the columns it has, classified by who owns a row (the structural criterion compares
 * this with a fresh store's sqlite_master and goes red on a table or column that is not here). At run time a table that is
 * not here is still scanned, as a global holder -- it holds what it names for good.
 */
export const ARTIFACT_HOLDER_TABLES: Readonly<Record<string, HolderTable>> = {
  // Baselines belong to the repository/base, and remain usable after their original group is archived.
  acceptance_failure_baselines: { kind: "global", retention: "kept", columns: ["repo_id", "base", "command", "setup_digest", "reporter", "identity", "file", "test_path_json", "diagnostic_hash", "source", "group_id", "run_id", "first_seen_at", "last_seen_at", "tests", "exit"] },
  // #564: the suite-count baseline belongs to the repository/base and stays usable after its original group is archived.
  acceptance_suite_baselines: { kind: "global", retention: "kept", columns: ["repo_id", "base", "command", "setup_digest", "reporter", "state", "tests", "exit", "source", "observed_at"] },
  // Owner-deletes for a row with bytes; a row whose bytes are gone is removed by the panel's daily repair (#724).
  artifacts: { kind: "artifact-index", retention: "owner-deletes", columns: ["id", "hash", "body"] },
  activity: { kind: "owned", retention: "capped", owners: [run("run_id"), group("group_id")], columns: ["seq", "group_id", "task_id", "run_id", "at", "kind", "body"] },
  agent_preferences: { kind: "global", retention: "kept", columns: ["operator_id", "revision", "doc_json"] },
  agent_update_outbox: { kind: "global", retention: "kept", columns: ["operator_id", "command_id", "raw_hash", "raw_command_json", "request_json", "principal", "client", "state", "receipt_json"] },
  agent_update_state: { kind: "global", retention: "kept", columns: ["operator_id", "revision"] },
  attempt_evidence: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["run_id", "generation", "phase", "provider_attempt_ordinal", "kind", "body"] },
  base_check_results: { kind: "owned", retention: "kept", owners: [run("run_id"), group("group_id")], columns: ["repo_id", "base", "command", "result", "tail", "why", "group_id", "task_id", "run_id", "requested_at", "at", "attempts"] },
  budget_proposals: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "proposal_version", "body"] },
  check_state: { kind: "global", retention: "kept", columns: ["repo_id", "kind", "target", "body"] },
  checkpoints: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["id", "run_id", "hash", "body"] },
  commands: { kind: "owned", retention: "kept", owners: [group("group_id")], columns: ["group_id", "id", "payload_hash", "result", "ledger_version", "scope_kind", "scope_id", "actor_id", "verb", "target_json", "expected_revision", "raw_request_json", "raw_request_hash", "effective_payload_json", "effective_payload_hash", "authority_command_json", "authority_command_hash", "original_status", "body_json", "response_bytes", "command_revision", "projection_seq", "client", "principal", "person_principal"] },
  context_latches: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["run_id", "generation", "reason", "request_id"] },
  context_observations: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["run_id", "generation", "sequence", "body"] },
  effect_records: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["id", "flow_run_id", "step_key", "seq", "effect_kind", "class", "level", "policy", "state", "payload_hash", "remote_ref", "by", "via", "created_at", "updated_at"] },
  execution_snapshots: { kind: "owned", retention: "pruned-field", owners: [group("group_id")], columns: ["hash", "group_id", "body"] },
  flagged_decisions: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id"), group("group_id")], columns: ["decision_id", "group_id", "run_id", "source", "state", "body"] },
  flow_decisions: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["flow_run_id", "seq", "grade", "step_key", "body", "by"] },
  flow_feedback: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["flow_run_id", "message_seq", "state", "body", "updated_at"] },
  flow_messages: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["flow_run_id", "seq", "request_id", "kind", "target", "body", "by", "via", "state", "reason", "at"] },
  flow_runs: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["id", "group_id", "template_ref", "template_sha256", "workspace", "vault_id", "params_sha256", "pool_tokens", "pool_drawn", "state", "revision", "body"] },
  flow_templates: { kind: "global", retention: "kept", columns: ["layer", "id", "version", "sha256", "path", "published_by", "published_at"] },
  funded_allowances: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["run_id", "group_id", "work_item_id", "body"] },
  group_edges: { kind: "owned", retention: "state", owners: [group("from_group"), group("to_group")], all: true, columns: ["from_group", "to_group", "body"] },
  group_orchestration: { kind: "owned", retention: "state", owners: [group("group_id")], columns: ["group_id", "body"] },
  groups: { kind: "owned", retention: "orphan-reclaim", owners: [group("id")], columns: ["id", "revision", "graph_version", "body", "projection_seq"] },
  handoff_request_joins: { kind: "global", retention: "orphan-reclaim", columns: ["request_id", "joined_request_id", "body"] },
  handoff_requests: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["id", "group_id", "run_id", "state", "body"] },
  meta: { kind: "global", retention: "state", columns: ["key", "value"] },
  orchestration_settings: { kind: "global", retention: "kept", columns: ["singleton", "revision", "body"] },
  outbox: { kind: "outbox", retention: "kept", columns: ["id", "kind", "body", "delivered"] },
  pending_decisions: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id"), group("group_id")], columns: ["id", "group_id", "run_id", "ledger_run", "entry_index", "state", "body"] },
  plan_library: { kind: "global", retention: "kept", columns: ["id", "project_id", "name", "state", "body"] },
  plan_library_versions: { kind: "global", retention: "kept", columns: ["entry_id", "version", "sha256", "doc", "origin", "by", "via", "at"] },
  projection_journal: { kind: "owned", retention: "capped", owners: [group("group_id")], columns: ["change_seq", "group_id", "projection_seq"] },
  projection_state: { kind: "global", retention: "kept", columns: ["singleton", "change_seq", "oldest_retained_seq"] },
  recovery_blockers: { kind: "owned", retention: "state", owners: [run("run_id"), group("group_id")], columns: ["id", "group_id", "run_id", "scope", "code", "body"] },
  repository_settings: { kind: "global", retention: "kept", columns: ["repo_id", "body"] },
  requirement_drafts: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "draft_no", "state", "body"] },
  requirement_rounds: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "step_key", "exec_seq", "round_no", "state", "body"] },
  rerun_plans: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["flow_run_id", "plan_no", "state", "candidates", "proposal", "chosen", "by", "via"] },
  runs: { kind: "owned", retention: "orphan-reclaim", owners: [run("id")], columns: ["id", "group_id", "work_item_id", "generation", "active", "body"] },
  schedule_fires: { kind: "owned", retention: "kept", owners: [flow("flow_run_id"), group("group_id")], columns: ["schedule_id", "seq", "slot", "at", "outcome", "reason", "flow_run_id", "group_id", "by", "via", "body"] },
  scheduler_wakes: { kind: "owned", retention: "kept", owners: [group("group_id")], columns: ["id", "group_id", "kind", "body", "delivered"] },
  schedules: { kind: "global", retention: "kept", columns: ["id", "project_id", "kind", "revision", "removed", "body"] },
  spend_cap_blocks: { kind: "owned", retention: "state", owners: [group("group_id")], columns: ["group_id", "body"] },
  spend_caps: { kind: "global", retention: "state", columns: ["scope", "period", "tokens", "updated_at", "updated_by"] },
  spend_settings: { kind: "global", retention: "kept", columns: ["singleton", "revision"] },
  sqlite_sequence: { kind: "global", retention: "kept", columns: ["name", "seq"] },
  step_executions: { kind: "owned", retention: "orphan-reclaim", owners: [flow("flow_run_id")], columns: ["flow_run_id", "step_key", "seq", "kind", "kind_version", "state", "definition_hash", "base_commit", "ran_on", "fingerprint", "output_kind", "output_ref", "output_hash", "read_set_hash", "reasons", "plan_no", "child_group_id", "by", "via", "created_at", "updated_at", "body"] },
  step_heads: { kind: "owned", retention: "state", owners: [flow("flow_run_id")], columns: ["flow_run_id", "step_key", "active_seq"] },
  stop_intents: { kind: "owned", retention: "state", owners: [group("group_id")], columns: ["group_id", "mode", "revision", "body"] },
  token_policies: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "work_item_id", "mode", "tokens"] },
  usage_calendar: { kind: "global", retention: "kept", columns: ["singleton", "time_zone", "week_start"] },
  usage_events: { kind: "owned", retention: "orphan-reclaim", owners: [run("run_id")], columns: ["run_id", "seq", "payload_hash", "body"] },
  usage_ledger: { kind: "owned", retention: "kept", owners: [run("run_id"), group("group_id")], columns: ["id", "applied_at", "group_id", "repo_id", "run_id", "source", "model", "input", "output", "cache_read", "cache_write", "tokens", "quality", "reasoning", "cache_write_5m", "cache_write_1h", "requests", "max_request_input", "phase", "task_id", "agent_kind", "installation_id", "basis"] },
  work_grant_top_ups: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "work_item_id", "from_run_id", "body"] },
  work_items: { kind: "owned", retention: "orphan-reclaim", owners: [group("group_id")], columns: ["group_id", "id", "target_version", "body"] },
};

export interface ArtifactReclaimOptions {
  /** Default 30: a run that ended, or a group archived, at or after `now - days` keeps what it names. */
  olderThanDays?: number;
  /** The newest N runs keep what they name whatever their age (0: none). */
  keepLast?: number;
  /** Only what this group's holders retire is planned; every other holder counts as live. */
  groupId?: string;
  /** #670 orphan GC: as `groupId`, for a set of groups (the groups one orphan reclaim deletes). */
  groupIds?: ReadonlySet<string>;
  /** The clock, ms since the epoch (tests). */
  now?: number;
}

export interface ArtifactItem { artifactId: string; bytes: number; dataMissing?: true }
export interface ArtifactSkip { artifactId: string; reason: string; bytes: number; groupId?: string; detail?: string }
export interface ArtifactSkipReason { reason: string; count: number; groups: number; bytes: number }
export interface ArtifactReclaimResult {
  dryRun: boolean;
  planned: ArtifactItem[];
  removed: ArtifactItem[];
  skipped: ArtifactSkip[];
  /** `skipped` grouped by reason with the bytes each reason holds, largest first: what keeps the space and why. */
  skippedByReason: ArtifactSkipReason[];
  /** Bytes the plan would free (dry run) or that were freed. */
  bytes: number;
  /** Bytes every skip holds together. */
  heldBytes: number;
  scan: {
    artifacts: number;
    holderRows: number;
    contentsRead: number;
    /** Tables the classification does not know (scanned as global holders) and columns it does not list. */
    unclassified: string[];
    /** The held artifact whose contents could not be read; non-null means nothing was planned. */
    incomplete: string | null;
  };
}

/** What one artifact's contents name: the matched index keys, or why they could not be read. */
export type ContentScan = { keys: readonly string[] } | { missing: true } | { unreadable: string };

export interface CachedContent { hash: string; scan: ContentScan }

/** Why a holder keeps what it names (null: retired, so what it names may go). */
interface Hold { reason: string; groupId?: string; detail?: string }

const SEP = new Set([45, 46, 95]); // - . _
const alnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const TOKEN = /[A-Za-z0-9_.-]+/g;

/** Every substring of `token` that starts on a letter or digit and is bounded by the token's edges or a separator. */
function boundedPieces(token: string, visit: (piece: string) => void): void {
  const starts: number[] = [];
  const ends = new Set<number>([token.length]);
  if (alnum(token.charCodeAt(0))) starts.push(0);
  for (let i = 0; i < token.length; i += 1) {
    if (!SEP.has(token.charCodeAt(i))) continue;
    ends.add(i); ends.add(i + 1);
    if (i + 1 < token.length && alnum(token.charCodeAt(i + 1))) starts.push(i + 1);
  }
  const sortedEnds = [...ends].sort((a, b) => a - b);
  for (const start of starts) {
    for (const end of sortedEnds) {
      if (end <= start) continue;
      if (end - start > MAX_ID + 64) break;
      visit(token.slice(start, end));
    }
  }
}

/** The index keys `text` names (see the header: separator-bounded tokens only). */
export function keysIn(text: string, index: { has(key: string): boolean }, out: Set<string>): void {
  for (const match of text.matchAll(TOKEN)) boundedPieces(match[0], (piece) => { if (index.has(piece)) out.add(piece); });
}

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("latin1");
  return null;
}

function parseBody(text: unknown): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(String(text)) as unknown;
    return typeof parsed === "object" && parsed !== null ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

/** The store's artifacts, runs, groups and flows, and the key index built from them. */
export interface Universe {
  artifacts: Map<string, { hash: string }>;
  runs: Map<string, RunRow>;
  groups: Map<string, GroupRow>;
  flowGroup: Map<string, string>;
  /**
   * index key -> the artifact ids it names: the id, the row hash, a 64-hex piece of the id, and a run or group id the id
   * embeds (a reader builds `acceptance-<runId>` from the run id; that run's own row names its id, so it holds them).
   */
  index: Map<string, string[]>;
}

function tableNames(db: DatabaseSync): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: unknown }>).map((row) => String(row.name));
}

export function readUniverse(db: DatabaseSync): Universe {
  const tables = new Set(tableNames(db));
  const artifacts = new Map<string, { hash: string }>();
  for (const row of db.prepare("SELECT id, hash FROM artifacts").all() as Array<{ id: unknown; hash: unknown }>) artifacts.set(String(row.id), { hash: String(row.hash) });
  const runs = new Map<string, RunRow>();
  for (const row of db.prepare("SELECT id, group_id, active, body FROM runs").all() as Array<{ id: unknown; group_id: unknown; active: unknown; body: unknown }>) {
    runs.set(String(row.id), { groupId: String(row.group_id), active: Number(row.active) === 1, body: parseBody(row.body) ?? {} });
  }
  const groups = new Map<string, GroupRow>();
  for (const row of db.prepare("SELECT id, body FROM groups").all() as Array<{ id: unknown; body: unknown }>) {
    // A body that does not parse keeps the group live: its mark cannot be read (groupRetirement's `invalid`).
    const body = parseBody(row.body);
    groups.set(String(row.id), { body: body ?? { archived: "unreadable" } });
  }
  const flowGroup = new Map<string, string>();
  if (tables.has("flow_runs")) for (const row of db.prepare("SELECT id, group_id FROM flow_runs").all() as Array<{ id: unknown; group_id: unknown }>) flowGroup.set(String(row.id), String(row.group_id));

  const index = new Map<string, string[]>();
  const add = (key: string, id: string) => {
    const list = index.get(key);
    if (list === undefined) index.set(key, [id]);
    else if (!list.includes(id)) list.push(id);
  };
  for (const [id, { hash }] of artifacts) {
    add(id, id);
    if (hash.length > 0) add(hash, id);
    boundedPieces(id, (piece) => {
      if (piece === id) return;
      if (HEX64.test(piece)) add(piece, id);
      if (runs.has(piece) || groups.has(piece)) add(piece, id);
    });
  }
  return { artifacts, runs, groups, flowGroup, index };
}

/** Reads one artifact's contents and resolves what they name. Never follows a symbolic link. */
export function scanContentSync(stateDir: string, id: string, index: { has(key: string): boolean }): ContentScan {
  if (!idSchema.safeParse(id).success) return { unreadable: "id-invalid" };
  const dir = join(stateDir, "artifacts", id);
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) return { unreadable: stat.isSymbolicLink() ? "directory-symlink" : "not-a-directory" };
    const data = lstatSync(join(dir, "data"));
    if (!data.isFile()) return { unreadable: data.isSymbolicLink() ? "data-symlink" : "data-not-regular" };
    const fd = openSync(join(dir, "data"), constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try { if (!fstatSync(fd).isFile()) return { unreadable: "data-not-regular" }; bytes = readFileSync(fd); }
    finally { closeSync(fd); }
    const keys = new Set<string>();
    keysIn(bytes.toString("latin1"), index, keys);
    return { keys: [...keys] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
    return { unreadable: (error as NodeJS.ErrnoException).code ?? (error as Error).message };
  }
}

/** The same read without blocking: the panel scans every artifact this way before its synchronous re-plan. */
export async function scanContent(stateDir: string, id: string, index: { has(key: string): boolean }): Promise<ContentScan> {
  if (!idSchema.safeParse(id).success) return { unreadable: "id-invalid" };
  const dir = join(stateDir, "artifacts", id);
  try {
    const stat = await lstat(dir);
    if (!stat.isDirectory()) return { unreadable: stat.isSymbolicLink() ? "directory-symlink" : "not-a-directory" };
    const data = await lstat(join(dir, "data"));
    if (!data.isFile()) return { unreadable: data.isSymbolicLink() ? "data-symlink" : "data-not-regular" };
    const handle = await open(join(dir, "data"), constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try { if (!(await handle.stat()).isFile()) return { unreadable: "data-not-regular" }; bytes = await handle.readFile(); }
    finally { await handle.close(); }
    const keys = new Set<string>();
    keysIn(bytes.toString("latin1"), index, keys);
    return { keys: [...keys] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
    return { unreadable: (error as NodeJS.ErrnoException).code ?? (error as Error).message };
  }
}

export interface ArtifactPlanInput extends ArtifactReclaimOptions {
  db: DatabaseSync;
  stateDir: string;
  /** Ids this panel process has published since it started: always live (published-since-panel-start). */
  pinned?: ReadonlySet<string>;
  /** Contents already read (immutable per id+hash); what is missing here is read synchronously. */
  contents?: ReadonlyMap<string, CachedContent>;
  /** A run's directory mtime, for a run with no `endedAt` (gc's own fallback). */
  runTouched?: ReadonlyMap<string, number>;
  /**
   * #670 review S1: filled with, per artifact, the groups whose own rows name it (a row's owner run, group or flow resolved
   * to its group). Orphan GC holds a group that names an artifact the plan keeps for a reason of its own.
   */
  namedBy?: Map<string, Set<string>>;
  /** Optional reference evidence for the orphan batch selector, captured by this same holder walk. */
  orphanFacts?: OrphanArtifactFacts;
}

export interface OrphanArtifactFacts {
  groupKeys: ReadonlyMap<string, string>;
  roots: Map<string, { owners: Set<string>; receipts: Set<string> }>;
  contents: Map<string, ContentScan>;
  index: Map<string, string[]>;
}

export interface ArtifactPlan {
  planned: ArtifactItem[];
  skipped: ArtifactSkip[];
  hashes: Map<string, string>;
  scan: ArtifactReclaimResult["scan"];
}

function dataBytes(stateDir: string, id: string): { bytes: number; missing: boolean; unsafe: string | null } {
  if (!idSchema.safeParse(id).success) return { bytes: 0, missing: false, unsafe: "id-invalid" };
  const dir = join(stateDir, "artifacts", id);
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) return { bytes: 0, missing: false, unsafe: stat.isSymbolicLink() ? "directory-symlink" : "not-a-directory" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { bytes: 0, missing: true, unsafe: null };
    return { bytes: 0, missing: false, unsafe: (error as NodeJS.ErrnoException).code ?? "unreadable" };
  }
  try {
    const data = lstatSync(join(dir, "data"));
    if (!data.isFile()) return { bytes: 0, missing: false, unsafe: data.isSymbolicLink() ? "data-symlink" : "data-not-regular" };
    return { bytes: data.size, missing: false, unsafe: null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { bytes: 0, missing: true, unsafe: null };
    return { bytes: 0, missing: false, unsafe: (error as NodeJS.ErrnoException).code ?? "unreadable" };
  }
}

type DataBytes = ReturnType<typeof dataBytes>;
/** The per-row test behind rowWithoutBytes, on a `dataBytes` result already taken (the planner needs the size anyway). */
const bytesGone = (size: DataBytes, id: string, pinned: ReadonlySet<string> | undefined): boolean =>
  size.missing && size.unsafe === null && !(pinned?.has(id) ?? false);

/**
 * Tester #724 (spec 2026-12-19-artifact-row-repair-design.md D1, R2.3): the one test for "this row's bytes are gone and
 * nothing will bring them back under it" -- `artifacts/<id>` or its `data` is absent (not a link, not an unreadable
 * entry), and no writer of this process has begun to publish the id (a pinned id may be a #469 restore waiting for
 * admission). The gc planner's dataMissing branch and the panel's daily repair both use it, so they agree by construction.
 */
export function rowWithoutBytes(stateDir: string, id: string, pinned: ReadonlySet<string> | undefined): boolean {
  return bytesGone(dataBytes(stateDir, id), id, pinned);
}

/**
 * The plan, synchronously, from the store as it is now. Pure reads: the CLI's dry run calls it on a read-only connection,
 * the panel inside its admission gate right before it deletes.
 */
function planArtifactReclaim(input: ArtifactPlanInput, finishRead?: () => void): ArtifactPlan {
  const now = input.now ?? Date.now();
  const cutoff = now - (input.olderThanDays ?? 30) * DAY_MS;
  const keepLast = Math.max(0, input.keepLast ?? 0);
  const { db, stateDir } = input;
  // The orphan path never reports holder counts. With no artifact rows there are no roots or effects to inventory.
  if (input.groupIds !== undefined && db.prepare("SELECT 1 FROM artifacts LIMIT 1").get() === undefined) {
    finishRead?.();
    return { planned: [], skipped: [], hashes: new Map(), scan: { artifacts: 0, holderRows: 0, contentsRead: 0, unclassified: [], incomplete: null } };
  }
  const u = readUniverse(db);

  // --- who is retired -------------------------------------------------------------------------------------------
  const groupHold = new Map<string, Hold | null>();
  const markAt = (groupId: string): number | null => {
    try { return archivedMarkOf(u.groups.get(groupId)?.body)?.at ?? null; } catch { return null; }
  };
  const runBasic = new Map<string, Hold | null>();
  const touched = new Map<string, number>();
  for (const [runId, row] of u.runs) {
    const group = u.groups.get(row.groupId);
    const skip = basicSkip(row, group);
    if (skip !== undefined) { runBasic.set(runId, { reason: skip.reason, groupId: row.groupId, ...(skip.detail === undefined ? {} : { detail: skip.detail }) }); continue; }
    const endedAt = typeof row.body.endedAt === "number" && Number.isFinite(row.body.endedAt) ? row.body.endedAt : null;
    const at = endedAt ?? input.runTouched?.get(runId) ?? null;
    if (at === null) { runBasic.set(runId, { reason: "run-age-unknown", groupId: row.groupId }); continue; }
    touched.set(runId, at);
    runBasic.set(runId, null);
  }
  // Tester #468 (human ruling 2026-12-01: age from when the group finished, not from the archive action): a group's end is
  // the latest end of any of its runs; a group with no run whose end is known falls back to its archive mark.
  const groupEnded = new Map<string, number>();
  for (const [runId, row] of u.runs) {
    const endedAt = typeof row.body.endedAt === "number" && Number.isFinite(row.body.endedAt) ? row.body.endedAt : input.runTouched?.get(runId);
    if (endedAt !== undefined) groupEnded.set(row.groupId, Math.max(groupEnded.get(row.groupId) ?? endedAt, endedAt));
  }
  const groupAge = (groupId: string): Hold["reason"] | null => {
    const ended = groupEnded.get(groupId);
    if (ended !== undefined) return ended >= cutoff ? "group-ended-recently" : null;
    const at = markAt(groupId);
    return at === null || at >= cutoff ? "group-archived-recently" : null;
  };
  const kept = new Set([...touched.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, keepLast).map(([runId]) => runId));
  const runHold = new Map<string, Hold | null>();
  for (const [runId, row] of u.runs) {
    const basic = runBasic.get(runId)!;
    if (basic !== null) { runHold.set(runId, basic); continue; }
    if (kept.has(runId)) { runHold.set(runId, { reason: "keep-last", groupId: row.groupId }); continue; }
    if (touched.get(runId)! >= cutoff) { runHold.set(runId, { reason: "too-recent", groupId: row.groupId }); continue; }
    const young = groupAge(row.groupId);
    if (young !== null) { runHold.set(runId, { reason: young, groupId: row.groupId }); continue; }
    runHold.set(runId, null);
  }
  const runsOfGroup = new Map<string, string[]>();
  for (const [runId, row] of u.runs) runsOfGroup.set(row.groupId, [...(runsOfGroup.get(row.groupId) ?? []), runId]);
  for (const [groupId, row] of u.groups) {
    let terminal: "yes" | "no" | "invalid";
    try { terminal = archivedMarkOf(row.body) === null ? "no" : "yes"; } catch { terminal = "invalid"; }
    if (terminal === "no") { groupHold.set(groupId, { reason: "group-not-archived", groupId }); continue; }
    if (terminal === "invalid") { groupHold.set(groupId, { reason: "group-archived-invalid", groupId }); continue; }
    const young = groupAge(groupId);
    if (young !== null) { groupHold.set(groupId, { reason: young, groupId }); continue; }
    const held = (runsOfGroup.get(groupId) ?? []).map((runId) => runHold.get(runId)).find((hold) => hold !== null && hold !== undefined);
    groupHold.set(groupId, held === undefined ? null : { ...held, groupId });
  }
  const scoped = (hold: Hold | null, groupId: string | undefined): Hold | null => {
    if (hold !== null) return hold;
    if (input.groupIds !== undefined) return groupId !== undefined && input.groupIds.has(groupId) ? null : { reason: "outside-group", ...(groupId === undefined ? {} : { groupId }) };
    if (input.groupId === undefined || groupId === input.groupId) return hold;
    return { reason: "outside-group", ...(groupId === undefined ? {} : { groupId }) };
  };
  const ofRun = (runId: string): Hold | null => {
    const row = u.runs.get(runId);
    if (row === undefined) return { reason: "holder-run-unknown", detail: runId };
    return scoped(runHold.get(runId)!, row.groupId);
  };
  const ofGroup = (groupId: string): Hold | null => {
    if (!u.groups.has(groupId)) return { reason: "holder-group-unknown", detail: groupId };
    return scoped(groupHold.get(groupId)!, groupId);
  };
  const ownerGroup = (owner: Owner, value: string): string | undefined => owner.kind === "group" ? value : owner.kind === "run" ? u.runs.get(value)?.groupId : u.flowGroup.get(value);
  const ofOwner = (owner: Owner, value: string): Hold | null => {
    if (owner.kind === "run") return ofRun(value);
    if (owner.kind === "group") return ofGroup(value);
    const groupId = u.flowGroup.get(value);
    return groupId === undefined ? { reason: "holder-flow-unknown", detail: value } : ofGroup(groupId);
  };

  // --- roots: every holder row ------------------------------------------------------------------------------------
  const live = new Map<string, Hold>();
  const retired = new Set<string>();
  const queue: string[] = [];
  const hold = (key: string, by: Hold | null) => {
    for (const id of u.index.get(key) ?? []) {
      if (by === null) { retired.add(id); continue; }
      if (!live.has(id)) { live.set(id, by); queue.push(id); }
    }
  };
  for (const id of input.pinned ?? []) if (u.artifacts.has(id) && !live.has(id)) { live.set(id, { reason: "published-since-panel-start" }); queue.push(id); }

  // Only the complete, known membership projection is derived. Refused inventories remain ordinary unknown holders.
  let derived: readonly string[] = [];
  try { derived = inspectGroupMembership(db); }
  catch (error) { if (!(error instanceof GroupMembershipExitRefusal)) throw error; }
  // #646e: the terminal-count rows are derived too (their own inspection; a refused set stays an unknown holder).
  derived = [...derived, ...terminalCountNames(db)];
  const unclassified: string[] = [];
  let holderRows = 0;
  for (const table of tableNames(db)) {
    if (derived.includes(table)) continue;
    const spec = ARTIFACT_HOLDER_TABLES[table];
    if (spec?.kind === "artifact-index") continue;
    if (spec === undefined) unclassified.push(table);
    let checkedColumns = false;
    for (const raw of referenceRowsOf(db, table)) {
      // #670 spec R2.4 / R3.8: orphan GC's own bookkeeping names groups it reclaims; it holds nothing.
      if (table === "meta" && String(raw.key).startsWith(ORPHAN_RECLAIM_META_PREFIX)) continue;
      holderRows += 1;
      if (!checkedColumns && spec !== undefined) {
        checkedColumns = true;
        for (const column of Object.keys(raw)) if (!spec.columns.includes(column)) unclassified.push(`${table}.${column}`);
      }
      let by: Hold | null;
      const receipt = spec?.kind === "outbox" ? outboxOwner(raw, u) : undefined;
      if (spec === undefined || spec.kind === "global") by = { reason: `held-by:${table}` };
      else if (spec.kind === "outbox") by = outboxHold(raw, receipt, ofRun, ofGroup);
      else if (table === "commands") {
        // A scoped orphan pass cannot start reclamation from a receipt with no live group owner.
        const owner = String(raw.group_id ?? "");
        if (input.groupIds !== undefined && owner !== "" && (owner.startsWith("@") || !u.groups.has(owner))) continue;
        by = commandHold(raw, u, ofGroup);
      }
      else by = ownedHold(spec, raw, ofOwner, table);
      const keys = new Set<string>();
      for (const [column, value] of Object.entries(raw)) {
        const text = textOf(scanTextOf(table, column, value));
        if (text !== null) keysIn(text, u.index, keys);
      }
      for (const key of keys) hold(key, by);
      if (by === null && input.orphanFacts !== undefined && keys.size > 0) {
        const facts = input.orphanFacts;
        const receiptGroup = receipt === undefined ? undefined : ownerGroup(receipt.owner, receipt.value);
        const owners = receipt === undefined && spec?.kind === "owned"
          ? ownedBy(spec, raw).map(owner => ownerGroup(owner, String(raw[owner.column]))) : [receiptGroup];
        for (const key of keys) for (const id of u.index.get(key) ?? []) {
          const root = facts.roots.get(id) ?? { owners: new Set<string>(), receipts: new Set<string>() };
          for (const groupId of owners) if (groupId !== undefined) root.owners.add(groupId);
          if (receiptGroup !== undefined) root.receipts.add(receiptGroup);
          facts.roots.set(id, root);
        }
      }
      if (input.namedBy !== undefined && spec?.kind === "owned" && keys.size > 0) {
        const owners = new Set<string>();
        for (const owner of spec.owners) {
          const value = raw[owner.column];
          if (typeof value !== "string" || value === "") continue;
          const groupId = owner.kind === "group" ? value : owner.kind === "run" ? u.runs.get(value)?.groupId : u.flowGroup.get(value);
          if (groupId !== undefined) owners.add(groupId);
        }
        for (const key of keys) for (const id of u.index.get(key) ?? []) {
          const set = input.namedBy.get(id) ?? new Set<string>();
          for (const groupId of owners) set.add(groupId);
          input.namedBy.set(id, set);
        }
      }
    }
  }

  // The remaining work uses the captured graph and the filesystem only. Do not hold a SQLite
  // shared read lock while reading artifact bytes on the standalone preview path.
  finishRead?.();

  // --- transitive, through contents --------------------------------------------------------------------------------
  let contentsRead = 0;
  const facts = input.orphanFacts;
  const contentIndex = facts === undefined ? u.index : { has: (key: string) => u.index.has(key) || facts.groupKeys.has(key) };
  if (facts !== undefined) for (const [key, ids] of u.index) facts.index.set(key, ids);
  const contentOf = (id: string): ContentScan => {
    // The standalone cache does not index group keys. An orphan observation needs both sets from the same read.
    const cached = facts === undefined ? input.contents?.get(id) : undefined;
    if (cached !== undefined && cached.hash === u.artifacts.get(id)?.hash && "keys" in cached.scan && !(input.pinned?.has(id) ?? false)) return cached.scan;
    contentsRead += 1;
    const content = scanContentSync(stateDir, id, contentIndex);
    facts?.contents.set(id, content);
    return content;
  };
  let incomplete: string | null = null;
  for (let next = 0; next < queue.length; next += 1) {
    const id = queue[next]!;
    const by = live.get(id)!;
    const content = contentOf(id);
    if ("unreadable" in content) { incomplete ??= `${id} (${content.unreadable})`; continue; }
    if ("missing" in content) continue; // the bytes are gone: no reader can reach through them
    for (const key of content.keys) {
      for (const child of u.index.get(key) ?? []) {
        if (!live.has(child)) { live.set(child, { reason: by.reason, ...(by.groupId === undefined ? {} : { groupId: by.groupId }), detail: `named by ${id}` }); queue.push(child); }
      }
    }
  }
  const retiredQueue = [...retired].filter((id) => !live.has(id));
  const reached = new Set(retiredQueue);
  for (let next = 0; next < retiredQueue.length; next += 1) {
    const id = retiredQueue[next]!;
    const content = contentOf(id);
    if (!("keys" in content)) continue; // its children stay unreached: kept as unreferenced, never deleted on a guess
    for (const key of content.keys) for (const child of u.index.get(key) ?? []) {
      if (live.has(child) || reached.has(child)) continue;
      reached.add(child); retiredQueue.push(child);
    }
  }

  // --- classify every row ------------------------------------------------------------------------------------------
  const planned: ArtifactItem[] = [];
  const skipped: ArtifactSkip[] = [];
  const hashes = new Map<string, string>();
  for (const [id, { hash }] of [...u.artifacts].sort((a, b) => a[0].localeCompare(b[0]))) {
    const size = dataBytes(stateDir, id);
    // Tester #724: a row whose bytes are already gone protects nothing, whoever names it; every view resolves an absent row
    // as missing evidence, as it does absent bytes (archive.ts evidenceRowState, #723), so the row goes in the plan and
    // doctor's warning about it has an exit. A pinned id is not gone (R2.3): it falls through to `live` below.
    if (input.groupIds === undefined && bytesGone(size, id, input.pinned)) { planned.push({ artifactId: id, bytes: 0, dataMissing: true }); hashes.set(id, hash); continue; }
    const by = live.get(id);
    if (by !== undefined) { skipped.push({ artifactId: id, bytes: size.bytes, ...by }); continue; }
    if (!reached.has(id)) { skipped.push({ artifactId: id, bytes: size.bytes, reason: "unreferenced" }); continue; }
    if (incomplete !== null) { skipped.push({ artifactId: id, bytes: size.bytes, reason: "reference-scan-incomplete", detail: incomplete }); continue; }
    if (size.unsafe !== null) { skipped.push({ artifactId: id, bytes: size.bytes, reason: "artifact-path-unsafe", detail: size.unsafe }); continue; }
    planned.push({ artifactId: id, bytes: size.bytes, ...(size.missing ? { dataMissing: true as const } : {}) });
    hashes.set(id, hash);
  }
  return { planned, skipped, hashes, scan: { artifacts: u.artifacts.size, holderRows, contentsRead, unclassified, incomplete } };
}

/**
 * Tester #724: a command row is a receipt. One under a scope key (`@global`, `@spend`, `@repository:<id>`,
 * `@operator:<id>`) or under a group orphan GC already removed (#670 keeps commands) has no group to wait for, so it holds
 * nothing; a group's own receipt waits for its group as before.
 */
function commandHold(row: Record<string, unknown>, u: Universe, ofGroup: (groupId: string) => Hold | null): Hold | null {
  const groupId = typeof row.group_id === "string" ? row.group_id : "";
  if (groupId === "") return { reason: "held-by:commands" };
  if (groupId.startsWith("@") || !u.groups.has(groupId)) return null;
  return ofGroup(groupId);
}

function ownedBy(spec: Extract<HolderTable, { kind: "owned" }>, row: Record<string, unknown>): Owner[] {
  const present = spec.owners.filter(owner => typeof row[owner.column] === "string" && row[owner.column] !== "");
  return spec.all ? present : present.slice(0, 1);
}

function ownedHold(spec: Extract<HolderTable, { kind: "owned" }>, row: Record<string, unknown>, ofOwner: (owner: Owner, value: string) => Hold | null, table: string): Hold | null {
  const owners = ownedBy(spec, row);
  if (owners.length === 0) return { reason: `held-by:${table}` };
  for (const owner of owners) {
    const by = ofOwner(owner, String(row[owner.column]));
    if (by !== null) return by;
  }
  return null;
}

/**
 * An outbox row of a QUEUE kind holds until delivered; one of a RECORD kind has no consumer, so its `delivered` says
 * nothing (outboxKinds.ts) and it goes straight to its owner. Then the owner is the run or group its body names, else the
 * run or group its `kind:<id>:…` key names (a report row's body is only `{source}`), else nobody -- held for good. Tester
 * #505: reading `delivered` for a RECORD kind held 92 artifacts on this machine for good. A kind in neither list is
 * itself a defect (classify it in outboxKinds.ts), but tester #509 showed that refusing the whole plan let one such
 * row block every reclaim: it now holds only what its own row names, reported as `outbox-kind-unclassified`.
 */
function outboxHold(row: Record<string, unknown>, root: ReturnType<typeof outboxOwner>, ofRun: (runId: string) => Hold | null, ofGroup: (groupId: string) => Hold | null): Hold | null {
  const kind = String(row.kind);
  if (OUTBOX_QUEUE_KINDS.includes(kind)) {
    if (Number(row.delivered) !== 1) return { reason: "outbox-undelivered" };
  } else if (!OUTBOX_RECORD_KINDS.includes(kind)) {
    return { reason: "outbox-kind-unclassified", detail: kind };
  }
  if (root === undefined) return { reason: "held-by:outbox" };
  return root.owner.kind === "run" ? ofRun(root.value) : ofGroup(root.value);
}

function outboxOwner(row: Record<string, unknown>, u: Universe): { owner: Owner; value: string } | undefined {
  const body = parseBody(row.body);
  if (typeof body?.runId === "string") return { owner: run("runId"), value: body.runId };
  if (typeof body?.groupId === "string") return { owner: group("groupId"), value: body.groupId };
  for (const value of String(row.id).split(":")) {
    if (u.runs.has(value)) return { owner: run("id"), value };
    if (u.groups.has(value)) return { owner: group("id"), value };
  }
  return undefined;
}

export function summarizeArtifactSkips(skipped: readonly ArtifactSkip[]): ArtifactSkipReason[] {
  const reasons = new Map<string, { count: number; groups: Set<string>; bytes: number }>();
  for (const skip of skipped) {
    const entry = reasons.get(skip.reason) ?? { count: 0, groups: new Set<string>(), bytes: 0 };
    entry.count += 1;
    entry.bytes += skip.bytes;
    if (skip.groupId !== undefined && skip.groupId !== "") entry.groups.add(skip.groupId);
    reasons.set(skip.reason, entry);
  }
  return [...reasons.entries()]
    .map(([reason, entry]) => ({ reason, count: entry.count, groups: entry.groups.size, bytes: entry.bytes }))
    .sort((a, b) => b.bytes - a.bytes || b.count - a.count || a.reason.localeCompare(b.reason));
}

function resultOf(plan: ArtifactPlan, dryRun: boolean, removed: ArtifactItem[], extraSkips: ArtifactSkip[] = []): ArtifactReclaimResult {
  const skipped = [...plan.skipped, ...extraSkips];
  const bytes = (dryRun ? plan.planned : removed).reduce((sum, item) => sum + item.bytes, 0);
  return { dryRun, planned: plan.planned, removed, skipped, skippedByReason: summarizeArtifactSkips(skipped), bytes, heldBytes: skipped.reduce((sum, skip) => sum + skip.bytes, 0), scan: plan.scan };
}

/** The CLI's dry run: a plan, nothing removed. */
export function dryRunArtifactReclaim(input: ArtifactPlanInput): ArtifactReclaimResult {
  return resultOf(planArtifactReclaim(input), true, []);
}

/**
 * The CLI's dry run on the store at `stateDir`, opened read-only with gc's busy timeout (the panel may be writing). Reads
 * only: nothing under `artifacts/` and no row is touched.
 */
export async function dryRunArtifactsAt(stateDirPath: string, options: ArtifactReclaimOptions): Promise<ArtifactReclaimResult> {
  let stateDir: string;
  try { stateDir = realpathSync(stateDirPath); }
  catch (error) { throw new GcRefusal("control-state-dir-missing", `${stateDirPath}: ${(error as Error).message}`); }
  const dbPath = join(stateDir, "control.sqlite");
  if (!existsSync(dbPath)) throw new GcRefusal("control-store-missing", `no control store at ${dbPath}; is the panel installed?`);
  const runTouched = new Map<string, number>();
  for (const root of [`${stateDir}.runs`, `${stateDir}.workspaces`]) for (const dir of await runDirectories(root)) runTouched.set(dir.name, Math.max(runTouched.get(dir.name) ?? 0, dir.mtimeMs));
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let db: DatabaseSync;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (error) { throw new GcRefusal("control-store-unreadable", `${dbPath}: ${(error as Error).message}`); }
  try {
    // Hold a single catalog view from manifest verification through the holder scan.
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    return resultOf(planArtifactReclaim({ ...options, db, stateDir, runTouched }, () => db.exec("COMMIT")), true, []);
  } catch (error) {
    if (error instanceof GcRefusal) throw error;
    throw new GcRefusal("control-store-unreadable", `${dbPath}: ${(error as Error).message}`);
  } finally { db.close(); }
}

/**
 * Tester #724 (spec 2026-12-19-artifact-row-repair-design.md R2.1): the one remover. Per item, `artifacts/<id>` goes first --
 * recursively for gc apply (the plan decided the bytes go), with a bare `rmdir` for the daily repair (only an empty
 * directory; an absent one is fine) -- and only the items whose directory is then absent have their row deleted, by id AND
 * hash, in one transaction (`transact`; a caller already inside its own write passes `(fn) => fn()`). A directory that does
 * not go is a skip and keeps its row, so a row never outlives a directory it could still describe.
 */
export function removeArtifacts(store: Pick<ControlStore, "db" | "stateDir" | "transaction">, items: ReadonlyArray<ArtifactItem & { hash: string }>,
  options: { recursive: boolean; stopOnFailure?: boolean; transact?: <T>(fn: () => T) => T }): { removed: ArtifactItem[]; failed: ArtifactSkip[] } {
  const root = join(store.stateDir, "artifacts");
  const removed: Array<ArtifactItem & { hash: string }> = [];
  const failed: ArtifactSkip[] = [];
  for (const item of items) {
    const dir = join(root, item.artifactId);
    if (dirname(dir) !== root) {
      failed.push({ artifactId: item.artifactId, bytes: item.bytes, reason: "artifact-path-unsafe", detail: "not a direct child of artifacts/" });
      if (options.stopOnFailure) break;
      continue;
    }
    try {
      if (options.recursive) rmSync(dir, { recursive: true, force: true });
      else {
        try { rmdirSync(dir); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      removed.push(item);
    } catch (error) {
      failed.push({ artifactId: item.artifactId, bytes: item.bytes, reason: "remove-failed", detail: (error as NodeJS.ErrnoException).code ?? (error as Error).message });
      if (options.stopOnFailure) break;
    }
  }
  if (removed.length > 0) {
    (options.transact ?? ((fn) => store.transaction(fn)))(() => {
      const statement = store.db.prepare("DELETE FROM artifacts WHERE id=? AND hash=?");
      for (const item of removed) statement.run(item.artifactId, item.hash);
    });
  }
  return { removed: removed.map(({ hash: _hash, ...item }) => item), failed };
}

/**
 * The panel's half, called inside its admission gate: re-plan from the store as it is now (synchronously, so no write of
 * this process interleaves), then remove each planned directory and, after them, its row (removeArtifacts).
 */
export function applyArtifactReclaim(store: ControlStore, input: Omit<ArtifactPlanInput, "db" | "stateDir">, authorize?: (plan: ArtifactPlan) => boolean,
  ordered?: (items: ArtifactItem[]) => ArtifactItem[]): ArtifactReclaimResult {
  const plan = planArtifactReclaim({ ...input, db: store.db, stateDir: store.stateDir });
  if (authorize !== undefined && !authorize(plan)) {
    return resultOf(plan, false, [], plan.planned.map(({ artifactId, bytes }) => ({ artifactId, bytes, reason: "changed-since-plan" })));
  }
  const items = ordered?.(plan.planned) ?? plan.planned;
  const { removed, failed } = removeArtifacts(store, items.map((item) => ({ ...item, hash: plan.hashes.get(item.artifactId)! })), { recursive: true, stopOnFailure: ordered !== undefined });
  return resultOf(plan, false, removed, failed);
}

/** Tester #724 (spec 2026-12-19-artifact-row-repair-design.md D2, R2.7): the daily repair's last run, a `meta` row. */
export const ARTIFACT_ROW_REPAIR_META_KEY = "artifactRowRepair";
export const ARTIFACT_ROW_REPAIR_EVERY_MS = DAY_MS;
/** Counts and a code only: `meta` is a global holder, so an artifact id written here would hold that artifact for good. */
export interface ArtifactRowRepair { at: number; removed: number; skipped: number; failure?: string }
const REPAIR_CODE = /^[a-z0-9-]{1,60}$/;

export function readArtifactRowRepair(db: Pick<DatabaseSync, "prepare">): ArtifactRowRepair | null {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(ARTIFACT_ROW_REPAIR_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return null;
  try {
    const value = JSON.parse(String(row.value)) as ArtifactRowRepair;
    return typeof value?.at === "number" && typeof value.removed === "number" ? value : null;
  } catch { return null; }
}

function saveArtifactRowRepair(db: Pick<DatabaseSync, "prepare">, state: ArtifactRowRepair): void {
  const value: ArtifactRowRepair = { at: state.at, removed: state.removed, skipped: state.skipped,
    ...(state.failure === undefined ? {} : { failure: REPAIR_CODE.test(state.failure) ? state.failure : "error" }) };
  db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(ARTIFACT_ROW_REPAIR_META_KEY, JSON.stringify(value));
}

/**
 * Tester #724 (spec 2026-12-19-artifact-row-repair-design.md D2-D3, R2.1-R2.7): the panel removes, once a day and with no
 * setting, the `artifacts` rows whose bytes are gone. A correct writer never leaves one (bytes are renamed in before the
 * row; reclamation removes the directory before the row), so each is a crash between reclamation's two steps or bytes
 * removed outside Orca: a repair, not a retention decision.
 *  - at most once per ARTIFACT_ROW_REPAIR_EVERY_MS, by the `meta` row (a refused or failed run waits the day too);
 *  - refuses when `<stateDir>/artifacts` is not a directory (`artifacts-root-missing`), and when the store has rows and
 *    none has its bytes (`no-row-has-bytes`: a relocated volume or a store restored without its bytes, R2.2) -- a partial
 *    loss proceeds;
 *  - scans every row before the write (two lstat per row, R2.5); inside `transact` (the driver's admitted write) it
 *    re-checks each candidate with the same predicate and removes it through removeArtifacts, directory first with a bare
 *    rmdir, so a directory that still holds anything keeps its row;
 *  - never throws: a panel refusing writes (draining, closing) is "not this round"; anything else is recorded as a code and
 *    one stderr line.
 * Not on WebControlService.serializeGc (R2.6): this step and gc apply's delete are each one synchronous step, so neither
 * can interleave with the other; if either becomes async it must join the gc serial chain.
 */
export function artifactRowRepairStep(store: Pick<ControlStore, "db" | "stateDir" | "transaction">, now: number,
  transact: <T>(fn: () => T) => T = (fn) => store.transaction(fn), pinned: ReadonlySet<string> = new Set()): ArtifactRowRepair | null {
  try {
    const last = readArtifactRowRepair(store.db);
    if (last !== null && now - last.at < ARTIFACT_ROW_REPAIR_EVERY_MS) return null;
    const record = (state: ArtifactRowRepair): ArtifactRowRepair => {
      transact(() => saveArtifactRowRepair(store.db, state));
      if (state.failure !== undefined) process.stderr.write(`orca-driver: artifact row repair refused: ${state.failure}\n`);
      return state;
    };
    const rows = store.db.prepare("SELECT id, hash FROM artifacts").all() as Array<{ id: unknown; hash: unknown }>;
    if (rows.length === 0) return record({ at: now, removed: 0, skipped: 0 });
    let rootIsDirectory = false;
    try { const stat = lstatSync(join(store.stateDir, "artifacts")); rootIsDirectory = stat.isDirectory(); } catch { /* absent or unreadable */ }
    if (!rootIsDirectory) return record({ at: now, removed: 0, skipped: 0, failure: "artifacts-root-missing" });
    const candidates: Array<ArtifactItem & { hash: string }> = [];
    let present = 0;
    for (const row of rows) {
      const id = String(row.id);
      const size = dataBytes(store.stateDir, id);
      if (!size.missing) present += 1;
      if (bytesGone(size, id, pinned)) candidates.push({ artifactId: id, bytes: 0, dataMissing: true, hash: String(row.hash) });
    }
    if (present === 0) return record({ at: now, removed: 0, skipped: 0, failure: "no-row-has-bytes" });
    return transact(() => {
      const still = candidates.filter((item) => rowWithoutBytes(store.stateDir, item.artifactId, pinned));
      const { removed } = still.length === 0 ? { removed: [] } : removeArtifacts(store, still, { recursive: false, transact: (fn) => fn() });
      const state: ArtifactRowRepair = { at: now, removed: removed.length, skipped: candidates.length - removed.length };
      saveArtifactRowRepair(store.db, state);
      return state;
    });
  } catch (error) {
    const raw = (error as { code?: unknown } | null)?.code;
    if (raw === "panel-draining" || raw === "control-store-closed") return null;
    const code = typeof raw === "string" && REPAIR_CODE.test(raw) ? raw : "error";
    process.stderr.write(`orca-driver: artifact row repair failed: ${code} (${error instanceof Error ? error.message : String(error)})\n`);
    try { transact(() => saveArtifactRowRepair(store.db, { at: now, removed: 0, skipped: 0, failure: code })); }
    catch { /* the store itself refused; the stderr line above is all that is left */ }
    return { at: now, removed: 0, skipped: 0, failure: code };
  }
}

/** The panel's pre-read, off the event loop's critical path: every artifact's contents, keyed as the store is now. */
export async function prescanArtifactContents(store: ControlStore): Promise<Map<string, CachedContent>> {
  const u = readUniverse(store.db);
  const contents = new Map<string, CachedContent>();
  for (const [id, { hash }] of u.artifacts) contents.set(id, { hash, scan: await scanContent(store.stateDir, id, u.index) });
  return contents;
}
