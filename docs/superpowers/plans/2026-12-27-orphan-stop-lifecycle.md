# Orphan Stop Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reclaim dormant stops with their orphan groups without weakening live work, usage, reference, or file admission checks.

**Architecture:** Use the existing orphan planner for every caller, sharing stored stop and handoff decoding and the state reduction with archive/recovery. The same stamped file admission gate protects both explicit and automatic reclaim.

**Tech Stack:** TypeScript, `node:sqlite`, Vitest, existing Git worktree support.

**Spec:** `docs/superpowers/specs/2026-12-27-orphan-stop-lifecycle-design.md`, including independent review corrections.

## Global Constraints

- No schema migration, new settings, or new CLI. No real deletion or paid invocation for verification.
- Keep current TTL and three-pass rule, stop/unarchive behavior and recovery proof validation. Keep manual `settled-failed` stops held.
- Never reclassify a prior live, unknown, unreadable, or foreign request as a dormant stop. Keep all existing independent holds.
- Where a guard test is green at baseline, run an isolated mutation to prove the guard is tested.

## Review Focus

- Automatic apply owns only the previously selected groups; a cancellation while assembling the file plan preserves file, artifact and rows (Task 1).
- A changed DB/registry stamp between effects prevents further effects; it does not erase evidence of effects already issued (Task 1).
- The latest request can be pending after a successful earlier one, and the stored summary may still say complete (Task 2).
- The request body can name another run in the same group; a dangling run may have a still-canonical request (Task 2).
- A dormant stop can be written between preview and apply without changing group revision; reject both a newly present and a changed row (Task 2).

### Task 1: Close the stale automatic file-plan window

**Files:** `src/control/orphanGc.ts`, `src/control/gc.ts`, `tests/control/orphanReclaim.test.ts`.

- [x] **Red:** Exercise `applyOrphanReclaim` with automatic approval (revision array). During the second file scan, after gc loaded groups, unarchive a selected group using a deterministic resolver callback. Assert the file, artifact and row survive. Add a second case that changes the stamp between two file effects and keeps the later file. Run the relevant tests; the old path without the hooks must lose a file.
- [x] **Green:** Make the existing stamp and `authorize`/`mayRemove` apply to both paths. Compare the prepared file identities with the reviewed/scanned set, recheck the group plan at batch admission, then take the cheap stamp check at the point of effects. Do not admit further artifact/row effects when the stamp became stale. Refresh it only for the synchronous artifact writes Orca just performed. Preserve existing explicit token checks and per-file failure handling.
- [x] **Verify** `tests/control/orphanReclaim.test.ts` and the GC mirror cases, then stage and commit the file-admission slice.

### Task 2: Co-reclaim dormant stop rows

**Files:** `src/control/stopIntent.ts` (shared reader/reducer, or move that read logic to `src/control/stopState.ts`), `src/control/handoffRequest.ts`, `src/control/orphanReclaim.ts`, `src/control/orphanRows.ts`, `src/control/orphanGc.ts`, `tests/control/orphanReclaim.test.ts`, `tests/control/artifactReclaim.test.ts`.

- [x] **Red:** Assert canonical pause, complete shutdown and partial handoff plan together; stale saved state does not decide. Assert malformed or nonempty pause, missing/foreign run, mismatched body run, latest-pending and manual `settled-failed` are individually held. A retained stop's references still hold the group they name. Apply with an exclusive artifact and verify the old row bodies in the export, no FK violations, and unchanged unarchive tests. Keep plan token tests for adding and changing a dormant row without moving group revision.
- [x] **Green:** Export shared stop row decode and stop reduction (the reduction accepts a read callback for the facts of one frozen run). Keep `readStopIntent` and `deriveStopState` callable as before. Reuse a shared handoff-row decoder from the planner and the proof reader; read/validate the latest facts from the planner's existing table scan only for groups with stops. Let dormant rows pass the live-state guard and declare them owned in `ORPHAN_DELETE_TABLES`. Add optional `stopIdentity` to the internal planned group, include it in the token only when present, and do not expose it in the command response. Retain the artifact scanner's `state` class and extend its lifecycle exception.
- [x] **Verify** target tests, then in a `git clone --local` run targeted negative controls for stale file authorization, cached state, each identity/refusal, export and stop-token protection. Run the Orca affected gate with the pin's isolated `dist/cli.js`, then run its deferred files. Review the combined diff before integration and run the affected gate again on the integrated revision. Check off evidence before the final handoff.

### Final review pass

- [x] Establish the negative witnesses for renewed leaves, stop between effects, a retained artifact's cross-group reference, and a malformed SQLite integer.
- [x] Keep files-first planning but recheck owned leaves, file/registration admission and artifact closure before subsequent effects. Share lossless stop-row reference scans.
- [x] Restore the older retry cleanup witness on a real Git refusal: prove that the unchanged base fails with its stale registry fault, then lock the test's failed worktree. The new run must settle before the failed run can clean up; unlocking makes the latter succeed.
- [x] Verify the final patch on both sides of integration. Preserve the block on live activation until the revised eligibility has been read back on the tester's store copy.
