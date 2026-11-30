# Suite Count Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the limits of suite-count evidence visible without changing any acceptance decision.

**Architecture:** New acceptance records carry a small, versioned statement that the legacy count parser did not verify suite-count completeness; missing statements on old records mean historical evidence was not assessed. Existing results, identity comparisons, #387 count calculations and the missing-base failure remain unchanged. Project this independent warning beside existing warnings throughout the CLI, API, web and review facts, including D3; do not claim the old parser establishes reporter identity or a complete count.

**Tech Stack:** TypeScript, Node.js, SQLite, Zod, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-unverifiable-acceptance-baseline-design.md`, Correction 1 and Reviews 1–2 (later text takes precedence).

**Plan attribution:** 2026-11-30, Claude, worktree `agent-ac5dbc6072665e6fc`, base `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`; spec edits in this worktree are uncommitted. This is a plan, not implementation approval.

## Global Constraints

- Phase 1 only: do not add a zero gate, reporter detection, count adapter, cache refresh, new recheck, waiver behavior, scheduling, database migration or retention policy.
- Preserve `acceptanceResultOf`, `shortfallOf`, `acceptanceSatisfied`, `relativePasses`, the identity comparisons, existing waiver and D3 rules, and the fail-closed missing-base SHA path. Warning never satisfies a gate.
- `passed` and `passed-relative` remain machine results; warn that count completeness was not verified, never call it a verified full-suite pass. #564 unsupported empty-green remains possible.
- Legacy evidence lacks enough information to distinguish unsupported runner, truncated output and infrastructure failure: do not invent any such diagnosis, zero, runner identity or count. Existing `baselineCount`/`suiteTests` keep their original meaning.
- Keep old records intact; absent new field is `legacy-unassessed` at presentation only. Do not backfill records or reopen done groups. No warning for absent acceptance or explicitly `not-run`/`not-needed` records that did not run a suite; D3 `same-tree` may reference its tip assessment only when both targets match.
- Follow repository Rule 9: each new decision branch has a named mutation shown red in a `git clone --local` copy, never in the shared working tree; log command, base commit and full unfiltered output. Run `npm test` once per final patch set, report selected files and skipped tests exactly; no `test:full` or `verify` absent explicit user request. Do not commit unless separately requested.
- Full validation runs are not piped or filtered. Save output only to a new file in the executing worktree, then read it in full. Use `TMPDIR=/tmp` for the gate if needed by the repo's socket-path constraint.

## Review Focus

- Unknown-looking output with an actual shortfall: existing non-waivable failed result survives (Task 1).
- Known-red `passed-relative` without a trustworthy count: identity outcome survives and review facts qualify its count (Task 3).
- No base SHA: warning cannot manufacture an acceptance (Task 1).
- Old record and D3 same-tree record: historical status stays unchanged and display does not invent a run (Tasks 1–3).
- New persisted field and old strict readers: incompatible mixed-version writers/readers are prevented operationally, not assumed compatible (Task 4).

## File and interface map

- `src/control/groupAcceptanceRecord.ts`: define `SuiteCountAssessmentV1` and `suiteCountNotice` as below; optional `countAssessment` on group and delivered records.
- `src/control/groupAcceptance.ts`, `src/control/deliveredAcceptance.ts`: persist the marker only when the configured suite actually has attempts; carry it from `AcceptanceOutcome` into the group or D3 record. Preserve all decisions and command execution.
- `src/control/webProtocol.ts`: strict `groupSummarySchema` acceptance and delivered acceptance objects accept the optional field; all other strict acceptance copies and activity/brief schemas discovered by search must accept the same shape wherever projected.
- `src/panel/controlViews.ts`: propagate the stored field without removing existing `warning`, evidence or failure information. `src/control/requirementReview.ts`: expose a count notice in `reviewFacts` without changing `relativePasses`.
- `src/commands/domains/verbs.ts`, `src/commands/domains/reads.ts`: show the notice for tip and delivered records, including brief, without replacing current warnings. `web/src/controlTypes.ts`, `web/src/GroupFullSuiteWarning.tsx`, `web/src/ControlGroupView.tsx`, `web/src/BoardView.tsx`, `web/src/ResultsConclusion.tsx`, and the Problems region: render the independent notice wherever those results are displayed; use existing translation resources for English and Chinese.
- Tests: `tests/control/groupAcceptanceFullSuite.test.ts`, `tests/control/deliveredAcceptance.test.ts`, `tests/control/groupAcceptanceGate.test.ts`, `tests/control/requirementReviewRelativePass.test.ts`, `tests/control/requirementReview.test.ts`, `tests/commands/groupShowAcceptance.test.ts`, `tests/commands/groupBrief.test.ts`, `tests/panel` group-view/summary schema tests, and `web/tests/groupFullSuiteWarning.test.tsx`, `web/tests/groupAcceptanceBoard.test.tsx`, `web/tests/resultsConclusion.test.tsx`, plus the existing Problems placement test.

### Task 1: Persist a truthful marker without changing gates

**Files:** Modify `src/control/groupAcceptanceRecord.ts`, `src/control/groupAcceptance.ts`, `src/control/deliveredAcceptance.ts`; test `tests/control/groupAcceptanceFullSuite.test.ts`, `tests/control/deliveredAcceptance.test.ts`, `tests/control/groupAcceptanceGate.test.ts`.

**Interfaces:** Export `type SuiteCountAssessmentV1 = { version: 1; state: "unverified"; reason: "legacy-parser" }`. Add `countAssessment?: SuiteCountAssessmentV1` to `AcceptanceOutcome`, `GroupAcceptance`, and `DeliveredAcceptance`. Export `suiteCountNotice(record: GroupAcceptance | DeliveredAcceptance | null): "unverified" | "legacy-unassessed" | null`. For a new record with actual suite attempts return `unverified`; for a historical group record whose `fullSuite.command` is non-null and `exits.length > 0`, return `legacy-unassessed`; for a historical D3 record with commands but no marker return `legacy-unassessed` (there is insufficient evidence to assert which command was a suite). For not-run/not-needed records return null; D3 same-tree linking belongs to the caller with both current records. No count verdict is inferred.

- [ ] Add tests with a green `true` suite, the existing counted shortfall fixture, a suite that emits no summary, a red pre-existing suite and a timed-out base. Assert identical `result`, `evidence.shortfall`, `acceptanceSatisfied`, baseline caching and exits before/after, and assert the new marker on runs that actually executed the suite. A missing base fixture must still throw/log `acceptance-base-unavailable` and write no acceptance. Check unset, earlier setup failure and no-suite execution do not get a new marker. Assert old records are not rewritten and `suiteCountNotice` returns the above exact values.
- [ ] Run `npx vitest run tests/control/groupAcceptanceFullSuite.test.ts tests/control/deliveredAcceptance.test.ts tests/control/groupAcceptanceGate.test.ts`. Expect new marker/notice assertions to fail while existing gate assertions retain their outcomes.
- [ ] Implement the stated interfaces using actual `suiteExits.length > 0` from `runAcceptance`; carry the marker through both completed records and `classifyDeliveredAcceptance`. Do not change parsing or comparison code. Preserve the marker when existing waiver/test-change code spreads records.
- [ ] Run the same command; expect exit 0 and no skipped tests. In a local clone, independently mutate marker creation, notice legacy fallback and missing-base guard; run the relevant named tests for each mutation and observe a nonzero exit. The missing-base guard mutation must not write outside the clone. Record the three commands and unfiltered outputs for review.

### Task 2: Strict schemas and projections

**Files:** Modify `src/control/webProtocol.ts`, `src/panel/controlViews.ts`, `web/src/controlTypes.ts`; test existing `tests/panel` summary/view schema tests and group activity/brief protocol tests found by `rg 'groupSummarySchema|group-acceptance|delivered-acceptance' tests/panel tests/control`.

**Interfaces:** `countAssessment` is the optional strict Zod object `{ version: z.literal(1), state: z.literal("unverified"), reason: z.literal("legacy-parser") }` on both group and delivered acceptance objects. It remains separate from the existing scalar `warning`; do not add an error code or change `baselineCount` and `identityComparisons` schemas. All public projections that carry either record preserve the same field; old records omit it.

- [ ] Add round-trip tests for old and new group and delivered records through group summary, group view, brief and activity projections. Assert both existing `full-suite-flaky` warning and the marker survive together, extra keys/unknown versions fail strict parsing, and legacy missing fields parse. Exercise actual API projection, not only the Zod object in isolation.
- [ ] Run `npx vitest run tests/panel/projectGroupScope.test.ts tests/panel/groupProblemVisible.test.ts tests/control/deliveredAcceptance.test.ts tests/commands/groupBrief.test.ts`. Put the new round-trip assertions in these existing files; expect failures on new marker projection or strict parsing.
- [ ] Add the shared schema and matching TypeScript field; inspect every occurrence with `rg -n 'acceptance: z\\.object|deliveredAcceptance: z\\.object|groupSummarySchema|group-acceptance|delivered-acceptance' src/control/webProtocol.ts src/panel` and update each actual record-carrying schema and projection. Do not alter independent flow-template acceptance schema.
- [ ] Rerun the same explicit test paths and `npm run typecheck`; expect exit 0. In the clone remove the delivered schema field and separately drop marker projection, and show the respective round-trip tests red.

### Task 3: Human and review surfaces

**Files:** Modify CLI, review and web files listed in the file map and the existing English/Chinese translation resources. Test the listed CLI, review, web and placement files.

**Interfaces:** `suiteCountNotice` is the sole source of notice classification. Exact English copy: `Suite test-count completeness was not verified.` For historical records: `Historical suite test-count evidence was not assessed.` Chinese translations must express the same distinction. Show the suite command when actually recorded; for an old D3 record without one say only that its count evidence was not assessed. Keep the original result, shortfall, identity and flaky warnings visible alongside the notice. Use the matching current `(tip, commit)` when showing D3 and attach same-tree tip information only to the matching tip.

- [ ] Add CLI show/brief tests for new and legacy records; add `reviewFacts` and `relativePasses` test with an actual red `passed-relative` suite and unknown count, asserting unchanged relative pass plus the unverified fact. Add D3 new/legacy/same-tree tests and ensure a stale delivered record is not presented as current.
- [ ] Add web tests for Results, Problems and Board rendering the notice alongside an existing failure/flaky warning, in English and Chinese; include archived historical record and no-suite/no-run cases. Ensure the text is an advisory, not a blocker or a new user action.
- [ ] Run `npx vitest run tests/commands/groupShowAcceptance.test.ts tests/commands/groupBrief.test.ts tests/control/requirementReviewRelativePass.test.ts tests/control/requirementReview.test.ts` and `npm exec --workspace web -- vitest run tests/groupFullSuiteWarning.test.tsx tests/groupAcceptanceBoard.test.tsx tests/resultsConclusion.test.tsx tests/groupAcceptancePlacement.test.tsx`. Expect missing-copy failures; if workspace configuration requires a different invocation, use the project's actual web test command and record it.
- [ ] Implement notices at each surface; keep existing warnings rather than overloading `fullSuiteWarning`'s single string. In review facts report only the stored status and the notice; do not alter `relativePasses` return values or the reviewer verdict.
- [ ] Repeat both test commands, expecting exit 0 with any skips explicitly reported. In the clone separately remove the `passed-relative` notice, D3 notice and one Board/Results notice; each corresponding test must go red.

### Task 4: Mixed-version admission and final gate

**Files:** Modify only existing deployment/version admission and its tests if an enforceable mechanism exists; identify it by inspecting panel startup, worker registration and web bundle/version checks. The spec requires enforcement; a new feature flag that old workers ignore is not enforcement.

**Interfaces:** Phase 1 writes and exposes `countAssessment` only once every active writer and strict reader is known compatible. The implementation must define a concrete shared capability or exclusive maintenance cutover that old processes cannot bypass. Since the current source has not established such a mechanism, implementation is blocked here until an enforceable design exists; do not emit new fields, claim compatibility, or ship a partial gate. A fallback is a coordinated offline upgrade with all old worker/panel processes stopped and old web clients prevented from reading the new wire payload; document and test how stale browsers are refused or updated before enabling writes. Rollback must likewise prevent old readers/writers against new records; database backup/restore or downgrade migration is not presumed safe.

- [ ] Inventory old panel/worker and web reader behavior using isolated fixtures built from the pre-change commit. Add integration tests proving old strict reader rejection is detected, old writer cannot write after activation, stale web is blocked/refreshed, and new reader accepts old and new records. Test restart and rollback admission. If no enforceable cutover can be demonstrated, mark deployment blocked and report it rather than weaken the contract.
- [ ] Verify an old group record is not silently rewritten and all named UI/API/review consumers remain available after the accepted cutover. Prove no new field is emitted while incompatible participants can access the store or API.
- [ ] Run `TMPDIR=/tmp npm test` on the final patch set, with output captured in a new worktree-local file and read completely. Record exit status, selected tests, skips and tree commit; report a zero-selection result as such, not as a green gate. Run `git diff --check`. Do not run a full or release gate without an explicit request.

## Self-review and deferred work

Coverage: Task 1 owns evidence, old gate invariance and legacy records; Task 2 owns strict schemas/projections; Task 3 owns CLI, Results, Problems, Board and review including red relative passes; Task 4 owns mixed versions and final validation. Interfaces use the same `countAssessment` shape throughout. Existing warning and the new notice are independent so flaky/shortfall evidence is not hidden.

The compatibility mechanism is an explicit unresolved deployment blocker, not a claim that offline cutover or stale-browser rejection already exists. Phase 2's trustworthy adapters, zero enforcement, assessment-bound decisions, recheck/refresh, D3 race handling, retention and archived diagnostics are intentionally excluded. First-stage delivery does not resolve unsupported empty-green #564.
