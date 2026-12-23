# A task's expected cost comes from what tasks actually cost (#718, B1)

Date: 2026-12-21. Session: Orca coordinating session (2026-12-21 round), base `main` at the subject line
`docs(handoff): record the 2026-12-20 sixth round -- the CLI/panel skew is named and one deploy away (#646), …`.
Status: rev2 (independent review folded in, §8; §2 replaced, rev1 text kept in §9). Human ruling (this session): "按你的建议走" — B1 now, B2 (retiring the
estimate step) only written down here, decided in a later round.

## 1. Evidence

| Source | Tasks | Spearman(estimate, actual) | actual / estimate |
|---|---|---|---|
| tester `views-dogfood-20261218-1` (their export, 2026-12-20) | 6 | −0.03 | 5.1–29.5×, median ≈10× |
| dev machine, 4 groups with a ready estimate (read-only SQL, this session) | 11 | −0.13 | 1.4–3.8×, median 1.99× |

On the dev machine the actual tokens' own log spread (σ 0.21) is smaller than the estimate's error even after the best
single scale (σ 0.34): **the repository's median predicts a task better than the model's per-task number does**. The
tester's group, priced by `expectationFloorTokens` (the history median, 1.85M), was 2.54× over, and 5 of 6 tasks got the
amber "over its expectation" hint. The one real outlier (T3, 3.56× its peers' median) is exactly the one `costOutliers`
flagged.

Two rules answer one question ("is this task costing more than a task here usually does?"):

- `overExpectation` (`src/control/overExpectation.ts`): live, at booking; used > max(floor, model estimate).
- `costOutliers` (`src/shared/taskCost.ts`): at read; used ≥ 3 × the median of the group's finished peers (≥3 peers).

They disagree (5 hints vs 1 row on the same group), and the first rests on a number with no signal.

## 2. Design (rev2)

### D1. A frozen history reference per group

At confirm (where `expectationFloorTokens` is written today) the group stores `costReference: { tokens, activeMs, n }`
or `null`: the medians of the work tokens and work active time of up to `COST_HISTORY_MAX` (50) newest done tasks of the
same repository in other, non-debug groups whose runs all have known, non-approximate work usage; `null` below
`HISTORY_MIN_SAMPLE` (3). Groups are walked newest first (rowid descending) with one runs query each, stopping at 50
tasks (today every run of every group of the repository is parsed, also on every editable-proposal view read; the
editable view's history line uses the same bounded walk). It never changes after confirm, so nothing that controls a run
drifts as peers finish (review B1).

A group confirmed before this change has `expectationFloorTokens` (a frozen `max(1M, history median)`) and no
`costReference`; `costReferenceOf(group)` reads it as `{ tokens: expectationFloorTokens, activeMs: null, n: null }`
(review B2), so such a group keeps a frozen reference too.

### D2. The expectation (what controls a run) is frozen

`taskExpectation` / `groupTaskExpectations` (one rule, `expectationModel.ts`), expectation-model groups only:

1. a person's soft token intent (`tokenIntent` with provenance `human` or `system`): its tokens (floored at 1M by
   `writeTokenIntent`, as today) — source `intent`;
2. else, when the group has a reference: `max(1M, reference.tokens)` — source `history`. The 1M floor stays for the
   number that sets the pause line (review S5: a heterogeneous repository's median can be small; #266);
3. else none: no pause line, as follow-up G §2.5 says for a task with no expectation; only the group cap binds.

A `tokenIntent` with provenance `model` or `complex-1m-default` is not a person's number and is read as no intent
(review S6); no model `work.tokens` reaches an expectation (I2). The estimate scan and the `stale` option go away.
Consumers keep their formulas: the pause line (`10 × E` bounded by half the group limit, finite groups only), the card's
expected total, `limitCheck`'s `largestExpected` / `lane-below-expected`.

For a group confirmed before this change E moves from `max(floor, estimate)` to `max(1M, floor)`: frozen, and different
only where the estimate exceeded the history floor (on both machines' data the estimate was below it for 17 of 17 tasks).

### D3. One outlier rule, live and at read

`taskCosts(runs, now, reference)` (`src/shared/taskCost.ts`, the one rule): a task's comparison median is its finished
peers' median when there are at least 3 (today's rule), else the group's frozen reference, else none; it is flagged at
`COST_OUTLIER_MULTIPLE` (3×) in tokens or time as today (`basis: "peers" | "history"` says which). The Problems rows,
`task show`, `group brief`'s `costOutliers` and the live mark all call it with the same run shape and spend definition
(review S1): the live mark builds the group's cost runs with the same function `costOutliersOf` uses.

"Over its expectation" (`noteOverExpectation`, the Board's amber hint and `usage-over-expectation`) is marked when, at a
booking:
- the task has a person's intent and its known work tokens pass it (1×: the person's own number, review S7); or
- otherwise, the task is a token outlier under D3's rule.

On the tester's group this marks T3 only (it ran 4.6× its three finished peers' median when booked; earlier tasks are
compared with the frozen 1.85M reference and stay under 3×), instead of 5 of 6.

### D4. Views and wording

- The group view carries `costReference` (optional, nullable) so the panel's client-side `taskCosts` and `task show`
  read the same rule (review S3); the polled card reads the frozen value, no scan.
- `item.expected` gains `source: "intent" | "history" | "estimate"` (`estimate` only in legacy groups, which keep
  `estimateId`/`stale` as today, review S4); in expectation-model groups `estimateId` is null and `stale` false.
- CLI `expectationLines` / `unestimatedLines` name the source: `expected N tokens from this repository's history (median
  of M tasks, at least 1M)`, or `… from the amount a person set`; a task with neither says it has no expectation. The
  model estimate is never named as an expectation in an expectation-model group. `apply-estimate`'s
  `expectations[].floorTokens` goes; its lines say the model's tokens are advisory and unused for expectations (M4).
- Web: the expected line names its source; the amber hint gives the ratio against the expectation or the median.

## 3. Invariants

- I1 One function decides "costs more than a task here": `taskCosts` with the group's reference.
- I2 No model `work.tokens` reaches a task's expectation in an expectation-model group.
- I3 The reference is computed once, at confirm, from at most 50 tasks; reads never scan history.
- I4 A task's expectation never changes after confirm unless a person sets an intent (pause line and ceilings are
  stable between decisions). A task without reference or intent has no expectation and no pause line; it can still be
  flagged against its peers.
