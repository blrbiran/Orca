# Storage qualification results (Orca #653, ccloop #654/#655)

Measured 2026-12-05 with `docs/research/2026-12-05-orca-journal-and-ccloop-storage-harness.mjs`
(full serial run: `node docs/research/2026-12-05-orca-journal-and-ccloop-storage-harness.mjs run`).
Log: `/tmp/orca-653-full.jsonl` (65 rows, exit 0). Node v22.23.4, Darwin 25.6.0 arm64, Apple M1 Pro.
Load 22.52/17.03/17.66 at start, 18.43/16.59/17.48 at end; every phase records its own load, and no
phase exceeded the 25 threshold, so no arm is labelled contaminated.

**These are test-bed results, not a storage decision.** They justify a spike, not a format switch;
nothing in production changed and ccloop's pin is untouched.

## (a) Orca control store journal modes (#653)

Synthetic control-store-shaped schema (200 groups, 2000 usage rows, all STRICT), pragma order
`foreign_keys=ON; synchronous=<S>; busy_timeout=5000; journal_mode=<J>` read back per arm.

| arm | commit p50/p95 ms (n=300) | reader p50/p95/max ms under 400 commits | cold open p50 ms | WAL after 420 commits |
|---|---|---|---|---|
| DELETE+FULL | 0.558 / 0.783 | 0.104 / 1.731 / 93.212 | 0.739 | 0 B |
| WAL+FULL | 0.097 / 0.185 | 0.094 / 0.203 / 0.566 | 1.471 | 4,206,552 B |
| WAL+NORMAL | 0.070 / 0.144 | 0.092 / 0.201 / 0.564 | 1.550 | 4,152,992 B |

- Zero `SQLITE_BUSY` in all three arms; reader `busy_timeout` 5000 ms confirmed in force.
- Commit cost is 5–8× lower under WAL; reader p95 during writes drops from 1.7 ms to ~0.2 ms and the
  max outlier from 93 ms to 0.6 ms.
- SIGKILL of a child holding an uncommitted transaction: all three arms lost 0 of 20 acknowledged
  sequences, 0 uncommitted rows survived, `integrity_check` ok, 0 FK violations, `foreign_keys` ON,
  8 STRICT tables; sidecars at kill were `-journal` (DELETE) and `-wal`+`-shm` (WAL).

**What this does not prove.** No power-loss simulation: SIGKILL keeps the OS page cache, so the zero
loss under NORMAL is a *process-kill* result and is not durability evidence. The NORMAL power-loss
window is untested, and the external-receipt reconciliation path was only exercised synthetically.
No authority/generation fencing was tested. Commit latency is same-process; cold opens,
reader-under-write and the SIGKILL arm are separate processes.

## (b) ccloop storage shapes (#654/#655)

Identical 10,000-event dataset; the evidence gate passed byte-identical at cursors 0 and 9990 before
any timing, and appended suffixes were re-verified identical.

| measure | JSON ledger | NDJSON + offset index | SQLite WAL+FULL |
|---|---|---|---|
| read @0, in-child p50 (cold-process total) | 12.959 (60.8) | 17.465 (96.8) | 19.361 (67.9) ms |
| read @9990, in-child p50 (cold-process total) | 11.417 (51.2) | 0.313 (40.2) | 1.076 (40.5) ms |
| append 1 event p50 | 27.426 ms | 22.192 ms | 0.138 ms |
| bytes per append | 2,447,609 B | 262 B | ~8,792 B WAL growth |
| 500 sequential (500 boundaries) | 14,043.5 ms | 9,634.6 ms | 81.4 ms |
| 500 in one boundary | 26.8 ms | 28.5 ms | 1.8 ms |
| bytes total, 500 sequential | 1.256 GB | 131,000 B | 3,988,160 B |

- Suffix reads are what `collectExecution(afterSeq)` pays today after parsing the whole ledger:
  0.3–1.1 ms with an offset index or SQLite versus ~11 ms for whole-JSON.
- Cold-process totals (~40–97 ms) are dominated by Node startup in every shape.

**Caveats kept deliberately.** The ~20–28 ms per-append fsync on the file shapes is large for an M1
Pro and load was 16–22 throughout, so the absolute milliseconds are machine-loaded, not intrinsic.
SQLite "bytes per append" is WAL growth (page-granular, includes the watermark update) and is not
byte-comparable with NDJSON's 262 logical bytes. Same-process vs cold-process arms are labelled in
the log.

## What this does not prove

No power-loss simulation; no authority fencing or takeover; no real ccloop CLI; no Linux; no
fsync-failure injection; "bytes" are logical file bytes, not device writes. Sample sizes 15–300;
treat as directional.

## Where this leaves the decisions

- **#653** (Orca WAL+NORMAL): the latency case is strong and consistent with the issue's original
  probe. Before switching, the remaining gates are the ones in
  `docs/superpowers/specs/2026-12-04-orca-journal-qualification.md`: enumerate external effects that
  a lost recent commit would repeat, and test crash reopen, backup restore from a WAL-consistent
  copy, and older binaries under the service lock.
- **#654/#655** (ccloop): the append-log point is now concrete — an offset-indexed NDJSON suffix read
  matches SQLite's range read within ~1 ms, while the current whole-ledger rewrite costs 27 ms and
  2.4 MB per append. The remaining gates are compatibility (readers first), fencing, and sealed
  evidence binding, per `docs/superpowers/specs/2026-12-04-ccloop-replay-storage-design.md`.