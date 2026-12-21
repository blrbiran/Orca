import type { DatabaseSync } from "node:sqlite";
import { canonicalBytes } from "./canonicalJson.js";
import { mirrorWebAuthority, reopenProposalBodies, type Body } from "./proposalReopen.js";
import { overGrantBlockRuns } from "./overGrantBlock.js";
import { INSTALL_DEBUG_PARENT_INDEX_SQL } from "./systemDebugMark.js";
import { setCommitted, subtract } from "./budgetBalance.js";
import { ControlError } from "./errors.js";
import { amountSchema } from "./schema.js";

// 29 → 30 is a data-format fence. New claims may hold fewer group attempts than their raw grant; v29 cannot book or release them.
export const schemaVersion = "30";
export function supportsControlSchema(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value) && Number(value) <= Number(schemaVersion);
}
/**
 * Spec 2026-12-09 (#644 round eight) §1.2 D3 (controller decision, review finding 4): stop/context `handoff-request`
 * rows whose request settled before saveHandoffRequest marked them stay delivered=0. Run at every writable open, after
 * readPathIndexes; idempotent (0 rows after the first open); no schema step, so a revert needs no store restore.
 */
export const settledHandoffOutboxRepair = `UPDATE outbox SET delivered=1
 WHERE kind='handoff-request' AND delivered=0 AND json_valid(body)
   AND json_extract(body,'$.requestId') IN (SELECT id FROM handoff_requests
     WHERE state IN ('settled-recoverable','settled-restartable','settled-unrecoverable','settled-failed'))`;
/**
 * Spec 2026-12-18-orphan-gc-design.md R4 (#670): a usage event whose run is gone can never be applied to the ledger, and
 * Orca cannot create one (foreign keys are on at every open); the ones that exist came from outside writers. Run at every
 * writable open, after `settledHandoffOutboxRepair`; idempotent; no schema step, so a revert needs no store restore. The
 * form scans the covering primary-key index of usage_events and probes runs once per distinct run (R4.3).
 */
export const orphanUsageEventRepair = `DELETE FROM usage_events WHERE run_id IN
  (SELECT DISTINCT run_id FROM usage_events WHERE run_id NOT IN (SELECT id FROM runs))`;
export const legacySchema = `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE groups(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, graph_version INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE work_items(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, target_version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id)) STRICT;
CREATE TABLE commands(group_id TEXT NOT NULL, id TEXT NOT NULL, payload_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(group_id,id)) STRICT;
CREATE TABLE runs(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), work_item_id TEXT NOT NULL, generation INTEGER NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), body TEXT NOT NULL) STRICT;
CREATE UNIQUE INDEX one_active_work ON runs(group_id,work_item_id) WHERE active=1;
CREATE TABLE usage_events(run_id TEXT NOT NULL REFERENCES runs(id), seq INTEGER NOT NULL, payload_hash TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run_id,seq)) STRICT;
CREATE TABLE artifacts(id TEXT PRIMARY KEY, hash TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE checkpoints(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), hash TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE outbox(id TEXT PRIMARY KEY, kind TEXT NOT NULL, body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0) STRICT;
`;

export const schema1To2 = `ALTER TABLE groups ADD COLUMN projection_seq INTEGER NOT NULL DEFAULT 0 CHECK(projection_seq >= 0 AND projection_seq <= 9007199254740991);
ALTER TABLE commands ADD COLUMN ledger_version INTEGER;
ALTER TABLE commands ADD COLUMN scope_kind TEXT;
ALTER TABLE commands ADD COLUMN scope_id TEXT;
ALTER TABLE commands ADD COLUMN actor_id TEXT;
ALTER TABLE commands ADD COLUMN verb TEXT;
ALTER TABLE commands ADD COLUMN target_json TEXT;
ALTER TABLE commands ADD COLUMN expected_revision INTEGER;
ALTER TABLE commands ADD COLUMN raw_request_json TEXT;
ALTER TABLE commands ADD COLUMN raw_request_hash TEXT;
ALTER TABLE commands ADD COLUMN effective_payload_json TEXT;
ALTER TABLE commands ADD COLUMN effective_payload_hash TEXT;
ALTER TABLE commands ADD COLUMN authority_command_json TEXT;
ALTER TABLE commands ADD COLUMN authority_command_hash TEXT;
ALTER TABLE commands ADD COLUMN original_status INTEGER;
ALTER TABLE commands ADD COLUMN body_json TEXT;
ALTER TABLE commands ADD COLUMN response_bytes BLOB;
ALTER TABLE commands ADD COLUMN command_revision INTEGER;
ALTER TABLE commands ADD COLUMN projection_seq INTEGER;
CREATE INDEX commands_scope_lookup ON commands(scope_kind,scope_id,id);
CREATE TABLE projection_state(singleton INTEGER PRIMARY KEY CHECK(singleton=1), change_seq INTEGER NOT NULL CHECK(change_seq >= 0 AND change_seq <= 9007199254740991), oldest_retained_seq INTEGER NOT NULL CHECK(oldest_retained_seq >= 0 AND oldest_retained_seq <= 9007199254740991)) STRICT;
CREATE TABLE projection_journal(change_seq INTEGER NOT NULL CHECK(change_seq > 0 AND change_seq <= 9007199254740991), group_id TEXT NOT NULL REFERENCES groups(id), projection_seq INTEGER NOT NULL CHECK(projection_seq > 0 AND projection_seq <= 9007199254740991), PRIMARY KEY(change_seq,group_id)) STRICT;
CREATE INDEX projection_journal_group ON projection_journal(group_id,change_seq);
CREATE TABLE budget_proposals(group_id TEXT PRIMARY KEY REFERENCES groups(id), proposal_version INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE estimates(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, estimate_version INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id), UNIQUE(group_id,estimate_version)) STRICT;
CREATE TABLE execution_snapshots(hash TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), body TEXT NOT NULL) STRICT;
CREATE TABLE stop_intents(group_id TEXT PRIMARY KEY REFERENCES groups(id), mode TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE recovery_blockers(id TEXT PRIMARY KEY, group_id TEXT, run_id TEXT, scope TEXT NOT NULL, code TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE scheduler_wakes(id TEXT PRIMARY KEY, group_id TEXT, kind TEXT NOT NULL, body TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0 CHECK(delivered IN (0,1))) STRICT;
CREATE TABLE handoff_requests(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), run_id TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE TABLE handoff_request_joins(request_id TEXT NOT NULL REFERENCES handoff_requests(id), joined_request_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(request_id,joined_request_id)) STRICT;
UPDATE groups SET projection_seq=1;
INSERT INTO projection_state(singleton,change_seq,oldest_retained_seq)
  SELECT 1, CASE WHEN EXISTS(SELECT 1 FROM groups) THEN 1 ELSE 0 END, CASE WHEN EXISTS(SELECT 1 FROM groups) THEN 1 ELSE 0 END;
INSERT INTO projection_journal(change_seq,group_id,projection_seq) SELECT 1,id,1 FROM groups;
`;

// One canonical record per evidence kind per (runId,generation,phase,providerAttemptOrdinal):
// a byte-identical repeat is idempotent, a divergent second record is contradictory evidence.
export const schema2To3 = `CREATE TABLE attempt_evidence(run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('estimate','work','handoff')), provider_attempt_ordinal INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('proof-accepted','provider-start','no-start','adapter-terminal-observation','adapter-stop-proof')), body TEXT NOT NULL, PRIMARY KEY(run_id,generation,phase,provider_attempt_ordinal,kind)) STRICT;
CREATE TABLE context_observations(run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL, sequence INTEGER NOT NULL CHECK(sequence > 0), body TEXT NOT NULL, PRIMARY KEY(run_id,generation,sequence)) STRICT;
CREATE TABLE context_latches(run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL, reason TEXT NOT NULL CHECK(reason IN ('context-threshold-crossed','context-observation-gap')), request_id TEXT, PRIMARY KEY(run_id,generation)) STRICT;
`;