- I5 Legacy (non-expectation-model) groups are unchanged.

## 4. Failing observations (before) → tests

- F1 Estimate 300k, reference 2M → E = 2M (`history`); estimate 3M, reference 400k → E = 1M, never 3M (today 3M).
- F2 The tester's six tasks replayed in booking order (T1, T2, T4, T3, T5, T6) with reference 1.85M: one mark (T3);
  today five.
- F3 Two finished peers and a reference → the reference is the median (today: no median, no flag).
- F4 History of 60 done tasks → the reference is over the newest 50.
- F5 A peer finishing after a pause decision does not move the task's pause line (E frozen).
Mutations: read the estimate again (F1 red); compare at 1× without intent (F2 red); peers only (F3 red); drop the stop at
50 (F4 red); compute E from peers (F5 red).

## 5. Compatibility

Groups confirmed before this change: §D1/§D2. `usagePause.expectationTokens` already stored on a paused task is kept.
Activity rows keep their shape. No schema migration (group body JSON only).

## 6. B2 (written down, not decided): retire the estimate step

With D3 the model's per-task tokens feed nothing but the advisory display. B2 would remove the estimate run before
confirm (one LLM call, 14k–60k tokens and 10–34 s per group on the dev machine), `estimator`/`estimatePrompt`/stale,
repair, retry, parking, settlement, compatibility (≈1,200 lines in `src/control/estimate*.ts`, references in 110
files), `apply-estimate`, and the Web estimate editor; handoff and goal-review budgets would take fixed defaults or
history. Cost: a wide refactor touching the follow-up G budget model and the proposal flow. Decision deferred until B1
has run on the tester's machine for a round.

## 7. Out of scope

Calibrating with per-task features (contract size, files), cross-repository history for cold start, and #717/#718's
real cap-stop field test (next session, needs `orca auth login`).

## 8. Independent review (2026-12-21) and rev2

Two blockers, seven should-fix, five minor; all accepted. B1: a live, peer-dependent E made the pause line drift between
decisions (pauseLineOf is re-read at claim, at every headroom raise and at stop classification; `continue` keeps only the
multiple and the usage at decision) and could clamp a run to 0 → rev2 freezes the reference at confirm (D1) and E with it
(D2). B2: confirmed groups would change under running tasks → `expectationFloorTokens` read as their frozen reference.
S1 one spend definition (the live mark uses `costOutliersOf`'s run shape). S2 peers first, history as fallback (F2 on the
real export). S3 `costReference` in the group view. S4 `source` keeps `estimate` for legacy groups. S5 the 1M floor stays
for E. S6 model/default intents are not a person's; no expectation → no pause line. S7 1× for a person's intent. M1 the
bounded walk is described as it is. M2 history time is the work bucket's `activeMs`. M3 named in I4. M4 apply-estimate
wording. M5 §1 now reads: the evidence shows the estimate has no per-task signal; it does not show the median is not low
(the tester's group ran 2.54× its history median), which is why the floor stays for E.

## 9. rev1 design (superseded by §2; kept verbatim)

## 2. Design

### D1. One reference cost per task

`referenceOf(history, peers)` (pure, `src/shared/taskCost.ts`): the median tokens and median active time over

- the group's **history sample** (D2), and
- the group's other finished tasks (the existing `costOutliers` peer rule: finished, not under way, known non-zero usage,
  never the task itself),

or null when the combined sample has fewer than `COST_MIN_COMPARABLE_TASKS` (3) entries. This is the one place the
"typical task here" is computed. `taskCosts` (the panel's cost rows, `task show`, `group brief`'s `costOutliers`) uses
it with `COST_OUTLIER_MULTIPLE` (3) as today, now over history ∪ peers instead of peers only.

