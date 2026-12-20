# Plan: a task's expected cost comes from what tasks actually cost (#718, B1)

Spec: `docs/superpowers/specs/2026-12-21-task-cost-reference-design.md` rev2. Session 2026-12-21 (Orca coordinating
session), base `main` at the subject line `docs(handoff): record the 2026-12-20 sixth round -- …`.

1. `estimateHistory.ts`: bounded newest-first walk (`COST_HISTORY_MAX` 50) returning medians of work tokens and active
   time; `costReferenceFromHistory`; `costReferenceOf(group)` reading `costReference`, else a legacy
   `expectationFloorTokens`. Tests F4, legacy B2.
2. Confirm (`webService.ts`): write `costReference` (null below 3 tasks); stop writing `expectationFloorTokens`.
3. `expectationModel.ts`: `groupTaskExpectations` = person intent (human/system) | `max(1M, reference)` | none; the
   estimate scan and `stale` option removed; `groupCostReference`. Tests F1, F5, no-reference → none.
4. `shared/taskCost.ts`: `taskCosts(runs, now, reference)` — peers' median from 3, else the reference; `basis`.
   Tests F2 (tester replay), F3.
5. `runUsageView.ts`: `groupCostRuns` (one run shape); `costOutliersOf` passes the reference.
6. `overExpectation.ts`: person intent at 1x, else the outlier rule over `groupCostRuns`; called after `saveRun`
   (`usage.ts`). Tests: 3x reference marks, 2.9x does not.
7. Views/protocol: `expected.source`, `costReference` in the group view, `costOutliers[].basis`; the polled card reads
   the reference from the parsed body.
8. CLI wording (`verbs.ts`, `usageLines.ts`, `applyEstimate.ts`): source-named expectations; `floorTokens` dropped.
9. Web: `TaskCost.tsx` passes `view.costReference`; history wording; `expectedText` names the source; locales.
10. Gate `npm test -- --base main`, deferred files run directly, mutations in a `git clone --local` copy, merge, then
    the post-merge gate in a fresh clone.
