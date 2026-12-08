# Open-group deltas: a generation-bound cursor, and terminal counts advanced in memory

Issue #644 / #646e · 2026-12-08 · Orca session (fourth round of 2026-12-08) · base: `main` at `docs(handoff): Orca #644
next-session order and #646e ruling`, plus the cherry-picked parked server half (`3ec097e0`).

This implements the human's §8 ruling (A) in `2026-12-08-terminal-counts-and-web-open-read-design.md` (hereafter **the
#646e spec**): open deltas come before the Web switch. It amends the #646e spec where it says so; that text is kept as
written. It meets the cursor-safety design (`2026-12-05-open-membership-cursor-safety-design.md`): "Eventual open deltas
must bind a generation or a separately proven reset boundary".

An independent review (same session) returned APPROVE WITH CHANGES. Every finding was adopted, and the text below
already includes them; §9 records the disposition.

## 1. Problem, measured

The #646e spec §8 measured at 20,000 archived groups (p50, Node v24.22.3, macOS arm64):
- today's 2 s Web tick, `/summary?sinceChangeSeq`: 0.61 ms (50 open), 0.67 ms (500 open);
- `/open-groups` with the index: 19.0 ms and 47.3 ms, because the indexed reader always answers a full reset;
- `terminalCounts` alone: 9.2 ms, O(terminal rows).

The switch is held until an open tick is within the #646e spec §7.5 bound: p50 ≤ 2× the delta tick, or ≤ 5 ms.

Two costs have to go:
1. the reset on every tick (O(open), so 30–70× the delta tick);
2. counting every terminal row on every tick.

## 2. The generation

### 2.1 Why the reader resets today

`readOpenGroupSummaryScoped` (`src/panel/controlViews.ts`) already computes a delta on the live path when the journal
covers the cursor:
- the changed ids come from `projection_journal`, without flow groups;
- each one is classified live from its body;
- the open ones are summarised;
- `removedGroupIds` = changed ∖ open.

The indexed mode forces a reset because a numeric `changeSeq` cannot tell apart a client that holds it from before an
unjournaled write and one that holds it from after. The cursor-safety design lists those writes:
- raw `UPDATE`/`INSERT`;
- raw `DELETE`;
- `INSERT OR REPLACE`, including onto another row's rowid. With `recursive_triggers` off, that last one fires no delete
  trigger.

### 2.2 Fact A — in this process, open membership and the terminal key change only through journaled writes

- Open membership and the terminal key are pure functions of `groups.body` plus the flow role (`flowRoleSql`, read from
  the same row).
- `tests/control/groupWriteBoundary.test.ts` (AST) proves which runtime code may write `groups`: only
  `src/control/groupWrites.ts`, plus `migrations.ts` (exempt as a whole) and `projectionJournal.ts`'s `projection_seq`
  counter.
- `writeGroupBodyInTransaction` and `insertGroupInTransaction` call `recordProjectionChange` in the same transaction.
- Two named seams in `migrations.ts` are imported at run time (`quotaRest.ts`, `groupDone.ts`). Criterion 3b
  enumerates every runtime-reachable statement in `migrations.ts` that writes `groups`, and asserts that each one runs
  only at open or journals the group.
- The panel opens the control store through one connection (`openControlStore`), in `journal_mode=DELETE`.

**Not claimed.** The other inputs of the summary bytes and needs-you do not all move with the journal:
- runs, work items and estimates are journaled by hand at about 10 call sites;
- the config defaults behind `awaitingConfirm` are not journaled at all.

These are the same gaps today's `/summary` delta has. Open deltas neither widen nor close them. Delta parity
(criterion 1) is therefore stated over open membership, `removedGroupIds` and the terminal counts, and over the summary
bytes only for journaled commands.

### 2.3 Fact B — SQLite reports any commit by another connection

