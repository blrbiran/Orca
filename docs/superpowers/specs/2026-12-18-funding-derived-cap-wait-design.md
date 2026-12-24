# A group-cap wait is re-decided from funding every pass (#717 #718)

2026-12-18 · Orca session `c371d66d` · base: `docs(handoff): record 2026-12-18 budget and recovery status` · issues #717, #718.
Revision 2 (after independent review, dispositions in §7). Supersedes the *staging and qualification scope* of
`2026-12-18-unified-budget-admission-design.md` (kept in the `unified-budget-admission-20261218` worktree) and keeps its
central rule: whether parked work may continue is the same funding decision a claim makes.

## 1. Problem, as observed in code

A run of an optional-policy, expectation-model group that reaches its group-slice live ceiling is classified once, at settle
(`usagePause.ts classifyCeilingStop`): with free headroom ≥ `AUTO_CONTINUE_MIN_TOKENS` (1,000,000) and the group not stopped
the task is `ready` again; otherwise it is `blocked` with `groupCapStop`. After that only `set-limit` (`continueGroupCapStops`,
which revives every capped task unconditionally) or `accept-attempt` (`checkpoints.ts:210`) moves it.

Headroom changes every pass (siblings settle; `refreshCeilingReserves` returns their reservation), so the frozen decision
produces #717 (budget is back, the task waits for a person) and, because every answer is assembled per stopped run
(`groupCapRaise(limit + one run's observed)`, `controlViews.ts firstFailure … break`, `usagePause.ceilingStopExits`), #718
(one fan-out asks for three successive raises, each sized for one run, although one raise continues all of them).

The tempting "store nothing, derive everything" redesign (revision 1) was rejected in review: `ready`-but-unfunded work arms
start wakes that hold `maxRunningGroups` slots, suppresses live raises, loses the spend-cap block record, strands resume
wakes, and forces ~10 readers (overview needs-you, board badges, systemDebug judge, model review, Web, CLI) to change.

## 2. Design

The stored `blocked + groupCapStop` marker stays and keeps its meaning — "this task is parked at the group cap and is not
claimable" — but it is no longer a frozen verdict: it is reconciled with the funding decision on every driver pass, in both
directions, and the person-facing ask is derived per group.

**D1 — Continuation minimum.** In `jointFunding`, an optional-policy task whose next claim continues a run stopped at a live
ceiling (its `allowancePredecessorRunId` is its newest run and that run has `liveCeilingStop`) has minimum
`min(AUTO_CONTINUE_MIN_TOKENS, remaining.tokens ?? AUTO_CONTINUE_MIN_TOKENS)` instead of 1 token. This covers attempt-boundary
stops and fresh-restart stops too (review finding 5). Fresh tasks keep their minimum.

**D2 — Parked work is evaluated by the same calculation.** `jointFunding` takes an option `includeParked`; with it, a task that
is `blocked` with `groupCapStop` and no active run is evaluated exactly like a ready task (same eligibility, order, D1 minimum,
non-token checks, shared caps). `jointFunding` also reports which groups it evaluated (a stopped, stop-intent, recovery-blocked,
usage-unknown, archived or unconfirmed group is not evaluated and is left alone).

**D3 — Reconcile both ways, every pass.** `reconcileParkedWork(store, at)` runs inside the driver pass after
`refreshCeilingReserves` (so returned reservations count) and before `raiseCeilings`:
- candidates come from one SQL scan of `work_items` for `groupCapStop` rows or `ready` rows with an `allowancePredecessorRunId`
  (nothing to do → no funding work at all);
- per candidate group (expectation model, optional token policy) one `jointFunding(includeParked)`;
- a parked task the decision funds → `ready`, `groupCapStop` removed, activity `group-cap-continued`; the claim resumes its
  attempt through A2 (`allowancePredecessorRunId` + `resumablePredecessor`), no limit change, no person;
