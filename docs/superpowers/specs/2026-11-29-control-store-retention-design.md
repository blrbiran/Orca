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