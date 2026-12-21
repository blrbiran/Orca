# Orphan group reclaim: explicit `gc --orphans` and automatic TTL (#670) — design

Status: **Revision 2 (2026-12-18), after independent review (approve-with-changes); pending re-review. No plan or code
is authorized by this document.** Author: Orca agent session, 2026-12-18, worktree `feat/orphan-gc-670` branched from
local `main @ ae7ca3a63`.

> **Revision 2 governs.** The Revision 1 text below is kept as written (Rule 13). The appended sections "Revision 2"
> and "Review dispositions" replace it wherever they disagree; each Revision 2 item names the §/item it replaces.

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

---

# Revision 2 (normative where it differs from Revision 1)

Appended 2026-12-18 after the independent review. Each item names what it replaces. Evidence was re-read at
`main @ ae7ca3a63` for every finding before acting (file:line given per item).

## R2.1 Registry `R` per panel mode (replaces §3 "Registered keys"; B1)

The panel runs in one of two control modes (`src/panel/panelArgs.ts:122-133`, `src/panel/controlOptions.ts:130-137`):

- **file mode** (`orca panel`, projects file): `R` = `controlRepoKey` of every `projects[].id` and
  `multiDirProjects[].id` in **the projects file this panel process booted with** (its `projectsFile` path, re-read at
  each pass) ∪ every repo the process still has mounted. Never `projectsFilePath(env)` of the caller.
- **`--repo key=path` mode**: the `--repo` list is per boot and partial (another boot may name other keys against the
  same state directory). `R` is **not authoritative**: the automatic pass records `registry-not-authoritative` and does
  nothing; explicit `gc --orphans --apply` is refused with the same code.
- **no control** (`--no-control`): nothing runs.

The automatic pass, when it opens in file mode, writes `meta.orphanReclaimRegistry = {mode: "file", path}`. The local
dry run uses that file **only** when the key is present and names a readable file; otherwise it refuses
`registry-source-unknown` ("start the panel in file mode once, or run with the panel up"). Both the dry run and the apply
print the registry mode and path they used. A registry that cannot be read or parsed: the pass does nothing and neither
records nor clears `seenAt` (R2.11).

Failing observations: (a) file mode with `ORCA_PROJECTS_FILE` of the CLI pointing elsewhere — the panel's file wins;
mutation `projectsFilePath(env)` → red. (b) `--repo` mode — pass records `registry-not-authoritative`, deletes nothing;
mutation: treat the `--repo` list as `R` → red. (c) dry run with no `orphanReclaimRegistry` → refused.

## R2.2 Owner resolution (replaces predicate 1–2 and the classifier reuse in §1/§3; B2)

New pure function `groupOwnerKey(body, flowRunOf)` returns a registry key, or `null` (unplaceable,
`owner-unresolvable`):

1. multi-directory group (`multiDirOf(body)` non-null): the multi project's id;
2. flow group (`body.flow`, parent or child): the flow block's `projectId` (`src/flow/parent.ts:53`), else the flow
   run's `workspace.projectId` (`src/flow/childPort.ts:217`); a vault-only flow with neither → `null`;
3. dir group (`dirWorkspaceOf(body)` non-null, `src/control/dirGroup.ts:40-43`): its workspace's project id; if the
   frozen workspace names none → `null`;
4. otherwise `plan.repoId → requirement.repoId → projectKey` as today;
5. any result beginning `flow-vault-` (`src/flow/groups.ts:28`) or not shaped as a registry key → `null`.

`null` is unplaceable and never eligible. `readInventory` (`src/control/orphans.ts:68`) switches to this resolver, so
`group orphans`, `group orphans --details` and `doctor --storage`'s `orphan-groups` stop reporting registered flow/dir
groups as orphans (an existing false positive the reviewer found). This changes the default `orca-orphan-groups-v1`
list for stores with flow/dir groups; it is a bug fix and the pinned body test is updated with a note naming this
section. Observation: a registered project's flow parent, flow child, dir group and multi-dir group are not orphans;
mutation: drop any one branch → red.

## R2.3 Predicate 6 additions (S1)

Also ineligible while any run of the group: has `unknown.work` or `unknown.handoff` true; has a `usage_events` row with
`seq > highWater` (the `groupUsageUnknown` rule, `src/control/budget.ts:75`); or has a `funded_allowances` row with
unknown usage (counted by `committedTokens`, `src/control/spendCaps.ts:31`). Observation 6 is extended: before and
after a reclaim, `usedTokens`/period caps, `committedTokens` and the usage view's counts are byte-identical for
registered scopes; mutation: drop the unknown-usage guard on a fixture with an unknown run → `committedTokens` differs.

