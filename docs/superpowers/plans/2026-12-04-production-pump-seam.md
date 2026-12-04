# Production Orchestration Pump Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract the real panel pump as the first seam of #649 without changing its behavior.

**Architecture:** Panel assembly stays the composition root and owns startup, recovery, and shutdown. The extracted pump owns only one coalesced pass, calling existing driver and flow entry points. It is not a scheduling writer and does not acquire a new slot or write usage.

**Tech Stack:** TypeScript, Vitest, existing SQLite and execution interfaces.

**Spec:** `docs/superpowers/specs/2026-12-04-architecture-consolidation-design.md` §4; independent source review before this plan, Orca session `66b77ad6`, 2026-12-04.

## Global Constraints

Single writer. No changes to commands, durable state, accounting, admission lifetime or external protocols. Keep legacy recovery and plan preview. Direct-close semantics and actual dependency changes are outside this extraction. No live provider or production state for the pass tests.

## Review Focus

- Reentrant pump calls join the active promise, not an empty second pass.
- Failure in debug/check stages stops the remaining upper chain; wake delivery and publication still run. Scheduling, flow and auto-confirm retain their existing isolated failure boundaries.
- Failed wake delivery still permits publication; a failed publication is diagnosed and leaves subsequent passes available.
- An unconfigured driver skips the upper chain (including schedule fires) but retains the tail. Shutdown awaits the active pass.
- A flow work step uses the parent's slot. The driver books usage in the child; the flow returns unused pool once per draw.

### Task 1: Move the production pass, preserve its behavior

**Files:** `src/panel/controlAssembly.ts`, new `src/panel/orchestrationPump.ts`, `tests/panel/controlAssemblyDriver.test.ts` or a dedicated recording fixture using the assembled runtime. Repoint test imports of `autoConfirmStep`, `schedulesStep`, `flowScheduleStarter`, `groupScheduleStarter` if those helpers move; retain a single implementation.

- [ ] Add a recording fixture through `ControlRuntime.pump()` for `systemDebugPass`, `checksPass`, schedules, flow refresh and advance, auto-confirm, auto-start, integration conflict resolution, wake delivery, kick after a delivery, and `publishPending`, in that order. Before moving code, reverse schedule/flow in a local clone and see the assertion fail. Use controlled promises for join and shutdown, not sleeps.
- [ ] Add separate checks for upper-chain and wake failures. Keep existing `flowPumpResilience`, `flowPassFailureOnce`, `pumpPublishesProjections`, `controlShutdown`, `closeAwaitsArtifactsSizer`, `closeAwaitsCorrectionExporter`, and `agentWalk` criteria. A mutation that skips each recovery tail must fail its criterion.
- [ ] Extract the live pass. Use lazy access to `flow`/`driver` or a late-bound kick; preserve promise identity, direct module binding of `deliverSchedulerWakes`, unawaited exporter/sizer starts, runtime-local failure dedupe, and the existing publication helper. Preserve current admission wrapper and shutdown wait rather than broadening admission ownership across asynchronous effects.
- [ ] Run the named pump and flow criteria, exact-pin `npm test`, `node scripts/check-imports.mjs`, and build on the candidate and integrated tree. No release gate.

### Deferred ownership transfers

`ControlService.run/runProfiled` have no production callers found in `src`; `recoverControl` still consumes legacy reconciliation, and plan preview still loads/renders plans. Retiring the unused runner and harness-only tests is a separate deletion slice: prove supported entry coverage and legacy recovery first. Do not mutate rewind or migrate the legacy round into a second live scheduling caller. The next changes are indexed due-work selection and sharing individual claim and settlement primitives, tested with frozen decisions and one effect path.
