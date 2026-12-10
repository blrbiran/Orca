# Archive publication cost (#644 R9-4)

Issue #644 · 2026-12-09 · round nine (master spec `2026-12-07-four-repository-refactor-master-design.md` §9.14 and its
review disposition, findings 9 and 15). Status: design, for independent review.

## 1. Measured

Every task run that lands work settles through `archiveRunV2` (`src/control/snapshotV2.ts`), which archives each log file
under the run's source directory through `captureTree` → `archiveFile` → `publish` → `publishOnce`
(`src/control/archive.ts`). The live panel store holds 9 v2 archives with 444 artifacts, up to 60 per run.

Bench (`docs/research/2026-12-09-r9-baseline/archbench.mts`; 60 files of 2–5 KB into a fresh store; load ≈ 58 on 10
cores, so absolute numbers are inflated, ratios are what matter):

| case | total | per file |
|---|---:|---:|
| 60 new files | 9,337–9,429 ms | ≈ 156 ms |
| the same 60 files again (every id already published) | 6,600–7,716 ms | ≈ 110–129 ms |

CPU profile of the bench (main-thread blocked time, 18.2 s): `syncDirectory` 5.7 s, idle (the async data-file fsync and
other async IO) 7.3 s, `privateDirectory` 2.0 s, the per-artifact transaction 1.3 s.

Per new artifact today: copy to `staging/<uuid>` while hashing → fsync the copy → `privateDirectory(staging/<uuid2>)`
(a full root-to-leaf `lstat` walk) → rename the copy into it → fsync `staging/<uuid2>` → fsync `staging` →
`observeDuplicate` → rename `staging/<uuid2>` to `artifacts/<id>` → fsync `artifacts/<id>` → fsync `artifacts` → fsync
`staging` → register (one transaction, `synchronous=FULL`, rollback journal) → `readArtifact` (re-read and re-hash) →
`rm` the staged directory. `captureTree` then re-reads files under 1 KiB (`readArtifact`, LFS check) and re-digests every
file once more in its change pass. A duplicate pays the copy and the first two fsyncs before it learns it is a duplicate.

## 2. Changes

**C1 — duplicate fast path, before any copy.** `archiveFile` first opens the source (`O_NOFOLLOW`), records its identity,
and hashes it. If an `artifacts` row with id `sha256-<hash>` exists with the same hash and `observeDuplicate` confirms its
`data` file (existing checks: regular file, one link, hash on disk equals the row, parent identity), and the source's
identity is unchanged after hashing, it returns the existing ref: no copy, no fsync, no transaction. Otherwise it takes
today's path unchanged (copy while hashing). If the copy's hash differs from the first hash, the source changed during
archiving: it proceeds with the copy's hash (the bytes actually archived), exactly as today, and `captureTree`'s change
pass reports `changed:` as today. The publish queue (`publishTails`) and `publishedIds` are honoured on the fast path:
the id is noted in `publishedIds` before the first await, and the fast path runs inside the same per-id queue.

**C2 — only the directory fsyncs that make the published state durable.** Durable state after a publication is: the
`data` file's bytes, its entry in `artifacts/<id>/`, and `<id>`'s entry in `artifacts/`; then the row. Required, in this
order: fsync the data file (kept); fsync the staged directory after the data file is renamed into it (kept: this records
the `data` entry in that directory inode); rename the staged directory to `artifacts/<id>`; fsync `artifacts` (kept);
then register. Removed: the fsync of `artifacts/<id>` after the rename (the same inode already fsynced with its `data`
entry) and both fsyncs of `staging` (they make the *removal* of scratch entries durable; a crash that loses them leaves a
scratch entry in `staging`, which no reader trusts and the staging sweep removes — `src/control/stagingSweep.ts`, run at store open). The
data-missing restore path keeps its `syncDirectory(dir)` (there the `data` entry is created in an existing published
directory, so that fsync is the one that records it).

**C3 — leaf identity instead of a root-to-leaf walk on the hot path.** `privateDirectory(staging)` and
`privateDirectory(artifacts)` are validated once per store (first use, the full walk as today) and their
`(dev, ino)` remembered on the store object; later calls `lstat` only the leaf and require the same `(dev, ino)`, not a
symlink, a directory, mode `0700`. A changed identity throws `control-path-symlink` as the walk would. Per-publication
directories (`staging/<uuid>`) are created with `mkdir(…, 0o700)` directly under the checked `staging`.

