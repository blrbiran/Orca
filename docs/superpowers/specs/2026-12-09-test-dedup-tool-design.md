# Test dedup tool: coverage finds candidates, mutation decides, a ledgered commit deletes

Issue #644, seventh round · 2026-12-09 · Orca session "2026-12-09 round seven" (design-only subagent) · base: `main` at
`f2799e2b` (`docs(spec,handoff): round six -- ...`). Branch `design/644-test-dedup`. Spec only: no implementation here.

This spec answers the master design `2026-12-07-four-repository-refactor-master-design.md` §9.10 item 7: "cutting
'duplicate tests' needs per-file coverage or mutation evidence that a removed criterion's mutants stay red elsewhere
(Rule 9); not scheduled until a tool computes it". It is the tool. It reuses the deletion ledger that already exists
(`docs/superpowers/deletion-ledger.json`, `scripts/check-deletion-ledger.mjs`, rule `still-supported`, first used by
#660 in `2026-12-06-evidence-led-retirement-design.md` Batch 2), and the selection, lock and duration machinery of
`scripts/test-affected.mjs` (Rule 18).

The human's order of priorities applies throughout: performance > less technical debt > better algorithm > easier to
maintain > less code. The aim is the least human intervention that is still safe.

## 1. Goals and non-goals

Goals.
1. Find tests whose every **observed** contribution is also made by other tests, rank them by what deleting them saves
   (wall time first), and attach per-candidate **mutation evidence** strong enough for a `still-supported` ledger entry.
2. Make that evidence reproducible: fixed commit, fixed commands, a replay command that re-derives every verdict.
3. Run without a human in the loop up to the point of a deletion commit, and keep the cost to one coverage run plus a
   budgeted number of targeted test runs.

Non-goals.
- **The tool never deletes.** It writes a report. Deletion is a separate commit that cites the report and adds ledger
  entries; `npm run check:deletions` checks that commit.
- No coverage percentage target, no coverage report for its own sake, no CI coverage gate.
- No proof of redundancy. Sampled mutants give evidence of the kind Rule 9 and the ledger require; the report says so.
- No rewriting or merging of tests (#660-style consolidation stays a hand-made change; the tool can supply the
  evidence for one).
- Not the web suite in the first phases (§8, P3), not ccloop/ccmem/SyncSkill (Rule 16).

## 2. What was measured before writing this

All in a `git clone --local` copy at `f2799e2b` under the session scratchpad, `node_modules` copied with `cp -cR`,
`@vitest/coverage-v8@5.0.3` installed `--no-save` in the clone only. Vitest 5.0.3, Node v24.22.3, macOS arm64, 10 CPUs.
**The machine was saturated** (load average 118 → 177 over the runs; other agents' gates). Every figure below is n = 1
under that load and is a feasibility signal, not a cost number. §7 requires the real cost to be measured first.

| what | command (in the clone) | wall | load at start → end |
|---|---|---:|---|
| baseline, `tests/scheduler` (38 files, 163 cases) | `ORCA_CCLOOP_BIN=<ccloop>/dist/cli.js vitest run tests/scheduler --reporter=dot` | 53.5 s | 118 → 151 |
| same + per-case V8 probe (§3.1) | `vitest run --config vitest.probe.config.ts tests/scheduler` | 58.9 s | 151 → 150 |
| same + `@vitest/coverage-v8` (aggregate only) | `vitest run tests/scheduler --coverage.enabled --coverage.provider=v8 --coverage.include='src/**' --coverage.reporter=json` | 54.2 s | 150 → 153 |
| one small file, cold, 3 runs | `vitest run tests/gate/shell.test.ts` | 18.8 / 8.4 / 7.6 s | 150 → 178 |

Findings that shaped the design:
1. **Per-test coverage without a new runtime dependency works.** A setup file that drives `node:inspector`
   (`Profiler.startPreciseCoverage {detailed, callCount}`, then `takePreciseCoverage` in `afterEach`) gets a per-case
   block-coverage delta. Script URLs are the real `file://…/src/<path>.ts`; offsets are into vite's *transformed* code.
   `tests/gate` (6 files, 241 cases) and `tests/scheduler` (38 files, 163 cases) both passed with it. Raw per-case
   output for `tests/scheduler`: 2.1 MB; total time inside `takePreciseCoverage`: 809 ms.
2. **`@vitest/coverage-v8` is not usable as the collector**: it only aggregates over a run, so per-file coverage would
   cost one vitest start per test file (≈1,164 starts). It is not installed in the repo either.
3. **Subprocess tests are coverage-blind.** 152 of 1,164 root test files import `child_process`/spawn. Their criteria
   run in a child (e.g. `bin/orca` → `dist/cli.js`), which in-process coverage does not see: in `tests/scheduler`,
   9 of 163 cases recorded zero `src/` scripts and 2 files (`premise.test.ts`, `sandbox.test.ts`) were zero in every
   case; `tests/gate/hook.test.ts`'s through-the-process case was zero.
4. **A clone outside the sibling layout breaks real-ccloop tests.** The first scheduler run in the clone without
   `ORCA_CCLOOP_BIN` failed 8 files / 17 cases ("ccloop bin not found at <scratchpad>/ccloop/dist/cli.js"). The tool
   must pass the env the original checkout resolves (§5.1), and must refuse to proceed on a red baseline.
5. **Size of the universe.** Istanbul's view of `src/**` (from the coverage-v8 JSON): 59,042 statements, 48,292 branch
   arms, 11,022 functions over 607 files. Root suite: 1,164 test files, ≈8,300 `it`/`test` call sites (grep, not a
   vitest count); web suite: 299 files. 0 root test files use `.concurrent`.
6. **Where the time is** (vitest results cache, `node_modules/.vite/vitest/<hash>/results.json`, 494 files with a
   recorded duration, per-file wall under parallel load, so a ranking signal only): `tests/control` 355 files / 8,674 s,
   `tests/flow` 63 / 1,450 s, `tests/panel` 63 / 599 s; 107 files ≥ 30 s account for 7,093 of 10,793 recorded seconds.
   A deletion's performance value is concentrated in a few slow files; the ranking (§3.4) uses this.

## 3. Algorithm, part 1: coverage → candidates

### 3.1 Collection

A setup file, `scripts/test-dedup/probe.ts`, added **only** to a derived vitest config that the tool writes into the
clone (`vitest.dedup.config.ts` = the root config + this setup file appended last). The repo's own config is not
changed. The probe:

- `beforeAll`: connect, `Profiler.enable`, `startPreciseCoverage({ callCount: true, detailed: true })`, take once and
  keep it as the file's **load** delta (module top-level code + `beforeAll`).
- `beforeEach` (registered first, so it runs before the file's own hooks): take and discard.
- `afterEach` (vitest's default `sequence.hooks: "stack"` runs it last — to be verified by a criterion, §9): take →
  the **case** delta, keyed by `expect.getState().currentTestName`. Includes the case's own `beforeEach`/`afterEach`.
- `afterAll`: write one file per test file. Keep only scripts under `<clone>/src/`; drop ranges with count 0 after
  flattening (§3.2).
- Sets `NODE_V8_COVERAGE=<out>/child/<file-id>/` in `process.env` in `beforeAll`, so node children that inherit the
  environment drop their own raw coverage on exit. Children that are given a fresh `env` do not; they stay blind. Child
  coverage is attributed to the **file**, never to a case, and only for scripts whose URL is under `<clone>/dist/` and
  maps back to `src/` through `dist`'s source maps (if `tsconfig.build.json` emits none, child coverage is dropped and
  the file is marked blind — decided at implementation, reported either way).

Granularity: **case-level coverage, file-level deletion in phases P1–P2** (the ledger can name a removed file today;
removing one `it` from a file needs a ledger extension, §10 Q2). Case data is still collected so the report can say
which cases of a kept file are redundant.

Fallback for a file with `describe.concurrent`/`it.concurrent` (none today): file-level only, said in the report.

### 3.2 Units

A **unit** is one maximal sub-range of a script that V8's nested block ranges give a single non-zero count, after the
standard flattening (inner ranges override outer ones). Identity: `(src path, start, end)` in transformed offsets. The
transform is a pure function of file content and config at a fixed commit (the same reason `fsModuleCache` works), so
identities are comparable across all test files of one run. No source-map remapping is needed to compare sets;
remapping to original `line:col` is done **lazily**, only for units that a candidate's report mentions or a mutant
targets (§4.2), from the inline source map vite attaches to the transformed module (`Debugger.getScriptSource`), with
`@jridgewell/trace-mapping` (§10 Q1: becomes an explicit devDependency; today it is only transitive).

Units are interned to dense `uint32` ids per run. Each test `t` (file or case) stores `cov(t)` as a sorted `Uint32Array`.

### 3.3 Redundancy

Let `N` = tests, `U` = units (order 10⁵: the istanbul counts above, V8 blocks are the same magnitude), `S = Σ|cov(t)|`.

1. **Counts.** `c[u]` = number of tests covering `u`. O(S) time, O(U) memory.
2. **Coverage-redundant.** `t` is coverage-redundant iff no `u ∈ cov(t)` has `c[u] = 1`. O(|cov(t)|) each, O(S) total.
   A test that covers nothing (`cov(t) = ∅`, all blind tests, all skipped tests) is **not** coverage-redundant: it is
   classified `blind` or `skipped` and is never a candidate (§6).
3. **Simultaneous removal set.** Being redundant one at a time is not being redundant together. Walk the redundant
   tests in rank order (§3.4); accept `t` only if every `u ∈ cov(t)` still has `c[u] ≥ 2`, then decrement `c[u]` for
   all of them. O(S) after the sort, deterministic (ties broken by path). This is a greedy reverse set cover; the result
   is a set whose union removal leaves every unit still covered. It is not optimal (set cover is NP-hard) and does not
   need to be: mutation (§4) re-checks every accepted candidate against the *survivors of this same set*.
4. **Dominators, for the report only.** For an accepted `t`, take its rarest unit `u* = argmin c[u]`; for each `s` in
   the posting list of `u*` (an inverted index built once, O(S)), test `cov(t) ⊆ cov(s)` by a linear merge,
   O(|cov(t)| + |cov(s)|). Report up to three single-test dominators. Cost is bounded by
   `Σ_t |postings(u*_t)| · (|cov(t)| + avg|cov|)`; rare units keep posting lists short. When no single dominator exists
   the report says "covered only jointly" — such candidates rank lower (§3.4).

Why sorted arrays, not bitsets: a dense bitset is `U/8 ≈ 13 KB` per test, i.e. ≈110 MB for ≈8,300 cases, and a full
pairwise comparison would be `N²·U/64` word operations (≈10¹¹ for cases). Case coverage is sparse (a case touches a few
thousand units at most), so sorted arrays are smaller and every step above is linear in `S` except the dominator step,
which is bounded by the posting-list sizes. If implementation measures dense coverage after all (`S/N > U/32`), switch
the per-test representation to bitsets; the algorithm is unchanged.

### 3.4 Ranking

`score(t) = duration(t) × r(t) × d(t)`:
- `duration(t)`: from vitest's results cache (the same reader as `recordedDurations` in `test-affected.mjs`; reuse it,
  do not copy it); for a case, the case's own reported duration from the coverage run's JSON reporter.
- `r(t) = mean over u ∈ cov(t) of (1 − 1/c[u])`: how thinly the rest of the suite would cover what `t` covers. Close
  to 1 means heavily duplicated.
- `d(t) = 1` with a single dominator, `0.5` when covered only jointly.

Lines of test code removed are reported but not ranked on (performance first). The report also lists the 20 slowest
non-candidates and why each is kept (unique unit count), because "slow and unique" is where speed work must go instead.

## 4. Algorithm, part 2: the evidence gate (mutation)

Coverage subset is not assertion redundancy. A test can execute the same lines as another and still be the only one
that checks the return value, the file written, the error text, or the absence of a side effect. And Rule 9's two
measured lessons apply to the tool itself: a criterion that never ran, or an assertion placed before the call that
only reads back the value the test itself wrote, is green no matter what the code does. Coverage cannot tell any of
these apart. Mutation can, within the reach of its operators.

### 4.1 Definition

For a test `t`, `K(t)` = the sampled mutants `t` fails on ("kills"). Candidate `t` with survivor set `R` (all tests in
scope minus the accepted removal set of §3.3, so batch deletion is checked as a batch) is:

- **`redundant`** iff `|K(t)| ≥ k_min` (default 3) and every `m ∈ K(t)` is killed by some `s ∈ R`;
- **`unique`** iff some `m ∈ K(t)` is killed by no `s ∈ R` (the first such mutant is the **witness**; stop there);
- **`no-kill`** iff `t` killed none of the mutants tried. Never a deletion candidate. Reported with a static check
  for the Rule 9 shape (an `expect` on a binding the test itself assigned, located before the first call into `src/`
  in the same case) so a human sees whether it is vacuous (fix or delete the *assertion*, separately) or whether its
  value lies outside the operators (timing, process exit, I/O format);
- **`inconclusive`** otherwise (fewer than `k_min` kills within budget, or flaky, §6).

Only `redundant` verdicts can enter a ledger entry. A verdict is evidence over the sampled operators and sites, not a
proof; the report and the ledger entry say "sampled".

### 4.2 Mutant sites and operators

Sites: the original-source positions (lazy remap, §3.2) of units in `cov(t)`, ordered by `c[u]` ascending — the rare
units are where `t` can be unique — and spread across `t`'s `src` files round-robin. Statements are parsed with the
TypeScript compiler API (`typescript` is already a devDependency); a site is the innermost statement/expression node
containing the unit start.

Operators (small, chosen for the failure shapes this repo's criteria guard, each a single AST edit):
1. **statement deletion** (an expression statement, including a write call — Rule 9's "delete a whole write" lesson);
2. **condition negation** (`if (c)` / `while (c)` / ternary test → `!(c)`);
3. **boundary** (`<` ↔ `<=`, `>` ↔ `>=`);
4. **logical swap** (`&&` ↔ `||`, `??` → `||`);
5. **literal** (string → `""` — the #660 header mutant shape; `true` ↔ `false`; number `n` → `n + 1`);
6. **return replacement** (`return e` → `return undefined`, kept only if the clone still transforms).

Equivalent mutants (no observable change) are expected; they simply are not in `K(t)` and do not count against `t`.
A mutant that does not transform, or that times out for the candidate run, is discarded and logged (a timeout under
load is noise, not a kill).

### 4.3 Which tests run per mutant (never the 1,164)

For mutant `m` at unit `u`:
1. Run `t` alone first (`vitest run <file>` and, for a case, `-t <exact escaped name>`). Not red → `m ∉ K(t)`, next.
2. Red → re-run `t` once. Red again → `m ∈ K(t)`; green → `t` is flaky on `m`; the candidate becomes `inconclusive`.
3. Survivors to try: `R ∩ { s : u ∈ cov(s) }`, read from the posting list of `u` — exact, and far narrower than the
   import graph. Ordered by duration ascending; run in one vitest invocation with `--bail=1`. The first red (confirmed
   by one re-run of that file alone) kills `m`.
4. **Blind survivors** (subprocess tests with no coverage) cannot appear in step 3. They are added only as a fallback
   when step 3 finds no killer: `test-affected.mjs --dry-run`'s direct-importer and mirror selection for `u`'s source
   file, restricted to `R`. Note they run `dist/` (§5.1), so they see the mutant only if `dist` is rebuilt; the tool does
   **not** rebuild per mutant (cost), so blind survivors can only fail to kill. This is conservative: it can turn a
   true `redundant` into `unique`, never the reverse.

Early termination makes the common case cheap: a `unique` candidate stops at its first witness; a `redundant` one
needs `|K(t)|` survivor runs with bail.

### 4.4 Budget

Per candidate: at most `M = 12` mutants tried, `k_min = 3`; per run a wall cap of `max(60 s, 3 × recorded duration)`.
Global: `--budget-minutes` (required, no default), checked between candidates; candidates not reached are listed as
`not-reached`, never dropped. Expected runs per candidate ≈ `M` candidate runs (+ re-runs of reds) + `|K(t)|` bailing
survivor runs. Whether a warm vitest (programmatic `createVitest` + `runTestSpecifications`, invalidating the mutated
module) beats a cold `vitest run` per mutant is decided by measurement in P0 (§7): cold first (simpler); switch only if
the measured start-up exceeds half of a typical candidate run.

## 5. Isolation, reproducibility, report

### 5.1 Where it runs

- Everything (coverage and mutation) runs in a `git clone --local --no-hardlinks` of a **clean** tree at a named commit,
  under `ORCA_TEST_DEDUP_DIR` (default: a new `0700` directory under `os.tmpdir()`; Rule 17: never the user's home, new
  directories `0700`, files `0600`). The main worktree is never written; §9 checks it by `git diff` byte counts.
- `node_modules` is cloned with `cp -cR` (APFS clone, 6 s measured) — the clone shares no writable file with the
  checkout. `dist/` is built once in the clone (`npm run build`'s `tsc` half) before the baseline.
- Env: the tool resolves `ORCA_CCLOOP_BIN` the way the original checkout's tests do (sibling `../ccloop/dist/cli.js`
  from the *original* path) and passes it explicitly, plus every other opt-in variable listed in §6 that is set in the
  invoking shell. The resolved env is written into the report.
- **Baseline**: the scoped test set runs green twice in the clone before anything else. Red or flaky files are excluded
  from candidates *and* survivors, and listed. A red baseline over more than 5% of scoped files aborts (exit 1).
- After each mutant: `git -C <clone> checkout -- <file>`, then `git diff` and `git diff --cached` must be 0 bytes, or
  the tool aborts (Rule 15 restore proof).
- Machine lock: the same lock `test-affected.mjs` holds (`ORCA_GATE_LOCK`, default `/tmp/orca-gate-<uid>.lock`),
  acquired **per candidate** and released between candidates, so an agent's `npm test` waits at most one candidate.
  `uptime` at start and end, as every gate does.

### 5.2 Commands

```
npm run test:dedup -- coverage --scope tests/scheduler --commit <sha> --out <dir>        # §3.1, writes coverage.bin
npm run test:dedup -- rank     --coverage <dir>/coverage.bin --candidates tests/scheduler # §3.3-3.4, pure, < 1 s goal
npm run test:dedup -- evidence --report <dir>/rank.json --budget-minutes 120              # §4
npm run test:dedup -- replay   --report <dir>/report.json                                 # re-run every verdict's mutants
npm run test:dedup -- validate --report <dir>/report.json                                 # schema + internal consistency
```
`npm run test:dedup` = `node scripts/test-dedup/cli.mjs`. `coverage` refuses a dirty tree or a commit that is not an
ancestor of `HEAD`. `rank` is pure code over the coverage file (Rule 5: no model in the loop). A coverage file is keyed
by `git rev-parse <commit>^{tree}` and the scope; `rank`/`evidence` refuse a coverage file whose tree differs from the
clone's.

**Piggyback for the full suite** (P2): `test:full` accepts `ORCA_TEST_DEDUP_COVERAGE=<dir>`, which appends the probe to
the same run. The release gate already runs every file; coverage then costs the probe's overhead instead of a second
full run (Rule 18: no extra full runs).

### 5.3 Report

`report.json` (one per run; schema version 1):
```
{ "schema": 1, "commit": "<sha>", "tree": "<sha>", "tool_commit": "<sha>", "scope": "tests/scheduler",
  "env": { "ORCA_CCLOOP_BIN": "...", ... }, "node": "v24.22.3", "vitest": "5.0.3",
  "uptime": { "start": "...", "end": "..." }, "commands": ["..."],
  "universe": { "units": 0, "tests": 0, "cases": 0, "blind": [...], "skipped": [...], "excluded_red": [...] },
  "candidates": [ { "test": "tests/x/a.test.ts", "case": null, "score": 0, "duration_ms": 0, "r": 0,
                    "dominators": ["tests/x/b.test.ts"], "verdict": "redundant|unique|no-kill|inconclusive|not-reached",
                    "mutants": [ { "id": "m1", "file": "src/x.ts", "line": 1, "col": 1, "operator": "statement-deletion",
                                   "diff": "<unified diff>", "candidate_red": true, "killed_by": "tests/x/b.test.ts",
                                   "log": "logs/m1-candidate.log", "survivor_log": "logs/m1-b.log" } ],
                    "witness": null, "rule9_shape": null } ],
  "ledger_entries": [ <ready-to-paste still-supported entries for every redundant verdict> ] }
```
`summary.md`: candidates by verdict, saved recorded wall time if all `redundant` files go, the slow-and-unique list,
blind/skipped/excluded counts, and the exact commands. Raw coverage and logs stay under `ORCA_TEST_DEDUP_DIR`. Only what
a deletion commit cites is copied into the repo: `docs/research/evidence/test-dedup/<id>/{report.json,summary.md,logs/…}`
for the cited mutants — the ledger checker requires the logs to exist.

## 6. Risks and how each is handled

| risk | handling |
|---|---|
| **Flaky tests** (`docs/handoff/known-load-flakes.md`, load-scaled timeouts) | baseline green 2/2; every red confirmed by one re-run; a test that flips on the same mutant → candidate `inconclusive`, survivor not counted. Files listed in `known-load-flakes.md` are never candidates. Timeouts are discarded, not kills. |
| **Slow tests** (107 files ≥ 30 s) | they are the best candidates by score but the costliest to mutate: per-run cap §4.4; survivors ordered fastest first; a slow candidate's verdict is cached per (commit, test) so a re-run of the tool does not redo it. |
| **Opt-in tests** (`describe.skipIf(!realBinary)`; env `ORCA_CCLOOP_BIN`, `ORCA_PERFORMANCE_ROOT`, `ORCA_SYNCSKILL_REAL_BIN`, `ORCA_CCMEM_REAL_BIN`, `ORCA_SERVICE_REAL`, …) | a skipped test has no coverage and no kills: classified `skipped`, never a candidate, never a survivor. The report lists which env would have enabled it. `ORCA_CCLOOP_BIN` is always resolved and passed (§5.1). |
| **Subprocess-blind tests** (152 files spawn) | `blind`, never candidates; fallback survivors only, conservative (§4.3). Child coverage via `NODE_V8_COVERAGE` where it maps (§3.1). |
| **Crash / auth / transport / corruption criteria** | never candidates, whatever the coverage says (retirement spec Batch 2: "Never collapse crash/auth/transport/corruption coverage to save files"). Denylist by path and describe-name pattern, kept in the tool's config and printed in every report. |
| **Text readers** (`TEXT_READERS` in `test-affected.mjs`: `skills/`, `.decisions/`, `flows/`; golden files) | the asset is not `src/`, so coverage cannot see it; such files are `blind` unless they also cover `src`. Same table, imported, not copied. |
| **Web suite** (`web/vite.config.ts`, React, `web/src`) | separate universe and separate run; out of scope until P3. Root and web coverage are never merged into one universe. |
| **Shared fixtures/helpers** | coverage is of `src/` only; a helper that only tests use is not a unit. Deleting the last user of a helper is a follow-up dead-code item, reported, not done. |
| **Mutating shared state** | each mutant run uses the repo's own setup files (`scopeTmpdir`, `relocateUserData`, …), unchanged. The clone is the only tree mutated. |
| **Load** | the tool records `uptime`; P0 cost numbers are taken at load ≤ 2 × CPUs or labelled "under load" (the measurements in §2 are). |

## 7. Cost: measure first, then extrapolate

Nothing in this spec fixes a cost. P0 must measure, at low load, each recorded with command, commit and `uptime`
(Rule 14):
1. coverage run of `tests/scheduler` with and without the probe, 3 runs each, median and spread;
2. the probe's output size and `rank` wall time on that coverage;
3. cold single-file run start-up vs. a warm `runTestSpecifications` re-run after a one-line change to a `src/` file;
4. `evidence` on `tests/scheduler` with `--budget-minutes 30`: runs per candidate, wall per candidate by verdict.

Extrapolation formula the P0 report fills in (not before): `coverage(full) ≈ test:full wall × (1 + probe overhead)`,
`evidence ≈ Σ_candidates (M_tried × t_candidate + |K| × t_survivors_bail)`. The §2 numbers (probe +10%, coverage-v8
+1%, n = 1 at load ≈ 150) only say the probe is not prohibitive.

## 8. Rollout

- **P0 — tool and its own criteria.** `scripts/test-dedup/` + fixture repo + criteria (§9 items 1–4). Calibration on
  the one recorded answer the repo has: #660 (`deletion-ledger.json` entry `660-split-v5-rules-merge`, evidence at
  `948ca338`). Run `evidence` at `948ca338^` scoped to the two `splitPrompt*` files plus `requirementSplit.test.ts`; the
  tool's verdict for `splitPromptRule136.test.ts` must agree with the recorded logs. The ledger records the #136 mutant
  red in the original file and in the *merged* survivor; #660 relocated that assertion, which suggests no pre-merge file
  killed it (→ expected `unique`, witness = that mutant). That is an inference, not a recorded fact: P0 reads the five
  logs first and fixes the expected verdict before running the tool. Disagreement blocks P1.
- **P1 — pilot, `tests/scheduler`** (38 files incl. `scenarios/`, 163 cases, 53 s measured under load). Scope-limited
  coverage: candidates **and survivors** are inside the scope. Restricting survivors can only lose `redundant`
  verdicts, never create false ones, so no full run is needed. Output: report + at most one deletion commit.
- **P2 — `tests/control` and `tests/flow`** (most of the recorded time), with survivors = the whole root suite, from a
  `test:full` piggyback coverage file (§5.2), only when a release run happens. Evidence in budgeted batches by score.
  Case-level deletions start here if §10 Q2 is ruled.
- **P3 — web suite**, its own universe; the probe works the same under `web/vite.config.ts`.

**Deletion commit** (one per batch, never mixed with other changes):
- deletes the `redundant` files (or cases, after Q2), adds one `still-supported` ledger entry per removal, pasted from
  `report.json`'s `ledger_entries` (`removed`, `survivor` = the killers, `mutation` {`file`, `change`, `removed_test_red`,
  `survivor_red`}, `evidence` {`command`, `log`, `commit`}), copies the cited logs into
  `docs/research/evidence/test-dedup/<id>/`;
- subject `test(dedup): retire N duplicate criteria in <scope> (#644, report <id>)`; body: report path, tool commit,
  coverage commit, the five commands, attribution (Rule 13);
- before it lands: `npm run check:deletions`, `npm test` (affected), `npm run test:dedup -- replay` at the parent commit.
  Merged `--ff-only` like any other branch.

**Rollback**: `git revert <deletion commit>` restores the tests and removes the ledger entries together; nothing else
depends on a deleted test. A later finding that a deleted criterion was needed is recorded as a correction section in
this spec (Rule 13: published spec text is not rewritten) and as a new ledger-adjacent note, and the test comes back by
revert.

## 9. Success criteria (each a command with exit 0 / non-0; Rule 4)

1. `npx vitest run tests/scripts/testDedup.test.ts` — on a fixture repo under `tests/scripts/fixtures/test-dedup/`:
   - `dup.test.ts` asserting exactly what `base.test.ts` asserts → `redundant`, survivor `base.test.ts`;
   - `sameLines.test.ts` covering a subset of `base.test.ts`'s units but asserting a different observable (the error
     text instead of the return value) → `unique` with a witness (coverage subset ≠ assertion redundancy);
   - `vacuous.test.ts` whose only `expect` precedes the call and reads its own binding → `no-kill` with `rule9_shape` set;
   - `spawns.test.ts` exercising the module only through a child process with a fresh env → `blind`, not a candidate;
   - a pair redundant one at a time but not together → only one accepted in the removal set (§3.3 step 3).
   Named mutations of the tool that must turn this red, each seen red once before the criterion counts (Rule 9):
   (a) skip the survivor run and treat "candidate red" as enough → `sameLines` turns `redundant`; (b) treat `cov = ∅` as
   redundant → `spawns`/`vacuous` become candidates; (c) drop the decrement in step 3 → both of the pair accepted;
   (d) count a kill without the re-run → a fixture flake (a test red on its first run only, by a counter file) counts.
2. `npx vitest run tests/scripts/testDedupProbe.test.ts` — the probe's case deltas include the case's own `beforeEach`
   and `afterEach` and nothing from the neighbouring case (pins the hook-order assumption of §3.1).
3. `npm run test:dedup -- validate --report <fixture report>` exits 0, and exits 1 on each of: a `redundant` verdict
   with `|K| < k_min`; a `killed_by` not in `R`; a cited log missing; `tree` ≠ the commit's tree.
4. Main tree untouched by a full `coverage`+`evidence` run on the fixture:
   `git diff --quiet && git diff --cached --quiet && test -z "$(git status --porcelain)"` in the invoking worktree.
5. P0 calibration: `npm run test:dedup -- evidence …` at `948ca338^` (§8) and then
   `node -e 'const r=require(process.argv[1]); const c=r.candidates.find(c=>c.test.endsWith("splitPromptRule136.test.ts")); process.exit(c && c.verdict==="unique" ? 0 : 1)' <report.json>`
   (expected verdict to be re-confirmed from the #660 logs before the criterion is frozen).
6. P1 done: `npm run test:dedup -- replay --report docs/research/evidence/test-dedup/<id>/report.json` exits 0 at the
   report's commit, and `npm run check:deletions` exits 0 on the deletion commit.

## 10. Open questions for the human

1. **New devDependency `@jridgewell/trace-mapping`** (zero-dependency, already present transitively via
   `@tailwindcss/vite`). Alternative: `@vitest/coverage-v8`, which brings remapping but not per-test data. Proposed:
   trace-mapping, pinned.
2. **Case-level deletions** need the ledger to name a removed case. Proposal: allow `removed` entries of the form
   `tests/x.test.ts::<full test name>` for `still-supported`, checked by the test name no longer occurring in the file.
   Until ruled, deletions are whole files only.
3. **`test:full` piggyback** (§5.2) changes the release gate's run by one env-gated setup file. Acceptable, or must
   P2 coverage be a separate full run on an idle machine, requested by the human each time?
4. **`k_min = 3`, `M = 12`**: enough for a `still-supported` entry? #660 used two hand-picked mutants. Proposed default
   stays; the human may raise it for the slow files where deletion saves most.
5. **Blind survivors and `dist`**: rebuilding `dist` per mutant would let subprocess tests count as killers (more
   `redundant` verdicts in `tests/control`) at the cost of one `tsc` build per mutant. Off by default; measure in P2?
