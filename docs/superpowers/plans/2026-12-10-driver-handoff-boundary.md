# Driver Handoff Boundary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retire the execution driver / handoff dependency cycle while preserving the full handoff state machine.

**Architecture:** Shared state primitives are below both modules. The driver supplies seven explicitly typed operations to H; H never imports its assembler.

**Tech Stack:** TypeScript, Vitest, local exact-pin ccloop, TypeScript dependency gate.

**Spec:** `docs/superpowers/specs/2026-12-10-driver-handoff-boundary-design.md`, including review disposition.

## Global Constraints

Preserve state/effect order, `DriverContext`, dispatch ownership and public wire behavior. Mutants in local clones only. Same exact pin, no provider spend, no `test:full` absent release. Preserve existing assertions and use `recordPruneRegistry` to pin the moved reads.

## Review Focus

1. A terminal accepted run still reaches normal C and lands: `driverHandoff` terminal-land case.
2. Already-collected runs still finish while under H: `driverHandoff` collected-land case.
3. A lost worker under stop still settles through the H-specific proof: `handoffE2ERecovery -t H-lost`.
4. Before saved-result restart an absent inspection binds the reconstructed envelope: new case in `savedRecoverySkills`.
5. Same admission/drain and settle-after-commit fences: `handoffGuards`, `abandonUnderStop`, `blockedSlotResume`.

### Task 1: Move the operations boundary

**Files:** `src/control/{driverRunState,driverHandoff,executionDriver,recordPrune}.ts`, `tests/control/{handoffGuards,driverEstimateHandoff,savedRecoverySkills}.test.ts`, `imports-baseline.json`.

**Interfaces:** `HandoffOperations` has the seven unchanged operation signatures from the spec, written out against leaf types. H implementation `stepHWithOperations(deps, runId, context, ops)` and `settleHandoffCheckpointWithOperations(deps, runId, requestId, report, ops)`; `executionDriver.stepH` and `settleHandoffCheckpoint` keep their old call shapes and bind the operations object.

- [ ] Add the `savedRecoverySkills` characterization “records a no-dispatch proof after H inspects the recovery's rebuilt envelope” using `stop(t)` and a never-submitted row from `fabricateRecovery`. Assert `settled-restartable`, one absent inspect with `sourceDir` for this recovery, no accept, and a read of the actual `savedNoDispatch` proof with `runId`, `envelopeHash`, `inspection: "absent"`. This is green on old behavior; it will be mutation-proved, not claimed as a regression fix.
- [ ] In the clone remove exactly the two mutual edge exemptions from the accepted Flow-cut baseline, run `node scripts/check-imports.mjs --json` and see those exact edges rejected. No product source edit until this red.
- [ ] Move declared helpers byte for byte to `driverRunState`, preserving old driver exports. Thread `ops` through H following the spec; keep `restartRun` and driver `visitOrder` internal and update the two direct step imports. Update `recordPrune` observed read token inventory.
- [ ] Verify import gate green against the reduced baseline and the actual generated baseline matches it. Run `TMPDIR=/tmp vitest run` on the eight suites listed by the spec and `ORCA_CCLOOP_BIN=<exact pin> vitest run tests/control/handoffE2ERecovery.test.ts -t H-lost` separately. Run ordinary affected gate.
- [ ] In local clones, reintroduce the type/value back-edge and remove each of the four named callback wirings independently (keep the mutated build type-correct); assert red with the corresponding witness. Show diff, request code review, commit only after qualification. Keep release deployment separate.
