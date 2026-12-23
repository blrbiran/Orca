# Live Budget Projection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A changed shared funding snapshot refreshes the same budget advice everywhere without turning unchanged polls into a history scan.

**Architecture:** First unify and bound the SQL sources for cap evaluation. Then add one read-only opt-in live slice to the existing open-groups poll, with server-side composition and client freshness guards. Keep durable group, scheduling and accounting authority unchanged.

**Tech Stack:** TypeScript, SQLite, Express, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-live-budget-projection-design.md` (independent review disposition included).

## Global Constraints

2026-12-22, feedback continuation. No claim/command/usage-accounting changes, no ccloop pin or wire, no private provider. Normal and parked allocations remain distinct with genuine competitors. Preserve unrelated problems and historical stop/accept. No periodic full-list reads or journal fan-out. Preserve all current ownership/scope/epoch boundaries. Additive indexes via existing `readPathIndexes` only if old reader/schema remains compatible. Mutate only committed clones; never stage dependency symlinks or local test evidence.

## Review Focus

Inactive funded unknowns still reserve; malformed run cannot open a cap; scope-specific values cannot hide a shared competitor; no full result for a budget-only update; removal/race preserve other ordinary failures; old renderer/no login do not imply product qualification.

### Task 1: One indexed commitment read

**Files:** `src/control/spendCaps.ts`, `src/control/migrations.ts`, new SQL-only leaf only if needed to avoid import cycle, `tests/control/spendCaps.test.ts`, nearby tests and `tests/panel/readBudgets.test.ts` for measurements. Keep `committedTokens(...)`, `assertNoActiveUnbounded(...)` and `capStatusReader(...)` public signatures unchanged.

- [ ] Add test against opened schema for active known, inactive funded unknown, inactive unfunded unknown, settled, malformed funded inactive and malformed active. Check underlying exact included rows/refusal and no accidental duplicate when both active and funded. Compare more settled history to query plan/selection and cap status; exercise two repositories and shared `all`. Make the query-plan/counter branch red against old `SCAN r`, with the existing behavior as a positive oracle. Test per-repository parse/refusal behavior (a structurally bad non-applicable run balance must not taint the repo-only cap where unaffected; malformed stored JSON still refuses loudly).
- [ ] Select active rows with the existing partial index and inactive potentially unknown/bad rows with an additive guarded partial index and funded evidence predicate; the branches are disjoint. Share the selection with unbounded protection and use one lazy commitment read/aggregate per cap evaluation across scopes, maintaining exclusion and usable per-scope errors. Reuse SQL definition both in index and reader. No materialized usage/commitment table; do not change balance arithmetic. No required `INDEXED BY` on old store fallback.
- [ ] Green `tests/control/spendCaps.test.ts`, `spendGate`, cap-reconcile and token-restart tests plus typecheck. Measure/appraise query plan and write costs separately; isolate and document branch-removing mutations in clone. Commit `perf(control): bound and share spend commitment reads (#718)` after product diff review.

### Task 2: Publish one live budget slice and apply it at every display

**Files:** `src/panel/controlApi.ts`, `src/panel/controlViews.ts`, `src/panel/controlOverview.ts`, `src/control/usagePause.ts`, a narrowly scoped read-only projection cache module, `src/control/webProtocol.ts`, `web/src/controlApi.ts`, `web/src/controlState.ts`, `web/src/App.tsx`, relevant Web tests, `tests/panel/readBudgets.test.ts` and route fixture.

**Interface:** Opt-in existing open-groups poll, key `budgetSince` (opaque observation token; empty opt-in requests first replacement, follow existing decimal/cursor limits). Optional `budget` response absent for legacy; carry `version` and one of replacement (including empty list), unchanged only for caller token, unavailable. Carry group/work/predecessor ownership, group-projection version and server-composed dynamic replacements with a clear ordinary fallback. Existing ordinary summary cursor is separate. Internal cache is bounded and only uses proven committed read snapshots. The exact schema and route parser sit together with their tests; naming may be aligned to existing code once but don't proliferate variants.

- [ ] RED with real HTTP: B changes shared cap/hold while A is untouched, next A card quits advising stale set-limit. Clock crosses authoritative week or month with no write, no state write from the poll. Check timeout/corrupt sibling, foreign-connection interleavings and same-connection rolled-back write reuse without publishing unsafe proof. Scope live discovery via existing membership and don't feed it into allocator candidate ordering. Exercise simultaneous group and cap binders and exact `dryGroupLimit` proof.
- [ ] RED Web: a budget-only result replaces only the relevant view once; no full read; loss of A budget reveals B ordinary failure and same-task fallback; selected detail can't override newer budget advice and vice versa; genuine fresh empty differs from old response/unavailable, removed owner cannot resurrect; independent and ownerless problems remain. Existing old-compatible read retains prior shape.
- [ ] Implement one server-owned budget slice, distinct from normal state. Reuse membership and budget collectors; add ordinary fallback per owning surface at the collector. Wire client to one owner-checked result on open/card, the selected detail and Overview. Retain direct CLI/recovery and clock correctness. Cache the minimum state for a committed observation; add the read-only snapshot wrapper to participating routes. Cache only an exact committed view and reload proof conservatively on unknown. Do not introduce a timer or global writes. Avoid repeated solver work in the full Web polling cycle by sharing this same verified observation where applicable.
- [ ] Focused production HTTP + Web + continuation tests, mutation evidence and `npm test -- --base <actual earlier base>` with exact pin. Separate deferred and full/release prerequisites. Commit `fix(panel): refresh shared continuation budget advice (#718 #762)`. Real person login and matching artifact smoke remains separate.