// Execution driver spec §3.2: the per-repository workspace mode. No row means "worktree".
export const schema3To4 = `CREATE TABLE repository_settings(repo_id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;
`;

// Agent selection spec §6.2 layer 1: one preference document per operator, under its own revision.
export const schema4To5 = `CREATE TABLE agent_preferences(operator_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0 AND revision <= 9007199254740991), doc_json TEXT NOT NULL) STRICT;
`;

// N1 spec §4.2: a requirement's rounds and split drafts, each keyed by group_id like `estimates`. The state column mirrors
// the body's state (requirementRecords.ts checks both on every read). IF NOT EXISTS: the version-3/4 migration criteria of
// agentPreferences/workspaceSettings downgrade a current store by dropping only their own table, so the 5-to-6 step meets tables already there.
export const schema5To6 = `CREATE TABLE IF NOT EXISTS requirement_rounds(group_id TEXT NOT NULL REFERENCES groups(id), round_no INTEGER NOT NULL CHECK(round_no > 0 AND round_no <= 9007199254740991), state TEXT NOT NULL CHECK(state IN ('drafting','awaiting-answers','answered','interrupted','failed')), body TEXT NOT NULL, PRIMARY KEY(group_id,round_no)) STRICT;
CREATE TABLE IF NOT EXISTS requirement_drafts(group_id TEXT NOT NULL REFERENCES groups(id), draft_no INTEGER NOT NULL CHECK(draft_no > 0 AND draft_no <= 9007199254740991), state TEXT NOT NULL CHECK(state IN ('drafting','awaiting-review','accepted','rejected','invalid','interrupted','failed')), body TEXT NOT NULL, PRIMARY KEY(group_id,draft_no)) STRICT;
`;

// Agent entry spec §6: which client delivered a command (web, cli[:name], mcp[:name]); null for rows not from a route.
export const schema6To7 = `ALTER TABLE commands ADD COLUMN client TEXT;
`;

// Accounts spec §5.1, §5.2, §6.1, D3, D4, D5, D9: the principal that delivered a command, the usage ledger, caps, the
// calendar, the spend scope's revision and the spend-cap block of a deferred claim. Three parts so the upgrade can take each
// on its own terms (migrate7To8). IF NOT EXISTS for the reason schema5To6 gives.
export const schema7To8Principal = `ALTER TABLE commands ADD COLUMN principal TEXT;
`;
export const schema7To8Tables = `CREATE TABLE IF NOT EXISTS usage_ledger(id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL, group_id TEXT NOT NULL, repo_id TEXT, run_id TEXT, source TEXT NOT NULL CHECK(source IN ('run-work','run-handoff','estimate','clarify','split','pre-ledger')), model TEXT, input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER, tokens INTEGER NOT NULL CHECK(tokens >= 0), quality TEXT NOT NULL CHECK(quality IN ('reported','unattributed','breakdown-mismatch'))) STRICT;
CREATE INDEX IF NOT EXISTS usage_ledger_at ON usage_ledger(applied_at);
CREATE INDEX IF NOT EXISTS usage_ledger_repo_at ON usage_ledger(repo_id,applied_at);
CREATE TABLE IF NOT EXISTS spend_caps(scope TEXT NOT NULL, period TEXT NOT NULL CHECK(period IN ('total','week','month')), tokens INTEGER NOT NULL CHECK(tokens > 0), updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY(scope,period)) STRICT;
CREATE TABLE IF NOT EXISTS usage_calendar(singleton INTEGER PRIMARY KEY CHECK(singleton=1), time_zone TEXT NOT NULL, week_start INTEGER NOT NULL CHECK(week_start BETWEEN 1 AND 7)) STRICT;
CREATE TABLE IF NOT EXISTS spend_settings(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL CHECK(revision >= 0)) STRICT;
CREATE TABLE IF NOT EXISTS spend_cap_blocks(group_id TEXT PRIMARY KEY REFERENCES groups(id), body TEXT NOT NULL) STRICT;
`;
// Each group's existing usage as one pre-ledger row, applied_at 0, so it counts in totals and in no week or month. The
// repository is groupRepoIdOf's (usageLedger.ts): the first of plan.repoId, requirement.repoId, projectKey that is a
// non-empty string, so a pre-ledger row and a later row of the same group never name two repositories.
const repoPath = (path: string) => `NULLIF(CASE json_type(body,'${path}') WHEN 'text' THEN json_extract(body,'${path}') END, '')`;
export const schema7To8PreLedger = `INSERT INTO usage_ledger(applied_at,group_id,repo_id,run_id,source,model,input,output,cache_read,cache_write,tokens,quality)
  SELECT 0, id, COALESCE(${repoPath("$.plan.repoId")}, ${repoPath("$.requirement.repoId")}, ${repoPath("$.projectKey")}), NULL, 'pre-ledger', NULL, NULL, NULL, NULL, NULL, COALESCE(json_extract(body,'$.used.tokens'), 0), 'unattributed' FROM groups;
`;
export const schema7To8 = schema7To8Principal + schema7To8Tables + schema7To8PreLedger;

// Issue-fixes spec §5.2 (ruling H5): Orca's own wall-clock record of what happened in a group (activity.ts writes it).
// The spec's table, in the repo's style (STRICT, REFERENCES). IF NOT EXISTS for the reason schema5To6 gives: the older
// steps' downgrade criteria drop only their own tables, so a re-run chain meets this one already there.
export const schema8To9 = `CREATE TABLE IF NOT EXISTS activity(seq INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL REFERENCES groups(id), task_id TEXT, run_id TEXT, at INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS activity_group_seq ON activity(group_id,seq);
CREATE INDEX IF NOT EXISTS activity_run_seq ON activity(run_id,seq);
`;

// Token policy spec §4: derived policy rows leave all historical body/hash bytes intact.
export const schema10To11 = `CREATE TABLE IF NOT EXISTS token_policies(group_id TEXT NOT NULL REFERENCES groups(id), work_item_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('finite-legacy','optional-v1')), tokens INTEGER CHECK(tokens IS NULL OR (tokens >= 0 AND tokens <= 9007199254740991)), PRIMARY KEY(group_id,work_item_id)) STRICT;
CREATE TABLE IF NOT EXISTS funded_allowances(run_id TEXT PRIMARY KEY REFERENCES runs(id), group_id TEXT NOT NULL REFERENCES groups(id), work_item_id TEXT NOT NULL, body TEXT NOT NULL) STRICT;
INSERT OR IGNORE INTO token_policies SELECT id,'','finite-legacy',json_extract(body,'$.limit.tokens') FROM groups;
INSERT OR IGNORE INTO token_policies SELECT group_id,id,'finite-legacy',json_extract(body,'$.grant.work.tokens') FROM work_items;
`;

