# Retire the estimate step; one history forecast prices a group (#718 B2+)

Session `e0f05c56`, 2026-12-21, base `873ad198` (Orca main). Status: rev2 (independent review of rev1: 3 blockers, 9 should-fix, 7 minor, all adopted; §8). rev1's §2 is
replaced in place by rev2 below only because rev1 was never implemented or published; the review record in §8 names
every change.
Supersedes the "decision deferred" of `2026-12-21-task-cost-reference-design.md` §6 (B2): the human ruled B2 now, without
waiting for the tester's B1 round (this session: 「都按你的建议走」), and asked that `estimates` be dropped.

## 1. Problem (from the user's side)

1. **The estimate carries no signal and costs a call.** Per-task model estimates against actual spend: Spearman −0.03
   (tester, 6 tasks) and −0.13 (dev machine, 11 tasks); actual/estimate 1.4–29.5× (spec B1 §1). Since B1 the model's
   numbers reach nothing that controls a run ("advice only"), yet a limited group still runs one LLM call at import
   (14k–60k tokens, 10–34 s on the dev machine) and the person is shown the numbers, a re-estimate button, an apply flow
   and about 27 estimate states and failure reasons (`estimate-stale`, `estimate-capability-degraded`,
   `estimate-input-too-large`, `estimate-in-flight`, …) that can block start, archive, set-task-loop and schedules.
2. **The group cap is set blind, so it is raised again and again.** The person picks a group limit with no realistic
   number in front of them (the tester's `blocker-dogfood-20261217-1`: limit 4.5M from an estimate of 3.03M, actual
   38.6M). When tasks park at the cap, `groupCapWait` suggests the smallest limit that funds *the parked tasks*
   (`src/control/usagePause.ts` `requiredLimit`), not the work still to run, so the next tasks park again: 4.5M → 16M →
   26M → 55M, three person-only `set-limit`s.

If budgeting were designed today: the only number a person needs before confirm is "what will this group's work cost",
and the only honest source is what tasks of this repository have cost. One frozen history reference then prices the
group (forecast), sets each task's expectation (B1), flags outliers (B1) and sizes the raise when the cap binds.

## 2. Design

### D1. The estimate step goes (behaviour)

- Import (plan import, requirement draft-accept, schedule fire, library) never prepares, records or queues an estimate:
  every import takes today's "deferred" path (`planImport.ts` `writeImportedPlan`). No `estimates` row, no
  `budget-estimate` wake, no estimate grant reserved.
- `ESTIMATE_GRANT` leaves the import arithmetic: the default base is `GOAL_REVIEW + Σ (TASK_WORK + TASK_HANDOFF)` and the
  reserve no longer adds a grant "for a later re-estimate" (`planImport.ts` ~355–384). New groups' default non-token limits
  shrink by 30 min / 1 attempt / 1 session; token limits are the person's (`tokenLimit`) as today.
- Removed surfaces: the `estimate` command (CLI `orca group estimate`, route `POST /api/control/groups/:groupId/estimates`,
  `WebControlService.createEstimate` / `claimEstimate` / `completeEstimate`); `orca group apply-estimate`
  (`src/commands/{domains,local}/applyEstimate.ts`, `src/shared/budgetSuggestions.ts`); the `estimate` single-call purpose
  (`singleCallPurposes.ts` ESTIMATE, `singleCall.ts` claim-row form); `estimator.ts`'s estimate-only exports,
  `estimatePrompt.ts`, `estimateRepair.ts`, `estimateRetry.ts`, `estimateParking.ts`, `estimateOverrun.ts`,
  `estimateInstructionAge.ts`, `estimateSettlement.ts`'s estimate part; the views `estimates[]`, `estimateHistory`
  (estimate ÷ median ratio) and `estimatorInstruction`; the Web suggestion column, "Use"/"Apply all", re-estimate button,
  estimates list, rationale and stale notes.
- Gates that only waited on an estimate go: auto-confirm condition 7 (`estimate-running`), schedules rule 8
  (`estimate-failed:*`), `estimate-in-flight` in start and set-task-loop, `archive-call-in-flight:estimate`, the overview's
  `estimate-start-unknown` item and estimate launching/in-flight gating, `rearmParkedEstimates` on un-stop.
