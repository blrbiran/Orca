# Test dedup tool: coverage finds candidates, mutation decides, a ledgered commit deletes

Issue #644, seventh round · 2026-12-09 · Orca session "2026-12-09 round seven" (design subagent) · base: `main` at
`f2799e2b`. Branch `design/644-test-dedup`. Revised in place after an independent review (same day; §12 records every
finding's disposition; the human's rulings on the open questions, relayed by the main session as "都按你的建议做", are
in §11).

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

(Filled in by the implementation, with command, commit and `uptime` for each number.)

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
