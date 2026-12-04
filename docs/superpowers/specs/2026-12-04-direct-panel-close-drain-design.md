# Drain in-flight work before directly closing a panel

Draft for independent review · 2026-12-04 · Orca session `9f08dc64` · baseline: `fix(requirement): show possible signature changes with both forms (#640)`.

## Problem

The H5 handoff fixture directly calls `ControlRuntime.close()` to simulate losing the process. At the current pin it can pass its recovery assertions while logging four `database is not open` failures from an already-started pump. That process is not actually dead: its pending JavaScript can continue after the store closes. `shutdown()` already awaits the pump and driver before recording shutdown; the signal path calls it first. `StartedPanel.close()` and control-assembly error paths may directly close without that sequence. Do not equate the H5 diagnostic with a failed or noisy live signal restart.

## Decision and alternatives

Keep direct close separate from graceful shutdown. Direct close releases resources and joins work that already started, but does not issue the graceful shutdown command, freeze additional work, or synthesize a stop/handoff outcome. Calling `shutdown()` from `close()` would change state, invalidating direct-close users and crash recovery fixtures. Ignoring errors after `store.close()` would only hide work lost in the race. For a test that specifically needs abrupt loss with asynchronous work outstanding, use an isolated process killed at a controlled boundary, not concurrent JS using a closed in-process SQLite handle.

At direct close, stop timer admission and reject subsequent pump kicks without touching the store. Stop/join the driver if shutdown has not already done so; wait for the in-flight pump and the two existing off-pump writers before releasing the store. Check which driver subjobs `stop()` owns and whether it resolves under a simulated `DriverCrash`. Preserve the signal order, the shutdown latch and its ledger, the socket/HTTP drain, and the rule that the store is closed even if owned waiters fail. Make repeated calls share one close completion if needed to preserve the boundary. Do not introduce a shutdown receipt for direct close or drain ccloop worker processes merely to release an in-process store.

## Proposed acceptance

Use isolated state and a fake provider/query gate to hold a real pump in flight just before it will read the store. Observe that it entered; start **direct** close, observe no early close and no second pump, then release. Require the pass to see its expected store result before close resolves and require the same store can reopen after close, with no shutdown ledger identity from this path. Cover a driver-originated kick after close began separately if the guard is distinct. Ensure rejection/failure still releases the store. Run the affected gate and exact-pin H5 to prove H5 keeps its original recovery assertions; no fixed sleeps or suppression of `database is not open`. In a disposable `git clone --local` copy, independently remove the wait and the admission guard and see the corresponding assertions fail. Driver operations that cannot be awaited without a dependency cycle or unbounded halt are blockers, not a reason to close the store under them.

## Independent review: revision required before an implementation plan

2026-12-04 · Orca session `9f08dc64`. The draft above is preserved. Waiting for the pump and the existing `driver.stop()` is necessary but is not a complete resource boundary:

- Track service-owned `checkJobs`; stop admission and cancel local command work before joining it. Cancellation is an interruption, not a failed check or an advance of the check watermark. Preserve startup recovery of interrupted checks.
- Inventory the futures inside `driver.stop()`: multi-repo prechecks and aborted check cleanup may outlive the current stop. Reconciliation must either fail before spawn or finish recording its worker identity; the process itself need not exit before direct close. Do not allow a late exit callback to touch the old store. Existing `post-merge` stopped records are separate from the graceful shutdown ledger.
- Latch the first lifecycle action. A direct close blocks later pump/start/driver kicks and later shutdown; if graceful shutdown starts first, release waits for its ledger write. Calls share close completion. Stop requests are signals, not awaits across the pump/driver boundary. Keep the store locked until every store-capable waiter is finished or fenced, even if another waiter rejected. Ensure bind failure and writer failures settle the server's `closed` promise and release auth/listener resources. Disconnected clients may still own accepted async handlers.
- Deterministic first fixture: gate real `flowPass` at `wrapPort.listAgents`; start double direct close. Before release require no second pass, `startPump()` refusal, and a second writer denied. After release require the unique flow error persisted before the store closes and no shutdown ledger. Verify failure does not release the lock early. Keep H5's recovery assertions; a separate real crash test can use an isolated process and a positive death witness.

Next: map admission/cancellation of each owner and bound each wait, then review the revised lifecycle contract before any product implementation. This note does not claim these behaviors exist today.
