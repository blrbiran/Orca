/**
 * #644 S5: the legacy round engine has retired. `orca run` and `runRound` were deleted on 2026-10-01 (session
 * be653b22, ruling C-2); what was left here — `runPreparedRound`, `otherSideOf`, `RunOptions`, the pool/land/exitCode
 * helpers only they used — had no production caller: the panel dispatches through `executionDriver`, and the only
 * caller of `ControlService.run`/`runProfiled` was itself. The recovery matrix that proved the engine's crash windows
 * now runs on the driver (tests/control/driverSettleRecovery.test.ts, S5 Task 10).
 *
 * What survives is the plan-preview vocabulary, re-exported so a caller that named this module keeps working:
 * `loadRound`/`renderRound`/`Round` live in `roundPreview.ts` and `orca plan preview` is their reader. The execution
 * port type went with the engine -- it had no implementer and no importer after Task 10.
 */
export { loadRound, renderRound, type Round } from "./roundPreview.js";
