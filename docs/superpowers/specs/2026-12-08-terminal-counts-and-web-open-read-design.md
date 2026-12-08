# #646e: exact terminal counts, then the Web's open-only poll

Issue #644 / #646 · 2026-12-08 · Orca session `35a11b41` · base `main` after A0' (membership index default on, master
spec §9.9). Ruling: master spec §9.7 addendum 5, item 2 — "(a) exact counts by projection, then switch the Web to the
open-only read by default". Supersedes nothing; §9.6 and its Correction stay as written and are the input.

## 1. What has to be exact (inventory, read from `web/src` at this base)

The Web shows three counts that include terminal (archived or closed) groups:

| Surface | Code | Counted by |
|---|---|---|
| Task-list chips Closed / Archived | `GroupList.tsx:207` via `groupCategory.ts:42-52` | `repoId` scope × `archiveKind` (`closed` vs `archived`) |
| Requirements filter Closed (n) / Archived (n) | `RequirementsPanel.tsx:1143`, `partOf` 1064 | groups with a `requirement` block × `repoId` scope × `archiveKind` |
| Board "Archived" column | `BoardView.tsx:339` | `repoId` scope × terminal (both kinds in one column) |

So a terminal group contributes on three keys: `repoId` (the summary's, `GroupSummaryV1.repoId`), `kind`
(`archived` or `closed`, the summary's `archiveKind ?? "archived"`) and `requirement` (whether the summary has a
`requirement` block). An exact answer is the multiset `(repoId, kind, requirement) → n`. The scope filter is
client-side (`inScope(scope, repoId)`), so per-`repoId` rows are enough.

The summary's `repoId` is not one JSON path. It is `archived.plan.repoId`, then the requirement's `repoId`, then
`projectKey`, with diagnostics (`controlViews.ts` 966–970, `usageLedger.ts groupRepoIdOf`). A SQL expression over
`body` would be a second grammar. It would drift, which is the trap the cursor-safety design already named
("share the existing … path rather than implementing a third grammar"). **The three values are therefore computed in
JavaScript, by the same summary code, and stored.**

## 2. Options weighed

- **A. A SQL expression index and `GROUP BY` per poll.** It needs no maintenance code, but its repoId expression is
  not the summary's. Rejected for exactness.
- **B. Counters kept by triggers.** Triggers cannot compute the JS-derived key, so they would have to call back into
  the A grammar. Rejected.
- **C. A derived row per terminal group, written by the membership turn, counted at read time.** (Recommended.)
  - The writer is the membership maintenance turn that already classifies each key. It is bounded (128 keys), resumable
    and the same transaction. When it classifies a key as `archived` or `closed`, it also stores that key's
    `(repo_id, kind, requirement)`, taken from the summary function on that group.
  - A poll counts with `GROUP BY` over a covering index. That is O(terminal) index entries with no JSON. The budget is
    measured, not assumed (§5).
  - Exact O(1) counters were rejected: they would need triggers (B) or a second write path.

## 3. Design (option C)

**Objects.** A new derived object set, versioned on its own, sits beside the membership v1 manifest. The membership v1
DDL is left untouched: its exact-SQL inspection would refuse any change, and the v1 exit is qualified.
```sql
CREATE TABLE derived_group_terminal(id TEXT PRIMARY KEY, repo_id TEXT, kind TEXT NOT NULL CHECK(kind IN ('archived','closed')),
  requirement INTEGER NOT NULL CHECK(requirement IN (0,1))) STRICT, WITHOUT ROWID;
CREATE INDEX derived_group_terminal_counts ON derived_group_terminal(repo_id, kind, requirement);
```
- There are no triggers. Staleness is handled through the membership dirty set and a PK join:
  - an update to `groups.body` deletes the membership fact and enqueues the key as dirty (v1 trigger), and readers
    exclude dirty keys from this table;
  - a deleted group no longer joins to `groups`;
  - the repair turn rewrites or deletes the row in the same transaction as the fact.
- `inspectGroupMembership` gains this set as an optional second manifest, inspected with the same exact-SQL rule:
  - absent: counts come from the live path;
  - exact: counts are read from the index;
  - anything else: the set is refused (`terminal-counts-schema`) and the live path is used.
- Both `membership-exit` and the GC derived-classification list include the set. The GC test asserts it.

**Backfill of existing facts.** Stores that are already `ready` (every store after A0') have terminal facts but no
terminal rows. A one-time lane re-classifies only `membership IN ('archived','closed')` facts. It is bounded at 128 keys
per turn and uses its own anchor in `derived_group_terminal_state(singleton, after_id, complete)`. Until that lane
reports complete, the reader answers counts from the live path.

**Read.**
- `terminalCounts(store)`: with both sets verified, the projection's state complete and the terminal lane complete, the
  answer is
  ```sql
  SELECT t.repo_id, t.kind, t.requirement, count(*)
  FROM derived_group_terminal t JOIN groups g ON g.id=t.id
  WHERE t.id NOT IN (SELECT id FROM derived_group_membership_dirty)
  GROUP BY 1,2,3
  ```
  plus each dirty key, summarised live and added to its bucket. Otherwise the live path summarises every terminal
  group, as `/summary` does today.
- The live path is the parity oracle.
- It runs in the same snapshot as the open read.

**Wire.**
- `/api/control/open-groups` gains `terminalCounts: Array<{repoId: string|null, kind: "archived"|"closed", requirement: boolean, n: number}>`,
  sorted by key.
- `schema` stays `orca-control-open-groups-v1`. The field is additive; the route has no Web reader yet, and the CLI
  ignores unknown fields — the drift test checks this.
- `/summary` and `/groups` are unchanged; they remain the V1 oracle for CLI and socket clients.

**Web (as §9.6 #646e, with the Correction's gaps closed).**
1. The 2 s tick reads `/open-groups?sinceChangeSeq=`. An answer with `resetRequired` replaces the open map only:
   - it does not purge detail caches;
   - `withoutStale` prunes canonical views only for ids that are neither open nor in the terminal map;
   - `removedGroupIds` leave the open map.
2. Chip, requirements and board counts:
   - open groups are counted from the open map;
   - terminal groups are counted from `terminalCounts`, summed over the ids in scope;
   - the terminal map is never used for a count.
3. Terminal groups load only while a surface shows them: the Archived or Closed chip, the requirements closed/archived
   parts, or "Show archived" on the board. Loading walks v2 history pages, and the walk re-runs on `removedGroupIds` or a
   change of epoch.
4. Every id lookup that can hit a terminal group (inventory §2) reads open ∪ terminal. If both miss, it reads the
   group by id (`fetchControlGroup`), so the lookup is never silently skipped. Sites, verified at this base:
   - `App.tsx` 510, 582/587, 604, 694/705;
   - `ControlPanel.tsx` 348, 438, 439, 455;
   - `RecoveryView.tsx:75`;
   - `recoveryTarget.ts:27`;
   - the `FlowBoard.tsx:218` moved-key.
5. A `controlState` flag `openRead` defaults to on. Off restores the `/summary` tick, kept as the rollback for one
   release; it is a client constant, not a setting.

## 4. Criteria (each seen red by a named mutant before it counts)

1. **Parity (server).**
   - Setup: random histories of 300 groups with archive/close/unarchive/requirement/flow/diagnostic bodies, written by
     canonical commands and by raw SQL, interleaved with partial membership turns.
   - Check: after every step, `terminalCounts` (indexed) equals the live multiset computed by summarising every group
     with the `/summary` code.
   - Mutants: a terminal row not excluded when dirty; the requirement bit taken from the body rather than the summary;
     no PK join.
2. **Plan.** The indexed read plans no SCAN of `groups`, and uses `derived_group_terminal_counts`. Mutant: drop the
   index.
3. **Readiness.**
   - A store with ready membership and no terminal set answers from the live path until the lane completes, and gives
     the same answer.
   - A drifted DDL is refused.
   - Mutant: read before the lane completes.
4. **Exit and GC.**
   - `membership-exit` removes both sets.
   - The deployed release's GC (drill, as §9.9) classifies the new table as derived.
   - The default drill gains the counts parity step.
5. **Web (jsdom).**
   - Counts equal the `/summary`-based counts for the same fixture state.
   - Detail caches survive an indexed reset.
   - `removedGroupIds` are dropped.
   - The terminal loader runs only while a surface wants it.
   - Each lookup site resolves a terminal id, either from the map or by its by-id read.
6. **Browser (Playwright, isolated state).** The 2 s poll never requests `/summary`. Chips show the same numbers as
   before the switch for a seeded store. The archived chip loads the archived group, and unarchive from a card works.
7. **Cost.** Bench at 20,000 terminal groups, 2,000 per repo:
   - `terminalCounts` p50 ≤ 3 ms (index-only), recorded with its command and commit.
   - The whole open-groups poll p50 recorded against `/summary` at the same history.

## 5. Order and boundary

The work lands in three commits, each behind its gate:
1. server objects, lane, read and wire (criteria 1–4, 7);
2. the Web switch (5–6);
3. the drill update.

The release follows (master spec §9.7 addendum 5, item 4: one `test:full` and one panel reinstall).

Rollback:
- the Web flag restores `/summary`;
- the server field is additive;
- the derived set is removed by `membership-exit` and ignored by the deployed release, whose GC must still be shown to
  classify it — the drill, before release.

## 6. Open question for the review

The deployed release (944fc9a9) does not know `derived_group_terminal`. Its GC lists an unknown table as
`unclassified` and holds whatever artifact id text the table's rows contain (`artifactReclaim.ts`: an unknown table is
`held-by:<table>`). The rows hold group ids, repo ids and two enums, so they should hold nothing. Whether an
`unclassified` entry blocks `gc --apply` on that release must be measured before release, not assumed. If it blocks,
the set must be created only by a build whose rollback target already classifies it (i.e. ship the classification
one release ahead), or the release must name `membership-exit` as a rollback step.

## 7. Independent review disposition (same session; verdict APPROVE WITH CHANGES; every change adopted)

These items override §§1–6 where they differ. The text above is kept as written.

1. **The key comes from the body, not from the summary** (Critical).
   - The summary reads canonical records, runs and the snapshot. Those can make a group unreadable without any write
     to `groups.body`, so the v1 triggers cannot keep a "summary-exact" count fresh. Running the summary inside the
     128-key turn would also cost a full snapshot per key.
   - One pure `terminalCountKey(body)` gives `{kind: terminalKindOf(body), requirement: hasRequirementBlock(body), repoId}`:
     - `repoId` is `plan.repoId`, or `requirement.repoId` while clarifying, as in `controlViews.ts` 963–970;
     - `projectKey` is not used, and §1 was wrong to name it;
     - `groupRepoIdOf` is not reused.
   - `readGroupSummaryScoped` calls the same function, so there is one grammar.
   - The parity oracle becomes "the body key over the live terminal groups". A second criterion checks that, for every
     readable group, the key equals the summary's fields.
   - **An unreadable terminal group is counted by its body key** (decided here; reversible). It appears in the history
     page's `unreadable[]` once a terminal surface loads, so n = rows + alerts.
   - Terminal unreadable alerts no longer show on the open list while no terminal surface is open. This is accepted and
     must be stated in the Web change.
2. **§6 is answered from the code**:
   - `unclassified` is only a printed note (`commands/local/gc.ts:84`), so it does not block `gc --apply`.
   - It does degrade GC. The artifact index keys artifacts by an embedded group id, and an unknown table holds every key
     in its rows. Under the rollback release, every artifact of a terminal group would therefore be held. This fails
     safe but defeats GC.
   - The new build ships a dedicated `terminal-counts-exit`, separate from `membership-exit`, as the named rollback step
     when GC matters.
   - The table is also classified in `databaseReadout.ts` retention, not only in GC's derived list.
3. **The new manifest is isolated from v1.**
   - A separate `inspectTerminalCounts` with its own refusal type. A drifted terminal set must never disable v1's
     indexed read or v1's GC classification.
   - Criterion: with the terminal set installed, v1 inspection returns exactly the v1 list, on the current build and on
     944fc9a9 (the drill).
   - The terminal DDL never names v1 objects.
4. **Staleness gaps closed.**
   - Each turn sweeps orphan rows, i.e. ids absent from `groups` (DELETE, UPDATE of id).
   - The reader joins defensively: `JOIN derived_group_membership m ON m.id=t.id AND m.membership=t.kind`. A build that
     clears dirty keys without knowing this table then cannot surface a stale count.
   - The drill gains an arm in which the rollback build archives, unarchives and closes, then rolls forward, then checks
     parity.
   - A dirty key's live contribution is a body parse, never a summary.
5. **Cost against the right baseline.**
   - The indexed `/open-groups` always resets and rebuilds every open group each tick, while steady-state `/summary` is
     a delta.
   - Criterion 7 therefore compares the whole tick with steady-state `/summary?sinceChangeSeq` at realistic open counts
     (50 and 500 open). Acceptance: open tick p50 ≤ 2× the delta tick, or ≤ 5 ms absolute.
   - The `terminalCounts` budget (≤ 3 ms at 20k) includes both PK joins. The plan must show both as
     `SEARCH … USING PRIMARY KEY`.
   - If the open tick misses the bound, open deltas are a prerequisite of the switch, not a follow-up.
6. **Inventory additions.**
   - The empty states `RequirementsPanel.tsx:1147` and `BoardView.tsx:325` use open plus `terminalCounts`.
   - The board's archived count is the terminal count plus `flowCards`.
   - The by-id fallback for `groupOf` (`GroupDependencies.tsx:31`, `ControlPanel.tsx:439`) is an effect-driven loader
     with in-flight dedupe, never a fetch from render.
   - The §9.6 Correction's "history rows lack `needsYou:false`" is already closed (master spec §9.7 second batch).
7. **Web reducer.**
   - A distinct `open-summary` event, so `reduceSummary`'s purge path is not reused.
   - `withoutStale` never prunes the selected or displayed id. It prunes only on an epoch change, or on an id in
     `removedGroupIds` that is not open.
   - The client also diffs consecutive open sets, which catches unjournaled raw writes.
   - Open wins over terminal: an id seen open leaves the terminal map.
   - A lost `archive-group` response resolves through the by-id fallback, with a jsdom case.
8. **Mutants added to §4.** Each must be seen red:
   - the turn does not delete the row when a key reclassifies as open;
   - the dirty key's contribution is omitted;
   - the lane completes early, or its anchor skips a key;
   - the orphan sweep is removed;
   - the fact-kind join is removed (rollback arm);
   - a terminal refusal also refuses v1;
   - an all-archived empty-state fixture;
   - `withoutStale` prunes the selected terminal detail;
   - the client misses an unjournaled raw archive.

   Criterion 6 seeds one unreadable terminal group.
9. **Ruling wording.** This is the ruling's "trigger-maintained like the membership projection" in the same sense as
   v1: the v1 triggers mark keys dirty and the bounded turn writes the rows.

## 8. As measured on the server half (same session) — the switch is held before the Web change

The server half is built and parked on branch `646e-terminal-counts` (commit `3ec097e0`, not on `main`). It contains
§3 and §7.1–7.4. Eight mutants were each seen red in `tests/control/terminalCounts.test.ts`:
- dirty exclusion dropped;
- fact-kind join dropped;
- row kept on reopen;
- no orphan sweep;
- lane completes early;
- dirty contribution dropped;
- terminal refusal refusing v1;
- repo ignoring clarifying.

A GC-classification mutant was also seen red.

Bench (`BENCH_INDEX=on BENCH_SIZES=20000 BENCH_OPEN=<n> node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts`,
the version on that branch; Node v24.22.3, macOS arm64; p50):

| arm | open = 50 | open = 500 |
|---|---|---|
| `/summary?sinceChangeSeq` (today's 2 s tick) | 0.61 ms | 0.67 ms |
| `/open-groups` (indexed; always a reset) | 19.0 ms | 47.3 ms |
| `terminalCounts` alone, in-process | 10.9 ms → 9.2 ms after dropping the redundant `groups` join | 10.9 ms |
| `/summary` cold (first load, epoch change) | 3,211 ms | 3,285 ms |

Against §7.5's bound (open tick ≤ 2× the delta tick or ≤ 5 ms), the open-only tick misses by 30–70×. The
`terminalCounts` read also misses its 3 ms budget. It is O(terminal) at ~0.45 µs per row, and two primary-key probes per
row is what a GROUP BY over 20k rows costs.

So the end state is right, but the step order is not. Today's steady poll is already flat; what grows with history is
the **cold** load (3.2 s) and the client map. §7.5 says that when the bound is missed, "open deltas are a prerequisite
of the switch". Two ways forward were weighed for the human:
- **(A) Open deltas first.** A generation-bound open cursor, as the cursor-safety design requires, makes the tick
  O(changed). `terminalCounts` is sent only on a reset or when the terminal membership changed, so its ~9 ms is paid
  rarely and needs no maintained totals. Then the Web switch as §3/§7. This is the best end state, and the most work.
- **(B) Hybrid.** Keep the `/summary` delta tick. Replace only the cold/reset load by `/open-groups` plus
  `terminalCounts`, and load terminal groups on demand. This is less work, but the client must keep the terminal counts
  correct across deltas that carry terminal groups. That is a second count grammar on the client, which §7.1 set out to
  avoid.

The parked branch serves either: the counts and their criteria are reused unchanged.

### §8 rulings (human, session `35a11b41`, 2026-12-08, by option form)

1. **(A) open deltas first**, as recommended. A generation-bound open cursor, per the cursor-safety design, makes the
   tick O(changed). `terminalCounts` is sent only on a reset or when the terminal set changed. Then the Web switch per
   §3/§7. The parked server half is reused. Open deltas need their own spec and independent review before any code.
2. **Release with #646e, not before.** This keeps the earlier ruling (master spec §9.7 addendum 5, item 4); the agent
   had recommended releasing A0' first. Until that release, the A0' residual stands: do not set `--membership-index`
   while 944fc9a9 is the rollback target.