## R2.4 Self-holding meta and settings (S2)

`meta` rows whose key starts with `orphanReclaim` and the `orphanReclaim.hold` list inside `orchestration_settings` are
skipped by both the artifact holder scan (`readUniverse`/holder pass, `src/control/artifactReclaim.ts:244-276`, global
holders `:107-108`) and the orphan reference scan; otherwise the pass's own bookkeeping would hold every group it names.
Consequence stated: a hold entry does not by itself hold artifacts; a held group's artifacts are kept because the
held group is live for the artifact planner (it is excluded from `S`, so nothing it owns retires through this pass) —
ordinary `gc --include-artifacts` on an archived held group behaves as today. Observations: a group named only in
`orphanReclaimSeen` is still reclaimable (mutation: scan meta → red); a held group is not in `S` (mutation: ignore hold
→ red).

## R2.5 Repository absent vs unreadable (S3)

`gc` today skips a workspace whose candidate repository is unreadable (`src/control/gc.ts:315-327`), which under the
#664 shape (repositories under a cleared `/private/tmp`) holds forever. Define **absent**: `lstat(repoPath)` is
`ENOENT`, the workspace's `.git` file points to a gitdir that is also `ENOENT`, and the path is not under `/Volumes/`
(an unmounted volume reads as `ENOENT` too; there it stays *unreadable*). For the selected set only, an absent
repository makes the workspace a plain directory: it is removed with `rm` (no registration exists to clean). Anything
else is unreadable and holds the group (`repository-unreadable`). Observation: the #664 fixture (target repo deleted,
workspace `.git` pointing into it) reclaims; the same under `/Volumes/<missing>/…` holds; mutation: treat unreadable as
absent → the volume case red.

## R2.6 Serialisation, re-check, ages (S4)

- One in-process async mutex serialises the automatic batch, `POST gc/orphans`, and `POST gc/artifacts`.
- Immediately before each group's file step, under the admission gate: re-read the group (revision equal to the
  plan's), re-read `R`, re-evaluate the full predicate. A group that fails is skipped (`changed-since-plan`).
- Loss bound: if a person re-registers the project after that check and before the row commit, the files of at most one
  batch (≤ 10 groups) are lost; those files are already eligible for ordinary `gc`/`gc --include-artifacts` (archived,
  older than the TTL), so no data outside existing retention policy is exposed. The rows then stay (re-check at the row
  transaction) and the group is live again.
- File and artifact planning for the selected set use `olderThanDays: 0`, `keepLast: 0`: the group predicate already
  applied the age (otherwise `gc.ts:299`'s mtime and the artifact planner's `group-ended-recently` re-impose a second
  age and leave groups half-reclaimed).

## R2.7 Row predicates per table (S5)

Key sets: `S` groups, `R(S)` their runs, `F(S)` their flow runs, `H(S)` their handoff requests (`handoff_requests` whose
`group_id ∈ S` or `run_id ∈ R(S)`). A row of a table in the delete list is deleted iff **any** of its owner columns is in
the matching key set. If a row has one owner column inside and another outside (`pending_decisions`,
`funded_allowances`, `work_grant_top_ups`, `flagged_decisions`, `group_edges`, `step_executions.child_group_id`,
`handoff_request_joins`), it is an **outside reference** and holds the group (predicate 7), never a partial delete.
`handoff_request_joins.joined_request_id` (no FK; global holder `artifactReclaim.ts:105`) is included: a join from a
request outside `H(S)` naming one inside holds. Observation per two-owner table; mutation: delete-by-first-owner → red.

## R2.8 Literal delete statements (S6)

Each delete is a literal `DELETE FROM <table> WHERE …` string per table in one module, so
`tests/control/artifactReclaim.test.ts:278`'s scan sees every table. The tables move to the new retention class
`orphan-reclaim`; the test is extended: a `DELETE FROM` naming a table that is `kept` fails as today, and the module's
exported delete list must equal the set of tables classed `orphan-reclaim`. Mutation: reclass one deleted table as
`kept` → red; add a table to the list without reclassing → red.

## R2.9 Cost and where work runs (replaces §5.1 bounds; S7)

