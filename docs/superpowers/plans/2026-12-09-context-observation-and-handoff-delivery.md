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

## State at hand-off (2026-12-09, phases 2-3 subagent)

- **Phase 2 done** on ccloop `feat/644-context-usage` (worktree `ccloop-wt/644-r8-context`, off ccloop main `d1a4dcf`),
  commits `135fbe1`, `4cbddca`, `5e90390`, `817a235`, `628753d` (tip `628753dfc97fbe45cad898e7ea4e8982e393ef51`). Not
  pushed, not merged. `817a235`: the adapters create `run/context-usage` (not its parents) at a phase call's start and a
  write never creates a directory, so a writer that outlives a cleanup cannot bring a run directory back.
- **As built, where it differs from spec §2.3/§4 (each a reversible call, Rule 1 tier 2):**
  1. Files live at `<runDir>/context-usage/<kind>.<attempt>.<phase>.<callId>.json`, beside the call directories, not in
     them: `tests/runtime/claude/claudeAgentAdapter.test.ts:133` pins a call directory's exact file set.
  2. collect reports `contextUsage {current:{callId,attempt,phase,contextTokens,peak,revision,observedAt}, runPeak,
     measure:"ccloop-context-usage-v1"}` only when the envelope carries `work.contextUsage: "v1"` (new optional key in
     both loop work schemas): `tests/control/toolRulesCollect.test.ts` T1 pins collect's key set for a real run.
     **Phase 3 must send `work.contextUsage: "v1"`** in the start envelope of a work run it observes.
  3. Capabilities stay `contextObservation: "unavailable"` for claude, codex and omp: K3/K-C6 not done.
     `tests/agents/registry.test.ts` (codex, "Ruling #225/#297") and `tests/control/singleCallCapability.test.ts` C1
     (claude, codex) pin it; ccloop Rule 15 needs a person to name them for rewrite. Until then Orca's intersected
     capability is `unavailable` and O2 never runs live.
- Codex formula checked on 4742 real `last_token_usage` rows (40 newest rollouts): `total == input + output` on 4736;
  the 6 others are all-zero input/output rows (ignored by the writer); `cached <= input` on all; the 85 rows with
  `cache_write_input_tokens > 0` all have `cache_write + cached <= input` (cache write is inside input too; closes §2.2's
  open point). Logs `/tmp/ccloop-644-r8/codex-formula-40*.json*`.
- Criteria K-C1..K-C5 plus single-call guard, adapter wiring, iterations skip, opt-in: each seen red under its named
  mutation in a `git clone --local` copy, clone diff 0/0 bytes after each (`/tmp/ccloop-644-r8/mut-*.log`,
  `/tmp/ccloop-644-r8/mut-results-{2,3,late}.txt`, `mut-single-call-guard-both.log`). The single-call criterion goes
  red only with both guards removed (the env path and the directory creation).
- **ccloop gate: red, on load.** `npm test -- --base main` at `628753d` (188 files, load 70 -> 41):
  `/tmp/ccloop-644-r8/ccloop-npm-test-3.log`, exit 1, 69 red in 16 files, all timeouts / unsealed workers /
  `ENOTEMPTY`. Rerun, not a gate: the 16 files serially (`/tmp/ccloop-644-r8/ccloop-rerun-3.log`) leave 13 red in 2
  files; `ompVerificationOnlyRecovery` alone then 14/14 (`ccloop-rerun-omp-vor.log`); `savedResultRecovery.native`
  run at the same time on the branch and on an unmodified `d1a4dcf` clone: 3/28 red on each, same `ENOTEMPTY` shape
  (`ab-main-native.log`, `ab-branch-native.log`), the known load flake. A low-load green gate was not seen.
- **Phase 3 not started: stopped by instruction.** `scripts/pin-ccloop.mjs` installs `github:blrbiran/ccloop#<sha>`,
  which needs the ccloop commit on GitHub; the controller pushes ccloop first. Orca worktree `Orca-wt/644-r8-context-2`
  on `feat/644-context-activation` (off Orca main `0a64a68b`) holds only this note.
- **Update (same session, controller relayed the person's grant):** K3/K-C6 done at ccloop `1c429d6`
  (`1c429d64efa95ab5c7b1604a3f78f38f398142d7`, new tip); `tests/agents/registry.test.ts` (codex) and
  `tests/control/singleCallCapability.test.ts` C1 rewritten with ruling notes; K-C6 `tests/agents/contextCapability.test.ts`
  red under "revert codex / omp to unavailable" in the clone (`/tmp/ccloop-644-r8/mut-K-C6-*.log`, diff 0/0). Gate at
  `1c429d6`: `/tmp/ccloop-644-r8/ccloop-npm-test-4.log` exit 1, 12 red in 4 files (load 41 -> 98); rerun serially
  (`ccloop-rerun-4.log`): only `phasesCompleted` (5 s timeout) stays red, and it is red the same way on the unmodified
  `d1a4dcf` clone (`ab-main-phasesCompleted.log`); `savedResultRecovery.native` as in the A/B above. Spec §5 records the
  as-built differences.

## State at hand-off (2026-12-09, phase-3 subagent)

- **Phase 3 done** on `feat/644-context-activation` (worktree `Orca-wt/644-r8-context-2`): main merged (`1ae15f51`),
  repin `e0b15033` (ccloop `1c429d6`), activation `b57ef996`, as-built spec §6 in the next commit. Not pushed, not merged.
- Criteria: `tests/control/contextDriver.test.ts` (O-C1..O-C4, crash replay, regression, advisory earlier call, malformed,
  auto-continue 1-3 / 4th held / person's continue resets), `tests/control/contextActivation.test.ts` (confirm
  `context-window-undeclared`, estimate never consults contextObservation, shipped profile), `tests/control/contextControl.test.ts`
  unchanged (O-C5), `tests/commands/contextHandoff.test.ts` rewritten (O-C7). Mutation table and gate logs: the phase-3
  report (scratchpad logs `r8/mut/mut-*.log`, `r8/npm-test.log`).
- Left for a person: push; installing `docs/examples/profiles/worker-context-realtime.json` as a new profile file and
  restarting the panel; the paid acceptance run (command in the report and spec §6 item 8); whether the
  `context-continuations-exhausted` hold should get a surface of its own (spec §6 item 5).
