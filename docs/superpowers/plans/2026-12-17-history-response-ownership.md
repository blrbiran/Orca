# History Response Ownership Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Do not let an obsolete history page alter the active login or current history walk.

**Architecture:** Pass one current-walk predicate to the history HTTP transport. Check it after decoding and before auth notification, with the same ownership for errors and continuations. A layout lifetime invalidates exactly the App mount that requested history. Keep the old query and continuation policy.

**Tech Stack:** React, TypeScript, Vitest/JSDOM, the existing Panel fetch wrapper.

**Spec:** `docs/superpowers/specs/2026-12-17-scoped-task-history-design.md`, independent review disposition, last paragraph; independently reviewed as a separate preparation slice.

## Global Constraints

Do not introduce the new Tasks route into the browser or change the existing scope, closing behavior, cursor, shared login behavior for other routes, or poll cadence. No real service, deployment or repin.

## Review Focus

- A stale 401 after delayed body decode cannot end a new session.
- A current 401 still ends its current session.
- Retired success and network failure cannot append, start a new page, or dispatch a panel refusal.
- A transition to a different epoch retires a prior walk, never the replacement.
- Normal pagination, retry and open-poll behavior remain intact.

### Task 1: Guard legacy history responses before authentication effects

**Files:** `web/src/controlApi.ts`, `web/src/App.tsx`, `web/tests/openRead.test.tsx` (or `web/tests/authGate.test.tsx` for direct session evidence).

- [ ] Hold a history response body across unmount/remount, then release a `401` with `error.code:'login-required'`; assert no current login notification. Hold a positive page with a non-null cursor in a separate arm, assert no continuation after retirement. Confirm a live 401 still notifies. Run Web `openRead` and expected new failures before production edits.
- [ ] Require the freshness callback for `fetchGroupHistory`, preserving the cursor interface otherwise. Reuse the existing guarded GET boundary where it fits without adding a second refusal mapper, or extend the common GET with a scoped freshness check before `noteAnswer`. Obsolete outcomes must not reach current walk failure, result or continuation code. Retire the originating App walk on layout cleanup (and supersede by identity on a changed epoch), while retaining the legacy close-surface behavior within a live App. Check both post-decode outcomes and network rejection. Do not convert stale into a refusal.
- [ ] Run Web `openRead` and `authGate`, then the affected gate on a frozen snapshot. Observe named mutation failure for reporting before freshness and for late continuation in an independent clone. Independently review and keep server measurements distinct from this client behavior.
