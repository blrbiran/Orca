# Orphan group reclaim: explicit `gc --orphans` and automatic TTL (#670) — design

Status: **draft for independent review. No plan or code is authorized by this document.** Author: Orca agent session,
2026-12-18, worktree `feat/orphan-gc-670` branched from local `main @ ae7ca3a63`.

Scope source: the tester ledger's #670 (criteria 1–8; instances #664, #666) and the owner's ruling of 2026-12-18:
implement **both** an explicit `orca gc --orphans` (dry run by default, `--apply`, plan set = apply set, idempotent,
backup before change) **and** an automatic reclaim of terminal orphans with a **default TTL of 30 days**, with no person
token. #658's retired-lock removal is already on `main` (`removeRetiredLocks`, `src/service/serviceLock.ts:107,173`)
and is not touched here.

Predecessor: `2026-12-12-orphan-group-inventory-and-reclaim-design.md` (branch `design/670-orphan-inventory-draft`). Its
reclaim half was rejected by independent review for four blocking classes: **retained accounting**, **projections**,
**shared snapshots/artifacts**, **locks and in-flight state**. Its Slot A (read-only details, `doctor --storage`) shipped
(`src/control/orphans.ts`, `src/commands/doctor.ts:200-249`). §2 answers each blocking class explicitly; a reviewer
should check those answers first.

## 1. What exists on `main @ ae7ca3a63` (measured)

- **No code deletes a group.** `rg "DELETE FROM groups" src` is empty. `project remove` archives groups (optionally) and
  drops the projects-file entry; it never deletes rows (`src/panel/projectGroups.ts`, `src/commands/local/removeProject.ts`).
- **Orphan classifier**: `readInventory` (`src/control/orphans.ts:68`) — a group is an orphan when its repoId
  (`plan.repoId → requirement.repoId → projectKey`) is not a `controlRepoKey` of a `projects` or `multiDirProjects`
  entry of the projects file. Unplaceable bodies (unparseable, non-object, no repoId, invalid archive mark) are typed.
  A missing/invalid projects file refuses (`control-projects-file-invalid`), never "everything is an orphan".
- **Terminal** in today's schema is exactly the group body's archive mark `archived: {at, actor, kind?: "closed"}`
  (`src/control/archivedMark.ts`). There is no `Failed` group state; the group status enum is
  `clarifying|draft|ready|running|review|done|blocked`. The ledger's "Archived/Closed/Failed" maps to the mark's two kinds.
- **Hold**: no per-group "keep forever" concept exists. (`group_orchestration.mode = "hold"` means "do not auto-start",
  a different thing, and is not reused.)
- **Schema** (fresh store via `openControlStore`, scratch script, schemaVersion 28): 60 tables, 42 FK edges, all
  `NO ACTION`, `foreign_keys=ON` on every writable open (`src/control/store.ts:108`). Parents: `groups` ← 22 edges /
  21 tables; `runs` ← 8; `flow_runs` ← 7; `flow_messages` ← 2; `handoff_requests` ← 1; `plan_library` ← 1;
  `schedules` ← 1. No-FK group/run columns: `commands.group_id`, `usage_ledger.group_id/run_id`,
  `recovery_blockers.*`, `scheduler_wakes.group_id`, `handoff_requests.run_id`, `base_check_results.*`,
  `schedule_fires.group_id/flow_run_id`, `acceptance_failure_baselines.group_id/run_id`.
- **Retention contract**: `ARTIFACT_HOLDER_TABLES` (`src/control/artifactReclaim.ts:74`) classes every table
  `kept | capped | pruned-field | owner-deletes | state`; `tests/control/artifactReclaim.test.ts:270` fails when a
  `DELETE FROM` names a `kept` table. `groups`, `runs` and most group/run-owned tables are `kept` today.