- The driver round never awaits orphan work: when a pass is due and none is in flight, the round starts it as a
  detached task holding the R2.6 mutex and returns; later rounds see it in flight and skip. Round latency is unchanged.
- Per pass: one full reference scan (rows + artifact contents; contents prescanned async as `reclaimArtifacts` does) at
  pass open, outside the gate. Per batch, inside the gate, the re-verification is the R2.6 predicate re-check plus a
  synchronous **row** re-scan of every holder table (no artifact contents). Budget: the row re-scan must measure
  ≤ 200 ms p50 on the synthetic store (250 groups, ≥ 20 000 activity rows); if it does not, a pass runs a single batch
  (scan cost then occurs once per day) and the plan reports it.
- Measured in the plan (repeat ≥ 5, spread reported): opening scan, full scan, row re-scan, file/worktree removal per
  batch, the row transaction with export (R2.10). Stop rule of §5.1 stays for the opening and full scans.

## R2.10 Backup = per-pass export of deleted rows (replaces §5.4; S8)

Decision with evidence: a whole-store copy (`VACUUM INTO`, as `backupControlDb`, `src/control/profileCarryOver.ts:50-63`)
costs the store's size per pass and keep-3 rotation would discard copies younger than the TTL on busy weeks; an export
of exactly the deleted rows costs what is deleted, restores per group, and can be kept as long as needed. So:

- Before `BEGIN`, `ATTACH` a new file `<stateDir>/orphan-reclaim/<passStartedAt>-<n>.sqlite` (directory 0700, file
  0600, created through a 0700 staging directory and renamed, as `backupControlDb` does) holding `CREATE TABLE`
  statements copied from `sqlite_master` for every table in the delete list. Inside the same transaction, every
  `DELETE` is preceded by `INSERT INTO exp.<table> SELECT * FROM main.<table> WHERE <same predicate>`; the commit is
  atomic across both files (journal_mode DELETE). `DETACH` after commit. A failed attach/insert rolls back: nothing is
  deleted.
- Retention: exports are kept for `max(ttlDays, 30)` days after their pass, then removed by the next pass; only names
  the pass writes are candidates (same rule as `backupRetention.ts`).
- Restore is a documented manual procedure in this slice (`INSERT` back per table in reverse order with FKs on); a
  restore command is out of scope. Files removed by the pass are not exported (as `gc` today).
- Rule 17 registration: path `<stateDir>/orphan-reclaim/*` (redirectable via the state directory), trigger: each row
  batch; residue on failure: an empty or partial export file whose transaction rolled back (removed by the next pass).

Observation: export present with 0600, contains exactly the deleted rows, round-trips back into a store with FKs on;
an injected attach failure deletes nothing. Mutation: export after delete, or ignore its failure → red.

## R2.11 Registry-shrink guard and grace counting (S11; refines §5.2)

- `orphanReclaimSeen` entries are `{firstSeenAt, passes}`; `passes` counts completed daily passes that saw the group
  orphaned. Automatic eligibility needs wall-clock ≥ TTL **and** `passes ≥ 3`.
- If the number of groups newly orphaned since the previous completed pass exceeds `max(5, 20 %)` of all groups, the
  pass refuses `registry-shrank`: it records the refusal and does **not** add or advance `seenAt`. The refusal shows in
  `gc --orphans` and the doctor line; it clears when the registry returns, or a person runs the explicit apply.
- Invalid/unreadable registry: neither records nor clears `seenAt`.

Observations: removing two of three projects at once → `registry-shrank`, `seenAt` unchanged; mutation: drop the guard
→ red. A group seen for 31 days but in 2 passes is not eligible; mutation: wall-clock only → red.

## R2.12 Durable record (replaces §6 "Audit"; S9)

- Uncapped compact record: one `meta` row per pass, key `orphanReclaimed:<passStartedAt>`, value
  `[[groupId, repoId, archivedAt, reclaimedAt], …]` (≤ 200 entries per pass by the pass limit, so each row is bounded).
  Never pruned.
