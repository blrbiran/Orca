# One landing check at a time in a group

Orca session `c0a392e9`, 2026-12-25, base `d1fcc2fc9`. Revised after an independent review (4 findings, no
objection to the design): L3, D2 and §4 corrected, the wake during a round and accepted attempts added.

## 1. What is wrong

A paid run of 24 independent tasks with real agents had every agent finished after 120 s. Landing their work then took another 280 s, on a
machine that was almost idle. The gap between two landings fell from 19 s with 19 runs waiting to 3 s with the last ones: 0.7 to 1 s
for each run still waiting.

The cause is in `stepD` (`driverLanding.ts`). A finished run whose merge has a tree no check ran on is merged in a scratch worktree and
its required checks run on that merge, off the round (#241). Every finished run of the group does this on its own visit, all on the same
tip. One lands. That moves the tip, so the merges and checks of all the others are worthless, and all of them start again. N runs make
about N²/2 merges and N²/2 runs of the checks to land N times. With a real test suite as the check it also means N suites at once.

## 2. Rule

**While one collected run of a group has a landing check, no other run of that group starts to land.** It stays `collected` and is
visited again next round.

- L1. Nothing about what may land changes: a merge no check ran on is still checked on the tip it lands on, and still swapped by
  compare-and-swap.
- L2. A group of N runs that land without conflict makes at most N merges and N runs of the checks, if nobody else moves the branch.
- L3. A check cannot hold others for ever. It counts only while its run is `collected`; such a run is visited every round, and its visit
  takes the answer or starts again. A run that was blocked or closed holds nobody. The check is bounded, but not tightly: each command
  has the contract's limit for an attempt, and a red or late one is run up to twice more (`WHOLE_RERUNS`), so about three times the limit
  for each command, and the task's setup.
- L4. Groups do not wait for each other.
- L5. The answer of a check is used when it is there, not at the next tick of the timer: before, the constant repeats kept the
  rounds going; without them the driver would sit idle up to 5 s for each landing. A started driver begins a round when a check ends.
  If a round is in flight, the new one follows it: that round may be past the run whose check ended. A driver that is not started (a
  caller that runs rounds itself) or is stopped does not.

## 3. Decisions

- D1. The mark is the entry the driver already keeps for a running check (`postMergeChecks`), with its group added. Nothing is stored:
  a restarted driver has no checks and no one waits.
- D2. The test is the first thing `stepD` does, before any git command. A waiting run costs one read of its sibling's record.
- D3. No comparison of tips there: the run that holds the check compares on its own visit and checks again if the branch moved.
- D4. Order: whoever was first keeps its place. Before, the fastest check won and the slow ones began again each time.

## 4. What gets worse

When a check fails, the next run starts its own only then; before, checks on the same tip had been running beside it and stayed valid. That
costs one check's time for each failure, against N-1 wasted checks for each success. A check that hangs on every merge, because the group's
branch itself is broken, now blocks the finished runs one after another instead of together. And a sibling that would need no check
(its merge equals its attempt) or that has a conflict waits too; letting it pass would move the tip and waste the check that runs. Checking several merges on top of each other at once (a
merge train) would be faster still; it is not proposed, since landing N tasks with a fast check is no longer noticeable and nobody has
measured a slow one.

Multi-directory landings and reconciliations have their own paths and are unchanged. So are attempts a person accepted
(`acceptAttemptDriver.ts`): several accepted at once in one group still check side by side and start again, and their answers wait for the
next round. That needs a person's command for each, so it is registered, not built: the same test over both maps, and the same wake.

## 5. Acceptance

1. Five independent finished runs in one group: the checks run at most once for each landing, and all five land. Mutation: drop the rule.
2. While a run's check is held, a sibling stays `collected` and starts none; a run of another group does start one. Mutations: drop the rule;
   ignore the group.
3. A held check whose run is no longer `collected` holds nobody. Mutation: ignore the state.
4. A started driver with a long interval lands the run when its check ends, also when it ends during a round that is past the run. A driver
   that was not started begins nothing. Mutations: no wake; a wake that joins the round in flight; a wake without the started test.
5. The existing criteria of #241 and #245 stay as they are.
