# Check Input Roles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run syntax and provable CLI smoke checks against the candidate product while preserving frozen check code and acceptance decisions.

**Architecture:** Build one path inventory from required checks, setup and the relevant root manifest fields. Only the frozen Git base can establish a product `bin`. Explicitly invoked npm scripts at either tree can supply an independent check role. Landing uses the inventory for flagging and base replay. Group and delivered acceptance use it for their existing disposition gate.

**Tech Stack:** TypeScript, Git tree reads, POSIX shell fixtures, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-check-evidence-and-automated-review-design.md`, D1 and Bounds (reviewed in the controller worktree).

2026-12-21 · session `cccf6387` · implementation base `053913eaf` · #764.

## Global Constraints

- Node syntax operands are observations when the option is in interpreter position. Check-defining roles such as tests, preloads, setups and runner configuration take precedence.
- A smoke entry needs an exact literal repository-relative operand and a matching `bin` value from that repository's frozen root `package.json`. The issue's named dogfood checkout is no longer present. A positive fixture with a frozen `bin` demonstrates the supported case. Ambiguous no-bin smoke remains protected pending a person-bound plan input with exact repository, command and path.
- No execution-result claims, naming conventions, broader write authority, ccloop contract changes or new external state. Tests use local scratch repositories and a synthetic worker.
- Keep landing decisions distinct from acceptance holds. A recorded disposition stays attached to its accepted tip and digest. Delivered checks retain their existing separate tree and disposition-carry rules.

## Review Focus

- A `-c` after the program is a program argument, while a value consumed by a preload option is never an interpreter flag.
- Product evidence added only at the candidate tip, missing or malformed manifest evidence, and ambiguous shell paths cannot make an executable a product observation.
- Preload, setup, an ordinary test and a Node test runner each retain positive check evidence even when another invocation observes the same path.
- A real CLI smoke succeeds only on the candidate. Weakening an actual check that makes failing product code pass still flags the landing and holds acceptance.
- A pre-existing approval for this exact tip and old digest survives a normal acceptance pass under the new code.

### Task 1: Share the frozen path classification

**Files:** Modify `src/control/criteriaProtection.ts`, `src/control/acceptanceTestChanges.ts`, `tests/control/criteriaProtection.test.ts`, `tests/control/groupAcceptance.test.ts`.

**Interfaces:** Keep `classifyCriteriaChange` and `existingTestChanges` inputs and return values stable. A shared `frozenCheckPaths(repo, base, tip, requiredChecks, setupCommands, changedPaths)` returns the command-derived check-defining set; existing structural checks still run in `definesChecks`.

- [ ] Add classification cases for `node --check`, `nodejs -c`, post-entry `-c`, missing or malformed `bin`, a tip-only `bin`, a shell command outside the root, and the positive overlapping roles. Add a real two-task group fixture with `node --check src/cli.js` and a shell compound invoking a new subcommand twice, passing on the candidate and failing on the base. Read back landed commit, replay decision, criteria flags, final command exits and absence of a test-change hold.
- [ ] Run the new cases before implementation. Expect the syntax and frozen-bin cases to fail on the old inventory while the check-defining cases pass.
- [ ] Implement the shared inventory. Prefer the existing shell tokenizer for literal words. Prove Node syntax mode from the option position and collect regular check evidence independently. Read at most one frozen root manifest when a changed path could qualify as a smoke entry. Exclude only the matching candidate role, with explicit positives and structural path rules still in force. Pass each route's existing base/repository/checks/setup through the shared inventory, including a full suite when the caller has one.
- [ ] Verify the CLI fixture goes green and that a check-script edit turning a failing check into a pass still flags and holds. Run focused criteria, acceptance, saved-result and multi-directory fixtures, and typecheck. The controller owns the affected gate.

### Task 2: Retain already accepted evidence

**Files:** Modify `src/control/groupAcceptance.ts`, `tests/control/groupAcceptance.test.ts`.

**Interfaces:** Use the existing `GroupAcceptance.testChanges.disposition` tuple. No new storage fields.

- [ ] Add a fixture with an exact prior disposition for the old path digest on the current tip. Run the normal acceptance pass and assert that the record and acceptance activity stay intact.
- [ ] Run with Task 1 present and observe failure before changing the acceptance pass.
- [ ] Avoid rescanning a record when its current tip and its checked digest match its recorded disposition. Keep the other tip, pending and legacy behaviors, and the explicit recheck command's existing carry rule.
- [ ] Rerun focused tests and typecheck. Inspect the named diff before committing only the plan and component files in the isolated branch.