`PRAGMA data_version` was measured this session with `node:sqlite` v24.22.3 on a `journal_mode=DELETE` file (scratch
`dv2.mjs`). Result:
`{"start":1,"afterOwn":1,"afterForeign":2,"inSnap":2,"foreignDuringSnap":"blocked:database is locked","afterSnap":2,"mutantSawCommit":true}`.
- A commit on the same connection leaves the value unchanged.
- A commit on another connection changes it.
- Inside a read snapshot the value stays fixed, because the shared lock blocks foreign writers.
- A value read before `BEGIN` can miss a commit that lands between that read and `BEGIN`.

### 2.4 The generation itself

- A per-process counter in memory, attached to the store, starting at 0 when the store opens.
- The read takes `BEGIN`, runs its first statement, then reads `PRAGMA data_version` inside the snapshot.
- One shared observer, `observeForeignCommits(store)`, compares the value with the last one observed on this store. If
  it differs, it increments the counter and remembers the new value.
- A body moved without a journal row was written by another connection (Fact A). That commit is visible to this
  snapshot, so the generation answered here differs from the one any earlier answer carried, and a client's next delta
  resets.
- The counter over-resets on any foreign commit to any table. While the panel runs, only an unsupported raw `sqlite3`
  session can make one, because a store writer needs the service lock (`assertOwner`). Criterion 7 measures that
  normal operation never moves the counter.
- The epoch covers process restarts, so the counter need not persist.

## 3. Wire

`GET /api/control/open-groups?sinceChangeSeq=N&generation=G`
- `generation` is a canonical decimal safe integer. Give both keys or neither; anything else is `query-invalid` (a
  dedicated parser, as `retryPreviewQuery` does).
- **Reset** (`resetRequired: true`, the whole open set) when any of:
  - there is no query;
  - `G` ≠ the current generation;
  - `N` > `changeSeq`;
  - `N` is older than the journal retention (64 sequences, as `readProjectionChanges`).
- **Delta** (`resetRequired: false`) otherwise, in both membership modes. A delta classifies every changed id live, so it
  never consults the index. The index serves the reset path only; the existing parity criteria keep the two equal.
- A request with only `sinceChangeSeq` keeps today's behaviour byte for byte: the indexed mode resets, and the live mode
  answers a covered delta. The route has no production client, only tests.
- The response gains:
  - `generation: number`, always;
  - `since: {changeSeq, generation} | null`, an echo of the request cursor, used by the reducer (§5).

  `schema` stays `orca-control-open-groups-v1`; both fields are additive.
- `terminalCounts` is present on every reset and on every non-empty delta. It is absent only on the unchanged tick,
  which has no changed id, where it means "the same as at your cursor". The payload is O(buckets).

## 4. Terminal counts, advanced in memory from the projection

The #646e projection stays, as the human ruled ("exact terminal counts by projection", master spec §9.7 addendum 5,
item 2): rows `derived_group_terminal`, its state, its covering index, the backfill lane and the orphan sweep, unchanged
from the parked branch. There are no new DDL and no new triggers. What changes is how often it is read.

- **Per-process count state.** `{generation, changeSeq, keyById: Map<id, bucket>, tally: Map<bucket, n>}`, held beside
  the generation observer.
- **Rebuild** in the read snapshot, when any of:
  - the process has no state yet;
  - the generation moved;
  - the journal no longer covers the state's `changeSeq`.

  The rebuild uses the parked indexed read with one change: rows are returned per id, not grouped.
  ```sql
  SELECT t.id, t.repo_id, t.kind, t.requirement FROM derived_group_terminal t
  JOIN derived_group_membership m ON m.id=t.id AND m.membership=t.kind
  WHERE EXISTS (SELECT 1 FROM groups g WHERE g.id=t.id)           -- review #1: rowid REPLACE leaves fact+row behind
    AND NOT EXISTS (SELECT 1 FROM derived_group_membership_dirty d WHERE d.id=t.id)
  ```
  plus every dirty key classified live from its body. When the projection is not ready, it falls back to the live
  oracle (`liveTerminalCounts`, O(groups): 379 ms at 20k, below).