- **Group write boundary**: every in-process `groups` write goes through `src/control/groupWrites.ts` and is journaled;
  `tests/control/groupWriteBoundary.test.ts` pins it. Delta readers (`readProjectionChanges`,
  `src/control/projectionJournal.ts:81`; open cursor, terminal counts `src/control/terminalCounts.ts:195`) learn of a
  change only through `projection_journal`, whose rows FK to `groups` — a deleted group cannot be journaled.
- **Derived projections** already tolerate group deletion: the membership v1 trigger `derived_group_membership_delete`
  (`src/control/groupMembershipSchema.ts:21`) and the terminal-count sweep (`advanceTerminalLanes`,
  `src/control/terminalCounts.ts`).
- **Existing reclaimers to reuse, not fork**: `gcControl`/`basicSkip` (`src/control/gc.ts`) for run trees and
  workspaces (no `--force`, dirty = skip); the artifact planner (`readUniverse`, `keysIn`, `prescanArtifactContents`,
  `applyArtifactReclaim` under the admission gate, `src/control/webService.ts:589`, route `POST gc/artifacts`,
  `src/panel/controlSocket.ts:75`); `pruneOwnBackups` (`src/control/backupRetention.ts`); the daily record-prune step
  (`recordPruneStep`, called once per driver round at `src/control/executionDriver.ts:2429`, enabled by the panel at
  `src/panel/controlAssembly.ts:442`, pass state in `meta`).
- **Doctor**: `orca doctor --storage` already has `orphan-groups` (warn) and `control-references`
  (`PRAGMA foreign_key_check`, fail on a violation) (`src/commands/doctor.ts:200-249`). Criterion 4 is met by the
  existing check; this design reuses it and adds nothing to doctor except one line (§7).

## 2. Answers to the predecessor's blocking classes

1. **Retained accounting.** `usage_ledger` (spend) and `commands` (command audit) are **kept, not deleted**. Neither has
   an FK, each row carries its own `repo_id`/scope, so spend totals, period caps and audit stay byte-identical. They
   become *retained history* naming a group that no longer exists; that is legal and is recorded in the pass log
   (§6). Same for `base_check_results`, `acceptance_*_baselines`, delivered `scheduler_wakes`, delivered or record-kind
   `outbox` rows, and settled `schedule_fires`.
2. **Projections.** The delete happens only in `groupWrites.ts` (new `deleteGroupsInTransaction`), which also
   **invalidates the journal**: `change_seq := N+1`, all journal rows deleted, `oldest_retained_seq := N+2`. Every
   cursor `since ≤ N` then reads `resetRequired` (`since < oldest−1`), the terminal-count cache sees `!covered`, and
   the open-groups cursor answers a reset. The next ordinary write sets `oldest` back to `MIN(change_seq)` as today.
   Cost: one full summary per client after a pass that deleted something; passes are at most daily.
3. **Shared snapshots and artifacts.** One reference scan (the artifact holder scan, extended with the selected set's
   keys) runs before any deletion. A selected group is **held** when any row outside the deletion set — other than the
   retained-history classes in (1) — or any held artifact's contents names one of its keys: group id, run ids, flow run
   ids, `execution_snapshots` hashes. Artifacts are reclaimed **before** the rows by the existing artifact apply scoped
   to the selected set (exclusive only; shared artifacts stay). This order matters: after the rows are gone, an
   artifact nothing names is never eligible under today's artifact rule, so rows-first would leak it for good.
4. **Locks and in-flight state.** All deletion runs in the panel (the store owner), never in the CLI: file removal
   outside the gate, then the row transaction inside the driver's admitted write (`write(deps, …)`) or the admission
   gate (explicit apply). The row transaction **re-checks the whole predicate** per group against current rows and a
   freshly read projects file; a group whose revision changed since the plan is skipped (`changed-since-plan`). A
   draining/closing panel refuses before starting, as `recordPruneStep` does.

## 3. Definitions and invariants

**Registered keys** `R` = `controlRepoKey` of every `projects[].id` and `multiDirProjects[].id` in the panel's projects
file **∪** every repo the running panel still has mounted (a project removed while mounted stays until restart). A
missing/invalid projects file ⇒ the pass does nothing (`projects-file-invalid` recorded).

