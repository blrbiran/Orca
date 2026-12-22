# Retired Estimate Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep provably retired estimates out of startup recovery and name real unresolved obligations.

**Architecture:** Reuse run identity and existing queue kinds. Startup dispatch state is process-owned, derived from the existing durable evidence, and read without running or retrying anything.

**Tech Stack:** TypeScript, Node SQLite, Zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-recovery-obligations-and-judge-outcomes-design.md` A and review disposition.

## Global constraints

Keep history, budgets, active legacy checks, publications, ownership and old release data shapes. No schema migration, new durable queue, ccloop pin or production run. Use fixed ccloop build in the affected gate; complement named deferrals. Mutate only in a local clone.

## Review focus

Proof requires aligned identity, a retired estimate's same zero-handoff shape as the read side, a terminal inactive row and no unresolved usage. Active/mismatched rows must not be rescued with a work claim. Legacy acceptance recovery and unrelated outbox work remain live. A group publication failure can block without a run ID. A diagnostic is not retry authority.

### Task 1: Identity-bound retirement

- [ ] Extend `tests/control/schema29.test.ts` on the existing migrated estimate case: `recoverControl` leaves `blockedRunIds` empty, gate open, history and known balances intact. In `tests/control/recovery.test.ts` use explicit old run identity plus `openTestStore` and `seedBudgetCase`; invalid or active estimate remains blocked, never accepted by peer. See the healthy case red on the base.
- [ ] In `src/control/singleCall.ts` add `retiredEstimateIdentity(value: unknown): boolean` for existing history self-proof. Use it from `src/panel/controlViews.ts` and `src/control/recovery.ts`. Resolve SQL identity and retirement before checking `work-claim`; maintain ordinary delegation and `repairAcceptedWork`. Reuse JSON parse for estimate and legacy branch, without reading all historical bodies into memory. Establish high-water and unresolved-usage checks with existing fields and covering index.
- [ ] Run `vitest run tests/control/recovery.test.ts tests/control/schema29.test.ts tests/control/checkpoints.test.ts tests/panel/estimateRunIdentity.test.ts` and witness failed mutations in a cloned tree.

### Task 2: Startup explanations

- [ ] Assert the real missing-start path and group publication failure expose fixed reasons in `readControlRecovery` without a pretend retry; a successful replay clears the reason. Keep known recovery and wake tests.
- [ ] In `store.ts`, `recovery.ts` and the existing attempted-evidence helper use one process-owned source for the boolean and scoped reason list. Before delivering wakes, recover projections of each existing publication kind and heal shutdown intents. Equip the strict optional read contract in `webProtocol.ts`, `controlViews.ts`, CLI and Web recovery to show reasons with exact available owner IDs and no retry grant. No cross-epoch Web negotiation or driver reacceptance redesign.
- [ ] Run adjacent CLI, Web and recovery tests, code review, affected gate, build, then freeze and fast-forward only if gates pass. Record any unsupported historic/corrupt auxiliary-reads and real runtime cases explicitly.