- **Advance** in the read snapshot, when the generation is unchanged and the state is behind:
  - take `readProjectionChanges(state.changeSeq)`;
  - re-key each changed id from its current body: the bucket, or nothing if it is open, flow, unreadable or gone;
  - move its tally from the old bucket to the new one.

  Cost O(changed). Each changed id costs one body parse. The open reader already parses the open ones; the terminal ones
  are parsed only here.
- **Counts are a pure function of the bodies at `(generation, changeSeq)`** (Facts A and B). Rebuild and advance
  therefore reach the same answer, and criterion 4 checks it after every step.
- **Rebuild cost**, measured this session (scratch `rebuild.mts`, 20,000 archived, 1,762-byte bodies, 10 repos, median
  of 7, Node v24.22.3, branch at `6fe9fd35`):
  - live oracle in JS: 378.7 ms;
  - one SQL `json_extract` pass: 203.2 ms.

  The projection rebuild is the parked indexed read (9–11 ms as a `GROUP BY`) returning 20k rows. Criterion 8 records it.
- This removes, compared with the first draft of this spec:
  - the totals table and its triggers;
  - the triggers on `groups`;
  - the once-per-process trust check and its lane restart;
  - the memo and send rule.

  The rollback-build defence is the parked one, the fact-kind join, now paid only at rebuild.

## 5. Web

The Web follows the #646e spec §3 and §7.6–§7.7, with these changes:
1. The cursor is `(epoch, generation, changeSeq)`. The tick sends `sinceChangeSeq` and `generation` together.
2. A reset replaces the open map, as in §7.7: a distinct `open-summary` event, and `withoutStale` never prunes the
   selected or displayed id. The consecutive-open-set diff of §7.7 applies to resets only.

   A reset of the same epoch is applied only if its `(generation, changeSeq)` is at or past the client's, compared in
   that order. The generation never decreases within an epoch. So a late reset from an overlapping tick cannot roll the
   map back.
