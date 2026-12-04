# Orca Architecture Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make incremental group projections follow committed SQLite writes and establish a dependency regression gate.

**Architecture:** Use SQLite as the authority for which projection marks survived inside a transaction. Consolidate group storage operations under the same transaction, and track cyclic dependency edges with the TypeScript resolver already used by this project.

**Tech Stack:** TypeScript, Node.js SQLite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-architecture-consolidation-design.md`, sections 2 and 3.1. Orca session `8ab46f6f`, 2026-12-04, baseline `4784afc7`.

## Global Constraints

Keep the current schema, command revision and projection sequence contracts. No live user state. Run a targeted root test with real SQLite, the affected gate, and the build. Run mutations only in a `git clone --local` copy. Combine the gate scripts with an installed caller. Keep the production orchestration, open-only read protocol, and cross-repository changes for their own plans.

## Review Focus

- After rolling back the only mark, the next group write must allocate a sequence even if it names the same group.
- When an earlier mark survives, a later rollback cannot remove it or suppress re-adding a different group.
- A refused command must retain its refusal receipt without notifying clients about rolled-back state.
- A multi-column group write must preserve compare-and-set, encoded body, and authority revision semantics.
- A new edge within a preexisting strongly connected component must fail the dependency gate. Breaking a large component into smaller ones must be accepted if no new cyclic edge exists.

### Task 1: Savepoint-safe projection journal

**Files:** `src/control/projectionJournal.ts` and `tests/control/projectionJournal.test.ts`.

**Interface:** Keep `recordProjectionChange(store, groupIds): number`, transaction begin/finish, and read helpers. The transaction remembers only the initial sequence. Deduplicate from the rows present in SQLite for the in-transaction sequence. Allocate and prune once per committed sequence. Avoid scanning all journal rows to test membership.

- [ ] Add `re-records a group after the savepoint that first marked it rolls back`. After one committed creation at sequence 1, mark inside a savepoint and roll back. Mark again in the same transaction. Assert `{changeSeq:2, resetRequired:false, groups:[{groupId:"g1",projectionSeq:2}]}` after commit and check neither mark changed command revision.
- [ ] Add `keeps the earlier mark when a later group mark rolls back`. Seed `g1` and `g2`; mark `g1`, mark `g2` within a savepoint and roll back, then mark `g2` and `g1`. Assert one global increment and one increment for each group. An empty mark returns the currently visible sequence.
- [ ] Run `./node_modules/.bin/vitest run tests/control/projectionJournal.test.ts` and observe both regressions fail at their post-commit projection assertions.
- [ ] Implement journal change and rerun the targeted file plus the command replay and per-group rollback tests. Restore the old journal in a local clone and verify both deterministic regressions fail.

### Task 2: Group storage boundary

**Files:** `src/control/groupWrites.ts` and its runtime call sites, `tests/control/projectionJournal.test.ts`, a structural regression for runtime group SQL, and the existing command/driver read suites.

**Interface:** A body write accepts an encoded string and optional indexed authority fields, preserving callers with pre-encoded legacy bytes. Insertion accepts the row's initial indexed values and marks the created group in the same transaction. The boundary can join an owning `store.transaction` or own a short one for a currently standalone write. Existing explicit child-table projection marks keep their semantics.

- [ ] Identify each runtime writer and its projection owner, including command ledger revision, plan import, flow creation, done, and lifecycle. Historical migration SQL remains migration-owned. Prove a missing mark through an existing production write entry point and the real incremental reader before claiming a repair.
- [ ] Migrate body writers and insertion by semantic family. Assert the sequence advances once for activity plus body writes under one transaction. Test rolled-back writes and successful distinct group changes in the same outer transaction.
- [ ] Add a structural check that catches canonical writes, alternate SET order, and multiline literals. Verify it fails for a newly added unauthorized writer.
- [ ] Run affected gates, code review, and `--ff-only` integration only on the verified patch set.

### Task 3: Dependency regression gate

**Files:** `scripts/check-imports.mjs`, `imports-baseline.json`, `package.json`, and a deterministic test for the gate.

**Interface:** `node scripts/check-imports.mjs` exits nonzero with new cyclic edges. `--write` is explicit baseline generation. Use compiler AST and module resolution for static imports, re-exports, type imports, literal dynamic imports, and side-effect imports. Compute strongly connected components in linear graph time. Compare the normalized ordered pairs of edges inside a component. Count self-loops as cycles.

- [ ] Fixture proves a new internal back-edge fails even when SCC membership is unchanged. Removing an edge can split a component and pass. A side-effect import and a type import are attributed to their actual files. Ignore comments and unrelated string literals.
- [ ] Generate checked-in baseline against the clean tree for this task. Run the checker directly and integrate it in the release command without executing the release gate. Check a deliberate back-edge in a local clone.
- [ ] Publish affected-gate evidence with change commit and exact commands. Do not merge the earlier unconsumed orchestration port draft.
