# Budget Cap Fact Reuse Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read each shared spend-cap fact once per funding decision without changing what the decision offers or refuses.

**Architecture:** Factor existing `capStatuses` into a calculation-local reader indexed by scope, memoizing raw status by cap row and commitments by scope. `jointFunding` creates a fresh lazy reader for each synchronous invocation, including two invocations within the same transaction. The one-call public `capStatuses` continues to use the same lookup with its original optional exclusion, sorted by signed headroom and scope/period.

**Tech Stack:** TypeScript, Node 22.23.4, node:sqlite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-unified-budget-admission-design.md`, independently reviewed correction, final paragraph. This plan delivers only the scope-fact reuse slice.

## Global Constraints

No schema, protocol, ccloop pin, ledger, effect writer, grouping or spend-window change. Same ordered raw cap statuses, no cache crossing a write, an `await`, or a new decision; excluded-group calls remain independent. Existing criteria stay as written. Session `ac5a8726`, base `a87b4937`; evidence in isolated worktree, no true provider.

## Review Focus

- A global total and weekly limit compete with per-repo limits; identical `repo` strings may share status, different repo scopes never share it.
- A write changes an actual commitment between invocations within one transaction; the second invocation must see it.
- Existing signed headroom, exclusion, week rollover and corrupt commitments still fail or choose the same result. No applicable cap invokes no ledger sum or commitment read.

### Task 1: Share synchronous cap facts

**Product:** `src/control/spendCaps.ts` owns `capStatusReader(store: ControlStore, at: number, excludeGroupId: string | null = null): (repoId: string | null) => CapStatus[]`. `src/control/fundedAllowance.ts` creates it inside `jointFunding` after the dispatch blocker and only opens the cap/calendar facts on the first applicable group, using the current `at`. No callers retain it.

- [ ] In `tests/control/fundedAllowance.test.ts` add four groups in `r/r/s/s`, each with handoff 10; use global total 400, global weekly 1000, and repository total caps 100 and 200 for `r` and `s`. Assert work offers 40/40/90/90, one `spend_caps` query, four executed usage sums (two global periods + two repo totals), three commitment reads, and no writes within the measured evaluation. Print raw counts for baseline and candidate. Use `installControlReadCounters` and narrow SQL shape by owning tables, not by padding or state read.
- [ ] Add an actual commitment case to the funding tests: in one transaction evaluate the two rival tasks with global cap 100 and handoff 10; keep the same `at`, install the first run using the existing in-transaction claim entry or a realistic active commitment fixture, and assert that funding the second does not observe a stale 90; existing `spendCaps` tests cover exact excluded and signed statuses. A fresh call in the next week with booked old-period usage continues to use the new window (existing test).
- [ ] Run `npm test -- tests/control/fundedAllowance.test.ts tests/control/spendCaps.test.ts --maxWorkers=2 --reporter=dot`; old production fails the repeated-read test, other fairness assertions hold.
- [ ] Implement the local reader using a map of scope -> raw cap entries, a map of cap entry -> raw status, and `committedTokens` once per visited scope. Do not prevalidate unrelated repository caps/commitments or sort using mutable funding binder headroom. Retain fresh result arrays for consumers. Reuse `capStatuses` via one local reader invocation.
- [ ] Re-run the focused command. In an isolated local clone mutate the joint solver back to fresh public `capStatuses` calls; observe just the repeated-read criterion fail and verify both diffs return to zero. Exercise exclusion, tied raw headroom, missing/unknown current commitment. Run typecheck/import gates and affected tests based on the actual base, then independently review and qualify the actual merged tree. If exact S14 preconditions cannot be satisfied, report actual blocked gate rather than treating focused results as a merge gate. Keep this independent from #719 and from any new wake writer.