- Proposal edits and set-task-loop no longer accept provenance `model` (`estimateId` must be null; a `model` op is refused
  as a schema error). Stored `model` provenance on old proposals, allocations and token intents stays readable and is
  treated as an ordinary value: confirm no longer re-verifies it against an estimate (`verifyModelField` goes);
  `softLoopSettlement.ts` keeps reading it as today.
- A legacy (non-follow-up-G) group's view loses the estimate-derived `expected` (display only; it never funded anything):
  `expected.source` loses `estimate`, and such a task shows no expectation unless a person set one.

### D2. What stays (shared, not the estimate step)

The name "estimator" also carries the panel's one default single-call profile. These stay, unchanged in name and wire
shape (a rename is a separate, cosmetic change across config keys, flags and wire schema; §7):

- the `budget-estimate` work kind of every single call (requirement clarify/split/review, flow calls, group calls, quota
  probes, no-change judge); `profiles.estimator` in confirm payloads, snapshots and single-call envelopes;
- `ImportDefaults { estimatorProfileId, estimatorProfileHash, estimateMode }`, panel flags `--estimator-profile` /
  `--estimate-mode`, control-config `defaultEstimatorProfileId` / `defaultEstimateMode` (they choose the default profile
  and budget mode); auto-confirm condition 8 (`defaults-missing`) stays, worded "without a default agent profile";
- the operator-level estimator agent preference (requirement clarify/split read it, `requirementCommands.ts` ~134, ~211)
  and the H3 worker seed; `estimatorSettings`, `estimatorCompatibility`, `singleCallOutputBound`, the catalog-miss
  helpers; `estimateSettlement.ts`'s generic group helpers (`readWebGroup`, `saveWebAuthority`, `same`, `setReserve`,
  moved to a neutral module); `TASK_WORK` / `TASK_HANDOFF` / `GOAL_REVIEW` in `defaultAmounts.ts`;
- historical facts: run rows' `phase: "estimate"` and `estimateId`, `usage_ledger.source='estimate'`, the CHECK
  constraints allowing `estimate`, the outbox kinds `estimate-claim` / `estimate-contract` / `estimate-result` (still
  readable, no longer written; `recordPrune.ts` keeps an `estimate` run as an owner of its single-call envelope), snapshot
  schemas that may hold `ownerKind: "estimate"` allocations (read-only), migration 18→19's `repairEstimateBreachedGroups`
  and the base schema's `CREATE TABLE estimates` (created by the legacy schema, dropped by 29, so fresh and old stores
  take the same chain).

What goes although named "estimator" (review S1): the **group's** frozen `estimatorSlot` (written at import and by
requirement records, read only by the estimate path; group calls use the reconcile or worker slot,
`requirementReview.ts` ~547, `noChangeJudge.ts` ~106), `prepareEstimatorSlot` / `estimatorObservation` /
`estimatorLayerAuthority` on import and the `estimator-selection-changed` / `estimator-layer-changed` checks, the
draft-accept slot probe, and the Web group page's estimator slot ("used at the next re-estimate").

Old views stay readable without the table (review B3): the run-identity check of an estimate run
(`controlViews.ts` ~2137-2147) checks what the run itself carries (`workItemId === estimateId`, work kind
`budget-estimate`, `taskId` / `claimOrdinal` / `handoffProfile` null, zero handoff grant) instead of reading its row.
Every other reader of the table (about 19 files: views, `executionSnapshot.ts`, `webDispatch.ts`, `autoConfirm.ts`,
`archiveGroup.ts`, `schedules/pass.ts`, the orphan/reclaim registries, …) goes with its feature.

### D3. Migration 28 → 29: refuse while an estimate runs, settle the rest, drop the table

In one migration transaction (the pre-migration snapshot `release use` takes is the rollback):

1. **Refuse** (loud, naming the groups) when any run with `phase='estimate'` is active or any `estimates` row is
   `running` / `start-unknown`. Its spend is booked only when the driver collects it (`stepCSingleCall`); flipping it
   inactive would drop real provider spend, and no settle path would remain for unknown usage (review B1/B2). The
   transaction rolls back, the store stays v28, the previous release still opens it; the person waits for the estimate
   (seconds) or stops the group, then deploys again. Both machines have none today (read-only query, review).
