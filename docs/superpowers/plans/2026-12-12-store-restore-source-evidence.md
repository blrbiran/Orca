# Store Restore Source Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refuse to replace committed post-restore work based on non-comparable SQLite file counters.

**Architecture:** An optional rollback-source digest on a verified manifested snapshot proves an unchanged live image. Capture it under a real read guard with descriptor lifetime pinned through VACUUM. Missing or byte-identical live targets remain supported and force still preserves the replaced image.

**Tech Stack:** Node `node:sqlite` and `node:fs`, existing store ownership, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-store-restore-source-evidence-design.md`, independent review disposition controls.

## Global Constraints

No new writer, schema, publication paths or dependency. Do not use SQLite for the live plan when `-wal`, `-shm`, `-journal`, or anything other than a verified 1/1 SQLite header is present. Use private fixture roots only. Never revise released specs or mutate the source tree for a test mutant. Keep old manifests readable and preserve named errors and `.replaced-*` paths. The optional manifest digest is lowercase 64 hex, no restore DTO change. Preserve the real service lock.

## Review Focus

Bare fd close across POSIX SQLite lock; WAL header without sidecar; exact comparison order; missing/old assertion branch; corrupt live supports explicit force; semantic write with a projection-identical counter reset; unrelated runtime locking semantics unchanged.

### Task 1: Capture stable source evidence and require positive proof

**Files:** `src/control/storeSnapshot.ts`; `src/commands/local/store.ts`; `tests/control/storeSnapshot.test.ts`; `tests/commands/storeRestoreOwnership.test.ts` if necessary for a CLI edge.

**Interfaces:** Extend `SnapshotManifest` with `sourceFileSha256?: string`. Stable-source helper held within `snapshotStore`, with `VACUUM INTO` on separate SQLite read opener; expose no test-only function. Keep `planRestore` and `restoreStore` DTO shapes. Normal dry-run exactly one `planRestore`, real path uses result `restoredTo`.

- [ ] Add real restored-and-written regression: original snapshot without intervening write is admissible; after `runs` INSERT with projection same and `liveCounter < sourceCounter`, `planRestore().losesWork === true`, `restoreStore` no force throws `store-restore-would-lose-work`, live bytes unchanged. Existing normal source-before-copy criterion must show differing hashes plus new field matches raw source bytes. Add malformed field, missing target, old fieldless exact vs differing bytes, corrupt live force keeps bytes, and header-only WAL dry-run no new sidecars. Run `vitest run tests/control/storeSnapshot.test.ts tests/commands/storeRestoreOwnership.test.ts` red and retain output.
- [ ] Add descriptor guard boundary test in a `.mjs` child probe using only a private SQLite fixture. Hold read lock through hash and vacuum; use a test-only scoped injection to start an independent competing `DatabaseSync` write at pre-VACUUM. Assert lock error, no snapshot row, no silent corruption; mutation closing the descriptor there must let it through.
- [ ] Implement digest capture, readonly header and sidecars checks, corrupt-live conservative planning, and match exact source or snapshot bytes; older/absent proof reason distinct. Capture counter under guard using the same FD; compare path and descriptor `dev/ino`, avoid re-opening bare fd under guard. Close descriptor only after SQLite guards release. Keep otherwise supported proof-less backup path; do not reattempt a failed VACUUM into a partial file. Remove CLI's duplicate pre-plans and keep the lock check and existing text/JSON shapes.
- [ ] Run targeted files, import guard and `npm test -- --base <candidate parent>` with exact current pin if selected. Run targeted mutations in a disposable copy for each new authorization/omission path. After review, integrate only the frozen green tree, then run affected gate on the actual combined main tree. No production service or user DB.