// Installation updates have their own operator revision. The existing preference revision and frozen
// selection documents are never advanced by a table update. A pending row is the durable dispatch outbox.
export const schema12To13 = `CREATE TABLE IF NOT EXISTS agent_update_state(operator_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision >= 0 AND revision <= 9007199254740991)) STRICT;
CREATE TABLE IF NOT EXISTS agent_update_outbox(operator_id TEXT NOT NULL, command_id TEXT NOT NULL, raw_hash TEXT NOT NULL, raw_command_json TEXT NOT NULL, request_json TEXT NOT NULL, principal TEXT NOT NULL, client TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','complete')), receipt_json TEXT, PRIMARY KEY(operator_id,command_id)) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_agent_update ON agent_update_outbox(operator_id) WHERE state='pending';
`;

// Decisions an agent proposed that Orca held back for a human. run_id is the control run that landed the work;
// ledger_run is the ledger file's run id (run_id or reconcile-<run_id>). body is the PendingEntry JSON, plus the
// settled outcome (approvedId or correctionId). Existing rows are untouched; the table starts empty.
export const schema13To14 = `CREATE TABLE IF NOT EXISTS pending_decisions(id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id),
  run_id TEXT NOT NULL REFERENCES runs(id), ledger_run TEXT NOT NULL, entry_index INTEGER NOT NULL CHECK(entry_index >= 0),
  state TEXT NOT NULL CHECK(state IN ('pending','approved','rejected')), body TEXT NOT NULL, UNIQUE(ledger_run, entry_index)) STRICT;
CREATE INDEX IF NOT EXISTS pending_decisions_group ON pending_decisions(group_id, state);
`;

// Kanban and group orchestration spec 2026-10-20 (plan 2026-10-21, one step for all slices): a landed decision Orca flags
// for a person (§9a, "land, then flag"; ratify clears it), a group's start-on-confirm record, the person's edges between
// groups (from lands before to starts) and the global orchestration settings. Existing rows are untouched; all start empty.
export const schema14To15 = `CREATE TABLE IF NOT EXISTS flagged_decisions(decision_id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES groups(id), run_id TEXT,
  source TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('flagged','ratified')), body TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS flagged_decisions_group ON flagged_decisions(group_id, state);
CREATE TABLE IF NOT EXISTS group_orchestration(group_id TEXT PRIMARY KEY REFERENCES groups(id), body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS group_edges(from_group TEXT NOT NULL REFERENCES groups(id), to_group TEXT NOT NULL REFERENCES groups(id),
  body TEXT NOT NULL, PRIMARY KEY(from_group, to_group), CHECK(from_group <> to_group)) STRICT;
CREATE TABLE IF NOT EXISTS orchestration_settings(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL CHECK(revision >= 0), body TEXT NOT NULL) STRICT;
`;

// Checks spec 2026-10-22 §5.1: one record per (project, check kind, target) -- the "reviewed up to" watermark and the
// check's run state. Created empty; the integration check's old `meta` row is converted lazily by code (it needs git).
export const schema15To16 = `CREATE TABLE IF NOT EXISTS check_state(repo_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(repo_id, kind, target)) STRICT;
`;

// Flow engine spec 2026-10-22 §6.1: the flow journal. STRICT, JSON bodies; created empty. `step_executions`,
// `flow_messages`, `flow_decisions` are append-only and `effect_records` changes only `state`, forward (src/flow/store.ts
// enforces both); `step_heads` is the one mutable pointer. Times are epoch milliseconds.
export const schema16To17 = `CREATE TABLE IF NOT EXISTS flow_runs(id TEXT PRIMARY KEY, group_id TEXT NOT NULL UNIQUE REFERENCES groups(id),
  template_ref TEXT NOT NULL, template_sha256 TEXT NOT NULL, workspace TEXT NOT NULL, vault_id TEXT, params_sha256 TEXT NOT NULL,
  pool_tokens INTEGER NOT NULL CHECK(pool_tokens >= 0 AND pool_tokens <= 9007199254740991),
  pool_drawn INTEGER NOT NULL DEFAULT 0 CHECK(pool_drawn >= 0 AND pool_drawn <= 9007199254740991),
  state TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0), body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS step_executions(flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), step_key TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq > 0), kind TEXT NOT NULL, kind_version INTEGER NOT NULL CHECK(kind_version > 0),
  state TEXT NOT NULL CHECK(state IN ('queued','running','done','failed','skipped','needs-person','parked','staged')),
  definition_hash TEXT NOT NULL, base_commit TEXT, ran_on TEXT, fingerprint TEXT,
  output_kind TEXT CHECK(output_kind IS NULL OR output_kind IN ('commit','artifact','none')), output_ref TEXT, output_hash TEXT,
  read_set_hash TEXT, reasons TEXT NOT NULL, plan_no INTEGER, child_group_id TEXT REFERENCES groups(id), "by" TEXT NOT NULL, via TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(flow_run_id, step_key, seq)) STRICT;
CREATE TABLE IF NOT EXISTS step_heads(flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), step_key TEXT NOT NULL,
  active_seq INTEGER NOT NULL CHECK(active_seq > 0), PRIMARY KEY(flow_run_id, step_key)) STRICT;
CREATE TABLE IF NOT EXISTS flow_messages(flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), seq INTEGER NOT NULL CHECK(seq > 0),
  request_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL CHECK(target IN ('run','step','execution','round','effect')),
  body TEXT NOT NULL, "by" TEXT NOT NULL, via TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('accepted','applied','rejected','excluded')),
  reason TEXT, at INTEGER NOT NULL, PRIMARY KEY(flow_run_id, seq), UNIQUE(flow_run_id, request_id)) STRICT;
CREATE TABLE IF NOT EXISTS rerun_plans(flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), plan_no INTEGER NOT NULL CHECK(plan_no > 0),
  state TEXT NOT NULL CHECK(state IN ('proposed','chosen','running','done','abandoned')), candidates TEXT NOT NULL, proposal TEXT,
  chosen TEXT, "by" TEXT NOT NULL, via TEXT NOT NULL, PRIMARY KEY(flow_run_id, plan_no)) STRICT;
CREATE TABLE IF NOT EXISTS effect_records(id TEXT PRIMARY KEY, flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), step_key TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK(seq > 0), effect_kind TEXT NOT NULL, class TEXT NOT NULL, level TEXT NOT NULL, policy TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('staged','confirmed','applied','discarded','failed')), payload_hash TEXT NOT NULL, remote_ref TEXT,
  "by" TEXT NOT NULL, via TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS flow_decisions(flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), seq INTEGER NOT NULL CHECK(seq > 0),
  grade TEXT NOT NULL CHECK(grade IN ('major','minor')), step_key TEXT NOT NULL, body TEXT NOT NULL, "by" TEXT NOT NULL,
  PRIMARY KEY(flow_run_id, seq)) STRICT;
CREATE TABLE IF NOT EXISTS flow_templates(layer TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
  sha256 TEXT NOT NULL, path TEXT NOT NULL, published_by TEXT NOT NULL, published_at INTEGER NOT NULL, PRIMARY KEY(layer, id, version)) STRICT;
`;

// Gaps spec 2026-10-22 §12: one run-level feedback intake per message. STRICT, JSON body; created empty. State moves
// forward only (src/flow/store.ts enforces it, with the one named backward edge `ready` -> `needs-location`).
export const schema17To18 = `CREATE TABLE IF NOT EXISTS flow_feedback(
  flow_run_id TEXT NOT NULL REFERENCES flow_runs(id), message_seq INTEGER NOT NULL CHECK(message_seq > 0),
  state TEXT NOT NULL CHECK(state IN ('locating','needs-location','triaging','clarifying','restating','ready','planned','withdrawn','failed')),
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(flow_run_id, message_seq),
  FOREIGN KEY(flow_run_id, message_seq) REFERENCES flow_messages(flow_run_id, seq)) STRICT;
`;

