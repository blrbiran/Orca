# Every copy Orca makes of its control store is one kind: a snapshot it can restore (#725) — rev2

Session `orca-dev` 2026-12-20 (fourth round), base: Orca main after `docs(handoff): record the 2026-12-20 third round …`.
Human ruling (same session): "都按你的建议走" — unify the copies Orca makes of its control store; stop telling people to
make their own before an upgrade.
Rev2 folds in the independent review of rev1 (same session; findings B1–B2, S1–S6, N1–N6 in §8). Changed: R3/R4 (one
exclusive reservation instead of umask + exists), R5/R6 (who may remove what, by reason; the newest two switch snapshots
are protected by rule), §5 (measured cost), criteria C2/C5/C6/C8 and new C10–C11.

## 1. Problem (measured)

Orca writes whole copies of `control.sqlite` from three places, with three formats and three retention rules:

| Writer | Name | Format | Kept | `orca store restore` |
|---|---|---|---|---|
| schema migration at open (`store.ts`) | `control.sqlite.pre-v<N>-<ms>[-n]` | bare `VACUUM INTO` | newest 3 (`pruneOwnBackups "migration"`) | refused: `store-restore-manifest-missing` (`storeSnapshot.ts:264`) |
| profile carry-over at panel start (`profileCarryOver.ts`) | `control.sqlite.bak.<ms>[-n]` | bare `VACUUM INTO` | newest 3 (`"carry-over"`) | refused, same |
| `orca store backup`, `orca release use` (`storeSnapshot.ts`) | `control-<ISO>.snapshot` + `.manifest.json` | verified, manifest | automatic: newest 5 (`SNAPSHOTS_KEPT`) + the ones a switch recorded; named: never | yes |

What a person meets:

1. **The copy Orca takes precisely so a failed migration can be undone is the one Orca cannot restore.** The person must
   `cp` it by hand — the operation the WAL drill (`docs/research/2026-12-05-wal-backup-and-effects.md`) showed silently
   loses committed work when sidecars are involved, and that `store restore` exists to replace.
