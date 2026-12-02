# Control database: what is left of #560 after the record prune — commands, outbox, suite baselines, VACUUM (#560, #591 criterion 3)

Status: proposed, design only. Author: Claude Opus 5.5, Orca session `b1bc857e` (subagent), 2026-12-02. Written against
Orca `main` at `de3490c8`; every `file:line` below was read at that commit. Nothing here is implemented.
Inputs: `2026-12-02-control-db-row-reclaim-design.md` (rule, Revision 2: the daily prune is off by default; its Q4 and Q6),
`2026-11-29-control-store-retention-design.md` and its Correction (the authority table for `commands`, `outbox`, baselines),
tester #560 and #591 (`issuemd show …/issue-20261023.md 560|591`). Neither earlier spec is edited (Rule 13); this one answers
row-reclaim Q4 (`commands`) and Q6 (returning bytes to the filesystem) and #591 criterion 3.
Principle (human): overall optimum, least technical debt, as little human intervention as possible.

## 1. Measurements (the human's control database, read-only)

All on `~/.orca/control/panel/control.sqlite` (the CLI's state dir; `~/.orca/control.sqlite` is a 0-byte file, `ls -la`),
opened `sqlite3 -readonly "file:…?mode=ro"`, 2026-12-02, Orca `de3490c8`. One small machine, not the tester's.

| Observation | Value | Command |
|---|---|---|
| file size | 5,582,848 B | `ls -la` |
| journal / auto_vacuum / page size / pages / free pages | `delete` / `0` (NONE) / 4096 / 1363 / **223 (913,408 B, 16.4 %)** | `PRAGMA journal_mode; auto_vacuum; page_size; page_count; freelist_count;` |
| where the free pages came from | the one prune pass that ran before Revision 2: `{"pruned":5,"bytes":932797,…}` | `SELECT value FROM meta WHERE key='recordPrunePass'` |
| largest tables (pages incl. overflow) | `execution_snapshots` 1,429,504 B; `commands` 925,696; `outbox` 352,256; `artifacts` 270,336 | `SELECT name, sum(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC` |
| `commands` | 204 rows; `result`, `body_json` and `response_bytes` each 154,069 B and equal in all 204 rows | `count(*)`, `sum(length(col))`, `sum(result=body_json)`, `sum(CAST(response_bytes AS TEXT)=result)` |
| `commands` with verb `shutdown` (scope `@global`) | 123 rows, 457,074 B of column text, first `2026-10-07T01:13:06Z`, last `2026-12-02T00:41:07Z` | `… WHERE verb='shutdown'`, `json_extract(raw_request_json,'$.payload.shutdownAcceptedAt')` |
| `outbox` | 307 rows, 290,893 B of `body`; largest kind `archive` 17 rows / 174,220 B | `SELECT kind, count(*), sum(length(body)), sum(delivered=0) FROM outbox GROUP BY kind` |
| `acceptance_suite_baselines` / `acceptance_failure_baselines` | **0 rows / 0 rows** | `SELECT count(*) FROM …` |
| live-content growth | pre-migration copies (`VACUUM INTO`, so compact): 4,308,992 B on 11-18 → 5,500,928 B on 11-29 | `ls -la control.sqlite.pre-v24-* control.sqlite.pre-v25-*` |
| `dbstat` in Orca's runtime | available read-only in `node:sqlite` (Node v22.23.4) | `node -e` with `new DatabaseSync(path,{readOnly:true})`, `SELECT … FROM dbstat` |

The tester's machine reported 109 MiB (`execution_snapshots` 50.7 MiB) and "about 40 MiB" in
`commands`/`outbox`/`checkpoints`/`requirement_drafts` (#560, handoff); no per-table readout of those exists.

## 2. Decisions per table

### 2.1 `commands`: no retention

What reads it: replay and conflict detection by id (`commandLedger.ts:178`, `:344`, `:467`; `commands.ts:31`), and
**existence as "already done"** for deterministic ids — `webService.ts:1005`, `:1117`, `:1150`, `:1196`, `:1312`, `:1552`,
`:2183`, `softLoopSettlement.ts:99`, `systemDebug.ts:529`, `schedules/pass.ts:77`, `:169-170`, `autoConfirm.ts:37`;
`autoConfirm.ts:54` reads the **first** accepting principal (`ORDER BY rowid LIMIT 1`). Deleting a row re-enables an
action or changes whose name it carries. The 11-29 Correction's table says the same. Locally the table is 925,696 B.
Not justified, so not done. Two cheaper levers are recorded, **not** proposed now:
- `shutdown` rows are epoch-keyed (`shutdownCommandId`, `panel/controlLifecycle.ts:83-85`) and are half the table here
  (123/204 rows); an old epoch's row is never replayed. A future `shutdown`-only rule is the one safe candidate.
- `result`/`body_json`/`response_bytes` hold the same bytes three times; dropping one copy is a ledger-format change with
  old-reader risk, for 154,069 B here.
Trigger to reopen either: the by-table readout (§3.1) on a real machine shows `commands` as a material share of the file.

### 2.2 `outbox`: no retention

Most kinds are durable records read by id or by run, not a queue: `archive` (`acceptAttempt.ts:71`,
`savedResultRecovery.ts:44`, `queries.ts:389`), `report` (`executionDriver.ts:1804`, `:2008`, `schedulerBridge.ts:68`),
`acceptance` (`reopenTask.ts:45`), receipts whose presence is idempotency (`requirementCalls.ts:266`,
`quotaProbeCall.ts:95`, `liveCeiling.ts:110`, `integrationResolve.ts:102`, `:216`), `estimate-contract`
(`estimator.ts:185`). `delivered` has no retention meaning for those (many are inserted with `delivered=1`, e.g.
`singleCallLedger.ts:101`). 352,256 B here. Not justified, not done.

### 2.3 `acceptance_suite_baselines` (and `acceptance_failure_baselines`): retained by design — #591 criterion 3

One row per `(repo, base commit, command, setup digest, reporter)` (schema in `migrations.ts`), first write wins and a
different second observation throws `acceptance-suite-baseline-conflict` (`acceptanceSuiteBaseline.ts:76-78`). It is not a
cache to evict: deleting a row lets a later, possibly flaky, base run replace the remembered count, so the same tip could be
judged differently — the 11-29 Correction's "removing rows changes … acceptance". Growth is one small row per distinct
acceptance base, i.e. bounded by the group acceptances that ran; here it is **0 rows**. Policy: **kept for the life of the
store; never pruned.** This is the explicit policy #591 criterion 3 asks for, and §3 makes it visible in `gc` and
`status --disk`. `ARTIFACT_HOLDER_TABLES` (`artifactReclaim.ts:65`) keeps classifying it as `global` (references only).

### 2.4 VACUUM: not now

- VACUUM returns **free pages** only. Pages become free when rows are deleted or shrunk; the deleters are the record prune
  (off by default since Revision 2), `orca gc --apply` on `artifacts` rows (`artifactReclaim.ts:628`), the activity cap
  (`ACTIVITY_RETENTION = 500`, `activity.ts:69`, `:80`) and small bookkeeping deletes. In NONE mode SQLite reuses free
  pages for later inserts, so the file does not grow while they last.
- Here the free pages (913,408 B) all come from the one prune pass. The two compact copies show about 1.19 MB of new
  content over 11 days, so ordinary use refills them on the order of a week (derived from §1, not a growth model).
- On the tester's machine the bytes are live rows (`execution_snapshots`, `commands`, …), which VACUUM does not touch.
- Cost of any VACUUM: an exclusive rewrite with up to the file's size again in temporary disk; only the panel's single
  writer can run it (the service lock, `store.ts:94`, `:100`), so it means panel downtime or a stall of its synchronous
  connection; the CLI's read-only opens wait on `busy_timeout=5000` (`store.ts:132`).
So nothing is built now. When the record prune is turned on for real (row-reclaim Revision 2, "reconsider when"), the
recommended route is: convert to `auto_vacuum=INCREMENTAL` **inside the next schema migration's open** — the panel is
already down, the service lock is held, and the open already writes a full `VACUUM INTO` copy (`store.ts:150`) — then let
each prune batch call `PRAGMA incremental_vacuum(<pages it freed>)`. No person action, no separate downtime. Rejected for
then: a person-run `orca gc --vacuum` (a recurring human step) and a VACUUM at an arbitrary panel start (a full rewrite at a
moment no one chose, row-reclaim §3 item 8).

## 3. What is built (the smallest change that closes the debt)

### 3.1 The by-table readout, read-only

`orca gc --include-records` (already a read-only open, `recordPrune.ts:265-279`; `gc.ts:187-190`) adds a table of every
table in the store: rows, bytes (`dbstat`, pages incl. overflow) and its retention class (§3.2); and the page facts
(page size, pages, free pages and their bytes, `auto_vacuum` mode). `status --disk` (`status.ts:426-467`) adds one part to
its line, from the same read-only open it uses for the prune fact (`recordPruneFact`, `status.ts:486-497`):
`database pages 1363 × 4K, free 223 (892K, reused before the file grows), auto_vacuum none, suite baselines 0 (kept)`.
If `dbstat` is unavailable the table says `bytes unavailable`, never `0` (11-29 Correction). This is what the tester's
machine must report before any further #560 retention is designed.

### 3.2 A retention class per table, enforced

`src/control/tableRetention.ts` exports `TABLE_RETENTION: Record<string, "kept" | "capped" | "pruned-field" | "owner-deletes">`
for every table the schema creates: `activity` `capped` (500/group); `execution_snapshots` `pruned-field` (record prune);
`artifacts` `owner-deletes` (`gc --apply`); `commands`, `outbox`, `checkpoints`, `requirement_drafts`,
`acceptance_suite_baselines`, `acceptance_failure_baselines` and the rest `kept`. A test opens a fresh temp store and
requires the set of `sqlite_master` tables to equal the record's keys, so a new table does not merge without a written
class — the gap #591 found (a table added with no policy). `scripts/guardTests.mjs:17` gains this test for
`src/control/migrations.ts`, as it already does for `artifactReclaim.test.ts`. The class is a statement, not a deleter:
nothing reads it to delete rows.

### 3.3 Rule 17

No new write anywhere: both additions are read-only opens of the existing control database. Tests use temp control dirs
(`ORCA_CONTROL_DIR` / `--control-state-dir`).

## 4. Rejected alternatives

1. **Newest-N or age retention on `commands`/`outbox`.** Changes replay and "already done" answers (§2.1-§2.2), for under
   1.3 MB here.
2. **Evicting suite baselines by age or by live group bases.** Changes acceptance (§2.3); the 11-29 Correction withdrew it.
3. **VACUUM or incremental conversion now.** Nothing material to return (§2.4); cost is certain.
4. **Retention on `checkpoints`/`requirement_drafts`.** Same authority argument (11-29 Correction table); no measurement
   here asks for it.

## 5. Acceptance criteria

Gate `npm test` (Rule 18) with these cases selected; temp control dirs only; mutations in a `git clone --local` copy,
each seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| T1 | `gc --include-records --json` lists every table with rows and bytes; a fixture with 3 suite-baseline rows shows `3` and class `kept`; page facts equal `PRAGMA` values read in the test. | Omit `acceptance_suite_baselines` from the readout. |
| T2 | A fixture with deleted rows (free pages > 0) makes `status --disk` print the free page count and bytes and `auto_vacuum none`. | Print `page_count` as the free count. |
| T3 | Read-only: the control dir's file bytes and entries are equal before and after both commands. | Open the store writable in the readout. |
| T4 | With `dbstat` made unavailable (stub), the readout says `bytes unavailable`, not `0`. | Default bytes to 0. |
| T5 | Guard: a migration adding a table that `TABLE_RETENTION` lacks fails the guard test; the selector picks that test when only `migrations.ts` changes. | Drop the new test from `guardTests.mjs`. |
| T6 | No deleter reads `TABLE_RETENTION` (grep-based test over `src`). | Import it in `recordPrune.ts`. |

## 6. Open questions

None blocking. The tester's by-table readout (§3.1) decides whether §2.1's `shutdown`-row rule or the format change is ever
worth a design; until then both stay unbuilt.

## Revision 1 — review round 1 (2026-12-02, Orca session b1bc857e)

Author: Claude Opus 5.5 (subagent of Orca session `b1bc857e`), 2026-12-02, against `main` at `de3490c8`. Answers the independent
review of this spec (10 points; 4 MUST, 4 SUGGEST, 2 IGNORE). Text above is left as written; where it is wrong, this section
says so and wins. Principle applied to every choice: overall optimum, least technical debt, least human intervention.

### R1.1 [MUST 1] the tester's machine does have a per-table readout — correction to §1 and §3.1

§1's sentence "no per-table readout of those exists" is **wrong**. Issue #560's body carries the tester's `dbstat` output
(`select name, sum(pgsize)/1e6 mb from dbstat group by name order by mb desc limit 6`, Orca `ebbe3209`, 2026-11-27):
`execution_snapshots` 50.71 MB, `commands` 16.07, `outbox` 14.69, `checkpoints` 7.54, `runs` 4.65, `requirement_drafts` 3.24,
of a 109 MB file. `commands`+`outbox` are about 28 % of it. The no-delete conclusions of §2.1/§2.2 stand: they rest on the
readers (§2.1, §2.2, R1.2), not on size, and `execution_snapshots` is still the largest table by a factor of three.

What is missing is the **in-table split** (by verb; how much of `commands` is the duplicated result columns), not a per-table
readout. §3.1's sentence "This is what the tester's machine must report before any further #560 retention is designed" is
replaced by a numeric reopen condition (Rule 4):

> Reopen §2.1 or §2.2 when, on a machine whose record prune has completed at least one pass, `orca gc --include-records --json`
> reports `commands` or `outbox` at **≥ 25 %** of the database's bytes (`records.database.tables[].bytes` over
> `pageCount × pageSize`). The first candidate is then the column de-duplication of R1.10, not row deletion.

### R1.2 [SUGGEST 2] adopted: more readers, and the outbox queue kinds

Added to §2.1's readers (all deleting-changes-behaviour; one crashes): `savedResultRecovery.ts:100` reads a command row with
`.get(...)!` — a deleted row is a crash, not a re-allowed action; `usageSettlement.ts:285`, `terminalRunClosure.ts:41`, `:61`,
`savedResultNoDispatch.ts:41`, `agentUpdates.ts:165`, `systemDebug.ts:557`, `autoConfirm.ts:81`, `modelReview/run.ts:54`.
Added to §2.2: the queue kinds (`OUTBOX_QUEUE_KINDS`, `outboxKinds.ts:18`) are enqueued by deterministic id with
`ON CONFLICT DO NOTHING` (`cleanup.ts:31`, `checkpoints.ts:131`, `commands.ts:81`, `usage.ts:66`): deleting a delivered queue
row lets the next enqueue insert it again and re-deliver it. Path corrections: `panel/controlLifecycle.ts:83` is
`src/panel/controlLifecycle.ts:83`; `gc.ts:187-190` in §3.1 is `src/commands/local/gc.ts:187-189` (`src/control/gc.ts` is
another file).

### R1.3 [SUGGEST 3] adopted: the shutdown-row bytes, with the exact SQL

§2.1's "457,074 B of column text" is not reproducible and is withdrawn. Measured read-only on the same database, Orca `de3490c8`:

```
sqlite3 -readonly "file:$HOME/.orca/control/panel/control.sqlite?mode=ro" \
  "SELECT count(*), sum(length(CAST(result AS BLOB))+length(CAST(body_json AS BLOB))+length(CAST(response_bytes AS BLOB))),
          sum(length(CAST(raw_request_json AS BLOB))+length(CAST(effective_payload_json AS BLOB))+length(CAST(authority_command_json AS BLOB)))
   FROM commands WHERE verb='shutdown'"
123|346005|103197
```

So the 123 `shutdown` rows carry 346,005 B in the three result copies and 103,197 B in the three request columns
(449,202 B together; the reviewer's figure).

### R1.4 [IGNORE 4] no change

§2.3 stands: suite and failure baselines are kept for the life of the store.

### R1.5 [MUST 5] VACUUM: the conversion happens after the migration's COMMIT, never inside it — and it is built now

§2.4's "convert to `auto_vacuum=INCREMENTAL` **inside the next schema migration's open**" is wrong as a mechanism: the migration
runs inside `BEGIN IMMEDIATE` (`store.ts:152-154`); `VACUUM` there fails ("cannot VACUUM from within a transaction"), and
`PRAGMA auto_vacuum=INCREMENTAL` inside a transaction on a non-empty database does not persist (reads back `0`). The
`VACUUM INTO` at `store.ts:150` converts only the copy. Temporary disk for an in-place `VACUUM` is up to about **twice** the
file (the rebuilt copy plus the rollback journal), not once.

Decision (replaces §2.4's "not now" and §4 item 3): build the conversion now, unconditionally, because every later route costs
a person or a stall and this one costs neither.

1. **New stores are born incremental**: `PRAGMA auto_vacuum=INCREMENTAL` runs on the empty file before `initialSchema`
   (outside the creating transaction). Free pages of a new store are returned by `PRAGMA incremental_vacuum`.
2. **Existing stores convert once, at the next schema migration**: after the migration's `COMMIT` and after the backup
   rotation (`pruneOwnBackups`, so the old copies are gone before the rewrite needs space), and only when `auto_vacuum` reads
   `0`, the open runs `PRAGMA auto_vacuum=INCREMENTAL; VACUUM` **outside any transaction**. The panel is already down for the
   migration and holds the service lock; the 109 MB store rewrites in seconds. No gate on the record prune: waiting for it
   would mean a second downtime later.
3. **Failure is non-fatal**: any error from the conversion leaves the store open and migrated (SQLite rolls the `VACUUM`
   back, the header still says `0`), writes one stderr line `orca-control: auto_vacuum conversion failed: <message>`, and
   `status --disk` keeps showing `auto_vacuum none`. The next migration tries again. A failed conversion never fails the open.
4. **Returning pages**: each record-prune batch runs `PRAGMA incremental_vacuum` inside its own transaction, after its
   updates (it is a no-op in `none` mode). That is the only deleter whose freed space is material; the activity cap and the
   state deletes are refilled by the next inserts.
5. **Visible**: `status --disk` shows the mode (`auto_vacuum none|incremental|full`) beside the page facts (§3.1).

Still rejected: a person-run `orca gc --vacuum` (a recurring human step) and a `VACUUM` at an arbitrary panel start.

### R1.6 [MUST 6] "the rest kept" is false: a fifth class, `state`

`grep -rnoE "DELETE FROM [a-z_]+" src` at `de3490c8` finds lifecycle deletes in `group_edges`, `group_orchestration`, `meta`,
`projection_journal`, `recovery_blockers`, `spend_caps`, `spend_cap_blocks`, `step_heads`, `stop_intents` (plus `activity` and
`artifacts`, already classed). The classes become:

| class | meaning | tables |
|---|---|---|
| `kept` | Orca never deletes a row | every table not listed below, incl. `commands`, `outbox`, `checkpoints`, `requirement_drafts`, both baselines tables, `sqlite_sequence` |
| `capped` | a bound deletes the oldest | `activity` (500/group), `projection_journal` (`oldest_retained_seq`) |
| `pruned-field` | rows stay, a field is pruned | `execution_snapshots` (record prune) |
| `owner-deletes` | a person's command deletes | `artifacts` (`orca gc --include-artifacts --apply`) |
| `state` | a row is current state, deleted when it ends | `group_edges`, `group_orchestration`, `meta`, `recovery_blockers`, `spend_caps`, `spend_cap_blocks`, `step_heads`, `stop_intents` |

A test reads every `DELETE FROM <table>` in `src` and requires that table not to be `kept`, so the class cannot silently go
false again.

### R1.7 [SUGGEST 7] adopted: `retention` on `ARTIFACT_HOLDER_TABLES`, no new registry

§3.2's `src/control/tableRetention.ts` / `TABLE_RETENTION` is **not built**. Each `HolderTable` entry in
`ARTIFACT_HOLDER_TABLES` (`artifactReclaim.ts:61`) gains a required `retention` field. The existing guard
(`tests/control/artifactReclaim.test.ts`, "every table and column of a fresh store is classified") already requires the
fresh store's tables to equal the registry's keys, and `scripts/guardTests.mjs` already selects it for `migrations.ts`; the
type makes the field mandatory. One registry, one guard, nothing new to keep in step.

### R1.8 [MUST 8] T3 must be able to go red

T3's mutation is changed to "open the readout's connection writable **and** run `ANALYZE` in it" (a write that creates
`sqlite_stat1`): the before/after byte comparison then goes red. "Open it writable" alone writes nothing in DELETE journal mode
and could not.

### R1.9 [SUGGEST 9] adopted: T5 and T6 dropped

T5 is the existing guard (R1.7). T6 guarded an unproposed future and is dropped (Rule 2).

### R1.10 [IGNORE 10] recorded

On this machine the duplicated result columns are about half of `commands`' pages; on the tester's machine that is about
5-8 MB. When R1.1's reopen condition fires, column de-duplication is the first candidate, before any row deletion.

### R1.11 Acceptance criteria (replace §5)

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| T1 | `gc --include-records --json` lists every table with rows, bytes and class; a fixture with 3 suite-baseline rows shows `3` and `kept`; page facts equal the `PRAGMA` values read in the test. | Omit `acceptance_suite_baselines` from the readout. |
| T2 | A fixture with free pages makes `status --disk` print the free page count and bytes and the `auto_vacuum` mode. | Print `page_count` as the free count. |
| T3 | Read-only: the control dir's files are byte-equal before and after the readout and `status --disk`. | Open writable and run `ANALYZE`. |
| T4 | With `dbstat` unavailable (stub), the readout says `bytes unavailable` (`null` in JSON), never `0`. | Default bytes to 0. |
| T7 | A new store reads `auto_vacuum` = 2 (incremental). | Drop the pragma before `initialSchema`. |
| T8 | A `none` store at an older schema version is `incremental` after its migrating open, with 0 free pages. | Run the conversion inside the migration transaction (or not at all). |
| T9 | A conversion that throws leaves the store open, migrated, still `none`, and prints the stderr line. | Remove the `try` around the conversion. |
| T10 | A store already at the current version is not rewritten at open (file bytes equal). | Convert at every open. |
| T11 | A record-prune batch in an incremental store leaves 0 free pages and a smaller file. | Remove the `incremental_vacuum` call. |
| T12 | Every table with a `DELETE FROM` in `src` has a class other than `kept`. | Class `group_edges` as `kept`. |