- a `ready` continuation (D1 predicate, no active run) the decision does not fund → parked again (`blocked + groupCapStop` with
  its predecessor run and observed tokens), so ready-but-unfunded continuations never persist (they would otherwise hold a
  start wake and a slot and suppress raises);
- if anything was revived, the pump is kicked.
Live raises keep their rule (they are withheld while a claimable task exists): a parked task is not claimable, so headroom it
cannot use at its D1 minimum still goes to running runs (work-conserving, no paid stop); once revived it is claimable and the
headroom is left for its claim.
`set-limit` calls the same `reconcileParkedWork` for its group instead of `continueGroupCapStops` (so a raise that is still too
small revives only what it funds, and the ask updates). `continueGroupCapStops` is deleted.

**D4 — One group-level ask, derived.** `groupCapWait(store, groupId)` → `{ taskIds, releasable, neededTokens, next }`:
- `taskIds`: every parked task, in task order;
- `releasable`: some active run of the group is working (not `drive.blockedAt`, not abandoned) or a reconciliation waits
  (`reconcileWaitTokens > 0`) — budget may come back without a person;
- `neededTokens`: the smallest group token limit at which D3 would fund every parked task (plus the other ready tasks' own
  minima): `used + reserved + reconcileWait + Σ (handoff + minimum)` over parked and ready-unclaimed tasks, and at least
  `limit + 1`;
- `next`: `null` while `releasable` (the group shows "waiting for running work to return budget"; nobody is asked);
  otherwise `orca group set-limit <group> --limit <neededTokens> --as-person`, stated as continuing all N parked tasks.
