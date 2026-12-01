# Plan: test outcomes across runners, and flaky reds judged by whole re-runs (V1-a, V1-b; V1-c follow-up)

Sub-agent of the Orca session that asked for it (Claude Opus 5.5), 2026-12-02, branch `docs/test-outcomes-flaky-spec`
off `main` at `73538311`. Design: `docs/superpowers/specs/2026-12-02-test-outcomes-across-runners-and-flaky-design.md`
(minimal v1 body + "Revision 1 — review round 1"; the controller adopted the reviewer's minimal V1).

Success criterion (Rule 4): `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/claude-ccloop-pin-1202/dist/cli.js npm test` exits 0
on the branch's final tree, and every mutation in the table below is observed red in its own `git clone --local` copy,
with the worktree's `git diff` and `git diff --cached` at 0 bytes afterwards.

## Readings decided here (Rule 1, reversible)

- **No table rebuild** (deviates from review S15): the stored key family keeps the literal `"node-test-tap-v1"`; with it
  unchanged no SQL `CHECK` needs widening, so the rebuild would only rename. Recorded in spec §3/§10.
- **`diagnosticHash` stays required**: vitest/jest/pytest identities hash their first message line (normalized as TAP's),
  so no wire or column becomes optional.
- **The file-must-exist rule applies to vitest/jest/pytest only**: the TAP reader's existing criteria use paths that do not
  exist, and changing them is not needed for v1.
- **Integration check and landing watch are not judged** (no single change to own).
- **Existing criteria rewritten** (the human set #383 aside): `groupAcceptanceFullSuite.test.ts`'s #383 cases and "an
  unsupported red suite is not excused by a green retry" encoded the removed rule; each rewritten case says which spec
  section it now encodes.

## Tasks

1. **V1-a parsers.** Capture fixtures (scratchpad projects; vitest 3.2.7, jest 30.5.2, pytest 7.1.2, node 22.23.4; oracle
   from the same run's machine report via `scratchpad/tools/extract.py`). `src/control/testOutcomes.ts`: move the TAP
   parser verbatim from `acceptanceFailureIdentity.ts` (which re-exports it), add the three dialects, `parseTestOutcomes`,
   `testIdKey`, `isTestPath`, `isTestSupportPath`. `executeCheck` uses `parseTestOutcomes`. Comparison by `testIdKey`.
   Test: `tests/control/testOutcomes.test.ts`.
2. **V1-b judgment.** `judgeObservations` (pure) in the module; `runCheckObserved` / `checkPassed` / `judgmentLine` /
   `intermittentOf` / `taskChangeJudge` in `checkCommand.ts`; `runCheckSequence(…, judge?)`. Test:
   `tests/control/checkJudge.test.ts` (real `node --test` flakes driven by a counter file).
3. **Sites.** `runAcceptance` (union + suite; removal of the fixed confirmation run and `reported`); delivered acceptance
   carries `intermittent`; post-merge and accept-attempt judged with the task's own diff. Records: `GroupAcceptance.
   intermittent`, `DeliveredAcceptance.intermittent`, `PostMergeCheckRecord.intermittent`; comparison reasons
   `intermittent-introduced`, `intermittent-unidentified-touched`; `fullSuite.exits` `max(3)`. Wire (`webProtocol.ts`),
   drive record (`driveRecord.ts`), web types and en/zh strings. Test: `tests/control/groupAcceptanceJudged.test.ts`.
4. **Views.** CLI `intermittent (not counted)` line and reason texts (`verbs.ts`); review prompt lines
   (`requirementReview.ts`).
5. **Existing criteria** updated where they encoded #383 (see Readings).
6. **Gate and mutations** (below).

## V1-c — ccloop follow-up (not in this step)

Spec §8.C. In ccloop, on its own branch and under its own rules: (1) add `src/testOutcomes.ts` (this file, verbatim) with
the fixture suite and an `exports` map exporting `./test-outcomes` and `./package.json`; (2) opt-in contract field
`verification.intermittentChecks: "rerun-v1"`; `runRequiredChecks` re-runs a red check whole up to twice, ownership from
`git diff --name-only <persisted initializedBase>` plus untracked files; (3) optional `verify.json.checkOutcomes`,
stripped before the strict `verificationSchema` parse; (4) criteria: no field ⇒ one spawn and no key (byte compare),
first-run-only flake ⇒ approved with `attemptsUsed === 1`, untracked new intermittent test ⇒ introduced, saved-result
recovery reads the field. Then Orca: repin, set the field in `planFile.ts:241` and `loopPlans.ts:150`/`:210`, import
`ccloop/test-outcomes`, delete `src/control/testOutcomes.ts`. Needs the human for ccloop's merge and push and the repin.

## Gate (measured on the tree of `fix(control): close three gaps the mutations found …`)

Command: `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/claude-ccloop-pin-1202/dist/cli.js npm test > gate3.log 2>&1` (the pin
build is a checkout of `cf4f9b4`). Result, copied from its output: 114 test files selected (93 root, 21 web); root 93/93
files, 873/873 tests; web 21/21 files, 246/246 tests; 0 skipped; exit 0; **50 files deferred to `npm run test:full`**
(listed by name in the gate's output). Load at start 61.61, at end 35.97 (the gate's own `uptime`).

Of the 50 deferred, these 11 were run separately on the same tree (`node_modules/.bin/vitest run …`, same env): 
`driverPostMergeCheck`, `groupAcceptanceCommands`, `groupAcceptanceBranchMissing`, `requirementReviewAcceptanceGate`,
`workBranchMissingPasses`, `deliveredAcceptance`, `acceptAttemptLanding`, `landingWatch`, `debugRepro`,
`preexistingFailure`, `acceptanceTestChangesE2E` — 11/11 files, 131/131 tests, exit 0. **The other 39 deferred files were
not run** (full gate is for release, Rule 18). An earlier run of `acceptanceFailureIdentity.test.ts` red once on
"shares one timeout budget across retry branches" (`timeout 999 ms` on the first branch) at load average 123; it passed
when re-run alone (rerun, not a gate) and in both gates.

## Mutations (each in `git clone --local` → `/tmp/claude-mut-flaky-1`, one edit, target files run, edit restored)

Runner: `scratchpad/tools/mutate.py` (exact old/new strings; refuses an edit that is not unique). After every run the
clone's `git diff` and `git diff --cached` were 0 bytes. M1–M23 ran on the tree of `test(control): the judged sites …`;
M4, M13 (redefined) and M24 were re-run on the final tree after their gaps were fixed. The worktree was never mutated.

| # | mutation (deleting edit) | target tests | result |
|---|---|---|---|
| M1 | vitest: drop "named tests == runner's failure count" | testOutcomes | red (2) |
| M2 | vitest: ignore `Errors N` | testOutcomes | red (1) |
| M3 | jest: ignore the coverage-threshold line | testOutcomes | red (1) |
| M4 | jest: ignore `● Test suite failed to run` | testOutcomes | **survived first** (the suite-count guard also caught the fixture); a derived case with the counts agreeing was added → red (1) |
| M5 | pytest: ignore `error(s)` | testOutcomes | red (1) |
| M6 | identity file need not exist | testOutcomes | red (1) |
| M7 | two non-TAP dialects allowed | testOutcomes | red (1) |
| M8 | ownership by file dropped | testOutcomes, checkJudge, groupAcceptanceJudged, driverPostMergeRecord | red (5) |
| M9 | test support ignored | testOutcomes | red (1) |
| M10 | unreadable + touched branch removed | testOutcomes, checkJudge, groupAcceptanceJudged | red (3) |
| M11 | identities from run 0 only | testOutcomes, checkJudge | red (1) |
| M12 | no whole re-runs (`WHOLE_RERUNS = 0`) | checkJudge, groupAcceptanceJudged | red (11) |
| M13 | first version: "run 0's green counts" **survived** — the condition was dead (run 0 is never green when judged), so it was removed and the precondition documented; redefined: "a green re-run not required" | testOutcomes, checkJudge | red (5) |
| M14 | unknown ownership treated as none | testOutcomes, checkJudge | red (2) |
| M15 | acceptance ignores the verdict | groupAcceptanceJudged | red (1) |
| M16 | acceptance drops the judged reason | groupAcceptanceJudged | red (2) |
| M17 | base compared by the diagnostic-including key | groupAcceptanceJudged | red (1) |
| M18 | acceptance judge not passed | groupAcceptanceJudged | red (3) |
| M19 | post-merge ownership from the whole merged tree, not the task's diff | driverPostMergeRecord | red (1) |
| M20 | post-merge judge not passed | driverPostMergeRecord | red (3) |
| M21 | accept-attempt judge not passed | acceptAttemptAcceptRed | red (1) |
| M22 | setup judged in a sequence | checkJudge | red (1) |
| M23 | `intermittent` not written to the acceptance record | groupAcceptanceJudged | red (1) |
| M24 | the module imports an Orca file (bare `import`) | testOutcomes | **survived first** (the guard's regex missed bare imports); regex fixed → red (1) |
