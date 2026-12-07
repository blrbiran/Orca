/**
 * #644 S5: the legacy round engine has retired. `orca run` and `runRound` were deleted on 2026-10-01 (session
 * be653b22, ruling C-2); what was left here — `runPreparedRound`, `otherSideOf`, `RunOptions`, the pool/land/exitCode
 * helpers only they used — had no production caller: the panel dispatches through `executionDriver`, and the only
 * caller of `ControlService.run`/`runProfiled` was itself. The recovery matrix that proved the engine's crash windows
 * now runs on the driver (tests/control/driverSettleRecovery.test.ts, S5 Task 10).
 *
 * This module survives only as the names two live callers still import through it:
 *   - `commands/local/devTools.ts` (plan preview) imports `loadRound`/`renderRound` through `roundPreview.ts` directly;
 *   - `control/schedulerBridge.ts` imports `Round`/`RoundExecution`, both of which live in leaf modules.
 * Both are re-exported here so a caller that named this module keeps working, and nothing else remains.
 */
export { loadRound, renderRound, type Round } from "./roundPreview.js";
export type { RoundExecution } from "./roundExecution.js";