- Detail log: `orphanReclaimLog`, last 20 passes (as §6), each entry ≤ 8 KiB (group lists truncated to the compact
  record's key), including FK-repair token totals (R2.14).
- Both are excluded from the scans (R2.4).

## R2.13 Readers after deletion (replaces §2.2; S10)

No journal invalidation (it would raise `resetRequired`, shown as a danger banner, `web/src/ControlPanel.tsx:377`).
Instead the commit advances `projection_state.change_seq` by one (no journal row; a deleted group cannot hold one) and
appends `{changeSeq, groupIds}` to an in-process **removed-groups list** of the store (bounded by the same 64-change
window as the journal; a cursor older than the window gets the ordinary reset, as today). Readers:

- open-groups (`src/panel/controlApi.ts:411`): only terminal groups are deleted, so the open set does not change;
  `removedGroupIds` additionally includes listed ids newer than the cursor (harmless); no banner.
- terminal counts (`src/control/terminalCounts.ts:200-212`): the changed-id list is the journal ids ∪ listed removed
  ids; its `LEFT JOIN` already takes `live=0` and subtracts. Visible effect: the archived/closed chip drops by N.
- full summary delta (`GET /summary?sinceChangeSeq`, `web/src/controlState.ts:224-238`): gains `removedGroupIds` from
  the same list; the web client drops those cards. Visible effect: the archived cards disappear, no banner. The web
  change is part of the plan.
- a process restart changes the epoch, which already makes every cursor reset; the in-process list needs no
  persistence.

Observation: a delta reader at `since=N` gets the reclaimed id in `removedGroupIds`, `resetRequired` false; terminal
counts drop; mutation: skip the list → reader still shows the card (red).

## R2.14 Adopted rulings and nits

- §9 Q1–Q7: recommendations adopted (reviewer concurred). Q4 addition: the explicit FK repair records, per repaired
  `usage_events` row, its run id, seq and token totals in the pass log.
- N1: criterion 4 maps to the existing `control-references` check (`src/commands/doctor.ts:223`); nothing added.
- N2: the dry run names hold reason `shared-snapshot` for R2.7/§2.3 snapshot holds.
- N3: `estimateHistory` medians are per repository (`src/control/estimateHistory.ts:5-49`); reclaimed groups belong to
  unregistered repositories, so registered repositories' medians are unchanged; a project re-added after reclaim starts
  with the remaining history only.
- N4: a hold entry naming a missing group id is accepted and reported (`hold-target-missing`), never an error.
- N5: `expect.revision` only marks what the person saw; the guard is the re-plan and the R2.6 re-check.
- N6: log size bound stated in R2.12.

# Review dispositions (independent review of Revision 1, 2026-12-18)

| finding | verified | disposition |
| --- | --- | --- |
| B1 registry undefined in `--repo` mode | yes: `orphans.ts:106-112` reads `projectsFilePath(env)`; `panelArgs.ts:122-133` | fixed, R2.1 (automatic pass and apply refused in `--repo` mode) |
| B2 flow/dir groups use `flow-vault-*` | yes: `childPort.ts:217`, `dirGroup.ts:40-43`, `groups.ts:28` | fixed, R2.2; existing orphan diagnostics share the fix |
| S1 unknown usage | yes: `budget.ts:75`, `spendCaps.ts:31` | fixed, R2.3 |
| S2 self-holding meta/settings | yes: meta/orchestration_settings are global holders (`artifactReclaim.ts:107-108`) | fixed, R2.4 |
| S3 absent repository under `/private/tmp` | yes: `gc.ts:315-327` | fixed, R2.5 |
| S4 re-check, mutex, ages | yes: `gc.ts:299` mtime age | fixed, R2.6 |
| S5 two-owner rows, handoff joins | yes: two-owner tables in `ARTIFACT_HOLDER_TABLES` | fixed, R2.7 |
| S6 literal DELETE test | yes: `artifactReclaim.test.ts:278` regex | fixed, R2.8 |
| S7 cost inside the driver round | accepted | fixed, R2.9 (detached task; once-per-pass full scan; 200 ms row re-scan budget) |
| S8 backup writer | accepted; coordinator preference adopted with the evidence in R2.10 | fixed, R2.10 (per-pass row export, kept ≥ TTL) |
| S9 durable record | accepted | fixed, R2.12 |
| S10 reset banner | yes: `ControlPanel.tsx:377` | fixed, R2.13 (in-process removed list, no reset) |
| S11 registry shrink | accepted | fixed, R2.11 |
| N1–N6 | accepted | R2.14 |

---

# Revision 3 (re-review of Revision 2; normative where it differs)

Appended 2026-12-18. Each item was checked against `main @ ae7ca3a63` before acting.

- **R3.1 (R2.1 gap).** `meta.orphanReclaimRegistry = {mode: "file", path}` is written at **every file-mode panel boot**
  (in the control assembly, after the store opens), whatever the `orphanReclaim` setting says, so the explicit dry run
  works with the automatic pass off. A store whose panel only ever ran in `--repo` mode never has the key: it is never
  reclaimable, by either path (`registry-source-unknown` / `registry-not-authoritative`).
- **R3.2 (R2.2 dir groups).** A dir group's frozen workspace is only `{dir, vaultId}` (`src/control/dirGroup.ts:20-27`,
  `src/control/multiGroup.ts:79`), and `plan.repoId` may be a vault id. For a dir group the owner is
  `requirement.repoId` first, then the step-5 rule (`flow-vault-*`/unmappable → `null`). Multi-dir owners and every
  registry comparison go through `controlRepoKey`. `UnplaceableReason` (`src/control/orphans.ts:30`) gains
  `owner-unresolvable`.