**C4 — no read-back of bytes just hashed.** `publishOnce` drops its final `readArtifact` on the new-publication path: the
bytes were hashed while written and fsynced; the read-back re-reads the page cache, which cannot detect anything the
fsync did not. The duplicate path keeps its full on-disk verification (it never wrote the bytes). `captureTree`'s LFS
check reads the first 1 KiB from the source it just archived (not the artifact) only when `size < 1024`, as today.

Not in this design (each is a larger contract change, measured first): one transaction per batch of artifacts; packing a
run's logs into one artifact; `synchronous`/journal-mode changes. They are listed with their reopen measurement in §5.

## 3. Criteria (each seen red under its named mutation, in a `git clone --local` copy)

1. **Duplicate is free of writes**: archiving a file whose content is already published performs 0 `fsyncSync`, 0 file
   copies (no new entry under `staging/`) and 0 transactions (counted through `ArchiveDependencies` seams and a
   `staging` directory listing). Mutation: skip the fast path → red.
2. **Duplicate fast path refuses a lying store**: row present but `data` missing → today's data-missing restore runs
   (existing criterion `tests/control/artifactPoisonedWrite*` or equivalent stays green); `data` with another hash →
   `artifact-id-conflict …:hash-file`. Mutation: return the ref without `observeDuplicate` → red.
3. **Source changed during the fast path's hash** (identity differs after hashing) → the slow path runs and the result
   is what today's code returns. Mutation: drop the identity comparison → red.
4. **fsync count per new artifact** falls from 6 to 3 (data file, staged dir, `artifacts`), counted via a `syncDirectory`
   seam and `syncFile`. Mutation: re-add the `artifacts/<id>` fsync → count criterion red.
5. **Leaf identity**: replacing `staging` with a symlink (or another directory) after the first publication makes the
   next publication throw `control-path-symlink`. Mutation: skip the leaf check → red.
6. Existing archive, reclamation and crash criteria (`tests/control/archive*.test.ts`, `artifactReclaim*`,
   `crash*`/`recovery*` that cover archive boundaries) stay green unmodified.
7. Bench (information, not a gate): `archbench.mts` new and duplicate cases before/after, interleaved.

## 4. Risks

- C2 is a durability argument, not testable by SIGKILL (the page cache survives a killed process). It rests on POSIX
  directory semantics as used by SQLite and git: a directory entry is durable after fsync of that directory; a renamed
  directory's contents are durable when that directory was fsynced before the rename. The removed fsyncs only concern
  scratch directories and an inode already synced.
- C3 narrows a re-check: a swap of an *ancestor* of `stateDir` after open is no longer re-detected per publication. The
  store already holds the service lock for `stateDir` and validated the chain at open; the leaf check still catches the
  swap of the directories it writes into.

## 5. Not now, with reopen conditions

- Batch registration (one transaction per archive): reopen if, after C1–C4, the transaction share of the bench exceeds
  30%.
- Log packing: reopen if a v2 archive's p50 settle time on the panel exceeds 2 s at real load.

## 6. Independent review disposition (same session; 10 findings, all taken)

The design above is amended as follows; where this section and §2–§3 differ, this section rules.

- **C1 moves into `publishOnce` (findings 1, 2, 10).** No pre-hash of the source: `archiveFile` keeps its single
  copy-and-hash into the temp file. `publishOnce` checks for a published duplicate *before* `syncFile` and before creating
  the staged directory; on a confirmed duplicate (`observeDuplicate`: row hash, `data` hash on disk, parent identity) it
  returns the ref with no fsync and no transaction, and `withTemp` removes the unsynced temp. Scope: `archiveFile` only
  (`writeArtifact` keeps today's path, so `archive.test.ts`'s `parent-changed`/`identity-changed` criteria stand). The
  fast path still calls `beforePublish` (the hook names "about to publish", and `archive.test.ts:83-96` counts it), and
  runs after `publishedIds.add` inside the per-id queue. A row whose id directory is gone (a reclamation crash) or whose
  `data` is missing falls through to today's path. Skipping `admit`/`assertHeld` on the fast path is safe because the
  archive's admitted manifest write / persist still fences a fenced-out writer; said in a comment. The source-identity
  check and criterion 3 are dropped (the stored bytes are the hashed bytes).
