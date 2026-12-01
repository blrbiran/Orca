# Test outcomes across runners, and flaky tests judged by evidence (#508 #527 #539 #543 #558 #564)

> 2026-12-02 · Orca · status: **V1-a and V1-b implemented on branch `docs/test-outcomes-flaky-spec`; V1-c (ccloop) proposed**
> · written by a sub-agent of the Orca session that asked for it, based on `docs(handoff): record session eea3b4cf -- #542
> #548, the small-fix batch, ccmem pi/omp phase 1, and what waits for the human`. Orca pins ccloop `cf4f9b4`
> (`package.json:40`); ccloop lines were read at ccloop `main` `3d78bef`, whose `src/` equals the pin
> (`git diff --stat cf4f9b4 HEAD -- src` is empty).
>
> The human asked for a design from scratch, setting aside the #383 ruling ("flaky is a label, not a pass") and the #539
> ruling (no persistent known-flaky declaration; per-run `accept-attempt --accept-red`), with the goal: overall optimal,
> minimal technical debt, **no deliberate human intervention**. §9 lists where this differs from those rulings.
>
> The first draft (commit `docs(spec): test outcomes across runners, and flaky tests judged by evidence …`) proposed
> targeted per-file re-runs, an injected machine reporter and a per-project observation ledger. Independent review round 1
> (end of this file) found three blockers and cut v1 to the minimum; **the body below is that minimal v1**, rewritten in
> place (not yet on main). The deferred parts are in §10.
>
> §1–§8 are Orca's. **§8.C is a proposal to ccloop** (Orca CLAUDE.md Rule 16): ccloop has its own rules — Rule 15 (add,
> don't change an existing criterion), Rule 13 (merge/push by the human), Rule 18 (nobody announces a ruling for the human).

## 0. Summary

1. **Outcome identity across runners (V1-a).** The user's check command runs unchanged; its exit is the first
   observation. Failing tests are read from the runner's **default** output in four dialects — node:test TAP, vitest,
   jest, pytest — each reconciled with the runner's own counts. A red block is `complete` only when it names ≥ 1 test, the
   distinct named tests equal the runner's failure count, and the runner reports no non-test error. Anything else is
   `ambiguous`; no summary is `unsupported`.
2. **Flaky reds by evidence (V1-b).** A judged check whose first run is red is re-run **whole and unchanged**, up to twice,
   each with the full time bound. It passes only when a re-run exits 0 **and** no failing test any run named is in a file
   the change touched (and the change touched no test support), **and**, when some red run's tests could not be read, the
   change touched no test or support file at all. Otherwise today's verdict stands, with a named reason.
3. **Where it applies (V1-b).** Group acceptance (union checks and the full suite; delivered acceptance when it has a
   base), the post-merge check and accept-attempt. The change is the group's diff from its base at group level, and the
   **task's own diff** (its attempt base → attempt commit) at task level. Base runs, setup commands, the reproduce-first
   check, the integration check and the landing watch are **not** judged.
4. **One rule, two places, later (V1-c).** The judgment is a self-contained module (`src/control/testOutcomes.ts`, Node
   built-ins only) so ccloop's in-run verifier can use the same code; until then ccloop still spends an agent attempt on a
   flake (§8.C).

## 1. Problem, with evidence

### 1.1 Outcome identity understood only node:test

At the base of this branch: failure names came from `parseFailureSummary` (`src/control/failureNames.ts:29`; `not ok`/`✖`
lines only); identities from `failureIdentitiesOf(output, "node-test-tap-v1", cwd)` (then
`src/control/acceptanceFailureIdentity.ts:207`), `unsupported` without a `TAP version` line (`:129`); test counts from
`# tests N` (`src/control/checkCommand.ts:58-61`, `src/control/groupAcceptance.ts:579-582`). So for a vitest/jest/pytest
repository every red was `non-comparable` (`groupAcceptance.ts:469`, `:481`) and the suite count `unverified`
(`src/control/groupAcceptanceRecord.ts:272`, `:288`): the #508/#527/#543/#558/#564 fixes were inert there.

