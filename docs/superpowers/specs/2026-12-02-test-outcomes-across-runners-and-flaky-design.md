# Test outcomes across runners, and flaky tests judged by evidence (#508 #527 #539 #543 #558 #564)

> 2026-12-02 · Orca · status: **proposed** (not implemented) · written by a sub-agent of the Orca session that asked for it,
> on branch `docs/test-outcomes-flaky-spec`, based on `docs(handoff): record session eea3b4cf -- #542 #548, the small-fix
> batch, ccmem pi/omp phase 1, and what waits for the human`. Orca pins ccloop `cf4f9b4` (`package.json:40`); every ccloop
> line cited below was read at ccloop `main` `3d78bef`, whose `src/` is identical to the pin (`git diff --stat cf4f9b4 HEAD
> -- src` is empty).
>
> The human asked for a design from scratch, explicitly setting aside the #383 ruling ("flaky is a label, not a pass") and
> the #539 ruling (no persistent known-flaky declaration; per-run `accept-attempt --accept-red`). Goal stated by the human:
> overall optimal, minimal technical debt, **no deliberate human intervention**. §9 lists where this design differs from
> those rulings.
>
> §1–§7 and §8.O are Orca's. **§8.C is a proposal to ccloop** (Orca CLAUDE.md Rule 16): ccloop has its own rules —
> Rule 15 (no implementer rewrites an existing criterion; add, don't change), Rule 13 (merge/push by the human), Rule 18
> (nobody announces a ruling for the human). Nothing in §8.C binds ccloop until ccloop's side accepts it.

## 0. Summary

1. **Outcome identity across runners.** The user's check command is run unchanged; its exit code stays the verdict's
   authority. Per-test identities come from parsing the runner's **default** output in four dialects (node:test TAP/spec,
   vitest, jest, pytest), each self-checked against the runner's own failure count — a mismatch is `ambiguous`, never a
   guess. A machine reporter is used **only** on invocations Orca builds itself for re-runs, never on the user's run.
2. **Flaky tests by evidence, not declaration.** When a check is red, re-run the failing test files (plus the test files
   the change touched) up to `k` times. Each failing test is then *consistent* (red every time) or *intermittent* (seen
   passing at least once on the same tree).
   - consistent ⇒ today's rule: pre-existing at base ⇒ `passed-relative`, otherwise rejected;
   - intermittent and **the change owns the test file** (added or modified it) ⇒ rejected as an intermittent test the
     change introduced, with feedback that says exactly that;
   - intermittent and not owned ⇒ the check passes; the identity is recorded as information.
3. **One rule, two places.** The same pure module judges in Orca (group acceptance, post-merge, accept-attempt,
   integration, landing watch, base check) and, after the ccloop slice, in ccloop's in-run verifier — so a flake no longer
   costs an agent attempt.
4. **History is recorded, never consulted by a verdict.** Observations go into a per-project ledger shown to the user.
   No verdict reads it; no person declares anything.

## 1. Problem, with evidence

### 1.1 Outcome identity understands only node:test

- Failure names: `parseFailureSummary` (`src/control/failureNames.ts:29`) knows `not ok …` and `✖ …` lines
  (`:22-24`) and `# fail N`/`ℹ fail N` counts (`:37`). vitest's `FAIL a.test.ts > s > t`, jest's `● s › t` and pytest's
  `FAILED tests/x.py::t` produce no names.
- Failure identity: `failureIdentitiesOf(output, "node-test-tap-v1", cwd)` (`src/control/acceptanceFailureIdentity.ts:207`)
  returns `unsupported` unless the output has a `TAP version N` line (`:129`, `:211`). Every check is parsed with that
  literal (`src/control/checkCommand.ts:42`); the reporter is a literal in the stored key
  (`acceptanceFailureIdentity.ts:241`), in the wire schema (`src/control/webProtocol.ts:1721`) and in two SQL `CHECK`
  constraints (`src/control/migrations.ts:276`, `:300`).
- Test count: `testsReported` reads `# tests N` (`checkCommand.ts:58-61`) and `testsRan` reads the same
  (`src/control/groupAcceptance.ts:579-582`). The #564 shortfall rule (`groupAcceptance.ts:594`) needs both counts, so for
  any other runner the tip count is `null` and the suite count evidence is `unverified`
  (`src/control/groupAcceptanceRecord.ts:272`, `:288`; printed by `src/control/requirementReview.ts:642`, `:691`).

Consequence: for a vitest/jest/pytest repository every red command is `non-comparable` (malformed tip,
`groupAcceptance.ts:469`, `:481`), so the #508 "no new failures" relative pass, the #527 failure names, the #543 identity
comparison, the #558 parse and the #564 count guard are all inert there — each falls back to "failed" or "unverified".

