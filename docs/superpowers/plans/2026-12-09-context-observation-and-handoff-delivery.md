# Plan: #644 round eight — handoff delivery bookkeeping, context observation activation

Spec: `docs/superpowers/specs/2026-12-09-context-observation-and-handoff-delivery-design.md` (§4 supersedes §2.3-§2.5
where they differ). Written 2026-12-09 by the round-eight subagent on `design/644-r8-context`. No push, no merge: the
controller merges and pushes. Every criterion is seen red under its named mutation in a `git clone --local` copy
(Rule 15); restore proof is `git diff | wc -c` and `git diff --cached | wc -c` both 0 in the main worktree.

## Phase 1 — Orca item 1 (branch `feat/644-handoff-delivered` off `main`, worktree `Orca-wt/644-r8-delivery`)

1. Tests first: `tests/control/handoffOutboxDelivered.test.ts` (C1-1..C1-5), `tests/control/handoffOutboxRepair.test.ts`
   (C1-6); rewrite `tests/panel/recoveryFinishedHidden.test.ts`, `tests/panel/handoffOutboxRecovery.test.ts` (C1-7);
   remove `deliverHandoffStop` uses from `tests/control/stopIntent.test.ts`, `tests/control/handoffStop.test.ts`.
   See them red on `main`.
2. `handoffRequest.ts`: export `SETTLED_STATES`. `stopIntent.ts`: `saveHandoffRequest` marks the row (projection
   pattern); delete `deliverHandoffStop`, `isModelAssisted`, `HandoffDelivery`; fix the 1070 comment.
3. `migrations.ts`: export `settledHandoffOutboxRepair`; `store.ts`: run it after `readPathIndexes`.
4. `controlViews.ts` `undeliveredHandoffRows`: drop the settled branch; `outboxKinds.ts` comment.
5. Mutations C1-1..C1-8 in a local clone, logs under `/tmp/orca-644-r8/mut-*.log`.
6. Gate: `npm test` (affected) → `/tmp/orca-644-r8/item1-npm-test.log`, exit 0. Report ready to merge.

## Phase 2 — ccloop (worktree `ccloop-wt/644-r8-context`, branch `feat/644-context-usage`)

1. Per-call `context-usage.json` writer (claude runner via env path, codex observer, omp message_end), keyed by
   `callId`, `{schema:"ccloop-context-usage-v1", runId, attempt, phase, callId, contextTokens, peak, revision,
   measure:"ccloop-context-usage-v1", observedAt}`.
2. `collect` aggregates `contextUsage: {current:{callId,attempt,phase,contextTokens,peak,revision,observedAt}, runPeak,
   measure}`; present iff any call file exists; loop work only.
3. Capabilities `realtime` for loop work (claude/codex/omp); single-call unchanged.
4. Criteria K-C1..K-C6 (additions only, ccloop Rule 15), mutations in a clone (ccloop Rule 17).
5. ccloop `npm test -- --base main` (affected) exit 0, log kept. No push.

## Phase 3 — Orca item 2 + repin (worktree `Orca-wt/644-r8-repin`, branch `chore/644-r8-repin` off Phase 1's branch)

1. `npm ci`; `node scripts/pin-ccloop.mjs <Phase 2 commit SHA>` (handoff.md "repin 的坑" env pair if npm hangs).
2. O1 loose `contextUsage` + driver safeParse; O2 `acceptContextObservationInTransaction` in `collectInto`'s write,
   current-call latch only, regression ignored + logged; O3 `provider-reported` window branch; O4 `origin:"context"`;
   O5 copy + `contextHandoff.test.ts` rewrite; confirm refuses an undeclared window; auto-continue up to 3.
3. `docs/examples/profiles/worker-context-realtime.json`.
4. Criteria O-C1..O-C7 + review §4 criteria (crash replay, regression, window, auto-continue).
5. `ORCA_CCLOOP_BIN=<pin build> npm test` exit 0, log kept.

## Left ready, not run

Paid acceptance: `tsx scripts/live-driver-acceptance.ts --ccloop-bin <abs dist/cli.js> --output <new dir> --claude <abs
claude> --model <model> --scenario context-handoff --handoff-at-context-tokens 40000 --deadline-ms 900000` (scenario
added in Phase 3).

## State at hand-off (2026-12-09, round-eight subagent)

- Phase 1 done on `feat/644-handoff-delivered` (worktree `Orca-wt/644-r8-delivery`, commit `2be823b5`): C1-1..C1-8 red
  before the change (`/tmp/orca-644-r8/red-before*.log`), green after (`/tmp/orca-644-r8/green.log`), each named
  mutation red in a `git clone --local` copy (`/tmp/orca-644-r8/mut-C1-*.log`; clone diff 0/0 bytes after each).
  Gate: `TMPDIR=/tmp ORCA_CCLOOP_BIN=/tmp/orca-644-r8/ccloop-pin/dist/cli.js npm test -- --base main` (pin `85d78a9`
  rebuilt in a local clone, because the npm package ships no `tests/fixtures`), log `/tmp/orca-644-r8/item1-npm-test.log`.
- Phases 2 and 3 not started: stopped at the Rule 6 context-window budget, not blocked. Start from this plan and spec
  §4; key code anchors are in spec §2.1 and the §4 table (finding numbers carry file:line).
