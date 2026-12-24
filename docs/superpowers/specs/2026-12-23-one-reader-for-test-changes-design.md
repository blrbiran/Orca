# One reader for a group's test changes

2026-12-23 · #763, #764 · base `e297435a8` · supersedes, for groups with a requirement review, §5 (the judge) of
`2026-10-21-protect-acceptance-criteria-design.md`; amends R2 of `2026-12-19-review-accepts-test-changes-design.md`.
Independently reviewed 2026-12-23; the review record is at the end.

## Problem

A change to existing tests or check scripts is judged twice, by two agents that know different things.

- At a landing, the run's change is flagged (`<run>/orca-criteria`, source `test-change`) and a **judge group** opens: a
  full work agent with a large budget (#763: 1M tokens was not enough), which sees one task and not the requirement.
- At the group's acceptance, the same change is `test-change-pending` and the **requirement review** classifies every
  changed path against the criteria. It sees the whole requirement and runs anyway.

The two answers do not know of each other: a judge can run, or fail, after the review accepted the change, and the flag
stays red. And a changed check script (#764: a CLI whose smoke check drives it) is a "weakening signal" by itself, which the
review may not accept, so an ordinary feature always waits for a person.

## Rule

**In a group whose requirement review classifies test changes, that review is the only automatic reader, and the
acceptance record's answer is the only answer.** The landing's flag is a notice; the record names the flags it answers.

1. *Which groups.* `reviewClassifiesTests(store, groupId, body)`: `reviewRequired`, and not a folder, multi-directory or
   directory-flow group (their acceptance scans no test change).
2. *No judge.* `criteriaReviewCandidates` skips the flags of such a group. Every other group keeps the judge.
3. *The scan reads the open flags.* The group scan compares the group's base with the tip. That alone cannot see a file the
   group itself added and a later task weakened. So for each open `test-change` flag whose landing can be read, the scan
   also compares the tree **before that landing** with the tip, for the files that landing changed other than by adding to
   them. Such a file, when it still is not merely added to, joins `paths` with its landing-time signals, and `since[path]`
   records the commit it was compared with. The record's `flags` lists the flags read this way. A flag whose landing cannot be
   read is not listed and stays red.
4. *The answer closes the flags.* When the tip's record is written, disposed or waived, and it is satisfied, has no scan
   error and no undecided test change, the flags **it lists** that are still open are ratified in the same transaction. `ratifiedBy` and the
   note are the disposition's; with no disposition (nothing outstanding against either base) it is `orca-auto`, and the note
   says the tip holds no such change any more. A failed or pending record closes nothing. Flags raised after the scan are not
   in the list. This applies to every group with an acceptance scan, reviewed or not: a person who accepted the test changes
   answered the flag there too, and an open judge is then superseded (`source-flag-moved`, existing).
5. *A changed check program is read like a changed test.* A file a required check **executes** is listed in `paths` with
   content signals: the test-file ones, plus `fewer-failing-exits` (fewer exits that can be non-zero) and `failure-ignored`
   (a new `|| true` or `set +e`). `check-script-changed` is no longer produced. A deleted one stays `check-script-deleted`.
   A file a check only **reads as its configuration** (`--config`, `--project`, `tsc -p`, a preload, an env file) is
   `test-config-changed`: a person decides, as today. Package scripts, runner configuration, workflows, deletions, skips
   and lost assertions remain signals.
6. *What the reviewer sees.* The section is headed "Pre-existing test and check files this group changed", and holds, for a
   path in `since`, also its diff from that commit. Both diffs must have been shown in full.

What a reviewer may accept is otherwise unchanged: the round passed on this exact tip and digest, every path is classified
`follows-requirement`, and cites met criteria.

## What stays with the person

Every weakening signal. This is one real loss: a judge could restore a weakened test by itself; now the group waits for the
person (`test-change-only` opens no fix task), unless the review finds a criterion not met. It is the case where a person
is wanted. The content signals are counts: a check program that keeps its exits but tests less shows no signal; the
reviewer, who sees the whole diff and must tie it to a met criterion, is the guard there.

## Compatibility

No database schema change; the acceptance record gains optional `flags` and `since`. A record without `flags` closes nothing:
a flag of a group whose tip was accepted before this version stays red for the person. A still-pending record on the same tip
and digest is kept, so a group already waiting on `check-script-changed` still waits. A judge already open finishes by the
existing rules. With `criteriaReview: off` the acceptance answer still closes flags: that switch turns the judge off, not the answer.

## Cost

Saves one work-agent group per flagged run in reviewed groups. Adds, per scan of a group with open flags, two classifications
per flag. A record whose `flags` already cover the open ones is not scanned again on the same tip.

## Acceptance

1. A reviewed group with a flagged run opens no `sysdebug-criteria-review-*` group; the same flag in an imported-plan group
   and in a folder or multi-directory group still does.
2. Review accepts: flag ratified by `orca-requirement-review` with the disposition. Person accepts: by that person.
3. Review passed but one path `unexplained`: record pending, flag red. Acceptance failed: flag red; the person's waiver then
   closes it. A record with a scan error, waived: flag red.
4. T2 restores what T1 changed: no path, flag closed by `orca-auto`.
5. T1 adds a test with 10 assertions, T2 cuts it to 2; or T1 adds a script `test`, T2 makes it `exit 0`: a signal, flag red.
   T2 changes an expectation in T1's test without losing an assertion: listed with `since`, the review can accept it.
6. A modified check program that loses nothing: listed, no signal. One that loses an assertion or a failing exit, or is
   deleted: a signal. `vitest run --config vite.config.ts` and `tsc -p tsconfig.json`: `test-config-changed`.
7. A flag not in the record's list stays red when the record is accepted.
8. Mutations that must turn a named case red: the skip in rule 2; the landing comparison; the list check, the satisfied check
   and the error check in rule 4; each caller of the closing; program/configuration split; each new signal.

## Review record

Independent review, 2026-12-23. Taken: the group scan misses files the group added (rule 3 is the answer); configuration
inputs must not lose their signal (rule 5); the waiver path and the scan error; flags newer than the scan (the list); an honest
statement of what now waits for the person; limits of counting signals. Changed from the proposal: "close only when
every flagged file equals the base" became the comparison with the tree before the landing, which also accepts a file a later
task legitimately rewrote. Not taken: a separate activity row for the closing; the flag row already holds who, when and why,
as the judge's own ratification does.

## Correction 2026-12-24 (session 3cfef477, base 80cd085e6)

Rule 2 (a group without a requirement review keeps the criteria-review judge). Superseded by `2026-12-24-one-reader-for-every-group-design.md`: Orca opens no judge group; one review round reads the test
changes of a group without a requirement review, and what it cannot tie to the plan is the person's. The switch
(`criteriaReview`) stays and now governs that round.