### 1.2 Flaky reds are expensive and need a person

- **ccloop spends an agent attempt on a flake.** A red required check returns `required-check-failed` with
  `safeToRetry: checkFailureRetryable` (`ccloop src/controller/runLoop.ts:249-256`); that flag is true on the lineage's first
  attempt (`runLoop.ts:2510`); `evaluateStopDecision` turns it into `retryable` (`src/stop/stopController.ts:93`), which
  re-plans and re-executes (`runLoop.ts:2624` onward). #539's record: attempt 1 used 1,475,068 tokens (ledger
  `orca_archived_files/issue-20261023.md`, Issue 539, from the run's `verify.json`), and attempt 2 started the same work.
- **Group acceptance fails a flake with a lucky-green base.** Each red command is compared with base identities; a tip
  identity absent at base is `new-failure` (`groupAcceptance.ts:545-549`), a suite with no base identities and a green base
  run is `base-green` (`:483-484`), and any `reason` makes the result `failed` (`:233-234`). A 50% flake that is red at tip
  and happened to be green at base fails the group.
- **Red-then-green is still failed by design.** The suite is re-run once when red (`:426-438`); `fullSuite.flaky` is set
  when the retry is green (`:352`) but the first red attempt is still in `tipAttempts`, so the comparison above still
  applies — this is #543 and the #383 ruling.
- **The identity includes the diagnostic.** `key = sha256(file, testPath, diagnosticHash)`
  (`acceptanceFailureIdentity.ts:150`): a flaky test that fails with a different message (a timeout vs an assertion) is a
  *different* identity, so even a base that was red on the same test can yield `new-failure`.
- **Today's exits need a person** per group or per run: `preexisting-failure … relative`, `waive-acceptance`, or
  `accept-attempt --accept-red` (spec `2026-12-01-flaky-required-check-design.md`, Revision 4 and amendments A1–A6).
- Workarounds users wrote, e.g. `npm test || npm test` (recognized by `sameSuiteRetryBranches`,
  `src/control/fullSuiteRecognition.ts:39-48`) or #543's `mktemp`/`grep` whitelist wrapper, pass whenever any run is
  green, which also hides a new flaky test or an unrelated regression.

## 2. Principles

P1. **The user's command is run byte-for-byte; its exit is the first observation.** Orca never changes the command it was
given, its environment or its reporter for that run.

P2. **Only evidence from this tree decides.** A pass needs an observed pass of the same test on the same tree; a
pre-existing failure needs a red observation at base. Declarations and history never decide a verdict.

P3. **A test the change owns must be deterministic.** An intermittent failure in a test file the change added or modified
is the change's defect, and is rejected with a message that says so.

P4. **Unknown is not green.** When identities cannot be read, the fallback is the whole command, judged by exit, and the
record says the classification is command-level.

P5. **Code decides** (Rule 5): parsing, invocation building, classification and attribution are deterministic functions
with fixture tests; no model is asked whether a failure is flaky.

## 3. Outcome identity across runners

### 3.1 Identity model

```
TestId        = { dialect, file, testPath[] }            // file repo-relative; testPath = suite..test names
testIdKey     = sha256(dialect \0 file \0 testPath.join("\0"))
failureSignature (optional) = sha256(normalized diagnostic), when the dialect carries one
```

- **Comparison is by `testIdKey`.** The diagnostic becomes a `signature` shown as information ("same failure as base" /
  "different failure"). This replaces today's key-with-diagnostic (`acceptanceFailureIdentity.ts:150`). Reason: a flaky
  test's message varies, and three of the four dialects carry a weaker diagnostic than TAP; mixing the two keys would be a
  blended pattern (Rule 7). Stored rows already hold `file` and `test_path_json` (`migrations.ts:270-289`), so `testIdKey`
  is derivable for every existing row without loss.
- `dialect` replaces the `reporter` literal `"node-test-tap-v1"`: `node-tap-v1`, `node-spec-v1`, `vitest-default-v1`,
  `jest-default-v1`, `pytest-default-v1`, plus the machine dialects of §3.3 (`node-tap-v1` serves both), `vitest-json-v1`,
  `jest-json-v1`, `pytest-junit-v1`. Existing rows keep `node-test-tap-v1` as a legacy alias of `node-tap-v1`.

### 3.2 First run: parse the default output, self-checked

