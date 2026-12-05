# Driver Visit Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for inline execution. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Freeze the production driver's mixed run order before #649 changes its query or writer entry points.

**Architecture:** Prepare accepted work with the existing driver harness. Write valid pending handoff records with the existing producer and observe one production round at the peer boundary. Keep the peer unready so a duplicate visit remains observable.

**Tech Stack:** TypeScript, Vitest, SQLite, real Git with the synthetic ccloop port.

**Spec:** `docs/superpowers/specs/2026-12-05-architecture-consolidation-next-design.md` and `docs/superpowers/specs/2026-12-05-four-repository-production-architecture-design.md` §4; #649, Orca session `18e627`, 2026-12-05.

## Global Constraints

No production code, schedule order, provider call, run authority, or recovery behavior change. Use the same actual driver round that the panel schedules; do not call `visitOrder` from the assertion.

## Review Focus

The H-only row must interleave with ordinary rows, overlapping membership must be visible twice if dedupe is removed, and the peer response must not retire either H request early. Asynchronous E completion, publication retry and pump shutdown are separate properties.

### Task 1: Observe one real mixed round

**Files:** Create `tests/control/driverVisitOrder.test.ts`. Consume `driverHarness`, `blockRun` and `freezeRun`; produce no public interfaces.

- [ ] Claim three real work runs and move them to accepted with a silent fake peer. Interpret their persisted IDs in ascending order as `first`, `middle`, `last`, block the middle at C, and persist pending request/outbox pairs for the middle and last. Capture only the next `driver.round()` through `wrapPort` and require `[[first,"collect"],[middle,"handoff"],[last,"handoff"]]`. Assert their request states remain pending and accepted/blocked run states remain distinct after the round.
- [ ] Use a local-clone failure for removing the H union, yielding bucket order instead of global sort, and retaining duplicate IDs. Keep the exact known behavior on the original patch. Run the relevant preexisting round/H/settle-lane suites plus affected gate, documenting skips and any real comparison differences.
