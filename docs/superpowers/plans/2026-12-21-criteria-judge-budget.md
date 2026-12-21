# Criteria Judge Budget Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for this assigned worktree. Steps use checkbox syntax for tracking.

**Goal:** Let a criteria judge use its authorized budget without a half-limit pause and record an exhausted judge as unfinished.

**Architecture:** Freeze the criteria judge's finite limit at import. Keep the live ceiling and accounting paths while excluding this group role from per-task expectations. Record a named unfinished outcome through the existing system debug settle pass and retain the evidence produced by the driver.

**Tech Stack:** TypeScript, SQLite control store, Vitest driver fixture, isolated Git repositories.

**Spec:** `docs/superpowers/specs/2026-12-21-check-evidence-and-automated-review-design.md`, reviewed D2. Session `cccf6387`, base `053913eaf`, #763.

## Global Constraints

- Keep the built-in `1_000_000` and honor `criteriaReviewTokens` for new judges. Bound it by a smaller real source ceiling. Existing confirmed budgets are frozen.
- Keep compatible confirmed source profiles and their model-assisted handoff allocation within the same total token limit. The total is bounded by the setting and source group limit. A smaller source task cap applies to work, so a 99,000 work cap and approved 300,000 handoff can fit in a 399,000 total. Ordinary tasks and other system debug sources retain their budget policy.
- Charge observed usage, preserve the live group and task ceilings, and retain stopped run evidence. Provider observation can overshoot the ceiling.
- Scope to budget and the named unfinished outcome. Preserve the existing parent, Git ancestry and compare-and-swap checks. Use fake work and temporary repositories only.

## Review Focus

- A small amount authored in a follow-up G contract may be a soft amount. Compare against a source task with a real hard cap and an already confirmed budget.
- The synthetic worker must stop using the bound from the real start envelope. Drive an ordinary task with a frozen expectation through the same observation and settlement.
- A model-assisted profile needs its confirmed handoff allocation. Assert it confirms with the same profile and claim stays within the total budget.
- At group exhaustion, assert the checkpoint, booked usage, unchanged source branch, flagged decision and stable single judge across another pass.
- A provider stop due to a temporary slice or the legacy pause line is distinct from actual budget exhaustion.

### Task 1: Freeze and enforce the judge budget

**Files:** `systemDebug.ts`, `planImport.ts`, `expectationModel.ts`, `liveCeiling.ts`, `overExpectation.ts`, `fundedAllowance.ts`, `webService.ts`, `controlViews.ts` under `src/control` or `src/panel`. Tests in `tests/control/criteriaReview.test.ts` and `tests/control/criteriaReviewTokens.test.ts`.

- [x] Red. Adapt the existing 521k test to honor `StartEnvelope.liveCeiling` with a 1M frozen history reference. Check actual charged work, a group ceiling of 1M, a justified verdict, and no task/card expectation. At 1M, an ordinary task with the same history reference must still pause at 500k. Exercise a modern source with 99k in its archived contract, a positively authored hard cap of 99k, and a source model-assisted grant with positive dimensions.
- [x] Green. At criteria-review open freeze the smaller of the configured judge limit and effective source hard ceilings. Preserve model-assisted handoff from the source's confirmed task and profile as an allocation inside the fixed group total. Share a criteria-only expectation applicability check between claim/pause, charging and projections. Keep `expectationModelApplies` for the ceiling and accounting model.
- [x] Review correction. A 250k total must not admit a judge with an approved 300k handoff; leave it unfinished by name. At the pinned provider's plan boundary, a finite runtime contract budget would prevent a live stop report; use the live ceiling alone on the wire, with raises still bounded by the judge's work grant.

### Task 2: Name exhaustion without a verdict

**Files:** `src/control/systemDebug.ts`, `src/control/webService.ts`, criteria-review CLI and view consumers as needed, `tests/control/criteriaReview.test.ts`.

- [x] Red. Run the fake above the 1M group ceiling, collect the genuine exhausted stop and assert persistent `unfinished` with reason `budget-exhausted`, intact source flag and branch, and retained stop checkpoint. A second system debug pass opens no judge and repeats no effect.
- [x] Green. Record actual token exhaustion through the existing system debug marker before generic debug failure. Distinguish live group exhaustion and a stopped task at a hard cap from an intervention or temporary spending slice. Parent convergence preserves a budget-unfinished judge's original flag, including when the parent is archived before settlement. Project the named result from the parent.
- [x] Fence publication and ratification. Reproduce a successful restore followed by parent archive or source run replacement. Check the original branch and flag remain unchanged, then re-read the source/flag before fold, before launching the existing ancestry/CAS-protected `update-ref`, and inside the ratification transaction. This is not a cross-process transaction between Git and SQLite.
- [x] Verify targeted criteria review, lifecycle, live ceiling, and over-expectation suites and `npm run typecheck`. On the `053913eaf` worktree patch: nine controller files, 98 passes; four related Web files, 34 passes; both TypeScript checks exited zero. Integration gate remains with the coordinator.
