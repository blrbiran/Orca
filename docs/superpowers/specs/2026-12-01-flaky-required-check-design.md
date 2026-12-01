# A group can record that a check is known-flaky (#539, #508, #543)

Status: design, third revision. Two independent reviews against HEAD shaped it; both are cited where they changed it.
Scope: #539 (a flaky-baseline task judged dead), #508/#543 (acceptance cannot express "no new failures").
Baseline: Orca `main` after `fix(test): a pin-only package.json…`; Orca pins ccloop `cf4f9b4` (`package.json:40`; that pin is an ancestor of ccloop main `e514dcb`, so #519/#553 are in
it and #520 is Orca's own repin).

## What the first two drafts got wrong (kept so neither is re-proposed)

**Draft 1** put a per-command tolerance (`flakyChecks: [{command, observes:"count", tolerance}]`) in ccloop's contract.
Review 1 measured: Orca re-runs the same checks at five sites and requires exit 0 (`driverLanding.ts:554`,
`acceptAttemptDriver.ts:237`, `baseCheck.ts`, `groupAcceptance.ts:194`, `integrationCheck.ts:56`); Orca mirrors the
contract with a strict schema (`planFile.ts:241-245`, re-parsed at `executionSnapshot.ts:230`); ccloop's `verify.json`
readers are strict (`verifySavedResult.ts:150,175`); and `# tests N` does not carry the `472`/`473` values #539
measured, nor the same-count ordering flake its re-review records.

**Draft 2** replaced the tolerance with a group-level `knownFlaky` record and proposed recording it as a new value on
`AcceptanceIdentityComparison.reason`. Review 2 measured: `reason !== undefined` is what **six** existing readers treat
as "this comparison is a problem" (`groupAcceptance.ts:233` gates `passed-relative` on it, `:546` skips rows that have
one, `groupAcceptanceRecord.ts:184` and `verbs.ts:423` pick it as the failing command, `verbs.ts:353/412` print it,
`deliveredAcceptance.ts:129-136` count it unresolved); the ladder is a sixth decision site that reads no group body
(`ladderSkip.ts:71`); and #539's second attempt was ccloop's **in-run** retry, not Orca's.

## What the evidence supports

#539's own record: attempt 1 fails, `safeToRetry` is true (first attempt, `runLoop.ts:255`), ccloop retries **inside the
same run** (`runLoop.ts:2624`), the identical failure repeats, and the run ends `exhausted`. Orca sees the run only when
it is over. So **the declaration cannot stop the attempt that cost 1.5M tokens** — that is ccloop's in-run retry. What
Orca can control is everything after: the ladder re-dispatch, the acceptance verdict, the post-merge and integration
checks, and whether a person has to hand-land the task.

That is the honest scope, and it is still worth doing: today a declared-known flake strands the task with no exit.

### The record reuses `preexistingFailures` (review 2, point 5)

`preexistingFailures` is already "a person records a per-command answer on the group body, with an answer command, a
`brief` line and a review path" (`webProtocol.ts:940`, `preexistingFailure.ts:12`). #539 is that mechanism from the
other end — a check the person knows is flaky vs one they know was already red. So there is **one** record with a fourth
answer, not a second record:

```
preexistingFailureAnswers[command] = "allow-fix" | "relative" | "edit-requirement" | "known-flaky"
```

`known-flaky` additionally requires `--evidence <path>` and `--reason <text, required>`; the other three keep their
current shape, so every existing row, brief line and review path is untouched. `webProtocol.ts:940` gains the value;
the panel's answer enum learns it in the same change.

The row must still be **created** first: #539's check was red at tip and green at base, so it never entered
`preexistingFailures` (that record is for red-at-base). Two ways to open it, both already present:
- the base run coming back red (`baseCheck.ts`, `pre-existing-failure` source `base-check`), or
- `orca group preexisting-failure <g> --command <c> --answer known-flaky --evidence <p> --reason <t> --as-person`
  creating the row directly when the command is one of the group's confirmed `requiredChecks` or a suite command
  acceptance will run — **the same scope rule in both places** (review 2, point 4).

## The six decision sites, and what each does with `known-flaky`

| site | today | with `known-flaky` |
|---|---|---|
| task run settle (`executionDriver.ts:1351`) | `blockRun terminal:failed` | unchanged: ccloop ran it and said red; the block carries `knownFlaky` on the drive so the next line can see it |
| **ladder** (`ladderSkip.ts:71`, via `systemDebug.ts:364`) | `retry-task` for a `required-check-failed` whose stored rejection is not `could-not-run` | new `LadderSkip` value `known-flaky`: no automatic re-dispatch; the task waits for a person's `task retry` or `task accept-attempt` |
| group acceptance (`groupAcceptance.ts:233,481,546`) | a red tip command with no `reason` blocks `passed-relative`; `:546` short-circuits any row that already has one | the declaration is applied **before** the `non-comparable`/`base-green` branches assign a reason, as a separate `knownFlaky: {reason, evidence}` field that `reason` never sees (review 2, point 3) |
| post-merge (`driverLanding.ts:554`) | red ⇒ `postMergeCheck` failed | red declared command ⇒ `flaky-known`, continues |
| accept-attempt (`acceptAttemptDriver.ts:237`) | red ⇒ refuse | red declared command ⇒ `flaky-known`, accepts |
| integration (`integrationCheck.ts:56`) | red ⇒ blocked | red declared command ⇒ `flaky-known`, continues |

`baseCheck.ts` is **not** in this table: it runs the command at the base and feeds `preexistingFailures`; a declaration
does not change what the base says, only what a red tip means. (Review 2 asked for this to be stated; this is it.)

**Why a separate field, not `reason`** (review 2, point 3): every reader above keys on `reason !== undefined`. A new
`knownFlaky` field is invisible to all of them; each site that should honour it is changed explicitly, so nothing
inherits a meaning it was not written for.

## Recording the declaration after a failed acceptance

A recorded result for a tip short-circuits the next round (`groupAcceptance.ts:295,310`;
`groupAcceptanceCommands.ts:13`), so a declaration recorded after the tip failed does nothing until someone runs
`recheck-acceptance`. The design **clears the failed record for that tip when the declaration is recorded**, in the
same transaction — a declaration is a new fact and the old verdict was computed without it. This is one line and one
regression test; the alternative (telling a person to run a second command) is a trap.

Checked at HEAD: the short-circuit is `recorded.tip === tip && recorded.testChanges?.digest === testChanges.digest`
(`groupAcceptance.ts:310`), i.e. a row whose digest matches, and there is an earlier legacy-shaped one at `:295`. The
declaration write must clear the acceptance record, not merely set an answer, or the next round returns false unchanged.

## Flows this makes possible, and the one it does not

- A task blocked on a declared check is retried or accepted by a person without the ladder burning a third run.
- A group whose only red is declared reaches `passed-relative` instead of `failed`.
- **Not fixed**: the task's first attempt and ccloop's in-run second attempt are still spent. A future ccloop change
  (letting a declared check's `safeToRetry` be false, or the check pass) is a separate contract design; this one does
  not touch ccloop, the contract, or `verify.json`.

## Acceptance

1. `known-flaky` is person-only (`--as-person`), needs `--reason` and `--evidence`, and a command that is neither a
   confirmed required check nor a suite command acceptance will run is refused by name. (Shared scope rule, both the
   create path and the answer path.)
2. The ladder returns `known-flaky` for a declared command and sends no `retry-task`; the same candidate without the
   declaration still returns `retry-task` (the undeclared control).
3. Group acceptance: a declared red command is recorded under `knownFlaky`, not `reason`, and the group reaches
   `passed-relative`; an undeclared red command is still `new-failure` / `failed`; `failedCommandOf`, the `brief`
   problem row and `deliveredAcceptance`'s unresolved count are unchanged for a declared command (they never see it).
4. Post-merge, accept-attempt and integration record `flaky-known` for a declared red command and continue; the
   undeclared control still refuses at each.
5. Recording a declaration on a tip that already has a failed acceptance clears that record; the next round judges the
   tip again.
6. `group brief` shows the declared answer with its reason and evidence in the existing pre-existing-failure line.
7. A group with no `known-flaky` answer is byte-identical in every view, refusal and record (goldens).
8. Mutation per site (ladder, acceptance, post-merge, accept-attempt, integration, the clear-on-record): removing the
   `knownFlaky` read at each reds that site's criterion; making it unconditional reds the undeclared control.

## Rollout

Orca only. One new answer value (`webProtocol.ts:940` + panel schema), one new `LadderSkip` value, one extra field on the
acceptance comparison record, five read sites, and the clear-on-record write. No ccloop change, no repin, no contract or
`verify.json` shape change.
## Review round 3 — 2026-12-01, independent reviewer against `c71998fd`

Seven rules the field placement and clear-on-record still need. All were checked against HEAD by the reviewer and are
binding on the implementation:

1. **A declared red must not stop the full suite.** `runAcceptance` runs the adopted suite only when
   `failure === null || attemptsByCommand.has(suite)` (`groupAcceptance.ts:404`); a declared red union command still
   sets `failure` (`:400`) and the suite never runs. Rule: a declared red does not set `failure` for this gate, and a
   criterion pins that the suite still runs.
2. **Where `reason` is assigned.** Five places, not one: `:510`/`:540` (`baseline-unavailable`), `:528`
   (`non-comparable`), `:548` (`new-failure`). Rule: a comparison carrying `knownFlaky` is never given a `reason` and
   is never added to `missingBaselines` (`:491`) — #539's own case is green at base, so it has no base identities and
   would otherwise trigger a base run and then `new-failure`.
3. **The comparison schema is strict.** `acceptanceIdentityComparisonSchema` (`webProtocol.ts:1712-1722`) must learn
   the field in the same change, or every panel/CLI view of a declared group fails to parse.
4. **Two displays need a line of their own.** `verbs.ts:412` builds the `passed-relative` evidence from comparisons with
   `reason === undefined` and base identities, so a declared-only red prints the wrong sentence; it needs its own
   evidence line. `deliveredAcceptance.ts:129/133` falls back to `comparisons[0]` and counts any red exit as
   unresolved; that stays harmless only because `acceptanceResultOf` honours the declaration, and the spec says so.
5. **Reuse `failedRecord`** (`groupAcceptanceCommands.ts:29-37`) rather than writing a new clear: it clears only
   `result === "failed"`, leaves `waived` and `test-change-pending` (which holds a person's `accept-test-changes`
   disposition) alone, and covers a failed `deliveredAcceptance` tail the spec's tip-only wording would miss.
6. **A check in flight when the declaration is recorded.** Clearing the record lets a check that started earlier settle
   with a verdict computed without the declaration and write `failed` again. Either read the declaration at settle time,
   or stamp the check entry with the declaration set it started under and discard it on mismatch. Criterion required.
7. **"Continues" means the next command runs.** Post-merge (`runCheckSequence`, `driverLanding.ts:554`) and
   accept-attempt (`acceptAttemptDriver.ts:240`) stop on the first red. A declared red must be recorded and the sequence
   must go on to the following commands; the undeclared-control criterion puts the undeclared red **after** a declared
   one so that skipping it is caught. The integration path's runner is not `runCheckSequence` and must be confirmed
   before its criterion is written.

The field placement and the clear/reuse rule themselves stand; these are the conditions under which they hold.
