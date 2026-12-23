# Budget Wait Freshness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Explain and correctly refresh real funding waits on eligible continuations.

**Architecture:** Treat a wait as a read projection of the scheduler’s normal or parked allocation, not a new work state. Share one calculation in each mode and add an independently replaceable slice only after direct consumers agree.

**Tech Stack:** TypeScript, SQLite, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-budget-wait-freshness-design.md`.

## Global Constraints

Session `1222-feedback`, base `fbd66039e`. No claim/command authority, group accounting/usage receipt, ccloop pin, forecast policy or persistent balance semantics changes. Never propose a sufficient `set-limit` without a complete trial. Include group-only, outer-only and both binders. Protected archived/read-only hot paths must not scale in unrelated history. Private fixtures, no real provider.

## Review Focus

Tight sessions without exhaustion of the task's own grant; parked competitors must not consume normal claim room; dependency or unknown usage alone is not an actionable funding refusal; the restart/outer-period UI update must not invent a group action or erase unrelated failures.

### Task 1: Direct funding conclusions

**Files:** `src/control/fundedAllowance.ts`, `src/control/usagePause.ts` or a small leaf beside it, `src/panel/controlViews.ts`, `src/panel/controlOverview.ts`, `src/control/webProtocol.ts`, CLI rendering in `src/commands/domains/verbs.ts` / `reads.ts` only if needed; focused `tests/control/ceilingContinuationSettle.test.ts`, `tests/control/groupCapReconcile.test.ts`, `tests/panel/readBudgets.test.ts`.

- [ ] In the real isolated ceiling harness approve continue so work is ready, task still has a session, and the group cannot renew the required non-token commitments. Observe named group dimensions in direct work budget, card, Overview, and recovery (historical cause remains `pause-line`). Prove the funded control case does not create an attention row. Write tests first and capture expected failures.
- [ ] Extend the read-scope projection interface from `budgetWaitOf` to carry a normal `ready` allowance refusal and distinguish optional actionable `next` from merely blocked. Reuse existing authorization strings and display only a valid whole-limit trial (or honest read-only guidance). Keep actual authoritative `ceilingStopWait`/retry path unchanged. The parked case continues to use its separate joint trial. Ensure an ordinary no-predecessor request does not call joint funding.
- [ ] Observe tests green, including an allocator-derived dimensions test, mixed-cap result, skip and existing tick flow. Use no new schema or mutation. Run the affected gate after code review.

### Task 2: Delta freshness for budget-sensitive live owners

**Files:** implementation from Task 1, `src/panel/controlApi.ts`, `src/panel/controlViews.ts`, `src/panel/controlOverview.ts`, `src/control/openCursor.ts` if needed, `web/src/controlApi.ts`, `web/src/controlState.ts` or the owning reducer, `web/src/App.tsx`, real route/read budgets and App delta tests.

- [ ] Write tests: ordinary delta empty, A untouched but B changes a shared spend cap/hold and A's suggested action disappears; across cap window boundary without A changing the suggestion is recomputed; older responses, removed owner and unrelated problems are preserved correctly. Include archive-growth and no-write counters.
- [ ] Use the shared direct projection to provide an independently replaceable budget-only slice keyed by the actual live snapshot and window, not by A's group sequence. Keep ordinary cards/Overview incremental, don't rewrite other groups or full reload as the normal refresh. Cache only read results that correspond to the current transaction snapshot. Do not introduce an all-time spend aggregation or second allocator.
- [ ] Run targeted Web/server tests and the affected gate; report any remaining cross-process/period/real fan-out prerequisites separately. Verify branch mutations in a local clone and report candidate/merge status distinctly.
