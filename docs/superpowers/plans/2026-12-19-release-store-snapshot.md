# Plan: release switch takes its own store snapshot (#725 follow-up)

Spec: `docs/superpowers/specs/2026-12-19-release-store-snapshot-design.md` (rev2 + §6 re-review corrections).
Session `c918ac51`, 2026-12-19. One branch, `feat/725-release-snapshot`; targeted tests per task, `npm test -- --base main` once.

1. `src/service/release.ts`: `switchCurrentRelease(root, target, { liveStoreStateDir, snapshot })` runs `snapshot` after
   verification and the schema check, outside the lock; a target already current returns at once (no record, no history,
   no snapshot). `switchLocked` records `storeSnapshot` in the activation, decides the one-step rollback (target =
   `previous` pointer, displaced record's `previous` = target, target built earlier) and returns `rollbackRestore`.
   Pointer reads in the decision never throw (`pointerOrNull`).
2. `src/control/ownedStorage.ts`: `pruneOwnSnapshots(stateDir, keep, protect)`; protected names are never candidates.
3. `src/commands/local/release.ts`: snapshot via `snapshotStore` (failure → `release-store-snapshot-failed` with free
   space, store size and the `--skip-store-snapshot` command), prune protecting both snapshots, the restore hint with
   `--control-state-dir`, text and JSON (`orca-release-use-v1` gains `storeSnapshot`, `rollbackRestore`, `restoreHint`,
   `prunedSnapshots` — additive).
4. `src/commands/local/store.ts`: `runStoreRemove` (dry run default, `--apply`), `store list` rows gain `kind` and
   `recorded`, `store backup` prune protects the recorded snapshot.
5. `src/commands/status.ts`: database backups count every `control.sqlite.<x>` copy once with its sidecars.
6. `src/commands/domains/meta.ts`: `store remove`, `release use --skip-store-snapshot`, exit codes, examples.
7. Tests: `tests/service/release.test.ts` (I1–I6, remove), `tests/commands/gc.test.ts` (R7). Mutations in a
   `git clone --local` copy: hint on upgrade; drop protect in backup; drop R7 prefix widening; drop the re-use early return.
8. Docs: handoff deploy procedure and the release-path memory drop `store backup`.
