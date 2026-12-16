# Correction Writer Negative Qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decide whether a simple same-store row guard can contain a legacy generic replacement without a committed prefix of its effects.

**Architecture:** Use real legacy `ccmem save --replaces` in three fresh synthetic project stores. Guard the legacy target in a test-only copy; report the full logical effect and the actual recall output, not just the command refusal.

**Tech Stack:** Node SQLite, an exact retained ccmem CLI, private HOME and repository fixtures.

**Spec:** `docs/superpowers/specs/2026-12-17-correction-writer-qualification-design.md`, independent review disposition.

## Global Constraints

Never open any real user data or install, migrate, or activate a product writer. No service, network, provider, paid call, evidence extraction from a transcript, or new queue. Preserve other worktrees; exact CLI source identity and runtime recorded, executions private. This is qualification, not a new product behavior.

## Review Focus

- Check replaced target identity is a real `m<ID>` returned by the old CLI and eligible on the unguarded control.
- A return that reports failure cannot be assumed atomic: compare committed target and inserted row independently.
- Use the CLI's real local readout, or name any missing evidence; do not infer recall solely from inserted row.
- Prove a permitted unrelated use of the same command with the guard present.
- Stop before protocol or cutover on a partial effect; do not call the untested maintenance or rollback matrix passed.

### Task 1: Run a minimal old-command qualification

- [ ] Use current retained v1 ccmem at `docs(handoff): record the Orca correction source and legacy writer boundary`, plus the fixture setup conventions in ccmem `tests/integration/orca-correction.test.mjs`. Redirect HOME, Git config, CCMEM_DATA_ROOT and CCMEM_CONFIG_PATH to newly allocated private children; use a local synthetic Git remote string solely for canonical scope, no Git network. Seed the original using genuine v1 `upsert`, seed a separate ordinary target for the unrelated arm. Manufacture no production approval or credentials.
- [ ] In the synthetic database only, install a guard on `memories` that rejects modifying the protected row's lifecycle columns, and compare three fresh arms: unguarded selected replacement commits and changes both facts, protected replacement refuses the old-row transition, guarded unrelated replacement still commits. The test's key negative observation is whether the attempted new text still exists and is returned by the actual legacy current-run export after the refusal. Store stdout/stderr, codes, exact revision/runtime, and independent logical row readback without user content. Run with no production changes or writer activation.
- [ ] Record the outcome as a local research note in Orca. A committed visible new row falsifies a row guard on the target as a complete boundary. The later broad writer matrix, held-open old connection, maintenance, and real rollback are separate not-run conditions; adding an intake protocol is outside this qualification.
