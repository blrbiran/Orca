# Orca Policy and Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make routine verification explicit and keep one repository policy with a proven loader.

**Architecture:** Share existing guard routing and strengthen its validation at each caller. Extend the existing gate record instead of adding a second journal. Integrate the rule loader separately, only if isolated host qualification passes.

**Tech Stack:** Node 22, Vitest, Git, Markdown, native host imports.

**Spec:** `docs/superpowers/specs/2026-12-16-orca-policy-and-verification-design.md` (including independent review disposition; session `125039`).

## Global Constraints

Existing affected/full/release/rerun contracts. No new runtime policy service, destination rule updates, thresholds, repin, hand-written ledger changes or mandatory full suite. Amend existing fixtures only when required, preserving and annotating their assertions. Isolate all mutation/fault injections in disposable local clones. Exact loaded-source and latest gate evidence are different proofs.

## Review Focus

- Missing/renamed guard cannot pass either path, including a wrong staged guard hidden by an unstaged working copy (Task 1).
- A slow required guard runs while ordinary slow work remains deferred, and selection alone is not proof of execution (Task 1).
- Stale sidecars, exit zero without JSON and a partly missing worker cannot become current evidence (Task 2).
- Old result records cannot masquerade as a current exact skip count; actual `skipped` and `todo` survive a new replay (Task 2).
- Correct unstaged loader cannot hide a broken index; each real host has a negative control (Task 3).

### Task 1: Guard routing fails closed

**Files:** `scripts/guardTests.mjs`, `scripts/check-guards.mjs`, `scripts/test-affected.mjs`, `tests/scripts/guardTests.test.ts`, `tests/scripts/testAffectedTiers.test.ts`.

- [ ] Add real script witnesses: routed absent/removed guard refuses without any runner call, staged delete remains a refusal even with same-name worktree file, rename past a protected prefix still matches, and slow guard is called by the ordinary gate while unguarded slow test stays deferred. Preserve the existing directory mirror fixture by supplying its now required `drift.test.ts` file.
- [ ] `npm test -- tests/scripts/guardTests.test.ts tests/scripts/testAffectedTiers.test.ts --maxWorkers=2` shows the named failures before implementation.
- [ ] Update `guardTestsFor(paths)` to match a guard's own path even for deletion/rename, keeping route reasons/dedup. Pass both old and new staged paths from `git diff --cached --no-renames` (the pair is delete plus add, sufficient here). Pre-commit checks matched guard stage mode and equality with the regular working file before running Vitest; `--paths` remains an explicit no-index seam. Affected validates a matched regular test before running gates and shields it from ordinary slow deferral without changing the pin-only input exception.
- [ ] Run the focused command green. Prove actual calls and zero runs on refusal; collect clone red witnesses and restore. Review as part of the combined Task 1/2 product patch.

### Task 2: Current execution evidence in existing receipt

**Files:** `scripts/test-affected.mjs`, optionally existing `scripts/testResultsCache*.mjs` only if additive metadata is required, `tests/scripts/testAffectedTiers.test.ts`.

- [ ] Add receipt-level assertions after a real selector/runner harness: deferred rationale retained; runner exit zero with no new usable report is nonzero with unknown coverage, one missing file is named, and prior JSON cannot pass a current empty report. Verify fresh skip count and the same count on known new-format reuse, legacy count explicitly unknown. Preserve old rerun reader fields.
- [ ] `npm test -- tests/scripts/testAffectedTiers.test.ts tests/scripts/testResultsCacheGate.test.ts --maxWorkers=2` shows targeted failures against old runner.
- [ ] Extend `last-run.json` additively with fixed base/starting commit, deferred and per-suite observation from actual current report/reuse. Keep existing shape consumed by reruns. No extra test execution or repository walk; optional known current skip metadata may be additive so old cache entries stay reusable but marked unknown. Fresh skip observation uses Vitest `skipped` and `todo`, not `pending`. Distinguish missing, partial, not-run, and reused. Use existing no-report exit behavior where adequate. Keep current report identity separate from historical files.
- [ ] Run focused, candidate and actual-main affected gates; record command/exit/selection (not rerun). Independent review and clone red witnesses before integration.

### Task 3: One policy, qualify before activation

**Files:** root `CLAUDE.md`, `AGENTS.md`, existing `scripts/check-claude-md-lines.mjs` and `scripts/githooks/pre-commit`, new `tests/scripts/agentPolicy.test.ts` if needed.

- [ ] Add independent real staged-tree and file-mode witnesses for canonical budget and loader; add working tree vs index disagreement. Use a fresh synthetic repo and fixture runner. Run before implementation to see named red.
- [ ] Prepare canonical English policy preserving Rule IDs/requirements, exact `@AGENTS.md` native loader and shared content validator. Current pre-commit reads staged regular files. Keep configuration/authorization behavior and published historical records unchanged.
- [ ] Prove native Claude and at least one other host with isolated marker positive/negative using spec controls. If host execution or isolation is blocked, retain candidate and do not integrate loader. Ship Tasks 1/2 independently. Keep existing release check entry and its own line gate evidence; ordinary test selection alone cannot qualify a loader.
