# Reusable Budget Capacity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop recomputing claim funding for each preview row and independently qualify a no-new-authorization continuation.

**Architecture:** One joint solver returns ordered funded demands and task-local refusals to existing claim and preview callers. Investigate the separately reviewed automatic action with a real old-code witness before admitting any new durable transition.

**Tech Stack:** Node 22.23.4, TypeScript, SQLite, Vitest, exact S14 ccloop.

**Spec:** `docs/superpowers/specs/2026-12-17-reusable-budget-capacity-design.md`, including independent review disposition. Session `2ccd35ef`, base `9e5db7fb`.

## Global constraints

No new default allocation, caps, memory or wire changes. No provider calls, live panel mutation, extra tables or polling. For all candidates use the existing isolated test fixture, `npm test` affected, and local clone mutation proof. Do not implement auto-resume on arithmetic alone.

## Review focus

- A later dependency has the highest estimate: do not warn about its non-existent current share.
- Explicit claims and wildcard claims have different refusal selection: preserve established order.
- A group where every row has a named exclusion should not start the global solver just to produce the list.
- A sibling's reservation must be released by an actual settle path, not a hand-edited row.
- Zero capacity or a stale checkpoint never licenses new work.

### Task 1: One preview solve, accurate warning

**Files:** `src/control/fundedAllowance.ts`, `src/panel/controlApi.ts`, `tests/control/fundedAllowance.test.ts`, `tests/control/limitBelowAllocations.test.ts`.

- [ ] Add `evaluates the shared funding population once per preview`: 4 and 16 ready rows with a shared cap and another funded group, with allowance sums/counts, zero DB writes, and one actual groups enumeration, using `installControlReadCounters`. A second fixture with every task named done has zero global enumerations. Print observed SQL and decode counts outside assertions for A/B evidence. Existing legacy tests retain exact result assertions. Run `npm test -- tests/control/fundedAllowance.test.ts --maxWorkers=2 --reporter=dot`; old code must fail because 4/16 scans are not one.
- [ ] In `limitBelowAllocations.test.ts` add `does not compare a dependent's expectation with the currently funded lane`: real editable group a→b, a estimates 1M, b 100M, 20M finite, assert rows identify b waiting, `largestExpected.taskId === 'b'` and no `lane-below-expected`. Keep existing above/below warning test using actual task share. Run the file; old code must warn.
- [ ] In `fundedAllowance.ts` extract `jointFunding(store, groupId, at, options)` returning scoped ordered funded demands, ordered task-local refusals and a dispatch-blocked flag. Keep whole allocation order and mutation arithmetic in this solver. `decideFundedAllowance` takes first chosen or last matching refusal; `fundingPreview` lazily indexes scoped results once and keeps its current display precedence. In `limitCheck`, pick the largest expected funded task whose own offer is insufficient, keep historical maximum as informational. In `controlApi.ts` use synchronous `readOnlySnapshot` for both and optional retry. No changed wire keys.
- [ ] Run the five baseline files plus dependent `dependencyReady` and `reconcileFunding`. Measure same counters on old and new including partial group/cross-group effects. Clone mutate per-task re-solve and unrelated warning, see both red and verify no diff bytes after restoration. Independently review candidate and run actual affected gate.

### Task 2: Prove the old stop can remain parked after a normal release

**Files:** `tests/control/ceilingContinuationSettle.test.ts` or private qualification variant; do not ship an intentional red in the suite.

- [ ] Add a real `driverHarness` pair: A exhausts at its actual group ceiling with partial `verify` continuation, B stays `stoppable`; set one 8M group limit before claims. Observe A blocked while B's reserved capacity is held; switch B to `succeed` with 1M spent and drive normal settle. On old code after reevaluation, assert no successor despite capacity and valid artifact, record the red for desired actual claim. No synthetic ledger or run edit.
- [ ] Only after this red, implement or hold according to the independently reviewed A guards. Do not combine the authority change with the projection gate. Verify one successor and unchanged ceiling/attempt accounting across a driver restart, no additional claim while rival owns the capacity, no automatic release when actual floor is missing, exactly one of two waiters fits, no stale probe, stop or corruption bypass. If these cannot be qualified, preserve the read-only witness and document the concrete next boundary.