**Orphan predicate** (pure function of rows, `R`, settings and `now`; one implementation shared by dry run, explicit
apply and automatic pass). Group `g` is **eligible** iff all hold:

1. `g`'s body parses to an object with a repoId and a valid archive mark (unplaceable ⇒ never eligible);
2. repoId ∉ `R`;
3. `g` is terminal: archive mark present (either kind);
4. age: `now − max(archived.at, lastActivity.at, seenAt?) ≥ ttl`, where `lastActivity` is the existing
   `readOrphanDetails` maximum (activity, run endedAt, usage applied_at>0, archived) and `seenAt` (automatic pass only)
   is when the automatic pass first saw `g` as an orphan (§5.2);
5. not held: `g ∉ settings.orphanReclaim.hold` (§5.3);
6. no live state: no `runs.active=1`; every run passes `gc.basicSkip` (terminal state, `cleanedUp` unless
   `--include-uncleaned`, no publish/acceptance pending); no `stop_intents`, `recovery_blockers`, `spend_cap_blocks`,
   undelivered `scheduler_wakes`, undelivered queue-kind `outbox` row, or `schedule_fires` in a live outcome naming it;
7. closure: no reference from outside the selected set `S` (§2.3). Computed as a fixpoint: start from all groups passing
   1–6, drop any with an outside reference, repeat until stable. Group edges and flow parent/child pairs whose both ends
   are in `S` are deleted together; one live end holds both.

**Invariants**

- I1. Active, unarchived, still-registered, held, or unplaceable groups are never deleted (any path).
- I2. Rows are deleted only after every file their runs own (run tree, workspace, attempt-worktree registration,
  exclusive artifact) is gone. A file that cannot be removed (dirty worktree, unreadable repository, incomplete artifact
  scan) holds the group; the rows stay, and the next pass retries. A crash between file and row steps leaves a group that
  is still eligible: the next pass completes it (idempotent, no leak).
- I3. One row transaction per batch, `foreign_keys=ON`, no `defer_foreign_keys`, no FK-off. A missed child table makes
  the `DELETE` fail and the batch rolls back (fail loud).
- I4. A control-DB backup precedes the first row deletion of every pass that deletes anything (§5.4).
- I5. Plan set = apply set for an unchanged store; the explicit apply never deletes a group the person's dry run did
  not list (§4.2).
- I6. `project remove`, `gc` without `--orphans`, and `gc --include-artifacts` behave exactly as today.
- I7. No new loop or timer: the automatic part is one step in the existing driver round, next to `recordPruneStep`.

## 4. Explicit: `orca gc --orphans`

### 4.1 Surface

`orca gc --orphans [--older-than <days>] [--include-uncleaned] [--group <id>] [--apply] [--json]`

- `--older-than` defaults to 30 and is the TTL of predicate 4 **without** `seenAt` (the person is acting now);
  `--older-than 0` is allowed. `--group` narrows `S` to that group's closure (refused if the closure needs a group
  outside it: `orphan-closure-outside-scope`).
- Dry run (default): local, read-only (`DatabaseSync` readOnly + `busy_timeout`), no panel needed, same planner. Prints
  planned groups (id, repoId, archived kind/at, runs, rows by table, run-tree/workspace/artifact bytes), skipped groups
  by reason with the action that clears each, retained-history row counts that will stay, the FK repair section (§4.3)
  and the last automatic pass (§6).
- `--orphans` composes with nothing else in one call (`--include-artifacts`/`--include-records` refused alongside), so
  the output and the apply route stay single-purpose.
- `--apply`: refused over MCP and under the dispatched-run marker (same text shape as `gc --include-artifacts --apply`);
  then `POST gc/orphans` to the panel; `panel-not-running` if none. No person token (owner ruling).

### 4.2 Plan set = apply set

