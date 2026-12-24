# One reader for every group's test changes; the judge group is retired

2026-12-24 · #763 · base `80cd085e6` · completes `2026-12-23-one-reader-for-test-changes-design.md` (its rules 3-6 stand; its
rule 2, "every other group keeps the judge", is replaced) and retires §5 of `2026-10-21-protect-acceptance-criteria-design.md`.
Approved in outline by the person on 2026-12-24. Independently reviewed the same day; the text below is the revised one and the
review record is at the end.

## Problem

A group made from a requirement has its test changes read by its requirement review. Every other group (an imported plan, a
flow's child, a debug group) gets a **judge group** for each flagged landing, and that judge answers the wrong
question in the wrong place:

- Its verdict clears the landing's flag. It does not answer the acceptance record, which is what holds the group. So a judged
  group still waits for the person at `test-change-pending`, after the judge was paid.
- It is a whole work agent. Measured once each on this machine: a judge 216,263 tokens for one flag; a requirement review
  48,665 tokens, all criteria included.
- It needs machinery of its own: opening, funding, a budget end, settling, folding, and converging when its parent ends.

## Rule

**The acceptance record's pending test changes are the one question, and the group's review is the one reader. A group with a
requirement review has them read there. An imported plan or a debug group a person opened gets a review round that asks only
this.** No group is ever opened to read a test change.

1. *Scope.* `reviewScopeOf(store, groupId, body)` answers, in one place:
   - `requirement` when `reviewRequired` holds (unchanged);
   - `test-changes` for any other confirmed group that is not `done` and whose acceptance decides its delivery;
   - `null` for a folder, multi-directory or directory-flow group (no scan), a flow's child (the flow takes its step without
     reading the acceptance) and every system debug group. A ladder's work folds into its original, whose own scan reads it.
     The goal of a system debug group is "make the check pass", which would justify any weakened test: those stay the person's.
   `reviewRequired` stays the done gate's predicate, so a `test-changes` round never gates `done` by itself: the acceptance
   record already does.
2. *When a `test-changes` round is due.* The tasks are done with no active run; the tip's acceptance is `test-change-pending`
   with no disposition; the repository's `criteriaReview` switch is on; and **a reader could decide it** (`readerCanDecide(record)`,
   one function for rules 2, 5 and 6): the checks passed (`pendingResult` is a satisfied one), no weakening signal, at most
   `MAX_REVIEW_TEST_PATHS` paths. One round per tip; a re-run makes another due. When no reader could decide, no call is made
   and the group waits for the person at once.
3. *What it asks.* One single call (purpose `requirement-review`, the same reviewer slot, grant, stop, recovery and usage rules).
   The prompt holds the plan's goal (`goal`), its success conditions (`S1`..), each task's goal, success condition, checks
   and target paths (`task:<id>`), the changed files, the group's diff, and the test-change section of the requirement
   review. The answer is only `{testChanges: [{path, verdict, criteria, because}]}`. The prompt says that making a check pass is never
   a reason: the plan must ask for the behaviour the changed test now expects. Preparing, reading and settling such a call never
   touch the requirement's criteria (there are none), and a call cut at the output cap is a failed round, not one asked in halves.
4. *What code decides.* The same facts and blockers as today (`not-text`, `not-shown`, stale tip or digest). An
   entry counts only when every id it cites is one the prompt listed. A malformed answer, an unclassified path or
   an unknown id is asked once more. The round is `passed` when every path is `follows-requirement`, cites at least one listed id
   and has no blocker. The changes are then accepted by the existing writer, as `orca-requirement-review`, which also closes the
   landing flags the record lists.
5. *When it does not pass.* However the round ends (answered, failed, unfunded, stopped, never prepared, repaired at boot), the
   review ends `noted`: `settledReview` is the one place that says so, keyed on the record's `scope`, which the claim and the
   unfunded record both write. The group waits for the person at `test-change-pending`. It never opens a fix task. The problem's
   commands are `accept-test-changes`, then, while a reader could still decide, `review-rerun`: a provider outage must not need a
   person's verdict. A re-run no reader could decide is refused by name, as are `review-accept` and `review-fix`, which
   would not answer the record.
6. *Not asking the person too early.* While a round is running, in either scope, the **tip record's** `test-change-pending` is not a
   problem if a reader could decide it. The delivered commit's record is never hidden: no round reads that one. Accepting by hand
   stays possible; the round's answer then finds nothing pending.
7. *The record.* `requirementReview` gains `scope: "test-changes"` (also in the strict wire schema); absent means `requirement`.
   The CLI and panel name such a round "test change review" and offer none of the requirement review's exits. `reviewNote` is
   silent for it: the acceptance problem already says what is open.

