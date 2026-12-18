# Specification: the requirement review accepts the test changes it can explain (#721)

> 2026-12-19 · Orca · status: **proposed** · tester #721 · base revision: `main` at `aa3484e27`
>
> One sentence: when a group changed pre-existing tests and the mechanical scan saw nothing weakening, the requirement
> review round that already runs on that tip also says, per changed test file, whether the change follows from what a met
> criterion requires; Orca (code) accepts the test changes itself when every file does and the round passed, and asks the
> person exactly as today otherwise -- naming what stopped it.

## 0. Human decision this spec implements

2026-12-19, the owner (overriding the earlier ruling "approval stays person-only", 2026-11-26 spec §81 and 2026-11-29
spec §2.3): **the requirement review may accept test changes; a person is asked only when there is doubt.** Default on.

## 1. The problem, as the tester met it

#721: the requirement asked for a new default field `blockedBy: []` on a version-1 JSON document. The work updated the
expected objects of 11 existing `deepEqual` snapshot tests. Group acceptance stopped at `test-change-pending` with
`weakeningSignals: []`, and a person had to read 11 diffs and run

```
orca group accept-test-changes <g> --note '<why>' --tip <tip> --digest <digest> --as-person
```

although the requirement review had already compared the same diff with the same criteria and passed. The person was
asked a question the system had already answered, with no information beyond what the reviewer saw.

### 1.1 What the code does today (verified at `aa3484e27`)

- `src/control/acceptanceTestChanges.ts:37-126` `existingTestChanges` compares the group's frozen base with the checked
  tip: a modified pre-existing test file is always a `path`; `weakeningSignals` are mechanical (deleted file, fewer
  assertions, skip added, test declaration removed, package script / test config / workflow / check-script changed,
  unreadable package scripts). `digest` is sha256 of the sorted **path set**, not the content (`:125`); content is bound
  by the tip.
- `src/control/groupAcceptance.ts:261-266` `gateTestChanges`: any non-empty `paths` turns the record into
  `result: "test-change-pending"` with `testChanges.pendingResult` = the command outcome. Callers: the completed check
  (`:312`) and the single-landing shortcut (`:338`). The pass does not rescan an unchanged `(tip, digest)` (`:335`).
- `src/control/groupAcceptanceRecord.ts:13-29` `AcceptanceTestChanges` / `AcceptanceTestChangeDisposition {tip, digest,
  by, note, at}`; `:115` `test-change-pending` is not satisfied, so done, delivery (`integrationPass.ts:206`) and
  dependents (`groupEdges.ts:125`) wait.
- `src/control/groupAcceptanceCommands.ts:74-106` `applyAcceptTestChanges`: refuses unless pending, refuses a stale
  `(tip, digest)` (`:90`), requires a person (`settlingPersonFor`, `:93-94`, a `user:` principal), then writes
  `result = pendingResult` and `testChanges.disposition`, plus a `group-acceptance` activity row. The tip record is
  tried first, then the delivered record (`:84-88`).
- `src/control/requirementReview.ts:573-574`: a `test-change-pending` acceptance **opens** the review round (as a failed
  one does, #314). The driver runs the acceptance pass before the review pass (`executionDriver.ts:2334`, `:2386`), so a
  round claimed on a tip sees that tip's acceptance record. `:605` a round waits for acceptance to have recorded its tip.
- The round's contract is frozen at claim (`:628`, `orca-requirement-review-contract-v1`, a loose record read by
  `groupSingleCall.ts:87-91`); a re-ask re-claims it (`:1122`). The prompt (`composeReviewParts`, `:321-421`) shows the whole group diff cut at
  200 KB and a facts line `Acceptance on the reviewed tip <tip>: test-change-pending` (`:817`); **it never lists the
  pending test paths nor asks anything about them**.
- Verdicts: `requirementReviewResponseSchema` / `outputSchema` (`:97-125`), code-classified by `classifyReviewOutput`
  (`:143-168`, Rule 5). `completeInTransaction` (`:1210-1278`) records the round, re-asks once for a shape failure or an
  invalid/lint-refused answer (`:1222-1236`), relative passes (`:1240-1243`), `test-change-only` (`:1254`, `:1313-1317`:
  a not-met round whose only evidence is the changed test paths), fix rounds (`settleNotPassed`, `:1283-1300`).