The CLI computes the dry-run plan first and sends `expect: [{groupId, revision}]` with the options. The panel
re-plans under the gate and applies **`plan ∩ expect`** (matching id and revision). Groups in the panel plan but not in
`expect` are reported `not-in-dry-run` and untouched; groups in `expect` that no longer qualify are reported with their
current reason. On an unchanged store the two sets are equal (criterion test). A second `--apply` plans nothing and
exits 0 (idempotent).

### 4.3 FK-violation repair (#666)

`PRAGMA foreign_key_check` rows in **`usage_events` only** (a usage event whose run row is absent can never be applied
to the ledger; `usageLedger.ts` reads events only by an existing run) are planned under `fkRepair` and deleted by the
explicit apply after the backup. Every other violation is listed as `not-repaired` and stays a `doctor --storage` fail
with its existing "inspect" fix. The automatic pass never repairs FK violations.

## 5. Automatic reclaim

### 5.1 Trigger and bounds

- One call per driver round, after `recordPruneStep` (`executionDriver.ts:2429`), enabled by a deps flag the panel
  assembly sets (as `recordPrune: true`, `controlAssembly.ts:442`); absent in tests unless a test opts in.
- Pass cadence: a pass opens only when the last pass completed ≥ 24 h ago. Opening a pass is the cheap step: one scan
  of `groups` bodies + the projects file + aggregate SQL for live state. If nothing is eligible the pass closes with no
  backup and no scan.
- If something is eligible: backup (once per pass), then **one batch per round** of at most `ORPHAN_RECLAIM_BATCH = 10`
  groups: reference/artifact scan → file removal → row transaction. Pass limit `ORPHAN_RECLAIM_PASS_LIMIT = 200` groups;
  the rest waits for the next day. Never counted as driver progress. Failures are recorded in the pass state and one
  stderr line, never thrown into the round (as `recordPruneStep`).
- Cost model to **measure in the plan** (not measured in this phase): on a synthetic store with 250 groups (200 archived
  orphans), ≥ 2 000 artifacts and ≥ 20 000 activity rows, record (a) the opening scan, (b) the reference + artifact scan,
  (c) `VACUUM INTO`, (d) one batch's row transaction — each with repeat count and spread. Stop rule: if (a) exceeds
  50 ms p50 or (b)/(c) exceed 2 s p50, the plan escalates before wiring the automatic step.

### 5.2 Orphan grace (`seenAt`)

The automatic pass records, in `meta` key `orphanReclaimSeen`, `{groupId: firstSeenAt}` for every orphan it observes,
and removes entries for groups no longer orphan or gone. Predicate 4 then counts from `max(archived.at, lastActivity,
seenAt)`. Reason: a group archived a year ago in a project removed today would otherwise be deleted by the next pass;
with `seenAt`, removing a project always leaves a full TTL to notice and re-add it. On upgrade, the 17 existing orphans
of #664 are first seen on the first pass and become eligible 30 days later; `orca gc --orphans --apply` reclaims them
now.

### 5.3 Configuration

Orchestration settings (`settingsSchema`, `src/control/orchestration.ts`), new optional field
`orphanReclaim: { ttlDays?: integer 1..3650 | "off", hold?: string[] (≤ 256 group ids) }`.

- Absent ⇒ **on, 30 days** (owner ruling). This deliberately differs from `recordPrune` (absent ⇒ off).
- `orca orchestration set --orphan-reclaim <days|off>`; `--orphan-hold <groupId>` / `--orphan-unhold <groupId>`.
- `off` stops the automatic pass entirely; explicit `gc --orphans` still works. Holds apply to both paths.

### 5.4 Backup

`VACUUM INTO <stateDir>/control.sqlite.pre-orphan-gc-<epoch ms>[-n]`, mode 0600, taken on the panel's connection
outside any transaction, before the first row deletion of a pass (automatic) or of an apply (explicit). A failed backup
aborts the pass: nothing is deleted, the failure is recorded. `pruneOwnBackups` gains kind `orphan-gc` (keep 3, the
same name rule), run after the pass's last batch commits.