- **Criterion 4 becomes a sequence (finding 3):** a seam records `(kind, path)`; a new publication must produce exactly
  `[file(temp), dir(staging/<uuid>), dir(artifacts), register]`. Named mutation: `syncDirectory(dirname(dir))` →
  `syncDirectory(dir)` (the count stays 3, the sequence goes red).
- **C3 (finding 4):** the cache is a `WeakMap<ControlStore, …>`; on an identity mismatch the full `privateDirectory`
  walk runs again and its identity replaces the cached one (only the walk throws); no mode check beyond the walk's.
  Criterion 5: a symlinked `staging` and a symlinked `artifacts` are refused; a replaced real directory is accepted.
- **C5, batch registration, is in scope (finding 5):** measured after C2, the per-artifact transaction is 28–38% of the
  remaining cost; one transaction for 60 rows is 15–99 ms. `captureTree` registers its file artifacts in one
  transaction per archive and fsyncs `artifacts` once before it; nothing reads an artifact before that commit (C4 moves
  the LFS read to the copy stream). A crash before the commit leaves directories without rows — today's
  rename-then-register crash state, which the duplicate path already adopts.
- **Directory fsyncs become async (finding 6):** `open(dir, "r")` + `handle.sync()` on the archive path, so they no
  longer block the panel's event loop. libuv uses `F_FULLFSYNC` on macOS, which is why one costs ~12 ms.
- **C2's assumption stated (finding 7):** dropping the `staging` fsyncs relies on rename being atomic across a crash
  (journaled ext4, copy-on-write APFS); otherwise `sweepStaging` could remove a leftover entry sharing a published inode.
- **C4 (finding 8):** the LFS check takes the first 1 KiB from the copy/hash stream; new criterion: a < 1 KiB LFS pointer
  yields `lfs-pointer:<path>` (mutation: drop the check → red). The removed read-back is gated by a read-count seam on
  `artifacts/<id>/data` (0 reads during a new publication). The data-missing restore path keeps its read-back.
- **Criterion 2's file name corrected (finding 9):** `tests/control/artifactDataMissing.test.ts`; added case: row
  present, id directory gone → today's path, not the fast path.
