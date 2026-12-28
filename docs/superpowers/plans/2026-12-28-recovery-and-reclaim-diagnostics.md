# Evidence-backed recovery and reclaim diagnostics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give executable single-call recovery guidance and distinguish an orphan clock from a reclaim prediction.

**Architecture:** A single-call quote computes the amount and choice without I/O; transactional admission remains authoritative. The cheap doctor reads the shared row outlook without export work; explicit preview owns its richer offline observations.

**Tech Stack:** TypeScript, SQLite, Vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-28-recovery-and-reclaim-diagnostics-design.md` (including independent review disposition).

## Global Constraints

No changed spending authority, retry policy, reclaim authority, cap or schema migration. New detail field is optional, not added to strict group lists. Tests isolated, no provider, full ccloop pin build for the affected gate, no `test:full`. Capture output and real exit, then read. Run the affected gate on the final integrated clone and separately run any deferred files. Independently review before local merge. Mark any unproved runtime claim as such.

## Review Focus

Boundary equality at 250,000; a valid observed total with a zero incremental charge; old detail without a quote; a run/quote changing during confirmation; doctor and GC viewing the same state directory with a space while the detailed preview has an over-limit group.

### Task 1: Single-call settlement quote

**Files:** `src/control/singleCall.ts`, `singleCallSettlement.ts`, `approximateUsage.ts`, `src/panel/controlViews.ts`, `src/control/webProtocol.ts`, `src/commands/domains/settings.ts`, `web/src/{ChargeRetry,RequirementsPanel}.tsx`, locale strings. Tests: `tests/control/{singleCallDeadEnds,observedFloorSettlement}.test.ts`, `tests/commands/refusalNext.test.ts`, `web/tests/observedFloorSettlement.test.tsx`.

- [ ] RED: require a blocked large review's listed/archival next to end `--as-person`, its refusal to give the same next in CLI text/JSON, and the agent refusal to leave the run/ledger unchanged. For the fixture with a floor, expect `--acknowledge charge-observed-floor` including when stopped. A small grant has no `--as-person`. Quote a real 1,234-token floor as 734 additional when 500 is already booked; verify the Web confirmation renders the increment and old payload without a quote does not represent the total as the increment. Exercise unavailable floor and zero increment separately.
- [ ] Confirm RED using focused Vitest files (including the Web config). Each case must fail at the incorrect value/choice.
- [ ] Implement `singleCallSettlementQuote(run)` in `singleCall.ts`; return null for a non-settlement and explicit availability of grant/floor for an unknown call, with quote-only amounts and class. Keep error semantics for flow, no floor and unlimited remainder. Reuse a pure `incrementalFloorCharge(total, booked)` in quote and `bookCallFloor`. `runRetryCommand` and `singleCallSettlementNote` use the same preference. Reuse command formatting for `settings.ts` refusals; transaction re-evaluates the quote and retains all existing dynamic guards. Project the quote only on requirement detail, using a single keyed read when one blocked call actually needs it. Web renders explicit options and keys confirmation to run/quote; legacy floor retains total as information, no invented increment.
- [ ] GREEN: run the same focused files, add branch-defeating mutations in a local clone (remove amount deduction, remove owner flag, allow unavailable floor), and record results.

### Task 2: Reclaim diagnosis at two depths

**Files:** `src/commands/{doctor,local/gc}.ts`, `src/control/{orphanReclaim,orphanGc}.ts`; tests `tests/{commands/doctorStorage,control/orphanAuto}.test.ts`.

- [ ] RED: keep the existing doctor date and explicit hold controls but require conditional wording plus the scoped detailed preview in a path containing spaces. For the existing 20,001-row fixture, assert text explains the reported automatic hold from its own JSON/preview, not `doctor`; manual candidates unchanged. If the full artifact scan says incomplete, do not label an observed affected group as currently known eligible.
- [ ] Run focused tests and observe the old behavior fail.
- [ ] Set `details: false` in the row-only `orphanOutlook`; pass a shell-quoted scope to the detailed preview, mark offline knowledge and do not give purported full or permanent outcomes. Carry already-observed incomplete scan facts and propagated static holds into automatic output without adding scan passes. Keep manual apply binding untouched.
- [ ] GREEN: same focused files, then demonstrate reporting mutations in a local clone. Verify separate foreign-key diagnosis.

### Integration

- [ ] Capture scoped test and real affected-gate outputs, independent changes review, then commit after showing diff and fast-forward into local main. Re-run affected gate at the integrated commit from its local clone against the pre-change base, checking last-run receipt and deferred test names. Update rolling handoffs only with proven state.