Readers switch from the per-run `groupCapRaise(limit + observed)` to it: `controlViews` firstFailure (a releasable wait is not
the group's failure; a non-releasable one is one group problem naming all parked tasks), `ceilingStopWait` and
`ceilingStopExits` (continue/retry/recovery-retry answers and the accept-attempt exit keep their shapes), the CLI budget line
(`verbs.ts`), and the overview needs-you row (a parked task of a releasable group is not "yours" yet). `systemDebug` and model
review keep reading the stored marker (unchanged semantics).

## 3. Invariants

- I1 No continuation is claimed with less than its D1 minimum (claim transaction re-checks as today).
- I2 After any pass, no `ready` continuation is left unfunded (D3 re-parks it), so none holds a start wake or a slot.
- I3 Live raises are withheld only for claimable work; parked work does not withhold them.
- I4 A parked task continues automatically in its stopped attempt once the funding decision funds it — no limit change, no
  person; set-limit is just another reason the decision may fund it.
- I5 A person is asked only when nothing in the group can release budget; the ask is one limit that funds every parked task.
- I6 Ordinary fresh-task order and minima unchanged.
- I7 Pause-line stops, fixed-policy and non-expectation groups, spend caps, capability refusals, accept-attempt, retry and
  recovery-retry refusals keep their behavior; the stored marker's readers keep their semantics.

## 4. Failing observations to turn green

1. Old witness (12-17 `groupCapacityWitness`): A parks while B holds a reservation; B settles; a pass on a reopened store
   revives A and A is claimed once with `resumesAttemptOf` = A's stopped run; limit unchanged.
2. True shortage: one parked task, no working run → `groupCapWait.next` = one set-limit at `neededTokens`; applying exactly that
   limit revives it; one token less does not.
3. Two parked tasks (#718 shape) → one ask naming both; one raise to `neededTokens` revives both.
4. Releasable: a parked task while a sibling runs → no person ask (firstFailure not group-cap, overview no needs-you row);
   `ceilingStopWait` says it waits for running work.
5. Thrash guard: headroom between 1 token and the D1 minimum → not revived; a `ready` continuation the decision refuses is
   re-parked.
6. Raise vs park: a working run and a parked task the headroom cannot fund at its minimum → the working run's ceiling is raised.
7. Pause-line stop unchanged (still asks decide-usage).
Each with a named mutation that turns it red.

## 5. Cost

No funding work unless the candidate scan finds parked/continuation rows (one indexed-free SQL over `work_items` per pass,
`json_extract` filter). With candidates: one `jointFunding` per candidate group per pass (each scans the eligible groups, as a
claim already does). Readers compute `groupCapWait` only for groups that have parked tasks (cheap: the group's runs and work).

## 6. Out of scope

A useful minimum for fresh tasks (fresh claims funded at 1 token still stop at once); spend-cap slot holding; resume wakes that
stay pending on funding (`continuing` work already counts as busy); DAG-width prediction; automatic limit raises; checkpoint
hash canonicalization (#717 criterion 1: invisible after this change, not worth migrating old rows).

## 7. Independent review dispositions (2026-12-18)

Reviewer verdict: approve-with-fixes, with an alternative. Adopted the alternative (§2). Findings:
B1 resume wakes stranded by D5 → D5 removed. B2 non-token shortfall silently skipped → parked rows stay parked and visible; the
ask is shown when nothing is releasable (non-token limits are named in the ask when they, not tokens, are short — computed from
the same group limit fields). 3 spend-cap block record lost → no wake filtering any more. 4 two eligibility predicates → parked
evaluation uses `jointFunding` itself; claim eligibility unchanged. 5 D1 predicate → `liveCeilingStop` on the predecessor.
6 cost claim → §5 rewritten; candidate scan gates all funding work. 7 pass order → reconcile after refresh, before raises.
8 reader list → readers keep the stored marker; only the ask readers change (§2 D4). 9 retry/continue/accept regressions →
avoided (marker kept). 10 releasable definition → working runs and reconcile waits only; `neededTokens` defined as a limit.
11 minors: `--limit` flag used; stopped groups are not evaluated (marker stays until resume); D7 migration not needed.

## Correction 1 (2026-12-24, fan-out acceptance; base `9a5d0ef05`)

I6 ("ordinary fresh-task order unchanged") let new work overtake a parked continuation. A run returns its unused ceiling when
its execution ends and its handoff reserve only at its settle; a fresh claim in between, or between the settle and the next
driver pass, took the budget, the parked task stayed parked, and a person was asked.

- I8 Budget a sibling returns goes to the group's parked continuations before any fresh task: while the group has parked work,
  a fresh claim waits (its start wake stays pending, `parked-work-first`) as long as an ended run of the group has not settled,
  or the funding covers a parked task that the next pass will revive (`freshClaimWaitsForParked`).
- It ends: an ended run settles or becomes `blocked`, which does not count as ended; parked work the return does not fund then
  holds nothing. A reconciliation counts as an ended run, so it delays fresh tasks of a group with parked work until it ends.

Parked work the calculation does not evaluate or skips (an older model, no verified predecessor, a multi-directory group, a spent
grant) holds no fresh task, not even while a sibling lands: no returned budget revives it. The group condition is one predicate,
`usesParkedFunding`, for the calculation and the reconciliation.

### Correction (2026-12-24, session 3cfef477): a person's hard cap bounds the continuation minimum

D1's minimum is `min(AUTO_CONTINUE_MIN_TOKENS, remaining.tokens, hard cap - tokens the task has used)`, at least 1. The claim already
gives a capped task no more than that (`claimCeiling`), so the printed limit asked for tokens the task could not use: two tasks
capped at 400 tokens were answered with a limit above two million.

The two scenarios this spec left to a real agent ran in the isolated acceptance (`scripts/live-driver-acceptance.ts --scenario
cap-restart`, claude sonnet, one run): both tasks parked at about 120,000 of a 240,000 group limit, Orca printed 1,000,001, one
`set-limit` with that number restarted both at the same time in the attempts they had started, and both landed. 803,201 tokens in
all. The answer was sent through the service, not typed at the CLI with `--as-person`.