// Flow engine spec §10.1: `requirement_rounds` keyed by step execution. Rebuilt -- create, copy, drop, rename -- inside
// the migration's one transaction (store.ts); every existing row is the dev flow's ('clarify', 1), other columns as stored.
const requirementRoundsKeyed = `CREATE TABLE requirement_rounds_keyed(group_id TEXT NOT NULL REFERENCES groups(id), step_key TEXT NOT NULL,
  exec_seq INTEGER NOT NULL CHECK(exec_seq > 0), round_no INTEGER NOT NULL CHECK(round_no > 0 AND round_no <= 9007199254740991),
  state TEXT NOT NULL CHECK(state IN ('drafting','awaiting-answers','answered','interrupted','failed')), body TEXT NOT NULL,
  PRIMARY KEY(group_id, step_key, exec_seq, round_no)) STRICT;
INSERT INTO requirement_rounds_keyed(group_id, step_key, exec_seq, round_no, state, body)
  SELECT group_id, 'clarify', 1, round_no, state, body FROM requirement_rounds ORDER BY group_id, round_no;
DROP TABLE requirement_rounds;
ALTER TABLE requirement_rounds_keyed RENAME TO requirement_rounds;
`;

// Scheduled flows and groups spec 2026-10-24 §12: the plan library and the schedules, four STRICT tables created empty.
// Nothing existing is touched. Append-only rules (versions; fire rows' forward moves) live in their single writers.
export const schema19To20 = `CREATE TABLE IF NOT EXISTS plan_library(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','archived')), body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS plan_library_versions(entry_id TEXT NOT NULL REFERENCES plan_library(id),
  version INTEGER NOT NULL CHECK(version > 0), sha256 TEXT NOT NULL, doc TEXT NOT NULL, origin TEXT NOT NULL,
  "by" TEXT NOT NULL, via TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(entry_id, version), UNIQUE(entry_id, sha256)) STRICT;
CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('flow','group')), revision INTEGER NOT NULL CHECK(revision >= 0),
  removed INTEGER NOT NULL DEFAULT 0 CHECK(removed IN (0,1)), body TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS schedule_fires(schedule_id TEXT NOT NULL REFERENCES schedules(id),
  seq INTEGER NOT NULL CHECK(seq > 0), slot INTEGER NOT NULL, at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('starting','started','waiting','skipped','failed')), reason TEXT,
  flow_run_id TEXT, group_id TEXT, "by" TEXT NOT NULL, via TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(schedule_id, seq), UNIQUE(schedule_id, slot)) STRICT;
CREATE INDEX IF NOT EXISTS schedules_by_project ON schedules(project_id);
CREATE INDEX IF NOT EXISTS plan_library_by_project ON plan_library(project_id);
`;

// Socket usage settlement spec 2026-10-29 §2: the person token's account beside a socket command's principal, so a
// settlement marker booked to that account is backed by its ledger row. Nullable; existing rows read NULL.
export const schema20To21 = `ALTER TABLE commands ADD COLUMN person_principal TEXT;
`;

// Retry work top-up spec 2026-11-06 §2 "Record": a `retry-task` with `work` appends one row; no row is ever rewritten.
// `from_run_id` is the run the retry retried; a top-up applies to every later run of the work item (rowid order, workTopUp.ts).
// IF NOT EXISTS: a store a criterion downgraded by dropping only the marker keeps working.
export const schema22To23WorkTopUps = `CREATE TABLE IF NOT EXISTS work_grant_top_ups(group_id TEXT NOT NULL REFERENCES groups(id),
  work_item_id TEXT NOT NULL, from_run_id TEXT NOT NULL REFERENCES runs(id), body TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS work_grant_top_ups_by_task ON work_grant_top_ups(group_id, work_item_id);
`;

// Raw usage detail spec 2026-11-13 §3, §6, §8 (tester follow-up J): the ledger's sub-parts and annotations, all nullable;
// existing rows read NULL (no backfill guesses). Sub-parts never add to `tokens` (D7); `quality` and its CHECK are unchanged
// (§8.3) and `basis` names how a non-measured row was booked. One ALTER per column, each only when the column is missing,
// so a store a criterion downgraded by dropping only the marker keeps working.
const usageDetailColumns: ReadonlyArray<readonly [string, string]> = [
  ["reasoning", "INTEGER CHECK(reasoning IS NULL OR reasoning >= 0)"],
  ["cache_write_5m", "INTEGER CHECK(cache_write_5m IS NULL OR cache_write_5m >= 0)"],
  ["cache_write_1h", "INTEGER CHECK(cache_write_1h IS NULL OR cache_write_1h >= 0)"],
  ["requests", "INTEGER CHECK(requests IS NULL OR requests >= 0)"],
  ["max_request_input", "INTEGER CHECK(max_request_input IS NULL OR max_request_input >= 0)"],
  ["phase", "TEXT CHECK(phase IS NULL OR phase IN ('plan','execute','verify','setup','clarify','split','estimate','review','handoff'))"],
  ["task_id", "TEXT"],
  ["agent_kind", "TEXT"],
  ["installation_id", "TEXT"],
  ["basis", "TEXT CHECK(basis IS NULL OR basis IN ('remaining-grant','observed-floor','known-zero','soft-loop-floor','reconcile','integration','pre-ledger'))"],
];
export const schema23To24 = usageDetailColumns.map(([name, type]) => `ALTER TABLE usage_ledger ADD COLUMN ${name} ${type};\n`).join("");

// Pre-existing failures spec 2026-11-18 L3 (#341): a task's failing required check, run once at its group's base, keyed by
// (repository, base commit, command) across groups. `pending` until the base run ends; then red, green or unknown ("could
// not tell": setup failed, timeout, not runnable, the base could not be checked out). The newest task run that asked for it
// is kept beside the answer (who, when), so a later reader can name it; `attempts` counts base runs started for the row (an
// `error:` unknown may be asked once more, Task 3 review I-2). Created empty; IF NOT EXISTS so a repeated step is harmless.
export const schema24To25 = `CREATE TABLE IF NOT EXISTS base_check_results(repo_id TEXT NOT NULL, base TEXT NOT NULL, command TEXT NOT NULL, result TEXT NOT NULL CHECK(result IN ('pending','red','green','unknown')), tail TEXT, why TEXT, group_id TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL, requested_at INTEGER NOT NULL, at INTEGER, attempts INTEGER NOT NULL DEFAULT 1 CHECK(attempts >= 1), PRIMARY KEY(repo_id, base, command)) STRICT;
`;

// Acceptance baseline design 2026-11-26 (#508): one durable row per failing test identity under the exact execution key.
// Red identities accumulate for a frozen base/setup; a later green run does not erase a known flaky failure.
export const schema25To26 = `CREATE TABLE IF NOT EXISTS acceptance_failure_baselines(
  repo_id TEXT NOT NULL,
  base TEXT NOT NULL,
  command TEXT NOT NULL,
  setup_digest TEXT NOT NULL,
  reporter TEXT NOT NULL CHECK(reporter IN ('node-test-tap-v1')),
  identity TEXT NOT NULL,
  file TEXT NOT NULL,
  test_path_json TEXT NOT NULL,
  diagnostic_hash TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('task-base-check','group-acceptance')),
  group_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  tests INTEGER,
  exit TEXT,
  PRIMARY KEY(repo_id,base,command,setup_digest,reporter,identity)
) STRICT;
CREATE INDEX IF NOT EXISTS acceptance_failure_baselines_by_base ON acceptance_failure_baselines(repo_id,base,command,setup_digest,reporter);
`;