## What is removed

`criteriaReview.ts` except the switch, `criteriaReviewLifecycle.ts` except the archiving below, the judge's funding, budget end, verdict and fold in
`systemDebug.ts` and `webService.ts`, its exceptions in budgets, ceilings and expectations where no stored record needs them, the
parent's `criteriaReviews` summary with its CLI lines and panel section, `orca group archive --derived-of`, and the setting
`criteriaReviewTokens` (`--criteria-review-tokens`), which only sized a judge.

The switch `criteriaReview` (global and per repository) **stays**: the person asked in 2026-10 that the automatic reader can be
turned off. It now turns off the `test-changes` round. As before it does not touch a requirement's own review.

## What is lost, and what stays with the person

- A judge stacked on its group could restore a weakened test by itself. Now a weakening signal always waits for the person. This was already
  the rule for requirement groups, and a judge that found the change justified still left the group waiting at the record.
- A requirement round ties a change to a criterion it judged met. Here nothing is judged met; the reader ties it to what the plan
  asked, on a tip whose checks passed. That is looser, and is why system debug groups are left out.
- A flag on a system debug group or a flow's child, or left on a parent that has ended, is a notice for the person; an ended
  parent's was ratified by the judge's convergence before.
- A folder, multi-directory or directory-flow group has no acceptance scan, so nothing answers its landing's flag. The flag
  stays red as a notice until a person ratifies it. It holds nothing: such a group's `done` does not read flags.

## Compatibility

- No database schema change. `scope` is optional; a stored `criteriaReviewTokens` is accepted and ignored. The debug-parent
  index keeps its SQL, which names judges.
- A judge group an older version left open is **archived** by the driver once it has no active run, in any status (draft, ready,
  blocked, paused): the archive mark, its undelivered start wakes retired, a `derivedArchive` note with reason `judge-retired`.
  An archived group is never confirmed, started or integrated. A running one finishes first, and its empty result is
  still not sent to the goal judge; one blocked at C needs the person's `close-run`, as any such run does. Its flag is answered
  like any other: by the parent's record. Finished judges and their marks stay readable.
- An imported-plan group already waiting at `test-change-pending` gets its round on the first pass after the upgrade.
- Answers of commands that used a removed option stay readable by lookup. Re-sending such a command is refused.

## Invariants

- I1. At most one automatic reading per group tip, unless a re-run is asked.
- I2. A disposition written by the reader needs: checks passed, no weakening signal, every path shown in full, classified,
  and tied to a listed requirement, on the exact tip and digest.
- I3. A round that fails, is cut, stopped or unfunded leaves the record pending and visible to the person.
- I4. Nothing opens a `sysdebug-criteria-review-*` group.

## Acceptance

1. Imported plan, one modified test, checks green: one `requirement-review` call, no judge group; answer follows `S1`: record
   accepted by `orca-requirement-review`, flag ratified, group goes on to `done`.
2. Same with a weakening signal, with a failed check, with 41 paths, and with the switch off: no call; pending for the person.
3. `unexplained`; unknown id twice; malformed twice; provider failure; unfunded: pending, review `noted`, commands name accept and
   re-run; no fix task. The same end for a stopped call, one never prepared, one cut at the output cap (one call, no halves) and one
   whose usage a person settled. The re-run claims a second round. `review-accept`, `review-fix` and a re-run that no reader could
   decide are refused.
4. A new landing after a round: the new tip gets its own round. The same tip never gets a second by itself, also when its path
   digest changed (`stale-digest`, the person's).
5. While the round runs, `orca status` does not count the group as needing the person; when it ends unaccepted, it does. A pending
   delivered commit, and a running requirement round shown a weakening signal, stay visible.
6. A requirement group: unchanged in calls and gates.
7. A folder group, a flow's child, a ladder and a `done` group: no call, no judge; the flag stays.
8. Open judges from an older version: draft, ready with a start wake, blocked and paused ones are archived and never start; one
   with an active run waits for it.
9. Mutations that must each turn a named case red: every condition of rule 2; the id check; the one-round rule; the
   `noted` end; the re-run permission and the two refusals; the problem's hiding while running; the retirement.

## Review record

Independent review by a subagent, 2026-12-24, by reading only. Taken: retirement by archiving instead of a `retired` settle, which
would have left draft, blocked and paused judges open; settling without criteria and without halving; system debug groups, flow
children and done groups out of scope; `settledReview` keyed on `scope`; hiding only what a running round can decide; the
refused re-run; the strict wire schema and CLI lines; the looser citation listed as a loss. Not taken: ratifying the flags
of already ended parents once more at retirement. Such a flag holds nothing, and the older version already ratified those it opened a judge for.