- **Also taken (review's "larger wins"):** C6 — `captureTree`'s change pass compares the `(dev, ino, size, mtimeNs,
  ctimeNs)` identity taken when the file was copied instead of re-digesting every file (a write always moves `ctime`,
  which a user cannot set). Deferred with reason: renaming the git bundle into staging instead of copying it (needs the
  bundle created in the store's staging under the same umask rules; measured separately); bounded concurrency in
  `captureTree` (after async fsyncs land, measure first).

## 7. Implemented and measured (R9-4 implementation subagent, 2026-12-09, branch `perf/644-r9-archive`, commit `2873e94e`)

Appended; §1–§6 unchanged. No existing criterion changed. New criteria: `tests/control/archivePublishCost.test.ts` (six)
and two cases in `tests/control/artifactDataMissing.test.ts`; each seen red under its named mutation (M1a, M1b, M2, M3,
M4a, M4b, M5, M6a, M6b, listed in `docs/superpowers/plans/2026-12-09-archive-publish-cost.md`) in a `git clone --local`
copy of `2873e94e`.

Bench, interleaved before (main `fe2a8ba6`) / after (`2873e94e`), 3 runs each, load 50–66 (`uptime` per run, 10 cores):
`archbench.mts` (60 × `archiveFile`) new 6,522 / 7,486 / 6,576 ms → 6,887 / 4,374 / 6,604 ms; duplicates 5,397 / 4,432 /
4,600 ms → 1,950 / 1,302 / 1,310 ms. The same 60 files through `captureTree` (C5 applies only there), load 32–46: new
8,480 / 13,095 / 11,371 ms → 5,377 / 5,070 / 4,516 ms; duplicates 5,634 / 8,726 / 8,630 ms → 2,385 / 2,271 / 2,446 ms.
Command: `TMPDIR=<dir> ./node_modules/.bin/tsx <copy of archbench.mts>` with its imports pointed at each tree.


## 8. R10-B (2026-12-10, round eleven): batch the staged-dir fsyncs in a tree capture

Appended. §1–§7 unchanged. This changes a durability-adjacent sequence, so it is written before implementation and
reviewed independently; the review rejected an earlier file-layout draft (§8.5).

### 8.1 Measured first

Probe in `/tmp` (not committed), 60 artifacts of 64 KiB, APFS, node 24.x, load ≈ 10, 4 rounds each:

| arm | p50 | note |
|---|---:|---|
| today (sequential: write, file-fsync, mkdir, rename data in, fsync staged dir, rename dir, root fsync) | 690 ms | the K per-artifact `syncDirectory` interleaved with renames |
| **safe batch** (stage all, then `Promise.all` fsync all staged dirs, then rename all, then one root fsync) | **558 ms** | same K fsyncs, concurrent; every staged dir is fsynced before its rename, so the crash matrix is unchanged |
| file layout (`artifacts/<id>` a file) — rejected §8.5 | 408 ms | — |

The data fsync (~6.4 ms × K) is 56% and cannot move without a different durability contract. The directory fsync is the
part this slice overlaps with the renames; the file layout's extra gain is ~170 ms per 60 artifacts and is not worth its
contract.

### 8.2 The change

In a tree capture only (a single `archiveFile`/`writeArtifact` has one artifact and is unchanged), `publishOnce` is
split so that the durability operations are hoisted out of the per-file loop:

1. **stage all**: for each file, copy into `staging/<uuid>`, fsync the file, `mkdir staging/<uuid-dir>`, `rename` the
   temp into `staging/<uuid-dir>/data`. Collect the staged directories.
2. **fsync all staged directories concurrently** (`Promise.all`).
3. **rename all** staged directories into `artifacts/<id>`.
4. one `fsync(artifacts/)` and one transaction for every row (`registerPending`, already present).

The single-artifact path keeps its current sequence (stage, fsync file, fsync staged dir, rename dir, root fsync,
row).

Why the crash matrix is unchanged: every staged directory is fsynced **before** it is renamed to `artifacts/<id>`, so if
the rename survives a crash its `data` entry is durable; the only name-creating operation is still a rename whose
directory was fsynced first. No `<id>` can appear without durable `data`. The set of reachable crash states is exactly
§2's.

### 8.3 Oracle

- **Counted**: with an injected `syncDirectory`, a `captureTree` of K new files calls `syncFile` K times and
  `syncDirectory` **K+1** times (K staged dirs + the artifacts root), and every staged-dir `syncDirectory` happens
  **after the last `syncFile` and before the first `rename` into `artifacts/`**. The ordering half is the new invariant;
  a mutation that fsyncs a staged dir before its `data` rename, or after the artifacts rename, is red.
- **Crash**: the existing `archiveConcurrency` / `archivePublishCost` / `archive.test` crash criteria stay green
  unchanged; a mutation that renames before fsyncing a staged dir reproduces the empty-`data` state and is red.
- **Wall clock**: the frozen `archbench` tree capture at comparable load drops (690→558 ms class, K=60); reported as a
  bench, not a criterion.
- **Single artifact**: `writeArtifact`/`archiveFile` sequence is byte-for-byte the old one (the split applies only to
  `captureTree`'s batch); a mutation that routes a single publication through the batch is red on the count criterion.

### 8.4 Risks

- `Promise.all` over K directory fsyncs holds K file handles briefly; the tree capture already holds K temp writes, so
  the peak is the same order. A `syncDirectory` that throws rejects the batch; the `finally` removes all staged dirs,
  and the walk leaves their `<id>` names without rows (the existing rename-then-register crash state, adopted by the next
  publication of the same content).
- An interrupted batch (a file changes mid-walk) already fails the capture at §C6's change pass; the batch's staged dirs
  are swept.

### 8.5 The rejected draft (recorded)

A first draft made `artifacts/<id>` a regular file. Independent review rejected it: it needs all of
`readArtifact`, `usageSettlement` (two sites), `agentTranscript/reader.ts`, `artifactReclaim.{scanContentSync,scanContent,dataBytes}`
and `doctor.ts` to accept two layouts, two of them break outright for a file, 33 test sites read `<id>/data`, the
`parent-changed` guard loses its object, and `rename` onto a file drops the no-clobber `EEXIST` guard. That is a
permanent dual-layout contract across four production readers for ~170 ms per 60 artifacts — the wrong trade by the
operator's own priority. The safe batch above gets most of the win with none of that.
