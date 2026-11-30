# Specification: editing one acceptance criterion after a requirement is accepted

> 2026-11-29 · Orca · status: **proposed** · tester #542 (its third part)
>
> The #557/#542 work already records a draft's own reported AC conflicts (`acceptedConflicts`) and shows them through the
> frozen document, `group brief` and the review prompt. What it did not add is the exit a person needs when the AC
> itself is wrong: **edit one criterion on an accepted requirement**, with the old text kept.

## 1. The situation this serves

The tester answered a clarification in free text. The answer is recorded in `## Rounds`; the AC in
`## Acceptance criteria` still carries the model's recommended answer (issue #542's first half). Ten tasks complete, the
acceptance passes, and the review marks that AC `not-met` — at which point the only documented move is "open a new
requirement" and pay again.

The #557 work makes the conflict *visible*. It does not make the requirement *fixable*. This spec is the "fixable".

## 2. Goals

1. A person can replace the text of **one** numbered AC on an accepted requirement.
2. The version it replaces is kept, and every surface shows both (what it now says, what it said, who changed it).
3. A group already running against the old AC is not silently re-judged: the edit is a new fact the review sees, not a
   retroactive rewrite.
4. The exported document is a true record: it never claims the AC always said this.

## 3. Non-goals

- Editing several ACs at once, or the requirement's goal, or its delivery graph. Those are re-open / revise, and they are
  a different risk.
- Editing a **task contract** already confirmed. Out of scope; the groups' contracts are frozen.
- Auto-applying an answer's text to an AC. That is the first half of #542 and is a separate, model-assisted change.

## 4. The design

### 4.1 The stored shape

