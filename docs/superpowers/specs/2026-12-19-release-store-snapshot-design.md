# Release switch takes its own store snapshot; named snapshots get a remove verb (#725 follow-up) — rev2

Session `c918ac51` (2026-12-19), base: Orca main after `docs(handoff): record the 2026-12-19 morning round …`.
Human ruling (same session): "按你的建议走" — the deploy procedure stops writing named backups; `release use` takes the
rollback snapshot itself; a person removes named snapshots with an explicit verb.
Rev2 folds in the independent review of rev1 (same session; findings B1–B2, S1–S7, N1–N4 at the end).

## 1. Problem

The documented deploy procedure is `orca store backup --name pre-<x>` → `release build` → `release use` → `panel restart`.
Every release therefore leaves one *named* snapshot, and named snapshots are "yours, never removed" (owned-storage spec
2026-12-18 §3.3). On the tester's machine that is 20 snapshots / 2.4 GB that nobody named on purpose: an agent followed
the procedure. There is no verb to remove them, so the only exit is `rm` by hand.

What a rollback actually needs is "the store as it was just before the release being rolled back first ran" (a newer
release may write records an older one refuses — #721 spec R2.10). Nothing pairs a snapshot with the switch it protects.

## 2. Design

R1. `orca release use --artifact <x>` snapshots the live control store before it switches, when the live store resolves
(the resolution the schema check already uses) and `control.sqlite` exists, and the target is not already current
(re-using the current artifact takes no snapshot). The snapshot is automatic (`control-<ISO>.snapshot` + manifest via
`snapshotStore` with no name) in the state directory; after the switch `release use` prunes automatic snapshots to the
newest `SNAPSHOTS_KEPT` (5), never the one the new activation records. No live store: no snapshot; the output says so.

R2. Order: verify target → schema check → snapshot (outside the release lock: VACUUM INTO of a ~126 MB store takes
longer than the lock's 5 s wait, and taking it a few ms early is harmless) → lock → switch, recording the path. A snapshot
failure refuses the switch (`release-store-snapshot-failed`, nothing switched) and the message gives the free bytes of the
state directory, the store's size, and the complete command with `--skip-store-snapshot` (for a full disk or a store too
damaged to copy, when the person must still switch binaries).

R3. The activation record carries `storeSnapshot: <path> | null` (the snapshot taken by the switch that made it). Only
there — the release history file is rewritten from `{target, at}` on every switch and stays as is. An older binary's
switch writes a record without the field; the hint below then degrades to the general instruction.

R4. Rollback hint, printed only when the switch is a one-step rollback: the target is the artifact `previous` names. It
names the snapshot the record being displaced carries (taken just before the release now being rolled back went live), if
that file still exists, with its time, and states the cost:
`if the panel refuses the store after restart (a newer release wrote records this one cannot read): orca panel stop &&
orca store restore --from <snapshot> --force --panel-stopped && orca panel start -- this discards the work done since
<time>; the store it replaces is kept as control.sqlite.replaced-<ms>`.
Any other switch prints no hint (an upgrade reads the older store; restoring would only lose work). Multi-step rollback
is not resolved: the output for a non-`previous` target older than current says nothing beyond the snapshot it took.

R5. `orca store remove <name> [<name>…] [--apply]` removes snapshot pairs from the state directory. `<name>` is the file
name with or without `.snapshot`; a path separator is refused (`store-snapshot-name-invalid`). Without `--apply` it prints
each pair and its bytes and removes nothing; `--apply` removes each `.snapshot` then its `.manifest.json` (the
`pruneOwnSnapshots` order and failure rule). A name that is not a regular `*.snapshot` file directly in the state
directory is refused (`store-snapshot-not-found`; local refusals exit 1, the panel-id spec's rule). Automatic snapshots
may be removed too. A snapshot the current activation records is marked in the listing (`recorded by the current
release switch`) and still removable.

R6. `orca store list` marks each row `automatic` or `named` (and the one the current activation records).

R7. `status --disk` "database backups" counts every regular `control.sqlite.*` copy beside the store — Orca's own
(`.bak.<ms>`, `.pre-v<N>-<ms>`), a restore's `.replaced-<ms>`, and a person's own names (`.bak-20261127-…`) — as one
copy per main file with its `-wal`/`-shm` sidecars added to its bytes; leftover `.restore-<ms>` temporaries are copies too.

R8. `orca store backup` (no name, into the state dir) also never prunes the snapshot the current activation records.

R9. The deploy procedure in docs/handoff and the release-path memory drop the `store backup` step.

## 3. Invariants and failing observations

- I1 A snapshot failure leaves `current` unchanged and exits non-zero.
- I2 Seven `release use` switches between artifacts leave 5 automatic pairs, the newest recorded one among them.
- I3 Upgrade (target ≠ previous) prints no restore hint; one-step rollback prints it naming the displaced record's snapshot.
- I4 `use` of the artifact already current takes no snapshot.
- I5 `store remove` without `--apply` deletes nothing; with it deletes exactly the listed pairs; a repeat is not-found.
- I6 `store backup` pruning keeps the recorded snapshot even when it is the oldest automatic one.

## 4. Not done (and why)

- Snapshot at the new release's first boot (zero tail between `use` and `restart`): needs the boot path to know it is the
  first start of a release; `use` is followed at once by `restart` in the procedure, so the tail is seconds.
- Multi-step rollback hint: rare; `orca store list` shows times.
- Retention for named snapshots or `.replaced-*`: both now arise only from a person's act; `status --disk` shows them.
- `orca release prune`: releases already keep the newest 3 plus every one that may still run.

## 5. Review of rev1 (independent subagent, same session) and what rev2 did

B1 hint on upgrades named the wrong snapshot → R4 one-step rollback only, displaced record's snapshot. B2 history
rewritten without unknown fields → R3 activation only. S1 local not-found is exit 1 → R5. S2 state the cost, complete
steps → R4 text. S3 lock wait 5 s → R2 outside the lock. S4 tail between use and restart → §4. S5 re-use of current → R1.
S6 full disk → R2 message. S7 recorded snapshot pruned → R1/R8. N1 registrations → plan. N2 sidecars → R7. N3 mark
recorded → R5/R6. N4 more observations → I3/I4/I6.

## 6. Re-review of rev2 (second independent subagent, same session) — corrections applied in the implementation

- B1 re-using the current artifact rewrote the activation record (with `previous: null` while the pointer kept its
  value), dropping `storeSnapshot`. Correction: a switch to the artifact already current writes nothing (no record, no
  history line, no snapshot) and reports `previous` as the pointer has it.
- S1 "target is what `previous` names" also matches the forward step after a rollback. Correction to R4: a one-step
  rollback is target = `previous` pointer AND the displaced record's `previous` = target AND the target's manifest
  `builtAt` is earlier than the displaced artifact's.
- S2 the snapshot the hint names could be pruned by the same command. Correction to R1: the prune after the switch keeps
  both the new record's snapshot and the one the hint names.
- S3 the hint's restore must address the same store: it always carries `--control-state-dir <the resolved dir>`.
- N1 `ActivationRecord.storeSnapshot?` is optional; `healActivation` keeps it. N3 an older binary's `store backup` does not
  know R8 and may prune the recorded snapshot (the hint then degrades). N4 free space comes from `fs.statfsSync`
  (Node >= 18.15; Orca requires 22). Wording: the restore "sets aside" the current store.