2. Every `queued` row: release its grant with the existing commitment release (`releaseCommitment`, `budget.ts` ~234,
   the arithmetic `withdrawEstimate` uses), keeping `group.reserved`, `ledger.committedRemaining` and the reserve
   allocation / `explicitUnallocatedReserve` in step, so `assertKnownConservation` holds with no estimate term.
3. Undelivered `scheduler_wakes` of kind `budget-estimate` → delivered; `spend_cap_blocks` rows whose claim is
   `estimate` → deleted (nothing else would ever clear them, review S3).
4. `DROP TABLE estimates`; the orphan and artifact-reclaim registries drop the table.

### D4. One forecast rule: `forecastNeed`

- `repoTaskHistory` also returns the mean of the sampled tasks' work tokens; confirm freezes
  `costReference: { tokens (median), meanTokens?, activeMs, n }`, with `meanTokens` only when n ≥ 5 (with 3–4 tasks one
  outlier is the mean, review M2). A reference without it (older, or n < 5) forecasts with its median.
- Why a mean for totals: a task's expectation and the outlier rule ask "what does a task here usually cost" (median,
  B1 unchanged); a forecast asks "what will these tasks cost in total", whose expectation is n × mean for right-skewed
  costs. Tester group, in sample: n × median 21.6M (median 3.6M), n × mean 28.2M = actual; B1's frozen reference there
  was 1.85M, so that group also ran 2.5× its repository. A leave-one-group-out check on the dev machine's 4 groups / 15
  tasks could not separate mean and median (both about ±2×); this follows the statistics, not that sample.
- **`taskForecast(task)`** (one rule, `src/control/costForecast.ts`): a person's intent tokens (soft or hard, provenance
  `human`/`system`); else the mean work tokens of the group's own finished tasks when there are at least 3 (B1's peers
  first; the group's own runs, so no history scan, I3); else the reference's `meanTokens`, else its median; else unknown.
  A task that has already used more than that is forecast at twice its own use so far (under a heavy tail the remaining
  cost is about what was spent; review S6).
- **`forecastNeed(group)`** = `used.tokens` + Σ over unfinished tasks of (max(0, taskForecast − work used) + the task's
  handoff allocation) + the unspent goal-review allocation (`reviewRemaining`); `null` when any unfinished task's
  forecast is unknown. Before any usage this is the allocations plus Σ task forecasts (review S5: one function for the
  confirm warning, the card and the cap). Tokens only.
