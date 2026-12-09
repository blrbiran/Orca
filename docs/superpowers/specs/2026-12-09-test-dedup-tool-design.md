# Test dedup tool: coverage finds candidates, mutation decides, a ledgered commit deletes

Issue #644, seventh round · 2026-12-09 · Orca session "2026-12-09 round seven" (design subagent) · base: `main` at
`f2799e2b`. Branch `design/644-test-dedup`. Revised in place after an independent review (same day; §12 records every
finding's disposition; the human's rulings on the open questions, relayed by the main session as "都按你的建议做", are
in §11). **§10.3 lists what the implementation changed in §3–§5 after measuring; where they differ, §10.3 wins.**

This spec answers the master design `2026-12-07-four-repository-refactor-master-design.md` §9.10 item 7: "cutting
'duplicate tests' needs per-file coverage or mutation evidence that a removed criterion's mutants stay red elsewhere
(Rule 9); not scheduled until a tool computes it". It reuses the deletion ledger (`docs/superpowers/deletion-ledger.json`,
`scripts/check-deletion-ledger.mjs`, rule `still-supported`, first used by #660) and the lock and duration machinery of
`scripts/test-affected.mjs` (Rule 18), moved into a shared module (§5.1).

Priorities: performance > less technical debt > better algorithm > easier to maintain > less code; least human
intervention that is still safe.

## 1. Goals and non-goals

Goals.
1. Find test **files** whose every observed contribution is also made by other tests, rank them by recorded wall time,
   and attach per-candidate mutation evidence strong enough for a `still-supported` ledger entry.
2. Reproducible evidence: fixed commit, fixed commands, `replay` that re-derives every verdict and exits 1 if one does
   not reproduce.
3. No human in the loop up to the deletion commit.

Non-goals.
- **The tool never deletes.** It writes a report; a separate commit deletes and adds ledger entries.
- No coverage percentage, no coverage gate. No proof of redundancy: sampled mutants are evidence, and say so.
- Deletion is **per file only** (ruling Q2). Case data is collected because a file's verdict needs every case's evidence
  (§4.1), not to delete cases.
- No `test:full` piggyback (ruling Q3, review I9). No `dist` rebuild per mutant (Q5, deferred). No web suite (deferred:
  separate universe, revisit after P1). Not ccloop/ccmem/SyncSkill (Rule 16).

## 2. Measured before the design (feasibility only)

In a `git clone --local` copy at `f2799e2b` in the session scratchpad; `node_modules` by `cp -cR`; vitest 5.0.3,
Node v24.22.3, macOS arm64, 10 CPUs. **Load average 118 → 177 throughout; n = 1.** Feasibility signals, not costs.

| what | command (in the clone) | wall | load start → end |
|---|---|---:|---|
| baseline `tests/scheduler` (38 files, 163 cases) | `ORCA_CCLOOP_BIN=<ccloop>/dist/cli.js node_modules/.bin/vitest run tests/scheduler --reporter=dot` | 53.5 s | 118 → 151 |
| + per-case inspector probe | `node_modules/.bin/vitest run --config vitest.probe.config.ts tests/scheduler --reporter=dot` | 58.9 s | 151 → 150 |
| + `@vitest/coverage-v8` aggregate | `node_modules/.bin/vitest run tests/scheduler --reporter=dot --coverage.enabled --coverage.provider=v8 --coverage.include='src/**' --coverage.reporter=json --coverage.reportsDirectory=../cov-sched` | 54.2 s | 150 → 153 |
| one small file, cold, ×3 | `node_modules/.bin/vitest run tests/gate/shell.test.ts --reporter=dot` | 18.8 / 8.4 / 7.6 s | 150 → 178 |

Facts used below, each with its measurement:
1. Per-case coverage needs no coverage package: `node:inspector` `Profiler.takePreciseCoverage` deltas in a setup file.
   URLs are `file://<clone>/src/<path>.ts`, offsets are into vite's transformed code. (Probe run above; per-case raw
   output for `tests/scheduler`: 2.1 MB, 809 ms total inside `takePreciseCoverage`.)
2. `@vitest/coverage-v8` aggregates per run, so per-file data would need one vitest start per file. Not installed.
3. Subprocess criteria are invisible in-process: `grep -rlE 'child_process|spawnSync|execFileSync|execa' tests
   --include='*.test.ts' | wc -l` → 152 of 1,164 root test files at `f2799e2b`; in the probe run 9 of 163 scheduler cases
   recorded zero `src/` scripts.
4. A clone outside the sibling layout fails real-ccloop tests (8 files / 17 cases red without `ORCA_CCLOOP_BIN`).
5. Universe (coverage-v8 JSON above, `src/**`): 59,042 statements, 48,292 branch arms, 11,022 functions, 607 files.
   Root: 1,164 test files (`find tests -name '*.test.ts' | wc -l`); web: 299 (`find web/tests -name '*.test.ts*'`).
6. Time concentration: vitest results cache at the time (`node_modules/.vite/vitest/<hash>/results.json`, 494 files with
   a recorded per-file wall, under parallel load): `tests/control` 355 files / 8,674 s; 107 files ≥ 30 s held 7,093 of
   10,793 s. A static census of the ≥ 30 s files (relative-import closure over `tests/` + `src/` reaching
   `child_process`/`worker_threads`; `scratchpad/p0/static-spawn.mjs` at `f2799e2b`) found **110 of 110** reach a spawn
   module, i.e. static analysis cannot say which are blind; §10 records the dynamic census.

## 3. Coverage → candidates

### 3.1 Probe

