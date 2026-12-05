# Panel pump ownership on direct close Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make one runtime stop accepting pump passes and wait for an already-admitted pass before releasing its store on direct close.

**Architecture:** The runtime freezes pump entry synchronously and owns a single close promise. The orchestration pump keeps its existing active-pass identity; direct close holds the store until that pass and the already-owned stop completions settle.

**Tech Stack:** TypeScript, Node SQLite, Vitest, the existing production `wrapPort` test seam.

**Spec:** `docs/superpowers/specs/2026-12-05-panel-lifecycle-ownership-design.md`, "Independent review disposition — first slice narrowed". Orca session `b2fcfd26`, 2026-12-05.

## Global Constraints

No public transport state machine, shutdown policy changes, migration, provider call, user-store access or run lifecycle changes. Keep `ControlRuntime.pump(): Promise<void>`, `startPump(intervalMs: number): boolean`, `close(): Promise<void>`. Respect Orca Rules 13–18; mutations only in `git clone --local`, default gate is changed part. Do not reinterpret test-only `die()` as SIGKILL.

## Review Focus

- An entered pass may read the owner store until it settles; prove there is no other waiting job covering a missing pump wait.
- A new pass must not enter even after the prior pass settles while close is held by another owner, including direct calls or driver-originated kicks.
- Repeated direct close shares the same result, closes once, and writes no graceful receipt.
- A shutdown already started is joined rather than calling `driver.stop()` again. This does not solve public close/signal selection.
- A named stopped waiter rejecting cannot skip another named waiter still accessing the store. Do not claim all potential waiters, inside or outside the driver, were accounted for.

### Task 1: Freeze and drain the runtime's orchestration pump

**Files:** `src/panel/controlAssembly.ts`, `tests/panel/controlAssemblyDriver.test.ts` (or a separate panel close test reusing the same assembly options).

**Consumes:** `createOrchestrationPump(deps).pump` and `.activePass()`, existing driver stop, sizer/exporter stop, store lock. **Produces:** same `ControlRuntime`, with direct close idempotent and a retired pump that resolves without another pass.

- [ ] Add the join criterion: configure the real runtime, gate `listAgents` at `wrapPort`, run a pass and wait until positively entered. Start two direct closes; before releasing the port, verify the active runtime continues to own the store (try opening a second writer where deterministic; observe no close completion). Release it into a witnessed normal store-using pass stage, wait for both closes, reopen and require no `shutdown` command. Give rejection handling a `finally` that always releases the latch.
- [ ] Add a separate admission criterion: arrange for one already-owned stop completion to hold close after the pass has settled, then `expect(runtime.startPump(60_000)).toBe(false)` and verify both callable pump and driver kick route cannot begin a second pass (an observable external port call count). If a driver-kick trace shares literally the same guarded callable, assert the use of that callable or record not independently exercised; do not mock a different implementation. Pin result sharing and late waiter errors at their observable effect.
- [ ] Run `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 tests/panel/controlAssemblyDriver.test.ts`; confirm named failures first, not fixture timeouts or teardown errors.
- [ ] Guard both direct and driver-originated calls by assigning the assembly's pump variable to one wrapper. Guard `startPump` with the same state. Set retirement before calling any stop function, latch close completion, capture active pass, and join it separately from the existing stop promises. If graceful shutdown is already in progress, join its promise and don't stop the driver twice. Await all named promises even on rejection before closing, and report failure without introducing a new unhandled rejection. Preserve the existing normal pump promise identity, graceful ordering and named failure handling.
- [ ] Run focused tests, build/typecheck, and `TMPDIR=/tmp ORCA_CCLOOP_BIN=<exact pin realpath> npm test -- --base <start commit> --maxWorkers=2 --reporter=dot`. Verify H5 and Web `B-after-accept` separately with exact pin if the affected gate defers them. Log the full output and the selected/skipped counts; the pre-fix process probe is expected to fail its old direct-close expectation after the fix.
- [ ] Use separate local-clone red controls for omitted wait and omitted admission (and sharing or error-path protection if independently introduced). Verify the report matches the declared slice, take independent code review, and commit verified changes on the branch.

The next plans independently cover the public transport/signal latch, detached spawn and actual job ownership, and unresolved check handling; this plan cannot be used to claim those are safe.