### 1.2 Flaky reds were expensive and needed a person

- ccloop retries the whole agent attempt on a red required check: `safeToRetry: checkFailureRetryable`
  (`ccloop src/controller/runLoop.ts:249-256`), true on the lineage's first attempt (`runLoop.ts:2510`), `retryable` in
  `evaluateStopDecision` (`src/stop/stopController.ts:93`), re-plan at `runLoop.ts:2624`. #539's attempt 1 used 1,475,068
  tokens (ledger `orca_archived_files/issue-20261023.md`, Issue 539).
- Group acceptance failed a flake whose base run happened to be green: `new-failure` (`groupAcceptance.ts:545-549`),
  `base-green` (`:483-484`), any reason ⇒ `failed` (`:233-234`).
- Red-then-green was failed by design: the suite's fixed second run (`:426-438`) set `fullSuite.flaky` (`:352`) but the red
  attempt still counted (#543, the #383 ruling).
- The comparison key included the diagnostic (`acceptanceFailureIdentity.ts:150`), so a flaky test failing with a
  different message at base and tip was `new-failure`.
- The exits were all a person's: `preexisting-failure … relative`, `waive-acceptance`, `accept-attempt --accept-red`.

## 2. Principles

- **P1** The user's command runs byte-for-byte; Orca never changes its arguments, environment or reporter.
- **P2** Only evidence from this tree decides: a pass needs a re-run of the unchanged command to exit 0. No declaration, no
  history.
- **P3** A test the change owns must be deterministic: an intermittent failure in a file the change touched (or with test
  support touched) is rejected and named.
- **P4** Unknown is not green: unreadable output passes on a green re-run only if the change touched no test file.
- **P5** Code decides (Rule 5).

## 3. V1-a — reading outcomes from default output

Module: `src/control/testOutcomes.ts` (imports `node:crypto`, `node:fs`, `node:path` only; pinned by a test).

| dialect | failing test lines | runner counts | non-test errors that make a red `ambiguous` |
|---|---|---|---|
| node:test TAP | `not ok` with `# Subtest:` nesting and `location:` (the #508 parser, moved verbatim) | `# fail N`, `# tests N` | a failure without a diagnostic (as before) |
| vitest default | ` FAIL  <file> > <suite> > <test>` | `Tests  F failed \| … (T)`, `Test Files  F failed …` | `Errors  N error(s)`; a ` FAIL  <file> [ <file> ]` suite line; failed files ≠ files of named tests |
| jest default | `FAIL <file>` then `  ● <suite> › <test>` (deduplicated) | `Tests: F failed, … T total`, `Test Suites: F failed` | `● Test suite failed to run`; `Jest: … threshold` (coverage); failed suites ≠ files of named tests |
| pytest default | `FAILED <file>::<Class>::<test> - msg` (short summary) | final `== … in Xs ==` line | any `error(s)` in it, or an `ERROR ` line |

- A block is `complete` iff the distinct named tests (by `testIdKey` = sha256(file, testPath)) equal the runner's failure
  count and no non-test error appears; a red run that names 0 tests is treated as unreadable by every consumer (as
  `groupAcceptance.ts:469` and `checkCommand.ts:94` already did). Two non-TAP dialects in one output are `ambiguous`.
- For vitest, jest and pytest the identity's file must exist in the tree; the TAP reader keeps #508's rule (a missing file
  is still a path) so no existing criterion changes.
- `tests` (for #564) is each block's own total; TAP keeps "the last `# tests N`".
- Display names: `parseFailureSummary` as before; when it finds none (vitest/jest/pytest), the parsed identities rendered
  `file > suite > test`.
- **Comparison key.** Base vs tip comparison is by `testIdKey` (file and test path), no longer by the stored key that
  includes the diagnostic hash; the diagnostic hash stays in records for display. New dialects hash the first message line,
  normalized like TAP's, so the stored shape (`diagnosticHash`, non-null) is unchanged.
- **Reporter literal.** The stored key family stays `"node-test-tap-v1"` (it now means "Orca's identity parse v1" for all
  four dialects). This deviates from review item 15 (rebuild the two tables): with the literal unchanged no `CHECK` needs
  widening, so the rebuild would be cosmetic and would bump the control schema; the rename is listed in §10.
- **Fixtures** (`tests/fixtures/test-outcomes/<case>/`): real outputs captured on 2026-12-02 by running each runner on a
  throwaway project in the session scratchpad — vitest 3.2.7, jest 30.5.2, pytest 7.1.2 (the pytest available on this
  machine; pytest 8 not captured), node 22.23.4 — with `oracle.json` written from **the same run's machine report**
  (vitest/jest `--json`, pytest `--junitxml`, node `--test-reporter=junit`) by a script, not by the parser. Cases: a
  failing run per runner; vitest failed suite and unhandled error; jest suite-failed-to-run and coverage threshold; pytest
  collection error. Two oracle facts are not in the machine report and are marked `runnerSignalNotInReport` (vitest's
  unhandled-error count, jest's coverage threshold line). node's junit names no file, so for node the oracle checks test
  paths and the file's presence in the tree.

## 4. V1-b — whole re-runs and the verdict

`runCheckObserved(cwd, command, timeoutMs, as, signal, judge?)` in `checkCommand.ts`; `runCheckRecorded` returns its
`answer`. `judge = { changedPaths(): Promise<paths> }`, read only after a re-run exited 0.

1. Run 0 = the command as written (an exact `a || a` still runs as its two branches, `fullSuiteRecognition.ts:39`, so
   `a || a` is one run whose exit is the second branch's). Green ⇒ done; no new field on the answer.
2. Red and judged ⇒ re-run the unchanged command, stopping at the first exit 0, at most `WHOLE_RERUNS = 2`, each with the
   full `timeoutMs`.
3. `judgeObservations` (pure) classifies:

| runs | change | verdict | classification |
|---|---|---|---|
| red, red, red | — | fail | `consistent` → today's comparison with the base |
| red, …, a re-run timed out, none green | — | fail | `unobserved` → today's comparison with the base |
| red, …, green | a named failing test is in a changed file, **or** a changed path is test support | fail | `intermittent-introduced` |
| red, …, green | some red run unreadable, and a changed path is a test or support file | fail | `intermittent-unidentified-touched` |
| red, …, green | some red run unreadable, no test/support file changed | **pass** | `intermittent-unidentified` |
| red, …, green | every red run named its tests, none owned | **pass** | `intermittent` |
| red, …, green | the change's paths could not be read | fail | `ownership-unavailable` |

   The identity set is the union over every red run, so an owned test red only in a re-run still makes it introduced.
   Test files: `*.test.*`, `*.spec.*`, `*_test.go`, `test_*.py`, `*_test.py`, anything under `test/`, `tests/`,
   `__tests__/`, `spec/`. Test support: non-test files under those directories, `conftest.py`, `*.setup.*`,
   `{vitest,jest,pytest}.config.*`, `pytest.ini`.
4. The answer keeps `exit` = run 0's exit and gains `verdict` and `judgment {classification, exits, tests, owned?,
   touchedTestFiles?}` only when judged and run 0 was red. Every site reads `checkPassed(answer)` (verdict, else exit).

### 4.1 Sites

| site | judged? | change | what it reads / records |
|---|---|---|---|
| group acceptance union checks and full suite (`runAcceptance`) | yes, when the base is known | `git diff --name-only <group base> HEAD` in the scratch tree | `failure` only on a failed verdict; one `commands` entry per run; passed-intermittent checks go to `record.intermittent` and are not red; `intermittent-introduced`/`-unidentified-touched` become the comparison `reason` with no base run; comparison by `testIdKey` |
| delivered acceptance (same runner) | when its base is not null | as above | `deliveredAcceptance.intermittent` |
| post-merge (`driverLanding.ts`, `runCheckSequence`) | checks only, not setup | the task's own attempt: `drive.base → drive.attemptSha` | the sequence goes on after an intermittent pass; record `intermittent`; the block reason gets a judgment clause |
| accept-attempt (`acceptAttemptDriver.ts`) | checks only | the task's own attempt | `checkPassed` decides; `acceptedRed` lists only failed verdicts |
| base runs, base check, suite baseline, setup, reproduce-first, integration check, landing watch | no | — | unchanged: raw exit and run-0 identities |

Integration check and landing watch stay exit-only because neither has a single change to own: the integration check runs a
target after several groups merged, and the landing watch is informational (`landingWatch.ts:100`).

### 4.2 Removed

The suite's fixed confirmation run and tester #383's `reported` rule (`groupAcceptance.ts:335-339`, `:352`, `:426-438` at
the base of this branch). `fullSuite.flaky` now means "a re-run was green after a red first run"; `fullSuite.exits` holds
the first run and the re-runs (wire `max(3)`). `fullSuiteWarning`'s `full-suite-reported-flaky` branch stays for records
written before this change. The suite count (#564) is the deciding run's count when it passed, else the smallest count any
run printed.

### 4.3 Who handles each rejection

| rejection | goes back to an agent automatically? |
|---|---|
| group acceptance `intermittent-introduced` / `-unidentified-touched` / `consistent` | yes: a failed acceptance opens the requirement review (`requirementReview.ts:403`), whose prompt now names the intermittent test and says to make it deterministic; its automatic fix rounds are bounded, then a person |
| post-merge `intermittent-introduced` | no: the run blocks at D and needs `orca recovery retry` (`postMergeBlockReason` in `driverLanding.ts`), as any post-merge red does. Using the task's own diff means a sibling task's flaky test no longer blocks it |
| accept-attempt | n/a: started by a person |
| ccloop in-run required check (V1-c not done) | yes, and that is the cost v1 does not remove: ccloop spends an agent attempt on a flake |

"No human" therefore holds in v1 for a flake in a test the change does not own, at every judged Orca site. For an owned
flaky test it holds at group acceptance (an agent fixes it via review-fix) but not at post-merge, and not in ccloop until
V1-c.

## 5. What a person sees

- `group show`/`brief`: `intermittent (not counted): <command> — exits 1, 0; failing tests, none in a file this group
  changed: <tests>`; a rejection prints its reason text (`intermittent-introduced`: "red, then green on a re-run, but a
  failing test is in a file this group changed … make it deterministic").
- The review prompt: an intermittent pass is "not counted against acceptance … information, not a defect of this change";
  an owned one says "the fix is to make that test deterministic, not to retry it".
- Board: the two new reasons have en/zh strings (`web/src/locales/{en,zh}.ts`).

## 6. Contract with ccloop

No change in v1. V1-c is §8.C.

## 7. Cost

Not measured (Rule 14). By construction: a green check costs nothing more; a red judged check costs at most two more runs
of the same command, each within its existing bound — the removed fixed confirmation run plus one.

## 8. Slicing

- **V1-a** (done on this branch): `testOutcomes.ts` parsers, fixtures, `parseTestOutcomes` in `executeCheck`, `testIdKey`
  comparison.
- **V1-b** (done on this branch): `runCheckObserved`, `judgeObservations`, the sites of §4.1, record/wire/view fields, the
  removals of §4.2.
- **V1-c** (ccloop, separate): §8.C.

### 8.C Proposal to ccloop (V1-c; needs ccloop's acceptance)

- **Module born in ccloop.** `testOutcomes.ts` moves verbatim into ccloop, exported as `ccloop/test-outcomes`; ccloop's
  `package.json` gains an `exports` map that also exports `./package.json` (Orca resolves it, `src/control/ccloopBin.ts:31`).
  Orca repins and imports it, deleting its copy (criterion: `test ! -e src/control/testOutcomes.ts`).
- **Opt-in.** Contract `verification.intermittentChecks?: "rerun-v1"`; absent ⇒ byte-identical (no existing ccloop
  criterion changes). Orca sets it only after the repin, in all three contract mirrors (`src/scheduler/planFile.ts:241`,
  `src/scheduler/loopPlans.ts:150`, `:210`).
- **Rule.** In `runRequiredChecks` (`runLoop.ts:216-266`): a red check is re-run whole up to twice; ownership is
  `git diff --name-only <run base>` plus `git ls-files --others --exclude-standard` (verification runs before the attempt
  commit, `runLoop.ts:316` vs `:590`/`:640`), never the agent-reported `execution.changedFiles`. The run base is the
  `initializedBase` (`runLoop.ts:1996`), persisted on the run state because later attempts start from earlier commits
  (`runLoop.ts:2002`). Category and `safeToRetry` unchanged; an introduced flake adds one evidence line. ccloop has no
  per-check timeout (`runLoop.ts:236-240`), so a re-run is bounded only by the phase timeout — to be settled in C's plan.
- **Output.** Optional `checkOutcomes` in `verify.json`, **stripped before** the strict `verificationSchema` parse
  (`src/runtime/codex/protocol.ts:35`; `verifySavedResult.ts:149`, `:175`) like `tokenUsage`/`usageEvidence`/`modelUsage`.
- **Criteria.** Without the field a red check spawns exactly once and `verify.json` has no `checkOutcomes` key (byte
  compare; mutation: default to `rerun-v1`); with it, a first-run-only flake is approved with `attemptsUsed === 1`; a new
  untracked intermittent test is `intermittent-introduced`; saved-result recovery reads a `verify.json` with the field.

## 9. Where this differs from past rulings

- **#383 (2026-11-20).** Changed: a red first run followed by a green whole re-run **passes** when no failing test is owned
  by the change. #383 kept such a suite failed, and so did the code at the base of this branch (`groupAcceptance.ts:226`,
  `:426-438`). **This is a deliberate loosening the owner chose for "no human intervention": a production-code race the
  change introduces, which makes an unchanged test fail on run 0 and pass on a re-run, was rejected before and now
  passes** — recorded as `intermittent` and shown to the reviewer, but passed. Ownership does not catch it (the test file is
  unchanged), and a base re-run would not cheaply close it either (a race that fires 30% of the time passes a few base runs
  as often as the flake it imitates). The task-run reports `reported` counted no longer matter.
- **#539 Revision 4 (2026-12-01).** Agreed: no declaration of any kind. Changed: a flake in a test the change does not own
  needs no person; `--accept-red` stays as the manual exit for a consistent red. #539's own task (a new test asserting a
  flaky count) is now `intermittent-introduced`: the test itself must be deterministic.
- **#508's comparison** (behaviour, not a ruling): by `testIdKey`, not the diagnostic-including key.
- **#580/#536**: `npm test || npm test` still works; it is no longer needed to absorb a flake.

## 10. Deferred, with the reason

- Targeted per-file re-runs and reporter injection (review S6: command construction across dirs/globs, flag arity, jest
  regex and vitest substring positionals, package-manager `--` forwarding, `pnpm -r`, watch modes, and Orca's and ccloop's
  own `npm test` = `scripts/test-affected.mjs` make it fragile).
- The per-project `test_observations` ledger (the record fields carry the same facts per group; a project view can read
  them later).
- Base re-runs to attribute a not-owned intermittent (§9: they do not cheaply close the race hole).
- Renaming the `"node-test-tap-v1"` key family and rebuilding the two baseline tables (cosmetic; §3).
- node:test's spec reporter, and vitest workspace `|project|` prefixes (the latter are `ambiguous` today because no file
  exists under that name).

## 11. Acceptance criteria (implemented; each with its deleting mutation, run in a `git clone --local` copy)

The mutation table with observed results is in the plan (`docs/superpowers/plans/2026-12-02-test-outcomes-and-flaky.md`).

1. Every fixture parses to its oracle (the machine report of the same run): `tests/control/testOutcomes.test.ts`.
2. One named failure removed, or one spurious failure added, is `ambiguous` for each runner.
3. A vitest/jest/pytest identity whose file is not in the tree is `ambiguous`.
4. Red in every run ⇒ `consistent`, fail; a timed-out re-run ⇒ `unobserved`; a green re-run with nothing owned ⇒
   `intermittent`, pass after exactly two runs; owned ⇒ `intermittent-introduced` (also when the owned test was red only in
   a re-run); unreadable ⇒ passes only with no test file touched; unreadable change ⇒ `ownership-unavailable`
   (`tests/control/checkJudge.test.ts`).
5. Without a judge, or with a green first run, one run and no new field.
6. A sequence never re-runs setup and goes on after an intermittent pass.
7. Group acceptance: the #508 shape (red once at tip, base green) passes with `intermittent` and no comparison; the same
   flake in a test file the group added fails `intermittent-introduced` with no base identity run
   (`tests/control/groupAcceptanceJudged.test.ts`).
8. The module imports only Node built-ins.

## Revision 1 — review round 1 (2026-12-02; independent reviewer; controller adopted the minimal v1)

Each item and how this revision resolves it. The controller adopted the reviewer's minimal V1 and deferred targeted
re-runs, the ledger and base re-runs.

- **B1 zero-identity reds.** Resolved: a red is `complete` only with ≥ 1 named test, equal to the runner's count, and no
  non-test error (§3 table); a pass additionally needs a whole re-run of the unchanged command to exit 0 (§4), so a
  coverage or lint red stays red. Fixtures: vitest failed suite and unhandled error, jest suite-failed-to-run and coverage
  threshold, pytest collection error.
- **B2 ccloop ownership from git incl. untracked, against a persisted run base.** Adopted in §8.C; the wrong
  `worktreeManager.ts:145` citation is gone.
- **B3 verdict at exit-only sites.** Resolved: `verdict` + `judgment` on `CheckFailure`, `exit` stays run 0's, and §4.1
  lists each site's read and record change; integration and landing watch are explicitly not judged.
- **S4 counts.** Resolved: re-runs are whole runs, and a pass is counted from the deciding run (§4.2).
- **S5 time.** Resolved: each re-run gets the full bound; a timed-out re-run is `unobserved`, today's verdict under its own
  label.
- **S6 targeted re-runs.** Dropped from v1 (§10).
- **S7** (a) §9 states the loosening; (b) test support counts for ownership; (c) residual risk stated (§9); (d) post-merge
  and accept-attempt use the task's own diff.
- **S8** `intermittent-unidentified` (pass) vs `intermittent-unidentified-touched` (fail, lists the touched files); test
  files defined in code, including `_test.go` and top-level `test_*.py`.
- **S9** base runs are not judged (§4.1).
- **S10** readers updated: `fullSuiteWarning` keeps the legacy branch; the review prompt's flaky/intermittent wording;
  `fullSuite.exits` `max(3)`.
- **S11** `checkOutcomes` stripped before the strict parse (§8.C).
- **S12** module born in ccloop with `./package.json` exported; three contract mirrors named (§8.C).
- **S13** the identity set is the union over all runs; an owned identity red in any run ⇒ introduced.
- **S14** parser details: `|project|` prefix ⇒ ambiguous; jest's stderr is in the parsed text; ` › `/` > ` split the path
  (a test name containing them is split too — none of the captured fixtures does); jest warnings skipped and repeats
  deduplicated; pytest `error(s)` and `ERROR` lines; `-rN` ⇒ no `FAILED` lines ⇒ ambiguous; OSC 8 stripped; identity files
  must exist (not for TAP, §3); `diagnosticHash` kept non-null by hashing the first message line instead of making it
  optional.
- **S15** deviates: no table rebuild in v1 (§3, §10).
- **S16** criteria: removal **and** addition fixtures; oracle from the same run's machine report; zero-identity, coverage,
  timeout, base-not-judged, owned-in-re-run and both unidentified branches covered.
- **S17** §4.3.
- **N18–21** runner versions are the ones captured (§3); "as today" on the environment holds (re-runs go through the same
  `executeCheck`, `ORCA_DISPATCHED_RUN` and the person dir included); the `a || a` interplay is stated (§4 step 1); the old
  §4.3 citation is gone with the section.