### D2. The history sample is taken once, at confirm, bounded

At confirm (where `expectationFloorTokens` is written today) the group stores `costHistory: Array<[tokens, activeMs]>`:
the totals of up to `COST_HISTORY_MAX` (50) newest done tasks of the same repository in other, non-debug groups, whose
runs all have known, non-approximate work usage. Newest by group rowid descending, then task order; the query stops at
50 (today `repoTaskHistory` parses every run of every group of the repository, on each editable-proposal view read too).
`expectationFloorTokens` is no longer written; an existing group's value is ignored (§5).

The editable-proposal view's history line (`estimateHistory`) reads the same bounded sample (computed, not stored,
before confirm).

### D3. The expectation is the reference

`taskExpectation` / `groupTaskExpectations` (one rule, `expectationModel.ts`), for an expectation-model group:

1. a person's soft token intent (`tokenIntent`, provenance human or system) — unchanged;
2. else the reference tokens (D1) — source `history`;
3. else `EXPECTATION_FLOOR_TOKENS` (1M) — source `default` (a repository with fewer than 3 comparable tasks).

The model estimate's `work.tokens` no longer enters it. Its consumers keep their formulas on the new value: the pause
line (`10 × E`, bounded by half the group limit, finite groups only), the card's expected total, `limitCheck`'s
`largestExpected` and `lane-below-expected`. A hard cap still has no expectation.

The 1M floor no longer applies to a history-sourced expectation: it existed (#266) because the model's number was an
order of magnitude low; the median is not. It stays as the cold-start default.

`groupTaskExpectations`' `stale` option and the estimate scan it needed go away: an expectation no longer depends on
an estimate, so it is never stale.

### D4. "Over its expectation" is the outlier rule, live

`noteOverExpectation` marks a task (and writes `usage-over-expectation`) when its known work tokens reach
`COST_OUTLIER_MULTIPLE × E` and E's source is `history` or a person's intent. A `default`-sourced expectation never
marks (nothing is known about this repository's tasks yet; the 30-minute long-running row still covers it). The mark
records `{ at, usedTokens, expectationTokens }` as today, so Board and Problems read the same threshold.

### D5. Views and wording

- `item.expected` becomes `{ tokens, source: "intent" | "history" | "default", sample: number | null, usedTokens }`
  (`estimateId`/`stale` removed; CLI and panel are one build, #646).
- CLI `expectationLines` / `unestimatedLines` name the source: `expected N tokens: the median of M tasks in this
  repository`, `… the 1M default (fewer than 3 finished tasks in this repository)`, `… the amount a person set`. The
  model estimate is no longer named as a task's expectation. `apply-estimate`'s `expectations[].floorTokens` goes
  (there is no floor to report); its `expectations[].tokens` stays (the model's suggestion, advisory).
- Web: the expected line and the amber hint text say where E came from and the ×ratio; the hint says "about ×R of a
  typical task here".

## 3. Invariants

- I1 One function computes the reference; the live mark, the cost rows and the expectation all read it.
- I2 No model `work.tokens` reaches a task's expectation in an expectation-model group.
- I3 The history sample is bounded (≤50 entries) and read with one bounded query.
- I4 A group with fewer than 3 comparable tasks has the 1M default expectation and no "over" mark.
- I5 Legacy (non-expectation-model) groups are unchanged.

## 4. Failing observations (before) → tests

- F1 With an estimate of 300k and history median 2M, `taskExpectation` = 2M (floor) today, but with history median
  400k it is 1M (floor) where the reference is 400k → after: 400k (`history`).
- F2 Group of 6 finished tasks each ~1× a 2M history median and one at 7M: today 5+ marks when estimates are low; after:
  only the 7M task marks (≥ 3×).
- F3 `costOutliers` with 2 finished peers and a history of 10: today no median (needs 3 peers); after: median over 12.
- F4 `repoTaskHistory` on a repository with 60 done tasks samples 50, newest first.
Mutations: use the estimate again (F1 red); threshold 1× (F2 red); peers only (F3 red); drop the LIMIT/early stop
(F4 red).

## 5. Compatibility

- Groups confirmed before this change carry `expectationFloorTokens` and no `costHistory`: their reference is peers
  only, else the 1M default. A running task's stored `usagePause.expectationTokens` is kept (decisions already made).
- Activity rows `usage-over-expectation` keep their shape.
- No schema migration (group body JSON only).


## Correction (2026-12-21, session `e0f05c56`): §6 B2 decided

The human ruled B2 in session `e0f05c56` without waiting for the tester's B1 round, on the agent's argument that a B1
round on the tester's machine tests the history reference, not the estimate (whose lack of signal §1 already shows).
The design is `2026-12-21-retire-estimate-history-forecast-design.md`; it also adds a group forecast from the frozen
reference. §6's "Decision deferred until B1 has run on the tester's machine for a round" no longer holds.
