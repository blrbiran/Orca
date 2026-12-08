# Test dedup report p1-scheduler-v5

commit `fb704a38ad25a9e0690199c1ad35ed83d50e4ba0`, scope tests/scheduler, k_min 3, M 12, runs under load: 0

Universe: 38 files, 16260 atoms; red 0, flaky 0, partially blind 6, skipped 0.

## inconclusive (2)

- `tests/scheduler/scenarios/S13.test.ts` — case(s) with no kill: 593599692_0_0
- `tests/scheduler/scenarios/S22.test.ts` — 1 kills, fewer than k_min 3

## unique (3)

- `tests/scheduler/scenarios/emptyRequiredChecksWarning.test.ts` — a mutant only this file kills (witness m2)
- `tests/scheduler/scenarios/preflightUnreadableRepo.test.ts` — a mutant only this file kills (witness m4)
- `tests/scheduler/writeSet.test.ts` — a mutant only this file kills (witness m10)

## no-kill (5)

- `tests/scheduler/sandbox.test.ts` — the file killed no mutant
- `tests/scheduler/scenarios/planWiresPreflight.test.ts` — the file killed no mutant
- `tests/scheduler/scenarios/planPrintsBase.test.ts` — the file killed no mutant
- `tests/scheduler/scenarios/S17.test.ts` — the file killed no mutant
- `tests/scheduler/premise.test.ts` — the file killed no mutant

## redundant (4)

- `tests/scheduler/scenarios/S4.test.ts` — 3 kills, each also killed elsewhere survivors: tests/scheduler/planReport.test.ts, tests/scheduler/reconcileParity.test.ts
- `tests/scheduler/scenarios/S11.test.ts` — 8 kills, each also killed elsewhere survivors: tests/scheduler/loopPlanCli.test.ts, tests/scheduler/planFile.test.ts, tests/scheduler/planFileLoop.test.ts, tests/scheduler/scenarios/inputRejections.test.ts
- `tests/scheduler/scenarios/S12.test.ts` — 7 kills, each also killed elsewhere survivors: tests/scheduler/loopPlanCli.test.ts, tests/scheduler/planFile.test.ts, tests/scheduler/planFileLoop.test.ts, tests/scheduler/scenarios/inputRejections.test.ts
- `tests/scheduler/preflight.test.ts` — 5 kills, each also killed elsewhere survivors: tests/scheduler/scenarios/S19.test.ts, tests/scheduler/scenarios/inputRejections.test.ts

## Commands

- `npm run test:dedup -- coverage --scope tests/scheduler --out /private/tmp/claude-501/s/717317115717/scratchpad/p1b/cov-a`
- `npm run test:dedup -- evidence --out /private/tmp/claude-501/s/717317115717/scratchpad/p1b/cov-a --id p1-scheduler-v5`