- Views: `controlViews.ts:1031-1057` folds a `test-change-only` review into the test-change problem;
  `groupProblemAnswers.ts:73-76` offers only `accept-test-changes ... --as-person`; `verbs.ts:459-470, 537-550` print
  "a person approves these exact test paths and tip" and a disposition as `accepted by <by>`; the Web shows only the
  result word ("test change pending (person review required)", `web/src/locales/en.ts:1403`).
- Delivered acceptance: `deliveredAcceptance.ts:111` rescans group base -> delivered commit, and
  `classifyDeliveredAcceptance` (`:131-155`) marks it `test-change-pending` again whenever paths are non-empty --
  **even when the tip's identical bytes were already approved**. A person is asked twice for the same files whenever the
  delivered tree differs from the tip (D3 runs only then).
- The 2026-11-29 strength spec's `structuralSignals` / `strength` fields were **not** implemented (`grep` finds none);
  this spec uses `weakeningSignals` as it is.

### 1.2 Failing observations (each is red today and green after)

1. #721 reproduction (new driver test): base has a JSON writer and a `deepEqual` snapshot test; the requirement adds a
   default field; the task updates the expected object (assertion count unchanged). Today: acceptance stays
   `test-change-pending`, `weakeningSignals: []`, review `passed`, group never `done` without the person's command.
2. `tests/control/deliveredAcceptance.test.ts:149-163` shape, but with the tip's test changes already approved and the
   delivered tree holding the same test bytes: today the delivered record is `test-change-pending` again and the
   problem's first answer is a second person approval.

## 2. Design question: if this had existed from the start

The test-change gate exists because a static scan cannot tell a justified test change from a weakened one (2026-11-29
§2.1). Two judges were then available -- the person, and the requirement review -- and only the person was trusted. The
review already reads the whole diff against the person's own accepted criteria; it is exactly the "does this change
follow from the requirement" judgement, and it already runs on this tip for this reason (#314). Designed from the start,
the split would be:

- **Code** decides what can never be auto-accepted (any mechanical weakening signal, a scan error, a setting) and binds
  the decision to the exact tip and path set (Rule 5).
- **The model** classifies each changed test file, in the round that already reads it (no extra call).
- **Code** combines them with one rule, writes the same disposition a person writes, and says why when it does not.
- A disposition is bound to the **bytes it judged**, so it carries to any tree holding those same bytes (the delivered
  commit) without asking again -- for a person's approval as much as the review's.

