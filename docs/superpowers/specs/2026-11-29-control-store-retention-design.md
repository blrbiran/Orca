# Specification: retention for the control store's own rows

> 2026-11-29 · Orca · status: **proposed** · tester #560 and #591 (criterion 3)
>
> `orca gc` reclaims run trees and, with `--include-artifacts`, artifact directories. It never touches the control
> database. On the tester's machine `control.sqlite` is 109 MiB, of which `execution_snapshots` is 50.7 MiB across 1,894
> rows belonging to groups whose status is `done`. Nothing shrinks it.

## 1. Why this is not just "delete old rows"

Every reclaimable row has readers, and the readers differ:

| Table | Size driver | Who reads it | Why it can be read later |
|---|---|---|---|
| `execution_snapshots` | one row per confirmed execution, shared by hash | `controlViews` (decisions/settlement render), `executionDriver` (`mark.inputHash` guard), `snapshot.ts` (resume), `checks/settings.ts` | a group's evidence view, an `accept-attempt`, a recovery |
| `acceptance_suite_baselines` | one row per repo × base × command × setup × reporter | `acceptanceSuiteBaseline` (and the #564 spec's remembered-count fallback) | a later group at a different base still wants the count |
| `acceptance_failure_baselines` | one row per repo × base × command × identity | acceptance identity comparison | same |
| `activity` | one row per collected event | every view, `group brief`, the review | the historical record of a group |

`ARTIFACT_HOLDER_TABLES` already classifies all of these (`src/control/artifactReclaim.ts:61-…`), but three are
`kind: "global"`, and global means `held-by:<table>` (`:447`) — **held forever by design**. That is correct today
because nothing else would stop a delete. The test the tester cited (`tests/control/artifactReclaim.test.ts`, "every
table and column of a fresh store is classified") exists to force a decision when a table is added; it does not ask for
a lifetime.

So the missing piece is not classification. It is **reachability**: a row may be deleted only when nothing that can
still be read names it.

## 2. Goals

1. `control.sqlite` stops growing without bound on a machine that keeps running groups.
2. Nothing is deleted while a reader Orca supports can still name it — in particular **archived groups remain fully
   readable**, because archiving is Orca's own "keep this" signal and un-archiving is a supported action.
3. The pass is a **separate command** from `orca gc` (whose scope comment says the store is out of scope by construction,
   `src/control/gc.ts:1-12`), dry-run by default, and named in `status --disk`.
4. A person decides when to actually free space.

## 3. The design

### 3.1 A new pass: `orca gc --include-store`

One command, same shape as `--include-artifacts` (plan read-only; the panel applies under its admission gate). Three
row classes, each with its own reachability test:

**(a) `execution_snapshots` — deletable only when the group is archived AND unreferenced.**

```
candidate: group_id IN (groups whose archived mark is set)
guard 1:  no live reference from a group that is NOT archived
          (a snapshot hash is shared across groups: `ON CONFLICT(hash) DO NOTHING` in snapshot.ts:97 means one row
           can be named by several group_ids — the row's own group_id is only the first writer)
guard 2:  no outbox row, no accept-attempt landing record, no recovery row names the hash
guard 3:  not published or re-published by this panel process since it started (the same rule artifacts use)
```

Guard 1 is the one that changes the shape of the table's classification: `hash` is a content address shared across
groups, so ownership is **not** `group_id`. A snapshot for an archived group whose hash another, live group also uses
must survive. The reclaim plan therefore reads `execution_snapshots` by hash and asks the other tables
(`work_items`, `activity` bodies, outbox) whether the hash is named — the same token scan `artifactReclaim` already does
for artifact bodies, reused rather than re-invented.

**(b) `acceptance_*_baselines` — retained by repo, bounded by count, never by the base alone.**

These are exactly what the #564 spec's remembered-count fallback reads, so deleting them changes acceptance behaviour.
Retention: keep the newest `N` per `{repo_id, command, setup_digest, reporter}` (default 20) plus every row whose `base`
is an ancestor of a live group's base — but computing ancestry means git calls per row, which a gc pass must not do at
scale.

Cheaper and honest: keep the newest `N` **and** never delete a row whose `base` is the base of any group that is not
archived. A group's base is one column; the set is small. A baseline no live group's base names and older than the newest
`N` is deletable.

**(c) `activity`** — out of scope for this spec. It is the historical record the review reads, it is already `owned`, and
its retention is a separate question (#560 does not name it).

### 3.2 What `status --disk` reports

One new line: `control.sqlite <bytes> (<N> snapshots, <M> baselines, <K> reclaimable)` where `reclaimable` is the plan's
byte estimate at that moment (dry run, read-only). Today the tester's complaint is that the number is invisible outside a
`du`; the number existing is half the fix.

### 3.3 Failure behaviour

- A reference scan that cannot read a row (not "the bytes are gone", but a parse failure) **stops the whole plan**,
  exactly as `artifactReclaim` does (`reference-scan-incomplete`, nothing removed). Deleting around a row nobody could
  read is how data disappears.
- `--apply` takes a `sqlite3 .backup` first, the way `ccmem admin migrate` does, and records the backup path in the
  activity log.

## 4. Where it lands

`src/control/gc.ts` (one new flag beside `--include-artifacts`), `src/control/storeReclaim.ts` (new: the planner and
the reachability scan), `src/control/artifactReclaim.ts` (reuse the token scan; **do not** change the classification
semantics), `src/commands/status.ts` (`status --disk` line), `src/commands/domains/*` (the flag + `--dry-run`), and
`src/control/webProtocol.ts` if the plan is surfaced to the panel.

## 5. Criteria

1. **A live group's snapshot survives.** An archived group and a live group share one snapshot hash; the plan keeps it,
   and names the live group as the reason. Mutation: key deletion on the row's own `group_id` → the live group's
   `executionDriver` guard (`mark.inputHash`) fails afterwards.
2. **An archived group's own snapshots are reclaimed.** After the apply, the row is gone and the group still renders
   (the #469 degradation path); a criterion opens the group view before and after.
3. **A baseline a live group's base names survives** even when it is the oldest row.
4. **The newest N per key survive.** N+1 rows → the oldest goes, the newest N stay; mutation: treat every row as
   candidate → a live group's baseline disappears.
5. **An unreadable row stops the plan.** `reference-scan-incomplete`, nothing removed; mutation: skip the row → the plan
   proceeds and the criterion's "nothing removed" assertion fails.
6. **Dry run is the default.** `orca gc --include-store` without `--apply` prints the plan and changes no row; a criterion
   counts rows before and after.
7. **`--apply` backs up first.** The backup file exists and is named in the output; mutation: remove the backup call →
   the criterion looks for the file.
8. **`status --disk` names the store.** The line is present and its three counts match a direct query.

## 6. Honest boundaries

- This does not make the database bounded in the sense a retention policy normally means: `activity` and the live
  groups' own rows keep growing. It removes the two growth drivers the tester measured.
- The archived-group guard depends on the archive mark being honest. A person who archives a group to "hide" it and then
  un-archives loses its snapshots. The spec accepts that: archiving is Orca's documented "done with this" signal, and the
  #469 degradation path means the views still render.
- The token scan is a heuristic for "nobody names this hash". It is the same heuristic artifacts already rely on, with
  the same known gap (an id built by gluing characters would not be seen). This spec does not widen that gap, and does
  not fix it.
- SQLite does not return freed pages to the filesystem without `VACUUM`; the pass is expected to reclaim by
  `incremental_vacuum` (the database must be in auto-vacuum mode) or by a documentedly manual `VACUUM`. Whether the
  current database was created in auto-vacuum mode is **unverified** — the implementation must measure it and say so
  rather than promise bytes back.

## Correction — #560 authority audit and staged scope

2026-11-30 · author: Claude, worktree `agent-a553bae1e5c5537b6` · based on commit `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`.
This correction supersedes the conflicting proposals and criteria above; the original remains as the review record.
The latest #560 review is in `docs/handoff/handoff.md`. Its reported sizes are an observation of that machine, not a
current measurement or a basis for promising savings here. No control database was inspected for this correction.

### Authority and deletion risks

`ARTIFACT_HOLDER_TABLES` classifies **references to artifacts**, not permission to delete database rows. In that map,
only the two acceptance baseline tables below are `global`; `execution_snapshots` and `activity` are `owned`.
An owner being retired for artifact reclamation is not proof that its own row is disposable.

| Rows | Current authority and readers | Consequence of deletion |
|---|---|---|
| `commands` | `commandLedger.ts` and `commands.ts` persist command identity, request hashes and results for idempotent replay and command lookup, including refused results; `autoConfirm.ts` also reads results and principals. | A retry can be treated as a new command, replay and conflict detection can change, and a receipt or principal can disappear. Group age or archive state alone is insufficient. |
| `outbox` | `outboxKinds.ts` distinguishes queue kinds drained by consumers from durable records read by id; `cleanup.ts`, `checkpoints.ts` and other readers consume records. `handoff-request` has special delivery semantics. | Deleting pending queue entries loses work; deleting a delivered queue entry still requires checking all readers and recovery. For record kinds `delivered` has no retention meaning, so even `delivered=1` is not deletion authority. Unknown kinds must be held. |
| `checkpoints` | `checkpoints.ts` persists committed checkpoint identity, hash and body and verifies them against files; `continuation.ts` and cleanup/recovery use checkpoint evidence. | Losing a row can block continuation, recovery or cleanup even if a file exists; old checkpoint identity and immutable-history guarantees also matter. |
| `requirement_drafts` | `requirementRecords.ts` reads numbered drafts, all drafts and the latest draft; requirement commands and calls use that state for review, allocation and continuation. | Removing a draft changes history, latest-number decisions and subsequent state transitions, or makes a numbered read fail. Terminal status alone does not grant deletion. |
| `execution_snapshots` | `snapshot.ts` stores canonical hash-keyed authority, verifies bytes on read, and deduplicates on hash; `executionDriver.ts`, `checks/settings.ts`, `webDispatch.ts` and `panel/controlViews.ts` read it. The row's `group_id` is its first writer, not a complete list of references. | An archived group's plan or contract can still name the row; absent or corrupt canonical authority raises `recovery-blocked` (HTTP 423 on the relevant route) and the group can appear in `unreadable`. The #469 missing-*artifact* degradation is not a missing database-snapshot fallback. A shared hash must survive every supported reader, including archived groups. |
| `activity` | `activity.ts` writes and reads the feed and already retains the newest 500 entries per group, deleting older entries as new ones are appended. | Additional pruning loses history and can change feeds or views; the existing cap is not permission for another policy. |
| `acceptance_suite_baselines`, `acceptance_failure_baselines` | Repository/base/command/setup/reporter keyed authority survives its originating group. `acceptanceSuiteBaseline.ts` reads an exact suite key and falls back to consistent legacy failure rows; failure identity comparison also reads failure rows. | Removing rows changes remembered counts, unavailable results and failure comparison, potentially changing acceptance. An arbitrary newest-N rule or the set of current live group bases does not establish future unreachability; archived and future groups matter too. |

In particular, withdraw §3.1(a)'s archived-row candidate rule and §5.2's expectation that the group still renders, as
well as §3.1(b)'s newest-N deletion rule and §5.3–5.4. The artifact token scan is a useful lead for an inventory of
possible references, not a complete proof that database authority is unreachable. Its process-local published-artifact
guard is not automatically a snapshot guard. The assertion in §6 that archiving accepts loss of snapshots is withdrawn:
archive and unarchive remain supported without an agreed loss of authority.

### Deliver value first: read-only inventory

The first deliverable is an opt-in, read-only store inventory, available through `status --disk` or an explicitly named
read-only command; the exact interface remains a design choice. It reports the database file and existing SQLite sidecar
file sizes separately, and, for at least all seven row classes above (with both baseline tables separate), row counts and
per-table storage sizes **only when actually measurable**. If SQLite `dbstat` or equivalent is unavailable, report that
per-table bytes are unavailable, not zero and not an inferred share. Report page size, page count, freelist count and
`auto_vacuum` mode as observations, with units and clear distinctions between reusable database pages, whole-file size and
filesystem bytes potentially returnable. Counts and SQLite page metrics should come from one consistent read snapshot;
filesystem sizes can change concurrently and must be labeled as observations. No reclaimable-byte total, candidate count,
or growth-bound guarantee is claimed without a separately validated policy.

The inventory opens an existing database read-only, does not create a missing database or mutate rows, schema, journal
mode, checkpoints, sidecars or other files, and does not run migrations, backup, checkpoint, vacuum or GC. It must report
missing, locked, unsupported or inconsistent input clearly without falling back to a writable store; choose an offline or
panel-coordinated read path if the SQLite VFS cannot satisfy that contract. Use isolated fixture paths for verification,
never a person's real store. Preserve existing status behavior when disk reporting is not requested.

### Later work: reachability, then reclamation

A separate design must enumerate every supported reader and reference root, including archived/unarchived groups,
shared hashes, recovery and pending in-memory or queued work, unknown schema and malformed records. Until that proof and
an explicit retention contract exist, retain all listed authority; a diagnostic reference graph may report uncertainty
but must not label uncertain rows deletable. Only after that review should a further, separately approved design specify
whether and how any particular class may be reclaimed, including concurrency, revalidation under the panel's admission
gate, crash behavior, backup/restore, permissions, and a user-visible loss contract. Backup is not proof of safe deletion.
Neither the proposed `--include-store` nor an apply operation is authorized by this correction.

SQLite correction: `PRAGMA incremental_vacuum` can reclaim freelist pages only when `PRAGMA auto_vacuum` is
**INCREMENTAL** (2); FULL (1) and NONE (0) are not equivalent. FULL may truncate freelist pages at commit; NONE leaves
freed pages reusable inside the database. The store initializer in `src/control/store.ts` sets `journal_mode=DELETE` but
sets no `auto_vacuum` mode; this does not establish the mode of an existing database, which must be observed. Switching
an existing NONE database to incremental mode requires setting the pragma and rebuilding with `VACUUM`; this is a
separate write operation with disk-space, locking and backup implications, not a read-only inventory or an automatic
migration. Neither row deletion nor vacuum guarantees a particular filesystem reduction; sidecars and concurrent use also
matter. No such operation is part of this phase.

### Open decisions and executable acceptance criteria

Open: the user-facing inventory entry point and output schema; behavior when dbstat or a consistent read is unavailable;
whether any class can ever be retired without breaking supported history or replay; reader/root completeness and
concurrent publication; retention of backups and their permissions; and the separate policy, if any, for filesystem
compaction. These remain unresolved, not implied approvals.

For a future implementation, a test command must exit zero only if all of the following hold, and nonzero when the named
behavior is removed (each new branch must be mutation-checked in a `git clone --local` copy):

1. On an isolated fixture populated with each class, the opt-in output gives the exact SQL row counts, observed page
   metrics and file sizes; dbstat absence produces an explicit unavailable result. Removing any one table from the report
   makes its assertion fail. A missing database remains absent and produces a clear result.
2. Compare database, pre-existing sidecars and directory entries byte-for-byte before and after the inventory, including
   a busy/unsupported case; no write or newly created file is allowed. Removing read-only enforcement must be caught by
   a test that attempts a write or invokes a writable fallback, not merely by counting unchanged rows.
3. Fixtures in NONE, FULL and INCREMENTAL modes report their actual modes; a fixture with reusable pages distinguishes
   freelist bytes from file bytes. Removing mode detection or equating reusable space with returned disk space fails.
4. Unrequested ordinary status remains unchanged; a malformed/locked store is reported without migration, recovery,
   vacuum or deletion. Removing the error handling or silently returning zero fails the corresponding assertion.
5. A future deletion proposal must separately prove replay, pending delivery, committed checkpoint recovery, draft
   history, archived group reads, shared-hash references and baseline behavior before/after its proposed operation;
   no current test demonstrates that these rows are safe to delete.

Existing relevant tests, identified by source inspection rather than run for this documentation correction:
`tests/control/commandLedger.test.ts` and `commands.test.ts` cover replay; `outboxKinds.test.ts` covers kind
classification; `checkpoints.test.ts` and `checkpointRecoverability.test.ts` cover checkpoint authority and recovery;
`requirementRecords.test.ts` covers drafts; `planImport.test.ts` covers missing/corrupt archived plan and contract
records; `activity.test.ts` covers the 500-per-group cap; `acceptanceSuiteBaseline.test.ts` covers exact keys and legacy
fallback; `artifactReclaim.test.ts` covers artifact holder classification and fail-closed scanning, not database row
retention. These are existing coverage anchors, not evidence that the proposed inventory or any deletion policy is implemented.

## Review — inventory connection, snapshot and measurement contract

2026-11-30 · author: Claude, worktree `agent-a553bae1e5c5537b6` · based on commit
`53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · incorporates the independent review of the Correction above. This section
supersedes its conflicting interface, consistency and test wording; neither section changes the historical text.

### First delivery: panel connection only

Choose a **separate, opt-in inventory command served by the running panel over its existing local control connection**.
It does not go through `status`: `src/commands/status.ts` runs `schemaCheck` as part of `STATUS_CHECKS` before the disk
section, and that check opens SQLite itself. Proving a new inventory function read-only therefore would not prove an
entire `status --disk` invocation free of SQLite side effects. The existing status behavior is outside this delivery.

The handler uses the panel's already-open control database connection; neither client nor handler opens another database
connection, starts the panel, invokes `openControlStore`, performs recovery, or falls back to an offline open. If the
panel is absent, draining, unable to serve the request, the database is missing/corrupt, or a safe read transaction
cannot be acquired, return a bounded, explicit unavailable/error result without starting or repairing anything. A
one-time file stat, PID, or service-lock check is not evidence that an offline store stays offline. An offline inventory
and its coordination protocol are outside this delivery.

The zero-write claim is scoped to the **inventory request**, from CLI invocation through response: its handlers must not
write database, journal, WAL or shared-memory files, create/delete/rename sidecars, change schema or journal mode, or
start recovery, checkpoint, vacuum or migration. This does not claim the running panel or other processes are otherwise
idle or that the panel's earlier startup had no writes. SQLite `readOnly: true` alone is not sufficient: depending on
WAL and its sidecars, a new read-only open may create or update `-wal`/`-shm`; a hot rollback journal can require
recovery. The handler therefore never opens a new connection. For WAL or an unusual journal state, the implementation
must demonstrate this whole-request guarantee on the target SQLite/VFS with instrumented fixtures; if it cannot, it must
return an explicit unsupported result **before the operation that could write**. Existing connection use is a design
choice, not evidence that all journal states are automatically safe. An offline hot-journal fixture with no panel must
be refused without opening or recovering it. A panel already running after its own prior recovery is a distinct case and
must not be presented as proving the request handled a hot journal.

### One bounded database snapshot

On the already-open connection, use an explicit `BEGIN DEFERRED` read transaction; the first database read fixes the
SQLite snapshot. Read schema/version, the eight individual table counts, supported `dbstat` observations, and SQLite
page/freelist/auto-vacuum metrics within that same transaction, then end it on every success or failure path. Keep the
whole operation synchronous and bounded, with a defined busy/deadline response and no asynchronous yield while the
transaction is open. Refuse a nested or already-active transaction; do not commit or roll back another operation's
transaction. If a particular SQLite metric cannot be shown to share that snapshot on the supported connection/VFS,
label it a separate timed observation or report it unavailable instead of claiming consistency. `store.transaction`
uses `BEGIN IMMEDIATE` and is not this read transaction. `admissionGate.enter()` counts active operations for draining;
it is not a writer mutex and cannot establish snapshot isolation.

Report main database and each existing `-wal`, `-shm`, and `-journal` file separately as **logical file bytes**, each
with observation time; report absence and stat errors explicitly. These filesystem observations are outside the SQLite
snapshot and can change between stats. They are not allocated disk blocks, logical table payloads, or bytes reclaimable.
For `dbstat`, define per-table totals as the sum of `pgsize` for the table b-tree and its associated indexes, list the
included objects, and avoid double counting; report SQLite internal/unattributed pages separately and say whether overflow
pages are included. If unavailable, report unavailable. `page_count × page_size` is database page capacity,
`freelist_count × page_size` is free pages reusable inside that database, and neither is a promise of filesystem space
that can be returned. Do not sum `dbstat` table sizes and freelist into a reclaimable estimate. `auto_vacuum` is an
observed per-database mode; the absence of a setting in `store.ts` does **not** prove NONE. The handoff's statement that
`store.ts:101` confirms the database is not auto-vacuum is unsupported by that source; its 109M→109M report is an
observation of one particular run, not proof of the mode or behavior of other databases.

### Retention audit that remains necessary

Before proposing any deletion, enumerate both direct and reconstructed references, schema versions and readers rather
than relying solely on owner retirement or token scanning. In addition to the Correction's table-by-table risks, audit:

- `commands` receipts and replay lookup (`commandLedger.ts`, `commands.ts`), including failures and client/principal use.
- Durable outbox `task-results` (`taskResultStore.ts`) and `reconcile-usage` (`liveCeiling.ts`, `driverLanding.ts`): the
  latter also prevents charging a reconciled spawn again. The `delivered` bit cannot establish record retirement.
- Checkpoint rows **and** corresponding immutable files, their hashes, committed run pointer, continuation and recovery.
- Numbered historical drafts whose split is still usable: `planLibrary/commands.ts` can read an awaiting-review or
  accepted draft by number and validate its plan/output hash, even when it is not the latest draft.
- Snapshot lookups by owner as well as hash: `checks/settings.ts` scans `execution_snapshots WHERE group_id=?` to find a
  review record. First-writer ownership is not an exhaustive reference map, and unreferenced by hash alone is not enough.

Unknown schema, tables, columns, outbox kinds or unreadable references must prevent any future deletion unless a later
reviewed contract explicitly proves them safe. Inventory itself may still report an explicit unsupported schema or
unknown classification; it never turns that uncertainty into a reclaimable count.

### Testable gates for the first delivery

The eventual targeted test command must exit nonzero if any case below fails, and each named mutation must be observed
red in a `git clone --local` copy before accepting it. These are requirements, not claims of existing coverage.

1. End-to-end invoke the new command against an isolated panel fixture, tracing filesystem create, open-for-write, write,
   truncate, rename and unlink operations and SQLite/VFS writes for the database and sidecars throughout the request;
   also compare directory entries and file bytes before/after. Include rollback journal, WAL with sidecars present and
   absent, a held lock, an offline hot journal, missing and corrupt stores. Assert either a correct report or the specified
   explicit refusal, with no request-attributable writes, even transient ones. An event trace that misses a platform's
   transient operations is not a passing substitute. Mutation: introduce a second writable/opening connection or create
   then remove a sidecar; the tracing assertion fails. Separate panel startup/recovery and concurrent writer events from
   the monitored request; do not mistake their writes for inventory writes or excuse inventory writes as background work.
2. Use a deterministic second-connection writer fixture that atomically updates two counted tables between the inventory's
   first and later reads. Assert the entire report reflects either the before pair or the after pair, never a mixed pair;
   coordinate with barriers rather than timing. Mutation: remove `BEGIN DEFERRED` or end it after the first table; the
   mixed-pair assertion fails. Verify transaction cleanup and refusal when already in a transaction, on busy, and on
   injected query error; the next panel operation can then proceed.
3. Populate all eight named tables with distinct known counts, indexes and overflow data; assert object-scoped dbstat
   sums where supported, explicit unavailable otherwise, and separately timestamped logical main/sidecar bytes. Check
   NONE, FULL and INCREMENTAL fixture modes and a nonzero freelist without equating it to reclaimable disk space.
   Mutations: omit a table/index, report unavailable as zero, or label freelist as returned space; each corresponding
   assertion fails. No production database is used.
4. End-to-end assert absent/draining panel, unsafe journal state, unknown schema, lock and corrupt data have bounded,
   explicit outcomes and never fall back to `schemaCheck` or another SQLite open. Mutation: route via status or add an
   offline-open fallback; the whole-command trace and routing assertions fail. The existing non-inventory status output
   remains unchanged.
5. Future reclamation has separate tests for every reader above and for unknown schema/kind fail-closed behavior; none of
   these inventory gates authorizes deletion, compaction, migration, or a backup/restore procedure.

## Review 2 — admission, journal state and practical scan bounds

2026-11-30 · author: Claude, worktree `agent-a553bae1e5c5537b6` · based on commit
`53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · incorporates the second independent review. This section supersedes
conflicting claims in both preceding corrections, particularly the proposed WAL handling, hard deadline and concurrent
writer test. It specifies a future implementation; none exists here.

### Eligibility before any request-side SQLite read

The panel's already-open connection alone is not proof of a write-free read: SQLite may recover a hot rollback journal,
and a WAL read may update shared memory. First delivery supports **only the connection whose actual journal mode was
confirmed as DELETE during panel startup, after SQLite recovery and migrations completed**, while the panel owns the
service lock and before the socket is made available. Capture a startup eligibility token only after those steps, including
actual mode returned by SQLite, successful recovery/initialization, and the database file identity (device and inode).
`store.ts` currently executes `PRAGMA journal_mode=DELETE`, but the requested pragma alone is not such a captured,
verified token. Startup behavior and writes precede the inventory request and are not attributed to it.

At request admission check the token, service ownership and unchanged database file identity without executing a SQLite
statement. Invalidate eligibility on close, replacement, loss of service ownership, any supported mode-changing or
recovery operation, or an uncertain state. If the token is absent, identity is different, mode was not confirmed DELETE,
or state is uncertain, return `unsupported` before `BEGIN` or any other request-side SQLite operation. In particular,
WAL (with or without sidecars) and an offline hot journal are explicitly unsupported; do not open a second connection,
inspect their mode by SQL, repair, start a panel, or retry via another path. DELETE eligibility also relies on a
successful startup recovery and the supported single-owner protocol, not the mere absence of a journal at one instant.
Writers that bypass Orca's service lock, change the journal mode or replace the file are outside this first delivery's
contract; the service lock is cooperative, not an OS-enforced barrier against arbitrary processes. Identity checks and
this exclusion do not claim to defeat a malicious concurrent file replacement. Within the supported owner protocol,
request-attributable writes remain forbidden, and the end-to-end tracing gate below must establish this on each supported
SQLite/VFS combination. An unsupported platform or unprovable tracing is a refusal to claim the guarantee.

### Route, admission and limits

Expose the inventory only through a new read route registered in `src/panel/controlSocket.ts` on the production Unix
control socket and a corresponding CLI command. Do not register it on the Web HTTP app or in shared read-route
registration. The socket currently validates the `x-orca-client` header, treats it as attribution rather than
authorization, and is created with mode `0600`; this route inherits those controls, it does not turn the header into a
security credential. First delivery refuses `mcp` and `mcp:<name>` in the CLI entry **and** at the socket handler and
refuses dispatched-run requests; provide explicit errors. These are channel restrictions and defense in depth, not
cryptographic proof of the caller: a local process able to access the socket can forge attribution headers. No MCP tool,
Web endpoint or remote access is introduced. Tests exercise the actual socket app, Web app and MCP entry, not a handler
in isolation.

The handler enters the panel admission gate before checking eligibility, refuses if draining has begun, holds its entry
through transaction cleanup, and releases it on every path. If it entered before draining, the drain waits for that
entry to finish; no claim of mutual exclusion with ordinary writers follows. If a transaction is already active on this
connection, refuse without altering it. Set the connection's busy timeout to **250 ms** for the inventory, restoring the
prior value on every exit, including failure; do not silently leave the shared connection configured differently.
Only after `BEGIN DEFERRED` succeeds does the handler own the transaction; only that owner ends it. A failed begin or
nested refusal must never roll back an existing transaction. Use synchronous, no-yield reads, and release admission even
if restoring a setting fails; surface restoration failure instead of claiming success.

After eligibility and the first read pins the snapshot, reject with `inventory-too-large` if page count exceeds
**65,536 pages**. Limit dbstat traversal to **65,536 rows**, reading one extra row only to detect overflow; if exceeded,
report dbstat unavailable/too-large rather than a partial total. All counts and supported metrics are from the same
transaction or explicitly marked separately observed as Review 1 requires. These limits bound the planned scan and lock
wait, but not wall-clock time: synchronous SQLite calls cannot be interrupted by the current handler, and slow I/O or a
large row can exceed any target. The target is to complete within **5 seconds** under a representative local fixture;
it is a performance target measured in tests, not a hard timeout or a promise to terminate a stuck query. An
implementation that cannot enforce these scan limits without an unbounded pre-scan must refuse rather than claim them.

### Correct DELETE-mode concurrency and acceptance gates

In DELETE journal mode, after the reader's first read obtains its shared lock, another connection may prepare a write but
cannot successfully commit it while that read transaction holds the lock. A fixture that waits for that commit between the
two reads would deadlock or observe `SQLITE_BUSY`, not prove snapshot isolation. Replace Review 1 criterion 2 with this
deterministic test: reader begins and reads table A; a cooperating second connection changes A and B in one transaction
and attempts commit with a controlled short busy timeout; assert commit is BUSY while the reader is open; reader then
reads B and sees the old pair, ends its own transaction, and writer retries commit successfully. A subsequent inventory
sees the new pair. The mutation that ends/removes the reader transaction after A permits the writer's commit before B;
assert that the resulting mixed pair makes the test fail. This test uses a controlled fixture writer solely to exercise
SQLite locks, not an assertion that arbitrary external writers are supported in production.

The following gates refine rather than replace the other non-conflicting inventory criteria:

1. Capture DELETE eligibility only after actual mode and successful startup recovery; exercise a missing token, WAL with
   and without sidecars, a hot journal without a running panel, replaced file identity, lost ownership and unsupported
   mode. Assert explicit refusal before *any* request-side SQLite call, no fallback, and no request-attributable writes.
   Mutation: check mode with a SQLite read before eligibility or ignore a failed/mismatched token; the relevant spy and
   trace assertions fail. Include a normal startup that recovered a hot journal, then test its separately eligible DELETE
   connection after startup; do not count startup writes as request writes.
2. Trace the entire CLI and panel request **across processes**, using a supported OS-level or instrumented VFS mechanism
   that sees transient creates, open-for-write, writes, truncates, renames and removals of the database and sidecars,
   including create-then-unlink and writes made through the existing panel connection. Attribute events to the request;
   isolate fixture background activity and distinguish startup/writer operations. Before/after snapshots are additional
   evidence, not a substitute for event coverage. Inject a transient sidecar write in the panel process and separately
   one in the client; each must make the trace gate fail. If the tracing method cannot see either process or SQLite/VFS
   writes, that platform has no passing zero-write gate.
3. Assert the 250 ms busy configuration is restored after success, failed `BEGIN`, query failure and size refusal; a
   pre-existing transaction remains open and unchanged after nested refusal. Test gate entry before/after drain and
   release on every error. Inject failure before and after successful BEGIN: mutation that marks ownership before BEGIN
   or rolls back an unowned transaction must fail. Measure the 5-second target on the fixture without presenting it as a
   hard deadline; assert page and dbstat limits with fixtures on both sides of each threshold.
4. Invoke via the real Unix socket and verify Web route is absent, MCP and dispatched-run requests receive their explicit
   refusals, and malformed/stale person-token handling retains existing socket behavior. Mutations exposing the Web route,
   bypassing MCP/dispatched checks, or admitting after drain must fail their respective assertions. No new identity or
   authorization claim is inferred from the client header.

## Review 3 — dirty-journal refusal and transaction ownership

2026-11-30 · author: Claude, worktree `agent-a553bae1e5c5537b6` · based on commit
`53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · incorporates the final independent review. This section supersedes any
conflicting earlier correction or review, including Review 2's hot-journal startup test, scan limit and busy-timeout order.

The startup eligibility token is **not permanent proof of a clean connection**. A later same-process transaction,
commit, rollback, journal finalization or I/O failure can leave journal state uncertain. Invalidate the token whenever a
write or transaction cleanup fails or the connection's clean state cannot be established; do not restore eligibility
from an observed absent journal alone. A later startup may establish a fresh token after the full eligibility procedure.
The existing `store.ts` catches and suppresses some rollback errors; an implementation must make such uncertainty visible
to this eligibility mechanism without hiding the original failure.

After socket authentication and admission, and before the inventory's **first call on the control-store SQLite handle**,
perform the token, service-owner and file-identity checks plus `lstat` of `control.sqlite-journal`. Only `ENOENT` permits
continuation. A journal of any kind (including a symlink or an apparently cold/empty journal) or any other `lstat` error
is an explicit unsupported result and invalidates eligibility; do not inspect or open it. The supported single-owner,
synchronous execution assumptions and exclusion of writers bypassing the service lock remain essential: `lstat` alone
is not an atomic lock or proof against an external race. Authentication can have already read the **separate accounts
SQLite** database (`controlSocket.ts` invokes `authenticatePerson`); the no-call-before-check requirement applies to the
control-store handle, not to every SQLite handle in the process. The separate whole-request guarantee still forbids
request-attributable writes to the control database and its sidecars.

For a genuine hot journal fixture, first test the offline CLI with no panel: it must refuse without opening *any control
SQLite connection*. Separately test panel startup against the fixture: `openControlStore` first opens a read-only schema
probe, so verify that the probe/startup refuses the hot journal and no socket becomes available. Do not claim that normal
panel startup automatically recovers this case. If testing an eligible post-recovery panel, explicitly recover an
isolated copy **outside** the monitored inventory window, then start the panel and independently establish its DELETE,
clean-journal and ownership eligibility. The recovery operation is fixture setup, never part of the user-facing command.

Sequence the control-store work as follows. After all non-SQL eligibility checks, reject a known active transaction
without changing its timeout or transaction. Execute `BEGIN DEFERRED`; only after success mark the new transaction owned.
Then read the prior busy timeout and set it to 250 ms, before the first snapshot-establishing database read. On every
owned path restore the prior timeout and end only the owned transaction, surfacing cleanup/restoration failures and
invalidating the token when state is uncertain. If `BEGIN` fails, do not change the timeout and do not roll back someone
else's transaction. `BEGIN DEFERRED` itself uses the existing connection configuration; there is no 250 ms hard bound on
that statement. The 250 ms is the requested busy-handler setting for subsequent inventory work, not a wall-clock guarantee.

After the first database read pins the snapshot, read page count and enforce the **65,536-page database limit before any
full-table count or dbstat scan**. If it is exceeded, stop with `inventory-too-large`; do not produce partial counts.
Independently cap dbstat traversal at **16,384 rows**, consuming at most one additional row to detect overflow and never
materializing the entire result before enforcing the cap. On dbstat overflow return the completed counts plus explicit
`dbstat-too-large`/unavailable, not partial per-table byte totals. The lower independent threshold makes that outcome
reachable even for a database within the page budget. If a supported SQLite/VFS cannot enforce these limits in that
order, report unsupported; neither budget proves a hard elapsed-time limit.

Additional acceptance gates, to be implemented and mutation-checked only in isolated fixtures:

1. Inject a write/rollback or journal-finalization cleanup failure in the running panel and assert token invalidation;
   inject a present journal, dangling symlink and non-ENOENT `lstat` error and assert refusal before the first control
   SQLite handle call. Removing invalidation or moving the journal check after a control query must turn the test red.
   Test a valid person token too: accounts authentication reads may occur, but control-handle calls remain absent.
2. Produce a real hot rollback journal in a fixture, verify it is genuinely hot, and run the offline command with tracing
   that catches every control SQLite open; expect explicit refusal and zero opens. In a separate test the existing
   read-only startup probe must refuse that fixture and no socket is bound. Recover a copy in explicit fixture setup,
   outside tracing, then independently verify eligible DELETE startup and a write-free inventory. Mutation: add an
   offline control open or silently rely on panel startup recovery; the relevant assertion fails.
3. Place fixtures on both sides of 65,536 pages; instrument statement execution and assert the over-limit case issues no
   full-table count or dbstat traversal. Within the page limit, create more than 16,384 dbstat rows and verify the
   unavailable result, no partial table bytes, and no more than 16,385 rows consumed. Mutations moving the page check
   after a count, consuming all dbstat rows, or making the dbstat cap unreachable fail the corresponding assertions.
4. Instrument SQL and timeout changes: on nested transaction or failed BEGIN, assert no busy-timeout change, no rollback
   of the existing transaction and no count; after successful BEGIN assert the 250 ms setting is applied and restored
   on success, query error and budget refusal. Inject restoration and rollback failures and require an explicit error,
   token invalidation and gate release. Mutation: set timeout before a successful BEGIN or claim transaction ownership
   before BEGIN succeeds; the relevant test fails.
## Correction — backup files (2026-12-01, session `eea3b4cf`, Claude Opus 5.5)

Human ruling this session: 「#560 自动清理备份要删你的文件 => 这轮允许清理」. This section covers only the **backup files**
beside `control.sqlite`, not any database row; everything above about rows stands (no row reclamation is authorized).

- **What is removed, by whom, when (Rule 17 registration).** `src/control/backupRetention.ts` `pruneOwnBackups`, called
  (a) by `carryProfileBindings` after the carry-over's `meta` writes commit, for `control.sqlite.bak.<epoch ms>[-n]`, and
  (b) by `openControlStore` after a schema migration commits, for `control.sqlite.pre-v<N>-<epoch ms>[-n]`. Each keeps the
  newest three of its kind (by the epoch in the name, then the collision suffix) and unlinks older ones. Trigger: panel
  start (carry-over with something to record) or a store open that migrates.
- **What is never touched.** A name that is not Orca's own shape (a seconds epoch, a date, any other suffix — the copies
  people and agents made by hand), anything that is not a regular file, and every copy when the step it protects fails.
- **Failure residue.** A copy that cannot be unlinked stays; the carry-over reports it as a note, the migration path says
  nothing and the copy shows in `orca status --disk`. Neither fails the step.
- This supersedes "backups are never pruned" in the 2026-09-19 web-recoverable-control spec's #381 Correction and the
  pre-migration backup registration in the 2026-10-22 flow phase-1 gaps spec §21, for these two name shapes only.