Why a backup on every automatic pass that deletes: the rows are the only copy of the group's history (files are not
backed up, exactly as `gc` and `gc --include-artifacts` do not back up what they remove). The cost is one consistent
copy per day at most, and only on days that reclaim something; (c) above measures it. Residue on failure: a backup file
in `stateDir` (rotated by the next successful pass), removed run trees/artifacts of groups whose rows remain (the next
pass completes them, I2).

External writers (Rule 17): the backup file (above); run trees/workspaces under `<stateDir>.runs|.workspaces` and git
worktree registrations in target repositories (as `gc` today); artifact directories under `<stateDir>/artifacts` (as
`gc --include-artifacts` today). All are under the redirectable state directory or the registered target repository;
tests use temp roots only.

## 6. Deletion order and audit

Per batch, after the files are gone, in one transaction (`deleteGroupsInTransaction` in `groupWrites.ts`):

1. flow children of `S`'s flows: `flow_feedback`, `flow_decisions`, `effect_records`, `rerun_plans`, `step_heads`,
   `step_executions`, `flow_messages`, then `flow_runs`;
2. `handoff_request_joins` whose `request_id` is selected, then `handoff_requests`;
3. run children: `attempt_evidence`, `checkpoints`, `context_latches`, `context_observations`, `usage_events`,
   `funded_allowances`, `pending_decisions`, `work_grant_top_ups`;
4. group children: `activity`, `budget_proposals`, `estimates`, `execution_snapshots`, `flagged_decisions`,
   `group_edges` (both ends in `S`), `group_orchestration`, `projection_journal`, `requirement_drafts`,
   `requirement_rounds`, `token_policies`, `work_items`; then `runs`; then `groups`;
5. journal invalidation (§2.2); pass log append.