What this eliminates rather than patches: the question to the person in the common case (#721), the second question on
the delivered commit, and the "person review required" text that was true only by policy.

## 3. Behaviour

### 3.1 The rule (one function, one place)

A new leaf module `src/control/testChangeApproval.ts` (type imports only, like `groupAcceptanceRecord.ts`) exports
`reviewTestChangeDecision(input) -> { accept: true } | { accept: false; blockers: string[] }`. Input: the acceptance
record's `testChanges` for `(tip, digest)`, the review round (result, criteria, per-path classification, `shown` set,
its contract's `(tip, digest)`), and the effective setting. It accepts **iff all hold**:

| # | Condition | Blocker when false |
|---|---|---|
| R1 | setting `integrationCheck.testChangeApproval` is `review` (default) | `setting-person` |
| R2 | the record is `test-change-pending` with non-empty `paths`, no scan `error`, and no `disposition` | `already-disposed` / `scan-error` |
| R3 | record `tip` and `digest` equal the round's contract `testChanges.tip` / `.digest` (the review saw these paths on this tip) | `stale-tip` / `stale-digest` / `not-reviewed` (contract has none) |
| R4 | `weakeningSignals` is empty | `weakening:<signal>` (each) |
| R5 | the round's result is `passed` (relative passes included, `:1240-1243`), with no `checkConflict` | `review-not-passed:<result>` |
| R6 | every path is classified exactly once, `follows-requirement` | `unclassified:<path>` / `unexplained:<path>` |
| R7 | every `follows-requirement` path cites ≥1 criterion id that is `met` in this round | `criterion-not-met:<path>#<id>` |
| R8 | every path's whole per-file diff was in the prompt the reviewer was sent (§3.4) | `not-shown:<path>` |
| R9 | no `revoked` entry on the record for this `(tip, digest)` (§3.6) | `revoked` |

Blockers are code strings, listed all (not first only), so the person's question names every reason.

Called from exactly two sites, so the outcome does not depend on which record was written first:

1. **Review completion** (`completeInTransaction`, after `next` is computed, same transaction): against the current
   tip acceptance record.
2. **Acceptance write** (`gateTestChanges`, both callers): when a pending record is written for `(tip, digest)` and the
   latest round on that tip already classified that digest (a recheck that re-scanned the same tree). Without this,
   a record re-written after the round would ask a person the review already answered.

When it accepts, the write is the person's write with a different actor (a shared helper extracted from
`applyAcceptTestChanges` so the two cannot drift): `result = pendingResult`, `testChanges.disposition = { tip, digest,
by: "orca-requirement-review", note, at, review: { roundNo, runId } }`, and one `group-acceptance` activity row. `note`
is generated: `requirement review round N: <path> follows <ids>: <because>; ...` (cut at 2,048 bytes, the payload limit).
`pendingResult` then takes effect exactly as after a person's accept -- including `failed` (the command failure still
needs its own recheck/waive; test-change approval never stands in for a waiver, as before).

When it does not accept, nothing in the acceptance result changes; the record gets `testChanges.review = { roundNo,
blockers }` (overwritten by a later round), which the views read.

### 3.2 Principal

`by: "orca-requirement-review"` -- Orca's own actor (code decided on a model's classification), distinct from
`user:<id>` (a person) and `agent:<client>` (an orchestrating socket agent; `commandClient.ts:50`). It is never a
command principal: no client can send it, and `accept-test-changes` stays person-only
(`groupAcceptanceCommands.ts:93-94` unchanged).

### 3.3 Prompt and verdict schema

