# Shared confirmation observation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate a second automatic-confirmation evaluation when overview and a V1 summary have already observed the same draft in the same request.

**Architecture:** Overview stages each successful group's typed observation with its private collected steps. After whole-overview validation, decorated summary callers reuse it only for equal defaults and retain the existing independent fallback. No new wire field, cache across requests, writes or mutation permission.

**Tech Stack:** TypeScript, SQLite store, Vitest, Node 22.23.4, exact S14.

**Spec:** `docs/superpowers/specs/2026-12-13-current-work-health-design.md` §1 and independent-review disposition. This plan implements §1 only; the separately qualified V2 switch is not part of the patch.

## Global Constraints

Continuation of `83a5877c`, 2026-12-14, base `docs(handoff): record qualified Orca read candidates and isolation boundary`. Preserve existing V1 routes, response and refusal ordering. `undefined` defaults means no service, `null` means a real read with no defaults. Never publish an observation from a partially failed group. The command-time rule remains authoritative. No live panel, repin, new table, or persisted state.

## Review Focus

Successful null verdicts should be reused too; a changing getter should still give each V1 projection the defaults it previously received; a failed overview group still gets its own summary confirmation review; a late failed evaluation gives no partial steps or confirmation; full-schema refusal and old compact/legacy CLI parity remain independently witnessed.

---

### Task 1: Share the observed confirmation verdict

**Files:** `src/panel/controlOverview.ts`, `src/panel/controlApi.ts`, `src/control/autoConfirm.ts`, `tests/panel/controlWorkHealth.test.ts`.

**Interfaces:** `readControlOverview(..., membership?: MembershipRead, confirmations?: Map<string, PersonConfirmCode | null>)` stages/exports observations without changing `OverviewV1`; `withAwaitingConfirm(store, defaults, groups, confirmations?: ReadonlyMap<string, PersonConfirmCode | null>)` falls back when a key is absent. In `controlApi.ts`, one decorated read helper used by `/summary`, `/groups`, `/group-list`, `/open-groups`, `/work-health` preserves both defaults observation points and passes observations only if values agree.

- [ ] Add a real socket witness with an eligible, person-created unlimited draft, a terminal sibling and both `null` and ordinary estimator defaults. Count the actual `SELECT 1 FROM estimates WHERE group_id=? AND state IN ('running','start-unknown') LIMIT 1` condition on the selected group. Assert literal `1` evaluation on `/summary`, `/groups`, `/group-list`, `/open-groups`, and `/work-health` and the corresponding `awaitingConfirm`/`needsYou` or no field. With differing defaults, assert `needsYou:true` can coexist with omitted `awaitingConfirm`, and exactly two evaluations. Existing refused-overview/draft fallback remains. Add a fixture failure in a wake read reached only after the confirmation predicate executed, and assert no `needsYou` for that group, `awaitingConfirm` still present and a second independent evaluation.
- [ ] Run `vitest run tests/panel/controlWorkHealth.test.ts -t 'confirmation observation' --maxWorkers=1` under Node 22.23.4/S14 and observe `2` instead of `1` on the old readers. Check the varied/failed arms actually exercise both observations, not a fixture failure.
- [ ] In `groupSteps` return the existing `confirmCode` at the end. Carry it through `collectGroupAttention`, stage map entries only for groups that completed, and publish only after `overviewSchema.parse`. Use read result keys (including a successful null) in `withAwaitingConfirm` before its old independent store read. Compare observed defaults in route wiring without adding a second evaluator. Leave independent `groupNeedsYou` and undecorated Overview behavior unchanged.
- [ ] Run the focussed file with its prior fallback and schema assertions, then `npm test -- --base <pre-slice commit> --maxWorkers=3 --force --cache=false --fsModuleCache=false` under Node 22.23.4 with exact S14 and private fixture state. Verify test counts and no unexpected skips; if a gate fails run only the recorded failures and label it a rerun. In disposable local clones, restoring repeated evaluation, treating null as missing and collapsing distinct defaults must fail their own assertions. Retain two zero-byte diff checks after each restoration.
- [ ] Obtain independent code review, present checked diff, commit `perf(panel): reuse the observed draft confirmation within each request (#668)`, fast-forward main after verifying ancestry and run the affected gate again against the actual merged tree (the previous main base, not HEAD). Leave V2 disabled pending its separate fixtures and full qualification.
