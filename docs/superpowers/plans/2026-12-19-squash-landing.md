# #720 squash landing — implementation plan (2026-12-19, base `aa3484e27`, branch `feat/squash-landing-20261219`)

Spec: `docs/superpowers/specs/2026-12-19-squash-landing-design.md` (rev 1 + rev 2; rev 2 wins). Gate:
`TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js npm test -- --base main`.

## Task 1 — one message, one commit, one trailer rule

- New leaf `src/control/trailers.ts` (no imports): `hasTrailerLine(body, line)` — exact unindented line match.
- `landingMessage.ts`: `landingTrailers(run, attemptSha)` adds `Orca-Attempt`; `landingMessageOf(store, run, kind, attemptSha, suffix)`;
  `landingCommit(repo, tree, old, message)` = `commit-tree <tree> -p <old>` with ORCA_IDENTITY/QUIET_GIT;
  `revertLandingCommand(groupId, runId)` (runnable undo, spec N4); comment fixed (found by trailer).
- `dirPlacement.ts`: its `carriesTrailer` becomes `hasTrailerLine`.

## Task 2 — producers

- `driverLanding.ts` stepD produce, `produceMultiMerge`, `acceptAttemptDriver.ts` `mergeOnTip`: keep the merge, replace
  `git commit` with `write-tree` + `landingCommit`.
- `finishReconcile`: `landingCommit(copy, tree, old, …)`; delete `rebuildMergeCommit` (`scheduler/reconcile.ts`), its test
  rewritten as a `landingCommit` unit test.
- Pins (spec R2-S3): `pinLanding` before each publishing swap — D fresh produce, D deferred check, D-multi per directory, R,
  acceptance (`mergeOnTip`).

## Task 3 — readers

- `findLanding(repo, base, tip, runId, attemptSha)`: all-parents `git log`, oldest hit by trailer or legacy second parent;
  no hit + `.decisions/<runId>.jsonl` at tip → `recovery-blocked: landing-outcome-unknown`. Callers: stepD, stepDMulti,
  `driverHandoff.landedUnrecorded`. Comment at the stepD call fixed (R2-S3).
- `otherSideOfWeb`: `netChangeSet(repo, landed^1, landed)`.
- Undo texts: acceptance (`acceptanceDecision`) and `debugClosing.ts:78` use `revertLandingCommand`.
- `criteriaReview.ts:76`: `git diff <landed>^1 <landed>`.
- Wording: `scheduler/ledgerWiring.ts`, `scheduler/reconcile.ts` comments, `web/src/locales/en.ts`/`zh.ts` git branch line,
  README.

## Task 4 — criteria (spec §9 + R2)

Rewrite every `^2`/merge-shape site of the inventory; add T1 (3 tasks, one commit each, no merges), T3 (plain revert),
T4 (`git show` non-empty), T6 (rewritten branch adopted), T7 (legacy merge found), T8 (person-merged attempt lands),
T13 (v1 pin survives `gc --prune=now`), T15 (S off the first-parent chain → adopt or block, never twice), the ledger-guard
block, and `landingCommit`/`hasTrailerLine` units. Rewrite the post-merge flaky check script (R2-S1).

## Task 5 — proof

Mutations in a `git clone --local` copy, one per new branch (spec §9/R2 names them); rebase on main; gate; targeted runs of
any deferred real-ccloop driver files; report.