**Contract.** At claim (`:628`) and re-ask (`:1122`), when the tip's acceptance record is `test-change-pending` for this
tip with non-empty paths, the contract gains `testChanges: { tip, digest, paths, weakeningSignals }`. Additive in
`orca-requirement-review-contract-v1` (the contract is a loose record; an old contract without it means "no paths
shown", R3 `not-reviewed`). No schema-id bump: nothing parses the contract strictly, and every reader treats absence
as "none".

**Prompt.** A new section, only when the contract has `testChanges`, placed after the diff:

> Pre-existing test files this group changed (Orca's scan; mechanical weakening signals: `<none | list>`):
> `- <path>` ...
> For each path answer in `testChanges` with `{path, verdict, criteria, because}`. `follows-requirement`: the change
> follows from what a criterion requires -- an expectation updated to the new required behaviour, an added assertion of
> it -- and loosens or removes no check of behaviour the requirement leaves unchanged; `criteria` names those criterion
> ids, `because` says what in the diff shows it. Otherwise `unexplained` and say why. Orca accepts these test changes
> without asking the person only when every path follows the requirement and every criterion is met; this answer never
> changes a criterion's verdict.

The section is also shown when signals exist (auto-acceptance is then impossible, R4) because the per-file reasons make
the person's decision faster; it costs output tokens only for the listed paths.

**Schema.** `requirementReviewResponseSchema` gains an optional `testChanges` array of `{path: string, verdict: enum
["follows-requirement","unexplained"], criteria: string[], because: string}`; `prepare` adds it to `required` for a call
whose contract has paths. `outputSchema` accepts the key as `unknown` and a separate parser validates it, so a malformed
`testChanges` part **never** turns the criteria answer `invalid`: it yields `unclassified:<path>` (fail closed to the
person), not a lost review. Code checks: each contract path exactly once (missing -> `unclassified`, extra path ->
ignored and recorded), `because` non-empty, cited ids known (R7).

**Re-ask.** In the existing one-re-ask bound (`:1229-1236`): when the round would pass, R1/R2/R4 hold, and the
classification is missing or malformed, the round is asked once more with reason `test-changes:<reason>`
(`REASK_TEXT` gains its wording). Not for `unexplained` (that is an answer).

**Stored round.** `ReviewRound.testChanges?: { paths: Array<{ path, verdict, criteria, because, shown: boolean }>;
extra?: string[] }` -- absent in every round recorded before, and in rounds with no contract paths (the
`fixableBy` / `relativePass` convention, `requirementReviewRecord.ts:19-46`). `because` cut at 500 bytes.
`webProtocol.ts:1828-1844` round schema gains the optional field; `:1638-1645` `acceptanceTestChangesSchema` gains
optional `disposition.review {roundNo, runId}`, `disposition.carriedFrom`, `review {roundNo, blockers}`, `revoked[]`.
All optional: every stored record parses unchanged.

### 3.4 "Shown whole" (R8)

The main diff is cut at 200 KB (`groupChanges`, `:974-1000`); a test file whose hunks fell past the cut was not judged. In `evaluate`
(already async, already reads the sent prompt, `:1196`), for each contract path Orca computes `git diff --no-color
--no-renames -c core.quotePath=false <base>..<tip> -- <path>` (the same flags as `groupChanges`) and records `shown =
sentPrompt.includes(fileDiff)`. `prepare` appends, after the main diff, a "whole diff of the changed test files" block
for each path whose per-file diff is not wholly inside the shown main diff, within the existing named-file bounds
(`NAMED_FILE_MAX_BYTES` 64 KiB each, `NAMED_FILES_MAX_BYTES` 128 KiB together, `:69-70`); a path that still does not fit
is `shown: false`. Cost: one `git diff -- <path>` per changed test path in `prepare` and in `evaluate`, only when the
contract has paths; no extra prompt bytes when the main diff was not cut.

### 3.5 Delivered acceptance parity

One rule for both principals: **a test-change disposition carries to a tree that holds the same bytes for every
changed path.** In `acceptDelivery` (`deliveredAcceptance.ts:109-121`), after the scan and when the tip record has a
`disposition` for `target.tip`: if every delivered scan path is in the tip record's `paths`, and `git ls-tree -r -z
<commit> -- <paths>` equals `git ls-tree -r -z <tip> -- <paths>` (two git calls; a path absent in both counts equal),
the check entry carries the disposition. `classifyDeliveredAcceptance` then keeps the outcome's result and writes
`testChanges.disposition = { ...tipDisposition, tip: commit, digest: deliveredDigest, note: "carried from the tip's
approval: <note>", carriedFrom: target.tip }` -- the same carry pattern as the waiver (Correction 1.6, `:136-144`).
Any extra path or differing blob: `test-change-pending` for a person as today, and `testChanges.review.blockers` names
`not-carried:<path>`. No review round runs on the delivered commit, so the review never decides there directly.

### 3.6 Override: revoke

New verb `revoke-test-changes` (`orca group revoke-test-changes <g> --note <why> --tip <tip> --digest <digest>`; Web
button beside the "accepted by" line; `POST /api/control/groups/:groupId/acceptance/test-changes/revoke`). Any principal
(like `recheck-acceptance`): revoking only adds a person's step, never removes one. It acts on the tip record (and on a
delivered record whose disposition was carried from it) when its `disposition` matches `(tip, digest)`; it moves the
disposition into `testChanges.revoked[]` with `{revokedBy, note, at}`, sets `result` back to `test-change-pending`, and
writes a `group-acceptance` activity row. Refusals: `group-acceptance-test-change-not-accepted`, `...-stale` (as accept),
and `group-acceptance-test-change-final` once the group is `done` (afterwards the delivered work is undone with git, as
for any delivered group -- out of scope). R9 then blocks the review from accepting the same `(tip, digest)` again; a new
tip is judged afresh. It works for a person's disposition too (one verb, one rule).

### 3.7 Opt-out setting

`checks.integrationCheck.testChangeApproval: "review" | "person"` in the existing layered settings
(`checks/settingsSchema.ts:15-19`; project > global > built-in `"review"`), set through the existing check-settings
command (`checks/commands.ts`, `kind: "integration-check"`) and `ChecksSettings.tsx`. Lockable as
`integrationCheck.testChangeApproval` (`LOCKABLE_PATHS`, `:12`): with a global lock, a project may only choose `person`
(stricter), as `modelReview.budgetTokens` may only go lower (`commands.ts:91-94`). Read when the decision runs (R1); a
change applies from the next decision. `person` restores the 2026-11-26 behaviour exactly (the prompt section still
runs; its reasons are shown to the person).

### 3.8 What the record, the ledger and the views say

- **Decision record.** The disposition plus the `group-acceptance` activity row are the record of authority, exactly as
  for a person. The activity body carries a decision-shaped entry built by one function: `question` ("may the changed
  pre-existing tests `<paths>` on `<tip>` be accepted?"), `chose` (accepted by requirement review round N), `because`
  (per-path reasons), `undo: { how: "orca group revoke-test-changes <g> --note '<why>' --tip <tip> --digest <digest>",
  cost: "the group waits for a person's test-change decision", blast_radius: "this group's acceptance record" }`, tier 1.
  It is **not** written to the run ledger in `.decisions/`: that ledger lands in a commit on `orca/<g>`, which would move
  the tip and void the very `(tip, digest)` the decision binds to. `undo.how` is an executable command, so it meets the
  decision-ledger spec's §1.1.1 test.
- The `requirement-review` activity row gains `testChanges: "accepted" | "left-to-person"`.
- **CLI** (`verbs.ts`): `test changes: accepted by requirement review round N on <tip> (paths digest ...)`, then one
  line per path `  <path>: follows <ids> -- <because>`, and the undo command; a carried one says `carried from the tip's
  approval`. A pending record whose last round did not accept prints `  review round N did not accept: <blockers>`
  before the person's answer. The pending header loses the policy claim "(a person approves ...)" in favour of the
  blockers line; with `testChangeApproval: person` it says `(testChangeApproval: person)`.
- **Problems** (`controlViews.ts:1047-1057`): code and `why` unchanged (`test-change-pending`, stable for scripts);
  `next` unchanged (accept command first, restore-and-recheck as today). The blockers are in the record, not the code.
- **Web**: the acceptance result word for `test-change-pending` becomes "test change pending" (no "person review
  required"); `ResultsConclusion.tsx` adds the "accepted by requirement review round N" line with the per-path reasons
  collapsed and the Revoke button; a pending record shows the blockers line.

## 4. Invariants

- I1 **No acceptance without a reviewed, unchanged tree**: an automatic disposition exists only for a `(tip, digest)`
  equal to the contract's of a round that passed on that tip, and the record's `tip` is that tip.
- I2 **Signals are absolute**: any `weakeningSignals` entry, a scan error or `testChangeApproval: person` means no
  automatic disposition, whatever the model says.
- I3 **Fail closed**: a missing, malformed or partial classification, an unshown file diff, an unknown or unmet cited
  criterion -> the person is asked, with the reason; the criteria verdicts are unaffected.
- I4 **Same effect as a person**: after an automatic disposition the record equals a person's for the same command
  except `by`, `note`, `review`; every reader (`acceptanceSatisfied`, integration, delivered acceptance, views) reads it
  the same way.
- I5 **Atomic and idempotent**: the round and its disposition are written in one transaction; a replayed settlement
  writes nothing (`completeGroupSingleCallInTransaction` returns null, `:1215`); a record already disposed, revoked or
  re-scanned is left alone.
- I6 **Order independence**: the outcome for `(tip, digest)` is the same whether the round completed before or after
  the pending record was (re)written (both call sites, one function).
- I7 **Bytes-bound carry**: a disposition carries to another commit only when every changed path's blob is identical.
- I8 **One rule, one place**: `reviewTestChangeDecision` and the shared disposition writer are the only code that
  decides and writes; the person's verb calls the same writer.

## 5. Test plan

New or rewritten criteria (rewriting existing criteria is authorised). Each names the mutation that must turn it red.

1. **#721 end to end** (new, `tests/control/acceptanceTestChangesE2E.test.ts`): snapshot update, signals empty, review
   answer classifies `follows-requirement` citing a met criterion -> acceptance `passed`, `disposition.by ===
   "orca-requirement-review"`, `review.roundNo === 1`, group `done`, no `accept-test-changes` sent. Mutation: remove the
   completion call site -> stays `test-change-pending`.
2. **Signal blocks** (unit, `testChangeApproval.test.ts`): `fewer-assertions` present -> no accept, blockers contain
   `weakening:fewer-assertions:...`. Mutation: drop R4.
3. **One unexplained path blocks and is named**. Mutation: `some` instead of `every` in R6.
4. **Old-shape answer re-asked once, then person**: two calls for the round, then `unclassified:<path>`. Mutation: drop
   the re-ask -> one call. Rewrite `acceptanceTestChangesE2E.test.ts:57` to assert this explicitly (its stub answers
   without `testChanges`; it stays pending until the person, now with the blocker line).
5. **Review not passed**: a not-met round with every path `follows-requirement` -> no accept, fix opened as today.
   Mutation: drop R5.
6. **Stale tip / stale digest / already disposed** (unit on `completeInTransaction` with a crafted record): nothing
   written to the acceptance; activity says `left-to-person` with the blocker. Mutations: drop each R2/R3 check.
7. **Unknown or unmet cited criterion** -> `criterion-not-met`. Mutation: drop R7.
8. **Not shown whole**: a test file whose diff exceeds the 64 KiB block and lies past the main cut -> `not-shown`.
   Mutation: treat every path as shown.
9. **Setting and lock**: project `person` -> no accept; global lock with global `person` refuses a project `review`.
   Mutation: ignore the setting / the lock.
10. **Replay**: settling the same run twice writes one disposition and one activity row. Mutation: bypass the receipt.
11. **Order independence**: a passed round with an acceptable classification exists, then the record for the same
    `(tip, digest)` is re-written pending (recheck path) -> accepted at write. Mutation: drop the `gateTestChanges`
    call site.
12. **Revoke**: flips back to pending, keeps the revoked disposition, a later round on the same `(tip, digest)` does not
    re-accept (R9), refused after `done`, refused stale. Mutations: drop R9; drop the done refusal.
13. **Delivered carry** (`deliveredAcceptance.test.ts`, beside `:149`): the tip approved (by a person, and by the
    review), the delivered commit holds identical test blobs -> delivered `passed` with `carriedFrom`; one changed blob
    -> `test-change-pending` with `not-carried:<path>`. Mutation: skip the blob comparison.
14. **Views**: `group show` prints the "accepted by requirement review round N" and per-path lines; a blocked pending
    record prints the blockers line; `groupSummarySchema` parses a record with no new fields and one with all of them.
    Mutation: drop the view line.
15. **Person path unchanged**: `groupAcceptanceCommands.test.ts:50-111` stay green unchanged, including "an agent cannot
    disposition test changes" (`:64`). Mutation: relax `settlingPersonFor`.
16. **Old rounds parse**: a stored round without `testChanges` and a disposition without `review` parse and render.

Gate: `TMPDIR=/tmp npm test -- --base main` (Rule 18), with the selected and deferred files reported by name.

## 6. Touched modules

`src/control/testChangeApproval.ts` (new leaf: rule + decision entry), `requirementReview.ts` (contract, prompt section,
schema, evaluate `shown`, re-ask reason, completion call), `requirementReviewRecord.ts` (round field),
`groupAcceptance.ts` (`gateTestChanges` call site), `groupAcceptanceRecord.ts` (types), `groupAcceptanceCommands.ts`
(shared writer, revoke verb), `deliveredAcceptance.ts` (carry), `checks/settingsSchema.ts`, `checks/settings.ts`,
`checks/commands.ts` (setting + lock), `webProtocol.ts`, `webService.ts`, `panel/operations.ts`,
`panel/routeBehaviour.ts`, `shared/controlCommandPaths.ts`, `commands/domains/work.ts` (revoke verb),
`commands/domains/verbs.ts`, `panel/controlViews.ts`, `web/src/ResultsConclusion.tsx`, `web/src/ChecksSettings.tsx`,
`web/src/controlApi.ts`, `web/src/locales/{en,zh}.ts`, tests above.

## 7. Out of scope (with reasons)

- **Package scripts, test config, workflows, check scripts**: always carry a signal, so always the person. Judging them
  is a different risk class (they decide which tests run at all).
- **Groups without a requirement review** (imported plans, flows, debug groups; `reviewRequired`,
  `requirementReviewRecord.ts:112-116`) and folder / multi-directory groups (no acceptance): unchanged, person path.
- **Delivered-scan false positives**: the delivered scan is group base -> delivered commit, so test files the *target*
  changed since the base are listed as this group's test changes. Pre-existing; I7 then asks the person for them
  (`not-carried`). Worth its own issue.
- **Review judging delivery criteria before delivery** while acceptance is pending (the delivery wait at `:609` only
  applies to a satisfied acceptance): pre-existing, unchanged.
- **A content digest**: the path-set digest plus the tip binding is kept (2026-11-29 §6); §3.5 adds blob equality only
  where a disposition crosses commits.
- The 2026-11-29 `strength` fields: independent; whichever lands second rebases.

## 8. Risks and honest limits

- The reviewer and the worker may be the same model family; a test edit with a persuasive comment could mislead it.
  Bounds: signals are absolute (I2), the classification must cite a met criterion of the person's accepted text (R7),
  the per-file diff must have been shown (R8), every acceptance is named in the record with its reasons and is revocable
  before `done`, and `testChangeApproval: person` restores the old gate per project or globally.
- The decision runs once per round; a revoked `(tip, digest)` is never re-accepted, so a person's revocation cannot be
  overridden by a later round on the same tree.
- Cost: no extra model call; extra output tokens proportional to the number of changed test files; one `git diff` per
  test path in prepare and evaluate, two `ls-tree` per delivered acceptance that carries a disposition.

---

## Revision 2 (2026-12-19, after the independent review; coordinator rulings B1-B2, S1-S7, N1-N5)

The text above is kept verbatim as history. Where it disagrees with this section, this section decides.

**R2.1 (B1) Output cap.** The prompt classifies at most `MAX_REVIEW_TEST_PATHS = 40` paths. Above that the test-change
section is omitted and the round records the blocker `too-many-test-files:<n>` (the person decides). `because` has
`maxLength: 300` in the JSON schema and is cut to 300 bytes when stored. `testChanges` stays **optional** in the JSON
schema for every call: an absent or malformed classification is `unclassified:<path>`, which triggers the one existing
re-ask (only when the round would otherwise pass, the listed paths are at most 40 and there is no weakening signal),
then the person. §3.3's "adds it to `required`" is withdrawn.

**R2.2 (B2) Not text.** Code decides, at `evaluate`, from `git diff --raw -z` and `git cat-file --batch` over the raw
blob ids: a path that is binary on either side (git's numstat `-`, or a NUL byte in either blob, as `namedFiles` does at
`requirementReview.ts:1033`), a mode-only change (same blob, different mode) or a typechange (`T`) gets the blocker
`not-text:<path>`. Such a path's diff is never shown and it is never auto-accepted.

**R2.3 (S1) No revoke verb.** `revoke-test-changes` (verb, route, Web button) and rule R9 are dropped. Undo is the
decision record's `undo.how`: *revert the delivered commit -- `git revert --no-edit <the commit this group delivered, as
`orca group show <g>` names it>`; for a group that keeps its work on `orca/<g>`, commit the test paths restored from the
group's base on `orca/<g>`, and Orca checks the new tip again.* §3.6 is withdrawn; I8's "the person's verb calls the same
writer" stays.

**R2.4 (S2) No setting.** `integrationCheck.testChangeApproval` and its lock are dropped; R1 is gone. The review accepts
by default and always; §3.7 is withdrawn. The CLI pending header no longer claims "a person approves"; it says the paths
wait for an approval or a restore.

**R2.5 (S3) Which round counts, and where site 2 runs.** `ReviewRound.testChanges` stores its own `{tip, digest}` (from
the contract the round was claimed with), the classification answers and the code's per-path blockers
(`not-shown`, `not-text`, `too-many-test-files`). The counting round for a record is the review's last round with
`round.tip === record.tip`, and only while the review's state is `passed` (no round in flight, no fix pending). Site 2
runs inside the same `deps.write` as `saveAcceptance` at both callers (`groupAcceptance.ts:313-316` and `:338-340`), not
inside the pure `gateTestChanges`.

**R2.6 (S4) Prompt.** The sentence about what Orca does with the answer ("Orca accepts these test changes without
asking...") is dropped, so the reviewer is not told the consequence; "this answer never changes a criterion's verdict"
stays.

**R2.7 (S5) Budget.** The whole per-file diffs of changed test files have their own budget, the same sizes as the named
files (64 KiB each, 128 KiB together), emitted after the named-files section. Worst-case prompt size: the 200 KB main
diff + 128 KiB named files + 128 KiB test diffs + the fixed text, criteria, plan and facts -- about 470 KB, plus the
changed-files list, which is unbounded as before.

**R2.8 (S6) One carry rule for both principals.** When an acceptance record is (re)written for an identical
`(tip, digest)`, the existing disposition (a person's or the review's) is carried to it. `recheck-acceptance` keeps the
removed record's disposition aside on the group body (`keptTestChangeDisposition: { field, disposition }`); the next
record written for that field consumes it when `(tip, digest)` match and drops it otherwise. The carried disposition is
written unchanged (same `by`, `note`, `review`). A person's acceptance that survives a recheck is a criterion.

**R2.9 (S7) Delivered carry.** Kept, with two corrections: at settle time the tip record must still hold the
disposition for `(target.tip, digest)` it held at scan time, else no carry; the blob comparison is one `git diff --raw -z
<tip> <commit> -- :(literal)<path>...` (empty output = identical bytes and modes). The `not-carried` blocker is dropped
(R2.10): the delivered pending record reads as today.

**R2.10 (N1-N5).**
- N1: every pathspec built from a stored path is `:(literal)<path>`.
- N2: R7 is one predicate: a `follows-requirement` path cites at least one criterion, and every cited id is `met` in
  the counting round.
- N3: the acceptance record's field is `testChanges.reviewBlockers: { roundNo, blockers }` (was `testChanges.review`),
  written only when a counting round exists.
- N4: new fields in strict web schemas are only: `acceptanceTestChangesSchema` -- `disposition.review {roundNo, runId}`,
  `disposition.carriedFrom`, `reviewBlockers {roundNo, blockers}`; the review round schema -- `testChanges {tip, digest,
  answers[{path, verdict, criteria, because}], blockers}`. `keptTestChangeDisposition` lives on the body only and is never
  projected. **Rollback impact:** a build older than this change reads a group summary through strict schemas, so a body
  that carries any of these fields makes that older build refuse the group's summary (Board, `group show`). Rolling back
  after records were written needs the fields stripped, or a roll forward.
- N5: the shared writer (`writeTestChangeDisposition`) does its own read-modify-write of the group body inside the
  caller's transaction; callers do not pass a body in.

**R2.11 Criteria changes.** §5 criteria 9 (setting) and 12 (revoke) are withdrawn. Added: (a) more than 40 changed test
files -> no section in the prompt, `too-many-test-files:<n>`; mutation: raise the cap check -> the section appears.
(b) a binary test fixture changed -> `not-text:<path>`; mutation: treat binary as shown -> accepted. (c) a person's
disposition survives `recheck-acceptance` of a failed record on the same tree; mutation: drop the kept disposition ->
pending again. (d) a delivered carry is refused when the tip record lost its disposition between scan and settle.