// Acceptance suite-count design 2026-11-28 (#564): one completed observation per exact suite identity. Unsupported completed
// output is cached as unavailable; an infrastructure failure does not write a row.
export const schema26To27 = `CREATE TABLE IF NOT EXISTS acceptance_suite_baselines(
  repo_id TEXT NOT NULL,
  base TEXT NOT NULL,
  command TEXT NOT NULL,
  setup_digest TEXT NOT NULL,
  reporter TEXT NOT NULL CHECK(reporter IN ('node-test-tap-v1')),
  state TEXT NOT NULL CHECK(state IN ('counted','unavailable')),
  tests INTEGER CHECK(tests IS NULL OR tests >= 0),
  exit TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('base-suite','failure-baseline')),
  observed_at INTEGER NOT NULL,
  PRIMARY KEY(repo_id,base,command,setup_digest,reporter),
  CHECK((state='counted' AND tests IS NOT NULL) OR (state='unavailable' AND tests IS NULL))
) STRICT;
`;

/**
 * 27 → 28: partial indexes for the two delivery queues' undelivered counts.
 *
 * `readQueueHealth` counts `WHERE delivered=0` on both queues. Neither table had an index on `delivered`, so the health
 * request was a full scan whose cost grew with every row ever delivered — measured 1,467 µs at 20,000 delivered rows and
 * 13,243 µs at 200,000, against 31 µs and 95 µs with these indexes (48× and 139×; query plan `SCAN` → `SEARCH ... USING
 * COVERING INDEX`). Rows are never deleted from either queue, so the scan only ever grows.
 *
 * Partial (`WHERE delivered=0`) rather than a plain index: the predicate the two readers use is exactly that, and the
 * index stays small as delivered rows accumulate. Purely additive — an older binary ignores an index it does not know.
 */
export const schema27To28 = `CREATE INDEX IF NOT EXISTS outbox_undelivered ON outbox(delivered) WHERE delivered=0;
CREATE INDEX IF NOT EXISTS scheduler_wakes_undelivered ON scheduler_wakes(delivered) WHERE delivered=0;
`;

/**
 * 28 → 29 (spec 2026-12-21-retire-estimate-history-forecast-design.md D3): the estimate step is retired, so its table goes.
 * What a retired estimate left is settled first, in this one migration transaction (the pre-migration snapshot `release
 * use` takes is the rollback):
 *
 * 1. A running estimate -- an active run with phase `estimate`, or a row `running` / `start-unknown` -- refuses the
 *    migration, naming its groups. Its spend is booked only when the driver collects it; dropping it would drop real
 *    provider spend, and nothing would be left to settle unknown usage. The transaction rolls back, the store stays 28 and
 *    the previous release still opens it: the person waits for the estimate (seconds) or stops the group, then deploys again.
 * 2. Every `queued` row's grant leaves the group's committed amount by the commitment-release rule (budgetBalance.ts
 *    setCommitted, as budget.ts releaseCommitment and the retired withdrawEstimate), so the ledger conserves with no
 *    estimate term (webService.ts assertKnownConservation).
 * 3. The SQL below: undelivered `budget-estimate` wakes are delivered (no handler is left); spend-cap blocks whose claim
 *    is `estimate` are deleted (nothing else would ever clear them); the table is dropped. Fresh stores run the same SQL
 *    after the legacy schema creates the table (initialSchema), so old and new stores end the same.
 *
 * Idempotent: a store with no `estimates` table has nothing to settle.
 */
export const schema28To29 = `UPDATE scheduler_wakes SET delivered=1 WHERE kind='budget-estimate' AND delivered=0;
DELETE FROM spend_cap_blocks WHERE json_valid(body) AND json_extract(body,'$.claim')='estimate';
DROP TABLE IF EXISTS estimates;
`;

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D3 (review S1, S2, M5): what keeps a store from migrating
 * 28 -> 29, read-only. An estimate run still active (its spend is booked only when the driver collects it) or an estimates
 * row still running or start-unknown; and a queued estimate whose grant cannot be returned to its group's reserve (the
 * group, its proposal or the proposal's reserve row is missing, or the row's grant does not parse). Empty for a store with
 * no estimates table. The one rule: the open's pre-snapshot probe (store.ts), `orca release use`'s preflight
 * (service/release.ts) and the migration itself (migrate28To29) all ask this.
 */
export interface EstimateMigrationBlocker { groupId: string; runId: string | null; reason: string }
export function estimateMigrationBlockers(db: DatabaseSync): EstimateMigrationBlocker[] {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='estimates'").get() === undefined) return [];
  const blockers: EstimateMigrationBlocker[] = [];
  const runGroups = new Set<string>();
  for (const row of db.prepare(`SELECT group_id, id, CASE WHEN json_valid(body) THEN json_extract(body,'$.drive.blockedReason') END AS blocked
    FROM runs WHERE active=1 AND json_valid(body) AND json_extract(body,'$.phase')='estimate' ORDER BY group_id, id`).all()) {
    runGroups.add(String(row.group_id));
    blockers.push({ groupId: String(row.group_id), runId: String(row.id), reason: typeof row.blocked === "string" && row.blocked.length > 0 ? `blocked: ${row.blocked}` : "active" });
  }
  for (const row of db.prepare("SELECT group_id, id, state FROM estimates WHERE state IN ('running','start-unknown') ORDER BY group_id, id").all()) {
    // Its run, when it has one, is already named above.
    if (!runGroups.has(String(row.group_id))) blockers.push({ groupId: String(row.group_id), runId: null, reason: `estimate ${String(row.id)} ${String(row.state)}` });
  }
  for (const row of db.prepare(`SELECT e.group_id, e.id, e.body, g.body AS group_body, p.body AS proposal_body FROM estimates e
    LEFT JOIN groups g ON g.id=e.group_id LEFT JOIN budget_proposals p ON p.group_id=e.group_id WHERE e.state='queued' ORDER BY e.group_id, e.estimate_version`).all()) {
    const groupId = String(row.group_id), queued = `queued estimate ${String(row.id)}`;
    const parse = (text: unknown): unknown => { try { return JSON.parse(String(text)); } catch { return undefined; } };
    const grant = amountSchema.safeParse((parse(row.body) as { grant?: unknown } | undefined)?.grant);
    const proposal = row.proposal_body === null ? null : parse(row.proposal_body) as { allocations?: unknown } | undefined;
    const reason = !grant.success ? "its grant does not parse"
      : row.group_body === null || parse(row.group_body) === undefined ? "its group is missing or unreadable"
      : proposal === null ? "its group has no budget proposal"
      : proposal === undefined || !Array.isArray(proposal.allocations) ? "its group's budget proposal is unreadable"
      : !proposal.allocations.some((a: { ownerKind?: unknown } | null) => a?.ownerKind === "reserve") ? "its group's budget proposal has no reserve allocation"
      : null;
    if (reason !== null) blockers.push({ groupId, runId: null, reason: `${queued}: ${reason}` });
  }
  return blockers;
}

/**
 * The refusal the blockers above give, one message wherever it is raised: which estimate holds which group, and what to do
 * on the release that still has the estimate step (it knows how to finish, settle or stop one; this one does not).
 */