The FK children of `groups`/`runs`/`flow_runs`/`flow_messages`/`handoff_requests` in a fresh store are partitioned
into exactly two lists: **deleted** (steps 1–4) and **hold-if-present** (`stop_intents`, `spend_cap_blocks`: live
state, predicate 6). A structural test asserts the union equals the FK graph of a fresh store's `sqlite_master`, so a
future FK table that is in neither list fails it. `step_executions.child_group_id` is covered by the closure (a child
in `S` requires its parent flow's group in `S`, whose steps go in step 1). `ARTIFACT_HOLDER_TABLES` gains a retention
class `orphan-reclaim` ("kept for the group's life; deleted only by orphan reclaim of a terminal orphan") for every
table in steps 1–4 that is `kept` today; `kept` keeps its meaning and its test.

**Audit.** `meta` key `orphanReclaimLog`: the last 20 passes, each `{startedAt, completedAt, trigger: "auto"|"explicit",
ttlDays, backup, groups: [{groupId, repoId, archivedAt, runs, rows}], held: {reason: count}, residue, failure?}`. The
group ids and repoIds are the durable record that a retained `commands`/`usage_ledger` row names a reclaimed group.
Surfaces: `orca gc --orphans` (last pass + next eligible date per orphan), `orca doctor --storage`'s existing
`orphan-groups` line gains "N eligible for automatic reclaim on <date>" (warn stays warn), one stderr line per pass.
No migration and no tombstone table in this slice (§9 Q5).

## 7. Out of scope

`deletion_requested_at`/finalizers (criterion 7 moved them out); a reconcile controller; `retired-lock` (#658, done);
any change to `project remove`; reclaiming unarchived orphans (the dry run tells the person to archive them); no-FK
dangling census; VACUUM of the main file (record prune's `incremental_vacuum` already returns pages in INCREMENTAL
stores; the row transaction calls `PRAGMA incremental_vacuum` the same way).

## 8. Failing observations (each a test; the mutation that must turn it red)

1. Predicate table: registered, open, active run, non-terminal run, `cleanedUp=false`, stop intent, recovery blocker,
   undelivered wake, undelivered queue outbox, live schedule fire, held, unplaceable, too young — each ineligible with
   its reason; the clean terminal orphan eligible. Mutation: drop any one guard → its row red.
2. Projects file missing/invalid ⇒ zero eligible, pass records `projects-file-invalid`. Mutation: treat missing as
   empty registry → red.
3. Mounted-but-removed repo is registered. Mutation: use the file only → red.
4. Closure: an edge or flow child to a live group holds both; a pair both in `S` is deleted together. Mutation: skip
   the fixpoint → red.
5. Shared snapshot: a live run naming an `execution_snapshots` hash owned by `S` holds the group. Mutation: drop
   snapshot hashes from the scan index → red (FK would not catch this: no FK on the hash).
6. Retained history: `commands`/`usage_ledger` rows of `S` survive byte-identical; spend totals before = after.
   Mutation: add them to the delete list → red.
7. Order: with a dirty worktree, the group's rows remain and the reason is `worktree-dirty`. Mutation: delete rows
   before files → red. Crash injection between files and rows, then a second pass completes. Mutation: rows-first →
   orphaned artifact directory left (red).
8. FK completeness: delete list == FK children of a fresh store's `sqlite_master`. Mutation: remove one table from the
   list → both the structural test and the apply (FK error, rollback) red.
9. Journal: a delta reader with `since=N` gets `resetRequired` after a reclaim, and the deleted group is absent from
   its next summary; terminal counts drop. Mutation: skip invalidation → reader still lists the group (red).
10. Plan = apply: dry run then apply on an unchanged store → identical id sets; a group added after the dry run is
    `not-in-dry-run`; a second apply plans nothing. Mutation: apply the panel's plan without `expect` → red.
11. Backup: present, 0600, opens, contains the deleted rows; a failing backup deletes nothing. Mutation: backup after
    delete or ignore its failure → red.
12. Automatic cadence: no pass within 24 h of the last; `off` never opens; absent setting = 30 days; `seenAt` delays a
    long-archived group just orphaned. Mutation: count age from `archived.at` only → red.
13. Batch bound: 25 eligible groups ⇒ 10, 10, 5 across rounds with one backup. Mutation: one unbounded batch → red.
14. FK repair: an orphan `usage_events` row is planned and removed by the explicit apply; a violation in another table
    is `not-repaired`; the automatic pass repairs nothing. Mutation: repair all tables, or repair in auto → red.
15. Regression: `project remove` tests, `gc` without `--orphans`, `gc --include-artifacts` unchanged;
    `groupWriteBoundary` and the `kept`-table DELETE test stay green with only the new owner/class.

Gate: `npm test -- --base <branch point>` (Rule 18); criteria 8 and 15 also run `tests/control tests/commands`
(ledger criterion 8).

## 9. Questions for a human ruling (recommendation first; the plan proceeds on the recommendation if unanswered)

- Q1. Per-group hold: settings list `orphanReclaim.hold` (recommended; no body/terminal-gate change) vs. no hold verb
  (re-adding the project or unarchiving are the only holds).
- Q2. Keep `commands` and `usage_ledger` rows as retained history (recommended) vs. delete them with the group.
- Q3. `seenAt` grace for the automatic pass (recommended) vs. TTL from archive time only.
- Q4. FK repair limited to `usage_events`, explicit only (recommended).
- Q5. Audit in a capped `meta` log, no migration (recommended) vs. a permanent `reclaimed_groups` tombstone table
  (needs a schema migration; lets doctor classify dangling no-FK references).
- Q6. The automatic pass also removes run trees, workspaces and exclusive artifacts of the groups it reclaims —
  today `gc --include-artifacts --apply` is a person's act. Required by I2 (otherwise artifacts leak permanently).
  Recommended: accept, as part of the 2026-12-18 "no person token" ruling.
- Q7. Explicit `--apply` refuses MCP and dispatched runs (recommended, consistent with `gc --include-artifacts`).