- **R3.3 (R2.11 guard).** A fixed share trips on ordinary use (a store with 11 groups). Replace it: the pass stores
  `registryDigest` (sha256 of the sorted `R`). When the digest changes, the automatic pass **records the change and
  deletes nothing** until the same new digest has been seen on 3 consecutive completed passes; then it is accepted as
  the baseline. An explicit apply writes its own `R`'s digest as the accepted baseline (a person acted). Non-terminal
  orphans count toward nothing (they are never eligible); the guard no longer uses a share. `seenAt.passes` still
  requires ≥ 3.
- **R3.4 (R2.5 absent).** Replace the `/Volumes/` prefix rule: canonicalise the repository path to its nearest existing
  ancestor; the repository is **absent** only when the path and the worktree's gitdir are `ENOENT` and that ancestor has
  the same `st_dev` as the state directory (an unmounted volume's mount point does not). The absent rule never applies
  to a run selected through `--include-uncleaned`. The pass log records each removed workspace's bytes.
- **R3.5 (R2.9 detached pass).** Every error in the detached pass is caught into pass state (no unhandled rejection).
  Shutdown aborts through an `AbortSignal` checked between file items, or awaits the current file step; an exit mid-pass
  is covered by I2. Pacing: one batch per driver round; the mutex is released between batches.
- **R3.6 (R2.10 export).** In one synchronous section: `ATTACH` → `BEGIN` → export `INSERT`s **parent-first**
  (`groups`, `runs`, `flow_runs`, `flow_messages`, `handoff_requests`, then children) → `DELETE`s **child-first** →
  `COMMIT` → `DETACH`. The export DDL is copied with its constraints stripped (columns only), so export order never
  fails on an FK. Rule 17 residue adds SQLite's super-journal `control.sqlite-mj*` (multi-database commit). Exports are
  pruned by the explicit apply as well. The export file is created through a 0700 staging directory and renamed, 0600.
- **R3.7 (R2.13 readers).** `readProjectionChanges` (`src/control/projectionJournal.ts:81`) itself returns the removed
  ids (one owner), so its four callers (`src/panel/controlViews.ts:1441`, `:1459`, `src/control/terminalCounts.ts:205`,
  `src/panel/controlOverview.ts:273`) stay consistent. The removal bump applies the same cutoff and
  `oldest_retained_seq` update as `recordInTransaction`, and the in-process removed list keeps only entries with
  `changeSeq ≥ oldest_retained_seq`. Observation: more than 64 bumps with no other write — an old cursor resets, a recent
  one sees the ids. History cursors anchored on a deleted group answer `resetRequired` (`src/panel/controlHistory.ts:109,
  235`); the web terminal walk restarts silently (`web/src/App.tsx:1311`, up to three times), which is accepted.
- **R3.8 (nits).** The default `orca-orphan-groups-v1` list drops groups that become unplaceable under R2.2 (as it
  always dropped unplaceable ones); `--details` lists them, the reference doc says so, and the pinned test is updated.
  One exported constant `ORPHAN_RECLAIM_META_PREFIX` is shared by both scans and tested once.

## Delivery slices (this run)

- **Slice A** — owner resolution (R2.2/R3.2) and the explicit `orca gc --orphans` dry run and panel apply with the row
  export, reference scan, file and artifact steps, removed-id reporting, FK repair, the boot registry record and the
  durable record. No automatic deleter.
- **Slice B** — the automatic pass (settings `orphanReclaim`, hold list, `seenAt`, registry-digest guard, detached
  pass). Not enabled in any build until its guards and tests land.

| finding (re-review) | verified | disposition |
| --- | --- | --- |
| 1 registry key only on auto | yes | R3.1 |
| 2 dir groups' frozen workspace | yes: `dirGroup.ts:20-27` | R3.2 |
| 3 share guard trips on small stores | accepted | R3.3 |
| 4 `/Volumes/` heuristic | accepted | R3.4 |
| 5 detached pass errors/shutdown | accepted | R3.5 |
| 6 export order, super-journal, pruning | accepted | R3.6 |
| 7 one owner for removed ids; >64 bumps | yes: four callers | R3.7 |
| 8 v1 drop, shared prefix constant | accepted | R3.8 |

## R4 Correction (2026-12-19 night, Orca session `720b1b8c`, base `f777f818`): usage events whose run is gone are removed at every writable open; the gc FK repair is retired (supersedes §4.3's repair and "The automatic pass never repairs FK violations", Slice A's "FK repair")

Human ruling 2026-12-19 night (agent recommendation accepted).

**Failing observation (tester, 55th round, #670).** `orca doctor --storage` keeps `control-references: fail` for two
`usage_events` rows whose run is gone; `orca gc --orphans` plans `fkRepair: 2`, the automatic pass never repairs them
(§4.3), so the fail stays until a person runs `orca gc --orphans --apply`.

**Why the design changes.** The control store opens with `PRAGMA foreign_keys=ON` (`src/control/store.ts:108`) and
`usage_events.run_id REFERENCES runs(id)` (`src/control/migrations.ts:23`), so the current code cannot create such a row:
every one is history (rows deleted with enforcement off). §4.3 itself says a usage event without a run "can never be
applied to the ledger" (`usageLedger.ts` reads events only by an existing run). Rows that are garbage by definition and
cannot recur are a one-time repair, not a recurring maintenance step with a plan/expect/apply protocol and a person in
the loop. Orca already has the pattern: `settledHandoffOutboxRepair` (`src/control/migrations.ts`) runs an idempotent
statement at every writable open, without a schema step, so a revert needs no store restore.

**Design.**
- C1. `migrations.ts` exports `orphanUsageEventRepair = DELETE FROM usage_events WHERE NOT EXISTS (SELECT 1 FROM runs
  WHERE runs.id = usage_events.run_id)`; `openControlStore` runs it right after `settledHandoffOutboxRepair`, in the same
  open transaction. Cost: one pass over `usage_events` with a primary-key probe of `runs` per row, at panel open only
  (164 rows on the development store); 0 rows deleted after the first open.
- C2. The gc FK repair is removed: `OrphanPlan.fkRepair`, `OrphanGcResult.fkRepair/fkRepaired`, the `expectFk` apply
  argument and its CLI/web plumbing, and the `usage events whose run is gone` CLI line. `fkViolations` keeps only the
  violations it reports (`notRepaired`, unchanged: listed by `gc --orphans` and failed by `doctor --storage` with their
  "inspect" fix). The panel's `gc/orphans` endpoint still **accepts** an `expectFk` field from an older CLI and ignores
  it (the CLI in the repository and the released panel can differ between `npm run build` and `release use`); nothing
  sends it any more.
- C3. Visible change: `orca gc --orphans --json` loses `fkRepair` (and `fkRepaired` after an apply). Recorded in the
  handoff and reported to the tester.

**Invariants.** I-C1: after a writable open no `usage_events` row lacks its run. I-C2: no row whose run exists is touched.
I-C3: other foreign-key violations are still reported, never repaired.

**Tests (each names its mutation).** T-C1 a store with a usage event whose run is gone (inserted with foreign keys off)
and one whose run exists: after `openControlStore` the first is gone, the second remains, `foreign_key_check` is empty.
Mutation: skip the statement at open. T-C2 the same store opened twice: the second open deletes nothing (idempotent).
T-C3 a non-usage FK violation (e.g. a `work_items` row of a missing group) still appears in `gc --orphans` `notRepaired`
and `doctor --storage` fails it. Mutation: widen the delete to every violating table. T-C4 the socket accepts a body
with `expectFk` and applies as before. Mutation: drop `expectFk` from the accepted keys (400 query-invalid).

**Rollback.** No schema step; an older artifact simply has nothing left to repair.

### R4 review (independent reviewer, same session): 0 blockers, 6 should-fix, 6 nits; all taken. Supersedes the R4 text where it says so.

- R4.1 **Origin.** No Orca writer has ever turned enforcement off (`git log -S"foreign_keys=OFF" -- src` is empty; the only
  `DELETE FROM runs` is `orphanRows.ts:53`, whose child delete runs under enforcement). The rows come from outside writers
  (the `sqlite3` CLI defaults to enforcement off, a hand-restored copy, a test pointed at a real store); their origin is
  unknown. Outside writers can do it again, which is one more reason to repair at every open rather than once.
- R4.2 **Placement.** The statement runs like `settledHandoffOutboxRepair`: in autocommit, after any migration's COMMIT
  (`store.ts`), not inside it; one statement is atomic. Read-only (`inspect`) and `write` maintenance opens return before
  it. Named: a future migration that rebuilds `usage_events` or `runs` under enforcement must run after this repair or
  repeat it.
- R4.3 **Plan.** The statement is `DELETE FROM usage_events WHERE run_id IN (SELECT DISTINCT run_id FROM usage_events
  WHERE run_id NOT IN (SELECT id FROM runs))`: it scans the covering primary-key index of `usage_events` (not the rows
  with their bodies) and probes `runs` once per distinct run (`EXPLAIN QUERY PLAN` on the development store: `SEARCH
  usage_events USING COVERING INDEX`, `SCAN usage_events USING COVERING INDEX` + `USING INDEX sqlite_autoindex_runs_1 FOR
  IN-OPERATOR`; the `NOT EXISTS` form plans `SCAN usage_events`).
- R4.4 **Trace.** §4.3 exported and logged the rows; the open writes one stderr line `orca-control: removed N usage
  events whose run is gone (#670)` when it deletes any (the panel's stderr log keeps it). No export: the rows have no
  owner and can never be applied.
- R4.5 **Compatibility both ways.** The panel's `gc/orphans` answer keeps `fkRepair: []` (always empty) for an older CLI,
  whose `formatOrphanGc` reads `result.fkRepair.length`; nothing new reads it. A malformed `expectFk` still answers 400
  (validation unchanged; the value is ignored). Persisted `orphanReclaimLog` entries keep their historical `fkRepaired`
  field; new entries have none (the field leaves `OrphanGcLogEntry`).
- R4.6 **Texts.** `src/commands/domains/meta.ts` (help) and `skills/orca-control/references/basics.md` stop promising the
  repair; §4.1's mention of "the FK repair section (§4.3)" is superseded. The doctor fix text for a `usage_events → runs`
  violation says it is removed at the panel's next start.
- R4.7 **Tests.** T-C2 is dropped (a second open leaves the same state either way; it cannot fail). T-C3 also opens the
  store and asserts the other violation survives the open. Added: T-C5 an `inspect` open of a store with an orphan event
  succeeds and leaves the row (mutation: run the DELETE before the maintenance return → the read-only open throws);
  T-C6 a migration open (older `schemaVersion`) with an orphan event ends repaired; T-C4 also asserts a malformed
  `expectFk` answers 400.

## R5 Correction (2026-12-20, Orca session `c7baf892`): one clock for the automatic pass -- the registry digest guard (R3.3) is retired (supersedes R3.3, the R2.11 guard text, and §5's "Registry guard")

**Observation.** On the tester's store the automatic pass showed `registry-changed (1/3)` and `seen: {}` across several
rounds, and on the development store it shows `registry-changed (2/3)` after two days: before anything else can happen
the pass waits three days for the registry to be "accepted", and only then starts the TTL clock (`seen`). A person who
turns on 30-day reclaim sees nothing for 33+ days, and the doctor/gc lines talk about a "changed registry" they never
changed.

**Why the guard is redundant.** The grace clock already is the protection R3.3 asked for:
- `seen` is rebuilt on every completed pass from the groups orphaned *on that pass* (`orphanAuto.ts` `openPass`): a group
  whose project comes back drops out of `seen` on the next pass, and if the project goes again its clock starts over.
- So a registry that shrinks by mistake for a day changes nothing (one `seen` entry, removed the next day); one that stays
  wrong for the TTL is accepted by the guard after three days anyway and then deletes on the same schedule. The guard
  never changes which groups are deleted, only when: three days later.
- An unreadable registry still records a failure and changes nothing (unchanged).

**Rule.** Automatic eligibility is: an orphan in the planner's sense (§3), terminal and quiet for the TTL (predicate 4),
seen orphaned on at least 3 completed passes, and first seen at least the TTL ago (§5.2/R2.11, unchanged). The pass no
longer compares registry digests:
- `OrphanAutoState.registry`, `registryDigest`, `ORPHAN_REGISTRY_ACCEPT_PASSES`, the `registry-changed (n/3)` note and the
  person-apply's "accept the baseline" write (`orphanGc.ts`) are deleted. A stored state that still has a `registry` field
  is read without it and written back without it.
- `passes >= 3` stays: it guards a wall clock that jumped forward (a TTL measured in wall time alone could be met by one
  pass after a clock change).
- **Compatibility.** The panel's `gc/orphans` answer keeps `auto.registryPending: null` (always null) for an older CLI,
  whose `formatOrphanGc` compares it with `null`; nothing new reads it. The new CLI stops printing the "changed registry"
  clause.

**Tests.** Replace the two R3.3 tests with:
- T-R5.1 from an empty state, the first completed pass records every orphan in `seen` (passes 1); after the TTL and 3
  passes the group is deleted. Mutation: reinstate the digest comparison (first pass notes `registry-changed`) → red.
- T-R5.2 a project removed then restored: the restoring pass removes its groups from `seen`; removed again, `firstSeenAt`
  is the new pass's time. Mutation: carry `seen` entries over for groups that are no longer orphaned → red.
- T-R5.3 a stored state with the old `registry` field is read and the next write has no `registry` key.
- The gc answer test asserts `registryPending: null` and that the text has no "changed registry" clause.

### R5 review (independent reviewer, same session): implementable; 0 blockers, 5 should-fix, 3 nits; all taken. Rules over the R5 text where they differ.

- R5.a **Compatibility, corrected.** `auto` is not in the panel's answer: the CLI computes it in its own process
  (`dryRunOrphansAt` opens the store read-only and calls `readAutoState`), and an apply's answer has none. An older CLI
  therefore never sees the new code's fields; it reads the stored row with its own code, and once the new panel has
  written the row without `registry`, its default (`pending: null`) hides the clause by itself (until that first write an
  old CLI may still print it -- harmless). So `auto.registryPending` is **removed**, not kept as an always-null field;
  nothing in `tests/`, `skills/`, `web/`, README or `docs/cli.md` reads it. **Rollback:** after `release use previous` the
  old panel reads a row with no `registry`, starts its 3-pass guard again, and leaves `seen` alone (it returns early);
  harmless.
- R5.b **The redundancy argument, corrected (in R5's favour).** The guard did change which groups go: on a pending pass it
  returned before rebuilding `seen`, freezing it. A registry wrong for weeks (accepted after 3 passes), with the missing
  project back for one day (pending, `seen` frozen) and then gone again, kept that project's groups on their old clock
  and deleted them at the TTL; with one clock the day the project is back drops them and their clock restarts. T-R5.2
  protects exactly this.
- R5.c **Tests as built.** T-R5.1 asserts `seen = {firstSeenAt: start, passes: 1}` after the first pass, presence on day
  29 and deletion on day 30 (the old test expected 32). T-R5.2 starts from a group seen for 40 passes, restores its
  project for one pass, removes it again, and asserts the group survives that pass and is deleted exactly one TTL later.
  T-R5.3: `readAutoState` builds the state from the known fields only (a spread would carry the retired key forever).
  The R3.3 tests ("registry-changed (1/3)", "consecutive") are deleted; `trusted()` and the driver wiring test stop
  writing `registry`.
- R5.d **Nits.** Every R3.3 reference in `orphanAuto.ts`/`orphanMeta.ts`/`orphanGc.ts` comments goes. `passes >= 3`
  *bounds* (not guards) a forward clock jump: deletion still needs about two more real days. The doctor's reclaim date
  (`firstSeenAt + TTL`) is now right except when the panel was down for days (it ignores the 3-pass term); no change.

## R6. Correction (2026-12-22, #670): explicit apply requires its reviewed plan

The earlier CLI recomputed the selection on `--apply`, so even a correctly repeated scope could apply to groups absent from the preview. Follow `2026-12-22-orphan-preview-binding-design.md` for the explicit path. The CLI supplies `--if-plan` from an actual preview with the same options; the panel matches its full scoped plan before narrowing it. This replaces the R4.5 acceptance of a legacy destructive request without that token. The compatibility field `fkRepair: []` remains. Automatic TTL reclaim keeps its own internal plan and existing expiry policy; explicit apply does not implicitly prune older exports.