export function estimateMigrationRefusal(blockers: readonly EstimateMigrationBlocker[]): ControlError {
  const named = blockers.map((b) => `group ${b.groupId}: ${b.runId === null ? b.reason : `estimate run ${b.runId} (${b.reason})`}`).join("; ");
  return new ControlError("control-migration-refused", `28 -> 29: an estimate is still in progress or cannot be released -- ${named}. `
    + "On the current release (schema 28), let it finish, settle a blocked one (orca recovery retry --run <run> --acknowledge charge-remaining-grant) "
    + "or stop the group (orca group stop-handoff <group>), then deploy again; the store stays at 28 and the previous release still opens it. "
    + "If the panel already runs the new release, roll back first: orca release use --artifact previous");
}

/** Throws the refusal when anything blocks 28 -> 29 (estimateMigrationBlockers). */
export function assertEstimateMigrationClear(db: DatabaseSync): void {
  const blockers = estimateMigrationBlockers(db);
  if (blockers.length > 0) throw estimateMigrationRefusal(blockers);
}

function migrate28To29(store: DatabaseSync): void {
  if (store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='estimates'").get() === undefined) return;
  // The store's own open checked this before its snapshot (store.ts); checked again inside the migration's transaction.
  assertEstimateMigrationClear(store);
  for (const row of store.prepare("SELECT group_id, body FROM estimates WHERE state='queued' ORDER BY group_id, estimate_version").all()) {
    const groupId = String(row.group_id);
    const grant = amountSchema.parse((JSON.parse(String(row.body)) as { grant?: unknown }).grant);
    const group = JSON.parse(String(store.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body));
    const proposal = JSON.parse(String(store.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId)!.body));
    if (!setCommitted(group, proposal, subtract(group.reserved, grant))) throw new ControlError("recovery-blocked", "reserve-allocation-missing");
    store.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify(group), groupId);
    store.prepare("UPDATE budget_proposals SET body=? WHERE group_id=?").run(canonicalBytes(proposal).toString("utf8"), groupId);
  }
  store.exec(schema28To29);
}

/**
 * #644 §9.5 A0: read-path indexes created idempotently at every writable open, with no schema-version step. A version
 * bump would make the previous binary refuse the store (store.ts admits only known versions), so a purely additive
 * index rides outside the version marker instead: an older binary opens the store and ignores an index it does not know.
 * `runs(active) WHERE active=1` is the shape 27 → 28 uses (`outbox(delivered) WHERE delivered=0`); a `runs(id)` partial
 * index is not chosen by the planner for `WHERE active=1 ORDER BY rowid` without ANALYZE (measured, independent review).
 * `group_orchestration_unstarted` serves autoStart's candidates and `groups_with_allowances` the allowance pass (each pump
 * pass; both used to read every group ever made). `runs_checkpoint_conflict` serves recovery's inactive arm (controlViews.ts blockedRunRows); a query must repeat its
 * WHERE terms exactly for the planner to use it.
 */
/** #644 §9.8: the run fields installationStreaks (quotaRest.ts) orders by, shared verbatim by the index and its reads. */
export const streakSql = {
  installation: "CASE WHEN json_valid(body) AND json_type(body,'$.agent.agent')='text' THEN json_extract(body,'$.agent.agent') END",
  ended: "CASE WHEN json_valid(body) AND json_type(body,'$.endedAt') IN ('integer','real') THEN json_extract(body,'$.endedAt') END",
  ok: "coalesce(CASE WHEN json_valid(body) THEN json_extract(body,'$.drive.outcome') IS 'succeeded' OR json_extract(body,'$.probeVerdict.verdict') IS 'back' END, 0)",
  quota: "coalesce(CASE WHEN json_valid(body) THEN json_extract(body,'$.drive.failureCause.cause') IS 'quota' END, 0)",
} as const;
/** The rows of the index: a success or quota run with a string installation. */
export const streakRowsSql = `(${streakSql.ok} OR ${streakSql.quota}) AND ${streakSql.installation} IS NOT NULL`;

/** #644: the groups markGroupsDone (groupDone.ts) can act on -- with a plan, in review, running or ready; shared verbatim. */
export const doneCandidateSql = "CASE WHEN json_valid(body) THEN json_type(body,'$.planHash') IS NOT NULL AND json_extract(body,'$.status') IN ('review','running','ready') ELSE 0 END";

// The spend reader and the partial-index predicate must use the same term. Invalid JSON remains a candidate:
// the reader must refuse it, not lose a potentially outstanding commitment by treating it as settled.
export const unknownUsageOf = (body: string) => `(json_extract(${body},'$.unknown.work')=1 OR json_extract(${body},'$.unknown.handoff')=1)`;
export const inactiveCommitmentCandidate = (body: string) => `CASE WHEN json_valid(${body}) THEN ${unknownUsageOf(body)} ELSE 1 END`;

export const readPathIndexes = `${INSTALL_DEBUG_PARENT_INDEX_SQL};
CREATE INDEX IF NOT EXISTS groups_done_candidates ON groups(id) WHERE ${doneCandidateSql};
CREATE INDEX IF NOT EXISTS runs_streak ON runs(${streakSql.installation}, ${streakSql.ended}) WHERE ${streakRowsSql};
CREATE INDEX IF NOT EXISTS runs_active ON runs(active) WHERE active=1;
CREATE INDEX IF NOT EXISTS runs_inactive_commitment_candidates ON runs(active) WHERE active=0 AND (${inactiveCommitmentCandidate("body")});
CREATE INDEX IF NOT EXISTS runs_by_group ON runs(group_id);
CREATE INDEX IF NOT EXISTS recovery_blockers_by_group ON recovery_blockers(group_id);
CREATE INDEX IF NOT EXISTS runs_checkpoint_conflict ON runs(active) WHERE active=0 AND json_valid(body) AND json_extract(body,'$.drive.blockedReason')='checkpoint-id-conflict';
CREATE INDEX IF NOT EXISTS group_orchestration_unstarted ON group_orchestration(group_id) WHERE NOT (json_valid(body) AND json_type(body,'$.startedRevision')='integer');
CREATE INDEX IF NOT EXISTS groups_with_allowances ON groups(id) WHERE CASE WHEN json_valid(body) THEN json_type(body,'$.allowances') IS NOT NULL ELSE 0 END;
CREATE INDEX IF NOT EXISTS groups_integration_resolving ON groups(id) WHERE CASE WHEN json_valid(body) THEN json_extract(body,'$.integration.state')='resolving' ELSE 0 END;
`;

/** 23 → 24: idempotent per column (see usageDetailColumns). */

function migrate23To24(store: DatabaseSync): void {
  const present = new Set(store.prepare("PRAGMA table_info(usage_ledger)").all().map((row) => String(row.name)));
  for (const [name, type] of usageDetailColumns) if (!present.has(name)) store.exec(`ALTER TABLE usage_ledger ADD COLUMN ${name} ${type}`);
}

/** 20 → 21: idempotent, so a store a criterion downgraded by dropping only the marker keeps working. */
function migrate20To21(store: DatabaseSync): void {
  if (!store.prepare("PRAGMA table_info(commands)").all().some((row) => row.name === "person_principal")) store.exec(schema20To21);
}

/** Re-keys `requirement_rounds` once: a store whose table already has `step_key` (a fresh one, or a re-run step) is left as it is. */
function rekeyRequirementRounds(store: DatabaseSync): void {
  if (store.prepare("PRAGMA table_info(requirement_rounds)").all().some((row) => row.name === "step_key")) return;
  store.exec(requirementRoundsKeyed);
}

