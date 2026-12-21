# Named Snapshot Retention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep user-owned backups and rotate only copies with evidence of automatic ownership.

**Architecture:** `snapshotStore` writes an optional v1 marker and reserves the generated namespace. `storeCopies` classifies retained and automatic pairs for both inventory and rotation, and the pruner revalidates automatic files before unlinking them.

**Tech Stack:** TypeScript, Node.js filesystem and SQLite, Vitest.

**Spec:** [A named Orca backup stays named](../specs/2026-12-21-named-snapshot-retention-design.md), including the correction after independent review.

## Global Constraints

- 2026-12-21, worktree `agent-a34cdca88a5c8e156`, base `053913eaf`. Use the isolated worktree and fixture state only. Record full output under ignored `.vitest/`.
- Preserve v1 restore compatibility, the existing service and release lock ordering, three automatic copies, two release-switch copies, and explicit activation protections.
- The generated filename shape is reserved. Existing ambiguous pairs are retained. An older binary can still remove them.
- Run targeted Vitest and `npm run typecheck`. The coordinator runs the affected gate. Commit only the explicit files after review.

## Review Focus

- A backup written through a directory symlink must record the same mode that the manual command uses for rotation. Task 1 tests a symlink to the state directory and external output.
- An older timestamp-shaped manual pair must survive several real rotations and still pass restore verification. Task 1 tests with the actual prior v1 layout.
- A symlink, missing or invalid sidecar must leave the pair retained even if its filename is older than the kept copies. Task 2 tests these cases and the valid legacy system reasons.
- A path that replaced an observed file, or a sidecar changed in place, must survive the stale rotation pass. Task 2 modifies one selected fixture at a time through the existing `may` callback.
- C6 must protect a copy that otherwise qualifies to be unlinked, and C12 must distinguish the third switch from the newest two. Task 2 preserves both criteria and the current activation integration test.

### Task 1 — Writer and manual command

**Files:** `src/control/storeSnapshot.ts`, `src/commands/local/store.ts`, `src/commands/domains/meta.ts`, `tests/commands/storeCliErrors.test.ts`.

**Interface:** Produces `SnapshotManifest.retention?: "automatic" | "named"`, `SNAPSHOT_MANIFEST_SCHEMA`, and `automaticSnapshotTime(fileName: string): number | null`. The CLI consumes the emitted manifest marker rather than recomputing it.

- [x] Write CLI tests for `--name control-2020-01-01T00-00-00-000Z` (exit 1, actionable message, no pair), ordinary named retention, a real external `--output` (`named` and zero pruning), and a symlink to the state directory (`automatic` and rotation to three after at least four backups). Build a historical v1 manual pair with a generated name and no retention marker. After real rotation, assert the historical snapshot and manifest exist, `store list` reports it named, and `restore --dry-run` succeeds. Assert the oldest truly automatic pair is gone.
- [x] Observe assertions fail on the base using the targeted command and save the red output.
- [x] Add `SnapshotManifest.retention?: "automatic" | "named"` and share the generated name matcher. Reject reserved names before path creation with an actionable `store-snapshot-name-invalid` error. Compute retention once in `snapshotStore` using name and real directory equality. Use `result.manifest.retention === "automatic"` as the CLI's prune condition. The restore reader continues accepting earlier v1 manifests. Update `store backup` help.

### Task 2 — Classifier and stale candidates

**Files:** `src/control/ownedStorage.ts`, `tests/control/ownedStorage.test.ts`, `tests/service/release.test.ts`, `tests/commands/gc.test.ts`.

**Interface:** Consumes the writer's optional `SnapshotManifest.retention` and `automaticSnapshotTime(fileName: string): number | null`; preserves `storeCopies(stateDir: string): StoreCopy[]` and the current pruner signature.

- [x] Update the existing `status --disk` fixture: report a genuine automatic v1 pair and a generated filename with no manifest as one named copy. Redirect the command's HOME and panel root to its fixture so it cannot scan the user's disk. The original criterion timed out on the unredirected root; the isolated classification criterion passes.

- [x] Replace old shorthand fixtures with v1 sidecars. Add classification and rotation assertions for explicit named, explicit automatic without a reason, old manual, old reasonless, old migration/carry-over/release-switch, unknown reason or marker, invalid schema/time/digest/size, and missing, corrupt or symlink sidecars. Use three newer automatic copies to exercise the deletion boundary. For C6 use an explicitly automatic old copy. For C12 keep an old reasonless copy in both outcomes and require only the command prune to remove the third switch. Keep the activation integration snapshot eligible after deleting its reason and check both surviving file paths.
- [x] Add stale-candidate cases using the `may` callback to replace an observed snapshot or rewrite its sidecar before returning true. Assert no path was removed and both file names remain. Observe red output for these regressions before implementation.
- [x] Classify via `storeCopies(stateDir: string): StoreCopy[]`. Automatic requires generated shape, a regular and minimally valid v1 sidecar, and either explicit automatic provenance or an old supported system reason. Keep the recognized bare-copy patterns separate. Read sidecars through a regular descriptor without following symlinks or waiting on a FIFO. For rotation save file identity and metadata from the same observation, recheck the pair after `may`, and recheck the sidecar before deleting it. Do not change activation or release-artifact pruning.

### Implementation review

- [x] Regenerate `docs/cli.md` and `skills/orca-control/references/store.md` from the registry. Run `tests/commands/drift.test.ts`.
- [x] Cover case aliases and same-tick edits. Use directory device and inode for real-directory equality, and reread only the sidecar text and identity before unlinking. Both regressions failed before these fixes.
- Deferred: C10 isolates the last-two-switch reserve, not the explicit rollback-hint protection in `runReleaseUse`. Its implementation is unchanged. C6 separately isolates `runStoreBackup`'s activation protection.

### Verification and handoff

- [x] Run `TMPDIR=/tmp ./node_modules/.bin/vitest run tests/control/ownedStorage.test.ts tests/control/storeSnapshot.test.ts tests/commands/storeCliErrors.test.ts tests/commands/storeRestoreOwnership.test.ts tests/service/release.test.ts` and `npm run typecheck`. Capture logs and confirm results. Review the complete diff and commit explicit paths only.

## Plan self-review

Task 1 covers the manifest writer, path alias, reserved namespace and v1 restore. Task 2 covers the single classifier, bounded rotation, stale observations and separate authorities for C6/C12 and named paths. The release artifact pruner and store restore algorithm operate through existing entry points. The negative tests distinguish an eligible candidate protected by activation from an ineligible candidate retained by ownership.
