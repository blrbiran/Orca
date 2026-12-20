# Plan: store copies are one kind (spec `2026-12-20-store-copies-one-kind-design.md` rev2)

Session 2026-12-20 fourth round. Branch `fix/store-copies-one-kind`. Each task: test first (watch it fail for the named
reason), then code, then the file's tests.

1. `src/control/storeSnapshot.ts` — `SnapshotManifest.reason?`; `snapshotStore(stateDir, outputDir, { name?, reason?,
   now? })`: reserve with `openSync(path, "wx", 0o600)`; automatic name advances 1 ms on EEXIST or an existing manifest of
   the stem; manifest written `wx` 0600; unlink the reservation on VACUUM/integrity failure; integrity error text names
   the way back; R4 comment. Tests: C4, C5 (`tests/control/storeSnapshot*.test.ts`).
2. `src/control/ownedStorage.ts` — `storeCopies(stateDir)` (R5) and `pruneStoreCopies(stateDir, { may, protect })` (R6),
   `SNAPSHOTS_KEPT = 3`, `RELEASE_SWITCH_KEPT = 2`, `controlMay` (legacy | migration | carry-over). Remove
   `pruneOwnBackups`, `BACKUPS_KEPT`, `pruneOwnSnapshots`. Tests: C6, C7, C8 classifier half (`tests/control/ownedStorage.test.ts`
   rewritten).
3. `src/control/store.ts` — migration copy via `options.takeSnapshot ?? snapshotStore` with reason `migration` (N1 clock
   conversion), then after COMMIT `pruneStoreCopies(stateDir, { may: controlMay })`. Tests: C1, C2; migration tests that
   asserted `pre-v` names (flowFeedback, schedule, rawUsageDetail, socketUsageSettlement).
4. `src/control/profileCarryOver.ts` — snapshot reason `carry-over`, prune with `controlMay` after the writes commit.
   Tests: C3 (`profileCarryOver.test.ts`, `profileCarryOverAssembly.test.ts`).
5. `src/commands/local/store.ts` — backup reason `manual`, prune via `pruneStoreCopies` with the activation protect; list
   and remove via `storeCopies` (C11, JSON fields). `src/commands/local/release.ts` — reason `release-switch`, same prune.
   Test: C10 (`tests/service/release.test.ts` or `tests/commands/store*.test.ts`).
6. `src/commands/status.ts` — one `store copies` part from `storeCopies` (R8); gc.test status lines rewritten (C8).
7. `README.md`, `docs/cli.md` (R9).
8. Gate: `npm test -- --base main`; deferred files run directly; mutations of each criterion in a `git clone --local` copy.