The whole captured output is parsed (as today since #527, `checkCommand.ts:40-47`), split into runner blocks by each
dialect's start/summary signature, and each block must reconcile:

| dialect | failing test lines | runner's own counts |
|---|---|---|
| node TAP | `not ok N - name` with `# Subtest:` nesting and `location:` (today's parser) | `# fail N`, `# tests N` |
| node spec | `✖ name` under the `failing tests:` section, `test at <file>:<l>:<c>` | `ℹ fail N`, `ℹ tests N` |
| vitest default | `FAIL  <file> > <suite> > <test>` | `Tests  F failed \| P passed (T)` |
| jest default | `FAIL <file>` then `● <suite> › <test>` | `Tests: F failed, P passed, T total` |
| pytest default | `FAILED <file>::<Class>::<test>[ - msg]` (short test summary; default `-rfE`) | `F failed, P passed … in Xs` |

Rules (one per dialect, the same shape as today's `reportedFailures !== identities.length ⇒ malformed`,
`acceptanceFailureIdentity.ts:202`):
- `complete` only when the block's distinct failing `TestId`s equal the runner's own failure count; otherwise `ambiguous`.
  A block without a recognized summary is `unsupported`. One non-`complete` block makes the command non-`complete`.
- `tests` is the sum of the blocks' totals when every block printed one, else `null`. This one reader replaces
  `testsReported` (`checkCommand.ts:58`), `testsRan` (`groupAcceptance.ts:579`) and `parseFailureSummary`'s counts
  (`failureNames.ts:37`), so #564's shortfall rule applies to all four runners.
- `failureNames.ts` is folded into the same module: the display names are the parsed `TestId`s rendered as
  `file > suite > test`, so there is one parser, not two (today there are two that disagree on what counts).
- Paths are canonicalized as today (`repoPath`, `acceptanceFailureIdentity.ts:69-80`), including the #558 symlinked-cwd fix.

Fixtures are real captured outputs, per runner and major version (node 20/22/24, vitest 1/2/3, jest 29/30, pytest 7/8),
stored under `tests/fixtures/test-outcomes/<dialect>/<version>/`, each with the expected parse.

### 3.3 Re-runs: an invocation Orca builds, with a machine reporter

A re-run is Orca's own process, so it may add arguments — but only in a shape that keeps the user's flags, environment
and config:

- **Targetable command**: the check command, after an optional `npm|pnpm|yarn [run] test[:x]`, resolves to **one**
  runner invocation with no shell operators (`&&`, `||`, `;`, `|`, redirection, subshells): `node … --test …`, `vitest
  [run] …`, `jest …`, `pytest …`/`python -m pytest …`, optionally prefixed by `K=V` assignments. For the package-manager
  forms the script body is read from `package.json` and must itself meet the same rule. This extends
  `directInvocation`'s whitelist (`fullSuiteRecognition.ts:10-26`) from "exact known strings" to "one runner invocation
  with arbitrary flags".
- **Re-run invocation** = the user's command + (`--` for the package-manager forms) + file arguments + a machine reporter:
  `--test-reporter=tap` (node; omitted when the command already names a reporter, because node rejects unequal
  reporter/destination counts — the named reporter is then parsed instead), `--reporter=json --outputFile=<tmp>` (vitest),
  `--json --outputFile=<tmp>` (jest), `--junitxml=<tmp>` (pytest). `<tmp>` is inside the scratch tree Orca already owns.
- **Positional file arguments only ever widen or narrow to a set that contains the failing files** (vitest/jest filters
  and pytest/node paths are unions with what the command already names), so a re-run never silently drops the test being
  judged. The machine reporter must list the test as *run and passed* for it to count as a pass — "not in the failure
  list" is not a pass.
- **Not targetable** (wrappers, `make test`, `&&` chains, #543's `mktemp` script): the re-run is the unchanged command, and
  identities come from §3.2's parse of its output.

### 3.4 Alternatives for identity, and why not

| option | robustness | intrusion | verdict |
|---|---|---|---|
| A. parse default output only | version-fragile; mitigated by the count self-check and fixtures; no passed-test list | none | **used for the first run** |
| B. inject a machine reporter into the user's run | exact | changes the user's command or env: node replaces the default reporter; `NODE_OPTIONS` leaks into every child node process (npm, builds); `PYTEST_ADDOPTS=--junitxml` overrides the user's own junit path; vitest/jest need argv edits | **rejected** (P1) |
| C. machine reporter on Orca-built re-runs | exact, lists passes | none on the user's run | **used for re-runs** |
| D. ask the runner to retry (`--retry`, `jest.retryTimes`, pytest-rerunfailures) | masks introduced flakes; plugin dependency for pytest | edits config | rejected |

## 4. Flaky tests: the judgment

### 4.1 Observations

For one check command on one tree:

1. **Run 0**: the user's command (P1). Exit 0 ⇒ green; done (count rules unchanged).
2. Red, identities `complete`, command **targetable** ⇒ **targeted re-runs**. Re-run set = failing files ∪ test files the
   change owns (§4.3) that exist in the tree. If that set has more than 20 files, use whole re-runs instead (bound).
   Re-run up to `k_t = 4` times, stopping as soon as every failing `TestId` has been observed passing once.
3. Red, identities `complete`, not targetable ⇒ **whole re-runs**: the unchanged command, up to `k_w = 2` times, parsed per
   §3.2, stopping when every failing `TestId` was absent from a `complete` red run or the run was green.
4. Red, identities not `complete` ⇒ whole re-runs, `k_w = 2`; classification is command-level only (§4.2, last row).
5. Every re-run gets the remaining part of the command's own time bound, as `runCheckRecorded` already does for
   `a || a` (`checkCommand.ts:77-85`). Out of time ⇒ stop; an identity not yet seen passing is `consistent`.

Setup commands and the reproduce-first check (`src/control/debugRepro.ts:57`, `:69`) are **not** re-run: a setup is not a
test, and repro asks "does it fail?", for which run 0 is the answer.

**Why the changed test files join the re-run set.** Targeted re-runs reduce concurrency, which biases toward a pass. If a
change adds test B that binds a port also used by unchanged test A, A fails whenever they run together; re-running A
alone would pass and misread a deterministic conflict as a flake. Re-running A with B reproduces it, so A is
`consistent`. Cross-file interference with *unchanged* files is, by definition, pre-existing flakiness.

### 4.2 Classification and verdict (one table, both repositories)

| identity at tip | base | owned by change | verdict for this identity |
|---|---|---|---|
| consistent | red at base (same `testIdKey`, any observation) | — | pre-existing ⇒ `passed-relative` (today's rule, `groupAcceptance.ts:233`) |
| consistent | not red at base | — | `new-failure` ⇒ rejected (today) |
| intermittent | — | yes | **`intermittent-introduced` ⇒ rejected** |
| intermittent | — | no | **`intermittent` ⇒ not a failure**; recorded as information |
| command-level: red, then a green whole re-run, identities never `complete` | — | — | `intermittent-unidentified` ⇒ not a failure; recorded with a warning line (§10 Q2) |
| command-level: red in every run, identities never `complete` | — | — | `non-comparable` ⇒ rejected (today) |

A command's verdict is the worst of its identities. `ccloop` has no base, so in ccloop the first two rows collapse to
"rejected" (as today); only the intermittent rows change ccloop's behaviour (§8.C).

### 4.3 Ownership

A test file is owned by the change when `git diff --name-only <changeBase> <tree>` lists it (added, modified or renamed
to). `changeBase` per site: group acceptance, delivered acceptance, landing watch and integration — the group base
(`groupBaseCommit`); post-merge and accept-attempt — the group base as well (the change being judged is everything the
group has landed); ccloop — the commit the run's worktree was created at (ccloop reads it with `git rev-parse HEAD` at creation, `src/workspace/worktreeManager.ts:145`; C.2 must persist it if it is not already on the run state — to be confirmed in C.2's plan). The base check runs **at** base, so nothing is
owned there and it only classifies.

### 4.4 Why this answers "a new flaky test must not pass silently"

The controller's sketch keyed this on whether the identity is present at base. Ownership is stricter and cheaper:
- a test absent at base lives in a file the change added or modified, so it is owned — same answer, without a base run;
- a pre-existing test the change *edited* is also owned — base presence would have let it through;
- it needs only a diff, which ccloop already computes for its path policy (`execution.changedFiles`, `runLoop.ts:205`, `:979`), so the rule is identical in
  both repositories.

What ownership does not catch: a production-code change that makes an *unchanged* test intermittently fail (a new race).
Today such a race passes silently whenever run 0 is green; under this design it is either `consistent` (rejected) or
`intermittent` — passed, but **recorded and shown** with "first seen in this change" when the ledger has no earlier
observation (§5). That is strictly more visible than today. Making it a rejection needs base re-runs; §10 Q3.

### 4.5 Risk of a wrong verdict, and the knobs

- **False rejection of a flake** (consistent by chance): a test with per-run failure probability `p` that is red at run 0
  survives `k_t` targeted re-runs red with probability `p^k_t` and is then rejected only if it was not red at base. For
  `p = 0.5`, `k_t = 4` that is 1/16 of the flake's red runs. Not measured; §10 Q1 asks for a measurement on the dogfood
  flakes (#508's `cli-workflow-run`, #543's ~37.5% case).
- **False pass** of a deterministic regression: needs it to pass in a targeted re-run that includes the change's test files
  on the same tree — an order dependency on an unchanged file, which pytest (no per-file process isolation) can produce.
  Residual, named in §10 Q4.
- `k_t`, `k_w` and the 20-file bound are constants in the shared module, not settings (Rule 2). They are reversible.

### 4.6 Time cost

Not measured (Rule 14 — no estimate is given). Bounds by construction: a green check costs nothing extra; a red check costs
at most `k_t` targeted runs of ≤ 20 files or `k_w` whole runs, each inside the command's existing time bound; the suite's
fixed confirmation run (`groupAcceptance.ts:426-438`) is removed because §4.1 supersedes it. Slice O2's criterion records
the spawn count, and the landing in the group record prints each re-run's milliseconds (it already records `ms` per
command, `groupAcceptance.ts:395`).

## 5. The observation ledger (per project)

A new control-store table, `test_observations`:

```
repo_id, dialect, test_id_key, file, test_path_json, command, commit, source ('task-run'|'post-merge'|'acceptance'|
'delivered'|'integration'|'landing-watch'|'base-check'|'ccloop-verify'), classification ('intermittent'|
'intermittent-introduced'|'consistent'), observed INTEGER, failed INTEGER, owned INTEGER, group_id, run_id, at
```

- Written in the same transaction as the record it came from; one row per classified red identity per check.
- **Read by views only**: `group brief`/`show` and the panel print "intermittent (not counted): `<test>` — failed 1 of 3
  here; seen intermittent in N earlier checks of this project" or "first seen in this change". A project view lists the
  project's intermittent tests by count. No verdict, re-run count or ladder decision reads it (criterion O3.3).
- Retention joins the control-store retention design (`2026-11-29-control-store-retention-design.md`): rows age out by
  `at`; the view says how far back it looks.
- It lives in the control store, not in a new file outside the repository, so CLAUDE.md Rule 17's out-of-repo writer list
  is unchanged.

This answers "persist observed-flaky identities to bound reruns / surface to the user": it surfaces; it deliberately does
**not** bound or skip re-runs, because a known-flaky test can also break for real (the #539 Revision 4 review: a
persistent declaration hid `pass=400`).

## 6. What changes at each Orca site

All sites already call `runCheckRecorded`/`runAsCheck`/`runCheckSequence`/`runEveryCheck` (`checkCommand.ts:69-162`). The
judgment goes **inside** `runCheckRecorded`, behind a parameter `judge?: { changeBase: string | null }` — absent ⇒ exit-only
behaviour byte-identical to today. Sites that pass it:

| site | call | changeBase |
|---|---|---|
| group acceptance (`groupAcceptance.ts:394`, `:410`) and its base runs (`:502`, `:517`) | `runCheckRecorded` | group base; base runs: none (classify only) |
| delivered acceptance (`deliveredAcceptance.ts`, via `runAcceptance`) | same | group base |
| post-merge (`src/control/driverLanding.ts:554`) | `runCheckSequence` (checks only) | group base |
| accept-attempt (`src/control/acceptAttemptDriver.ts:259`) | `runCheckRecorded` (checks only, not `:254` setup) | group base |
| integration (`src/control/integrationCheck.ts:93`) | `runAsCheck` | group base |
| landing watch (`src/control/landingWatch.ts:100`) | `runEveryCheck` | group base |
| base check (`src/control/baseCheck.ts:50`) | `runCheckSequence` | none (classify only) |
| setup everywhere, `debugRepro.ts` | unchanged | — |

Group acceptance specifics:
- A command whose red identities are all `intermittent`/`intermittent-unidentified` does **not** set `failure`
  (`groupAcceptance.ts:401`, `:418`), so the adopted suite still runs (review round 3 rule 1 of the #539 spec, which this
  design meets without a declaration).
- `AcceptanceIdentityComparison` gains `intermittent?: Array<{testIdKey, file, testPath, observed, failed, owned}>` and
  `observations?: Array<{kind:'run0'|'targeted'|'whole', exit, ms}>`; `reason` gains `intermittent-introduced`. A
  comparison whose only red identities are not-owned intermittent ones has no `reason` and no red **counted** attempt:
  `acceptanceResultOf` (`:224-235`) counts a command as red only by its classified identities, not by
  `tipAttempts.some(exit !== "0")` (`:226`). Its six `reason` readers (listed in the #539 spec, "What the first two drafts
  got wrong") need no change: a not-owned intermittent comparison carries no `reason`, an introduced one carries a reason
  they already treat as a problem. `acceptanceIdentityComparisonSchema` (`webProtocol.ts:1720`) learns both fields
  and the new reason value in the same change.
- The fixed suite confirmation run and the #383 `reported` rule (`:335-339`, `:352`, `:426-438`) are removed;
  `fullSuite.flaky` is derived from the suite's classification (true when any identity is `intermittent`).
- Base identities are compared by `testIdKey` (§3.1); `acceptance_failure_baselines` and `acceptance_suite_baselines`
  are rebuilt with a widened `reporter`/`dialect` `CHECK` (SQLite cannot alter a `CHECK`), existing rows copied with the
  legacy alias.

## 7. Contract changes between Orca and ccloop (summary; detail in §8.C)

| surface | today | proposed |
|---|---|---|
| contract `verification` | `verifierType, requiredChecks, rejectOn, evidenceRequired, commandChecksDecideGoal?` (ccloop `src/contract/schema.ts:101-108`; Orca mirror `src/scheduler/planFile.ts:241-245`, both `.strict()`) | + `intermittentChecks?: "rerun-v1"`; absent ⇒ today's behaviour, byte-identical |
| `attempts/N/verify.json` | strict core `{approved, rejectCategory, primaryTargetPaths, failingCommand, safeToRetry, evidence, pauseSignals, stopSignals}` (ccloop `src/runtime/codex/protocol.ts:35`; parsed strictly in `src/controller/verifySavedResult.ts:150`, `:175`) | + optional `checkOutcomes: CheckOutcome[]` (§8.C.2); `rejectCategory` values unchanged |
| package exports | Orca uses ccloop as a CLI and reads its files | + library export `ccloop/test-outcomes` (the pure module); Orca imports it after the repin and deletes its own copy |
| Orca readers of `verify.json` | `priorFailures.ts:38` (passthrough) and the #605 collector | ingest `checkOutcomes` into the ledger; passthrough readers unchanged |

## 8. Slicing

Each slice is independently mergeable, ends with `npm test` (Rule 18) and names its criteria in §11.

### 8.O Orca-only slices (first)

- **O1 — dialects.** New pure module `src/control/testOutcomes/` (no import from the rest of Orca — enforced by a test
  that reads its import list) with the five default dialects, the count reader and fixtures. `failureNames.ts`,
  `failureIdentitiesOf`, `testsReported`, `testsRan` become thin callers. Migration widens the two `CHECK`s and adds
  `test_id_key`. Wire schema learns the dialect enum. Result: #527/#558/#564 work for vitest/jest/pytest; no verdict rule
  changes except that other runners become comparable.
- **O2 — judgment.** Re-run planner (§3.3, §4.1), ownership (§4.3), classifier (§4.2) in the same module;
  `runCheckRecorded(…, judge?)`; the sites of §6; `acceptanceResultOf` by classified identities; removal of the suite's
  fixed confirmation run and the `reported` rule.
- **O3 — ledger and views.** `test_observations` table and writes; brief/show/panel lines; project view; retention entry.
- **O4 — after C2 lands and Orca repins**: Orca sets `intermittentChecks: "rerun-v1"` on every contract it writes, its
  `planFile.ts` mirror learns the field, the collector ingests `checkOutcomes`, and Orca imports `ccloop/test-outcomes`,
  deleting `src/control/testOutcomes/`.

### 8.C Proposal to ccloop (separate; needs ccloop's acceptance)

**C.1 — the module moves into ccloop as a library export.** Verbatim move of Orca's O1/O2 pure module with its fixtures
into ccloop, exported as `ccloop/test-outcomes`. Why ccloop owns it: running a required check is ccloop's job, and Orca's
own check runner already says it runs commands "the way ccloop runs a contract's required checks"
(`checkCommand.ts:11`). One implementation means the rule cannot drift between the in-run verifier and Orca's gates.
Until O4, the two copies are kept identical by running the same fixture suite in both repositories; O4 removes the Orca
copy (criterion O4.3).

**C.2 — the verifier uses it, opt-in.** In `runRequiredChecks` (`runLoop.ts:216-266`), when
`contract.verification.intermittentChecks === "rerun-v1"`:
- a red check is re-run and classified per §4.1–§4.2 with `changeBase` = the run's base and ownership from the diff of
  the worktree against it;
- every red identity not-owned intermittent (or `intermittent-unidentified`) ⇒ the check **passes**, the next check runs,
  and a `CheckOutcome` is recorded;
- any `consistent` identity or command-level red ⇒ today's rejection, unchanged (`required-check-failed`,
  `safeToRetry: checkFailureRetryable`);
- any `intermittent-introduced` ⇒ `required-check-failed` as today, with one extra evidence line, e.g.
  `intermittent test introduced by this change: test/a.test.js > suite > name — failed 2 of 5 runs on the same tree; make
  it deterministic`. Category and `safeToRetry` are unchanged, so `isRepeatedFailure` (`stopController.ts:9-18`) and
  every Orca reader of the category (the ladder, `src/control/ladderSkip.ts:74`) behave as today. The next attempt's agent
  gets the line through the existing rejection evidence.
- Without the field: byte-identical. No existing ccloop criterion changes (ccloop Rule 15: add, don't change).

`CheckOutcome` (in `verify.json`, optional):
```
{ command, dialect|null, identityStatus: "complete"|"ambiguous"|"unsupported",
  runs: [{ kind: "run0"|"targeted"|"whole", exit, ms }],
  identities: [{ file, testPath, observed, failed, owned, classification }],
  verdict: "passed-intermittent"|"rejected" }
```
Written only for a check that was red at run 0. `protocol.ts:35`'s strict schema learns the optional field, so the
saved-result recovery reads (`verifySavedResult.ts:150`, `:175`) accept it.

**C.3 — what ccloop does not get.** No base runs, no ledger, no knowledge of Orca: the pre-existing (consistent and red at
base) case stays Orca's, through the existing pre-existing-failure marker path.

## 9. Where this differs from past rulings

- **#383 (2026-11-20, "reported + two greens is flaky, still not a pass"; flaky is a label).** Changed: an intermittent
  failure **is** a pass when (a) the same test was seen passing on the same tree and (b) the change does not own its file.
  Kept from #383: red-then-green of a whole command is not enough when identities can be read — every failing identity
  must be seen passing, and the agent's reports (`reported`) no longer matter because evidence replaces them. The
  `intermittent-unidentified` row (§4.2) is the one place a whole-command green re-run passes without identity evidence;
  it is recorded with a warning (§10 Q2).
- **#539 Revision 4 (2026-12-01, session `94b2f66d`): no persistent declaration; per-run `--accept-red`.** Agreed: no
  declaration of any kind exists. Changed: the flaky case needs no person at all — `--accept-red` stays as the manual
  override for a *consistent* red a person chooses to land, not as the flake exit. New and not a declaration: the
  observation ledger, which no verdict reads. #539's own task (a new test that asserts a flaky count) is rejected with
  `intermittent-introduced` feedback rather than accepted: the test itself must be deterministic (the agent's own note in
  #539 found `--test-concurrency=1` made it 15/15 clean).
- **#508's implemented identity comparison** (not a ruling, a behaviour): comparison by `testIdKey`, not by the key that
  includes the diagnostic hash; a changed message on a test already red at base is shown, not rejected.
- **#580/#536's suite whitelist**: `npm test || npm test` keeps working but is no longer the recommended way to absorb a
  flake; nothing suggests it.

## 10. Open questions

1. **`k_t = 4`, `k_w = 2`, 20 files** — measure on the dogfood flakes before O2 merges: run each flaky check 30 times with
   the judgment on and record false rejections and spawn counts (a criterion in O2, not prose).
2. **`intermittent-unidentified`: pass with a warning, or reject?** Chosen: pass (equals today's outcome whenever run 0
   happens to be green, and now it is recorded). The alternative rejects any unparseable flaky command and would
   re-introduce human exits for go/cargo/make projects. Reversible.
3. **Base re-runs for not-owned first-seen intermittents** (to catch a production-code race in an unchanged test).
   Deferred: changes only the label in v1, so Rule 2 says not yet. Revisit if the ledger shows "first seen in this change"
   identities that later turn consistent.
4. **pytest cross-file pollution**: an order dependency between an unchanged file and the failing one can be misread as
   intermittent because pytest runs files in one process. Option: for pytest, re-run with the full collected order up to
   the failing file. Not in v1.
5. **Library import from ccloop** is a new coupling (today Orca only runs ccloop's CLI and reads its files). The
   alternative is a duplicated module held identical by a shared fixture suite. This is a ccloop-side decision (ccloop
   Rule 18: nobody announces it for the human).
6. **ccloop default.** Proposed opt-in by contract field. Whether ccloop should default to `rerun-v1` for its own
   non-Orca contracts is ccloop's call.

## 11. Acceptance criteria (each with the mutation that must turn it red)

All run as `npm test` selections in Orca (Rule 18) or ccloop's own suite; mutations only in `git clone --local` copies
(Rule 15 / ccloop Rule 17).

**O1**
1. Every fixture under `tests/fixtures/test-outcomes/**` parses to its expected `TestId` set with status `complete`.
   *Mutation*: drop the vitest `FAIL … > …` path splitting ⇒ vitest fixtures red.
2. A fixture with one failing line removed but the summary intact is `ambiguous`, for each dialect.
   *Mutation*: compare `>=` instead of `===` against the runner's count ⇒ red.
3. A vitest repository whose tip ran 1 of 473 tests gets the #564 shortfall (`failed`), and its count evidence is not
   `unverified`. *Mutation*: the vitest count reader returns `null` ⇒ red.
4. Migration: a store with legacy `node-test-tap-v1` baseline rows reads the same identities by `testIdKey` after the
   rebuild. *Mutation*: skip copying `test_path_json` ⇒ red.
5. The module imports nothing from Orca outside node built-ins. *Mutation*: import `./store.js` ⇒ red.

**O2**
1. Run 0 is the user's command byte-for-byte (`sh -lc <command>`, inherited env): spawn spy. *Mutation*: append the
   reporter to run 0 ⇒ red.
2. Real temp repo, test file F (not touched by the change) fails on its first invocation only (counter file): acceptance
   `passed`, `intermittent[0]` names F's test, base green. *Mutation*: `acceptanceResultOf` back to
   `tipAttempts.some(exit !== "0")` ⇒ `failed` ⇒ red.
3. Same repo, the change modifies F ⇒ `failed`, reason `intermittent-introduced`. *Mutation*: ownership always false ⇒ red.
4. F intermittent, G consistently red and green at base ⇒ `failed` (`new-failure` on G). *Mutation*: any green re-run
   passes the command ⇒ red.
5. Port-conflict fixture: the change adds B, B and unchanged A share a port, A fails whenever both run ⇒ A `consistent`,
   `failed`. *Mutation*: omit owned test files from the re-run set ⇒ A passes alone ⇒ red.
6. A flaky identity that passes at the first targeted re-run costs exactly 2 spawns. *Mutation*: remove the early stop ⇒
   5 spawns ⇒ red.
7. A re-run invocation that does not list the test as run and passed does not make it intermittent (filter that selects
   nothing). *Mutation*: treat "absent from failures" as passed ⇒ red.
8. Setup commands and `debugRepro` are never re-run. *Mutation*: pass `judge` for setup ⇒ red.
9. Invocation goldens: the recognized shapes produce exact re-run argv; `npm test` whose script contains `&&` is not
   targetable. *Mutation*: allow `&&` in a script ⇒ red.
10. The #543 shape (suite red then green, no other red) is `passed` with `fullSuite.flaky: true`; the
    `reported`/#383 path is gone. *Mutation*: restore the fixed confirmation run's red counting ⇒ red.
11. A group with no red command is byte-identical in its record and views (goldens). *Mutation*: always write
    `observations` ⇒ red.

**O3**
1. A classified red identity writes one `test_observations` row in the same transaction as the acceptance record.
   *Mutation*: write outside the transaction and inject a failure between ⇒ red.
2. `group brief` prints the intermittent line as information, with no `next`/`or` action line. *Mutation*: route it
   through the problem-row builder ⇒ red.
3. Verdicts do not read the ledger: the same tree judged with an empty ledger and with a ledger marking G intermittent
   gives byte-identical verdict fields. *Mutation*: let the classifier consult the ledger ⇒ red.

**O4** (after the repin)
1. Orca's contract mirror accepts `intermittentChecks`, and every contract Orca writes sets it. *Mutation*: omit it ⇒ red.
2. A `verify.json` carrying `checkOutcomes` is ingested into the ledger with `source: 'ccloop-verify'`. *Mutation*: skip
   ingest ⇒ red.
3. `test ! -e src/control/testOutcomes` exits 0, and Orca's fixture suite runs against `ccloop/test-outcomes`.
   *Mutation*: keep the Orca copy ⇒ the command exits 1.

**C (ccloop; proposal)**
1. Without the contract field, every existing ccloop test passes unmodified (no criterion rewritten).
2. With the field, a required check that fails on its first invocation only ⇒ attempt 1 approved, `attemptsUsed === 1`,
   `verify.json.checkOutcomes[0].verdict === "passed-intermittent"`. *Mutation*: ignore the classification ⇒ attempt 2
   starts ⇒ red.
3. An owned intermittent test ⇒ `required-check-failed` with the intermittent evidence line. *Mutation*: ownership
   always false ⇒ approved ⇒ red.
4. A consistent red ⇒ today's rejection, byte-identical evidence prefix. *Mutation*: pass on any green re-run ⇒ red.
5. Saved-result recovery reads a `verify.json` with `checkOutcomes`. *Mutation*: remove the field from
   `protocol.ts:35`'s schema ⇒ recovery rejects ⇒ red.

## 12. Rollout and compatibility

- O1 changes no verdict for node:test repositories except the `testIdKey` comparison; other runners go from
  `non-comparable`/`unverified` to comparable. Existing stored records and baselines are read with the legacy alias.
- O2 is the behaviour change: flaky reds in Orca's own gates stop needing a person. No setting, no flag; rollback is a
  revert. Records written before O2 have no `intermittent`/`observations` fields and render as today.
- Acceptance records for an unchanged tip are not recomputed (the short-circuit at `groupAcceptance.ts:295`, `:310`
  stands); a group stuck on a flake today is rechecked by `recheck-acceptance` or its next tip.
- ccloop is untouched until §8.C is accepted; O1–O3 deliver everything except the saved agent attempt. After C2 and the
  repin, O4 switches it on for Orca's contracts only.
- `accept-attempt --accept-red`, `preexisting-failure … relative` and `waive-acceptance` remain, unchanged, as manual
  exits for consistent reds.