`scripts/test-dedup/probe.ts` is copied into the clone (`.test-dedup/probe.ts`, so it binds the clone's own vitest)
and put **first** in `setupFiles` of a derived config the tool writes there (`.test-dedup/vitest.config.mjs` = the
clone's root config with the probe prepended). The repo's config is not changed.

- **Module top level** (before any test module is collected; review C2/I3): `Profiler.enable`,
  `startPreciseCoverage({ detailed: true, callCount })`, `Debugger.enable` (script sources, §3.2), then one take that is
  discarded. Module top-level code of `src/` and the collection phase therefore land in the file's **load** bucket.
- `beforeEach(ctx)`: take → append to **load**; set the current case to `ctx.task.id` (review I4: the task id, not the
  name, is the key; the name is kept for display).
- `afterEach(ctx)`: take → the **case** delta (includes the file's own `beforeEach`/`afterEach`, vitest's default
  `sequence.hooks: "stack"`; pinned by a criterion, §9).
- `afterAll`: take → **load**; write one JSON per test file.
- **Spawn wrapper** (review C3): `child_process.{spawn, spawnSync, fork, exec, execSync, execFile, execFileSync}` and
  `worker_threads.Worker` are wrapped at module top level (`syncBuiltinESMExports()` so ESM named imports see the
  wrappers). Each call is recorded against the current case, or against load outside a case. A call is **blinding**
  unless its executable is a known non-Orca tool (`git`, `ps`, `uptime`, `lsof`, `kill`, `sysctl`, `tar`, `du`, `rsync`,
  `sleep`, `true`, `false`, `cat`, `ls`, `which`, `id`); `fork`, `Worker`, node, `bin/orca`, any script path, any other
  executable, and any shell command with a metacharacter (`;|&$\``) are blinding. A file with any blinding call, in any
  case or in load, is **partially-blind** and is never a candidate. (Exempting plain non-Orca tools refines C3: they do
  not run `src/`, and the setup files' leaked-process check runs `ps` in every file and would otherwise blind them all.
  The exemption list is code, printed in every report.)
- Child coverage via `NODE_V8_COVERAGE` is **off** (review I13).

### 3.2 Units (review C5)

Two passes per script (a script is a `src/` URL plus the sha-256 of its transformed source, review I6):
1. Flatten each test's V8 ranges per script to covered segments (inner ranges override outer; count > 0 kept).
2. Cut every script at the union of **all** tests' segment boundaries; the resulting **atoms** are the units. Two tests
   that saw different block splits of the same function are then compared on the same atoms.

Transformed sources (with their inline source maps) are written once per hash during the coverage run
(`sources/<sha>.js`), so remapping (`@jridgewell/trace-mapping`, now a devDependency, ruling Q1) never depends on a
cache that might change. `callCount: false` (binary coverage) is evaluated in P0 against `true`: same atoms and lower
wall ⇒ default `false`; the measurement is in §10.

### 3.3 Redundancy and the removal set (file level, review I5)

`cov(f)` = load ∪ all cases of file `f`, a sorted `Uint32Array` of atom ids; `S = Σ|cov(f)|`.
1. Eligible = baseline green 2/2, not partially-blind, at least one case ran, not in `docs/handoff/known-load-flakes.md`,
   not on the denylist (crash/auth/transport/corruption, by path or case name). **Survivor-capable** = green, not
   partially-blind, at least one case ran (flakes excluded).
2. `c[u]` = number of survivor-capable files covering `u`; postings `u → files`. O(S).
3. Coverage-redundant: eligible, `cov(f) ≠ ∅`, and no `u ∈ cov(f)` with `c[u] = 1`.
4. Removal set: walk coverage-redundant files by score descending (path ascending on ties); accept `f` iff every
   `u ∈ cov(f)` still has `c[u] ≥ 2`, then decrement those `c[u]`. O(S + N log N). `R` = survivor-capable files minus
   the accepted set; every evidence check uses this `R`, so a batch deletion is checked as a batch.
5. Score = the file's wall in the coverage run × `mean_u (1 − 1/c[u])`. (Dominators, lines-of-code and a slowest-unique
   list were dropped: Rule 2, review.)

### 3.4 Forcing candidates
`--candidates <file>...` evaluates the named files in `evidence` even when coverage does not propose them (calibration,
§8); they are marked `forced` and use the same `R`.

## 4. The evidence gate (mutation)

Coverage subset is not assertion redundancy; and Rule 9's two lessons (a criterion that never ran; an assertion before
the call reading the test's own value) are invisible to coverage. Mutation decides.

### 4.1 Verdicts (file level, every case accounted, review C1/C4/I1)

For candidate `f` with cases `C(f)` (those that ran in the baseline), over up to `M = 12` mutants:
- a mutant **is killed by `f`** iff some case of `f` fails on two consecutive runs (the second confirms); a red that
  does not repeat makes `f` **inconclusive** (flaky);
- a **candidate run that hits the wall cap** makes `f` **inconclusive** (C4);
- a mutant killed by `f` **is killed elsewhere** iff some `s ∈ R` fails with an **assertion failure** (not a timeout,
  not a crash or collection error), and `s` then passes on the **unmutated** tree immediately after (control run), and
  `s` is not in `known-load-flakes.md` (C4);
- **unique**: a mutant killed by `f` and not elsewhere (the witness). Stop at the first.
- **redundant**: every generated mutant up to `M` tried (no early stop, I1), at least `k_min = 3` killed by `f`, every
  one killed elsewhere, and **every case of `f` killed at least one of them** (C1). The ledger's survivors are the union
  of the killers.
- **no-kill**: `f` killed nothing; reported with a static Rule 9 shape check (an `expect` whose subject is a binding
  the case assigned from a literal, before the case's first call of an imported `src` function).
- **inconclusive**: anything else, including a case with zero kills.

### 4.2 Sites and operators

Sites, in this order, up to `M`:
1. **Assertion-guided (mandatory first; review C2).** From `f`'s text: string literals (≥ 4 chars) inside `expect(...)`
   statements, and identifiers imported from `src/` used inside them. In every `src` file `f` covers (load included,
   so top-level constants count): string literals equal to, containing or contained in such a literal (≥ 8 chars);
   the declaration of each such imported constant; and every array element, object property or `+` term that is a
   reference to that constant in its declaring file.
2. **Coverage-guided.** `f`'s atoms by `c[u]` ascending, mapped to the innermost mutable node at the atom start.

Operators: statement deletion; condition negation; `<`↔`<=`, `>`↔`>=`; `&&`↔`||`, `??`→`||`; string → `""`,
`true`↔`false`, `n`→`n + 1`; `return e`→`return undefined`; **delete an array element / object property / `+` term**
(new, review C2: the #660 mutant shape). A mutant that fails to collect is discarded and logged.

### 4.3 Which tests run per mutant

1. `f` alone (whole file; the tool's reporter gives per-case states and error kinds).
2. If killed and confirmed: survivors `R ∩ postings(atom of the site)` (file level), fastest first, one vitest
   invocation with `--bail=1`; the first qualifying failure gets a control run on the restored tree. If the site's atom
   cannot be mapped, the postings of every atom of that `src` script are used (a superset).
There is no import-graph fallback (review I2: blind files are not survivors; the fallback could only add runs that
cannot kill). Wall cap per run: `max(60 s, 3 × the file's coverage-run wall)`; `--run-timeout-ms` overrides.

## 5. Isolation and reproducibility

### 5.1 Where and how it runs
- In a `git clone --local --no-hardlinks` of a clean commit under `ORCA_TEST_DEDUP_DIR` (default a new `0700` dir
  under `os.tmpdir()`; Rule 17). `node_modules`: `cp -cR` from the invoking checkout, or a symlink with
  `--link-node-modules` (fixtures). The invoking worktree is never written (§9).
- Env: only `ORCA_CCLOOP_BIN` by default, resolved like the checkout's tests do (`../ccloop/dist/cli.js` from the
  invoking checkout) and passed explicitly; `--env NAME` adds others (review I12). Recorded in the report.
- Baseline: the scope runs twice; red or flaky files leave both candidates and survivors and are listed.
- After every mutant: `git checkout -- <file>`; `git diff` and `git diff --cached` must be 0 bytes, else abort.
- **Lock (review I8):** every vitest invocation holds the machine-wide gate lock (`scripts/gateShared.mjs`, extracted
  from `test-affected.mjs`, review I7) and passes a nested `ORCA_GATE_LOCK` to the child. Before taking it, the tool
  waits while `load1 / cpus > --max-load-per-cpu` (default 4), polling every 15 s, at most `--load-wait-seconds`
  (default 300) per invocation, then runs and counts the run as `under_load` in the report.

### 5.2 Commands
```
npm run test:dedup -- coverage --scope <dir|file>... --commit <sha> --out <dir>
npm run test:dedup -- rank     --out <dir>
npm run test:dedup -- evidence --out <dir> [--candidates <file>...]
npm run test:dedup -- replay   --report <report.json>
npm run test:dedup -- validate --report <report.json>
```
`rank` is pure (Rule 5). `replay` re-applies each verdict's recorded mutants in a fresh clone at the report's commit and
exits 1 if any candidate, survivor or control outcome differs. `validate` exits 1 on: a `redundant` verdict with fewer
than `k_min` kills, a case without a kill, a killer outside `R`, a missing log, or a `tree` that is not the commit's.

### 5.3 Report
`report.json` (schema 1): commit, tree, scope, env, node/vitest versions, uptime start/end, commands, `under_load`
count, universe counts (files, atoms, partially-blind with the blinding commands, skipped, red), candidates (score, wall,
verdict, mutants with `{file, start, end, replacement, operator, site, candidate, killed_by, control, logs}`, witness,
Rule 9 shape), and ready-to-paste ledger entries. `summary.md` beside it. Logs a deletion cites are copied to
`docs/research/evidence/test-dedup/<id>/`.

### 5.4 Ledger (ruling on review I10)
`still-supported` entries written by the tool carry `mutation.mutants[]` (`{id, file, change, killed_by[], log}`),
`evidence.logs[]` and `evidence.k_min`. `check-deletion-ledger.mjs` additionally requires, **when `mutation.mutants` is
present**: `evidence.logs` has ≥ `k_min` entries (default 3) that all exist, every mutant names a killer, and the
`survivor` set equals the union of `killed_by`. Older entries are checked as before.

## 6. Risks

| risk | handling |
|---|---|
| flaky tests | baseline 2/2; candidate reds confirmed; survivor kills need an assertion failure + green control + not listed in `known-load-flakes.md` |
| slow tests | wall cap per run; survivors fastest first; a candidate timeout is inconclusive |
| opt-in tests (`describe.skipIf(!realBinary)` etc.) | a file with no case run is `skipped`: never a candidate or survivor |
| subprocess / worker criteria | partially-blind, never candidates, never survivors |
| crash/auth/transport/corruption criteria | denylist; never candidates (retirement spec Batch 2) |
| text-read assets (`TEXT_READERS`) | not `src/`, invisible to coverage; a candidate that reads them is still judged by its mutants only |
| load | §5.1 threshold; `under_load` counted; numbers labelled |

## 7. Cost

No fixed cost: §10 holds the P0 numbers (command, commit, `uptime`). Formula: coverage ≈ scope run × (1 + probe
overhead); evidence ≈ Σ candidates (M × candidate run × (1 + confirmations) + kills × (bailing survivor run + control)).

## 8. Rollout

- **P0** — the tool, its criteria (§9), the ledger extension, the shared gate module, and calibration on #660 at
  `a9c55240^`: scope `tests/control/splitPromptRule136.test.ts`, `tests/control/splitPromptRules130135.test.ts`,
  `tests/control/requirementSplit.test.ts`. The recorded log `docs/research/evidence/660-split-136-mutant-removed.log`
  shows the #136 mutant (the `NO_VERIFY_ONLY_RULE` element dropped from the V5 assembly) red in the 136 file and not in
  the 130135 file (`···x·`), so the expected verdict for `splitPromptRule136.test.ts` is **unique**. Reaching it needs
  C2's element deletion and I3's load coverage (the constant and the array are top-level).
- **P1** — `tests/scheduler` (including `scenarios/`), candidates and survivors inside the scope (restricting survivors
  can only lose `redundant` verdicts). A deletion commit only if every `redundant` condition holds.
- Later — `tests/control`, `tests/flow` with survivors widened to the whole root suite; web suite; case-level deletion
  (needs a ruling).

**Deletion commit** (one per batch, nothing else in it): delete the files, add the report's ledger entries, copy the
cited logs; subject `test(dedup): retire N duplicate test files in <scope> (#644, report <id>)`; gates:
`npm run check:deletions`, `npm test`, `npm run test:dedup -- replay`. **Rollback**: `git revert`.

## 9. Success criteria (commands; Rule 4)

1. `npx vitest run tests/scripts/testDedup.test.ts` — pure parts: range flattening and atom cutting; the removal set;
   verdicts; site generation; operators.
2. `npx vitest run tests/scripts/testDedupFixture.test.ts` — end to end on a fixture repository built at run time from
   `tests/scripts/fixtures/test-dedup/*.fixture.ts` (review I11): `base`/`dup` → exactly one `redundant` with the other
   as survivor; `sameLines` (same lines, different observable) → `unique`; `vacuous` → `no-kill` with the Rule 9 shape;
   `spawns` → partially-blind; `skipped` → skipped; `multi` (one case kills nothing) → `inconclusive`; `slow` (a mutant
   loops forever) → `inconclusive`; `prompt` (#660 shape: top-level constant in a top-level array) → `unique` through an
   assertion-guided element deletion. Also: the fixture source repository's `git status --porcelain --ignored` and
   `git diff` are byte-identical before and after, and the probe's hook order (§3.1) is pinned.
3. Named mutations of the tool, each seen red once in a `git clone --local` copy, log
   `docs/research/evidence/test-dedup/criteria-mutations.log`:
   (a) survivor step skipped; (b) empty coverage counted as redundant; (c) no decrement in the removal set;
   (d) a candidate red counted without the confirming run; (e) a zero-kill case ignored (C1); (f) the spawn wrapper
   not installed (C3); (g) a candidate timeout counted as a non-kill (C4); (h) assertion-guided sites dropped (C2);
   (i) the clone directory pointed at the source repository (§9.2 tree check).
4. `npx vitest run tests/scripts/deletionLedger.test.ts`: mutants present and logs < `k_min` → 1; survivor ≠ union of
   killers → 1; old entries unchanged → 0.
5. Calibration: `node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const c=r.candidates.find(c=>c.file.endsWith("splitPromptRule136.test.ts"));process.exit(c&&c.verdict==="unique"?0:1)' <out>/report.json`
   (with `--candidates` forcing the file if coverage does not propose it; §10 says which).
6. P1: `npm run test:dedup -- validate --report <report>` → 0; and, if a deletion was made, `npm run check:deletions` → 0
   and `npm run test:dedup -- replay --report <report>` → 0.

## 10. P0/P1 results

Session "2026-12-09 round seven", branch `design/644-test-dedup`. Tool commits named per number. Machine: 10 CPUs,
other agents' gates running throughout; every coverage/evidence run below held the machine-wide gate lock. Raw output
under the session scratchpad (`p1b/`, `calib660b/`, `mut/`); what a deletion cites is copied into
`docs/research/evidence/test-dedup/`.

### 10.1 P0

**Criteria.** `npx vitest run tests/scripts/testDedup.test.ts tests/scripts/testDedupFixture.test.ts` → 25 passed (`81efbcdd`).
Named mutations (a)–(j), each alone in a `git clone --local` copy, restored to 0 diff bytes:
`docs/research/evidence/test-dedup/criteria-mutations.log` has 10 `RED` lines. (j) — an unfinished survivor run not
made inconclusive (added after P1, §10.3 item 6) — was first **GREEN** at `3f8d072d` (one kill was already below
`k_min`); the criterion was strengthened to three kills (`81efbcdd`) and then went red.

**Probe overhead, `tests/scheduler` at `fb704a38`** (`npm run test:dedup -- coverage --scope tests/scheduler`; wall
measured after the lock is taken, `fb704a38`'s fix):

| run | probe | plain | load (1/5/15 min) at start |
|---|---:|---:|---|
| a | 36.8 s | 32.3 s | 27 / 48 / 66 |
| b | 28.4 s | 27.6 s | 21 / 28 / 43 |
| c | 29.2 s | 26.4 s | 8 / 11 / 22 |
| `--call-count 1` | 27.7 s | 26.1 s | 42 / 19 / 24 |

Probe ≈ +3–14% (n = 3). `callCount: true` vs `false`: same 16,260 atoms and the same coverage-redundant set; no wall
difference beyond noise ⇒ default stays `false`. `rank` over 38 files: 0.2–0.7 s. Coverage output 24 MB, of which
18 MB transformed sources.

**Blindness census of the slow files** (the 120 files the vitest results cache recorded at ≥ 30 s on 2026-12-09
02:17; `coverage --probe-only --commit fb704a38 --scope <the 120>`; tool `0fec29e4`; 766 s; load 16 → 17):
**53 partially blind, 67 not** (61 of those green in the clone; 6 red there — panel tests without `web/dist`, and three
`tests/control` files). Blinding spawns, first per file: `spawn sh` 37, `execFileSync sh` 3, `spawn node` 3,
`execFileSync mkfifo` 3, `spawn tsx` 2, others 1 each. The first census (tool `fb704a38`) had 116 of 120 blind: 106 of
them by `ioreg` (`src/service/serviceLock.ts`'s machine-id query), which cannot run Orca code — it is now on the
non-Orca list (§10.3 item 7). **So the performance case is not closed:** 61 slow, green, not-blind files (44 in
`tests/control`, 10 `tests/panel`, 7 `tests/flow`) can be candidates in a wider pass.

**#660 calibration** (`coverage --commit a9c55240^ --scope <the three files>`, `rank`, `evidence --candidates
tests/control/splitPromptRule136.test.ts`; tool `8083cc5a` + the then-uncommitted per-case/promisify fixes; at
`ada3cfde`): the coverage step itself proposed `splitPromptRule136.test.ts` (no forcing needed); verdict **unique** —
the witness is the assertion-guided `NO_VERIFY_ONLY_RULE` declaration → `""`, red only in the 136 file; the shared
header literal was killed by `tests/control/requirementSplit.test.ts` as well. Same verdict as the recorded #660 logs
(`···x·`), through a different mutant. Spec §9.5's command exits 0 on that report.

### 10.2 P1 — `tests/scheduler` (38 files, 163 cases) at `fb704a38`

Coverage: all 38 green; 6 partially blind (`ccloopRunner`, `harvest`, `S5`, `S6`, `S9`, `S16`: they start
`node`/ccloop); `reconcile.test.ts` excluded as a known load flake; 16,260 atoms; **14 coverage-redundant, all 14 in
the removal set** (the scheduler's scenario files share most of their code).

Evidence was run three times; each earlier run exposed a tool fault (§10.3 items 4–6) before any deletion:
- v1 (`fb704a38`): 8 no-kill, 3 unique, 2 redundant, 1 inconclusive — but 12 of 12 mandatory sites of `S13`/`S11` were
  the literal `"rejected"` in unrelated modules, and the rarest atoms were import lines.
- v2 (`fdb28187`): 5 no-kill, 5 unique, 2 redundant, 2 inconclusive; `validate` ok; **`replay` exit 1**: three
  `unique` witnesses (`S11`, `S12`, `writeSet`) were killed by survivors after all — the survivor runs had used
  `--bail` and reported every file "pending" after 686 ms.
- v3/v4: discarded — they overlapped on one clone (§10.3 item 12).
- v5 (`349d9d80`, alone; load 8 → 12; `evidence --out <cov-a> --id p1-scheduler-v5`, then `validate` exit 0 and
  `replay` exit 0 — every verdict reproduced): **4 redundant** (`preflight.test.ts`, `scenarios/S4`, `S11`, `S12`),
  3 unique (`emptyRequiredChecksWarning`, `preflightUnreadableRepo`, `writeSet`), 5 no-kill (`sandbox`,
  `planWiresPreflight`, `planPrintsBase`, `S17`, `premise`), 2 inconclusive (`S13`: a case with no kill; `S22`: 1 kill).

**Deleted: `tests/scheduler/preflight.test.ts` only** (one case, the unit-level "a clean plan has zero rejections";
5 kills in `src/scheduler/preflight.ts`, each also red by assertion in `scenarios/inputRejections.test.ts` or
`scenarios/S19.test.ts` with a green control; only historical references in `.superpowers/sdd/`). Ledger entry
`644-dedup-p1-scheduler-v5-preflight`; evidence `docs/research/evidence/test-dedup/p1-scheduler-v5/` (the report and
the 19 cited logs). Recorded wall saved: 2.1 s.

**Kept although `redundant`, for the human** — the evidence holds, but deleting is not certain:
- `scenarios/S4.test.ts` is spec scenario "S4 (spec 5.3)" and `src/scheduler/reconcile.ts` cites it ("See scenario S4
  and mutation `M-EMPTYCHK`"); deleting it leaves that reference dangling.
- `scenarios/S11.test.ts` / `S12.test.ts` also claim "before anything touches the target repo"; no sampled mutant
  reached that side-effect claim, so the kills prove the rejection codes, not that part.

Performance: P1's gain is one 2.1 s file. The census (§10.1) says the slow files are not out of reach (61 green,
not blind), so the next pass is `tests/control` with survivors widened to the whole root suite.

### 10.3 As-built changes to §3–§5 (each forced by a measurement above)

1. **Per-case coverage is opt-in** (`--per-case`). Two inspector takes per case made one 3-file run take 930 s against
   15 s plain (`tests/control/requirementSplit.test.ts`); file verdicts need file-level coverage only (case evidence
   comes from the reporter). The hook-order criterion runs with `--per-case`.
2. **Spawn wrappers keep the real function's properties** (`util.promisify.custom`): without it 22 of 38 scheduler
   files went red under the probe (`(await execFileAsync(...)).stdout` was undefined).
3. **vite's export getters are not units**: a test that reads export `B` covered `B`'s generated getter and looked
   unique against one that reads `A` (fixture `prompt`); the `Object.defineProperty(__vite_ssr_exports__, …)` lines
   are subtracted from every script's segments.
4. **Sites**: coverage-guided mutants must start inside an atom the candidate covered; per atom, sites are taken round
   robin (rarest atom first) so `M` spreads over the file's code; import/re-export lines are skipped. Assertion-guided
   sites take at most `⌈M/2⌉`: names the test imports first, then literals in the modules it imports (≥ 8 chars), then
   literals elsewhere only if ≥ 16 chars.
5. **Run logs per evidence id** (`runs/<id>/`), and every report records `toolCommit` and `toolDirty`.
6. **Survivor runs do not use `--bail`**, and a survivor run in which some file did not finish makes the candidate
   inconclusive (`survivors-unfinished`), never unique. Found by `replay` (§10.2 v2).
7. **`ioreg` is a non-Orca tool** (census, §10.1). Blinding spawns are recorded by distinct command.
8. **The load-wait budget is one per command, not per vitest call**: at load 60–180 all day, 300 s per call multiplied
   every run. `waitForLoad` spends the budget once and then counts runs as `under_load`.
9. **`ORCA_CCLOOP_BIN`** falls back to `../ccloop` beside the *main* checkout of a linked worktree (the first P1
   coverage run in a worktree failed 8 files without it).
10. **Run wall is timed after the lock and the load wait**: the first calibration reported a 1,036 s "probe run" that
    was mostly queueing behind another agent's gate.
11. `--probe-only` (census) writes coverage that `rank` refuses.
12. **One evidence run per clone** (`evidence.pid`), and evidence refuses a clone with uncommitted changes: a v3 and a
    v4 run overlapped on the same clone in this session and left a mutant in `src/scheduler/graph.ts`; both were
    discarded and v5 ran alone.

## 11. Rulings on the open questions (main session, human: "都按你的建议做", 2026-12-09)

1. `@jridgewell/trace-mapping` as a devDependency — yes.
2. Case-level deletion — deferred; file level only.
3. `test:full` piggyback — dropped (review I9).
4. `k_min = 3`, `M = 12` — kept, with C2's mandatory assertion-guided sites; may be tuned after P0 calibration.
5. `dist` rebuild per mutant — deferred.

## 12. Independent review disposition

| # | finding (short) | disposition |
|---|---|---|
| C1 | file deletion must still account every case | adopted: §4.1 every case must kill; zero-kill case ⇒ inconclusive; fixture `multi` |
| C2 | probe first, top-level start; assertion-guided sites; element/property/term deletion | adopted: §3.1, §4.2; fixture `prompt` |
| C3 | wrap spawn/fork/exec*/Worker; spawned ⇒ partially-blind, never a candidate | adopted with one refinement: plain non-Orca tools (`git`, `ps`, …) are not blinding, because they cannot run `src/` and the setup files' `ps` check would blind every file; the list is printed in the report |
| C4 | candidate timeout ⇒ inconclusive; survivor kill = assertion failure + green control + not a known flake | adopted: §4.1 |
| C5 | unit identity: two passes, atoms cut at all boundaries; evaluate `callCount:false` | adopted: §3.2; measurement in §10 |
| I1 | redundant must not stop early | adopted |
| I2 | §4.3 step 4 fallback unsound/useless; dry-run needs `--base HEAD` | adopted by deleting the fallback (no dry-run call remains) |
| I3 | top-level code and collection missed | adopted: probe starts at module top level; load bucket |
| I4 | key cases by task id | adopted |
| I5 | `c`, `R`, postings per file | adopted: §3.3 |
| I6 | persist transformed sources / maps by hash at run time | adopted: §3.2 |
| I7 | extract shared gate code from `test-affected.mjs` first; handle its tests | adopted: `scripts/gateShared.mjs`; the `test-affected` criteria rerun unchanged |
| I8 | lock every vitest call; nested lock to children; load threshold | adopted: §5.1 |
| I9 | `test:full` piggyback cannot work | adopted: dropped |
| I10 | ledger needs the mutant list | adopted per ruling: §5.4 |
| I11 | fixtures as `.fixture.ts`, copied at run time | adopted |
| I12 | env allowlist default only `ORCA_CCLOOP_BIN` | adopted |
| I13 | child coverage off in P0 | adopted |
| criteria | add (e)–(h); tree check needs a mutation and `--ignored`; replay non-reproducible ⇒ 1; JSON.parse; baseline `a9c55240^` | adopted: §9, §8; (i) added for the tree check |
| facts | three Minor corrections; measurement commands | adopted: §2 carries the command of every number |
| Rule 2 | drop dominators, score detail, slowest-20, bitset clause, web phase | adopted |
| P0 first | how many ≥ 30 s files are not (partially) blind | adopted: §2 static census (inconclusive) + §10 dynamic census |

## 13. Round eight (2026-12-09): a child process blinds only if node started in its tree

Appended by Orca session "2026-12-09 round eight" (#644 D8, subagent), branch `chore/644-r8-dedup-p2` from `main`
`b7bf4100`. Nothing above is edited; where this section and §3.1 / §10.3 item 7 differ, this section wins. Human ruling
(relayed by the controller, "do as recommended"): do not parse shell scripts; detect node starts dynamically through
`NODE_OPTIONS=--import <probe>`; a non-node child whose tree started no node process cannot run Orca code and does not
blind; if node did start, collect child coverage only if review I13's reason is answered, else keep the file
partially blind.

### 13.1 Why

§10.1's census left 53 of the 120 slow files partially blind; the first blinding call of 37 of them is `spawn sh` and
of 3 more `execFileSync sh` / `execFileSync /bin/sh` (census report `fb704a38`, tool `0fec29e4`). Most `spawn sh` calls
come from `src/control/checkCommand.ts:83` (`sh -lc <check command>`). The §3.1 rule blinds every shell call with a
metacharacter and every executable off a fixed list, so it cannot tell `sh -c 'true | cat'` from
`sh -c 'node dist/cli.js'`.

### 13.2 Design

1. **Injection.** The probe's wrapper (§3.1) gives every call of `spawn`, `spawnSync`, `execFile`, `execFileSync`,
   `exec`, `execSync` and `fork` a call number and rewrites its options' environment: `env` = the call's own
   `options.env` if it has one, else `process.env`, with `NODE_OPTIONS` = that environment's existing `NODE_OPTIONS`
   followed by `--import=<url>`. `<url>` is the file URL of `.test-dedup/childProbe.mjs` in the clone with the query
   `?d=<encodeURIComponent(call dir)>`, call dir = `<coverage out>/children/<random id of this test file's probe>/<call
   number>`. An options object is inserted where Node's signature puts it when the call has none. `Worker` is not
   injected: it runs in-process, outside the probe's inspector session, and keeps blinding as before.
2. **Child probe** (`childProbe.mjs`, plain JavaScript, imports `node:fs` only, copied into the clone with the probe):
   when a node process starts it creates the call dir (`0700`) and writes `<pid>-<random>.json` (`0600`) with `pid`,
   `ppid`, `argv` and `execArgv` (each entry ≤ 200 characters), and `cwd`; it writes nothing to stdout or stderr. It
   runs before the process's own entry module. If it cannot write, it throws, so that node process fails to start:
   the test goes red in the probe run and stays green in the plain run, the file is `flaky` and leaves both candidates
   and survivors (§5.1). A broken channel is never silently "no node".
3. **Decision**, in the CLI after the coverage run (so a record written at any moment before the run ended counts; a
   node process that starts after its test file finished cannot have affected that file's assertions): a call
   **blinds** iff its API is `fork` or `Worker`, or its call dir holds at least one record. A file is partially blind
   iff one of its calls blinds (unchanged). Every call is kept in the coverage output, blinding or not, with the first
   recorded node process (`argv`, `execArgv`) on a blinding one, so a reader can see what was judged node-free.
4. **Removed:** the non-Orca tool list (`scripts/test-dedup/nonOrcaTools.mjs`, §3.1's exemption and §10.3 item 7) and
   the shell-metacharacter rule. Node starting is the observable that matters, and it judges `git`, `ps` or `ioreg`
   by the same rule (a `git` hook that starts node now blinds, where the list exempted it). Reports record
   `childProbe: true` in place of `nonOrcaTools`.

Why this is enough: Orca's code is TypeScript/JavaScript, and only node runs it. No test or `src` file spawns another
JavaScript runtime (`git grep -n -E '\b(bun|deno)\b' -- tests src | grep -E 'spawn|exec'` → no match, exit 1, at
`b7bf4100`). Every node process in the tree inherits `NODE_OPTIONS` unless something between clears or replaces it.
Verified by hand at `b7bf4100` (scratchpad `r8/nodeopt/check.log`): `NODE_OPTIONS=--import=<url>?d=<dir> sh -c 'node -e
…; true | cat'` wrote one record; `sh -c 'printf 2; true | cat'` wrote none; an existing `NODE_OPTIONS` value kept its
effect beside the import.

### 13.3 What it does not see (named, not closed)

- **A tree that clears or replaces `NODE_OPTIONS` (or the whole environment) before starting node** — `NODE_OPTIONS=
  node …`, `env -i`, an env file that sets it. Verified: `sh -c 'NODE_OPTIONS= node -e 0'` wrote no record. Measured
  footprint (`git grep -n -E 'NODE_OPTIONS|env -i|\benv -u\b' -- src tests bin scripts flows skills` at `b7bf4100`):
  `src/service/config.ts:105` sets `NODE_OPTIONS=""` in the panel service's env file, which `run.sh` sources before
  `exec node` — reached by `tests/service/*` (outside P2's scope); `tests/chain/cli.test.ts` passes its own
  `NODE_OPTIONS=--require <recorder>`, which the merge keeps. Partial backstop: §4.1 (C1) requires every case of a
  candidate to kill a sampled mutant of its in-process coverage; a case whose behaviour lives only in an unseen child
  kills none and makes the file inconclusive.
- A process that runs Orca code without node (none exists in the repository, above).
- Calls that bypass `child_process` / `worker_threads` (as before, §3.1).

Rejected alternatives: parsing shell text (ruling); a `node` shim first on `PATH` (bypassed by absolute paths, and
most tests spawn `process.execPath`); `NODE_V8_COVERAGE` as a second detection channel (also an environment variable,
so `env -i` defeats both; it turns on coverage in every child and writes only at a normal exit; it would close only the
`NODE_OPTIONS`-only clearing, whose one instance is outside P2's scope).

### 13.4 Child coverage stays off (review I13)

The review's own text is not in the repository; §12 keeps only its disposition ("child coverage off in P0"). The reason,
reconstructed from the pre-review design (`02951b34` §3.1: `NODE_V8_COVERAGE` per file, attributed only for `dist/`
scripts mapped back to `src/` through `dist`'s source maps) and the rulings, has three parts:
1. Mutants are written to `src/` and `dist/` is not rebuilt per mutant (ruling Q5): code a child runs from `dist/`
   can be neither mutated nor kill, so counting it in `cov(f)` adds atoms no evidence can check.
2. A child's scripts are transformed by `tsx`/`tsc`, not vite: different sources, so different script keys (§3.2); its
   atoms never meet in-process atoms, and the evidence step could map a site into them only through maps nobody saves.
3. A child given a fresh environment drops the variable (now: the §13.3 residual).

This round answers none of 1–2 and only part of 3, so **a file whose child tree started node stays partially blind**;
`NODE_V8_COVERAGE` stays off. (The reviewer is asked to check the reconstruction.)

### 13.5 Criteria (each seen red once, Rule 9)

- Fixture additions (`tests/scripts/fixtures/test-dedup/`, both importing a new `src/shell.ts` used by no other
  fixture, so they cannot change the `base`/`dup` survivors):
  `shNode` — `spawnSync("sh", ["-c", "<node> -e <prints a number>"], { env: { PATH } })` (an explicit env without
  `NODE_OPTIONS`) and an assertion on its output ⇒ partially blind, and its blinding call carries the node process's
  `execArgv`; `shPlain` — `spawnSync("sh", ["-c", "printf 2; true | cat"])` (metacharacters, no node) and an assertion
  on its output ⇒ not partially blind and in `R`. `spawns` (direct node child) stays partially blind.
  Command: `npx vitest run tests/scripts/testDedupFixture.test.ts`.
- Named mutations, each alone in a `git clone --local` copy, appended to
  `docs/research/evidence/test-dedup/criteria-mutations.log`:
  (k) no injection (the wrapper passes the options through) ⇒ the `shNode` and `spawns` criteria red;
  (l) injection only into calls without their own `env` ⇒ `shNode` red;
  (m) §3.1's static rule restored (any non-listed executable or shell metacharacter blinds) ⇒ `shPlain` red.
  Existing (f) (wrapper not installed) keeps its meaning.

### 13.6 Measurement to report

The §10.1 census re-run with this tool: `coverage --probe-only --scope <the same 120 files>` at this branch, with
`uptime` at start and end; reported per §10.1 class (first blinding call), and in particular how many of the 37
`spawn sh` files are no longer partially blind. Cost per node child: one extra ESM import before its entry; the census
wall is reported with its load, not compared with §10.1's 766 s as a cost.

## 14. §13 review disposition (2026-12-09, round eight)

Independent review of §13 at `90114e11`, relayed by the controller: approve with fixes; every finding is adopted.
§13's text stays as committed; **where this section differs from §13, this section wins.**

| # | finding (short) | disposition |
|---|---|---|
| C1 | `promisify(execFile)` / `promisify(exec)` bypass the wrapper: `keep()` copies the real `util.promisify.custom`, which closes over the unwrapped function (32 files at `b7bf4100` use the form, several start node) | adopted: each wrapper gets its own `[util.promisify.custom]` that records, injects the env and then calls the real custom function. Fixture `shNodeAsync` (`promisify(execFile)("sh", ["-c", "<node> -e …"])` ⇒ partially blind); mutation (n) "custom not wrapped". §10.1's census ("67 not blind") had this hole too and is re-run; P1's `tests/scheduler` coverage is re-run probe-only and compared with v5's six blind files. The item-2 runs (round eight) ran vitest directly on named files and used no blindness classification. |
| I2 | rewrite must copy, never mutate | adopted: the call gets `{ ...options, env: { ...(options.env ?? process.env), NODE_OPTIONS } }`; neither the caller's object nor `process.env` changes. Fixture `shared` (two calls sharing one options object; asserts the object and `process.env.NODE_OPTIONS` unchanged, so a mutating wrapper turns it red under the probe ⇒ `flaky`); mutation "mutate in place". |
| I3 | fail-loud overstated | adopted. The parent wrapper creates the call dir (`0700`) before it spawns; the child probe only writes into it (no `mkdir`) and throws on any failure. The guarantee is restated: **a node child whose record cannot be written fails to start** — not "the test goes red". Residual named: a test that expects a non-zero child exit, or starts a child and never looks at it, stays green with no record (judged node-free). The census reports files red under the probe but green without it separately (§14.2). Criterion: `tests/scripts/testDedup.test.ts` starts node with the child probe pointed at a call dir that is an existing regular file ⇒ non-zero exit, and at a real dir ⇒ exit 0 and one record; mutation (p) "the child probe swallows its write error". |
| I4 | missing mutations | adopted: (o) `fork`/`Worker` dropped from the rule — fixture `worker` (a `Worker`) ⇒ partially blind; (q) an existing `NODE_OPTIONS` replaced, not appended — `shNode` passes its own `NODE_OPTIONS=--require <marker>` and asserts the marker's output (as `tests/chain/cli.test.ts:106,127` rely on theirs), and the criterion requires `shNode` green in both runs; (r) the per-file random id dropped (call dirs collide across files ⇒ `shPlain` judged blind); the callback form of `exec` gets fixture `execNode` (`exec("<node> -e …", cb)` ⇒ partially blind); `shNode`'s criterion asserts its node record's `execArgv` contains `-e`. |
| M5 | §13.3 footprint imprecise | adopted: the node that `run.sh` reaches in `tests/service/*` runs `tests/service/fixtures/fakePanel.mjs` (builtins only); `fakeTools.ts:62`'s `dist/cli.js` is a sample config; `detached.test.ts:49` starts `tsx src/cli.ts`, which the probe sees. Also unseen, named: Orca code reached over IPC in a process started outside the call's tree (none found). |
| M6 | environment assumptions | adopted, named: a login profile read by `sh -lc` (`src/control/checkCommand.ts:83`) that sets `NODE_OPTIONS` would defeat injection; node < 20.6 rejects `--import` in `NODE_OPTIONS` (fails loud: every node child fails); a global `core.hooksPath` that runs node makes every committing file blind (conservative). The coverage meta records `sh -lc 'command -v node; node --version'` and `git config --global --get core.hooksPath`. |
| M7 | URL building; isolate | adopted: the `--import` URL is `pathToFileURL(childProbe).href` + `?d=` + `encodeURIComponent(call dir)`. The derived config pins `test.isolate: true` (vitest's default; the probe's per-file state needs one module evaluation per file — vitest 5.0.3 measured one process per file by the reviewer). |
| M8 | removing the non-Orca list is safe | noted; no change. |
| M9 | §13.4's I13 reconstruction partly wrong | adopted as a correction of §13.4: the most concrete reason is the pre-review design itself (`02951b34` §3.1): child coverage was to be mapped only for `dist/` scripts through `dist`'s source maps, and neither `tsconfig.build.json` nor `tsconfig.json` sets `sourceMap`, so it would have been dropped. §13.4 part 1 applies only to children that run `dist/` (31 test files start `src/cli.ts` through `tsx`, and those do run the mutated `src`); part 3 was an accepted limitation, not a reason. "Off in P0" reads as a deferral. The conclusion stands: child coverage stays off and a file whose tree started node stays partially blind, because nothing in this round maps a child's tsx- or tsc-transformed scripts onto §3.2's atoms. |
| M10 | §13.1 attribution; grep scope | corrections of §13.1/§13.2: the census report was made with `--commit fb704a38` by tool `0fec29e4` (not "report `fb704a38`"); the `bun`/`deno` grep matches literal names only, not a runtime reached under another name. |

### 14.1 Criteria, as amended

Fixtures (`tests/scripts/fixtures/test-dedup/`): `shNode`, `shNodeAsync`, `execNode`, `worker` (partially blind),
`shPlain` (not blind, in `R`), `shared` (not blind, green), each importing `src/shell.ts` or `src/shared.ts`, which no
earlier fixture imports. Named mutations (k)–(r) plus "mutate in place", each alone in a `git clone --local` copy,
appended to `docs/research/evidence/test-dedup/criteria-mutations.log`.

### 14.2 Census, as amended

`coverage --probe-only` re-runs, without the probe, only the files that were red under it: a file red under the probe
and green without it is reported as `flaky` (probe-red), apart from files red either way.

## 15. Round eight results and as-built changes (2026-12-09)

Session "2026-12-09 round eight" (#644 D8, subagent), branch `chore/644-r8-dedup-p2` from `main` `b7bf4100`. Machine:
10 CPUs, other agents' gates running throughout (load 6–166 over the day); every tool run held the machine-wide gate
lock per vitest call. Raw output under the session scratchpad `r8/`; what a deletion cites is copied into
`docs/research/evidence/test-dedup/`. Where this section differs from §3–§5, §10.3, §13 or §14, it wins.

### 15.1 §13/§14 implemented

Tool commits `9e7a0540` (child probe, call dirs, promisify wrapper, isolate pinned, environment facts), `30e44928`
(`--candidate-scope`), `b03d20c2` (survivor batches), `64d2d197` (env allowlist), `281cab57` (control cap).
Criteria: `npx vitest run tests/scripts/testDedup.test.ts tests/scripts/testDedupFixture.test.ts` → 2 files,
29 passed at `b03d20c2` (load 36 → 23); the fixture file alone → 13 passed at `64d2d197`; `testDedup.test.ts` → 18
passed at `281cab57`. Named mutations (k)–(v) and (i2), each alone in a `git clone --local` copy and RED on a
criterion: `docs/research/evidence/test-dedup/criteria-mutations.log` (round-eight block). (k) and (l) first timed out
in the fixture's `beforeAll` while queued on the gate lock, and (m)'s first mutant did not parse; those attempts are
recorded as proving nothing, and the re-runs are RED.

**Census** (§13.6/§14.2; `coverage --probe-only --scope <the 120 files of §10.1>` at `1de40343`; 1,325 s probe run;
load 116 → 112; evidence `docs/research/evidence/test-dedup/r8-census/`): **24 partially blind, 96 not** (53 / 67 in
§10.1). Of the 37 files whose first blinding call was `spawn sh`, **26 are no longer blind (25 green)**; the other 11
start node through the shell (`sh -lc node -e …`, a fixture script, `tsx`). Also cleared: both `execFileSync
/bin/sh`, `execFileSync sh`, `execFileSync rm`, two of the three `mkfifo` files, `execFile <tmp>/optional-peer.mjs`. Newly
blind, because review C1's hole is closed: 4 files whose `promisify(execFile)` starts node. Status: 112 green, 1
probe-red only (`tests/control/acceptanceTestChangesE2E.test.ts`), 7 red either way (panel tests without `web/dist`
and three `tests/control` files, as in §10.1). Environment facts: login shell's node `/usr/local/bin/node` v24.13.0;
no global `core.hooksPath`.

**P1 re-check** (C1): `coverage --probe-only --scope tests/scheduler` at `38ef993e` (36 files, 32 s, load 48): the same
six partially blind files as v5; no v5 verdict changes.

### 15.2 Ruling 2: S4, S11, S12

Mutations applied alone in a `git clone --local` copy at `b7bf4100`; 63 files run (all of `tests/scheduler` and every
test naming the rejection codes, `seedRejectablePlan`, `loadPlan`, `planFile`, `roundPreview` or `reconcile`);
evidence `docs/research/evidence/test-dedup/r8-item2/`. Control run (no mutation): all green except
`tests/commands/agentWalk.test.ts` (no `web/dist` in the clone).
- **S4 deleted** (`1de40343`, ledger `644-dedup-r8-S4`): `M-EMPTYCHK` (task-11 report §3.3: the empty-union block
  deleted) is red by AssertionError in `tests/scheduler/reconcileParity.test.ts`, green in the control.
  `src/scheduler/reconcile.ts`'s comment now cites that survivor.
- **S11, S12 kept, unique for the "before anything touches the target repo" face**: with a mutant that writes an
  untracked file into the target repo just before the work-branch-is-default (resp. unsupported-policy) rejection,
  only S11 (resp. S12) is red by assertion (`expected '?? orca-mutant-touched\n' to be ''`); `planFile.test.ts` fails
  only by ENOENT on its fake path, which §4.1 does not count. A mutant touching on every rejection also reddens S13.

### 15.3 P2: `tests/control` + `tests/flow`, survivors from the whole root suite

- Coverage (`coverage --scope tests --candidate-scope tests/control tests/flow --run-timeout-ms 14400000`, tool and
  commit `38ef993e`; load 46 → 61): 1,165 files; probe run 3,247 s, plain run 2,381 s; 1,115 green, 44 red, 6 flaky,
  176 partially blind, 6 skipped. In `tests/control` + `tests/flow`: 686 files, 673 green, 108 partially blind.
- Rank: 66,769 atoms, 551 eligible, 100 coverage-redundant, **98 in the removal set** (recorded wall 906 s), `R` = 829.
  Mean `1 − 1/c` ≈ 0.996 over the leading candidates, i.e. ~250 covering files per atom — hence survivor batches
  (§15.4 item 2).
- Evidence (`evidence --id p2-control-flow --budget-minutes 300`, tool `b03d20c2`; 13:52 → 18:55; load 22 → 9; 86 runs
  under load): 15 of 98 candidates reached, 83 `not-reached`. 123 mutants (44 killed by the candidate, 78 survived, 1
  discarded); 379 vitest runs (123 candidate, 44 confirm, 128 survivor batches, 84 controls), ≈ 48 s per run.
- `validate` → 0. `replay` (tool `64d2d197`) → **1**: `knownZeroSettlement`'s witness m9 was killed by assertion in
  `tests/control/handoffFailedRetry.test.ts`, whose control run had been killed at the candidate-derived 60 s cap
  (§15.4 item 3). Two `unique` verdicts had a capped control (`knownZeroSettlement` m9, `appendReserveConservation` m1);
  both were amended to `inconclusive` in the report (`amended` records the old verdict), then `validate` → 0 and
  `replay` (tool `281cab57`; load 12 → 8) → **0**, every verdict reproduced (logs `p2-control-flow/replay.log`, `replay-first-exit1.log`).
- Verdicts after the amendment: **2 redundant**, 7 unique (`driverSettleRecovery`, `autoRetryAttemptFloor`,
  `retryExhaustedDimension`, `clarifyOverviewWithoutStructure`, `tokenPolicyStop`, `finiteRetryGolden`,
  `retryTaskRunMoved`), 6 inconclusive (`wechatFlowE2E`, `ladderStuckContinuation`, `flowChildManaged`,
  `runBodyWritersReadable`, and the two amended), 83 not reached.
- **Deleted**: `tests/control/groupTaskAppend.test.ts` (3 cases, 4 kills; survivors `groupAllowancePaths`,
  `requirementReviewCommands`, `unarchiveNoStart`, `tests/panel/taskNoteOldReviewRun`; ledger
  `644-dedup-p2-control-flow-groupTaskAppend`) and `tests/control/runViewState.test.ts` (1 case, 4 kills; survivors
  `tests/panel/deliveryChoiceRead`, `tests/panel/taskNoteOldReviewRun`; ledger `644-dedup-p2-control-flow-runViewState`).
  Evidence `docs/research/evidence/test-dedup/p2-control-flow/` (report, summary, the 58 cited logs).
- **Recorded wall saved this round: 60.4 s** (per-file walls in the coverage runs, files running in parallel, so the
  gate's own wall drops by less): `groupTaskAppend` 40.3 s, `runViewState` 16.5 s, S4 3.6 s (P1 run).

### 15.4 As-built changes

1. **`--candidate-scope`** (coverage, rank): candidates only there; survivors from the whole scope. Criterion and
   mutation (s).
2. **Survivor batches** (`--survivor-batch`, default 30): fastest first; the next batch only if this one killed
   nothing; a mutant is unique only after every survivor ran. `survivorStep` pure; mutation (t).
3. **A control run gets the survivor's own wall cap** (`max(60 s, 3 × its coverage wall)`), and a capped control makes
   the candidate inconclusive (`controlStep`; mutation (v)). Found by P2's replay.
4. **Only an allowlist of environment names is recorded** (`PATH`, `NODE_OPTIONS`, `NODE_ENV`, `TMPDIR`, `TZ`,
   `LANG`, `LC_*`, `CI`, `ORCA_*`, minus any name like TOKEN/KEY/SECRET/PASSWORD/AUTH/…); the run env is rebuilt from
   the live process for every run and never read back from disk (replay no longer uses `report.env`). Found by the
   controller: P1's committed `report.json` held credentials. Criterion with fake `SOME_API_KEY` / `X_TOKEN`; mutation
   (u). `r8-census/meta.json` and the P2 report/meta were rewritten to the allowlist; `--env NAME` passed at coverage
   time is not re-applied by later commands unless set in their environment too.
5. `--probe-only` re-runs probe-red files without the probe (§14.2); the derived config pins `isolate: true`; coverage
   meta records `environment` (login shell's node, global hooks path).

### 15.5 Cost, and next: performance

Measured: P2 coverage 1 h 34 min for two whole-suite runs; evidence ≈ 1 min per vitest run (379 runs in 303 min),
**15 of 98 candidates in the 300-minute budget, 9 of them in the first ~3.5 h**. The machine-wide gate lock is taken per
vitest call, but calls follow each other back to back for the whole budget, so other agents' gates only get the gaps.
The person has ruled that this tool will run often and must be optimized. Next, in order of expected gain:
1. **Lock per run, not per budget**: release between candidates and yield to waiting gates (a queue, not a race).
2. **Case-level runs**: run only the cases that cover the mutated atom (`vitest -t` on covering cases, from per-case
   coverage) for candidate, confirm, survivor and control runs.
3. **Parallel clones sized by load**: N clones, each one candidate, N from `load1 / cpus`.
4. **Tree-hash-keyed reuse**: cache coverage and per-mutant outcomes by (tree hash of the files involved, mutant), so
   a re-run after an unrelated commit redoes nothing.

### 15.6 Gate

`ORCA_CCLOOP_BIN=<main checkout>/../ccloop/dist/cli.js npm test` at `e177c5aa` (load at end 22): 50 files selected,
**50 passed, 311 tests, 0 skipped, exit 0**; deferred to `test:full`: `tests/scripts/testAffectedTiers.test.ts` (real
ccloop). The first attempt without the variable refused to run (premise `ccloop-bin-missing`: a linked worktree has no
sibling `ccloop`), which is not a product failure. `npm run check:deletions` → 0 at `e177c5aa`.

## 16. Round nine (2026-12-09): evidence speed and a fair gate lock

Appended by Orca session "2026-12-09 round nine" (#644, subagent), branch `perf/644-r9-dedup-speed` from `main`
`e76dd035`. Nothing above is edited; where this section differs from §4.3, §5.1, §10.3 or §15.4, this section wins.
Task: §15.5's four items, in the person's order of priority (performance > less technical debt > better algorithm >
easier to maintain > less code); each item is built or dropped with a written reason.

### 16.1 Where P2's evidence time went (measured, not estimated)

Source: round eight's own P2 evidence run logs (`runs/p2-control-flow/*.log` and the reporter `*.json` beside them, in
round eight's out dir; coverage and evidence at `38ef993e`, tool `b03d20c2`). Each number below is vitest's own
`Duration` line or the reporter's per-file `durationMs`, summed by a `node -e` over those files.

| run kind | runs | vitest-reported wall |
|---|---:|---:|
| candidate | 123 | 1,677 s |
| candidate confirm | 44 | 596 s |
| survivor batch | 128 | 10,054 s (75%) |
| control | 84 (2 capped, no `Duration`) | 1,029 s |
| total | 379 | 13,356 s of the 303-minute budget |

Two avoidable costs inside the survivor step (§4.3 as built, cli.mjs at `e76dd035`):
1. **Only the first red file of a batch is judged.** The others stay in `remaining` and run again in the next batch
   under the same mutant: **583 of 2,876** survivor file executions were re-runs of a file already run under that
   mutant, **9,300 of 51,762 s** of per-file time (files run in parallel, so the wall share is not the same number).
2. **A control run is spent on a red file without any `AssertionError`**, which §4.1 can never count as a kill:
   **52 of 82** controls with a duration (664 s of 1,029 s).

The gate lock (§5.1, `scripts/gateShared.mjs`) is a race: a waiter polls every 2 s, and the tool takes the lock again
within milliseconds of releasing it, so a waiting `npm test` wins only by luck (§15.5: one waited about an hour).

### 16.2 Decisions

1. **Fair lock — built.** `acquireGateLock` takes a ticket first: a file `<lock>.queue/<ms since epoch, 15
   digits>-<pid>` (dir `0700`, file `0600`). A process may try the lock only while its ticket is the oldest live one;
   tickets of dead pids, or not rewritten for 60 s (each waiter rewrites its own on every poll), are removed by whoever sees them; the ticket is removed once the lock is held (and on a `fail`
   path). The lock file itself, its stale-takeover rule and `releaseGateLock` are unchanged. Since the tool already
   releases after every vitest call, a waiting gate's ticket is older than the tool's next one: the gate runs next.
   FIFO, not priority: two dedup runs and a gate alternate in arrival order. The nested lock path of a gate's children
   gets its own queue dir by the same rule.
2. **Case-level runs — deferred.** They need per-case coverage of every survivor, i.e. a `--per-case` coverage run of
   the whole universe; §10.3 item 1 measured per-case takes at 930 s against 15 s plain on one 3-file run (62×), and P2's
   whole-suite coverage was already 1 h 34 min without it. Soundness is also open: a case that does not cover the atom
   can still fail through state a covering case left (`beforeAll`, module state), and `-t` selects by name pattern, so
   `test.each` titles and duplicate names select more or fewer cases than meant. Running fewer candidate cases can turn
   a unique-witness mutant into "survived" and so *raise* a file to `redundant` — the unsafe direction. What item 2 was
   for is taken, without per-case data, by item 2' below.
2'. **Survivor batches judged whole — built (replaces item 2's gain).** For one mutant and one batch:
   (a) every file red in the batch is judged once: it qualifies as a kill candidate iff some failed case of it has an
   `AssertionError` and it is not in `known-load-flakes.md`; every other red file (timeout, crash, no assertion) is
   recorded as tried and **not run again under this mutant** — §4.1 never counts it, so a re-run could only find a
   different, flakier failure;
   (b) **one** control run on the restored tree for all qualifying files of the batch (cap `max(60 s, 3 × Σ their
   coverage walls)`, or `--run-timeout-ms`); a control that hits the cap makes the candidate inconclusive, as §15.4
   item 3; the killer is the first file in batch order (fastest first) that is green in the control;
   (c) no control at all when no red file qualifies (the 52 wasted controls);
   (d) **earlier killers first**: files that already killed a mutant of this candidate, still in this mutant's survivor
   list, run alone as the first batch; then the rest, fastest first. Order cannot change a verdict: `killed elsewhere`
   needs one qualifying file, and `unique` still needs every survivor to have run (§4.1, §15.4 item 2).
   Pure functions in `core.mjs` (`judgeBatch`, `survivorOrder`), each with a criterion.
3. **Parallel clones — dropped.** The machine-wide lock exists to run one gate at a time because parallel gates
   multiplied load flakes (`docs/handoff/known-load-flakes.md`; `gateShared.mjs`). N clones either hold N locks (they
   serialize: no gain) or run N vitest processes under one lock (the multiplied load the lock prevents, and a waiting
   gate waits for the slowest of N). 75% of the time is survivor batches, which already use every vitest worker. And
   `N = load1 / cpus`-sized would be 1 nearly all day: P2's load was 9–61 on 10 CPUs (§15.3).
4. **Reuse — built for verdicts at an equal key; the narrower key deferred.** `evidence --cache <dir>` (default
   `<out>/cache`, `0700`; entries `0600`, one JSON per key) stores each candidate's finished entry under
   `sha256(JSON of { tree, candidate, mutants (file, start, end, replacement), R, kMin, M, survivor batch size,
   run-timeout override, sha256 of the tool's cli.mjs + core.mjs + reporter.mjs })`. A later `evidence` (another `--id`,
   a larger budget, the same coverage) reuses an entry with an equal key without running vitest and marks it
   `reused: <key>`. Not stored: `not-reached`, and `inconclusive` whose cause is load-dependent (a candidate timeout, a
   red that did not repeat, a survivor run or control that did not finish) — a re-run may decide those. Entries hold
   exactly what `report.json` holds for a candidate (no environment). A reused entry's logs are those of the run that
   made it (under the same out dir by default; with a `--cache` shared across out dirs, `validate` reports the logs it
   cannot find). **Narrower key (tree hash of only the files involved): deferred** — a vitest run reads files coverage
   does not see (`tests/helpers`, fixtures, text read through `TEXT_READERS`, the config, `node_modules`), so a key
   over the covered files would reuse a stale verdict silently after a commit that changed one of them. Coverage reuse
   needs nothing new: `evidence` already reads an existing `--out` at its tree.

Security (§15.4 item 4) is unchanged: queue tickets hold a pid; cache entries hold candidate entries only; neither
records an environment value. The fixture criterion that searches `meta.json` and `report.json` for two fake
credentials is extended to every file under `<out>/cache`.

### 16.3 Success criteria (commands; Rule 4)

1. `npx vitest run tests/scripts/gateShared.test.ts` — a waiter that queued while the lock was held gets it before
   the holder, which releases and immediately asks again (the dedup pattern); a dead pid's ticket does not block.
2. `npx vitest run tests/scripts/testDedup.test.ts` — `judgeBatch`: every red file judged, a red without
   `AssertionError` or a known flake never sent to control, the killer is the first control-green qualifying file;
   `survivorOrder`: earlier killers first and alone; `resultKey`: equal inputs equal key, a change of tree, R, mutants
   or tool hash a different key; `cacheable`: load-dependent inconclusive and not-reached are not stored.
3. `npx vitest run tests/scripts/testDedupFixture.test.ts` — a second `evidence` on the same out dir with another
   `--id` reuses every cacheable candidate (`reused` set), with verdicts equal to the first; no fake credential under
   `<out>/cache`.
4. Named mutations, each alone in a `git clone --local` copy and seen RED on the criterion named, appended to
   `docs/research/evidence/test-dedup/criteria-mutations.log` (round-nine block): (w1) queue ignored; (w2) a red
   without `AssertionError` sent to control; (w3) only the first red of a batch judged; (w4) earlier killers not first;
   (w5) `R` left out of the key; (w6) a load-dependent inconclusive stored; (w7) the cache never read; (w8) a stale
   ticket of a dead pid not removed.
5. Speed, fixed workload: `evidence --only tests/control/groupTaskAppend.test.ts
   tests/control/retryExhaustedDimension.test.ts tests/control/retryTaskRunMoved.test.ts
   tests/control/ladderStuckContinuation.test.ts` on a copy of round eight's P2 coverage (`38ef993e`), once with the
   tool before this round's changes (`893743ad`, which adds only `--only`) and once after, each from its own copy, with
   `uptime` at start and end; reported: wall (`/usr/bin/time -p`), vitest runs, verdicts. Verdict reproduction: each
   of the four verdicts equals P2's report (redundant, unique, unique, inconclusive) in both runs — a `node -e` that
   exits 1 on any difference. A third run on the "after" out dir (cache warm) must start no vitest run for the
   cacheable candidates.
6. `npm test` (Rule 18, changed-only) exit 0.

### 16.4 Risks

| risk | handling |
|---|---|
| gates still on the old `gateShared.mjs` (other worktrees) take no ticket and keep racing | named, not closed: they still get the lock whenever it is free at their 2 s poll; the race disappears once they rebase on `main` |
| a ticket left by a process killed between enqueue and acquire | removed by the next waiter when its pid is dead (w8) |
| pid reuse makes a dead ticket look alive (a queue blocked for every gate) | a waiter rewrites its ticket (same name) on every 2 s poll; a ticket not rewritten for 60 s is stale whatever its pid, and a waiter whose ticket was removed writes it again under its original name |
| one control run for several files raises load inside the control | the per-file green check is unchanged; a capped control is inconclusive, never a kill |
| a cached verdict outlives a tool change | the key contains the hash of the tool's three evidence files |
| a cached `redundant` whose logs are elsewhere | `validate` already fails on a missing log; the default cache sits in the out dir with its logs |

### 16.5 Independent review of §16 (round nine) and its disposition

Reviewer: a fresh subagent given the spec and the tool paths only, read-only, at `133f3a36`. Where this subsection
differs from §16.1–§16.4, this subsection wins (§16's text stays as committed, Rule 13).

| # | finding (short) | disposition |
|---|---|---|
| 1 | 2'(a) can move a verdict: a non-assertion red re-run in a smaller batch might come back red by assertion; "could only find a flakier failure" was an assumption | **measured, kept.** Over round eight's P2 survivor logs (reporter JSON, same command style as §16.1): **458** re-runs of a file that had been red without an `AssertionError` under the same mutant, **0** of them red by assertion on the re-run. The direction is conservative anyway (a lost survivor kill keeps the file). |
| 2 | cache key misses coverage-derived inputs (postings, walls, cases), outside-tree inputs (node_modules, ccloop, node/vitest), `ranges.mjs`; load-made `unique` cached; classify by structure; atomic writes | adopted: the key adds a sha256 of `coverage.json` + `meta.json`, of the clone's `node_modules/.package-lock.json` and the ccloop binary with its `package.json`, node and vitest, each mutant's survivor list, the case ids and `--witness`; the tool hash covers every `*.mjs`/`*.mts` in `scripts/test-dedup/`; file contents only, never environment values. `cacheable` decides on mutant outcomes (structured), not the reason text. Entries are written to a `.tmp` and renamed. `--no-cache` bypasses reads. A load-made `unique` can be cached: named in §16.4's spirit — `unique` keeps the file, and a deletion still needs `replay`. |
| 3 | survivor runs are spent on candidates that can never be `redundant` | **adopted as item 5** (below); measured on P2: of 11,083 s vitest-reported survivor + control time, **5,949 s (54%)** went to the 12 candidates that, from their candidate runs alone, had fewer than k_min kills or a case with no kill. |
| 4 | queue residue; `/tmp` symlink/owner; fail loudly; crash residue line | adopted: the queue dir is removed when empty after a ticket leaves; `mkdir` 0700 then `lstat` must show a directory of this uid with no group/other bits, else `fail`; tickets are created with `wx` and refreshed with `utimes`; criterion "refuses a queue that is a symlink". Crash residue: a ticket file (removed by the next waiter: dead pid or 60 s silent) and possibly an empty queue dir. |
| 5 | NTP step can reorder; sleeping machine; one lost turn | named, accepted. |
| 6 | mutations missing for several new branches | adopted in part: the round-nine block of `criteria-mutations.log` lists exactly which were run; each new pure function and each new queue rule has at least one. |
| 7 | criteria wording: reuse criterion non-vacuous; compare after with before, not only with P2; poll timing | adopted: the fixture asserts a reused `redundant` and a reused `unique`; §16.3 item 5 compares after with before and with P2, inconclusives reported apart. Poll interval not injected: the queue criteria finished in 8–9 s with real 2 s polls; named. |
| 8 | security: hashes of files only; run logs exported by `export` | adopted: the fake-credential criterion now also scans every file under `<out>/cache` and every run log. |
| 9 | agrees with deferring item 2 and dropping item 3; idle CPUs in single-file runs | noted; item 5 removes most single-file-heavy survivor time more cheaply than clones. Replay stays mandatory before a deletion (§8). |

**Item 5 (new, from finding 3) — survivor search only where a deletion is possible.** Evidence runs every mutant on the
candidate first (phase 1). Survivors are searched (phase 2) only if the candidate alone already has ≥ k_min kills and
every case killing (`searchSurvivors` in `core.mjs`), or with `--witness`. Otherwise every killed mutant is marked
`survivorSearch: "skipped"`, is never a witness and never counts toward `redundant` (`verdictOf`), and the file is
`inconclusive` (`N kills, fewer than k_min` or `case(s) with no kill`) or `no-kill` — it is kept, as a `unique` file is.
Cost: `unique` is reported only with `--witness` (the #660 calibration and the fixture criteria use it). Phase 1 no
longer stops at the first witness, so a candidate with a witness now runs all M candidate mutants (one file each).

### 16.6 Round nine results (measured)

Machine: 10 CPUs, other agents' gates running (both evidence runs logged "waiting: another gate holds the machine-wide
lock"). Raw output in the session scratchpad (`before/`, `after/`, `*.out`); numbers are `/usr/bin/time -p` and the
sums of vitest's `Duration` lines over each run's logs (`node sumruns.js <runs dir>`).

**Fixed workload** (§16.3 item 5): `evidence --out <copy of round eight's P2 coverage at 38ef993e> --only
tests/control/groupTaskAppend.test.ts tests/control/retryExhaustedDimension.test.ts
tests/control/retryTaskRunMoved.test.ts tests/control/ladderStuckContinuation.test.ts`, run sequentially, each from a
`git clone --local` of the tool at the named commit, `ORCA_CCLOOP_BIN` set.

| tool | wall | vitest runs | vitest-reported s (candidate / confirm / survivors / control) | uptime start → end |
|---|---:|---:|---|---|
| before, `893743ad` | 7,824 s | 78 | 2,708 (363 / 89 / 2,028 / 228) | load 20.3 → 10.6 |
| after, `036784e1` | 1,945 s | 83 | 1,747 (392 / 122 / 1,144 / 89) | load 12.3 → 30.6 |
| after, warm cache (`--id w-warm`) | 184 s | 0 | 0 (4 of 4 reused) | load 31.1 at start |

The wall of "before" includes time queued behind other agents' gates, which the tool does not separate; vitest-reported
time fell 35% (survivor + control 2,256 → 1,233 s, −45%). Candidate runs rose (39 → 48): phase 1 runs every mutant on the
candidate instead of stopping at the first witness. The warm run's 184 s is the fixed cost of every evidence call
(reading the 220 MB `coverage.json`, building the universe, generating mutants, hashing); it is not vitest.

**Verdicts reproduce**: `node compare.js <P2 report> <before report> <after report>` exit 0 — groupTaskAppend
`redundant` (same four killers), ladderStuckContinuation `inconclusive` (1 kill < k_min; its survivors were not searched
after the change), retryExhaustedDimension and retryTaskRunMoved `unique` with the same witnesses (m8, m7): with all
twelve mutants on the candidate both reached 4 kills with every case killing, so the gate searched survivors.
`validate --report <after report>` → 0.

**Criteria**: `npx vitest run tests/scripts/testDedup.test.ts tests/scripts/gateShared.test.ts` → 25 + 3 passed;
`npx vitest run tests/scripts/testDedupFixture.test.ts` → 15 passed (74 s); named mutations: the round-nine block of
`criteria-mutations.log` (18 RED; three branches named there as not mutated).
