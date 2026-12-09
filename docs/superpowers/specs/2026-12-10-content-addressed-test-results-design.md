# Content-addressed test results — a green file is reused when nothing it reads has changed

Issue #644 (R10-A, round ten) · 2026-12-10 · Orca. Builds on `2026-11-24-test-time-analysis.md`; the blindness
question is the one `2026-12-09-test-dedup-tool-design.md` §13–§15 measured, and this design draws a **weaker static
line** than that tool's runtime probe, deliberately (an independent review of the first draft named that conflation;
§10 records it).

## 1. Why

Measured 2026-12-10 on `main` (`6dfe2a9d`) from vitest's results cache: **1,149 root test files, 407 minutes summed;
228 files at ≥ 30 s carry 63%; p50 9 s.** With ~9 workers a full gate is tens of minutes — the largest repeated cost
in the system, and what the operator waits for at every release. The whole-tree green stamp already refuses an
identical tree; this adds the per-file grain so a release gate after a handful of source edits re-runs only the
files whose inputs moved.

## 2. Goals

1. A file's **green** result is reused when the hash of everything it reads is unchanged. Reuse is **printed** with a
   count, the summed file-time it saved, and the skipped tests it carried — never a silent skip.
2. A planted change in a transitive import, a fixture data file, `web/dist`, the installed dependency tree, or a
   non-file identity (node, git, ccloop binary) invalidates the file. Each is its own criterion.
3. One key function and one import walk, shared by `npm test` and `test:full`.
4. Only a recorded green at the exact key is reused. Any red is never recorded. `--force` ignores the cache.
5. A file whose inputs the static walk cannot see is **not cacheable** and runs every time, counted in the report.
6. `npm test` selection and the cache share the tree-hash idea but the cache never changes what `npm test` selects.

## 3. Non-goals

- No cross-machine sharing; the cache is per **worktree** (git dir), not per common dir: `node_modules`, `web/dist` and
  `.vitest-cache` are worktree-local, so sharing across worktrees would let one tree's install green another's file
  (independent review finding 11).
- No change to assertions, timeouts, or selection rules.
- No caching of typecheck, build, or the web build.
- No claim that a first run of a tree is cheaper.

## 4. The key

For a test file `tests/…/*.test.ts` (a web test analogously), the key is the SHA-256 of sorted `JSON.stringify`ed
`[kind, name, value]` rows:

| kind | inputs |
|---|---|
| file | the test's bytes |
| dep | **every file in the transitive literal-import closure** (`.ts .tsx .js .mjs .cjs`), cycle-safe, repo-root-relative; a specifier that is not a string literal anywhere in the closure makes the **whole file not cacheable** |
| config | `package-lock.json`, `vitest.config.ts`, every `tsconfig*.json`, `web/package.json`, `web/vite.config.ts`, `web/tsconfig.json`, `web/tests/setup.ts` |
| setup | every file under `tests/setup/`, hash of the directory |
| data | **files the test names by path**: every string literal in the test and its closure that resolves to an existing file under `tests/`, `web/tests/`, `flows/`, `skills/` or `.decisions/`, plus every file under `tests/**/fixtures/` or `web/tests/**/fixtures/` whose basename the test names; a named directory is hashed whole. If a named path does not resolve, it is not an input (it may be created at runtime) — but a test whose data it cannot see is not cacheable (see §5) |
| web | for a test `servesPanel()` selects: the hash of `web/dist` (the bytes it actually serves) |
| identity | `node --version`, `git --version`, the SHA-256 of the ccloop entry (`$ORCA_CCLOOP_BIN` or `<root>/node_modules/ccloop/dist/cli.js`) and its `build-info.json` commit, the SHA-256 of `node_modules/.package-lock.json` |
| env | **stable values** of `TZ`, `LANG`, `LC_*`, `CI`, `NODE_ENV`, `NODE_OPTIONS`; **presence only** of `PATH`, `HOME`, `TMPDIR`, `GIT_DIR`, `GIT_INDEX_FILE`, and every `ORCA_*` — their values are rewritten per run by `tests/setup` (a fresh `mkdtemp`), so hashing values would make every key unique |

One module graph: `closureOf` in `scripts/testResultsCache.mjs` is the transitive walk (the gate's `directImports` is
single-hop and was never transitive; the review caught the first draft claiming otherwise).

## 5. What cannot be cached

`notCacheableReason(fileText, closureTexts, dataScan)` returns the first of:

1. a **non-literal dynamic load** (`import(expr)`, `require(expr)`) in the test or its closure;
2. `child_process` imported anywhere in the closure (a spawned CLI or fixture runs code outside the graph; the
   dedup spec measured that static analysis cannot tell which spawns, so this errs to "not cacheable");
3. a **path the test reads that the data scan cannot resolve statically** while the test also contains a read of a
   file whose text the scan did not add (e.g. `readFileSync(join(dir, name))`);
4. the file appears in `docs/handoff/known-load-flakes.md` (read the same way the dedup tool does; `.tsx` included).

A not-cacheable file runs every gate and is reported as a count. This classifier is deliberately weaker than the
dedup tool's child probe; the design accepts fewer cacheable files in exchange for a decision the gate can make
before it runs anything.

## 6. The store

Per worktree, at `<git-dir>/orca-gate/results/<suite>/<file-sanitised>/<key>.json`:

```json
{ "version": 1, "suite": "root", "file": "tests/a.test.ts", "key": "<sha256>", "status": "green",
  "head": "<sha>", "at": "<iso>", "durationMs": 1234, "skippedTests": 0 }
```

