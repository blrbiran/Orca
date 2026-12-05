# Production Run Recovery Qualification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove which owner resumes each persisted run before moving or deleting execution logic.

**Architecture:** The same production panel boot has two readers today: legacy recovery and the Web driver. Exercise both without applying effects by two routes. Maintain persisted envelope identity and existing usage rules.

**Tech Stack:** TypeScript, SQLite, Vitest, isolated Git and fake ccloop/provider.

**Spec:** `docs/superpowers/specs/2026-12-05-architecture-consolidation-next-design.md`, #649.

## Constraints and review focus

No new claim ledger. A published stop proof with incomplete archive is different from no proof. A validated usage event may be booked once before final closure. Use real panel assembly with a controlled execution port, keep old run and actual stop/inspection evidence, and do not mock the code that decides its ownership.

### Task 1: Qualify the two startup owners

Files: `tests/control/recovery.test.ts`, its `tests/control/fixtures/crashCase.ts` (inspect before altering), `tests/panel/controlAssemblyDriver.test.ts` or adjacent dedicated test; use `src/panel/controlAssembly.ts` startup rather than calling two recoveries by hand.

- [ ] Add `a driver-enabled restart retains an old accepted run without isolation proof and settles that same run when proof arrives`; assert `active` and non-null partial checkpoint, unchanged reservation and retained source, one actual launch, no final closure, one release/settled row when proof is supplied again through boot. Separate non-authoritative source and incomplete archive arms. Compare final ledger and source bytes across duplicate recoveries.
- [ ] Retain the real Web `B-after-accept` criterion in `tests/control/executionDriverE2E.test.ts` for the production driver. Use clone mutations disabling legacy startup recovery and bypassing proof separately; see named tests fail, not missing fixture errors. Record whether current behavior needs a production fix; otherwise ship only coverage.

### Task 2: Prepare actual ownership transfer

Files: `tests/control/driverRunScanBound.test.ts`, `src/control/executionDriver.ts`, `src/control/webDispatch.ts`.

- [ ] Extend the current candidate fixture through real pass for driven, settled publish/cleanup/accept, open handoff overlap, BINARY ordering and lane/inline boundary. Compare frozen order without duplicating effects. Fail a local-clone mutation for each changed boundary.
- [ ] If the prerequisite tests hold, use the ordinary wake claim to extract the existing claim transaction's persistence operation; demonstrate actual reuse by another same-policy caller, with unchanged canonical envelope bytes, wake acknowledgement and reservation. No unused wrapper and no legacy round deletion with unverified recovery, preview or locks. Gate each landed patch independently.