- **Where it is shown** (no history scan after confirm; before confirm the preview reference is read once per view):
  - the editable proposal view carries `costReference` (preview, the same bounded walk; replaces `estimateHistory`) and
    `deriveExpectations` and `limitCheck` both take it (review S4); `limitCheck` warns `limit-below-forecast` when a
    finite token limit is below `forecastNeed` (display only, ruling #212);
  - the import result (CLI `group import`) carries the repository's reference and `forecastNeed` for the plan, so the
    limit can be chosen against it (review S8); the Web create dialog shows it when the read is cheap (plan decides);
  - group view and card: a new `forecast: { tokens, basis: "peers" | "history" | "intent-only" } | null`;
    `expectation.expectedTokens` keeps its meaning (Σ per-task expectations, B1) (review S7);
  - CLI `proposal show` / `group confirm` / `group show` and the Web budget editor: "this repository: a task usually
    costs M (median of n), mean A; this group needs about F" or "no history in this repository yet".
- **At the cap**: `GroupCapWait` gains `forecastLimit` (= `forecastNeed`). When the token dimension is short, `next`
  names `max(requiredLimit.tokens, forecastLimit)`; without a forecast, `requiredLimit` as today. When only a non-token
  dimension is short, `next` is unchanged (the JSON form) except its token value, which also takes the max when tokens
  are limited. The view and CLI say which it is ("continues the parked tasks" / "expected to finish the group").

## 3. Invariants

- I1 No code path creates an estimate; no LLM call is made to price a group.
- I2 After migration 29 the ledger conserves with no estimate term; no wake or active run of the retired kind remains.
- I3 One function prices a group (`groupForecast`), from the frozen reference and persons' intents only; it never scans
  history after confirm.
- I4 Task expectation, pause line and outlier rule are B1's, unchanged.
- I5 Shared single-call infrastructure named "estimator" behaves as before (requirement calls, flows, group calls,
  auto-confirm defaults).
- I6 A limit suggestion is display or a printed command; nothing raises a limit by itself.

## 4. Failing observations (before) → tests

- F1 A limited import writes an `estimates` row and a `budget-estimate` wake; its default limit includes `ESTIMATE_GRANT`.
- F2 `orca group estimate` / `apply-estimate` exist; the route exists; a `model` proposal op is accepted.
- F3 A v28 store with a queued estimate (grant reserved), an undelivered wake, an estimate spend-cap block and a finished
  estimate run opens at v29 with the grant released, conservation holding, the wake delivered, the block gone, no
  `estimates` table, and the group view of the finished estimate run still readable. A v28 store with an active estimate
  run refuses migration naming its group, and stays v28.
- F4 Confirm view of a group in a repository with history shows no forecast; `limitCheck` never warns below it.
- F5 Replay of the tester's `blocker-dogfood-20261217-1` shape (6 tasks, actual costs as measured, limit 4.5M): today
  three raises; with `next` = `max(requiredLimit, forecastNeed)`, at most one more after the first cap stop once peers
  have finished; and `limit-below-forecast` warns at confirm when a reference exists.
- F6 Requirement clarify, a flow call and an unlimited group's auto-confirm still run with the default estimator profile.

## 5. Compatibility

- CLI and panel ship together (one release); the CLI drops the removed verbs and fields, `orca status` already names a
  build mismatch.
- Old groups: proposals and intents with `model` provenance read as ordinary values; snapshots with estimate allocations
  stay readable; legacy groups lose the estimate-derived expected line only.
- The shipped agent skill (`skills/orca-control/SKILL.md`, `references/group.md`, `references/workflow.md`), `docs/cli.md`,
  README and the en/zh locale strings drop `group estimate` / `apply-estimate` in the same change (review S9).
- Default limits: in `legacyCarry` and `stripped` groups the token limit also comes from the base and so shrinks by 1M
  plus its 20% reserve; the non-token change equals today's state after a queued estimate ran and released its grant
  (review M1).
- Generated docs (`npm run gen:cli-docs`), `src/panel/operations.ts` and the `docs/research/evidence/644-*` snapshots are
  regenerated by their scripts; the golden import fixture is re-recorded with the new default arithmetic.

## 6. Out of scope

- Renaming "estimator" / `budget-estimate` / `estimateMode` to neutral names (§7 debt).
- Cross-repository fallback for a repository with no history (the two machines' per-task medians differ 7×; a fallback
  would mislead).
- Any automatic limit raise; any change to joint funding, live ceilings or pause lines.

## 7. Debt recorded

- `repoTaskHistory` samples only `done` tasks; overrunning or abandoned tasks are missing, so the reference is biased
  low (review M3). The peers-first forecast and the at-cap doubling soften it; counting abandoned work is its own change.
- `proposal.profiles.estimator` is read after confirm only by single-call envelopes (review M4).

- The default single-call profile, its agent slot, the work kind and the panel's default budget mode keep "estimator" /
  "estimate" names after the estimate is gone. A rename is mechanical but touches config keys, panel flags, the wire
  schema and stored snapshots; it should be its own change with a config/flag alias period.

## 8. Independent review of rev1 (2026-12-21, subagent) and rev2

Blockers: B1 `interrupted` is not a run state and unknown usage would block the group forever → D3.1 refuses instead.
B2 flipping an active estimate run inactive drops its spend; a running row's release amount is the run's remaining, not
the row's grant → D3.1 refuses, D3.2 releases queued rows only with `releaseCommitment`. B3 dropping the table broke old
group views (4 on the dev store) → table-free run-identity check (D2).
Should-fix: S1 the group `estimatorSlot` is estimate-only → goes (D2). S2 outbox kinds stay readable (D2). S3 estimate
spend-cap blocks are deleted (D3.3). S4 the preview reference replaces `estimateHistory` for both preview readers (D4).
S5 one `forecastNeed` with handoffs and goal review (D4). S6 peers first, a task past its forecast keeps a remainder;
F5 replays the tester's sequence (D4, §4). S7 a new `forecast` field, `expectedTokens` unchanged (D4). S8 the forecast at
import (D4). S9 skill, docs and locales (§5).
Minor: M1 default-limit consequences stated (§5). M2 mean only at n ≥ 5; numbers reconciled (D4). M3, M4 recorded (§7).
M5 the outbox sentence deleted. M6 moot with the refusal. M7 the table's creation and drop stated (D2).
