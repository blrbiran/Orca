# Confirmed Smoke Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A confirmed, independently asserted product smoke can observe a changed CLI entry without making it a changed test.

**Architecture:** Validate an exact narrow smoke shape when importing and confirming one Git task. Feed the confirmed check roles through existing protection consumers while leaving required-shell execution and legacy inferred evidence unchanged.

**Tech Stack:** TypeScript, existing strict plan schema and Git fixtures, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-confirmed-smoke-evidence-design.md`.

## Global Constraints

2026-12-22, session `1222-feedback`, base `fbd66039e`. No new ccloop wire keys. Actual check must still succeed. Durable only as a versioned plan-owned fact; person confirmation, no worker inheritance. Legacy unsupported/ambiguous roles remain checked; other positive roles override. Existing old flag, revision and exact approvals remain intact.

## Review Focus

Wrong task/repo/index, effective command replacement, marked smoke over ordinary test, two owners of the same command, npm lifecycle overlap, and late reconciling/delivered tree all retain their independent roles and avoid borrowing a predecessor's declaration.

### Task 1: Confirmable evidence for an ordinary Git task

**Files:** `src/control/requirementSplit.ts`, `src/scheduler/planFile.ts`, `src/control/planImport.ts`, the strict archived-plan schema, `src/control/executionSnapshot.ts`, `src/control/autoConfirm.ts`, `src/control/webService.ts`, small leaf recognizer in `src/control/cliSmokeEvidence.ts`, focused split/import/confirm tests.

- [ ] Test a single literal Node invocation feeding an external stdout string equality (bound output variable, success chain) receives an accepted declaration identified by index; legacy imports keep same hash; stale index, changed command, nonperson confirmation, and ambiguous shell don't authorize. Run RED first. No broad shell inference or temporary directory promise without a fixture.
- [ ] Add candidate syntax and normalize one exact task check to confirmed-plan evidence, without duplicating command text. Freeze in the existing plan hash, use existing person confirmation authorization and make the manual confirmation reason visible. A loop replacement and a distinct repository do not acquire this authority. If archived persistence cannot safely ship on existing release constraints, keep the executable authorization unmerged and label the blocker.

### Task 2: One check-role inventory at every supported consumer

**Files:** `src/control/criteriaProtection.ts`, `src/control/acceptanceTestChanges.ts`, `src/control/executionDriver.ts`, `src/control/driverLanding.ts`, `src/control/groupAcceptance.ts`, `src/control/deliveredAcceptance.ts`, focused criteria/acceptance/landing fixtures.

- [ ] Use the real #764 CLI candidate fixture with `bin` pointing elsewhere; verify prior tree doesn't implement the new command, candidate shell assertion genuinely succeeds and unchanged defining evidence is not substituted. Verify new candidate and different delivered tree, dual owner and setup/NPM overlap cases. RED before suffix implementation.
- [ ] Pass confirmed per-command roles to the existing single `frozenCheckPaths` resolver. At union aggregate the check-role evidence without collapsing independent owners into a permissive one. Legacy tests stay conservative, runner/setup/base-or-tip npm wins. Keep same actual checks run order and preserve historical acceptance digests.
- [ ] Run focused and affected gate, mutation checks in separate clone, and independent product review before integration.