The requirement's frozen document is versioned rather than overwritten — the same shape `ccmem` adopted for its synthesis
merges (#569) and for the same reason: overwriting is unrecoverable:

```
requirement blocks gain, once a criterion is edited:
  criterionEdits: [{
    ac: "AC1",
    from: "<text as it stood>",
    to:   "<new text>",
    draftNo, acceptedDraftNo, by, at,
    reason?: string            // optional; printed when present
  }]
```

- The **live** document renders the newest `to`.
- Every read that shows the document can ask for `--history` (CLI) / a "history" section (Web) and see each `from`/`to`
  pair with who and when.
- `requirement show --json` carries both arrays: `acceptanceCriteria` (current) and `criterionEdits`.

### 4.2 The command

```
orca requirement edit-criterion <group> --ac AC1 --text "..." [--reason "..."]   (person token)
```

- Requires the requirement to be **accepted** (`acceptedDraftNo !== null`). Before acceptance the person edits the draft
  instead; after, this is the only way.
- Requires `--ac` to name an existing criterion. It does not accept a new id — adding a criterion is a different act.
- Writes the edit, records an activity row (`requirement-criterion-edited`), and **does not touch any group, task or
  contract**.
- Refuses when the group is archived (nothing left to review against) and when a review round is mid-flight (the review
  must judge the version it read; the next round picks up the edit).

### 4.3 What the review and the surfaces do with it

- **The review prompt** gets the current text *and* the edit history, the same way it already gets `acceptedConflicts`.
  It is told explicitly: *this criterion was changed after acceptance; judge the work against the text above, and say so
  if the work matches the earlier version instead.*
- **`group brief`** prints a line per edited criterion: `AC1 edited (draft 2, by …, at …): "<old>" → "<new>"`.
- **`group show`** and the Web group card show the current text with an "edited" badge linking to the history.
- A group whose review **already passed** is not un-passed by an edit. Instead the edit is recorded and the next review
  round (which a re-run opens) sees it. Re-judging an old verdict silently is worse than leaving it stale with a visible
  badge.

### 4.4 Why versioned, not overwritten

The tester's complaint is that two records disagreed (`## Rounds` vs `## Acceptance criteria`) and nothing said which was
authoritative. Overwriting would reproduce that defect with the roles swapped. Keeping `from` means the document can
never claim a criterion always read this way, and the review prompt can tell the model that the target moved.

## 5. Where it lands

`src/control/requirement*` (the block shape and the edit command), `src/control/webProtocol.ts` (the new array, one error
code, one activity kind), `src/commands/domains/verbs.ts` / `reads.ts` (the command, the brief line, `--history`), the
requirement document renderer, `web/src/` (badge + history), and the review prompt builder in
`src/control/requirementReview.ts`.

## 6. Criteria

1. **The edit lands and the old text survives.** After `edit-criterion`, `requirement show --json` has the new text in
   `acceptanceCriteria` and a `criterionEdits` entry whose `from` is the old text. Mutation: overwrite in place → the
   `from` assertion fails.
2. **Unknown AC ids are refused by name.** `--ac AC9` on a two-criterion requirement is an error naming the ids that
   exist; nothing is written.
3. **State guards.** Refused before acceptance (the draft edit is the way), refused on an archived group, refused while
   a review round is in flight — each with its own code, and no state change on refusal.
4. **The brief names it.** `group brief` contains the `AC1 edited` line with both texts and the person.
5. **The review prompt carries both.** The prompt contains the current text and the "changed after acceptance"
   instruction; mutation: drop the history → the assertion fails.
6. **A passed review is not silently re-judged.** A group whose review passed keeps `passed` after an edit, and the
   record shows the edit pending for the next round.
7. **The export is honest.** The rendered document shows the current text; `--history` shows both; a byte comparison
   confirms nothing else in the document changed.

## 7. Honest boundaries

- This makes an AC **correctable**; it does not make the work **re-judged**. A person who edits AC1 after a review said
  `not-met` still has to run a review round (or re-run the requirement) to get a verdict against the new text. Automatic
  re-review would let an edit become a way to keep flipping the target until a round passes.
- Editing does not fix the root cause in #542's first half (a free-text answer not reaching the AC). This spec gives the
  person a way out; the automatic path stays a separate design and may be the better default once it exists.
- What the review does with the history is a **model judgement**, like `acceptedConflicts` already is. No criterion here
  can promise the model will weigh the earlier version correctly; criterion 6 pins the mechanism (the text is in the
  prompt), not the model's answer.

## 8. Review round 1 (2026-11-29): findings and decisions

An independent reviewer checked every claim above against `37a4e210`. Six findings changed the design; they are recorded
here because the implementer must not follow the earlier text.

**(a) The export chain was missing — this is the biggest one.** After acceptance the requirement view shows a **stored
canonical record**, not a re-render (`controlViews.ts:2108-2110`), whose sha256 is frozen on the block
(`requirementCommands.ts:521-527`), verified at export (`requirementExport.ts:257`), and committed as a blob whose hash
is verified (`documentCommitPath`). The export is **one-shot**: it returns "nothing" unless `state === "pending"`, and an
existing branch with different bytes is `requirement-export-conflict`, never moved.
**Decision:** the exported file stays the accept-time snapshot. `criterionEdits` lives in Orca's own records and is
surfaced through `requirement show --history` / the Web history, not by rewriting the exported document. §2 goal 4 becomes
"the export keeps saying what was accepted; the edit history is a separate, Orca-side record" — and criterion 7 is
rewritten accordingly (below).

**(b) The round record, not the block, is what readers read.** `requirementDocument.ts:58` renders
`latest?.acceptanceCriteria` from the newest **round's** `result`; `reviewInputsOf` (`requirementReview.ts:286`) does the
same; `RequirementsPanel.tsx:915` reads rounds straight from the view; `requirementResplit.ts:78` copies rounds verbatim
into a new group.
**Decision:** the edit is an **overlay**, and every one of those four readers must apply it — listed in §5. Storing
`criterionEdits` only on the block and rendering from it would leave the review and the panel on the old text.

**(c) A passed review has no next round.** `roundDue` (`requirementReview.ts:363-370`) returns false for `passed`, and
`review-rerun` refuses anything but `not-passed` (`requirement-review-not-open:passed`). §4.3's "the next round sees it"
was contradicted by the code.
**Decision:** the badge is terminal. An edit after a passed review is recorded and **visible**, and the group stays
passed. Re-opening a passed review would be the flip-the-target-until-green hazard §7 warns about. Criterion 6 is
rewritten to assert the record and the badge, not a round that cannot exist.

**(d) Guards were incomplete.** Add: stopped-group (`notStopped`, the guard every sibling verb applies), `fixing` state
(an open fix task's contract quotes the AC text at open time, `fixTaskContract`/`textOf`), and define mid-flight as
`review.state === "reviewing"` **or an active run** — a review claimed but not yet prepared builds its prompt at prepare
time from live records.

**(e) AC text is load-bearing for a code decision.** `relativePasses` / `namesCommand` (`requirementReview.ts:737-751`,
`:761-771`) converts a not-met criterion to a relative pass when its **text names the full-suite command**. So §7's "what
the review does with the text is a model judgement" is false for that path: editing an AC can change a mechanical
classification. The implementer must decide whether an edited criterion is still eligible for `relativePasses`, and say so
in the record.

**(f) Person token and registration.** `requirement revise` is **not** person-only (`panel/humanOnly.ts:62` classifies it
`"any"`) — this command is stricter on purpose and must be declared in `VERB_ACCESS` (`humanOnly.ts:10`; a new verb does
not compile until classified). The activity kind needs **two** registrations (`activity.ts:48` `ACTIVITY_KINDS` **and**
`webProtocol.ts` `activityKindSchema`), the error code needs **two** (`errors.ts` `durableCommandErrorStatuses` **and**
`v1WebErrorCodes`), and the new field must be added to three `.strict()` schemas
(`requirementBlockSchema`, `requirementViewSchema.requirement`, `requirementSummarySchema`) plus the hand-maintained
`web/src/controlTypes.ts` (`:77`, `:384`) — or old panels `recovery-blocked` on the record.

**Rewritten criterion 6 and 7:**

6. **A passed review is not silently re-judged, and the edit is visible.** A group whose review passed keeps `passed`
   after an edit; its record carries the edit and every surface shows the badge. Mutation on the badge assertion: drop
   the overlay from the `group show`/panel reader → no badge.
7. **The export is honest about what it is.** The exported document still equals the accept-time bytes (byte comparison
   against the canonical record), and `requirement show --json` carries both `criterionEdits` and the current text.
   Mutation: rewrite the canonical record → the export hash check fails.

## 9. Correction (2026-11-30, #542): edited criteria and the verdict that reviewed them

> Orca review run `agent-a33d088bc08485bfc` · source checked at `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · design only.
> This correction resolves §8(e) and replaces conflicting instructions in §§4–8, including the remaining export,
> passed-review, and resplit instructions. The text above remains the record of the earlier design.

### 9.1 One accepted baseline, one live overlay

Acceptance freezes the document bytes, their `sha256`, and the canonical record named by `recordHash`.
`exportRequirementDocument` reads that record, checks the text hash, and verifies the document in the export commit.
An edit appends only to Orca's edit history and records its activity. The accepted draft, clarification rounds,
canonical record, document hashes, archived plan and contracts, and exported Git objects and refs retain their original
contents. If export is pending, the existing wake exports the accept-time bytes. If it finished, the edit leaves its
state, path, commit and parent intact and queues no export. Export settlement must preserve an overlay committed while Git
was running, as `requirementExport.ts` currently re-reads the group before saving the export result.

The live AC list comes from the accepted source on the active clarification chain, overlaid with `criterionEdits` in
append order. Each edit names the source clarification `roundNo` (the `roundNo` in §4.1, not a review round),
`acceptedDraftNo`, and the AC id. Omit the unqualified `draftNo` from the earlier sketch. Assign each successful append a
monotonic group-local `criteriaRevision` starting at 1. Revision 0 identifies the accepted text. Reject empty text, an
unknown id, or a no-op. A later edit records the previous live text as `from`. Restoring the original wording still
creates a new revision. Reconstructing any version uses the accepted source and its edit prefix. A missing or mismatched
source, an invalid chain, or a bad `from` fails closed.

Keep `RequirementViewV1.document` labeled as the accept-time document after acceptance. Expose the current AC list and
history separately in requirement show/JSON, the Requirements panel, and the group summary/detail used by `group brief`,
`group show` and Web. Keep rounds as historical inputs. The review prompt receives the current AC text and relevant
history, including the earlier version where it differs. `acceptedConflicts` still describes what the accepted draft
reported at acceptance. The model judges the current AC against the evidence, and can explain that the work instead
matches the old wording.

### 9.2 Mechanical passage and review actions

`requirementReview.ts` currently uses `relativePasses` and `namesCommand` at settlement. A `not-met` row can become a
relative pass if the text names the recorded suite and the acceptance evidence meets #377's conditions. AC text can name
that command even when the edited requirement is stricter or concerns something else. Exclude any AC edited at or before
the claimed revision from `relativePasses`, even if the command is still mentioned or the text was restored. Keep the
reviewer's raw verdict and the suite/base evidence visible. Leave all #377 predicates and outcomes in place for untouched
ACs, including in the same round. If a round has both an edited `not-met` and a qualifying untouched `not-met`, the
former keeps the round from mechanically passing. A fresh review may judge an edited criterion `met` on its evidence.

Keep the existing state and completion gate after an edit. A `passed` review remains `passed`, with a label such as
“Passed for AC revision 0 · current revision 1 has not been reviewed.” Show the reviewed version and its text when
rendering the verdict or its relative pass. Apply the same version distinction to `not-passed`, `noted`, and an operator's
`accepted` disposition. `roundDue` and `review-rerun` still exclude `passed`; there is no pending next round on that path.
Existing rerun eligibility and budget, delivery and acceptance gates still apply. The edit alone requests no run, changes
no verdict or waiver, and does not reset the automatic fix budget or the review round counter. Show the latest attempt,
the latest round with verdicts (its revision and text), and any operator disposition (the round it answers) separately
when they differ. An edit followed by an unsuccessful attempt with no verdicts still leaves the new text unreviewed,
even if someone accepts the review after that attempt. For a legacy disposition, name a historical round only if the
record proves which round it answered.

`applyReviewFix` currently takes the last round and `openFixTask` reads live AC text. That can combine old findings with
new text and reserve money for the wrong fix. For an edited requirement, require a last round with findings at the current
revision before opening a manual fix. Refuse stale findings before deriving a contract, allocating a task id, or reserving
budget. Compare the whole round's revision because the current manual command can include all its `not-met` findings,
including relative passes, and its goal does not select an AC. On a `not-passed` group, point to the existing explicit
`review-rerun` action and withhold fix suggestions in CLI, Web and all projected `problem.next` variants when the
server would refuse for stale or absent findings. An existing `review-accept` may still waive the review with a
note and the existing authority rules. Record and label that disposition against the round it answers. It supplies no
verdict on the new AC. An automatic fix may use only the findings and text of the round being settled at that same
revision, subject to the existing work/plan/person and fix limits. An already open fix keeps its frozen contract, so an
edit in `fixing` is refused even if the fix task has no active run yet.

### 9.3 Edit, claim, prepare, and settle

- **Edit.** Use the durable command transaction (`applyWebCommand`). Read acceptance, the active source, the current
  edit prefix, and guards inside the write. Honor the archived/closed gate and `notStopped` (including an open stop
  intent). Refuse `reviewing`, `fixing`, or any active group run. Commit the appended edit, history actor, activity,
  command result, and projection together. Expected command revision fences competing human commands and replay appends
  once. It cannot substitute for the review/active-run guard against a background claim.
- **Claim.** `reviewRequirements` performs async tip and delivery reads before its write. In that write, re-read the
  group and relevant claim eligibility. Skip/recompute if the observed eligibility or tip facts are no longer valid.
  Choose the AC revision inside this transaction. Commit the claim, reserved grant, and `reviewing` state together,
  pinning the AC basis on the run identity and its frozen canonical contract. If an edit commits first and the review is
  still due, the claim sees the new revision. If the claim commits first, the edit is refused even before prompt
  preparation. Guard the no-call failure and unfunded paths too, since they can advance the cursor without a run.
- **Prepare and evaluate.** Resolve the claimed version from its accepted source and edit prefix. Use that version for
  the prompt, expected result ids, and the edited-id exclusion. Verify run and contract identity before dispatch. A
  shape-failure retry (`askReviewAgain`) keeps the same AC revision, tip(s), round number and work item, with a new run
  id and attempt. Since the work-item contract pointer advances on retry, bind by the run's canonical contract identity
  or prove the pointer belongs to that run before using it.
- **Settle.** Check cursor ownership and agreement among the run, its frozen contract and the guarded live AC revision
  in the same transaction that records terminal accounting, appends the round, and decides any fix. An AC basis mismatch
  found during evaluation must reach settlement as a typed failure because
  `stepCSingleCall` evaluates before its settlement `try`. Book known usage from the independently verified attempt and
  claim envelope. Close the owning round as failed with a diagnostic and zero verdicts, relative passes or fixes. If the
  run no longer owns the cursor, reconcile its accounting without changing the newer round. A receipt replay changes
  neither the cursor nor the ledger. Unknown usage or an unprovable claim requires an explicit review-specific recovery
  disposition. Keep unresolved accounting visible and block further edits or claims until it is reconciled. The current
  single-call settlement routes cannot be assumed to handle review runs on accepted requirements.
- **Stop or abandon.** Close the owning round with its claimed revision and zero verdicts when a review run is terminally
  stopped, including after preparation and provider start. Do this once, in the interruption transaction that inactivates
  the run and handles its grant. A later disposition of unknown usage must never append that round or release the grant a
  second time. `terminaliseRun` currently only returns the group-call grant, and `closeUnpreparedReview` does not handle
  prepared or executed calls. The edit guard holds while the owning round is still `reviewing`, including an inactive
  pre-prepare run awaiting closure.

The review cursor is the next settled review round (`rounds.length + 1` in current code), distinct from the criteria
revision and the clarification round number. An edit never advances or reuses it. Only one settlement may append for a
round. Same-round retries advance the attempt only. No-call and pre-prepare outcomes close their own cursor, without
claiming that evidence was judged. Any existing `pending` rerun still runs under its existing gates, using the revision
pinned when it claims and carrying its existing note.

### 9.4 Access, resplit, and mixed versions

- **Authority.** Register `requirement-edit-criterion` as `human-only`. Require a Web owner or an attended CLI/socket
  request with an owner's person token (`--as-person`). A member, a tokenless agent, and a run Orca dispatched are refused.
  Enforce the same check on direct service entry, with no caller-supplied `actorId` fallback for the edit's `by`. Record
  the authenticated person and the normal channel attribution. Register both command unions, result, error/status and
  activity schemas and their CLI/Panel entry points.
- **Resplit.** Refuse `requirement-resplit` by name if the accepted group's edit history is nonempty. `requirementResplit.ts`
  copies clarification rounds verbatim and spreads most of the old block into a new unaccepted requirement. Neither
  dropping the overlay nor copying a history tied to the old accepted draft supplies valid input to the new split.
  Refuse inside the transaction before archiving the old group, inserting the new one, or queuing the split. The unedited,
  accepted-but-unconfirmed path keeps its current behavior. Inheriting the corrected text safely needs a separate design.
- **Compatibility.** Update `requirementRecords.ts`'s strict block, `webProtocol.ts`'s strict requirement summary/view and
  group review round, the `controlViews.ts` strict review run identity and projections, the review contract reader, and
  the hand-maintained Web types in the same rollout. New readers accept previously stored blocks and rounds without the
  additions. Missing historical revision denotes the pre-edit baseline (revision 0) only where provenance permits it.
  A legacy in-flight call can finish as revision 0 on an unedited group. An edited group's new claim or settlement
  cannot substitute revision 0 for missing metadata. Preserve old records and reject malformed present fields. Before
  enabling writes, fence old strict panel binaries and old writers against the upgraded store, including downgrade
  (a store schema version is one available fence). Fence unsupported clients separately from store openers. An old
  browser bundle may already be loaded, and its renderer can ignore an added field and show bare `passed`. Cover fresh
  requests and live subscriptions. Each client must either receive a representation it can render with the correct
  verdict basis or receive an explicit upgrade refusal before it receives the edited view. An old strict validator
  rejects optional keys that it does not know.

### 9.5 Acceptance and implementation prerequisites

These are implementation-phase checks, not observed results. Use deterministic synchronization at the claim write,
prepare, and settlement boundaries rather than sleeps. Before implementation is accepted, run `npm test` per Rule 18 and
explicitly select the affected root and Web tests if necessary. Candidate targeted gates from the repository root are
`npx vitest run tests/control/requirementReviewRelativePass.test.ts tests/control/requirementReviewPrepare.test.ts tests/control/requirementReviewShapeRetry.test.ts tests/control/requirementReviewCommands.test.ts tests/control/requirementExport.test.ts tests/control/requirementResplit.test.ts tests/panel/humanOnly.test.ts`
and `(cd web && npx vitest run tests/requirementReviewPanel.test.tsx)`. Add or explicitly select coverage for the cases
below if it lives elsewhere. Capture the complete runs and exit codes. In a local clone, each named mutation must be
observed failing the corresponding gate.

| Case | Assert after the operation | Mutation that must fail |
| --- | --- | --- |
| Mixed ACs with qualifying suite/base evidence | Both texts name the same command and both raw verdicts are `not-met`. Only the untouched AC appears in `relativePass`. The edited AC and the round stay `not-met`. A control with both ACs untouched still passes. | Remove the edited-id exclusion or pass the round whenever any AC qualifies. |
| Terminal passed, including an old relative pass | Edit twice and restore the original text. The old verdict round and verdict basis stay intact. CLI and Web identify its reviewed revision and the latest unreviewed revision. `review-rerun` refuses `passed`, and a driver tick adds no run. | Bind the display to live text, derive freshness from text equality, or make `passed` due. |
| Stale fix and failed rerun | An edit after a `not-passed` round refuses `review-fix`, with no new task, contract, or reserve. A rerun with no verdicts leaves the new revision unreviewed and offers no fix in CLI, Web or projected next actions. A waiver answers that attempt and still leaves the new text unreviewed. An eligible rerun with fresh findings can allow a fix. If a fix opens first, edit is refused even before a worker starts. | Skip the revision/findings test or `fixing` guard, ascribe a stale verdict to the latest attempt, or present a waiver as a new review. |
| Claim race and replay | Force both edit/claim orders and change claim eligibility during an awaited probe. Assert the winning revision and prior text in the appropriate prompts and the same revision at settlement. A shape retry keeps its basis and bills each executed attempt once, with one round append total. Replaying either attempt after the contract pointer advances changes neither ledger nor cursor. | Remove the claim re-read or prepare/settle basis check, omit history from the prompt, advance revision on retry, or bill/append on replay. |
| Stop and mismatched basis | Stop before prepare, after prepare, and after provider start. Assert the owning round closes once with zero verdicts, a proved reservation delta, and an edit can proceed once stop/accounting guards clear. Inject a basis mismatch through evaluation and settlement. Known usage settles once with a diagnostic and no verdict, relative pass or fix. Unknown usage or an unprovable claim remains an explicit recoverable block. Resolving it preserves the ledger and the cursor on replay. | Skip the interruption transition, throw past accounting on mismatch, silently use the live revision, or release a grant twice. |
| Export already done or pending | After the edit, compare bytes and both stored hashes with the pre-edit canonical record. Verify the exported blob, recorded ref and commit against the accept-time bytes. Race export completion with the edit and assert both outcomes survive. The live view still shows the edit. | Regenerate the frozen record or export from the overlay, or save export completion over a stale block. |
| Guards and resplit | Reject new ids, no-ops, unaccepted, closed, archived and stopped groups by name. Reject resplit on an edited accepted draft, leaving no group, archive mark, round copy, or wake. The adjacent unedited fixture still resplits. | Drop each guard in turn. |
| Permissions, schemas and rollout | Attempt the same mutation as owner, member, tokenless agent, and dispatched run. A forged actor or unrouted service call cannot append. Verify the booked actor for a token holder, durable replay, legacy read and recovery, and strict edited reads. Test the old database opener and writer separately from an old browser bundle against the upgraded panel, including a live subscription opened before the edit. An unsupported client gets an upgrade refusal without receiving an edited verdict it can label only as `passed`. | Omit authority enforcement, one strict schema update, the database version check, or the client check. |

Implementation must first verify that the accepted source round is recoverable for each eligible legacy shape, that each
stop and recovery path can verify its per-attempt canonical contract and reconcile the grant, and that a supported
deployment can fence old store processes and clients. Storage and wire field placement, concrete refusal codes, and
rollout are open until those checks are done. Keep editing disabled where a prerequisite is unproven. Model accuracy on
a corrected AC remains an empirical question.

## 10. Follow-up review (2026-11-30, #542): automatic fix scope and held grants

> Orca review run `agent-a33d088bc08485bfc` · source checked at `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`.
> This review tightens the automatic fix and interruption rules in §§9.2–9.5.

### 10.1 The same findings decide and build the automatic fix

`settleNotPassed` uses `notMetOf` and `leftToPersonOf` to decide whether an automatic fix can open. The helper functions
`fixSourceTaskId`, `fixTaskContract`, and `multiFixTask` filter their argument by `not-met`. In the current production
path, `openFixTask` already passes all three a narrowed `scope` for automatic fixes. That scope removes relative passes
and `not-met` findings owned by `person` or `plan`. The source call chain therefore does not show the suspected leak.
The helpers would include those findings if a caller passed the full round. Preserve the scope through the new
version-bound path. [requirementReview.ts](../../../src/control/requirementReview.ts#L1012)
· [Automatic scope and callers](../../../src/control/requirementReview.ts#L1280)

For the automatic branch, derive one nonempty list from the settled round at its verified revision. A finding is eligible
only if it is `not-met`, has no `relativePass` mark, and resolves to `fixableBy: work`. Preserve the existing `work`
default for a legacy finding without `fixableBy`. Compute source-task trace scores, inherited policy and grant, the goal,
success condition, and evidence/missing-derived paths from that list. This includes member writes and primary selection
in a multi-directory fix. If eligible findings name no paths, the existing frozen-plan fallback may supply paths.
Excluded findings cannot supply paths or widen the fallback. Keep the full round as historical evidence. An empty
eligible list creates no task, grant or automatic fix increment. The existing explicit `review-fix` keeps its own scope,
including relative passes where applicable, and must pass §9.2's freshness guard before using the round.

Use a mixed fixture with one edited, work-fixable `not-met`, one untouched `not-met` that qualifies for `relativePass`,
and separate `person` and `plan` findings. Give the excluded findings distinct paths in their missing text and give them
traces on a competing source task that would win on the full round. For the relative finding, keep the evidence path
`orca:acceptance` so it still qualifies. Inspect the source policy or grant and the actual persisted fix contract,
including goal, success condition, and both single-repository paths and multi-directory writes. Independently mutate the
input to source selection, contract building, and multi-directory routing to the full round. Each mutation must fail
on its own assertion. With only excluded findings, assert no task, grant, or counter change after settlement. A separate
manual fixture shows that a current, eligible `review-fix` retains its existing scope and a stale one reserves nothing.

### 10.2 Stopping a review preserves the unsettled grant

`terminaliseRun` marks the run inactive and sends group calls through `interruptGroupSingleCall`, which subtracts the
entire remaining work grant from `group.reserved` regardless of usage proof. Group claim sizing subtracts `reserved`
from available budget. Repository and global cap headroom use `committedTokens`, whose inactive-unknown exception
currently requires a `funded_allowances` row. The review group-call claim does not create one. An inactive review with
unknown usage can therefore lose its commitment at both levels. Guarding another edit or review alone leaves other
claimants in the group or the same cap scope free to take that headroom. [stopIntent.ts](../../../src/control/stopIntent.ts#L1064)
· [groupSingleCall.ts](../../../src/control/groupSingleCall.ts#L35) · [spendCaps.ts](../../../src/control/spendCaps.ts#L27)

For each attempt and bounded budget dimension, booked usage within the grant, outstanding commitment, and the amount
released as unused add up to the grant. Book verified over-grant usage in full and record the breach separately.
Subtract from the reservation only what the attempt still holds. A proved terminal with complete booked usage releases
only the attempt's unused remainder, once. A proved never-started attempt releases what remains after any already booked
charges. A stop or abandonment after possible provider start with unknown usage, pending usage events, or insufficient
claim proof retains the unresolved remainder. Count it in group reservation and all applicable shared commitments even when the run
is inactive. Include repository and global cap calculations, including headroom reads that exclude the claimant's own
group to avoid double counting. If the hold cannot be proved or represented across all those paths, freeze new budget
consumption in every affected pool until reconciled. A settled round and an inactive run are insufficient release proof.

Make the hold and its disposition durable per attempt. A verified late receipt that wins settlement books only its
unbooked delta against that attempt's hold and releases only the proved unused remainder. An authorized final
disposition that wins first books its permitted charge against the same hold and resolves the rest in the same write.
If a floor is booked without authority or evidence to resolve the rest, retain that balance. Re-read attempt identity,
usage high-water and accounting state inside the transaction. Once final, a replay changes no balance, reserve or round.
A late receipt after disposition is evidence for any explicit discrepancy resolution. It cannot charge or release the
same amount a second time, restore a verdict, or append a round. The stop's ownership of the round is separate from the
attempt's accounting disposition. A normal completion that commits before stop likewise makes the stop's accounting path
a no-op for that attempt.

`settleableSingleCallBlock` omits `requirement-review` and expects a C-block reason, which a stop can precede.
`recovery-retry` dispatches the acknowledged charge only through that predicate. The existing closed-call settlement
assumes the stop already releases its grant and routes non-estimate, non-flow calls through clarification-state checks
and wakes. Generic `settle-unknown-usage` expects a current failed task. `stepCSingleCall` starts from `accepted`, and
`recordUsage` rejects new usage events for terminal runs. Before enabling edits, demonstrate a review-specific path for
stop, abandon, restart and recovery that proves claim identity and carries the hold across these boundaries. Until that
exists, the accounting prerequisite in §9.5 blocks implementation of the edit on affected paths.
[singleCall.ts](../../../src/control/singleCall.ts#L57) · [stopIntent.ts](../../../src/control/stopIntent.ts#L671)
· [singleCallSettlement.ts](../../../src/control/singleCallSettlement.ts#L75) · [settleUnknownUsage.ts](../../../src/control/settleUnknownUsage.ts#L74)
· [executionDriver.ts](../../../src/control/executionDriver.ts#L1712) · [usage.ts](../../../src/control/usage.ts#L16)

Test stop after provider start with one usage delta booked and a remainder still unknown. After the stop clears and
across a restart, assert the exact group reservation, and each cap's committed tokens and headroom. A task can be
refused on unknown usage before its group budget is checked. Exercise the same-group path plus bindings in separate
repository-cap and global-cap cases, including a headroom read with own-group exclusion. Observe competing claims
succeed after a proved release. The known-usage and proved never-started controls assert exact release amounts.

Drive both orders through the production recovery entry point for an inactive stopped run. Give the verified late
receipt a new cumulative usage delta and the authorized disposition a different charge. Assert exact totals, remaining
commitment and round count before and after duplicate delivery of each. Include a floor-only booking that retains the
unresolved balance and an over-grant receipt that records the excess without debiting other reservations. Remove the
group hold, shared-cap hold, or final receipt/disposition check in separate mutations and observe each fail. Run the
§9.5 gate and explicitly select the new cases. Existing test anchors are `tests/control/requirementReviewFix.test.ts`,
`tests/control/requirementReviewMulti.test.ts`, `tests/control/stopIntent.test.ts`,
`tests/control/singleCallUsageSettle.test.ts`, and `tests/control/spendCaps.test.ts`.
