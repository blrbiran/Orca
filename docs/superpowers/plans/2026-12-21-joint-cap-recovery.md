# Joint Cap Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

2026-12-21 · session `cccf6387` · base `053913eaf` · #718 D3 only.

**Goal:** A group-limit recovery command must fund every parked task in the same snapshot.

**Architecture:** Prepare ordered funding inputs once per read pass. The same admission pass evaluates the stored limits and the candidate group's full proposed limit under its original prefix of shared minimum commitments. Share the resulting recovery answer across the CLI and panel views.

**Tech Stack:** TypeScript, SQLite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-21-resumed-attempt-accounting-design.md` D3 and independent review disposition 3.

## Global Constraints

- Preserve claim order, existing authority, live waits, and forecast sizing when the proposal is fundable.
- Keep run evidence and #762 accounting outside this patch. Use a local store and synthetic execution port.

## Review Focus

- Two 1M continuations share 1.5M of spend headroom although the current group cap hides both.
- Individually fitting renewed non-token grants can exceed the group cap in aggregate.
- A historical or unproved exit needs a diagnostic and can still offer saved work when available.
- A stopped pause-line task can retry under its existing authority. The decision command applies only while paused.
- One read serving multiple parked tasks shares its funding evaluation.

### Task 1 — Prove the final raise with the claim allocator

- [x] Add direct-source regressions in `tests/control/groupCapReconcile.test.ts` and `tests/control/fundedAllowance.test.ts`. Expect the 1.5M case to return `spend-cap` with no group raise, and aggregate renewed dimensions to refuse the second claim until the real limit covers both.
- [x] Run the named Vitest files against `053913eaf` plus the new tests and observe the original false raise and false second allowance.
- [x] In `src/control/fundedAllowance.ts`, add `FundedDecisionOptions.groupLimitOverride` as `{ groupId: string; limit: BudgetAmount }`. Reuse the ordered inputs on a read pass and debit non-token availability for every newly funded renewal. In `src/control/usagePause.ts`, validate all parked work IDs under the proposed `capRaise` limit before emitting a command.
- [x] Re-run the regressions plus the existing #717 return and #718 forecast cases.

### Task 2 — Show the same exit everywhere

- [x] Exercise group show, brief, Overview, task retry, recovery retry, and recovery list on the mixed-cap fixture. Check a historical wait and stop after `decide-usage stop` in the existing control and panel tests.
- [x] Route these surfaces through the same wait state, description, and allowed exits. Share the result through the existing read scope. Show an outer scope/period and reset time when known, and offer a read-only spend view or eligible saved work when a raise cannot be promised.
- [x] Run targeted Vitest files and `npm run typecheck`. Run named mutation witnesses in a local clone when permitted, show the diff, and commit the named files for independent review.

### Independent review disposition

- A later group can change the residual tokens a target receives, not which target tasks are admitted. Save prior minimum commitments per applicable spend cap; dry rechecks only traverse the target group. Cross-check the target's funded IDs against the complete override allocation.
- A stopped multi-directory attempt cannot resume through A2 or use `accept-attempt`; keep it parked with a diagnostic. Check actual exhausted task dimensions so a spent session grant can receive the existing authorized top-up.
- Follow-up: a cap setting, shared usage, or a calendar rollover can change a parked group's direct-read decision without changing that group's projection revision. The open-board cursor can retain its former suggestion until a refresh or group change. This branch does not add cross-group invalidation.