2. **The same store is kept many times.** Tester machine (ledger #725, 2026-12-20 round 57): `database backups 3 files
   349.1M` + `store snapshots 6 automatic 777.3M` for a ~130 MB store. Two retention rules each keep "a few", so the
   total is their sum. A deploy that crosses a schema version writes two copies of the same state (the switch snapshot,
   then the migration copy when the new release opens the store).
3. **People are still told to make their own.** `README.md` (Control state paragraph) says "Take a separate snapshot with
   `orca store backup` before upgrading an existing installation". Release use already snapshots (spec 2026-12-19). The
   tester's 22 named snapshots / 2.7 GB are that habit; named snapshots are never removed (correctly — they are the
   person's).
4. **Snapshots are world-readable.** `snapshotStore` runs `VACUUM INTO` under the caller's umask; on the dev machine every
   `control-*.snapshot` is `-rw-r--r--` while its manifest is 0600 (`ls -la ~/.orca/control/panel`, 2026-12-20). Rule 17
   asks for 0600 explicitly.
5. The "which names are automatic snapshots" rule is written three times (`ownedStorage.ts AUTO_SNAPSHOT`, `store.ts
   AUTO_SNAPSHOT_NAME`, an inline regex in `status.ts`).

## 2. If this had been designed from the start

One concept: **a store copy is a snapshot** (`snapshotStore`: point-in-time `VACUUM INTO`, integrity-checked, manifest
with lineage, 0600). Orca takes one itself before any step that may need undoing, and records why. Every automatic
snapshot follows one retention rule; a person's named snapshot is a pin and is never removed by Orca. `store list` shows
every copy; `store restore` accepts every copy Orca made. Nobody needs to make a copy by hand before an upgrade.

## 3. Design

R1. **One writer.** The migration at open and the profile carry-over take their copy with `snapshotStore(stateDir,
stateDir, { reason })` instead of a bare `VACUUM INTO`. The copy still precedes the step (a snapshot failure throws and
nothing migrates / nothing is written), exactly as now.

R2. **Reason in the manifest.** `SnapshotManifest` gains optional `reason: "migration" | "carry-over" | "release-switch" |
"manual"`. `release use` passes `release-switch`; `store backup` passes `manual` (named or not). A manifest without it
(written before this change) is read as before; `store list` shows `reason` when present. The manifest schema id stays
`orca-store-snapshot-v1` (an added optional key; readers ignore unknown keys — `readSnapshotManifest` checks only
`schema`, `sha256`, `bytes`, `sourceFileSha256`).

R3. **A free name by exclusive reservation, always 0600.** `snapshotStore` reserves the snapshot path with
`openSync(path, "wx", 0o600)` (closed at once, empty) and runs `VACUUM INTO` into that empty file (SQLite accepts an empty
target; verified by the reviewer with `node:sqlite` under umask 022: the result is 0600). For an automatic name
(`control-<ISO ms>`), EEXIST on the snapshot, or an existing manifest of the same stem (a lone manifest is a residue §7
names), moves the stamp forward 1 ms and tries again; a copy is never skipped because a name is taken (the guarantee the
migration's `-<n>` suffix gave). A named snapshot still refuses `store-snapshot-exists`. The manifest is written with flag
`wx` and mode 0600. Any failure before the manifest is written unlinks the reserved file. This replaces today's `existsSync` check,
which two backups in one millisecond both pass (the second `VACUUM INTO` then overwrites a non-empty file without error,
reviewer's test), and avoids a process-wide `umask` toggle (which also throws in worker threads).

R4. **Calling invariant.** `captureStableSource` closes a raw descriptor of `control.sqlite`; under POSIX advisory
locking that drops every SQLite lock this process holds on the file. So a snapshot is taken only while this process's
connection holds no transaction on the store: before `BEGIN IMMEDIATE` at migration, outside `store.transaction` at
carry-over. Stated as a comment on `snapshotStore`.

R5. **One classifier, one time key.** `ownedStorage.ts` owns `storeCopies(stateDir)`, which every reader uses
(`status --disk`, `store list`, `store remove`, every prune). Each entry: `name`, `files` (a snapshot and its manifest, or a
legacy copy alone), `bytes`, `kind`, `reason` (manifest `reason`, `null` when absent), `legacy`, and `at` (ms):
- *automatic*: `control-<ISO>.snapshot` (time key: the ISO stamp in the name), and the **legacy** bare copies Orca wrote
  before this change -- `control.sqlite.pre-v<N>-<13+ digit ms>[-n]` and `control.sqlite.bak.<13+ digit ms>[-n]` (today's
  `PATTERNS`, unchanged: a seconds epoch, a date, any other suffix is not Orca's); time key: the epoch, then `-n`.
- *named*: any other regular `*.snapshot` in the state directory (time key: manifest `takenAt`, else mtime).
- *other*: every other `control.sqlite.<x>` copy (a restore's `.replaced-<ms>`, a leftover `.restore-<ms>`, a person's own
  name), once per main file with its sidecars -- today's `status --disk` rule, unchanged.

One time key per entry, used by list order, status and prune alike (rev1 sorted the list by `takenAt` and the prune by
name).

R6. **One retention rule; each pruner removes only what it may.** `pruneStoreCopies(stateDir, { may, protect })`:
- *kept by rule*: the newest `SNAPSHOTS_KEPT` = **3** automatic copies of either form; the newest **2** automatic snapshots
  whose `reason` is `release-switch` (the switch now live and the one a one-step rollback's hint names -- review B1: after a
  rollback the activation records only the rollback's own snapshot, so a later prune protected by the activation alone
  removed the hint's snapshot); every path in `protect`.
- *removed*: every other automatic copy for which `may(entry)` is true; a snapshot first, its manifest last; a legacy copy
  alone. A failed removal is reported and never fails the step it follows.
- Callers:
  - migration at open and carry-over (control layer, no activation read): `may` = legacy, or `reason` is `migration` or
    `carry-over`. They never remove a `release-switch`, `manual` or reason-less snapshot (one written before this change
    may be the one an activation records). They prune right after the step their copy protects has committed, as today.
    Growth stays bounded (review B2: rev1 had them not prune at all, and profile edits are not bounded).
  - `store backup` (unnamed, into the state dir) and `release use`: `may` = every automatic copy; `protect` = the paths
    the current activation records (today's rule; it covers a reason-less snapshot from before this change) and, for
    `release use`, the rollback hint's snapshot (today's rule).
- A `release use` whose switch throws after its snapshot was taken (lock wait, activation healing) removes that snapshot
  and its manifest: an unrecorded `release-switch` snapshot would otherwise hold one of the two slots (rev2 review S1).
- `SNAPSHOTS_KEPT` 5 → 3: a one-step rollback's snapshot is kept by the `release-switch` rule regardless of age; a failed
  migration needs the newest copy; three covers the last switch, the migration it led to and one more. Legacy copies are
  removed by the same rule once three newer automatic copies exist -- no separate migration code; `pruneOwnBackups`,
  `BACKUPS_KEPT` and the per-kind prune go away (the patterns stay, inside the classifier).

R7. **Restore accepts a migration or carry-over snapshot** with no new code (it is an ordinary snapshot). Restoring a
pre-migration snapshot over the migrated store is "loses work" (the live bytes differ) and needs `--force`, like the
rollback hint already prints.

R8. **Status and list say one thing.** `status --disk` prints
`store copies <a> automatic <bytes> (keeps the newest 3 plus the last two release switches) + <n> named <bytes> (yours, never removed)[ + <o> other <bytes> (set aside by a restore or made by hand; never removed by Orca)]`
replacing the two lines `database backups …` and `store snapshots …`. `store list` lists automatic and named copies newest first by the R5 time key, each with its reason; a legacy copy is
marked `legacy copy without a manifest: store restore cannot verify it`. The `orca-store-list-v1` rows gain `reason`,
`legacy` and `at` (no web or script consumer reads them; grep of src/web/scripts). `store remove` accepts any listed name: a
snapshot name with or without `.snapshot`, or a legacy copy's full file name (one file); other copies are not its to remove.

R9. **Stop telling people to copy.** README's "Take a separate snapshot … before upgrading" becomes: Orca snapshots the
store itself before a release switch and before a migration (`orca store list`; `orca store restore --from <file>`);
`orca store backup --name <x>` is for a copy you want to keep. `docs/cli.md` store entries say the same.

## 4. What does not change

Snapshot format and verification, `store restore` semantics (byte evidence, `--force`, `.replaced-<ms>`), the switch's
snapshot/record/hint (spec 2026-12-19), named snapshots never removed, copies a person made never touched, the auto_vacuum
conversion and its order after the migration commit, ccmem.

## 5. Costs

- A migration or carry-over copy now goes through `snapshotStore`: a source digest under the read guard (the store is a
  clean 1/1 image after `journal_mode=DELETE`), `VACUUM INTO`, `integrity_check`, and the copy's sha256 -- about three
  times the I/O of a bare copy plus the check. **Measured** (2026-12-20, dev machine, load average ~5, a 126 MiB copy of
  the dev store padded with random blobs, warm page cache, 3 runs, `tsx` harness in the session scratchpad): bare
  `VACUUM INTO` 234 / 302 / 334 ms, `snapshotStore` 414 / 483 / 487 ms -- about +180 ms, once per schema version or
  profile change, inside a panel start. A cold cache or a store with more index pages costs more; the number bounds the
  shape, not every store.
- New failure: a live store that fails `integrity_check` now refuses to migrate (`store-snapshot-integrity`) instead of
  copying a damaged image and migrating it. The error says that nothing was migrated and names `orca store list` /
  `orca store restore --from <file>` as the way back.
- A deploy that crosses a schema version still writes two copies (switch, then migration) of nearly the same state.
  Reusing the switch snapshot would need the control layer to know it was just taken; not worth the coupling for a
  once-per-schema event. Both are restorable and share one retention rule.
- Criteria rewrites (authorised this round): tests asserting `control.sqlite.pre-v<N>-<ms>` / `control.sqlite.bak.<ms>`
  names or the old status lines -- `tests/control/{flowFeedbackMigration,scheduleMigration,rawUsageDetail,
  socketUsageSettlement,profileCarryOver,ownedStorage}.test.ts`, `tests/panel/profileCarryOverAssembly.test.ts`,
  `tests/commands/gc.test.ts` (status lines) -- change to assert an automatic snapshot with `reason` and the old
  `schemaVersion`.

## 6. Criteria (each names the mutation that must turn it red)

C1. Opening a store at an older schema leaves exactly one new `control-<ISO>.snapshot` + manifest with
`reason: "migration"`, the old `schemaVersion`, mode 0600 (umask 022 in the test), taken before the migration commits;
`planRestore` on it succeeds (`losesWork: true` against the migrated store). *Mutation*: restore the bare `VACUUM INTO` →
no manifest, red.
C2. A snapshot failure at migration, injected through an `openControlStore` option seam (like `convertAutoVacuum`) that
throws, makes the open throw that error and leaves the store at the old version (review S1: an unwritable directory also
breaks the migration's own journal, so it could not catch the mutation). *Mutation*: swallow the snapshot error → the
store migrates, red.
C3. Carry-over with writes takes one snapshot `reason: "carry-over"`; with nothing to write takes none.
*Mutation*: take it unconditionally → red.
C4. Two automatic snapshots with one fixed clock get two names; a lone manifest at the first stamp also advances it; a
named collision still refuses. *Mutation*: drop the 1 ms advance → `store-snapshot-exists`, red.
C5. With umask 022, `store backup` writes a 0600 snapshot. *Mutation*: drop the explicit `0o600` on the reservation →
0644, red.
C6. Command-layer prune on a state dir holding 4 ISO snapshots (reasons mixed), 2 legacy `pre-v`, 2 legacy `.bak.<ms>`, a
seconds-epoch `.bak.<s>`, a named snapshot, a `.replaced-<ms>`, and a protected old reason-less snapshot: keeps the
newest 3 automatic (any form) + the newest 2 `release-switch` + the protected one; everything else untouched.
*Mutations*: drop legacy forms from the classifier → legacy kept, red; drop `protect` → the protected one removed, red.
C7. Control-layer prune (after a migration) on a dir holding old `release-switch`, `manual` and reason-less snapshots
beyond the newest 3 removes only the `migration`/`carry-over`/legacy ones beyond them. *Mutation*: `may` = every
automatic → a `release-switch` snapshot removed, red.
C8. `status --disk`, `store list` and the prune agree on counts, bytes and order for the C6 directory, which includes a
legacy `pre-v` copy (a name two rules would classify differently). *Mutation*: a second regex in status that ignores
legacy forms → counts differ, red.
C9. Old manifests (no `reason`) list and restore as before.
C10. B1 sequence: switch to B (snapshot S_B), a migration snapshot M (the panel start under B), roll back to A
(snapshot R_A; the hint names S_B -- asserted), then one unnamed `store backup` U: S_B still exists (the newest 3 are U,
R_A, M, so only the `release-switch` rule keeps it). *Mutation*: drop the `release-switch` rule → S_B removed, red.
C12. Newest 3 are `release-switch`/`manual`, a `migration` copy is 4th and two older `release-switch` copies follow: the
control-layer prune removes the `migration` copy only; the command-layer prune also removes the oldest `release-switch`
(beyond the newest 2, unprotected). *Mutation*: a `may` that ignores `reason` → control prune removes a switch copy, red.
C13. A switch that throws after its snapshot leaves no new snapshot. *Mutation*: drop the cleanup → one more file, red.
C11. `store remove` of a legacy copy's file name removes that one file; of a `.replaced-<ms>` name refuses
`store-snapshot-not-found`. *Mutation*: drop the legacy branch → refused, red.

## 7. Write register (Rule 17)

No new path. The state directory already holds snapshots; this change writes snapshots where bare copies were written
(same directory, same trigger). Residue on failure: a snapshot without a manifest if the manifest write fails after the
verified copy (listed as named-without-manifest by `store list`, as today).

## 8. Review of rev1 (independent subagent, same session) and what rev2 did

| # | Finding | Rev2 |
|---|---|---|
| B1 | After a rollback the activation records only the rollback's snapshot; with keep 3 and migration copies in the family, one later `store backup` removes the snapshot the rollback hint names | R6: the newest 2 `release-switch` snapshots are kept by rule; C10 |
| B2 | R6 left carry-over copies unbounded (profile edits are not bounded); the layering argument was wrong (`store.ts` already imports `service/serviceLock`) | R6: control-layer pruners remove only `migration`/`carry-over`/legacy copies beyond the newest 3; C7 |
| S1 | C2's unwritable-dir fault also breaks the migration's journal, so the mutation stays green | C2: option seam |
| S2 | `existsSync` → VACUUM race (second VACUUM overwrites silently); `umask` toggle is process-wide and throws in workers | R3: `wx` reservation with explicit 0600, manifest `wx` |
| S3 | Cost understated (four passes); new failure mode on a damaged live store | §5 measured; error text names the way back |
| S4 | `captureStableSource` closes a raw fd: dropping this process's locks inside a transaction | R4 invariant + code comment |
| S5 | List sorted by `takenAt`, prune by name | R5: one time key |
| S6 | `store remove` builds `<raw>.snapshot`; list JSON shape; test consumers | R8, C11, §5 list |
| N1 | `options.now` is a number, `snapshotStore` takes a Date clock | plan: convert at the call |
| N2/N3 | old-schema `markersOf` and R1 ordering hold | no change |
| N4 | `.replaced-<ms>` grows under "other"; do not suggest a remove that refuses it | R8 text: "never removed by Orca" |
| N5 | C8 needs a name the two rules classify differently | C8 |
| N6 | add the B1 case to the prune criteria | C10 |

Re-review of rev2 (same subagent): B1/B2 closed, R3 sound. Folded in: C10 needed a copy between S_B and R_A to fail without
the switch rule (BLOCKING); a failed switch's orphan snapshot (S1 → R6 cleanup, C13); a reason-aware `may` criterion
(S2 → C12); "any failure before the manifest" unlinks the reservation; R8 status text.