Written to `.<key>.tmp` then renamed, `0o600`, parent dirs `0o700`. `loadRecord` treats a parse error as a miss.
Pruning keeps the newest three keys per file. **One green is reusable** (no provisional stage): the whole-tree stamp
already trusts a single green for an entire tree, and requiring two greens would delay every file's benefit to the
third gate after each change (independent review finding 10). A flaky file that slips through is bounded by the flake
list and by disabling the cache with `--force`; §9 states this cost.

## 7. The gate

- `runSelection`: after `acquireLock()` and before `ensureWebDist`, compute the partition over the selected files.
  `toRun` is what `ensureWebDist` and `runVitest` receive; **`entry.files` is `toRun`**, so the existing
  "selected but never reported" rule does not fail reused files. `last-run.json` records `selection`, `reused`, `toRun`.
- Record after a run: for each file in `toRun` whose result is `status === "passed"`, `failed === 0`, every
  non-skipped assertion passed, and is not in `neverRanFiles`, write the record. Recording is **per file**, so a red
  file in the same suite does not suppress the greens of the others.
- Skip totals: reused records contribute their `skippedTests` to the printed total with a `(reused)` label; the run's
  own skips are printed as today.
- `--rerun-failed`: neither reads nor writes the cache.
- `--force`: ignores reuse, still records.
- `--dry-run`: prints the partition (would run / reused / not cacheable), writes nothing.
- `npm run verify` does not go through this script; the design makes no claim about it.

## 8. Criteria (each seen red by a named mutation)

1. **Transitive invalidation.** `t.test.ts → a.ts → b.ts`; change `b.ts` → `t` re-runs. Mutation: depth-1 closure → red.
2. **Reuse on a dirty tree.** Same inputs, second `test:full --force`-free run on a dirty tree (bypasses the whole-tree
   stamp) reuses. Mutation: omit the test's own bytes → edit the test → it is reused → red.
3. **No red is recorded.** A failing file is not recorded; next run re-runs it. Mutation: record before checking status → red.
4. **Blind not cacheable.** A file with `child_process` in its closure is counted not-cacheable and runs every time.
   Mutation: treat it as cacheable → red.
5. **Fixture data invalidates.** Imported test reads `tests/fixtures/x.json`; change it → re-runs. Mutation: drop the
   data scan → red.
6. **Identity invalidates.** Changing the recorded node version (or ccloop binary hash) invalidates. Mutation: drop the
   identity rows → red.
7. **web/dist invalidates a panel test.** Mutation: drop the web row → red.
8. **`--force`.** Runs everything. Mutation: read the cache despite `--force` → reused count non-zero → red.
9. **Skip reporting.** A reused record with skips prints them with `(reused)`. Mutation: drop reused skips from the
   total → red.

Every mutation is applied **after** warming the cache (a `version` bump is not how a mutation is expressed: a bump
invalidates everything and would make the criterion vacuous — independent review finding 16).

## 9. What this buys, and its limits

At a release where a change touches 10–30% of the closure, the run approaches the changed set; the first gate of a
tree is unchanged. "Saved" is **summed file time**, not wall clock (with ~9 workers the wall saving is the critical
path). Limits, stated: a file the walk cannot see runs every time; a flaky file that is green once is reused until its
inputs move or the flake list names it; a ccloop repin changes the binary hash and invalidates every file — accepted,
because a repin is followed by a release gate whose value is running against the new pin; reopen if repins become too
frequent to bear.

## 10. What the independent review changed (2026-12-10)

The first draft was rejected on 24 findings; the ones that changed the design: it pointed at a runtime-probe
classifier that is not exported and cannot be done statically (now a new conservative static rule); it omitted
fixture data, `web/dist`, env **values**, the installed dependency tree and the ccloop binary bytes from the key (all
added); it would have reported reused files as "never ran" (partition now feeds `entry.files`); its skip-count guard
was circular (now a recorded count compared at reuse and printed); its criterion 2 could not be seen red past the
whole-tree stamp (now a dirty-tree run); its two-green rule delayed every benefit to the third gate (dropped);
per-common-dir storage was unsound across worktrees (now per git dir); `--rerun-failed` and `--force` semantics were
contradictory (pinned in §7); criterion 7 had no mutation (added). Findings 19, 21–24 were about wording and are fixed
in place. The plan is `docs/superpowers/plans/2026-12-10-content-addressed-test-results.md`.

## 11. As built (2026-12-10, round ten)

Landed as `scripts/testResultsCache.mjs` (key, closure walk, data scan, static classifier, store) plus the partition,
record and reporting in `scripts/test-affected.mjs`. The one design change from §6 as written: **no provisional stage** —
a first green at a key is reusable (the whole-tree stamp already trusts one green; §10 finding 10). A file on the
known-load-flakes list is still not cacheable.

Criteria: `tests/scripts/testResultsCache.test.ts` (20: closure, data scan, classifier, key identity over file/dep/
config/identity/env, tree hash, store round trip, corrupt record, pruning) and
`tests/scripts/testResultsCacheGate.test.ts` (3 end-to-end: transitive invalidation + reuse, fixture invalidation,
`--force`). Each end-to-end criterion was seen red for the failure it names before the fix: the reuse criterion reported
`reused 0` where it expects `reused 1`; the `--force` criterion reported `reused 1` where it expects `reused 0` (the
line was not printed at all first, then printed the wrong count); the fixture criterion reported `reused 2` where it
expects `reused 1` because the data scan was only reading the test's own text, not its dependency texts. `npm run
test:full` on the round-nine tree was green (1,175 root files / 10,182 tests; 299 web / 2,508; exit 0, load 84) before
this change; the release was built and installed from that tree.
