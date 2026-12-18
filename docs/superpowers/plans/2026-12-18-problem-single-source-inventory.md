# #668 problem/next single source — CLI inventory (2026-12-18, base 36f7d8fc, branch `problem-source-668`)

Goal: the panel derives a group's problems and the commands that answer them once; `group show` / `group brief` render
them. Persistent conditions are out of scope (#668 criterion 3). Group-cap/funding *derivation* is untouched
(`groupCapRaise` as is); only who consumes it changed.

## Migrated (CLI derivation deleted; server is the source)

| CLI site (before) | Server field now | Divergence observed before |
|---|---|---|
| `acceptanceLines` failed: `problem: group-acceptance-failed:<cmd>` + recheck/waive | `summary.groupProblems[]` (`groupProblemsOf`) | CLI chose the first *red* comparison, server `failedCommandOf` the first comparison: the code could name different commands. CLI now names the server's command. |
| `acceptanceLines` test-change scan error: `problem: <error>` + `next: orca doctor` | same; `next` = `orca doctor`, then recheck/waive | Server offered recheck/waive only; CLI only doctor. Now one list, doctor first. |
| `acceptanceLines` test-change-pending: `next: accept-test-changes …` | same | Server folded a `test-change-only` review's answers in; CLI did not, and printed the review again. |
| `deliveryLines` failed / scan error / test-change-pending | same | CLI printed `problem:` for a red record the server no longer calls current (stale delivery); now a fact line only. |
| `reviewLines` not-passed (`notFixableLines`, `reviewAnswers` call) | same | Text agreed (shared `groupProblemAnswers.ts`), but CLI recomputed; `group show` never showed `requirement-review-fix-exhausted` (brief did). |
| `reads.ts reviewFixProblemLines` (brief, fix-exhausted only) | same (`groupProblemLines` renders every problem) | Brief rendered one code only. |
| `budgetStateLines` usage pause / group cap / usage stopped `next:` (+ accept-attempt from `ceilingStop`) | `workItems[].budgetState.next` (`budgetWaitOf`); the card's `firstFailure.next/alternatives` from the same function | CLI `--decision continue [--note …]  or  --decision stop`; card `continue|stop  or  <accept>` (not copyable). CLI printed a cap raise for a task not blocked; the card did not. |

Rendering: `groupProblemLines` — `problem: <code>[ (<why>)]`, `next:` then `  or:` — placed before the acceptance
section (show) and after the first failure (brief). Old-panel compatibility: `groupProblems ?? [groupProblem]`.

## Kept in the CLI (with reason)

| CLI site | Why it stays |
|---|---|
| `landingWatchLines` `problem: landing-regression:<cmd>` | Code is the server's (`regression.problem`); `next` is prose, not a command; not a needs-you problem on the server (adding it to `groupProblems` would change `orca status`). |
| `reviewLines` noted: `next: review-accept` / new requirement | A note, not a problem (server `requirementReview.note`, not in needs-you). Candidate for a server `note.next` later. |
| `criteriaReviewLines` `next: set-limit <raiseLimitTo>` / `group show <debug>` | Figure is the server's (`raiseLimitTo`); low traffic. Remaining. |
| `workingTreeLines` `WORKING_TREE_NEXT` table | Integration-reason advice, per code; Web has its own locale text. Remaining (needs a server `next` on the integration record). |
| `noChangeLines`, `emptyResultLines`, `workerLostLines` | Task-level, per-run facts; the card's firstFailure covers the brief. Remaining. |
| `reads.ts preexistingFailureWaitingLines` (answer command + then recheck/rerun) | CLI is the only consumer (Web shows no command), so no CLI/Web disagreement today. Remaining: move to `preexistingFailuresWaiting[].next` if Web gains it. |
| `reads.ts` draft `next: orca group confirm …` | Reads the server's `awaitingConfirm` (#552); wording only. |
| `claimBlocked` / `recoveryBlockerCount` | No CLI next is derived from them; `orca status` already counts the server's `needsYou` (681c2111). Nothing to migrate. |
| `budgetHeadroomLines` (`raise the limit: … --limit <higher>`) | Funding domain, owned by the group-cap/funding redesign slice. |

## Found while migrating

`acceptanceTestChangesSchema.digest` refused the `""` that `groupAcceptance.ts` / `deliveredAcceptance.ts` write when the
test-change scan throws, so the group summary (brief, Board, show) was `recovery-blocked` exactly when the person had
to act. Schema now accepts `""` (one line). `budgetState.ceilingStop` has no in-repo reader any more (its accept command
is in `budgetState.next`); left in the protocol for `--json` readers.
