# Legacy round retirement: caller and evidence map

2026-12-06 · session `48bf06d4` · observed source `b2a7cffb`. Run `sh scripts/research/legacy-round-caller-inventory.sh`; frozen output: `evidence/644-caller-inventory.log`. Recompute from the proposed removal parent. Literal search is evidence, not a call-graph proof.

| Item | Runtime path or retained behavior |
|---|---|
| `runPreparedRound`, `RunOptions`, `RoundExecution`, `makeControlledExecution` | Runtime imports/calls in `ControlService.run` and `runProfiled`; inspect `src/control/service.ts` and `src/control/schedulerBridge.ts`. The only `ControlService` construction under `src` is `recoverControl`, which passes the instance to `confirmLanding`, `collectControlled` and `disposeControlled`, never to `run` or `runProfiled`. Do not remove the class or the live bridge. |
| Package, CLI and MCP | `package.json` declares `bin/orca`, no `exports`; `src/cli.ts` and the command table reach `plan preview`, not old `orca run`. The `panel run` route runs the panel, not the scheduler. MCP uses the live operations registry. The single grep match under `src/commands` is an historical comment. |
| Preview | `src/commands/local/devTools.ts` imports `loadRound` and `renderRound` from `roundPreview.ts`, and calls shared `preflight`. `tests/scheduler/loopPlanCli.test.ts` and `tests/scheduler/sandbox.ts` still import the re-export. Preserve preview refusal, output, and no writes. |
| Legacy test-only callers | `tests/scheduler/sandbox.ts` intercepts `run` before the CLI; `runRoundForTest` calls the engine. Do not confuse its scenarios with CLI E2E. `schedulerBridge.test.ts`, `legacyAgentRouting.test.ts`, `finalReview.test.ts` and `loopPlanCli.test.ts` mix retained and engine-only checks. `otherSide.test.ts` imports the legacy selector; production uses `otherSideOfWeb`. |
| Durable recovery tests | `crash-worker.mjs` still passes through `.land` after `after-accept`; the six SIGKILL cases and D3 fixture have not been migrated. `legacyLandingRecovery.test.ts` adds the independently seeded Git-before-acceptance window, including a partially acknowledged two-run intent; it does not replace those existing cases. |

The local build with Node 22 is a source-build reference, not an immutable previously deployed package. No removal claimed. A later patch needs a per-criterion survivor/retirement inventory, the fixture migration, and the actual deployment rollback matrix under the reviewed spec.

**Correction (2026-12-06, session `48bf06d4`):** The frozen log's observation commit predates the rebase. The published source-equivalent design commit is `c7b0631e`; `/usr/bin/git diff --exit-code b2a7cffb c7b0631e -- src tests scripts package.json` returned 0. The inventory records literal references, not proof that every indirect scenario or dynamic caller has been retired.
