# Plan: retire the estimate step; one history forecast (#718 B2+)

Spec: `docs/superpowers/specs/2026-12-21-retire-estimate-history-forecast-design.md` rev2. Session `e0f05c56`,
2026-12-21, base `873ad198`. Branch `feat/1221-history-forecast`, worktree `Orca-wt/1221-history-forecast`
(`node_modules` is a symlink: stage files by name, never `git add -A`).

Executed serially (one implementer at a time in the worktree), each phase committed separately, each new branch of
behaviour with a test that fails before and passes after, and a named mutation observed red for each new rule (Rule 9;
mutations only in a `git clone --local` copy). Iteration checks: `npx vitest run <files>`, `npm run typecheck`,
`npm run build` (root and web). The affected gate (`TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js
npm test -- --base main`) runs once at the end of all phases, never while the checkout is being edited.

## Phase 1 — the forecast (additive)

1. `estimateHistory.ts`: `repoTaskHistory` also returns `meanTokens` (null below 5 tasks); `CostReference` gains optional
   `meanTokens`; `costReferenceFromHistory` / `costReferenceOf` read and validate it (malformed → absent).
2. New `src/control/costForecast.ts`: `taskForecast` and `forecastNeed` exactly as spec D4 (intent → group peers' mean
   with ≥3 finished → reference mean → reference median → unknown; a task past its forecast → 2 × its use; need = used +
   Σ unfinished (max(0, f − used) + handoff allocation) + reviewRemaining; null when an unfinished task is unknown).
   It takes plain inputs (tasks with status, intent, work used, handoff allocation; group used, reviewRemaining;
   reference) so the card, views, `limitCheck` and `groupCapWait` all feed it from what they already read. Unit tests.
3. Preview reference: the editable proposal view carries `costReference` (preview; the bounded walk) in place of using
   `estimateHistory.medianTokens`; `deriveExpectations` and `limitCheck` take it. `limitCheck` adds
   `limit-below-forecast` (warning only).
4. Group view and card: `forecast: { tokens, basis } | null` (webProtocol schema, controlViews); `expectedTokens`
   unchanged.
5. `groupCapWait`: `forecastLimit`; `next` per spec D4 (token dimension max; non-token-only shortage unchanged except
   the token value). CLI wording names which.
6. Import result: `forecast` (reference + forecastNeed for the plan) in the import result schema; CLI `group import`
   prints it. CLI `proposal show` / `group confirm` / `group show`: the history line per spec D4.
7. Web: budget editor history line and the group page show the forecast; the cap wait shows which suggestion it is.
8. F5 replay test: the tester's six-task shape at limit 4.5M; assert the number of person raises until done ≤ 2 (first
   cap stop + at most one) with the forecast, against 3+ with `requiredLimit` alone (the same harness run with the
   forecast removed is the mutation).

## Phase 2 — retire the estimate step

1. Import: always the deferred path; drop `preflightEstimate`, the estimate row/wake/grant, `ESTIMATE_GRANT` from base
   and reserve, the group `estimatorSlot` write, `prepareEstimatorSlot` / `estimatorObservation` /
   `estimatorLayerAuthority` and the `estimator-*-changed` checks; requirement draft-accept the same (keep the operator
   estimator preference and the H3 worker seed). Re-record `importPlanStoredBytes.golden.json` and fixture numbers.
2. Server: remove `createEstimate` / `claimEstimate` / `completeEstimate`, `estimateCommitments` (conservation and
   snapshot without the term), `withdrawEstimate`, `estimateGrantInStore`, `verifyModelField`,
   `refuseAdvisoryTaskWork` / `refuseStaleEstimate` (a `model` provenance op is a schema refusal), the ESTIMATE single-call
   purpose and its claim-row form, the `budget-estimate` wake handler, estimate parking/rearm, estimate overrun,
   `estimate-in-flight`, `archive-call-in-flight:estimate`, auto-confirm condition 7, schedules rule 8, overview estimate
   items, `strict-proof-unimplemented` for estimate. Move the generic helpers out of `estimateSettlement.ts`. Delete the
   estimate-only modules. Keep everything listed in spec D2.
3. Views: remove `estimates[]`, `estimateHistory`, `estimatorInstruction`, estimate allocations synthesis
   (`estimateViews`), legacy `expected.source: "estimate"`; the estimate run identity check becomes table-free (spec D2).
4. CLI: remove `group estimate`, `group apply-estimate`, `budgetSuggestions`, estimate result formatting; keep import
   flags that choose the default profile/mode.
5. Web: remove BudgetEditor suggestions/Use/Apply all/re-estimate/rationale/stale, ControlGroupView estimates list and
   estimate lines, the group page estimator slot, `explainEstimateReason` (keep `explainEstimatorCheck`, shared),
   locale strings; keep the expected line's history/intent sources.
6. Errors: remove estimate-only codes from `errors.ts` (`estimate-stale`, `estimate-advisory-*`, `estimate-in-flight`,
   the internal `estimate-*` reasons); keep `control-estimator-unconfigured`, `estimate-usage-unknown`,
   `proposal-confirmed`.
7. Docs and generated surfaces: `npm run gen:cli-docs`; `scripts/materialize-operations.mts`, `materialize-web-paths.mts`;
   the `docs/research/evidence/644-*` snapshot scripts; skill references; README; `docs/troubleshooting.md`.
   Delete estimate-only tests; adjust the rest to the new arithmetic and surfaces.

## Phase 3 — migration 28 → 29

Spec D3 exactly: refuse (naming groups) on an active estimate run or a running/start-unknown row; release queued grants
with `releaseCommitment`; deliver `budget-estimate` wakes; delete estimate spend-cap blocks; `DROP TABLE estimates`;
registries. Schema version 29. Tests per spec F3 (a v28 store built with the pre-change code path or SQL fixtures:
queued estimate + wake + spend-cap block + finished estimate run → v29 readable and conserving; active estimate run →
refused, store still v28).

## Phase 4 — verify, merge, deploy

1. Affected gate on the branch; deferred files run directly before merge; independent code review of the whole diff
   (subagent); fixes.
2. `git merge --ff-only` into main (after rebasing onto main if the read-budget branch merged first; re-gate if the tree
   changed); post-merge gate in a `git clone --local` of main.
3. Deploy: `npm run build && orca release build && orca release use --artifact newest`; `orca status`; read back
   `orca group show` on a real group (forecast present or null with reason).