3. A delta is applied only when its `since` equals the client's current cursor, generation included. Anything else is
   dropped: a stale or overlapping tick (review #3 and #4). The next tick asks again from the current cursor, so nothing
   is lost. When it is applied:
   - its groups merge into the open map;
   - `removedGroupIds` leave it;
   - `unreadable` entries move as the existing reducer does them (`without`, review #9).
4. When present, `terminalCounts` replaces the client's counts. A delta that is dropped carries none in, so overlapping
   ticks cannot leave stale counts behind.
5. The `openRead` client constant restores the `/summary` tick for one release.

## 6. Criteria

Each criterion counts only after its named mutant has been seen red.

1. **Delta parity.**
   - Setup: random sequences over 150 groups of canonical commands (create, archive, close, unarchive, requirement
     edits, flow children), with the membership turn run at random points, in both membership modes.
   - Check: a client that applies every delta from its cursor holds exactly the open map, the `removedGroupIds` effect
     and the terminal counts that a fresh reset gives at the same state. For journaled commands it also holds the same
     summary bytes.
   - Mutants:
     - removed ids are not sent;
     - the flow filter is dropped;
     - the advance skips an id that turned terminal → open.
2. **A foreign write resets.**
   - Setup: a second connection to the same file makes each of these writes:
     - a raw `UPDATE` across the open boundary;
     - a raw `DELETE`;
     - an `INSERT OR REPLACE` onto another row's rowid;
     - a write to an unrelated table.
   - Check, before and after the membership turn: the next request with the old `(G, N)` answers `resetRequired: true`
     with the true open set and true counts.
   - Mutants:
     - the counter is not incremented;
     - `data_version` is read before `BEGIN`, with a seam that commits on the second connection between that read and
       `BEGIN`;
     - each route keeps its own observer.
3. **Compatibility and Fact A.**
   - (a) Without `generation`, the answer is byte-equal to the pre-change reader on the same fixture. Malformed queries
     are refused.
   - (b) Every runtime-reachable `migrations.ts` statement that writes `groups` is listed and justified. Mutant: a seam
     that writes a body without journaling.
4. **Counts: rebuild equals advance equals the oracle.**
   - Check: after every step of criterion 1 and of the parked #646e random fixture, which includes rowid REPLACE.
   - Mutants:
     - the `EXISTS groups` term is dropped (the REPLACE fixture);
     - the dirty keys are left out of a rebuild;
     - the advance does not remove the old bucket.
5. **Reducer.**
   - Checks:
     - a delta whose `since` is not the current cursor is dropped, including a delta from another generation that
       arrives after a reset at the same `changeSeq`;
     - overlapping ticks (A answered after B, B before A) never leave the counts or the open map stale.
   - Mutants:
     - the comparison is on `changeSeq` only;
     - counts are kept from a dropped delta.
6. **Rollback build.** A stale row seeded as an unaware build would leave it is not counted after a rebuild:
   - a row whose fact is `open`;
   - a row whose fact kind differs.

   Mutant: the fact-kind join is dropped.
7. **Real panel.** On the compiled panel with an isolated state directory, the generation:
   - stays the same over 5 minutes idle;
   - stays the same over a run of canonical commands through the socket;
   - moves once on one raw `sqlite3` write.
8. **Cost.**
   - Fixture: 20,000 archived groups (2,000 per repo); open = 50 and 500; p50 over ≥ 200 ticks; indexed mode. A separate
     arm records the live mode.
   - Arms:
     - the unchanged tick;
     - one open group changed;
     - one archive;
     - a reset;
     - a rebuild;
     - for comparison, `/summary?sinceChangeSeq`.
   - Bounds:
     - the unchanged and one-change ticks ≤ 2× the `/summary` delta, or ≤ 5 ms;
     - the archive tick ≤ 5 ms;
     - the rebuild recorded, with no bound, since it runs once per process or foreign commit.
   - Each recorded number carries its command and commit.
9. **Drill.** The #646e drill arm:
   - 944fc9a9 archives, unarchives and closes;
   - then the new build rolls forward;
   - counts parity holds after the first rebuild.

## 7. Order

Each step merges into `main` with `--ff-only`, behind `npm test`.
1. Branch `646e-open-deltas` off `main`, with `3ec097e0` cherry-picked (done). The pushed branch is not rewritten.
2. The generation observer and the count state (criteria 2–4 and 6).
3. The open-groups parser, the delta path and the `since` echo (criteria 1, 3 and 8).
4. The Web switch (the #646e spec criteria 5 and 6, plus criterion 5 here).
5. The drill (criterion 9) and the real-panel check (criterion 7).

The release follows: one `npm run test:full` and one `orca panel install`, together with A0', as the human ruled.

## 8. Rollback

- The Web constant restores the `/summary` tick.
- The query key and the response fields are additive.
- The projection is as in the #646e spec (`membership-exit` removes it).
- The generation and the count state live in memory only.

## 9. Independent review disposition (same session; verdict APPROVE WITH CHANGES; all adopted)

1. **Critical: rowid `INSERT OR REPLACE` fires no delete trigger, so totals would drift.**
   - Adopted by removing totals and the `groups` triggers (§4).
   - The rebuild joins `groups` with `EXISTS`.
   - A foreign REPLACE moves the generation, which forces a rebuild.
   - REPLACE is in criteria 2 and 4.
2. **Trust check: false mismatches, no repair possible under `query_only`, the lane never visits fact-`open` rows.**
   - The trust check is removed.
   - The fact-kind join (the parked defence) runs at rebuild.
   - Criterion 6 seeds the fact-`open` case.
3. **"Absent means unchanged" breaks under overlapping ticks.**
   - The memo is removed.
   - Counts ride on every reset and non-empty delta.
   - The reducer drops any delta whose `since` is not its cursor (§5.3, criterion 5).
4. **The reducer must check the generation.** Covered by the `since` echo, which includes the generation (§5.3,
   criterion 5).
5. **Fact B was measured in WAL; the "before snapshot" mutant cannot go red.**
   - Re-measured in DELETE mode (§2.3).
   - The mutant is redefined as a read before `BEGIN`, with a seam that commits in between.
6. **Fact A is narrower than claimed.**
   - §2.2 now states what is and is not claimed.
   - Criterion 1 scopes summary bytes to journaled commands.
   - Criterion 3b covers the runtime-imported `migrations.ts`.
7. **O(schema) inspection on every counts read.** Inspection now runs at rebuild only. The live mode gets its own cost
   arm.
8. **Triggers on a core table.** Moot: no triggers are added.
9. **Unreadable entries in deltas.** Handled by §5.3.
10. **Keep the counts in memory.**
    - Adopted, with the projection kept as the rebuild source, as the human ruled.
    - Measured: a pure in-memory rebuild costs 203–379 ms at 20k (§4). The projection rebuild is ~10 ms class. The
      projection is therefore kept, and only the totals, triggers and trust check of the first draft are dropped.

## 10. As implemented (same session): measurements and corrections

### 10.1 Corrections to the text above

The text above is kept as written; these corrections override it where they differ.

1. **Response fields are always present.** §3 and criterion 3a said that a request without `generation` keeps
   byte-identical v1 bytes. The Web's cold read has no cursor, and it still needs the counts. So:
   - `generation`, `since` and (on a reset or a moved delta) `terminalCounts` are always added;
   - a v1 cursor without `generation` keeps its old semantics: the indexed mode resets, the live mode answers a covered
     delta;
   - criterion 3a is "equal except for the additive fields".
2. **Unaware-build rows.** The fact-kind join (§4) excludes a stale row, but the group behind it still has to be counted.
   The rebuild also classifies live, from its body, every terminal fact with no row of its own kind.
   - Remaining gap, accepted: an unaware build that changes an archived group's repo or requirement bit without changing
     its kind leaves a row with a stale key.
   - Only a build that has the v1 writer but not the terminal writer can do that, and none is released: 944fc9a9 has no
     writer, and the next release has both.
3. **The covering index is dropped.** `derived_group_terminal_counts` has no reader left, because the rebuild reads per
   id. It is removed from the set, which has never been released.
4. **Flow role is immutable.** It is set in the transaction that creates the group (`childPort.importChild`, the
   kernel, the parent) and never changes. So the delta's flow filter only keeps flow ids out of `removedGroupIds`, which
   keeps a tick tiny while flow children are busy. A criterion holds that.
5. **One continuation rule.** A cursor that names a generation is a continuation unless it is stale. A stale cursor has
   no `since` left, and so resets.
6. **Criterion 2's "before `BEGIN`" mutant.** The observer refuses to run outside a transaction
   (`control-projection-transaction-missing`), and that refusal is the criterion. The order inside the snapshot is fixed
   by the route reading `readProjectionState` first.

### 10.2 Mutants seen red

Each was run in a `git clone --local` copy; after every mutant, `git diff` was 0 bytes.
- Task 1, 7 of 7:
  - the generation is never incremented;
  - `EXISTS groups` is dropped;
  - the advance keeps the old bucket;
  - the rebuild drops dirty keys;
  - the fact-kind join is dropped;
  - the unmatched-fact live pass is dropped;
  - the observer runs outside a transaction.
- Task 2, 5 of 5:
  - removed ids are not sent;
  - the flow filter is dropped;
  - the reset is forced again;
  - the generation is ignored;
  - counts are sent on resets only.

  `generation-ignored` and `flow-filter-dropped` were first seen **green**. Their criteria were added: criterion 2 in
  live mode, and the flow-only tick.

### 10.3 Measured (criterion 8)

Command: `BENCH_INDEX=on BENCH_SIZES=20000 BENCH_OPEN=<n> node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts`,
at the commit that adds these arms (`bench: open-delta arms`). Node v24.22.3, macOS arm64, p50 over 200 ticks.

| arm | open = 50 | open = 500 |
|---|---|---|
| `/summary?sinceChangeSeq` (today's tick) | 0.74 ms | 0.87 ms |
| open delta, unchanged (no counts) | 0.69 ms | 0.60 ms |
| open delta, one open group changed (counts sent) | 1.02 ms | 1.24 ms |
| open delta, one archive or unarchive (counts sent) | 1.23 ms | 1.06 ms |
| after one foreign commit (reset + count rebuild) | 59.7 ms | 72.8 ms |
| `terminalCounts` whole read, per id (the rebuild's count part) | 42.9 ms | 45.0 ms |
| for reference, `/open-groups` with a v1 cursor (reset) | 7.6 ms | 38.2 ms |

Every bound of criterion 8 holds:
- the unchanged and one-change ticks are within 2× the `/summary` delta;
- the archive tick is ≤ 5 ms.

The rebuild (~43 ms, slower than the parked 9 ms `GROUP BY` because it returns 20k rows to JS) is paid once per process
and once per foreign commit.

### 10.4 Drill (criterion 9) and real panel (criterion 7)

**Drill.**
- Script: `docs/research/2026-12-08-membership-default-drill.mjs`, extended at the commit `drill: #646e terminal counts
  across the rollback build`.
- Builds:
  - rollback: the deployed release `~/.orca/panel/releases/944fc9a9cde8-2026-12-07T00-24-13-411Z`;
  - candidate: a `git clone --local` of this branch, compiled with `tsc -p tsconfig.build.json`.
- Every arm exits 0:
  - macOS arm64 `/usr/local/bin/node` v24.13.0 (the service's own node);
  - macOS arm64 v24.22.3;
  - the Linux arm64 OrbStack VM `orca-linux-smoke-20261012`, node v24.21.0, with the store on the VM's own btrfs
    (`TMPDIR=$HOME`).
- Observed:
  - Candidate: counts parity, 43 archived.
  - The rollback build unarchives `g-unarchive` and turns `g-reclose` closed, through its own write door. Its GC lists
    the two terminal tables as unclassified and **holds** the aged archived group's artifact; this is safe, but GC is
    defeated, as the #646e spec §7.2 says.
  - After the candidate's `removeTerminalCounts` (the rollback step), the rollback GC classifies every table and
    reclaims the artifact again.
  - Rolled forward: the counts are 42 archived and 1 closed, and they equal the live oracle.
  - Rolled forward without the exit step, with the rollback build writing two more terminal moves: the counts are 44
    archived before and after repair, both equal to the live oracle.
- **Release note:** before rolling back to 944fc9a9, run the candidate's `membership-exit` (it removes the terminal set
  along with v1); otherwise the old GC holds terminal groups' artifacts until it is run.

**Real panel.**
- Script: `docs/research/2026-12-08-open-generation-real-panel.mjs <candidate root> <web dist> 300`, run with
  `/usr/local/bin/node` v24.13.0.
- Setup: the compiled panel on an isolated state directory. Reads and commands go through the compiled CLI over the
  socket.
- Observed:
  - 300 s idle, 29 polls: the generation stays `[0]`;
  - 6 archive/unarchive commands: still 0;
  - one raw `sqlite3` insert: 1, and 1 again on the next read.
- Limit: this panel mounts the control plane with no execution port, so the orchestration pump's own writes are not
  exercised here. They share the store's connection, which by Fact B cannot move `data_version`. The pump's writes are
  covered by the unit criteria, which run the membership turn on the same connection.
