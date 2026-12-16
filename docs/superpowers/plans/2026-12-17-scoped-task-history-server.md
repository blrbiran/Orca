# Scoped Task History Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify the separate authenticated, project-scoped Tasks history read before changing default browser behavior.

**Architecture:** Read bounded raw keys under one snapshot, establish live terminal category and repository before deriving selected cards, and share selection between keyset and exact-ID modes. Use the existing canonical plan and group fact readers without constructing a full group summary or changing legacy routes.

**Tech Stack:** TypeScript, SQLite, Express, Zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-scoped-task-history-design.md`; server slice in independent review disposition.

## Global Constraints

No browser/default/pin changes, persistence or indexes, external data, duplicate canonical ownership rule, or full/release gate. Preserve old `/group-history` cursor meanings and legacy consumers. Only authenticated existing read permission. A row from another project gives no downstream card read or scoped diagnostic. JS last-wins semantics bind ownership. Node 22.23.4 and pinned S14 for affected checks.

## Review Focus

- Canonical plan contradiction versus a downstream unavailable fact: do not guess ownership.
- Previously cached terminal key in the wrong repo and duplicate JSON keys: scoped results use live facts.
- Zero-match page with nonnull cursor still progresses and stops at a bounded inspected count.
- Generation transition, vanished anchor, old/cross-scope token, absent sentinel, duplicate IDs, and exact lookup parity produce explicit outcomes.
- Read prerequisites and card requirements only; unrelated corrupt evidence stays on the full detail and can still be diagnosed there.

### Task 1: Add and qualify the server read

**Files:** `src/panel/controlApi.ts`, `src/panel/controlHistory.ts` and closely related new read module if necessary, `src/panel/controlViews.ts` for small reusable card helpers, `tests/panel/taskHistoryRead.test.ts` and required scoped fixture. No frontend changes.

- [ ] Add isolated real route tests `scopes terminal cards before expensive reads`, `keeps scoped diagnostics and handles duplicate owner facts`, and `continues bounded pages and converges with exact scoped reads`. Include project & kind mix, a poisoned foreign proposal and a selected proposal that only full summary would need, selected canonical corruption, a last-wins JSON key, an empty prefix of 128 nonmatches, and exact-ID mode. Compare legacy route before and after. Assert non-auth requests and invalid queries/cursors are refused; boundary generation/anchor mismatch resets, not returns partial success. Use read counters for zero proposal hydration and no downstream reads of excluded groups. Run `npm test -- tests/panel/taskHistoryRead.test.ts --maxWorkers=1` before implementation; the valid read must fail with missing endpoint (not a setup failure).
- [ ] Implement versioned task-history response, parsed canonical query, scoped cursor, one observed generation within the read-only snapshot, live classification and selected card calculation as spec §§Read contract and Ownership. Share bounds and raw anchors with legacy where safe without changing old behavior. Use narrow card facts from owning readers; don't pass full `GroupSummary` through projection. If any required behavior cannot be qualified, leave the work in candidate and record the reason, do not land a partial public route as complete.
- [ ] Run `npm test -- tests/panel/taskHistoryRead.test.ts tests/panel/groupHistoryRead.test.ts --maxWorkers=2` and pin clone mutations for late exclusion, duplicate handling and wrong token scope. Record CPU/SQL read evidence separately from browser latency. Controller independently reviews, freezes, and runs affected gate and actual post-merge gate. Client/auth ownership remains a separate unactivated step, never claim default Web fixed from this test.
