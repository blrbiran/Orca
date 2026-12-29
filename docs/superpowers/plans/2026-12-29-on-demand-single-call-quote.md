# On-demand Single-call Quote Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quote a single Web recovery intent on demand, without caching executable quotes in detail views or losing the command or navigation that initiated it.

**Architecture:** The Web detail exposes a service-classified hint. A keyed read gives the confirm component the real options and revision. A narrow posting lifecycle on the existing command ledger preserves one intent; navigation is independent of quote reads and cache publication.

**Tech Stack:** TypeScript, React, Express, node:sqlite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-on-demand-single-call-quote-design.md`

## Global Constraints

Reuse the already witnessed admission comparison. Preserve socket/CLI and Flow behavior; no list accounting queries, persistent quotes or new ledger. No automatic POST replay. Quote origin, run and identities stay local except the existing command fields.

## Review Focus

404 receipt before server commit is not a cancellation; receipt lookup cannot run during a local POST. An inactive confirm must not affect another run or identity. An Overview navigation survives competing ordinary detail GET, but a newer user choice wins. A corrupted required fact refuses; corrupted optional floor leaves grant. Concurrent commands with different IDs cannot book twice.

### Task 1: Narrow read and shared classification

**Files:** `src/control/singleCall.ts`, `src/control/stopIntent.ts`, `src/control/webProtocol.ts`, `src/panel/controlViews.ts`, `src/panel/controlApi.ts`; `tests/control/singleCallDeadEnds.test.ts`, `tests/panel/readBudgets.test.ts`, mounted Web authentication fixture.

**Interfaces:** `singleCallRecoveryHint(run): SingleCallRecoveryHint | null`: retry, accounting or unavailable, scoped to a run, with no witness. `readSingleCallRecovery(store, groupId, runId): SingleCallRecoveryQuoteV1` returns `{ groupId, runId, commandRevision, decision }` for the scoped Web GET `/api/control/groups/:id/runs/:runId/recovery-quote`.

- [ ] Pin routing, shape, identity, authorization, query scoping, JSON corruption and same-amount stale witness in focused tests. Observe red on WIP that serves only passive quotes. Check closed, effective stop, pending usage and exact replay; old interfaces remain supported as before.
- [ ] Extract one hint classifier from existing block facts. Split Web hint/quote projection. Reuse the indexed pending and row identity check in the narrow query. Add a Web-only no-store route with the same auth as details. Keep the existing write guard and refuse ambiguous accounting hints before plain retry can write.
- [ ] Run affected control and panel focused tests with pinned ccloop and redirected state. Check no witness in either detail or list, no keyed read for another run, and direct account/role boundaries.

### Task 2: Load quote at confirmation and finish the originating commands

**Files:** `web/src/{App,ChargeRetry,ControlGroupView,ControlPanel,RequirementsPanel}.tsx`, `web/src/{controlApi,controlState,controlTypes}.ts`, locales and refusal mappings; `web/tests/{overviewApp,requirementsApp,requirementsChargeRetry,remediesInRows}.test.tsx`.

**Interfaces:** `fetchSingleCallRecovery(groupId, runId, signal, isCurrent)` provides the Task 1 quote. `ChargeRetry` receives the presentation hint (or keyed group/run) and a submit callback taking the quoted revision, acknowledgement and witness. `UncertainCommand` holds the existing scoped id plus the quoted command's expected revision, payload and originating detail; no widened command envelope.

- [ ] Add red tests for one click navigating despite a newer background detail, polling during pending POST, early 404 after reload and explicit exact replay, unreadable success response, and A result after opening B. Cover both Web entries and no quote GET before click. Remove tests that expected a swallowed click or cached executable quote.
- [ ] Let `ChargeRetry` own confirmation/read lifetime; normal caches never hold actionable amounts. Keep the command's posting/uncertain state independent of navigation; persist exact intent on submit and hold locks until a real reply, checking existing id on retry. For a stale refusal, present a new quote before enabling confirm again. Scope receipt feedback/refresh to origin. Undo quote-only detail-token coupling and preserve identity/current-target admission and monotonic caching for Overview clicks.
- [ ] Verify focused React, wire and control tests; observe the compare and race regressions red when disabled in a separate clone. Run exact-pin affected gate (`npm test -- --base 83adede6f`) and every printed deferral before integration. Review the whole candidate independently, including the WIP's guards, then verify a clean integrated tree.
