# Compact Work Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut panel/work status reads to one short socket response while retaining CLI output and legacy diagnosis.

**Architecture:** The shared complete-summary read and recovery validation feed one synchronous read-only snapshot. A pure work-facts fold is shared by the legacy CLI branch and the new server route, with one presentation path. Doctor keeps legacy requests for this slice.

**Tech Stack:** TypeScript, Express, Node Unix sockets and SQLite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-compact-control-reads-design.md`, first slice only. Orca session `8f752ce6`, 2026-12-04.

## Global Constraints

No CLI output, exit status, V1 response shape, DB, Web, auth or doctor behavior changes. Old-server fallback only matching status 404 and `error.code="route-not-found"`. No speed claim without equal real-process measurement; computation is still V1 in this slice. No live state or real providers.

## Review Focus

- `needsYou:false` suppresses fallback and missing `needsYou` uses a non-null group problem.
- Valid closed/archived groups contribute to the panel denominator; their blockers do not count. Unknown ownership/scope is not silently omitted.
- Validation errors elsewhere in `/recovery` retain the legacy non-200 response behavior without changing the panel line.
- Forged success, denied response, timeout, wrong/missing 404 code do not invoke V1 fallback.
- Legacy list including all-field JSON and doctor use exactly their old paths.

### Task 1: Compact status wire and consumer

**Files:** `src/panel/controlApi.ts`, `src/commands/status.ts`, one new dependency-leaf `src/control/workHealth.ts`, `tests/commands/status.test.ts` (use existing fixture conventions) or a new `tests/panel/controlWorkHealth.test.ts` for real route+CLI criteria.

**Interface:** GET `/api/control/work-health`; success is strict JSON `{schema:"orca-control-work-health-v1",totalGroups,openGroups,blocked,stopped,refused,blockers,needsYou,dispatchBlocked,confirming:[{groupId,reason}]}` with nonnegative safe integers and ordered wait reasons. Return prior summary's error status if it fails. If the recovery reader fails in the way legacy route produces a JSON non-200, keep summary facts with blocker count zero. Existing authority for the recovery shape remains `readControlRecovery`.

- [ ] Use a real isolated socket and ordinary CLI status with deterministic temporary inputs, measure requests and compare legacy success, compact success and exact old-route fallback. Add distinct cases for invalid/denied new response, ownerless blocker legacy recovery refusal, open plus archive/closed counts, and confirm diagnostics. Compare complete panel/work text and JSON lines, error levels and exit semantics. Verify named tests fail before implementation (route 404 or unexpected summary calls).
- [ ] Extract the existing route's validated summary+overview decoration as a local reader inside shared registration, unaltered for V1. Register work-health with `readOnlySnapshot`; call the same summary computation and recovery reader; map the result to the small DTO using the shared pure fold. No raw counts of unvalidated rows.
- [ ] In `runStatus` only, turn on one cached compact request per `CheckContext` for the real built-in checks. Use the existing error handling and same formatting of `WorkHealthFacts`. Route-not-found sets legacy mode; doctor and explicit legacy/test paths remain untouched. On compact server failure reflect the existing unknown semantics, without using it to infer zero health. Do not modify group list.
- [ ] Run named status and socket tests, test a targeted scope/recovery/fallback mutation in a `git clone --local`, and verify `npm test -- --base <slice parent>`, build and dependency gate. Compare exact output before any measured claims. Independent code review before returning the candidate.