// A fresh store has no groups, so the pre-ledger insert adds nothing.
export const initialSchema = legacySchema + schema1To2 + schema2To3 + schema3To4 + schema4To5 + schema5To6 + schema6To7 + schema7To8 + schema8To9 + schema10To11 + schema12To13 + schema13To14 + schema14To15 + schema15To16
  + requirementRoundsKeyed + schema16To17 + schema17To18 + schema19To20 + schema20To21 + schema22To23WorkTopUps + schema23To24 + schema24To25 + schema25To26 + schema26To27 + schema27To28 + schema28To29;

/**
 * Checks spec 2026-10-22 §4.1 "Migration (no aliases, P1)": each repository settings body's `integrationCheck
 * {enabled, command}` moves to `checks.integrationCheck {enabled, command}` (the same meaning) and the old field goes.
 * Canonical bytes as the body's single writer stores them; the body's revision is not moved (nobody changed a setting).
 */
function migrateSettings15To16(store: DatabaseSync): void {
  for (const row of store.prepare("SELECT repo_id, body FROM repository_settings ORDER BY repo_id").all()) {
    const body = JSON.parse(String(row.body)) as Record<string, unknown>;
    if (!Object.hasOwn(body, "integrationCheck")) continue;
    const { integrationCheck, ...rest } = body as { integrationCheck: { enabled: unknown; command: unknown } } & Record<string, unknown>;
    const checks = { ...(rest.checks as Record<string, unknown> | undefined), integrationCheck: { enabled: integrationCheck.enabled, command: integrationCheck.command } };
    store.prepare("UPDATE repository_settings SET body=? WHERE repo_id=?").run(canonicalBytes({ ...rest, checks }).toString("utf8"), String(row.repo_id));
  }
}

/** 16 → 17 (flow engine spec §6.1, §10.1): the flow journal tables and the `requirement_rounds` re-key. */
function migrate16To17(store: DatabaseSync): void {
  rekeyRequirementRounds(store);
  store.exec(schema16To17);
}

/** 17 → 18 (gaps spec §12): the `flow_feedback` intake table. */
function migrate17To18(store: DatabaseSync): void {
  store.exec(schema17To18);
}

/**
 * 18 → 19 (tester round 2 spec §4.3, ruling H1): a one-time data repair, no DDL. A Web group stuck `blocked` whose only
 * blocking-capable breach is an estimate run's, and that never started, goes back to `draft`; a confirmed proposal is
 * reopened exactly as `reopenProposal` does (proposalReopen.ts) and its `group_orchestration` row deleted. Never throws
 * (round 2 N1): every new body is computed before any write, and a group any of whose bodies cannot be read or reopened
 * is left as it is. The group's revision is not moved (as migrateSettings15To16 does not move a settings revision).
 */
export function repairEstimateBreachedGroups(store: DatabaseSync, now: () => number): void {
  for (const row of store.prepare("SELECT id, body FROM groups ORDER BY rowid").all()) {
    const groupId = String(row.id);
    // Review I2: each group's writes are one savepoint, so a write that fails part-way leaves no half-repaired group.
    store.exec("SAVEPOINT repair_g");
    try {
      const planned = repairOf(store, groupId, JSON.parse(String(row.body)) as Body, now);
      for (const write of planned ?? []) write();
      store.exec("RELEASE repair_g");
    } catch { store.exec("ROLLBACK TO repair_g"); store.exec("RELEASE repair_g"); /* left as it is: not repaired, not thrown */ }
  }
}

function repairOf(store: DatabaseSync, groupId: string, group: Body, now: () => number): Array<() => void> | null {
  if (typeof group !== "object" || group === null || group.status !== "blocked" || !Object.hasOwn(group, "planHash")) return null;
  const estimateBreaches: string[] = [];
  for (const runRow of store.prepare("SELECT id, body FROM runs WHERE group_id=?").all(groupId)) {
    const run = JSON.parse(String(runRow.body)) as Body;
    // Condition 5: the group never started -- every run is an estimate or a single call (review M3: any other phase,
    // or none, keeps the group as it is).
    if (run.phase !== "estimate" && run.phase !== "single-call") return null;
    if (!Array.isArray(run.breaches) || run.breaches.length === 0) continue;
    if (run.phase === "estimate") { estimateBreaches.push(String(runRow.id)); continue; }
    // Review I1: a clarify or split call ran while the group was clarifying, where DR18 records a breach without blocking.
    if (run.phase === "single-call" && (run.purpose === "clarify" || run.purpose === "split")) continue;
    return null; // condition 4: a blocking-capable breach
  }
  if (estimateBreaches.length === 0) return null; // condition 3
  const proposalRow = store.prepare("SELECT body FROM budget_proposals WHERE group_id=?").get(groupId);
  if (proposalRow === undefined) return null;
  const proposal = JSON.parse(String(proposalRow.body)) as Body;
  if (typeof proposal !== "object" || proposal === null || typeof proposal.state !== "string") return null;
  const reopened = proposal.state === "confirmed";
  const writes: Array<() => void> = [];
  if (reopened) {
    const works = store.prepare("SELECT id, body FROM work_items WHERE group_id=?").all(groupId).map(work => ({ id: String(work.id), body: JSON.parse(String(work.body)) as Body }));
    // The reservation is kept (committedRemaining unchanged); the reserve and deficit come from budgetBalance.
    reopenProposalBodies(group, proposal, works.map(work => work.body), group.ledger.committedRemaining);
    mirrorWebAuthority(group, proposal);
    const proposalJson = canonicalBytes(proposal).toString("utf8");
    writes.push(() => store.prepare("UPDATE budget_proposals SET proposal_version=?, body=? WHERE group_id=?").run(proposal.proposalVersion, proposalJson, groupId));
    for (const work of works) if (work.body.kind === "task") { const json = JSON.stringify(work.body); writes.push(() => store.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(json, groupId, work.id)); }
    // saveWebAuthority's token-policy writes, with the values the rows hold (only rows that exist; their mode kept).
    const policy = store.prepare("SELECT mode FROM token_policies WHERE group_id=? AND work_item_id=''").get(groupId);
    if (policy !== undefined) {
      const limitTokens = (proposal.groupLimit as { tokens: number | null }).tokens;
      writes.push(() => store.prepare("UPDATE token_policies SET tokens=? WHERE group_id=? AND work_item_id=''").run(limitTokens, groupId));
      if (policy.mode === "optional-v1") for (const allocation of proposal.allocations as Body[]) if (allocation.ownerKind === "task" && allocation.bucket === "work") {
        const tokens = (allocation.amount as { tokens: number | null }).tokens;
        writes.push(() => store.prepare("UPDATE token_policies SET tokens=? WHERE group_id=? AND work_item_id=?").run(tokens, groupId, String(allocation.ownerId)));
      }
    }
    writes.push(() => store.prepare("DELETE FROM group_orchestration WHERE group_id=?").run(groupId));
  }
  group.status = "draft";
  const statusRepairs = Array.isArray(group.statusRepairs) ? group.statusRepairs : [];
  group.statusRepairs = [...statusRepairs, { from: "blocked", to: "draft", reopened, cause: "estimate-breach", runIds: [...estimateBreaches].sort(), by: "migration-18-to-19", at: now() }];
  const groupJson = JSON.stringify(group);
  writes.push(() => store.prepare("UPDATE groups SET body=? WHERE id=?").run(groupJson, groupId));
  return writes;
}

/**
 * 21 → 22 (session 3cfc2e73 D2, spec 2026-11-05 §3.2): a one-time data repair, no DDL. A Web group with no token limit is
 * no longer blocked by a run over its grant; one already `blocked` that way -- every run that could have blocked it is an
 * over-grant run (overGrantBlock.ts; a `blocked` group with none is left as it is) -- gets its status by the unblock rule:
 * an active run: `running`; else `review`. D1's done rule (groupEdges.ts prerequisiteDone) needs a ControlStore, which a
 * migration does not have; the done pass moves an all-done `review` group to `done` at its next round (spec §3.1). A
 * `statusRepairs` entry names it, as the 18 → 19 repair does; one savepoint per group; never throws; revision unchanged.
 */
export function repairOverGrantUnlimitedGroups(store: DatabaseSync, now: () => number): void {
  for (const row of store.prepare("SELECT id, body FROM groups ORDER BY rowid").all()) {
    const groupId = String(row.id);
    store.exec("SAVEPOINT repair_og");
    try {
      const group = JSON.parse(String(row.body)) as Body;
      if (typeof group === "object" && group !== null && group.status === "blocked" && Object.hasOwn(group, "planHash")
        && (group.limit as { tokens?: unknown } | undefined)?.tokens === null) {
        const runIds = overGrantBlockRuns(store, groupId);
        if (runIds.length > 0) {
          const to = store.prepare("SELECT 1 FROM runs WHERE group_id=? AND active=1 LIMIT 1").get(groupId) !== undefined ? "running" : "review";
          group.status = to;
          const statusRepairs = Array.isArray(group.statusRepairs) ? group.statusRepairs : [];
          group.statusRepairs = [...statusRepairs, { from: "blocked", to, cause: "over-grant-unlimited", runIds, by: "migration-21-to-22", at: now() }];
          store.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify(group), groupId);
        }
      }
      store.exec("RELEASE repair_og");
    } catch { store.exec("ROLLBACK TO repair_og"); store.exec("RELEASE repair_og"); /* left as it is: not repaired, not thrown */ }
  }
}

/** The steps every older version up to 15 ends with: 15 → 16 through 27 → 28 (migrateSchema then runs 28 → 29 and writes the marker). */
function finishMigration(store: DatabaseSync, now: () => number): void {
  store.exec(schema15To16);
  migrateSettings15To16(store);
  migrate16To17(store);
  migrate17To18(store);
  repairEstimateBreachedGroups(store, now);
  store.exec(schema19To20);
  migrate20To21(store);
  repairOverGrantUnlimitedGroups(store, now);
  store.exec(schema22To23WorkTopUps);
  migrate23To24(store);
  store.exec(schema24To25);
  store.exec(schema25To26);
  store.exec(schema26To27);
  store.exec(schema27To28);
}

/**
 * Accounts spec §9: idempotent on a store a criterion downgraded by dropping only its own column or table (the 6-to-7 and
 * version-3/4/5 criteria keep principal and the five tables). The pre-ledger rows are booked only when the ledger is new,
 * so a repeated step never counts a group's usage twice. Runs inside the store's migration transaction.
 */
function migrate7To8(store: DatabaseSync): boolean {
  const hasPrincipal = store.prepare("PRAGMA table_info(commands)").all().some((row) => row.name === "principal");
  const ledgerExisted = store.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='usage_ledger'").get() !== undefined;
  if (!hasPrincipal) store.exec(schema7To8Principal);
  store.exec(schema7To8Tables);
  if (!ledgerExisted) store.exec(schema7To8PreLedger);
  return !ledgerExisted;
}

/**
 * Every older version up to 28: each branch runs the steps from its version on, without the version marker (migrateSchema
 * writes it once, after 28 -> 29).
 */
function migrateTo28(store: DatabaseSync, fromVersion: string, now: () => number): void {
  if (fromVersion === "27") {
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "26") {
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "25") {
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "24") {
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "23") {
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "22") {
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "21") {
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  // Saved recovery's 11→12 marker fenced older owners. The current 11/12→13 upgrade also
  // adds installation-update revision/outbox tables; it leaves old policy and accounting rows intact.
  if (fromVersion === "20") {
    migrate20To21(store);
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "19") {
    store.exec(schema19To20);
    migrate20To21(store);
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "18") {
    repairEstimateBreachedGroups(store, now);
    store.exec(schema19To20);
    migrate20To21(store);
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "17") {
    migrate17To18(store);
    repairEstimateBreachedGroups(store, now);
    store.exec(schema19To20);
    migrate20To21(store);
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "16") {
    migrate16To17(store);
    migrate17To18(store);
    repairEstimateBreachedGroups(store, now);
    store.exec(schema19To20);
    migrate20To21(store);
    repairOverGrantUnlimitedGroups(store, now);
    store.exec(schema22To23WorkTopUps);
    migrate23To24(store);
    store.exec(schema24To25);
    store.exec(schema25To26);
    store.exec(schema26To27);
    store.exec(schema27To28);
    return;
  }
  if (fromVersion === "15") {
    finishMigration(store, now);
    return;
  }
  if (fromVersion === "14") {
    store.exec(schema14To15);
    finishMigration(store, now);
    return;
  }
  if (fromVersion === "13") {
    store.exec(schema13To14 + schema14To15);
    finishMigration(store, now);
    return;
  }
  if (fromVersion === "12") {
    store.exec(schema12To13 + schema13To14 + schema14To15);
    finishMigration(store, now);
    return;
  }
  if (fromVersion === "11") {
    store.exec(schema12To13 + schema13To14 + schema14To15);
    finishMigration(store, now);
    return;
  }
  if (fromVersion === "1") store.exec(schema1To2 + schema2To3 + schema3To4 + schema4To5 + schema5To6 + schema6To7);
  else if (fromVersion === "2") store.exec(schema2To3 + schema3To4 + schema4To5 + schema5To6 + schema6To7);
  else if (fromVersion === "3") store.exec(schema3To4 + schema4To5 + schema5To6 + schema6To7);
  else if (fromVersion === "4") store.exec(schema4To5 + schema5To6 + schema6To7);
  else if (fromVersion === "5") store.exec(schema5To6 + schema6To7);
  else if (fromVersion === "6") store.exec(schema6To7);
  else if (fromVersion !== "7" && fromVersion !== "8" && fromVersion !== "9" && fromVersion !== "10") throw new Error("control-schema-unsupported");
  // Every version before 8 goes through 7 to 8 first; 8 itself only gains the activity table (spec §5.2).
  const preLedgerBooked = fromVersion !== "8" && fromVersion !== "9" && fromVersion !== "10" && migrate7To8(store);
  store.exec(schema8To9 + schema10To11 + schema12To13 + schema13To14 + schema14To15);
  finishMigration(store, now);
  // Raw usage detail spec §8.3: pre-ledger rows booked by this very upgrade say so; rows booked by an earlier one stay NULL.
  if (preLedgerBooked) store.exec("UPDATE usage_ledger SET basis='pre-ledger' WHERE source='pre-ledger'");
}

/** One transaction (store.ts). 29 → 30 changes only the marker; existing run and ledger bytes retain their authority. */
export function migrateSchema(store: DatabaseSync, fromVersion: string, now: () => number = Date.now): void {
  if (!supportsControlSchema(fromVersion)) throw new Error("control-schema-unsupported");
  if (Number(fromVersion) < 29) {
    if (fromVersion !== "28") migrateTo28(store, fromVersion, now);
    migrate28To29(store);
  }
  store.prepare("UPDATE meta SET value=? WHERE key='schemaVersion'").run(schemaVersion);
}
